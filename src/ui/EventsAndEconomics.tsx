import { useEffect, useRef, useState } from 'react'
import type { EconomicIndicator, EconomicIndicatorId, EconomicIndicatorsResult, Market, MarketEvent, MarketEventPreview, MarketEventSource, MarketEventsResult, MarketImpact, RadarApi } from '../types.ts'
import { EVENT_TIME, Icon, MARKET_LABEL } from './shared.tsx'

const EVENT_SOURCE_LABEL = { fed: '美联储', bls: '美国劳工统计局', nyfed: '纽约联储日历', nbs: '国家统计局' }
const EVENT_SOURCE_FALLBACK: Partial<Record<MarketEventSource, { href: string; label: string }>> = {
  fed: { href: 'https://www.federalreserve.gov/newsevents/pressreleases.htm', label: '查看美联储公告' },
  bls: { href: 'https://www.newyorkfed.org/research/calendars/nationalecon_cal', label: '查看纽约联储日历' },
  nyfed: { href: 'https://www.newyorkfed.org/research/calendars/nationalecon_cal', label: '查看纽约联储日历' },
  nbs: { href: 'https://www.stats.gov.cn/sj/zxfb/', label: '查看国家统计局数据发布' },
}
function scheduleExpiresAt(event: MarketEvent): number { return Math.min(Date.parse(event.at), event.cachedUntil ?? Infinity) }

const IMPACT_LABEL = { positive: '可能利好', negative: '可能利空', mixed: '影响分化', uncertain: '无法判断' }
function AnalysisPreview({ value, title, stockMarket }: { value: MarketEventPreview; title: string; stockMarket: 'cn' | 'us' }) {
  const impacts = value.impacts
  const gold = impacts?.gold
  const stock = stockMarket === 'cn' ? impacts?.cnStocks : impacts?.usStocks
  const rows: { name: string; impact: MarketImpact }[] = gold
    ? [{ name: '黄金', impact: gold }, ...(stock ? [{ name: stockMarket === 'cn' ? 'A 股' : '美股', impact: stock }] : [])]
    : []
  return <div className="mr-event-preview"><div><strong>{title}</strong><p>{value.summary}</p></div><div><strong>市场关注</strong><p>{value.outlook}</p></div>
    {rows.length > 0 && <div><strong>AI 影响判断</strong><div className="mr-impact-list">{rows.map(({ name, impact }) => <div key={name}><span className="mr-impact-tag">{name} · {IMPACT_LABEL[impact.direction]}</span><p>{impact.reason}</p></div>)}</div></div>}
    <div className="mr-event-preview-footer"><span>{value.model ? `AI 生成 · ${value.model} · ${value.coverage}` : '日程说明'}</span></div>
    {value.model && <p className="mr-ai-warning" role="note">AI 生成，仅供参考，可能有误；市场受多种因素影响，请核实原始信息并谨慎操作，不构成投资建议。</p>}
  </div>
}

function MarketEventCard({ event, market, preview }: { event: MarketEvent; market: 'cn' | 'us'; preview: RadarApi['marketEventPreview'] }) {
  const [value, setValue] = useState<MarketEventPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const canPreview = event.preview !== 'original'
  async function openPreview() {
    if (loading || !canPreview) return
    if (value) { setValue(null); return }
    setLoading(true); setError('')
    try { const result = await preview(market, event.url); if (mounted.current) setValue(result) }
    catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : '预览暂不可用') }
    finally { if (mounted.current) setLoading(false) }
  }
  return <li><span className="mr-event-meta">{event.kind === 'scheduled' ? '计划发布' : '已发布'}{event.cachedUntil !== undefined && '（缓存）'} · {EVENT_SOURCE_LABEL[event.source]} · <time dateTime={event.at}>{EVENT_TIME.format(new Date(event.at))}</time></span>
    {canPreview ? <button className="mr-event-title" type="button" aria-expanded={!!value} onClick={() => { void openPreview() }}>{event.title}<Icon name="arrow" size={13}/></button> : <div className="mr-event-title mr-event-title-static">{event.title}</div>}
    {!canPreview && <p className="mr-event-status">该事件暂不提供 AI 摘要，请查看官方原文</p>}
    {loading && <p className="mr-event-status" role="status">正在生成预览…</p>}
    {error && <p className="mr-event-status" role="alert">{error} <button className="mr-text-button" onClick={() => { void openPreview() }}>重试</button></p>}
    {value && <AnalysisPreview value={value} title="事件摘要" stockMarket={market}/>}
    <a href={event.url} target="_blank" rel="noopener noreferrer">查看原文 ↗</a>
  </li>
}

function MarketEventList({ market, load, preview }: { market: Market; load: RadarApi['marketEvents']; preview: RadarApi['marketEventPreview'] }) {
  const eventMarket: 'cn' | 'us' = market === 'cn' ? 'cn' : 'us'
  const prevMarket = useRef(eventMarket)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<MarketEventsResult | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    if (prevMarket.current !== eventMarket) {
      prevMarket.current = eventMarket
      setResult(null)
    }
    setFailed(false)
    const withoutElapsedSchedule = (value: MarketEventsResult, now: number): MarketEventsResult => ({
      ...value, events: value.events.filter(event => event.kind !== 'scheduled' || scheduleExpiresAt(event) > now),
    })
    async function update() {
      try {
        const value = await load(eventMarket)
        if (!active) return
        const now = Date.now()
        const current = withoutElapsedSchedule(value, now)
        setResult(current)
        const next = current.events.find(event => event.kind === 'scheduled')
        if (!next) return
        const delay = Math.min(scheduleExpiresAt(next) - now, 2_147_483_647)
        timer = setTimeout(() => {
          setResult(previous => previous && withoutElapsedSchedule(previous, Date.now()))
          void update()
        }, delay)
      } catch {
        if (active) setFailed(true)
      }
    }
    void update()
    return () => { active = false; clearTimeout(timer) }
  }, [load, eventMarket, attempt])

  if (failed) return <p className="mr-event-status" role="status">暂时无法读取{MARKET_LABEL[market]}市场事件 <button className="mr-text-button" onClick={() => setAttempt(value => value + 1)}>重试</button></p>
  if (!result) return <p className="mr-event-status" role="status">正在读取市场事件…</p>
  const { events, unavailable } = result
  const fallbackLinks = new Map<string, { href: string; label: string }>()
  for (const source of unavailable) {
    const link = EVENT_SOURCE_FALLBACK[source]
    if (link) fallbackLinks.set(link.href, link)
  }
  return <div className="mr-event-content">
    {!!events.length && <><p className="mr-event-time-zone">北京时间 · {eventMarket === 'cn' ? '国家统计局近期数据发布' : '美联储与美国 CPI 日程'} · 点击已发布事件时使用 DSH 模型生成摘要</p><ul>{events.map(event => <MarketEventCard key={`${event.at}:${event.url}`} event={event} market={eventMarket} preview={preview}/>)}</ul></>}
    {!!unavailable.length && <p className="mr-event-status"><span role="status">{unavailable.map(source => EVENT_SOURCE_LABEL[source]).join('、')}暂时无法读取</span>
      {[...fallbackLinks.values()].map(link => <span key={link.href}> · <a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a></span>)}
      {' '}<button className="mr-text-button" onClick={() => setAttempt(value => value + 1)}>重试</button>
    </p>}
    {!events.length && !unavailable.length && <p className="mr-event-status" role="status">近期暂无可显示的{MARKET_LABEL[market]}市场事件</p>}
  </div>
}

export function MarketEventsDisclosure({ market, load, preview }: { market: Market; load: RadarApi['marketEvents']; preview: RadarApi['marketEventPreview'] }) {
  const [expanded, setExpanded] = useState(false)
  const [hkFeed, setHkFeed] = useState<'us' | 'cn'>('us')
  const feedMarket: Market = market === 'hk' ? hkFeed : market
  return <details className="mr-market-events" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>市场事件<Icon name="arrow" size={13}/></summary>
    {expanded && <>
      {market === 'hk' && <div className="mr-event-content"><div className="mr-event-switcher" role="tablist" aria-label="港股关联事件源"><button type="button" role="tab" aria-selected={hkFeed === 'us'} className={hkFeed === 'us' ? 'mr-selected' : ''} onClick={() => setHkFeed('us')}>美联储与美国 CPI</button><button type="button" role="tab" aria-selected={hkFeed === 'cn'} className={hkFeed === 'cn' ? 'mr-selected' : ''} onClick={() => setHkFeed('cn')}>中国宏观发布</button></div></div>}
      <MarketEventList market={feedMarket} load={load} preview={preview}/>
    </>}
  </details>
}

const ECONOMIC_LABEL: Record<EconomicIndicatorId, string> = {
  cn_pmi: '中国制造业 PMI',
  cn_cpi: '中国 CPI 同比',
  payroll: '美国非农就业变化',
  cpi: '美国 CPI 同比',
}
const ECONOMIC_NOTE: Record<EconomicIndicatorId, string> = {
  cn_pmi: '高于 50% 为制造业扩张，低于 50% 为收缩',
  cn_cpi: '全国居民消费价格总水平同比变动',
  payroll: '季调后月度变化，前值可能修订',
  cpi: '未季调指数计算，同比基期缺失时显示暂无',
}
function EconomicCard({ indicator, preview }: { indicator: EconomicIndicator; preview: RadarApi['economicIndicatorPreview'] }) {
  const [analysis, setAnalysis] = useState<MarketEventPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  async function toggleAnalysis() {
    if (loading) return
    if (analysis) { setAnalysis(null); return }
    setLoading(true); setError('')
    try { const value = await preview(indicator.id, indicator.fetchedAt); if (mounted.current) setAnalysis(value) }
    catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : '解读暂不可用') }
    finally { if (mounted.current) setLoading(false) }
  }
  const cn = indicator.id === 'cn_pmi' || indicator.id === 'cn_cpi'
  const pmi = indicator.id === 'cn_pmi'
  const base = pmi ? 50 : 0
  const unit = indicator.id === 'payroll' ? '万人' : '%'
  const number = (value: number | null) => value === null ? '暂无' : `${!pmi && value > 0 ? '+' : ''}${value.toFixed(1)}`
  const max = Math.max(pmi ? 2 : 1, ...indicator.history.map(point => Math.abs((point.value ?? base) - base)))
  const source = indicator.sourceUrl ?? (cn ? 'https://www.stats.gov.cn/sj/zxfb/' : indicator.id === 'payroll' ? 'https://www.bls.gov/ces/' : 'https://www.bls.gov/cpi/')
  return <article className={`mr-economic-card${analysis ? ' mr-economic-card-expanded' : ''}`}>
    <div className="mr-economic-heading"><strong>{ECONOMIC_LABEL[indicator.id]}</strong><span>{indicator.period}</span></div>
    <div className="mr-economic-body"><div><strong className="mr-economic-value">{number(indicator.value)}</strong>{indicator.value !== null && <span className="mr-economic-unit">{unit}</span>}<p>前值 {number(indicator.previous)}{indicator.previous !== null && unit}</p></div>
      <div className="mr-economic-chart" role="img" aria-label={`近${indicator.history.length}个月：${indicator.history.map(point => `${point.period} ${number(point.value)}${point.value === null ? '' : unit}`).join('，')}`}>
        {indicator.history.map(point => {
          const delta = point.value === null ? null : point.value - base
          return <span className="mr-economic-column" key={point.period} title={`${point.period} ${number(point.value)}${point.value === null ? '' : unit}`}>
            {delta !== null && <i style={{ height: `${Math.max(2, Math.abs(delta) / max * 19)}px`, bottom: delta >= 0 ? '50%' : undefined, top: delta < 0 ? '50%' : undefined }}/>}</span>
        })}
      </div>
    </div>
    <p className="mr-economic-note">{ECONOMIC_NOTE[indicator.id]}</p>
    <a href={source} target="_blank" rel="noopener noreferrer">{indicator.sourceName ?? (cn ? '中国国家统计局' : '美国劳工统计局')} ↗</a>
    <button className="mr-text-button mr-economic-analysis" type="button" disabled={indicator.value === null || loading} aria-expanded={!!analysis} onClick={() => { void toggleAnalysis() }}>{loading ? '正在生成 AI 解读…' : analysis ? '收起 AI 解读' : '生成 AI 解读'}</button>
    {indicator.value === null && <p className="mr-economic-note">当前数据不足，暂无法生成判断。</p>}
    {error && <p className="mr-error" role="alert">{error} <button className="mr-text-button" onClick={() => { void toggleAnalysis() }}>重试</button></p>}
    {analysis && <AnalysisPreview value={analysis} title="数据摘要" stockMarket={cn ? 'cn' : 'us'}/>}
  </article>
}

export function EconomicIndicators({ load, preview }: { load: RadarApi['economicIndicators']; preview: RadarApi['economicIndicatorPreview'] }) {
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<EconomicIndicatorsResult | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!expanded) return
    let active = true
    setResult(null); setFailed(false)
    void load().then(value => { if (active) setResult(value) }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [expanded, load, attempt])
  const earliestFetched = result?.indicators.reduce((earliest, item) => !earliest || item.fetchedAt < earliest ? item.fetchedAt : earliest, '') ?? ''
  const latestFetched = result?.indicators.reduce((latest, item) => item.fetchedAt > latest ? item.fetchedAt : latest, '') ?? ''
  const fetchedLabel = latestFetched
    ? (earliestFetched === latestFetched ? EVENT_TIME.format(new Date(latestFetched)) : `${EVENT_TIME.format(new Date(earliestFetched))} — ${EVENT_TIME.format(new Date(latestFetched))}`)
    : ''
  return <details className="mr-economics" onToggle={event => setExpanded(event.currentTarget.open)}><summary>经济数据<Icon name="arrow" size={13}/></summary>
    {expanded && <div className="mr-economics-content">
      <p className="mr-economic-note">点击生成后将数据发送给 DSH 可用模型，可能产生模型用量。</p>
      {!result && !failed && <p className="mr-muted" role="status">正在读取经济数据…</p>}
      {result && <div className="mr-economic-grid">{result.indicators.map(indicator => <EconomicCard key={`${indicator.id}:${indicator.fetchedAt}`} indicator={indicator} preview={preview}/>)}</div>}
      {(failed || !!result?.unavailable.length) && <p className="mr-muted" role="status">{failed ? '经济数据暂时不可用' : `${result!.unavailable.map(id => ECONOMIC_LABEL[id]).join('、')}暂时不可用`} <button className="mr-text-button" onClick={() => setAttempt(value => value + 1)}>重试</button>{result?.unavailable.some(id => id === 'cn_pmi' || id === 'cn_cpi') && <> · <a href="https://www.stats.gov.cn/sj/zxfb/" target="_blank" rel="noopener noreferrer">查看国家统计局数据发布 ↗</a></>}</p>}
      {fetchedLabel && <p className="mr-economic-updated">数据获取于 {fetchedLabel}（北京时间）</p>}
    </div>}
  </details>
}
