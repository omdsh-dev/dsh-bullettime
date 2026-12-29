import { useEffect, useState, type ReactElement } from 'react'
import type { BulletTimeAuditEvent } from '../../shared/types.js'
import { bulletTimeApi } from '../api.js'
import { BulletTimeIcon, SparkReflectIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'

export interface TurnTailControlsViewProps {
  sessionId: string
  seq: number
  turnStartSeq?: number
  onOpenReflection: (childSessionId: string, reflectionId: string) => void
  t: Translator
}

export function TurnTailControlsView({
  sessionId,
  seq,
  turnStartSeq,
  onOpenReflection,
  t,
}: TurnTailControlsViewProps): ReactElement | null {
  const [starting, setStarting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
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
          // Strictly scope badges to the turn whose sequence range contains `ev.turnSeq`!
          if (ev.turnSeq === undefined) return false
          const minSeq = turnStartSeq !== undefined ? turnStartSeq : 0
          return ev.turnSeq >= minSeq && ev.turnSeq <= seq
        })
        setEvents(relevant.slice(0, 5))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [sessionId, seq, turnStartSeq])

  if (isReflection) return null

  const handleReflect = async () => {
    if (starting) return
    setStarting(true)
    setErrorMsg(null)
    try {
      const res = await bulletTimeApi.startReflection({
        sessionId,
        forkAtSeq: seq,
      })
      onOpenReflection(res.reflection.childSessionId, res.reflection.id)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setStarting(false)
    }
  }

  const latestEvent = events[0]
  const badgeLabel = latestEvent
    ? latestEvent.action === 'retry_pass'
      ? t('turnTail.badgeRetries', { count: Math.max(1, latestEvent.retryCount) })
      : latestEvent.action === 'hint_injected'
        ? t('turnTail.badgeHint')
        : latestEvent.action === 'hard_deny'
          ? t('turnTail.badgeHardDeny')
          : t('turnTail.badgeBypassed')
    : null

  return (
    <div className="bt-root">
      <div className="bt-turn-tail">
        <button
          type="button"
          className="bt-pill-btn"
          title={t('turnTail.reflectTitle')}
          disabled={starting}
          data-action-ongoing={starting ? '' : undefined}
          onClick={() => { void handleReflect() }}
        >
          <SparkReflectIcon size={13} />
          <span>{starting ? t('turnTail.reflecting') : t('turnTail.reflectBtn')}</span>
        </button>

        {badgeLabel ? (
          <button
            type="button"
            className="bt-pill-btn bt-pill-badge"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            <BulletTimeIcon size={12} />
            <span>{badgeLabel}</span>
          </button>
        ) : null}

        {errorMsg ? (
          <span className="bt-badge bt-badge-danger">{errorMsg}</span>
        ) : null}

        {expanded && latestEvent ? (
          <div className="bt-turn-detail">
            <div>
              <strong>{latestEvent.matchedRuleIds.join(', ')}</strong>
              {' · '}
              <span>{latestEvent.reason}</span>
            </div>
            {latestEvent.hintInjected ? (
              <div className="bt-code-box">{latestEvent.hintInjected}</div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
