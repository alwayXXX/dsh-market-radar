import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { profileDataDirectory } from '../src/index.ts'
import { defaultConfig, instrumentFor, migrateConfig, validateConfig } from '../src/config.ts'
import { CALENDAR_COVERAGE } from '../src/holidays.ts'
import { sortWatchlist } from '../src/ui/shared.tsx'
import { closedReason, sourceTime, quoteStatus, scheduledClosed, usSession } from '../src/market-time.ts'
import { parseTencent, parseSina, parseSinaFxRate, parseGoldSeries, parseTencentSeries, PublicMarketProvider, sanitizePoints } from '../src/providers.ts'
import { AlertEngine } from '../src/alerts.ts'
import { RadarEngine } from '../src/engine.ts'
import { briefingPromptText, computeGoldSpread, computeHoldingMetrics, computePortfolioSummary, formatPrice, formatQuoteTime, quoteStatusText, quoteTooltip, snapshotText } from '../src/snapshot.ts'
import type { AlertRule, Instrument, Quote, RadarConfig } from '../src/types.ts'
import type { ConfigStore } from '../src/storage.ts'

const cn = instrumentFor('cn', 'sh600519')
const us = instrumentFor('us', 'AAPL')
const gold = instrumentFor('gold', 'XAU')
const now = Date.parse('2026-11-16T02:00:00Z')
function quote(price: number, at = now, instrument = cn): Quote {
  return { instrument, price, previousClose: 100, change: price - 100, changePercent: price - 100, source: 'test', asOf: new Date(at).toISOString(), receivedAt: new Date(at).toISOString(), status: 'live' }
}
function tencentRow(code: string, name: string, price: string, stamp: string) {
  const f = Array(40).fill(''); f[0] = '1'; f[1] = name; f[3] = price; f[4] = '100'; f[30] = stamp; f[32] = '3'
  return `v_${code}="${f.join('~')}";`
}
test('validates round-trip configuration and explicit market identities', () => {
  const c = defaultConfig(); assert.deepEqual(validateConfig(JSON.parse(JSON.stringify(c))), c)
  assert.throws(() => instrumentFor('cn', '000001'), /前缀/)
  assert.throws(() => instrumentFor('us', 'AAPL,http://bad'), /有效/)
  assert.throws(() => instrumentFor('gold', 'AUUSD'), /XAU/)
  assert.throws(() => validateConfig({ ...c, instruments: [c.instruments[0], c.instruments[0]] }), /重复/)
  assert.throws(() => validateConfig({ ...c, pinned: ['cn:missing'] }), /已有/)
  assert.throws(() => validateConfig({ ...c, alerts: [{ id: 'bad', instrumentId: c.instruments[0].id, kind: 'above', value: -1, enabled: true, cooldownMinutes: 15 }] }), /提醒规则/)
  assert.throws(() => validateConfig({ ...c, version: 3 }), /版本/)
})
test('parses multiple adjacent Tencent rows, rejecting malformed or zero prices', () => {
  const body = tencentRow('sh600519', '贵州茅台', '103', '20261116100000') + tencentRow('usAAPL', '苹果', '105', '2026-11-16 10:00:00')
  const rows = parseTencent(body, [cn, us], now)
  assert.equal(rows.length, 2); assert.equal(rows[0].price, 103); assert.equal(rows[0].changePercent, 3)
  assert.equal(rows[1].asOf, '2026-11-16T15:00:00.000Z')
  assert.equal(parseTencent(tencentRow('sh600519', '坏价格', '0', 'bad'), [cn], now).length, 0)
  assert.equal(parseTencent('v_sh600519="1~truncated";', [cn], now).length, 0)
})
test('gold keeps source units and uses previous close rather than opening price', () => {
  const rows = parseSina('var hq_str_hf_XAU="101,0,101,102,105,99,10:00:00,100,98,0,0,0,2026-11-16,伦敦金";var hq_str_gds_AU9999="501,0,500,501,505,499,10:00:00,500,490,0,0,0,2026-11-16,沪金99";', [gold, instrumentFor('gold', 'AU9999')], now)
  assert.equal(rows.length, 2); assert.equal(rows[0].previousClose, 100); assert.equal(rows[0].changePercent, 1)
  assert.equal(rows[0].instrument.unit, '盎司'); assert.equal(rows[1].instrument.unit, '克')
  assert.equal(rows[1].previousClose, 500)
  const [missing] = parseSina('var hq_str_hf_XAU="101,0,101,102,105,99,10:00:00,,98,0,0,0,2026-11-16,伦敦金";', [gold], now)
  assert.equal(missing.previousClose, null); assert.equal(missing.changePercent, null)
})
test('indices use points and provider-identified ETFs retain fund units', () => {
  assert.equal(instrumentFor('cn', 'sh000300').unit, '点')
  assert.equal(instrumentFor('cn', 'sz399001').unit, '点')
  assert.equal(instrumentFor('cn', 'sz000001').unit, '股')
  assert.equal(instrumentFor('us', '.INX').unit, '点')
  const body = tencentRow('usVOO', 'ETF', '103', '2026-11-16 10:00:00').replace(/~";/, '~GP-ETF";')
  const [q] = parseTencent(body, [instrumentFor('us', 'VOO')], now)
  assert.equal(q.instrument.unit, '份')
  const fields = Array(88).fill(''); fields[1] = '沪深300ETF华泰柏瑞'; fields[3] = '4.083'; fields[4] = '4.114'; fields[30] = '20261116100000'; fields[61] = 'ETF'
  const [cnEtf] = parseTencent(`v_sh510300="${fields.join('~')}";`, [instrumentFor('cn', 'sh510300')], now)
  assert.equal(cnEtf.instrument.unit, '份')
  assert.equal(formatPrice(cnEtf.price), '4.083')
  assert.equal(formatPrice(693.38), '693.38')
  const config = defaultConfig()
  assert.equal(validateConfig(config).instruments.find(i => i.symbol === 'VOO')?.unit, '份')
})
test('source times follow New York daylight saving time and validate dates', () => {
  assert.equal(sourceTime('20260701100000', 'America/New_York'), '2026-07-01T14:00:00.000Z')
  assert.equal(sourceTime('20261116100000', 'America/New_York'), '2026-11-16T15:00:00.000Z')
  assert.equal(sourceTime('20260230100000', 'Asia/Shanghai'), null)
  assert.equal(sourceTime('20261116250000', 'Asia/Shanghai'), null)
  assert.equal(quoteStatus(cn, new Date(now - 180_000).toISOString(), now), 'delayed')
  assert.equal(quoteStatus(cn, null, now), 'unknown')
  assert.equal(quoteStatus(cn, new Date(now + 300_000).toISOString(), now), 'unknown')
})
test('recurring trading hours handle A-share lunch, US DST, and gold cross-midnight', () => {
  assert.equal(scheduledClosed(cn, Date.parse('2026-11-16T04:00:00Z')), true)
  assert.equal(scheduledClosed(us, Date.parse('2026-07-01T13:45:00Z')), false)
  assert.equal(scheduledClosed(us, Date.parse('2026-11-16T13:45:00Z')), true)
  const au = instrumentFor('gold', 'AU9999')
  assert.equal(scheduledClosed(au, Date.parse('2026-11-13T17:00:00Z')), false)
  assert.equal(scheduledClosed(au, Date.parse('2026-11-15T17:00:00Z')), true)
  // XAU follows New York DST and has a daily 17:00-18:00 ET maintenance break.
  assert.equal(scheduledClosed(gold, Date.parse('2026-07-05T22:30:00Z')), false, 'XAU opens Sun 18:30 EDT (Mon 06:30 CST)')
  assert.equal(scheduledClosed(gold, Date.parse('2026-07-06T21:30:00Z')), true, 'XAU closes during daily 17:00-18:00 EDT break')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-15T22:30:00Z')), true, 'XAU is closed at Sun 17:30 EST in winter')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-15T23:30:00Z')), false, 'XAU opens at Sun 18:30 EST in winter')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-15T22:59:00Z')), true, 'XAU is still closed at Sun 17:59 EST')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-15T23:00:00Z')), false, 'XAU opens at Sun 18:00 EST')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-16T22:00:00Z')), true, 'XAU enters daily break at Mon 17:00 EST')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-16T22:59:00Z')), true, 'XAU stays closed at Mon 17:59 EST')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-16T23:00:00Z')), false, 'XAU reopens at Mon 18:00 EST')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-20T21:59:00Z')), false, 'XAU remains open at Fri 16:59 EST')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-20T22:00:00Z')), true, 'XAU closes from Fri 17:00 EST')
  assert.equal(scheduledClosed(gold, Date.parse('2026-11-20T22:30:00Z')), true, 'XAU closes from Fri 17:00 EST')
})
test('minute parsers handle JSONP as data, deduplicate and preserve missing intervals', () => {
  const body = '/*<script>ignored</script>*/var _data=({"minLine_1d":[["10:00","101","0","0","0","2026-11-16 10:00:00"],["10:09","102","0","0","0","2026-11-16 10:09:00"]]});'
  const points = parseGoldSeries(body)
  assert.equal(points.length, 2); assert.equal(points[1].breakBefore, true)
  assert.equal(parseGoldSeries('globalThis.compromised=true;').length, 0)
  const minute = parseTencentSeries({ code: 0, data: { sh600519: { data: { date: '20261116', data: ['1000 101 0', '1001 102 0', 'bad'] } } } }, cn)
  assert.equal(minute.length, 2)
  assert.equal(sanitizePoints([...minute, minute[0], { time: NaN, price: 2 }]).length, 2)
})
const rule: AlertRule = { id: 'r1', instrumentId: cn.id, kind: 'above', value: 110, enabled: true, cooldownMinutes: 15 }
test('configuration retains legacy absolute and directional percentage alerts', () => {
  const config = defaultConfig()
  config.alerts = (['move', 'move_up', 'move_down'] as const).map((kind, index) => ({
    id: `move-${index}`, instrumentId: cn.id, kind, value: 3, enabled: true, cooldownMinutes: 15,
  }))
  config.instruments.push(cn)
  assert.deepEqual(validateConfig(JSON.parse(JSON.stringify(config))).alerts, config.alerts)
  assert.throws(() => validateConfig({ ...config, alerts: [{ ...config.alerts[1], value: -3 }] }), /提醒规则/)
})
test('directional percentage alerts fire only when their own signed threshold is crossed', () => {
  const up: AlertRule = { ...rule, id: 'up', kind: 'move_up', value: 3, cooldownMinutes: 1 }
  const down: AlertRule = { ...rule, id: 'down', kind: 'move_down', value: 3, cooldownMinutes: 1 }
  const engine = new AlertEngine()
  const run = (price: number, seconds: number, hidden = false) => {
    const time = now + seconds * 1000
    return engine.evaluate([up, down], { [cn.id]: quote(price, time) }, time, hidden)
  }
  assert.equal(run(104, 0).length, 0, 'first quote establishes a baseline')
  assert.equal(run(100, 15).length, 0)
  const downEvent = run(97, 30)
  assert.deepEqual(downEvent.map(e => e.ruleId), ['down'])
  assert.match(downEvent[0].text, /跌幅达到 -3%/)
  assert.equal(run(96, 45).length, 0, 'a sustained condition must not repeat')
  assert.equal(run(100, 60).length, 0)
  const upEvent = run(103, 75)
  assert.deepEqual(upEvent.map(e => e.ruleId), ['up'])
  assert.match(upEvent[0].text, /涨幅达到 \+3%/)
  assert.equal(run(100, 90).length, 0)
  assert.equal(run(103, 105).length, 0, 'cooldown applies independently to each rule')
})
test('legacy absolute percentage alerts still work in both directions', () => {
  const legacy: AlertRule = { ...rule, kind: 'move', value: 3, cooldownMinutes: 1 }
  const engine = new AlertEngine()
  const run = (price: number, seconds: number) => {
    const time = now + seconds * 1000
    return engine.evaluate([legacy], { [cn.id]: quote(price, time) }, time, false)
  }
  assert.equal(run(100, 0).length, 0)
  assert.equal(run(103, 15).length, 1)
  assert.equal(run(100, 30).length, 0)
  assert.equal(run(97, 90).length, 1)
})
test('directional alerts stay muted while hidden and rebaseline after missing data', () => {
  const up: AlertRule = { ...rule, kind: 'move_up', value: 3, cooldownMinutes: 1 }
  const engine = new AlertEngine()
  const run = (q: Quote, seconds: number, hidden = false) => engine.evaluate([up], { [cn.id]: q }, now + seconds * 1000, hidden)
  assert.equal(run(quote(100, now), 0).length, 0)
  assert.equal(run(quote(103, now + 15_000), 15, true).length, 0)
  assert.equal(run(quote(104, now + 30_000), 30).length, 0, 'hidden crossing is not replayed')
  assert.equal(run({ ...quote(100, now + 45_000), changePercent: null }, 45).length, 0)
  assert.equal(run(quote(104, now + 60_000), 60).length, 0, 'missing value forces a new baseline')
  assert.equal(run(quote(100, now + 75_000), 75).length, 0)
  assert.equal(run(quote(103, now + 90_000), 90).length, 1)
})
test('alerts require a fresh crossing, respect cooldown and do not repeat a satisfied condition', () => {
  const e = new AlertEngine()
  const run = (price: number, t: number, hidden = false) => e.evaluate([rule], { [cn.id]: quote(price, t) }, t, hidden)
  assert.equal(run(120, now).length, 0)
  assert.equal(run(121, now + 15_000).length, 0)
  assert.equal(run(100, now + 30_000).length, 0)
  assert.equal(run(115, now + 45_000).length, 1)
  assert.equal(run(100, now + 60_000).length, 0)
  assert.equal(run(115, now + 75_000).length, 0)
  assert.equal(run(120, now + 16 * 60_000).length, 0)
})
test('a changed price with the same source timestamp can cross once without replaying hidden events', () => {
  const e = new AlertEngine()
  const run = (price: number, seconds: number, hidden = false) => e.evaluate([rule], { [cn.id]: quote(price, now) }, now + seconds * 1000, hidden)
  assert.equal(run(100, 0).length, 0)
  assert.equal(run(115, 15).length, 1, 'crossing on a minute-precision timestamp is detected')
  assert.equal(run(115, 30).length, 0, 'repeated identical quote is ignored')
  assert.equal(run(100, 45).length, 0)
  assert.equal(run(115, 60).length, 0, 'cooldown still applies')
  const hidden = new AlertEngine()
  assert.equal(hidden.evaluate([rule], { [cn.id]: quote(100, now) }, now, false).length, 0)
  assert.equal(hidden.evaluate([rule], { [cn.id]: quote(115, now) }, now + 15_000, true).length, 0)
  assert.equal(hidden.evaluate([rule], { [cn.id]: quote(116, now) }, now + 30_000, false).length, 0)
})
test('hidden crossings stay muted after restore, stale and reconnect quotes only establish baseline', () => {
  const e = new AlertEngine()
  e.evaluate([rule], { [cn.id]: quote(100) }, now, false)
  assert.equal(e.evaluate([rule], { [cn.id]: quote(115, now + 15_000) }, now + 15_000, true).length, 0)
  assert.equal(e.evaluate([rule], { [cn.id]: quote(116, now + 30_000) }, now + 30_000, false).length, 0)
  assert.equal(e.evaluate([rule], { [cn.id]: { ...quote(100, now + 45_000), status: 'error' } }, now + 45_000, false).length, 0)
  assert.equal(e.evaluate([rule], { [cn.id]: quote(120, now + 60_000) }, now + 60_000, false).length, 0)
  e.reset()
  assert.equal(e.evaluate([rule], { [cn.id]: quote(130, now + 90_000) }, now + 90_000, false).length, 0)
})
test('snapshot carries source and timestamp and does not turn unavailable changes into zero', () => {
  const text = snapshotText([{ ...quote(101), changePercent: null, status: 'delayed' }])
  assert.match(text, /来源：test/); assert.match(text, /源站时间/); assert.match(text, /涨跌幅：未知/); assert.match(text, /报价已延迟/)
})
test('a multi-instrument snapshot preserves the order, units, source and status of each quote', () => {
  const text = snapshotText([
    { ...quote(101, now, gold), source: '新浪财经', status: 'live' },
    { ...quote(99, now, us), source: '腾讯财经', status: 'delayed' },
  ])
  assert.ok(text.indexOf(gold.symbol) < text.indexOf(us.symbol))
  assert.match(text, /101 USD\/盎司/)
  assert.match(text, /99 USD\/股/)
  assert.match(text, /来源：新浪财经/)
  assert.match(text, /来源：腾讯财经/)
  assert.match(text, /报价已延迟/)
})
test('ticker tooltip identifies the source, market timezone and missing data', () => {
  const value = quoteTooltip('茅台', { ...quote(101), source: '腾讯财经', status: 'delayed' })
  assert.match(value, /报价已延迟/); assert.match(value, /来源：腾讯财经/); assert.match(value, /2026\/11\/16 10:00:00（北京时间）/)
  assert.match(quoteTooltip('苹果', { ...quote(101, now, us), asOf: null }), /源站时间：未知/)
  assert.match(quoteTooltip('茅台', undefined, 'offline'), /连接失败/)
})
function memoryStore(initial = defaultConfig()): ConfigStore {
  let config = structuredClone(initial)
  return { load: async () => ({ config: structuredClone(config) }), save: async next => { config = structuredClone(next) } }
}
test('six-digit A-share lookup retains distinct valid exchange identities', async () => {
  let requested: string[] = []
  const e = new RadarEngine(memoryStore(), { quotes: async list => {
    requested = list.map(i => i.symbol)
    return list.filter(i => i.symbol !== 'bj000001').map(i => ({ ...quote(101, now, i), instrument: { ...i, name: i.symbol === 'sh000001' ? '上证指数' : '平安银行' } }))
  }, series: async () => [] }, () => now)
  try {
    const candidates = await e.candidates('000001')
    assert.deepEqual(requested, ['sh000001', 'sz000001', 'bj000001'])
    assert.deepEqual(candidates.map(i => [i.symbol, i.name]), [['sh000001', '上证指数'], ['sz000001', '平安银行']])
    await assert.rejects(() => e.candidates('sh000001'), /六位/)
  } finally { e.dispose() }
})
test('acknowledging selected alerts preserves other events and configured rules', async () => {
  const config = defaultConfig(), instrument = config.instruments.find(i => i.id === 'cn:sh000001')!
  config.alerts = [{ ...rule, instrumentId: instrument.id, cooldownMinutes: 1 }]
  let time = now, price = 100
  const e = new RadarEngine(memoryStore(config), { quotes: async list => list.map(i => quote(price, time, i)), series: async () => [] }, () => time)
  try {
    await e.refresh(true); time += 15_000; price = 115
    const first = await e.refresh(true)
    assert.equal(first.alerts.length, 1)
    time += 15_000; price = 100; await e.refresh(true)
    time += 60_000; price = 115; const second = await e.refresh(true)
    assert.equal(second.alerts.length, 2)
    const acknowledged = await e.acknowledgeAlerts([first.alerts[0].id])
    assert.equal(acknowledged.alerts.find(a => a.id === first.alerts[0].id)?.read, true)
    assert.notEqual(acknowledged.alerts[0].id, first.alerts[0].id)
    assert.notEqual(acknowledged.alerts[0].read, true)
    assert.equal(acknowledged.config.alerts.length, 1)
    assert.ok((acknowledged.alertsRevision ?? 0) > (second.alertsRevision ?? 0))
  } finally { e.dispose() }
})
test('engine isolates failed markets, preserves last quote and rejects stale writes', async () => {
  let fail = false
  const e = new RadarEngine(memoryStore(), {
    quotes: async list => { if (fail && list[0]?.market === 'gold') throw new Error('gold offline'); return list.map(i => quote(101, now, i)) },
    series: async () => [],
  }, () => now)
  await e.refresh(true)
  fail = true
  const state = await e.refresh(true)
  assert.equal(state.quotes['gold:XAU'].price, 101); assert.equal(state.quotes['gold:XAU'].status, 'error')
  assert.notEqual(state.quotes['cn:sh000001'].status, 'error')
  fail = false
  const recovered = await e.refresh(true)
  assert.notEqual(recovered.quotes['gold:XAU'].status, 'error')
  assert.equal(recovered.errors?.['gold:XAU'], undefined)
  const next = structuredClone(state.config); next.colorMode = 'green-up'
  await e.save(next)
  await assert.rejects(e.save(next), /其他窗口/)
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(state)))
  e.dispose()
})
test('deleting a symbol while a request is in flight does not resurrect it', async () => {
  let release: () => void = () => {}
  const waiting = new Promise<void>(resolve => { release = resolve })
  const e = new RadarEngine(memoryStore(), { quotes: async list => { await waiting; return list.map(i => quote(101, now, i)) }, series: async () => [] }, () => now)
  const flight = e.refresh(true)
  const config = (await e.snapshot()).config
  config.instruments = []; config.pinned = []
  await e.save(config); release()
  const state = await flight
  assert.deepEqual(state.quotes, {})
  e.dispose()
})
test('concurrent clients share one quote request per market, disposal cancels and prevents rescheduling', async () => {
  let calls = 0
  let aborted = false
  let release: () => void = () => {}
  const waiting = new Promise<void>(resolve => { release = resolve })
  const e = new RadarEngine(memoryStore(), { quotes: async (list, signal) => { calls++; signal.addEventListener('abort', () => { aborted = true }, { once: true }); await waiting; return list.map(i => quote(101, now, i)) }, series: async () => [] }, () => now)
  const a = e.refresh(), b = e.refresh()
  await new Promise(r => setImmediate(r))
  assert.equal(calls, 3)
  e.dispose(); release(); await Promise.all([a, b])
  assert.equal(aborted, true)
  await e.refresh(true); assert.equal(calls, 3)
})
test('invalid rule import cannot write a dangling alert or change gold currency', () => {
  const c = defaultConfig()
  assert.throws(() => validateConfig({ ...c, alerts: [{ ...rule, instrumentId: 'missing' }] }), /提醒规则/)
  c.instruments[0].currency = 'CNY'
  const result = validateConfig(c)
  assert.equal(result.instruments[0].currency, 'USD')
})

test('forced refresh after saving a new symbol is not swallowed by an in-flight background poll', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  const e = new RadarEngine(memoryStore(), {
    quotes: async list => {
      if (++calls <= 3) await gate
      return list.map(i => quote(101, now, i))
    },
    series: async () => [],
  }, () => now)
  try {
    const background = e.refresh()
    await new Promise(resolve => setImmediate(resolve))
    const cfg = (await e.snapshot()).config
    cfg.instruments.push(cn)
    await e.save(cfg)
    const forced = e.refresh(true)
    release()
    await background
    const latest = await forced
    assert.ok(latest.quotes[cn.id], 'forced refresh fetches newly added instrument')
  } finally { e.dispose() }
})

test('PublicMarketProvider.quotes uses the injected clock for receivedAt and status', async () => {
  const customNow = Date.parse('2026-11-16T02:00:30Z')
  const provider = new PublicMarketProvider(async () => new Response(tencentRow('sh600519', '贵州茅台', '103', '20261116100000')), () => customNow)
  const [q] = await provider.quotes([cn], AbortSignal.timeout(5000))
  assert.equal(q.receivedAt, new Date(customNow).toISOString())
  assert.equal(q.status, 'live')

  const goldNow = Date.parse('2026-11-16T02:00:45Z')
  const goldProvider = new PublicMarketProvider(async () => new Response('var hq_str_hf_XAU="2600,0,2600,2601,2610,2590,10:00:00,2595,2590,0,0,0,2026-11-16,伦敦金";'), () => goldNow)
  const [gq] = await goldProvider.quotes([gold], AbortSignal.timeout(5000))
  assert.equal(gq.receivedAt, new Date(goldNow).toISOString())
  assert.equal(gq.status, 'live')
})

test('formatQuoteTime formats market local timezone labels and handles missing/invalid timestamps', () => {
  assert.equal(formatQuoteTime(us, '2026-11-16T15:00:00.000Z'), '2026/11/16 10:00:00（纽约时间）')
  assert.equal(formatQuoteTime(cn, '2026-11-16T02:00:00.000Z'), '2026/11/16 10:00:00（北京时间）')
  assert.equal(formatQuoteTime(gold, '2026-11-16T02:00:00.000Z'), '2026/11/16 10:00:00（北京时间）')
  assert.equal(formatQuoteTime(us, null), null)
  assert.equal(formatQuoteTime(us, 'not-a-date'), null)
})

test('HK stocks, indices, and FX normalize cleanly, parse slash timestamps, and obey market hours', () => {
  const tencentHk = instrumentFor('hk', '700')
  assert.equal(tencentHk.id, 'hk:hk00700')
  assert.equal(tencentHk.currency, 'HKD')
  assert.equal(tencentHk.unit, '股')

  const hsi = instrumentFor('hk', 'HSI')
  assert.equal(hsi.id, 'hk:hkHSI')
  assert.equal(hsi.unit, '点')
  assert.equal(hsi.name, '恒生指数')

  const cnh = instrumentFor('fx', 'USD/CNH')
  assert.equal(cnh.id, 'fx:USDCNH')
  assert.equal(cnh.currency, 'CNY')
  assert.equal(cnh.unit, '美元')

  assert.equal(sourceTime('2026/12/04 16:08:18', 'Asia/Shanghai'), '2026-12-04T08:08:18.000Z')
  assert.equal(scheduledClosed(tencentHk, Date.parse('2026-12-04T04:10:00Z')), true, 'HK lunch break 12:10 HKT closed')
  assert.equal(scheduledClosed(tencentHk, Date.parse('2026-12-04T07:30:00Z')), false, 'HK afternoon 15:30 HKT open')
  assert.equal(scheduledClosed(tencentHk, Date.parse('2026-12-04T08:05:00Z')), true, 'HK 16:05 HKT closed')
  assert.equal(scheduledClosed(cnh, Date.parse('2026-12-04T15:00:00Z')), false, 'FX open weekdays 24h')
  assert.equal(scheduledClosed(cnh, Date.parse('2026-12-05T15:00:00Z')), true, 'FX closed on Saturday')
})

test('Sina gold quotes piggyback USD/CNH for goldSpread and engine computes spread accurately', async () => {
  const nowStamp = Date.parse('2026-12-04T06:00:30Z')
  const body = [
    'var hq_str_hf_XAU="3650,0,3650,3651,3660,3640,14:00:00,3620,3610,0,0,0,2026-12-04,伦敦金";',
    'var hq_str_gds_AU9999="850,0,849,850,855,845,14:00:00,845,840,0,0,0,2026-12-04,沪金99";',
    'var hq_str_fx_susdcnh="14:00:00,7.2000,7.2010,7.2000,0,7.1900,7.2100,7.1800,7.2000,离岸人民币,0.14,0.01,0,,7.3,7.1,,2026-12-04";',
  ].join('')
  const requestedUrls: string[] = []
  const provider = new PublicMarketProvider(async input => {
    requestedUrls.push(String(input))
    return new Response(body)
  }, () => nowStamp)
  const cfg = defaultConfig()
  const e = new RadarEngine({ async load() { return { config: cfg } }, async save() {} }, provider, () => nowStamp)
  try {
    await e.refresh(true)
    assert.ok(requestedUrls.some(u => u.includes('fx_susdcnh')), 'gold quote request piggybacks fx_susdcnh')
    const snap = await e.snapshot()
    assert.ok(snap.goldSpread)
    const expectedConverted = (3650 * 7.2) / 31.1034768
    assert.ok(Math.abs(snap.goldSpread!.xauCnyPerGram - expectedConverted) < 1e-6)
    assert.ok(Math.abs(snap.goldSpread!.spreadPerGram - (850 - expectedConverted)) < 1e-6)
    assert.ok(computeGoldSpread(snap.quotes['gold:XAU'], snap.quotes['gold:AU9999'], 7.2))
  } finally { e.dispose() }
})

test('US extended market session labels distinguish pre-market, regular, and after-hours', () => {
  assert.equal(usSession(Date.parse('2026-12-04T12:00:00Z')), 'pre')
  assert.equal(usSession(Date.parse('2026-12-04T15:00:00Z')), 'regular')
  assert.equal(usSession(Date.parse('2026-12-04T22:00:00Z')), 'after')
  assert.equal(usSession(Date.parse('2026-12-05T15:00:00Z')), 'closed')

  const preQuote = { ...quote(200, Date.parse('2026-12-04T12:00:00Z'), us), status: 'closed' as const, session: 'pre' as const }
  assert.equal(quoteStatusText(preQuote), '盘前时段（昨收价）')
  const afterQuote = { ...preQuote, session: 'after' as const }
  assert.equal(quoteStatusText(afterQuote), '盘后时段（收盘价）')
})

test('holdings validation, metrics, immediate save sync, and hideHoldings redaction work cleanly', async () => {
  const cfg = defaultConfig()
  cfg.instruments[0] = { ...cfg.instruments[0], costPrice: 3456, shares: 2 }
  cfg.minimalBar = true
  cfg.hideHoldings = false
  cfg.desktopNotify = true
  const parsed = validateConfig(JSON.parse(JSON.stringify(cfg)))
  assert.equal(parsed.instruments[0].costPrice, 3456)
  assert.equal(parsed.instruments[0].shares, 2)
  assert.equal(parsed.minimalBar, true)
  assert.equal(parsed.hideHoldings, false)
  assert.equal(parsed.desktopNotify, true)
  assert.throws(() => validateConfig({ ...cfg, instruments: [{ ...cfg.instruments[0], costPrice: -1 }] }), /持仓/)

  const q = quote(3600, now, parsed.instruments[0])
  const metrics = computeHoldingMetrics(parsed.instruments[0], q)
  assert.ok(metrics)
  assert.equal(metrics!.totalPnl, 288)
  assert.equal(metrics!.marketValue, 7200)

  assert.match(snapshotText([q], { hideHoldings: false }), /持仓参考：成本 3456/)
  assert.doesNotMatch(snapshotText([q], { hideHoldings: true }), /持仓参考|3456/)

  const e = new RadarEngine({ async load() { return { config: defaultConfig() } }, async save() {} }, {
    quotes: async items => items.map(item => quote(item.id === 'gold:XAU' ? 3600 : 100, now, item)),
    series: async () => [],
  }, () => now)
  try {
    await e.refresh(true)
    const nextCfg = (await e.snapshot()).config
    nextCfg.instruments[0].costPrice = 3400
    const saved = await e.save(nextCfg)
    assert.equal(saved.quotes['gold:XAU'].instrument.costPrice, 3400)
  } finally { e.dispose() }
})

test('DXY and US10Y presets, aliases, market hours, and display timezone behave correctly', () => {
  const dxy = instrumentFor('fx', 'DX-Y.NYB')
  assert.equal(dxy.id, 'fx:DXY')
  assert.equal(dxy.unit, '点')
  assert.equal(dxy.currency, 'USD')

  const tnx = instrumentFor('fx', '^TNX')
  assert.equal(tnx.id, 'fx:US10Y')
  assert.equal(tnx.unit, '%')
  assert.equal(tnx.currency, 'USD')
  assert.equal(instrumentFor('fx', 'tnx').id, 'fx:US10Y')

  // US10Y Chicago regular hours: 07:20-14:00 CT (CST in Dec = UTC-6 => 13:20-20:00Z)
  assert.equal(scheduledClosed(tnx, Date.parse('2026-12-04T13:15:00Z')), true, 'US10Y before 07:20 CT closed')
  assert.equal(scheduledClosed(tnx, Date.parse('2026-12-04T15:00:00Z')), false, 'US10Y 09:00 CT open')
  assert.equal(scheduledClosed(tnx, Date.parse('2026-12-04T20:05:00Z')), true, 'US10Y after 14:00 CT closed')
  assert.equal(scheduledClosed(dxy, Date.parse('2026-12-04T20:05:00Z')), false, 'DXY open weekday 24h')

  assert.match(formatQuoteTime(dxy, '2026-12-04T15:00:00.000Z') ?? '', /纽约时间/)
  assert.match(formatQuoteTime(tnx, '2026-12-04T15:00:00.000Z') ?? '', /纽约时间/)
  assert.match(formatQuoteTime(instrumentFor('fx', 'USDCNH'), '2026-12-04T15:00:00.000Z') ?? '', /北京时间/)
})

test('sparklines use only in-memory samples (>=4 points) with 0 extra network requests and engine serves built-in benchmarks', async t => {
  let clock = Date.parse('2026-12-04T06:00:00Z')
  let quoteCalls = 0
  let historyRequests = 0
  const cfg = defaultConfig()
  cfg.showSparklines = true
  const parsed = validateConfig(JSON.parse(JSON.stringify(cfg)))
  assert.equal(parsed.showSparklines, true)

  const engine = new RadarEngine(
    { async load() { return { config: cfg } }, async save() {} },
    {
      quotes: async items => {
        quoteCalls++
        return items.map((item, idx) => ({ ...quote(100 + quoteCalls + idx, clock, item), status: 'live' as const }))
      },
      series: async () => [],
      history: async item => {
        historyRequests++
        return { points: [{ time: clock - 86_400_000, price: 3200 }, { time: clock, price: 3250 }], source: 'test', granularity: 'daily' }
      },
    },
    () => clock,
  )
  t.after(() => engine.dispose())

  for (let step = 0; step < 3; step++) {
    await engine.refresh(true)
    clock += 60_000
  }
  const tooShort = await engine.snapshot()
  assert.equal(tooShort.sparklines, undefined, 'fewer than 4 points omits sparkline')

  await engine.refresh(true)
  const callsAfterPoll = quoteCalls
  const withSparks = await engine.snapshot()
  assert.equal(quoteCalls, callsAfterPoll, 'snapshot computing sparklines adds zero network requests')
  assert.ok((withSparks.sparklines?.['gold:XAU']?.length ?? 0) >= 4)

  const benchSeries = await engine.series('fx:DXY', '1m')
  assert.equal(historyRequests, 1)
  assert.equal(benchSeries.instrumentId, 'fx:DXY')
  assert.deepEqual(benchSeries.points.map(p => p.price), [3200, 3250])
})

test('HKDCNY piggyback and computePortfolioSummary convert CN/HK/US holdings across CNY and USD bases', async () => {
  const sinaBody = [
    'var hq_str_hf_XAU="3650,0,3650,3651,3660,3640,14:00:00,3620,3610,0,0,0,2026-12-04,伦敦金";',
    'var hq_str_fx_susdcnh="14:00:00,7.2000,7.2010,7.2000,0,7.1900,7.2100,7.1800,7.2000,离岸人民币,0.14,0.01,0,,7.3,7.1,,2026-12-04";',
    'var hq_str_fx_shkdcny="14:00:00,0.9000,0.9000,0.9000,0,0.9000,0.9000,0.9000,0.9000,港元兑人民币,0,0,0,,,, ,2026-12-04";',
  ].join('')
  assert.equal(parseSinaFxRate(sinaBody, 'HKDCNY')?.rate, 0.9)
  const provider = new PublicMarketProvider(async () => new Response(sinaBody))
  await provider.quotes([gold], AbortSignal.timeout(5000))
  assert.equal(provider.getFxRates().usdCnh?.rate, 7.2)
  assert.equal(provider.getFxRates().hkdCny?.rate, 0.9)

  const cnStock = { ...instrumentFor('cn', 'sh600519'), costPrice: 1000, shares: 10 }
  const hkStock = { ...instrumentFor('hk', '00700'), costPrice: 300, shares: 100 }
  const usStock = { ...instrumentFor('us', 'AAPL'), costPrice: 200, shares: 10 }
  const quotes = {
    [cnStock.id]: quote(1100, now, cnStock),
    [hkStock.id]: quote(330, now, hkStock),
    [usStock.id]: quote(250, now, usStock),
  }
  const cnySum = computePortfolioSummary([cnStock, hkStock, usStock], quotes, 'CNY', { usdCnh: 7.2, hkdCny: 0.9 })!
  // MV: 11000 CNY + 330*100*0.9 (29700) + 250*10*7.2 (18000) = 58700
  // Cost: 10000 + 27000 + 14400 = 51400 => PnL 7300
  assert.equal(cnySum.count, 3)
  assert.equal(cnySum.skippedCount, 0)
  assert.ok(Math.abs(cnySum.totalMarketValue - 58700) < 1e-6)
  assert.ok(Math.abs(cnySum.totalPnl - 7300) < 1e-6)
  assert.equal(cnySum.marketWeights[0].market, 'hk')

  const usdSum = computePortfolioSummary([cnStock, hkStock, usStock], quotes, 'USD', { usdCnh: 7.2, hkdCny: 0.9 })!
  assert.ok(Math.abs(usdSum.totalMarketValue - 58700 / 7.2) < 1e-6)

  const partialSum = computePortfolioSummary([cnStock, hkStock], quotes, 'CNY', {})!
  assert.equal(partialSum.count, 1)
  assert.equal(partialSum.skippedCount, 1)
})

test('one-shot alerts persist disabled state on trigger and gold spread thresholds fire cleanly', async t => {
  const xau = instrumentFor('gold', 'XAU'), au = instrumentFor('gold', 'AU9999')
  let clock = Date.parse('2026-12-04T06:00:00Z')
  let xauPrice = 3650
  let auPrice = 840 // converted 3650*7.2/31.1034768 = 844.92 => spread ~ -4.92
  const savedConfigs: RadarConfig[] = []
  let cfg: RadarConfig = {
    version: 2, revision: 0, instruments: [xau, au], groups: [], pinned: [xau.id, au.id], hidden: false, colorMode: 'red-up',
    alerts: [
      { id: 'once-above', instrumentId: xau.id, kind: 'above', value: 3660, enabled: true, cooldownMinutes: 1, once: true },
      { id: 'spread-low', instrumentId: au.id, kind: 'spread_below', value: -5, enabled: true, cooldownMinutes: 1 },
    ],
  }
  const parsed = validateConfig(JSON.parse(JSON.stringify(cfg)))
  assert.equal(parsed.alerts[1].value, -5)
  assert.throws(() => validateConfig({ ...cfg, instruments: [...cfg.instruments, cn], alerts: [{ id: 'bad', instrumentId: cn.id, kind: 'spread_above', value: 5, enabled: true, cooldownMinutes: 1 }] }), /黄金价差/)

  const store: ConfigStore = {
    async load() { return { config: cfg } },
    async save(next) { cfg = structuredClone(next); savedConfigs.push(structuredClone(next)) },
  }
  const engine = new RadarEngine(store, {
    quotes: async items => items.map(item => quote(item.id === xau.id ? xauPrice : auPrice, clock, item)),
    series: async () => [],
    getUsdCnh: () => ({ rate: 7.2, asOf: new Date(clock).toISOString() }),
  }, () => clock)
  t.after(() => engine.dispose())

  // Poll 1: baseline
  await engine.refresh(true)
  assert.equal((await engine.snapshot()).alerts.length, 0)

  // Poll 2: trigger both once-above (xau=3670) and spread-below (au=840 vs xau=3670*7.2/31.1035=849.55 => spread -9.55 <= -5)
  clock += 65_000
  xauPrice = 3670
  const snap2 = await engine.refresh(true)
  assert.equal(snap2.alerts.length, 2)
  assert.match(snap2.alerts.map(a => a.text).join('\n'), /沪金内外盘价差 低于或等于 -5 元\/克/)
  assert.equal(snap2.config.alerts[0].enabled, false, 'once alert immediately disabled')

  // Allow queued store save to finish & verify persistence + no re-trigger
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(savedConfigs.length >= 1)
  assert.equal(savedConfigs.at(-1)!.alerts[0].enabled, false)

  const alerts = new AlertEngine()
  const liveXau = quote(3670, clock, xau)
  const staleAu = { ...quote(840, clock - 200_000, au), status: 'delayed' as const }
  assert.equal(alerts.evaluate([{ id: 's', instrumentId: au.id, kind: 'spread_below', value: -5, enabled: true, cooldownMinutes: 1 }], { [xau.id]: liveXau, [au.id]: staleAu }, clock, false, computeGoldSpread(liveXau, staleAu, 7.2)).length, 0, 'stale gold leg never fires spread alert')
})

test('exchange holiday and half-day calendars label closed reasons accurately and fall back outside covered years', () => {
  const hkStock = instrumentFor('hk', '00700')
  // CN National Day 2026-10-01 10:00 CST (Thu)
  const cnHoliday = Date.parse('2026-10-01T02:00:00Z')
  assert.equal(scheduledClosed(cn, cnHoliday), true)
  assert.equal(closedReason(cn, cnHoliday), 'holiday')
  assert.equal(quoteStatusText({ ...quote(1500, cnHoliday, cn), status: 'closed', closedReason: closedReason(cn, cnHoliday) ?? undefined }), '节假日休市')

  // HK 2026-02-16 LNY Eve half-day: 11:30 HKT open, 12:05 HKT early close
  assert.equal(scheduledClosed(hkStock, Date.parse('2026-02-16T03:30:00Z')), false)
  const hkHalf = Date.parse('2026-02-16T04:05:00Z')
  assert.equal(closedReason(hkStock, hkHalf), 'half-day')
  assert.equal(quoteStatusText({ ...quote(340, hkHalf, hkStock), status: 'closed', closedReason: 'half-day' }), '半日提前休市')

  // US 2026 Thanksgiving & Black Friday 13:00 ET early close
  const usThanks = Date.parse('2026-11-26T15:00:00Z')
  assert.equal(closedReason(us, usThanks), 'holiday')
  assert.equal(closedReason(us, Date.parse('2026-11-27T17:30:00Z')), null)
  const usHalf = Date.parse('2026-11-27T18:15:00Z')
  assert.equal(closedReason(us, usHalf), 'half-day')
  assert.equal(quoteStatusText({ ...quote(200, usHalf, us), status: 'closed', session: 'regular', closedReason: 'half-day' }), '半日提前休市')

  // Unlisted year 2030 falls back smoothly to weekday schedule
  assert.equal(scheduledClosed(cn, Date.parse('2030-06-19T02:00:00Z')), false)
})

test('v2 config validates custom groups, carousel bounds, defaultCompare, and migrates v1 cleanly', () => {
  const base = defaultConfig()
  base.groups = [{ id: 'g-1', name: '核心资产' }]
  base.instruments[0] = { ...base.instruments[0], groupId: 'g-1' }
  base.carousel = true
  base.carouselIntervalSeconds = 30
  base.defaultCompare = { [base.instruments[0].id]: 'fx:DXY' }
  const round = validateConfig(JSON.parse(JSON.stringify(base)))
  assert.equal(round.version, 2)
  assert.equal(round.groups[0].name, '核心资产')
  assert.equal(round.carouselIntervalSeconds, 30)
  assert.equal(round.defaultCompare?.[base.instruments[0].id], 'fx:DXY')

  assert.throws(() => validateConfig({ ...base, carouselIntervalSeconds: 2 }), /轮播间隔/)
  assert.throws(() => validateConfig({ ...base, instruments: [{ ...base.instruments[0], groupId: 'missing' }] }), /所属分组不存在/)

  const migrated = migrateConfig({ version: 1, revision: 2, instruments: [instrumentFor('gold', 'XAU')], pinned: ['gold:XAU'], alerts: [], hidden: false, colorMode: 'red-up' })
  assert.equal(migrated.migratedFrom, 1)
  assert.equal(migrated.config.version, 2)
  assert.deepEqual(migrated.config.groups, [])
})

test('engine preserves groupId across refresh/save, throttles FX fetch without gold/fx, keeps benchmarks, and cleans briefing copy', async t => {
  let clock = Date.parse('2026-12-04T15:00:00Z')
  let fxFetches = 0
  let historyCalls = 0
  const hkHold = { ...instrumentFor('hk', '00700'), costPrice: 300, shares: 100, groupId: 'g-1' }
  const cfg: RadarConfig = {
    version: 2, revision: 0, instruments: [hkHold], groups: [{ id: 'g-1', name: '港股核心' }],
    pinned: [hkHold.id], alerts: [], hidden: false, colorMode: 'red-up', defaultCompare: { [hkHold.id]: 'fx:DXY', 'stale:id': 'fx:DXY' },
  }
  const validated = validateConfig(JSON.parse(JSON.stringify(cfg)))
  assert.equal(validated.defaultCompare?.['stale:id'], undefined, 'prunes stale defaultCompare keys')
  assert.equal(validated.defaultCompare?.[hkHold.id], 'fx:DXY')

  let curCfg = validated
  const engine = new RadarEngine(
    { async load() { return { config: curCfg } }, async save(next) { curCfg = structuredClone(next) } },
    {
      quotes: async items => items.map(item => quote(350, clock, item)),
      series: async () => [],
      history: async () => { historyCalls++; return { points: [{ time: clock - 86_400_000, price: 104 }, { time: clock, price: 105 }], source: 'Yahoo Finance', granularity: 'daily' } },
      fetchFxRates: async () => { fxFetches++ },
      getFxRates: () => ({ usdCnh: { rate: 7.2, asOf: null }, hkdCny: { rate: 0.9, asOf: null } }),
    },
    () => clock,
  )
  t.after(() => engine.dispose())

  const snap1 = await engine.refresh(true)
  assert.equal(snap1.quotes[hkHold.id].instrument.groupId, 'g-1')
  assert.equal(fxFetches, 1)

  clock += 60_000
  await engine.refresh(true)
  assert.equal(fxFetches, 1, 'throttled within 5 minutes')
  clock += 300_000
  await engine.refresh(true)
  assert.equal(fxFetches, 2, 'refreshes after 5 minutes for HKD holdings')

  await engine.series('fx:DXY', '1m')
  assert.equal(historyCalls, 1)
  await engine.save({ ...snap1.config, showSparklines: true })
  await engine.series('fx:DXY', '1m')
  assert.equal(historyCalls, 1, 'benchmark history retained across config save')

  const qRes = await engine.queryInstrument('hk', '00700')
  assert.equal(qRes.quote.instrument.groupId, 'g-1')

  const text = briefingPromptText('premarket', [snap1.quotes[hkHold.id]], { hideHoldings: false, portfolio: computePortfolioSummary(snap1.config.instruments, snap1.quotes, 'CNY', snap1.fxRates) })
  assert.doesNotMatch(text, /说明说明/)
  assert.match(text, /总市值 31,500\.00/)
})

test('validateConfig drops self-compare, engine fetches/retries FX for USD base, and parseTencent marks holiday reason', async t => {
  const base = defaultConfig()
  base.defaultCompare = { [base.instruments[0].id]: base.instruments[0].id, [base.instruments[1].id]: 'fx:DXY' }
  const cleaned = validateConfig(JSON.parse(JSON.stringify(base)))
  assert.equal(cleaned.defaultCompare?.[base.instruments[0].id], undefined)
  assert.equal(cleaned.defaultCompare?.[base.instruments[1].id], 'fx:DXY')

  let clock = Date.parse('2026-12-04T02:00:00Z')
  let attempts = 0
  const cnHold = { ...cn, costPrice: 1000, shares: 10 }
  const usdCfg: RadarConfig = {
    version: 2, revision: 0, instruments: [cnHold], groups: [],
    pinned: [cnHold.id], alerts: [], hidden: false, colorMode: 'red-up', portfolioCurrency: 'USD',
  }
  const engine = new RadarEngine(
    { async load() { return { config: usdCfg } }, async save() {} },
    {
      quotes: async items => items.map(item => quote(1200, clock, item)),
      series: async () => [],
      fetchFxRates: async () => {
        attempts++
        if (attempts === 1) throw new Error('temporary fx failure')
      },
      getFxRates: () => attempts >= 2 ? { usdCnh: { rate: 7.2, asOf: null } } : {},
    },
    () => clock,
  )
  t.after(() => engine.dispose())

  const s1 = await engine.refresh(true)
  assert.equal(attempts, 1)
  assert.equal(s1.fxRates, undefined)

  clock += 10_000
  const s2 = await engine.refresh(true)
  assert.equal(attempts, 2, 'retries FX fetch immediately after a failed attempt')
  assert.equal(s2.fxRates?.usdCnh, 7.2)

  const holidayNow = Date.parse('2026-10-01T02:00:00Z')
  const [holidayQuote] = parseTencent(tencentRow('sh600519', '贵州茅台', '1500', '20261001100000'), [cn], holidayNow)
  assert.equal(holidayQuote.status, 'closed')
  assert.equal(holidayQuote.closedReason, 'holiday')
})

test('profileDataDirectory resolves baseUrl on both Cordis 4.2 symbol root and legacy ctx.root', () => {
  const realRoot = new Context() as Context & { baseUrl?: string }
  realRoot.baseUrl = 'file:///F:/dsh-profile-v3/'
  const realChild = realRoot.extend()
  assert.match(profileDataDirectory(realChild), /dsh-profile-v3[\\/]\.data[\\/]dsh-market-radar$/)

  const symRootCtx = { [Symbol.for('cordis.root')]: { baseUrl: 'file:///F:/dsh-cordis-42/' } } as unknown as Context
  assert.match(profileDataDirectory(symRootCtx), /dsh-cordis-42[\\/]\.data[\\/]dsh-market-radar$/)

  const legacyRootCtx = { root: { baseUrl: 'file:///F:/dsh-cordis-41/' } } as unknown as Context
  assert.match(profileDataDirectory(legacyRootCtx), /dsh-cordis-41[\\/]\.data[\\/]dsh-market-radar$/)
})

test('2027 A-share holiday calendar covers all official holidays and keeps make-up weekends closed', () => {
  assert.deepEqual(CALENDAR_COVERAGE.cn, [2026, 2027])
  for (const date of ['2027-01-01', '2027-02-05', '2027-02-08', '2027-02-12', '2027-04-05', '2027-05-03', '2027-05-05', '2027-06-09', '2027-09-15', '2027-10-01', '2027-10-07']) {
    const t = Date.parse(`${date}T02:00:00Z`) // 10:00 CST
    assert.equal(closedReason(cn, t), 'holiday', `${date} should be holiday`)
    assert.equal(scheduledClosed(cn, t), true)
  }
  // 2027-02-14 (Sunday, make-up workday) and 2027-09-26 (Sunday) remain regular weekend market closures
  assert.equal(closedReason(cn, Date.parse('2027-02-14T02:00:00Z')), 'regular')
  assert.equal(closedReason(cn, Date.parse('2027-09-26T02:00:00Z')), 'regular')
  // Normal 2027 trading weekday is open
  assert.equal(closedReason(cn, Date.parse('2027-02-15T02:00:00Z')), null)
})

test('AlertEngine supports 25-minute freshness window for fixed-delay US10Y and Yahoo-fallback DXY while keeping regular quotes strict', () => {
  const us10y = instrumentFor('fx', 'US10Y')
  const dxy = instrumentFor('fx', 'DXY')
  const t0 = Date.parse('2026-12-04T15:00:00Z') // US10Y open (09:00 CT), DXY open
  const delayedQuote = (inst: Instrument, price: number, asOfMs: number, source: string, status: Quote['status'] = 'delayed'): Quote => ({
    instrument: inst, price, previousClose: price - 0.1, change: 0.1, changePercent: 1, source,
    asOf: new Date(asOfMs).toISOString(), receivedAt: new Date(t0).toISOString(), status,
  })
  const engine = new AlertEngine()
  const tnxRule: AlertRule = { id: 'r-tnx', instrumentId: us10y.id, kind: 'above', value: 4.5, enabled: true, cooldownMinutes: 5 }
  const dxyRule: AlertRule = { id: 'r-dxy', instrumentId: dxy.id, kind: 'above', value: 105, enabled: true, cooldownMinutes: 5 }
  const cnRule: AlertRule = { id: 'r-cn', instrumentId: cn.id, kind: 'above', value: 1500, enabled: true, cooldownMinutes: 5 }

  // 15 min delayed US10Y & 10 min delayed Yahoo-fallback DXY establish baseline
  assert.equal(engine.evaluate([tnxRule, dxyRule, cnRule], {
    [us10y.id]: delayedQuote(us10y, 4.4, t0 - 15 * 60_000, 'Yahoo Finance'),
    [dxy.id]: delayedQuote(dxy, 104.5, t0 - 10 * 60_000, 'Yahoo Finance（备用源）'),
    [cn.id]: delayedQuote(cn, 1490, t0 - 10 * 60_000, '腾讯财经'),
  }, t0, false).length, 0)

  // 2 min later: both fixed-delay macro quotes cross threshold and fire; delayed CN quote stays ignored
  const t1 = t0 + 120_000
  const fired = engine.evaluate([tnxRule, dxyRule, cnRule], {
    [us10y.id]: delayedQuote(us10y, 4.55, t1 - 15 * 60_000, 'Yahoo Finance'),
    [dxy.id]: delayedQuote(dxy, 105.2, t1 - 10 * 60_000, 'Yahoo Finance（备用源）'),
    [cn.id]: delayedQuote(cn, 1510, t1 - 10 * 60_000, '腾讯财经'),
  }, t1, false)
  assert.deepEqual(fired.map(e => e.ruleId).sort(), ['r-dxy', 'r-tnx'])

  // Stale (>25m) or closed US10Y must not fire; Sina-primary DXY with >2m delay also must not fire
  const engine2 = new AlertEngine()
  engine2.evaluate([tnxRule, dxyRule], {
    [us10y.id]: delayedQuote(us10y, 4.4, t0 - 15 * 60_000, 'Yahoo Finance'),
    [dxy.id]: delayedQuote(dxy, 104.5, t0 - 5 * 60_000, '新浪财经'),
  }, t0, false)
  assert.equal(engine2.evaluate([tnxRule, dxyRule], {
    [us10y.id]: delayedQuote(us10y, 4.6, t1 - 26 * 60_000, 'Yahoo Finance'),
    [dxy.id]: delayedQuote(dxy, 105.5, t1 - 5 * 60_000, '新浪财经'),
  }, t1, false).length, 0)
  assert.equal(engine2.evaluate([tnxRule], {
    [us10y.id]: delayedQuote(us10y, 4.6, t1 - 15 * 60_000, 'Yahoo Finance', 'closed'),
  }, t1, false).length, 0)
})

test('clearReadAlerts removes only read alerts and bumps alertsRevision, panelSide validates, and sortWatchlist is non-destructive', async t => {
  const cfg = defaultConfig()
  cfg.panelSide = 'left'
  assert.equal(validateConfig(JSON.parse(JSON.stringify(cfg))).panelSide, 'left')
  assert.throws(() => validateConfig({ ...cfg, panelSide: 'top' }), /显示设置/)

  const inst = cfg.instruments.find(i => i.id === 'cn:sh000001')!
  cfg.alerts = [{ ...rule, instrumentId: inst.id, cooldownMinutes: 1 }]
  let time = now, price = 100
  const e = new RadarEngine(memoryStore(cfg), { quotes: async list => list.map(i => quote(price, time, i)), series: async () => [] }, () => time)
  t.after(() => e.dispose())
  await e.refresh(true)
  time += 15_000; price = 115
  const s1 = await e.refresh(true)
  time += 15_000; price = 100; await e.refresh(true)
  time += 60_000; price = 115
  const s2 = await e.refresh(true)
  await e.acknowledgeAlerts([s1.alerts[0].id])
  const cleared = await e.clearReadAlerts()
  assert.equal(cleared.alerts.length, 1)
  assert.equal(cleared.alerts[0].id, s2.alerts[0].id)
  assert.ok((cleared.alertsRevision ?? 0) > (s2.alertsRevision ?? 0))

  // Non-destructive watchlist sorting
  const a = { ...cn, costPrice: 100, shares: 10 }
  const b = { ...us, costPrice: 100, shares: 10 }
  const c = gold
  const orig = [a, b, c]
  const qs = {
    [a.id]: { ...quote(105, now, a), changePercent: 2 },
    [b.id]: { ...quote(120, now, b), changePercent: 5 },
    [c.id]: { ...quote(98, now, c), changePercent: -1 },
  }
  assert.deepEqual(sortWatchlist(orig, qs, 'pct-desc').map(i => i.id), [b.id, a.id, c.id])
  assert.deepEqual(sortWatchlist(orig, qs, 'pct-asc').map(i => i.id), [c.id, a.id, b.id])
  assert.deepEqual(sortWatchlist(orig, qs, 'pnl-desc', { usdCnh: 7.2 }).map(i => i.id), [b.id, a.id, c.id])
  assert.deepEqual(sortWatchlist(orig, qs, 'pnl-desc', { usdCnh: 7.2 }, true).map(i => i.id), [a.id, b.id, c.id])
  assert.deepEqual(orig.map(i => i.id), [a.id, b.id, c.id], 'original config order untouched')
})
