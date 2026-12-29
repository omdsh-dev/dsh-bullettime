import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type {
  BulletTimeRule,
  RuleCategory,
  RuleHook,
  RuleMatch,
  RuleSeverity,
} from '../../shared/types.js'
import { validateRule } from '../../shared/validation.js'
import type { Translator } from '../locales.js'

export interface RuleEditorModalProps {
  initialRule?: BulletTimeRule
  existingRules: readonly BulletTimeRule[]
  onSave: (rule: BulletTimeRule, isUpdate: boolean) => Promise<void>
  onClose: () => void
  t: Translator
}

const EMPTY_RULE: BulletTimeRule = {
  id: '',
  name: '',
  enabled: true,
  hook: 'pre_tool',
  severity: 'block',
  priority: 75,
  category: 'custom',
  description: '',
  match: {
    toolNames: ['bash', 'run_code'],
    subToolNames: ['bash'],
    commandRegex: '',
  },
  confirmWithLlm: true,
  llmCheckPrompt: '',
  hintPrompt: '',
  source: 'custom',
}

export function RuleEditorModal({
  initialRule,
  existingRules,
  onSave,
  onClose,
  t,
}: RuleEditorModalProps): ReactElement {
  const isUpdate = Boolean(initialRule)
  const seed = initialRule ?? EMPTY_RULE

  const [id, setId] = useState(seed.id)
  const [name, setName] = useState(seed.name)
  const [hook, setHook] = useState<RuleHook>(seed.hook)
  const [severity, setSeverity] = useState<RuleSeverity>(seed.severity)
  const [priority, setPriority] = useState(String(seed.priority))
  const [category, setCategory] = useState<RuleCategory>(seed.category ?? 'custom')
  const [description, setDescription] = useState(seed.description)
  const [confirmWithLlm, setConfirmWithLlm] = useState(seed.confirmWithLlm ?? true)
  const [llmCheckPrompt, setLlmCheckPrompt] = useState(seed.llmCheckPrompt ?? '')
  const [hintPrompt, setHintPrompt] = useState(seed.hintPrompt)
  const [matchJson, setMatchJson] = useState(() => JSON.stringify(seed.match ?? {}, null, 2))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const parsedDraft = useMemo(() => {
    let matchObj: RuleMatch | undefined
    let jsonError: string | null = null
    try {
      const parsed = JSON.parse(matchJson)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        matchObj = parsed as RuleMatch
      } else {
        jsonError = 'match must be a JSON object'
      }
    } catch (err) {
      jsonError = err instanceof Error ? err.message : 'Invalid JSON'
    }

    const parsedPriority = priority.trim() === '' ? Number.NaN : Number(priority)
    const candidate: BulletTimeRule = {
      id: id.trim(),
      name: name.trim(),
      enabled: seed.enabled,
      hook,
      severity,
      priority: parsedPriority,
      category,
      description: description.trim(),
      match: matchObj ?? {},
      confirmWithLlm,
      ...(llmCheckPrompt.trim() ? { llmCheckPrompt: llmCheckPrompt.trim() } : {}),
      hintPrompt: hintPrompt.trim(),
      source: seed.source ?? 'custom',
    }

    const health = validateRule(candidate, {
      existingRules,
      allowExistingId: isUpdate,
    })

    return { candidate, jsonError, health }
  }, [
    id, name, hook, severity, priority, category, description,
    confirmWithLlm, llmCheckPrompt, hintPrompt, matchJson, existingRules, isUpdate, seed,
  ])

  const canSave = !saving && !parsedDraft.jsonError && parsedDraft.health.valid

  const handleSubmit = async () => {
    if (!canSave) return
    setSaving(true)
    setSaveError(null)
    try {
      await onSave(parsedDraft.candidate, isUpdate)
      onClose()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="bt-root bt-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bt-rule-editor-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="bt-modal">
        <div className="bt-card-head">
          <strong id="bt-rule-editor-title">
            {isUpdate ? `${t('rules.edit')}: ${seed.id}` : t('rules.new')}
          </strong>
          <button type="button" className="bt-btn" onClick={onClose}>✕</button>
        </div>

        <div className="bt-grid-2">
          <div className="bt-field">
            <label>Rule ID (kebab-case)</label>
            <input
              className="bt-input"
              value={id}
              disabled={isUpdate}
              placeholder="e.g. block-prod-db-drop"
              onChange={(e) => setId(e.target.value)}
            />
          </div>
          <div className="bt-field">
            <label>Name</label>
            <input
              className="bt-input"
              value={name}
              placeholder="Concise human-readable title"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        </div>

        <div className="bt-grid-2">
          <div className="bt-field">
            <label>Hook</label>
            <select
              className="bt-select"
              value={hook}
              onChange={(e) => setHook(e.target.value as RuleHook)}
            >
              <option value="pre_tool">pre_tool</option>
              <option value="pre_finish">pre_finish</option>
            </select>
          </div>
          <div className="bt-field">
            <label>Severity</label>
            <select
              className="bt-select"
              value={severity}
              onChange={(e) => setSeverity(e.target.value as RuleSeverity)}
            >
              <option value="block">block (retry → hint)</option>
              <option value="hard_deny">hard_deny (pre-execute deny + hint)</option>
            </select>
          </div>
        </div>

        <div className="bt-grid-2">
          <div className="bt-field">
            <label>Priority (0–1000)</label>
            <input
              type="number"
              className="bt-input"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
          </div>
          <div className="bt-field">
            <label>Category</label>
            <select
              className="bt-select"
              value={category}
              onChange={(e) => setCategory(e.target.value as RuleCategory)}
            >
              <option value="safety">safety</option>
              <option value="verification">verification</option>
              <option value="hygiene">hygiene</option>
              <option value="loop-guard">loop-guard</option>
              <option value="custom">custom</option>
            </select>
          </div>
        </div>

        <div className="bt-field">
          <label>Description</label>
          <input
            className="bt-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div className="bt-field">
          <label>Stage-1 Match JSON (required deterministic filter)</label>
          <textarea
            className="bt-textarea"
            rows={7}
            value={matchJson}
            onChange={(e) => setMatchJson(e.target.value)}
          />
        </div>

        <div className="bt-field">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={confirmWithLlm}
              onChange={(e) => setConfirmWithLlm(e.target.checked)}
            />
            <span>Stage-2 LLM Verification (confirmWithLlm)</span>
          </label>
        </div>

        {confirmWithLlm ? (
          <div className="bt-field">
            <label>Stage-2 Judge Guidance (llmCheckPrompt)</label>
            <textarea
              className="bt-textarea"
              rows={2}
              value={llmCheckPrompt}
              onChange={(e) => setLlmCheckPrompt(e.target.value)}
            />
          </div>
        ) : null}

        <div className="bt-field">
          <label>Fallback Corrective Hint (hintPrompt — injected after 3 retries)</label>
          <textarea
            className="bt-textarea"
            rows={3}
            value={hintPrompt}
            onChange={(e) => setHintPrompt(e.target.value)}
          />
        </div>

        {/* Live health-check status */}
        <div className="bt-card" style={{ padding: '8px 10px' }}>
          {parsedDraft.jsonError ? (
            <div style={{ color: 'var(--bt-danger)' }}>JSON error: {parsedDraft.jsonError}</div>
          ) : parsedDraft.health.issues.length === 0 ? (
            <div style={{ color: 'var(--bt-ok)' }}>{t('rules.validateOk')}</div>
          ) : (
            <div className="bt-list" style={{ gap: 4 }}>
              {parsedDraft.health.issues.map((issue, idx) => (
                <div
                  key={`${issue.code}-${idx}`}
                  style={{
                    color: issue.level === 'error' ? 'var(--bt-danger)' : 'var(--bt-warn)',
                    fontSize: 12,
                  }}
                >
                  [{issue.level.toUpperCase()}] {issue.message}
                </div>
              ))}
            </div>
          )}
        </div>

        {saveError ? <div style={{ color: 'var(--bt-danger)' }}>{saveError}</div> : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="bt-btn" onClick={onClose}>
            {t('rules.cancel')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn-primary"
            disabled={!canSave}
            onClick={() => { void handleSubmit() }}
          >
            {t('rules.save')}
          </button>
        </div>
      </div>
    </div>
  )
}
