import type {
  BulletTimeAuditEvent,
  BulletTimeOverview,
  BulletTimeRule,
  LiveSessionStatus,
  ReflectionRecord,
  RuleHealthReport,
  RuleProposal,
  RuntimeSettings,
  SupportedLocale,
} from '../shared/types.js'

const API_BASE = './api/dsh-bullettime/v1'

async function requestJson<T>(
  path: string,
  options?: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: options?.method ?? 'GET',
    credentials: 'same-origin',
    headers: options?.body !== undefined
      ? { 'content-type': 'application/json' }
      : undefined,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options?.signal,
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) {
    throw new Error(data.error || `BulletTime API error (${res.status})`)
  }
  return data
}

export interface OverviewResponse extends BulletTimeOverview {
  activeSessions: LiveSessionStatus[]
}

export interface SessionStatusResponse {
  enabled: boolean
  isReflectionSession?: boolean
  status?: LiveSessionStatus
  activeSessions: LiveSessionStatus[]
  recentAudit: BulletTimeAuditEvent[]
  pendingProposals: number
}

const statusCache = new Map<string, { at: number; data: SessionStatusResponse }>()
const statusInFlight = new Map<string, Promise<SessionStatusResponse>>()

export const bulletTimeApi = {
  getOverview: () => requestJson<OverviewResponse>('/overview'),
  getStatus: (sessionId?: string) =>
    requestJson<SessionStatusResponse>(
      sessionId ? `/status?sessionId=${encodeURIComponent(sessionId)}` : '/status',
    ),
  /**
   * Deduplicated, short-TTL cached status fetch for Turn-Tail badges so opening
   * a 50-turn conversation fires 1 request instead of 50 simultaneous requests.
   */
  getCachedStatus: (sessionId: string, ttlMs = 3000): Promise<SessionStatusResponse> => {
    const cached = statusCache.get(sessionId)
    if (cached && Date.now() - cached.at < ttlMs) {
      return Promise.resolve(cached.data)
    }
    const inflight = statusInFlight.get(sessionId)
    if (inflight) return inflight
    const req = requestJson<SessionStatusResponse>(
      `/status?sessionId=${encodeURIComponent(sessionId)}`,
    )
      .then((data) => {
        statusCache.set(sessionId, { at: Date.now(), data })
        statusInFlight.delete(sessionId)
        return data
      })
      .catch((err) => {
        statusInFlight.delete(sessionId)
        throw err
      })
    statusInFlight.set(sessionId, req)
    return req
  },
  invalidateStatusCache: (sessionId?: string): void => {
    if (sessionId) statusCache.delete(sessionId)
    else statusCache.clear()
  },
  requestBypass: (sessionId: string) =>
    requestJson<{ ok: boolean; bypassed: boolean }>('/bypass', {
      method: 'POST',
      body: { sessionId },
    }),
  saveRule: (rule: BulletTimeRule, allowExistingId = true) =>
    requestJson<{ ok: boolean; rule?: BulletTimeRule; error?: string; health?: RuleHealthReport }>(
      '/rules',
      { method: 'POST', body: { rule, allowExistingId } },
    ),
  validateRule: (rule: Partial<BulletTimeRule>, allowExistingId = true, locale?: SupportedLocale) =>
    requestJson<{ ok: boolean; health: RuleHealthReport }>('/rules/validate', {
      method: 'POST',
      body: { rule, allowExistingId, ...(locale ? { locale } : {}) },
    }),
  startRuleEdit: (input: {
    ruleId?: string
    prompt?: string
    locale?: SupportedLocale
    workspaceId?: string
    cwd?: string
  }) =>
    requestJson<{ ok: boolean; sessionId: string; mode: 'create' | 'edit'; targetRuleId?: string }>(
      '/rules/ai-edit',
      { method: 'POST', body: input },
    ),
  toggleRule: (id: string, enabled: boolean) =>
    requestJson<{ ok: boolean; rule: BulletTimeRule }>('/rules/toggle', {
      method: 'POST',
      body: { id, enabled },
    }),
  deleteRule: (id: string) =>
    requestJson<{ ok: boolean }>('/rules/delete', { method: 'POST', body: { id } }),
  resetDefaults: () =>
    requestJson<{ ok: boolean; snapshotId: string; rules: BulletTimeRule[] }>('/rules/reset', {
      method: 'POST',
      body: {},
    }),
  importRules: (rules: BulletTimeRule[], mode: 'merge' | 'replace' = 'merge') =>
    requestJson<{ ok: boolean; count?: number; errors?: string[] }>('/rules/import', {
      method: 'POST',
      body: { rules, mode },
    }),
  approveProposal: (id: string, editedRule?: BulletTimeRule) =>
    requestJson<{ ok: boolean; proposal: RuleProposal; snapshotId?: string }>(
      '/proposals/approve',
      { method: 'POST', body: { id, ...(editedRule ? { editedRule } : {}) } },
    ),
  rejectProposal: (id: string) =>
    requestJson<{ ok: boolean; proposal: RuleProposal }>('/proposals/reject', {
      method: 'POST',
      body: { id },
    }),
  rollbackSnapshot: (snapshotId: string) =>
    requestJson<{ ok: boolean; rules: BulletTimeRule[] }>('/snapshots/rollback', {
      method: 'POST',
      body: { snapshotId },
    }),
  updateSettings: (patch: Partial<RuntimeSettings>) =>
    requestJson<{ ok: boolean; settings: RuntimeSettings }>('/settings', {
      method: 'POST',
      body: patch,
    }),
  startReflection: (input: {
    sessionId: string
    forkAtSeq?: number
    customPrompt?: string
    locale?: SupportedLocale
  }) =>
    requestJson<{ ok: boolean; reflection: ReflectionRecord }>('/reflect/start', {
      method: 'POST',
      body: input,
    }),
  getReflectionDetail: (params: { id?: string; childSessionId?: string }) => {
    const q = new URLSearchParams()
    if (params.id) q.set('id', params.id)
    if (params.childSessionId) q.set('childSessionId', params.childSessionId)
    return requestJson<{ ok: boolean; reflection: ReflectionRecord; proposals: RuleProposal[] }>(
      `/reflect/detail?${q.toString()}`,
    )
  },
}
