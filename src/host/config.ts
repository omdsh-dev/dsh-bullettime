import z from '@deepseek-ai/schemastery'
import type {
  ProposalMergeMode,
  ReflectionTriggerMode,
  RuntimeSettings,
} from '../shared/types.js'

export const PACKAGE_NAME = 'dsh-bullettime'
export const ENTRY_ID = 'dsh-bullettime'

export interface PluginConfig extends RuntimeSettings {
  /** Override storage root directory (default: `~/.dsh/bullettime`). */
  storageDir: string
  /** Override DSH home directory (fallback: `$DSH_HOME` or `~/.dsh`). */
  dshHome: string
}

export const DEFAULTS: Readonly<PluginConfig> = Object.freeze({
  enabled: true,
  maxRetries: 3,
  defaultConfirmWithLlm: true,
  hardDenyPreExecute: true,
  preFinishOnSubagent: false,
  judgeProvider: '',
  judgeModel: '',
  judgeReasoningEffort: '',
  judgeMaxTokens: 32768,
  judgeTemperature: 0,
  llmCheckTimeoutMs: 30000,
  reflectionTriggerMode: 'manual' as ReflectionTriggerMode,
  proposalMergeMode: 'manual' as ProposalMergeMode,
  storageDir: '',
  dshHome: '',
})

export const Config: z = z.object({
  enabled: z.boolean().default(DEFAULTS.enabled),
  maxRetries: z.natural().min(0).max(10).default(DEFAULTS.maxRetries),
  defaultConfirmWithLlm: z.boolean().default(DEFAULTS.defaultConfirmWithLlm),
  hardDenyPreExecute: z.boolean().default(DEFAULTS.hardDenyPreExecute),
  preFinishOnSubagent: z.boolean().default(DEFAULTS.preFinishOnSubagent),
  judgeProvider: z.string().default(DEFAULTS.judgeProvider),
  judgeModel: z.string().default(DEFAULTS.judgeModel),
  judgeReasoningEffort: z.string().default(DEFAULTS.judgeReasoningEffort),
  judgeMaxTokens: z.natural().min(64).max(131072).default(DEFAULTS.judgeMaxTokens),
  judgeTemperature: z.number().min(0).max(2).default(DEFAULTS.judgeTemperature),
  llmCheckTimeoutMs: z.natural().min(1000).max(300000).default(DEFAULTS.llmCheckTimeoutMs),
  reflectionTriggerMode: z
    .union([z.const('manual'), z.const('auto')])
    .default(DEFAULTS.reflectionTriggerMode),
  proposalMergeMode: z
    .union([z.const('manual'), z.const('auto')])
    .default(DEFAULTS.proposalMergeMode),
  storageDir: z.string().default(DEFAULTS.storageDir),
  dshHome: z.string().default(DEFAULTS.dshHome),
})

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

function isVolatileRef(value: unknown): value is { get(): unknown } {
  return (
    typeof value === 'object'
    && value !== null
    && typeof (value as { get?: unknown }).get === 'function'
    && VOLATILE_WRITE in value
  )
}

function fieldOf(config: unknown, key: string): unknown {
  const value = (config as Record<string, unknown> | null | undefined)?.[key]
  return isVolatileRef(value) ? value.get() : value
}

function readBool(config: unknown, key: keyof PluginConfig, fallback: boolean): boolean {
  const value = fieldOf(config, key)
  return typeof value === 'boolean' ? value : fallback
}

function readString(config: unknown, key: keyof PluginConfig, fallback: string): string {
  const value = fieldOf(config, key)
  return typeof value === 'string' ? value : fallback
}

function readInt(
  config: unknown,
  key: keyof PluginConfig,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = fieldOf(config, key)
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max) {
    return value
  }
  return fallback
}

function readNumber(
  config: unknown,
  key: keyof PluginConfig,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = fieldOf(config, key)
  if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) {
    return value
  }
  return fallback
}

export function readConfig(raw?: unknown): PluginConfig {
  const rawTrigger = fieldOf(raw, 'reflectionTriggerMode')
  const reflectionTriggerMode: ReflectionTriggerMode =
    rawTrigger === 'auto' || rawTrigger === 'manual'
      ? rawTrigger
      : DEFAULTS.reflectionTriggerMode
  const rawMerge = fieldOf(raw, 'proposalMergeMode')
  const proposalMergeMode: ProposalMergeMode =
    rawMerge === 'auto' || rawMerge === 'manual'
      ? rawMerge
      : DEFAULTS.proposalMergeMode

  return {
    enabled: readBool(raw, 'enabled', DEFAULTS.enabled),
    maxRetries: readInt(raw, 'maxRetries', DEFAULTS.maxRetries, 0, 10),
    defaultConfirmWithLlm: readBool(
      raw,
      'defaultConfirmWithLlm',
      DEFAULTS.defaultConfirmWithLlm,
    ),
    hardDenyPreExecute: readBool(raw, 'hardDenyPreExecute', DEFAULTS.hardDenyPreExecute),
    preFinishOnSubagent: readBool(raw, 'preFinishOnSubagent', DEFAULTS.preFinishOnSubagent),
    judgeProvider: readString(raw, 'judgeProvider', DEFAULTS.judgeProvider),
    judgeModel: readString(raw, 'judgeModel', DEFAULTS.judgeModel),
    judgeReasoningEffort: readString(raw, 'judgeReasoningEffort', DEFAULTS.judgeReasoningEffort),
    judgeMaxTokens: readInt(raw, 'judgeMaxTokens', DEFAULTS.judgeMaxTokens, 64, 131072),
    judgeTemperature: readNumber(raw, 'judgeTemperature', DEFAULTS.judgeTemperature, 0, 2),
    llmCheckTimeoutMs: readInt(raw, 'llmCheckTimeoutMs', DEFAULTS.llmCheckTimeoutMs, 1000, 300000),
    reflectionTriggerMode,
    proposalMergeMode,
    storageDir: readString(raw, 'storageDir', DEFAULTS.storageDir),
    dshHome: readString(raw, 'dshHome', DEFAULTS.dshHome),
  }
}

export function toRuntimeSettings(cfg: PluginConfig): RuntimeSettings {
  return {
    enabled: cfg.enabled,
    maxRetries: cfg.maxRetries,
    defaultConfirmWithLlm: cfg.defaultConfirmWithLlm,
    hardDenyPreExecute: cfg.hardDenyPreExecute,
    preFinishOnSubagent: cfg.preFinishOnSubagent,
    judgeProvider: cfg.judgeProvider,
    judgeModel: cfg.judgeModel,
    judgeReasoningEffort: cfg.judgeReasoningEffort,
    judgeMaxTokens: cfg.judgeMaxTokens,
    judgeTemperature: cfg.judgeTemperature,
    llmCheckTimeoutMs: cfg.llmCheckTimeoutMs,
    reflectionTriggerMode: cfg.reflectionTriggerMode,
    proposalMergeMode: cfg.proposalMergeMode,
  }
}
