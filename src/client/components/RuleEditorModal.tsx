import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type {
  BulletTimeRule,
  RuleCategory,
  RuleHook,
  RuleMatch,
  RuleSeverity,
  SessionCondition,
  SupportedLocale,
} from '../../shared/types.js'
import { validateRule } from '../../shared/validation.js'
import { CodeIcon, FilterIcon, SparkReflectIcon } from '../icons.tsx'
import type { Translator } from '../locales.js'

export interface RuleEditorModalProps {
  initialRule?: BulletTimeRule
  existingRules: readonly BulletTimeRule[]
  locale: SupportedLocale
  onSave: (rule: BulletTimeRule, isUpdate: boolean) => Promise<void>
  onSwitchToAiEdit?: (ruleId: string) => void
  onClose: () => void
  t: Translator
}

const COMMON_TOOLS = [
  'bash',
  'run_code',
  'edit',
  'edit_file',
  'write',
  'write_file',
  'apply_patch',
  'str_replace_editor',
  'update_goal',
] as const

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

function parseCsvList(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function parseLineList(raw: string): string[] {
  return raw
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function cleanMatchObject(match: RuleMatch): RuleMatch {
  const out: RuleMatch = {}
  if (match.toolNames && match.toolNames.length > 0) out.toolNames = match.toolNames
  if (match.subToolNames && match.subToolNames.length > 0) out.subToolNames = match.subToolNames
  if (match.commandRegex && match.commandRegex.trim()) out.commandRegex = match.commandRegex.trim()
  if (match.argsRegex && match.argsRegex.trim()) out.argsRegex = match.argsRegex.trim()
  if (Array.isArray(match.filePathRegex)) {
    const cleaned = match.filePathRegex.map((p) => p.trim()).filter(Boolean)
    if (cleaned.length === 1) out.filePathRegex = cleaned[0]
    else if (cleaned.length > 1) out.filePathRegex = cleaned
  } else if (typeof match.filePathRegex === 'string' && match.filePathRegex.trim()) {
    out.filePathRegex = match.filePathRegex.trim()
  }
  if (match.textRegex && match.textRegex.trim()) out.textRegex = match.textRegex.trim()
  if (match.excludeRegex && match.excludeRegex.trim()) out.excludeRegex = match.excludeRegex.trim()
  if (match.goalActions && match.goalActions.length > 0) out.goalActions = match.goalActions

  if (match.sessionCondition) {
    const sc: SessionCondition = {}
    for (const [k, v] of Object.entries(match.sessionCondition)) {
      if (v !== undefined && v !== null && !Number.isNaN(v)) {
        (sc as Record<string, unknown>)[k] = v
      }
    }
    if (Object.keys(sc).length > 0) out.sessionCondition = sc
  }
  return out
}

type TriState = 'any' | 'true' | 'false'

function toTriState(val?: boolean): TriState {
  if (val === true) return 'true'
  if (val === false) return 'false'
  return 'any'
}

function fromTriState(val: TriState): boolean | undefined {
  if (val === 'true') return true
  if (val === 'false') return false
  return undefined
}

export function RuleEditorModal({
  initialRule,
  existingRules,
  locale,
  onSave,
  onSwitchToAiEdit,
  onClose,
  t,
}: RuleEditorModalProps): ReactElement {
  const isUpdate = Boolean(initialRule)
  const seed = initialRule ?? EMPTY_RULE

  const [mode, setMode] = useState<'visual' | 'json'>('visual')
  const [id, setId] = useState(seed.id)
  const [nameZh, setNameZh] = useState(seed.i18n?.zh?.name ?? seed.name)
  const [nameEn, setNameEn] = useState(seed.i18n?.en?.name ?? '')
  const [descZh, setDescZh] = useState(seed.i18n?.zh?.description ?? seed.description)
  const [descEn, setDescEn] = useState(seed.i18n?.en?.description ?? '')
  const [hook, setHook] = useState<RuleHook>(seed.hook)
  const [severity, setSeverity] = useState<RuleSeverity>(seed.severity)
  const [priority, setPriority] = useState(String(seed.priority))
  const [category, setCategory] = useState<RuleCategory>(seed.category ?? 'custom')
  const [confirmWithLlm, setConfirmWithLlm] = useState(seed.confirmWithLlm ?? true)
  const [llmCheckPrompt, setLlmCheckPrompt] = useState(
    seed.i18n?.[locale]?.llmCheckPrompt ?? seed.llmCheckPrompt ?? '',
  )
  const [hintPrompt, setHintPrompt] = useState(
    seed.i18n?.[locale]?.hintPrompt ?? seed.hintPrompt,
  )

  // Visual match state
  const [toolNamesText, setToolNamesText] = useState((seed.match?.toolNames ?? []).join(', '))
  const [subToolNamesText, setSubToolNamesText] = useState((seed.match?.subToolNames ?? []).join(', '))
  const [commandRegex, setCommandRegex] = useState(seed.match?.commandRegex ?? '')
  const [argsRegex, setArgsRegex] = useState(seed.match?.argsRegex ?? '')
  const [filePathText, setFilePathText] = useState(() => {
    const fp = seed.match?.filePathRegex
    if (Array.isArray(fp)) return fp.join('\n')
    return typeof fp === 'string' ? fp : ''
  })
  const [textRegex, setTextRegex] = useState(seed.match?.textRegex ?? '')
  const [excludeRegex, setExcludeRegex] = useState(seed.match?.excludeRegex ?? '')

  // Session conditions visual state
  const initSc = seed.match?.sessionCondition ?? {}
  const [scCodeMod, setScCodeMod] = useState<TriState>(toTriState(initSc.codeModifiedSinceLastTest))
  const [scBgJobs, setScBgJobs] = useState<TriState>(toTriState(initSc.hasActiveBackgroundJobs))
  const [scLastFailed, setScLastFailed] = useState<TriState>(toTriState(initSc.lastCommandFailed))
  const [scUncleaned, setScUncleaned] = useState<TriState>(toTriState(initSc.hasUncleanedTempFiles))
  const [scEverVerify, setScEverVerify] = useState<TriState>(toTriState(initSc.everRanVerify))
  const [scMinSimilar, setScMinSimilar] = useState(
    initSc.minConsecutiveSimilarCalls !== undefined ? String(initSc.minConsecutiveSimilarCalls) : '',
  )
  const [scMinFailed, setScMinFailed] = useState(
    initSc.minConsecutiveFailedCommands !== undefined ? String(initSc.minConsecutiveFailedCommands) : '',
  )
  const [scMinSinceEdit, setScMinSinceEdit] = useState(
    initSc.minStepsSinceLastEdit !== undefined ? String(initSc.minStepsSinceLastEdit) : '',
  )

  // Raw JSON mode state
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

  const visualMatchObject = useMemo<RuleMatch>(() => {
    const sc: SessionCondition = {}
    const vCodeMod = fromTriState(scCodeMod)
    if (vCodeMod !== undefined) sc.codeModifiedSinceLastTest = vCodeMod
    const vBgJobs = fromTriState(scBgJobs)
    if (vBgJobs !== undefined) sc.hasActiveBackgroundJobs = vBgJobs
    const vLastFailed = fromTriState(scLastFailed)
    if (vLastFailed !== undefined) sc.lastCommandFailed = vLastFailed
    const vUncleaned = fromTriState(scUncleaned)
    if (vUncleaned !== undefined) sc.hasUncleanedTempFiles = vUncleaned
    const vEverVerify = fromTriState(scEverVerify)
    if (vEverVerify !== undefined) sc.everRanVerify = vEverVerify
    if (scMinSimilar.trim()) {
      const n = Number(scMinSimilar.trim())
      if (Number.isFinite(n) && n >= 0) sc.minConsecutiveSimilarCalls = Math.floor(n)
    }
    if (scMinFailed.trim()) {
      const n = Number(scMinFailed.trim())
      if (Number.isFinite(n) && n >= 0) sc.minConsecutiveFailedCommands = Math.floor(n)
    }
    if (scMinSinceEdit.trim()) {
      const n = Number(scMinSinceEdit.trim())
      if (Number.isFinite(n) && n >= 0) sc.minStepsSinceLastEdit = Math.floor(n)
    }

    const filePaths = parseLineList(filePathText)
    return cleanMatchObject({
      toolNames: hook === 'pre_tool' ? parseCsvList(toolNamesText) : undefined,
      subToolNames: hook === 'pre_tool' ? parseCsvList(subToolNamesText) : undefined,
      commandRegex: commandRegex.trim() || undefined,
      argsRegex: argsRegex.trim() || undefined,
      filePathRegex: filePaths.length > 0 ? filePaths : undefined,
      textRegex: textRegex.trim() || undefined,
      excludeRegex: excludeRegex.trim() || undefined,
      goalActions: seed.match?.goalActions,
      sessionCondition: Object.keys(sc).length > 0 ? sc : undefined,
    })
  }, [
    hook, toolNamesText, subToolNamesText, commandRegex, argsRegex, filePathText,
    textRegex, excludeRegex, scCodeMod, scBgJobs, scLastFailed, scUncleaned,
    scEverVerify, scMinSimilar, scMinFailed, scMinSinceEdit, seed.match?.goalActions,
  ])

  const switchMode = (nextMode: 'visual' | 'json') => {
    if (nextMode === mode) return
    if (nextMode === 'json') {
      setMatchJson(JSON.stringify(visualMatchObject, null, 2))
      setMode('json')
    } else {
      try {
        const parsed = JSON.parse(matchJson) as RuleMatch
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          setToolNamesText((parsed.toolNames ?? []).join(', '))
          setSubToolNamesText((parsed.subToolNames ?? []).join(', '))
          setCommandRegex(parsed.commandRegex ?? '')
          setArgsRegex(parsed.argsRegex ?? '')
          setFilePathText(
            Array.isArray(parsed.filePathRegex)
              ? parsed.filePathRegex.join('\n')
              : (parsed.filePathRegex ?? ''),
          )
          setTextRegex(parsed.textRegex ?? '')
          setExcludeRegex(parsed.excludeRegex ?? '')
          const sc = parsed.sessionCondition ?? {}
          setScCodeMod(toTriState(sc.codeModifiedSinceLastTest))
          setScBgJobs(toTriState(sc.hasActiveBackgroundJobs))
          setScLastFailed(toTriState(sc.lastCommandFailed))
          setScUncleaned(toTriState(sc.hasUncleanedTempFiles))
          setScEverVerify(toTriState(sc.everRanVerify))
          setScMinSimilar(sc.minConsecutiveSimilarCalls !== undefined ? String(sc.minConsecutiveSimilarCalls) : '')
          setScMinFailed(sc.minConsecutiveFailedCommands !== undefined ? String(sc.minConsecutiveFailedCommands) : '')
          setScMinSinceEdit(sc.minStepsSinceLastEdit !== undefined ? String(sc.minStepsSinceLastEdit) : '')
        }
      } catch {
        // Keep existing visual fields if raw JSON was mid-edit
      }
      setMode('visual')
    }
  }

  const toggleToolChip = (tool: string) => {
    const list = parseCsvList(toolNamesText)
    const exists = list.includes(tool)
    const next = exists ? list.filter((x) => x !== tool) : [...list, tool]
    setToolNamesText(next.join(', '))
  }

  const parsedDraft = useMemo(() => {
    let matchObj: RuleMatch | undefined
    let jsonError: string | null = null

    if (mode === 'json') {
      try {
        const parsed = JSON.parse(matchJson)
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          matchObj = parsed as RuleMatch
        } else {
          jsonError = t('editor.matchMustBeObject')
        }
      } catch (err) {
        jsonError = err instanceof Error ? err.message : t('editor.invalidJson')
      }
    } else {
      matchObj = visualMatchObject
    }

    const parsedPriority = priority.trim() === '' ? Number.NaN : Number(priority)
    const trimmedZhName = nameZh.trim()
    const trimmedEnName = nameEn.trim()
    const trimmedZhDesc = descZh.trim()
    const trimmedEnDesc = descEn.trim()

    const primaryName = trimmedZhName || trimmedEnName
    const primaryDesc = trimmedZhDesc || trimmedEnDesc

    const i18nZh = {
      ...(seed.i18n?.zh ?? {}),
      ...(trimmedZhName ? { name: trimmedZhName } : {}),
      ...(trimmedZhDesc ? { description: trimmedZhDesc } : {}),
      ...(locale === 'zh' && llmCheckPrompt.trim() ? { llmCheckPrompt: llmCheckPrompt.trim() } : {}),
      ...(locale === 'zh' && hintPrompt.trim() ? { hintPrompt: hintPrompt.trim() } : {}),
    }
    const i18nEn = {
      ...(seed.i18n?.en ?? {}),
      ...(trimmedEnName ? { name: trimmedEnName } : {}),
      ...(trimmedEnDesc ? { description: trimmedEnDesc } : {}),
      ...(locale === 'en' && llmCheckPrompt.trim() ? { llmCheckPrompt: llmCheckPrompt.trim() } : {}),
      ...(locale === 'en' && hintPrompt.trim() ? { hintPrompt: hintPrompt.trim() } : {}),
    }
    const hasI18n = Object.keys(i18nZh).length > 0 || Object.keys(i18nEn).length > 0

    const candidate: BulletTimeRule = {
      id: id.trim(),
      name: primaryName,
      enabled: seed.enabled,
      hook,
      severity,
      priority: parsedPriority,
      category,
      description: primaryDesc,
      match: matchObj ?? {},
      confirmWithLlm,
      ...(llmCheckPrompt.trim() ? { llmCheckPrompt: llmCheckPrompt.trim() } : {}),
      hintPrompt: hintPrompt.trim(),
      ...(hasI18n
        ? {
            i18n: {
              ...(Object.keys(i18nZh).length > 0 ? { zh: i18nZh } : {}),
              ...(Object.keys(i18nEn).length > 0 ? { en: i18nEn } : {}),
            },
          }
        : {}),
      source: seed.source ?? 'custom',
    }

    const health = validateRule(candidate, {
      existingRules,
      allowExistingId: isUpdate,
      locale,
    })

    return { candidate, jsonError, health }
  }, [
    mode, matchJson, visualMatchObject, id, nameZh, nameEn, descZh, descEn,
    hook, severity, priority, category, confirmWithLlm, llmCheckPrompt, hintPrompt,
    existingRules, isUpdate, seed, locale, t,
  ])

  const canSave = !saving && !parsedDraft.jsonError && parsedDraft.health.valid
  const selectedTools = new Set(parseCsvList(toolNamesText))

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
        <div className="bt-modal-head">
          <div>
            <h2 id="bt-rule-editor-title" className="bt-modal-title">
              {isUpdate ? `${t('rules.edit')} · ${seed.id}` : t('rules.new')}
            </h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {isUpdate && onSwitchToAiEdit ? (
              <button
                type="button"
                className="bt-btn bt-btn-subtle bt-btn-sm"
                onClick={() => {
                  onClose()
                  onSwitchToAiEdit(seed.id)
                }}
              >
                <SparkReflectIcon size={13} />
                <span>{t('editor.switchToAi')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="bt-btn bt-btn-ghost bt-btn-sm"
              aria-label={t('rules.cancel')}
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        <div className="bt-modal-body">
          {/* Identity & Classification */}
          <div className="bt-grid-2">
            <div className="bt-field">
              <label>{t('editor.idLabel')}</label>
              <input
                className="bt-input bt-mono"
                value={id}
                disabled={isUpdate}
                placeholder={t('editor.idPlaceholder')}
                onChange={(e) => setId(e.target.value)}
              />
            </div>
            <div className="bt-grid-2">
              <div className="bt-field">
                <label>{t('editor.priorityLabel')}</label>
                <input
                  type="number"
                  className="bt-input bt-num"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                />
              </div>
              <div className="bt-field">
                <label>{t('editor.categoryLabel')}</label>
                <select
                  className="bt-select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as RuleCategory)}
                >
                  <option value="safety">{t('category.safety')}</option>
                  <option value="verification">{t('category.verification')}</option>
                  <option value="hygiene">{t('category.hygiene')}</option>
                  <option value="loop-guard">{t('category.loop-guard')}</option>
                  <option value="custom">{t('category.custom')}</option>
                </select>
              </div>
            </div>
          </div>

          {/* Bilingual Names */}
          <div className="bt-grid-2">
            <div className="bt-field">
              <label>{t('editor.nameLabel')}</label>
              <input
                className="bt-input"
                value={nameZh}
                placeholder={t('editor.namePlaceholder')}
                onChange={(e) => setNameZh(e.target.value)}
              />
            </div>
            <div className="bt-field">
              <label>{t('editor.nameEnLabel')}</label>
              <input
                className="bt-input"
                value={nameEn}
                placeholder={t('editor.nameEnPlaceholder')}
                onChange={(e) => setNameEn(e.target.value)}
              />
            </div>
          </div>

          {/* Bilingual Descriptions */}
          <div className="bt-grid-2">
            <div className="bt-field">
              <label>{t('editor.descriptionLabel')}</label>
              <input
                className="bt-input"
                value={descZh}
                placeholder={t('editor.descriptionPlaceholder')}
                onChange={(e) => setDescZh(e.target.value)}
              />
            </div>
            <div className="bt-field">
              <label>{t('editor.descriptionEnLabel')}</label>
              <input
                className="bt-input"
                value={descEn}
                placeholder={t('editor.descriptionEnPlaceholder')}
                onChange={(e) => setDescEn(e.target.value)}
              />
            </div>
          </div>

          {/* Hook & Severity */}
          <div className="bt-grid-2">
            <div className="bt-field">
              <label>{t('editor.hookLabel')}</label>
              <select
                className="bt-select"
                value={hook}
                onChange={(e) => setHook(e.target.value as RuleHook)}
              >
                <option value="pre_tool">{t('hook.pre_tool')}</option>
                <option value="pre_finish">{t('hook.pre_finish')}</option>
              </select>
            </div>
            <div className="bt-field">
              <label>{t('editor.severityLabel')}</label>
              <select
                className="bt-select"
                value={severity}
                onChange={(e) => setSeverity(e.target.value as RuleSeverity)}
              >
                <option value="block">{t('editor.severityBlock')}</option>
                <option value="hard_deny">{t('editor.severityHardDeny')}</option>
              </select>
            </div>
          </div>

          {/* Stage-1 Filter Section: Visual Builder vs Raw JSON */}
          <div className="bt-editor-panel">
            <div className="bt-editor-panel-head">
              <span className="bt-detail-section-title">
                <FilterIcon size={13} />
                <span>{t('filter.sectionTitle')}</span>
              </span>
              <div className="bt-segmented" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'visual'}
                  className="bt-seg-btn"
                  data-active={mode === 'visual'}
                  onClick={() => switchMode('visual')}
                >
                  <FilterIcon size={12} />
                  <span>{t('editor.modeVisual')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'json'}
                  className="bt-seg-btn"
                  data-active={mode === 'json'}
                  onClick={() => switchMode('json')}
                >
                  <CodeIcon size={12} />
                  <span>{t('editor.modeJson')}</span>
                </button>
              </div>
            </div>

            {mode === 'visual' ? (
              <div className="bt-editor-visual">
                {hook === 'pre_tool' ? (
                  <>
                    <div className="bt-field">
                      <label>{t('editor.toolsLabel')}</label>
                      <input
                        className="bt-input bt-mono"
                        value={toolNamesText}
                        placeholder="bash, run_code"
                        onChange={(e) => setToolNamesText(e.target.value)}
                      />
                      <div className="bt-chip-picker">
                        {COMMON_TOOLS.map((tool) => (
                          <button
                            key={tool}
                            type="button"
                            className="bt-chip-btn"
                            data-selected={selectedTools.has(tool)}
                            onClick={() => toggleToolChip(tool)}
                          >
                            {tool}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="bt-grid-2">
                      <div className="bt-field">
                        <label>{t('editor.subToolsLabel')}</label>
                        <input
                          className="bt-input bt-mono"
                          value={subToolNamesText}
                          placeholder="bash, edit_file"
                          onChange={(e) => setSubToolNamesText(e.target.value)}
                        />
                      </div>
                      <div className="bt-field">
                        <label>{t('editor.commandRegexLabel')}</label>
                        <input
                          className="bt-input bt-mono"
                          value={commandRegex}
                          placeholder="\\brm\\s+-rf\\b"
                          onChange={(e) => setCommandRegex(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="bt-grid-2">
                      <div className="bt-field">
                        <label>{t('editor.argsRegexLabel')}</label>
                        <input
                          className="bt-input bt-mono"
                          value={argsRegex}
                          placeholder="@ts-ignore\\b"
                          onChange={(e) => setArgsRegex(e.target.value)}
                        />
                      </div>
                      <div className="bt-field">
                        <label>{t('editor.excludeRegexLabel')}</label>
                        <input
                          className="bt-input bt-mono"
                          value={excludeRegex}
                          placeholder="^\\s*(echo|grep)\\b"
                          onChange={(e) => setExcludeRegex(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="bt-field">
                      <label>{t('editor.filePathRegexLabel')}</label>
                      <textarea
                        className="bt-textarea"
                        rows={2}
                        value={filePathText}
                        placeholder="(?:^|/)tests?/"
                        onChange={(e) => setFilePathText(e.target.value)}
                      />
                    </div>
                  </>
                ) : (
                  <div className="bt-grid-2">
                    <div className="bt-field">
                      <label>{t('editor.textRegexLabel')}</label>
                      <input
                        className="bt-input bt-mono"
                        value={textRegex}
                        placeholder="all\\s+tests\\s+pass"
                        onChange={(e) => setTextRegex(e.target.value)}
                      />
                    </div>
                    <div className="bt-field">
                      <label>{t('editor.excludeRegexLabel')}</label>
                      <input
                        className="bt-input bt-mono"
                        value={excludeRegex}
                        placeholder="blocked\\s+by"
                        onChange={(e) => setExcludeRegex(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {/* Session Conditions Builder */}
                <div className="bt-field">
                  <label>{t('editor.sessionCondLabel')}</label>
                  <div className="bt-sc-grid">
                    <div className="bt-sc-item">
                      <span>{t('cond.codeModifiedSinceLastTest')}</span>
                      <select
                        className="bt-select bt-select-sm"
                        value={scCodeMod}
                        onChange={(e) => setScCodeMod(e.target.value as TriState)}
                      >
                        <option value="any">{t('cond.any')}</option>
                        <option value="true">{t('cond.boolTrue')}</option>
                        <option value="false">{t('cond.boolFalse')}</option>
                      </select>
                    </div>
                    <div className="bt-sc-item">
                      <span>{t('cond.lastCommandFailed')}</span>
                      <select
                        className="bt-select bt-select-sm"
                        value={scLastFailed}
                        onChange={(e) => setScLastFailed(e.target.value as TriState)}
                      >
                        <option value="any">{t('cond.any')}</option>
                        <option value="true">{t('cond.boolTrue')}</option>
                        <option value="false">{t('cond.boolFalse')}</option>
                      </select>
                    </div>
                    <div className="bt-sc-item">
                      <span>{t('cond.hasActiveBackgroundJobs')}</span>
                      <select
                        className="bt-select bt-select-sm"
                        value={scBgJobs}
                        onChange={(e) => setScBgJobs(e.target.value as TriState)}
                      >
                        <option value="any">{t('cond.any')}</option>
                        <option value="true">{t('cond.boolTrue')}</option>
                        <option value="false">{t('cond.boolFalse')}</option>
                      </select>
                    </div>
                    <div className="bt-sc-item">
                      <span>{t('cond.hasUncleanedTempFiles')}</span>
                      <select
                        className="bt-select bt-select-sm"
                        value={scUncleaned}
                        onChange={(e) => setScUncleaned(e.target.value as TriState)}
                      >
                        <option value="any">{t('cond.any')}</option>
                        <option value="true">{t('cond.boolTrue')}</option>
                        <option value="false">{t('cond.boolFalse')}</option>
                      </select>
                    </div>
                    <div className="bt-sc-item">
                      <span>{t('cond.everRanVerify')}</span>
                      <select
                        className="bt-select bt-select-sm"
                        value={scEverVerify}
                        onChange={(e) => setScEverVerify(e.target.value as TriState)}
                      >
                        <option value="any">{t('cond.any')}</option>
                        <option value="true">{t('cond.boolTrue')}</option>
                        <option value="false">{t('cond.boolFalse')}</option>
                      </select>
                    </div>
                    <div className="bt-sc-item">
                      <span>{t('cond.minConsecutiveSimilarCalls', { value: 'N' })}</span>
                      <input
                        type="number"
                        min={1}
                        className="bt-input bt-input-sm bt-num"
                        style={{ width: 72 }}
                        placeholder="—"
                        value={scMinSimilar}
                        onChange={(e) => setScMinSimilar(e.target.value)}
                      />
                    </div>
                    <div className="bt-sc-item">
                      <span>{t('cond.minConsecutiveFailedCommands', { value: 'N' })}</span>
                      <input
                        type="number"
                        min={1}
                        className="bt-input bt-input-sm bt-num"
                        style={{ width: 72 }}
                        placeholder="—"
                        value={scMinFailed}
                        onChange={(e) => setScMinFailed(e.target.value)}
                      />
                    </div>
                    <div className="bt-sc-item">
                      <span>{t('cond.minStepsSinceLastEdit', { value: 'N' })}</span>
                      <input
                        type="number"
                        min={1}
                        className="bt-input bt-input-sm bt-num"
                        style={{ width: 72 }}
                        placeholder="—"
                        value={scMinSinceEdit}
                        onChange={(e) => setScMinSinceEdit(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bt-field">
                <label>{t('editor.matchLabel')}</label>
                <textarea
                  className="bt-textarea"
                  rows={8}
                  value={matchJson}
                  onChange={(e) => setMatchJson(e.target.value)}
                />
              </div>
            )}
          </div>

          {/* Stage-2 LLM Confirmation */}
          <div className="bt-field">
            <label className="bt-check-row">
              <input
                type="checkbox"
                checked={confirmWithLlm}
                onChange={(e) => setConfirmWithLlm(e.target.checked)}
              />
              <span>{t('editor.confirmWithLlmLabel')}</span>
            </label>
          </div>

          {confirmWithLlm ? (
            <div className="bt-field">
              <label>{t('editor.llmCheckLabel')}</label>
              <textarea
                className="bt-textarea bt-textarea-prose"
                rows={2}
                placeholder={t('editor.llmCheckPlaceholder')}
                value={llmCheckPrompt}
                onChange={(e) => setLlmCheckPrompt(e.target.value)}
              />
            </div>
          ) : null}

          <div className="bt-field">
            <label>{t('editor.hintLabel')}</label>
            <textarea
              className="bt-textarea bt-textarea-prose"
              rows={3}
              placeholder={t('editor.hintPlaceholder')}
              value={hintPrompt}
              onChange={(e) => setHintPrompt(e.target.value)}
            />
          </div>

          {/* Live Health Check Banner */}
          <div
            className={`bt-health-box ${
              parsedDraft.jsonError || !parsedDraft.health.valid
                ? 'bt-health-err'
                : parsedDraft.health.issues.length > 0
                  ? 'bt-health-warn'
                  : 'bt-health-ok'
            }`}
          >
            {parsedDraft.jsonError ? (
              <div>{t('editor.jsonError', { message: parsedDraft.jsonError })}</div>
            ) : parsedDraft.health.issues.length === 0 ? (
              <div>{t('rules.validateOk')}</div>
            ) : (
              <div className="bt-list" style={{ gap: 4 }}>
                {parsedDraft.health.issues.map((issue, idx) => (
                  <div key={`${issue.code}-${idx}`}>
                    [{issue.level === 'error' ? t('editor.levelError') : t('editor.levelWarning')}]{' '}
                    {issue.message}
                  </div>
                ))}
              </div>
            )}
          </div>

          {saveError ? <div className="bt-alert-error">{saveError}</div> : null}
        </div>

        <div className="bt-modal-foot">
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
