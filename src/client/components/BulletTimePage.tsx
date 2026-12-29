import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type {
  BulletTimeAuditEvent,
  BulletTimeRule,
  BulletTimeStats,
  ReflectionRecord,
  RollbackSnapshot,
  RuleProposal,
  RuntimeSettings,
  SupportedLocale,
} from '../../shared/types.js'
import { resolveRuleDescription, resolveRuleName } from '../../shared/i18n.js'
import { bulletTimeApi, type OverviewResponse } from '../api.js'
import {
  BulletTimeIcon,
  ChevronDownIcon,
  RollbackIcon,
  SearchIcon,
  SparkReflectIcon,
  SpinnerIcon,
} from '../icons.tsx'
import type { Translator } from '../locales.js'
import { PrincipleOverview } from './PrincipleOverview.tsx'
import { RuleEditorModal } from './RuleEditorModal.tsx'
import { RuleFilterVisual } from './RuleFilterVisual.tsx'

type SubTab = 'rules' | 'reflections' | 'audit' | 'settings'

const EMPTY_STATS: BulletTimeStats = {
  totalInterceptions: 0,
  totalRetries: 0,
  retryPassedCount: 0,
  hintInjectedCount: 0,
  hardDeniedCount: 0,
  bypassedCount: 0,
  suppressedCount: 0,
  ruleHitCounts: {},
}

export interface BulletTimePageViewProps {
  onOpenReflection: (childSessionId: string, reflectionId: string, sourceSessionId?: string) => void
  onOpenSession: (sessionId: string) => void
  locale: SupportedLocale
  t: Translator
}

export function BulletTimePageView({
  onOpenReflection,
  onOpenSession,
  locale,
  t,
}: BulletTimePageViewProps): ReactElement {
  const [tab, setTab] = useState<SubTab>('rules')
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [aiBusyKey, setAiBusyKey] = useState<string | null>(null)

  // Rule Library filters & editor state
  const [search, setSearch] = useState('')
  const [hookFilter, setHookFilter] = useState<'all' | 'pre_tool' | 'pre_finish'>('all')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null)
  const [editorState, setEditorState] = useState<{ open: boolean; rule?: BulletTimeRule }>({
    open: false,
  })
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Local draft state for text/number settings
  const [draftRetries, setDraftRetries] = useState<string>('')
  const [draftJudgeMaxTokens, setDraftJudgeMaxTokens] = useState<string>('')
  const [draftProvider, setDraftProvider] = useState<string>('')
  const [draftModel, setDraftModel] = useState<string>('')
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)

  const hookLabel = (hook: string): string =>
    hook === 'pre_finish' ? t('hook.pre_finish') : t('hook.pre_tool')
  const severityLabel = (severity: string): string =>
    severity === 'hard_deny' ? t('severity.hard_deny') : t('severity.block')
  const categoryLabel = (category?: string): string => {
    switch (category) {
      case 'safety': return t('category.safety')
      case 'verification': return t('category.verification')
      case 'hygiene': return t('category.hygiene')
      case 'loop-guard': return t('category.loop-guard')
      default: return t('category.custom')
    }
  }
  const proposalActionLabel = (action: string): string => {
    switch (action) {
      case 'create': return t('reflections.proposalAction.create')
      case 'update': return t('reflections.proposalAction.update')
      default: return t('reflections.proposalAction.disable')
    }
  }
  const triggerLabel = (trigger: string): string =>
    trigger === 'auto_signal' ? t('reflections.trigger.auto_signal') : t('reflections.trigger.manual')
  const reflectionStatusLabel = (status: string): string => {
    switch (status) {
      case 'running': return t('reflections.status.running')
      case 'completed': return t('reflections.status.completed')
      default: return t('reflections.status.failed')
    }
  }
  const auditActionLabel = (action: string): string => {
    switch (action) {
      case 'retry_pass': return t('audit.action.retry_pass')
      case 'hint_injected': return t('audit.action.hint_injected')
      case 'hard_deny': return t('audit.action.hard_deny')
      case 'bypassed': return t('audit.action.bypassed')
      case 'suppressed': return t('audit.action.suppressed')
      default: return t('audit.action.pass')
    }
  }

  const refresh = useCallback(async () => {
    try {
      const data = await bulletTimeApi.getOverview()
      setOverview(data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (overview?.settings && !settingsDirty) {
      setDraftRetries(String(overview.settings.maxRetries))
      setDraftJudgeMaxTokens(String(overview.settings.judgeMaxTokens))
      setDraftProvider(overview.settings.judgeProvider)
      setDraftModel(overview.settings.judgeModel)
    }
  }, [overview?.settings, settingsDirty])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void refresh()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const rules = overview?.rules ?? []
  const proposals = overview?.proposals ?? []
  const reflections = overview?.reflections ?? []
  const snapshots = overview?.snapshots ?? []
  const recentAudit = overview?.recentAudit ?? []
  const stats = overview?.stats ?? EMPTY_STATS
  const hitCounts = stats.ruleHitCounts ?? overview?.ruleHitCounts ?? {}
  const settings = overview?.settings

  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === 'pending'),
    [proposals],
  )

  const ruleNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const r of rules) {
      map.set(r.id, resolveRuleName(r, locale))
    }
    return map
  }, [rules, locale])

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rules.filter((r) => {
      if (hookFilter !== 'all' && r.hook !== hookFilter) return false
      if (categoryFilter !== 'all' && (r.category ?? 'custom') !== categoryFilter) return false
      if (!q) return true
      const locName = resolveRuleName(r, locale).toLowerCase()
      const locDesc = resolveRuleDescription(r, locale).toLowerCase()
      return (
        r.id.toLowerCase().includes(q)
        || r.name.toLowerCase().includes(q)
        || locName.includes(q)
        || r.description.toLowerCase().includes(q)
        || locDesc.includes(q)
        || JSON.stringify(r.match).toLowerCase().includes(q)
      )
    })
  }, [rules, search, hookFilter, categoryFilter, locale])

  const runMutation = async (fn: () => Promise<void>) => {
    setError(null)
    try {
      await fn()
      bulletTimeApi.invalidateStatusCache()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleToggleRule = async (rule: BulletTimeRule) => {
    await runMutation(async () => {
      await bulletTimeApi.toggleRule(rule.id, !rule.enabled)
    })
  }

  const handleSaveRule = async (rule: BulletTimeRule, isUpdate: boolean) => {
    const res = await bulletTimeApi.saveRule(rule, isUpdate)
    if (!res.ok) throw new Error(res.error || t('rules.saveFailed'))
    bulletTimeApi.invalidateStatusCache()
    await refresh()
  }

  const handleDeleteRule = async (rule: BulletTimeRule) => {
    const name = resolveRuleName(rule, locale)
    if (!window.confirm(t('rules.deleteConfirm', { name, id: rule.id }))) {
      return
    }
    await runMutation(async () => {
      await bulletTimeApi.deleteRule(rule.id)
    })
  }

  const handleAiEditRule = async (ruleId?: string) => {
    const key = ruleId ?? '__create__'
    if (aiBusyKey) return
    setAiBusyKey(key)
    setError(null)
    try {
      const res = await bulletTimeApi.startRuleEdit({
        ...(ruleId ? { ruleId } : {}),
        locale,
      })
      onOpenSession(res.sessionId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setAiBusyKey(null)
    }
  }

  const handleResetDefaults = async () => {
    if (!window.confirm(t('rules.resetConfirm'))) return
    await runMutation(async () => {
      await bulletTimeApi.resetDefaults()
    })
  }

  const handleExportJson = () => {
    const payload = JSON.stringify({ version: 1, rules }, null, 2)
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'dsh-bullettime-rules.json'
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return
    await runMutation(async () => {
      const text = await file.text()
      const parsed = JSON.parse(text) as BulletTimeRule[] | { rules?: BulletTimeRule[] }
      const incoming = Array.isArray(parsed) ? parsed : parsed?.rules
      if (!Array.isArray(incoming)) throw new Error(t('rules.importExpectedArray'))
      const res = await bulletTimeApi.importRules(incoming, 'merge')
      if (!res.ok) throw new Error((res.errors ?? [t('rules.importFailed')]).join('\n'))
    })
  }

  const handleUpdateSettings = async (patch: Partial<RuntimeSettings>) => {
    await runMutation(async () => {
      await bulletTimeApi.updateSettings(patch)
    })
  }

  const handleSaveDraftSettings = async () => {
    const parsedRetries = Number.parseInt(draftRetries.trim(), 10)
    if (!Number.isSafeInteger(parsedRetries) || parsedRetries < 0 || parsedRetries > 10) {
      setError(t('settings.maxRetriesError'))
      return
    }
    const parsedJudgeMaxTokens = Number.parseInt(draftJudgeMaxTokens.trim(), 10)
    if (
      !Number.isSafeInteger(parsedJudgeMaxTokens)
      || parsedJudgeMaxTokens < 64
      || parsedJudgeMaxTokens > 131072
    ) {
      setError(t('settings.judgeMaxTokensError'))
      return
    }
    setSavingSettings(true)
    try {
      await runMutation(async () => {
        await bulletTimeApi.updateSettings({
          maxRetries: parsedRetries,
          judgeMaxTokens: parsedJudgeMaxTokens,
          judgeProvider: draftProvider.trim(),
          judgeModel: draftModel.trim(),
        })
        setSettingsDirty(false)
      })
    } finally {
      setSavingSettings(false)
    }
  }

  const handleApproveProposal = async (id: string) => {
    await runMutation(async () => {
      await bulletTimeApi.approveProposal(id)
    })
  }

  const handleRejectProposal = async (id: string) => {
    await runMutation(async () => {
      await bulletTimeApi.rejectProposal(id)
    })
  }

  const handleRollback = async (snapshotId: string) => {
    await runMutation(async () => {
      await bulletTimeApi.rollbackSnapshot(snapshotId)
    })
  }

  const enabledCount = rules.filter((r) => r.enabled).length
  const hasFilters = search.trim().length > 0 || hookFilter !== 'all' || categoryFilter !== 'all'

  return (
    <div className="bt-root bt-page">
      {/* Top Page Header */}
      <header className="bt-header">
        <div className="bt-header-title">
          <div className="bt-brand-mark">
            <BulletTimeIcon size={18} />
          </div>
          <div>
            <h1>{t('panel.title')}</h1>
            <div className="bt-header-sub">{t('panel.subtitle')}</div>
          </div>
        </div>

        <div className="bt-header-actions">
          {settings ? (
            <div className="bt-master-toggle">
              <span className="bt-header-sub bt-num">
                {t('rules.enabledCount', { enabled: enabledCount, total: rules.length })}
              </span>
              <label className="bt-switch" title={t('settings.enabled')}>
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={(e) => { void handleUpdateSettings({ enabled: e.target.checked }) }}
                />
                <span className="bt-switch-slider" />
              </label>
            </div>
          ) : null}
        </div>
      </header>

      {/* Main Scrollable Content */}
      <div className="bt-body">
        <div className="bt-container">
          {/* Principle Visualization + Cumulative Interception & Retry Metrics */}
          <PrincipleOverview
            stats={stats}
            enabledRules={enabledCount}
            totalRules={rules.length}
            settings={settings}
            locale={locale}
            t={t}
          />

          {/* Navigation Tabs */}
          <div className="bt-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'rules'}
              className="bt-tab"
              data-active={tab === 'rules'}
              onClick={() => setTab('rules')}
            >
              <span>{t('tab.rules')}</span>
              <span className="bt-tab-count bt-num">{rules.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'reflections'}
              className="bt-tab"
              data-active={tab === 'reflections'}
              onClick={() => setTab('reflections')}
            >
              <SparkReflectIcon size={13} />
              <span>{t('tab.reflections')}</span>
              {pendingProposals.length > 0 ? (
                <span className="bt-badge bt-badge-warn bt-num">{pendingProposals.length}</span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'audit'}
              className="bt-tab"
              data-active={tab === 'audit'}
              onClick={() => setTab('audit')}
            >
              <span>{t('tab.audit')}</span>
              <span className="bt-tab-count bt-num">{recentAudit.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'settings'}
              className="bt-tab"
              data-active={tab === 'settings'}
              onClick={() => setTab('settings')}
            >
              <span>{t('tab.settings')}</span>
            </button>
          </div>

          {error ? <div className="bt-alert-error">{error}</div> : null}

          {loading && !overview ? (
            <div className="bt-empty-state">{t('common.loading')}</div>
          ) : null}

          {/* TAB 1: Rule Library */}
          {tab === 'rules' && overview ? (
            <div className="bt-section-stack">
              <div className="bt-toolbar">
                <div className="bt-search-wrap">
                  <SearchIcon size={14} className="bt-search-icon" />
                  <input
                    className="bt-input bt-search-input"
                    placeholder={t('rules.searchPlaceholder')}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <select
                  className="bt-select"
                  value={hookFilter}
                  onChange={(e) => setHookFilter(e.target.value as typeof hookFilter)}
                >
                  <option value="all">{t('hook.all')}</option>
                  <option value="pre_tool">{t('hook.pre_tool')}</option>
                  <option value="pre_finish">{t('hook.pre_finish')}</option>
                </select>
                <select
                  className="bt-select"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                >
                  <option value="all">{t('rules.filterAll')}</option>
                  <option value="safety">{t('category.safety')}</option>
                  <option value="verification">{t('category.verification')}</option>
                  <option value="hygiene">{t('category.hygiene')}</option>
                  <option value="loop-guard">{t('category.loop-guard')}</option>
                  <option value="custom">{t('category.custom')}</option>
                </select>

                <div className="bt-toolbar-spacer" />

                <button
                  type="button"
                  className="bt-btn bt-btn-primary"
                  disabled={aiBusyKey !== null}
                  onClick={() => { void handleAiEditRule() }}
                >
                  {aiBusyKey === '__create__' ? <SpinnerIcon size={13} /> : <SparkReflectIcon size={13} />}
                  <span>
                    {aiBusyKey === '__create__' ? t('rules.aiCreateStarting') : t('rules.aiCreate')}
                  </span>
                </button>
                <button
                  type="button"
                  className="bt-btn"
                  onClick={() => setEditorState({ open: true })}
                >
                  + {t('rules.new')}
                </button>
                <button type="button" className="bt-btn bt-btn-ghost" onClick={handleExportJson}>
                  {t('rules.export')}
                </button>
                <button
                  type="button"
                  className="bt-btn bt-btn-ghost"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {t('rules.import')}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleImportFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
                <button
                  type="button"
                  className="bt-btn bt-btn-ghost"
                  onClick={() => { void handleResetDefaults() }}
                >
                  {t('rules.reset')}
                </button>
              </div>

              {filteredRules.length === 0 ? (
                <div className="bt-empty-state">
                  <p>{t('rules.emptyMatch')}</p>
                  {hasFilters ? (
                    <button
                      type="button"
                      className="bt-btn"
                      onClick={() => {
                        setSearch('')
                        setHookFilter('all')
                        setCategoryFilter('all')
                      }}
                    >
                      {t('rules.clearFilters')}
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className="bt-list">
                  {filteredRules.map((rule) => {
                    const isExpanded = expandedRuleId === rule.id
                    const hits = hitCounts[rule.id] ?? 0
                    const displayName = resolveRuleName(rule, locale)
                    const displayDesc = resolveRuleDescription(rule, locale)
                    const isAiBusy = aiBusyKey === rule.id

                    return (
                      <article
                        key={rule.id}
                        className="bt-rule-card"
                        data-expanded={isExpanded}
                        data-disabled={!rule.enabled}
                      >
                        <div className="bt-rule-head">
                          <button
                            type="button"
                            className="bt-rule-trigger"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedRuleId(isExpanded ? null : rule.id)}
                          >
                            <span className="bt-rule-chevron">
                              <ChevronDownIcon
                                size={14}
                                className={isExpanded ? 'bt-chev-up' : 'bt-chev-down'}
                              />
                            </span>
                            <div className="bt-rule-main">
                              <div className="bt-rule-title-row">
                                <span className="bt-card-title">{displayName}</span>
                                <span className="bt-card-id">{rule.id}</span>
                              </div>
                              <p className="bt-card-desc">{displayDesc}</p>
                              <div className="bt-meta-row">
                                <span className="bt-badge bt-badge-accent">
                                  {hookLabel(rule.hook)}
                                </span>
                                <span
                                  className={`bt-badge ${
                                    rule.severity === 'hard_deny' ? 'bt-badge-danger' : 'bt-badge-warn'
                                  }`}
                                >
                                  {severityLabel(rule.severity)}
                                </span>
                                <span className="bt-badge bt-badge-muted">
                                  {categoryLabel(rule.category)}
                                </span>
                                <span className="bt-badge bt-badge-muted">
                                  {rule.source === 'reflected'
                                    ? t('rules.sourceReflected')
                                    : rule.source === 'custom'
                                      ? t('rules.sourceCustom')
                                      : t('rules.sourceBuiltin')}
                                </span>
                                <span className="bt-badge bt-badge-muted bt-num">
                                  P{rule.priority}
                                </span>
                                {rule.confirmWithLlm === false ? (
                                  <span className="bt-badge bt-badge-danger">
                                    {t('rules.zeroLlm')}
                                  </span>
                                ) : (
                                  <span className="bt-badge bt-badge-muted">
                                    {t('rules.llmConfirmed')}
                                  </span>
                                )}
                                {hits > 0 ? (
                                  <span className="bt-badge bt-badge-ok bt-num">
                                    {t('rules.hits', { count: hits })}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </button>

                          <div className="bt-rule-actions">
                            <button
                              type="button"
                              className="bt-btn bt-btn-subtle bt-btn-sm"
                              title={t('rules.aiEditTitle')}
                              disabled={aiBusyKey !== null}
                              onClick={() => { void handleAiEditRule(rule.id) }}
                            >
                              {isAiBusy ? <SpinnerIcon size={12} /> : <SparkReflectIcon size={12} />}
                              <span>{isAiBusy ? t('rules.aiEditStarting') : t('rules.aiEdit')}</span>
                            </button>
                            <button
                              type="button"
                              className="bt-btn bt-btn-sm"
                              onClick={() => setEditorState({ open: true, rule })}
                            >
                              {t('rules.edit')}
                            </button>
                            <button
                              type="button"
                              className="bt-btn bt-btn-ghost bt-btn-danger-text bt-btn-sm"
                              onClick={() => { void handleDeleteRule(rule) }}
                            >
                              {t('rules.delete')}
                            </button>
                            <label className="bt-switch">
                              <input
                                type="checkbox"
                                checked={rule.enabled}
                                onChange={() => { void handleToggleRule(rule) }}
                              />
                              <span className="bt-switch-slider" />
                            </label>
                          </div>
                        </div>

                        {isExpanded ? (
                          <RuleFilterVisual rule={rule} locale={locale} t={t} />
                        ) : null}
                      </article>
                    )
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* TAB 2: Reflections & Proposals */}
          {tab === 'reflections' && overview ? (
            <div className="bt-section-stack" style={{ gap: 20 }}>
              <section>
                <h3 className="bt-section-title">{t('reflections.pendingTitle')}</h3>
                {proposals.length === 0 ? (
                  <div className="bt-empty-state">{t('reflections.emptyPending')}</div>
                ) : (
                  <div className="bt-list">
                    {proposals.map((p: RuleProposal) => (
                      <div key={p.id} className="bt-card">
                        <div className="bt-card-head">
                          <div>
                            <div className="bt-card-title">
                              {p.proposedRule
                                ? resolveRuleName(p.proposedRule, locale)
                                : (ruleNameById.get(p.targetRuleId) ?? p.targetRuleId)}
                            </div>
                            <div className="bt-card-id">
                              {t('reflections.proposalMeta', {
                                action: proposalActionLabel(p.action),
                                target: p.targetRuleId,
                                source: p.sourceSessionId.slice(0, 12),
                                time: new Date(p.createdAt).toLocaleString(),
                              })}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            {p.status === 'pending' ? (
                              <>
                                <button
                                  type="button"
                                  className="bt-btn bt-btn-primary bt-btn-sm"
                                  onClick={() => { void handleApproveProposal(p.id) }}
                                >
                                  {t('reflect.approve')}
                                </button>
                                <button
                                  type="button"
                                  className="bt-btn bt-btn-sm"
                                  onClick={() => { void handleRejectProposal(p.id) }}
                                >
                                  {t('reflect.reject')}
                                </button>
                              </>
                            ) : p.status === 'merged' ? (
                              <>
                                <span className="bt-badge bt-badge-ok">
                                  {p.autoMerged ? t('reflect.autoMerged') : t('reflect.merged')}
                                </span>
                                {p.snapshotId ? (
                                  <button
                                    type="button"
                                    className="bt-btn bt-btn-sm"
                                    onClick={() => { void handleRollback(p.snapshotId!) }}
                                  >
                                    <RollbackIcon size={12} />
                                    <span>{t('reflect.rollback')}</span>
                                  </button>
                                ) : null}
                              </>
                            ) : (
                              <span className="bt-badge bt-badge-muted">
                                {p.status === 'rolled_back'
                                  ? t('reflect.rolledBack')
                                  : t('reflect.rejected')}
                              </span>
                            )}
                          </div>
                        </div>
                        <p className="bt-card-desc">{p.rationale}</p>
                        {p.evidenceSummary ? (
                          <div className="bt-header-sub">
                            {t('rules.evidence')}
                            {p.evidenceSummary}
                          </div>
                        ) : null}
                        {p.proposedRule ? (
                          <div className="bt-diff-grid">
                            {p.previousRule ? (
                              <div className="bt-code-box">
                                <strong>{t('rules.previous')}</strong>
                                {'\n'}
                                {JSON.stringify(
                                  {
                                    match: p.previousRule.match,
                                    hintPrompt: p.previousRule.hintPrompt,
                                  },
                                  null,
                                  2,
                                )}
                              </div>
                            ) : null}
                            <div className="bt-code-box">
                              <strong>{t('rules.proposed')}</strong>
                              {'\n'}
                              {JSON.stringify(
                                {
                                  hook: p.proposedRule.hook,
                                  severity: p.proposedRule.severity,
                                  match: p.proposedRule.match,
                                  hintPrompt: p.proposedRule.hintPrompt,
                                },
                                null,
                                2,
                              )}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <h3 className="bt-section-title">{t('reflections.historyTitle')}</h3>
                {reflections.length === 0 ? (
                  <div className="bt-empty-state">{t('reflections.emptyHistory')}</div>
                ) : (
                  <div className="bt-list">
                    {reflections.map((ref: ReflectionRecord) => (
                      <div key={ref.id} className="bt-card bt-card-head">
                        <div>
                          <div className="bt-card-title">
                            {t('reflections.itemTitle', { id: ref.sourceSessionId.slice(0, 14) })}
                          </div>
                          <div className="bt-card-id">
                            {t('reflections.reflectionMeta', {
                              trigger: triggerLabel(ref.trigger),
                              status: reflectionStatusLabel(ref.status),
                              count: ref.proposalIds.length,
                              time: new Date(ref.createdAt).toLocaleString(),
                            })}
                          </div>
                          {ref.triggerReason ? (
                            <div className="bt-header-sub">
                              {t('reflections.signal', { reason: ref.triggerReason })}
                            </div>
                          ) : null}
                          {ref.error ? (
                            <div className="bt-header-sub" style={{ color: 'var(--bt-danger)', marginTop: 4 }}>
                              {ref.error}
                            </div>
                          ) : null}
                        </div>
                        {ref.status !== 'failed' ? (
                          <button
                            type="button"
                            className="bt-btn bt-btn-sm"
                            onClick={() =>
                              onOpenReflection(ref.childSessionId, ref.id, ref.sourceSessionId)
                            }
                          >
                            {t('reflections.openInSidebar')}
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {snapshots.length > 0 ? (
                <section>
                  <h3 className="bt-section-title">{t('reflections.snapshotsTitle')}</h3>
                  <div className="bt-list">
                    {snapshots.slice(0, 15).map((snap: RollbackSnapshot) => (
                      <div key={snap.id} className="bt-card bt-card-head">
                        <div>
                          <div className="bt-card-title">{snap.reason}</div>
                          <div className="bt-card-id">
                            {t('reflections.snapshotMeta', {
                              id: snap.id,
                              count: snap.rules.length,
                              time: new Date(snap.createdAt).toLocaleString(),
                            })}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="bt-btn bt-btn-sm"
                          onClick={() => { void handleRollback(snap.id) }}
                        >
                          <RollbackIcon size={12} />
                          <span>{t('reflections.restoreSnapshot')}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}

          {/* TAB 3: Audit Activity Log */}
          {tab === 'audit' && overview ? (
            recentAudit.length === 0 ? (
              <div className="bt-empty-state">{t('audit.empty')}</div>
            ) : (
              <div className="bt-list">
                {recentAudit.map((ev: BulletTimeAuditEvent) => (
                  <div key={ev.id} className="bt-card">
                    <div className="bt-card-head">
                      <div>
                        <div className="bt-meta-row" style={{ marginTop: 0 }}>
                          <span
                            className={`bt-badge ${
                              ev.action === 'hard_deny'
                                ? 'bt-badge-danger'
                                : ev.action === 'hint_injected'
                                  ? 'bt-badge-warn'
                                  : ev.action === 'retry_pass'
                                    ? 'bt-badge-ok'
                                    : 'bt-badge-muted'
                            }`}
                          >
                            {auditActionLabel(ev.action)}
                          </span>
                          <span className="bt-badge bt-badge-accent">{hookLabel(ev.hook)}</span>
                          <strong className="bt-card-title">
                            {ev.matchedRuleIds
                              .map((rid, idx) => ruleNameById.get(rid) ?? ev.matchedRuleNames[idx] ?? rid)
                              .join(', ')}
                          </strong>
                          {ev.llmCheckResult?.mode ? (
                            <span className="bt-badge bt-badge-muted">
                              {t('audit.stage2', { mode: ev.llmCheckResult.mode })}
                            </span>
                          ) : null}
                        </div>
                        <div className="bt-card-id" style={{ marginTop: 4 }}>
                          {t('audit.meta', {
                            session: ev.sessionId.slice(0, 14),
                            retries: ev.retryCount,
                            time: new Date(ev.timestamp).toLocaleString(),
                          })}
                        </div>
                      </div>
                      {ev.matchedRuleIds[0] ? (
                        <button
                          type="button"
                          className="bt-btn bt-btn-sm"
                          onClick={() => {
                            void bulletTimeApi
                              .toggleRule(ev.matchedRuleIds[0], false)
                              .then(() => refresh())
                          }}
                        >
                          {t('audit.disableRule')}
                        </button>
                      ) : null}
                    </div>
                    <p className="bt-card-desc">{ev.reason}</p>
                    {ev.hintInjected ? (
                      <pre className="bt-code-box">{ev.hintInjected}</pre>
                    ) : null}
                  </div>
                ))}
              </div>
            )
          ) : null}

          {/* TAB 4: Settings */}
          {tab === 'settings' && settings ? (
            <div className="bt-card bt-settings-card">
              <div className="bt-setting-row">
                <div className="bt-setting-info">
                  <div className="bt-card-title">{t('settings.enabled')}</div>
                  <div className="bt-header-sub">{t('settings.enabledDesc')}</div>
                </div>
                <label className="bt-switch">
                  <input
                    type="checkbox"
                    checked={settings.enabled}
                    onChange={(e) => { void handleUpdateSettings({ enabled: e.target.checked }) }}
                  />
                  <span className="bt-switch-slider" />
                </label>
              </div>

              <div className="bt-setting-row">
                <div className="bt-setting-info">
                  <div className="bt-card-title">{t('settings.maxRetries')}</div>
                  <div className="bt-header-sub">{t('settings.maxRetriesDesc')}</div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    className="bt-input bt-num"
                    style={{ width: 80 }}
                    value={draftRetries}
                    onChange={(e) => {
                      setDraftRetries(e.target.value)
                      setSettingsDirty(true)
                    }}
                  />
                </div>
              </div>

              <div className="bt-setting-row">
                <div className="bt-setting-info">
                  <div className="bt-card-title">{t('settings.confirmWithLlm')}</div>
                  <div className="bt-header-sub">{t('settings.confirmWithLlmDesc')}</div>
                </div>
                <label className="bt-switch">
                  <input
                    type="checkbox"
                    checked={settings.defaultConfirmWithLlm}
                    onChange={(e) => {
                      void handleUpdateSettings({ defaultConfirmWithLlm: e.target.checked })
                    }}
                  />
                  <span className="bt-switch-slider" />
                </label>
              </div>

              <div className="bt-setting-row">
                <div className="bt-setting-info">
                  <div className="bt-card-title">{t('settings.judgeMaxTokens')}</div>
                  <div className="bt-header-sub">{t('settings.judgeMaxTokensDesc')}</div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="number"
                    min={64}
                    max={131072}
                    step={1024}
                    className="bt-input bt-num"
                    style={{ width: 112 }}
                    value={draftJudgeMaxTokens}
                    onChange={(e) => {
                      setDraftJudgeMaxTokens(e.target.value)
                      setSettingsDirty(true)
                    }}
                  />
                </div>
              </div>

              <div className="bt-setting-row">
                <div className="bt-setting-info">
                  <div className="bt-card-title">{t('settings.judgeModel')}</div>
                  <div className="bt-header-sub">{t('settings.judgeModelDesc')}</div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    className="bt-input"
                    style={{ width: 136 }}
                    placeholder={t('settings.judgeProvider')}
                    value={draftProvider}
                    onChange={(e) => {
                      setDraftProvider(e.target.value)
                      setSettingsDirty(true)
                    }}
                  />
                  <input
                    className="bt-input"
                    style={{ width: 184 }}
                    placeholder={t('settings.reuseSessionModel')}
                    value={draftModel}
                    onChange={(e) => {
                      setDraftModel(e.target.value)
                      setSettingsDirty(true)
                    }}
                  />
                  {settingsDirty ? (
                    <button
                      type="button"
                      className="bt-btn bt-btn-primary bt-btn-sm"
                      disabled={savingSettings}
                      onClick={() => { void handleSaveDraftSettings() }}
                    >
                      {t('rules.save')}
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="bt-setting-row">
                <div className="bt-setting-info">
                  <div className="bt-card-title">{t('settings.reflectionTrigger')}</div>
                </div>
                <select
                  className="bt-select"
                  value={settings.reflectionTriggerMode}
                  onChange={(e) => {
                    void handleUpdateSettings({
                      reflectionTriggerMode: e.target.value as RuntimeSettings['reflectionTriggerMode'],
                    })
                  }}
                >
                  <option value="manual">{t('settings.reflectionTriggerManual')}</option>
                  <option value="auto">{t('settings.reflectionTriggerAuto')}</option>
                </select>
              </div>

              <div className="bt-setting-row">
                <div className="bt-setting-info">
                  <div className="bt-card-title">{t('settings.mergeMode')}</div>
                </div>
                <select
                  className="bt-select"
                  value={settings.proposalMergeMode}
                  onChange={(e) => {
                    void handleUpdateSettings({
                      proposalMergeMode: e.target.value as RuntimeSettings['proposalMergeMode'],
                    })
                  }}
                >
                  <option value="manual">{t('settings.mergeModeManual')}</option>
                  <option value="auto">{t('settings.mergeModeAuto')}</option>
                </select>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Visual + JSON Rule Editor Modal */}
      {editorState.open ? (
        <RuleEditorModal
          initialRule={editorState.rule}
          existingRules={rules}
          locale={locale}
          onSave={handleSaveRule}
          onSwitchToAiEdit={(ruleId) => { void handleAiEditRule(ruleId) }}
          onClose={() => setEditorState({ open: false })}
          t={t}
        />
      ) : null}
    </div>
  )
}
