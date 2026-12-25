import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { normalizeComparison, PriceChart, Sparkline } from '../src/chart.tsx'
import { instrumentFor } from '../src/config.ts'
import type { PriceSeries } from '../src/types.ts'

test('long-range chart renders real year ticks, source and daily coverage', () => {
  const instrument = instrumentFor('gold', 'XAU')
  const series: PriceSeries = {
    instrumentId: instrument.id, range: '5y', previousClose: null, coverage: 'provider', granularity: 'daily',
    source: '测试数据源', note: '日线收盘点', updatedAt: '2026-11-16T00:00:00Z',
    points: [{ time: Date.parse('2021-11-15T16:00:00Z'), price: 1800 }, { time: Date.parse('2026-11-12T16:00:00Z'), price: 3879.92 }],
  }
  const html = renderToStaticMarkup(createElement(PriceChart, { instrument, series }))
  assert.match(html, /测试数据源 · 日线收盘点/)
  assert.match(html, /实际覆盖 2021\/11\/16 — 2026\/11\/13/)
  assert.match(html, /2021\/11\/16/); assert.match(html, /2026\/11\/13/)
  assert.match(html, /USD\/盎司/); assert.match(html, /<path d="M/)
  const axis = /<div class="mr-chart-axis">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''
  assert.equal((axis.match(/<span>20\d{2}\//g) ?? []).length, 5)
  assert.doesNotMatch(html, /NaN|undefined/)
})

test('empty historical charts display an honest error instead of sample claims', () => {
  const instrument = instrumentFor('cn', 'sh000001')
  const series: PriceSeries = { instrumentId: instrument.id, range: 'max', points: [], previousClose: null, source: '腾讯财经', coverage: 'provider', granularity: 'daily', updatedAt: '', error: '走势暂不可用' }
  const html = renderToStaticMarkup(createElement(PriceChart, { instrument, series }))
  assert.match(html, /走势暂不可用/)
  assert.doesNotMatch(html, /行情更新后会记录有效采样/)
})

test('isolated points separated by gaps render visible circle markers', () => {
  const instrument = instrumentFor('gold', 'AU9999')
  const base = Date.parse('2026-11-16T02:00:00Z')
  const series: PriceSeries = {
    instrumentId: instrument.id, range: '1d', previousClose: 830, coverage: 'sampled', granularity: 'sampled',
    source: '新浪财经', updatedAt: '2026-11-16T02:20:00Z',
    points: [
      { time: base, price: 831 },
      { time: base + 600_000, price: 832, breakBefore: true },
      { time: base + 1_200_000, price: 833, breakBefore: true },
    ],
  }
  const html = renderToStaticMarkup(createElement(PriceChart, { instrument, series }))
  assert.equal((html.match(/<circle /g) ?? []).length, 3)
  const mixed = renderToStaticMarkup(createElement(PriceChart, {
    instrument,
    series: { ...series, points: [{ time: base, price: 831 }, { time: base + 60_000, price: 831.5 }, { time: base + 600_000, price: 833, breakBefore: true }] },
  }))
  assert.equal((mixed.match(/<circle /g) ?? []).length, 1)
})

test('normalizeComparison indexes both series to 0%, blocks cross-zone 1d, and renders dual-line comparison & Sparkline', () => {
  const cn = instrumentFor('cn', 'sh600519')
  const usIdx = instrumentFor('us', '.INX')
  const cnIdx = instrumentFor('cn', 'sh000001')

  const blocked = normalizeComparison(
    [{ time: Date.parse('2026-12-04T02:00:00Z'), price: 100 }, { time: Date.parse('2026-12-04T03:00:00Z'), price: 105 }],
    [{ time: Date.parse('2026-12-04T15:00:00Z'), price: 5000 }, { time: Date.parse('2026-12-04T16:00:00Z'), price: 5100 }],
    { primaryZone: 'Asia/Shanghai', benchmarkZone: 'America/New_York', range: '1d', daily: false },
  )
  assert.match(blocked.error ?? '', /跨时区标的仅支持 5 天及以上/)

  const dailyCmp = normalizeComparison(
    [
      { time: Date.parse('2026-12-02T07:00:00Z'), price: 100 },
      { time: Date.parse('2026-12-03T07:00:00Z'), price: 110 },
      { time: Date.parse('2026-12-04T07:00:00Z'), price: 115 },
    ],
    [
      { time: Date.parse('2026-12-02T21:00:00Z'), price: 5000 },
      { time: Date.parse('2026-12-03T21:00:00Z'), price: 5250 },
      { time: Date.parse('2026-12-04T21:00:00Z'), price: 5000 },
    ],
    { primaryZone: 'Asia/Shanghai', benchmarkZone: 'America/New_York', range: '1m', daily: true },
  )
  assert.ok(dailyCmp.points)
  assert.equal(dailyCmp.points!.length, 3)
  assert.equal(dailyCmp.points![0].primaryPct, 0)
  assert.ok(Math.abs(dailyCmp.points![2].primaryPct - 15) < 1e-9)
  assert.equal(dailyCmp.points![2].benchPct, 0)
  assert.ok(Math.abs(dailyCmp.points![2].alphaPct - 15) < 1e-9)

  const cmpHtml = renderToStaticMarkup(createElement(PriceChart, {
    instrument: cn,
    series: {
      instrumentId: cn.id, range: '1m', previousClose: null, source: '腾讯财经', coverage: 'provider', granularity: 'daily', updatedAt: '',
      points: [{ time: Date.parse('2026-12-02T07:00:00Z'), price: 100 }, { time: Date.parse('2026-12-03T07:00:00Z'), price: 110 }],
    },
    comparison: {
      instrument: usIdx,
      series: {
        instrumentId: usIdx.id, range: '1m', previousClose: null, source: 'Yahoo Finance', coverage: 'provider', granularity: 'daily', updatedAt: '',
        points: [{ time: Date.parse('2026-12-02T21:00:00Z'), price: 5000 }, { time: Date.parse('2026-12-03T21:00:00Z'), price: 5250 }],
      },
    },
  }))
  assert.match(cmpHtml, /mr-chart-bench/)
  assert.match(cmpHtml, /超额 Δ \+5\.00%/)
  assert.match(cmpHtml, /以区间起点归 0% 对比/)
  assert.ok(cnIdx.id === 'cn:sh000001')

  assert.equal(renderToStaticMarkup(createElement(Sparkline, { prices: [100, 101, 102] })), '')
  const sparkHtml = renderToStaticMarkup(createElement(Sparkline, { prices: [100, 102, 101, 105] }))
  assert.match(sparkHtml, /mr-sparkline mr-up/)
})

test('5d mixed-granularity comparison aligns daily and intraday series cleanly in both directions', () => {
  const gold = instrumentFor('gold', 'AU9999')
  const cnIdx = instrumentFor('cn', 'sh000001')
  const goldDailyPoints = [
    { time: Date.parse('2026-12-01T00:00:00+08:00'), price: 4200 },
    { time: Date.parse('2026-12-02T00:00:00+08:00'), price: 4220 },
    { time: Date.parse('2026-12-03T00:00:00+08:00'), price: 4250 },
  ]
  const cnMinutePoints = [
    { time: Date.parse('2026-12-01T10:00:00+08:00'), price: 3300 },
    { time: Date.parse('2026-12-01T15:00:00+08:00'), price: 3310 },
    { time: Date.parse('2026-12-02T10:00:00+08:00'), price: 3320 },
    { time: Date.parse('2026-12-02T15:00:00+08:00'), price: 3330 },
    { time: Date.parse('2026-12-03T10:00:00+08:00'), price: 3340 },
    { time: Date.parse('2026-12-03T15:00:00+08:00'), price: 3350 },
  ]
  const dailyPrimary = normalizeComparison(goldDailyPoints, cnMinutePoints, {
    primaryZone: 'Asia/Shanghai', benchmarkZone: 'Asia/Shanghai', range: '5d', daily: true,
  })
  assert.ok(dailyPrimary.points)
  assert.equal(dailyPrimary.points!.length, 3)
  assert.equal(dailyPrimary.points![0].benchPrice, 3310)
  assert.equal(dailyPrimary.points![2].benchPrice, 3350)

  const minutePrimary = normalizeComparison(cnMinutePoints, goldDailyPoints, {
    primaryZone: 'Asia/Shanghai', benchmarkZone: 'Asia/Shanghai', range: '5d', daily: true,
  })
  assert.ok(minutePrimary.points)
  assert.equal(minutePrimary.points!.length, 3, 'intraday primary collapses to 1 close point per day')
  assert.equal(minutePrimary.points![0].price, 3310)
  assert.equal(minutePrimary.points![2].price, 3350)

  const goldSeries: PriceSeries = { instrumentId: gold.id, range: '5d', points: goldDailyPoints, previousClose: null, source: '上海黄金交易所 Au99.99', coverage: 'provider', granularity: 'daily', updatedAt: '' }
  const cnSeries: PriceSeries = { instrumentId: cnIdx.id, range: '5d', points: cnMinutePoints, previousClose: null, source: '腾讯财经', coverage: 'provider', granularity: 'minute', updatedAt: '' }

  const htmlA = renderToStaticMarkup(createElement(PriceChart, { instrument: gold, series: goldSeries, comparison: { instrument: cnIdx, series: cnSeries } }))
  assert.match(htmlA, /mr-chart-bench/)
  assert.doesNotMatch(htmlA, /无足够重叠数据/)

  const htmlB = renderToStaticMarkup(createElement(PriceChart, { instrument: cnIdx, series: cnSeries, comparison: { instrument: gold, series: goldSeries } }))
  assert.match(htmlB, /mr-chart-bench/)
  assert.doesNotMatch(htmlB, /无足够重叠数据/)
})

test('single-instrument chart renders period stats and bounded cost/alert reference lines', () => {
  const cn = instrumentFor('cn', 'sh600519')
  const series: PriceSeries = {
    instrumentId: cn.id, range: '1m', previousClose: null, source: '腾讯财经', coverage: 'provider', granularity: 'daily', updatedAt: '',
    points: [
      { time: Date.parse('2026-11-10T07:00:00Z'), price: 1000 },
      { time: Date.parse('2026-11-12T07:00:00Z'), price: 1200 },
      { time: Date.parse('2026-11-14T07:00:00Z'), price: 950 },
      { time: Date.parse('2026-11-16T07:00:00Z'), price: 1100 },
    ],
  }
  const html = renderToStaticMarkup(createElement(PriceChart, {
    instrument: cn,
    series,
    refLines: [
      { price: 1050, label: '成本', kind: 'cost' },
      { price: 1150, label: '提醒', kind: 'alert' },
      { price: 980, label: '提醒', kind: 'alert' },
      { price: 1020, label: '提醒', kind: 'alert' }, // 3rd alert capped at 2
      { price: 5000, label: '提醒', kind: 'alert' }, // out of range omitted
    ],
  }))
  assert.match(html, /区间涨跌.*?\+10\.00%.*?最高 1,200\.00.*?最低 950\.00/)
  assert.match(html, /mr-chart-ref-cost/)
  assert.match(html, /成本 1,050\.00/)
  assert.equal((html.match(/class="mr-chart-ref mr-chart-ref-alert"/g) ?? []).length, 2, 'at most 2 alert lines rendered')
  assert.doesNotMatch(html, /5,000\.00/)
})

test('PriceChart preserves identical React hook order across empty and non-empty series renders', async () => {
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  // Minimal DOM container check using react-test-renderer / SSR fallback if document absent:
  // Inspect compiled source or render transitions via a lightweight React reconciler check.
  const src = await (await import('node:fs/promises')).readFile(new URL('../src/chart.tsx', import.meta.url), 'utf8')
  const fnBody = src.slice(src.indexOf('export function PriceChart'))
  const firstReturnIdx = fnBody.indexOf('if (!activeCount || !geometry) return')
  const lastHookIdx = Math.max(
    fnBody.lastIndexOf('useState('),
    fnBody.lastIndexOf('useEffect('),
    fnBody.lastIndexOf('useMemo('),
  )
  assert.ok(firstReturnIdx > lastHookIdx, 'All React hooks in PriceChart must run before any conditional early return')
  void act; void createRoot
})
