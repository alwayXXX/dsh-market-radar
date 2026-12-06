import type { GoldSpread, Instrument, Market, Quote } from './types.ts'
export const TROY_OUNCE_GRAMS = 31.1034768
const MARKET_TEXT: Record<Market, string> = { gold: '黄金', cn: 'A股', hk: '港股', us: '美股', fx: '汇率' }
export const STATUS_LABEL = { live: '最新报价', closed: '常规休市时段', delayed: '报价已延迟', error: '连接失败', unknown: '状态未知' }
export function quoteStatusText(quote: Quote): string {
  if (quote.instrument.market === 'us' && quote.status === 'closed') {
    if (quote.session === 'pre') return '盘前时段（昨收价）'
    if (quote.session === 'after') return '盘后时段（收盘价）'
  }
  return STATUS_LABEL[quote.status]
}
export function computeGoldSpread(xau?: Quote, au9999?: Quote, usdCnh?: number | null, fxAsOf?: string | null): GoldSpread | undefined {
  if (!xau || !au9999 || !Number.isFinite(xau.price) || xau.price <= 0 || !Number.isFinite(au9999.price) || au9999.price <= 0 || typeof usdCnh !== 'number' || !Number.isFinite(usdCnh) || usdCnh <= 0) return undefined
  const xauCnyPerGram = (xau.price * usdCnh) / TROY_OUNCE_GRAMS
  const spreadPerGram = au9999.price - xauCnyPerGram
  const spreadPercent = (spreadPerGram / xauCnyPerGram) * 100
  return { usdCnh, xauCnyPerGram, au9999: au9999.price, spreadPerGram, spreadPercent, asOf: au9999.asOf ?? xau.asOf ?? fxAsOf ?? null }
}
export function computeHoldingMetrics(instrument: Instrument, quote?: Quote): { costReturnPercent: number; marketValue?: number; totalPnl?: number; dayPnl?: number | null } | null {
  if (!instrument.costPrice || !Number.isFinite(instrument.costPrice) || instrument.costPrice <= 0 || !quote || !Number.isFinite(quote.price)) return null
  const costReturnPercent = (quote.price - instrument.costPrice) / instrument.costPrice * 100
  if (!instrument.shares || !Number.isFinite(instrument.shares) || instrument.shares <= 0) return { costReturnPercent }
  return {
    costReturnPercent,
    marketValue: quote.price * instrument.shares,
    totalPnl: (quote.price - instrument.costPrice) * instrument.shares,
    dayPnl: quote.change === null ? null : quote.change * instrument.shares,
  }
}
export function displayZone(instrument: Instrument): string {
  return instrument.market === 'us' || instrument.symbol === 'DXY' || instrument.symbol === 'US10Y' ? 'America/New_York' : 'Asia/Shanghai'
}
export function formatQuoteTime(instrument: Instrument, asOf: string | null): string | null {
  const stamp = asOf ? Date.parse(asOf) : NaN
  if (!Number.isFinite(stamp)) return null
  const zone = displayZone(instrument)
  const formatted = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(stamp)
  return `${formatted}${zone === 'America/New_York' ? '（纽约时间）' : '（北京时间）'}`
}
export function quoteTooltip(name: string, quote?: Quote, error?: string): string {
  if (!quote) return `${name} · ${error ? '连接失败' : '等待报价'}`
  return `${name} · ${quoteStatusText(quote)}\n来源：${quote.source}\n源站时间：${formatQuoteTime(quote.instrument, quote.asOf) ?? '未知'}`
}
export function snapshotText(quotes: Quote[], options?: { goldSpread?: GoldSpread; hideHoldings?: boolean }): string {
  const rows = quotes.map(q => {
    const holding = !options?.hideHoldings ? computeHoldingMetrics(q.instrument, q) : null
    const lines = [
      `- ${q.instrument.name}（${q.instrument.symbol}，${MARKET_TEXT[q.instrument.market]}）`,
      `  价格：${q.price} ${q.instrument.currency}/${q.instrument.unit}；涨跌幅：${q.changePercent === null ? '未知' : `${q.changePercent >= 0 ? '+' : ''}${q.changePercent.toFixed(2)}%`}`,
      `  来源：${q.source}；源站时间：${q.asOf ?? '未知'}；获取时间：${q.receivedAt}；状态：${quoteStatusText(q)}`,
    ]
    if (holding) {
      const pnlPart = holding.totalPnl !== undefined ? `；浮动盈亏：${holding.totalPnl >= 0 ? '+' : ''}${formatPrice(holding.totalPnl)} ${q.instrument.currency}` : ''
      lines.push(`  持仓参考：成本 ${q.instrument.costPrice}；收益率 ${formatPercent(holding.costReturnPercent)}${pnlPart}`)
    }
    return lines.join('\n')
  })
  const spreadLine = options?.goldSpread && quotes.some(q => q.instrument.id === 'gold:XAU' || q.instrument.id === 'gold:AU9999')
    ? `\n- 黄金内外盘价差：伦敦金按 USD/CNH ${options.goldSpread.usdCnh.toFixed(4)} 折算约 ${options.goldSpread.xauCnyPerGram.toFixed(2)} CNY/克，沪金 Au99.99 相对国际金价差 ${options.goldSpread.spreadPerGram >= 0 ? '+' : ''}${options.goldSpread.spreadPerGram.toFixed(2)} 元/克（${formatPercent(options.goldSpread.spreadPercent)}）`
    : ''
  return `【行情快照】\n${rows.join('\n')}${spreadLine}\n\n请基于以上快照说明价格与涨跌表现，并区分已知信息和缺失信息。解释变化原因所需的新闻或宏观信息请另行核实。`
}
export function formatPrice(price: number | undefined): string { return price === undefined ? '—' : price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) }
export function formatPercent(value: number | null | undefined): string { return value == null ? '—' : `${value >= 0 ? '+' : ''}${value.toFixed(2)}%` }
