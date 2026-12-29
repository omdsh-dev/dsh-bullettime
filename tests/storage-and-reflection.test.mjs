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

test('Scoped reflection tool registry hides tools from normal agents and exposes them only to reflection agents', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-scope-'))
  try {
    const storage = new BulletTimeStorage(dir)
    const settings = toRuntimeSettings(DEFAULTS)
    let includedRegistry = null

    const ctx = {
      ...createMockCtx(),
      get(name) {
        if (name === 'tools') {
          return {
            include(reg) {
              includedRegistry = reg
              return () => {}
            },
          }
        }
        return undefined
      },
    }

    const reflectionAgent = { session: { id: 'bt_side_test_1' }, followup() {} }
    const normalAgent = { session: { id: 'main_user_sess_1' }, followup() {} }

    const engine = new BulletTimeReflectionEngine({
      ctx,
      storage,
      getSettings: () => settings,
      forkSessionFn: async ({ childSessionId }) => {
        reflectionAgent.session.id = childSessionId
        return { forkAtSeq: 5, agent: reflectionAgent }
      },
    })
    engine.registerReflectionTools()
    assert.ok(includedRegistry, 'Expected ctx.tools.include to be called')

    const rec = await engine.startReflection({
      sourceSessionId: 'main_user_sess_1',
      trigger: 'manual',
    })

    // Unscoped view lists both tools (for DSH catalogs & conflict checks)
    assert.equal(includedRegistry.getAll(undefined).length, 2)
    // Normal user agent sees ZERO BulletTime reflection tools
    assert.equal(includedRegistry.getAll(normalAgent).length, 0)
    assert.equal(includedRegistry.get('bullettime_list_rules', normalAgent), undefined)
    // Reflection agent sees both tools
    assert.equal(includedRegistry.getAll(reflectionAgent).length, 2)
    assert.ok(includedRegistry.get('bullettime_propose_rule', reflectionAgent))
    // Resumed reflection agent (new object with same childSessionId) ALSO sees both tools
    const resumedAgent = { session: { id: rec.childSessionId } }
    assert.equal(includedRegistry.getAll(resumedAgent).length, 2)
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
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
