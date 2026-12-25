import { randomUUID } from 'node:crypto'
import { AlertEngine } from './alerts.ts'
import { BENCHMARK_INSTRUMENTS, defaultConfig, instrumentFor, validateConfig } from './config.ts'
import { closedReason, quoteStatus, usSession } from './market-time.ts'
import { MarketEventFeed } from './market-events.ts'
import { MarketEventPreviewer, type EventLlm } from './market-event-preview.ts'
import { EconomicIndicatorsFeed } from './economic-indicators.ts'
import { raceAbort } from './nbs-rss.ts'
import { PublicMarketProvider, sampledSeries, sanitizePoints, type MarketProvider } from './providers.ts'
import { computeGoldSpread } from './snapshot.ts'
import type { ConfigStore } from './storage.ts'
import type { ChartRange, EconomicIndicatorId, Instrument, Market, PricePoint, PriceSeries, Quote, RadarConfig, RadarSnapshot, SourceDiagnostic } from './types.ts'

function mergeSavedInstrument(base: Instrument, saved?: Instrument): Instrument {
  const next: Instrument = { ...base }
  if (saved?.costPrice !== undefined) next.costPrice = saved.costPrice
  else delete next.costPrice
  if (saved?.shares !== undefined) next.shares = saved.shares
  else delete next.shares
  if (saved?.groupId !== undefined) next.groupId = saved.groupId
  else delete next.groupId
  return next
}
function intradayMeta(i: Instrument): { source: string; granularity: PriceSeries['granularity'] } {
  if (i.market === 'gold') return { source: '新浪财经', granularity: 'minute' }
  if (i.market === 'fx') return { source: 'Yahoo Finance', granularity: 'five-minute' }
  return { source: '腾讯财经', granularity: 'minute' }
}
export class RadarEngine {
  private state: RadarSnapshot = { config: defaultConfig(), quotes: {}, alerts: [], alertsRevision: 0, alertsEpoch: randomUUID(), errors: {}, updatedAt: new Date(0).toISOString() }
  private alertEngine = new AlertEngine()
  private samples = new Map<string, PricePoint[]>()
  private history = new Map<string, { series: PriceSeries; at: number }>()
  private seriesPending = new Map<string, Promise<PriceSeries>>()
  private clients = new Map<string, number>()
  private failures = new Map<Market, { count: number; next: number }>()
  private diagnostics = new Map<Market, SourceDiagnostic>()
  private timer?: ReturnType<typeof setTimeout>
  private controller = new AbortController()
  private marketEventFeed = new MarketEventFeed(this.controller.signal)
  private eventPreviewer = new MarketEventPreviewer(this.marketEventFeed, this.controller.signal)
  private economicFeed = new EconomicIndicatorsFeed(this.controller.signal)
  private inFlight?: Promise<RadarSnapshot>
  private inFlightForce = false
  private inFlightInstrumentsKey = ''
  private queuedForceRefresh?: Promise<RadarSnapshot>
  private mutation: Promise<unknown> = Promise.resolve()
  private lastFxFetchAt = 0
  private disposed = false
  private readonly ready: Promise<void>
  constructor(private store: ConfigStore, private provider: MarketProvider = new PublicMarketProvider(), private now: () => number = Date.now) {
    this.ready = store.load().then(({ config, error }) => { this.state.config = config; if (error) this.state.storageError = error })
  }
  async start(): Promise<void> { await this.ready; if (!this.disposed) { await this.refresh(); this.schedule() } }
  private interval(): number {
    const now = this.now()
    for (const [id, at] of this.clients) if (now - at > 30_000) this.clients.delete(id)
    return this.clients.size || this.state.config.alerts.some(a => a.enabled) ? 15_000 : 60_000
  }
  private schedule(): void {
    if (this.disposed) return
    clearTimeout(this.timer)
    this.timer = setTimeout(async () => { try { await this.refresh() } finally { this.schedule() } }, this.interval())
    this.timer.unref?.()
  }
  async visibility(clientId: string, open: boolean): Promise<void> {
    if (!/^[\w-]{1,80}$/.test(clientId)) throw new Error('无效的客户端标识')
    const wasOpen = this.clients.has(clientId)
    if (open) this.clients.set(clientId, this.now()); else this.clients.delete(clientId)
    if (wasOpen !== open) this.schedule()
  }
  async snapshot(): Promise<RadarSnapshot> {
    await this.ready
    const now = this.now()
    const copy = structuredClone(this.state)
    for (const q of Object.values(copy.quotes)) {
      if (q.status !== 'error') {
        q.status = quoteStatus(q.instrument, q.asOf, now)
        const reason = q.status === 'closed' ? closedReason(q.instrument, now) : null
        if (reason && reason !== 'regular') q.closedReason = reason
        else delete q.closedReason
      }
      if (q.instrument.market === 'us') q.session = usSession(now)
    }
    const fxRates = this.provider.getFxRates?.()
    const usdCnhRate = copy.quotes['fx:USDCNH']?.price ?? fxRates?.usdCnh?.rate ?? this.provider.getUsdCnh?.()?.rate ?? null
    const usdCnhAsOf = copy.quotes['fx:USDCNH']?.asOf ?? fxRates?.usdCnh?.asOf ?? this.provider.getUsdCnh?.()?.asOf ?? null
    const hkdCnyRate = fxRates?.hkdCny?.rate ?? null
    const spread = computeGoldSpread(copy.quotes['gold:XAU'], copy.quotes['gold:AU9999'], usdCnhRate, usdCnhAsOf)
    if (spread) copy.goldSpread = spread
    if (usdCnhRate || hkdCnyRate) {
      copy.fxRates = {
        ...(usdCnhRate ? { usdCnh: usdCnhRate } : {}),
        ...(hkdCnyRate ? { hkdCny: hkdCnyRate } : {}),
        asOf: usdCnhAsOf ?? fxRates?.hkdCny?.asOf ?? null,
      }
    }
    const sparklines: Record<string, number[]> = {}
    for (const inst of copy.config.instruments) {
      const cached = this.history.get(`${inst.id}|1d`)?.series.points
      const src = cached && cached.length >= 4 ? cached : this.samples.get(inst.id)
      if (!src || src.length < 4) continue
      if (src.length <= 24) {
        sparklines[inst.id] = src.map(p => p.price)
      } else {
        const sampled: number[] = []
        for (let idx = 0; idx < 24; idx++) sampled.push(src[Math.round(idx * (src.length - 1) / 23)].price)
        sparklines[inst.id] = sampled
      }
    }
    if (Object.keys(sparklines).length) copy.sparklines = sparklines
    if (this.diagnostics.size) copy.diagnostics = [...this.diagnostics.values()]
    return copy
  }
  async save(raw: RadarConfig): Promise<RadarSnapshot> {
    const run = this.mutation.then(async () => {
      await this.ready
      const next = validateConfig(raw)
      if (next.revision !== this.state.config.revision) throw new Error('配置已在其他窗口更新，请刷新后重试')
      next.revision++
      await this.store.save(next)
      if (this.disposed) throw new Error('插件已停用')
      const ids = new Set(next.instruments.map(i => i.id))
      this.state.config = next
      delete this.state.storageError
      this.state.quotes = Object.fromEntries(Object.entries(this.state.quotes).filter(([id]) => ids.has(id)))
      for (const inst of next.instruments) {
        const existing = this.state.quotes[inst.id]
        if (existing) this.state.quotes[inst.id] = { ...existing, instrument: mergeSavedInstrument(existing.instrument, inst) }
      }
      this.state.errors = Object.fromEntries(Object.entries(this.state.errors ?? {}).filter(([id]) => ids.has(id)))
      for (const id of this.samples.keys()) if (!ids.has(id)) this.samples.delete(id)
      const benchIds = new Set(BENCHMARK_INSTRUMENTS.map(b => b.id))
      for (const [key, value] of this.history) if (!ids.has(value.series.instrumentId) && !benchIds.has(value.series.instrumentId)) this.history.delete(key)
      if (next.hidden && this.state.alerts.length) { this.state.alerts = []; this.state.alertsRevision!++ }
      this.schedule()
      return this.snapshot()
    })
    this.mutation = run.catch(() => {})
    return run
  }
  async resolve(market: Market, symbol: string) {
    const i = instrumentFor(market, symbol)
    const [q] = await this.provider.quotes([i], this.controller.signal)
    if (!q) throw new Error('未找到该标的，请核对市场和代码')
    return q.instrument
  }
  private mergeSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([this.controller.signal, signal]) : this.controller.signal
  }
  async queryInstrument(market: Market, rawSymbol: string, range?: ChartRange, signal?: AbortSignal): Promise<{ quote: Quote; series?: PriceSeries }> {
    signal?.throwIfAborted()
    await this.ready
    signal?.throwIfAborted()
    const target = instrumentFor(market, rawSymbol)
    const cached = this.state.quotes[target.id]
    const reqSignal = this.mergeSignal(signal)
    let quote: Quote
    if (cached && cached.status !== 'error' && this.now() - Date.parse(cached.receivedAt) < 30_000) {
      quote = structuredClone(cached)
    } else {
      const [fetched] = await this.provider.quotes([target], reqSignal)
      if (!fetched) throw new Error('未找到该标的，请核对市场和代码')
      const saved = this.state.config.instruments.find(i => i.id === target.id)
      quote = saved ? { ...fetched, instrument: mergeSavedInstrument(fetched.instrument, saved) } : fetched
    }
    if (!range) return { quote }
    if (this.state.config.instruments.some(i => i.id === target.id)) {
      return { quote, series: await this.series(target.id, range, signal) }
    }
    if (range === '1d') {
      const points = await this.provider.series(quote.instrument, reqSignal)
      const meta = intradayMeta(quote.instrument)
      return { quote, series: points.length ? { ...sampledSeries(quote.instrument, points, quote, this.now()), coverage: 'provider', source: meta.source, granularity: meta.granularity } : sampledSeries(quote.instrument, points, quote, this.now()) }
    }
    if (!this.provider.history) return { quote }
    const data = await this.provider.history(quote.instrument, range, reqSignal)
    return { quote, series: { ...sampledSeries(quote.instrument, data.points, quote, this.now()), range, coverage: 'provider', source: data.source, granularity: data.granularity, note: data.note } }
  }
  marketEvents(market: Market, signal?: AbortSignal) {
    if (!['gold', 'cn', 'hk', 'us', 'fx'].includes(market)) throw new Error('无效的市场')
    return this.marketEventFeed.load(market === 'cn' ? 'cn' : 'us', signal)
  }
  marketEventPreview(market: Market, url: string) {
    if (!['gold', 'cn', 'hk', 'us', 'fx'].includes(market)) throw new Error('无效的市场')
    return this.eventPreviewer.preview(market === 'cn' ? 'cn' : 'us', url)
  }
  economicIndicators(signal?: AbortSignal) { return this.economicFeed.load(signal) }
  async economicIndicatorPreview(id: EconomicIndicatorId, fetchedAt: string) {
    if (!['cn_pmi', 'cn_cpi', 'payroll', 'cpi'].includes(id)) throw new Error('经济指标无效')
    const { indicators } = await this.economicFeed.load()
    const indicator = indicators.find(item => item.id === id)
    if (!indicator || indicator.value === null) throw new Error('当前数据不足，暂无法生成判断')
    if (indicator.fetchedAt !== fetchedAt) throw new Error('数据已更新，请重新打开经济数据后重试')
    return this.eventPreviewer.previewIndicator(indicator)
  }
  setEventLlm(llm?: EventLlm) { this.eventPreviewer.setLlm(llm) }
  async candidates(symbol: string) {
    if (typeof symbol !== 'string' || !/^\d{6}$/.test(symbol)) throw new Error('请输入六位 A 股代码')
    const choices = ['sh', 'sz', 'bj'].map(prefix => instrumentFor('cn', `${prefix}${symbol}`))
    const allowed = new Set(choices.map(i => i.id))
    const quotes = await this.provider.quotes(choices, this.controller.signal)
    return quotes.filter(q => allowed.has(q.instrument.id)).map(q => q.instrument)
  }
  async acknowledgeAlerts(ids: string[]): Promise<RadarSnapshot> {
    await this.ready
    if (!Array.isArray(ids) || ids.length > 30 || ids.some(id => typeof id !== 'string' || id.length > 160)) throw new Error('无效的提醒标识')
    const selected = new Set(ids)
    let changed = false
    this.state.alerts = this.state.alerts.map(alert => {
      if (!alert.read && selected.has(alert.id)) { changed = true; return { ...alert, read: true } }
      return alert
    })
    if (changed) this.state.alertsRevision!++
    return this.snapshot()
  }
  async clearReadAlerts(): Promise<RadarSnapshot> {
    await this.ready
    const next = this.state.alerts.filter(alert => !alert.read)
    if (next.length !== this.state.alerts.length) {
      this.state.alerts = next
      this.state.alertsRevision!++
    }
    return this.snapshot()
  }
  private instrumentsKey(): string { return this.state.config.instruments.map(i => i.id).join(',') }
  async refresh(force = false): Promise<RadarSnapshot> {
    await this.ready
    if (this.disposed) return this.snapshot()
    if (this.inFlight) {
      if (force && (!this.inFlightForce || this.inFlightInstrumentsKey !== this.instrumentsKey())) {
        return this.queuedForceRefresh ??= this.inFlight.then(
          () => { this.queuedForceRefresh = undefined; return this.refresh(true) },
          () => { this.queuedForceRefresh = undefined; return this.refresh(true) },
        )
      }
      return this.inFlight
    }
    this.inFlightForce = force
    this.inFlightInstrumentsKey = this.instrumentsKey()
    this.inFlight = this.fetchQuotes(force).finally(() => {
      this.inFlight = undefined
      this.inFlightForce = false
      this.inFlightInstrumentsKey = ''
    })
    return this.inFlight
  }
  private async fetchQuotes(force: boolean): Promise<RadarSnapshot> {
    const instruments = [...this.state.config.instruments]
    await Promise.allSettled((['gold', 'cn', 'hk', 'us', 'fx'] as const).map(async market => {
      const group = instruments.filter(i => i.market === market)
      if (!group.length || (!force && (this.failures.get(market)?.next ?? 0) > this.now())) return
      try {
        const quotes = await this.provider.quotes(group, this.controller.signal)
        if (this.disposed) return
        const current = new Map(this.state.config.instruments.map(i => [i.id, i]))
        const received = new Set(quotes.map(q => q.instrument.id))
        for (const q of quotes) {
          const saved = current.get(q.instrument.id)
          if (!saved) continue
          const instrument = mergeSavedInstrument(q.instrument, saved)
          this.state.quotes[q.instrument.id] = { ...q, instrument }
          delete this.state.errors?.[q.instrument.id]
          if (q.status === 'live' && q.asOf) {
            const time = Date.parse(q.asOf)
            const old = this.samples.get(q.instrument.id) ?? []
            const cutoff = this.now() - 36 * 60 * 60_000
            this.samples.set(q.instrument.id, sanitizePoints([...old.filter(p => p.time >= cutoff), { time, price: q.price }]))
          }
        }
        for (const i of group) if (current.has(i.id) && !received.has(i.id)) this.markError(i.id, '该标的暂无有效报价')
        if (!quotes.length) throw new Error('行情源未返回有效报价')
        this.failures.delete(market)
        const prev = this.diagnostics.get(market)
        const usedFallback = quotes.some(q => q.source.includes('备用源'))
        this.diagnostics.set(market, {
          market,
          activeSource: [...new Set(quotes.map(q => q.source))].join(' / '),
          lastOkAt: new Date(this.now()).toISOString(),
          consecutiveFailures: 0,
          fallbackCount: (prev?.fallbackCount ?? 0) + (usedFallback ? 1 : 0),
          lastFallbackAt: usedFallback ? new Date(this.now()).toISOString() : (prev?.lastFallbackAt ?? null),
        })
      } catch (e) {
        if (this.disposed) return
        const msg = e instanceof Error ? e.message : '连接失败'
        const count = Math.min((this.failures.get(market)?.count ?? 0) + 1, 5)
        this.failures.set(market, { count, next: this.now() + Math.min(15_000 * 2 ** count, 300_000) })
        const prev = this.diagnostics.get(market)
        this.diagnostics.set(market, {
          market,
          activeSource: prev?.activeSource ?? '—',
          lastOkAt: prev?.lastOkAt ?? null,
          consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
          fallbackCount: prev?.fallbackCount ?? 0,
          lastFallbackAt: prev?.lastFallbackAt ?? null,
          lastError: msg.slice(0, 100),
        })
        for (const i of group) this.markError(i.id, msg)
      }
    }))
    if (!this.disposed && this.provider.fetchFxRates) {
      const holdingInsts = instruments.filter(i => (i.costPrice ?? 0) > 0 && (i.shares ?? 0) > 0)
      const base = this.state.config.portfolioCurrency ?? 'CNY'
      const hasGold = instruments.some(i => i.market === 'gold')
      const hasCnyFx = instruments.some(i => i.symbol === 'USDCNH' || i.symbol === 'USDCNY')
      const needUsd = (holdingInsts.some(i => i.currency === 'USD') || (base === 'USD' && holdingInsts.some(i => i.currency !== 'USD'))) && !hasGold && !this.state.quotes['fx:USDCNH']
      const needHkd = holdingInsts.some(i => i.currency === 'HKD') && !hasGold && !hasCnyFx
      if ((needUsd || needHkd) && this.now() - this.lastFxFetchAt >= 300_000) {
        try {
          await this.provider.fetchFxRates(this.controller.signal)
          this.lastFxFetchAt = this.now()
        } catch { /* retry on next refresh */ }
      }
    }
    if (!this.disposed) {
      const snap = await this.snapshot()
      const events = this.alertEngine.evaluate(this.state.config.alerts, snap.quotes, this.now(), this.state.config.hidden, snap.goldSpread)
      if (events.length) {
        this.state.alerts = [...events, ...this.state.alerts].slice(0, 30)
        this.state.alertsRevision!++
        const firedIds = new Set(events.map(e => e.ruleId))
        if (this.state.config.alerts.some(r => firedIds.has(r.id) && r.once && r.enabled)) {
          const disableRun = this.mutation.then(async () => {
            if (this.disposed) return
            if (!this.state.config.alerts.some(r => firedIds.has(r.id) && r.once && r.enabled)) return
            const nextCfg: RadarConfig = {
              ...this.state.config,
              revision: this.state.config.revision + 1,
              alerts: this.state.config.alerts.map(r => firedIds.has(r.id) && r.once ? { ...r, enabled: false } : r),
            }
            await this.store.save(nextCfg)
            if (!this.disposed) this.state.config = nextCfg
          })
          this.mutation = disableRun.catch(() => {})
          await disableRun.catch(() => {})
        }
      }
      this.state.updatedAt = new Date(this.now()).toISOString()
    }
    return this.snapshot()
  }
  private markError(id: string, error: string) {
    if (!this.state.config.instruments.some(i => i.id === id)) return
    this.state.errors ??= {}
    this.state.errors[id] = error.slice(0, 150)
    const q = this.state.quotes[id]
    if (q) this.state.quotes[id] = { ...q, status: 'error', error: error.slice(0, 150) }
  }
  async series(id: string, range: ChartRange = '1d', signal?: AbortSignal): Promise<PriceSeries> {
    signal?.throwIfAborted()
    await this.ready
    signal?.throwIfAborted()
    if (!['1d', '5d', '1m', '6m', 'ytd', '1y', '5y', 'max'].includes(range)) throw new Error('不支持该走势时间范围')
    const i = this.state.config.instruments.find(i => i.id === id) ?? BENCHMARK_INSTRUMENTS.find(b => b.id === id)
    if (!i) throw new Error('标的不在自选中')
    const key = `${id}|${range}`
    const cached = this.history.get(key)
    if (cached && cached.series.coverage !== 'sampled' && this.now() - cached.at < (range === '1d' || range === '5d' ? 60_000 : 600_000)) return structuredClone(cached.series)
    const pending = this.seriesPending.get(key)
    if (pending) return raceAbort(pending, signal).then(result => structuredClone(result))
    const request = this.loadSeries(i, id, range, key).finally(() => {
      if (this.seriesPending.get(key) === request) this.seriesPending.delete(key)
    })
    this.seriesPending.set(key, request)
    return raceAbort(request, signal).then(result => structuredClone(result))
  }
  private async loadSeries(i: Instrument, id: string, range: ChartRange, key: string): Promise<PriceSeries> {
    const fallback = sampledSeries(i, this.samples.get(id) ?? [], this.state.quotes[id], this.now())
    try {
      let series: PriceSeries
      if (range === '1d') {
        const points = await this.provider.series(i, this.controller.signal)
        const meta = intradayMeta(i)
        series = points.length ? { ...fallback, points, coverage: 'provider', source: meta.source, granularity: meta.granularity } : fallback
      } else {
        if (!this.provider.history) throw new Error('数据源暂不支持该时间范围')
        const data = await this.provider.history(i, range, this.controller.signal)
        series = { ...fallback, range, points: data.points, previousClose: null, coverage: 'provider', source: data.source, granularity: data.granularity, note: data.note, ...(!data.points.length ? { error: '该时间范围暂无可用数据' } : {}) }
      }
      const tracked = this.state.config.instruments.some(item => item.id === id) || BENCHMARK_INSTRUMENTS.some(item => item.id === id)
      if (!this.disposed && series.coverage !== 'sampled' && tracked) {
        this.history.set(key, { at: this.now(), series })
        if (this.history.size > 80) {
          const oldest = this.history.keys().next().value
          if (oldest) this.history.delete(oldest)
        }
      }
      return series
    } catch (error) {
      if (range === '1d') return { ...fallback, error: '历史走势暂不可用，显示已采样区间' }
      return { ...fallback, range, points: [], previousClose: null, coverage: 'provider', granularity: 'daily', error: error instanceof Error ? `走势暂不可用：${error.message}` : '历史走势暂不可用' }
    }
  }
  dispose(): void {
    this.disposed = true
    this.controller.abort()
    clearTimeout(this.timer)
    this.clients.clear(); this.samples.clear(); this.history.clear(); this.seriesPending.clear(); this.alertEngine.reset()
  }
}
