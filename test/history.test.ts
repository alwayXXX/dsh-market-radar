import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultConfig, instrumentFor } from '../src/config.ts'
import { RadarEngine } from '../src/engine.ts'
import { sourceTime } from '../src/market-time.ts'
import { parseSgeDaily, parseSinaFallbackQuotes, parseSinaFxDaily, parseSinaGoldDaily, parseTencentDaily, parseTencentFiveDay, parseTencentUsDaily, parseYahooSeries, PublicMarketProvider, selectDailyRange, sinaFallbackCode, yahooSymbol, type MarketProvider } from '../src/providers.ts'
import type { ConfigStore } from '../src/storage.ts'

const cn = instrumentFor('cn', 'sh600519')
const us = instrumentFor('us', 'VOO')
const at = (stamp: string, zone = 'Asia/Shanghai') => Date.parse(sourceTime(stamp, zone)!)

test('Tencent history verifies symbol, reads unadjusted close, and keeps trading-session gaps', () => {
  const data = { code: 0, data: { sh600519: { data: [
    { date: '20261113', data: ['0930 100', '0931 101'] },
    { date: '20261112', data: ['1459 98', '1500 99'] },
  ] } } }
  const points = parseTencentFiveDay(data, cn)
  assert.deepEqual(points.map(p => p.price), [98, 99, 100, 101])
  assert.equal(points[2].breakBefore, true)
  assert.equal(points[2].time, at('20261113093000'))
  assert.equal(parseTencentFiveDay(data, instrumentFor('cn', 'sz000001')).length, 0)
  assert.deepEqual(parseTencentDaily({ code: 0, data: { sh600519: { day: [['2026-11-13', '99', '101', '102']] } } }, cn).map(p => p.price), [101])
  assert.equal(parseTencentDaily({ code: 0, data: { sh600519: { qfqday: [['2026-11-13', '99', '101']] } } }, cn).length, 0)
})

test('intraday history omits provider points later than the current time', async () => {
  const fetcher: typeof fetch = async input => {
    const rows = ['1305 100', '1306 101']
    const payload = String(input).includes('/day/query')
      ? { code: 0, data: { sh600519: { data: [{ date: '20261116', data: rows }] } } }
      : { code: 0, data: { sh600519: { data: { date: '20261116', data: rows } } } }
    return new Response(JSON.stringify(payload))
  }
  const provider = new PublicMarketProvider(fetcher, () => at('20261116130525'))
  const oneDay = await provider.series(cn, AbortSignal.timeout(5000))
  const fiveDay = await provider.history(cn, '5d', AbortSignal.timeout(5000))
  assert.deepEqual(oneDay.map(p => p.price), [100])
  assert.deepEqual(fiveDay.points.map(p => p.price), [100])
})

test('gold histories parse inert data with distinct USD and CNY sources', () => {
  const xau = parseSinaGoldDaily('/*<script>ignored</script>*/var _data=([{"date":"2026-11-13","close":"3879.92"}]);')
  const au = parseSgeDaily({ time: [['2026-11-13', 847.8, 837.55, 829.98, 857.8]] })
  assert.deepEqual(xau.map(p => p.price), [3879.92])
  assert.deepEqual(au.map(p => p.price), [837.55])
  assert.equal(xau[0].time, at('20261113000000'))
  assert.equal(parseSinaGoldDaily('globalThis.invalid=true;').length, 0)
  assert.equal(parseSgeDaily({ time: [['bad', 847, 837], ['2026-11-13', 847, 0]] }).length, 0)
})

test('calendar ranges use local dates, clamp month ends and reject future data', () => {
  const points = ['20260731000000', '20260830000000', '20260831000000', '20260930000000', '20261001000000'].map((stamp, n) => ({ time: at(stamp), price: n + 1 }))
  const result = selectDailyRange(points, '1m', 'Asia/Shanghai', at('20260930120000'))
  assert.deepEqual(result.map(p => p.price), [2, 3, 4])
  const five = selectDailyRange([...points, ...[1, 2, 3].map(day => ({ time: at(`2026100${day}000000`), price: 10 + day }))], '5d', 'Asia/Shanghai', at('20261004120000'))
  assert.equal(five.length, 5)
  assert.ok(five.every((p, i) => i === 0 || p.time > five[i - 1].time))
  const acrossYears = ['20251231000000', '20260101000000', '20261113000000', '20270101000000'].map((stamp, n) => ({ time: at(stamp), price: n + 1 }))
  assert.deepEqual(selectDailyRange(acrossYears, 'ytd', 'Asia/Shanghai', at('20261116120000')).map(p => p.price), [2, 3])
  const old = [{ time: Date.parse('1960-01-01T12:00:00Z'), price: 1 }, ...acrossYears]
  assert.equal(selectDailyRange(old, 'max', 'Asia/Shanghai', at('20261116120000'))[0].time, old[0].time)
})

test('Yahoo verifies identity, USD and timezone, and preserves missing 5 minute points', () => {
  const start = at('20261116100000', 'America/New_York') / 1000
  const result = { chart: { result: [{ meta: { symbol: 'VOO', currency: 'USD', exchangeTimezoneName: 'America/New_York', dataGranularity: '5m' }, timestamp: [start, start + 300, start + 600], indicators: { quote: [{ close: [100, null, 102] }] } }] } }
  const points = parseYahooSeries(result, 'VOO', false)
  assert.equal(points.length, 2); assert.equal(points[1].breakBefore, true)
  assert.equal(parseYahooSeries(result, 'AAPL', false).length, 0)
  result.chart.result[0].meta.currency = 'CNY'
  assert.equal(parseYahooSeries(result, 'VOO', false).length, 0)
  result.chart.result[0].meta.currency = 'USD'; result.chart.result[0].meta.dataGranularity = '1mo'
  assert.equal(parseYahooSeries(result, 'VOO', false).length, 0)
  assert.equal(yahooSymbol(us), 'VOO'); assert.equal(yahooSymbol(instrumentFor('us', '.INX')), '^GSPC')
  assert.equal(yahooSymbol(instrumentFor('us', '.DJI')), '^DJI')
  assert.equal(yahooSymbol(instrumentFor('us', '.IXIC')), '^IXIC')
  assert.equal(yahooSymbol(instrumentFor('us', '.NDX')), '^NDX')
  assert.equal(yahooSymbol(instrumentFor('us', 'BRK.B')), 'BRK-B')
  assert.equal(yahooSymbol(instrumentFor('us', '.OTHER')), null)
  const historical = { chart: { result: [{ meta: { symbol: '^GSPC', currency: 'USD', exchangeTimezoneName: 'America/New_York', dataGranularity: '1d' }, timestamp: [-1325583000], indicators: { quote: [{ close: [17.66] }] } }] } }
  assert.ok(parseYahooSeries(historical, '^GSPC', true)[0].time < 0)
})

test('Tencent Max follows historical pages and retains their earliest dates', async () => {
  const end = Date.UTC(2026, 10, 13)
  const dates = Array.from({ length: 2000 }, (_, index) => new Date(end - (1999 - index) * 86_400_000).toISOString().slice(0, 10))
  const expectedEnd = new Date(end - 2000 * 86_400_000).toISOString().slice(0, 10)
  const urls: string[] = []
  const fetcher: typeof fetch = async input => {
    const url = String(input); urls.push(url)
    const rows = urls.length === 1 ? dates.map(date => [date, '99', '100']) : [[expectedEnd, '89', '90']]
    return new Response(JSON.stringify({ code: 0, data: { sh600519: { day: rows } } }))
  }
  const result = await new PublicMarketProvider(fetcher, () => at('20261116120000')).history(cn, 'max', AbortSignal.timeout(10_000))
  assert.equal(urls.length, 2)
  assert.ok(urls[1].includes(`day,,${expectedEnd},2000,none`))
  assert.equal(result.points.length, 2001)
  assert.equal(result.points[0].price, 90)
})

test('engine caches each range independently and never substitutes samples for long history', async () => {
  const config = defaultConfig()
  const store: ConfigStore = { async load() { return { config } }, async save() {} }
  let calls = 0
  const provider: MarketProvider = {
    async quotes() { return [] },
    async series() { return [{ time: at('20261113100000'), price: 100 }] },
    async history(_i, range) { calls++; if (range === '1y') throw new Error('离线'); return { points: [{ time: at('20261112000000'), price: 90 }], source: 'test', granularity: 'daily' } },
  }
  const engine = new RadarEngine(store, provider, () => at('20261116100000'))
  try {
    const id = config.instruments[0].id
    assert.equal((await engine.series(id)).range, '1d')
    assert.equal((await engine.series(id, '5d')).points[0].price, 90)
    assert.equal((await engine.series(id, '5d')).source, 'test')
    assert.equal(calls, 1)
    const unavailable = await engine.series(id, '1y')
    assert.equal(unavailable.points.length, 0); assert.match(unavailable.error!, /离线/)
    assert.equal(unavailable.previousClose, null); assert.equal(calls, 2)
    await assert.rejects(() => engine.series(id, 'bad' as never), /时间范围/)
  } finally { engine.dispose() }
})

test('gold daily history reuses one full fetch across ranges and sampled 1d series stay fresh', async () => {
  let goldCalls = 0
  const xau = instrumentFor('gold', 'XAU')
  const au = instrumentFor('gold', 'AU9999')
  const fetcher: typeof fetch = async () => {
    goldCalls++
    return new Response('var _data=([{"date":"2026-11-13","close":"3879.92"},{"date":"2025-11-13","close":"2600.00"}]);')
  }
  const provider = new PublicMarketProvider(fetcher, () => at('20261116120000'))
  const oneMonth = await provider.history(xau, '1m', AbortSignal.timeout(5000))
  const max = await provider.history(xau, 'max', AbortSignal.timeout(5000))
  assert.equal(goldCalls, 1)
  assert.equal(oneMonth.points.length, 1)
  assert.equal(max.points.length, 2)

  let time = at('20261116100000')
  let price = 830
  const cfg = defaultConfig()
  const store: ConfigStore = { async load() { return { config: cfg } }, async save() {} }
  const engine = new RadarEngine(store, {
    quotes: async list => list.map(i => ({ instrument: i, price, previousClose: 825, change: price - 825, changePercent: (price - 825) / 825 * 100, source: '新浪财经', asOf: new Date(time).toISOString(), receivedAt: new Date(time).toISOString(), status: 'live' })),
    series: async () => [],
  }, () => time)
  try {
    await engine.refresh(true)
    const first = await engine.series(au.id, '1d')
    assert.equal(first.points.length, 1)
    time += 15_000; price = 832
    await engine.refresh(true)
    const second = await engine.series(au.id, '1d')
    assert.equal(second.points.length, 2)
    assert.equal(second.points[1].price, 832)
  } finally { engine.dispose() }
})

test('engine deduplicates concurrent series fetches and only sends Sina Referer to Sina hosts', async () => {
  const referers = new Map<string, string | undefined>()
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    referers.set(url.hostname, headers.get('Referer') ?? undefined)
    if (url.hostname === 'hq.sinajs.cn') return new Response('var hq_str_hf_XAU="3880,0,3880,3880,3890,3870,10:00:00,3879,3875,0,0,0,2026-11-16,伦敦金";')
    return new Response(JSON.stringify({ code: 0, data: { sh600519: { data: { date: '20261116', data: ['1000 101 0'] } } } }))
  }
  const provider = new PublicMarketProvider(fetcher, () => at('20261116120000'))
  await provider.quotes([instrumentFor('gold', 'XAU')], AbortSignal.timeout(5000))
  await provider.series(cn, AbortSignal.timeout(5000))
  assert.equal(referers.get('hq.sinajs.cn'), 'https://finance.sina.com.cn/')
  assert.equal(referers.get('web.ifzq.gtimg.cn'), undefined)

  let seriesCalls = 0
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const cfg = defaultConfig()
  const engine = new RadarEngine({ async load() { return { config: cfg } }, async save() {} }, {
    quotes: async () => [],
    series: async () => [],
    history: async () => { seriesCalls++; await gate; return { points: [{ time: at('20261113000000'), price: 100 }], source: 'test', granularity: 'daily' } },
  }, () => at('20261116120000'))
  try {
    const a = engine.series(cfg.instruments[0].id, '1y')
    const b = engine.series(cfg.instruments[0].id, '1y')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(seriesCalls, 1)
    release()
    const [ra, rb] = await Promise.all([a, b])
    assert.deepEqual(ra, rb)
    assert.notEqual(ra, rb)
  } finally { engine.dispose() }
})

test('gold daily loader skips caching empty responses and sends source-specific Referer headers', async () => {
  const referers = new Map<string, string>()
  let xauCalls = 0
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input)
    const host = new URL(url).hostname
    const header = new Headers(init?.headers).get('Referer')
    if (header) referers.set(host, header)
    if (host === 'stock2.finance.sina.com.cn') {
      xauCalls++
      const body = xauCalls === 1 ? '/* empty */' : 'var _data=([{"date":"2026-11-13","close":"3879.92"}]);'
      return new Response(body)
    }
    return new Response(JSON.stringify({ time: [['2026-11-13', 847.8, 837.55, 829.98, 857.8]] }))
  }
  const provider = new PublicMarketProvider(fetcher, () => at('20261116120000'))
  const xau = instrumentFor('gold', 'XAU')
  const au = instrumentFor('gold', 'AU9999')

  const empty = await provider.history(xau, '1y', AbortSignal.timeout(5000))
  assert.equal(empty.points.length, 0)
  const recovered = await provider.history(xau, '1y', AbortSignal.timeout(5000))
  assert.equal(xauCalls, 2)
  assert.deepEqual(recovered.points.map(p => p.price), [3879.92])

  const auHistory = await provider.history(au, '1y', AbortSignal.timeout(5000))
  assert.deepEqual(auHistory.points.map(p => p.price), [837.55])
  assert.equal(referers.get('stock2.finance.sina.com.cn'), 'https://finance.sina.com.cn/')
  assert.equal(referers.get('www.sge.com.cn'), 'https://www.sge.com.cn/')
})

test('US history falls back cleanly from Yahoo to Tencent qfq daily for stocks and indices', async () => {
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.includes('query1.finance.yahoo.com')) return new Response('rate limited', { status: 429 })
    if (url.includes('qt.gtimg.cn')) {
      return new Response('v_usVOO="200~标普500 ETF-Vanguard~VOO.AM~669.37~679.48~674.89~7005106~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026-12-04 16:00:01~-10.11~-1.49~USD";')
    }
    if (url.includes('usVOO.AM')) {
      return new Response(JSON.stringify({ code: 0, data: { 'usVOO.AM': { qfqday: [['2026-12-03', '673.89', '679.48'], ['2026-12-04', '674.89', '669.37']] } } }))
    }
    if (url.includes('us.INX')) {
      return new Response(JSON.stringify({ code: 0, data: { 'us.INX': { day: [['2026-12-03', '7356.76', '7405.98'], ['2026-12-04', '7351.69', '7297.07']] } } }))
    }
    throw new Error('unexpected url ' + url)
  }
  const provider = new PublicMarketProvider(fetcher, () => at('20261205000000'))
  const vooRes = await provider.history(us, '1m', AbortSignal.timeout(5000))
  assert.equal(vooRes.source, '腾讯财经（备用源）')
  assert.deepEqual(vooRes.points.map(p => p.price), [679.48, 669.37])

  const inxRes = await provider.history(instrumentFor('us', '.INX'), '1m', AbortSignal.timeout(5000))
  assert.equal(inxRes.source, '腾讯财经（备用源）')
  assert.deepEqual(inxRes.points.map(p => p.price), [7405.98, 7297.07])
  assert.equal(parseTencentUsDaily({ code: 0, data: {} }, 'usVOO.AM').length, 0)
})

test('FX daily history parses Sina forex K-line and supports HK minute/daily series', async () => {
  const sinaBody = 'var _data=("2026-12-03,6.66340,6.65610,6.66640,6.65950,|2026-12-04,6.65950,6.65850,6.67380,6.66500");'
  assert.deepEqual(parseSinaFxDaily(sinaBody).map(p => p.price), [6.6595, 6.665])

  const provider = new PublicMarketProvider(async input => {
    const url = String(input)
    if (url.includes('NewForexService.getDayKLine')) return new Response(sinaBody)
    if (url.includes('hkMinute')) return new Response(JSON.stringify({ code: 0, data: { hk00700: { data: { date: '20261204', data: ['0930 339.000', '0931 341.200'] } } } }))
    return new Response(JSON.stringify({ code: 0, data: { hk00700: { day: [['2026-12-04', '339.000', '334.400']] } } }))
  }, () => at('20261204163000'))

  const fxHist = await provider.history(instrumentFor('fx', 'USDCNH'), '1m', AbortSignal.timeout(5000))
  assert.equal(fxHist.source, '新浪财经外汇')
  assert.deepEqual(fxHist.points.map(p => p.price), [6.6595, 6.665])

  const hk = instrumentFor('hk', '00700')
  assert.deepEqual((await provider.series(hk, AbortSignal.timeout(5000))).map(p => p.price), [339, 341.2])
  assert.deepEqual((await provider.history(hk, '1m', AbortSignal.timeout(5000))).points.map(p => p.price), [334.4])
})

test('DXY quotes use Sina DINIW as primary and fall back to Yahoo DX-Y.NYB, while series/history use Yahoo', async () => {
  let sinaDown = false
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.includes('hq.sinajs.cn/list=')) {
      if (sinaDown) return new Response('unavailable', { status: 503 })
      return new Response([
        'var hq_str_fx_susdcnh="14:00:00,7.2000,7.2010,7.2000,0,7.1900,7.2100,7.1800,7.2000,离岸人民币,0.14,0.01,0,,7.3,7.1,,2026-12-04";',
        'var hq_str_DINIW="06:06:42,104.9478,104.9478,105.0374,6620,105.0501,105.3102,104.6482,104.9478,美元指数,2026-12-05";',
      ].join(''))
    }
    if (url.includes('DX-Y.NYB')) {
      return new Response(JSON.stringify({
        chart: {
          result: [{
            meta: { symbol: 'DX-Y.NYB', currency: 'USD', exchangeTimezoneName: 'America/New_York', dataGranularity: '5m', regularMarketPrice: 104.95, chartPreviousClose: 104.9, regularMarketTime: 1796396400 },
            timestamp: [1796396100, 1796396400],
            indicators: { quote: [{ close: [104.91, 104.95] }] },
          }],
        },
      }))
    }
    if (url.includes('%5ETNX')) {
      const daily = url.includes('interval=1d')
      return new Response(JSON.stringify({
        chart: {
          result: [{
            meta: { symbol: '^TNX', currency: 'USD', exchangeTimezoneName: 'America/Chicago', dataGranularity: daily ? '1d' : '5m', regularMarketPrice: 5.022, chartPreviousClose: 5.076, regularMarketTime: 1796396400 },
            timestamp: [1796310000, 1796396400],
            indicators: { quote: [{ close: [5.05, 5.022] }] },
          }],
        },
      }))
    }
    throw new Error('unexpected url ' + url)
  }
  const provider = new PublicMarketProvider(fetcher, () => at('20261205120000'))
  const fxList = [instrumentFor('fx', 'USDCNH'), instrumentFor('fx', 'DXY'), instrumentFor('fx', 'US10Y')]
  const qs = await provider.quotes(fxList, AbortSignal.timeout(5000))
  assert.deepEqual(qs.map(q => [q.instrument.symbol, q.price, q.source]), [
    ['USDCNH', 7.2, '新浪财经'],
    ['DXY', 104.9478, '新浪财经'],
    ['US10Y', 5.022, 'Yahoo Finance'],
  ])
  assert.deepEqual((await provider.series(fxList[1], AbortSignal.timeout(5000))).map(p => p.price), [104.91, 104.95])
  assert.deepEqual((await provider.series(fxList[2], AbortSignal.timeout(5000))).map(p => p.price), [5.05, 5.022])
  const tnxHist = await provider.history(fxList[2], '1y', AbortSignal.timeout(5000))
  assert.equal(tnxHist.source, 'Yahoo Finance')
  assert.deepEqual(tnxHist.points.map(p => p.price), [5.05, 5.022])

  sinaDown = true
  const fallbackQs = await provider.quotes([fxList[1]], AbortSignal.timeout(5000))
  assert.equal(fallbackQs[0].price, 104.95)
  assert.equal(fallbackQs[0].source, 'Yahoo Finance（备用源）')
})

test('CN/HK/US quotes auto-failover from Tencent to Sina and engine records source diagnostics', async t => {
  const brkb = instrumentFor('us', 'BRK.B')
  const inx = instrumentFor('us', '.INX')
  const hkStock = instrumentFor('hk', '00700')
  assert.equal(sinaFallbackCode(brkb), 'gb_brk$b')
  assert.equal(sinaFallbackCode(inx), 'gb_inx')

  let primaryDown = true
  const sinaFallbackBody = [
    'var hq_str_sh600519="贵州茅台,1489,1485,1513,' + Array(26).fill('0').join(',') + ',2026-12-04,15:00:00";',
    'var hq_str_hk00700="TENCENT,腾讯控股,339,341,346,334,334.6,' + Array(10).fill('0').join(',') + ',2026/12/04,16:08";',
    'var hq_str_gb_brk$b="伯克希尔B,581.95,1.3,2026-12-05 09:16:07,' + Array(22).fill('0').join(',') + ',574.46";',
  ].join('\n')
  const parsed = parseSinaFallbackQuotes(sinaFallbackBody, [cn, hkStock, brkb], at('20261204150000'))
  assert.deepEqual(parsed.map(q => [q.instrument.id, q.price, q.source]), [
    ['cn:sh600519', 1513, '新浪财经（备用源）'],
    ['hk:hk00700', 334.6, '新浪财经（备用源）'],
    ['us:BRK.B', 581.95, '新浪财经（备用源）'],
  ])

  const provider = new PublicMarketProvider(async input => {
    const url = String(input)
    if (url.includes('qt.gtimg.cn')) {
      if (primaryDown) return new Response('upstream error', { status: 503 })
      return new Response('v_sh600519="1~贵州茅台~600519~1515~1485~' + Array(25).fill('0').join('~') + '~20261204150000~0~0~0";')
    }
    if (url.includes('hq.sinajs.cn')) return new Response(sinaFallbackBody)
    throw new Error('unexpected ' + url)
  }, () => at('20261204150000'))

  const cfg = defaultConfig()
  cfg.instruments = [cn, hkStock, brkb]
  cfg.pinned = [cn.id]
  const engine = new RadarEngine({ async load() { return { config: cfg } }, async save() {} }, provider, () => at('20261204150000'))
  t.after(() => engine.dispose())

  const snap1 = await engine.refresh(true)
  assert.equal(snap1.quotes[cn.id].price, 1513)
  assert.equal(snap1.quotes[hkStock.id].price, 334.6)
  assert.equal(snap1.quotes[brkb.id].price, 581.95)
  const cnDiag1 = snap1.diagnostics?.find(d => d.market === 'cn')
  assert.equal(cnDiag1?.fallbackCount, 1)
  assert.equal(cnDiag1?.consecutiveFailures, 0)
  assert.equal(cnDiag1?.activeSource, '新浪财经（备用源）')

  primaryDown = false
  const snap2 = await engine.refresh(true)
  assert.equal(snap2.diagnostics?.find(d => d.market === 'cn')?.activeSource, '腾讯财经')
  assert.equal(snap2.diagnostics?.find(d => d.market === 'cn')?.fallbackCount, 1)
})

test('parseSinaFallbackQuotes identifies A-share ETF codes and ETF names as fund units (份)', () => {
  const etfCode = instrumentFor('cn', 'sh510300')
  const etfSz = instrumentFor('cn', 'sz159915')
  const etfName = instrumentFor('cn', 'sh560050')
  const usEtf = instrumentFor('us', 'VOO')
  const stock = instrumentFor('cn', 'sh600519')
  const pad = Array(26).fill('0').join(',')
  const body = [
    `var hq_str_sh510300="沪深300基金,4.1,4.08,4.12,${pad},2026-12-04,15:00:00";`,
    `var hq_str_sz159915="创业板指基金,2.2,2.18,2.25,${pad},2026-12-04,15:00:00";`,
    `var hq_str_sh560050="A500ETF,1.01,1.00,1.02,${pad},2026-12-04,15:00:00";`,
    `var hq_str_sh600519="贵州茅台,1489,1485,1513,${pad},2026-12-04,15:00:00";`,
    `var hq_str_gb_voo="标普500 ETF-Vanguard,643.89,0.45,2026-12-15 22:45:24,${Array(22).fill('0').join(',')},641.02";`,
  ].join('\n')
  const parsed = parseSinaFallbackQuotes(body, [etfCode, etfSz, etfName, stock, usEtf], at('20261204150000'))
  assert.deepEqual(parsed.map(q => [q.instrument.id, q.instrument.unit]), [
    ['cn:sh510300', '份'],
    ['cn:sz159915', '份'],
    ['cn:sh560050', '份'],
    ['cn:sh600519', '股'],
    ['us:VOO', '份'],
  ])
})

test('mixed FX batch retains DXY/US10Y when Sina fails over (USDCNY->whUSDCNY, DXY->Yahoo) and keeps Yahoo five-minute metadata on 1d', async t => {
  const clock = at('20261204150000')
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.includes('hq.sinajs.cn/list=')) return new Response('down', { status: 503 })
    if (url.includes('qt.gtimg.cn/q=whUSDCNY')) return new Response('v_whUSDCNY="310~美元在岸~USDCNY~6.6640~0~20261204150000~6.6601";')
    if (url.includes('DX-Y.NYB')) {
      return new Response(JSON.stringify({
        chart: {
          result: [{
            meta: { symbol: 'DX-Y.NYB', currency: 'USD', exchangeTimezoneName: 'America/New_York', dataGranularity: '5m', regularMarketPrice: 104.95, chartPreviousClose: 104.9, regularMarketTime: Math.floor(clock / 1000) },
            timestamp: [Math.floor(clock / 1000) - 300, Math.floor(clock / 1000)],
            indicators: { quote: [{ close: [104.91, 104.95] }] },
          }],
        },
      }))
    }
    if (url.includes('%5ETNX')) {
      return new Response(JSON.stringify({
        chart: {
          result: [{
            meta: { symbol: '^TNX', currency: 'USD', exchangeTimezoneName: 'America/Chicago', dataGranularity: '5m', regularMarketPrice: 5.02, chartPreviousClose: 5.07, regularMarketTime: Math.floor(clock / 1000) },
            timestamp: [Math.floor(clock / 1000) - 300, Math.floor(clock / 1000)],
            indicators: { quote: [{ close: [5.03, 5.02] }] },
          }],
        },
      }))
    }
    throw new Error('unexpected ' + url)
  }
  const provider = new PublicMarketProvider(fetcher, () => clock)
  const fxBatch = [instrumentFor('fx', 'USDCNY'), instrumentFor('fx', 'DXY'), instrumentFor('fx', 'US10Y')]
  const qs = await provider.quotes(fxBatch, AbortSignal.timeout(5000))
  assert.deepEqual(qs.map(q => [q.instrument.symbol, q.source]), [
    ['USDCNY', '腾讯财经（备用源）'],
    ['US10Y', 'Yahoo Finance'],
    ['DXY', 'Yahoo Finance（备用源）'],
  ])

  const cfg = defaultConfig()
  cfg.instruments = fxBatch
  cfg.pinned = ['fx:DXY']
  const engine = new RadarEngine({ async load() { return { config: cfg } }, async save() {} }, provider, () => clock)
  t.after(() => engine.dispose())
  await engine.refresh(true)
  const us10ySeries = await engine.series('fx:US10Y', '1d')
  assert.equal(us10ySeries.source, 'Yahoo Finance')
  assert.equal(us10ySeries.granularity, 'five-minute')
  const q1d = await engine.queryInstrument('fx', 'US10Y', '1d')
  assert.equal(q1d.series?.source, 'Yahoo Finance')
  assert.equal(q1d.series?.granularity, 'five-minute')
})
