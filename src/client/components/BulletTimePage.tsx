import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type {
  BulletTimeAuditEvent,
  BulletTimeRule,
  ReflectionRecord,
  RollbackSnapshot,
  RuleProposal,
  RuntimeSettings,
} from '../../shared/types.js'
import { bulletTimeApi, type OverviewResponse } from '../api.js'
import { BulletTimeIcon, RollbackIcon, SparkReflectIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'
import { RuleEditorModal } from './RuleEditorModal.tsx'

type SubTab = 'rules' | 'reflections' | 'audit' | 'settings'

export interface BulletTimePageViewProps {
  onOpenReflection: (childSessionId: string, reflectionId: string, sourceSessionId?: string) => void
  t: Translator
}

export function BulletTimePageView({
  onOpenReflection,
  t,
}: BulletTimePageViewProps): ReactElement {
  const [tab, setTab] = useState<SubTab>('rules')
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Rule Library filters & editor state
  const [search, setSearch] = useState('')
  const [hookFilter, setHookFilter] = useState<'all' | 'pre_tool' | 'pre_finish'>('all')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null)
  const [editorState, setEditorState] = useState<{ open: boolean; rule?: BulletTimeRule }>({
    open: false,
  })
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Local draft state for text/number settings so typing never triggers per-keystroke
  // POSTs and 5s background polls never overwrite in-flight user edits.
  const [draftRetries, setDraftRetries] = useState<string>('')
  const [draftProvider, setDraftProvider] = useState<string>('')
  const [draftModel, setDraftModel] = useState<string>('')
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)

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
  const hitCounts = overview?.ruleHitCounts ?? {}
  const settings = overview?.settings

  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === 'pending'),
    [proposals],
  )

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rules.filter((r) => {
      if (hookFilter !== 'all' && r.hook !== hookFilter) return false
      if (categoryFilter !== 'all' && (r.category ?? 'custom') !== categoryFilter) return false
      if (!q) return true
      return (
        r.id.toLowerCase().includes(q)
        || r.name.toLowerCase().includes(q)
        || r.description.toLowerCase().includes(q)
        || JSON.stringify(r.match).toLowerCase().includes(q)
      )
    })
  }, [rules, search, hookFilter, categoryFilter])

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
    if (!res.ok) throw new Error(res.error || 'Failed to save rule')
    bulletTimeApi.invalidateStatusCache()
    await refresh()
  }

  const handleDeleteRule = async (id: string) => {
    if (!window.confirm(`Delete rule "${id}"? (A rollback snapshot will be saved automatically.)`)) {
      return
    }
    await runMutation(async () => {
      await bulletTimeApi.deleteRule(id)
    })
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
      if (!Array.isArray(incoming)) throw new Error('Expected a JSON array or { rules: [...] }')
      const res = await bulletTimeApi.importRules(incoming, 'merge')
      if (!res.ok) throw new Error((res.errors ?? ['Import failed']).join('\n'))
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
      setError('maxRetries must be an integer between 0 and 10.')
      return
    }
    setSavingSettings(true)
    try {
      await runMutation(async () => {
        await bulletTimeApi.updateSettings({
          maxRetries: parsedRetries,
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

  return (
    <div className="bt-root bt-page">
      <div className="bt-header">
        <div className="bt-header-title">
          <BulletTimeIcon size={20} />
          <div>
            <h1>{t('panel.title')}</h1>
            <div className="bt-header-sub">{t('panel.subtitle')}</div>
          </div>
        </div>
        {settings ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="bt-header-sub">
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

      <div className="bt-tabs" role="tablist">
        <button
          type="button"
          className="bt-tab"
          data-active={tab === 'rules'}
          onClick={() => setTab('rules')}
        >
          {t('tab.rules')}
          <span className="bt-badge bt-badge-muted">{rules.length}</span>
        </button>
        <button
          type="button"
          className="bt-tab"
          data-active={tab === 'reflections'}
          onClick={() => setTab('reflections')}
        >
          <SparkReflectIcon size={13} />
          {t('tab.reflections')}
          {pendingProposals.length > 0 ? (
            <span className="bt-badge bt-badge-warn">{pendingProposals.length}</span>
          ) : null}
        </button>
        <button
          type="button"
          className="bt-tab"
          data-active={tab === 'audit'}
          onClick={() => setTab('audit')}
        >
          {t('tab.audit')}
          <span className="bt-badge bt-badge-muted">{recentAudit.length}</span>
        </button>
        <button
          type="button"
          className="bt-tab"
          data-active={tab === 'settings'}
          onClick={() => setTab('settings')}
        >
          {t('tab.settings')}
        </button>
      </div>

      <div className="bt-body">
        {error ? (
          <div className="bt-card" style={{ borderColor: 'var(--bt-danger)', marginBottom: 12 }}>
            <span style={{ color: 'var(--bt-danger)' }}>{error}</span>
          </div>
        ) : null}

        {loading && !overview ? (
          <div className="bt-header-sub">Loading…</div>
        ) : null}

        {/* TAB 1: Rule Library */}
        {tab === 'rules' && overview ? (
          <div>
            <div className="bt-toolbar">
              <input
                className="bt-input"
                style={{ flex: '1 1 220px' }}
                placeholder={t('rules.searchPlaceholder')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                className="bt-select"
                value={hookFilter}
                onChange={(e) => setHookFilter(e.target.value as typeof hookFilter)}
              >
                <option value="all">{t('rules.filterAll')} hooks</option>
                <option value="pre_tool">pre_tool</option>
                <option value="pre_finish">pre_finish</option>
              </select>
              <select
                className="bt-select"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
              >
                <option value="all">{t('rules.filterAll')}</option>
                <option value="safety">safety</option>
                <option value="verification">verification</option>
                <option value="hygiene">hygiene</option>
                <option value="loop-guard">loop-guard</option>
                <option value="custom">custom</option>
              </select>
              <button
                type="button"
                className="bt-btn bt-btn-primary"
                onClick={() => setEditorState({ open: true })}
              >
                + {t('rules.new')}
              </button>
              <button type="button" className="bt-btn" onClick={handleExportJson}>
                {t('rules.export')}
              </button>
              <button
                type="button"
                className="bt-btn"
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
                className="bt-btn"
                onClick={() => { void handleResetDefaults() }}
              >
                {t('rules.reset')}
              </button>
            </div>

            <div className="bt-list">
              {filteredRules.map((rule) => {
                const isExpanded = expandedRuleId === rule.id
                const hits = hitCounts[rule.id] ?? 0
                return (
                  <div key={rule.id} className="bt-card">
                    <div className="bt-card-head">
                      <div
                        style={{ flex: 1, cursor: 'pointer' }}
                        onClick={() => setExpandedRuleId(isExpanded ? null : rule.id)}
                      >
                        <div className="bt-card-title">{rule.name}</div>
                        <div className="bt-card-id">{rule.id}</div>
                        <div className="bt-card-desc">{rule.description}</div>
                        <div className="bt-meta-row">
                          <span className="bt-badge">{rule.hook}</span>
                          <span
                            className={`bt-badge ${rule.severity === 'hard_deny' ? 'bt-badge-danger' : 'bt-badge-warn'}`}
                          >
                            {rule.severity}
                          </span>
                          <span className="bt-badge bt-badge-muted">
                            {rule.category ?? 'custom'}
                          </span>
                          <span className="bt-badge bt-badge-muted">
                            {rule.source === 'reflected'
                              ? t('rules.sourceReflected')
                              : rule.source === 'custom'
                                ? t('rules.sourceCustom')
                                : t('rules.sourceBuiltin')}
                          </span>
                          <span className="bt-badge bt-badge-muted">
                            P{rule.priority}
                          </span>
                          {rule.confirmWithLlm === false ? (
                            <span className="bt-badge bt-badge-danger">Zero-LLM</span>
                          ) : null}
                          {hits > 0 ? (
                            <span className="bt-badge bt-badge-ok">
                              {t('rules.hits', { count: hits })}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <button
                          type="button"
                          className="bt-btn"
                          onClick={() => setEditorState({ open: true, rule })}
                        >
                          {t('rules.edit')}
                        </button>
                        <button
                          type="button"
                          className="bt-btn bt-btn-danger"
                          onClick={() => { void handleDeleteRule(rule.id) }}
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
                      <div>
                        <div className="bt-code-box">
                          <strong>Stage-1 Match:</strong>
                          {'\n'}
                          {JSON.stringify(rule.match, null, 2)}
                        </div>
                        {rule.llmCheckPrompt ? (
                          <div className="bt-code-box">
                            <strong>Stage-2 LLM Guidance:</strong>
                            {'\n'}
                            {rule.llmCheckPrompt}
                          </div>
                        ) : null}
                        <div className="bt-code-box">
                          <strong>Fallback Hint (after 3 retries):</strong>
                          {'\n'}
                          {rule.hintPrompt}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}

        {/* TAB 2: Reflections & Pending Proposals */}
        {tab === 'reflections' && overview ? (
          <div className="bt-list" style={{ gap: 18 }}>
            <section>
              <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>{t('reflections.pendingTitle')}</h3>
              {proposals.length === 0 ? (
                <div className="bt-card bt-header-sub">{t('reflections.emptyPending')}</div>
              ) : (
                <div className="bt-list">
                  {proposals.map((p: RuleProposal) => (
                    <div key={p.id} className="bt-card">
                      <div className="bt-card-head">
                        <div>
                          <div className="bt-card-title">
                            {p.proposedRule?.name || p.targetRuleId}
                          </div>
                          <div className="bt-card-id">
                            {p.action.toUpperCase()} · {p.targetRuleId} · source: {p.sourceSessionId.slice(0, 12)} · {new Date(p.createdAt).toLocaleString()}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          {p.status === 'pending' ? (
                            <>
                              <button
                                type="button"
                                className="bt-btn bt-btn-primary"
                                onClick={() => { void handleApproveProposal(p.id) }}
                              >
                                {t('reflect.approve')}
                              </button>
                              <button
                                type="button"
                                className="bt-btn"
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
                                  className="bt-btn"
                                  onClick={() => { void handleRollback(p.snapshotId!) }}
                                >
                                  <RollbackIcon size={12} />
                                  {t('reflect.rollback')}
                                </button>
                              ) : null}
                            </>
                          ) : (
                            <span className="bt-badge bt-badge-muted">
                              {p.status === 'rolled_back' ? t('reflect.rolledBack') : t('reflect.rejected')}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="bt-card-desc">{p.rationale}</div>
                      {p.evidenceSummary ? (
                        <div className="bt-header-sub">Evidence: {p.evidenceSummary}</div>
                      ) : null}
                      {p.proposedRule ? (
                        <div className="bt-diff-grid">
                          {p.previousRule ? (
                            <div className="bt-code-box">
                              <strong>Previous:</strong>
                              {'\n'}
                              {JSON.stringify(
                                { match: p.previousRule.match, hintPrompt: p.previousRule.hintPrompt },
                                null,
                                2,
                              )}
                            </div>
                          ) : null}
                          <div className="bt-code-box">
                            <strong>Proposed:</strong>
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
              <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>{t('reflections.historyTitle')}</h3>
              <div className="bt-list">
                {reflections.map((ref: ReflectionRecord) => (
                  <div key={ref.id} className="bt-card bt-card-head">
                    <div>
                      <div className="bt-card-title">
                        Reflection · {ref.sourceSessionId.slice(0, 14)}
                      </div>
                      <div className="bt-card-id">
                        {ref.trigger} · {ref.status} · proposals: {ref.proposalIds.length} · {new Date(ref.createdAt).toLocaleString()}
                      </div>
                      {ref.triggerReason ? (
                        <div className="bt-header-sub">Signal: {ref.triggerReason}</div>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="bt-btn"
                      onClick={() => onOpenReflection(ref.childSessionId, ref.id, ref.sourceSessionId)}
                    >
                      {t('reflections.openInSidebar')}
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {snapshots.length > 0 ? (
              <section>
                <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>{t('reflections.snapshotsTitle')}</h3>
                <div className="bt-list">
                  {snapshots.slice(0, 15).map((snap: RollbackSnapshot) => (
                    <div key={snap.id} className="bt-card bt-card-head">
                      <div>
                        <div className="bt-card-title">{snap.reason}</div>
                        <div className="bt-card-id">
                          {snap.id} · {snap.rules.length} rules · {new Date(snap.createdAt).toLocaleString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="bt-btn"
                        onClick={() => { void handleRollback(snap.id) }}
                      >
                        <RollbackIcon size={12} />
                        {t('reflections.restoreSnapshot')}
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
            <div className="bt-card bt-header-sub">{t('audit.empty')}</div>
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
                          {ev.action}
                        </span>
                        <span className="bt-badge">{ev.hook}</span>
                        <strong>{ev.matchedRuleIds.join(', ')}</strong>
                        {ev.llmCheckResult?.mode ? (
                          <span className="bt-badge bt-badge-muted">
                            Stage-2: {ev.llmCheckResult.mode}
                          </span>
                        ) : null}
                      </div>
                      <div className="bt-card-id" style={{ marginTop: 4 }}>
                        session: {ev.sessionId.slice(0, 14)} · retries: {ev.retryCount} · {new Date(ev.timestamp).toLocaleString()}
                      </div>
                    </div>
                    {ev.matchedRuleIds[0] ? (
                      <button
                        type="button"
                        className="bt-btn"
                        onClick={() => {
                          void bulletTimeApi.toggleRule(ev.matchedRuleIds[0], false).then(() => refresh())
                        }}
                      >
                        {t('audit.disableRule')}
                      </button>
                    ) : null}
                  </div>
                  <div className="bt-card-desc">{ev.reason}</div>
                  {ev.hintInjected ? (
                    <div className="bt-code-box">{ev.hintInjected}</div>
                  ) : null}
                </div>
              ))}
            </div>
          )
        ) : null}

        {/* TAB 4: Settings */}
        {tab === 'settings' && settings ? (
          <div className="bt-card">
            <div className="bt-setting-row">
              <div>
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
              <div>
                <div className="bt-card-title">{t('settings.maxRetries')}</div>
                <div className="bt-header-sub">{t('settings.maxRetriesDesc')}</div>
              </div>
              <input
                type="number"
                min={0}
                max={10}
                className="bt-input"
                style={{ width: 84 }}
                value={draftRetries}
                onChange={(e) => {
                  setDraftRetries(e.target.value)
                  setSettingsDirty(true)
                }}
              />
            </div>

            <div className="bt-setting-row">
              <div>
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
              <div style={{ flex: 1 }}>
                <div className="bt-card-title">{t('settings.judgeModel')}</div>
                <div className="bt-header-sub">{t('settings.judgeModelDesc')}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="bt-input"
                  style={{ width: 140 }}
                  placeholder={t('settings.judgeProvider')}
                  value={draftProvider}
                  onChange={(e) => {
                    setDraftProvider(e.target.value)
                    setSettingsDirty(true)
                  }}
                />
                <input
                  className="bt-input"
                  style={{ width: 190 }}
                  placeholder="(reuse session model)"
                  value={draftModel}
                  onChange={(e) => {
                    setDraftModel(e.target.value)
                    setSettingsDirty(true)
                  }}
                />
                {settingsDirty ? (
                  <button
                    type="button"
                    className="bt-btn bt-btn-primary"
                    disabled={savingSettings}
                    onClick={() => { void handleSaveDraftSettings() }}
                  >
                    {t('rules.save')}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="bt-setting-row">
              <div>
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

            <div className="bt-setting-row" style={{ borderBottom: 'none' }}>
              <div>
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

      {editorState.open ? (
        <RuleEditorModal
          initialRule={editorState.rule}
          existingRules={rules}
          onSave={handleSaveRule}
          onClose={() => setEditorState({ open: false })}
          t={t}
        />
      ) : null}
    </div>
  )
}
