import { useState, type ReactElement } from 'react'
import type { BulletTimeStats, RuntimeSettings, SupportedLocale } from '../../shared/types.js'
import {
  ArrowRightIcon,
  BulletTimeIcon,
  ChevronDownIcon,
  FilterIcon,
  RepeatIcon,
  ShieldIcon,
  SparkReflectIcon,
} from '../icons.tsx'
import type { Translator } from '../locales.js'

const STORAGE_KEY = 'dsh-bullettime:overview-open'

function readInitialExpanded(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === '0' || raw === 'false') return false
  } catch {
    // ignore storage restriction
  }
  return true
}

export interface PrincipleOverviewProps {
  stats: BulletTimeStats
  enabledRules: number
  totalRules: number
  settings?: RuntimeSettings
  locale: SupportedLocale
  t: Translator
}

export function PrincipleOverview({
  stats,
  enabledRules,
  totalRules,
  settings,
  locale,
  t,
}: PrincipleOverviewProps): ReactElement {
  const [expanded, setExpanded] = useState<boolean>(readInitialExpanded)

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
      } catch {
        // ignore storage restriction
      }
      return next
    })
  }

  const fmt = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US')
  const enforcedTotal = stats.hintInjectedCount + stats.hardDeniedCount
  const healRate =
    stats.totalInterceptions > 0
      ? Math.round((stats.retryPassedCount / stats.totalInterceptions) * 100)
      : 0

  return (
    <section className="bt-overview-tray" aria-label={t('overview.title')}>
      <div className="bt-overview-bar">
        <div className="bt-overview-heading">
          <span className="bt-overview-icon">
            <BulletTimeIcon size={15} />
          </span>
          <div>
            <div className="bt-overview-title">{t('overview.title')}</div>
            <div className="bt-overview-sub">{t('overview.subtitle')}</div>
          </div>
        </div>
        <button
          type="button"
          className="bt-btn bt-btn-ghost bt-btn-sm"
          aria-expanded={expanded}
          onClick={toggleExpanded}
        >
          <span>{expanded ? t('overview.collapse') : t('overview.expand')}</span>
          <ChevronDownIcon size={13} className={expanded ? 'bt-chev-up' : 'bt-chev-down'} />
        </button>
      </div>

      {/* Always-visible KPI Metrics Strip (tabular-nums) */}
      <div className="bt-kpi-grid">
        <div className="bt-kpi-card" title={t('overview.stat.interceptionsHint')}>
          <div className="bt-kpi-label">{t('overview.stat.interceptions')}</div>
          <div className="bt-kpi-value">{fmt.format(stats.totalInterceptions)}</div>
          <div className="bt-kpi-foot">{t('overview.stat.interceptionsHint')}</div>
        </div>

        <div className="bt-kpi-card" title={t('overview.stat.retriesHint')}>
          <div className="bt-kpi-label">{t('overview.stat.retries')}</div>
          <div className="bt-kpi-value bt-kpi-accent">{fmt.format(stats.totalRetries)}</div>
          <div className="bt-kpi-foot">{t('overview.stat.retriesHint')}</div>
        </div>

        <div className="bt-kpi-card" title={t('overview.stat.retryPassedHint')}>
          <div className="bt-kpi-label">{t('overview.stat.retryPassed')}</div>
          <div className="bt-kpi-value bt-kpi-ok">
            {fmt.format(stats.retryPassedCount)}
            {stats.totalInterceptions > 0 ? (
              <span className="bt-kpi-rate">{healRate}%</span>
            ) : null}
          </div>
          <div className="bt-kpi-foot">{t('overview.stat.retryPassedHint')}</div>
        </div>

        <div className="bt-kpi-card">
          <div className="bt-kpi-label">{t('overview.stat.enforced')}</div>
          <div className="bt-kpi-value bt-kpi-warn">{fmt.format(enforcedTotal)}</div>
          <div className="bt-kpi-foot">
            {t('overview.stat.enforcedHint', {
              hints: fmt.format(stats.hintInjectedCount),
              hardDeny: fmt.format(stats.hardDeniedCount),
            })}
          </div>
        </div>

        <div className="bt-kpi-card" title={t('overview.stat.suppressedHint')}>
          <div className="bt-kpi-label">{t('overview.stat.suppressed')}</div>
          <div className="bt-kpi-value">{fmt.format(stats.suppressedCount)}</div>
          <div className="bt-kpi-foot">{t('overview.stat.suppressedHint')}</div>
        </div>
      </div>

      {/* Collapsible 4-Stage Architecture Diagram */}
      <div className="bt-collapse-wrap" data-open={expanded}>
        <div className="bt-collapse-inner">
          <div className="bt-pipeline" role="list">
            {/* Stage 1 */}
            <div className="bt-stage-card" role="listitem">
              <div className="bt-stage-top">
                <span className="bt-stage-step">01</span>
                <span className="bt-stage-icon">
                  <FilterIcon size={14} />
                </span>
                <span className="bt-stage-tag">{t('overview.stage1.tag')}</span>
              </div>
              <div className="bt-stage-title">{t('overview.stage1.title')}</div>
              <p className="bt-stage-desc">{t('overview.stage1.desc')}</p>
              <div className="bt-stage-metric">
                {t('overview.stage1.metric', {
                  enabled: fmt.format(enabledRules),
                  total: fmt.format(totalRules),
                })}
              </div>
            </div>

            <div className="bt-stage-arrow" aria-hidden="true">
              <ArrowRightIcon size={14} />
            </div>

            {/* Stage 2 */}
            <div className="bt-stage-card" role="listitem">
              <div className="bt-stage-top">
                <span className="bt-stage-step">02</span>
                <span className="bt-stage-icon bt-stage-icon-accent">
                  <SparkReflectIcon size={14} />
                </span>
                <span className="bt-stage-tag">{t('overview.stage2.tag')}</span>
              </div>
              <div className="bt-stage-title">{t('overview.stage2.title')}</div>
              <p className="bt-stage-desc">{t('overview.stage2.desc')}</p>
              <div className="bt-stage-metric">
                {t('overview.stage2.metric', { count: fmt.format(stats.suppressedCount) })}
              </div>
            </div>

            <div className="bt-stage-arrow" aria-hidden="true">
              <ArrowRightIcon size={14} />
            </div>

            {/* Stage 3 */}
            <div className="bt-stage-card" role="listitem">
              <div className="bt-stage-top">
                <span className="bt-stage-step">03</span>
                <span className="bt-stage-icon bt-stage-icon-ok">
                  <RepeatIcon size={14} />
                </span>
                <span className="bt-stage-tag">
                  {t('overview.stage3.tag', { max: settings?.maxRetries ?? 3 })}
                </span>
              </div>
              <div className="bt-stage-title">{t('overview.stage3.title')}</div>
              <p className="bt-stage-desc">{t('overview.stage3.desc')}</p>
              <div className="bt-stage-metric">
                {t('overview.stage3.metric', {
                  retries: fmt.format(stats.totalRetries),
                  passed: fmt.format(stats.retryPassedCount),
                })}
              </div>
            </div>

            <div className="bt-stage-arrow" aria-hidden="true">
              <ArrowRightIcon size={14} />
            </div>

            {/* Stage 4 */}
            <div className="bt-stage-card" role="listitem">
              <div className="bt-stage-top">
                <span className="bt-stage-step">04</span>
                <span className="bt-stage-icon bt-stage-icon-warn">
                  <ShieldIcon size={14} />
                </span>
                <span className="bt-stage-tag">{t('overview.stage4.tag')}</span>
              </div>
              <div className="bt-stage-title">{t('overview.stage4.title')}</div>
              <p className="bt-stage-desc">{t('overview.stage4.desc')}</p>
              <div className="bt-stage-metric">
                {t('overview.stage4.metric', {
                  hints: fmt.format(stats.hintInjectedCount),
                  hardDeny: fmt.format(stats.hardDeniedCount),
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
