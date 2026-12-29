import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from 'react'
import type { ReflectionRecord, RuleProposal, SupportedLocale } from '../../shared/types.js'
import { resolveRuleName } from '../../shared/i18n.js'
import { bulletTimeApi } from '../api.js'
import { BulletTimeIcon, RollbackIcon, SpinnerIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'

export const REFLECT_TAB_ID = 'dsh-bullettime:reflect'
export const REFLECT_RESOURCE_PREFIX = 'dsh-resource://bullettime-reflect/session/'

export interface ParsedReflectAddress {
  childSessionId: string
  reflectionId?: string
}

export function buildReflectAddress(childSessionId: string, reflectionId?: string): string {
  const base = `${REFLECT_RESOURCE_PREFIX}${encodeURIComponent(childSessionId)}`
  if (!reflectionId) return base
  return `${base}?reflection=${encodeURIComponent(reflectionId)}`
}

export function parseReflectAddress(value: string): ParsedReflectAddress | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== 'dsh-resource:' || url.hostname.toLowerCase() !== 'bullettime-reflect') {
    return undefined
  }
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length !== 2 || parts[0] !== 'session') return undefined
  try {
    const childSessionId = decodeURIComponent(parts[1] ?? '')
    if (!childSessionId) return undefined
    const reflectionId = url.searchParams.get('reflection') ?? undefined
    return { childSessionId, reflectionId }
  } catch {
    return undefined
  }
}

export interface ReflectSideTabShellProps {
  childSessionId: string
  reflectionId?: string
  locale: SupportedLocale
  onOpenRuleLibrary: () => void
  t: Translator
  children?: ReactNode
}

export function ReflectSideTabShell({
  childSessionId,
  reflectionId,
  locale,
  onOpenRuleLibrary,
  t,
  children,
}: ReflectSideTabShellProps): ReactElement {
  const [reflection, setReflection] = useState<ReflectionRecord | null>(null)
  const [proposals, setProposals] = useState<RuleProposal[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const res = await bulletTimeApi.getReflectionDetail({
        id: reflectionId,
        childSessionId,
      })
      setReflection(res.reflection)
      setProposals(res.proposals)
      setErrorMsg(null)
    } catch {
      // Reflection may still be initializing
    }
  }, [childSessionId, reflectionId])

  useEffect(() => {
    void refresh()
    const intervalMs = reflection?.status === 'running' || !reflection ? 2200 : 8000
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void refresh()
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [refresh, reflection?.status])

  const handleApprove = async (p: RuleProposal) => {
    setBusyId(p.id)
    setErrorMsg(null)
    try {
      await bulletTimeApi.approveProposal(p.id)
      await refresh()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleReject = async (p: RuleProposal) => {
    setBusyId(p.id)
    setErrorMsg(null)
    try {
      await bulletTimeApi.rejectProposal(p.id)
      await refresh()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleRollback = async (p: RuleProposal) => {
    if (!p.snapshotId) return
    setBusyId(p.id)
    setErrorMsg(null)
    try {
      await bulletTimeApi.rollbackSnapshot(p.snapshotId)
      await refresh()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="bt-root bt-side-wrap" data-sidechat="" data-sidebar-chat="">
      <div className="bt-side-proposals">
        <div className="bt-card-head" style={{ alignItems: 'center', marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <BulletTimeIcon size={14} />
            <strong className="bt-card-title">{t('reflect.proposalsTitle')}</strong>
            <span className="bt-tab-count bt-num">{proposals.length}</span>
            {reflection?.status === 'running' ? <SpinnerIcon size={13} /> : null}
          </div>
          <button type="button" className="bt-btn bt-btn-ghost bt-btn-sm" onClick={onOpenRuleLibrary}>
            {t('reflect.openPage')}
          </button>
        </div>

        {errorMsg ? (
          <div className="bt-alert-error" style={{ marginBottom: 8 }}>
            {errorMsg}
          </div>
        ) : null}

        {proposals.length === 0 ? (
          <div className="bt-header-sub">{t('reflect.noProposals')}</div>
        ) : (
          <div className="bt-list">
            {proposals.map((p) => (
              <div key={p.id} className="bt-card" style={{ padding: '10px 12px' }}>
                <div className="bt-card-head">
                  <div>
                    <div className="bt-card-title">
                      {p.proposedRule
                        ? resolveRuleName(p.proposedRule, locale)
                        : p.targetRuleId}
                    </div>
                    <div className="bt-card-id">
                      {p.action.toUpperCase()} · {p.targetRuleId}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    {p.status === 'pending' ? (
                      <>
                        <button
                          type="button"
                          className="bt-btn bt-btn-primary bt-btn-sm"
                          disabled={busyId === p.id}
                          onClick={() => { void handleApprove(p) }}
                        >
                          {t('reflect.approve')}
                        </button>
                        <button
                          type="button"
                          className="bt-btn bt-btn-sm"
                          disabled={busyId === p.id}
                          onClick={() => { void handleReject(p) }}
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
                            disabled={busyId === p.id}
                            onClick={() => { void handleRollback(p) }}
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
                <p className="bt-card-desc" style={{ marginBottom: p.proposedRule?.hintPrompt ? 6 : 0 }}>
                  {p.rationale}
                </p>
                {p.proposedRule?.hintPrompt ? (
                  <pre className="bt-code-box">{p.proposedRule.hintPrompt}</pre>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bt-side-chat">{children}</div>
    </div>
  )
}
