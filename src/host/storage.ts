import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type {
  BulletTimeAuditEvent,
  BulletTimeOverview,
  BulletTimeRule,
  BulletTimeStats,
  ReflectionRecord,
  RollbackSnapshot,
  RuleProposal,
  RuntimeSettings,
} from '../shared/types.js'
import { validateRule } from '../shared/validation.js'
import { DEFAULT_DAILY_RULES } from './default-rules.js'
import { readConfig, toRuntimeSettings } from './config.js'

interface RulesStoreFile {
  version: 1
  /** User-created rules and user-edited overrides of built-in rules (keyed by id). */
  overrides: Record<string, BulletTimeRule>
  /** Built-in rule IDs explicitly deleted/hidden by the user (restorable via reset). */
  deletedBuiltins: string[]
}

const EMPTY_RULES_STORE: RulesStoreFile = {
  version: 1,
  overrides: {},
  deletedBuiltins: [],
}

function createEmptyStats(): BulletTimeStats {
  return {
    totalInterceptions: 0,
    totalRetries: 0,
    retryPassedCount: 0,
    hintInjectedCount: 0,
    hardDeniedCount: 0,
    bypassedCount: 0,
    suppressedCount: 0,
    ruleHitCounts: {},
  }
}

const MAX_SNAPSHOTS = 50
const MAX_PROPOSALS = 200
const MAX_REFLECTIONS = 200
const MAX_AUDIT_RING = 500
const MAX_AUDIT_FILE_LINES = 2000

const ALLOWED_SETTINGS_KEYS: ReadonlySet<keyof RuntimeSettings> = new Set([
  'enabled',
  'maxRetries',
  'defaultConfirmWithLlm',
  'hardDenyPreExecute',
  'preFinishOnSubagent',
  'judgeProvider',
  'judgeModel',
  'judgeReasoningEffort',
  'judgeMaxTokens',
  'judgeTemperature',
  'llmCheckTimeoutMs',
  'reflectionTriggerMode',
  'proposalMergeMode',
])

export function sanitizeSettingsPatch(
  raw: unknown,
): { ok: true; patch: Partial<RuntimeSettings> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Settings patch must be a JSON object.' }
  }
  const obj = raw as Record<string, unknown>
  const patch: Partial<RuntimeSettings> = {}

  for (const [key, val] of Object.entries(obj)) {
    if (!ALLOWED_SETTINGS_KEYS.has(key as keyof RuntimeSettings)) continue
    if (val === undefined) continue
    switch (key as keyof RuntimeSettings) {
      case 'enabled':
      case 'defaultConfirmWithLlm':
      case 'hardDenyPreExecute':
      case 'preFinishOnSubagent':
        if (typeof val !== 'boolean') return { ok: false, error: `${key} must be a boolean.` }
        patch[key as 'enabled'] = val
        break
      case 'maxRetries':
        if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0 || val > 10) {
          return { ok: false, error: 'maxRetries must be an integer between 0 and 10.' }
        }
        patch.maxRetries = val
        break
      case 'judgeMaxTokens':
        if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 64 || val > 131072) {
          return { ok: false, error: 'judgeMaxTokens must be an integer between 64 and 131072.' }
        }
        patch.judgeMaxTokens = val
        break
      case 'judgeTemperature':
        if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 2) {
          return { ok: false, error: 'judgeTemperature must be a number between 0 and 2.' }
        }
        patch.judgeTemperature = val
        break
      case 'llmCheckTimeoutMs':
        if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1000 || val > 300000) {
          return { ok: false, error: 'llmCheckTimeoutMs must be an integer between 1000 and 300000.' }
        }
        patch.llmCheckTimeoutMs = val
        break
      case 'judgeProvider':
      case 'judgeModel':
      case 'judgeReasoningEffort':
        if (typeof val !== 'string' || val.length > 200) {
          return { ok: false, error: `${key} must be a string (max 200 chars).` }
        }
        patch[key as 'judgeProvider'] = val
        break
      case 'reflectionTriggerMode':
        if (val !== 'manual' && val !== 'auto') {
          return { ok: false, error: 'reflectionTriggerMode must be "manual" or "auto".' }
        }
        patch.reflectionTriggerMode = val
        break
      case 'proposalMergeMode':
        if (val !== 'manual' && val !== 'auto') {
          return { ok: false, error: 'proposalMergeMode must be "manual" or "auto".' }
        }
        patch.proposalMergeMode = val
        break
    }
  }
  return { ok: true, patch }
}

export function resolveStorageDir(options?: { storageDir?: string; dshHome?: string }): string {
  if (options?.storageDir && options.storageDir.trim().length > 0) {
    return resolve(options.storageDir.trim())
  }
  const dshHome =
    (options?.dshHome && options.dshHome.trim())
    || (process.env.DSH_HOME && process.env.DSH_HOME.trim())
    || join(homedir(), '.dsh')
  return join(resolve(dshHome), 'bullettime')
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = resolve(filePath, '..')
  mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmpPath, filePath)
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as T
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

function applyAuditEventToStats(stats: BulletTimeStats, event: BulletTimeAuditEvent): void {
  const retries = Number.isFinite(event.retryCount) && event.retryCount > 0 ? Math.floor(event.retryCount) : 0
  stats.totalRetries += retries

  switch (event.action) {
    case 'suppressed':
      stats.suppressedCount += 1
      break
    case 'retry_pass':
      stats.totalInterceptions += 1
      stats.retryPassedCount += 1
      break
    case 'hint_injected':
      stats.totalInterceptions += 1
      stats.hintInjectedCount += 1
      break
    case 'hard_deny':
      stats.totalInterceptions += 1
      stats.hardDeniedCount += 1
      break
    case 'bypassed':
      stats.totalInterceptions += 1
      stats.bypassedCount += 1
      break
    case 'pass':
      break
  }

  if (event.action !== 'pass' && event.action !== 'suppressed') {
    for (const id of event.matchedRuleIds) {
      stats.ruleHitCounts[id] = (stats.ruleHitCounts[id] ?? 0) + 1
    }
  }
  stats.updatedAt = event.timestamp || new Date().toISOString()
}

export class BulletTimeStorage {
  readonly rootDir: string
  private readonly rulesFile: string
  private readonly settingsFile: string
  private readonly proposalsFile: string
  private readonly reflectionsFile: string
  private readonly snapshotsFile: string
  private readonly auditFile: string
  private readonly statsFile: string
  private readonly builtinMap: Map<string, BulletTimeRule>
  private readonly changeListeners = new Set<() => void>()
  private auditRing: BulletTimeAuditEvent[] = []
  private auditLineCount = 0
  private stats: BulletTimeStats = createEmptyStats()

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir)
    this.rulesFile = join(this.rootDir, 'rules.json')
    this.settingsFile = join(this.rootDir, 'settings.json')
    this.proposalsFile = join(this.rootDir, 'proposals.json')
    this.reflectionsFile = join(this.rootDir, 'reflections.json')
    this.snapshotsFile = join(this.rootDir, 'snapshots.json')
    this.auditFile = join(this.rootDir, 'audit.jsonl')
    this.statsFile = join(this.rootDir, 'stats.json')
    this.builtinMap = new Map(DEFAULT_DAILY_RULES.map((r) => [r.id, r]))
    mkdirSync(this.rootDir, { recursive: true })
    this.hydrateAuditRing()
    this.hydrateStats()
  }

  private hydrateAuditRing(): void {
    if (!existsSync(this.auditFile)) {
      this.auditRing = []
      this.auditLineCount = 0
      return
    }
    try {
      const raw = readFileSync(this.auditFile, 'utf8')
      const lines = raw.split('\n').filter((l) => l.trim().length > 0)
      this.auditLineCount = lines.length
      const tail = lines.slice(-MAX_AUDIT_RING)
      const parsed: BulletTimeAuditEvent[] = []
      for (const line of tail) {
        try {
          parsed.push(JSON.parse(line) as BulletTimeAuditEvent)
        } catch {
          // skip malformed line
        }
      }
      this.auditRing = parsed
    } catch {
      this.auditRing = []
      this.auditLineCount = 0
    }
  }

  private hydrateStats(): void {
    if (existsSync(this.statsFile)) {
      const raw = readJsonFile<Partial<BulletTimeStats>>(this.statsFile, {})
      this.stats = {
        totalInterceptions: typeof raw.totalInterceptions === 'number' ? raw.totalInterceptions : 0,
        totalRetries: typeof raw.totalRetries === 'number' ? raw.totalRetries : 0,
        retryPassedCount: typeof raw.retryPassedCount === 'number' ? raw.retryPassedCount : 0,
        hintInjectedCount: typeof raw.hintInjectedCount === 'number' ? raw.hintInjectedCount : 0,
        hardDeniedCount: typeof raw.hardDeniedCount === 'number' ? raw.hardDeniedCount : 0,
        bypassedCount: typeof raw.bypassedCount === 'number' ? raw.bypassedCount : 0,
        suppressedCount: typeof raw.suppressedCount === 'number' ? raw.suppressedCount : 0,
        ruleHitCounts:
          raw.ruleHitCounts && typeof raw.ruleHitCounts === 'object' && !Array.isArray(raw.ruleHitCounts)
            ? { ...raw.ruleHitCounts }
            : {},
        ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
      }
      return
    }

    // First-time migration: backfill cumulative stats from any existing audit log lines.
    const migrated = createEmptyStats()
    if (existsSync(this.auditFile)) {
      try {
        const raw = readFileSync(this.auditFile, 'utf8')
        for (const line of raw.split('\n')) {
          if (!line.trim()) continue
          try {
            const ev = JSON.parse(line) as BulletTimeAuditEvent
            applyAuditEventToStats(migrated, ev)
          } catch {
            // ignore malformed line
          }
        }
      } catch {
        // ignore read error
      }
    }
    this.stats = migrated
    if (
      migrated.totalInterceptions > 0
      || migrated.totalRetries > 0
      || migrated.suppressedCount > 0
    ) {
      try {
        atomicWriteJson(this.statsFile, this.stats)
      } catch {
        // ignore write failure during init
      }
    }
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  private notify(): void {
    for (const listener of this.changeListeners) {
      try {
        listener()
      } catch {
        // Never allow listener errors to break storage writes.
      }
    }
  }

  // -------------------------------------------------------------------------
  // Runtime Settings Overrides
  // -------------------------------------------------------------------------

  getSettings(base: RuntimeSettings): RuntimeSettings {
    const saved = readJsonFile<Record<string, unknown>>(this.settingsFile, {})
    return toRuntimeSettings(readConfig({ ...base, ...saved }))
  }

  updateSettings(base: RuntimeSettings, rawPatch: Partial<RuntimeSettings>): RuntimeSettings {
    const sanitized = sanitizeSettingsPatch(rawPatch)
    if (!sanitized.ok) {
      throw new Error(sanitized.error)
    }
    const current = readJsonFile<Record<string, unknown>>(this.settingsFile, {})
    const nextRaw = { ...current, ...sanitized.patch }
    const validated = toRuntimeSettings(readConfig({ ...base, ...nextRaw }))
    const toPersist: Partial<RuntimeSettings> = {}
    for (const key of Object.keys(nextRaw) as Array<keyof RuntimeSettings>) {
      if (ALLOWED_SETTINGS_KEYS.has(key)) {
        (toPersist as Record<string, unknown>)[key] = validated[key]
      }
    }
    atomicWriteJson(this.settingsFile, toPersist)
    this.notify()
    return validated
  }

  // -------------------------------------------------------------------------
  // Rule Library Management
  // -------------------------------------------------------------------------

  private readRulesStore(): RulesStoreFile {
    const parsed = readJsonFile<Partial<RulesStoreFile>>(this.rulesFile, EMPTY_RULES_STORE)
    return {
      version: 1,
      overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
      deletedBuiltins: Array.isArray(parsed.deletedBuiltins) ? parsed.deletedBuiltins : [],
    }
  }

  private writeRulesStore(store: RulesStoreFile): void {
    atomicWriteJson(this.rulesFile, store)
    this.notify()
  }

  listRules(): BulletTimeRule[] {
    const store = this.readRulesStore()
    const deleted = new Set(store.deletedBuiltins)
    const merged = new Map<string, BulletTimeRule>()

    for (const builtin of DEFAULT_DAILY_RULES) {
      if (deleted.has(builtin.id)) continue
      const override = store.overrides[builtin.id]
      if (override) {
        // Preserve built-in i18n translations when a prior toggle/override didn't alter
        // the localized name/description and predates i18n metadata.
        const inheritI18n =
          !override.i18n
          && builtin.i18n
          && override.name === builtin.name
          && override.description === builtin.description
        merged.set(builtin.id, {
          ...override,
          ...(inheritI18n ? { i18n: builtin.i18n } : {}),
          source: override.source ?? 'builtin',
        })
      } else {
        merged.set(builtin.id, { ...builtin })
      }
    }

    for (const [id, rule] of Object.entries(store.overrides)) {
      if (!merged.has(id) && !deleted.has(id)) {
        merged.set(id, { ...rule, source: rule.source ?? 'custom' })
      }
    }

    return Array.from(merged.values()).sort(
      (a, b) => (b.priority - a.priority) || a.id.localeCompare(b.id),
    )
  }

  getRule(id: string): BulletTimeRule | undefined {
    return this.listRules().find((r) => r.id === id)
  }

  upsertRule(
    rule: BulletTimeRule,
    options?: { allowExistingId?: boolean; forAutoMerge?: boolean; createSnapshotReason?: string; proposalId?: string },
  ): { ok: true; rule: BulletTimeRule; snapshotId?: string } | { ok: false; error: string; health: ReturnType<typeof validateRule> } {
    const existing = this.listRules()
    const isUpdate = existing.some((r) => r.id === rule.id)
    const health = validateRule(rule, {
      existingRules: existing,
      allowExistingId: options?.allowExistingId ?? isUpdate,
      forAutoMerge: options?.forAutoMerge,
    })
    if (!health.valid) {
      const msg = health.issues.filter((i) => i.level === 'error').map((i) => i.message).join('; ')
      return { ok: false, error: msg || 'Rule validation failed', health }
    }

    let snapshotId: string | undefined
    if (options?.createSnapshotReason) {
      snapshotId = this.createSnapshot(options.createSnapshotReason, options.proposalId).id
    }

    const now = new Date().toISOString()
    const store = this.readRulesStore()
    store.deletedBuiltins = store.deletedBuiltins.filter((d) => d !== rule.id)
    const normalized: BulletTimeRule = {
      ...rule,
      source: rule.source ?? (this.builtinMap.has(rule.id) ? 'builtin' : 'custom'),
      createdAt: rule.createdAt ?? existing.find((r) => r.id === rule.id)?.createdAt ?? now,
      updatedAt: now,
    }
    store.overrides[rule.id] = normalized
    this.writeRulesStore(store)
    return { ok: true, rule: normalized, ...(snapshotId ? { snapshotId } : {}) }
  }

  toggleRule(id: string, enabled: boolean): BulletTimeRule | undefined {
    const existing = this.getRule(id)
    if (!existing) return undefined
    const store = this.readRulesStore()
    const updated: BulletTimeRule = {
      ...existing,
      enabled,
      updatedAt: new Date().toISOString(),
    }
    store.overrides[id] = updated
    this.writeRulesStore(store)
    return updated
  }

  deleteRule(id: string): boolean {
    const store = this.readRulesStore()
    let changed = false
    if (id in store.overrides) {
      delete store.overrides[id]
      changed = true
    }
    if (this.builtinMap.has(id) && !store.deletedBuiltins.includes(id)) {
      store.deletedBuiltins.push(id)
      changed = true
    }
    if (changed) this.writeRulesStore(store)
    return changed
  }

  resetDefaults(): { snapshotId: string; rules: BulletTimeRule[] } {
    const snap = this.createSnapshot('Before resetting to default rules')
    this.writeRulesStore({ version: 1, overrides: {}, deletedBuiltins: [] })
    return { snapshotId: snap.id, rules: this.listRules() }
  }

  importRules(
    incoming: readonly unknown[],
    mode: 'merge' | 'replace' = 'merge',
  ): { ok: true; count: number; snapshotId: string } | { ok: false; errors: string[] } {
    const errors: string[] = []
    const validRules: BulletTimeRule[] = []
    for (let i = 0; i < incoming.length; i++) {
      const r = incoming[i]
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        errors.push(`[index ${i}]: Rule entry must be a non-null JSON object.`)
        continue
      }
      const typed = r as BulletTimeRule
      const report = validateRule(typed, { allowExistingId: true })
      if (!report.valid) {
        errors.push(`[${typed.id ?? `index ${i}`}]: ${report.issues.filter((iss) => iss.level === 'error').map((iss) => iss.message).join('; ')}`)
      } else {
        validRules.push(typed)
      }
    }
    if (errors.length > 0) return { ok: false, errors }

    const snap = this.createSnapshot(`Before importing ${validRules.length} rule(s) (${mode})`)
    const store = mode === 'replace'
      ? { version: 1 as const, overrides: {} as Record<string, BulletTimeRule>, deletedBuiltins: Array.from(this.builtinMap.keys()) }
      : this.readRulesStore()

    const now = new Date().toISOString()
    for (const r of validRules) {
      store.deletedBuiltins = store.deletedBuiltins.filter((d) => d !== r.id)
      store.overrides[r.id] = {
        ...r,
        source: r.source ?? (this.builtinMap.has(r.id) ? 'builtin' : 'custom'),
        updatedAt: now,
      }
    }
    this.writeRulesStore(store)
    return { ok: true, count: validRules.length, snapshotId: snap.id }
  }

  // -------------------------------------------------------------------------
  // Rollback Snapshots
  // -------------------------------------------------------------------------

  listSnapshots(): RollbackSnapshot[] {
    return readJsonFile<RollbackSnapshot[]>(this.snapshotsFile, [])
  }

  createSnapshot(reason: string, proposalId?: string): RollbackSnapshot {
    const store = this.readRulesStore()
    const snapshot: RollbackSnapshot = {
      id: `snap_${randomUUID().slice(0, 12)}`,
      createdAt: new Date().toISOString(),
      reason,
      ...(proposalId ? { proposalId } : {}),
      rules: this.listRules(),
      disabledBuiltins: [...store.deletedBuiltins],
    }
    const list = [snapshot, ...this.listSnapshots()].slice(0, MAX_SNAPSHOTS)
    atomicWriteJson(this.snapshotsFile, list)
    return snapshot
  }

  rollbackToSnapshot(snapshotId: string): { ok: true; rules: BulletTimeRule[] } | { ok: false; error: string } {
    const snaps = this.listSnapshots()
    const target = snaps.find((s) => s.id === snapshotId)
    if (!target) return { ok: false, error: `Snapshot "${snapshotId}" not found.` }

    const overrides: Record<string, BulletTimeRule> = {}
    for (const r of target.rules) {
      const builtin = this.builtinMap.get(r.id)
      if (!builtin || JSON.stringify(r) !== JSON.stringify(builtin)) {
        overrides[r.id] = { ...r }
      }
    }
    atomicWriteJson(this.rulesFile, {
      version: 1,
      overrides,
      deletedBuiltins: [...target.disabledBuiltins],
    })

    if (target.proposalId) {
      const proposals = this.listProposals()
      const p = proposals.find((item) => item.id === target.proposalId)
      if (p && p.status === 'merged') {
        p.status = 'rolled_back'
        p.decidedAt = new Date().toISOString()
        atomicWriteJson(this.proposalsFile, proposals)
      }
    }
    this.notify()
    return { ok: true, rules: this.listRules() }
  }

  // -------------------------------------------------------------------------
  // Rule Proposals (Pending / Merged / Rejected)
  // -------------------------------------------------------------------------

  listProposals(): RuleProposal[] {
    return readJsonFile<RuleProposal[]>(this.proposalsFile, [])
  }

  addProposal(proposal: RuleProposal): RuleProposal {
    const list = [proposal, ...this.listProposals()].slice(0, MAX_PROPOSALS)
    atomicWriteJson(this.proposalsFile, list)
    this.notify()
    return proposal
  }

  approveProposal(
    proposalId: string,
    editedRule?: BulletTimeRule,
    options?: { autoMerged?: boolean },
  ): { ok: true; proposal: RuleProposal; snapshotId?: string } | { ok: false; error: string } {
    const list = this.listProposals()
    const idx = list.findIndex((p) => p.id === proposalId)
    if (idx === -1) return { ok: false, error: `Proposal "${proposalId}" not found.` }
    const proposal = list[idx]
    if (proposal.status !== 'pending') {
      return { ok: false, error: `Proposal "${proposalId}" is already ${proposal.status}.` }
    }

    if (proposal.action === 'disable') {
      const existing = this.getRule(proposal.targetRuleId)
      if (!existing) return { ok: false, error: `Rule "${proposal.targetRuleId}" not found.` }
      const snap = this.createSnapshot(`Before disabling rule ${proposal.targetRuleId}`, proposal.id)
      this.toggleRule(proposal.targetRuleId, false)
      proposal.status = 'merged'
      proposal.autoMerged = options?.autoMerged === true
      proposal.snapshotId = snap.id
      proposal.decidedAt = new Date().toISOString()
      atomicWriteJson(this.proposalsFile, list)
      this.notify()
      return { ok: true, proposal, snapshotId: snap.id }
    }

    const ruleToApply = editedRule ?? proposal.proposedRule
    if (!ruleToApply) return { ok: false, error: 'Proposal has no rule payload.' }

    const res = this.upsertRule(
      { ...ruleToApply, source: 'reflected' },
      {
        allowExistingId: proposal.action === 'update',
        forAutoMerge: options?.autoMerged === true,
        createSnapshotReason: `${options?.autoMerged ? 'Auto-merge' : 'Merge'} proposal ${proposal.id} (${ruleToApply.id})`,
        proposalId: proposal.id,
      },
    )
    if (!res.ok) return { ok: false, error: res.error }

    proposal.proposedRule = res.rule
    proposal.status = 'merged'
    proposal.autoMerged = options?.autoMerged === true
    proposal.snapshotId = res.snapshotId
    proposal.decidedAt = new Date().toISOString()
    atomicWriteJson(this.proposalsFile, list)
    this.notify()
    return { ok: true, proposal, ...(res.snapshotId ? { snapshotId: res.snapshotId } : {}) }
  }

  rejectProposal(proposalId: string): { ok: true; proposal: RuleProposal } | { ok: false; error: string } {
    const list = this.listProposals()
    const proposal = list.find((p) => p.id === proposalId)
    if (!proposal) return { ok: false, error: `Proposal "${proposalId}" not found.` }
    if (proposal.status !== 'pending') {
      return { ok: false, error: `Cannot reject proposal "${proposalId}" because it is already ${proposal.status}.` }
    }
    proposal.status = 'rejected'
    proposal.decidedAt = new Date().toISOString()
    atomicWriteJson(this.proposalsFile, list)
    this.notify()
    return { ok: true, proposal }
  }

  // -------------------------------------------------------------------------
  // Reflection Session Records
  // -------------------------------------------------------------------------

  listReflections(): ReflectionRecord[] {
    return readJsonFile<ReflectionRecord[]>(this.reflectionsFile, [])
  }

  upsertReflection(record: ReflectionRecord): ReflectionRecord {
    const list = this.listReflections()
    const idx = list.findIndex((r) => r.id === record.id)
    if (idx >= 0) list[idx] = record
    else list.unshift(record)
    atomicWriteJson(this.reflectionsFile, list.slice(0, MAX_REFLECTIONS))
    this.notify()
    return record
  }

  getReflection(id: string): ReflectionRecord | undefined {
    return this.listReflections().find((r) => r.id === id)
  }

  // -------------------------------------------------------------------------
  // Audit Log & Persistent Cumulative Stats
  // -------------------------------------------------------------------------

  appendAudit(event: BulletTimeAuditEvent): void {
    this.auditRing.push(event)
    if (this.auditRing.length > MAX_AUDIT_RING) {
      this.auditRing.splice(0, this.auditRing.length - MAX_AUDIT_RING)
    }
    applyAuditEventToStats(this.stats, event)
    try {
      mkdirSync(this.rootDir, { recursive: true })
      this.auditLineCount += 1
      if (this.auditLineCount > MAX_AUDIT_FILE_LINES) {
        const content = `${this.auditRing.map((e) => JSON.stringify(e)).join('\n')}\n`
        const tmpPath = `${this.auditFile}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
        writeFileSync(tmpPath, content, 'utf8')
        renameSync(tmpPath, this.auditFile)
        this.auditLineCount = this.auditRing.length
      } else {
        appendFileSync(this.auditFile, `${JSON.stringify(event)}\n`, 'utf8')
      }
      atomicWriteJson(this.statsFile, this.stats)
      this.notify()
    } catch {
      // Never crash agent loop on audit I/O errors.
    }
  }

  listRecentAudit(limit = 200, sessionId?: string): BulletTimeAuditEvent[] {
    const out: BulletTimeAuditEvent[] = []
    for (let i = this.auditRing.length - 1; i >= 0; i--) {
      const ev = this.auditRing[i]
      if (sessionId && ev.sessionId !== sessionId) continue
      out.push(ev)
      if (out.length >= limit) break
    }
    return out
  }

  getStats(): BulletTimeStats {
    return {
      ...this.stats,
      ruleHitCounts: { ...this.stats.ruleHitCounts },
    }
  }

  getRuleHitCounts(): Record<string, number> {
    return { ...this.stats.ruleHitCounts }
  }

  getOverview(baseSettings: RuntimeSettings): BulletTimeOverview {
    const stats = this.getStats()
    return {
      settings: this.getSettings(baseSettings),
      rules: this.listRules(),
      builtinIds: Array.from(this.builtinMap.keys()),
      proposals: this.listProposals(),
      reflections: this.listReflections(),
      snapshots: this.listSnapshots(),
      recentAudit: this.listRecentAudit(120),
      ruleHitCounts: stats.ruleHitCounts,
      stats,
    }
  }
}
