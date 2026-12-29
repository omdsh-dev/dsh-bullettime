import { useEffect, useState, type ReactElement } from 'react'
import type { BulletTimeAuditEvent, SupportedLocale } from '../../shared/types.js'
import { bulletTimeApi } from '../api.js'
import { BulletTimeIcon, SparkReflectIcon, SpinnerIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'

export interface AssistantReflectActionProps {
  sessionId: string
  forkAtSeq?: number
  locale: SupportedLocale
  onOpenReflection: (childSessionId: string, reflectionId: string) => void
  t: Translator
}

/**
 * Native 28×28 icon action placed inside DSH's `conversation.chat.assistant-actions`
 * row (alongside Copy / Like / Dislike / Branch). Matches DSH's exact icon metrics
 * and carries `data-action-ongoing` while launching the SideChat reflection.
 */
export function AssistantReflectActionView({
  sessionId,
  forkAtSeq,
  locale,
  onOpenReflection,
  t,
}: AssistantReflectActionProps): ReactElement | null {
  const [starting, setStarting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [isReflection, setIsReflection] = useState(false)

  useEffect(() => {
    let cancelled = false
    bulletTimeApi
      .getCachedStatus(sessionId)
      .then((res) => {
        if (!cancelled && res.isReflectionSession) setIsReflection(true)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [sessionId])

  if (isReflection) return null

  const handleReflect = async () => {
    if (starting) return
    setStarting(true)
    setErrorMsg(null)
    try {
      const res = await bulletTimeApi.startReflection({
        sessionId,
        ...(forkAtSeq !== undefined ? { forkAtSeq } : {}),
        locale,
      })
      onOpenReflection(res.reflection.childSessionId, res.reflection.id)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setStarting(false)
    }
  }

  const label = starting
    ? t('turnTail.reflecting')
    : errorMsg
      ? `${t('turnTail.reflectBtn')}: ${errorMsg}`
      : t('turnTail.reflectBtn')

  return (
    <button
      type="button"
      className="bt-assistant-action"
      title={errorMsg ? `${t('turnTail.reflectTitle')} (${errorMsg})` : t('turnTail.reflectTitle')}
      aria-label={label}
      disabled={starting}
      data-action-ongoing={starting ? '' : undefined}
      data-error={errorMsg ? '' : undefined}
      onClick={() => { void handleReflect() }}
    >
      {starting ? <SpinnerIcon size={16} /> : <SparkReflectIcon size={16} />}
    </button>
  )
}

export interface TurnTailControlsViewProps {
  sessionId: string
  seq: number
  turnStartSeq?: number
  t: Translator
}

/**
 * Turn-tail interception badge: renders NOTHING on ordinary turns so normal
 * messages stay 100% uncluttered. Only renders a compact clickable pill when
 * BulletTime actually intercepted/retried/hard-denied during this turn.
 */
export function TurnTailControlsView({
  sessionId,
  seq,
  turnStartSeq,
  t,
}: TurnTailControlsViewProps): ReactElement | null {
  const [events, setEvents] = useState<BulletTimeAuditEvent[]>([])
  const [expanded, setExpanded] = useState(false)
  const [isReflection, setIsReflection] = useState(false)

  useEffect(() => {
    let cancelled = false
    bulletTimeApi
      .getCachedStatus(sessionId)
      .then((res) => {
        if (cancelled) return
        if (res.isReflectionSession) {
          setIsReflection(true)
          return
        }
        const relevant = (res.recentAudit ?? []).filter((ev) => {
          if (ev.action === 'pass' || ev.action === 'suppressed') return false
          if (ev.turnSeq === undefined) return false
          const minSeq = turnStartSeq !== undefined ? turnStartSeq : 0
          return ev.turnSeq >= minSeq && ev.turnSeq <= seq
        })
        setEvents(relevant.slice(0, 5))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [sessionId, seq, turnStartSeq])

  if (isReflection || events.length === 0) return null

  const latestEvent = events[0]
  const badgeLabel =
    latestEvent.action === 'retry_pass'
      ? t('turnTail.badgeRetries', { count: Math.max(1, latestEvent.retryCount) })
      : latestEvent.action === 'hint_injected'
        ? t('turnTail.badgeHint')
        : latestEvent.action === 'hard_deny'
          ? t('turnTail.badgeHardDeny')
          : t('turnTail.badgeBypassed')

  const toneClass =
    latestEvent.action === 'hard_deny'
      ? 'bt-pill-danger'
      : latestEvent.action === 'hint_injected'
        ? 'bt-pill-warn'
        : latestEvent.action === 'retry_pass'
          ? 'bt-pill-ok'
          : 'bt-pill-accent'

  return (
    <div className="bt-root bt-turn-tail">
      <button
        type="button"
        className={`bt-turn-badge ${toneClass}`}
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <BulletTimeIcon size={12} />
        <span>{badgeLabel}</span>
      </button>

      {expanded ? (
        <div className="bt-turn-detail">
          <div className="bt-turn-detail-head">
            <strong>{latestEvent.matchedRuleNames.join(', ') || latestEvent.matchedRuleIds.join(', ')}</strong>
            <span className="bt-card-id">{latestEvent.matchedRuleIds.join(', ')}</span>
          </div>
          <p className="bt-card-desc" style={{ marginBottom: latestEvent.hintInjected ? 6 : 0 }}>
            {latestEvent.reason}
          </p>
          {latestEvent.hintInjected ? (
            <pre className="bt-code-box">{latestEvent.hintInjected}</pre>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
