import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  BulletTimeLiveHub,
  BulletTimeReflectionEngine,
  BulletTimeStorage,
  DEFAULTS,
  createBulletTimeRouteTable,
  toRuntimeSettings,
} from '../lib/index.js'

const REPO_ROOT = resolve(import.meta.dirname, '..')

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'lib') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walkFiles(full, out)
    else out.push(full)
  }
  return out
}

test('Public repository hygiene: zero hardcoded secrets or local machine paths', () => {
  const forbiddenPatterns = [
    /sk-[a-zA-Z0-9]{20,}/,
    /ghp_[a-zA-Z0-9]{20,}/,
    /\/mnt\/user\//,
    /\/root\/\.dsh\b/,
  ]
  const files = walkFiles(REPO_ROOT)
  const hits = []
  for (const file of files) {
    if (file.endsWith('api-and-hygiene.test.mjs') || file.endsWith('package-lock.json')) continue
    const text = readFileSync(file, 'utf8')
    for (const pat of forbiddenPatterns) {
      if (pat.test(text)) {
        hits.push(`${file} matched ${pat}`)
      }
    }
  }
  assert.deepEqual(hits, [], `Found forbidden patterns:\n${hits.join('\n')}`)
})

test('Web client bundle is generated and wrapped for DSH __ModuleLoader__', () => {
  const clientJs = readFileSync(join(REPO_ROOT, 'lib', 'client.js'), 'utf8')
  assert.ok(clientJs.includes('window.__ModuleLoader__.load'))
  assert.ok(clientJs.includes('id: "dsh-bullettime"'))
})

test('HTTP API route table handles overview, toggle, settings, and bypass cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bullettime-api-'))
  try {
    const storage = new BulletTimeStorage(dir)
    const liveHub = new BulletTimeLiveHub()
    const baseSettings = toRuntimeSettings(DEFAULTS)
    const ctx = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      get() { return undefined },
      on() { return () => {} },
      effect() {},
    }
    const reflection = new BulletTimeReflectionEngine({
      ctx,
      storage,
      getSettings: () => storage.getSettings(baseSettings),
    })

    const routes = createBulletTimeRouteTable({
      ctx,
      storage,
      liveHub,
      reflection,
      getBaseSettings: () => baseSettings,
    })
    const byPath = new Map(routes.map((r) => [r.path, r]))

    const overviewRes = await byPath.get('/api/dsh-bullettime/v1/overview').fetch(
      new Request('http://localhost/api/dsh-bullettime/v1/overview'),
    )
    assert.equal(overviewRes.status, 200)
    const overview = await overviewRes.json()
    assert.equal(overview.rules.length, 18)
    assert.equal(overview.settings.maxRetries, 3)
    assert.equal(overview.settings.judgeMaxTokens, 32768)
    assert.equal(overview.stats.totalInterceptions, 0)
    assert.equal(overview.stats.totalRetries, 0)

    // Toggle a rule off via API
    const toggleRes = await byPath.get('/api/dsh-bullettime/v1/rules/toggle').fetch(
      new Request('http://localhost/api/dsh-bullettime/v1/rules/toggle', {
        method: 'POST',
        body: JSON.stringify({ id: 'mask-check-exit-code', enabled: false }),
      }),
    )
    assert.equal(toggleRes.status, 200)
    assert.equal(storage.getRule('mask-check-exit-code')?.enabled, false)

    // Update settings via API
    const settingsRes = await byPath.get('/api/dsh-bullettime/v1/settings').fetch(
      new Request('http://localhost/api/dsh-bullettime/v1/settings', {
        method: 'POST',
        body: JSON.stringify({ proposalMergeMode: 'auto', maxRetries: 2, judgeMaxTokens: 65536 }),
      }),
    )
    assert.equal(settingsRes.status, 200)
    const updatedSettings = (await settingsRes.json()).settings
    assert.equal(updatedSettings.proposalMergeMode, 'auto')
    assert.equal(updatedSettings.maxRetries, 2)
    assert.equal(updatedSettings.judgeMaxTokens, 65536)

    // Bypass route
    const handle = liveHub.beginInterception('sess_api_1')
    const bypassRes = await byPath.get('/api/dsh-bullettime/v1/bypass').fetch(
      new Request('http://localhost/api/dsh-bullettime/v1/bypass', {
        method: 'POST',
        body: JSON.stringify({ sessionId: 'sess_api_1' }),
      }),
    )
    assert.equal(bypassRes.status, 200)
    assert.equal((await bypassRes.json()).bypassed, true)
    assert.equal(handle.isBypassed(), true)
    handle.end()

    // CRITICAL #2: Invalid settings payloads must be rejected (400) without corrupting stored config
    const badSettingsRes = await byPath.get('/api/dsh-bullettime/v1/settings').fetch(
      new Request('http://localhost/api/dsh-bullettime/v1/settings', {
        method: 'POST',
        body: JSON.stringify({ maxRetries: 'abc', proposalMergeMode: 'bogus' }),
      }),
    )
    assert.equal(badSettingsRes.status, 400)
    assert.equal(storage.getSettings(baseSettings).maxRetries, 2)

    // MEDIUM #18: Deleting a nonexistent rule returns 404 without creating an empty snapshot
    const snapsBefore = storage.listSnapshots().length
    const missingDelRes = await byPath.get('/api/dsh-bullettime/v1/rules/delete').fetch(
      new Request('http://localhost/api/dsh-bullettime/v1/rules/delete', {
        method: 'POST',
        body: JSON.stringify({ id: 'does-not-exist-rule' }),
      }),
    )
    assert.equal(missingDelRes.status, 404)
    assert.equal(storage.listSnapshots().length, snapsBefore)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
