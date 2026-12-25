export type Market = 'gold' | 'cn' | 'hk' | 'us' | 'fx'
export type QuoteStatus = 'live' | 'closed' | 'delayed' | 'error' | 'unknown'
export type MarketSession = 'regular' | 'pre' | 'after' | 'closed'
export type ClosedReason = 'holiday' | 'half-day' | 'regular'
export type ChartRange = '1d' | '5d' | '1m' | '6m' | 'ytd' | '1y' | '5y' | 'max'
export type SeriesGranularity = 'minute' | 'five-minute' | 'daily' | 'sampled'
export interface WatchlistGroup { id: string; name: string }
export interface Instrument {
  id: string
  market: Market
  symbol: string
  name: string
  currency: 'CNY' | 'HKD' | 'USD'
  unit: '克' | '盎司' | '股' | '份' | '点' | '美元' | '%'
  costPrice?: number
  shares?: number
  groupId?: string
}
export interface Quote {
  instrument: Instrument
  price: number
  previousClose: number | null
  change: number | null
  changePercent: number | null
  source: string
  asOf: string | null
  receivedAt: string
  status: QuoteStatus
  session?: MarketSession
  closedReason?: ClosedReason
  error?: string
}
export interface GoldSpread {
  usdCnh: number
  xauCnyPerGram: number
  au9999: number
  spreadPerGram: number
  spreadPercent: number
  asOf: string | null
}
export interface PricePoint { time: number; price: number; breakBefore?: boolean }
export interface PriceSeries {
  instrumentId: string
  range: ChartRange
  points: PricePoint[]
  previousClose: number | null
  source: string
  coverage: 'provider' | 'sampled'
  granularity: SeriesGranularity
  note?: string
  updatedAt: string
  error?: string
}
export type MarketEventSource = 'fed' | 'bls' | 'nyfed' | 'nbs'
export type MarketEventPreviewKind = 'ai' | 'schedule' | 'original'
export interface MarketEvent {
  title: string
  at: string
  url: string
  source: MarketEventSource
  kind: 'published' | 'scheduled'
  preview: MarketEventPreviewKind
  cachedUntil?: number
}
export interface MarketEventsResult {
  events: MarketEvent[]
  unavailable: MarketEventSource[]
}
export interface MarketEventPreview {
  summary: string
  outlook: string
  impacts?: MarketImpacts
  model?: string
  coverage?: string
}
export interface MarketImpacts {
  gold: MarketImpact
  usStocks?: MarketImpact
  cnStocks?: MarketImpact
}
export interface MarketImpact {
  direction: 'positive' | 'negative' | 'mixed' | 'uncertain'
  reason: string
}
export type EconomicIndicatorId = 'payroll' | 'cpi' | 'cn_pmi' | 'cn_cpi'
export interface EconomicIndicator {
  id: EconomicIndicatorId
  period: string
  value: number | null
  previous: number | null
  history: { period: string; value: number | null }[]
  fetchedAt: string
  sourceUrl?: string
  sourceName?: string
}
export interface EconomicIndicatorsResult {
  indicators: EconomicIndicator[]
  unavailable: EconomicIndicatorId[]
}
export type AlertKind = 'above' | 'below' | 'move' | 'move_up' | 'move_down' | 'spread_above' | 'spread_below'
export interface AlertRule {
  id: string
  instrumentId: string
  kind: AlertKind
  value: number
  enabled: boolean
  cooldownMinutes: number
  once?: boolean
}
export type PortfolioCurrency = 'CNY' | 'USD'
export interface FxRates { usdCnh?: number; hkdCny?: number; asOf?: string | null }
export interface PortfolioSummary {
  baseCurrency: PortfolioCurrency
  totalMarketValue: number
  totalCost: number
  totalPnl: number
  totalReturnPercent: number
  dayPnl: number | null
  count: number
  skippedCount: number
  marketWeights: { market: Market; marketValue: number; weightPercent: number }[]
  fxUsed: { usdCnh?: number; hkdCny?: number }
}
export interface AlertEvent { id: string; ruleId: string; instrumentId: string; text: string; at: string; read?: boolean }
export interface RadarConfig {
  version: 2
  revision: number
  instruments: Instrument[]
  groups: WatchlistGroup[]
  pinned: string[]
  alerts: AlertRule[]
  hidden: boolean
  colorMode: 'red-up' | 'green-up'
  minimalBar?: boolean
  hideHoldings?: boolean
  desktopNotify?: boolean
  showSparklines?: boolean
  portfolioCurrency?: PortfolioCurrency
  carousel?: boolean
  carouselIntervalSeconds?: number
  defaultCompare?: Record<string, string>
  panelSide?: 'right' | 'left'
}
export interface SourceDiagnostic {
  market: Market
  activeSource: string
  lastOkAt: string | null
  consecutiveFailures: number
  fallbackCount: number
  lastFallbackAt: string | null
  lastError?: string
}
export interface RadarSnapshot {
  config: RadarConfig
  quotes: Record<string, Quote>
  alerts: AlertEvent[]
  alertsRevision?: number
  alertsEpoch?: string
  goldSpread?: GoldSpread
  fxRates?: FxRates
  sparklines?: Record<string, number[]>
  diagnostics?: SourceDiagnostic[]
  updatedAt: string
  errors?: Record<string, string>
  storageError?: string
}
export interface RadarApi {
  snapshot(): Promise<RadarSnapshot>
  save(config: RadarConfig): Promise<RadarSnapshot>
  resolve(market: Market, symbol: string): Promise<Instrument>
  candidates(symbol: string): Promise<Instrument[]>
  acknowledgeAlerts(ids: string[]): Promise<RadarSnapshot>
  clearReadAlerts(): Promise<RadarSnapshot>
  series(instrumentId: string, range?: ChartRange): Promise<PriceSeries>
  marketEvents(market: Market): Promise<MarketEventsResult>
  marketEventPreview(market: Market, url: string): Promise<MarketEventPreview>
  economicIndicators(): Promise<EconomicIndicatorsResult>
  economicIndicatorPreview(id: EconomicIndicatorId, fetchedAt: string): Promise<MarketEventPreview>
  refresh(): Promise<RadarSnapshot>
  visibility(clientId: string, open: boolean): Promise<void>
}
