import { useEffect, useMemo, useState } from 'react'
import { BENCHMARK_INSTRUMENTS } from '../config.ts'
import { PriceChart, type ChartRefLine } from '../chart.tsx'
import type { RadarController } from '../controller.ts'
import { computeHoldingMetrics, displayZone, formatMoney, formatPercent, formatPrice, formatQuoteTime, quoteStatusText, snapshotText } from '../snapshot.ts'
import type { ChartRange, Instrument, PriceSeries, Quote } from '../types.ts'
import { MarketEventsDisclosure } from './EventsAndEconomics.tsx'
import { Change, Icon, IconButton, MARKET_LABEL, SnapshotPreview, useRadar } from './shared.tsx'

function HoldingDetails({ radar, instrument, quote, hideHoldings }: { radar: RadarController; instrument: Instrument; quote?: Quote; hideHoldings?: boolean }) {
  const state = useRadar(radar)
  const [cost, setCost] = useState(instrument.costPrice !== undefined ? String(instrument.costPrice) : '')
  const [shares, setShares] = useState(instrument.shares !== undefined ? String(instrument.shares) : '')
  const [error, setError] = useState('')
  useEffect(() => {
    setCost(instrument.costPrice !== undefined ? String(instrument.costPrice) : '')
    setShares(instrument.shares !== undefined ? String(instrument.shares) : '')
    setError('')
  }, [instrument.id, instrument.costPrice, instrument.shares])
  const metrics = computeHoldingMetrics(instrument, quote)
  return <details className="mr-holdings"><summary><span>持仓成本与盈亏{metrics ? ` · ${hideHoldings ? '****' : formatPercent(metrics.costReturnPercent)}` : ''}</span><Icon name="arrow" size={13}/></summary>
    <div className="mr-holdings-body">
      {metrics && <div className="mr-holdings-grid">
        <div><span>成本价</span><strong>{hideHoldings ? '****' : `${formatPrice(instrument.costPrice)} ${instrument.currency}`}</strong></div>
        <div><span>持仓涨跌</span><strong className={hideHoldings ? undefined : metrics.costReturnPercent >= 0 ? 'mr-up' : 'mr-down'}>{hideHoldings ? '****' : formatPercent(metrics.costReturnPercent)}</strong></div>
        {metrics.totalPnl !== undefined && <>
          <div><span>持仓市值</span><strong>{hideHoldings ? '****' : `${formatMoney(metrics.marketValue)} ${instrument.currency}`}</strong></div>
          <div><span>浮动盈亏</span><strong className={hideHoldings ? undefined : metrics.totalPnl >= 0 ? 'mr-up' : 'mr-down'}>{hideHoldings ? '****' : `${metrics.totalPnl >= 0 ? '+' : ''}${formatMoney(metrics.totalPnl)} ${instrument.currency}`}</strong></div>
        </>}
      </div>}
      <form onSubmit={e => {
        e.preventDefault(); setError('')
        const nextCost = Number(cost)
        if (!Number.isFinite(nextCost) || nextCost <= 0) { setError('请输入正数成本价'); return }
        const rawShares = shares.trim()
        const nextShares = rawShares ? Number(rawShares) : undefined
        if (nextShares !== undefined && (!Number.isFinite(nextShares) || nextShares <= 0)) { setError('持仓数量留空或输入正数'); return }
        void radar.save(c => {
          const target = c.instruments.find(v => v.id === instrument.id)
          if (!target) return
          target.costPrice = nextCost
          if (nextShares !== undefined) target.shares = nextShares
          else delete target.shares
        }).then(() => radar.notify('已保存持仓信息')).catch(() => {})
      }}>
        <div className="mr-form-row">
          <label>成本价（{instrument.currency}/{instrument.unit}）<input type="number" min="0" step="any" value={cost} onChange={e => setCost(e.target.value)} placeholder="例如 1500"/></label>
          <label>数量（{instrument.unit}，可选）<input type="number" min="0" step="any" value={shares} onChange={e => setShares(e.target.value)} placeholder="留空仅算收益率"/></label>
        </div>
        {error && <p className="mr-error">{error}</p>}
        <div className="mr-button-row">
          <button className="mr-button mr-primary" disabled={state.busy || !state.connected}>保存持仓</button>
          {instrument.costPrice !== undefined && <button type="button" className="mr-button" disabled={state.busy || !state.connected} onClick={() => {
            void radar.save(c => {
              const target = c.instruments.find(v => v.id === instrument.id)
              if (target) { delete target.costPrice; delete target.shares }
            }).then(() => radar.notify('已清除持仓')).catch(() => {})
          }}>清除持仓</button>}
        </div>
      </form>
    </div>
  </details>
}

export function InstrumentDetail({ radar, instrument, onBack, onRules }: { radar: RadarController; instrument: Instrument; onBack: () => void; onRules: () => void }) {
  const state = useRadar(radar)
  const [series, setSeries] = useState<PriceSeries | null>(null)
  const [range, setRange] = useState<ChartRange>('1d')
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const [compareId, setCompareId] = useState(() => state.snapshot.config.defaultCompare?.[instrument.id] ?? '')
  const [compareSeries, setCompareSeries] = useState<PriceSeries | null>(null)
  const [compareError, setCompareError] = useState('')
  const compareChoices = [
    ...BENCHMARK_INSTRUMENTS,
    ...state.snapshot.config.instruments.filter(i => !BENCHMARK_INSTRUMENTS.some(b => b.id === i.id)),
  ].filter(i => i.id !== instrument.id)
  const compareTarget = compareChoices.find(i => i.id === compareId)
  const compareTargetId = compareTarget?.id ?? ''
  const compareTargetZone = compareTarget ? displayZone(compareTarget) : ''
  const instrumentZone = displayZone(instrument)
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    setSeries(null); setError('')
    async function update() {
      try { const value = await radar.api.series(instrument.id, range); if (!stopped) { setSeries(value); setError('') } }
      catch (e) { if (!stopped) setError(e instanceof Error ? e.message : '走势暂不可用') }
      if (!stopped) timer = setTimeout(() => { void update() }, range === '1d' ? 30_000 : range === '5d' ? 60_000 : 600_000)
    }
    void update()
    return () => { stopped = true; clearTimeout(timer) }
  }, [radar, instrument.id, range])
  useEffect(() => {
    setCompareSeries(null); setCompareError('')
    if (!compareTargetId) return
    if (range === '1d' && compareTargetZone !== instrumentZone) {
      setCompareError('跨时区标的仅支持 5 天及以上区间对比')
      return
    }
    let stopped = false
    void radar.api.series(compareTargetId, range).then(val => { if (!stopped) setCompareSeries(val) }).catch(e => { if (!stopped) setCompareError(e instanceof Error ? e.message : '对比基准走势暂不可用') })
    return () => { stopped = true }
  }, [radar, compareTargetId, compareTargetZone, instrumentZone, range])
  const original = state.snapshot.quotes[instrument.id]
  const quote = original && !state.connected ? { ...original, status: 'error' as const } : original
  const displayInstrument = quote?.instrument ?? instrument
  const spread = (instrument.id === 'gold:XAU' || instrument.id === 'gold:AU9999') ? state.snapshot.goldSpread : undefined
  const refLines = useMemo<ChartRefLine[]>(() => {
    const lines: ChartRefLine[] = []
    if (!state.snapshot.config.hideHoldings && instrument.costPrice && instrument.costPrice > 0) {
      lines.push({ price: instrument.costPrice, label: '成本', kind: 'cost' })
    }
    for (const rule of state.snapshot.config.alerts) {
      if (rule.enabled && rule.instrumentId === instrument.id && (rule.kind === 'above' || rule.kind === 'below')) {
        lines.push({ price: rule.value, label: '提醒', kind: 'alert' })
      }
    }
    return lines
  }, [state.snapshot.config.hideHoldings, state.snapshot.config.alerts, instrument.id, instrument.costPrice])

  return <section className="mr-detail"><button className="mr-text-button mr-back" onClick={onBack}><Icon name="back"/>返回自选</button>
    <div className="mr-detail-heading"><div><span className={`mr-market-tag mr-tag-${instrument.market}`}>{MARKET_LABEL[instrument.market]}</span><h3>{displayInstrument.name}</h3><p>{displayInstrument.symbol} · {displayInstrument.currency}/{displayInstrument.unit}</p></div><IconButton icon="bell" label="设置此标的提醒" onClick={onRules}/></div>
    <div className="mr-detail-price"><strong>{formatPrice(quote?.price)}</strong><Change quote={quote}/></div>
    <div className="mr-detail-status"><span className={`mr-status mr-status-${quote?.status ?? 'unknown'}`}>{quote ? quoteStatusText(quote) : '等待报价'}</span>{quote?.asOf && <span>{formatQuoteTime(displayInstrument, quote.asOf) ?? '时间未知'}</span>}</div>
    {instrument.id === 'fx:US10Y' && <p className="mr-muted" role="note">源站约 15 分钟交易所固定延迟；非休市时段提醒评估已适配 25 分钟新鲜度窗口。</p>}
    {spread && <div className="mr-spread-card"><strong>沪金内外盘价差：{spread.spreadPerGram >= 0 ? '+' : ''}{spread.spreadPerGram.toFixed(2)} 元/克（{formatPercent(spread.spreadPercent)}）</strong><span>伦敦金按 USD/CNH {spread.usdCnh.toFixed(4)} 折合 {spread.xauCnyPerGram.toFixed(2)} 元/克（参考金交所 1 盎司 = 31.1035 克）</span></div>}
    {state.snapshot.errors?.[instrument.id] && <p className="mr-error">{state.snapshot.errors[instrument.id]}</p>}
    <div className="mr-chart-title"><h4>价格走势</h4><span>{displayZone(displayInstrument) === 'America/New_York' ? '纽约时间' : '北京时间'}</span></div>
    <div className="mr-chart-ranges" role="group" aria-label="走势时间范围">{([['1d', '1天'], ['5d', '5天'], ['1m', '1月'], ['6m', '半年'], ['ytd', 'YTD'], ['1y', '1年'], ['5y', '5年'], ['max', 'Max']] as const).map(([value, label]) => <button key={value} type="button" title={value === 'ytd' ? '年初至今' : value === 'max' ? '当前接口及请求上限内的历史' : undefined} className={range === value ? 'mr-selected' : ''} aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>)}</div>
    <div className="mr-compare-bar"><select className="mr-compare-select" aria-label="叠加对比基准" value={compareId} onChange={e => setCompareId(e.target.value)}><option value="">叠加相对强弱基准：无</option>{compareChoices.map(c => <option key={c.id} value={c.id} disabled={range === '1d' && displayZone(c) !== displayZone(displayInstrument)}>{c.name}（{c.symbol}）</option>)}</select>{compareId !== (state.snapshot.config.defaultCompare?.[instrument.id] ?? '') && <button type="button" className="mr-text-button" disabled={state.busy} onClick={() => { void radar.save(c => { c.defaultCompare ??= {}; if (compareId) c.defaultCompare[instrument.id] = compareId; else delete c.defaultCompare[instrument.id] }).then(() => radar.notify('已更新默认对比基准')).catch(() => {}) }}>{compareId ? '设为默认' : '清除默认'}</button>}</div>
    {compareError && <p className="mr-muted">{compareError}</p>}
    {series?.instrumentId === instrument.id && series.range === range ? <PriceChart key={`${instrument.id}:${range}`} series={series} instrument={displayInstrument} refLines={refLines} comparison={compareTarget && compareSeries?.instrumentId === compareTarget.id && compareSeries.range === range ? { instrument: compareTarget, series: compareSeries } : undefined}/> : <div className="mr-chart-empty">{error || '正在读取走势…'}</div>}
    <HoldingDetails radar={radar} instrument={instrument} quote={quote} hideHoldings={state.snapshot.config.hideHoldings}/>
    <MarketEventsDisclosure market={instrument.market} load={radar.api.marketEvents} preview={radar.api.marketEventPreview}/>
    <div className="mr-detail-data"><div><span>昨收</span><strong>{formatPrice(quote?.previousClose ?? undefined)}</strong></div><div><span>涨跌额</span><strong>{quote?.change == null ? '—' : `${quote.change >= 0 ? '+' : ''}${formatPrice(quote.change)}`}</strong></div><div><span>来源</span><strong>{quote?.source ?? '—'}</strong></div></div>
    <button className="mr-button mr-primary mr-full" disabled={!quote || !state.connected || quote.status === 'error'} onClick={() => { if (quote) setPreview(snapshotText([quote], { goldSpread: spread, hideHoldings: state.snapshot.config.hideHoldings })) }}><Icon name="chat"/>准备行情快照</button>
    {preview && <SnapshotPreview radar={radar} preview={preview} onClose={() => setPreview('')}/>}
  </section>
}
