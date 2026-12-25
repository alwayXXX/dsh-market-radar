import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { defaultConfig, instrumentFor } from '../src/config.ts'
import { RadarEngine } from '../src/engine.ts'
import { registerMarketRadarTool } from '../src/agent-tool.ts'

test('market_radar_query agent tool registers cleanly, serves watchlist/quote/events, and respects hideHoldings', async t => {
  const now = Date.parse('2026-12-04T06:00:30Z')
  const cfg = defaultConfig()
  cfg.instruments[0] = { ...cfg.instruments[0], costPrice: 3500, shares: 2 }
  const engine = new RadarEngine(
    { async load() { return { config: cfg } }, async save() {} },
    {
      quotes: async items => items.map(item => ({
        instrument: item,
        price: item.id === 'gold:XAU' ? 3650 : item.id === 'gold:AU9999' ? 850 : 100,
        previousClose: 99,
        change: 1,
        changePercent: 1,
        source: 'test',
        asOf: new Date(now).toISOString(),
        receivedAt: new Date(now).toISOString(),
        status: 'live' as const,
      })),
      series: async () => [{ time: now - 60_000, price: 320 }, { time: now, price: 334.4 }],
      history: async () => ({ points: [{ time: now - 86_400_000, price: 330 }, { time: now, price: 334.4 }], source: '腾讯财经', granularity: 'daily' }),
      getUsdCnh: () => ({ rate: 7.2, asOf: new Date(now).toISOString() }),
    },
    () => now,
  )
  t.after(() => engine.dispose())
  await engine.refresh(true)

  const registered = new Map<string, {
    execute: (args: Record<string, unknown>, exec?: { signal?: AbortSignal }) => Promise<{ markdown: string }>
    presentCall?: (args: Record<string, unknown>) => { card: string; title: string; kind: string }
  }>()
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ;(ctx as Context & { tools?: unknown }).tools = {
    register(spec: { name: string; execute: (args: Record<string, unknown>, exec?: { signal?: AbortSignal }) => Promise<{ markdown: string }>; presentCall?: (args: Record<string, unknown>) => { card: string; title: string; kind: string } }) {
      registered.set(spec.name, spec)
      return () => { registered.delete(spec.name) }
    },
  }
  ctx.provide('tools')
  registerMarketRadarTool(ctx, engine)
  await new Promise(resolve => setImmediate(resolve))

  const tool = registered.get('market_radar_query')
  assert.ok(tool, 'market_radar_query tool should register when tools service exists')
  assert.equal(tool.presentCall?.({ action: 'watchlist' }).kind, 'read')

  const watchRes = await tool.execute({ action: 'watchlist' })
  assert.match(watchRes.markdown, /国际现货金/)
  assert.match(watchRes.markdown, /黄金内外盘价差/)
  assert.match(watchRes.markdown, /持仓参考：成本 3500/)

  const nextCfg = (await engine.snapshot()).config
  nextCfg.hideHoldings = true
  await engine.save(nextCfg)
  const hiddenWatch = await tool.execute({ action: 'watchlist' })
  assert.doesNotMatch(hiddenWatch.markdown, /持仓参考|3500/)

  const quoteRes = await tool.execute({ action: 'quote', market: 'hk', symbol: '700', range: '1m' })
  assert.match(quoteRes.markdown, /hk00700/)
  assert.match(quoteRes.markdown, /走势区间（1m/)

  ;(engine as unknown as { economicIndicators: typeof engine.economicIndicators }).economicIndicators = async () => ({
    indicators: [
      { id: 'cn_pmi', period: '2026-11', value: 49.4, previous: 49.8, history: [], fetchedAt: '2026-12-06T00:00:00Z' },
      { id: 'cn_cpi', period: '2026-10', value: 0.7, previous: 0, history: [], fetchedAt: '2026-12-06T00:00:00Z' },
    ],
    unavailable: [],
  })
  ;(engine as unknown as { marketEvents: typeof engine.marketEvents }).marketEvents = async () => ({ events: [], unavailable: [] })
  const eventsRes = await tool.execute({ action: 'events', market: 'cn' })
  assert.match(eventsRes.markdown, /中国制造业 PMI/)
  assert.match(eventsRes.markdown, /中国 CPI 同比/)

  const nextBack = (await engine.snapshot()).config
  nextBack.hideHoldings = false
  nextBack.groups = [{ id: 'g-core', name: '核心持仓' }]
  nextBack.instruments[0] = { ...nextBack.instruments[0], groupId: 'g-core' }
  await engine.save(nextBack)
  await engine.refresh(true)
  const briefFull = await tool.execute({ action: 'briefing', mode: 'premarket', groupId: 'g-core', compareRange: '1m' })
  assert.match(briefFull.markdown, /盘前晨报上下文（核心持仓/)
  assert.match(briefFull.markdown, /区间强弱对比（1m）/)
  assert.match(briefFull.markdown, /多币种持仓汇总/)

  const hideAgain = (await engine.snapshot()).config
  hideAgain.hideHoldings = true
  await engine.save(hideAgain)
  const briefHidden = await tool.execute({ action: 'briefing', mode: 'postmarket' })
  assert.match(briefHidden.markdown, /盘后复盘上下文（全部自选/)
  assert.doesNotMatch(briefHidden.markdown, /多币种持仓汇总|持仓参考|3500/)

  // alerts action: returns configured rules and recent triggers without leaking holdings
  const withAlertCfg = (await engine.snapshot()).config
  withAlertCfg.alerts = [{ id: 'r-xau', instrumentId: 'gold:XAU', kind: 'above', value: 3800, enabled: true, cooldownMinutes: 15, once: true }]
  withAlertCfg.instruments.push(
    instrumentFor('hk', '00700'),
    instrumentFor('us', 'AAPL'),
    instrumentFor('fx', 'DXY'),
    instrumentFor('fx', 'US10Y'),
  )
  await engine.save(withAlertCfg)
  const alertsRes = await tool.execute({ action: 'alerts' })
  assert.match(alertsRes.markdown, /提醒规则（共 1 条，启用 1 条）/)
  assert.match(alertsRes.markdown, /价格 ≥ 3800.*一次性/)
  assert.doesNotMatch(alertsRes.markdown, /3500|持仓参考/)

  // briefing compareRange truncation note when watchlist > 6 items
  const truncatedBrief = await tool.execute({ action: 'briefing', mode: 'overview', compareRange: '1m' })
  assert.match(truncatedBrief.markdown, /共 8 只标的.*已省略其余 2 只/)

  // exec.signal cancellation propagation
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(() => tool.execute({ action: 'watchlist' }, { signal: aborted.signal }), { name: 'AbortError' })

  await assert.rejects(() => tool.execute({ action: 'bad' as never }), /无效的 action/)
  await ctx.fiber.dispose()
  assert.equal(registered.has('market_radar_query'), false)
})
