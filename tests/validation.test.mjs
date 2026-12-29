import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_DAILY_RULES, validateRule } from '../lib/index.js'

const BASE_RULE = {
  id: 'custom-no-prisma-reset',
  name: 'Prevent running prisma migrate reset',
  enabled: true,
  hook: 'pre_tool',
  severity: 'block',
  priority: 80,
  description: 'Blocks accidental database resets via prisma migrate reset.',
  match: {
    toolNames: ['bash', 'run_code'],
    subToolNames: ['bash'],
    commandRegex: '\\bprisma\\s+migrate\\s+reset\\b',
  },
  confirmWithLlm: true,
  hintPrompt: 'Do not run `prisma migrate reset` without explicit user confirmation.',
}

test('validateRule accepts well-formed Stage-1 rule', () => {
  const report = validateRule(BASE_RULE, { existingRules: DEFAULT_DAILY_RULES })
  assert.equal(report.valid, true)
  assert.equal(report.issues.length, 0)
})

test('validateRule rejects rule missing Stage-1 deterministic filter', () => {
  const report = validateRule({
    ...BASE_RULE,
    match: { toolNames: ['bash'] },
  })
  assert.equal(report.valid, false)
  assert.ok(report.issues.some((i) => i.code === 'MISSING_STAGE1_FILTER'))
})

test('validateRule rejects invalid regex, ReDoS nested quantifiers, and catch-all .*', () => {
  const badSyntax = validateRule({
    ...BASE_RULE,
    match: { commandRegex: '(unclosed[' },
  })
  assert.equal(badSyntax.valid, false)
  assert.ok(badSyntax.issues.some((i) => i.code === 'INVALID_REGEX'))

  const redos = validateRule({
    ...BASE_RULE,
    match: { commandRegex: '(a+)+b' },
  })
  assert.equal(redos.valid, false)
  assert.ok(redos.issues.some((i) => i.code === 'REDOS_RISK'))

  const catchAll = validateRule({
    ...BASE_RULE,
    match: { commandRegex: '.*' },
  })
  assert.equal(catchAll.valid, false)
  assert.ok(catchAll.issues.some((i) => i.code === 'REGEX_TOO_BROAD'))
})

test('validateRule forbids unconfirmed hard_deny rules during auto-merge', () => {
  const hardDeny = {
    ...BASE_RULE,
    severity: 'hard_deny',
    confirmWithLlm: false,
  }
  const manualReport = validateRule(hardDeny, { forAutoMerge: false })
  assert.equal(manualReport.valid, true)

  const autoReport = validateRule(hardDeny, { forAutoMerge: true })
  assert.equal(autoReport.valid, false)
  assert.ok(autoReport.issues.some((i) => i.code === 'AUTO_MERGE_HARD_DENY_FORBIDDEN'))
})

test('validateRule detects identical overlapping match signature with existing rule', () => {
  const dup = {
    ...DEFAULT_DAILY_RULES[0],
    id: 'duplicate-wipe-rule',
  }
  const report = validateRule(dup, { existingRules: DEFAULT_DAILY_RULES })
  assert.equal(report.valid, true)
  assert.ok(report.overlappingRuleIds.includes(DEFAULT_DAILY_RULES[0].id))
  assert.ok(report.issues.some((i) => i.code === 'DUPLICATE_MATCH_SIGNATURE'))
})

test('Stack-based ReDoS analyzer catches nested/ambiguous quantifiers while allowing linear patterns', () => {
  const dangerousPatterns = ['(a+)+', '((a+))+', '(a{1,})+', '(a|a)+', '(.*a){20}']
  for (const pat of dangerousPatterns) {
    const report = validateRule({
      ...BASE_RULE,
      match: { commandRegex: pat },
    })
    assert.equal(report.valid, false, `Expected ReDoS rejection for ${pat}`)
    assert.ok(
      report.issues.some((i) => i.code === 'REDOS_RISK'),
      `Expected REDOS_RISK for ${pat}, got ${JSON.stringify(report.issues)}`,
    )
  }

  const safePatterns = ['(\\d+\\.)+\\d+', '(?:[a-z]+\\.)+com']
  for (const pat of safePatterns) {
    const report = validateRule({
      ...BASE_RULE,
      match: { commandRegex: pat },
    })
    assert.equal(report.valid, true, `Expected safe pattern ${pat} to pass: ${JSON.stringify(report.issues)}`)
  }
})

test('validateRule handles null/non-object input without throwing and supports bilingual locale output', () => {
  for (const bad of [null, undefined, 'string', 42, []]) {
    const report = validateRule(bad)
    assert.equal(report.valid, false)
    assert.ok(report.issues.length > 0)
  }

  const enReport = validateRule({ ...BASE_RULE, match: { toolNames: ['bash'] } }, { locale: 'en' })
  assert.equal(enReport.valid, false)
  assert.ok(enReport.issues[0]?.message.includes('Stage-1 deterministic filter'))

  const zhReport = validateRule({ ...BASE_RULE, match: { toolNames: ['bash'] } }, { locale: 'zh' })
  assert.equal(zhReport.valid, false)
  assert.ok(zhReport.issues[0]?.message.includes('Stage-1 确定性过滤条件'))
})
