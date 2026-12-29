import { useEffect, useState, type ReactElement } from 'react'
import { bulletTimeApi } from '../api.js'
import { BulletTimeIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'

export interface SettingsCardViewProps {
  onOpenPanel: () => void
  t: Translator
}

export function SettingsCardView({ onOpenPanel, t }: SettingsCardViewProps): ReactElement {
  const [enabled, setEnabled] = useState(true)
  const [pendingCount, setPendingCount] = useState(0)

  useEffect(() => {
    let cancelled = false
    bulletTimeApi
      .getStatus()
      .then((res) => {
        if (cancelled) return
        setEnabled(res.enabled)
        setPendingCount(res.pendingProposals)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const toggle = async (next: boolean) => {
    setEnabled(next)
    try {
      await bulletTimeApi.updateSettings({ enabled: next })
    } catch {
      setEnabled(!next)
    }
  }

  return (
    <div className="bt-root">
      <div className="bt-setting-row">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <BulletTimeIcon size={18} />
          <div>
            <div className="bt-card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{t('panel.title')}</span>
              {pendingCount > 0 ? (
                <span className="bt-badge bt-badge-warn">{pendingCount}</span>
              ) : null}
            </div>
            <div className="bt-header-sub">{t('settings.cardDesc')}</div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="bt-btn" onClick={onOpenPanel}>
            {t('settings.openManager')}
          </button>
          <label className="bt-switch">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => { void toggle(e.target.checked) }}
            />
            <span className="bt-switch-slider" />
          </label>
        </div>
      </div>
    </div>
  )
}
