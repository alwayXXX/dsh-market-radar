import { fetchFeed } from './market-events.ts'
import type { EconomicIndicator, EconomicIndicatorId, EconomicIndicatorsResult } from './types.ts'

const SERIES = { payroll: 'CES0000000001', cpi: 'CUUR0000SA0' } as const

function monthKey(year: number, month: number): string {
  const date = new Date(Date.UTC(year, month - 1, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

export function parseBlsIndicator(raw: string, id: EconomicIndicatorId, fetchedAt: string): EconomicIndicator {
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
  return { id, period: latest, value: calculate(latest), previous: calculate(monthKey(year, month - 1)), history, fetchedAt }
}

const INDICATOR_IDS: EconomicIndicatorId[] = ['payroll', 'cpi']

export class EconomicIndicatorsFeed {
  private pending?: Promise<EconomicIndicatorsResult>
  private cached = new Map<EconomicIndicatorId, { value: EconomicIndicator; expires: number }>()

  constructor(private signal: AbortSignal, private fetcher: typeof fetch = fetch, private now = Date.now) {}

  load(): Promise<EconomicIndicatorsResult> {
    const now = this.now()
    const hit = INDICATOR_IDS.map(id => this.cached.get(id)).filter(entry => entry && now < entry.expires)
    if (hit.length === INDICATOR_IDS.length) {
      return Promise.resolve({ indicators: hit.map(entry => entry!.value), unavailable: [] })
    }
    return this.pending ??= this.refresh().finally(() => { this.pending = undefined })
  }

  private async refresh(): Promise<EconomicIndicatorsResult> {
    const now = this.now()
    const missing = INDICATOR_IDS.filter(id => {
      const entry = this.cached.get(id)
      return !entry || now >= entry.expires
    })
    const fetchedAt = new Date(now).toISOString()
    const results = await Promise.allSettled(missing.map(async id => {
      const url = `https://api.bls.gov/publicAPI/v1/timeseries/data/${SERIES[id]}`
      return parseBlsIndicator(await fetchFeed(this.fetcher, url, this.signal), id, fetchedAt)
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
