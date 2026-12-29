import { useEffect, useState, type ReactElement } from 'react'
import type { LiveSessionStatus } from '../../shared/types.js'
import { bulletTimeApi } from '../api.js'
import { BulletTimeIcon, SkipIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'

export interface LiveStatusBarViewProps {
  sessionId: string
  running: boolean
  t: Translator
}

export function LiveStatusBarView({
  sessionId,
  running,
  t,
}: LiveStatusBarViewProps): ReactElement | null {
  const [status, setStatus] = useState<LiveSessionStatus | null>(null)
  const [bypassing, setBypassing] = useState(false)

  useEffect(() => {
    if (!running || !sessionId) {
      setStatus(null)
      setBypassing(false)
      return
    }
    let cancelled = false
    const poll = async () => {
      try {
        const res = await bulletTimeApi.getStatus(sessionId)
        if (!cancelled) {
          setStatus(res.status ?? null)
          if (!res.status || res.status.phase === 'idle') {
            setBypassing(false)
          }
        }
      } catch {
        // Ignore transient network errors while polling
      }
    }
    void poll()
    const timer = window.setInterval(() => { void poll() }, 650)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [sessionId, running])

  if (!status || status.phase === 'idle' || status.phase === 'buffering') {
    return null
  }

  const label =
    status.phase === 'checking'
      ? t('live.checking')
      : status.phase === 'retrying'
        ? `${t('live.retrying')} ${status.attempt}/${status.maxRetries}`
        : status.phase === 'hint_injected'
          ? t('live.hintInjected')
          : status.reason ?? ''

  const ruleText = status.ruleNames[0] || status.ruleIds[0] || ''

  const handleBypass = async () => {
    if (bypassing) return
    setBypassing(true)
    try {
      await bulletTimeApi.requestBypass(sessionId)
    } catch {
      setBypassing(false)
    }
  }

  return (
    <div className="bt-root">
      <div className="bt-live-bar" role="status" aria-live="polite">
        <div className="bt-live-left">
          <span className="bt-pulse" />
          <BulletTimeIcon size={14} />
          <strong>{label}</strong>
          {ruleText ? <span className="bt-card-id">· {ruleText}</span> : null}
        </div>
        {status.canBypass ? (
          <button
            type="button"
            className="bt-btn"
            disabled={bypassing}
            onClick={() => { void handleBypass() }}
          >
            <SkipIcon size={12} />
            {bypassing ? t('live.bypassing') : t('live.bypass')}
          </button>
        ) : null}
      </div>
    </div>
  )
}
