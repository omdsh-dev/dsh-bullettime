import type { Context } from '@deepseek-ai/cordis'
import { mountBulletTimeApiRoutes } from './host/api-routes.js'
import {
  Config,
  DEFAULTS,
  ENTRY_ID,
  PACKAGE_NAME,
  readConfig,
  toRuntimeSettings,
} from './host/config.js'
import { mountBulletTimeInterceptor } from './host/interceptor.js'
import { BulletTimeLiveHub } from './host/live-hub.js'
import { logBulletTime } from './host/log.js'
import { BulletTimeReflectionEngine } from './host/reflection.js'
import { BulletTimeStorage, resolveStorageDir } from './host/storage.js'

export { Config, DEFAULTS, ENTRY_ID, PACKAGE_NAME, readConfig, toRuntimeSettings } from './host/config.js'
export type { PluginConfig } from './host/config.js'
export { DEFAULT_DAILY_RULES } from './host/default-rules.js'
export {
  createDefaultSessionState,
  evaluateRules,
  extractBashModifiedPaths,
  extractPatchFilePaths,
  extractPtcCalls,
  extractToolFilePaths,
  normalizeFilePath,
} from './host/rule-engine.js'
export type {
  BashModifiedPaths,
  CandidateToolCall,
  ExtractedPtcCall,
  PatchFilePaths,
  RuleCandidate,
  RuleEvalResult,
  RuleMatchHit,
} from './host/rule-engine.js'
export { SessionStateTracker } from './host/session-state.js'
export type { JobsServiceLike, TurnReflectionSignals } from './host/session-state.js'
export { BulletTimeStorage, resolveStorageDir, sanitizeSettingsPatch } from './host/storage.js'
export { BulletTimeLiveHub } from './host/live-hub.js'
export {
  buildInjectedHint,
  internalCallStorage,
  isSubagentSession,
  mountBulletTimeInterceptor,
  parseLlmCheckVerdict,
  summarizeToolCalls,
} from './host/interceptor.js'
export type { InterceptorDeps } from './host/interceptor.js'
export { BulletTimeReflectionEngine } from './host/reflection.js'
export type {
  ReflectionEngineDeps,
  RuleEditSessionResult,
  StartReflectionInput,
  StartRuleEditInput,
} from './host/reflection.js'
export { createBulletTimeRouteTable, mountBulletTimeApiRoutes } from './host/api-routes.js'
export {
  normalizeLocale,
  resolveRuleDescription,
  resolveRuleField,
  resolveRuleHintPrompt,
  resolveRuleLlmCheckPrompt,
  resolveRuleName,
} from './shared/i18n.js'
export { hasStage1Filter, validateRegexPattern, validateRule } from './shared/validation.js'
export type * from './shared/types.js'

export const name = PACKAGE_NAME
export const inject = ['llm', 'tools']

export function apply(ctx: Context, config: unknown = {}): void {
  const initialConfig = readConfig(config)
  const getBaseSettings = () => toRuntimeSettings(readConfig(config))
  const storageDir = resolveStorageDir({
    storageDir: initialConfig.storageDir,
    dshHome: initialConfig.dshHome,
  })
  const storage = new BulletTimeStorage(storageDir)
  const liveHub = new BulletTimeLiveHub()
  const getSettings = () => storage.getSettings(getBaseSettings())

  const reflection = new BulletTimeReflectionEngine({
    ctx,
    storage,
    getSettings,
  })
  // Strict zero-tool-injection guarantee: NEVER register tools at startup.
  // Tools are lazily mounted and scoped ONLY when the user explicitly clicks
  // "Reflect Rules" or "Edit/Create Rule with LLM" (or resumes such a session).
  reflection.mountLifecycleObserver()

  mountBulletTimeInterceptor(ctx, {
    getSettings,
    storage,
    liveHub,
    isReflectionSession: (sid) => reflection.isReflectionSession(sid),
    onAutoReflectionSignal: (sessionId, reason) => {
      reflection.maybeStartAutoReflection(sessionId, reason)
    },
  })

  mountBulletTimeApiRoutes({
    ctx,
    storage,
    liveHub,
    reflection,
    getBaseSettings,
  })

  const rules = storage.listRules()
  logBulletTime(ctx, 'info', 'loaded', {
    rowId: ENTRY_ID,
    packageName: PACKAGE_NAME,
    storageDir,
    ruleCount: rules.length,
    enabledRuleCount: rules.filter((r) => r.enabled).length,
    settings: getSettings(),
  })
}
