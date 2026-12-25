import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RadarController } from '../src/controller.ts'
import { defaultConfig } from '../src/config.ts'
import type { RadarApi, RadarSnapshot } from '../src/types.ts'
function apiFixture() {
  let snapshot: RadarSnapshot = { config: defaultConfig(), quotes: {}, alerts: [], updatedAt: '' }
  const api: RadarApi = {
    snapshot: async () => structuredClone(snapshot),
    save: async config => { snapshot = { ...snapshot, config: { ...structuredClone(config), revision: snapshot.config.revision + 1 } }; return structuredClone(snapshot) },
    resolve: async () => { throw new Error('unused') }, candidates: async () => [], acknowledgeAlerts: async () => structuredClone(snapshot), clearReadAlerts: async () => structuredClone(snapshot), series: async () => { throw new Error('unused') },
    marketEvents: async () => ({ events: [], unavailable: [] }), marketEventPreview: async () => ({ summary: '', outlook: '' }), economicIndicators: async () => ({ indicators: [], unavailable: [] }), economicIndicatorPreview: async () => ({ summary: '', outlook: '' }), refresh: async () => structuredClone(snapshot), visibility: async () => {},
  }
  return { api, read: () => structuredClone(snapshot) }
}
test('rapid hide/restore retains the latest intent while older saves finish', async t => {
  const { api, read } = apiFixture()
  const originalSave = api.save
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  api.save = async config => { if (++calls === 1) await gate; return originalSave(config) }
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()
  const hide = controller.toggleHidden()
  assert.equal(controller.hidden, true)
  await new Promise(resolve => setImmediate(resolve))
  const restore = controller.toggleHidden()
  assert.equal(controller.hidden, false)
  const unexpected: boolean[] = []
  const off = controller.subscribe(() => { unexpected.push(controller.hidden) })
  release(); await Promise.all([hide, restore]); off()
  assert.equal(read().config.hidden, false)
  assert.equal(controller.hidden, false)
  assert.ok(unexpected.every(value => value === false))
  assert.equal(controller.getSnapshot().busy, false)
})
test('an older poll response cannot undo a successful configuration write', async t => {
  const { api, read } = apiFixture()
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()
  const previous = read()
  let release: (value: RadarSnapshot) => void = () => {}
  api.snapshot = () => new Promise(resolve => { release = resolve })
  const stalePoll = controller.poll()
  await controller.save(c => { c.colorMode = 'green-up' })
  release(previous); await stalePoll
  assert.equal(controller.getSnapshot().snapshot.config.colorMode, 'green-up')
  assert.equal(controller.getSnapshot().snapshot.config.revision, 1)
})
test('hiding remains immediate when local persistence is unavailable', async t => {
  const { api } = apiFixture()
  api.save = async () => { throw new Error('read-only storage') }
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()
  controller.setOpen(true)
  await controller.toggleHidden()
  assert.equal(controller.hidden, true)
  assert.equal(controller.getSnapshot().open, false)
  assert.match(controller.getSnapshot().error, /read-only/)
})
test('an older poll cannot restore unread alerts after acknowledgement', async t => {
  const { api, read } = apiFixture()
  const event = { id: 'one', ruleId: 'r', instrumentId: 'gold:XAU', text: 'test', at: '2026-11-16T00:00:00Z' }
  const old = { ...read(), alerts: [event], alertsRevision: 1 }
  api.snapshot = async () => structuredClone(old)
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()
  let release: (value: RadarSnapshot) => void = () => {}
  api.snapshot = () => new Promise(resolve => { release = resolve })
  const pending = controller.poll()
  api.acknowledgeAlerts = async () => ({ ...old, alerts: [{ ...event, read: true }], alertsRevision: 2 })
  await controller.acknowledgeAlerts(['one'])
  release(old); await pending
  assert.equal(controller.getSnapshot().snapshot.alerts[0].read, true)
})
test('a restarted host can reset the transient alert list and revision', async t => {
  const { api, read } = apiFixture()
  const old = { ...read(), alerts: [{ id: 'one', ruleId: 'r', instrumentId: 'gold:XAU', text: 'test', at: '' }], alertsRevision: 5, alertsEpoch: 'before' }
  api.snapshot = async () => structuredClone(old)
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()
  api.snapshot = async () => ({ ...old, alerts: [], alertsRevision: 0, alertsEpoch: 'after' })
  await controller.poll()
  assert.deepEqual(controller.getSnapshot().snapshot.alerts, [])
})
test('a late response from the previous host does not restore old alerts', async t => {
  const { api, read } = apiFixture()
  const old = { ...read(), alerts: [{ id: 'one', ruleId: 'r', instrumentId: 'gold:XAU', text: 'test', at: '' }], alertsRevision: 5, alertsEpoch: 'before' }
  api.snapshot = async () => structuredClone(old)
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()
  let release: (value: RadarSnapshot) => void = () => {}
  api.snapshot = () => new Promise(resolve => { release = resolve })
  const pending = controller.poll()
  api.acknowledgeAlerts = async () => ({ ...old, alerts: [], alertsRevision: 0, alertsEpoch: 'after' })
  await controller.acknowledgeAlerts([])
  release(old); await pending
  assert.deepEqual(controller.getSnapshot().snapshot.alerts, [])
})

test('identical poll snapshots skip re-renders and closed state avoids redundant visibility calls', async t => {
  const { api } = apiFixture()
  const visCalls: boolean[] = []
  api.visibility = async (_id, open) => { visCalls.push(open) }
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  let notifications = 0
  const off = controller.subscribe(() => { notifications++ })
  await controller.poll()
  const afterFirst = notifications
  assert.ok(afterFirst >= 1)
  assert.deepEqual(visCalls, [])

  await controller.poll()
  assert.equal(notifications, afterFirst, 'unchanged poll snapshot does not trigger redundant subscriber notifications')

  controller.setOpen(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(visCalls.at(-1), true)
  controller.setOpen(false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(visCalls.at(-1), false)
  const beforeClosedPoll = visCalls.length
  await controller.poll()
  assert.equal(visCalls.length, beforeClosedPoll, 'closed state does not keep sending visibility(false)')
  off()
})

test('open panel sends visibility(true) heartbeats on polls and serializes rapid open/close toggles', async t => {
  const { api } = apiFixture()
  const visCalls: boolean[] = []
  const controller = new RadarController(api)
  t.after(() => controller.dispose())

  await controller.poll()
  let releaseFirst!: () => void
  const firstPending = new Promise<void>(resolve => { releaseFirst = resolve })
  api.visibility = async (_id, open) => {
    visCalls.push(open)
    if (open && visCalls.length === 1) await firstPending
  }
  controller.setOpen(true)
  controller.setOpen(false)
  assert.deepEqual(visCalls, [true], 'second toggle waits for in-flight visibility RPC instead of overtaking it')
  releaseFirst()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(visCalls, [true, false])

  visCalls.length = 0
  controller.setOpen(true)
  await new Promise(resolve => setImmediate(resolve))
  const afterOpen = visCalls.length
  await controller.poll()
  await controller.poll()
  assert.equal(visCalls.length, afterOpen + 2)
  assert.ok(visCalls.slice(-2).every(v => v === true), 'repeated polls emit visibility(true) heartbeats')
})

test('visibility RPC failure does not drop connection and failed visibility(false) retries on next poll', async t => {
  const { api } = apiFixture()
  const visCalls: boolean[] = []
  let failVisibility = false
  api.visibility = async (_id, open) => {
    visCalls.push(open)
    if (failVisibility) throw new Error('visibility rpc unavailable')
  }
  const controller = new RadarController(api)
  t.after(() => controller.dispose())

  await controller.poll()
  controller.setOpen(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(controller.getSnapshot().connected, true)

  failVisibility = true
  controller.setOpen(false)
  await new Promise(resolve => setImmediate(resolve))
  await controller.poll()
  assert.equal(controller.getSnapshot().connected, true, 'visibility failure must not mark snapshot disconnected')

  failVisibility = false
  const beforeRetry = visCalls.length
  await controller.poll()
  assert.equal(visCalls.length, beforeRetry + 1)
  assert.equal(visCalls.at(-1), false, 'unacknowledged visibility(false) retries on next poll')
  await controller.poll()
  assert.equal(visCalls.length, beforeRetry + 1, 'no more visibility(false) calls once acknowledged')
})

test('desktop notifications seed initial alerts and fire only for new unread alerts when unhidden and enabled', async t => {
  const { api, read } = apiFixture()
  const base = read()
  base.config.desktopNotify = true
  let current = {
    ...base,
    alertsEpoch: 'epoch-1',
    alertsRevision: 1,
    alerts: [{ id: 'old-1', ruleId: 'r', instrumentId: 'gold:XAU', text: '旧提醒', at: '2026-12-04T01:00:00Z' }],
  }
  api.snapshot = async () => structuredClone(current)
  const sent: string[] = []
  const controller = new RadarController(api, (_title, body) => { sent.push(body) })
  t.after(() => controller.dispose())

  await controller.poll()
  assert.deepEqual(sent, [], 'initial poll seeds existing alerts without spamming')

  current = {
    ...current,
    alertsRevision: 2,
    alerts: [{ id: 'new-1', ruleId: 'r', instrumentId: 'gold:XAU', text: '突破 3700', at: '2026-12-04T01:05:00Z' }, ...current.alerts],
  }
  await controller.poll()
  assert.deepEqual(sent, ['突破 3700'])

  await controller.toggleHidden()
  current = {
    ...current,
    config: { ...current.config, hidden: true, revision: current.config.revision + 1 },
    alertsRevision: 3,
    alerts: [{ id: 'new-2', ruleId: 'r', instrumentId: 'gold:XAU', text: '隐藏期间新提醒', at: '2026-12-04T01:06:00Z' }, ...current.alerts],
  }
  await controller.poll()
  assert.deepEqual(sent, ['突破 3700'], 'hidden mode keeps desktop notifications muted')
})

test('refresh settling before an overlapping save keeps busy true until save completes', async t => {
  const { api, read } = apiFixture()
  let releaseRefresh!: (v: RadarSnapshot) => void
  let releaseSave!: (v: RadarSnapshot) => void
  const origSave = api.save
  api.refresh = () => new Promise(resolve => { releaseRefresh = resolve })
  api.save = async config => {
    const updated = await origSave(config)
    return new Promise(resolve => { releaseSave = () => resolve(updated) })
  }
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()

  const pendingRefresh = controller.refresh()
  const pendingSave = controller.save(c => { c.minimalBar = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(controller.getSnapshot().busy, true)

  releaseRefresh(read())
  await pendingRefresh
  assert.equal(controller.getSnapshot().busy, true, 'busy remains true while save is still pending')

  releaseSave(read())
  await pendingSave
  assert.equal(controller.getSnapshot().busy, false)
})

test('clearReadAlerts updates controller state and prevents stale polls from restoring cleared alerts', async t => {
  const { api, read } = apiFixture()
  const readEvent = { id: 'r-1', ruleId: 'r', instrumentId: 'gold:XAU', text: '已读', at: '2026-11-16T00:00:00Z', read: true }
  const unreadEvent = { id: 'u-1', ruleId: 'r', instrumentId: 'gold:XAU', text: '未读', at: '2026-11-16T00:01:00Z' }
  const old = { ...read(), alerts: [unreadEvent, readEvent], alertsRevision: 2 }
  api.snapshot = async () => structuredClone(old)
  const controller = new RadarController(api)
  t.after(() => controller.dispose())
  await controller.poll()
  let release: (value: RadarSnapshot) => void = () => {}
  api.snapshot = () => new Promise(resolve => { release = resolve })
  const pending = controller.poll()
  api.clearReadAlerts = async () => ({ ...old, alerts: [unreadEvent], alertsRevision: 3 })
  await controller.clearReadAlerts()
  release(old); await pending
  assert.deepEqual(controller.getSnapshot().snapshot.alerts.map(a => a.id), ['u-1'])
})
