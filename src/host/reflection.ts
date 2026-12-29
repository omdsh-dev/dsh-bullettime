import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolDefinition, type ToolRegistry } from '@deepseek-ai/dsh-tools'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import '@deepseek-ai/dsh-agent'
import type {
  BulletTimeRule,
  ProposalAction,
  ReflectionRecord,
  ReflectionTrigger,
  RuleProposal,
  RuntimeSettings,
} from '../shared/types.js'
import { validateRule } from '../shared/validation.js'
import { logBulletTime } from './log.js'
import type { BulletTimeStorage } from './storage.js'

interface ForkableSessionData {
  readonly seq: number
  fork(
    childId: string,
    options: { at: number; meta?: Record<string, unknown> },
  ): Promise<unknown>
}

interface AgentLike {
  readonly id?: string
  readonly session?: {
    readonly id?: string
    readonlyView?: () => ForkableSessionData
  }
  followup(message: unknown): unknown
}

interface AgentHandleLike {
  readonly agent?: AgentLike
  readonly followup?: AgentLike['followup']
}

interface AgentsServiceLike {
  get?(id: string): AgentLike | undefined
  createFromData?(data: unknown, options?: Record<string, unknown>): Promise<AgentHandleLike>
  open?(id: string): Promise<AgentHandleLike>
}

function unwrapAgent(raw: AgentHandleLike | AgentLike | undefined): AgentLike | undefined {
  if (!raw) return undefined
  if (typeof (raw as AgentLike).followup === 'function') return raw as AgentLike
  const inner = (raw as AgentHandleLike).agent
  if (inner && typeof inner.followup === 'function') return inner
  return undefined
}

interface SessionsServiceLike {
  read?(id: string): Promise<ForkableSessionData | undefined>
}

interface SessionDataServiceLike {
  openReadonly?(id: string): Promise<ForkableSessionData | undefined>
}

interface SessionControllerLike {
  fork(request: {
    sessionId: string
    atSeq?: number
    origin?: 'side'
  }): Promise<{ sessionId: string }>
}

interface SessionQueryLike {
  observeSession(id: string): Promise<{
    data: ForkableSessionData
    events?: readonly { seq: number }[]
    [Symbol.dispose]?: () => void
  }>
}

interface ToolsRegistryLike {
  include?(registry: Pick<ToolRegistry, 'get' | 'getAll'>): (() => void) | void
  register?(tool: Record<string, unknown>): (() => void) | void
}

/**
 * Per-agent scoped tool registry following DSH's `AgentToolRegistry` contract:
 * - Unscoped queries (`scope === undefined`) list the registered tools so DSH's
 *   conflict checks, restrictions, and catalogs stay aware of them.
 * - Agent-scoped queries (`scope !== undefined`) expose the tools ONLY to
 *   explicitly granted reflection agents or agents whose `session.id` belongs
 *   to a BulletTime reflection side-session.
 */
class ScopedReflectionToolRegistry implements Pick<ToolRegistry, 'get' | 'getAll'> {
  private readonly toolsByName = new Map<string, ToolDefinition>()
  private readonly allowedAgents = new WeakSet<object>()
  private readonly isReflectionSessionId: (id: string) => boolean

  constructor(
    tools: readonly ToolDefinition[],
    isReflectionSessionId: (id: string) => boolean,
  ) {
    for (const tool of tools) this.toolsByName.set(tool.name, tool)
    this.isReflectionSessionId = isReflectionSessionId
  }

  grant(agent: object): void {
    this.allowedAgents.add(agent)
  }

  private isAllowed(scope?: ScopeKey): boolean {
    if (scope === undefined) return true
    if (typeof scope !== 'object' || scope === null) return false
    if (this.allowedAgents.has(scope)) return true
    const sessionId = (scope as { session?: { id?: unknown } })?.session?.id
    return typeof sessionId === 'string' && sessionId.length > 0 && this.isReflectionSessionId(sessionId)
  }

  get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    if (!this.isAllowed(scope)) return undefined
    return this.toolsByName.get(name)
  }

  getAll(scope?: ScopeKey): readonly ToolDefinition[] {
    if (!this.isAllowed(scope)) return []
    return [...this.toolsByName.values()]
  }
}

export interface StartReflectionInput {
  sourceSessionId: string
  forkAtSeq?: number
  trigger: ReflectionTrigger
  triggerReason?: string
  customPrompt?: string
}

export interface ReflectionEngineDeps {
  ctx: Context
  storage: BulletTimeStorage
  getSettings: () => RuntimeSettings
  /** Optional override for unit tests to simulate DSH fork + agent creation. */
  forkSessionFn?: (input: {
    sourceSessionId: string
    childSessionId: string
    forkAtSeq?: number
    title: string
  }) => Promise<{ agent: AgentLike; forkAtSeq?: number }>
}

const DEFAULT_REFLECTION_PROMPT = [
  'You are in a forked BulletTime Rule Reflection side-conversation (reusing this session\'s prompt cache without modifying the main conversation).',
  '',
  'Task: Reflect on the conversation above — specifically any mistakes, repeated failures, tool misuse, missed verification, user corrections, or workflow friction — and decide whether any reusable BulletTime guardrail rule should be added, refined, or disabled.',
  '',
  'Guidelines:',
  '1. First call `bullettime_list_rules` to see existing rules and avoid duplicates.',
  '2. Only propose high-signal, generalizable rules that will genuinely prevent recurring mistakes in daily development without causing false positives on benign turns.',
  '3. Every rule MUST include a Stage-1 deterministic filter (`commandRegex`, `argsRegex`, `filePathRegex`, `textRegex`, `goalActions`, or `sessionCondition`) AND a clear, actionable `hintPrompt` for fallback hint injection.',
  '4. Keep regexes simple, JS-valid, and free of nested quantifiers (no ReDoS). Prefer `confirmWithLlm: true` so Stage-2 semantic verification eliminates false positives.',
  '5. Call `bullettime_propose_rule` for each proposed rule change (create / update / disable). If validation returns an error, fix the rule and re-submit.',
  '6. If nothing in this conversation warrants a new rule, briefly explain why without forcing a noisy rule.',
  '7. Respond concisely in the same language as the user\'s conversation.',
].join('\n')

const AUTO_REFLECTION_COOLDOWN_MS = 3 * 60 * 1000

export class BulletTimeReflectionEngine {
  private readonly ctx: Context
  private readonly storage: BulletTimeStorage
  private readonly getSettings: () => RuntimeSettings
  private readonly forkSessionFn?: ReflectionEngineDeps['forkSessionFn']
  private readonly activeReflectionSessions = new Set<string>()
  private readonly childToReflection = new Map<string, string>()
  private readonly inFlightAutoSources = new Set<string>()
  private readonly lastAutoReflectionAt = new Map<string, number>()
  private scopedToolRegistry?: ScopedReflectionToolRegistry

  constructor(deps: ReflectionEngineDeps) {
    this.ctx = deps.ctx
    this.storage = deps.storage
    this.getSettings = deps.getSettings
    this.forkSessionFn = deps.forkSessionFn

    // Rehydrate known reflection child sessions so BulletTime never intercepts resumed side chats.
    for (const rec of this.storage.listReflections()) {
      if (rec.childSessionId) {
        this.activeReflectionSessions.add(rec.childSessionId)
        this.childToReflection.set(rec.childSessionId, rec.id)
      }
    }
  }

  isReflectionSession(sessionId: string): boolean {
    return this.activeReflectionSessions.has(sessionId)
  }

  private grantToolsToReflectionAgent(agent: unknown): void {
    if (!this.scopedToolRegistry || !agent || typeof agent !== 'object') return
    this.scopedToolRegistry.grant(agent)
  }

  /**
   * Register BulletTime reflection tools via `AgentToolRegistry` (`ctx.tools.include`)
   * so normal user sessions NEVER see these tools in their tool schema or prompt.
   * Only reflection side-chat agents are granted access via `registry.set(agent, ...)`.
   */
  registerReflectionTools(): void {
    let tools: ToolsRegistryLike | undefined
    try {
      tools = this.ctx.get('tools' as never) as ToolsRegistryLike | undefined
    } catch {
      return
    }
    if (!tools) return

    const listTool = defineTool({
      name: 'bullettime_list_rules',
      description:
        'List all currently configured BulletTime guardrail rules (id, name, enabled, hook, severity, match, hintPrompt) to inspect existing coverage before proposing a new or updated rule.',
      parameters: {
        hook: {
          type: 'string',
          enum: ['pre_tool', 'pre_finish'] as const,
          description: 'Optional filter by hook.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: async (args, execCtx) => {
        const sid = String((execCtx as { agent?: { session?: { id?: string } } })?.agent?.session?.id ?? '')
        if (sid && !this.isReflectionSession(sid)) {
          throw new Error('bullettime_list_rules is only available inside a BulletTime Reflection side session.')
        }
        const all = this.storage.listRules()
        const filtered = args?.hook ? all.filter((r) => r.hook === args.hook) : all
        const summary = filtered.map((r) => ({
          id: r.id,
          name: r.name,
          enabled: r.enabled,
          hook: r.hook,
          severity: r.severity,
          priority: r.priority,
          category: r.category,
          description: r.description,
          match: r.match,
          confirmWithLlm: r.confirmWithLlm,
          hintPrompt: r.hintPrompt,
        }))
        return JSON.stringify({ count: summary.length, rules: summary }, null, 2)
      },
    })

    const proposeTool = defineTool({
      name: 'bullettime_propose_rule',
      description:
        'Propose creating, updating, or disabling a BulletTime guardrail rule based on lessons learned from this conversation. Validates Stage-1 filters, regex safety, and overlap automatically.',
      parameters: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'disable'] as const,
          required: true,
          description: 'Whether to create a new rule, update an existing rule, or disable an existing rule.',
        },
        targetRuleId: {
          type: 'string',
          required: true,
          description: 'Kebab-case rule id (2-64 chars, lowercase letters/digits/hyphens/underscores).',
        },
        rationale: {
          type: 'string',
          required: true,
          description: 'Clear explanation of why this rule helps prevent a recurring mistake observed here.',
        },
        evidenceSummary: {
          type: 'string',
          description: 'Brief excerpt or summary of the conversation friction/correction that motivated this rule.',
        },
        ruleJson: {
          type: 'string',
          description:
            'JSON-encoded BulletTimeRule object (required for create/update): { id, name, enabled, hook, severity, priority, category, description, match, confirmWithLlm, llmCheckPrompt, hintPrompt }.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: async (args, execCtx) => {
        const childSessionId = String(
          (execCtx as { agent?: { session?: { id?: string } } })?.agent?.session?.id ?? '',
        )
        if (childSessionId && !this.isReflectionSession(childSessionId)) {
          throw new Error('bullettime_propose_rule is only available inside a BulletTime Reflection side session.')
        }
        let parsedRule: Partial<BulletTimeRule> | undefined
        if (args.ruleJson && args.ruleJson.trim().length > 0) {
          try {
            parsedRule = JSON.parse(args.ruleJson) as Partial<BulletTimeRule>
          } catch (error) {
            return JSON.stringify({
              ok: false,
              error: `Invalid ruleJson: ${error instanceof Error ? error.message : String(error)}`,
            })
          }
        }
        const result = this.submitProposalFromSession(childSessionId, {
          action: args.action as ProposalAction,
          targetRuleId: args.targetRuleId,
          rationale: args.rationale,
          ...(args.evidenceSummary ? { evidenceSummary: args.evidenceSummary } : {}),
          ...(parsedRule ? { rule: parsedRule } : {}),
        })
        return JSON.stringify(result, null, 2)
      },
    })

    if (typeof tools.include === 'function') {
      const registry = new ScopedReflectionToolRegistry(
        [listTool as unknown as ToolDefinition, proposeTool as unknown as ToolDefinition],
        (sessionId) => this.isReflectionSession(sessionId),
      )
      this.scopedToolRegistry = registry
      const disposeInclude = tools.include(registry)
      this.ctx.effect(() => () => {
        this.scopedToolRegistry = undefined
        if (typeof disposeInclude === 'function') disposeInclude()
      }, 'dsh-bullettime: scoped reflection tools')
    } else if (typeof tools.register === 'function') {
      // Fallback for minimal mock tool registries without `include()`
      const d1 = tools.register(listTool as unknown as Record<string, unknown>)
      const d2 = tools.register(proposeTool as unknown as Record<string, unknown>)
      this.ctx.effect(() => () => {
        if (typeof d1 === 'function') d1()
        if (typeof d2 === 'function') d2()
      }, 'dsh-bullettime: reflection tools')
    }
  }

  /**
   * Validate and store a proposal emitted by the reflection model.
   * Respects `proposalMergeMode`:
   * - `manual` (default): queues proposal as `pending` for human approval.
   * - `auto`: automatically merges validated proposals (with rollback snapshot),
   *   EXCEPT unconfirmed `hard_deny` rules which are safely downgraded to `pending`.
   */
  submitProposalFromSession(
    childSessionId: string,
    args: {
      action: ProposalAction
      targetRuleId: string
      rationale: string
      evidenceSummary?: string
      rule?: Partial<BulletTimeRule>
    },
  ): { ok: true; proposal: RuleProposal; autoMerged: boolean; notice?: string } | { ok: false; error: string; issues?: unknown[] } {
    const reflectionId = this.childToReflection.get(childSessionId) ?? 'manual'
    const reflection = this.storage.getReflection(reflectionId)
    const sourceSessionId = reflection?.sourceSessionId ?? 'unknown'
    const existingRules = this.storage.listRules()
    const previousRule = existingRules.find((r) => r.id === args.targetRuleId)

    let proposedRule: BulletTimeRule | undefined
    let health = { valid: true, issues: [] as ReturnType<typeof validateRule>['issues'], overlappingRuleIds: [] as string[] }

    if (args.action === 'disable') {
      if (!previousRule) {
        return { ok: false, error: `Cannot disable unknown rule "${args.targetRuleId}".` }
      }
    } else {
      if (!args.rule || typeof args.rule !== 'object') {
        return { ok: false, error: 'Rule object is required for create/update proposals.' }
      }
      if (args.action === 'update' && args.rule.id && args.rule.id !== args.targetRuleId) {
        return {
          ok: false,
          error: `For update proposals, rule.id ("${args.rule.id}") must match targetRuleId ("${args.targetRuleId}").`,
        }
      }
      if (args.action === 'update' && !previousRule) {
        return {
          ok: false,
          error: `Cannot update unknown rule "${args.targetRuleId}". Use action="create" for new rules.`,
        }
      }
      const candidate: BulletTimeRule = {
        id: args.action === 'update' ? args.targetRuleId : (args.rule.id || args.targetRuleId),
        name: args.rule.name ?? '',
        enabled: args.rule.enabled ?? true,
        hook: (args.rule.hook ?? 'pre_tool') as BulletTimeRule['hook'],
        severity: (args.rule.severity ?? 'block') as BulletTimeRule['severity'],
        priority: typeof args.rule.priority === 'number' ? args.rule.priority : 75,
        category: args.rule.category ?? 'custom',
        description: args.rule.description ?? '',
        match: (args.rule.match ?? {}) as BulletTimeRule['match'],
        confirmWithLlm: args.rule.confirmWithLlm ?? true,
        ...(args.rule.llmCheckPrompt ? { llmCheckPrompt: args.rule.llmCheckPrompt } : {}),
        hintPrompt: args.rule.hintPrompt ?? '',
        source: 'reflected',
      }
      health = validateRule(candidate, {
        existingRules,
        allowExistingId: args.action === 'update',
      })
      if (!health.valid) {
        return {
          ok: false,
          error: 'Proposed rule failed health validation. Please fix the issues and call bullettime_propose_rule again.',
          issues: health.issues,
        }
      }
      proposedRule = candidate
    }

    const proposal: RuleProposal = {
      id: `prop_${randomUUID().slice(0, 12)}`,
      reflectionId,
      sourceSessionId,
      ...(childSessionId ? { childSessionId } : {}),
      action: args.action,
      targetRuleId: proposedRule?.id ?? args.targetRuleId,
      ...(proposedRule ? { proposedRule } : {}),
      ...(previousRule ? { previousRule } : {}),
      rationale: args.rationale,
      ...(args.evidenceSummary ? { evidenceSummary: args.evidenceSummary } : {}),
      status: 'pending',
      health,
      createdAt: new Date().toISOString(),
    }

    this.storage.addProposal(proposal)

    if (reflection) {
      if (!reflection.proposalIds.includes(proposal.id)) {
        reflection.proposalIds.push(proposal.id)
        this.storage.upsertReflection(reflection)
      }
    }

    const settings = this.getSettings()
    if (settings.proposalMergeMode === 'auto') {
      // Safety guardrail: never auto-merge unconfirmed hard_deny rules!
      const isUnconfirmedHardDeny =
        proposedRule !== undefined
        && proposedRule.severity === 'hard_deny'
        && proposedRule.confirmWithLlm === false

      if (isUnconfirmedHardDeny) {
        return {
          ok: true,
          proposal,
          autoMerged: false,
          notice:
            'Auto-merge skipped because unconfirmed hard_deny rules require manual review. Queued as pending proposal.',
        }
      }

      const mergeRes = this.storage.approveProposal(proposal.id, proposedRule, { autoMerged: true })
      if (mergeRes.ok) {
        return {
          ok: true,
          proposal: mergeRes.proposal,
          autoMerged: true,
          notice: `Auto-merged rule "${proposal.targetRuleId}" (rollback snapshot: ${mergeRes.snapshotId ?? 'created'}).`,
        }
      }
      return {
        ok: true,
        proposal,
        autoMerged: false,
        notice: `Auto-merge could not apply (${mergeRes.error}); queued for manual review.`,
      }
    }

    return { ok: true, proposal, autoMerged: false }
  }

  /**
   * Auto-reflection entrypoint with per-session deduplication and cooldown
   * so struggling loops never spawn unbounded concurrent side-sessions.
   */
  maybeStartAutoReflection(sourceSessionId: string, triggerReason: string): void {
    if (this.inFlightAutoSources.has(sourceSessionId)) return
    const lastAt = this.lastAutoReflectionAt.get(sourceSessionId) ?? 0
    if (Date.now() - lastAt < AUTO_REFLECTION_COOLDOWN_MS) return

    this.inFlightAutoSources.add(sourceSessionId)
    this.lastAutoReflectionAt.set(sourceSessionId, Date.now())
    void this.startReflection({
      sourceSessionId,
      trigger: 'auto_signal',
      triggerReason,
    })
      .catch((error) => {
        logBulletTime(this.ctx, 'warn', 'auto_reflection_failed', {
          sourceSessionId,
          triggerReason,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        this.inFlightAutoSources.delete(sourceSessionId)
      })
  }

  /**
   * Fork the source session at `forkAtSeq` (100% prompt-cache prefix reuse, `origin: 'side'`)
   * and start a BulletTime rule-reflection conversation without affecting the main session.
   */
  async startReflection(input: StartReflectionInput): Promise<ReflectionRecord> {
    const reflectionId = `refl_${randomUUID().slice(0, 12)}`
    const fallbackChildId = `bt_side_${randomUUID().slice(0, 12)}`
    const title = `BulletTime Reflect · ${input.sourceSessionId.slice(0, 10)}`

    const record: ReflectionRecord = {
      id: reflectionId,
      sourceSessionId: input.sourceSessionId,
      childSessionId: fallbackChildId,
      ...(input.forkAtSeq !== undefined ? { forkAtSeq: input.forkAtSeq } : {}),
      trigger: input.trigger,
      ...(input.triggerReason ? { triggerReason: input.triggerReason } : {}),
      status: 'running',
      proposalIds: [],
      createdAt: new Date().toISOString(),
    }

    try {
      const forked = await this.forkAndOpenAgent({
        sourceSessionId: input.sourceSessionId,
        childSessionId: fallbackChildId,
        forkAtSeq: input.forkAtSeq,
        title,
      })

      const actualChildId = forked.childSessionId || fallbackChildId
      record.childSessionId = actualChildId
      if (forked.forkAtSeq !== undefined) {
        record.forkAtSeq = forked.forkAtSeq
      }

      // Register child session AND grant agent-scoped reflection tools BEFORE enqueueing followup!
      this.activeReflectionSessions.add(actualChildId)
      this.childToReflection.set(actualChildId, reflectionId)
      this.grantToolsToReflectionAgent(forked.agent)
      this.storage.upsertReflection(record)

      const promptParts = [DEFAULT_REFLECTION_PROMPT]
      if (input.triggerReason) {
        promptParts.push(`\nTrigger signal: ${input.triggerReason}`)
      }
      if (input.customPrompt && input.customPrompt.trim().length > 0) {
        promptParts.push(`\nAdditional user focus: ${input.customPrompt.trim()}`)
      }

      const msg = createUserMessage({
        content: [{ type: 'text', text: promptParts.join('\n') }],
        source: { kind: 'user' } as never,
      })
      await Promise.resolve(forked.agent.followup(msg))

      logBulletTime(this.ctx, 'info', 'reflection_started', {
        reflectionId,
        sourceSessionId: input.sourceSessionId,
        childSessionId: actualChildId,
        forkAtSeq: record.forkAtSeq,
        trigger: input.trigger,
      })

      return record
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      record.status = 'failed'
      record.error = errMsg
      record.completedAt = new Date().toISOString()
      this.storage.upsertReflection(record)
      logBulletTime(this.ctx, 'warn', 'reflection_failed', {
        reflectionId,
        sourceSessionId: input.sourceSessionId,
        error: errMsg,
      })
      throw error
    }
  }

  /**
   * Observe reflection child sessions:
   * - Grant agent-scoped tools on `agent/created` when a historical reflection session is resumed.
   * - Transition status to `running` on follow-up steps and `completed` on turn stop.
   */
  mountLifecycleObserver(): void {
    this.ctx.on('agent/created', (payload) => {
      const agent = payload?.agent
      const sid = String(agent?.session?.id ?? agent?.id ?? '')
      if (sid && this.isReflectionSession(sid)) {
        this.grantToolsToReflectionAgent(agent)
      }
      return undefined
    })

    this.ctx.on('agent/status', (payload) => {
      const sid = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? '')
      const reflId = this.childToReflection.get(sid)
      if (!reflId) return
      const rec = this.storage.getReflection(reflId)
      if (!rec) return
      if (payload.status === 'running' && rec.status !== 'running') {
        rec.status = 'running'
        this.storage.upsertReflection(rec)
      }
    })

    this.ctx.on('agent/turn-stopping', (payload) => {
      const sid = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? '')
      const reflId = this.childToReflection.get(sid)
      if (!reflId) return
      const rec = this.storage.getReflection(reflId)
      if (!rec || rec.status !== 'running') return
      rec.status = 'completed'
      rec.completedAt = new Date().toISOString()
      this.storage.upsertReflection(rec)
    })
  }

  private async forkAndOpenAgent(params: {
    sourceSessionId: string
    childSessionId: string
    forkAtSeq?: number
    title: string
  }): Promise<{ agent: AgentLike; childSessionId: string; forkAtSeq?: number }> {
    if (this.forkSessionFn) {
      const custom = await this.forkSessionFn(params)
      return {
        agent: custom.agent,
        childSessionId: params.childSessionId,
        ...(custom.forkAtSeq !== undefined ? { forkAtSeq: custom.forkAtSeq } : {}),
      }
    }

    const agents = this.getService<AgentsServiceLike>('agents')
    const sessionController = this.getService<SessionControllerLike>('sessionController')

    // Preferred DSH Web/Host path: `sessionController.fork` handles live & historical
    // sessions, model selection, agent preset composition, and workspace attachment!
    if (sessionController?.fork) {
      try {
        const forked = await sessionController.fork({
          sessionId: params.sourceSessionId,
          ...(params.forkAtSeq !== undefined ? { atSeq: params.forkAtSeq } : {}),
          origin: 'side',
        })
        const childAgent =
          unwrapAgent(agents?.get?.(forked.sessionId))
          ?? unwrapAgent(await agents?.open?.(forked.sessionId))
        if (childAgent) {
          return {
            agent: childAgent,
            childSessionId: forked.sessionId,
            ...(params.forkAtSeq !== undefined ? { forkAtSeq: params.forkAtSeq } : {}),
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        // Only fall through to preset-independent fork when the failure is a missing/retired
        // agentPreset! Always rethrow DSH invariant errors (subagent/nested-side/not-found).
        if (!/unknown\s+agent\s+preset/i.test(msg)) {
          throw err
        }
        logBulletTime(this.ctx, 'warn', 'session_controller_fork_fallback', {
          sourceSessionId: params.sourceSessionId,
          error: msg,
        })
      }
    }

    // Fallback for headless hosts or historical sessions with retired presets
    const sessionQuery = this.getService<SessionQueryLike>('sessionQuery')
    const sessions = this.getService<SessionsServiceLike>('sessions')
    const sessionDataSvc = this.getService<SessionDataServiceLike>('sessionData')
    const defaultModelSvc = this.getService<{
      currentSelection?: () => { provider?: string; model?: string }
    }>('agentDefaultModel')
    const workspacesSvc = this.getService<{
      list?: () => readonly { id: string; attachSession?: (sid: string) => Promise<void> }[]
      findForSession?: (sid: string) => { attachSession?: (sid: string) => Promise<void> } | undefined
    }>('workspaces')

    let sourceData: ForkableSessionData | undefined
    let observedDispose: (() => void) | undefined

    const activeAgent = agents?.get?.(params.sourceSessionId)
    if (activeAgent?.session?.readonlyView) {
      sourceData = activeAgent.session.readonlyView()
    }
    if (!sourceData && sessionQuery?.observeSession) {
      const observed = await sessionQuery.observeSession(params.sourceSessionId)
      sourceData = observed.data
      observedDispose = () => observed[Symbol.dispose]?.()
    }
    if (!sourceData && sessions?.read) {
      sourceData = await sessions.read(params.sourceSessionId)
    }
    if (!sourceData && sessionDataSvc?.openReadonly) {
      sourceData = await sessionDataSvc.openReadonly(params.sourceSessionId)
    }
    if (!sourceData) {
      throw new Error(`Unable to open source session "${params.sourceSessionId}" for reflection fork.`)
    }

    try {
      // `sourceData.seq` is the exclusive next sequence number; `fork({ at })` is inclusive `[0..at]`.
      const exclusiveSeq = Number(sourceData.seq ?? 0)
      if (!Number.isFinite(exclusiveSeq) || exclusiveSeq <= 0) {
        throw new Error(`Session "${params.sourceSessionId}" has no events to fork from.`)
      }
      const maxSeq = Math.max(0, exclusiveSeq - 1)
      const targetSeq =
        params.forkAtSeq !== undefined && Number.isFinite(params.forkAtSeq)
          ? Math.min(maxSeq, Math.max(0, Math.floor(params.forkAtSeq)))
          : maxSeq

      const childData = await sourceData.fork(params.childSessionId, {
        at: targetSeq,
        meta: {
          origin: 'side',
          parentSession: params.sourceSessionId,
          title: params.title,
          bullettimeReflection: true,
        },
      })

      const selection = defaultModelSvc?.currentSelection?.()
      const agentOptions =
        selection?.provider && selection?.model
          ? { provider: selection.provider, model: selection.model }
          : undefined

      if (agents?.createFromData) {
        const created = await agents.createFromData(childData, {
          mode: 'create',
          ...(agentOptions ? { agentOptions } : {}),
        })
        const childAgent =
          unwrapAgent(created)
          ?? unwrapAgent(agents.get?.(params.childSessionId))
        if (!childAgent) {
          throw new Error(`Created side session "${params.childSessionId}" but could not resolve Agent handle.`)
        }
        const ws = workspacesSvc?.findForSession?.(params.sourceSessionId)
        if (ws?.attachSession) {
          await ws.attachSession(params.childSessionId).catch(() => {})
        }
        return { agent: childAgent, childSessionId: params.childSessionId, forkAtSeq: targetSeq }
      }
      if (agents?.open) {
        const childAgent = unwrapAgent(await agents.open(params.childSessionId))
        if (!childAgent) {
          throw new Error(`Opened side session "${params.childSessionId}" but could not resolve Agent handle.`)
        }
        return { agent: childAgent, childSessionId: params.childSessionId, forkAtSeq: targetSeq }
      }
      throw new Error('DSH agents service does not expose createFromData or open.')
    } finally {
      observedDispose?.()
    }
  }

  private getService<T>(name: string): T | undefined {
    try {
      return this.ctx.get(name as never) as T | undefined
    } catch {
      return undefined
    }
  }
}
