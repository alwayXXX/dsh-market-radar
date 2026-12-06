import { closedReason, quoteStatus, sourceTime, usSession, zonedParts } from './market-time.ts'
import { instrumentFor } from './config.ts'
import type { ChartRange, Instrument, Market, PricePoint, PriceSeries, Quote, SeriesGranularity } from './types.ts'

export const NETWORK_DOMAINS = ['qt.gtimg.cn', 'web.ifzq.gtimg.cn', 'hq.sinajs.cn', 'stock2.finance.sina.com.cn', 'vip.stock.finance.sina.com.cn', 'query1.finance.yahoo.com', 'www.sge.com.cn']
const numeric = (raw: string | undefined): number | null => raw?.trim() && Number.isFinite(Number(raw)) ? Number(raw) : null
const positive = (raw: string | undefined): number | null => { const n = numeric(raw); return n !== null && n > 0 ? n : null }
function buildQuote(instrument: Instrument, price: number, previousClose: number | null, source: string, asOf: string | null, now: number): Quote {
  const status = quoteStatus(instrument, asOf, now)
  const reason = status === 'closed' ? closedReason(instrument, now) : null
  const change = previousClose === null ? null : price - previousClose
  return {
    instrument,
    price,
    previousClose,
    change,
    changePercent: change === null ? null : change / previousClose! * 100,
    source,
    asOf,
    receivedAt: new Date(now).toISOString(),
    status,
    ...(reason && reason !== 'regular' ? { closedReason: reason } : {}),
    ...(instrument.market === 'us' ? { session: usSession(now) } : {}),
  }
}
export function sinaFallbackCode(i: Instrument): string {
  if (i.market === 'us') return `gb_${i.symbol.replace(/^\./, '').replace(/\./g, '$').toLowerCase()}`
  return i.symbol
}
export function parseSinaFallbackQuotes(body: string, instruments: Instrument[], now = Date.now()): Quote[] {
  const rows = new Map<string, string[]>()
  for (const m of body.matchAll(/\bvar\s+hq_str_([A-Za-z0-9_$]+)="([^"\r\n]*)"\s*;/g)) rows.set(m[1], m[2].split(','))
  return instruments.flatMap(i => {
    const f = rows.get(sinaFallbackCode(i))
    if (!f) return []
    if (i.market === 'cn') {
      if (f.length < 32 || !f[0]?.trim()) return []
      const price = positive(f[3])
      if (price === null) return []
      const instrument: Instrument = { ...i, name: f[0].replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) }
      return [buildQuote(instrument, price, positive(f[2]), '新浪财经（备用源）', sourceTime(`${f[30]} ${f[31]}`, 'Asia/Shanghai'), now)]
    }
    if (i.market === 'hk') {
      if (f.length < 19) return []
      const price = positive(f[6])
      if (price === null) return []
      const rawName = (f[1] || f[0] || i.name).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80)
      const timeRaw = f[18]?.length === 5 ? `${f[18]}:00` : f[18]
      return [buildQuote({ ...i, name: rawName }, price, positive(f[3]), '新浪财经（备用源）', sourceTime(`${f[17]} ${timeRaw}`, 'Asia/Shanghai'), now)]
    }
    if (i.market === 'us') {
      if (f.length < 27 || !f[0]?.trim()) return []
      const price = positive(f[1])
      if (price === null) return []
      return [buildQuote({ ...i, name: f[0].replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) }, price, positive(f[26]), '新浪财经（备用源）', sourceTime(f[3], 'Asia/Shanghai'), now)]
    }
    return []
  })
}
export function parseTencentUsdcnyFallback(body: string, i: Instrument, now = Date.now()): Quote | null {
  const m = /\bv_whUSDCNY="([^"\r\n]*)"\s*;/.exec(body)
  if (!m) return null
  const f = m[1].split('~')
  if (f.length < 7) return null
  const price = positive(f[3])
  if (price === null) return null
  return buildQuote(i, price, positive(f[6]), '腾讯财经（备用源）', sourceTime(f[5], 'Asia/Shanghai'), now)
}
export function tencentCode(i: Instrument): string {
  return i.market === 'us' ? `us${i.symbol}` : i.market === 'fx' ? `wh${i.symbol}` : i.symbol
}

export function extractTencentUsCodes(body: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const match of body.matchAll(/\bv_us([A-Za-z0-9._-]+)="([^"\r\n]*)"\s*;/g)) {
    const f = match[2].split('~')
    const qualified = f[2]?.trim()
    if (qualified && /^[A-Z0-9._-]+$/i.test(qualified)) map.set(match[1].toUpperCase(), qualified)
  }
  return map
}

export function parseTencent(body: string, instruments: Instrument[], now = Date.now()): Quote[] {
  const rows = new Map<string, string[]>()
  for (const match of body.matchAll(/\bv_([A-Za-z0-9_.-]+)="([^"\r\n]*)"\s*;/g)) rows.set(match[1], match[2].split('~'))
  return instruments.flatMap(i => {
    const f = rows.get(tencentCode(i))
    if (!f || f.length < 33) return []
    const price = positive(f[3])
    if (price === null || !f[1]?.trim()) return []
    const previousClose = positive(f[4])
    const asOf = sourceTime(f[30], i.market === 'us' ? 'America/New_York' : 'Asia/Shanghai')
    const unit = f.includes('ZS') ? '点' : f.includes('GP-ETF') || (i.market === 'cn' && f[61]?.trim() === 'ETF') ? '份' : i.unit
    const instrument: Instrument = { ...i, name: f[1].replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80), unit }
    const change = previousClose === null ? null : price - previousClose
    return [{
      instrument,
      price,
      previousClose,
      change,
      changePercent: change === null ? null : change / previousClose! * 100,
      source: '腾讯财经',
      asOf,
      receivedAt: new Date(now).toISOString(),
      status: quoteStatus(i, asOf, now),
      ...(i.market === 'us' ? { session: usSession(now) } : {}),
    }]
  })
}
export function parseSinaDxy(body: string, i: Instrument, now = Date.now()): Quote | null {
  const match = /\bvar\s+hq_str_DINIW="([^"\r\n]*)"\s*;/.exec(body)
  if (!match) return null
  const f = match[1].split(',')
  if (f.length < 11) return null
  const price = positive(f[1])
  if (price === null) return null
  const previousClose = positive(f[5])
  const asOf = sourceTime(`${f[10]} ${f[0]}`, 'Asia/Shanghai')
  const change = previousClose === null ? null : price - previousClose
  return { instrument: i, price, previousClose, change, changePercent: change === null ? null : change / previousClose! * 100, source: '新浪财经（备用源）', asOf, receivedAt: new Date(now).toISOString(), status: quoteStatus(i, asOf, now) }
}
export function parseSinaFxRate(body: string, symbol: 'USDCNH' | 'USDCNY' | 'HKDCNY' = 'USDCNH'): { rate: number; asOf: string | null } | null {
  const key = symbol === 'USDCNH' ? 'fx_susdcnh' : symbol === 'USDCNY' ? 'fx_susdcny' : 'fx_shkdcny'
  const match = new RegExp(`\\bvar\\s+hq_str_${key}="([^"\\r\\n]*)"\\s*;`).exec(body)
  if (!match) return null
  const f = match[1].split(',')
  if (f.length < 18) return null
  const rate = positive(f[1])
  if (rate === null) return null
  return { rate, asOf: sourceTime(`${f[17]} ${f[0]}`, 'Asia/Shanghai') }
}
export function parseSina(body: string, instruments: Instrument[], now = Date.now()): Quote[] {
  const rows = new Map<string, string[]>()
  for (const m of body.matchAll(/\bvar\s+hq_str_([A-Za-z0-9_]+)="([^"\r\n]*)"\s*;/g)) rows.set(m[1], m[2].split(','))
  return instruments.flatMap(i => {
    if (i.market === 'fx') {
      const f = rows.get(i.symbol === 'USDCNH' ? 'fx_susdcnh' : 'fx_susdcny')
      if (!f || f.length < 18) return []
      const price = positive(f[1])
      if (price === null) return []
      const previousClose = positive(f[5])
      const asOf = sourceTime(`${f[17]} ${f[0]}`, 'Asia/Shanghai')
      const change = previousClose === null ? null : price - previousClose
      return [{ instrument: i, price, previousClose, change, changePercent: change === null ? null : change / previousClose! * 100, source: '新浪财经', asOf, receivedAt: new Date(now).toISOString(), status: quoteStatus(i, asOf, now) }]
    }
    const f = rows.get(i.symbol === 'XAU' ? 'hf_XAU' : 'gds_AU9999')
    if (!f || f.length < 14) return []
    // Sina's field 7 matches the preceding daily close for both hf_XAU and gds_AU9999.
    const price = positive(f[0])
    if (price === null) return []
    const previousClose = positive(f[7])
    const asOf = sourceTime(`${f[12]} ${f[6]}`, 'Asia/Shanghai')
    const change = previousClose === null ? null : price - previousClose
    return [{ instrument: i, price, previousClose, change, changePercent: change === null ? null : change / previousClose! * 100, source: '新浪财经', asOf, receivedAt: new Date(now).toISOString(), status: quoteStatus(i, asOf, now) }]
  })
}
export function sanitizePoints(points: PricePoint[], gapMs = 5 * 60_000, limit = 1600): PricePoint[] {
  const unique = new Map<number, PricePoint>()
  for (const p of points) if (Number.isFinite(p.time) && p.time >= Date.UTC(1900, 0, 1) && Number.isFinite(p.price) && p.price > 0) unique.set(p.time, { ...p })
  const sorted = [...unique.values()].sort((a, b) => a.time - b.time).slice(-limit)
  return sorted.map((p, index) => ({ ...p, ...(index > 0 && p.time - sorted[index - 1].time > gapMs ? { breakBefore: true } : {}) }))
}
export function parseTencentSeries(raw: unknown, i: Instrument): PricePoint[] {
  const root = raw as { code?: number; data?: Record<string, { data?: { date?: string; data?: string[] }; date?: string }> }
  if (root?.code !== 0) return []
  const entry = root.data?.[tencentCode(i)]
  const data = entry?.data
  if (!data || !Array.isArray(data.data)) return []
  const date = data.date ?? entry?.date
  if (typeof date !== 'string' || !/^\d{8}$/.test(date)) return []
  return sanitizePoints(data.data.flatMap(line => {
    if (typeof line !== 'string') return []
    const [time, rawPrice] = line.split(/\s+/)
    if (!/^\d{4}$/.test(time)) return []
    const stamp = sourceTime(`${date}${time}00`, i.market === 'us' ? 'America/New_York' : 'Asia/Shanghai')
    const price = positive(rawPrice)
    return stamp && price !== null ? [{ time: Date.parse(stamp), price }] : []
  }))
}
export function parseGoldSeries(body: string): PricePoint[] {
  // Parse a known JSONP wrapper as JSON; never execute downloaded JavaScript.
  const match = /\bvar\s+_data\s*=\s*\(([\s\S]+)\)\s*;?\s*$/.exec(body)
  if (!match) return []
  const data: unknown = JSON.parse(match[1])
  const rows = (data as { minLine_1d?: unknown[] })?.minLine_1d
  if (!Array.isArray(rows)) return []
  return sanitizePoints(rows.flatMap(row => {
    if (!Array.isArray(row)) return []
    const stampText = row.findLast(v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v))
    const time = typeof stampText === 'string' ? sourceTime(stampText, 'Asia/Shanghai') : null
    const price = positive(row[1])
    return time && price !== null ? [{ time: Date.parse(time), price }] : []
  }))
}
const DAY = 24 * 60 * 60_000
const positiveValue = (value: unknown): number | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const result = Number(value)
  return Number.isFinite(result) && result > 0 ? result : null
}
function dailyTime(date: unknown, zone: string): number | null {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const time = sourceTime(`${date} 00:00:00`, zone)
  return time ? Date.parse(time) : null
}
/** Select calendar months in the instrument's own timezone, not the computer's timezone. */
export function selectDailyRange(points: PricePoint[], range: Exclude<ChartRange, '1d'>, zone: string, now = Date.now()): PricePoint[] {
  const result = sanitizePoints(points.filter(p => p.time <= now), 8 * DAY, 30_000)
  if (range === '5d') return result.slice(-5)
  if (range === 'max') return result
  const local = zonedParts(now, zone)
  if (range === 'ytd') {
    const cutoff = dailyTime(`${local.year}-01-01`, zone)
    return cutoff === null ? [] : result.filter(p => p.time >= cutoff)
  }
  const months = range === '1m' ? 1 : range === '6m' ? 6 : range === '5y' ? 60 : 12
  const targetMonth = new Date(Date.UTC(local.year, local.month - 1 - months, 1))
  const year = targetMonth.getUTCFullYear(), month = targetMonth.getUTCMonth()
  const day = Math.min(local.day, new Date(Date.UTC(year, month + 1, 0)).getUTCDate())
  const cutoff = dailyTime(`${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`, zone)
  return cutoff === null ? [] : result.filter(p => p.time >= cutoff)
}
export function parseTencentFiveDay(raw: unknown, i: Instrument): PricePoint[] {
  const root = raw as { code?: number; data?: Record<string, { data?: { date?: string; data?: string[] }[] }> }
  const days = root?.code === 0 ? root.data?.[tencentCode(i)]?.data : undefined
  if (!Array.isArray(days)) return []
  return sanitizePoints(days.flatMap(day => {
    if (typeof day?.date !== 'string' || !/^\d{8}$/.test(day.date) || !Array.isArray(day.data)) return []
    return day.data.flatMap(row => {
      if (typeof row !== 'string') return []
      const [minute, value] = row.trim().split(/\s+/)
      if (!/^\d{4}$/.test(minute)) return []
      const stamp = sourceTime(`${day.date}${minute}00`, 'Asia/Shanghai'), price = positiveValue(value)
      return stamp && price !== null ? [{ time: Date.parse(stamp), price }] : []
    })
  }))
}
export function parseTencentDaily(raw: unknown, i: Instrument): PricePoint[] {
  const root = raw as { code?: number; data?: Record<string, { day?: unknown[] }> }
  const rows = root?.code === 0 ? root.data?.[tencentCode(i)]?.day : undefined
  if (!Array.isArray(rows)) return []
  return rows.flatMap(row => {
    if (!Array.isArray(row)) return []
    const time = dailyTime(row[0], 'Asia/Shanghai'), price = positiveValue(row[2])
    return time !== null && price !== null ? [{ time, price }] : []
  })
}
export function parseTencentUsDaily(raw: unknown, key: string): PricePoint[] {
  const root = raw as { code?: number; data?: Record<string, { day?: unknown[]; qfqday?: unknown[] }> }
  const entry = root?.code === 0 ? root.data?.[key] : undefined
  const rows = entry?.qfqday ?? entry?.day
  if (!Array.isArray(rows)) return []
  return rows.flatMap(row => {
    if (!Array.isArray(row)) return []
    const time = dailyTime(row[0], 'America/New_York'), price = positiveValue(row[2])
    return time !== null && price !== null ? [{ time, price }] : []
  })
}
export function parseSinaFxDaily(body: string): PricePoint[] {
  const match = /\bvar\s+_data\s*=\s*\("([^"]*)"\)\s*;?\s*$/.exec(body)
  if (!match) return []
  return match[1].split('|').flatMap(item => {
    if (!item) return []
    const cols = item.split(',')
    const time = dailyTime(cols[0], 'Asia/Shanghai'), price = positiveValue(cols[4])
    return time !== null && price !== null ? [{ time, price }] : []
  })
}
export function parseSinaGoldDaily(body: string): PricePoint[] {
  // The response is JSON inside a JSONP wrapper; it must never be evaluated.
  const match = /\bvar\s+_data\s*=\s*\(([\s\S]+)\)\s*;?\s*$/.exec(body)
  if (!match) return []
  const rows: unknown = JSON.parse(match[1])
  if (!Array.isArray(rows)) return []
  return rows.flatMap(row => {
    const time = dailyTime(row?.date, 'Asia/Shanghai'), price = positiveValue(row?.close)
    return time !== null && price !== null ? [{ time, price }] : []
  })
}
export function parseSgeDaily(raw: unknown): PricePoint[] {
  const rows = (raw as { time?: unknown[] })?.time
  if (!Array.isArray(rows)) return []
  return rows.flatMap(row => {
    if (!Array.isArray(row)) return []
    const time = dailyTime(row[0], 'Asia/Shanghai'), price = positiveValue(row[2])
    return time !== null && price !== null ? [{ time, price }] : []
  })
}
const YAHOO_INDEX: Record<string, string> = { '.INX': '^GSPC', '.DJI': '^DJI', '.IXIC': '^IXIC', '.NDX': '^NDX' }
const YAHOO_FX_MACRO: Record<string, string> = { DXY: 'DX-Y.NYB', US10Y: '^TNX' }
const YAHOO_ZONES = new Set(['America/New_York', 'America/Chicago'])
type YahooChartMeta = { symbol?: string; currency?: string; exchangeTimezoneName?: string; dataGranularity?: string; regularMarketPrice?: unknown; regularMarketTime?: unknown; previousClose?: unknown; chartPreviousClose?: unknown }
export function yahooSymbol(i: Instrument): string | null {
  if (i.market === 'fx') return Object.hasOwn(YAHOO_FX_MACRO, i.symbol) ? YAHOO_FX_MACRO[i.symbol] : null
  if (i.market !== 'us') return null
  if (Object.hasOwn(YAHOO_INDEX, i.symbol)) return YAHOO_INDEX[i.symbol]
  if (/^[A-Z][A-Z0-9-]*$/.test(i.symbol)) return i.symbol
  if (/^[A-Z][A-Z0-9-]*\.[A-Z]{1,3}$/.test(i.symbol)) return i.symbol.replace('.', '-')
  return null
}
export function parseYahooQuote(raw: unknown, i: Instrument, symbol: string, now = Date.now()): Quote | null {
  const meta = (raw as { chart?: { result?: Array<{ meta?: YahooChartMeta }> } })?.chart?.result?.[0]?.meta
  if (meta?.symbol?.toUpperCase() !== symbol.toUpperCase() || meta.currency !== 'USD' || !YAHOO_ZONES.has(meta.exchangeTimezoneName ?? '')) return null
  const price = positiveValue(meta.regularMarketPrice)
  if (price === null) return null
  const previousClose = positiveValue(meta.previousClose) ?? positiveValue(meta.chartPreviousClose)
  const asOf = typeof meta.regularMarketTime === 'number' && Number.isFinite(meta.regularMarketTime) ? new Date(meta.regularMarketTime * 1000).toISOString() : null
  const change = previousClose === null ? null : price - previousClose
  return { instrument: i, price, previousClose, change, changePercent: change === null ? null : change / previousClose! * 100, source: 'Yahoo Finance', asOf, receivedAt: new Date(now).toISOString(), status: quoteStatus(i, asOf, now) }
}
export function parseYahooSeries(raw: unknown, symbol: string, daily: boolean): PricePoint[] {
  const result = (raw as { chart?: { result?: Array<{ meta?: YahooChartMeta; timestamp?: unknown[]; indicators?: { quote?: Array<{ close?: unknown[] }> } }> } })?.chart?.result?.[0]
  if (result?.meta?.symbol?.toUpperCase() !== symbol.toUpperCase() || result.meta.currency !== 'USD' || !YAHOO_ZONES.has(result.meta.exchangeTimezoneName ?? '') || result.meta.dataGranularity !== (daily ? '1d' : '5m')) return []
  const times = result.timestamp, prices = result.indicators?.quote?.[0]?.close
  if (!Array.isArray(times) || !Array.isArray(prices)) return []
  let missing = false
  const points: PricePoint[] = []
  for (let n = 0; n < times.length; n++) {
    const seconds = times[n], price = positiveValue(prices[n])
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || price === null) { missing = true; continue }
    const time = seconds * 1000
    points.push({ time, price, ...(missing && points.length ? { breakBefore: true } : {}) })
    missing = false
  }
  return sanitizePoints(points, daily ? 8 * DAY : 5 * 60_000, daily ? 30_000 : 1600)
}
export interface HistoricalSeries { points: PricePoint[]; source: string; granularity: SeriesGranularity; note?: string }
export interface MarketProvider {
  quotes(instruments: Instrument[], signal: AbortSignal): Promise<Quote[]>
  series(instrument: Instrument, signal: AbortSignal): Promise<PricePoint[]>
  history?(instrument: Instrument, range: Exclude<ChartRange, '1d'>, signal: AbortSignal): Promise<HistoricalSeries>
  getUsdCnh?(): { rate: number; asOf: string | null } | null
  getFxRates?(): { usdCnh?: { rate: number; asOf: string | null }; hkdCny?: { rate: number; asOf: string | null } }
  fetchFxRates?(signal: AbortSignal): Promise<void>
}
export class PublicMarketProvider implements MarketProvider {
  private goldDaily = new Map<string, { points: PricePoint[]; at: number }>()
  private goldDailyPending = new Map<string, Promise<PricePoint[]>>()
  private fxDaily = new Map<string, { points: PricePoint[]; at: number }>()
  private fxDailyPending = new Map<string, Promise<PricePoint[]>>()
  private usQualified = new Map<string, string>()
  private lastUsdCnh: { rate: number; asOf: string | null } | null = null
  private lastHkdCny: { rate: number; asOf: string | null } | null = null
  constructor(private fetcher: typeof fetch = fetch, private now: () => number = Date.now) {}
  getUsdCnh() { return this.lastUsdCnh }
  getFxRates() { return { ...(this.lastUsdCnh ? { usdCnh: this.lastUsdCnh } : {}), ...(this.lastHkdCny ? { hkdCny: this.lastHkdCny } : {}) } }
  private recordFx(body: string) {
    const usd = parseSinaFxRate(body, 'USDCNH')
    if (usd) this.lastUsdCnh = usd
    const hkd = parseSinaFxRate(body, 'HKDCNY')
    if (hkd) this.lastHkdCny = hkd
  }
  async fetchFxRates(signal: AbortSignal): Promise<void> {
    this.recordFx(await this.text('https://hq.sinajs.cn/list=fx_susdcnh,fx_shkdcny', signal))
  }
  private async text(url: string, signal: AbortSignal, body?: string, maxBytes = 2_000_000): Promise<string> {
    const hostname = new URL(url).hostname
    if (!NETWORK_DOMAINS.includes(hostname)) throw new Error('行情地址不在允许列表')
    const referer = hostname === 'www.sge.com.cn' ? 'https://www.sge.com.cn/' : hostname.endsWith('.sinajs.cn') || hostname.endsWith('.sina.com.cn') ? 'https://finance.sina.com.cn/' : undefined
    const response = await this.fetcher(url, { method: body === undefined ? 'GET' : 'POST', body, headers: { ...(referer ? { Referer: referer } : {}), 'User-Agent': 'DSH-Market-Radar/0.2', ...(body === undefined ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }) }, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]), redirect: 'error' })
    if (!response.ok) throw new Error(`行情服务暂不可用（HTTP ${response.status}）`)
    const reader = response.body?.getReader()
    if (!reader) throw new Error('行情服务返回空响应')
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        length += value.byteLength
        if (length > maxBytes) throw new Error('行情响应超过大小限制')
        chunks.push(value)
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    const utf8 = /utf-?8/i.test(response.headers.get('content-type') ?? '') || /(?:yahoo|sge)\.com/.test(hostname)
    return new TextDecoder(utf8 ? 'utf-8' : 'gb18030').decode(bytes)
  }
  async quotes(instruments: Instrument[], signal: AbortSignal): Promise<Quote[]> {
    if (!instruments.length) return []
    const market = instruments[0].market
    if (market === 'gold') {
      const codes = [...instruments.map(i => i.symbol === 'XAU' ? 'hf_XAU' : 'gds_AU9999'), 'fx_susdcnh', 'fx_shkdcny']
      const body = await this.text(`https://hq.sinajs.cn/list=${codes.join(',')}`, signal)
      this.recordFx(body)
      return parseSina(body, instruments, this.now())
    }
    if (market === 'fx') {
      const cnyFx = instruments.filter(i => i.symbol === 'USDCNH' || i.symbol === 'USDCNY')
      const macroFx = instruments.filter(i => yahooSymbol(i) !== null)
      const quotes: Quote[] = []
      let firstError: unknown
      if (cnyFx.length) {
        try {
          const codes = [...new Set([...cnyFx.map(i => i.symbol === 'USDCNH' ? 'fx_susdcnh' : 'fx_susdcny'), 'fx_susdcnh', 'fx_shkdcny'])]
          const body = await this.text(`https://hq.sinajs.cn/list=${codes.join(',')}`, signal)
          this.recordFx(body)
          quotes.push(...parseSina(body, cnyFx, this.now()))
        } catch (error) {
          const usdcny = cnyFx.find(i => i.symbol === 'USDCNY')
          let recovered = false
          if (!signal.aborted && usdcny) {
            const fbBody = await this.text('https://qt.gtimg.cn/q=whUSDCNY', signal).catch(() => '')
            const fbQuote = fbBody ? parseTencentUsdcnyFallback(fbBody, usdcny, this.now()) : null
            if (fbQuote) { quotes.push(fbQuote); recovered = true; if (cnyFx.length > 1) firstError ??= error }
          }
          if (!recovered) {
            if (signal.aborted || !macroFx.length) throw error
            firstError ??= error
          }
        }
      }
      if (macroFx.length) {
        const settled = await Promise.allSettled(macroFx.map(async i => {
          const symbol = yahooSymbol(i)!
          try {
            const raw = await this.text(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m`, signal)
            const q = parseYahooQuote(JSON.parse(raw), i, symbol, this.now())
            if (q) return q
            throw new Error('Yahoo 行情返回为空')
          } catch (error) {
            if (signal.aborted || i.symbol !== 'DXY') throw error
            const body = await this.text('https://hq.sinajs.cn/list=DINIW', signal)
            const q = parseSinaDxy(body, i, this.now())
            if (q) return q
            throw error
          }
        }))
        for (const res of settled) {
          if (res.status === 'fulfilled') quotes.push(res.value)
          else firstError ??= res.reason
        }
      }
      if (!quotes.length && firstError) throw firstError
      return quotes
    }
    const query = instruments.map(tencentCode).join(',')
    try {
      const body = await this.text(`https://qt.gtimg.cn/q=${query}`, signal)
      if (market === 'us') for (const [sym, qualified] of extractTencentUsCodes(body)) this.usQualified.set(sym, qualified)
      const parsed = parseTencent(body, instruments, this.now())
      if (parsed.length) return parsed
      throw new Error('主行情源未返回有效报价')
    } catch (error) {
      if (signal.aborted || !['cn', 'hk', 'us'].includes(market)) throw error
      const fbCodes = instruments.map(sinaFallbackCode).join(',')
      const fbBody = await this.text(`https://hq.sinajs.cn/list=${fbCodes}`, signal).catch(() => '')
      const fallback = fbBody ? parseSinaFallbackQuotes(fbBody, instruments, this.now()) : []
      if (fallback.length) return fallback
      throw error
    }
  }
  async series(i: Instrument, signal: AbortSignal): Promise<PricePoint[]> {
    if (i.market === 'gold') {
      if (i.symbol !== 'XAU') return []
      return parseGoldSeries(await this.text('https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_data=/GlobalFuturesService.getGlobalFuturesMinLine?symbol=XAU&type=1', signal)).filter(p => p.time <= this.now())
    }
    if (i.market === 'fx') {
      const symbol = yahooSymbol(i)
      if (!symbol) return []
      const raw = await this.text(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m`, signal)
      return parseYahooSeries(JSON.parse(raw), symbol, false).filter(p => p.time <= this.now())
    }
    const method = i.market === 'us' ? 'UsMinute' : i.market === 'hk' ? 'hkMinute' : 'minute'
    const text = await this.text(`https://web.ifzq.gtimg.cn/appstock/app/${method}/query?code=${tencentCode(i)}`, signal)
    return parseTencentSeries(JSON.parse(text), i).filter(p => p.time <= this.now())
  }
  private async loadGoldDaily(symbol: string, range: Exclude<ChartRange, '1d'>, signal: AbortSignal): Promise<PricePoint[]> {
    const ttl = range === '5d' ? 60_000 : 600_000
    const cached = this.goldDaily.get(symbol)
    if (cached && this.now() - cached.at < ttl) return cached.points
    let request = this.goldDailyPending.get(symbol)
    if (!request) {
      request = (async () => {
        if (symbol === 'XAU') {
          const body = await this.text('https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_data=/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=XAU', signal)
          return parseSinaGoldDaily(body)
        }
        const body = await this.text('https://www.sge.com.cn/graph/Dailyhq', signal, 'instid=Au99.99')
        return parseSgeDaily(JSON.parse(body))
      })().then(points => {
        if (points.length) this.goldDaily.set(symbol, { points, at: this.now() })
        return points
      }).finally(() => {
        if (this.goldDailyPending.get(symbol) === request) this.goldDailyPending.delete(symbol)
      })
      this.goldDailyPending.set(symbol, request)
    }
    return request
  }
  private async loadFxDaily(symbol: string, range: Exclude<ChartRange, '1d'>, signal: AbortSignal): Promise<PricePoint[]> {
    const ttl = range === '5d' ? 60_000 : 600_000
    const cached = this.fxDaily.get(symbol)
    if (cached && this.now() - cached.at < ttl) return cached.points
    let request = this.fxDailyPending.get(symbol)
    if (!request) {
      request = (async () => {
        const body = await this.text(`https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_data=/NewForexService.getDayKLine?symbol=fx_s${symbol.toLowerCase()}`, signal)
        return sanitizePoints(parseSinaFxDaily(body), 8 * DAY, 30_000)
      })().then(points => {
        if (points.length) this.fxDaily.set(symbol, { points, at: this.now() })
        return points
      }).finally(() => {
        if (this.fxDailyPending.get(symbol) === request) this.fxDailyPending.delete(symbol)
      })
      this.fxDailyPending.set(symbol, request)
    }
    return request
  }
  private async loadTencentUsFallback(i: Instrument, range: Exclude<ChartRange, '1d'>, signal: AbortSignal): Promise<HistoricalSeries | null> {
    if (range === '5d') return null
    let key = i.symbol.startsWith('.') ? `us${i.symbol}` : undefined
    if (!key) {
      let qualified = this.usQualified.get(i.symbol.toUpperCase())
      if (!qualified) {
        const quoteBody = await this.text(`https://qt.gtimg.cn/q=us${i.symbol}`, signal)
        for (const [sym, qCode] of extractTencentUsCodes(quoteBody)) this.usQualified.set(sym, qCode)
        qualified = this.usQualified.get(i.symbol.toUpperCase())
      }
      if (!qualified) return null
      key = `us${qualified}`
    }
    const count = range === 'max' ? 2000 : range === '5y' ? 1500 : 320
    const all: PricePoint[] = []
    let end = '', partial = false, earliest = Infinity
    for (let page = 0; page < (range === 'max' ? 8 : 1); page++) {
      try {
        const raw = await this.text(`https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get?param=${encodeURIComponent(key)},day,,${end},${count},qfq`, signal)
        const points = sanitizePoints(parseTencentUsDaily(JSON.parse(raw), key), 8 * DAY, 30_000)
        if (!points.length) { if (page > 0) partial = true; break }
        if (points[0].time >= earliest) { partial = true; break }
        earliest = points[0].time
        all.push(...points)
        if (range !== 'max' || points.length < count) break
        if (page === 7) { partial = true; break }
        const p = zonedParts(points[0].time, 'America/New_York')
        end = new Date(Date.UTC(p.year, p.month - 1, p.day - 1)).toISOString().slice(0, 10)
      } catch (error) {
        if (!all.length || signal.aborted) throw error
        partial = true; break
      }
    }
    if (!all.length) return null
    return {
      points: selectDailyRange(all, range, 'America/New_York', this.now()),
      source: '腾讯财经（备用源）',
      granularity: 'daily',
      note: `日线前复权收盘价（Yahoo 不可用时自动回退）；当日数据可能未收盘${partial ? '；更早数据暂未获取' : ''}`,
    }
  }
  private async loadYahooHistory(symbol: string, range: Exclude<ChartRange, '1d'>, zone: string, note: string, signal: AbortSignal): Promise<HistoricalSeries | null> {
    const period = range === '5d' ? '5d' : range === '1m' ? '1mo' : range === '6m' ? '6mo' : range === 'ytd' ? 'ytd' : range === '5y' ? '5y' : '1y'
    const daily = range !== '5d'
    const query = range === 'max' ? `period1=-2208988800&period2=${Math.ceil(this.now() / 1000) + 86400}&interval=1d` : `range=${period}&interval=${daily ? '1d' : '5m'}`
    const raw = await this.text(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`, signal, undefined, range === 'max' ? 5_000_000 : 2_000_000)
    const parsed = parseYahooSeries(JSON.parse(raw), symbol, daily)
    const points = daily ? selectDailyRange(parsed, range, zone, this.now()) : parsed.filter(p => p.time <= this.now())
    return points.length ? { points, source: 'Yahoo Finance', granularity: daily ? 'daily' : 'five-minute', note: daily ? note : '最近 5 个交易日 · 5 分钟采样' } : null
  }
  async history(i: Instrument, range: Exclude<ChartRange, '1d'>, signal: AbortSignal): Promise<HistoricalSeries> {
    if (i.market === 'cn' || i.market === 'hk') {
      if (range === '5d') {
        const raw = await this.text(`https://web.ifzq.gtimg.cn/appstock/app/day/query?code=${tencentCode(i)}`, signal)
        return { points: parseTencentFiveDay(JSON.parse(raw), i).filter(p => p.time <= this.now()), source: '腾讯财经', granularity: 'minute', note: '最近 5 个交易日分时' }
      }
      const count = range === 'max' ? 2000 : range === '5y' ? 1500 : 320
      const all: PricePoint[] = []
      let end = '', partial = false, earliest = Infinity
      for (let page = 0; page < (range === 'max' ? 8 : 1); page++) {
        try {
          const raw = await this.text(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${tencentCode(i)},day,,${end},${count},none`, signal)
          const points = sanitizePoints(parseTencentDaily(JSON.parse(raw), i), 8 * DAY, 30_000)
          if (!points.length) { if (page > 0) partial = true; break }
          if (points[0].time >= earliest) { partial = true; break }
          earliest = points[0].time
          all.push(...points)
          if (range !== 'max' || points.length < count) break
          if (page === 7) { partial = true; break }
          const p = zonedParts(points[0].time, 'Asia/Shanghai')
          end = new Date(Date.UTC(p.year, p.month - 1, p.day - 1)).toISOString().slice(0, 10)
        } catch (error) {
          if (!all.length || signal.aborted) throw error
          partial = true; break
        }
      }
      return { points: selectDailyRange(all, range, 'Asia/Shanghai', this.now()), source: '腾讯财经', granularity: 'daily', note: `日线收盘价 · 未复权；当日数据可能未收盘${partial ? '；更早数据暂未获取' : ''}` }
    }
    if (i.market === 'us') {
      const symbol = yahooSymbol(i)
      let yahooError: unknown
      if (symbol) {
        try {
          const res = await this.loadYahooHistory(symbol, range, 'America/New_York', '日线 close · 复权口径以来源为准；当日数据可能未收盘', signal)
          if (res) return res
        } catch (error) {
          yahooError = error
          if (signal.aborted) throw error
        }
      }
      const fallback = await this.loadTencentUsFallback(i, range, signal).catch(() => null)
      if (fallback) return fallback
      if (yahooError) throw yahooError
      throw new Error('该美股代码暂不支持历史走势')
    }
    if (i.market === 'fx') {
      const symbol = yahooSymbol(i)
      if (symbol) {
        const zone = i.symbol === 'US10Y' ? 'America/Chicago' : 'America/New_York'
        const res = await this.loadYahooHistory(symbol, range, zone, '日线 close；当日数据可能未收盘', signal)
        return res ?? { points: [], source: 'Yahoo Finance', granularity: range === '5d' ? 'five-minute' : 'daily', note: '该时间范围暂无可用数据' }
      }
      try {
        const points = await this.loadFxDaily(i.symbol, range, signal)
        if (points.length) return { points: selectDailyRange(points, range, 'Asia/Shanghai', this.now()), source: '新浪财经外汇', granularity: 'daily', note: '日线收盘价；汇率 24 小时交易' }
      } catch (error) {
        if (signal.aborted || i.symbol !== 'USDCNY') throw error
      }
      if (i.symbol === 'USDCNY' && range !== '5d') {
        const count = range === 'max' ? 2000 : range === '5y' ? 1500 : 320
        const raw = await this.text(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=whUSDCNY,day,,,${count},none`, signal)
        const points = sanitizePoints(parseTencentDaily(JSON.parse(raw), i), 8 * DAY, 30_000)
        return { points: selectDailyRange(points, range, 'Asia/Shanghai', this.now()), source: '腾讯财经', granularity: 'daily', note: '日线收盘价' }
      }
      return { points: [], source: '新浪财经外汇', granularity: 'daily', note: '该时间范围暂无可用数据' }
    }
    const points = await this.loadGoldDaily(i.symbol, range, signal)
    const source = i.symbol === 'XAU' ? '新浪财经 XAU' : '上海黄金交易所 Au99.99'
    return { points: selectDailyRange(points, range, 'Asia/Shanghai', this.now()), source, granularity: 'daily', note: '日线收盘点；当日数据可能未收盘' }
  }
  async resolve(market: Market, symbol: string, signal: AbortSignal): Promise<Instrument> {
    const instrument = instrumentFor(market, symbol)
    const [q] = await this.quotes([instrument], signal)
    if (!q) throw new Error('未找到该标的，请核对市场和代码，或稍后重试')
    return q.instrument
  }
}
export function sampledSeries(i: Instrument, points: PricePoint[], quote?: Quote, now = Date.now()): PriceSeries {
  return { instrumentId: i.id, range: '1d', points: sanitizePoints(points), previousClose: quote?.previousClose ?? null, source: quote?.source ?? '运行期间采样', coverage: 'sampled', granularity: 'sampled', updatedAt: new Date(now).toISOString() }
}
