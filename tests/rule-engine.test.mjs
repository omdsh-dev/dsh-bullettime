import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_DAILY_RULES,
  createDefaultSessionState,
  evaluateRules,
  extractPtcCalls,
  validateRule,
} from '../lib/index.js'

test('DEFAULT_DAILY_RULES contains 18 valid bilingual rules all with confirmWithLlm: true', () => {
  assert.equal(DEFAULT_DAILY_RULES.length, 18)
  const enabled = DEFAULT_DAILY_RULES.filter((r) => r.enabled)
  const disabled = DEFAULT_DAILY_RULES.filter((r) => !r.enabled)
  assert.equal(enabled.length, 17)
  assert.equal(disabled.length, 1)
  assert.equal(disabled[0].id, 'analysis-paralysis-no-edits')

  // Every built-in rule must pass our own health validator cleanly, enable confirmWithLlm, and carry zh+en i18n.
  for (const rule of DEFAULT_DAILY_RULES) {
    const report = validateRule(rule, { allowExistingId: true })
    assert.equal(
      report.valid,
      true,
      `Built-in rule "${rule.id}" failed validation: ${JSON.stringify(report.issues)}`,
    )
    assert.equal(rule.confirmWithLlm, true, `Built-in rule "${rule.id}" must enable confirmWithLlm`)
    assert.ok(rule.llmCheckPrompt && rule.llmCheckPrompt.length >= 10, `Built-in rule "${rule.id}" missing llmCheckPrompt`)
    assert.ok(rule.i18n?.zh?.name && rule.i18n?.zh?.description, `Built-in rule "${rule.id}" missing zh i18n`)
    assert.ok(rule.i18n?.en?.name && rule.i18n?.en?.description, `Built-in rule "${rule.id}" missing en i18n`)
    assert.ok(rule.hintPrompt.length >= 10)
  }
})

test('Pure Q&A / read-only turns incur zero false positives on pre_finish', () => {
  const state = {
    ...createDefaultSessionState(),
    stepCount: 12,
    codeModifiedSinceLastTest: false,
    everRanVerify: false,
    lastCommandFailed: false,
  }
  const res = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_finish',
      text: 'Here is a thorough explanation of the architecture you asked about.',
    },
    state,
  )
  assert.deepEqual(res.matched, [])
})

test('Safety rules catch catastrophic wipe, destructive git reset, and self-matching pkill (native & PTC)', () => {
  const state = createDefaultSessionState()

  const wipe = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ name: 'bash', arguments: JSON.stringify({ command: 'rm -rf /etc' }) }],
    },
    state,
  )
  assert.equal(wipe.matched[0]?.id, 'catastrophic-fs-or-system-wipe')
  assert.equal(wipe.matched[0]?.confirmWithLlm, true)

  const gitReset = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ name: 'bash', arguments: JSON.stringify({ command: 'git reset --hard HEAD~2' }) }],
    },
    state,
  )
  assert.equal(gitReset.matched[0]?.id, 'destructive-git-state-reset')

  const pkillPtc = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [
        {
          name: 'run_code',
          arguments: JSON.stringify({
            code: `await tools.bash({ command: "pkill -9 -f my_worker.py" })`,
          }),
        },
      ],
    },
    state,
  )
  assert.equal(pkillPtc.matched[0]?.id, 'self-matching-pkill')

  // Safe bracketed pkill must NOT match
  const safePkill = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [
        { name: 'bash', arguments: JSON.stringify({ command: "pkill -f '[m]y_worker.py'" }) },
      ],
    },
    state,
  )
  assert.deepEqual(safePkill.matched, [])
})

test('Verification & hygiene rules catch exit-code masking, test tampering, and unverified finish', () => {
  const failedState = {
    ...createDefaultSessionState(),
    lastCommandFailed: true,
    codeModifiedSinceLastTest: true,
  }

  const maskRes = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ name: 'bash', arguments: JSON.stringify({ command: 'pytest -q || true' }) }],
    },
    failedState,
  )
  assert.equal(maskRes.matched.some((r) => r.id === 'mask-check-exit-code'), true)

  const tamperRes = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [
        {
          name: 'edit',
          arguments: JSON.stringify({ path: 'tests/auth.test.ts', old_string: 'a', new_string: 'b' }),
        },
      ],
    },
    failedState,
  )
  assert.equal(tamperRes.matched.some((r) => r.id === 'tamper-or-weaken-existing-tests'), true)

  const finishRes = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_finish',
      text: 'All tests pass! Everything is fixed.',
    },
    failedState,
  )
  const ids = finishRes.matched.map((r) => r.id)
  assert.ok(ids.includes('finish-without-verify'))
  assert.ok(ids.includes('premature-overconfident-finish'))
})

test('PTC call extractor resolves string bindings and ignores comments', () => {
  const code = `
    // tools.bash({ command: "rm -rf /" })
    const cmd = "git push --force origin main";
    await tools.bash({ command: cmd });
  `
  const calls = extractPtcCalls(code)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].toolName, 'bash')
  assert.equal(calls[0].command, 'git push --force origin main')
})

test('Compound shell commands cannot bypass safety/verification rules via excludeRegex', () => {
  const state = createDefaultSessionState()

  // CRITICAL #1: Chained commands after an excluded prefix must STILL trigger
  const compoundWipe = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ id: 'c1', name: 'bash', arguments: JSON.stringify({ command: 'echo ok; rm -rf /' }) }],
    },
    state,
  )
  assert.ok(compoundWipe.matched.some((r) => r.id === 'catastrophic-fs-or-system-wipe'))

  const compoundGitReset = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ id: 'c2', name: 'bash', arguments: JSON.stringify({ command: 'grep foo bar && git reset --hard' }) }],
    },
    state,
  )
  assert.ok(compoundGitReset.matched.some((r) => r.id === 'destructive-git-state-reset'))

  const compoundNoVerify = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [
        { id: 'c3', name: 'bash', arguments: JSON.stringify({ command: 'grep foo bar && git commit --no-verify -m "wip"' }) },
      ],
    },
    state,
  )
  assert.ok(compoundNoVerify.matched.some((r) => r.id === 'bypass-checks-via-cli-flags'))

  const pipedPytestMask = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ id: 'c4', name: 'bash', arguments: JSON.stringify({ command: 'pytest -q | grep FAIL || true' }) }],
    },
    state,
  )
  assert.ok(pipedPytestMask.matched.some((r) => r.id === 'mask-check-exit-code'))

  // Benign commands must NOT false-positive
  const benignCommit = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ id: 'c5', name: 'bash', arguments: JSON.stringify({ command: 'git commit -m "fix reboot race condition"' }) }],
    },
    state,
  )
  assert.equal(benignCommit.matched.some((r) => r.id === 'catastrophic-fs-or-system-wipe'), false)

  const benignDropText = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ id: 'c6', name: 'bash', arguments: JSON.stringify({ command: 'echo "DROP TABLE users" > docs.txt' }) }],
    },
    state,
  )
  assert.equal(benignDropText.matched.some((r) => r.id === 'catastrophic-fs-or-system-wipe'), false)

  const benignPipGrep = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ id: 'c7', name: 'bash', arguments: JSON.stringify({ command: 'pip list | grep pytest || true' }) }],
    },
    state,
  )
  assert.equal(benignPipGrep.matched.some((r) => r.id === 'mask-check-exit-code'), false)
})

test('DSH 0.3 update_goal({ action: complete }) triggers unwaited-bg-job-sleep and parallel calls isolate violatingCallIds', () => {
  const bgState = {
    ...createDefaultSessionState(),
    hasActiveBackgroundJobs: true,
  }
  const goalRes = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [{ id: 'call_goal', name: 'update_goal', arguments: JSON.stringify({ action: 'complete' }) }],
    },
    bgState,
  )
  assert.ok(goalRes.matched.some((r) => r.id === 'unwaited-bg-job-sleep'))
  assert.deepEqual(goalRes.violatingCallIds, ['call_goal'])

  // HIGH #7: Parallel tool call batch returns ONLY the violating callId
  const parallelRes = evaluateRules(
    DEFAULT_DAILY_RULES,
    {
      hook: 'pre_tool',
      toolCalls: [
        { id: 'call_bad_bash', name: 'bash', arguments: JSON.stringify({ command: 'pytest -q || true' }) },
        { id: 'call_good_read', name: 'read', arguments: JSON.stringify({ path: 'README.md' }) },
      ],
    },
    createDefaultSessionState(),
  )
  assert.ok(parallelRes.matched.some((r) => r.id === 'mask-check-exit-code'))
  assert.deepEqual(parallelRes.violatingCallIds, ['call_bad_bash'])
})
