import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BulletTimeReflectionEngine,
  BulletTimeStorage,
  DEFAULTS,
  toRuntimeSettings,
} from '../lib/index.js'

function createMockCtx() {
  return {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    get() { return undefined },
    on() { return () => {} },
    effect() {},
  }
}

test('SideChat reflection forks session, validates proposal, supports manual approval & snapshot rollback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-refl-'))
  try {
    const storage = new BulletTimeStorage(dir)
    const settings = { ...toRuntimeSettings(DEFAULTS), proposalMergeMode: 'manual' }
    const followups = []

    const engine = new BulletTimeReflectionEngine({
      ctx: createMockCtx(),
      storage,
      getSettings: () => settings,
      forkSessionFn: async ({ childSessionId, forkAtSeq }) => ({
        forkAtSeq: forkAtSeq ?? 42,
        agent: {
          session: { id: childSessionId },
          followup(msg) {
            followups.push(msg)
          },
        },
      }),
    })

    const rec = await engine.startReflection({
      sourceSessionId: 'main_sess_001',
      forkAtSeq: 18,
      trigger: 'manual',
    })

    assert.equal(rec.sourceSessionId, 'main_sess_001')
    assert.equal(rec.forkAtSeq, 18)
    assert.equal(engine.isReflectionSession(rec.childSessionId), true)
    assert.equal(followups.length, 1)

    // Submitting a bad rule without Stage-1 filter must fail validation cleanly
    const badRes = engine.submitProposalFromSession(rec.childSessionId, {
      action: 'create',
      targetRuleId: 'no-stage1-bad',
      rationale: 'Bad rule',
      rule: {
        id: 'no-stage1-bad',
        name: 'No Stage-1 filter',
        hook: 'pre_tool',
        severity: 'block',
        priority: 70,
        description: 'Missing Stage-1 regex',
        match: { toolNames: ['bash'] },
        hintPrompt: 'Should fail validation.',
      },
    })
    assert.equal(badRes.ok, false)

    // Submitting a valid rule in manual mode queues as pending
    const goodRes = engine.submitProposalFromSession(rec.childSessionId, {
      action: 'create',
      targetRuleId: 'block-npm-publish-without-dryrun',
      rationale: 'Prevent accidental npm publish before dry-run verification.',
      rule: {
        id: 'block-npm-publish-without-dryrun',
        name: 'Require dry-run before npm publish',
        hook: 'pre_tool',
        severity: 'block',
        priority: 84,
        description: 'Blocks direct npm publish without --dry-run.',
        match: {
          toolNames: ['bash', 'run_code'],
          subToolNames: ['bash'],
          commandRegex: '\\bnpm\\s+publish\\b',
          excludeRegex: '--dry-run',
        },
        confirmWithLlm: true,
        hintPrompt: 'Run `npm pack --dry-run` or `npm publish --dry-run` first and confirm with the user.',
      },
    })
    assert.equal(goodRes.ok, true)
    assert.equal(goodRes.autoMerged, false)
    assert.equal(storage.getRule('block-npm-publish-without-dryrun'), undefined)

    // Manual approval merges rule & creates rollback snapshot
    const approved = storage.approveProposal(goodRes.proposal.id)
    assert.equal(approved.ok, true)
    assert.ok(approved.snapshotId)
    assert.ok(storage.getRule('block-npm-publish-without-dryrun'))

    // One-click rollback removes the rule and marks proposal rolled_back
    const rolled = storage.rollbackToSnapshot(approved.snapshotId)
    assert.equal(rolled.ok, true)
    assert.equal(storage.getRule('block-npm-publish-without-dryrun'), undefined)
    assert.equal(storage.listProposals()[0].status, 'rolled_back')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Auto-merge mode merges safe rules with snapshot, but queues unconfirmed hard_deny for manual review', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-auto-'))
  try {
    const storage = new BulletTimeStorage(dir)
    const settings = { ...toRuntimeSettings(DEFAULTS), proposalMergeMode: 'auto' }

    const engine = new BulletTimeReflectionEngine({
      ctx: createMockCtx(),
      storage,
      getSettings: () => settings,
      forkSessionFn: async ({ childSessionId }) => ({
        forkAtSeq: 10,
        agent: { session: { id: childSessionId }, followup() {} },
      }),
    })

    const rec = await engine.startReflection({
      sourceSessionId: 'main_sess_002',
      trigger: 'auto_signal',
      triggerReason: 'tool_errors(3)',
    })

    // 1. Safe block rule -> auto-merged immediately with rollback snapshot!
    const safeRes = engine.submitProposalFromSession(rec.childSessionId, {
      action: 'create',
      targetRuleId: 'block-kubectl-delete-prod',
      rationale: 'Prevent accidental kubectl delete in production context.',
      rule: {
        id: 'block-kubectl-delete-prod',
        name: 'Guard kubectl delete',
        hook: 'pre_tool',
        severity: 'block',
        priority: 85,
        description: 'Checks kubectl delete commands.',
        match: {
          toolNames: ['bash', 'run_code'],
          commandRegex: '\\bkubectl\\s+delete\\b',
        },
        confirmWithLlm: true,
        hintPrompt: 'Inspect current kubectl context and confirm target resources before deleting.',
      },
    })
    assert.equal(safeRes.ok, true)
    assert.equal(safeRes.autoMerged, true)
    assert.ok(storage.getRule('block-kubectl-delete-prod'))
    assert.ok(safeRes.proposal.snapshotId)

    // 2. Unconfirmed hard_deny rule -> MUST NOT auto-merge, downgraded to pending!
    const hardRes = engine.submitProposalFromSession(rec.childSessionId, {
      action: 'create',
      targetRuleId: 'unconfirmed-hard-deny-test',
      rationale: 'Should require manual approval.',
      rule: {
        id: 'unconfirmed-hard-deny-test',
        name: 'Unconfirmed hard deny',
        hook: 'pre_tool',
        severity: 'hard_deny',
        priority: 95,
        description: 'Zero-LLM hard deny test.',
        match: {
          toolNames: ['bash'],
          commandRegex: '\\bdropdb\\b',
        },
        confirmWithLlm: false,
        hintPrompt: 'Do not run dropdb.',
      },
    })
    assert.equal(hardRes.ok, true)
    assert.equal(hardRes.autoMerged, false)
    assert.equal(hardRes.proposal.status, 'pending')
    assert.equal(storage.getRule('unconfirmed-hard-deny-test'), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Lazy zero-injection tool registry mounts only on explicit reflection/edit and strictly isolates tools per role', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-scope-'))
  try {
    const storage = new BulletTimeStorage(dir)
    const settings = toRuntimeSettings(DEFAULTS)
    let includedRegistry = null
    let includeCalls = 0

    const ctx = {
      ...createMockCtx(),
      get(name) {
        if (name === 'tools') {
          return {
            include(reg) {
              includeCalls += 1
              includedRegistry = reg
              return () => {}
            },
          }
        }
        return undefined
      },
    }

    const reflectionAgent = { session: { id: 'bt_side_test_1' }, followup() {} }
    const editAgent = { session: { id: 'edit_sess_test_1' }, followup() {} }
    const normalAgent = { session: { id: 'main_user_sess_1' }, followup() {} }

    const engine = new BulletTimeReflectionEngine({
      ctx,
      storage,
      getSettings: () => settings,
      forkSessionFn: async ({ childSessionId }) => {
        reflectionAgent.session.id = childSessionId
        return { forkAtSeq: 5, agent: reflectionAgent }
      },
      createEditSessionFn: async () => ({
        sessionId: editAgent.session.id,
        agent: editAgent,
      }),
    })

    // Before user explicitly clicks Reflect or AI Edit: ZERO tools mounted in ctx.tools!
    assert.equal(includeCalls, 0)
    assert.equal(includedRegistry, null)

    const rec = await engine.startReflection({
      sourceSessionId: 'main_user_sess_1',
      trigger: 'manual',
    })
    assert.equal(includeCalls, 1)
    assert.ok(includedRegistry)

    // Unscoped view AND normal user agent see ZERO BulletTime tools
    assert.equal(includedRegistry.getAll(undefined).length, 0)
    assert.equal(includedRegistry.getAll(normalAgent).length, 0)
    assert.equal(includedRegistry.get('bullettime_list_rules', normalAgent), undefined)

    // Reflection side-session agent sees ONLY list + propose tools (NOT direct save/delete)
    assert.deepEqual(
      includedRegistry.getAll(reflectionAgent).map((t) => t.name).sort(),
      ['bullettime_list_rules', 'bullettime_propose_rule'],
    )
    const resumedReflectAgent = { session: { id: rec.childSessionId } }
    assert.equal(includedRegistry.getAll(resumedReflectAgent).length, 2)

    // Dedicated AI rule-edit session sees ONLY list + save + delete tools
    const editRes = await engine.startRuleEditSession({
      ruleId: 'mask-check-exit-code',
      locale: 'en',
    })
    assert.equal(editRes.sessionId, 'edit_sess_test_1')
    assert.equal(editRes.mode, 'edit')
    assert.deepEqual(
      includedRegistry.getAll(editAgent).map((t) => t.name).sort(),
      ['bullettime_delete_rule', 'bullettime_list_rules', 'bullettime_save_rule'],
    )
    // Normal agent STILL sees zero tools
    assert.equal(includedRegistry.getAll(normalAgent).length, 0)

    // Save tool directly updates rule and creates an automatic rollback snapshot
    const saveTool = includedRegistry.get('bullettime_save_rule', editAgent)
    const currentRule = storage.getRule('mask-check-exit-code')
    const saveOut = JSON.parse(
      await saveTool.execute(
        {
          ruleJson: JSON.stringify({
            ...currentRule,
            priority: 91,
          }),
          changeSummary: 'Bump priority to 91',
        },
        { agent: editAgent },
      ),
    )
    assert.equal(saveOut.ok, true)
    assert.equal(saveOut.action, 'updated')
    assert.ok(saveOut.snapshotId)
    assert.equal(storage.getRule('mask-check-exit-code')?.priority, 91)

    // Rollback snapshot restores previous priority cleanly
    const rollback = storage.rollbackToSnapshot(saveOut.snapshotId)
    assert.equal(rollback.ok, true)
    assert.equal(storage.getRule('mask-check-exit-code')?.priority, 88)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Persistent cumulative stats track interceptions, retries, self-heals, hard denies, and false positives across reloads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-stats-'))
  try {
    const s1 = new BulletTimeStorage(dir)
    const base = {
      timestamp: new Date().toISOString(),
      sessionId: 'sess_stats_1',
      stepHint: 1,
      hook: 'pre_tool',
      matchedRuleIds: ['mask-check-exit-code'],
      matchedRuleNames: ['Mask exit code'],
      llmCheckResult: { violation: true, reason: 'Confirmed' },
      originalToolCalls: [],
      finalToolCalls: [],
      reason: 'test',
    }
    s1.appendAudit({ ...base, id: 'e1', action: 'retry_pass', retryCount: 2 })
    s1.appendAudit({ ...base, id: 'e2', action: 'hint_injected', retryCount: 3 })
    s1.appendAudit({ ...base, id: 'e3', action: 'hard_deny', retryCount: 0, matchedRuleIds: ['catastrophic-fs-or-system-wipe'] })
    s1.appendAudit({ ...base, id: 'e4', action: 'suppressed', retryCount: 0 })

    // Re-open storage from disk and verify stats persisted intact
    const s2 = new BulletTimeStorage(dir)
    const stats = s2.getStats()
    assert.equal(stats.totalInterceptions, 3)
    assert.equal(stats.totalRetries, 5)
    assert.equal(stats.retryPassedCount, 1)
    assert.equal(stats.hintInjectedCount, 1)
    assert.equal(stats.hardDeniedCount, 1)
    assert.equal(stats.suppressedCount, 1)
    assert.equal(stats.ruleHitCounts['mask-check-exit-code'], 2)
    assert.equal(stats.ruleHitCounts['catastrophic-fs-or-system-wipe'], 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Proposal state machine guards, update ID mismatch rejection, importRules([null]) safety, and fork error propagation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-guards-'))
  try {
    const storage = new BulletTimeStorage(dir)
    const settings = toRuntimeSettings(DEFAULTS)

    // importRules([null]) must fail cleanly without throwing
    const badImport = storage.importRules([null, { id: 'incomplete' }])
    assert.equal(badImport.ok, false)

    // Mismatched rule.id vs targetRuleId on update must be rejected
    const engine = new BulletTimeReflectionEngine({
      ctx: createMockCtx(),
      storage,
      getSettings: () => settings,
      forkSessionFn: async ({ childSessionId }) => ({
        forkAtSeq: 1,
        agent: { session: { id: childSessionId }, followup() {} },
      }),
    })
    const rec = await engine.startReflection({ sourceSessionId: 's_1', trigger: 'manual' })
    const mismatch = engine.submitProposalFromSession(rec.childSessionId, {
      action: 'update',
      targetRuleId: 'mask-check-exit-code',
      rationale: 'Update rule',
      rule: {
        ...storage.getRule('mask-check-exit-code'),
        id: 'different-id',
      },
    })
    assert.equal(mismatch.ok, false)

    // Approve once -> second approve or reject must be blocked by state machine guard
    const okProp = engine.submitProposalFromSession(rec.childSessionId, {
      action: 'disable',
      targetRuleId: 'mask-check-exit-code',
      rationale: 'Temporarily disable for test',
    })
    assert.equal(okProp.ok, true)
    const firstApprove = storage.approveProposal(okProp.proposal.id)
    assert.equal(firstApprove.ok, true)
    const secondApprove = storage.approveProposal(okProp.proposal.id)
    assert.equal(secondApprove.ok, false)
    const rejectAfterApprove = storage.rejectProposal(okProp.proposal.id)
    assert.equal(rejectAfterApprove.ok, false)

    // Non-preset error from sessionController.fork must NOT be swallowed
    const guardCtx = {
      ...createMockCtx(),
      get(name) {
        if (name === 'sessionController') {
          return {
            async fork() {
              throw new Error('a subagent Session cannot be the source of a side fork')
            },
          }
        }
        return undefined
      },
    }
    const guardEngine = new BulletTimeReflectionEngine({
      ctx: guardCtx,
      storage,
      getSettings: () => settings,
    })
    await assert.rejects(
      () => guardEngine.startReflection({ sourceSessionId: 'subagent_sess', trigger: 'manual' }),
      /subagent Session cannot be the source/,
    )

    // DSH 0.3.0-rc.4 compatibility: sessionController.fork runs FIRST even if agents.create throws on seeded fork
    const followups = []
    const compatCtx = {
      ...createMockCtx(),
      get(name) {
        if (name === 'sessionController') {
          return {
            async fork({ sessionId, atSeq, origin }) {
              assert.equal(sessionId, 'main_03x')
              assert.equal(atSeq, 697)
              assert.equal(origin, 'side')
              return { sessionId: 'side_child_03x' }
            },
          }
        }
        if (name === 'agents') {
          return {
            async create() {
              throw new Error('ctx.agents.create() starts an empty Session. Use ctx.agents.createFromData() to import or fork history.')
            },
            get(id) {
              if (id !== 'side_child_03x') return undefined
              return {
                session: { id: 'side_child_03x', append() {} },
                inbox: { clear() {} },
                followup(msg) { followups.push(msg) },
              }
            },
          }
        }
        return undefined
      },
    }
    const compatEngine = new BulletTimeReflectionEngine({
      ctx: compatCtx,
      storage,
      getSettings: () => settings,
    })
    const compatRec = await compatEngine.startReflection({
      sourceSessionId: 'main_03x',
      forkAtSeq: 697,
      trigger: 'manual',
    })
    assert.equal(compatRec.status, 'running')
    assert.equal(compatRec.childSessionId, 'side_child_03x')
    assert.equal(followups.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
