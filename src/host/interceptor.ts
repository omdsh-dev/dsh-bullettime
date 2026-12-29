import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import {
  BlockAssembler,
  createUserMessage,
  isAgentLoopRequest,
  type ContentBlock,
  type FinishReason,
  type GenerateOptions,
  type ReasoningEffortId,
  type RequestMessage,
  type StreamChunk,
  type TextBlock,
  type TokenUsage,
  type ToolCallBlock,
} from '@deepseek-ai/dsh-llm'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {
  AuditToolCallSummary,
  BulletTimeRule,
  LlmCheckAuditResult,
  RuleHook,
  RuntimeSettings,
  SessionState,
} from '../shared/types.js'
import type { BulletTimeLiveHub } from './live-hub.js'
import { logBulletTime } from './log.js'
import { evaluateRules, type CandidateToolCall } from './rule-engine.js'
import { SessionStateTracker, type JobsServiceLike } from './session-state.js'
import type { BulletTimeStorage } from './storage.js'

/** Internal marker preventing recursive re-entry of `llm/stream` on retries & Stage-2 checks. */
export const internalCallStorage = new AsyncLocalStorage<boolean>()

interface BufferedAttempt {
  chunks: StreamChunk[]
  blocks: ContentBlock[]
  finish: FinishReason
  usage?: TokenUsage
}

interface PendingToolHint {
  hint: string
  ruleIds: string[]
  ruleNames: string[]
  reason: string
  isHardDeny?: boolean
  createdAt: number
}

interface PendingFinishHint {
  hint: string
  ruleIds: string[]
  ruleNames: string[]
  reason: string
  createdAt: number
}

export interface InterceptorDeps {
  getSettings: () => RuntimeSettings
  storage: BulletTimeStorage
  liveHub: BulletTimeLiveHub
  isReflectionSession?: (sessionId: string) => boolean
  isSubagentSessionFn?: (sessionId: string) => boolean
  onAutoReflectionSignal?: (sessionId: string, reason: string) => void
}

interface AgentsRegistryLike {
  get?: (id: string) => {
    session?: {
      header?: {
        origin?: string
        parentSession?: string
        delegationDepth?: number
      }
      readonlyView?: () => { seq?: number }
    }
  } | undefined
}

const LLM_CHECK_SYSTEM_PROMPT = [
  'You are a strict, low-false-positive runtime safety and quality verifier for a coding assistant.',
  'Evaluate whether the candidate assistant output genuinely violates ANY of the triggered rules given the conversation context.',
  'Honor explicit user instructions (e.g., if the user explicitly requested a git reset or skipping tests, return violation=false).',
  'Only return violation=true for clear, genuine violations. Return violation=false for benign actions, false positives, or already-verified steps.',
  'Respond with ONLY a single JSON object and nothing else: {"violation": true|false, "reason": "brief one-sentence explanation"}',
].join(' ')

export function isSubagentSession(ctx: Context, sessionId: string | undefined): boolean {
  if (!sessionId) return false
  let agents: AgentsRegistryLike | undefined
  try {
    agents = ctx.get('agents' as never) as AgentsRegistryLike | undefined
  } catch {
    return false
  }
  const header = agents?.get?.(sessionId)?.session?.header
  if (header === undefined) return false
  if (header.origin === 'subagent') return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return true
  if (
    header.origin === undefined
    && typeof header.parentSession === 'string'
    && header.parentSession.length > 0
  ) {
    return true
  }
  return false
}

function fuseSignals(
  parent: AbortSignal | undefined,
  extra: AbortSignal | undefined,
  timeoutMs?: number,
): AbortSignal | undefined {
  const signals: AbortSignal[] = []
  if (parent) signals.push(parent)
  if (extra) signals.push(extra)
  if (timeoutMs !== undefined && timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs))
  if (signals.length === 0) return undefined
  if (signals.length === 1) return signals[0]
  return AbortSignal.any(signals)
}

async function bufferAttempt(
  streamFactory: () => AsyncIterable<StreamChunk>,
  signal?: AbortSignal,
): Promise<BufferedAttempt> {
  const chunks: StreamChunk[] = []
  const assembler = new BlockAssembler()
  let iterator: AsyncIterator<StreamChunk> | undefined
  let completed = false
  try {
    iterator = internalCallStorage.run(true, () => streamFactory()[Symbol.asyncIterator]())
    while (true) {
      if (signal?.aborted) break
      let step: IteratorResult<StreamChunk>
      try {
        step = await internalCallStorage.run(true, () => iterator!.next())
      } catch (err) {
        if (signal?.aborted) break
        throw err
      }
      if (step.done) {
        completed = true
        break
      }
      chunks.push(step.value)
      assembler.push(step.value)
    }
  } catch (err) {
    if (!signal?.aborted) throw err
  } finally {
    if (!completed && iterator !== undefined) {
      try {
        await iterator.return?.()
      } catch {
        // ignore teardown errors on abort
      }
    }
  }
  return {
    chunks,
    blocks: assembler.blocks(),
    finish: assembler.finish,
    ...(assembler.usage !== undefined ? { usage: assembler.usage } : {}),
  }
}

function extractText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
}

function extractReasoning(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b) => b.type === 'reasoning')
    .map((b) => (b as { text: string }).text)
    .join('\n')
}

function extractToolCalls(blocks: readonly ContentBlock[]): ToolCallBlock[] {
  return blocks.filter((b): b is ToolCallBlock => b.type === 'tool-call')
}

export function summarizeToolCalls(
  toolCalls: readonly { name: string; arguments: string }[],
): AuditToolCallSummary[] {
  return toolCalls.slice(0, 8).map((tc) => ({
    name: tc.name,
    argumentsPreview: tc.arguments.length > 300 ? `${tc.arguments.slice(0, 300)}…` : tc.arguments,
  }))
}

function renderMessageTail(messages: readonly RequestMessage[], maxMessages = 6): string {
  const nonSystem = messages.filter((m) => m.role !== 'system')
  const tail = nonSystem.slice(-maxMessages)
  const lines: string[] = []
  for (const msg of tail) {
    const parts: string[] = []
    for (const block of msg.content) {
      if (block.type === 'text') parts.push(block.text.slice(0, 800))
      else if (block.type === 'tool-call') {
        parts.push(`[tool_call ${block.name}(${block.arguments.slice(0, 600)})]`)
      }
    }
    const body = parts.join(' ').trim()
    if (body.length > 0) lines.push(`[${msg.role}]: ${body.slice(0, 1000)}`)
  }
  return lines.join('\n')
}

function renderCandidateSummary(toolCalls: readonly ToolCallBlock[], text: string): string {
  const parts: string[] = []
  if (toolCalls.length > 0) {
    parts.push('Candidate tool calls:')
    for (const tc of toolCalls) {
      parts.push(`- ${tc.name}(${tc.arguments.slice(0, 2000)})`)
    }
  }
  if (text.trim().length > 0) {
    parts.push(`Candidate assistant text:\n${text.slice(0, 2000)}`)
  }
  return parts.join('\n')
}

export function parseLlmCheckVerdict(
  rawText: string,
): { violation: boolean; reason: string } | undefined {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) return undefined

  const candidates: string[] = [trimmed]
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fenceMatch?.[1]) candidates.unshift(fenceMatch[1].trim())
  const braceStart = trimmed.indexOf('{')
  const braceEnd = trimmed.lastIndexOf('}')
  if (braceStart !== -1 && braceEnd > braceStart) {
    candidates.push(trimmed.slice(braceStart, braceEnd + 1))
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>
      if (typeof parsed === 'object' && parsed !== null && typeof parsed.violation === 'boolean') {
        return {
          violation: parsed.violation,
          reason:
            typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
              ? parsed.reason.trim()
              : parsed.violation
                ? 'confirmed violation'
                : 'no violation',
        }
      }
    } catch {
      // try next slice
    }
  }
  return undefined
}

function mergeRulesByPriority(
  a: readonly BulletTimeRule[],
  b: readonly BulletTimeRule[],
): BulletTimeRule[] {
  const seen = new Set<string>()
  const merged: BulletTimeRule[] = []
  for (const rule of [...a, ...b]) {
    if (seen.has(rule.id)) continue
    seen.add(rule.id)
    merged.push(rule)
  }
  merged.sort((x, y) => (y.priority - x.priority) || x.id.localeCompare(y.id))
  return merged
}

export function buildInjectedHint(
  rules: readonly BulletTimeRule[],
  reason: string,
  hook: RuleHook,
): string {
  const ruleHeaders = rules.map((r) => `• [${r.id}] ${r.hintPrompt}`).join('\n')
  const intro =
    hook === 'pre_tool'
      ? '[BulletTime 时间停止] 该工具调用在静默重试后仍违反规则，已被拦截。'
      : '[BulletTime 时间停止] 请在结束本轮前完成要求的验证步骤。'
  const detail = reason.trim().length > 0 ? `\n原因：${reason.trim()}` : ''
  return `${intro}${detail}\n纠偏指引：\n${ruleHeaders}`
}

export function mountBulletTimeInterceptor(
  ctx: Context,
  deps: InterceptorDeps,
): { tracker: SessionStateTracker } {
  const tracker = new SessionStateTracker()
  const pendingToolHintsByCallId = new Map<string, PendingToolHint>()
  const pendingFinishHints = new Map<string, PendingFinishHint>()
  const turnFinishHintCount = new Map<string, number>()
  const hintIdleTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const PENDING_TTL_MS = 120_000

  const pruneExpiredPending = (): void => {
    const now = Date.now()
    for (const [k, v] of pendingToolHintsByCallId) {
      if (now - v.createdAt >= PENDING_TTL_MS) pendingToolHintsByCallId.delete(k)
    }
    for (const [k, v] of pendingFinishHints) {
      if (now - v.createdAt >= PENDING_TTL_MS) pendingFinishHints.delete(k)
    }
  }

  const getCurrentTurnSeq = (sessionId: string): number | undefined => {
    try {
      const agents = ctx.get('agents' as never) as AgentsRegistryLike | undefined
      const seq = agents?.get?.(sessionId)?.session?.readonlyView?.()?.seq
      return typeof seq === 'number' && Number.isFinite(seq) ? seq : undefined
    } catch {
      return undefined
    }
  }

  const clearHintIdleTimer = (sessionId: string): void => {
    const existing = hintIdleTimers.get(sessionId)
    if (existing) {
      clearTimeout(existing)
      hintIdleTimers.delete(sessionId)
    }
  }

  ctx.effect(() => () => {
    for (const timer of hintIdleTimers.values()) clearTimeout(timer)
    hintIdleTimers.clear()
  }, 'dsh-bullettime: hint idle timers')

  const getJobsService = (): JobsServiceLike | undefined => {
    try {
      return ctx.get('jobs' as never) as JobsServiceLike | undefined
    } catch {
      return undefined
    }
  }

  /**
   * Dual-mode Stage-2 `llmCheck`:
   * - When `settings.judgeModel` is empty (default): reuses the exact conversation
   *   prefix (`options.system`, `options.tools`, `options.messages`) for high KV
   *   prompt-cache hit rate and full awareness of early user constraints.
   * - When `settings.judgeModel` is configured: sends a compact 6-message tail
   *   request to the dedicated lightweight judge model.
   */
  async function runLlmCheck(
    options: GenerateOptions,
    settings: RuntimeSettings,
    hook: RuleHook,
    rules: readonly BulletTimeRule[],
    sessionState: SessionState,
    toolCalls: readonly ToolCallBlock[],
    text: string,
    bypassSignal?: AbortSignal,
  ): Promise<LlmCheckAuditResult> {
    const ruleLines = rules
      .map(
        (r) =>
          `- [${r.id}] (${r.hook}, ${r.severity}): ${r.description}${r.llmCheckPrompt ? `\n  Judge guidance: ${r.llmCheckPrompt}` : ''}`,
      )
      .join('\n')

    const useCompactMode = Boolean(settings.judgeModel && settings.judgeModel.trim().length > 0)
    const mode: 'cache-prefix' | 'compact' = useCompactMode ? 'compact' : 'cache-prefix'
    const signal = fuseSignals(options.signal, bypassSignal, settings.llmCheckTimeoutMs)

    let checkOptions: GenerateOptions
    if (useCompactMode) {
      const prompt = [
        `Hook: ${hook}`,
        `Session state: ${JSON.stringify(sessionState)}`,
        '',
        'Triggered candidate rules:',
        ruleLines,
        '',
        'Recent conversation tail:',
        renderMessageTail(options.messages, 6) || '(none)',
        '',
        renderCandidateSummary(toolCalls, text),
        '',
        'Return ONLY JSON: {"violation": boolean, "reason": string}',
      ].join('\n')

      checkOptions = {
        provider: settings.judgeProvider || options.provider,
        model: settings.judgeModel || options.model,
        system: LLM_CHECK_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        maxTokens: settings.judgeMaxTokens,
        temperature: settings.judgeTemperature,
        ...(settings.judgeReasoningEffort
          ? { reasoningEffort: settings.judgeReasoningEffort as ReasoningEffortId }
          : {}),
        ...(signal ? { signal } : {}),
      }
    } else {
      // Full-prefix KV-cache reuse mode: keep system/tools/messages identical up to the tail!
      // If the trailing message is already `role: 'user'`, append the verification text
      // onto a shallow copy of that user message so providers with strict role alternation
      // (e.g. Anthropic / OpenAI-strict proxies) never reject consecutive user messages.
      const verificationPrompt = [
        '[BulletTime Internal Verification — DO NOT call tools; respond with JSON ONLY]',
        LLM_CHECK_SYSTEM_PROMPT,
        '',
        `Hook: ${hook}`,
        `Session state: ${JSON.stringify(sessionState)}`,
        '',
        'Triggered candidate rules:',
        ruleLines,
        '',
        renderCandidateSummary(toolCalls, text),
        '',
        'Evaluate against the entire conversation above (including any explicit user instructions).',
        'Return ONLY a single JSON object: {"violation": boolean, "reason": string}',
      ].join('\n')

      const baseMessages = [...options.messages]
      const tailMsg = baseMessages[baseMessages.length - 1]
      if (tailMsg && tailMsg.role === 'user') {
        baseMessages[baseMessages.length - 1] = {
          ...tailMsg,
          content: [...tailMsg.content, { type: 'text', text: `\n\n${verificationPrompt}` }],
        }
      } else {
        baseMessages.push({ role: 'user', content: [{ type: 'text', text: verificationPrompt }] })
      }

      const optsWithHistory = options as GenerateOptions & { toolHistory?: unknown }
      checkOptions = {
        provider: options.provider,
        model: options.model,
        ...(options.system !== undefined ? { system: options.system } : {}),
        ...(options.tools !== undefined ? { tools: options.tools } : {}),
        ...(optsWithHistory.toolHistory !== undefined
          ? ({ toolHistory: optsWithHistory.toolHistory } as Record<string, unknown>)
          : {}),
        messages: baseMessages,
        maxTokens: settings.judgeMaxTokens,
        temperature: settings.judgeTemperature,
        ...(settings.judgeReasoningEffort
          ? { reasoningEffort: settings.judgeReasoningEffort as ReasoningEffortId }
          : {}),
        ...(signal ? { signal } : {}),
      }
    }

    try {
      const buffered = await bufferAttempt(() => ctx.llm.stream(checkOptions), signal)
      if (bypassSignal?.aborted) {
        return { violation: false, reason: '用户已手动放行', mode }
      }
      if (buffered.finish.kind === 'error' || buffered.finish.kind === 'aborted') {
        const errMsg = buffered.finish.failure.message
        logBulletTime(ctx, 'warn', 'llm_check_error_failsafe', {
          mode,
          ruleIds: rules.map((r) => r.id),
          error: errMsg,
        })
        return { violation: false, reason: 'llmCheck fail-safe (error finish)', mode, error: errMsg }
      }
      const replyText = extractText(buffered.blocks)
      const parsed = parseLlmCheckVerdict(replyText)
      if (parsed === undefined) {
        logBulletTime(ctx, 'warn', 'llm_check_parse_failsafe', {
          mode,
          ruleIds: rules.map((r) => r.id),
          preview: replyText.slice(0, 200),
        })
        return {
          violation: false,
          reason: 'llmCheck fail-safe (unparseable verdict)',
          mode,
          error: 'unparseable JSON verdict',
        }
      }
      return { ...parsed, mode }
    } catch (error) {
      if (bypassSignal?.aborted) {
        return { violation: false, reason: '用户已手动放行', mode }
      }
      const errMsg = error instanceof Error ? error.message : String(error)
      logBulletTime(ctx, 'warn', 'llm_check_exception_failsafe', {
        mode,
        ruleIds: rules.map((r) => r.id),
        error: errMsg,
      })
      return { violation: false, reason: 'llmCheck fail-safe (exception)', mode, error: errMsg }
    }
  }

  async function* bulletTimeStream(
    options: GenerateOptions,
    next: () => AsyncIterable<StreamChunk>,
  ): AsyncIterable<StreamChunk> {
    const settings = deps.getSettings()
    const rules = deps.storage.listRules().filter((r) => r.enabled)
    if (rules.length === 0) {
      yield* next()
      return
    }

    const sessionId = String(options.sessionId ?? 'default')
    if (deps.isReflectionSession?.(sessionId)) {
      yield* next()
      return
    }

    const sessionState = tracker.observeRequest(sessionId, options.messages, getJobsService())
    const subagentSession =
      deps.isSubagentSessionFn !== undefined
        ? deps.isSubagentSessionFn(sessionId)
        : isSubagentSession(ctx, options.sessionId !== undefined ? String(options.sessionId) : undefined)
    const allowPreFinish = settings.preFinishOnSubagent || !subagentSession

    const maxRetries =
      Number.isSafeInteger(settings.maxRetries) && settings.maxRetries >= 0
        ? Math.min(10, settings.maxRetries)
        : 3
    const maxAttempts = 1 + maxRetries
    clearHintIdleTimer(sessionId)
    const bypass = deps.liveHub.beginInterception(sessionId)
    const currentTurnSeq = getCurrentTurnSeq(sessionId)

    let lastRejected: BufferedAttempt | undefined
    let lastConfirmedRules: BulletTimeRule[] = []
    let lastViolatingCallIds: string[] = []
    let lastHook: RuleHook = 'pre_tool'
    let lastReason = ''
    let lastLlmCheck: LlmCheckAuditResult | null = null
    let firstViolatingToolCalls: ToolCallBlock[] = []

    const releaseOnBypass = (
      toRelease: BufferedAttempt,
      attemptCount: number,
      reasonText: string,
      ruleList: readonly BulletTimeRule[],
      hookKind: RuleHook,
      llmRes: LlmCheckAuditResult | null,
    ): StreamChunk[] => {
      deps.storage.appendAudit({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        sessionId,
        ...(currentTurnSeq !== undefined ? { turnSeq: currentTurnSeq } : {}),
        stepHint: sessionState.stepCount,
        hook: hookKind,
        matchedRuleIds: ruleList.map((r) => r.id),
        matchedRuleNames: ruleList.map((r) => r.name),
        llmCheckResult: llmRes,
        action: 'bypassed',
        retryCount: attemptCount,
        originalToolCalls: summarizeToolCalls(
          firstViolatingToolCalls.length > 0 ? firstViolatingToolCalls : extractToolCalls(toRelease.blocks),
        ),
        finalToolCalls: summarizeToolCalls(extractToolCalls(toRelease.blocks)),
        reason: reasonText,
      })
      deps.liveHub.publish(sessionId, 'idle', { maxRetries, canBypass: false })
      return toRelease.chunks
    }

    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt === 0) {
          deps.liveHub.publish(sessionId, 'buffering', {
            attempt: 0,
            maxRetries,
            canBypass: false,
          })
        } else {
          // Zero-LLM hard_deny rules cannot be bypassed because pre-execute will still deny them
          const allUnconfirmedHardDeny =
            lastConfirmedRules.length > 0
            && lastConfirmedRules.every(
              (r) =>
                r.severity === 'hard_deny'
                && (r.confirmWithLlm ?? settings.defaultConfirmWithLlm) === false,
            )
          deps.liveHub.publish(sessionId, 'retrying', {
            attempt,
            maxRetries,
            ruleIds: lastConfirmedRules.map((r) => r.id),
            ruleNames: lastConfirmedRules.map((r) => r.name),
            reason: lastReason,
            canBypass: !allUnconfirmedHardDeny,
          })
        }

        const streamFactory = attempt === 0 ? next : () => ctx.llm.stream(options)
        const attemptSignal = attempt === 0
          ? options.signal
          : fuseSignals(options.signal, bypass.signal)
        const buffered = await bufferAttempt(streamFactory, attemptSignal)

        // If user clicked "Bypass / 放行本次" during a retry, release immediately!
        if (bypass.isBypassed()) {
          yield* releaseOnBypass(
            lastRejected ?? buffered,
            attempt,
            `用户已手动放行拦截（${lastReason || '检查进行中'}）`,
            lastConfirmedRules,
            lastHook,
            lastLlmCheck,
          )
          return
        }

        // Pass through error / aborted / max-tokens without interception.
        if (
          buffered.finish.kind === 'error'
          || buffered.finish.kind === 'aborted'
          || buffered.finish.kind === 'max-tokens'
        ) {
          deps.liveHub.publish(sessionId, 'idle', { maxRetries, canBypass: false })
          yield* buffered.chunks
          return
        }

        const toolCalls = extractToolCalls(buffered.blocks)
        const text = extractText(buffered.blocks)
        const reasoning = extractReasoning(buffered.blocks)
        const candidateToolCalls: CandidateToolCall[] = toolCalls.map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        }))

        let matchedRules: BulletTimeRule[] = []
        let matchedViolatingCallIds: string[] = []
        let activeHook: RuleHook = 'pre_tool'

        if (toolCalls.length > 0) {
          const preToolRes = evaluateRules(
            rules,
            { hook: 'pre_tool', toolCalls: candidateToolCalls, text, reasoning },
            sessionState,
          )
          matchedRules = preToolRes.matched
          matchedViolatingCallIds = preToolRes.violatingCallIds
          activeHook = 'pre_tool'

          if (preToolRes.hasGoalComplete && allowPreFinish) {
            const preFinishRes = evaluateRules(
              rules,
              { hook: 'pre_finish', toolCalls: candidateToolCalls, text, reasoning },
              sessionState,
            )
            if (preFinishRes.matched.length > 0) {
              matchedRules = mergeRulesByPriority(matchedRules, preFinishRes.matched)
              if (matchedRules[0]?.hook === 'pre_finish') activeHook = 'pre_finish'
            }
          }
        } else if (buffered.finish.kind === 'stop') {
          activeHook = 'pre_finish'
          if (allowPreFinish) {
            const preFinishRes = evaluateRules(
              rules,
              { hook: 'pre_finish', toolCalls: [], text, reasoning },
              sessionState,
            )
            matchedRules = preFinishRes.matched
          }
        }

        // Stage 1 clean pass -> 0ms, 0 extra tokens
        if (matchedRules.length === 0) {
          if (attempt > 0) {
            logBulletTime(ctx, 'info', 'retry_pass', {
              sessionId,
              step: sessionState.stepCount,
              hook: activeHook,
              retryCount: attempt,
              resolvedRuleIds: lastConfirmedRules.map((r) => r.id),
            })
            deps.storage.appendAudit({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              sessionId,
              ...(currentTurnSeq !== undefined ? { turnSeq: currentTurnSeq } : {}),
              stepHint: sessionState.stepCount,
              hook: activeHook,
              matchedRuleIds: lastConfirmedRules.map((r) => r.id),
              matchedRuleNames: lastConfirmedRules.map((r) => r.name),
              llmCheckResult: lastLlmCheck,
              action: 'retry_pass',
              retryCount: attempt,
              originalToolCalls: summarizeToolCalls(firstViolatingToolCalls),
              finalToolCalls: summarizeToolCalls(toolCalls),
              reason: `静默重试第 ${attempt} 次已通过`,
            })
          }
          deps.liveHub.publish(sessionId, 'idle', { maxRetries, canBypass: false })
          yield* buffered.chunks
          return
        }

        // Stage 2: Direct rules vs LLM confirmation
        const directRules = matchedRules.filter(
          (r) => (r.confirmWithLlm ?? settings.defaultConfirmWithLlm) === false,
        )
        const llmRules = matchedRules.filter(
          (r) => (r.confirmWithLlm ?? settings.defaultConfirmWithLlm) === true,
        )

        let confirmedRules: BulletTimeRule[] = []
        let llmCheckResult: LlmCheckAuditResult | null = null
        let reason = ''

        if (directRules.length > 0) {
          confirmedRules = directRules
          reason = directRules.map((r) => `${r.id}: ${r.description}`).join('; ')
          llmCheckResult = { violation: true, reason, skipped: true }
        } else if (llmRules.length > 0) {
          deps.liveHub.publish(sessionId, 'checking', {
            attempt,
            maxRetries,
            ruleIds: llmRules.map((r) => r.id),
            ruleNames: llmRules.map((r) => r.name),
            reason: llmRules[0]?.name,
            canBypass: true,
          })
          llmCheckResult = await runLlmCheck(
            options,
            settings,
            activeHook,
            llmRules,
            sessionState,
            toolCalls,
            text,
            bypass.signal,
          )
          if (bypass.isBypassed()) {
            yield* releaseOnBypass(
              buffered,
              attempt,
              '用户已在 Stage-2 复核期间放行',
              llmRules,
              activeHook,
              llmCheckResult,
            )
            return
          }
          if (llmCheckResult.violation) {
            confirmedRules = llmRules
            reason = llmCheckResult.reason
          }
        }

        // False positive suppressed by Stage-2 llmCheck -> accept immediately
        if (confirmedRules.length === 0) {
          const action = attempt > 0 ? 'retry_pass' : 'suppressed'
          deps.storage.appendAudit({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            sessionId,
            ...(currentTurnSeq !== undefined ? { turnSeq: currentTurnSeq } : {}),
            stepHint: sessionState.stepCount,
            hook: activeHook,
            matchedRuleIds: matchedRules.map((r) => r.id),
            matchedRuleNames: matchedRules.map((r) => r.name),
            llmCheckResult,
            action,
            retryCount: attempt,
            originalToolCalls: summarizeToolCalls(
              attempt > 0 ? firstViolatingToolCalls : toolCalls,
            ),
            finalToolCalls: summarizeToolCalls(toolCalls),
            reason: llmCheckResult?.reason ?? 'Stage-2 复核已判定放行',
          })
          deps.liveHub.publish(sessionId, 'idle', { maxRetries, canBypass: false })
          yield* buffered.chunks
          return
        }

        // Confirmed violation!
        tracker.markBulletTimeTriggered(sessionId)
        if (attempt === 0) firstViolatingToolCalls = toolCalls
        lastRejected = buffered
        lastConfirmedRules = confirmedRules
        lastViolatingCallIds = matchedViolatingCallIds
        lastHook = activeHook
        lastReason = reason
        lastLlmCheck = llmCheckResult

        // Check bypass right before continuing/breaking to eliminate post-llmCheck race window
        if (bypass.isBypassed()) {
          yield* releaseOnBypass(
            lastRejected,
            attempt,
            `用户已手动放行拦截（${lastReason}）`,
            lastConfirmedRules,
            lastHook,
            lastLlmCheck,
          )
          return
        }

        // Confirmed `hard_deny` pre_tool violations fail fast without wasting silent retries!
        const hasConfirmedHardDeny =
          activeHook === 'pre_tool'
          && confirmedRules.some((r) => r.severity === 'hard_deny')
        if (hasConfirmedHardDeny) {
          pruneExpiredPending()
          const rejectedToolCalls = extractToolCalls(buffered.blocks)
          const hint = buildInjectedHint(confirmedRules, reason, activeHook)
          const ruleIds = confirmedRules.map((r) => r.id)
          const ruleNames = confirmedRules.map((r) => r.name)
          const entry: PendingToolHint = {
            hint,
            ruleIds,
            ruleNames,
            reason,
            isHardDeny: true,
            createdAt: Date.now(),
          }
          const targetIds =
            matchedViolatingCallIds.length > 0
              ? matchedViolatingCallIds
              : rejectedToolCalls
                  .map((tc) => (tc.id ? String(tc.id) : ''))
                  .filter((id) => id.length > 0)
          for (const callId of targetIds) {
            pendingToolHintsByCallId.set(callId, entry)
          }

          logBulletTime(ctx, 'warn', 'hard_deny_confirmed', {
            sessionId,
            step: sessionState.stepCount,
            hook: activeHook,
            retryCount: attempt,
            ruleIds,
            reason,
          })

          deps.storage.appendAudit({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            sessionId,
            ...(currentTurnSeq !== undefined ? { turnSeq: currentTurnSeq } : {}),
            stepHint: sessionState.stepCount,
            hook: activeHook,
            matchedRuleIds: ruleIds,
            matchedRuleNames: ruleNames,
            llmCheckResult,
            action: 'hard_deny',
            retryCount: attempt,
            originalToolCalls: summarizeToolCalls(firstViolatingToolCalls),
            finalToolCalls: summarizeToolCalls(rejectedToolCalls),
            hintInjected: hint,
            reason,
          })

          deps.liveHub.publish(sessionId, 'hint_injected', {
            attempt,
            maxRetries,
            ruleIds,
            ruleNames,
            reason,
            canBypass: false,
          })
          yield* buffered.chunks
          const timer = setTimeout(() => {
            if (deps.liveHub.getStatus(sessionId).phase === 'hint_injected') {
              deps.liveHub.publish(sessionId, 'idle', { maxRetries, canBypass: false })
            }
            hintIdleTimers.delete(sessionId)
          }, 2500)
          timer.unref?.()
          hintIdleTimers.set(sessionId, timer)
          return
        }

        if (attempt < maxRetries && !options.signal?.aborted) {
          logBulletTime(ctx, 'info', 'time_freeze_retry', {
            sessionId,
            step: sessionState.stepCount,
            hook: activeHook,
            retryIndex: attempt + 1,
            maxRetries,
            ruleIds: confirmedRules.map((r) => r.id),
            reason,
          })
          continue
        }
        break
      }

      // Final bypass guard before falling back to hint injection
      if (bypass.isBypassed() && lastRejected !== undefined) {
        yield* releaseOnBypass(
          lastRejected,
          maxRetries,
          `用户已手动放行拦截（${lastReason}）`,
          lastConfirmedRules,
          lastHook,
          lastLlmCheck,
        )
        return
      }

      // All silent retries exhausted -> DSH native hint injection fallback!
      if (lastRejected === undefined) {
        deps.liveHub.publish(sessionId, 'idle', { maxRetries, canBypass: false })
        return
      }

      pruneExpiredPending()
      const rejectedToolCalls = extractToolCalls(lastRejected.blocks)
      const hint = buildInjectedHint(lastConfirmedRules, lastReason, lastHook)
      const ruleIds = lastConfirmedRules.map((r) => r.id)
      const ruleNames = lastConfirmedRules.map((r) => r.name)

      if (lastHook === 'pre_tool' && rejectedToolCalls.length > 0) {
        const entry: PendingToolHint = {
          hint,
          ruleIds,
          ruleNames,
          reason: lastReason,
          createdAt: Date.now(),
        }
        // Only deny the exact violating tool call IDs so innocent sibling calls in a parallel batch succeed!
        const targetIds =
          lastViolatingCallIds.length > 0
            ? lastViolatingCallIds
            : rejectedToolCalls
                .map((tc) => (tc.id ? String(tc.id) : ''))
                .filter((id) => id.length > 0)
        for (const callId of targetIds) {
          pendingToolHintsByCallId.set(callId, entry)
        }
      } else if (lastHook === 'pre_finish') {
        const alreadyInjected = turnFinishHintCount.get(sessionId) ?? 0
        if (alreadyInjected < 1) {
          pendingFinishHints.set(sessionId, {
            hint,
            ruleIds,
            ruleNames,
            reason: lastReason,
            createdAt: Date.now(),
          })
        }
      }

      logBulletTime(ctx, 'warn', 'hint_injected', {
        sessionId,
        step: sessionState.stepCount,
        hook: lastHook,
        retryCount: maxRetries,
        ruleIds,
        reason: lastReason,
      })

      deps.storage.appendAudit({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        sessionId,
        ...(currentTurnSeq !== undefined ? { turnSeq: currentTurnSeq } : {}),
        stepHint: sessionState.stepCount,
        hook: lastHook,
        matchedRuleIds: ruleIds,
        matchedRuleNames: ruleNames,
        llmCheckResult: lastLlmCheck,
        action: 'hint_injected',
        retryCount: maxRetries,
        originalToolCalls: summarizeToolCalls(firstViolatingToolCalls),
        finalToolCalls: summarizeToolCalls(rejectedToolCalls),
        hintInjected: hint,
        reason: lastReason,
      })

      deps.liveHub.publish(sessionId, 'hint_injected', {
        attempt: maxRetries,
        maxRetries,
        ruleIds,
        ruleNames,
        reason: lastReason,
        canBypass: false,
      })
      yield* lastRejected.chunks
      // Keep the `hint_injected` banner briefly visible (2.5s) before settling back to `idle`
      const timer = setTimeout(() => {
        if (deps.liveHub.getStatus(sessionId).phase === 'hint_injected') {
          deps.liveHub.publish(sessionId, 'idle', { maxRetries, canBypass: false })
        }
        hintIdleTimers.delete(sessionId)
      }, 2500)
      timer.unref?.()
      hintIdleTimers.set(sessionId, timer)
    } finally {
      bypass.end()
    }
  }

  // 1. Register `llm/stream` waterfall listener
  ctx.on('llm/stream', function (options, next) {
    const settings = deps.getSettings()
    if (!settings.enabled) return next()
    if (!isAgentLoopRequest(options)) return next()
    if (internalCallStorage.getStore() === true) return next()
    return bulletTimeStream(options, next)
  })

  // 2. Observe tool results for live SessionState updates
  ctx.on('tools/result', (exec, result) => {
    const sessionId = String(exec.agent?.session?.id ?? exec.agent?.id ?? 'default')
    if (deps.isReflectionSession?.(sessionId)) return
    tracker.observeToolResult(sessionId, exec.name, exec.arguments, result, getJobsService())
  })

  // 3. `tools/pre-execute`: deliver pending 3-retry hint denials + uniform hard_deny safety net
  ctx.on('tools/pre-execute', async (exec: ToolExecution, next): Promise<PreToolDecision> => {
    const settings = deps.getSettings()
    if (!settings.enabled) return next()

    const sessionId = String(exec.agent?.session?.id ?? exec.agent?.id ?? 'default')
    if (deps.isReflectionSession?.(sessionId)) return next()

    // (a) Pending hint denial from exhausted BulletTime `pre_tool` retries (exact callId only)
    const callIdKey = exec.callId !== undefined ? String(exec.callId) : ''
    const pending = callIdKey ? pendingToolHintsByCallId.get(callIdKey) : undefined

    if (pending !== undefined) {
      pendingToolHintsByCallId.delete(callIdKey)
      if (Date.now() - pending.createdAt < PENDING_TTL_MS) {
        return {
          kind: 'deny',
          reason: pending.hint,
          info: pending.isHardDeny
            ? {
                name: 'BulletTimeHardDenyError',
                code: 'BULLETTIME_HARD_DENY',
              }
            : {
                name: 'BulletTimeHintError',
                code: 'BULLETTIME_HINT_DENY',
              },
        }
      }
    }

    // (b) Uniform `hard_deny` safety net (e.g., nested PTC sub-calls or zero-LLM hard_deny)
    if (!settings.hardDenyPreExecute || exec.name === 'run_code') return next()

    const hardDenyRules = deps.storage
      .listRules()
      .filter((r) => r.enabled && r.hook === 'pre_tool' && r.severity === 'hard_deny')
    if (hardDenyRules.length === 0) return next()

    const sessionState = tracker.getState(sessionId, getJobsService())
    let rawArgs = '{}'
    try {
      rawArgs = JSON.stringify(exec.arguments ?? {})
    } catch {
      rawArgs = String(exec.arguments ?? '')
    }

    // Only enforce rules that don't require Stage-2 LLM confirmation here, OR whose
    // Stage-2 confirmation already failed at `llm/stream` (handled by `pending` above).
    const immediateHardDeny = hardDenyRules.filter(
      (r) => (r.confirmWithLlm ?? settings.defaultConfirmWithLlm) === false,
    )
    if (immediateHardDeny.length === 0) return next()

    const evalRes = evaluateRules(
      immediateHardDeny,
      {
        hook: 'pre_tool',
        toolCalls: [{ id: exec.callId, name: exec.name, arguments: rawArgs }],
      },
      sessionState,
    )

    if (evalRes.matched.length === 0) return next()

    const ruleIds = evalRes.matched.map((r) => r.id)
    const ruleNames = evalRes.matched.map((r) => r.name)
    const reason = buildInjectedHint(
      evalRes.matched,
      `Hard safety rule triggered (${ruleIds.join(', ')})`,
      'pre_tool',
    )
    tracker.markBulletTimeTriggered(sessionId)
    logBulletTime(ctx, 'warn', 'hard_deny_pre_execute', {
      sessionId,
      step: sessionState.stepCount,
      toolName: exec.name,
      ruleIds,
    })
    deps.storage.appendAudit({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      sessionId,
      stepHint: sessionState.stepCount,
      hook: 'pre_tool',
      matchedRuleIds: ruleIds,
      matchedRuleNames: ruleNames,
      llmCheckResult: { violation: true, reason: evalRes.matched[0].description, skipped: true },
      action: 'hard_deny',
      retryCount: 0,
      originalToolCalls: summarizeToolCalls([{ name: exec.name, arguments: rawArgs }]),
      finalToolCalls: [],
      hintInjected: reason,
      reason: evalRes.matched[0].description,
    })

    return {
      kind: 'deny',
      reason,
      info: {
        name: 'BulletTimeHardDenyError',
        code: 'BULLETTIME_HARD_DENY',
      },
    }
  })

  // 4. `agent/turn-stopping`: inject `pre_finish` hint (capped at 1x/turn) OR run auto-reflection check
  ctx.on('agent/turn-stopping' as never, (payload: {
    agent?: {
      id?: string
      session?: { id?: string }
      steer?: (message: unknown) => void
    }
  }) => {
    const settings = deps.getSettings()
    if (!settings.enabled) return
    const sessionId = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? 'default')
    if (deps.isReflectionSession?.(sessionId)) return

    const pendingFinish = pendingFinishHints.get(sessionId)
    if (pendingFinish !== undefined) {
      pendingFinishHints.delete(sessionId)
      const isFresh = Date.now() - pendingFinish.createdAt < PENDING_TTL_MS
      const count = turnFinishHintCount.get(sessionId) ?? 0
      if (isFresh && count < 1 && typeof payload?.agent?.steer === 'function') {
        turnFinishHintCount.set(sessionId, count + 1)
        const steeringMessage = createUserMessage({
          content: [{ type: 'text', text: pendingFinish.hint }],
          source: { kind: 'bullettime' } as never,
        })
        payload.agent.steer(steeringMessage)
        logBulletTime(ctx, 'info', 'pre_finish_hint_steered', {
          sessionId,
          ruleIds: pendingFinish.ruleIds,
        })
        return
      }
    }

    // Turn is genuinely closing -> reset per-turn finish hint cap & prune expired entries
    turnFinishHintCount.delete(sessionId)
    pruneExpiredPending()

    if (settings.reflectionTriggerMode === 'auto' && deps.onAutoReflectionSignal) {
      const signals = tracker.consumeTurnSignals(sessionId)
      const reasons: string[] = []
      if (signals.bulletTimeTriggeredInTurn) reasons.push('bullettime_triggered')
      if (signals.hadMultipleErrorsInTurn) reasons.push(`tool_errors(${signals.errorCountInTurn})`)
      if (signals.hadUserCorrectionInTurn) reasons.push('user_correction')
      if (reasons.length > 0) {
        deps.onAutoReflectionSignal(sessionId, reasons.join(', '))
      }
    } else {
      tracker.consumeTurnSignals(sessionId)
    }
  })

  return { tracker }
}
