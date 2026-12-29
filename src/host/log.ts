import type { Context } from '@deepseek-ai/cordis'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

interface LoggerLike {
  debug?: (...args: unknown[]) => void
  info?: (...args: unknown[]) => void
  warn?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
}

export function logBulletTime(
  ctx: Context | undefined,
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const payload = JSON.stringify({ event, ...fields })
  const line = `[dsh-bullettime] ${payload}`
  try {
    const logger = (ctx as { logger?: LoggerLike } | undefined)?.logger
    const fn = logger?.[level]
    if (typeof fn === 'function') {
      fn.call(logger, line)
      return
    }
  } catch {
    // Fall back to stderr only if not silenced in tests.
  }
  if (process.env.BULLETTIME_SILENT_STDERR === '1') return
  if (level === 'error' || level === 'warn') {
    process.stderr.write(`${line}\n`)
  }
}
