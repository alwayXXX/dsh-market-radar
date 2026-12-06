import type { Context } from '@deepseek-ai/cordis'
import type { RadarEngine } from './engine.ts'
import { formatPercent, formatPrice, formatQuoteTime, snapshotText } from './snapshot.ts'
import type { ChartRange, Market, MarketEventsResult, EconomicIndicatorsResult } from './types.ts'

interface HostToolContext extends Context {
  tools?: {
    register(spec: {
      name: string
      description: string
      parameters: Record<string, unknown>
      output: {
        schema: Record<string, unknown>
        render: (args: unknown, value: { markdown: string }) => { type: 'text'; text: string }[]
      }
      execute: (args: Record<string, unknown>) => Promise<{ markdown: string }>
      presentCall?: (args: Record<string, unknown>) => { card: string; title: string; kind: string; rawInput?: string }
    }): () => void
  }
}

const VALID_MARKETS = new Set<Market>(['gold', 'cn', 'hk', 'us', 'fx'])
const VALID_RANGES = new Set<ChartRange>(['1d', '5d', '1m', '6m', 'ytd', '1y', '5y', 'max'])

function formatSeriesSummary(series: { points: { time: number; price: number }[]; range: ChartRange; source: string; note?: string; error?: string }, market: Market): string {
  if (!series.points.length) return `走势（${series.range}）：暂无可用数据${series.error ? `（${series.error}）` : ''}`
  const first = series.points[0]
  const last = series.points[series.points.length - 1]
  let high = -Infinity
  let low = Infinity
  for (const p of series.points) {
    if (p.price > high) high = p.price
    if (p.price < low) low = p.price
  }
  const spanPct = (last.price - first.price) / first.price * 100
  const zone = market === 'us' ? 'America/New_York' : 'Asia/Shanghai'
  const fmt = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return `走势区间（${series.range}，${series.points.length} 点，来源 ${series.source}）：${fmt.format(first.time)} 至 ${fmt.format(last.time)}，区间涨跌 ${formatPercent(spanPct)}，最高 ${formatPrice(high)}，最低 ${formatPrice(low)}${series.note ? `（${series.note}）` : ''}`
}

function formatEventsMarkdown(market: Market, eventsResult?: MarketEventsResult, economicResult?: EconomicIndicatorsResult): string {
  const sections: string[] = []
  if (eventsResult) {
    const lines = eventsResult.events.map(e => `- [${e.kind === 'scheduled' ? '计划发布' : '已发布'}] ${e.title}（${new Date(e.at).toISOString()} · 来源 ${e.source} · ${e.url}）`)
    if (eventsResult.unavailable.length) lines.push(`- 不可用数据源：${eventsResult.unavailable.join('、')}`)
    sections.push(`### ${market === 'cn' ? 'A 股宏观数据发布（国家统计局）' : '美联储与美国 CPI 事件'}\n${lines.length ? lines.join('\n') : '- 近期暂无可显示事件'}`)
  }
  if (economicResult) {
    const labels: Record<string, string> = {
      cn_pmi: '中国制造业 PMI（%）',
      cn_cpi: '中国 CPI 同比（%）',
      payroll: '美国非农就业变化（万人）',
      cpi: '美国 CPI 同比（%）',
    }
    const lines = economicResult.indicators.map(ind => {
      const label = labels[ind.id] ?? ind.id
      return `- ${label}（${ind.period}）：${ind.value === null ? '暂无' : ind.value}，前值 ${ind.previous === null ? '暂无' : ind.previous}（获取于 ${ind.fetchedAt}）`
    })
    if (economicResult.unavailable.length) lines.push(`- 不可用指标：${economicResult.unavailable.join('、')}`)
    sections.push(`### 美国宏观经济指标（BLS）\n${lines.join('\n')}`)
  }
  return sections.join('\n\n') || '暂无市场事件与经济数据。'
}

export async function executeMarketRadarTool(engine: RadarEngine, args: Record<string, unknown>): Promise<{ markdown: string }> {
  const action = args.action
  if (action === 'watchlist') {
    const snap = await engine.snapshot()
    const quotes = snap.config.instruments.flatMap(i => snap.quotes[i.id] ? [snap.quotes[i.id]] : [])
    const missing = snap.config.instruments.filter(i => !snap.quotes[i.id]).map(i => `${i.name}（${i.symbol}）${snap.errors?.[i.id] ? `：${snap.errors[i.id]}` : '：等待报价'}`)
    const base = quotes.length
      ? snapshotText(quotes, { goldSpread: snap.goldSpread, hideHoldings: snap.config.hideHoldings })
      : '当前自选暂无有效报价。'
    const unread = snap.alerts.filter(a => !a.read)
    const parts = [base]
    if (missing.length) parts.push(`暂无有效报价标的：\n${missing.map(m => `- ${m}`).join('\n')}`)
    if (unread.length) parts.push(`未读提醒（${unread.length}）：\n${unread.slice(0, 5).map(a => `- ${a.text}`).join('\n')}`)
    return { markdown: parts.join('\n\n') }
  }

  if (action === 'quote') {
    const market = args.market as Market
    const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : ''
    if (!VALID_MARKETS.has(market) || !symbol) throw new Error('查询单个标的报价时需提供有效的 market 与 symbol')
    const range = typeof args.range === 'string' ? args.range as ChartRange : undefined
    if (range !== undefined && !VALID_RANGES.has(range)) throw new Error('不支持的走势时间范围')
    const snap = await engine.snapshot()
    const { quote, series } = await engine.queryInstrument(market, symbol, range)
    const lines = [snapshotText([quote], { goldSpread: quote.instrument.market === 'gold' ? snap.goldSpread : undefined, hideHoldings: snap.config.hideHoldings })]
    const timeLabel = formatQuoteTime(quote.instrument, quote.asOf)
    if (timeLabel) lines.push(`源站本地时间：${timeLabel}`)
    if (series) lines.push(formatSeriesSummary(series, market))
    return { markdown: lines.join('\n\n') }
  }

  if (action === 'events') {
    const market = (VALID_MARKETS.has(args.market as Market) ? args.market : 'us') as Market
    const [eventsRes, econRes] = await Promise.allSettled([engine.marketEvents(market), engine.economicIndicators()])
    const eventsResult = eventsRes.status === 'fulfilled' ? eventsRes.value : undefined
    const economicResult = econRes.status === 'fulfilled' ? econRes.value : undefined
    if (!eventsResult && !economicResult) throw new Error('暂时无法读取市场事件与经济数据')
    return { markdown: formatEventsMarkdown(market, eventsResult, economicResult) }
  }

  throw new Error('无效的 action，应为 watchlist、quote 或 events')
}

export function registerMarketRadarTool(ctx: Context, engine: RadarEngine): void {
  ctx.inject(['tools'], child => {
    const host = child as HostToolContext
    if (!host.tools || typeof host.tools.register !== 'function') return
    host.effect(() => host.tools!.register({
      name: 'market_radar_query',
      description: 'Read live or cached watchlist quotes, gold domestic/international spread (Au99.99 vs XAU), single symbol quotes and chart summaries (gold/cn/hk/us/fx), and official NBS/Fed/BLS market events and macro indicators from Market Radar without modifying user settings.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['watchlist', 'quote', 'events'], description: 'Query type: watchlist summary, single symbol quote/chart, or official market events & macro indicators.' },
          market: { type: 'string', enum: ['gold', 'cn', 'hk', 'us', 'fx'], description: 'Market identifier (required for quote; defaults to us for events).' },
          symbol: { type: 'string', maxLength: 40, description: 'Instrument symbol when action=quote (e.g. XAU, AU9999, sh600519, 00700, hkHSI, AAPL, .INX, USDCNH).' },
          range: { type: 'string', enum: ['1d', '5d', '1m', '6m', 'ytd', '1y', '5y', 'max'], description: 'Optional chart range summary when action=quote.' },
        },
        required: ['action'],
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { markdown: { type: 'string' } }, required: ['markdown'] },
        render: (_args, value) => [{ type: 'text', text: value.markdown }],
      },
      presentCall(args) {
        const raw = args?.symbol ? `${String(args.market ?? '')} ${String(args.symbol)}`.trim() : String(args?.action ?? 'watchlist')
        return { card: 'generic', title: '查询行情雷达', kind: 'read', rawInput: raw }
      },
      execute: args => executeMarketRadarTool(engine, args),
    }), 'market-radar agent query tool')
  })
}
