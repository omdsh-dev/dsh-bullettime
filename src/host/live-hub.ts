import type { LivePhase, LiveSessionStatus } from '../shared/types.js'

interface ActiveBypassController {
  bypassed: boolean
  abortController: AbortController
  onBypass?: () => void
}

/**
 * Tracks real-time BulletTime status per session and handles one-click user
 * Bypass ("放行本次") requests from the Web UI so a human never waits on a
 * false-positive retry cycle.
 */
export class BulletTimeLiveHub {
  private readonly statuses = new Map<string, LiveSessionStatus>()
  private readonly bypassControllers = new Map<string, ActiveBypassController>()
  private readonly subscribers = new Set<(status: LiveSessionStatus) => void>()

  getStatus(sessionId: string): LiveSessionStatus {
    return (
      this.statuses.get(sessionId) ?? {
        sessionId,
        phase: 'idle',
        attempt: 0,
        maxRetries: 3,
        ruleIds: [],
        ruleNames: [],
        canBypass: false,
        updatedAt: Date.now(),
      }
    )
  }

  getAllActive(): LiveSessionStatus[] {
    return Array.from(this.statuses.values()).filter((s) => s.phase !== 'idle')
  }

  publish(
    sessionId: string,
    phase: LivePhase,
    details: {
      attempt?: number
      maxRetries?: number
      ruleIds?: string[]
      ruleNames?: string[]
      reason?: string
      canBypass?: boolean
    } = {},
  ): LiveSessionStatus {
    const next: LiveSessionStatus = {
      sessionId,
      phase,
      attempt: details.attempt ?? 0,
      maxRetries: details.maxRetries ?? 3,
      ruleIds: details.ruleIds ?? [],
      ruleNames: details.ruleNames ?? [],
      ...(details.reason ? { reason: details.reason } : {}),
      canBypass: details.canBypass ?? (phase === 'checking' || phase === 'retrying'),
      updatedAt: Date.now(),
    }
    this.statuses.set(sessionId, next)
    for (const sub of this.subscribers) {
      try {
        sub(next)
      } catch {
        // ignore subscriber errors
      }
    }
    return next
  }

  subscribe(listener: (status: LiveSessionStatus) => void): () => void {
    this.subscribers.add(listener)
    return () => { this.subscribers.delete(listener) }
  }

  beginInterception(sessionId: string): {
    isBypassed: () => boolean
    signal: AbortSignal
    end: () => void
  } {
    const ctrl: ActiveBypassController = {
      bypassed: false,
      abortController: new AbortController(),
    }
    this.bypassControllers.set(sessionId, ctrl)
    return {
      isBypassed: () => ctrl.bypassed,
      signal: ctrl.abortController.signal,
      end: () => {
        if (this.bypassControllers.get(sessionId) === ctrl) {
          this.bypassControllers.delete(sessionId)
        }
      },
    }
  }

  requestBypass(sessionId: string): boolean {
    const ctrl = this.bypassControllers.get(sessionId)
    if (!ctrl || ctrl.bypassed) return false
    ctrl.bypassed = true
    ctrl.abortController.abort(new Error('BULLETTIME_BYPASSED'))
    ctrl.onBypass?.()
    const prev = this.getStatus(sessionId)
    this.publish(sessionId, 'bypassed', {
      attempt: prev.attempt,
      maxRetries: prev.maxRetries,
      ruleIds: prev.ruleIds,
      ruleNames: prev.ruleNames,
      reason: 'Bypassed by user',
      canBypass: false,
    })
    return true
  }
}
