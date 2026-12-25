import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EconomicIndicatorsFeed, parseBlsIndicator, parseFredIndicator } from '../src/economic-indicators.ts'
import { MarketEventFeed } from '../src/market-events.ts'

const payload = (seriesID: string, data: { year: string; period: string; value: string }[]) => JSON.stringify({ status: 'REQUEST_SUCCEEDED', Results: { series: [{ seriesID, data }] } })
const fetched = '2026-11-23T12:00:00.000Z'

test('nonfarm cards use consecutive revised levels and convert thousands into ten-thousands', () => {
  const body = payload('CES0000000001', [
    { year: '2026', period: 'M01', value: '150160' },
    { year: '2025', period: 'M12', value: '150000' },
    { year: '2025', period: 'M11', value: '150050' },
    { year: '2025', period: 'M13', value: '999999' },
  ])
  const value = parseBlsIndicator(body, 'payroll', fetched)
  assert.equal(value.period, '2026-01')
  assert.equal(value.value, 16)
  assert.equal(value.previous, -5)
  assert.deepEqual(value.history.at(-1), { period: '2026-01', value: 16 })
})

test('CPI uses the same month of the prior year and keeps a missing base unavailable', () => {
  const body = payload('CUUR0000SA0', [
    { year: '2026', period: 'M10', value: '337.511' },
    { year: '2026', period: 'M09', value: '336.940' },
    { year: '2025', period: 'M10', value: '-' },
    { year: '2025', period: 'M09', value: '324.800' },
  ])
  const value = parseBlsIndicator(body, 'cpi', fetched)
  assert.equal(value.period, '2026-10')
  assert.equal(value.value, null)
  assert.ok(Math.abs(value.previous! - 3.73768) < 0.001)
  assert.equal(value.history.at(-1)?.value, null)
})

test('economic sources fail independently, share concurrent work and only retry failures', async () => {
  let requests = 0
  const requestedIds: string[] = []
  let cpiAvailable = false
  const fetcher: typeof fetch = async url => {
    if (String(url).includes('fred.stlouisfed.org')) return new Response('down', { status: 503 })
    requests++
    if (String(url).includes('stats.gov.cn')) {
      return new Response(`<rss><channel>
        <item><title>2026年10月中国采购经理指数运行情况</title><description>制造业采购经理指数（PMI）为50.1%</description></item>
        <item><title>2026年10月份居民消费价格同比上涨0.3%</title><description></description></item>
      </channel></rss>`)
    }
    if (String(url).includes('CES0000000001')) {
      requestedIds.push('payroll')
      return new Response(payload('CES0000000001', [
        { year: '2026', period: 'M10', value: '159293' }, { year: '2026', period: 'M09', value: '159128' },
      ]))
    }
    requestedIds.push('cpi')
    return cpiAvailable ? new Response(payload('CUUR0000SA0', [
      { year: '2026', period: 'M10', value: '337.511' }, { year: '2025', period: 'M10', value: '-' },
    ])) : new Response('blocked', { status: 403 })
  }
  const feed = new EconomicIndicatorsFeed(new AbortController().signal, fetcher, () => Date.parse(fetched))
  const first = feed.load()
  assert.equal(feed.load(), first)
  assert.deepEqual((await first).unavailable, ['cpi'])
  assert.equal(requests, 3)
  cpiAvailable = true
  const result = await feed.load()
  assert.deepEqual(result.unavailable, [])
  assert.equal(result.indicators.find(i => i.id === 'payroll')?.value, 16.5)
  assert.equal(result.indicators.find(i => i.id === 'cpi')?.value, null)
  assert.equal(requests, 4)
  assert.deepEqual(requestedIds, ['payroll', 'cpi', 'cpi'])
  await feed.load()
  assert.equal(requests, 4)
})

test('economic data reject errors, mismatched series and duplicate months', () => {
  assert.throws(() => parseBlsIndicator('{"status":"REQUEST_NOT_PROCESSED"}', 'cpi', fetched))
  assert.throws(() => parseBlsIndicator(payload('CES0000000001', []), 'cpi', fetched))
  const row = { year: '2026', period: 'M10', value: '100' }
  assert.throws(() => parseBlsIndicator(payload('CUUR0000SA0', [row, row]), 'cpi', fetched), /重复/)
})


test('EconomicIndicatorsFeed extracts CN PMI & CPI once per NBS RSS refresh alongside US BLS and marks missing items unavailable', async () => {
  let nbsCalls = 0
  let includeCpi = true
  const makeRss = (withCpi: boolean) => `<?xml version="1.0" encoding="utf-8"?><rss><channel>
    <item><title><![CDATA[2026年11月中国采购经理指数运行情况]]></title><link>https://www.stats.gov.cn/sj/zxfb/202611/t_pmi.html</link><description><![CDATA[2026年11月份，制造业采购经理指数（PMI）为49.4%，比上月下降0.4个百分点。]]></description></item>
    <item><title><![CDATA[2026年10月中国采购经理指数运行情况]]></title><link>https://www.stats.gov.cn/sj/zxfb/202610/t_pmi.html</link><description><![CDATA[2026年10月份，制造业采购经理指数（PMI）为49.8%。]]></description></item>
    ${withCpi ? `
    <item><title><![CDATA[2026年10月份居民消费价格同比上涨0.7%]]></title><link>https://www.stats.gov.cn/sj/zxfb/202611/t_cpi.html</link><description></description></item>
    <item><title><![CDATA[2025年7月份居民消费价格同比持平]]></title><link>https://www.stats.gov.cn/sj/zxfb/202508/t_cpi.html</link><description></description></item>
    <item><title><![CDATA[2025年6月份居民消费价格同比下降0.1%]]></title><link>https://www.stats.gov.cn/sj/zxfb/202507/t_cpi.html</link><description></description></item>
    <item><title><![CDATA[2024年7月份居民消费价格上涨0.5%]]></title><link>https://www.stats.gov.cn/sj/zxfb/202408/t_cpi.html</link><description></description></item>` : ''}
  </channel></rss>`
  let now = Date.parse('2026-12-06T00:00:00Z')
  const feed = new EconomicIndicatorsFeed(new AbortController().signal, async input => {
    const url = String(input)
    if (url.includes('stats.gov.cn')) { nbsCalls++; return new Response(makeRss(includeCpi)) }
    return new Response('down', { status: 503 })
  }, () => now)

  const first = await feed.load()
  assert.equal(nbsCalls, 1, 'cn_pmi and cn_cpi share a single NBS RSS fetch per refresh')
  assert.deepEqual(first.unavailable, ['payroll', 'cpi'])
  const pmi = first.indicators.find(i => i.id === 'cn_pmi')!
  const cpi = first.indicators.find(i => i.id === 'cn_cpi')!
  assert.equal(pmi.period, '2026-11')
  assert.equal(pmi.value, 49.4)
  assert.equal(pmi.previous, 49.8)
  assert.equal(pmi.sourceUrl, 'https://www.stats.gov.cn/sj/zxfb/202611/t_pmi.html')
  assert.equal(cpi.period, '2026-10')
  assert.equal(cpi.value, 0.7)
  assert.equal(cpi.previous, 0)
  assert.deepEqual(cpi.history.map(h => [h.period, h.value]), [
    ['2024-07', 0.5],
    ['2025-06', -0.1],
    ['2025-07', 0],
    ['2026-10', 0.7],
  ])

  now += 4 * 3_600_000 + 1000
  includeCpi = false
  const partial = await feed.load()
  assert.equal(nbsCalls, 2)
  assert.deepEqual(partial.unavailable, ['cn_cpi', 'payroll', 'cpi'])
  assert.equal(partial.indicators.length, 1)
  assert.equal(partial.indicators[0].id, 'cn_pmi')
})

test('parseFredIndicator parses PAYEMS/CPIAUCNS CSV with missing months and fails over seamlessly from BLS 403', async () => {
  const fredPayems = ['observation_date,PAYEMS', '2026-10-01,159215', '2026-11-01,159209'].join('\n')
  const fredCpi = ['observation_date,CPIAUCNS', '2025-09-01,324.800', '2025-10-01,', '2026-09-01,336.940', '2026-10-01,337.511'].join('\n')
  const p = parseFredIndicator(fredPayems, 'payroll', fetched)
  assert.equal(p.period, '2026-11')
  assert.ok(Math.abs((p.value ?? 0) - (-0.6)) < 1e-6)
  assert.equal(p.sourceName, '圣路易斯联储 FRED')
  const c = parseFredIndicator(fredCpi, 'cpi', fetched)
  assert.equal(c.period, '2026-10')
  assert.equal(c.value, null)
  assert.ok(Math.abs((c.previous ?? 0) - ((336.94 / 324.8 - 1) * 100)) < 1e-6)

  const feed = new EconomicIndicatorsFeed(new AbortController().signal, async input => {
    const u = String(input)
    if (u.includes('stats.gov.cn')) return new Response('<rss><channel><item><title>2026年11月中国采购经理指数运行情况</title><description>制造业采购经理指数（PMI）为49.4%</description></item><item><title>2026年10月份居民消费价格同比上涨0.7%</title></item></channel></rss>')
    if (u.includes('api.bls.gov')) return new Response('Access Denied', { status: 403 })
    if (u.includes('id=PAYEMS')) return new Response(fredPayems)
    if (u.includes('id=CPIAUCNS')) return new Response(fredCpi)
    throw new Error('unexpected ' + u)
  }, () => Date.parse(fetched))
  const res = await feed.load()
  assert.deepEqual(res.unavailable, [])
  assert.equal(res.indicators.length, 4)
  assert.equal(res.indicators.find(i => i.id === 'payroll')?.sourceName, '圣路易斯联储 FRED')
  assert.equal(res.indicators.find(i => i.id === 'cpi')?.sourceUrl, 'https://fred.stlouisfed.org/series/CPIAUCNS')
})

test('NBS RSS shared single-flight cache deduplicates concurrent events & indicators fetches and isolates caller abort', async () => {
  let nbsCalls = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const xml = `<?xml version="1.0" encoding="utf-8"?><rss><channel>
    <item><title><![CDATA[2026年11月中国采购经理指数运行情况]]></title><link>https://www.stats.gov.cn/sj/zxfb/202611/t20261130_1965900.html</link><pubTime>2026-11-30 09:30:00</pubTime><description><![CDATA[2026年11月份，制造业采购经理指数（PMI）为49.4%，比上月下降0.4个百分点。${'补充说明。'.repeat(30)}]]></description></item>
    <item><title><![CDATA[2026年10月份居民消费价格同比上涨0.7%]]></title><link>https://www.stats.gov.cn/sj/zxfb/202611/t20261109_1965800.html</link><pubTime>2026-11-09 09:30:00</pubTime><description></description></item>
  </channel></rss>`
  let clock = Date.parse('2026-12-01T00:00:00Z')
  const sharedFetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.includes('stats.gov.cn')) {
      nbsCalls++
      await gate
      return new Response(xml)
    }
    return new Response('down', { status: 503 })
  }
  const eventsFeed = new MarketEventFeed(new AbortController().signal, sharedFetcher, () => clock)
  const econFeed = new EconomicIndicatorsFeed(new AbortController().signal, sharedFetcher, () => clock)

  const callerA = new AbortController()
  const pA = eventsFeed.load('cn', callerA.signal)
  const pB = econFeed.load()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(nbsCalls, 1, 'concurrent events + indicators share a single NBS RSS fetch')

  // Aborting caller A must reject caller A without aborting caller B's shared fetch
  callerA.abort()
  await assert.rejects(pA, { name: 'AbortError' })
  release()
  const econRes = await pB
  assert.equal(econRes.indicators.find(i => i.id === 'cn_pmi')?.value, 49.4)
  assert.equal(nbsCalls, 1)

  // Sequential events call within 15 min TTL hits shared NBS XML cache (0 extra fetch)
  const evRes = await eventsFeed.load('cn')
  assert.equal(evRes.events.length, 2)
  assert.equal(nbsCalls, 1)

  // After 15 min TTL expires, a new MarketEventFeed fetches fresh XML
  clock += 15 * 60_000 + 1000
  const freshEventsFeed = new MarketEventFeed(new AbortController().signal, sharedFetcher, () => clock)
  const evRes2 = await freshEventsFeed.load('cn')
  assert.equal(evRes2.events.length, 2)
  assert.equal(nbsCalls, 2)
})
