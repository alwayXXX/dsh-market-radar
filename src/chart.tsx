import { useEffect, useMemo, useState } from 'react'
import type { ChartRange, Instrument, PricePoint, PriceSeries } from './types.ts'
import { displayZone, formatPercent, formatPrice } from './snapshot.ts'

export interface NormalizedPoint {
  time: number
  primaryPct: number
  benchPct: number
  alphaPct: number
  price: number
  benchPrice: number
  breakBefore?: boolean
}

export function normalizeComparison(
  primary: PricePoint[],
  benchmark: PricePoint[],
  opts: { primaryZone: string; benchmarkZone: string; range: ChartRange; daily: boolean },
): { points: NormalizedPoint[]; error?: undefined } | { points?: undefined; error: string } {
  if (opts.range === '1d' && opts.primaryZone !== opts.benchmarkZone) {
    return { error: '跨时区标的仅支持 5 天及以上区间对比' }
  }
  const paired: { time: number; p: number; b: number; breakBefore?: boolean }[] = []
  if (opts.daily) {
    const fmt = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    const pf = fmt(opts.primaryZone), bf = fmt(opts.benchmarkZone)
    const benchByDay = new Map<string, number>()
    for (const bp of benchmark) benchByDay.set(bf.format(bp.time), bp.price)
    const benchDays = [...benchByDay.entries()].map(([day, price]) => ({ dayMs: Date.parse(`${day}T00:00:00Z`), price })).sort((a, b) => a.dayMs - b.dayMs)
    const primaryByDay = new Map<string, PricePoint>()
    for (const pp of primary) primaryByDay.set(pf.format(pp.time), pp)
    let bi = 0
    for (const [pDay, pp] of primaryByDay) {
      const exact = benchByDay.get(pDay)
      let bPrice = exact
      if (bPrice === undefined) {
        const pMs = Date.parse(`${pDay}T00:00:00Z`)
        while (bi + 1 < benchDays.length && benchDays[bi + 1].dayMs <= pMs) bi++
        if (bi < benchDays.length && benchDays[bi].dayMs <= pMs && pMs - benchDays[bi].dayMs <= 3 * 86_400_000) bPrice = benchDays[bi].price
      }
      if (bPrice !== undefined && bPrice > 0 && pp.price > 0) paired.push({ time: pp.time, p: pp.price, b: bPrice, breakBefore: pp.breakBefore })
    }
  } else {
    const maxGap = opts.range === '1d' ? 15 * 60_000 : 4 * 3_600_000
    let bi = 0
    for (const pp of primary) {
      while (bi + 1 < benchmark.length && benchmark[bi + 1].time <= pp.time) bi++
      let best = benchmark[bi]
      if (bi + 1 < benchmark.length && (!best || Math.abs(benchmark[bi + 1].time - pp.time) < Math.abs(best.time - pp.time))) best = benchmark[bi + 1]
      if (best && Math.abs(best.time - pp.time) <= maxGap && pp.price > 0 && best.price > 0) {
        paired.push({ time: pp.time, p: pp.price, b: best.price, breakBefore: pp.breakBefore })
      }
    }
  }
  if (paired.length < 2) return { error: '所选基准与当前区间无足够重叠数据' }
  const p0 = paired[0].p, b0 = paired[0].b
  return {
    points: paired.map(item => {
      const primaryPct = (item.p / p0 - 1) * 100
      const benchPct = (item.b / b0 - 1) * 100
      return { time: item.time, primaryPct, benchPct, alphaPct: primaryPct - benchPct, price: item.p, benchPrice: item.b, breakBefore: item.breakBefore }
    }),
  }
}

export function Sparkline({ prices }: { prices: number[] }) {
  if (prices.length < 4) return null
  const low = Math.min(...prices), high = Math.max(...prices)
  const span = Math.max(high - low, Math.abs(high) * 0.001, 1e-6)
  const path = prices.map((price, idx) => {
    const x = 1 + (idx / (prices.length - 1)) * 46
    const y = 16 - ((price - low) / span) * 14
    return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
  return <svg className={`mr-sparkline ${prices[prices.length - 1] >= prices[0] ? 'mr-up' : 'mr-down'}`} width="48" height="18" viewBox="0 0 48 18" aria-hidden="true"><path d={path}/></svg>
}

export interface ChartRefLine {
  price: number
  label: string
  kind: 'cost' | 'alert'
}

export function PriceChart({ series, instrument, comparison, refLines }: { series: PriceSeries; instrument: Instrument; comparison?: { instrument: Instrument; series: PriceSeries }; refLines?: ChartRefLine[] }) {
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => { setHover(null) }, [comparison?.instrument.id, series.instrumentId, series.range])
  const primaryPoints = series.points
  const zone = displayZone(instrument)
  const cmp = useMemo(() => {
    if (!comparison) return null
    return normalizeComparison(primaryPoints, comparison.series.points, {
      primaryZone: zone,
      benchmarkZone: displayZone(comparison.instrument),
      range: series.range,
      daily: series.granularity === 'daily' || comparison.series.granularity === 'daily',
    })
  }, [comparison, primaryPoints, zone, series.range, series.granularity])
  const cmpPoints = cmp?.points ?? null
  const activeCount = cmpPoints ? cmpPoints.length : primaryPoints.length
  const geometry = useMemo(() => {
    if (cmpPoints && cmpPoints.length >= 2) {
      const values = cmpPoints.flatMap(p => [p.primaryPct, p.benchPct])
      values.push(0)
      const low = Math.min(...values), high = Math.max(...values)
      const padding = Math.max((high - low) * 0.15, 0.2)
      const min = low - padding, max = high + padding
      const begin = cmpPoints[0].time, end = Math.max(cmpPoints.at(-1)!.time, begin + 60_000)
      const x = (time: number) => 12 + (time - begin) / (end - begin) * 596
      const y = (val: number) => 14 + (max - val) / (max - min) * 170
      const path = cmpPoints.map((p, index) => `${index === 0 || p.breakBefore ? 'M' : 'L'}${x(p.time).toFixed(2)},${y(p.primaryPct).toFixed(2)}`).join(' ')
      const benchPath = cmpPoints.map((p, index) => `${index === 0 || p.breakBefore ? 'M' : 'L'}${x(p.time).toFixed(2)},${y(p.benchPct).toFixed(2)}`).join(' ')
      return { mode: 'compare' as const, min, max, x, y, path, benchPath, isolated: [] as PricePoint[] }
    }
    if (!primaryPoints.length) return null
    const values = primaryPoints.map(p => p.price)
    if (series.previousClose !== null) values.push(series.previousClose)
    const low = Math.min(...values), high = Math.max(...values)
    const padding = Math.max((high - low) * 0.15, high * 0.0005, 0.01)
    const min = low - padding, max = high + padding
    const begin = primaryPoints[0].time, end = Math.max(primaryPoints.at(-1)!.time, begin + 60_000)
    const x = (time: number) => 12 + (time - begin) / (end - begin) * 596
    const y = (price: number) => 14 + (max - price) / (max - min) * 170
    const path = primaryPoints.map((p, index) => `${index === 0 || p.breakBefore ? 'M' : 'L'}${x(p.time).toFixed(2)},${y(p.price).toFixed(2)}`).join(' ')
    const isolated = primaryPoints.filter((p, index) => (index === 0 || p.breakBefore) && (index === primaryPoints.length - 1 || primaryPoints[index + 1].breakBefore))
    return { mode: 'single' as const, min, max, x, y, path, benchPath: '', isolated }
  }, [cmpPoints, primaryPoints, series.previousClose])

  const periodStats = useMemo(() => {
    if (!geometry || geometry.mode !== 'single' || primaryPoints.length < 2) return null
    const first = primaryPoints[0].price, last = primaryPoints[primaryPoints.length - 1].price
    if (!(first > 0)) return null
    let high = -Infinity, low = Infinity
    for (const p of primaryPoints) {
      if (p.price > high) high = p.price
      if (p.price < low) low = p.price
    }
    return { spanPct: (last - first) / first * 100, high, low }
  }, [geometry, primaryPoints])
  const visibleRefs = useMemo(() => {
    if (!geometry || geometry.mode !== 'single' || !refLines?.length) return []
    const inRange = refLines.filter(l => Number.isFinite(l.price) && l.price >= geometry.min && l.price <= geometry.max)
    const cost = inRange.filter(l => l.kind === 'cost').slice(0, 1)
    const alerts = inRange.filter(l => l.kind === 'alert').slice(0, 2)
    return [...cost, ...alerts]
  }, [geometry, refLines])

  if (!activeCount || !geometry) return <div className="mr-chart-empty">暂无走势数据<span>{series.error ?? (series.coverage === 'sampled' ? '行情更新后会记录有效采样。' : '此时间范围没有可用历史数据。')}</span></div>
  const index = Math.min(hover ?? activeCount - 1, activeCount - 1)
  const timesSource = cmpPoints ?? primaryPoints
  const pointTime = timesSource[index].time
  const readingTime = (stamp: number) => new Intl.DateTimeFormat('zh-CN', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', ...(series.granularity === 'daily' || (Boolean(cmpPoints) && comparison?.series.granularity === 'daily') ? {} : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const }) }).format(stamp)
  const axisTime = (stamp: number) => new Intl.DateTimeFormat('zh-CN', { timeZone: zone, ...(series.range === '1d' ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const } : { ...(['1y', '5y', 'max'].includes(series.range) ? { year: 'numeric' as const } : {}), month: '2-digit', day: '2-digit' }) }).format(stamp)
  const begin = timesSource[0].time, end = timesSource.at(-1)!.time
  const ticks = begin === end ? [begin] : [0, 0.25, 0.5, 0.75, 1].map(fraction => begin + (end - begin) * fraction)
  const activeCmp = cmpPoints?.[index]
  const activeSingle = primaryPoints[index]

  return <div className="mr-chart">
    {activeCmp && comparison
      ? <div className="mr-chart-reading mr-chart-reading-compare">
          <span>{readingTime(activeCmp.time)}</span>
          <strong>{formatPercent(activeCmp.primaryPct)}</strong>
          <span>{comparison.instrument.name} {formatPercent(activeCmp.benchPct)}</span>
          <strong className={activeCmp.alphaPct >= 0 ? 'mr-up' : 'mr-down'}>超额 Δ {formatPercent(activeCmp.alphaPct)}</strong>
        </div>
      : <div className="mr-chart-reading"><span>{readingTime(activeSingle.time)}</span><strong>{formatPrice(activeSingle.price)}</strong><span>{instrument.currency}/{instrument.unit}</span></div>}
    {periodStats && <div className="mr-chart-stats">区间涨跌 <strong className={periodStats.spanPct >= 0 ? 'mr-up' : 'mr-down'}>{formatPercent(periodStats.spanPct)}</strong> · 最高 {formatPrice(periodStats.high)} · 最低 {formatPrice(periodStats.low)}</div>}
    <svg viewBox="0 0 620 205" role="img" tabIndex={0} aria-label={`${instrument.name}价格走势，左右方向键查看数据点`} onKeyDown={e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault(); setHover(Math.max(0, Math.min(activeCount - 1, index + (e.key === 'ArrowLeft' ? -1 : 1))))
    }} onMouseLeave={() => setHover(null)} onMouseMove={e => {
      const box = e.currentTarget.getBoundingClientRect()
      if (!box.width) return
      const ratio = Math.max(0, Math.min(1, ((e.clientX - box.left) / box.width * 620 - 12) / 596))
      const target = begin + ratio * (end - begin)
      let lo = 0, hi = activeCount - 1
      while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (timesSource[mid].time < target) lo = mid + 1; else hi = mid }
      const best = lo > 0 && Math.abs(timesSource[lo - 1].time - target) < Math.abs(timesSource[lo].time - target) ? lo - 1 : lo
      setHover(best)
    }}>
      {[0, 1, 2, 3].map(n => <line key={n} x1="12" x2="608" y1={14 + n * 170 / 3} y2={14 + n * 170 / 3} className="mr-chart-grid"/>)}
      {geometry.mode === 'compare'
        ? <>
            <line x1="12" x2="608" y1={geometry.y(0)} y2={geometry.y(0)} className="mr-chart-close"/>
            <path d={geometry.benchPath} className="mr-chart-bench"/>
            <path d={geometry.path} className="mr-chart-line"/>
          </>
        : <>
            {series.previousClose !== null && <line x1="12" x2="608" y1={geometry.y(series.previousClose)} y2={geometry.y(series.previousClose)} className="mr-chart-close"/>}
            {visibleRefs.map((refLine, idx) => {
              const yPos = geometry.y(refLine.price)
              return <g key={`${refLine.kind}:${refLine.price}:${idx}`}>
                <line x1="12" x2="608" y1={yPos} y2={yPos} className={`mr-chart-ref mr-chart-ref-${refLine.kind}`}/>
                <text x="606" y={yPos < 26 ? yPos + 11 : yPos - 3} textAnchor="end" className={`mr-chart-ref-label mr-chart-ref-${refLine.kind}`}>{refLine.label} {formatPrice(refLine.price)}</text>
              </g>
            })}
            <path d={geometry.path} className="mr-chart-line"/>
            {geometry.isolated.map(p => <circle key={p.time} cx={geometry.x(p.time)} cy={geometry.y(p.price)} r="3" className="mr-chart-dot"/>)}
          </>}
      {hover !== null && <><line x1={geometry.x(pointTime)} x2={geometry.x(pointTime)} y1="10" y2="188" className="mr-chart-cursor"/><circle cx={geometry.x(pointTime)} cy={geometry.y(activeCmp ? activeCmp.primaryPct : activeSingle.price)} r="4" className="mr-chart-dot"/></>}
    </svg>
    <div className="mr-chart-axis">{ticks.map((stamp, n) => <span key={n}>{axisTime(stamp)}</span>)}</div>
    {activeCmp && comparison
      ? <p className="mr-chart-caption">{series.source} · {comparison.series.source} · 以区间起点归 0% 对比（虚线为 {comparison.instrument.name}）<br/>实际覆盖 {readingTime(begin)} — {readingTime(end)}</p>
      : <p className="mr-chart-caption">{series.source} · {series.coverage === 'sampled' ? '运行期间采样 · 非完整交易日' : series.note ?? '源站分时数据'}<br/>实际覆盖 {readingTime(begin)} — {readingTime(end)}{series.previousClose !== null && ` · 虚线为昨收 ${formatPrice(series.previousClose)}`}</p>}
    {cmp?.error && <p className="mr-muted">{cmp.error}</p>}
    {series.error && <p className="mr-muted">{series.error}</p>}
  </div>
}
