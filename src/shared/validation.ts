import type {
  BulletTimeRule,
  RuleHealthIssue,
  RuleHealthReport,
  RuleMatch,
  SessionCondition,
  SupportedLocale,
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
          if (frame.hasUnboundedQuantifier && frame.endsWithUnboundedQuantifier) {
            return true
          }
          if (
            frame.hasUnboundedQuantifier
            && frame.alternatives.some((alt) => /\.\*|\.\+/.test(alt))
          ) {
            return true
          }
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
  locale: SupportedLocale = 'zh',
): RuleHealthIssue[] {
  const isEn = locale === 'en'
  const issues: RuleHealthIssue[] = []
  if (pattern.length > MAX_REGEX_LENGTH) {
    issues.push({
      level: 'error',
      code: 'REGEX_TOO_LONG',
      field,
      message: isEn
        ? `Regex in ${field} exceeds ${MAX_REGEX_LENGTH} characters (currently ${pattern.length}).`
        : `${field} 中的正则超过 ${MAX_REGEX_LENGTH} 个字符（当前 ${pattern.length} 个）。`,
    })
  }
  try {
    new RegExp(pattern, 'i')
  } catch (error) {
    const errText = error instanceof Error ? error.message : String(error)
    issues.push({
      level: 'error',
      code: 'INVALID_REGEX',
      field,
      message: isEn
        ? `Invalid regex in ${field}: ${errText}`
        : `${field} 中的正则无效：${errText}`,
    })
    return issues
  }

  if (hasReDoSRisk(pattern)) {
    issues.push({
      level: 'error',
      code: 'REDOS_RISK',
      field,
      message: isEn
        ? `Regex in ${field} contains nested or overlapping quantifiers with ReDoS backtracking risk.`
        : `${field} 中的正则包含嵌套或重叠量词，存在 ReDoS 回溯风险。`,
    })
  }

  const trimmed = pattern.trim()
  if (trimmed === '.*' || trimmed === '.+' || trimmed === '^.*$' || trimmed === '^.+$') {
    issues.push({
      level: 'error',
      code: 'REGEX_TOO_BROAD',
      field,
      message: isEn
        ? `Regex "${trimmed}" in ${field} matches everything and would trigger on every turn.`
        : `${field} 中的正则“${trimmed}”会匹配一切内容，导致每个回合都触发。`,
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
  locale?: SupportedLocale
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
  const locale: SupportedLocale = options.locale ?? 'zh'
  const isEn = locale === 'en'
  const issues: RuleHealthIssue[] = []
  const overlappingRuleIds: string[] = []
  const existing = options.existingRules ?? []

  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    return {
      valid: false,
      issues: [
        {
          level: 'error',
          code: 'INVALID_RULE',
          message: isEn ? 'Rule must be a non-null JSON object.' : '规则必须是非空的 JSON 对象。',
        },
      ],
      overlappingRuleIds: [],
    }
  }

  if (typeof rule.id !== 'string' || !/^[a-z0-9][a-z0-9-_]{1,63}$/.test(rule.id)) {
    issues.push({
      level: 'error',
      code: 'INVALID_ID',
      field: 'id',
      message: isEn
        ? 'Rule ID must be 2–64 lowercase letters, digits, hyphens, or underscores.'
        : '规则 ID 必须是 2-64 位小写字母、数字、连字符或下划线。',
    })
  } else if (!options.allowExistingId && existing.some((r) => r.id === rule.id)) {
    issues.push({
      level: 'error',
      code: 'DUPLICATE_ID',
      field: 'id',
      message: isEn
        ? `A rule with ID "${rule.id}" already exists.`
        : `已存在 ID 为“${rule.id}”的规则。`,
    })
  }

  if (typeof rule.name !== 'string' || rule.name.trim().length < 3) {
    issues.push({
      level: 'error',
      code: 'INVALID_NAME',
      field: 'name',
      message: isEn
        ? 'Rule name must be at least 3 characters.'
        : '规则名称至少需要 3 个字符。',
    })
  }

  if (rule.hook !== 'pre_tool' && rule.hook !== 'pre_finish') {
    issues.push({
      level: 'error',
      code: 'INVALID_HOOK',
      field: 'hook',
      message: isEn
        ? 'Rule hook must be "pre_tool" or "pre_finish".'
        : '规则钩子必须是 "pre_tool" 或 "pre_finish"。',
    })
  }

  if (rule.severity !== 'block' && rule.severity !== 'hard_deny') {
    issues.push({
      level: 'error',
      code: 'INVALID_SEVERITY',
      field: 'severity',
      message: isEn
        ? 'Rule severity must be "block" or "hard_deny".'
        : '规则严重级别必须是 "block" 或 "hard_deny"。',
    })
  }

  if (typeof rule.priority !== 'number' || !Number.isFinite(rule.priority) || rule.priority < 0 || rule.priority > 1000) {
    issues.push({
      level: 'error',
      code: 'INVALID_PRIORITY',
      field: 'priority',
      message: isEn
        ? 'Rule priority must be a finite number between 0 and 1000.'
        : '规则优先级必须是 0 到 1000 之间的有限数字。',
    })
  }

  if (typeof rule.description !== 'string' || rule.description.trim().length < 5) {
    issues.push({
      level: 'error',
      code: 'INVALID_DESCRIPTION',
      field: 'description',
      message: isEn
        ? 'Rule description must be at least 5 characters.'
        : '规则描述至少需要 5 个字符。',
    })
  }

  if (typeof rule.hintPrompt !== 'string' || rule.hintPrompt.trim().length < 8) {
    issues.push({
      level: 'error',
      code: 'INVALID_HINT_PROMPT',
      field: 'hintPrompt',
      message: isEn
        ? 'hintPrompt must provide clear corrective guidance (at least 8 characters).'
        : '规则 hintPrompt 必须提供清晰的纠偏指引（至少 8 个字符）。',
    })
  }

  if (rule.i18n !== undefined) {
    if (typeof rule.i18n !== 'object' || rule.i18n === null || Array.isArray(rule.i18n)) {
      issues.push({
        level: 'error',
        code: 'INVALID_I18N',
        field: 'i18n',
        message: isEn
          ? 'Rule i18n must be an object with optional "zh" and "en" maps.'
          : '规则 i18n 必须是包含可选 "zh" 与 "en" 对象的映射。',
      })
    }
  }

  if (!rule.match || typeof rule.match !== 'object' || Array.isArray(rule.match)) {
    issues.push({
      level: 'error',
      code: 'MISSING_MATCH',
      field: 'match',
      message: isEn ? 'Rule must define a match object.' : '规则必须定义 match 对象。',
    })
  } else {
    if (!hasStage1Filter(rule.match)) {
      issues.push({
        level: 'error',
        code: 'MISSING_STAGE1_FILTER',
        field: 'match',
        message: isEn
          ? 'Rule must define at least one Stage-1 deterministic filter (commandRegex, argsRegex, filePathRegex, textRegex, goalActions, or sessionCondition) so normal turns incur zero overhead.'
          : '规则必须至少包含一个 Stage-1 确定性过滤条件（commandRegex、argsRegex、filePathRegex、textRegex、goalActions 或 sessionCondition），以确保正常回合零额外开销。',
      })
    }

    for (const { field, pattern } of collectRuleRegexes(rule.match)) {
      issues.push(...validateRegexPattern(pattern, field, locale))
    }

    if (rule.hook === 'pre_tool' && rule.match.textRegex && !rule.match.commandRegex && !rule.match.argsRegex && !rule.match.filePathRegex) {
      issues.push({
        level: 'warning',
        code: 'PRE_TOOL_TEXT_ONLY',
        field: 'match.textRegex',
        message: isEn
          ? 'pre_tool rule uses textRegex without any tool-argument filter; verify it does not over-trigger.'
          : 'pre_tool 规则使用了 textRegex 但没有工具参数过滤条件，请确认不会过度触发。',
      })
    }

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
          message: isEn
            ? `Match conditions overlap completely with existing rule "${other.id}" (${other.name}).`
            : `匹配条件与现有规则“${other.id}”（${other.name}）完全重叠。`,
        })
      }
    }
  }

  if (options.forAutoMerge && rule.severity === 'hard_deny' && rule.confirmWithLlm === false) {
    issues.push({
      level: 'error',
      code: 'AUTO_MERGE_HARD_DENY_FORBIDDEN',
      field: 'severity',
      message: isEn
        ? 'Auto-merge forbids unconfirmed hard_deny rules (confirmWithLlm: false); switch to manual review.'
        : '自动合入禁止新增或更新未经 Stage-2 确认的 hard_deny 规则（confirmWithLlm: false），请改为手动审阅。',
    })
  }

  const valid = !issues.some((i) => i.level === 'error')
  return { valid, issues, overlappingRuleIds }
}
