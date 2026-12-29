import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolDefinition, type ToolRegistry } from '@deepseek-ai/dsh-tools'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import '@deepseek-ai/dsh-agent'
import type {
  BulletTimeRule,
  ProposalAction,
  ReflectionRecord,
  ReflectionTrigger,
  RuleProposal,
  RuntimeSettings,
  SupportedLocale,
} from '../shared/types.js'
import { normalizeLocale, resolveRuleName } from '../shared/i18n.js'
import { validateRule } from '../shared/validation.js'
import { logBulletTime } from './log.js'
import type { BulletTimeStorage } from './storage.js'

interface ForkableSessionData {
  readonly seq: number
  readEvents?(
    start: ReturnType<typeof SessionLogOffset>,
    end: ReturnType<typeof SessionLogOffset>,
  ): Promise<readonly SessionEvent[]>
  fork(
    childId: string,
    options: { at: number; meta?: Record<string, unknown> },
  ): Promise<unknown>
}

interface SessionLike {
  readonly id?: string
  readonly header?: SessionHeader
  readonlyView?: () => ForkableSessionData
  append?(type: string, data: unknown): void
}

interface AgentLike {
  readonly id?: string
  readonly session?: SessionLike
  readonly inbox?: { clear?: () => void }
  followup(message: unknown): unknown
}

interface AgentHandleLike {
  readonly agent?: AgentLike
  readonly followup?: AgentLike['followup']
}

interface AgentsServiceLike {
  get?(id: string): AgentLike | undefined
  create?(options: Record<string, unknown>): Promise<unknown>
  createFromData?(data: unknown, options?: Record<string, unknown>): Promise<AgentHandleLike>
  createSession?(options: Record<string, unknown>): Promise<{ agent: AgentLike }>
  open?(id: string): Promise<AgentHandleLike>
}

function unwrapAgent(raw: AgentHandleLike | AgentLike | undefined): AgentLike | undefined {
  if (!raw) return undefined
  if (typeof (raw as AgentLike).followup === 'function') return raw as AgentLike
  const inner = (raw as AgentHandleLike).agent
  if (inner && typeof inner.followup === 'function') return inner
  return undefined
}

interface SessionsServiceLike {
  read?(id: string): Promise<ForkableSessionData | undefined>
}

interface SessionDataServiceLike {
  openReadonly?(id: string): Promise<ForkableSessionData | undefined>
}

interface SessionControllerLike {
  fork(request: {
    sessionId: string
    atSeq?: number
    origin?: 'side'
  }): Promise<{ sessionId: string }>
  create?(request: {
    sessionId?: string
    workspaceId?: string
    cwd?: string
    agentPreset?: string
  }): Promise<{ sessionId: string }>
}

interface ObservedSessionLike {
  readonly header?: SessionHeader
  readonly data: ForkableSessionData
  readonly cursor?: number
  readonly persistedEventCount?: number
  readonly projections?: { readonly values?: { readonly agentPreset?: string | null } }
  [Symbol.dispose]?: () => void
}

interface SessionQueryLike {
  observeSession(id: string): Promise<ObservedSessionLike>
  traceSession?(id: string): Promise<{ ancestors: readonly { header: SessionHeader }[] }>
}

interface WorkspaceLike {
  readonly id: string
  readonly path?: string
  readonly sessionIds?: readonly string[]
  attachSession?: (sid: string) => Promise<void>
}

interface WorkspaceRegistryLike {
  list?(): readonly WorkspaceLike[]
  findForSession?(sid: string): WorkspaceLike | undefined
}

interface ToolsRegistryLike {
  include?(registry: Pick<ToolRegistry, 'get' | 'getAll'>): (() => void) | void
  register?(tool: Record<string, unknown>): (() => void) | void
}

type SessionToolRole = 'reflect' | 'edit'

/**
 * Strictly scoped, lazily mounted tool registry.
 *
 * Guarantee:
 * - Normal user Agents NEVER see any BulletTime tool (`getAll(normalAgent) === []`).
 * - Unscoped queries (`scope === undefined`) ALSO see nothing unless explicitly active,
 *   and the registry itself is NOT mounted into `ctx.tools` until the user actively
 *   clicks "Reflect Rules" or "Edit/Create Rule with LLM".
 * - Reflection side-sessions ONLY see `[bullettime_list_rules, bullettime_propose_rule]`.
 * - Dedicated LLM rule-edit sessions ONLY see `[bullettime_list_rules, bullettime_save_rule, bullettime_delete_rule]`.
 */
class ScopedBulletTimeToolRegistry implements Pick<ToolRegistry, 'get' | 'getAll'> {
  private readonly reflectTools = new Map<string, ToolDefinition>()
  private readonly editTools = new Map<string, ToolDefinition>()
  private readonly grantedAgents = new WeakMap<object, SessionToolRole>()
  private readonly resolveSessionRole: (sessionId: string) => SessionToolRole | undefined

  constructor(
    reflectTools: readonly ToolDefinition[],
    editTools: readonly ToolDefinition[],
    resolveSessionRole: (sessionId: string) => SessionToolRole | undefined,
  ) {
    for (const tool of reflectTools) this.reflectTools.set(tool.name, tool)
    for (const tool of editTools) this.editTools.set(tool.name, tool)
    this.resolveSessionRole = resolveSessionRole
  }

  grant(agent: object, role: SessionToolRole): void {
    this.grantedAgents.set(agent, role)
  }

  private roleFor(scope?: ScopeKey): SessionToolRole | undefined {
    if (scope === undefined || typeof scope !== 'object' || scope === null) return undefined
    const direct = this.grantedAgents.get(scope)
    if (direct) return direct
    const sessionId = (scope as { session?: { id?: unknown }; id?: unknown })?.session?.id
      ?? (scope as { id?: unknown })?.id
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      return this.resolveSessionRole(sessionId)
    }
    return undefined
  }

  private mapForRole(role: SessionToolRole): Map<string, ToolDefinition> {
    return role === 'edit' ? this.editTools : this.reflectTools
  }

  get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    const role = this.roleFor(scope)
    if (!role) return undefined
    return this.mapForRole(role).get(name)
  }

  getAll(scope?: ScopeKey): readonly ToolDefinition[] {
    const role = this.roleFor(scope)
    if (!role) return []
    return [...this.mapForRole(role).values()]
  }
}

export interface StartReflectionInput {
  sourceSessionId: string
  forkAtSeq?: number
  trigger: ReflectionTrigger
  triggerReason?: string
  customPrompt?: string
  locale?: SupportedLocale
}

export interface StartRuleEditInput {
  ruleId?: string
  prompt?: string
  locale?: SupportedLocale
  workspaceId?: string
  cwd?: string
}

export interface RuleEditSessionResult {
  sessionId: string
  mode: 'create' | 'edit'
  targetRuleId?: string
}

export interface ReflectionEngineDeps {
  ctx: Context
  storage: BulletTimeStorage
  getSettings: () => RuntimeSettings
  /** Optional override for unit tests to simulate DSH fork + agent creation. */
  forkSessionFn?: (input: {
    sourceSessionId: string
    childSessionId: string
    forkAtSeq?: number
    title: string
  }) => Promise<{ agent: AgentLike; forkAtSeq?: number }>
  /** Optional override for unit tests to simulate creating a normal rule-edit session. */
  createEditSessionFn?: (input: {
    title: string
    workspaceId?: string
    cwd?: string
  }) => Promise<{ sessionId: string; agent: AgentLike }>
}

function buildReflectionPrompt(locale: SupportedLocale): string {
  if (locale === 'en') {
    return [
      'You are in a BulletTime rule-reflection SideChat forked from the main conversation above (reusing its prompt cache without modifying the main session).',
      '',
      'Task: Reflect on the conversation above — especially mistakes, repeated failures, tool misuse, skipped verification, user corrections, or workflow friction — and decide whether to create, update, or disable a reusable BulletTime guardrail rule.',
      '',
      'Requirements:',
      '1. Call `bullettime_list_rules` first to inspect existing coverage and avoid duplicates.',
      '2. Only propose high-signal, generalizable rules that prevent recurring engineering mistakes with near-zero false positives on normal turns.',
      '3. Every rule MUST include a Stage-1 deterministic filter (`commandRegex`, `argsRegex`, `filePathRegex`, `textRegex`, `goalActions`, or `sessionCondition`) and a clear, actionable `hintPrompt`.',
      '4. Keep regexes simple, valid, and ReDoS-safe (no nested unbounded quantifiers). Set `confirmWithLlm: true` with a crisp `llmCheckPrompt` so Stage-2 semantic verification eliminates false positives.',
      '5. Provide bilingual `i18n: { zh: { name, description }, en: { name, description } }` on each proposed rule (`id` in lowercase kebab-case).',
      '6. Call `bullettime_propose_rule` (create / update / disable) for each proposed change. If validation fails, fix and resubmit.',
      '7. If no new rule is warranted, briefly explain why instead of forcing a noisy rule.',
      '8. Reply in clear English.',
    ].join('\n')
  }

  return [
    '你正在一个从主会话分叉出来的 BulletTime（时间停止）规则反思 SideChat 中（复用当前会话的提示词缓存，不修改主会话）。',
    '',
    '任务：反思上面的对话——特别是其中的错误、重复失败、工具误用、遗漏验证、用户纠正或工作流摩擦——判断是否应该新增、修改或停用一条可复用的 BulletTime 护栏规则。',
    '',
    '要求：',
    '1. 先调用 `bullettime_list_rules` 查看既有规则，避免重复。',
    '2. 只提出高信号、可泛化的规则，真正能防止日常开发中的重复错误，且不会在正常回合上产生误报。',
    '3. 每条规则必须包含 Stage-1 确定性过滤条件（`commandRegex`、`argsRegex`、`filePathRegex`、`textRegex`、`goalActions` 或 `sessionCondition`）以及清晰、可执行的 `hintPrompt` 用于兜底提示注入。',
    '4. 正则表达式保持简单、合法、无嵌套量词（避免 ReDoS）。优先设置 `confirmWithLlm: true` 并写明 `llmCheckPrompt`，让 Stage-2 语义复核消除误报。',
    '5. 建议同时提供中英文双语 `i18n: { zh: { name, description }, en: { name, description } }`；`id` 保持英文 kebab-case。',
    '6. 每次规则变更都调用 `bullettime_propose_rule`（create / update / disable）。如果校验报错，修正规则后重新提交。',
    '7. 如果本次对话不需要新规则，简要说明原因，不要强行编造规则。',
    '8. 全程使用简体中文回复。',
  ].join('\n')
}

function buildRuleEditPrompt(
  locale: SupportedLocale,
  existingRule?: BulletTimeRule,
  customPrompt?: string,
): string {
  const userRequest = customPrompt?.trim()
  if (locale === 'en') {
    if (existingRule) {
      return [
        `I want to edit the BulletTime guardrail rule \`${existingRule.id}\` (${resolveRuleName(existingRule, 'en')}).`,
        '',
        'Current rule configuration:',
        '```json',
        JSON.stringify(existingRule, null, 2),
        '```',
        '',
        'You have exclusive access in this session to `bullettime_list_rules`, `bullettime_save_rule`, and `bullettime_delete_rule`.',
        'Saving via `bullettime_save_rule` validates the rule automatically, creates a rollback snapshot, and applies immediately.',
        'Please keep Stage-1 deterministic filters valid & ReDoS-safe, keep `confirmWithLlm: true` unless asked otherwise, and maintain bilingual `i18n: { zh: { name, description }, en: { name, description } }`.',
        '',
        userRequest
          ? `Requested change: ${userRequest}`
          : 'Please summarize this rule’s current filters concisely and ask me what adjustments I would like to make.',
      ].join('\n')
    }
    return [
      'I want to create a new BulletTime guardrail rule.',
      '',
      'You have exclusive access in this session to `bullettime_list_rules`, `bullettime_save_rule`, and `bullettime_delete_rule`.',
      'First inspect existing rules via `bullettime_list_rules` to avoid duplicates. When saving via `bullettime_save_rule`, include a valid ReDoS-safe Stage-1 filter, `confirmWithLlm: true`, a crisp `llmCheckPrompt` and `hintPrompt`, and bilingual `i18n: { zh: { name, description }, en: { name, description } }`.',
      '',
      userRequest
        ? `Rule goal: ${userRequest}`
        : 'Please ask me what behavior or mistake I want this new guardrail rule to prevent, then help me craft and save it.',
    ].join('\n')
  }

  if (existingRule) {
    return [
      `我想修改 BulletTime（时间停止）规则 \`${existingRule.id}\`（${resolveRuleName(existingRule, 'zh')}）。`,
      '',
      '当前规则配置：',
      '```json',
      JSON.stringify(existingRule, null, 2),
      '```',
      '',
      '本会话已为你临时授权 `bullettime_list_rules`、`bullettime_save_rule` 和 `bullettime_delete_rule` 工具。',
      '调用 `bullettime_save_rule` 会自动进行规则体检校验、创建回滚快照并立即生效。',
      '请保持 Stage-1 确定性过滤条件合法且无 ReDoS 风险，默认开启 `confirmWithLlm: true`，并同步维护中英双语 `i18n: { zh: { name, description }, en: { name, description } }`。',
      '',
      userRequest
        ? `我的修改需求：${userRequest}`
        : '请先简明概括这条规则目前的触发过滤条件，然后询问我希望如何修改它。',
    ].join('\n')
  }

  return [
    '我想新建一条 BulletTime（时间停止）护栏规则。',
    '',
    '本会话已为你临时授权 `bullettime_list_rules`、`bullettime_save_rule` 和 `bullettime_delete_rule` 工具。',
    '保存前可先调用 `bullettime_list_rules` 检查避免重复；保存时请确保包含合法且无 ReDoS 风险的 Stage-1 过滤条件、默认开启 `confirmWithLlm: true`、写明 `llmCheckPrompt` 与 `hintPrompt`，并附带中英双语 `i18n: { zh: { name, description }, en: { name, description } }`。',
    '',
    userRequest
      ? `规则目标：${userRequest}`
      : '请先询问我希望拦截或预防哪类 Agent 行为/错误，然后帮我设计并保存这条规则。',
  ].join('\n')
}

const AUTO_REFLECTION_COOLDOWN_MS = 3 * 60 * 1000

function latestStartedBoundary(
  events: readonly SessionEvent[],
  persistedEventCount: number | undefined,
  requestedSeq?: number,
): SessionSeq | undefined {
  const stored = persistedEventCount === undefined ? events : events.slice(0, persistedEventCount)
  if (stored.findLast((event) => event.type === 'turn/start') === undefined) return undefined
  const lastSeq = stored.at(-1)?.seq
  if (lastSeq === undefined) return undefined
  if (requestedSeq !== undefined && Number.isFinite(requestedSeq)) {
    const clamped = Math.min(Number(lastSeq), Math.max(0, Math.floor(requestedSeq)))
    return (stored[clamped]?.seq ?? (clamped as unknown as SessionSeq))
  }
  return lastSeq
}

export class BulletTimeReflectionEngine {
  private readonly ctx: Context
  private readonly storage: BulletTimeStorage
  private readonly getSettings: () => RuntimeSettings
  private readonly forkSessionFn?: ReflectionEngineDeps['forkSessionFn']
  private readonly createEditSessionFn?: ReflectionEngineDeps['createEditSessionFn']
  private readonly activeReflectionSessions = new Set<string>()
  private readonly activeEditSessions = new Set<string>()
  private readonly childToReflection = new Map<string, string>()
  private readonly inFlightAutoSources = new Set<string>()
  private readonly lastAutoReflectionAt = new Map<string, number>()
  private scopedToolRegistry?: ScopedBulletTimeToolRegistry
  private disposeToolsMount?: () => void

  constructor(deps: ReflectionEngineDeps) {
    this.ctx = deps.ctx
    this.storage = deps.storage
    this.getSettings = deps.getSettings
    this.forkSessionFn = deps.forkSessionFn
    this.createEditSessionFn = deps.createEditSessionFn

    // Rehydrate known reflection child sessions so BulletTime never intercepts resumed side chats.
    for (const rec of this.storage.listReflections()) {
      if (rec.childSessionId) {
        this.activeReflectionSessions.add(rec.childSessionId)
        this.childToReflection.set(rec.childSessionId, rec.id)
      }
    }
  }

  isReflectionSession(sessionId: string): boolean {
    return this.activeReflectionSessions.has(sessionId) || this.activeEditSessions.has(sessionId)
  }

  isRuleEditSession(sessionId: string): boolean {
    return this.activeEditSessions.has(sessionId)
  }

  private resolveSessionRole(sessionId: string): SessionToolRole | undefined {
    if (this.activeEditSessions.has(sessionId)) return 'edit'
    if (this.activeReflectionSessions.has(sessionId)) return 'reflect'
    return undefined
  }

  private grantToolsToAgent(agent: unknown, role: SessionToolRole): void {
    this.ensureToolsMounted()
    if (!this.scopedToolRegistry || !agent || typeof agent !== 'object') return
    this.scopedToolRegistry.grant(agent, role)
  }

  /**
   * Lazily mount scoped BulletTime tools into `ctx.tools` ONLY when a user-triggered
   * reflection or rule-edit session is started (or a historical reflection session is resumed).
   * Until then, zero tools are mounted or exposed anywhere in DSH.
   */
  ensureToolsMounted(): void {
    if (this.scopedToolRegistry) return
    let tools: ToolsRegistryLike | undefined
    try {
      tools = this.ctx.get('tools' as never) as ToolsRegistryLike | undefined
    } catch {
      return
    }
    if (!tools) return

    const listTool = defineTool({
      name: 'bullettime_list_rules',
      description:
        'List all currently configured BulletTime guardrail rules (id, name, i18n, enabled, hook, severity, match, confirmWithLlm, llmCheckPrompt, hintPrompt) to inspect existing coverage.',
      parameters: {
        hook: {
          type: 'string',
          enum: ['pre_tool', 'pre_finish'] as const,
          description: 'Optional filter by hook.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: async (args, execCtx) => {
        const sid = String((execCtx as { agent?: { session?: { id?: string } } })?.agent?.session?.id ?? '')
        if (sid && !this.resolveSessionRole(sid)) {
          throw new Error('bullettime_list_rules is only available inside a BulletTime Reflection or Rule-Edit session.')
        }
        const all = this.storage.listRules()
        const filtered = args?.hook ? all.filter((r) => r.hook === args.hook) : all
        const summary = filtered.map((r) => ({
          id: r.id,
          name: r.name,
          i18n: r.i18n,
          enabled: r.enabled,
          hook: r.hook,
          severity: r.severity,
          priority: r.priority,
          category: r.category,
          description: r.description,
          match: r.match,
          confirmWithLlm: r.confirmWithLlm,
          llmCheckPrompt: r.llmCheckPrompt,
          hintPrompt: r.hintPrompt,
        }))
        return JSON.stringify({ count: summary.length, rules: summary }, null, 2)
      },
    })

    const proposeTool = defineTool({
      name: 'bullettime_propose_rule',
      description:
        'Propose creating, updating, or disabling a BulletTime guardrail rule based on lessons learned from this conversation. Validates Stage-1 filters, regex safety, and overlap automatically.',
      parameters: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'disable'] as const,
          required: true,
          description: 'Whether to create a new rule, update an existing rule, or disable an existing rule.',
        },
        targetRuleId: {
          type: 'string',
          required: true,
          description: 'Kebab-case rule id (2-64 chars, lowercase letters/digits/hyphens/underscores).',
        },
        rationale: {
          type: 'string',
          required: true,
          description: 'Clear explanation of why this rule helps prevent a recurring mistake observed here.',
        },
        evidenceSummary: {
          type: 'string',
          description: 'Brief excerpt or summary of the conversation friction/correction that motivated this rule.',
        },
        ruleJson: {
          type: 'string',
          description:
            'JSON-encoded BulletTimeRule object (required for create/update): { id, name, i18n?: { zh, en }, enabled, hook, severity, priority, category, description, match, confirmWithLlm, llmCheckPrompt, hintPrompt }.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: async (args, execCtx) => {
        const childSessionId = String(
          (execCtx as { agent?: { session?: { id?: string } } })?.agent?.session?.id ?? '',
        )
        if (childSessionId && this.resolveSessionRole(childSessionId) !== 'reflect') {
          throw new Error('bullettime_propose_rule is only available inside a BulletTime Reflection side session.')
        }
        let parsedRule: Partial<BulletTimeRule> | undefined
        if (args.ruleJson && args.ruleJson.trim().length > 0) {
          try {
            parsedRule = JSON.parse(args.ruleJson) as Partial<BulletTimeRule>
          } catch (error) {
            return JSON.stringify({
              ok: false,
              error: `Invalid ruleJson: ${error instanceof Error ? error.message : String(error)}`,
            })
          }
        }
        const result = this.submitProposalFromSession(childSessionId, {
          action: args.action as ProposalAction,
          targetRuleId: args.targetRuleId,
          rationale: args.rationale,
          ...(args.evidenceSummary ? { evidenceSummary: args.evidenceSummary } : {}),
          ...(parsedRule ? { rule: parsedRule } : {}),
        })
        return JSON.stringify(result, null, 2)
      },
    })

    const saveRuleTool = defineTool({
      name: 'bullettime_save_rule',
      description:
        'Validate and directly save (create or update) a BulletTime guardrail rule in this rule-editing session. Automatically creates a rollback snapshot before applying.',
      parameters: {
        ruleJson: {
          type: 'string',
          required: true,
          description:
            'JSON-encoded BulletTimeRule object: { id, name, i18n?: { zh?: { name, description }, en?: { name, description } }, enabled, hook, severity, priority, category, description, match, confirmWithLlm, llmCheckPrompt, hintPrompt }.',
        },
        changeSummary: {
          type: 'string',
          description: 'Short description of the change saved into the rollback snapshot reason.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: async (args, execCtx) => {
        const sid = String((execCtx as { agent?: { session?: { id?: string } } })?.agent?.session?.id ?? '')
        if (sid && this.resolveSessionRole(sid) !== 'edit') {
          throw new Error('bullettime_save_rule is only available inside a BulletTime Rule-Edit session.')
        }
        let parsed: Partial<BulletTimeRule>
        try {
          parsed = JSON.parse(args.ruleJson) as Partial<BulletTimeRule>
        } catch (error) {
          return JSON.stringify({
            ok: false,
            error: `Invalid ruleJson: ${error instanceof Error ? error.message : String(error)}`,
          })
        }
        const existing = parsed.id ? this.storage.getRule(parsed.id) : undefined
        const candidate: BulletTimeRule = {
          id: parsed.id ?? '',
          name: parsed.name ?? parsed.i18n?.zh?.name ?? parsed.i18n?.en?.name ?? '',
          enabled: parsed.enabled ?? existing?.enabled ?? true,
          hook: (parsed.hook ?? existing?.hook ?? 'pre_tool') as BulletTimeRule['hook'],
          severity: (parsed.severity ?? existing?.severity ?? 'block') as BulletTimeRule['severity'],
          priority: typeof parsed.priority === 'number' ? parsed.priority : (existing?.priority ?? 75),
          category: parsed.category ?? existing?.category ?? 'custom',
          description:
            parsed.description ?? parsed.i18n?.zh?.description ?? parsed.i18n?.en?.description ?? '',
          match: (parsed.match ?? {}) as BulletTimeRule['match'],
          confirmWithLlm: parsed.confirmWithLlm ?? true,
          ...(parsed.llmCheckPrompt ? { llmCheckPrompt: parsed.llmCheckPrompt } : {}),
          hintPrompt: parsed.hintPrompt ?? '',
          ...(parsed.i18n ? { i18n: parsed.i18n } : {}),
          source: existing?.source ?? 'custom',
        }
        const reason = args.changeSummary?.trim()
          ? `LLM edit (${candidate.id}): ${args.changeSummary.trim()}`
          : `LLM ${existing ? 'update' : 'create'} rule ${candidate.id}`
        const res = this.storage.upsertRule(candidate, {
          allowExistingId: Boolean(existing),
          createSnapshotReason: reason,
        })
        if (!res.ok) {
          return JSON.stringify({ ok: false, error: res.error, issues: res.health.issues }, null, 2)
        }
        return JSON.stringify(
          {
            ok: true,
            action: existing ? 'updated' : 'created',
            snapshotId: res.snapshotId,
            previousRule: existing ?? null,
            rule: res.rule,
          },
          null,
          2,
        )
      },
    })

    const deleteRuleTool = defineTool({
      name: 'bullettime_delete_rule',
      description:
        'Delete or disable an existing BulletTime guardrail rule by id (creates a rollback snapshot automatically).',
      parameters: {
        id: {
          type: 'string',
          required: true,
          description: 'The rule ID to delete.',
        },
        mode: {
          type: 'string',
          enum: ['disable', 'delete'] as const,
          description: 'Use "disable" (default, safer) to toggle off, or "delete" to remove from active library.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: async (args, execCtx) => {
        const sid = String((execCtx as { agent?: { session?: { id?: string } } })?.agent?.session?.id ?? '')
        if (sid && this.resolveSessionRole(sid) !== 'edit') {
          throw new Error('bullettime_delete_rule is only available inside a BulletTime Rule-Edit session.')
        }
        const existing = this.storage.getRule(args.id)
        if (!existing) {
          return JSON.stringify({ ok: false, error: `Rule "${args.id}" not found.` })
        }
        const mode = args.mode === 'delete' ? 'delete' : 'disable'
        const snap = this.storage.createSnapshot(`LLM ${mode} rule ${args.id}`)
        if (mode === 'delete') {
          this.storage.deleteRule(args.id)
        } else {
          this.storage.toggleRule(args.id, false)
        }
        return JSON.stringify({ ok: true, mode, id: args.id, snapshotId: snap.id }, null, 2)
      },
    })

    if (typeof tools.include === 'function') {
      const registry = new ScopedBulletTimeToolRegistry(
        [listTool as unknown as ToolDefinition, proposeTool as unknown as ToolDefinition],
        [
          listTool as unknown as ToolDefinition,
          saveRuleTool as unknown as ToolDefinition,
          deleteRuleTool as unknown as ToolDefinition,
        ],
        (sessionId) => this.resolveSessionRole(sessionId),
      )
      this.scopedToolRegistry = registry
      const disposeInclude = tools.include(registry)
      this.disposeToolsMount = typeof disposeInclude === 'function' ? disposeInclude : undefined
      this.ctx.effect(() => () => {
        this.scopedToolRegistry = undefined
        this.disposeToolsMount?.()
        this.disposeToolsMount = undefined
      }, 'dsh-bullettime: lazy scoped tools')
    }
  }

  /**
   * Backwards-compatible alias kept for unit tests and explicit opt-in mounting.
   * Note: `src/index.ts` does NOT call this at startup so normal sessions have zero tools injected.
   */
  registerReflectionTools(): void {
    this.ensureToolsMounted()
  }

  /**
   * Validate and store a proposal emitted by the reflection model.
   */
  submitProposalFromSession(
    childSessionId: string,
    args: {
      action: ProposalAction
      targetRuleId: string
      rationale: string
      evidenceSummary?: string
      rule?: Partial<BulletTimeRule>
    },
  ): { ok: true; proposal: RuleProposal; autoMerged: boolean; notice?: string } | { ok: false; error: string; issues?: unknown[] } {
    const reflectionId = this.childToReflection.get(childSessionId) ?? 'manual'
    const reflection = this.storage.getReflection(reflectionId)
    const sourceSessionId = reflection?.sourceSessionId ?? 'unknown'
    const existingRules = this.storage.listRules()
    const previousRule = existingRules.find((r) => r.id === args.targetRuleId)

    let proposedRule: BulletTimeRule | undefined
    let health = { valid: true, issues: [] as ReturnType<typeof validateRule>['issues'], overlappingRuleIds: [] as string[] }

    if (args.action === 'disable') {
      if (!previousRule) {
        return { ok: false, error: `Cannot disable unknown rule "${args.targetRuleId}".` }
      }
    } else {
      if (!args.rule || typeof args.rule !== 'object') {
        return { ok: false, error: 'Rule object is required for create/update proposals.' }
      }
      if (args.action === 'update' && args.rule.id && args.rule.id !== args.targetRuleId) {
        return {
          ok: false,
          error: `For update proposals, rule.id ("${args.rule.id}") must match targetRuleId ("${args.targetRuleId}").`,
        }
      }
      if (args.action === 'update' && !previousRule) {
        return {
          ok: false,
          error: `Cannot update unknown rule "${args.targetRuleId}". Use action="create" for new rules.`,
        }
      }
      const candidate: BulletTimeRule = {
        id: args.action === 'update' ? args.targetRuleId : (args.rule.id || args.targetRuleId),
        name: args.rule.name ?? args.rule.i18n?.zh?.name ?? args.rule.i18n?.en?.name ?? '',
        enabled: args.rule.enabled ?? true,
        hook: (args.rule.hook ?? 'pre_tool') as BulletTimeRule['hook'],
        severity: (args.rule.severity ?? 'block') as BulletTimeRule['severity'],
        priority: typeof args.rule.priority === 'number' ? args.rule.priority : 75,
        category: args.rule.category ?? 'custom',
        description:
          args.rule.description ?? args.rule.i18n?.zh?.description ?? args.rule.i18n?.en?.description ?? '',
        match: (args.rule.match ?? {}) as BulletTimeRule['match'],
        confirmWithLlm: args.rule.confirmWithLlm ?? true,
        ...(args.rule.llmCheckPrompt ? { llmCheckPrompt: args.rule.llmCheckPrompt } : {}),
        hintPrompt: args.rule.hintPrompt ?? '',
        ...(args.rule.i18n ? { i18n: args.rule.i18n } : {}),
        source: 'reflected',
      }
      health = validateRule(candidate, {
        existingRules,
        allowExistingId: args.action === 'update',
      })
      if (!health.valid) {
        return {
          ok: false,
          error: 'Proposed rule failed health validation. Please fix the issues and call bullettime_propose_rule again.',
          issues: health.issues,
        }
      }
      proposedRule = candidate
    }

    const proposal: RuleProposal = {
      id: `prop_${randomUUID().slice(0, 12)}`,
      reflectionId,
      sourceSessionId,
      ...(childSessionId ? { childSessionId } : {}),
      action: args.action,
      targetRuleId: proposedRule?.id ?? args.targetRuleId,
      ...(proposedRule ? { proposedRule } : {}),
      ...(previousRule ? { previousRule } : {}),
      rationale: args.rationale,
      ...(args.evidenceSummary ? { evidenceSummary: args.evidenceSummary } : {}),
      status: 'pending',
      health,
      createdAt: new Date().toISOString(),
    }

    this.storage.addProposal(proposal)

    if (reflection) {
      if (!reflection.proposalIds.includes(proposal.id)) {
        reflection.proposalIds.push(proposal.id)
        this.storage.upsertReflection(reflection)
      }
    }

    const settings = this.getSettings()
    if (settings.proposalMergeMode === 'auto') {
      const isUnconfirmedHardDeny =
        proposedRule !== undefined
        && proposedRule.severity === 'hard_deny'
        && proposedRule.confirmWithLlm === false

      if (isUnconfirmedHardDeny) {
        return {
          ok: true,
          proposal,
          autoMerged: false,
          notice:
            'Auto-merge skipped because unconfirmed hard_deny rules require manual review. Queued as pending proposal.',
        }
      }

      const mergeRes = this.storage.approveProposal(proposal.id, proposedRule, { autoMerged: true })
      if (mergeRes.ok) {
        return {
          ok: true,
          proposal: mergeRes.proposal,
          autoMerged: true,
          notice: `Auto-merged rule "${proposal.targetRuleId}" (rollback snapshot: ${mergeRes.snapshotId ?? 'created'}).`,
        }
      }
      return {
        ok: true,
        proposal,
        autoMerged: false,
        notice: `Auto-merge could not apply (${mergeRes.error}); queued for manual review.`,
      }
    }

    return { ok: true, proposal, autoMerged: false }
  }

  /**
   * Auto-reflection entrypoint with per-session deduplication and cooldown.
   */
  maybeStartAutoReflection(sourceSessionId: string, triggerReason: string): void {
    if (this.inFlightAutoSources.has(sourceSessionId)) return
    const lastAt = this.lastAutoReflectionAt.get(sourceSessionId) ?? 0
    if (Date.now() - lastAt < AUTO_REFLECTION_COOLDOWN_MS) return

    this.inFlightAutoSources.add(sourceSessionId)
    this.lastAutoReflectionAt.set(sourceSessionId, Date.now())
    void this.startReflection({
      sourceSessionId,
      trigger: 'auto_signal',
      triggerReason,
    })
      .catch((error) => {
        logBulletTime(this.ctx, 'warn', 'auto_reflection_failed', {
          sourceSessionId,
          triggerReason,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        this.inFlightAutoSources.delete(sourceSessionId)
      })
  }

  /**
   * Fork the source session following DSH's official SideChat semantics
   * (`origin: 'side'`, `isSeeded: true`, `parentSource`, `inheritedEventCount`,
   * clearing inherited inbox/todos/plan/goal) and grant reflection tools ONLY to this child.
   */
  async startReflection(input: StartReflectionInput): Promise<ReflectionRecord> {
    const locale = normalizeLocale(input.locale ?? 'zh')
    const reflectionId = `refl_${randomUUID().slice(0, 12)}`
    const fallbackChildId = `bt_side_${randomUUID().slice(0, 12)}`
    const title = locale === 'en' ? 'Rule Reflection' : '规则总结'

    const record: ReflectionRecord = {
      id: reflectionId,
      sourceSessionId: input.sourceSessionId,
      childSessionId: fallbackChildId,
      ...(input.forkAtSeq !== undefined ? { forkAtSeq: input.forkAtSeq } : {}),
      trigger: input.trigger,
      ...(input.triggerReason ? { triggerReason: input.triggerReason } : {}),
      status: 'running',
      proposalIds: [],
      createdAt: new Date().toISOString(),
    }

    try {
      const forked = await this.forkSideConversationLikeOfficial({
        sourceSessionId: input.sourceSessionId,
        childSessionId: fallbackChildId,
        forkAtSeq: input.forkAtSeq,
        title,
      })

      const actualChildId = forked.childSessionId || fallbackChildId
      record.childSessionId = actualChildId
      if (forked.forkAtSeq !== undefined) {
        record.forkAtSeq = forked.forkAtSeq
      }

      // Register child session AND lazily mount + grant reflection tools BEFORE enqueueing followup!
      this.activeReflectionSessions.add(actualChildId)
      this.childToReflection.set(actualChildId, reflectionId)
      this.grantToolsToAgent(forked.agent, 'reflect')
      this.storage.upsertReflection(record)

      const promptParts = [buildReflectionPrompt(locale)]
      if (input.triggerReason) {
        promptParts.push(`\nTrigger signal: ${input.triggerReason}`)
      }
      if (input.customPrompt && input.customPrompt.trim().length > 0) {
        promptParts.push(`\nAdditional user focus: ${input.customPrompt.trim()}`)
      }

      const msg = createUserMessage({
        content: [{ type: 'text', text: promptParts.join('\n') }],
        source: { kind: 'user' } as never,
      })
      await Promise.resolve(forked.agent.followup(msg))

      logBulletTime(this.ctx, 'info', 'reflection_started', {
        reflectionId,
        sourceSessionId: input.sourceSessionId,
        childSessionId: actualChildId,
        forkAtSeq: record.forkAtSeq,
        trigger: input.trigger,
      })

      return record
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      record.status = 'failed'
      record.error = errMsg
      record.completedAt = new Date().toISOString()
      this.storage.upsertReflection(record)
      logBulletTime(this.ctx, 'warn', 'reflection_failed', {
        reflectionId,
        sourceSessionId: input.sourceSessionId,
        error: errMsg,
      })
      throw error
    }
  }

  /**
   * Create a new normal DSH conversation dedicated to editing or creating a BulletTime rule
   * with the LLM. Grants `bullettime_list_rules`, `bullettime_save_rule`, and `bullettime_delete_rule`
   * ONLY to this newly created Agent — never to ordinary sessions.
   */
  async startRuleEditSession(input: StartRuleEditInput = {}): Promise<RuleEditSessionResult> {
    const locale = normalizeLocale(input.locale ?? 'zh')
    const existingRule = input.ruleId ? this.storage.getRule(input.ruleId) : undefined
    if (input.ruleId && !existingRule) {
      throw new Error(`Rule "${input.ruleId}" not found.`)
    }

    const title = existingRule
      ? locale === 'en'
        ? `Edit Rule · ${resolveRuleName(existingRule, 'en')}`
        : `修改规则 · ${resolveRuleName(existingRule, 'zh')}`
      : locale === 'en'
        ? 'Create BulletTime Rule'
        : 'AI 新建时间停止规则'

    const created = await this.createNormalEditSession({
      title,
      workspaceId: input.workspaceId,
      cwd: input.cwd,
    })

    // Mark session & grant scoped edit tools BEFORE enqueueing the first prompt!
    this.activeEditSessions.add(created.sessionId)
    this.grantToolsToAgent(created.agent, 'edit')

    const initialPrompt = buildRuleEditPrompt(locale, existingRule, input.prompt)
    const msg = createUserMessage({
      content: [{ type: 'text', text: initialPrompt }],
      source: { kind: 'user' } as never,
    })
    await Promise.resolve(created.agent.followup(msg))

    logBulletTime(this.ctx, 'info', 'rule_edit_session_started', {
      sessionId: created.sessionId,
      mode: existingRule ? 'edit' : 'create',
      targetRuleId: existingRule?.id,
    })

    return {
      sessionId: created.sessionId,
      mode: existingRule ? 'edit' : 'create',
      ...(existingRule ? { targetRuleId: existingRule.id } : {}),
    }
  }

  /**
   * Observe reflection and rule-edit sessions:
   * - Lazily grant scoped tools on `agent/created` ONLY when a known reflection or rule-edit session resumes.
   * - Track reflection running/completed lifecycle transitions.
   */
  mountLifecycleObserver(): void {
    this.ctx.on('agent/created', (payload) => {
      const agent = payload?.agent
      const sid = String(agent?.session?.id ?? agent?.id ?? '')
      if (!sid) return undefined
      const role = this.resolveSessionRole(sid)
      if (role) {
        this.grantToolsToAgent(agent, role)
      }
      return undefined
    })

    this.ctx.on('agent/status', (payload) => {
      const sid = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? '')
      const reflId = this.childToReflection.get(sid)
      if (!reflId) return
      const rec = this.storage.getReflection(reflId)
      if (!rec) return
      if (payload.status === 'running' && rec.status !== 'running') {
        rec.status = 'running'
        this.storage.upsertReflection(rec)
      }
    })

    this.ctx.on('agent/turn-stopping', (payload) => {
      const sid = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? '')
      const reflId = this.childToReflection.get(sid)
      if (!reflId) return
      const rec = this.storage.getReflection(reflId)
      if (!rec || rec.status !== 'running') return
      rec.status = 'completed'
      rec.completedAt = new Date().toISOString()
      this.storage.upsertReflection(rec)
    })
  }

  private async createNormalEditSession(params: {
    title: string
    workspaceId?: string
    cwd?: string
  }): Promise<{ sessionId: string; agent: AgentLike }> {
    if (this.createEditSessionFn) {
      return this.createEditSessionFn(params)
    }

    const agents = this.getService<AgentsServiceLike>('agents')
    const sessionController = this.getService<SessionControllerLike>('sessionController')
    const workspaceRegistry =
      this.getService<WorkspaceRegistryLike>('workspaceRegistry')
      ?? this.getService<WorkspaceRegistryLike>('workspaces')

    let workspaceId = params.workspaceId
    if (!workspaceId && !params.cwd) {
      const firstWs = workspaceRegistry?.list?.()?.[0]
      if (firstWs?.id) workspaceId = firstWs.id
    }

    if (sessionController?.create) {
      const created = await sessionController.create({
        ...(workspaceId ? { workspaceId } : {}),
        ...(params.cwd && !workspaceId ? { cwd: params.cwd } : {}),
      })
      const agent =
        unwrapAgent(agents?.get?.(created.sessionId))
        ?? unwrapAgent(await agents?.open?.(created.sessionId))
      if (!agent) {
        throw new Error(`Created rule-edit session "${created.sessionId}" but could not resolve Agent handle.`)
      }
      this.tryRenameSession(agent, params.title)
      return { sessionId: created.sessionId, agent }
    }

    if (agents?.createSession) {
      const created = await agents.createSession({
        ...(params.cwd ? { cwd: params.cwd } : {}),
      })
      const agent = unwrapAgent(created)
      const sessionId = String(agent?.session?.id ?? agent?.id ?? `bt_edit_${randomUUID().slice(0, 12)}`)
      if (!agent) {
        throw new Error('agents.createSession did not return a valid Agent handle.')
      }
      this.tryRenameSession(agent, params.title)
      return { sessionId, agent }
    }

    throw new Error('DSH sessionController.create / agents.createSession is unavailable to start an AI rule-edit session.')
  }

  private tryRenameSession(agent: AgentLike, title: string): void {
    const session = agent.session
    if (!session) return
    const sessionTitle = this.getService<{ rename?: (s: unknown, t: string) => void }>('sessionTitle')
    try {
      if (sessionTitle?.rename) {
        sessionTitle.rename(session, title)
      } else if (typeof session.append === 'function') {
        session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
      }
    } catch {
      // Non-fatal if title service rejects rename
    }
  }

  private dropInheritedSideState(agent: AgentLike, hasUnfinishedTodo: boolean): void {
    const session = agent.session
    if (!session || typeof session.append !== 'function') return
    const projections = this.getService<{
      getProjections?: (s: unknown, keys: readonly string[]) => {
        values?: {
          todos?: readonly unknown[]
          plan?: { active?: boolean; pending?: boolean }
          goal?: { goal: { id: string; revision: number }; updatedAt: number } | null
        }
      }
    }>('sessionProjections')

    try {
      const vals = projections?.getProjections?.(session, ['todos', 'plan', 'goal'])?.values
      if ((vals?.todos?.length ?? 0) > 0 || hasUnfinishedTodo) {
        session.append('todo/write', { todos: [] })
      }
      if (vals?.plan?.active === true || vals?.plan?.pending === true) {
        session.append('plan/mode', { active: false })
      }
      if (vals?.goal != null) {
        session.append('goal/change', {
          kind: 'goal/change',
          version: 1,
          operation: 'clear',
          cleared: { id: vals.goal.goal.id, revision: vals.goal.goal.revision + 1 },
          clearedAt: Math.max(Date.now(), vals.goal.updatedAt),
        })
      }
    } catch {
      // Best-effort cleanup matching official SideChat
    }
  }

  private async resolveForkWorkspace(sourceHeader?: SessionHeader): Promise<WorkspaceLike | undefined> {
    if (!sourceHeader) return undefined
    const workspaceRegistry =
      this.getService<WorkspaceRegistryLike>('workspaceRegistry')
      ?? this.getService<WorkspaceRegistryLike>('workspaces')
    const workspaces = workspaceRegistry?.list?.() ?? []
    const direct = workspaces.find((ws) => ws.sessionIds?.includes(sourceHeader.id))
    if (direct) return direct
    if (workspaceRegistry?.findForSession) {
      const found = workspaceRegistry.findForSession(sourceHeader.id)
      if (found) return found
    }
    if (sourceHeader.parentSession) {
      const sessionQuery = this.getService<SessionQueryLike>('sessionQuery')
      if (sessionQuery?.traceSession) {
        try {
          const lineage = await sessionQuery.traceSession(sourceHeader.id)
          for (const ancestor of lineage.ancestors) {
            const ws = workspaces.find((c) => c.sessionIds?.includes(ancestor.header.id))
            if (ws) return ws
          }
        } catch {
          // ignore trace errors
        }
      }
    }
    return undefined
  }

  /**
   * Aligns with official `@deepseek-ai/dsh-client-ui-sidechat` while staying compatible
   * across both DSH 0.3.x (`sessionController.fork` + `createFromData`) and newer
   * DSH builds (`agents.create({ seed })`):
   * - Path 1 (Preferred): `sessionController.fork({ sessionId, atSeq, origin: 'side' })`,
   *   followed by official SideChat cleanup (clear inbox, localized title, clear inherited
   *   todos / plan / goal).
   * - Path 2 (Fallback for headless hosts or retired agent presets): `sourceData.fork()`
   *   + `agents.createFromData()`, or `buildForkSeed` + `agents.create()` when `createFromData`
   *   is absent.
   */
  private async forkSideConversationLikeOfficial(params: {
    sourceSessionId: string
    childSessionId: string
    forkAtSeq?: number
    title: string
  }): Promise<{ agent: AgentLike; childSessionId: string; forkAtSeq?: number }> {
    if (this.forkSessionFn) {
      const custom = await this.forkSessionFn(params)
      return {
        agent: custom.agent,
        childSessionId: params.childSessionId,
        ...(custom.forkAtSeq !== undefined ? { forkAtSeq: custom.forkAtSeq } : {}),
      }
    }

    const agents = this.getService<AgentsServiceLike>('agents')
    const sessionController = this.getService<SessionControllerLike>('sessionController')
    const sessionQuery = this.getService<SessionQueryLike>('sessionQuery')
    const defaultModelSvc = this.getService<{
      currentSelection?: () => { provider?: string; model?: string; reasoningEffort?: string }
    }>('agentDefaultModel')
    const presetsSvc = this.getService<{
      resolve?: (id?: string) => Promise<{ id: string }>
      mount?: (agentCtx: Context, presetId: string) => Promise<void>
    }>('agentPresets')

    // Path 1: Native DSH `sessionController.fork({ origin: 'side' })` (handles both 0.3.x & 0.4.x!)
    if (sessionController?.fork) {
      const runControllerFork = async (atSeq?: number) => {
        const forked = await sessionController.fork({
          sessionId: params.sourceSessionId,
          ...(atSeq !== undefined ? { atSeq } : {}),
          origin: 'side',
        })
        const childAgent =
          unwrapAgent(agents?.get?.(forked.sessionId))
          ?? unwrapAgent(await agents?.open?.(forked.sessionId))
        if (!childAgent) return undefined
        childAgent.inbox?.clear?.()
        this.tryRenameSession(childAgent, params.title)
        this.dropInheritedSideState(childAgent, true)
        return {
          agent: childAgent,
          childSessionId: forked.sessionId,
          ...(atSeq !== undefined ? { forkAtSeq: atSeq } : {}),
        }
      }

      try {
        const res = await runControllerFork(params.forkAtSeq)
        if (res) return res
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        // If the requested `atSeq` was out-of-range (e.g. optimistic client seq), retry at latest completed boundary
        if (params.forkAtSeq !== undefined && /event\s+\d+\s+does\s+not\s+exist/i.test(msg)) {
          const retryRes = await runControllerFork(undefined)
          if (retryRes) return retryRes
        }
        // Only fall through to preset-independent fork when the failure is a missing/retired agentPreset!
        if (!/unknown\s+agent\s+preset/i.test(msg)) {
          throw err
        }
        logBulletTime(this.ctx, 'warn', 'session_controller_fork_fallback', {
          sourceSessionId: params.sourceSessionId,
          error: msg,
        })
      }
    }

    // Path 2: Direct `sourceData.fork` + `agents.createFromData` (works on DSH 0.3.x headless & retired presets)
    const sessions = this.getService<SessionsServiceLike>('sessions')
    const sessionDataSvc = this.getService<SessionDataServiceLike>('sessionData')
    const workspacesSvc = this.getService<WorkspaceRegistryLike>('workspaces')

    let sourceData: ForkableSessionData | undefined
    let observed: ObservedSessionLike | undefined

    const activeAgent = agents?.get?.(params.sourceSessionId)
    if (activeAgent?.session?.readonlyView) {
      sourceData = activeAgent.session.readonlyView()
    }
    if (!sourceData && sessionQuery?.observeSession) {
      observed = await sessionQuery.observeSession(params.sourceSessionId)
      sourceData = observed.data
    }
    if (!sourceData && sessions?.read) {
      sourceData = await sessions.read(params.sourceSessionId)
    }
    if (!sourceData && sessionDataSvc?.openReadonly) {
      sourceData = await sessionDataSvc.openReadonly(params.sourceSessionId)
    }
    if (!sourceData) {
      throw new Error(`Unable to open source session "${params.sourceSessionId}" for reflection fork.`)
    }

    try {
      const exclusiveSeq = Number(sourceData.seq ?? 0)
      if (!Number.isFinite(exclusiveSeq) || exclusiveSeq <= 0) {
        throw new Error(`Session "${params.sourceSessionId}" has no events to fork from.`)
      }
      const maxSeq = Math.max(0, exclusiveSeq - 1)
      const targetSeq =
        params.forkAtSeq !== undefined && Number.isFinite(params.forkAtSeq)
          ? Math.min(maxSeq, Math.max(0, Math.floor(params.forkAtSeq)))
          : maxSeq

      const selection = defaultModelSvc?.currentSelection?.()
      const agentOptions =
        selection?.provider && selection?.model
          ? { provider: selection.provider, model: selection.model }
          : undefined

      if (agents?.createFromData && typeof sourceData.fork === 'function') {
        const childId = `session-${randomUUID()}` as SessionId
        const childData = await sourceData.fork(childId, {
          at: targetSeq,
          meta: {
            origin: 'side',
            parentSession: params.sourceSessionId,
            title: params.title,
            bullettimeReflection: true,
          },
        })
        const created = await agents.createFromData(childData, {
          mode: 'create',
          ...(agentOptions ? { agentOptions } : {}),
        })
        const childAgent =
          unwrapAgent(created)
          ?? unwrapAgent(agents.get?.(childId))
        if (!childAgent) {
          throw new Error(`Created side session "${childId}" but could not resolve Agent handle.`)
        }
        childAgent.inbox?.clear?.()
        this.tryRenameSession(childAgent, params.title)
        this.dropInheritedSideState(childAgent, true)
        const ws =
          (await this.resolveForkWorkspace(observed?.header))
          ?? workspacesSvc?.findForSession?.(params.sourceSessionId)
        if (ws?.attachSession) {
          await ws.attachSession(childId).catch(() => {})
        }
        return { agent: childAgent, childSessionId: childId, forkAtSeq: targetSeq }
      }

      // Path 3: Newer DSH builds where `agents.create({ seed })` replaced `createFromData`
      if (agents?.create && observed?.header && typeof sourceData.readEvents === 'function') {
        const cursor = Number(observed.cursor ?? sourceData.seq ?? 0)
        const events = await sourceData.readEvents(
          SessionLogOffset(0),
          SessionLogOffset(cursor + 1),
        )
        const boundary = latestStartedBoundary(
          events,
          observed.persistedEventCount,
          params.forkAtSeq,
        )
        if (boundary !== undefined && events[Number(boundary)]?.seq === boundary) {
          const seed = buildForkSeed(events, boundary)
          const endSeq = SessionLogOffset(
            Math.min(Number(boundary) + 1, observed.persistedEventCount ?? Number(boundary) + 1),
          )
          const lastTodoEvent = seed.findLast((ev) => (ev.type as string) === 'todo/write') as
            | { data?: { todos?: { status?: string }[] } }
            | undefined
          const hasUnfinishedTodo =
            Array.isArray(lastTodoEvent?.data?.todos)
            && lastTodoEvent.data.todos.some((todo) => todo.status !== 'completed')
          const workspace = await this.resolveForkWorkspace(observed.header)
          const childId = `session-${randomUUID()}` as SessionId

          let agentPreset: string | undefined
          if (presetsSvc?.resolve) {
            try {
              const resolved = await presetsSvc.resolve(
                observed.projections?.values?.agentPreset ?? undefined,
              )
              agentPreset = resolved.id
            } catch {
              agentPreset = undefined
            }
          }

          await agents.create({
            sessionId: childId,
            seed,
            parentSource: { sessionId: params.sourceSessionId, endSeq },
            inheritedEventCount: SessionLogOffset(Number(boundary) + 1),
            meta: {
              ...(observed.header.cwd === undefined ? {} : { cwd: observed.header.cwd }),
              isSeeded: true,
              origin: 'side',
              parentSession: params.sourceSessionId,
              ...(agentPreset === undefined ? {} : { agentPreset }),
            },
            ...(defaultModelSvc?.currentSelection
              ? {
                  agentOptions: {
                    get provider() { return defaultModelSvc.currentSelection?.()?.provider },
                    get model() { return defaultModelSvc.currentSelection?.()?.model },
                    get reasoningEffort() { return defaultModelSvc.currentSelection?.()?.reasoningEffort },
                  },
                }
              : {}),
            setup: async (agentCtx: Context, agent: AgentLike) => {
              agent.inbox?.clear?.()
              this.tryRenameSession(agent, params.title)
              if (presetsSvc?.mount && agentPreset !== undefined) {
                await presetsSvc.mount(agentCtx, agentPreset)
              }
              this.dropInheritedSideState(agent, Boolean(hasUnfinishedTodo))
            },
          })

          if (workspace?.attachSession) {
            await workspace.attachSession(childId).catch(() => {})
          }

          const childAgent =
            unwrapAgent(agents.get?.(childId))
            ?? unwrapAgent(await agents.open?.(childId))
          if (childAgent) {
            return {
              agent: childAgent,
              childSessionId: childId,
              forkAtSeq: Number(boundary),
            }
          }
        }
      }

      if (agents?.open) {
        const childAgent = unwrapAgent(await agents.open(params.childSessionId))
        if (!childAgent) {
          throw new Error(`Opened side session "${params.childSessionId}" but could not resolve Agent handle.`)
        }
        return { agent: childAgent, childSessionId: params.childSessionId, forkAtSeq: targetSeq }
      }
      throw new Error('DSH agents service does not expose createFromData or open.')
    } finally {
      observed?.[Symbol.dispose]?.()
    }
  }

  private getService<T>(name: string): T | undefined {
    try {
      return this.ctx.get(name as never) as T | undefined
    } catch {
      return undefined
    }
  }
}
