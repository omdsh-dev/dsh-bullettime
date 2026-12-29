const STYLE_ID = 'dsh-bullettime-styles'

export const BULLETTIME_CSS = `
/* ==========================================================================
   dsh-bullettime — Production UI Styles
   Aligned with DSH --dsw-* design tokens & uiux-design neutral surface hierarchy
   ========================================================================== */

.bt-root {
  --bt-bg: var(--dsw-alias-bg-base, #ffffff);
  --bt-tray: var(--dsw-alias-bg-module-platform, #f6f7f9);
  --bt-surface: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, #ffffff));
  --bt-surface-subtle: var(--dsw-alias-markdown-code-block, rgba(128, 128, 128, 0.06));
  --bt-hover: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.045));
  --bt-border: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  --bt-border-strong: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.3));
  --bt-text: var(--dsw-alias-label-primary, #111827);
  --bt-text-secondary: var(--dsw-alias-label-secondary, #4b5563);
  --bt-text-muted: var(--dsw-alias-label-tertiary, #6b7280);
  --bt-accent: #4176e6;
  --bt-accent-soft: color-mix(in srgb, var(--bt-accent) 11%, transparent);
  --bt-accent-border: color-mix(in srgb, var(--bt-accent) 28%, transparent);
  --bt-danger: var(--dsw-alias-state-error-primary, #dc2626);
  --bt-danger-soft: color-mix(in srgb, var(--bt-danger) 11%, transparent);
  --bt-warn: #d97706;
  --bt-warn-soft: color-mix(in srgb, var(--bt-warn) 12%, transparent);
  --bt-ok: #16a34a;
  --bt-ok-soft: color-mix(in srgb, var(--bt-ok) 12%, transparent);
  --bt-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --bt-radius-sm: var(--dsw-radius-sm, 6px);
  --bt-radius-md: var(--dsw-radius-md, 8px);
  --bt-radius-lg: var(--dsw-radius-lg, 12px);
  --bt-shadow-card: 0 1px 2px rgba(0, 0, 0, 0.04);
  --bt-shadow-modal: var(--dsw-elevation-panel, 0 16px 40px rgba(0, 0, 0, 0.18));
  --bt-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;

  font-size: 13.5px;
  line-height: 1.5;
  color: var(--bt-text);
  box-sizing: border-box;
}

@media (prefers-color-scheme: dark) {
  .bt-root {
    --bt-accent: #7aaaff;
    --bt-warn: #f59e0b;
    --bt-ok: #22c55e;
  }
}

:is([data-theme="dark"], .dark) .bt-root {
  --bt-accent: #7aaaff;
  --bt-warn: #f59e0b;
  --bt-ok: #22c55e;
}

.bt-root *, .bt-root *::before, .bt-root *::after {
  box-sizing: border-box;
}

.bt-num {
  font-variant-numeric: tabular-nums;
}

.bt-mono {
  font-family: var(--bt-mono);
}

/* ==========================================================================
   Main Standalone Page Shell
   ========================================================================== */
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
  gap: 16px;
  padding: 14px 24px;
  padding-left: max(24px, var(--dsh-frame-leading-clearance, 24px));
  border-bottom: 1px solid var(--bt-border);
  background: var(--bt-bg);
  flex-shrink: 0;
}

.bt-header-title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.bt-brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: var(--bt-radius-md);
  background: var(--bt-accent-soft);
  color: var(--bt-accent);
  flex-shrink: 0;
}

.bt-brand-mark-sm {
  width: 30px;
  height: 30px;
}

.bt-header-title h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--bt-text);
  line-height: 1.3;
}

.bt-header-sub {
  font-size: 12px;
  color: var(--bt-text-muted);
  line-height: 1.4;
}

.bt-header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.bt-master-toggle {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--bt-border);
  background: var(--bt-tray);
}

.bt-body {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 40px;
}

.bt-container {
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* ==========================================================================
   Principle Overview Tray + KPI Strip + 4-Stage Pipeline
   ========================================================================== */
.bt-overview-tray {
  border-radius: var(--bt-radius-lg);
  border: 1px solid var(--bt-border);
  background: var(--bt-tray);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bt-overview-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.bt-overview-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.bt-overview-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--bt-radius-sm);
  background: var(--bt-surface);
  border: 1px solid var(--bt-border);
  color: var(--bt-accent);
  flex-shrink: 0;
}

.bt-overview-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--bt-text);
  line-height: 1.3;
}

.bt-overview-sub {
  font-size: 12px;
  color: var(--bt-text-muted);
  line-height: 1.4;
}

.bt-kpi-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}

.bt-kpi-card {
  border-radius: var(--bt-radius-md);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  box-shadow: var(--bt-shadow-card);
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.bt-kpi-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--bt-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bt-kpi-value {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--bt-text);
  font-variant-numeric: tabular-nums;
}

.bt-kpi-accent { color: var(--bt-accent); }
.bt-kpi-ok { color: var(--bt-ok); }
.bt-kpi-warn { color: var(--bt-warn); }

.bt-kpi-rate {
  font-size: 11.5px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bt-ok-soft);
  color: var(--bt-ok);
}

.bt-kpi-foot {
  font-size: 11px;
  color: var(--bt-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Smooth grid-template-rows collapse (no bounce) */
.bt-collapse-wrap {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 220ms var(--bt-ease);
}

.bt-collapse-wrap[data-open="true"] {
  grid-template-rows: 1fr;
}

.bt-collapse-inner {
  overflow: hidden;
}

.bt-pipeline {
  display: grid;
  grid-template-columns: 1fr auto 1fr auto 1fr auto 1fr;
  align-items: stretch;
  gap: 8px;
  padding-top: 2px;
}

.bt-stage-card {
  border-radius: var(--bt-radius-md);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  box-shadow: var(--bt-shadow-card);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.bt-stage-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bt-stage-step {
  font-family: var(--bt-mono);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--bt-text-muted);
}

.bt-stage-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  background: var(--bt-surface-subtle);
  color: var(--bt-text-secondary);
}

.bt-stage-icon-accent { background: var(--bt-accent-soft); color: var(--bt-accent); }
.bt-stage-icon-ok { background: var(--bt-ok-soft); color: var(--bt-ok); }
.bt-stage-icon-warn { background: var(--bt-warn-soft); color: var(--bt-warn); }

.bt-stage-tag {
  margin-left: auto;
  font-size: 10.5px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bt-tray);
  border: 1px solid var(--bt-border);
  color: var(--bt-text-secondary);
  white-space: nowrap;
}

.bt-stage-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bt-text);
  line-height: 1.3;
}

.bt-stage-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bt-text-secondary);
  flex: 1;
}

.bt-stage-metric {
  margin-top: 2px;
  padding-top: 6px;
  border-top: 1px solid var(--bt-border);
  font-size: 11px;
  font-weight: 500;
  color: var(--bt-text-muted);
  font-variant-numeric: tabular-nums;
}

.bt-stage-arrow {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--bt-text-muted);
  opacity: 0.65;
}

/* ==========================================================================
   Navigation Tabs
   ========================================================================== */
.bt-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  border-bottom: 1px solid var(--bt-border);
}

.bt-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 9px 14px;
  border: none;
  background: transparent;
  color: var(--bt-text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: color 140ms var(--bt-ease), border-color 140ms var(--bt-ease);
}

.bt-tab:hover {
  color: var(--bt-text);
}

.bt-tab[data-active="true"] {
  color: var(--bt-accent);
  border-bottom-color: var(--bt-accent);
}

.bt-tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: var(--bt-hover);
  color: var(--bt-text-muted);
}

/* ==========================================================================
   Toolbar, Inputs & Buttons
   ========================================================================== */
.bt-section-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bt-section-title {
  margin: 0 0 8px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--bt-text);
}

.bt-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bt-toolbar-spacer {
  flex: 1 1 8px;
}

.bt-search-wrap {
  position: relative;
  flex: 1 1 220px;
  max-width: 340px;
}

.bt-search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--bt-text-muted);
  pointer-events: none;
}

.bt-search-input {
  width: 100%;
  padding-left: 30px !important;
}

.bt-input, .bt-select, .bt-textarea {
  font: inherit;
  font-size: 13px;
  color: var(--bt-text);
  background: var(--bt-surface);
  border: 1px solid var(--bt-border);
  border-radius: var(--bt-radius-sm);
  height: 32px;
  padding: 0 10px;
  outline: none;
  transition: border-color 140ms var(--bt-ease), box-shadow 140ms var(--bt-ease);
}

.bt-input-sm, .bt-select-sm {
  height: 28px;
  font-size: 12px;
  padding: 0 8px;
}

.bt-textarea {
  width: 100%;
  height: auto;
  padding: 8px 10px;
  resize: vertical;
  font-family: var(--bt-mono);
  font-size: 12px;
  line-height: 1.5;
}

.bt-textarea-prose {
  font-family: inherit;
  font-size: 13px;
}

.bt-input:focus, .bt-select:focus, .bt-textarea:focus {
  border-color: var(--bt-accent);
  box-shadow: 0 0 0 2px var(--bt-accent-soft);
}

.bt-input:disabled {
  opacity: 0.65;
  background: var(--bt-tray);
}

.bt-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  padding: 0 12px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  color: var(--bt-text);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 140ms var(--bt-ease), border-color 140ms var(--bt-ease), color 140ms var(--bt-ease);
}

.bt-btn-sm {
  height: 28px;
  padding: 0 9px;
  font-size: 12px;
}

.bt-btn:hover:not(:disabled) {
  background: var(--bt-hover);
  border-color: var(--bt-border-strong);
}

.bt-btn:focus-visible {
  outline: 2px solid var(--bt-accent);
  outline-offset: 1px;
}

.bt-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.bt-btn-primary {
  background: var(--bt-accent);
  border-color: var(--bt-accent);
  color: #ffffff;
}

.bt-btn-primary:hover:not(:disabled) {
  background: var(--bt-accent);
  border-color: var(--bt-accent);
  filter: brightness(1.07);
}

.bt-btn-subtle {
  background: var(--bt-accent-soft);
  border-color: var(--bt-accent-border);
  color: var(--bt-accent);
}

.bt-btn-subtle:hover:not(:disabled) {
  background: color-mix(in srgb, var(--bt-accent) 18%, transparent);
  border-color: var(--bt-accent);
}

.bt-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--bt-text-secondary);
}

.bt-btn-ghost:hover:not(:disabled) {
  background: var(--bt-hover);
  border-color: transparent;
  color: var(--bt-text);
}

.bt-btn-danger-text {
  color: var(--bt-text-muted);
}

.bt-btn-danger-text:hover:not(:disabled) {
  color: var(--bt-danger);
  background: var(--bt-danger-soft);
}

/* ==========================================================================
   Badges, Cards & Rule Items
   ========================================================================== */
.bt-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  min-height: 20px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: var(--bt-surface-subtle);
  color: var(--bt-text-secondary);
  white-space: nowrap;
}

.bt-badge-accent { background: var(--bt-accent-soft); color: var(--bt-accent); }
.bt-badge-warn { background: var(--bt-warn-soft); color: var(--bt-warn); }
.bt-badge-danger { background: var(--bt-danger-soft); color: var(--bt-danger); }
.bt-badge-ok { background: var(--bt-ok-soft); color: var(--bt-ok); }
.bt-badge-muted { background: var(--bt-surface-subtle); color: var(--bt-text-muted); }

.bt-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bt-card {
  border: 1px solid var(--bt-border);
  border-radius: var(--bt-radius-md);
  background: var(--bt-surface);
  box-shadow: var(--bt-shadow-card);
  padding: 14px 16px;
}

.bt-rule-card {
  border: 1px solid var(--bt-border);
  border-radius: var(--bt-radius-md);
  background: var(--bt-surface);
  box-shadow: var(--bt-shadow-card);
  transition: border-color 140ms var(--bt-ease), opacity 140ms var(--bt-ease);
}

.bt-rule-card:hover {
  border-color: var(--bt-border-strong);
}

.bt-rule-card[data-expanded="true"] {
  border-color: var(--bt-accent-border);
}

.bt-rule-card[data-disabled="true"] {
  opacity: 0.68;
}

.bt-rule-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
}

.bt-rule-trigger {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.bt-rule-trigger:focus-visible {
  outline: 2px solid var(--bt-accent);
  outline-offset: 2px;
  border-radius: 4px;
}

.bt-rule-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  color: var(--bt-text-muted);
  flex-shrink: 0;
}

.bt-chev-down, .bt-chev-up {
  transition: transform 160ms var(--bt-ease);
}

.bt-chev-up {
  transform: rotate(180deg);
}

.bt-rule-main {
  flex: 1;
  min-width: 0;
}

.bt-rule-title-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
}

.bt-rule-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.bt-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.bt-card-title {
  font-weight: 600;
  font-size: 13.5px;
  color: var(--bt-text);
  line-height: 1.35;
}

.bt-card-id {
  font-family: var(--bt-mono);
  font-size: 11px;
  color: var(--bt-text-muted);
}

.bt-card-desc {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--bt-text-secondary);
  line-height: 1.5;
}

.bt-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
}

/* ==========================================================================
   Visual Filter Condition Breakdown (Expanded Rule Detail)
   ========================================================================== */
.bt-visual-detail {
  border-top: 1px solid var(--bt-border);
  background: var(--bt-tray);
  padding: 14px 16px;
  border-bottom-left-radius: var(--bt-radius-md);
  border-bottom-right-radius: var(--bt-radius-md);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bt-detail-section {
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  padding: 12px 14px;
}

.bt-detail-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.bt-detail-section-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--bt-text);
}

.bt-detail-note {
  font-size: 11.5px;
  color: var(--bt-text-muted);
}

.bt-cond-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bt-cond-row {
  display: grid;
  grid-template-columns: 168px 1fr;
  align-items: start;
  gap: 10px;
}

.bt-cond-row-stack {
  grid-template-columns: 168px 1fr;
}

.bt-cond-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--bt-text-muted);
  padding-top: 3px;
}

.bt-cond-value {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.bt-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  background: var(--bt-tray);
  font-size: 12px;
  color: var(--bt-text);
}

.bt-chip-mono {
  font-family: var(--bt-mono);
  font-size: 11.5px;
}

.bt-chip-muted {
  color: var(--bt-text-secondary);
}

.bt-chip-accent {
  background: var(--bt-accent-soft);
  border-color: var(--bt-accent-border);
  color: var(--bt-accent);
}

.bt-chip-warn {
  background: var(--bt-warn-soft);
  border-color: color-mix(in srgb, var(--bt-warn) 28%, transparent);
  color: var(--bt-warn);
}

.bt-chip-val {
  font-weight: 600;
}

.bt-pattern-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.bt-pattern-box {
  display: block;
  width: 100%;
  padding: 6px 10px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface-subtle);
  font-family: var(--bt-mono);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bt-text);
  word-break: break-all;
  white-space: pre-wrap;
}

.bt-pattern-exclude {
  background: var(--bt-ok-soft);
  border-color: color-mix(in srgb, var(--bt-ok) 25%, transparent);
}

.bt-detail-split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.bt-detail-copy {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--bt-text-secondary);
}

.bt-detail-hint {
  padding: 8px 10px;
  border-radius: var(--bt-radius-sm);
  background: var(--bt-tray);
  border: 1px solid var(--bt-border);
  color: var(--bt-text);
}

.bt-detail-footer {
  display: flex;
  justify-content: flex-end;
}

.bt-code-box {
  margin: 6px 0 0;
  padding: 10px 12px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface-subtle);
  font-family: var(--bt-mono);
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--bt-text-secondary);
}

/* ==========================================================================
   Toggle Switch
   ========================================================================== */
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
  background: var(--bt-border-strong);
  border-radius: 999px;
  transition: background 150ms var(--bt-ease);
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
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: transform 150ms var(--bt-ease);
}

.bt-switch input:checked + .bt-switch-slider {
  background: var(--bt-accent);
}

.bt-switch input:checked + .bt-switch-slider::before {
  transform: translateX(15px);
}

.bt-switch input:focus-visible + .bt-switch-slider {
  outline: 2px solid var(--bt-accent);
  outline-offset: 2px;
}

/* ==========================================================================
   Live Composer Status Bar
   ========================================================================== */
.bt-live-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  margin: 4px 0;
  border-radius: var(--bt-radius-md);
  border: 1px solid var(--bt-accent-border);
  background: var(--bt-accent-soft);
  font-size: 12.5px;
  color: var(--bt-text);
}

.bt-live-bar[data-phase="hint_injected"] {
  border-color: color-mix(in srgb, var(--bt-warn) 32%, transparent);
  background: var(--bt-warn-soft);
}

.bt-live-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--bt-accent);
}

.bt-live-bar[data-phase="hint_injected"] .bt-live-left {
  color: var(--bt-warn);
}

.bt-live-label {
  font-weight: 600;
  color: var(--bt-text);
  white-space: nowrap;
}

.bt-live-rule {
  font-size: 12px;
  color: var(--bt-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ==========================================================================
   Native Assistant Action Icon & Turn-Tail Interception Badge
   ========================================================================== */
.bt-assistant-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(28px + var(--dsh-content-font-delta, 0px));
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  padding: 6px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.bt-assistant-action svg {
  flex: none;
  width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
}

@media (hover: hover) {
  .bt-assistant-action:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-secondary, #374151);
  }
}

.bt-assistant-action:focus-visible {
  outline: 2px solid var(--bt-accent, #4176e6);
  outline-offset: 1px;
}

.bt-assistant-action[data-action-ongoing] {
  color: var(--bt-accent, #4176e6);
}

.bt-assistant-action[data-error] {
  color: var(--dsw-alias-state-error-primary, #dc2626);
}

.bt-turn-tail {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  margin: 4px 0 2px;
}

.bt-turn-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms var(--bt-ease), border-color 140ms var(--bt-ease);
}

.bt-pill-accent { background: var(--bt-accent-soft); border-color: var(--bt-accent-border); color: var(--bt-accent); }
.bt-pill-ok { background: var(--bt-ok-soft); border-color: color-mix(in srgb, var(--bt-ok) 28%, transparent); color: var(--bt-ok); }
.bt-pill-warn { background: var(--bt-warn-soft); border-color: color-mix(in srgb, var(--bt-warn) 28%, transparent); color: var(--bt-warn); }
.bt-pill-danger { background: var(--bt-danger-soft); border-color: color-mix(in srgb, var(--bt-danger) 28%, transparent); color: var(--bt-danger); }

.bt-turn-detail {
  width: 100%;
  max-width: 640px;
  padding: 10px 12px;
  border-radius: var(--bt-radius-md);
  border: 1px solid var(--bt-border);
  background: var(--bt-tray);
  font-size: 12px;
}

.bt-turn-detail-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
}

/* ==========================================================================
   Right Sidebar SideChat Reflection Tab
   ========================================================================== */
.bt-side-tab-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.bt-side-wrap {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-base, var(--bt-bg));
  isolation: isolate;
}

.bt-side-proposals {
  border-bottom: 1px solid var(--bt-border);
  background: var(--bt-tray);
  padding: 10px 12px;
  max-height: 42%;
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

/* ==========================================================================
   Rule Editor Modal (Visual + Raw JSON)
   ========================================================================== */
.bt-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.bt-modal {
  width: min(760px, 100%);
  max-height: 90vh;
  border-radius: var(--bt-radius-lg);
  border: 1px solid var(--bt-border-strong);
  background: var(--bt-bg);
  box-shadow: var(--bt-shadow-modal);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.bt-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--bt-border);
  flex-shrink: 0;
}

.bt-modal-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--bt-text);
}

.bt-modal-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bt-modal-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--bt-border);
  background: var(--bt-tray);
  flex-shrink: 0;
}

.bt-editor-panel {
  border-radius: var(--bt-radius-md);
  border: 1px solid var(--bt-border);
  background: var(--bt-tray);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bt-editor-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.bt-editor-visual {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bt-segmented {
  display: inline-flex;
  padding: 2px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
}

.bt-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--bt-text-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.bt-seg-btn[data-active="true"] {
  background: var(--bt-accent-soft);
  color: var(--bt-accent);
}

.bt-chip-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 4px;
}

.bt-chip-btn {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  color: var(--bt-text-secondary);
  font-family: var(--bt-mono);
  font-size: 11px;
  cursor: pointer;
  transition: background 120ms var(--bt-ease), border-color 120ms var(--bt-ease), color 120ms var(--bt-ease);
}

.bt-chip-btn:hover {
  border-color: var(--bt-border-strong);
  color: var(--bt-text);
}

.bt-chip-btn[data-selected="true"] {
  background: var(--bt-accent-soft);
  border-color: var(--bt-accent);
  color: var(--bt-accent);
}

.bt-sc-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.bt-sc-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  background: var(--bt-surface);
  font-size: 12px;
  color: var(--bt-text-secondary);
}

.bt-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.bt-field label {
  font-size: 12px;
  font-weight: 500;
  color: var(--bt-text-secondary);
}

.bt-check-row {
  display: flex !important;
  flex-direction: row !important;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  color: var(--bt-text) !important;
}

.bt-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.bt-health-box {
  padding: 10px 12px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid var(--bt-border);
  font-size: 12px;
}

.bt-health-ok {
  background: var(--bt-ok-soft);
  border-color: color-mix(in srgb, var(--bt-ok) 30%, transparent);
  color: var(--bt-ok);
}

.bt-health-warn {
  background: var(--bt-warn-soft);
  border-color: color-mix(in srgb, var(--bt-warn) 30%, transparent);
  color: var(--bt-warn);
}

.bt-health-err {
  background: var(--bt-danger-soft);
  border-color: color-mix(in srgb, var(--bt-danger) 30%, transparent);
  color: var(--bt-danger);
}

.bt-alert-error {
  padding: 10px 12px;
  border-radius: var(--bt-radius-sm);
  border: 1px solid color-mix(in srgb, var(--bt-danger) 35%, transparent);
  background: var(--bt-danger-soft);
  color: var(--bt-danger);
  font-size: 12.5px;
}

.bt-empty-state {
  border: 1px dashed var(--bt-border-strong);
  border-radius: var(--bt-radius-md);
  background: var(--bt-tray);
  padding: 28px 20px;
  text-align: center;
  color: var(--bt-text-muted);
  font-size: 13px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.bt-empty-state p {
  margin: 0;
}

/* ==========================================================================
   Settings Rows & Diff Grid
   ========================================================================== */
.bt-settings-card {
  padding: 4px 16px;
}

.bt-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--bt-border);
}

.bt-setting-row:last-child {
  border-bottom: none;
}

.bt-setting-row-plain {
  padding: 10px 0;
  border-bottom: none;
}

.bt-settings-card-lead {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.bt-setting-info {
  flex: 1;
  min-width: 0;
}

.bt-diff-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 8px;
}

/* Spinner */
.bt-spin {
  animation: btSpin 0.9s linear infinite;
}

@keyframes btSpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* ==========================================================================
   Responsive Breakpoints & Reduced Motion
   ========================================================================== */
@media (max-width: 960px) {
  .bt-kpi-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .bt-pipeline {
    grid-template-columns: 1fr 1fr;
  }
  .bt-stage-arrow {
    display: none;
  }
}

@media (max-width: 720px) {
  .bt-header {
    padding: 12px 16px;
    padding-left: max(16px, var(--dsh-frame-leading-clearance, 16px));
  }
  .bt-body {
    padding: 14px 16px 32px;
  }
  .bt-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .bt-pipeline,
  .bt-grid-2,
  .bt-diff-grid,
  .bt-detail-split,
  .bt-sc-grid {
    grid-template-columns: 1fr;
  }
  .bt-cond-row,
  .bt-cond-row-stack {
    grid-template-columns: 1fr;
    gap: 4px;
  }
  .bt-rule-head {
    flex-direction: column;
  }
  .bt-rule-actions {
    width: 100%;
    justify-content: flex-end;
  }
}

@media (prefers-reduced-motion: reduce) {
  .bt-collapse-wrap,
  .bt-chev-down,
  .bt-chev-up,
  .bt-btn,
  .bt-switch-slider,
  .bt-switch-slider::before,
  .bt-spin {
    transition: none !important;
    animation: none !important;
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
  } else {
    style.textContent = BULLETTIME_CSS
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
