import type {
  BulletTimeRule,
  RuleHealthIssue,
  RuleHealthReport,
  RuleMatch,
  SessionCondition,
} from './types.js'

const MAX_REGEX_LENGTH = 2000

/**
 * Lightweight stack-based ReDoS analyzer for JS RegExp patterns.
 * Detects:
 * 1. Nested unbounded quantifiers: `(a+)+`, `((a+))+`, `(a{1,})+`, `([a-z]+)*`
 *    (while allowing safe linear delimiter-separated groups like `(?:[a-z]+\.)+` or `(\d+\.)+`
 *    where a fixed literal separator follows the inner quantifier).
 * 2. Overlapping alternation under an unbounded quantifier: `(a|a)+`, `(.*|.+)+`, `(\w+|\w+)*`.
 */
function hasReDoSRisk(pattern: string): boolean {
  interface GroupFrame {
    hasUnboundedQuantifier: boolean
    endsWithUnboundedQuantifier: boolean
    hasLeadingLiteralBeforeQuantifier: boolean
    alternatives: string[]
    currentAlt: string
  }

  const stack: GroupFrame[] = []
  let inCharClass = false

  const readQuantifier = (idx: number): { unbounded: boolean; endIdx: number } | null => {
    const ch = pattern[idx]
    if (ch === '*' || ch === '+') {
      const next = pattern[idx + 1] === '?' ? idx + 2 : idx + 1
      return { unbounded: true, endIdx: next }
    }
    if (ch === '?') {
      const next = pattern[idx + 1] === '?' ? idx + 2 : idx + 1
      return { unbounded: false, endIdx: next }
    }
    if (ch === '{') {
      const m = /^\{\s*(\d+)\s*(?:,\s*(\d*)\s*)?\}/.exec(pattern.slice(idx))
      if (m) {
        const min = Number(m[1])
        const hasComma = m[0].includes(',')
        const maxStr = m[2]
        const unbounded =
          (hasComma && maxStr === '')
          || (hasComma && maxStr !== undefined && Number(maxStr) >= 16)
          || (!hasComma && min >= 16)
        const after = idx + m[0].length
        const next = pattern[after] === '?' ? after + 1 : after
        return { unbounded, endIdx: next }
      }
    }
    return null
  }

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\') {
      const top = stack[stack.length - 1]
      if (top) {
        top.currentAlt += pattern.slice(i, i + 2)
        top.endsWithUnboundedQuantifier = false
      }
      i++
      continue
    }
    if (inCharClass) {
      const top = stack[stack.length - 1]
      if (top) top.currentAlt += ch
      if (ch === ']') inCharClass = false
      continue
    }
    if (ch === '[') {
      inCharClass = true
      const top = stack[stack.length - 1]
      if (top) {
        top.currentAlt += ch
        top.endsWithUnboundedQuantifier = false
      }
      continue
    }
    if (ch === '(') {
      // Skip non-capturing / lookahead prefix (`?:`, `?=`, `?!`, `?<=`, `?<!`, `?<name>`)
      let skip = 0
      if (pattern[i + 1] === '?') {
        if (pattern[i + 2] === ':' || pattern[i + 2] === '=' || pattern[i + 2] === '!') skip = 2
        else if (pattern[i + 2] === '<' && (pattern[i + 3] === '=' || pattern[i + 3] === '!')) skip = 3
        else if (pattern[i + 2] === '<') {
          const closeAngle = pattern.indexOf('>', i + 3)
          if (closeAngle !== -1) skip = closeAngle - i
        }
      }
      stack.push({
        hasUnboundedQuantifier: false,
        endsWithUnboundedQuantifier: false,
        hasLeadingLiteralBeforeQuantifier: false,
        alternatives: [],
        currentAlt: '',
      })
      i += skip
      continue
    }
    if (ch === '|') {
      const top = stack[stack.length - 1]
      if (top) {
        top.alternatives.push(top.currentAlt.trim())
        top.currentAlt = ''
        top.endsWithUnboundedQuantifier = false
      }
      continue
    }
    if (ch === ')') {
      const frame = stack.pop()
      if (!frame) continue
      frame.alternatives.push(frame.currentAlt.trim())
      const q = readQuantifier(i + 1)
      if (q) {
        if (q.unbounded) {
          // Case 1: Nested unbounded quantifier without a separating delimiter inside the group
          // e.g. (a+)+, ((a+))+, (.*a){20}, (a{1,})+
          if (frame.hasUnboundedQuantifier && frame.endsWithUnboundedQuantifier) {
            return true
          }
          // Even with a trailing char, `(.*x)+` / `(.+x)+` is classic quadratic/exponential ReDoS!
          if (
            frame.hasUnboundedQuantifier
            && frame.alternatives.some((alt) => /\.\*|\.\+/.test(alt))
          ) {
            return true
          }
          // Case 2: Duplicate or wildcard-overlapping alternatives under an unbounded quantifier `(a|a)+`, `(.*|.+)+`
          const nonEmpty = frame.alternatives.filter((a) => a.length > 0)
          if (nonEmpty.length >= 2) {
            const seen = new Set<string>()
            for (const alt of nonEmpty) {
              if (seen.has(alt)) return true
              seen.add(alt)
            }
            if (nonEmpty.filter((a) => a === '.*' || a === '.+').length >= 2) return true
          }
        }
        // Propagate inner unboundedness to parent group
        const parent = stack[stack.length - 1]
        if (parent) {
          if (q.unbounded || frame.hasUnboundedQuantifier) {
            parent.hasUnboundedQuantifier = true
            parent.endsWithUnboundedQuantifier = q.unbounded || frame.endsWithUnboundedQuantifier
          }
          parent.currentAlt += `(${frame.alternatives.join('|')})${pattern.slice(i + 1, q.endIdx)}`
        }
        i = q.endIdx - 1
      } else {
        const parent = stack[stack.length - 1]
        if (parent) {
          if (frame.hasUnboundedQuantifier) {
            parent.hasUnboundedQuantifier = true
            parent.endsWithUnboundedQuantifier = frame.endsWithUnboundedQuantifier
          }
          parent.currentAlt += `(${frame.alternatives.join('|')})`
        }
      }
      continue
    }

    const q = readQuantifier(i)
    if (q) {
      const top = stack[stack.length - 1]
      if (top) {
        if (q.unbounded) {
          top.hasUnboundedQuantifier = true
          top.endsWithUnboundedQuantifier = true
        }
        top.currentAlt += pattern.slice(i, q.endIdx)
      }
      i = q.endIdx - 1
      continue
    }

    const top = stack[stack.length - 1]
    if (top) {
      top.currentAlt += ch
      top.endsWithUnboundedQuantifier = false
    }
  }

  return false
}

export function hasStage1Filter(match: RuleMatch | undefined): boolean {
  if (!match || typeof match !== 'object') return false
  if (typeof match.commandRegex === 'string' && match.commandRegex.trim().length > 0) return true
  if (typeof match.argsRegex === 'string' && match.argsRegex.trim().length > 0) return true
  if (typeof match.textRegex === 'string' && match.textRegex.trim().length > 0) return true
  if (typeof match.filePathRegex === 'string' && match.filePathRegex.trim().length > 0) return true
  if (
    Array.isArray(match.filePathRegex)
    && match.filePathRegex.some((p) => typeof p === 'string' && p.trim().length > 0)
  ) {
    return true
  }
  if (Array.isArray(match.goalActions) && match.goalActions.length > 0) return true
  if (match.sessionCondition && hasSessionConditionValue(match.sessionCondition)) return true
  return false
}

function hasSessionConditionValue(cond: SessionCondition): boolean {
  return (
    cond.codeModifiedSinceLastTest !== undefined
    || cond.hasActiveBackgroundJobs !== undefined
    || cond.lastCommandFailed !== undefined
    || cond.minSteps !== undefined
    || cond.minConsecutiveSimilarCalls !== undefined
    || cond.minConsecutiveFailedCommands !== undefined
    || cond.minStepsSinceLastEdit !== undefined
    || cond.everRanVerify !== undefined
    || cond.modifiedTestFiles !== undefined
    || cond.hasUncleanedTempFiles !== undefined
  )
}

export function validateRegexPattern(
  pattern: string,
  field: string,
): RuleHealthIssue[] {
  const issues: RuleHealthIssue[] = []
  if (pattern.length > MAX_REGEX_LENGTH) {
    issues.push({
      level: 'error',
      code: 'REGEX_TOO_LONG',
      field,
      message: `Regex in ${field} exceeds ${MAX_REGEX_LENGTH} characters (${pattern.length}).`,
    })
  }
  try {
    // Validate compilation with case-insensitive flag (matching runtime engine).
    new RegExp(pattern, 'i')
  } catch (error) {
    issues.push({
      level: 'error',
      code: 'INVALID_REGEX',
      field,
      message: `Invalid regex in ${field}: ${error instanceof Error ? error.message : String(error)}`,
    })
    return issues
  }

  if (hasReDoSRisk(pattern)) {
    issues.push({
      level: 'error',
      code: 'REDOS_RISK',
      field,
      message: `Regex in ${field} contains nested or overlapping quantifiers with ReDoS backtracking risk.`,
    })
  }

  // Flag overly broad catch-all patterns that match almost any string.
  const trimmed = pattern.trim()
  if (trimmed === '.*' || trimmed === '.+' || trimmed === '^.*$' || trimmed === '^.+$') {
    issues.push({
      level: 'error',
      code: 'REGEX_TOO_BROAD',
      field,
      message: `Regex "${trimmed}" in ${field} matches everything and would trigger on every turn.`,
    })
  }

  return issues
}

function collectRuleRegexes(match: RuleMatch): Array<{ field: string; pattern: string }> {
  const out: Array<{ field: string; pattern: string }> = []
  if (typeof match.commandRegex === 'string' && match.commandRegex.trim()) {
    out.push({ field: 'match.commandRegex', pattern: match.commandRegex })
  }
  if (typeof match.argsRegex === 'string' && match.argsRegex.trim()) {
    out.push({ field: 'match.argsRegex', pattern: match.argsRegex })
  }
  if (typeof match.textRegex === 'string' && match.textRegex.trim()) {
    out.push({ field: 'match.textRegex', pattern: match.textRegex })
  }
  if (typeof match.excludeRegex === 'string' && match.excludeRegex.trim()) {
    out.push({ field: 'match.excludeRegex', pattern: match.excludeRegex })
  }
  if (typeof match.filePathRegex === 'string' && match.filePathRegex.trim()) {
    out.push({ field: 'match.filePathRegex', pattern: match.filePathRegex })
  } else if (Array.isArray(match.filePathRegex)) {
    for (let i = 0; i < match.filePathRegex.length; i++) {
      const p = match.filePathRegex[i]
      if (typeof p === 'string' && p.trim()) {
        out.push({ field: `match.filePathRegex[${i}]`, pattern: p })
      }
    }
  }
  return out
}

function normalizeSignature(match: RuleMatch): string {
  const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  const filePats = Array.isArray(match.filePathRegex)
    ? match.filePathRegex.map(norm).sort().join('|')
    : norm(match.filePathRegex)
  const tools = [...(match.toolNames ?? [])].sort().join(',')
  const subTools = [...(match.subToolNames ?? [])].sort().join(',')
  const cond = match.sessionCondition ? JSON.stringify(match.sessionCondition) : ''
  return [
    tools,
    subTools,
    norm(match.commandRegex),
    norm(match.argsRegex),
    filePats,
    norm(match.textRegex),
    cond,
  ].join('::')
}

export interface ValidateRuleOptions {
  existingRules?: readonly BulletTimeRule[]
  allowExistingId?: boolean
  forAutoMerge?: boolean
}

/**
 * Validate a rule before saving or merging a reflection proposal.
 * Enforces mandatory Stage-1 deterministic filtering, valid & ReDoS-safe regexes,
 * non-empty hintPrompt, overlap detection, and auto-merge hard_deny safety.
 */
export function validateRule(
  rule: Partial<BulletTimeRule> | null | undefined,
  options: ValidateRuleOptions = {},
): RuleHealthReport {
  const issues: RuleHealthIssue[] = []
  const overlappingRuleIds: string[] = []
  const existing = options.existingRules ?? []

  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    return {
      valid: false,
      issues: [{ level: 'error', code: 'INVALID_RULE', message: 'Rule must be a non-null JSON object.' }],
      overlappingRuleIds: [],
    }
  }

  if (typeof rule.id !== 'string' || !/^[a-z0-9][a-z0-9-_]{1,63}$/.test(rule.id)) {
    issues.push({
      level: 'error',
      code: 'INVALID_ID',
      field: 'id',
      message: 'Rule id must be 2-64 lowercase alphanumeric characters, hyphens, or underscores.',
    })
  } else if (!options.allowExistingId && existing.some((r) => r.id === rule.id)) {
    issues.push({
      level: 'error',
      code: 'DUPLICATE_ID',
      field: 'id',
      message: `A rule with id "${rule.id}" already exists.`,
    })
  }

  if (typeof rule.name !== 'string' || rule.name.trim().length < 3) {
    issues.push({
      level: 'error',
      code: 'INVALID_NAME',
      field: 'name',
      message: 'Rule name must be at least 3 characters.',
    })
  }

  if (rule.hook !== 'pre_tool' && rule.hook !== 'pre_finish') {
    issues.push({
      level: 'error',
      code: 'INVALID_HOOK',
      field: 'hook',
      message: 'Rule hook must be "pre_tool" or "pre_finish".',
    })
  }

  if (rule.severity !== 'block' && rule.severity !== 'hard_deny') {
    issues.push({
      level: 'error',
      code: 'INVALID_SEVERITY',
      field: 'severity',
      message: 'Rule severity must be "block" or "hard_deny".',
    })
  }

  if (typeof rule.priority !== 'number' || !Number.isFinite(rule.priority) || rule.priority < 0 || rule.priority > 1000) {
    issues.push({
      level: 'error',
      code: 'INVALID_PRIORITY',
      field: 'priority',
      message: 'Rule priority must be a finite number between 0 and 1000.',
    })
  }

  if (typeof rule.description !== 'string' || rule.description.trim().length < 5) {
    issues.push({
      level: 'error',
      code: 'INVALID_DESCRIPTION',
      field: 'description',
      message: 'Rule description must be at least 5 characters.',
    })
  }

  if (typeof rule.hintPrompt !== 'string' || rule.hintPrompt.trim().length < 8) {
    issues.push({
      level: 'error',
      code: 'INVALID_HINT_PROMPT',
      field: 'hintPrompt',
      message: 'Rule hintPrompt must provide clear corrective guidance (at least 8 characters).',
    })
  }

  if (!rule.match || typeof rule.match !== 'object' || Array.isArray(rule.match)) {
    issues.push({
      level: 'error',
      code: 'MISSING_MATCH',
      field: 'match',
      message: 'Rule must define a match object.',
    })
  } else {
    if (!hasStage1Filter(rule.match)) {
      issues.push({
        level: 'error',
        code: 'MISSING_STAGE1_FILTER',
        field: 'match',
        message:
          'Rule must include at least one Stage-1 deterministic filter (commandRegex, argsRegex, filePathRegex, textRegex, goalActions, or sessionCondition) so benign turns incur zero overhead.',
      })
    }

    for (const { field, pattern } of collectRuleRegexes(rule.match)) {
      issues.push(...validateRegexPattern(pattern, field))
    }

    if (rule.hook === 'pre_tool' && rule.match.textRegex && !rule.match.commandRegex && !rule.match.argsRegex && !rule.match.filePathRegex) {
      issues.push({
        level: 'warning',
        code: 'PRE_TOOL_TEXT_ONLY',
        field: 'match.textRegex',
        message: 'pre_tool rule uses textRegex without tool-argument filters; verify it will not over-trigger.',
      })
    }

    // Overlap / duplicate match signature check against other existing rules
    const sig = normalizeSignature(rule.match)
    for (const other of existing) {
      if (other.id === rule.id) continue
      if (other.hook !== rule.hook) continue
      if (normalizeSignature(other.match) === sig) {
        overlappingRuleIds.push(other.id)
        issues.push({
          level: 'warning',
          code: 'DUPLICATE_MATCH_SIGNATURE',
          field: 'match',
          message: `Match condition overlaps identically with existing rule "${other.id}" (${other.name}).`,
        })
      }
    }
  }

  if (options.forAutoMerge && rule.severity === 'hard_deny' && rule.confirmWithLlm === false) {
    issues.push({
      level: 'error',
      code: 'AUTO_MERGE_HARD_DENY_FORBIDDEN',
      field: 'severity',
      message:
        'Auto-merge forbids adding or updating unconfirmed hard_deny rules (confirmWithLlm: false). Review manually instead.',
    })
  }

  const valid = !issues.some((i) => i.level === 'error')
  return { valid, issues, overlappingRuleIds }
}
