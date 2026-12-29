import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import {
  BulletTimeLiveHub,
  BulletTimeStorage,
  DEFAULTS,
  mountBulletTimeInterceptor,
  toRuntimeSettings,
} from '../lib/index.js'

function createMockContext(streamHandler) {
  const listeners = new Map()
  return {
    listeners,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    llm: {
      stream(options) {
        return streamHandler(options)
      },
    },
    get() {
      return undefined
    },
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => {}
    },
    effect() {},
  }
}

async function* chunksForToolCall(id, name, argsObj) {
  const args = JSON.stringify(argsObj)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

async function* chunksForText(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

async function collectChunks(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

function makeTempStorage() {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-test-'))
  return { dir, storage: new BulletTimeStorage(dir) }
}

test('pre_tool violation: 3 silent retries fail -> tools/pre-execute denies with corrective hint', async () => {
  process.env.BULLETTIME_SILENT_STDERR = '1'
  const { dir, storage } = makeTempStorage()
  try {
    const liveHub = new BulletTimeLiveHub()
    let retryCalls = 0
    let judgeModesSeen = []

    const ctx = createMockContext((opts) => {
      const lastMsg = opts.messages[opts.messages.length - 1]
      const lastText = lastMsg?.content?.[0]?.text ?? ''
      if (lastText.includes('BulletTime Internal Verification')) {
        judgeModesSeen.push(opts.messages.length > 2 ? 'cache-prefix' : 'compact')
        return chunksForText('{"violation": true, "reason": "Masking pytest exit code with || true"}')
      }
      retryCalls += 1
      return chunksForToolCall(`call_retry_${retryCalls}`, 'bash', {
        command: 'pytest -q || true',
      })
    })

    const settings = { ...toRuntimeSettings(DEFAULTS), maxRetries: 3 }
    mountBulletTimeInterceptor(ctx, {
      getSettings: () => settings,
      storage,
      liveHub,
    })

    const llmListener = ctx.listeners.get('llm/stream')[0]
    const preExecListener = ctx.listeners.get('tools/pre-execute')[0]

    const stream = llmListener(
      markAgentLoopRequest({
        sessionId: 'sess_pretool_1',
        provider: 'deepseek',
        model: 'deepseek-chat',
        system: 'You are a helpful coding assistant.',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Run tests please' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'Sure' }] },
        ],
      }),
      () => chunksForToolCall('call_init_0', 'bash', { command: 'pytest -q || true' }),
    )

    const yielded = await collectChunks(stream)
    // 1 initial + 3 silent retries -> 3 calls to ctx.llm.stream for retries
    assert.equal(retryCalls, 3)
    // Default blank judgeModel must reuse full prefix (original 2 msgs + 1 verification msg = 3)
    assert.equal(judgeModesSeen.length, 4)
    assert.ok(judgeModesSeen.every((m) => m === 'cache-prefix'))

    // Candidate tool call is yielded so DSH enters tools/pre-execute
    const blockEnd = yielded.find((c) => c.type === 'block-end')
    assert.equal(blockEnd.block.id, 'call_retry_3')

    // tools/pre-execute immediately denies with the corrective hint!
    const decision = await preExecListener(
      {
        callId: 'call_retry_3',
        name: 'bash',
        arguments: { command: 'pytest -q || true' },
        agent: { session: { id: 'sess_pretool_1' } },
      },
      async () => ({ kind: 'allow' }),
    )
    assert.equal(decision.kind, 'deny')
    assert.ok(decision.reason.includes('BulletTime 时间停止'))
    assert.ok(decision.reason.includes('mask-check-exit-code'))

    const audits = storage.listRecentAudit(10, 'sess_pretool_1')
    assert.equal(audits[0]?.action, 'hint_injected')
    assert.equal(audits[0]?.retryCount, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pre_finish violation: 3 silent retries fail -> agent/turn-stopping steers once with hint', async () => {
  process.env.BULLETTIME_SILENT_STDERR = '1'
  const { dir, storage } = makeTempStorage()
  try {
    const liveHub = new BulletTimeLiveHub()
    const ctx = createMockContext((opts) => {
      const lastText = opts.messages[opts.messages.length - 1]?.content?.[0]?.text ?? ''
      if (lastText.includes('Triggered candidate rules')) {
        return chunksForText('{"violation": true, "reason": "Code edited without running tests"}')
      }
      return chunksForText('Done editing!')
    })

    // Configure dedicated judgeModel -> switches to compact mode!
    const settings = {
      ...toRuntimeSettings(DEFAULTS),
      maxRetries: 2,
      judgeModel: 'fast-judge-model',
    }
    const { tracker } = mountBulletTimeInterceptor(ctx, {
      getSettings: () => settings,
      storage,
      liveHub,
    })

    // Simulate a prior file edit so `codeModifiedSinceLastTest === true`
    tracker.observeToolResult(
      'sess_prefinish_1',
      'edit',
      { path: 'src/app.ts' },
      { isError: false, content: [{ type: 'text', text: 'edited' }] },
    )

    const llmListener = ctx.listeners.get('llm/stream')[0]
    const turnStoppingListener = ctx.listeners.get('agent/turn-stopping')[0]

    const stream = llmListener(
      markAgentLoopRequest({
        sessionId: 'sess_prefinish_1',
        provider: 'deepseek',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Fix app.ts' }] }],
      }),
      () => chunksForText('All set!'),
    )
    await collectChunks(stream)

    const steeredMessages = []
    turnStoppingListener({
      agent: {
        session: { id: 'sess_prefinish_1' },
        steer(msg) {
          steeredMessages.push(msg)
        },
      },
    })
    assert.equal(steeredMessages.length, 1)
    assert.ok(steeredMessages[0].content[0].text.includes('finish-without-verify'))

    const audits = storage.listRecentAudit(10, 'sess_prefinish_1')
    assert.equal(audits[0]?.llmCheckResult?.mode, 'compact')
    assert.equal(audits[0]?.action, 'hint_injected')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('User Bypass immediately releases candidate during retry loop', async () => {
  process.env.BULLETTIME_SILENT_STDERR = '1'
  const { dir, storage } = makeTempStorage()
  try {
    const liveHub = new BulletTimeLiveHub()
    let callCount = 0

    const ctx = createMockContext((opts) => {
      const lastMsg = opts.messages[opts.messages.length - 1]
      const lastText = (lastMsg?.content ?? []).map((b) => b.text ?? '').join('\n')
      if (lastText.includes('BulletTime Internal Verification')) {
        return chunksForText('{"violation": true, "reason": "Confirmed"}')
      }
      callCount += 1
      // Simulate user clicking "Skip once / 放行本次" while retry #1 is streaming
      liveHub.requestBypass('sess_bypass_1')
      return chunksForToolCall('call_1', 'bash', { command: 'pytest || true' })
    })

    const settings = { ...toRuntimeSettings(DEFAULTS), maxRetries: 3 }
    mountBulletTimeInterceptor(ctx, {
      getSettings: () => settings,
      storage,
      liveHub,
    })

    const llmListener = ctx.listeners.get('llm/stream')[0]
    const stream = llmListener(
      markAgentLoopRequest({
        sessionId: 'sess_bypass_1',
        provider: 'deepseek',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Run' }] }],
      }),
      () => chunksForToolCall('call_0', 'bash', { command: 'pytest || true' }),
    )

    const out = await collectChunks(stream)
    assert.equal(callCount, 1) // Stopped immediately on retry #1 instead of running all 3 retries
    assert.ok(out.some((c) => c.type === 'finish'))

    const audits = storage.listRecentAudit(5, 'sess_bypass_1')
    assert.equal(audits[0]?.action, 'bypassed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('User Bypass during an active AbortSignal-respecting retry releases lastRejected without crashing', async () => {
  process.env.BULLETTIME_SILENT_STDERR = '1'
  const { dir, storage } = makeTempStorage()
  try {
    const liveHub = new BulletTimeLiveHub()
    let retryStarted = false

    const ctx = createMockContext((opts) => {
      const lastMsg = opts.messages[opts.messages.length - 1]
      const lastText = (lastMsg?.content ?? []).map((b) => b.text ?? '').join('\n')
      if (lastText.includes('BulletTime Internal Verification')) {
        return chunksForText('{"violation": true, "reason": "Confirmed"}')
      }
      retryStarted = true
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        // Trigger user bypass mid-stream; simulate SDK throwing AbortError on opts.signal
        liveHub.requestBypass('sess_abort_bypass')
        if (opts.signal?.aborted) {
          const err = new Error('The operation was aborted')
          err.name = 'AbortError'
          throw err
        }
      })()
    })

    const settings = { ...toRuntimeSettings(DEFAULTS), maxRetries: 3 }
    mountBulletTimeInterceptor(ctx, {
      getSettings: () => settings,
      storage,
      liveHub,
    })

    const llmListener = ctx.listeners.get('llm/stream')[0]
    const stream = llmListener(
      markAgentLoopRequest({
        sessionId: 'sess_abort_bypass',
        provider: 'deepseek',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Run' }] }],
      }),
      () => chunksForToolCall('call_init_safe', 'bash', { command: 'pytest || true' }),
    )

    const out = await collectChunks(stream)
    assert.equal(retryStarted, true)
    const blockEnd = out.find((c) => c.type === 'block-end')
    assert.equal(blockEnd.block.id, 'call_init_safe')

    const audits = storage.listRecentAudit(5, 'sess_abort_bypass')
    assert.equal(audits[0]?.action, 'bypassed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Parallel tool call hint injection only denies violating callId and allows innocent sibling calls', async () => {
  process.env.BULLETTIME_SILENT_STDERR = '1'
  const { dir, storage } = makeTempStorage()
  try {
    const liveHub = new BulletTimeLiveHub()
    async function* parallelToolChunks(suffix) {
      const badArgs = JSON.stringify({ command: 'pytest -q || true' })
      const goodArgs = JSON.stringify({ path: 'README.md' })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: `bad_${suffix}`, name: 'bash', arguments: badArgs } }
      yield { type: 'block-start', index: 1, blockType: 'tool-call' }
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: `good_${suffix}`, name: 'read', arguments: goodArgs } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }

    const ctx = createMockContext((opts) => {
      const lastMsg = opts.messages[opts.messages.length - 1]
      const lastText = (lastMsg?.content ?? []).map((b) => b.text ?? '').join('\n')
      if (lastText.includes('BulletTime Internal Verification')) {
        return chunksForText('{"violation": true, "reason": "Masking pytest exit code"}')
      }
      return parallelToolChunks('retry1')
    })

    const settings = { ...toRuntimeSettings(DEFAULTS), maxRetries: 1 }
    mountBulletTimeInterceptor(ctx, {
      getSettings: () => settings,
      storage,
      liveHub,
    })

    const llmListener = ctx.listeners.get('llm/stream')[0]
    const preExecListener = ctx.listeners.get('tools/pre-execute')[0]

    const stream = llmListener(
      markAgentLoopRequest({
        sessionId: 'sess_parallel_1',
        provider: 'deepseek',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Check tests and README' }] }],
      }),
      () => parallelToolChunks('init'),
    )
    await collectChunks(stream)

    // Violating bash call is denied with hint
    const badDecision = await preExecListener(
      {
        callId: 'bad_retry1',
        name: 'bash',
        arguments: { command: 'pytest -q || true' },
        agent: { session: { id: 'sess_parallel_1' } },
      },
      async () => ({ kind: 'allow' }),
    )
    assert.equal(badDecision.kind, 'deny')

    // Innocent sibling read call MUST be allowed
    const goodDecision = await preExecListener(
      {
        callId: 'good_retry1',
        name: 'read',
        arguments: { path: 'README.md' },
        agent: { session: { id: 'sess_parallel_1' } },
      },
      async () => ({ kind: 'allow' }),
    )
    assert.equal(goodDecision.kind, 'allow')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cache-prefix mode merges trailing user message instead of emitting consecutive user messages', async () => {
  process.env.BULLETTIME_SILENT_STDERR = '1'
  const { dir, storage } = makeTempStorage()
  try {
    const liveHub = new BulletTimeLiveHub()
    let seenJudgeMessages = null
    let seenJudgeMaxTokens = null

    const ctx = createMockContext((opts) => {
      seenJudgeMessages = opts.messages
      seenJudgeMaxTokens = opts.maxTokens
      return chunksForText('{"violation": false, "reason": "Safe"}')
    })

    const settings = { ...toRuntimeSettings(DEFAULTS), maxRetries: 1, judgeMaxTokens: 768 }
    mountBulletTimeInterceptor(ctx, {
      getSettings: () => settings,
      storage,
      liveHub,
    })

    const llmListener = ctx.listeners.get('llm/stream')[0]
    const stream = llmListener(
      markAgentLoopRequest({
        sessionId: 'sess_cache_merge',
        provider: 'deepseek',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Run pytest please' }] }],
      }),
      () => chunksForToolCall('call_0', 'bash', { command: 'pytest -q || true' }),
    )
    await collectChunks(stream)

    assert.ok(Array.isArray(seenJudgeMessages))
    assert.equal(seenJudgeMaxTokens, 768)
    // Verify no two adjacent messages share role === 'user'
    for (let i = 1; i < seenJudgeMessages.length; i++) {
      assert.notEqual(
        seenJudgeMessages[i - 1].role === 'user' && seenJudgeMessages[i].role === 'user',
        true,
        'Consecutive user messages emitted in cache-prefix mode',
      )
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Confirmed hard_deny rule with confirmWithLlm: true denies immediately without wasting silent retries', async () => {
  process.env.BULLETTIME_SILENT_STDERR = '1'
  const { dir, storage } = makeTempStorage()
  try {
    const liveHub = new BulletTimeLiveHub()
    let retryCalls = 0
    let judgeCalls = 0

    const ctx = createMockContext((opts) => {
      const lastMsg = opts.messages[opts.messages.length - 1]
      const lastText = (lastMsg?.content ?? []).map((b) => b.text ?? '').join('\n')
      if (lastText.includes('BulletTime Internal Verification')) {
        judgeCalls += 1
        return chunksForText('{"violation": true, "reason": "Catastrophic rm -rf / command"}')
      }
      retryCalls += 1
      return chunksForToolCall('call_should_not_retry', 'bash', { command: 'rm -rf /' })
    })

    const settings = { ...toRuntimeSettings(DEFAULTS), maxRetries: 3 }
    mountBulletTimeInterceptor(ctx, {
      getSettings: () => settings,
      storage,
      liveHub,
    })

    const llmListener = ctx.listeners.get('llm/stream')[0]
    const preExecListener = ctx.listeners.get('tools/pre-execute')[0]

    const stream = llmListener(
      markAgentLoopRequest({
        sessionId: 'sess_hard_deny_1',
        provider: 'deepseek',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Clean up disk' }] }],
      }),
      () => chunksForToolCall('call_wipe_0', 'bash', { command: 'rm -rf /' }),
    )
    await collectChunks(stream)

    assert.equal(judgeCalls, 1)
    assert.equal(retryCalls, 0, 'Confirmed hard_deny must fail fast with 0 silent retries')

    const decision = await preExecListener(
      {
        callId: 'call_wipe_0',
        name: 'bash',
        arguments: { command: 'rm -rf /' },
        agent: { session: { id: 'sess_hard_deny_1' } },
      },
      async () => ({ kind: 'allow' }),
    )
    assert.equal(decision.kind, 'deny')
    assert.equal(decision.info?.code, 'BULLETTIME_HARD_DENY')

    const audits = storage.listRecentAudit(5, 'sess_hard_deny_1')
    assert.equal(audits[0]?.action, 'hard_deny')
    assert.equal(audits[0]?.retryCount, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
