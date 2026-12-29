import type { BulletTimeRule, RuleLocaleText, SupportedLocale } from './types.js'

/**
 * Normalize an arbitrary DSH locale string (e.g. "zh-CN", "en-US", "ja") into
 * one of BulletTime's supported bilingual locales (`zh` | `en`).
 */
export function normalizeLocale(locale?: string | null): SupportedLocale {
  if (!locale) return 'en'
  const lower = locale.toLowerCase()
  if (lower === 'zh' || lower.startsWith('zh-') || lower.startsWith('zh_')) {
    return 'zh'
  }
  return 'en'
}

/**
 * Resolve a localized field (`name`, `description`, `llmCheckPrompt`, `hintPrompt`)
 * on a rule, preferring `rule.i18n[locale][field]`, then the base field on `rule`,
 * then the alternate locale as last resort.
 */
export function resolveRuleField(
  rule: Pick<BulletTimeRule, 'name' | 'description' | 'llmCheckPrompt' | 'hintPrompt' | 'i18n'>,
  field: keyof RuleLocaleText,
  locale: SupportedLocale,
): string {
  const preferred = rule.i18n?.[locale]?.[field]
  if (typeof preferred === 'string' && preferred.trim().length > 0) {
    return preferred
  }
  const base = rule[field]
  if (typeof base === 'string' && base.trim().length > 0) {
    return base
  }
  const alt: SupportedLocale = locale === 'zh' ? 'en' : 'zh'
  const fallback = rule.i18n?.[alt]?.[field]
  return typeof fallback === 'string' ? fallback : ''
}

export function resolveRuleName(
  rule: Pick<BulletTimeRule, 'name' | 'description' | 'llmCheckPrompt' | 'hintPrompt' | 'i18n'>,
  locale: SupportedLocale,
): string {
  return resolveRuleField(rule, 'name', locale)
}

export function resolveRuleDescription(
  rule: Pick<BulletTimeRule, 'name' | 'description' | 'llmCheckPrompt' | 'hintPrompt' | 'i18n'>,
  locale: SupportedLocale,
): string {
  return resolveRuleField(rule, 'description', locale)
}

export function resolveRuleHintPrompt(
  rule: Pick<BulletTimeRule, 'name' | 'description' | 'llmCheckPrompt' | 'hintPrompt' | 'i18n'>,
  locale: SupportedLocale,
): string {
  return resolveRuleField(rule, 'hintPrompt', locale)
}

export function resolveRuleLlmCheckPrompt(
  rule: Pick<BulletTimeRule, 'name' | 'description' | 'llmCheckPrompt' | 'hintPrompt' | 'i18n'>,
  locale: SupportedLocale,
): string {
  return resolveRuleField(rule, 'llmCheckPrompt', locale)
}
