import type { RequestMessage, ToolCallBlock } from '@deepseek-ai/dsh-llm'
import type { SessionState } from '../shared/types.js'
import {
  createDefaultSessionState,
  extractBashModifiedPaths,
  extractPatchFilePaths,
  extractPtcCalls,
  extractToolFilePaths,
  normalizeFilePath,
} from './rule-engine.js'

const FILE_MODIFY_TOOLS = new Set([
  'edit', 'write', 'write_file', 'edit_file', 'str_replace_editor',
  'str_replace', 'apply_patch', 'patch', 'create_file', 'multi_edit',
  'notebook_edit',
])

const FILE_WRITE_TOOLS = new Set(['write', 'write_file', 'create_file'])
const BG_START_TOOLS = new Set(['start_job'])
const BG_WAIT_OR_STOP_TOOLS = new Set([
  'wait_job', 'job_wait', 'stop_job', 'kill_job', 'job_kill',
])

const VERIFY_COMMAND_RE =
  /(?:^|[;&|]\s*|\s)(?:pytest|py\.test|python3?\s+-m\s+(?:pytest|unittest)|unittest|tox|nox|cargo\s+(?:test|check|clippy|build|nextest)|(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|build|typecheck|lint|check))|vitest|jest|mocha|node\s+--test|\btsc\b|go\s+(?:test|build|vet)|make\s+(?:test|check)|ctest|mvn\s+test|\.?\/?gradlew?\s+test|bazel\s+test|rspec|phpunit|dotnet\s+test|mypy|ruff\s+check|flake8|eslint|biome\s+check)\b/i

const FILE_MOD_BASH_RE =
  /(?:\bsed\s+-i\b|\bperl\s+-[a-zA-Z]*i|\bgit\s+apply\b|\bpatch\s+-p|\btee\s+(?!\/dev\/null\b|\/tmp\/)|\b(?:mv|cp)\s+[^\n]+|(?:cat|echo|printf)\b[^\n]*[^2&]>\s*(?!\/dev\/null\b|\/tmp\/)[^\s&;|]+)/i

const COMMAND_FAILURE_TEXT_RE =
  /(?:\[exit code:\s*[1-9]\d*\]|\[killed by signal:|\[timed out after|\bcode run failed \(|Traceback \(most recent call last\):|\btest result:\s*FAILED\b|\bAssertionError\b|\bSyntaxError:|npm ERR!|\berror\[E\d+\]|^\s*FAILED\b|\b\d+\s+failed\b)/im

const BG_STARTED_TEXT_RE =
  /(?:started background job\s+(\S+)|moved to background job\s+(\S+)\])/i

const BG_FINISHED_TEXT_RE =
  /(?:background job\s+(\S+)\b[^\n]*\bfinished\b|\[status:\s*(?:completed|killed|failed|exited|done|stopped)\b|requested cancellation of job\s+(\S+)|job\s+(\S+)\s+had already finished)/i

const JOB_OUTPUT_DONE_RE =
  /(?:\[status:\s*(?:completed|killed|failed|exited|done|stopped)\b|\bexit\s*code[:\s]+\d+)/i

const TEST_FILE_RE =
  /(?:^|\/)(?:tests?|__tests__|specs?)\/|(?:^|\/)test_[^/]+\.py$|\.(?:test|spec)\.[a-z0-9]+$|_test\.(?:go|rs|py|ts|js)$/i

const TEMP_FILE_RE =
  /(?:^|\/)(?:debug|tmp|temp|scratch|repro|probe|check_tmp|test_tmp)[^/]*\.(?:py|js|ts|mjs|sh|txt|log|json)$|\.(?:bak|orig|tmp)$/i

const SYSTEM_TEMP_DIR_RE = /^\/(?:var\/)?tmp(?:\/|$)/i

const USER_CORRECTION_RE =
  /(?:不对|不要这样|别再|搞错了|不是这个意思|不要改|别改|下次记住|记住不要|以后不要|don'?t\s+do\s+that|stop\s+doing|never\s+(?:do|run|edit|touch)|you\s+broke|that'?s\s+wrong|wrong\s+approach|please\s+remember\s+not\s+to)/i

const SEARCH_LIKE_TOOLS = new Set([
  'grep', 'search', 'glob', 'find', 'ripgrep', 'rg', 'list_dir', 'ls',
])

const FILE_TARGET_TOOLS = new Set([
  'edit', 'edit_file', 'write', 'write_file', 'str_replace_editor',
  'str_replace', 'create_file', 'multi_edit', 'delete_file',
  'apply_patch', 'patch', 'notebook_edit',
])

export interface JobsServiceLike {
  list(owner?: string): readonly {
    id?: string
    owner?: string
    status: string
  }[]
}

export interface TurnReflectionSignals {
  bulletTimeTriggeredInTurn: boolean
  hadMultipleErrorsInTurn: boolean
  hadUserCorrectionInTurn: boolean
  errorCountInTurn: number
}

interface ToolCallMeta {
  name: string
  command?: string
  isVerify?: boolean
  isBashOrRunCode: boolean
  isJobOutput: boolean
  jobIds: string[]
  alreadyClearedJob: boolean
}

interface CanonicalSnapshot {
  state: SessionState
  activeJobCount: number
  activeJobIds: Set<string>
  tempFiles: Set<string>
  lastTurnSignature?: string
  lastTurnAllowJaccard: boolean
}

interface TrackedSession {
  state: SessionState
  processedCount: number
  lastMessageId?: string
  activeJobCount: number
  activeJobIds: Set<string>
  tempFiles: Set<string>
  lastTurnSignature?: string
  lastTurnAllowJaccard: boolean
  toolCallById: Map<string, ToolCallMeta>
  liveDirty: boolean
  canonical?: CanonicalSnapshot
  signals: TurnReflectionSignals
}

function cleanJobId(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const cleaned = raw.trim().replace(/[,.;:\])]+$/, '')
  return cleaned.length > 0 ? cleaned : undefined
}

function safeParseArgs(raw: string): Record<string, unknown> | undefined {
  if (!raw || raw.trim().length === 0) return undefined
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore invalid JSON
  }
  return undefined
}

function messageText(msg: RequestMessage): string {
  const parts: string[] = []
  for (const block of msg.content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('\n')
}

function isVerifyCommand(command: string): boolean {
  return VERIFY_COMMAND_RE.test(command)
}

function isFileModifyingBash(command: string): boolean {
  if (isVerifyCommand(command)) return false
  return FILE_MOD_BASH_RE.test(command)
}

function isWorkspaceTempFile(rawPath: string): boolean {
  const trimmed = rawPath.trim()
  if (!trimmed || SYSTEM_TEMP_DIR_RE.test(trimmed)) return false
  const norm = normalizeFilePath(trimmed)
  if (!norm || SYSTEM_TEMP_DIR_RE.test(norm)) return false
  return TEMP_FILE_RE.test(norm)
}

function removeMatchingTempFiles(tempFiles: Set<string>, removedRaw: string): void {
  const norm = normalizeFilePath(removedRaw)
  if (!norm || tempFiles.size === 0) return
  if (tempFiles.delete(norm)) return
  if (norm.includes('*') || norm.includes('?')) {
    const escaped = norm
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')
    try {
      const globRe = new RegExp(`^(?:.*/)?${escaped}$`, 'i')
      for (const tf of Array.from(tempFiles)) {
        if (globRe.test(tf)) tempFiles.delete(tf)
      }
    } catch {
      // ignore invalid glob
    }
    return
  }
  const dirPrefix = norm.endsWith('/') ? norm : `${norm}/`
  for (const tf of Array.from(tempFiles)) {
    if (
      tf === norm
      || tf.endsWith(`/${norm}`)
      || norm.endsWith(`/${tf}`)
      || tf.startsWith(dirPrefix)
    ) {
      tempFiles.delete(tf)
    }
  }
}

function extractPatchTextFromArgs(
  parsedArgs?: Record<string, unknown>,
  rawArgs?: string,
): string {
  if (parsedArgs !== undefined) {
    for (const key of ['patch', 'input', 'diff', 'content', 'patchText', 'patch_text']) {
      const val = parsedArgs[key]
      if (typeof val === 'string' && val.length > 0) return val
    }
  }
  return rawArgs ?? ''
}

function normalizeActionText(s: string): string {
  return s.trim().toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ')
}

function tokenizeForJaccard(s: string): Set<string> {
  const tokens = new Set<string>()
  for (const part of s.split(/[^a-z0-9_./:-]+/i)) {
    if (part.length > 0) tokens.add(part)
  }
  return tokens
}

function isJaccardSimilar(a: string, b: string, threshold: number): boolean {
  const setA = tokenizeForJaccard(a)
  const setB = tokenizeForJaccard(b)
  if (setA.size < 4 || setB.size < 4) return false
  let intersection = 0
  for (const tok of setA) {
    if (setB.has(tok)) intersection++
  }
  const union = setA.size + setB.size - intersection
  return union > 0 && intersection / union >= threshold
}

interface ActionFingerprint {
  sig: string
  allowJaccard: boolean
}

function fingerprintSingleAction(
  toolName: string,
  parsedArgs?: Record<string, unknown>,
  rawArgs?: string,
  commandOverride?: string,
): ActionFingerprint {
  if (toolName === 'read' || toolName === 'read_file') {
    const filePath = extractToolFilePaths(toolName, parsedArgs, rawArgs)[0] ?? ''
    const offsetVal =
      parsedArgs?.offset
      ?? parsedArgs?.start_line
      ?? parsedArgs?.startLine
      ?? parsedArgs?.line_start
      ?? ''
    return { sig: `${toolName}:${filePath}@${String(offsetVal)}`, allowJaccard: false }
  }

  if (toolName === 'bash') {
    const cmd =
      commandOverride
      ?? (typeof parsedArgs?.command === 'string' ? parsedArgs.command : rawArgs ?? '')
    return {
      sig: `bash:${normalizeActionText(cmd)}`,
      allowJaccard: cmd.trim().length >= 24,
    }
  }

  if (SEARCH_LIKE_TOOLS.has(toolName)) {
    const pattern =
      parsedArgs?.pattern ?? parsedArgs?.query ?? parsedArgs?.glob ?? parsedArgs?.regex ?? ''
    const dir = parsedArgs?.path ?? parsedArgs?.dir ?? parsedArgs?.directory ?? ''
    return {
      sig: `${toolName}:${normalizeActionText(String(pattern))}|${normalizeFilePath(String(dir))}`,
      allowJaccard: false,
    }
  }

  if (FILE_TARGET_TOOLS.has(toolName)) {
    const paths = extractToolFilePaths(toolName, parsedArgs, rawArgs)
    return {
      sig:
        paths.length > 0
          ? `${toolName}:${paths.join(',')}`
          : `${toolName}:${normalizeActionText(rawArgs ?? '')}`,
      allowJaccard: false,
    }
  }

  const serialized = rawArgs ?? JSON.stringify(parsedArgs ?? {})
  return {
    sig: `${toolName}:${normalizeActionText(serialized)}`,
    allowJaccard: serialized.trim().length >= 40,
  }
}

function fingerprintToolCallBlock(block: ToolCallBlock): ActionFingerprint {
  const parsed = safeParseArgs(block.arguments)
  if (block.name === 'run_code') {
    const code = typeof parsed?.code === 'string' ? parsed.code : ''
    const subCalls = extractPtcCalls(code)
    if (subCalls.length > 0) {
      const parts = subCalls.map((sub) =>
        fingerprintSingleAction(sub.toolName, sub.parsedArgs, sub.rawArgs, sub.command),
      )
      return {
        sig: parts.map((p) => p.sig).join(' ; '),
        allowJaccard: parts.every((p) => p.allowJaccard),
      }
    }
    return { sig: `run_code:${normalizeActionText(code)}`, allowJaccard: code.trim().length >= 24 }
  }
  return fingerprintSingleAction(block.name, parsed, block.arguments)
}

interface ClassifiedAction {
  isVerify: boolean
  isBashOrRunCode: boolean
  isFileEdit: boolean
  isJobOutput: boolean
  jobId?: string
  alreadyClearedJob: boolean
}

function classifyToolAction(
  tracked: TrackedSession,
  toolName: string,
  parsedArgs?: Record<string, unknown>,
  commandOverride?: string,
  runInBgOverride?: boolean,
  rawArgs?: string,
): ClassifiedAction {
  const command =
    commandOverride ?? (typeof parsedArgs?.command === 'string' ? parsedArgs.command : undefined)
  const runInBg =
    runInBgOverride
    ?? (parsedArgs?.run_in_background === true || parsedArgs?.background === true)
  const jobId = cleanJobId(typeof parsedArgs?.job_id === 'string' ? parsedArgs.job_id : undefined)

  let isFileEdit = false
  if (FILE_MODIFY_TOOLS.has(toolName)) {
    tracked.state.codeModifiedSinceLastTest = true
    isFileEdit = true
    const touchedPaths = extractToolFilePaths(toolName, parsedArgs, rawArgs, command)
    for (const p of touchedPaths) {
      if (TEST_FILE_RE.test(p)) tracked.state.modifiedTestFiles = true
    }
    if (FILE_WRITE_TOOLS.has(toolName)) {
      for (const p of touchedPaths) {
        if (isWorkspaceTempFile(p)) tracked.tempFiles.add(p)
      }
    } else if (toolName === 'apply_patch' || toolName === 'patch') {
      const patchPaths = extractPatchFilePaths(extractPatchTextFromArgs(parsedArgs, rawArgs))
      for (const p of patchPaths.added) {
        if (isWorkspaceTempFile(p)) tracked.tempFiles.add(p)
      }
      for (const p of patchPaths.deleted) removeMatchingTempFiles(tracked.tempFiles, p)
    }
  } else if (toolName === 'delete_file') {
    const deletedPaths = extractToolFilePaths(toolName, parsedArgs, rawArgs)
    for (const p of deletedPaths) removeMatchingTempFiles(tracked.tempFiles, p)
  }

  let isVerify = false
  if (toolName === 'bash' && command !== undefined) {
    const bashPaths = extractBashModifiedPaths(command)
    if (bashPaths.gitCleanForce) tracked.tempFiles.clear()
    for (const p of bashPaths.removed) removeMatchingTempFiles(tracked.tempFiles, p)
    for (const p of bashPaths.movedFrom) removeMatchingTempFiles(tracked.tempFiles, p)
    for (const p of bashPaths.movedTo) {
      if (isWorkspaceTempFile(p)) tracked.tempFiles.add(p)
    }

    if (isVerifyCommand(command)) {
      tracked.state.codeModifiedSinceLastTest = false
      tracked.state.everRanVerify = true
      isVerify = true
    } else if (isFileModifyingBash(command)) {
      tracked.state.codeModifiedSinceLastTest = true
      isFileEdit = true
      for (const p of bashPaths.all) {
        if (TEST_FILE_RE.test(p)) tracked.state.modifiedTestFiles = true
      }
    }
  }

  tracked.state.hasUncleanedTempFiles = tracked.tempFiles.size > 0

  let alreadyClearedJob = false
  const isJobOutput = toolName === 'job_output'
  if ((toolName === 'bash' && runInBg) || BG_START_TOOLS.has(toolName)) {
    tracked.activeJobCount += 1
  } else if (BG_WAIT_OR_STOP_TOOLS.has(toolName)) {
    if (jobId !== undefined) tracked.activeJobIds.delete(jobId)
    tracked.activeJobCount = Math.max(0, tracked.activeJobCount - 1)
    if (tracked.activeJobCount === 0 && jobId === undefined) tracked.activeJobIds.clear()
    alreadyClearedJob = true
  }
  // Note: `job_output(wait: true)` may time out or yield with `[status: running]`,
  // so only clear the job once `observeResultText()` observes a terminal status!

  return {
    isVerify,
    isBashOrRunCode: toolName === 'bash' || toolName === 'run_code',
    isFileEdit,
    isJobOutput,
    ...(jobId !== undefined ? { jobId } : {}),
    alreadyClearedJob,
  }
}

function captureCanonical(tracked: TrackedSession): CanonicalSnapshot {
  return {
    state: { ...tracked.state },
    activeJobCount: tracked.activeJobCount,
    activeJobIds: new Set(tracked.activeJobIds),
    tempFiles: new Set(tracked.tempFiles),
    lastTurnSignature: tracked.lastTurnSignature,
    lastTurnAllowJaccard: tracked.lastTurnAllowJaccard,
  }
}

function restoreCanonical(tracked: TrackedSession, snap: CanonicalSnapshot): void {
  tracked.state = { ...snap.state }
  tracked.activeJobCount = snap.activeJobCount
  tracked.activeJobIds = new Set(snap.activeJobIds)
  tracked.tempFiles = new Set(snap.tempFiles)
  tracked.lastTurnSignature = snap.lastTurnSignature
  tracked.lastTurnAllowJaccard = snap.lastTurnAllowJaccard
}

export class SessionStateTracker {
  private readonly sessions = new Map<string, TrackedSession>()
  private readonly maxSessions: number

  constructor(maxSessions = 200) {
    this.maxSessions = maxSessions
  }

  private getOrCreate(sessionId: string): TrackedSession {
    let tracked = this.sessions.get(sessionId)
    if (tracked === undefined) {
      tracked = {
        state: createDefaultSessionState(),
        processedCount: 0,
        activeJobCount: 0,
        activeJobIds: new Set(),
        tempFiles: new Set(),
        lastTurnAllowJaccard: false,
        toolCallById: new Map(),
        liveDirty: false,
        signals: {
          bulletTimeTriggeredInTurn: false,
          hadMultipleErrorsInTurn: false,
          hadUserCorrectionInTurn: false,
          errorCountInTurn: 0,
        },
      }
      this.sessions.set(sessionId, tracked)
      if (this.sessions.size > this.maxSessions) {
        const oldest = this.sessions.keys().next().value
        if (oldest !== undefined) this.sessions.delete(oldest)
      }
    }
    return tracked
  }

  markBulletTimeTriggered(sessionId: string): void {
    const tracked = this.getOrCreate(sessionId)
    tracked.signals.bulletTimeTriggeredInTurn = true
  }

  consumeTurnSignals(sessionId: string): TurnReflectionSignals {
    const tracked = this.getOrCreate(sessionId)
    const snapshot: TurnReflectionSignals = { ...tracked.signals }
    tracked.signals = {
      bulletTimeTriggeredInTurn: false,
      hadMultipleErrorsInTurn: false,
      hadUserCorrectionInTurn: false,
      errorCountInTurn: 0,
    }
    return snapshot
  }

  observeRequest(
    sessionId: string,
    messages: readonly RequestMessage[],
    jobsService?: JobsServiceLike,
  ): SessionState {
    const tracked = this.getOrCreate(sessionId)

    const headChanged =
      messages.length < tracked.processedCount
      || (tracked.processedCount > 0
        && tracked.lastMessageId !== undefined
        && (messages[tracked.processedCount - 1] as { id?: string } | undefined)?.id
          !== tracked.lastMessageId)

    let startIndex = tracked.processedCount
    if (headChanged) {
      const prevSteps = tracked.state.stepCount
      const prevEverRanVerify = tracked.state.everRanVerify
      const prevModifiedTestFiles = tracked.state.modifiedTestFiles
      tracked.state = createDefaultSessionState()
      tracked.state.stepCount = prevSteps
      tracked.state.everRanVerify = prevEverRanVerify
      tracked.state.modifiedTestFiles = prevModifiedTestFiles
      tracked.activeJobCount = 0
      tracked.activeJobIds.clear()
      tracked.tempFiles.clear()
      tracked.lastTurnSignature = undefined
      tracked.lastTurnAllowJaccard = false
      tracked.toolCallById.clear()
      tracked.liveDirty = false
      tracked.canonical = undefined
      startIndex = 0
    } else if (
      tracked.liveDirty
      && tracked.canonical !== undefined
      && startIndex < messages.length
    ) {
      restoreCanonical(tracked, tracked.canonical)
    }

    for (let i = startIndex; i < messages.length; i++) {
      this.processMessage(tracked, messages[i])
    }

    tracked.processedCount = messages.length
    tracked.lastMessageId = (messages[messages.length - 1] as { id?: string } | undefined)?.id
    tracked.state.stepCount += 1
    tracked.state.hasUncleanedTempFiles = tracked.tempFiles.size > 0
    tracked.state.hasActiveBackgroundJobs = this.resolveActiveJobs(
      sessionId,
      tracked,
      jobsService,
    )
    tracked.liveDirty = false
    tracked.canonical = captureCanonical(tracked)

    return { ...tracked.state }
  }

  observeToolResult(
    sessionId: string,
    toolName: string,
    args: unknown,
    result: { isError: boolean; content?: readonly { type: string; text?: string }[] },
    jobsService?: JobsServiceLike,
  ): void {
    const tracked = this.getOrCreate(sessionId)
    const parsedArgs =
      typeof args === 'object' && args !== null && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : undefined
    let rawArgs: string | undefined
    if (typeof args === 'string') {
      rawArgs = args
    } else if (parsedArgs !== undefined) {
      try {
        rawArgs = JSON.stringify(parsedArgs)
      } catch {
        rawArgs = undefined
      }
    }
    const info = classifyToolAction(tracked, toolName, parsedArgs, undefined, undefined, rawArgs)
    if (info.isFileEdit) tracked.state.stepsSinceLastEdit = 0
    const text = (result.content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text!)
      .join('\n')
    this.observeResultText(
      tracked,
      info.isBashOrRunCode,
      result.isError,
      text,
      info.isJobOutput,
      info.jobId !== undefined ? [info.jobId] : [],
      info.alreadyClearedJob,
    )
    tracked.state.hasUncleanedTempFiles = tracked.tempFiles.size > 0
    tracked.state.hasActiveBackgroundJobs = this.resolveActiveJobs(
      sessionId,
      tracked,
      jobsService,
    )
    tracked.liveDirty = true
  }

  getState(sessionId: string, jobsService?: JobsServiceLike): SessionState {
    const tracked = this.getOrCreate(sessionId)
    tracked.state.hasUncleanedTempFiles = tracked.tempFiles.size > 0
    tracked.state.hasActiveBackgroundJobs = this.resolveActiveJobs(
      sessionId,
      tracked,
      jobsService,
    )
    return { ...tracked.state }
  }

  private processMessage(tracked: TrackedSession, msg: RequestMessage): void {
    if (msg.role === 'assistant') {
      const toolCallBlocks: ToolCallBlock[] = []
      let editedInThisStep = false
      for (const block of msg.content) {
        if (block.type !== 'tool-call') continue
        toolCallBlocks.push(block)
        if (this.processToolCallBlock(tracked, block)) editedInThisStep = true
      }

      if (editedInThisStep) tracked.state.stepsSinceLastEdit = 0
      else tracked.state.stepsSinceLastEdit += 1

      if (toolCallBlocks.length > 0) {
        const blockFps = toolCallBlocks.map((b) => fingerprintToolCallBlock(b))
        const sig = blockFps.map((fp) => fp.sig).join(' || ')
        const allowJaccard = blockFps.every((fp) => fp.allowJaccard)
        const similar =
          tracked.lastTurnSignature !== undefined
          && (sig === tracked.lastTurnSignature
            || (allowJaccard
              && tracked.lastTurnAllowJaccard
              && isJaccardSimilar(sig, tracked.lastTurnSignature, 0.8)))
        tracked.state.consecutiveSimilarCalls = similar
          ? tracked.state.consecutiveSimilarCalls + 1
          : 1
        tracked.lastTurnSignature = sig
        tracked.lastTurnAllowJaccard = allowJaccard
      }
      return
    }

    if (msg.role === 'tool') {
      const callMeta = tracked.toolCallById.get(msg.toolCallId)
      const text = messageText(msg)
      this.observeResultText(
        tracked,
        callMeta?.isBashOrRunCode ?? true,
        msg.isError === true,
        text,
        callMeta?.isJobOutput ?? false,
        callMeta?.jobIds ?? [],
        callMeta?.alreadyClearedJob ?? false,
      )
      return
    }

    if (msg.role === 'user') {
      const text = messageText(msg)
      if (USER_CORRECTION_RE.test(text)) {
        tracked.signals.hadUserCorrectionInTurn = true
      }
      const finishedMatch = BG_FINISHED_TEXT_RE.exec(text)
      if (finishedMatch) {
        const jobId = cleanJobId(finishedMatch[1] || finishedMatch[2] || finishedMatch[3])
        if (jobId) tracked.activeJobIds.delete(jobId)
        tracked.activeJobCount = Math.max(0, tracked.activeJobCount - 1)
        if (tracked.activeJobCount === 0 && !jobId) tracked.activeJobIds.clear()
      }
    }
  }

  private processToolCallBlock(tracked: TrackedSession, block: ToolCallBlock): boolean {
    const parsed = safeParseArgs(block.arguments)
    if (block.name === 'run_code') {
      const code = typeof parsed?.code === 'string' ? parsed.code : ''
      const subCalls = extractPtcCalls(code)
      let anyVerify = false
      let anyEdit = false
      let anyJobOutput = false
      let anyAlreadyClearedJob = false
      const jobIds: string[] = []
      for (const sub of subCalls) {
        const info = classifyToolAction(
          tracked,
          sub.toolName,
          sub.parsedArgs,
          sub.command,
          sub.runInBackground,
          sub.rawArgs,
        )
        if (info.isVerify) anyVerify = true
        if (info.isFileEdit) anyEdit = true
        if (info.isJobOutput) anyJobOutput = true
        if (info.alreadyClearedJob) anyAlreadyClearedJob = true
        if (info.jobId !== undefined) jobIds.push(info.jobId)
      }
      tracked.toolCallById.set(block.id, {
        name: 'run_code',
        isVerify: anyVerify,
        isBashOrRunCode: true,
        isJobOutput: anyJobOutput,
        jobIds,
        alreadyClearedJob: anyAlreadyClearedJob,
      })
      return anyEdit
    }

    const info = classifyToolAction(
      tracked,
      block.name,
      parsed,
      undefined,
      undefined,
      block.arguments,
    )
    tracked.toolCallById.set(block.id, {
      name: block.name,
      command: typeof parsed?.command === 'string' ? parsed.command : undefined,
      isVerify: info.isVerify,
      isBashOrRunCode: info.isBashOrRunCode,
      isJobOutput: info.isJobOutput,
      jobIds: info.jobId !== undefined ? [info.jobId] : [],
      alreadyClearedJob: info.alreadyClearedJob,
    })
    return info.isFileEdit
  }

  private observeResultText(
    tracked: TrackedSession,
    isBashOrRunCode: boolean,
    isError: boolean,
    text: string,
    isJobOutput: boolean,
    knownJobIds: readonly string[],
    alreadyClearedJob: boolean,
  ): void {
    const startedMatch = BG_STARTED_TEXT_RE.exec(text)
    if (startedMatch) {
      const jobId = cleanJobId(startedMatch[1] || startedMatch[2])
      if (jobId) tracked.activeJobIds.add(jobId)
    }

    const finishedMatch = BG_FINISHED_TEXT_RE.exec(text)
    const jobOutputDone = isJobOutput && JOB_OUTPUT_DONE_RE.test(text)
    if (finishedMatch || jobOutputDone) {
      const matchedJobId = finishedMatch
        ? cleanJobId(finishedMatch[1] || finishedMatch[2] || finishedMatch[3])
        : undefined
      if (matchedJobId) tracked.activeJobIds.delete(matchedJobId)
      for (const jid of knownJobIds) tracked.activeJobIds.delete(jid)
      if (!alreadyClearedJob) tracked.activeJobCount = Math.max(0, tracked.activeJobCount - 1)
      if (tracked.activeJobCount === 0 && !matchedJobId && knownJobIds.length === 0) {
        tracked.activeJobIds.clear()
      }
    }

    if (isBashOrRunCode) {
      const failed = isError || COMMAND_FAILURE_TEXT_RE.test(text)
      tracked.state.lastCommandFailed = failed
      if (failed) {
        tracked.state.consecutiveFailedCommands += 1
        tracked.signals.errorCountInTurn += 1
        if (tracked.signals.errorCountInTurn >= 2) {
          tracked.signals.hadMultipleErrorsInTurn = true
        }
      } else {
        tracked.state.consecutiveFailedCommands = 0
      }
    }
  }

  private resolveActiveJobs(
    sessionId: string,
    tracked: TrackedSession,
    jobsService?: JobsServiceLike,
  ): boolean {
    if (jobsService && typeof jobsService.list === 'function') {
      try {
        const list = jobsService.list(sessionId)
        if (Array.isArray(list)) {
          const owned = list.filter((j) => j.owner === undefined || j.owner === sessionId)
          const liveRunning = owned.filter(
            (j) => j.status === 'running' || j.status === 'stopping',
          )
          if (liveRunning.length > 0) return true
          if (owned.length > 0) return false
        }
      } catch {
        // Fall back to message-derived tracking
      }
    }
    return tracked.activeJobIds.size > 0 || tracked.activeJobCount > 0
  }
}
