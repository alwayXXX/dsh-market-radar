import { fetchFeed } from './market-events.ts'
import { loadNbsRss, raceAbort } from './nbs-rss.ts'
import type { EconomicIndicator, EconomicIndicatorId, EconomicIndicatorsResult } from './types.ts'

const SERIES = { payroll: 'CES0000000001', cpi: 'CUUR0000SA0' } as const
const FRED_SERIES = { payroll: 'PAYEMS', cpi: 'CPIAUCNS' } as const
const NBS_LIST_URL = 'https://www.stats.gov.cn/sj/zxfb/'
function cleanNbsText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}
function buildNbsIndicator(id: 'cn_pmi' | 'cn_cpi', rows: { period: string; value: number; url?: string }[], fetchedAt: string): EconomicIndicator | undefined {
  if (!rows.length) return undefined
  const seen = new Map<string, { period: string; value: number; url?: string }>()
  for (const row of rows) if (!seen.has(row.period)) seen.set(row.period, row)
  const sorted = [...seen.values()].sort((a, b) => a.period.localeCompare(b.period)).slice(-12)
  const latest = sorted[sorted.length - 1]
  const previous = sorted.length >= 2 ? sorted[sorted.length - 2].value : null
  const sourceUrl = latest.url && /^https?:\/\//i.test(latest.url) ? latest.url : NBS_LIST_URL
  return { id, period: latest.period, value: latest.value, previous, history: sorted.map(p => ({ period: p.period, value: p.value })), fetchedAt, sourceUrl }
}
export function parseNbsEconomicIndicators(xml: string, fetchedAt: string): Partial<Record<'cn_pmi' | 'cn_cpi', EconomicIndicator>> {
  const pmiRows: { period: string; value: number; url?: string }[] = []
  const cpiRows: { period: string; value: number; url?: string }[] = []
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const item = match[1]
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(item)
    if (!titleMatch) continue
    const title = cleanNbsText(titleMatch[1])
    const linkMatch = /<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(item)
    const url = linkMatch ? cleanNbsText(linkMatch[1]) : undefined
    const pmiTitle = /^(\d{4})年(\d{1,2})月份?中国采购经理指数运行情况/.exec(title)
    if (pmiTitle) {
      const month = Number(pmiTitle[2])
      if (month >= 1 && month <= 12) {
        const bodyMatch = /<(?:content(?::encoded)?|description)\b[^>]*>([\s\S]*?)<\/(?:content(?::encoded)?|description)>/i.exec(item)
        const body = bodyMatch ? cleanNbsText(bodyMatch[1]) : ''
        const pmiVal = /制造业采购经理指数[（(]PMI[)）]?\s*为\s*(\d+(?:\.\d+)?)\s*%/.exec(body)
        if (pmiVal) pmiRows.push({ period: monthKey(Number(pmiTitle[1]), month), value: Number(pmiVal[1]), url })
      }
      continue
    }
    const cpiTitle = /^(\d{4})年(\d{1,2})月份?居民消费价格(?:同比)?(上涨|下降|持平)(?:(\d+(?:\.\d+)?)%)?/.exec(title)
    if (cpiTitle) {
      const month = Number(cpiTitle[2])
      if (month >= 1 && month <= 12) {
        const dir = cpiTitle[3]
        const rawNum = cpiTitle[4]
        const value = dir === '持平' ? 0 : rawNum ? (dir === '下降' ? -Number(rawNum) : Number(rawNum)) : null
        if (value !== null && Number.isFinite(value)) cpiRows.push({ period: monthKey(Number(cpiTitle[1]), month), value, url })
      }
    }
  }
  const cn_pmi = buildNbsIndicator('cn_pmi', pmiRows, fetchedAt)
  const cn_cpi = buildNbsIndicator('cn_cpi', cpiRows, fetchedAt)
  return { ...(cn_pmi ? { cn_pmi } : {}), ...(cn_cpi ? { cn_cpi } : {}) }
}

function monthKey(year: number, month: number): string {
  const date = new Date(Date.UTC(year, month - 1, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function buildUsIndicatorFromObservations(
  observations: Map<string, number | null>,
  id: 'payroll' | 'cpi',
  fetchedAt: string,
  meta?: { sourceUrl?: string; sourceName?: string },
): EconomicIndicator {
  const latest = [...observations.keys()].filter(key => observations.get(key) !== null).sort().at(-1)
  if (!latest) throw new Error('没有可用的经济数据')
  const [year, month] = latest.split('-').map(Number)
  const calculate = (period: string): number | null => {
    const current = observations.get(period)
    const [y, m] = period.split('-').map(Number)
    const prior = observations.get(monthKey(y, id === 'payroll' ? m - 1 : m - 12))
    if (current == null || prior == null) return null
    return id === 'payroll' ? (current - prior) / 10 : (current / prior - 1) * 100
  }
  const history = Array.from({ length: 8 }, (_, index) => {
    const period = monthKey(year, month - 7 + index)
    return { period, value: calculate(period) }
  })
  return {
    id,
    period: latest,
    value: calculate(latest),
    previous: calculate(monthKey(year, month - 1)),
    history,
    fetchedAt,
    ...(meta?.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
    ...(meta?.sourceName ? { sourceName: meta.sourceName } : {}),
  }
}

export function parseFredIndicator(csv: string, id: 'payroll' | 'cpi', fetchedAt: string): EconomicIndicator {
  const lines = csv.trim().split(/\r?\n/).filter(l => l.trim().length > 0)
  if (lines.length < 2) throw new Error('经济数据格式无效')
  const header = /^(?:observation_date|DATE),([A-Z0-9]+)$/i.exec(lines[0].trim())
  if (!header || header[1].toUpperCase() !== FRED_SERIES[id]) throw new Error('经济数据不可用')
  const observations = new Map<string, number | null>()
  for (let idx = 1; idx < lines.length; idx++) {
    const row = /^(\d{4})-(0[1-9]|1[0-2])-\d{2},(.*)$/.exec(lines[idx].trim())
    if (!row) continue
    const period = `${row[1]}-${row[2]}`
    if (observations.has(period)) throw new Error('经济数据月份重复')
    const rawVal = row[3].trim()
    if (!rawVal || rawVal === '.' || rawVal === '-') {
      observations.set(period, null)
    } else {
      const val = /^\d+(?:\.\d+)?$/.test(rawVal) ? Number(rawVal) : null
      observations.set(period, val !== null && Number.isFinite(val) && val > 0 ? val : null)
    }
  }
  return buildUsIndicatorFromObservations(observations, id, fetchedAt, {
    sourceUrl: `https://fred.stlouisfed.org/series/${FRED_SERIES[id]}`,
    sourceName: '圣路易斯联储 FRED',
  })
}

export function parseBlsIndicator(raw: string, id: 'payroll' | 'cpi', fetchedAt: string): EconomicIndicator {
  const result: unknown = JSON.parse(raw)
  if (!result || typeof result !== 'object') throw new Error('经济数据格式无效')
  const record = result as { status?: unknown; Results?: { series?: { seriesID?: unknown; data?: unknown }[] } }
  const series = record.Results?.series
  if (record.status !== 'REQUEST_SUCCEEDED' || !Array.isArray(series) || series.length !== 1 || series[0].seriesID !== SERIES[id] || !Array.isArray(series[0].data)) throw new Error('经济数据不可用')
  const observations = new Map<string, number | null>()
  for (const item of series[0].data) {
    if (!item || typeof item !== 'object') continue
    const row = item as { year?: unknown; period?: unknown; value?: unknown }
    if (typeof row.year !== 'string' || !/^\d{4}$/.test(row.year) || typeof row.period !== 'string' || !/^M(0[1-9]|1[0-2])$/.test(row.period)) continue
    const period = `${row.year}-${row.period.slice(1)}`
    if (observations.has(period)) throw new Error('经济数据月份重复')
    const value = typeof row.value === 'string' && /^\d+(?:\.\d+)?$/.test(row.value) ? Number(row.value) : null
    observations.set(period, value !== null && Number.isFinite(value) && value > 0 ? value : null)
  }
  return buildUsIndicatorFromObservations(observations, id, fetchedAt)
}

const INDICATOR_IDS: EconomicIndicatorId[] = ['cn_pmi', 'cn_cpi', 'payroll', 'cpi']

export class EconomicIndicatorsFeed {
  private pending?: Promise<EconomicIndicatorsResult>
  private cached = new Map<EconomicIndicatorId, { value: EconomicIndicator; expires: number }>()

  constructor(private signal: AbortSignal, private fetcher: typeof fetch = fetch, private now = Date.now) {}

  load(signal?: AbortSignal): Promise<EconomicIndicatorsResult> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    const now = this.now()
    const hit = INDICATOR_IDS.map(id => this.cached.get(id)).filter(entry => entry && now < entry.expires)
    if (hit.length === INDICATOR_IDS.length) {
      return Promise.resolve({ indicators: hit.map(entry => entry!.value), unavailable: [] })
    }
    const request = this.pending ??= this.refresh().finally(() => { this.pending = undefined })
    return raceAbort(request, signal)
  }

  private async refresh(): Promise<EconomicIndicatorsResult> {
    const now = this.now()
    const missing = INDICATOR_IDS.filter(id => {
      const entry = this.cached.get(id)
      return !entry || now >= entry.expires
    })
    const fetchedAt = new Date(now).toISOString()
    let nbsPromise: Promise<Partial<Record<'cn_pmi' | 'cn_cpi', EconomicIndicator>>> | null = null
    const loadNbs = () => nbsPromise ??= loadNbsRss(this.fetcher, this.signal, this.now).then(xml => parseNbsEconomicIndicators(xml, fetchedAt))
    const results = await Promise.allSettled(missing.map(async id => {
      if (id === 'cn_pmi' || id === 'cn_cpi') {
        const parsed = await loadNbs()
        const indicator = parsed[id]
        if (!indicator) throw new Error(`国家统计局暂未包含 ${id}`)
        return indicator
      }
      const blsUrl = `https://api.bls.gov/publicAPI/v1/timeseries/data/${SERIES[id]}`
      try {
        return parseBlsIndicator(await fetchFeed(this.fetcher, blsUrl, this.signal), id, fetchedAt)
      } catch (err) {
        if (this.signal.aborted) throw err
        const fredUrl = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${FRED_SERIES[id]}`
        return parseFredIndicator(await fetchFeed(this.fetcher, fredUrl, this.signal), id, fetchedAt)
      }
    }))
    const unavailableSet = new Set<EconomicIndicatorId>()
    results.forEach((result, index) => {
      const id = missing[index]
      if (result.status === 'fulfilled') this.cached.set(id, { value: result.value, expires: this.now() + 4 * 3_600_000 })
      else unavailableSet.add(id)
    })
    const indicators: EconomicIndicator[] = []
    const unavailable: EconomicIndicatorId[] = []
    for (const id of INDICATOR_IDS) {
      const entry = this.cached.get(id)
      if (entry && !unavailableSet.has(id)) indicators.push(entry.value)
      else unavailable.push(id)
    }
    return { indicators, unavailable }
  }
}
