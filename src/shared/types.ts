export type RuleHook = 'pre_tool' | 'pre_finish'
export type RuleSeverity = 'block' | 'hard_deny'
export type RuleCategory = 'safety' | 'verification' | 'hygiene' | 'loop-guard' | 'custom'
export type RuleSource = 'builtin' | 'custom' | 'reflected'
export type SupportedLocale = 'zh' | 'en'

export interface RuleLocaleText {
  name?: string
  description?: string
  llmCheckPrompt?: string
  hintPrompt?: string
}

export interface RuleI18nMap {
  zh?: RuleLocaleText
  en?: RuleLocaleText
}

export interface SessionCondition {
  codeModifiedSinceLastTest?: boolean
  hasActiveBackgroundJobs?: boolean
  lastCommandFailed?: boolean
  minSteps?: number
  minConsecutiveSimilarCalls?: number
  minConsecutiveFailedCommands?: number
  minStepsSinceLastEdit?: number
  everRanVerify?: boolean
  modifiedTestFiles?: boolean
  hasUncleanedTempFiles?: boolean
}

export interface RuleMatch {
  toolNames?: string[]
  subToolNames?: string[]
  argsRegex?: string
  commandRegex?: string
  filePathRegex?: string | string[]
  excludeRegex?: string
  goalActions?: string[]
  textRegex?: string
  sessionCondition?: SessionCondition
}

export interface BulletTimeRule {
  id: string
  name: string
  enabled: boolean
  hook: RuleHook
  severity: RuleSeverity
  priority: number
  category?: RuleCategory
  description: string
  match: RuleMatch
  confirmWithLlm?: boolean
  llmCheckPrompt?: string
  hintPrompt: string
  i18n?: RuleI18nMap
  source?: RuleSource
  createdAt?: string
  updatedAt?: string
}

export interface SessionState {
  codeModifiedSinceLastTest: boolean
  hasActiveBackgroundJobs: boolean
  lastCommandFailed: boolean
  stepCount: number
  consecutiveSimilarCalls: number
  consecutiveFailedCommands: number
  stepsSinceLastEdit: number
  everRanVerify: boolean
  modifiedTestFiles: boolean
  hasUncleanedTempFiles: boolean
}

export type AuditAction =
  | 'retry_pass'
  | 'hint_injected'
  | 'hard_deny'
  | 'bypassed'
  | 'suppressed'
  | 'pass'

export interface AuditToolCallSummary {
  name: string
  argumentsPreview: string
}

export interface LlmCheckAuditResult {
  violation: boolean
  reason: string
  skipped?: boolean
  mode?: 'cache-prefix' | 'compact'
  error?: string
}

export interface BulletTimeAuditEvent {
  id: string
  timestamp: string
  sessionId: string
  turnSeq?: number
  stepHint: number
  hook: RuleHook
  matchedRuleIds: string[]
  matchedRuleNames: string[]
  llmCheckResult: LlmCheckAuditResult | null
  action: AuditAction
  retryCount: number
  originalToolCalls: AuditToolCallSummary[]
  finalToolCalls: AuditToolCallSummary[]
  hintInjected?: string
  reason: string
}

export interface BulletTimeStats {
  totalInterceptions: number
  totalRetries: number
  retryPassedCount: number
  hintInjectedCount: number
  hardDeniedCount: number
  bypassedCount: number
  suppressedCount: number
  ruleHitCounts: Record<string, number>
  updatedAt?: string
}

export type LivePhase =
  | 'idle'
  | 'buffering'
  | 'checking'
  | 'retrying'
  | 'hint_injected'
  | 'bypassed'

export interface LiveSessionStatus {
  sessionId: string
  phase: LivePhase
  attempt: number
  maxRetries: number
  ruleIds: string[]
  ruleNames: string[]
  reason?: string
  canBypass: boolean
  updatedAt: number
}

export type ProposalAction = 'create' | 'update' | 'disable'
export type ProposalStatus = 'pending' | 'merged' | 'rejected' | 'rolled_back'

export interface RuleHealthIssue {
  level: 'error' | 'warning'
  code: string
  field?: string
  message: string
}

export interface RuleHealthReport {
  valid: boolean
  issues: RuleHealthIssue[]
  overlappingRuleIds: string[]
}

export interface RuleProposal {
  id: string
  reflectionId: string
  sourceSessionId: string
  childSessionId?: string
  action: ProposalAction
  targetRuleId: string
  proposedRule?: BulletTimeRule
  previousRule?: BulletTimeRule
  rationale: string
  evidenceSummary?: string
  status: ProposalStatus
  autoMerged?: boolean
  snapshotId?: string
  health: RuleHealthReport
  createdAt: string
  decidedAt?: string
}

export type ReflectionTrigger = 'manual' | 'auto_signal'
export type ReflectionStatus = 'running' | 'completed' | 'failed'

export interface ReflectionRecord {
  id: string
  sourceSessionId: string
  childSessionId: string
  forkAtSeq?: number
  trigger: ReflectionTrigger
  triggerReason?: string
  status: ReflectionStatus
  proposalIds: string[]
  summary?: string
  error?: string
  createdAt: string
  completedAt?: string
}

export interface RollbackSnapshot {
  id: string
  createdAt: string
  reason: string
  proposalId?: string
  rules: BulletTimeRule[]
  disabledBuiltins: string[]
}

export type ReflectionTriggerMode = 'manual' | 'auto'
export type ProposalMergeMode = 'manual' | 'auto'

export interface RuntimeSettings {
  enabled: boolean
  maxRetries: number
  defaultConfirmWithLlm: boolean
  hardDenyPreExecute: boolean
  preFinishOnSubagent: boolean
  judgeProvider: string
  judgeModel: string
  judgeReasoningEffort: string
  judgeMaxTokens: number
  judgeTemperature: number
  llmCheckTimeoutMs: number
  reflectionTriggerMode: ReflectionTriggerMode
  proposalMergeMode: ProposalMergeMode
}

export interface BulletTimeOverview {
  settings: RuntimeSettings
  rules: BulletTimeRule[]
  builtinIds: string[]
  proposals: RuleProposal[]
  reflections: ReflectionRecord[]
  snapshots: RollbackSnapshot[]
  recentAudit: BulletTimeAuditEvent[]
  ruleHitCounts: Record<string, number>
  stats: BulletTimeStats
}
