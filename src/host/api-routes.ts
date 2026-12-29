import type { Context } from '@deepseek-ai/cordis'
import type { BulletTimeRule, RuntimeSettings, SupportedLocale } from '../shared/types.js'
import { normalizeLocale } from '../shared/i18n.js'
import { validateRule } from '../shared/validation.js'
import type { BulletTimeLiveHub } from './live-hub.js'
import { logBulletTime } from './log.js'
import type { BulletTimeReflectionEngine } from './reflection.js'
import { sanitizeSettingsPatch, type BulletTimeStorage } from './storage.js'

interface ConnectionFetchRegistration {
  path: string
  methods: string[]
  requestBody?: 'buffered' | 'stream' | 'none'
  fetch: (request: Request) => Promise<Response> | Response
}

interface ConnectionServiceLike {
  fetch?: {
    register(route: ConnectionFetchRegistration): (() => void) | void
  }
}

export interface ApiRoutesDeps {
  ctx: Context
  storage: BulletTimeStorage
  liveHub: BulletTimeLiveHub
  reflection: BulletTimeReflectionEngine
  getBaseSettings: () => RuntimeSettings
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

async function readJsonBody<T>(request: Request): Promise<T | undefined> {
  try {
    const text = await request.text()
    if (!text || text.trim().length === 0) return undefined
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

export function createBulletTimeRouteTable(deps: ApiRoutesDeps): ConnectionFetchRegistration[] {
  const getSettings = () => deps.storage.getSettings(deps.getBaseSettings())

  return [
    {
      path: '/api/dsh-bullettime/v1/overview',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: () =>
        jsonResponse({
          ...deps.storage.getOverview(deps.getBaseSettings()),
          activeSessions: deps.liveHub.getAllActive(),
        }),
    },
    {
      path: '/api/dsh-bullettime/v1/status',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => {
        const url = new URL(request.url, 'http://localhost')
        const sessionId = url.searchParams.get('sessionId') ?? ''
        const status = sessionId ? deps.liveHub.getStatus(sessionId) : undefined
        const recentAudit = sessionId
          ? deps.storage.listRecentAudit(40, sessionId)
          : deps.storage.listRecentAudit(40)
        const pendingProposals = deps.storage
          .listProposals()
          .filter((p) => p.status === 'pending').length
        return jsonResponse({
          enabled: getSettings().enabled,
          isReflectionSession: sessionId ? deps.reflection.isReflectionSession(sessionId) : false,
          status,
          activeSessions: deps.liveHub.getAllActive(),
          recentAudit,
          pendingProposals,
        })
      },
    },
    {
      path: '/api/dsh-bullettime/v1/bypass',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{ sessionId?: string }>(request)
        if (!body?.sessionId) return jsonResponse({ ok: false, error: 'sessionId is required' }, 400)
        const bypassed = deps.liveHub.requestBypass(body.sessionId)
        return jsonResponse({ ok: true, bypassed })
      },
    },
    {
      path: '/api/dsh-bullettime/v1/rules',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method === 'GET') {
          return jsonResponse({ rules: deps.storage.listRules() })
        }
        const body = await readJsonBody<{ rule?: BulletTimeRule; allowExistingId?: boolean }>(request)
        if (!body?.rule) return jsonResponse({ ok: false, error: 'rule is required' }, 400)
        const res = deps.storage.upsertRule(body.rule, {
          allowExistingId: body.allowExistingId,
          createSnapshotReason: `Manual edit rule ${body.rule.id}`,
        })
        return jsonResponse(res, res.ok ? 200 : 400)
      },
    },
    {
      path: '/api/dsh-bullettime/v1/rules/validate',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{
          rule?: Partial<BulletTimeRule>
          allowExistingId?: boolean
          locale?: SupportedLocale
        }>(request)
        if (!body?.rule) return jsonResponse({ ok: false, error: 'rule is required' }, 400)
        const health = validateRule(body.rule, {
          existingRules: deps.storage.listRules(),
          allowExistingId: body.allowExistingId ?? true,
          locale: normalizeLocale(body.locale ?? 'zh'),
        })
        return jsonResponse({ ok: true, health })
      },
    },
    {
      path: '/api/dsh-bullettime/v1/rules/ai-edit',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{
          ruleId?: string
          prompt?: string
          locale?: SupportedLocale
          workspaceId?: string
          cwd?: string
        }>(request)
        try {
          const result = await deps.reflection.startRuleEditSession({
            ...(body?.ruleId ? { ruleId: body.ruleId } : {}),
            ...(body?.prompt ? { prompt: body.prompt } : {}),
            ...(body?.locale ? { locale: normalizeLocale(body.locale) } : {}),
            ...(body?.workspaceId ? { workspaceId: body.workspaceId } : {}),
            ...(body?.cwd ? { cwd: body.cwd } : {}),
          })
          return jsonResponse({ ok: true, ...result })
        } catch (error) {
          return jsonResponse(
            { ok: false, error: error instanceof Error ? error.message : String(error) },
            500,
          )
        }
      },
    },
    {
      path: '/api/dsh-bullettime/v1/rules/toggle',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{ id?: string; enabled?: boolean }>(request)
        if (!body?.id || typeof body.enabled !== 'boolean') {
          return jsonResponse({ ok: false, error: 'id and enabled are required' }, 400)
        }
        const updated = deps.storage.toggleRule(body.id, body.enabled)
        if (!updated) return jsonResponse({ ok: false, error: 'Rule not found' }, 404)
        return jsonResponse({ ok: true, rule: updated })
      },
    },
    {
      path: '/api/dsh-bullettime/v1/rules/delete',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{ id?: string }>(request)
        if (!body?.id) return jsonResponse({ ok: false, error: 'id is required' }, 400)
        if (!deps.storage.getRule(body.id)) {
          return jsonResponse({ ok: false, error: 'Rule not found' }, 404)
        }
        deps.storage.createSnapshot(`Before deleting rule ${body.id}`)
        const deleted = deps.storage.deleteRule(body.id)
        return jsonResponse({ ok: deleted }, deleted ? 200 : 404)
      },
    },
    {
      path: '/api/dsh-bullettime/v1/rules/reset',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: () => {
        const res = deps.storage.resetDefaults()
        return jsonResponse({ ok: true, ...res })
      },
    },
    {
      path: '/api/dsh-bullettime/v1/rules/import',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{ rules?: BulletTimeRule[]; mode?: 'merge' | 'replace' }>(request)
        if (!Array.isArray(body?.rules)) {
          return jsonResponse({ ok: false, error: 'rules array is required' }, 400)
        }
        const res = deps.storage.importRules(body.rules, body.mode ?? 'merge')
        return jsonResponse(res, res.ok ? 200 : 400)
      },
    },
    {
      path: '/api/dsh-bullettime/v1/proposals/approve',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{ id?: string; editedRule?: BulletTimeRule }>(request)
        if (!body?.id) return jsonResponse({ ok: false, error: 'id is required' }, 400)
        const res = deps.storage.approveProposal(body.id, body.editedRule)
        return jsonResponse(res, res.ok ? 200 : 400)
      },
    },
    {
      path: '/api/dsh-bullettime/v1/proposals/reject',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{ id?: string }>(request)
        if (!body?.id) return jsonResponse({ ok: false, error: 'id is required' }, 400)
        const res = deps.storage.rejectProposal(body.id)
        return jsonResponse(res, res.ok ? 200 : res.error.includes('not found') ? 404 : 409)
      },
    },
    {
      path: '/api/dsh-bullettime/v1/snapshots/rollback',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{ snapshotId?: string }>(request)
        if (!body?.snapshotId) {
          return jsonResponse({ ok: false, error: 'snapshotId is required' }, 400)
        }
        const res = deps.storage.rollbackToSnapshot(body.snapshotId)
        return jsonResponse(res, res.ok ? 200 : 404)
      },
    },
    {
      path: '/api/dsh-bullettime/v1/settings',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method === 'GET') {
          return jsonResponse({ settings: getSettings() })
        }
        const body = await readJsonBody<unknown>(request)
        const sanitized = sanitizeSettingsPatch(body)
        if (!sanitized.ok) {
          return jsonResponse({ ok: false, error: sanitized.error }, 400)
        }
        try {
          const settings = deps.storage.updateSettings(deps.getBaseSettings(), sanitized.patch)
          return jsonResponse({ ok: true, settings })
        } catch (error) {
          return jsonResponse(
            { ok: false, error: error instanceof Error ? error.message : String(error) },
            400,
          )
        }
      },
    },
    {
      path: '/api/dsh-bullettime/v1/reflect/start',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const body = await readJsonBody<{
          sessionId?: string
          forkAtSeq?: number
          customPrompt?: string
          locale?: SupportedLocale
        }>(request)
        if (!body?.sessionId) {
          return jsonResponse({ ok: false, error: 'sessionId is required' }, 400)
        }
        try {
          const reflection = await deps.reflection.startReflection({
            sourceSessionId: body.sessionId,
            ...(body.forkAtSeq !== undefined ? { forkAtSeq: body.forkAtSeq } : {}),
            ...(body.customPrompt ? { customPrompt: body.customPrompt } : {}),
            ...(body.locale ? { locale: normalizeLocale(body.locale) } : {}),
            trigger: 'manual',
          })
          return jsonResponse({ ok: true, reflection })
        } catch (error) {
          return jsonResponse(
            { ok: false, error: error instanceof Error ? error.message : String(error) },
            500,
          )
        }
      },
    },
    {
      path: '/api/dsh-bullettime/v1/reflect/detail',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => {
        const url = new URL(request.url, 'http://localhost')
        const id = url.searchParams.get('id')
        const childSessionId = url.searchParams.get('childSessionId')
        const reflections = deps.storage.listReflections()
        const reflection = id
          ? reflections.find((r) => r.id === id)
          : childSessionId
            ? reflections.find((r) => r.childSessionId === childSessionId)
            : undefined
        if (!reflection) return jsonResponse({ ok: false, error: 'Reflection not found' }, 404)
        const proposals = deps.storage
          .listProposals()
          .filter((p) => p.reflectionId === reflection.id || p.childSessionId === reflection.childSessionId)
        return jsonResponse({ ok: true, reflection, proposals })
      },
    },
  ]
}

export function mountBulletTimeApiRoutes(deps: ApiRoutesDeps): void {
  const routes = createBulletTimeRouteTable(deps)

  // Mount dynamically whenever `connection` is present (Web & Desktop); headless CLI skips gracefully.
  deps.ctx.inject(['connection' as never], (scope) => {
    const connection = (scope as unknown as { connection?: ConnectionServiceLike }).connection
    if (!connection?.fetch?.register) return

    for (const route of routes) {
      try {
        const dispose = connection.fetch.register(route)
        if (typeof dispose === 'function') {
          scope.effect(() => dispose, `dsh-bullettime route ${route.path}`)
        }
      } catch (error) {
        logBulletTime(deps.ctx, 'warn', 'route_register_failed', {
          path: route.path,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    logBulletTime(deps.ctx, 'info', 'api_routes_mounted', { count: routes.length })
  })
}
