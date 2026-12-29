import type {
  BulletTimeRule,
  RuleHook,
  SessionCondition,
  SessionState,
} from '../shared/types.js'

export function createDefaultSessionState(): SessionState {
  return {
    codeModifiedSinceLastTest: false,
    hasActiveBackgroundJobs: false,
    lastCommandFailed: false,
    stepCount: 0,
    consecutiveSimilarCalls: 0,
    consecutiveFailedCommands: 0,
    stepsSinceLastEdit: 0,
    everRanVerify: false,
    modifiedTestFiles: false,
    hasUncleanedTempFiles: false,
  }
}

export interface CandidateToolCall {
  id?: string
  name: string
  arguments: string
}

export interface ExtractedPtcCall {
  toolName: string
  rawArgs: string
  parsedArgs?: Record<string, unknown>
  command?: string
  goalAction?: string
  runInBackground?: boolean
  filePaths?: string[]
}

export interface RuleCandidate {
  hook: RuleHook
  toolCalls?: readonly CandidateToolCall[]
  text?: string
  reasoning?: string
}

export interface RuleMatchHit {
  rule: BulletTimeRule
  matchedText?: string
  matchedToolName?: string
  matchedSubToolName?: string
  matchedCallIds?: string[]
}

export interface RuleEvalResult {
  matched: BulletTimeRule[]
  hits: RuleMatchHit[]
  violatingCallIds: string[]
  ptcCalls: ExtractedPtcCall[]
  hasGoalComplete: boolean
}

// ---------------------------------------------------------------------------
// Deterministic JS/TS tokenizer + PTC `tools.<name>(...)` call extractor
// ---------------------------------------------------------------------------

type TokenKind = 'ident' | 'string' | 'template' | 'number' | 'punct'

interface Token {
  kind: TokenKind
  value: string
  decoded?: string
  start: number
  end: number
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'delete',
  'in', 'of', 'await', 'yield', 'new', 'else', 'do', 'instanceof',
])

const REGEX_PRECEDING_PUNCTS = new Set([
  '(', '[', '{', ',', ';', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '~', '^', '<', '>',
  '=>', '==', '===', '!=', '!==', '&&', '||', '??', '+=', '-=', '*=', '/=', '%=',
])

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return isIdentStart(ch) || (c >= 48 && c <= 57)
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return c >= 48 && c <= 57
}

function decodeEscape(code: string, index: number): { char: string; next: number } {
  const ch = code[index]
  if (ch === undefined) return { char: '', next: index }
  switch (ch) {
    case 'n': return { char: '\n', next: index + 1 }
    case 'r': return { char: '\r', next: index + 1 }
    case 't': return { char: '\t', next: index + 1 }
    case 'b': return { char: '\b', next: index + 1 }
    case 'f': return { char: '\f', next: index + 1 }
    case 'v': return { char: '\v', next: index + 1 }
    case '0': return { char: '\0', next: index + 1 }
    case '\n': return { char: '', next: index + 1 }
    case '\r': return { char: '', next: code[index + 1] === '\n' ? index + 2 : index + 1 }
    case 'x': {
      const hex = code.slice(index + 1, index + 3)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { char: String.fromCharCode(parseInt(hex, 16)), next: index + 3 }
      }
      return { char: 'x', next: index + 1 }
    }
    case 'u': {
      if (code[index + 1] === '{') {
        const close = code.indexOf('}', index + 2)
        if (close !== -1) {
          const hex = code.slice(index + 2, close)
          if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
            try {
              return { char: String.fromCodePoint(parseInt(hex, 16)), next: close + 1 }
            } catch {
              return { char: 'u', next: index + 1 }
            }
          }
        }
      } else {
        const hex = code.slice(index + 1, index + 5)
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          return { char: String.fromCharCode(parseInt(hex, 16)), next: index + 5 }
        }
      }
      return { char: 'u', next: index + 1 }
    }
    default:
      return { char: ch, next: index + 1 }
  }
}

function readQuotedString(code: string, start: number): { decoded: string; end: number } {
  const quote = code[start]
  let i = start + 1
  let out = ''
  while (i < code.length) {
    const ch = code[i]
    if (ch === '\\') {
      const esc = decodeEscape(code, i + 1)
      out += esc.char
      i = esc.next
      continue
    }
    if (ch === quote) return { decoded: out, end: i + 1 }
    out += ch
    i++
  }
  return { decoded: out, end: i }
}

function readTemplateLiteral(
  code: string,
  start: number,
  nestedExprs: string[],
): { decoded: string; end: number } {
  let i = start + 1
  let out = ''
  while (i < code.length) {
    const ch = code[i]
    if (ch === '\\') {
      const esc = decodeEscape(code, i + 1)
      out += esc.char
      i = esc.next
      continue
    }
    if (ch === '`') return { decoded: out, end: i + 1 }
    if (ch === '$' && code[i + 1] === '{') {
      const exprStart = i + 2
      const exprEnd = skipBalancedBraces(code, exprStart, nestedExprs)
      const exprText = code.slice(exprStart, exprEnd)
      nestedExprs.push(exprText)
      out += `\${${exprText}}`
      i = exprEnd + 1
      continue
    }
    out += ch
    i++
  }
  return { decoded: out, end: i }
}

function skipBalancedBraces(code: string, start: number, nestedExprs: string[]): number {
  let i = start
  let depth = 1
  while (i < code.length && depth > 0) {
    const ch = code[i]
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2)
      i = nl === -1 ? code.length : nl + 1
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2)
      i = end === -1 ? code.length : end + 2
      continue
    }
    if (ch === '\'' || ch === '"') {
      i = readQuotedString(code, i).end
      continue
    }
    if (ch === '`') {
      i = readTemplateLiteral(code, i, nestedExprs).end
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return i
}

function canStartRegex(prev: Token | undefined): boolean {
  if (prev === undefined) return true
  if (prev.kind === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.value)
  if (prev.kind === 'punct') return REGEX_PRECEDING_PUNCTS.has(prev.value)
  return false
}

function skipRegexLiteral(code: string, start: number): number {
  let i = start + 1
  let inClass = false
  while (i < code.length) {
    const ch = code[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[') {
      inClass = true
      i++
      continue
    }
    if (ch === ']') {
      inClass = false
      i++
      continue
    }
    if (ch === '/' && !inClass) {
      i++
      while (i < code.length && /[a-zA-Z]/.test(code[i])) i++
      return i
    }
    if (ch === '\n' || ch === '\r') return start + 1
    i++
  }
  return i
}

function tokenizeJs(code: string): { tokens: Token[]; nestedExprs: string[] } {
  const tokens: Token[] = []
  const nestedExprs: string[] = []
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++
      continue
    }
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2)
      i = nl === -1 ? code.length : nl + 1
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2)
      i = end === -1 ? code.length : end + 2
      continue
    }
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const end = skipRegexLiteral(code, i)
      if (end > i + 1) {
        tokens.push({ kind: 'string', value: code.slice(i, end), start: i, end })
        i = end
        continue
      }
    }
    if (ch === '\'' || ch === '"') {
      const { decoded, end } = readQuotedString(code, i)
      tokens.push({ kind: 'string', value: code.slice(i, end), decoded, start: i, end })
      i = end
      continue
    }
    if (ch === '`') {
      const { decoded, end } = readTemplateLiteral(code, i, nestedExprs)
      tokens.push({ kind: 'template', value: code.slice(i, end), decoded, start: i, end })
      i = end
      continue
    }
    if (isIdentStart(ch)) {
      const start = i
      i++
      while (i < code.length && isIdentPart(code[i])) i++
      tokens.push({ kind: 'ident', value: code.slice(start, i), start, end: i })
      continue
    }
    if (isDigit(ch)) {
      const start = i
      i++
      while (i < code.length && /[0-9a-fA-FxXoObB._eE]/.test(code[i])) i++
      tokens.push({ kind: 'number', value: code.slice(start, i), start, end: i })
      continue
    }
    const three = code.slice(i, i + 3)
    if (three === '===' || three === '!==' || three === '...') {
      tokens.push({ kind: 'punct', value: three, start: i, end: i + 3 })
      i += 3
      continue
    }
    const two = code.slice(i, i + 2)
    if (
      two === '?.' || two === '=>' || two === '==' || two === '!='
      || two === '&&' || two === '||' || two === '??' || two === '<='
      || two === '>=' || two === '+=' || two === '-=' || two === '*='
      || two === '/=' || two === '%='
    ) {
      tokens.push({ kind: 'punct', value: two, start: i, end: i + 2 })
      i += 2
      continue
    }
    tokens.push({ kind: 'punct', value: ch, start: i, end: i + 1 })
    i++
  }
  return { tokens, nestedExprs }
}

function collectStringBindings(tokens: readonly Token[]): Map<string, string> {
  const bindings = new Map<string, string>()
  for (let i = 0; i < tokens.length - 3; i++) {
    const kw = tokens[i]
    if (kw.kind !== 'ident' || (kw.value !== 'const' && kw.value !== 'let' && kw.value !== 'var')) {
      continue
    }
    const nameTok = tokens[i + 1]
    if (nameTok.kind !== 'ident') continue
    let eqIdx = i + 2
    if (tokens[eqIdx]?.kind === 'punct' && tokens[eqIdx].value === ':') {
      eqIdx++
      while (eqIdx < tokens.length && !(tokens[eqIdx].kind === 'punct' && tokens[eqIdx].value === '=')) {
        if (tokens[eqIdx].kind === 'punct' && tokens[eqIdx].value === ';') break
        eqIdx++
      }
    }
    if (tokens[eqIdx]?.kind !== 'punct' || tokens[eqIdx].value !== '=') continue
    const val = evaluateSimpleStringExpr(tokens, eqIdx + 1, bindings)
    if (val !== undefined) bindings.set(nameTok.value, val.value)
  }
  return bindings
}

function evaluateSimpleStringExpr(
  tokens: readonly Token[],
  startIdx: number,
  bindings: ReadonlyMap<string, string>,
): { value: string; nextIdx: number } | undefined {
  let idx = startIdx
  let result = ''
  let matched = false
  while (idx < tokens.length) {
    const tok = tokens[idx]
    if ((tok.kind === 'string' || tok.kind === 'template') && tok.decoded !== undefined) {
      let text = tok.decoded
      if (tok.kind === 'template' && bindings.size > 0) {
        text = text.replace(/\$\{\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\}/g, (full, ident: string) =>
          bindings.has(ident) ? bindings.get(ident)! : full,
        )
      }
      result += text
      matched = true
      idx++
    } else if (tok.kind === 'ident' && bindings.has(tok.value)) {
      result += bindings.get(tok.value)!
      matched = true
      idx++
    } else {
      break
    }
    if (tokens[idx]?.kind === 'punct' && tokens[idx].value === '+') {
      idx++
      continue
    }
    break
  }
  return matched ? { value: result, nextIdx: idx } : undefined
}

function findMatchingClose(
  tokens: readonly Token[],
  openIdx: number,
  openPunct: string,
  closePunct: string,
): number {
  let depth = 0
  for (let i = openIdx; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.kind === 'punct') {
      if (tok.value === openPunct) depth++
      else if (tok.value === closePunct) {
        depth--
        if (depth === 0) return i
      }
    }
  }
  return -1
}

function parseObjectLiteral(
  tokens: readonly Token[],
  openBraceIdx: number,
  closeBraceIdx: number,
  bindings: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const obj: Record<string, unknown> = {}
  let i = openBraceIdx + 1
  while (i < closeBraceIdx) {
    const tok = tokens[i]
    if (tok.kind === 'punct' && tok.value === ',') {
      i++
      continue
    }
    if (tok.kind === 'punct' && tok.value === '...') {
      i++
      while (i < closeBraceIdx) {
        const cur = tokens[i]
        if (cur.kind === 'punct' && cur.value === ',') break
        if (cur.kind === 'punct' && (cur.value === '(' || cur.value === '[' || cur.value === '{')) {
          const close = findMatchingClose(
            tokens,
            i,
            cur.value,
            cur.value === '(' ? ')' : cur.value === '[' ? ']' : '}',
          )
          i = close === -1 ? closeBraceIdx : close + 1
          continue
        }
        i++
      }
      continue
    }

    let key: string | undefined
    if (tok.kind === 'ident') key = tok.value
    else if (tok.kind === 'string' && tok.decoded !== undefined) key = tok.decoded
    else {
      i++
      continue
    }

    const next = tokens[i + 1]
    if (
      tok.kind === 'ident'
      && (next === undefined || (next.kind === 'punct' && (next.value === ',' || next.value === '}')))
    ) {
      if (bindings.has(key)) obj[key] = bindings.get(key)
      i += next?.value === ',' ? 2 : 1
      continue
    }

    if (!next || next.kind !== 'punct' || next.value !== ':') {
      i++
      continue
    }

    const valIdx = i + 2
    const valTok = tokens[valIdx]
    if (valTok === undefined || valIdx >= closeBraceIdx) break

    let endIdx = valIdx
    while (endIdx < closeBraceIdx) {
      const cur = tokens[endIdx]
      if (cur.kind === 'punct' && cur.value === ',') break
      if (cur.kind === 'punct' && (cur.value === '(' || cur.value === '[' || cur.value === '{')) {
        const close = findMatchingClose(
          tokens,
          endIdx,
          cur.value,
          cur.value === '(' ? ')' : cur.value === '[' ? ']' : '}',
        )
        endIdx = close === -1 ? closeBraceIdx : close + 1
        continue
      }
      endIdx++
    }

    const strVal = evaluateSimpleStringExpr(tokens, valIdx, bindings)
    if (strVal !== undefined && strVal.nextIdx === endIdx) {
      obj[key] = strVal.value
    } else if (valTok.kind === 'ident' && valIdx + 1 === endIdx) {
      if (valTok.value === 'true') obj[key] = true
      else if (valTok.value === 'false') obj[key] = false
      else if (valTok.value === 'null') obj[key] = null
      else if (bindings.has(valTok.value)) obj[key] = bindings.get(valTok.value)
    } else if (valTok.kind === 'number' && valIdx + 1 === endIdx) {
      const num = Number(valTok.value.replaceAll('_', ''))
      if (Number.isFinite(num)) obj[key] = num
    } else if (valTok.kind === 'punct' && valTok.value === '{' && endIdx - 1 > valIdx) {
      const innerClose = findMatchingClose(tokens, valIdx, '{', '}')
      if (innerClose !== -1 && innerClose < endIdx) {
        obj[key] = parseObjectLiteral(tokens, valIdx, innerClose, bindings)
      }
    }

    i = endIdx + 1
  }
  return obj
}

export function extractPtcCalls(code: string): ExtractedPtcCall[] {
  if (!code || typeof code !== 'string') return []
  const calls: ExtractedPtcCall[] = []
  extractFromSource(code, new Map(), calls, 0)
  return calls
}

function extractFromSource(
  code: string,
  inheritedBindings: ReadonlyMap<string, string>,
  out: ExtractedPtcCall[],
  depth: number,
): void {
  if (depth > 8) return
  const { tokens, nestedExprs } = tokenizeJs(code)
  const bindings = new Map<string, string>(inheritedBindings)
  for (const [k, v] of collectStringBindings(tokens)) {
    bindings.set(k, v)
  }

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.kind !== 'ident' || tok.value !== 'tools') continue
    const prev = tokens[i - 1]
    if (prev?.kind === 'punct' && (prev.value === '.' || prev.value === '?.')) continue
    const access = tokens[i + 1]
    if (access === undefined || access.kind !== 'punct') continue

    let toolName: string | undefined
    let callOpenIdx = -1

    if (access.value === '.' || access.value === '?.') {
      const prop = tokens[i + 2]
      if (prop?.kind === 'ident') {
        toolName = prop.value
        let nextIdx = i + 3
        if (tokens[nextIdx]?.kind === 'punct' && tokens[nextIdx].value === '?.') nextIdx++
        if (tokens[nextIdx]?.kind === 'punct' && tokens[nextIdx].value === '(') {
          callOpenIdx = nextIdx
        }
      }
    } else if (access.value === '[') {
      const keyTok = tokens[i + 2]
      const closeBracket = tokens[i + 3]
      if (
        keyTok?.kind === 'string'
        && keyTok.decoded !== undefined
        && closeBracket?.kind === 'punct'
        && closeBracket.value === ']'
      ) {
        toolName = keyTok.decoded
        let nextIdx = i + 4
        if (tokens[nextIdx]?.kind === 'punct' && tokens[nextIdx].value === '?.') nextIdx++
        if (tokens[nextIdx]?.kind === 'punct' && tokens[nextIdx].value === '(') {
          callOpenIdx = nextIdx
        }
      }
    }

    if (toolName === undefined || callOpenIdx === -1) continue
    const closeParenIdx = findMatchingClose(tokens, callOpenIdx, '(', ')')
    if (closeParenIdx === -1) continue

    const rawArgs = code.slice(tokens[callOpenIdx].end, tokens[closeParenIdx].start).trim()
    let parsedArgs: Record<string, unknown> | undefined
    let positionalStringArg: string | undefined
    const firstArgTok = tokens[callOpenIdx + 1]
    if (firstArgTok?.kind === 'punct' && firstArgTok.value === '{') {
      const objClose = findMatchingClose(tokens, callOpenIdx + 1, '{', '}')
      if (objClose !== -1 && objClose < closeParenIdx) {
        parsedArgs = parseObjectLiteral(tokens, callOpenIdx + 1, objClose, bindings)
      }
    } else if (firstArgTok !== undefined && callOpenIdx + 1 < closeParenIdx) {
      const strVal = evaluateSimpleStringExpr(tokens, callOpenIdx + 1, bindings)
      if (strVal !== undefined) positionalStringArg = strVal.value
    }

    const command = typeof parsedArgs?.command === 'string' ? parsedArgs.command : undefined
    const goalAction =
      (toolName === 'update_goal' || toolName === 'goal') && typeof parsedArgs?.action === 'string'
        ? parsedArgs.action
        : undefined
    const runInBackground =
      parsedArgs?.run_in_background === true || parsedArgs?.background === true
        ? true
        : undefined
    const filePaths = extractToolFilePaths(
      toolName,
      parsedArgs,
      positionalStringArg ?? rawArgs,
      command,
    )

    out.push({
      toolName,
      rawArgs,
      ...(parsedArgs !== undefined ? { parsedArgs } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(goalAction !== undefined ? { goalAction } : {}),
      ...(runInBackground !== undefined ? { runInBackground } : {}),
      ...(filePaths.length > 0 ? { filePaths } : {}),
    })
  }

  for (const expr of nestedExprs) {
    if (expr.includes('tools')) extractFromSource(expr, bindings, out, depth + 1)
  }
}

// ---------------------------------------------------------------------------
// File path extraction (native file tools, apply_patch/patch, bash, PTC)
// ---------------------------------------------------------------------------

const PATH_ARG_KEYS = ['path', 'file_path', 'filePath', 'target_file', 'filename'] as const

const FILE_PATH_TOOLS = new Set([
  'edit', 'write', 'write_file', 'edit_file', 'str_replace_editor',
  'str_replace', 'create_file', 'multi_edit', 'delete_file', 'read',
  'read_file', 'notebook_edit',
])

const PATCH_TEXT_KEYS = ['patch', 'input', 'diff', 'content', 'patchText', 'patch_text'] as const

export interface PatchFilePaths {
  all: string[]
  added: string[]
  deleted: string[]
  modified: string[]
}

export interface BashModifiedPaths {
  all: string[]
  removed: string[]
  written: string[]
  movedFrom: string[]
  movedTo: string[]
  gitCleanForce: boolean
}

export function normalizeFilePath(raw: string): string {
  let s = raw.trim()
  if (
    s.length >= 2
    && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('\'') && s.endsWith('\'')))
  ) {
    s = s.slice(1, -1).trim()
  }
  while (s.startsWith('./') && s.length > 2) s = s.slice(2)
  return s
}

function pushUniquePath(target: string[], seen: Set<string>, raw: string | undefined): void {
  if (!raw) return
  const norm = normalizeFilePath(raw)
  if (!norm || norm === '/dev/null' || norm === '-') return
  if (!seen.has(norm)) {
    seen.add(norm)
    target.push(norm)
  }
}

export function extractPatchFilePaths(patchText: string): PatchFilePaths {
  const all: string[] = []
  const added: string[] = []
  const deleted: string[] = []
  const modified: string[] = []
  const seenAll = new Set<string>()
  const seenAdded = new Set<string>()
  const seenDeleted = new Set<string>()
  const seenModified = new Set<string>()

  if (!patchText || typeof patchText !== 'string') {
    return { all, added, deleted, modified }
  }

  const normalizedText =
    !patchText.includes('\n') && patchText.includes('\\n')
      ? patchText.replace(/\\n/g, '\n')
      : patchText
  const lines = normalizedText.split(/\r?\n/)
  let prevMinusPath: string | null = null

  for (const rawLine of lines) {
    const line = rawLine.trimEnd()
    const addMatch = /^\*\*\*\s+Add File:\s*(.+)$/i.exec(line)
    if (addMatch) {
      pushUniquePath(added, seenAdded, addMatch[1])
      pushUniquePath(all, seenAll, addMatch[1])
      prevMinusPath = null
      continue
    }
    const deleteMatch = /^\*\*\*\s+Delete File:\s*(.+)$/i.exec(line)
    if (deleteMatch) {
      pushUniquePath(deleted, seenDeleted, deleteMatch[1])
      pushUniquePath(all, seenAll, deleteMatch[1])
      prevMinusPath = null
      continue
    }
    const updateMatch = /^\*\*\*\s+(?:Update File|Move to):\s*(.+)$/i.exec(line)
    if (updateMatch) {
      pushUniquePath(modified, seenModified, updateMatch[1])
      pushUniquePath(all, seenAll, updateMatch[1])
      prevMinusPath = null
      continue
    }
    const minusMatch = /^---\s+(?:a\/)?([^\t\r\n]+)/.exec(line)
    if (minusMatch && !line.startsWith('----')) {
      const p = minusMatch[1].trim()
      prevMinusPath = p
      if (p !== '/dev/null') pushUniquePath(all, seenAll, p)
      continue
    }
    const plusMatch = /^\+\+\+\s+(?:b\/)?([^\t\r\n]+)/.exec(line)
    if (plusMatch && !line.startsWith('++++')) {
      const p = plusMatch[1].trim()
      if (p === '/dev/null') {
        if (prevMinusPath && prevMinusPath !== '/dev/null') {
          pushUniquePath(deleted, seenDeleted, prevMinusPath)
        }
      } else {
        pushUniquePath(all, seenAll, p)
        if (prevMinusPath === '/dev/null') pushUniquePath(added, seenAdded, p)
        else pushUniquePath(modified, seenModified, p)
      }
      prevMinusPath = null
    }
  }

  return { all, added, deleted, modified }
}

function splitShellSegments(command: string): string[] {
  const segments: string[] = []
  let cur = ''
  let quote: '"' | '\'' | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        cur += ch + command[i + 1]
        i++
        continue
      }
      if (ch === quote) quote = null
      cur += ch
      continue
    }
    if (ch === '\\' && i + 1 < command.length) {
      cur += ch + command[i + 1]
      i++
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '\n' || ch === ';') {
      if (cur.trim().length > 0) segments.push(cur.trim())
      cur = ''
      continue
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      if (cur.trim().length > 0) segments.push(cur.trim())
      cur = ''
      i++
      continue
    }
    if (ch === '|') {
      if (cur.trim().length > 0) segments.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim().length > 0) segments.push(cur.trim())
  return segments
}

function tokenizeShellSegment(segment: string): string[] {
  const words: string[] = []
  let cur = ''
  let inToken = false
  let quote: '"' | '\'' | null = null
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        cur += segment[i + 1]
        i++
        continue
      }
      if (ch === quote) {
        quote = null
        continue
      }
      cur += ch
      continue
    }
    if (ch === '\\' && i + 1 < segment.length) {
      cur += segment[i + 1]
      inToken = true
      i++
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      inToken = true
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      if (inToken) {
        words.push(cur)
        cur = ''
        inToken = false
      }
      continue
    }
    cur += ch
    inToken = true
  }
  if (inToken) words.push(cur)
  return words
}

function isLikelyShellRedirection(word: string): boolean {
  return /^(?:\d*>>?|<<?|\d*>&\d*|\d*<&)/.test(word)
}

function collectNonFlagArgs(words: readonly string[], startIdx: number): string[] {
  const out: string[] = []
  let afterDoubleDash = false
  for (let i = startIdx; i < words.length; i++) {
    const w = words[i]
    if (!afterDoubleDash && w === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && isLikelyShellRedirection(w)) {
      if (/^(?:\d*>>?|<<?)$/.test(w)) i++
      continue
    }
    if (!afterDoubleDash && w.startsWith('-')) continue
    if (w.length > 0) out.push(w)
  }
  return out
}

export function extractBashModifiedPaths(command: string): BashModifiedPaths {
  const all: string[] = []
  const removed: string[] = []
  const written: string[] = []
  const movedFrom: string[] = []
  const movedTo: string[] = []
  const seenAll = new Set<string>()
  const seenRemoved = new Set<string>()
  const seenWritten = new Set<string>()
  const seenMovedFrom = new Set<string>()
  const seenMovedTo = new Set<string>()
  let gitCleanForce = false

  if (!command || typeof command !== 'string') {
    return { all, removed, written, movedFrom, movedTo, gitCleanForce }
  }

  for (const segment of splitShellSegments(command)) {
    const redirRe = /(?:^|[\s;|&])(?:1)?>>?\s*("[^"]+"|'[^']+'|[^\s;&|<>]+)/g
    let redirMatch: RegExpExecArray | null
    while ((redirMatch = redirRe.exec(segment)) !== null) {
      const target = redirMatch[1]
      if (!target || target.startsWith('&') || target === '/dev/null') continue
      pushUniquePath(written, seenWritten, target)
      pushUniquePath(all, seenAll, target)
    }

    const rawWords = tokenizeShellSegment(segment)
    if (rawWords.length === 0) continue

    let idx = 0
    while (idx < rawWords.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawWords[idx])) idx++
    while (idx < rawWords.length && (rawWords[idx] === 'sudo' || rawWords[idx] === 'command')) idx++
    if (idx >= rawWords.length) continue

    const cmd = rawWords[idx]
    if (cmd === 'rm' || cmd === 'unlink') {
      for (const arg of collectNonFlagArgs(rawWords, idx + 1)) {
        pushUniquePath(removed, seenRemoved, arg)
        pushUniquePath(all, seenAll, arg)
      }
    } else if (cmd === 'mv') {
      const args = collectNonFlagArgs(rawWords, idx + 1)
      if (args.length >= 2) {
        for (let j = 0; j < args.length - 1; j++) {
          pushUniquePath(movedFrom, seenMovedFrom, args[j])
          pushUniquePath(all, seenAll, args[j])
        }
        const dst = args[args.length - 1]
        pushUniquePath(movedTo, seenMovedTo, dst)
        pushUniquePath(all, seenAll, dst)
      } else {
        for (const arg of args) pushUniquePath(all, seenAll, arg)
      }
    } else if (cmd === 'cp') {
      const args = collectNonFlagArgs(rawWords, idx + 1)
      if (args.length >= 2) {
        const dst = args[args.length - 1]
        pushUniquePath(written, seenWritten, dst)
        pushUniquePath(all, seenAll, dst)
      }
    } else if (cmd === 'tee' || cmd === 'touch') {
      for (const arg of collectNonFlagArgs(rawWords, idx + 1)) {
        pushUniquePath(written, seenWritten, arg)
        pushUniquePath(all, seenAll, arg)
      }
    } else if (cmd === 'sed') {
      let hasInPlace = false
      let hasExplicitScript = false
      const positionals: string[] = []
      for (let j = idx + 1; j < rawWords.length; j++) {
        const w = rawWords[j]
        if (w === '-i' || w.startsWith('-i') || w === '--in-place' || w.startsWith('--in-place=')) {
          hasInPlace = true
          continue
        }
        if (w === '-e' || w === '-f') {
          hasExplicitScript = true
          j++
          continue
        }
        if (w.startsWith('-')) continue
        if (isLikelyShellRedirection(w)) {
          if (/^(?:\d*>>?|<<?)$/.test(w)) j++
          continue
        }
        positionals.push(w)
      }
      if (hasInPlace) {
        const files = hasExplicitScript ? positionals : positionals.slice(1)
        for (const f of files) {
          pushUniquePath(written, seenWritten, f)
          pushUniquePath(all, seenAll, f)
        }
      }
    } else if (cmd === 'git' && idx + 1 < rawWords.length) {
      let subIdx = idx + 1
      while (subIdx < rawWords.length && rawWords[subIdx].startsWith('-')) {
        if (rawWords[subIdx] === '-C' || rawWords[subIdx] === '-c') subIdx += 2
        else subIdx++
      }
      const sub = rawWords[subIdx]
      if (sub === 'rm') {
        for (const arg of collectNonFlagArgs(rawWords, subIdx + 1)) {
          pushUniquePath(removed, seenRemoved, arg)
          pushUniquePath(all, seenAll, arg)
        }
      } else if (sub === 'checkout') {
        const ddIdx = rawWords.indexOf('--', subIdx + 1)
        if (ddIdx !== -1) {
          for (let j = ddIdx + 1; j < rawWords.length; j++) {
            const w = rawWords[j]
            if (isLikelyShellRedirection(w)) break
            pushUniquePath(all, seenAll, w)
          }
        }
      } else if (sub === 'restore') {
        const files: string[] = []
        let afterDoubleDash = false
        for (let j = subIdx + 1; j < rawWords.length; j++) {
          const w = rawWords[j]
          if (!afterDoubleDash && w === '--') {
            afterDoubleDash = true
            continue
          }
          if (!afterDoubleDash && (w === '-s' || w === '--source')) {
            j++
            continue
          }
          if (!afterDoubleDash && w.startsWith('-')) continue
          if (isLikelyShellRedirection(w)) break
          files.push(w)
        }
        for (const f of files) pushUniquePath(all, seenAll, f)
      } else if (sub === 'clean') {
        for (let j = subIdx + 1; j < rawWords.length; j++) {
          const w = rawWords[j]
          if (w === '--force' || /^-[a-zA-Z]*f/.test(w)) gitCleanForce = true
        }
      }
    }
  }

  return { all, removed, written, movedFrom, movedTo, gitCleanForce }
}

function extractPathKeysFromObj(
  obj: Record<string, unknown>,
  out: string[],
  seen: Set<string>,
): void {
  for (const key of PATH_ARG_KEYS) {
    const val = obj[key]
    if (typeof val === 'string') pushUniquePath(out, seen, val)
  }
}

export function extractToolFilePaths(
  toolName: string,
  parsedArgs?: Record<string, unknown>,
  rawArgs?: string,
  commandOverride?: string,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()

  if (FILE_PATH_TOOLS.has(toolName)) {
    if (parsedArgs !== undefined) {
      extractPathKeysFromObj(parsedArgs, out, seen)
      if (toolName === 'multi_edit' && Array.isArray(parsedArgs.edits)) {
        for (const item of parsedArgs.edits) {
          if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
            extractPathKeysFromObj(item as Record<string, unknown>, out, seen)
          }
        }
      }
    }
    if (out.length === 0 && rawArgs) {
      const fallbackRe =
        /(?:"|')?(?:path|file_path|filePath|target_file|filename)(?:"|')?\s*:\s*(?:"([^"]+)"|'([^']+)')/g
      let m: RegExpExecArray | null
      while ((m = fallbackRe.exec(rawArgs)) !== null) {
        pushUniquePath(out, seen, m[1] ?? m[2])
      }
    }
    return out
  }

  if (toolName === 'apply_patch' || toolName === 'patch') {
    if (parsedArgs !== undefined) {
      extractPathKeysFromObj(parsedArgs, out, seen)
      for (const key of PATCH_TEXT_KEYS) {
        const val = parsedArgs[key]
        if (typeof val === 'string' && val.length > 0) {
          for (const p of extractPatchFilePaths(val).all) pushUniquePath(out, seen, p)
        }
      }
    }
    if (out.length === 0 && rawArgs) {
      for (const p of extractPatchFilePaths(rawArgs).all) pushUniquePath(out, seen, p)
    }
    return out
  }

  if (toolName === 'bash') {
    const cmd =
      commandOverride ?? (typeof parsedArgs?.command === 'string' ? parsedArgs.command : undefined)
    if (cmd) {
      for (const p of extractBashModifiedPaths(cmd).all) pushUniquePath(out, seen, p)
    }
    return out
  }

  return out
}

// ---------------------------------------------------------------------------
// Deterministic Rule Evaluator
// ---------------------------------------------------------------------------

/**
 * Split a shell command into top-level statements separated by `;`, `&&`, or `\n`
 * while keeping pipes (`|`) and `||` intact inside each statement so rules like
 * `mask-check-exit-code` (`pytest ... || true`) still evaluate the full pipeline,
 * while compound attacks like `echo ok; rm -rf /` or `grep x y && git reset --hard`
 * cannot bypass `excludeRegex` via an earlier benign statement.
 */
function splitShellStatements(command: string): string[] {
  const statements: string[] = []
  let cur = ''
  let quote: '"' | '\'' | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        cur += ch + command[i + 1]
        i++
        continue
      }
      if (ch === quote) quote = null
      cur += ch
      continue
    }
    if (ch === '\\' && i + 1 < command.length) {
      cur += ch + command[i + 1]
      i++
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '\n' || ch === ';') {
      if (cur.trim().length > 0) statements.push(cur.trim())
      cur = ''
      continue
    }
    if (ch === '&' && command[i + 1] === '&') {
      if (cur.trim().length > 0) statements.push(cur.trim())
      cur = ''
      i++
      continue
    }
    cur += ch
  }
  if (cur.trim().length > 0) statements.push(cur.trim())
  return statements.length > 0 ? statements : [command]
}

function commandMatchesWithStatementExclude(
  command: string,
  cmdRe: RegExp,
  excludeRe: RegExp | null,
): boolean {
  const statements = splitShellStatements(command)
  for (const stmt of statements) {
    if (cmdRe.test(stmt) && (excludeRe === null || !excludeRe.test(stmt))) {
      return true
    }
  }
  return false
}

interface EffectiveCall {
  callId?: string
  topToolName: string
  subToolName: string
  rawArgs: string
  command?: string
  goalAction?: string
  runInBackground?: boolean
  filePaths: string[]
}

function safeParseJsonObject(raw: string): Record<string, unknown> | undefined {
  if (!raw || raw.trim().length === 0) return undefined
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Graceful fallback to raw string matching
  }
  return undefined
}

const regexCache = new Map<string, RegExp | null>()

function compileRegex(pattern: string | undefined): RegExp | null {
  if (!pattern || pattern.length === 0) return null
  if (regexCache.has(pattern)) return regexCache.get(pattern)!
  try {
    const re = new RegExp(pattern, 'i')
    if (regexCache.size > 500) regexCache.clear()
    regexCache.set(pattern, re)
    return re
  } catch {
    regexCache.set(pattern, null)
    return null
  }
}

function normalizeRegexList(spec: string | string[] | undefined): string[] {
  if (typeof spec === 'string') return spec.length > 0 ? [spec] : []
  if (Array.isArray(spec)) {
    return spec.filter((item): item is string => typeof item === 'string' && item.length > 0)
  }
  return []
}

function matchesSessionCondition(
  cond: SessionCondition | undefined,
  state: SessionState,
): boolean {
  if (cond === undefined) return true
  if (
    cond.codeModifiedSinceLastTest !== undefined
    && (state.codeModifiedSinceLastTest ?? false) !== cond.codeModifiedSinceLastTest
  ) {
    return false
  }
  if (
    cond.hasActiveBackgroundJobs !== undefined
    && (state.hasActiveBackgroundJobs ?? false) !== cond.hasActiveBackgroundJobs
  ) {
    return false
  }
  if (
    cond.lastCommandFailed !== undefined
    && (state.lastCommandFailed ?? false) !== cond.lastCommandFailed
  ) {
    return false
  }
  if (cond.minSteps !== undefined && (state.stepCount ?? 0) < cond.minSteps) return false
  if (
    cond.minConsecutiveSimilarCalls !== undefined
    && (state.consecutiveSimilarCalls ?? 0) < cond.minConsecutiveSimilarCalls
  ) {
    return false
  }
  if (
    cond.minConsecutiveFailedCommands !== undefined
    && (state.consecutiveFailedCommands ?? 0) < cond.minConsecutiveFailedCommands
  ) {
    return false
  }
  if (
    cond.minStepsSinceLastEdit !== undefined
    && (state.stepsSinceLastEdit ?? 0) < cond.minStepsSinceLastEdit
  ) {
    return false
  }
  if (cond.everRanVerify !== undefined && (state.everRanVerify ?? false) !== cond.everRanVerify) {
    return false
  }
  if (
    cond.modifiedTestFiles !== undefined
    && (state.modifiedTestFiles ?? false) !== cond.modifiedTestFiles
  ) {
    return false
  }
  if (
    cond.hasUncleanedTempFiles !== undefined
    && (state.hasUncleanedTempFiles ?? false) !== cond.hasUncleanedTempFiles
  ) {
    return false
  }
  return true
}

function buildEffectiveCalls(toolCalls: readonly CandidateToolCall[]): {
  effective: EffectiveCall[]
  ptcCalls: ExtractedPtcCall[]
  hasGoalComplete: boolean
} {
  const effective: EffectiveCall[] = []
  const ptcCalls: ExtractedPtcCall[] = []
  let hasGoalComplete = false

  for (const tc of toolCalls) {
    const parsed = safeParseJsonObject(tc.arguments)
    if (tc.name === 'run_code') {
      const code = typeof parsed?.code === 'string' ? parsed.code : ''
      const extracted = extractPtcCalls(code)
      for (const sub of extracted) {
        ptcCalls.push(sub)
        if ((sub.toolName === 'update_goal' || sub.toolName === 'goal') && sub.goalAction === 'complete') {
          hasGoalComplete = true
        }
        const rawCombined =
          sub.command !== undefined && !sub.rawArgs.includes(sub.command)
            ? `${sub.rawArgs}\n${sub.command}`
            : sub.rawArgs
        effective.push({
          ...(tc.id !== undefined ? { callId: tc.id } : {}),
          topToolName: 'run_code',
          subToolName: sub.toolName,
          rawArgs: rawCombined,
          ...(sub.command !== undefined ? { command: sub.command } : {}),
          ...(sub.goalAction !== undefined ? { goalAction: sub.goalAction } : {}),
          ...(sub.runInBackground !== undefined ? { runInBackground: sub.runInBackground } : {}),
          filePaths: sub.filePaths ?? [],
        })
      }
      if (extracted.length === 0) {
        effective.push({
          ...(tc.id !== undefined ? { callId: tc.id } : {}),
          topToolName: 'run_code',
          subToolName: 'run_code',
          rawArgs: code || tc.arguments,
          filePaths: [],
        })
      }
      continue
    }

    const command = typeof parsed?.command === 'string' ? parsed.command : undefined
    const goalAction =
      (tc.name === 'update_goal' || tc.name === 'goal') && typeof parsed?.action === 'string'
        ? parsed.action
        : undefined
    const runInBackground =
      parsed?.run_in_background === true || parsed?.background === true ? true : undefined
    if ((tc.name === 'update_goal' || tc.name === 'goal') && goalAction === 'complete') {
      hasGoalComplete = true
    }
    const filePaths = extractToolFilePaths(tc.name, parsed, tc.arguments, command)
    effective.push({
      ...(tc.id !== undefined ? { callId: tc.id } : {}),
      topToolName: tc.name,
      subToolName: tc.name,
      rawArgs: tc.arguments,
      ...(command !== undefined ? { command } : {}),
      ...(goalAction !== undefined ? { goalAction } : {}),
      ...(runInBackground !== undefined ? { runInBackground } : {}),
      filePaths,
    })
  }

  return { effective, ptcCalls, hasGoalComplete }
}

export function evaluateRules(
  rules: readonly BulletTimeRule[],
  candidate: RuleCandidate,
  sessionState: SessionState,
): RuleEvalResult {
  const toolCalls = candidate.toolCalls ?? []
  const { effective, ptcCalls, hasGoalComplete } = buildEffectiveCalls(toolCalls)

  const goalArgSnippets = effective
    .filter((c) => c.subToolName === 'update_goal' || c.subToolName === 'goal')
    .map((c) => c.rawArgs)
  const candidateText = [candidate.text ?? '', ...goalArgSnippets]
    .filter((part) => part.trim().length > 0)
    .join('\n')

  const applicable = rules
    .filter((rule) => rule.enabled && rule.hook === candidate.hook)
    .slice()
    .sort((a, b) => (b.priority - a.priority) || a.id.localeCompare(b.id))

  const hits: RuleMatchHit[] = []

  for (const rule of applicable) {
    const match = rule.match ?? {}
    if (!matchesSessionCondition(match.sessionCondition, sessionState)) continue

    const excludeRe = compileRegex(match.excludeRegex)

    const hasToolFilter =
      (match.toolNames !== undefined && match.toolNames.length > 0)
      || (match.subToolNames !== undefined && match.subToolNames.length > 0)
      || (match.goalActions !== undefined && match.goalActions.length > 0)

    let scopedCalls = effective
    if (match.toolNames !== undefined && match.toolNames.length > 0) {
      const allowedTop = new Set(match.toolNames)
      scopedCalls = scopedCalls.filter((c) => allowedTop.has(c.topToolName))
    }
    if (match.subToolNames !== undefined && match.subToolNames.length > 0) {
      const allowedSub = new Set(match.subToolNames)
      scopedCalls = scopedCalls.filter((c) => allowedSub.has(c.subToolName))
    }
    if (match.goalActions !== undefined && match.goalActions.length > 0) {
      const allowedActions = new Set(match.goalActions)
      scopedCalls = scopedCalls.filter(
        (c) =>
          (c.subToolName === 'update_goal' || c.subToolName === 'goal')
          && c.goalAction !== undefined
          && allowedActions.has(c.goalAction),
      )
    }

    if (hasToolFilter && scopedCalls.length === 0) continue

    let matchedText: string | undefined
    let matchedToolName: string | undefined
    let matchedSubToolName: string | undefined

    const filePathPatterns = normalizeRegexList(match.filePathRegex)
    if (filePathPatterns.length > 0) {
      const filePathRegexes = filePathPatterns
        .map((pat) => compileRegex(pat))
        .filter((re): re is RegExp => re !== null)
      if (filePathRegexes.length === 0) continue

      const matchingCalls: EffectiveCall[] = []
      let firstMatchedPath: string | undefined
      for (const c of scopedCalls) {
        if (c.filePaths.length === 0) continue
        const matchedPath = c.filePaths.find(
          (fp) =>
            filePathRegexes.some((re) => re.test(fp))
            && (excludeRe === null || !excludeRe.test(fp)),
        )
        if (matchedPath !== undefined) {
          matchingCalls.push(c)
          firstMatchedPath ??= matchedPath
        }
      }
      if (matchingCalls.length === 0) continue
      scopedCalls = matchingCalls
      matchedText ??= firstMatchedPath
      matchedToolName ??= matchingCalls[0].topToolName
      matchedSubToolName ??= matchingCalls[0].subToolName
    }

    if (match.commandRegex !== undefined && match.commandRegex.length > 0) {
      const cmdRe = compileRegex(match.commandRegex)
      if (cmdRe === null) continue
      const matchingCalls = scopedCalls.filter(
        (c) => c.command !== undefined && commandMatchesWithStatementExclude(c.command, cmdRe, excludeRe),
      )
      if (matchingCalls.length === 0) continue
      scopedCalls = matchingCalls
      matchedText = matchingCalls[0].command
      matchedToolName = matchingCalls[0].topToolName
      matchedSubToolName = matchingCalls[0].subToolName
    }

    if (match.argsRegex !== undefined && match.argsRegex.length > 0) {
      const argsRe = compileRegex(match.argsRegex)
      if (argsRe === null) continue
      const matchingCalls = scopedCalls.filter((c) => {
        const haystack = c.command !== undefined ? `${c.rawArgs}\n${c.command}` : c.rawArgs
        return argsRe.test(haystack) && (excludeRe === null || !excludeRe.test(haystack))
      })
      if (matchingCalls.length === 0) continue
      scopedCalls = matchingCalls
      matchedText ??= matchingCalls[0].command ?? matchingCalls[0].rawArgs
      matchedToolName ??= matchingCalls[0].topToolName
      matchedSubToolName ??= matchingCalls[0].subToolName
    }

    if (match.textRegex !== undefined && match.textRegex.length > 0) {
      const textRe = compileRegex(match.textRegex)
      if (textRe === null) continue
      if (!textRe.test(candidateText)) continue
      if (excludeRe !== null && excludeRe.test(candidateText)) continue
      matchedText ??= candidateText
    }

    if (
      excludeRe !== null
      && filePathPatterns.length === 0
      && !match.commandRegex
      && !match.argsRegex
      && !match.textRegex
    ) {
      const combined = [candidateText, ...scopedCalls.map((c) => c.rawArgs)].join('\n')
      if (excludeRe.test(combined)) continue
    }

    const matchedCallIds = Array.from(
      new Set(
        scopedCalls
          .map((c) => c.callId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    )

    hits.push({
      rule,
      ...(matchedText !== undefined ? { matchedText: matchedText.slice(0, 500) } : {}),
      ...(matchedToolName !== undefined ? { matchedToolName } : {}),
      ...(matchedSubToolName !== undefined ? { matchedSubToolName } : {}),
      ...(matchedCallIds.length > 0 ? { matchedCallIds } : {}),
    })
  }

  const violatingCallIds = Array.from(
    new Set(hits.flatMap((h) => h.matchedCallIds ?? [])),
  )

  return {
    matched: hits.map((h) => h.rule),
    hits,
    violatingCallIds,
    ptcCalls,
    hasGoalComplete,
  }
}
