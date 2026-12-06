import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { instrumentFor } from '../src/config.ts'
import { RadarEngine } from '../src/engine.ts'
import { PublicMarketProvider } from '../src/providers.ts'
import { FileConfigStore } from '../src/storage.ts'
import { executeMarketRadarTool } from '../src/agent-tool.ts'
import { parseBlsIndicator, parseNbsEconomicIndicators } from '../src/economic-indicators.ts'
import { parseFedAnnouncements, parseNbsReleases } from '../src/market-events.ts'
import { computePortfolioSummary, quoteStatusText } from '../src/snapshot.ts'

test('0.3.0 end-to-end offline replay gate across all 5 markets, v1->v2 migration, holidays, failover, portfolio & briefing 2.0', async t => {
  const parent = join(process.cwd(), '.fixture')
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, 'replay-'))
  const cfgPath = join(dir, 'config.json')
  const xau = instrumentFor('gold', 'XAU')
  const au = instrumentFor('gold', 'AU9999')
  const hk = instrumentFor('hk', '00700')
  const us = instrumentFor('us', 'AAPL')
  const tnx = instrumentFor('fx', 'US10Y')
  const dxy = instrumentFor('fx', 'DXY')

  await writeFile(cfgPath, JSON.stringify({
    version: 1,
    revision: 4,
    instruments: [
      { ...xau, costPrice: 3500, shares: 1 },
      { ...au, costPrice: 800, shares: 10 },
      { ...hk, costPrice: 300, shares: 100 },
      us,
      tnx,
      dxy,
    ],
    pinned: [xau.id, hk.id, tnx.id],
    alerts: [{ id: 'once-tnx', instrumentId: tnx.id, kind: 'above', value: 4.5, enabled: true, cooldownMinutes: 5, once: true }],
    hidden: false,
    colorMode: 'red-up',
    showSparklines: true,
    portfolioCurrency: 'CNY',
  }))

  let clock = Date.parse('2026-12-04T06:00:00Z')
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.includes('hq.sinajs.cn/list=hf_XAU')) {
      return new Response([
        'var hq_str_hf_XAU="3650,0,3650,3651,3660,3640,14:00:00,3620,3610,0,0,0,2026-12-04,伦敦金";',
        'var hq_str_gds_AU9999="850,0,849,850,855,845,14:00:00,845,840,0,0,0,2026-12-04,沪金99";',
        'var hq_str_fx_susdcnh="14:00:00,7.2000,7.2010,7.2000,0,7.1900,7.2100,7.1800,7.2000,离岸人民币,0,0,0,,,, ,2026-12-04";',
        'var hq_str_fx_shkdcny="14:00:00,0.9000,0.9000,0.9000,0,0.9000,0.9000,0.9000,0.9000,港元兑人民币,0,0,0,,,, ,2026-12-04";',
      ].join(''))
    }
    if (url.includes('qt.gtimg.cn')) return new Response('down', { status: 503 })
    if (url.includes('hq.sinajs.cn/list=hk00700')) {
      return new Response('var hq_str_hk00700="TENCENT,腾讯控股,339,341,346,334,334.6,' + Array(10).fill('0').join(',') + ',2026/12/04,14:00:00";')
    }
    if (url.includes('hq.sinajs.cn/list=gb_aapl')) {
      return new Response('var hq_str_gb_aapl="苹果,345.87,-0.28,2026-12-05 09:16:07,' + Array(22).fill('0').join(',') + ',346.85";')
    }
    if (url.includes('DX-Y.NYB')) return new Response('down', { status: 503 })
    if (url.includes('hq.sinajs.cn/list=DINIW')) {
      return new Response('var hq_str_DINIW="14:00:00,104.95,104.95,105.0,0,104.9,105.1,104.7,104.95,美元指数,2026-12-04";')
    }
    if (url.includes('%5ETNX')) {
      return new Response(JSON.stringify({
        chart: { result: [{ meta: { symbol: '^TNX', currency: 'USD', exchangeTimezoneName: 'America/Chicago', dataGranularity: '5m', regularMarketPrice: 5.02, chartPreviousClose: 5.07, regularMarketTime: Math.floor(clock / 1000) }, timestamp: [Math.floor(clock / 1000)], indicators: { quote: [{ close: [5.02] }] } }] },
      }))
    }
    throw new Error('unexpected url: ' + url)
  }

  const store = new FileConfigStore(cfgPath)
  const provider = new PublicMarketProvider(fetcher, () => clock)
  const engine = new RadarEngine(store, provider, () => clock)
  t.after(async () => { engine.dispose(); await rm(dir, { recursive: true, force: true }) })

  // Stub offline macro indicators & official events so replay gate never touches external network
  const nbsXml = `<rss><channel>
    <item><title><![CDATA[2026年11月中国采购经理指数运行情况]]></title><link>https://www.stats.gov.cn/sj/zxfb/202611/t_pmi.html</link><pubDate>Sun, 30 Nov 2026 09:30:00 +0800</pubDate><description><![CDATA[制造业采购经理指数（PMI）为49.4%，比上月下降0.4个百分点。]]></description></item>
    <item><title><![CDATA[2026年10月份居民消费价格同比上涨0.7%]]></title><link>https://www.stats.gov.cn/sj/zxfb/202611/t_cpi.html</link><pubDate>Sat, 09 Nov 2026 09:30:00 +0800</pubDate><description><![CDATA[2026年10月份全国居民消费价格同比上涨0.7%。]]></description></item>
  </channel></rss>`
  const fedXml = `<rss><channel><item><title>Federal Reserve issues FOMC statement</title><link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm</link><pubDate>Thu, 12 Nov 2026 19:00:00 GMT</pubDate></item></channel></rss>`
  const blsPayroll = JSON.stringify({ status: 'REQUEST_SUCCEEDED', Results: { series: [{ seriesID: 'CES0000000001', data: [{ year: '2026', period: 'M10', value: '159293' }, { year: '2026', period: 'M09', value: '159128' }] }] } })
  const nbsParsed = parseNbsEconomicIndicators(nbsXml, '2026-12-04T06:00:00.000Z')
  const blsParsed = parseBlsIndicator(blsPayroll, 'payroll', '2026-12-04T06:00:00.000Z')
  engine.economicIndicators = async () => ({
    indicators: [nbsParsed.cn_pmi!, nbsParsed.cn_cpi!, blsParsed],
    unavailable: [],
  })
  engine.marketEvents = async market => ({
    events: market === 'cn' ? parseNbsReleases(nbsXml).events : parseFedAnnouncements(fedXml),
    unavailable: [],
  })

  const snap1 = await engine.refresh(true)
  assert.equal(snap1.config.version, 2)
  assert.equal(JSON.parse(await readFile(`${cfgPath}.v1-backup`, 'utf8')).version, 1)
  assert.ok(snap1.goldSpread)
  assert.equal(snap1.fxRates?.hkdCny, 0.9)
  assert.equal(snap1.quotes[hk.id].source, '新浪财经（备用源）')
  assert.equal(snap1.quotes[dxy.id].source, '新浪财经（备用源）')
  assert.equal(snap1.quotes[tnx.id].price, 5.02)

  const pf = computePortfolioSummary(snap1.config.instruments, snap1.quotes, 'CNY', snap1.fxRates)!
  assert.equal(pf.count, 3)
  assert.ok(Math.abs(pf.totalMarketValue - (3650 * 7.2 + 850 * 10 + 334.6 * 100 * 0.9)) < 1e-4)

  const brief = await executeMarketRadarTool(engine, { action: 'briefing', mode: 'overview' })
  assert.match(brief.markdown, /跨市场投研总览/)
  assert.match(brief.markdown, /中国制造业 PMI/)
  assert.match(brief.markdown, /中国 CPI 同比/)
  assert.match(brief.markdown, /美国非农就业变化/)
  assert.match(brief.markdown, /多币种持仓汇总（CNY）/)
  assert.match(brief.markdown, /数据源健康状态/)

  const next = await engine.snapshot()
  next.config.hideHoldings = true
  await engine.save(next.config)
  const redactedBrief = await executeMarketRadarTool(engine, { action: 'briefing', mode: 'premarket' })
  assert.doesNotMatch(redactedBrief.markdown, /多币种持仓汇总|持仓参考|3500/)

  assert.equal(quoteStatusText({ ...snap1.quotes[us.id], status: 'closed', closedReason: 'holiday' }), '节假日休市')
})
