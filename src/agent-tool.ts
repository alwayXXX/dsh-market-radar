import type { Context } from '@deepseek-ai/cordis'
import type { RadarEngine } from './engine.ts'
import { computePortfolioSummary, displayZone, formatMoney, formatPercent, formatPrice, formatQuoteTime, snapshotText } from './snapshot.ts'
import type { ChartRange, Instrument, Market, MarketEventsResult, EconomicIndicatorsResult } from './types.ts'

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
      execute: (args: Record<string, unknown>, exec?: { signal?: AbortSignal }) => Promise<{ markdown: string }>
      presentCall?: (args: Record<string, unknown>) => { card: string; title: string; kind: string; rawInput?: string }
    }): () => void
  }
}

const VALID_MARKETS = new Set<Market>(['gold', 'cn', 'hk', 'us', 'fx'])
const VALID_RANGES = new Set<ChartRange>(['1d', '5d', '1m', '6m', 'ytd', '1y', '5y', 'max'])

function formatSeriesSummary(series: { points: { time: number; price: number }[]; range: ChartRange; source: string; note?: string; error?: string }, instrument: Instrument): string {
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
  const zone = displayZone(instrument)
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
      const num = (v: number | null) => v === null ? '暂无' : Number(v.toFixed(2)).toString()
      return `- ${label}（${ind.period}）：${num(ind.value)}，前值 ${num(ind.previous)}（获取于 ${ind.fetchedAt}）`
    })
    if (economicResult.unavailable.length) lines.push(`- 不可用指标：${economicResult.unavailable.join('、')}`)
    sections.push(`### 中美宏观经济指标（国家统计局 / BLS）\n${lines.join('\n')}`)
  }
  return sections.join('\n\n') || '暂无市场事件与经济数据。'
}

export async function executeMarketRadarTool(engine: RadarEngine, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ markdown: string }> {
  signal?.throwIfAborted()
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

  if (action === 'alerts') {
    const snap = await engine.snapshot()
    const rules = snap.config.alerts
    const enabledCount = rules.filter(r => r.enabled).length
    const ruleLines = rules.map(rule => {
      const inst = snap.config.instruments.find(i => i.id === rule.instrumentId)
      const label = inst ? `${inst.name}（${inst.symbol}）` : rule.instrumentId
      const cond = rule.kind === 'above' ? `价格 ≥ ${rule.value}`
        : rule.kind === 'below' ? `价格 ≤ ${rule.value}`
        : rule.kind === 'move_up' ? `当日涨幅 ≥ +${rule.value}%`
        : rule.kind === 'move_down' ? `当日跌幅 ≥ -${rule.value}%`
        : rule.kind === 'spread_above' ? `沪金价差 ≥ ${rule.value >= 0 ? '+' : ''}${rule.value} 元/克`
        : rule.kind === 'spread_below' ? `沪金价差 ≤ ${rule.value >= 0 ? '+' : ''}${rule.value} 元/克`
        : `|当日涨跌幅| ≥ ${rule.value}%`
      return `- [${rule.enabled ? '启用' : '已停用'}] ${label}：${cond}（冷却 ${rule.cooldownMinutes} 分钟${rule.once ? '，一次性' : ''}）`
    })
    const unreadCount = snap.alerts.filter(a => !a.read).length
    const alertLines = snap.alerts.map(a => `- [${a.read ? '已读' : '未读'}] ${a.text}（${a.at}）`)
    const sections = [
      `### 提醒规则（共 ${rules.length} 条，启用 ${enabledCount} 条）\n${ruleLines.length ? ruleLines.join('\n') : '- 尚未设置提醒规则'}`,
      `### 最近触发提醒（共 ${snap.alerts.length} 条，未读 ${unreadCount} 条）\n${alertLines.length ? alertLines.join('\n') : '- 近期暂无触发提醒'}`,
    ]
    return { markdown: sections.join('\n\n') }
  }

  if (action === 'quote') {
    const market = args.market as Market
    const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : ''
    if (!VALID_MARKETS.has(market) || !symbol) throw new Error('查询单个标的报价时需提供有效的 market 与 symbol')
    const range = typeof args.range === 'string' ? args.range as ChartRange : undefined
    if (range !== undefined && !VALID_RANGES.has(range)) throw new Error('不支持的走势时间范围')
    const snap = await engine.snapshot()
    const { quote, series } = await engine.queryInstrument(market, symbol, range, signal)
    const lines = [snapshotText([quote], { goldSpread: quote.instrument.market === 'gold' ? snap.goldSpread : undefined, hideHoldings: snap.config.hideHoldings })]
    const timeLabel = formatQuoteTime(quote.instrument, quote.asOf)
    if (timeLabel) lines.push(`源站本地时间：${timeLabel}`)
    if (series) lines.push(formatSeriesSummary(series, quote.instrument))
    return { markdown: lines.join('\n\n') }
  }

  if (action === 'events') {
    const market = (VALID_MARKETS.has(args.market as Market) ? args.market : 'us') as Market
    const [eventsRes, econRes] = await Promise.allSettled([engine.marketEvents(market, signal), engine.economicIndicators(signal)])
    signal?.throwIfAborted()
    const eventsResult = eventsRes.status === 'fulfilled' ? eventsRes.value : undefined
    const economicResult = econRes.status === 'fulfilled' ? econRes.value : undefined
    if (!eventsResult && !economicResult) throw new Error('暂时无法读取市场事件与经济数据')
    return { markdown: formatEventsMarkdown(market, eventsResult, economicResult) }
  }

  if (action === 'briefing') {
    const mode = args.mode === 'premarket' || args.mode === 'postmarket' ? args.mode : 'overview'
    const groupId = typeof args.groupId === 'string' && args.groupId.trim() ? args.groupId.trim() : undefined
    const compareRange = typeof args.compareRange === 'string' && VALID_RANGES.has(args.compareRange as ChartRange) ? args.compareRange as ChartRange : undefined
    const snap = await engine.snapshot()
    const targetInsts = groupId ? snap.config.instruments.filter(i => i.groupId === groupId) : snap.config.instruments
    const quotes = targetInsts.flatMap(i => snap.quotes[i.id] ? [snap.quotes[i.id]] : [])
    const groupName = groupId ? snap.config.groups.find(g => g.id === groupId)?.name ?? groupId : '全部自选'
    const header = `### ${mode === 'premarket' ? '盘前晨报上下文' : mode === 'postmarket' ? '盘后复盘上下文' : '跨市场投研总览'}（${groupName} · ${new Date().toISOString()}）`
    const sections: string[] = [header]
    sections.push(quotes.length ? snapshotText(quotes, { goldSpread: snap.goldSpread, hideHoldings: snap.config.hideHoldings }) : '当前范围暂无有效报价。')
    if (compareRange && targetInsts.length) {
      const subset = targetInsts.slice(0, 6)
      const omitted = targetInsts.length - subset.length
      const perfSettled = await Promise.allSettled(subset.map(i => engine.series(i.id, compareRange, signal)))
      signal?.throwIfAborted()
      const perfLines: string[] = []
      for (let idx = 0; idx < subset.length; idx++) {
        const res = perfSettled[idx]
        if (res.status !== 'fulfilled' || !res.value.points.length) continue
        const pts = res.value.points
        const span = (pts[pts.length - 1].price - pts[0].price) / pts[0].price * 100
        perfLines.push(`- ${subset[idx].name}（${subset[idx].symbol}）：${compareRange} 区间涨跌 ${formatPercent(span)}（${pts.length} 点，${res.value.source}）`)
      }
      if (perfLines.length) {
        if (omitted > 0) perfLines.push(`- 注：当前范围共 ${targetInsts.length} 只标的，区间强弱对比仅展示前 6 只，已省略其余 ${omitted} 只。`)
        sections.push(`### 区间强弱对比（${compareRange}）\n${perfLines.join('\n')}`)
      }
    }
    if (!snap.config.hideHoldings) {
      const portfolio = computePortfolioSummary(targetInsts, snap.quotes, snap.config.portfolioCurrency ?? 'CNY', snap.fxRates)
      if (portfolio && portfolio.count > 0) {
        const weights = portfolio.marketWeights.map(w => `${w.market}=${w.weightPercent.toFixed(1)}%`).join('，')
        sections.push(`### 多币种持仓汇总（${portfolio.baseCurrency}）\n- 估算总市值：${formatMoney(portfolio.totalMarketValue)} ${portfolio.baseCurrency}；累计浮盈：${portfolio.totalPnl >= 0 ? '+' : ''}${formatMoney(portfolio.totalPnl)} ${portfolio.baseCurrency}（${formatPercent(portfolio.totalReturnPercent)}）；市场权重：${weights || '—'}`)
      }
    }
    const [usEventsRes, cnEventsRes, econRes] = await Promise.allSettled([engine.marketEvents('us', signal), engine.marketEvents('cn', signal), engine.economicIndicators(signal)])
    signal?.throwIfAborted()
    const econ = econRes.status === 'fulfilled' ? econRes.value : undefined
    const usEv = usEventsRes.status === 'fulfilled' ? usEventsRes.value : undefined
    const cnEv = cnEventsRes.status === 'fulfilled' ? cnEventsRes.value : undefined
    if (econ) sections.push(formatEventsMarkdown('us', undefined, econ))
    if (cnEv?.events.length) sections.push(formatEventsMarkdown('cn', { events: cnEv.events.slice(0, 3), unavailable: cnEv.unavailable }))
    if (usEv?.events.length) sections.push(formatEventsMarkdown('us', { events: usEv.events.slice(0, 3), unavailable: usEv.unavailable }))
    if (snap.diagnostics?.length) {
      sections.push(`### 数据源健康状态\n${snap.diagnostics.map(d => `- ${d.market}: ${d.activeSource}（连续失败 ${d.consecutiveFailures}，切源 ${d.fallbackCount} 次${d.lastError ? `，最后错误：${d.lastError}` : ''}）`).join('\n')}`)
    }
    sections.push('> 以上数字均由行情雷达确定性计算并附来源时间，仅供投研参考，不构成投资建议或收益预测。')
    return { markdown: sections.join('\n\n') }
  }

  throw new Error('无效的 action，应为 watchlist、quote、events、briefing 或 alerts')
}

export function registerMarketRadarTool(ctx: Context, engine: RadarEngine): void {
  ctx.inject(['tools'], child => {
    const host = child as HostToolContext
    if (!host.tools || typeof host.tools.register !== 'function') return
    host.effect(() => host.tools!.register({
      name: 'market_radar_query',
      description: 'Read live or cached watchlist quotes, gold domestic/international spread (Au99.99 vs XAU), single symbol quotes and chart summaries (gold/cn/hk/us/fx), official NBS/Fed/BLS events and CN-US macro indicators, configured alert rules and recent alert history, or assemble a full pre-market/post-market research briefing without modifying user settings.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['watchlist', 'quote', 'events', 'briefing', 'alerts'], description: 'Query type: watchlist summary, single symbol quote/chart, official events & macro indicators, full cross-market research briefing, or alert rules & recent triggers.' },
          market: { type: 'string', enum: ['gold', 'cn', 'hk', 'us', 'fx'], description: 'Market identifier (required for quote; defaults to us for events).' },
          symbol: { type: 'string', maxLength: 40, description: 'Instrument symbol when action=quote (e.g. XAU, AU9999, sh600519, 00700, hkHSI, AAPL, .INX, USDCNH, DXY, US10Y).' },
          range: { type: 'string', enum: ['1d', '5d', '1m', '6m', 'ytd', '1y', '5y', 'max'], description: 'Optional chart range summary when action=quote.' },
          mode: { type: 'string', enum: ['premarket', 'postmarket', 'overview'], description: 'Briefing perspective when action=briefing.' },
          groupId: { type: 'string', maxLength: 40, description: 'Optional custom watchlist group ID filter when action=briefing.' },
          compareRange: { type: 'string', enum: ['1d', '5d', '1m', '6m', 'ytd', '1y', '5y', 'max'], description: 'Optional chart range to compare return performance across up to 6 watchlist items when action=briefing.' },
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
      execute: (args, exec) => executeMarketRadarTool(engine, args, (exec as { signal?: AbortSignal } | undefined)?.signal),
    }), 'market-radar agent query tool')
  })
}
