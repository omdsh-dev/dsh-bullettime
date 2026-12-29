const STYLE_ID = 'dsh-bullettime-styles'

export const BULLETTIME_CSS = `
.bt-root {
  --bt-bg: var(--dsw-alias-bg-base, #ffffff);
  --bt-surface: var(--dsw-alias-bg-module-platform, #f7f8fa);
  --bt-surface-hover: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
  --bt-border: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  --bt-text: var(--dsw-alias-label-primary, #111827);
  --bt-text-secondary: var(--dsw-alias-label-secondary, #4b5563);
  --bt-text-muted: var(--dsw-alias-label-tertiary, #6b7280);
  --bt-accent: #3388bb;
  --bt-accent-soft: rgba(51, 136, 187, 0.12);
  --bt-danger: #dc2626;
  --bt-danger-soft: rgba(220, 38, 38, 0.12);
  --bt-warn: #d97706;
  --bt-warn-soft: rgba(217, 119, 6, 0.12);
  --bt-ok: #16a34a;
  --bt-ok-soft: rgba(22, 163, 74, 0.12);
  font-size: 13px;
  line-height: 1.5;
  color: var(--bt-text);
  box-sizing: border-box;
}
.bt-root *, .bt-root *::before, .bt-root *::after {
  box-sizing: border-box;
}

/* Main standalone page */
.bt-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  overflow: hidden;
  background: var(--bt-bg);
}
.bt-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 20px;
  padding-left: max(20px, var(--dsh-frame-leading-clearance, 20px));
  border-bottom: 1px solid var(--bt-border);
  flex-shrink: 0;
}
.bt-header-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.bt-header-title h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--bt-text);
}
.bt-header-sub {
  font-size: 12px;
  color: var(--bt-text-muted);
}
.bt-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 20px;
  border-bottom: 1px solid var(--bt-border);
  flex-shrink: 0;
}
.bt-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  border: none;
  background: transparent;
  color: var(--bt-text-secondary);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  border-bottom: 2px solid transparent;
}
.bt-tab:hover {
  color: var(--bt-text);
}
.bt-tab[data-active="true"] {
  color: var(--bt-accent);
  border-bottom-color: var(--bt-accent);
}
.bt-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 6px;
  min-width: 18px;
  height: 18px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--bt-accent-soft);
  color: var(--bt-accent);
}
.bt-badge-warn { background: var(--bt-warn-soft); color: var(--bt-warn); }
.bt-badge-danger { background: var(--bt-danger-soft); color: var(--bt-danger); }
.bt-badge-ok { background: var(--bt-ok-soft); color: var(--bt-ok); }
.bt-badge-muted { background: var(--bt-surface-hover); color: var(--bt-text-muted); }

.bt-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px 32px;
}

/* Toolbar & inputs */
.bt-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.bt-input, .bt-select, .bt-textarea {
  font: inherit;
  color: var(--bt-text);
  background: var(--bt-surface);
  border: 1px solid var(--bt-border);
  border-radius: 6px;
  padding: 6px 10px;
  outline: none;
}
.bt-input:focus, .bt-select:focus, .bt-textarea:focus {
  border-color: var(--bt-accent);
}
.bt-textarea {
  width: 100%;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
.bt-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  color: var(--bt-text);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.bt-btn:hover { background: var(--bt-surface-hover); }
.bt-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.bt-btn-primary {
  background: var(--bt-accent);
  border-color: var(--bt-accent);
  color: #ffffff;
}
.bt-btn-primary:hover { filter: brightness(1.06); background: var(--bt-accent); }
.bt-btn-danger {
  color: var(--bt-danger);
  border-color: var(--bt-danger-soft);
  background: var(--bt-danger-soft);
}

/* Rule cards / list */
.bt-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bt-card {
  border: 1px solid var(--bt-border);
  border-radius: 8px;
  background: var(--bt-surface);
  padding: 12px 14px;
}
.bt-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.bt-card-title {
  font-weight: 600;
  font-size: 13px;
  color: var(--bt-text);
}
.bt-card-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  color: var(--bt-text-muted);
}
.bt-card-desc {
  margin: 6px 0;
  font-size: 12px;
  color: var(--bt-text-secondary);
}
.bt-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}
.bt-code-box {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--bt-border);
  background: var(--bt-bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--bt-text-secondary);
}

/* Toggle switch */
.bt-switch {
  position: relative;
  display: inline-block;
  width: 34px;
  height: 19px;
  flex-shrink: 0;
}
.bt-switch input {
  opacity: 0;
  width: 0;
  height: 0;
}
.bt-switch-slider {
  position: absolute;
  inset: 0;
  cursor: pointer;
  background: var(--bt-border);
  border-radius: 999px;
  transition: background 0.15s ease;
}
.bt-switch-slider::before {
  content: '';
  position: absolute;
  width: 15px;
  height: 15px;
  left: 2px;
  top: 2px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.15s ease;
}
.bt-switch input:checked + .bt-switch-slider {
  background: var(--bt-accent);
}
.bt-switch input:checked + .bt-switch-slider::before {
  transform: translateX(15px);
}

/* Live composer status bar */
.bt-live-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  margin: 4px 0;
  border-radius: 8px;
  border: 1px solid var(--bt-accent);
  background: var(--bt-accent-soft);
  font-size: 12px;
  color: var(--bt-text);
}
.bt-live-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.bt-pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bt-accent);
  flex-shrink: 0;
  animation: btPulse 1.2s ease-in-out infinite;
}
@keyframes btPulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.82); }
}

/* Turn-tail controls */
.bt-turn-tail {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 2px 0;
}
.bt-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 12px;
  cursor: pointer;
}
.bt-pill-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
  color: var(--dsw-alias-label-primary, #111827);
}
.bt-pill-badge {
  border-color: var(--bt-border);
  background: var(--bt-accent-soft);
  color: var(--bt-accent);
}
.bt-turn-detail {
  width: 100%;
  margin-top: 4px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  font-size: 12px;
}

/* Right sidebar reflection tab */
.bt-side-wrap {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  overflow: hidden;
  background: var(--bt-bg);
}
.bt-side-proposals {
  border-bottom: 1px solid var(--bt-border);
  background: var(--bt-surface);
  padding: 10px 12px;
  max-height: 44%;
  overflow-y: auto;
  flex-shrink: 0;
}
.bt-side-chat {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* Modal overlay */
.bt-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(0, 0, 0, 0.48);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.bt-modal {
  width: min(680px, 100%);
  max-height: 88vh;
  overflow-y: auto;
  border-radius: 10px;
  border: 1px solid var(--bt-border);
  background: var(--bt-bg);
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.bt-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bt-field label {
  font-size: 12px;
  font-weight: 500;
  color: var(--bt-text-secondary);
}
.bt-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.bt-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
  border-bottom: 1px solid var(--bt-border);
}
.bt-diff-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 8px;
}
@media (max-width: 720px) {
  .bt-grid-2, .bt-diff-grid {
    grid-template-columns: 1fr;
  }
}
`

let styleMountCount = 0

export function mountBulletTimeStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  styleMountCount += 1
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = BULLETTIME_CSS
    document.head.appendChild(style)
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    styleMountCount = Math.max(0, styleMountCount - 1)
    if (styleMountCount === 0) {
      const el = document.getElementById(STYLE_ID)
      if (el) el.remove()
    }
  }
}
