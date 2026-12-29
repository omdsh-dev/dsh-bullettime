import { useState, type ReactElement } from 'react'
import type { BulletTimeRule, SessionCondition, SupportedLocale } from '../../shared/types.js'
import { resolveRuleHintPrompt, resolveRuleLlmCheckPrompt } from '../../shared/i18n.js'
import { CodeIcon, FilterIcon, ShieldIcon, SparkReflectIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'

export interface RuleFilterVisualProps {
  rule: BulletTimeRule
  locale: SupportedLocale
  t: Translator
}

interface ConditionPill {
  label: string
  value?: string
  tone: 'neutral' | 'warn' | 'accent'
}

function buildSessionConditionPills(cond: SessionCondition | undefined, t: Translator): ConditionPill[] {
  if (!cond) return []
  const pills: ConditionPill[] = []
  const boolText = (val: boolean) => (val ? t('cond.boolTrue') : t('cond.boolFalse'))

  if (cond.codeModifiedSinceLastTest !== undefined) {
    pills.push({
      label: t('cond.codeModifiedSinceLastTest'),
      value: boolText(cond.codeModifiedSinceLastTest),
      tone: cond.codeModifiedSinceLastTest ? 'warn' : 'neutral',
    })
  }
  if (cond.hasActiveBackgroundJobs !== undefined) {
    pills.push({
      label: t('cond.hasActiveBackgroundJobs'),
      value: boolText(cond.hasActiveBackgroundJobs),
      tone: cond.hasActiveBackgroundJobs ? 'warn' : 'neutral',
    })
  }
  if (cond.lastCommandFailed !== undefined) {
    pills.push({
      label: t('cond.lastCommandFailed'),
      value: boolText(cond.lastCommandFailed),
      tone: cond.lastCommandFailed ? 'warn' : 'neutral',
    })
  }
  if (cond.everRanVerify !== undefined) {
    pills.push({
      label: t('cond.everRanVerify'),
      value: boolText(cond.everRanVerify),
      tone: 'neutral',
    })
  }
  if (cond.modifiedTestFiles !== undefined) {
    pills.push({
      label: t('cond.modifiedTestFiles'),
      value: boolText(cond.modifiedTestFiles),
      tone: 'warn',
    })
  }
  if (cond.hasUncleanedTempFiles !== undefined) {
    pills.push({
      label: t('cond.hasUncleanedTempFiles'),
      value: boolText(cond.hasUncleanedTempFiles),
      tone: 'warn',
    })
  }
  if (cond.minSteps !== undefined) {
    pills.push({ label: t('cond.minSteps', { value: cond.minSteps }), tone: 'accent' })
  }
  if (cond.minConsecutiveSimilarCalls !== undefined) {
    pills.push({
      label: t('cond.minConsecutiveSimilarCalls', { value: cond.minConsecutiveSimilarCalls }),
      tone: 'warn',
    })
  }
  if (cond.minConsecutiveFailedCommands !== undefined) {
    pills.push({
      label: t('cond.minConsecutiveFailedCommands', { value: cond.minConsecutiveFailedCommands }),
      tone: 'warn',
    })
  }
  if (cond.minStepsSinceLastEdit !== undefined) {
    pills.push({
      label: t('cond.minStepsSinceLastEdit', { value: cond.minStepsSinceLastEdit }),
      tone: 'accent',
    })
  }
  return pills
}

export function RuleFilterVisual({ rule, locale, t }: RuleFilterVisualProps): ReactElement {
  const [showRawJson, setShowRawJson] = useState(false)
  const match = rule.match ?? {}
  const filePaths = Array.isArray(match.filePathRegex)
    ? match.filePathRegex.filter((p) => p.trim().length > 0)
    : typeof match.filePathRegex === 'string' && match.filePathRegex.trim().length > 0
      ? [match.filePathRegex]
      : []
  const sessionPills = buildSessionConditionPills(match.sessionCondition, t)
  const llmCheckGuidance = resolveRuleLlmCheckPrompt(rule, locale)
  const hintPrompt = resolveRuleHintPrompt(rule, locale)
  const confirmLlm = rule.confirmWithLlm !== false

  return (
    <div className="bt-visual-detail">
      {/* Stage-1 Deterministic Filter Section */}
      <div className="bt-detail-section">
        <div className="bt-detail-section-head">
          <div className="bt-detail-section-title">
            <FilterIcon size={13} />
            <span>{t('filter.sectionTitle')}</span>
          </div>
          <span className="bt-detail-note">{t('filter.logicNote')}</span>
        </div>

        <div className="bt-cond-grid">
          {/* Trigger Hook */}
          <div className="bt-cond-row">
            <span className="bt-cond-label">{t('filter.triggerHook')}</span>
            <div className="bt-cond-value">
              <span className="bt-chip bt-chip-accent">
                {rule.hook === 'pre_finish' ? t('hook.pre_finish') : t('hook.pre_tool')}
              </span>
            </div>
          </div>

          {/* Target Tools */}
          {match.toolNames && match.toolNames.length > 0 ? (
            <div className="bt-cond-row">
              <span className="bt-cond-label">{t('filter.targetTools')}</span>
              <div className="bt-cond-value">
                {match.toolNames.map((tool) => (
                  <span key={tool} className="bt-chip bt-chip-mono">
                    {tool}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {/* Nested run_code Sub-tools */}
          {match.subToolNames && match.subToolNames.length > 0 ? (
            <div className="bt-cond-row">
              <span className="bt-cond-label">{t('filter.subTools')}</span>
              <div className="bt-cond-value">
                {match.subToolNames.map((sub) => (
                  <span key={sub} className="bt-chip bt-chip-mono bt-chip-muted">
                    tools.{sub}()
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {/* Goal Actions */}
          {match.goalActions && match.goalActions.length > 0 ? (
            <div className="bt-cond-row">
              <span className="bt-cond-label">{t('filter.goalActions')}</span>
              <div className="bt-cond-value">
                {match.goalActions.map((act) => (
                  <span key={act} className="bt-chip bt-chip-mono">
                    {act}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {/* Session Conditions */}
          {sessionPills.length > 0 ? (
            <div className="bt-cond-row">
              <span className="bt-cond-label">{t('filter.sessionConditions')}</span>
              <div className="bt-cond-value">
                {sessionPills.map((pill, idx) => (
                  <span
                    key={`${pill.label}-${idx}`}
                    className={`bt-chip ${
                      pill.tone === 'warn'
                        ? 'bt-chip-warn'
                        : pill.tone === 'accent'
                          ? 'bt-chip-accent'
                          : ''
                    }`}
                  >
                    <span>{pill.label}</span>
                    {pill.value ? <strong className="bt-chip-val">= {pill.value}</strong> : null}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {/* Command Regex */}
          {match.commandRegex ? (
            <div className="bt-cond-row bt-cond-row-stack">
              <span className="bt-cond-label">{t('filter.commandRegex')}</span>
              <code className="bt-pattern-box">{match.commandRegex}</code>
            </div>
          ) : null}

          {/* Args Regex */}
          {match.argsRegex ? (
            <div className="bt-cond-row bt-cond-row-stack">
              <span className="bt-cond-label">{t('filter.argsRegex')}</span>
              <code className="bt-pattern-box">{match.argsRegex}</code>
            </div>
          ) : null}

          {/* File Path Regex */}
          {filePaths.length > 0 ? (
            <div className="bt-cond-row bt-cond-row-stack">
              <span className="bt-cond-label">{t('filter.filePathRegex')}</span>
              <div className="bt-pattern-list">
                {filePaths.map((pat, idx) => (
                  <code key={idx} className="bt-pattern-box">
                    {pat}
                  </code>
                ))}
              </div>
            </div>
          ) : null}

          {/* Text Regex */}
          {match.textRegex ? (
            <div className="bt-cond-row bt-cond-row-stack">
              <span className="bt-cond-label">{t('filter.textRegex')}</span>
              <code className="bt-pattern-box">{match.textRegex}</code>
            </div>
          ) : null}

          {/* Exclude Regex */}
          {match.excludeRegex ? (
            <div className="bt-cond-row bt-cond-row-stack">
              <span className="bt-cond-label">{t('filter.excludeRegex')}</span>
              <code className="bt-pattern-box bt-pattern-exclude">{match.excludeRegex}</code>
            </div>
          ) : null}
        </div>
      </div>

      {/* Stage-2 & Fallback 2-Column Info */}
      <div className="bt-detail-split">
        <div className="bt-detail-section">
          <div className="bt-detail-section-head">
            <div className="bt-detail-section-title">
              <SparkReflectIcon size={13} />
              <span>{t('filter.stage2Title')}</span>
            </div>
            <span className={`bt-badge ${confirmLlm ? 'bt-badge-accent' : 'bt-badge-danger'}`}>
              {confirmLlm ? t('rules.llmConfirmed') : t('rules.zeroLlm')}
            </span>
          </div>
          <p className="bt-detail-copy">
            {confirmLlm
              ? (llmCheckGuidance || t('filter.stage2DefaultGuidance'))
              : t('filter.stage2Disabled')}
          </p>
        </div>

        <div className="bt-detail-section">
          <div className="bt-detail-section-head">
            <div className="bt-detail-section-title">
              <ShieldIcon size={13} />
              <span>{t('filter.fallbackTitle')}</span>
            </div>
            <span className={`bt-badge ${rule.severity === 'hard_deny' ? 'bt-badge-danger' : 'bt-badge-warn'}`}>
              {rule.severity === 'hard_deny' ? t('severity.hard_deny') : t('severity.block')}
            </span>
          </div>
          <div className="bt-detail-note" style={{ marginBottom: 6 }}>
            {rule.severity === 'hard_deny' ? t('filter.actionHardDeny') : t('filter.actionBlock')}
          </div>
          <p className="bt-detail-copy bt-detail-hint">{hintPrompt}</p>
        </div>
      </div>

      {/* Optional Raw JSON disclosure */}
      <div className="bt-detail-footer">
        <button
          type="button"
          className="bt-btn bt-btn-ghost bt-btn-sm"
          onClick={() => setShowRawJson((v) => !v)}
        >
          <CodeIcon size={12} />
          <span>{showRawJson ? t('filter.hideRawJson') : t('filter.showRawJson')}</span>
        </button>
      </div>
      {showRawJson ? (
        <pre className="bt-code-box">{JSON.stringify(rule.match, null, 2)}</pre>
      ) : null}
    </div>
  )
}
