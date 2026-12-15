import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { RadarController } from './controller.ts'
import { BENCHMARK_INSTRUMENTS, exportConfig, FX, GOLD, validateConfig } from './config.ts'
import { PriceChart, Sparkline } from './chart.tsx'
import { insertSnapshot } from './draft.ts'
import { briefingPromptText, computeHoldingMetrics, computePortfolioSummary, displayZone, formatMoney, formatPercent, formatPrice, formatQuoteTime, quoteStatusText, quoteTooltip, snapshotText, STATUS_LABEL } from './snapshot.ts'
import type { InputActions, ClientContext } from './host-types.ts'
import type { AlertKind, ChartRange, EconomicIndicator, EconomicIndicatorId, EconomicIndicatorsResult, Instrument, Market, MarketEvent, MarketEventPreview, MarketEventSource, MarketEventsResult, MarketImpact, PriceSeries, Quote, RadarApi, RadarConfig } from './types.ts'
import styles from './styles.css'

export const name = 'dsh-market-radar-client'
export const inject = ['slots', 'connection', 'shortcuts']
const MARKET_LABEL: Record<Market, string> = { gold: '黄金', cn: 'A 股', hk: '港股', us: '美股', fx: '汇率' }
const MARKET_BADGE: Record<Market, string> = { gold: '金', cn: 'A', hk: 'HK', us: 'US', fx: 'FX' }
const compactSymbol = (i: Instrument) => i.market === 'cn' || i.market === 'hk' ? i.symbol.replace(/^(?:sh|sz|bj|hk)/, '') : i.symbol
async function saveDesktopNotify(radar: RadarController, enabled: boolean, setNote: (msg: string) => void): Promise<void> {
  setNote('')
  if (enabled && typeof Notification !== 'undefined') {
    let permission = Notification.permission
    if (permission === 'default') permission = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission)
    if (permission === 'denied') setNote('系统或浏览器已禁止通知权限，请在系统设置中放行后重试。')
  }
  await radar.save(c => { c.desktopNotify = enabled }).catch(() => {})
}
function Icon({ name = 'radar', size = 16 }: { name?: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    radar: <><path d="M3 17 8 11l4 3 8-10"/><path d="M3 4v16h18"/></>,
    close: <path d="m6 6 12 12M6 18 18 6"/>, plus: <path d="M12 5v14M5 12h14"/>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 11-2l3 3M4 16l3 3a7 7 0 0 0 11-2"/></>,
    hide: <><path d="m3 3 18 18M10 5c6-1 10 7 10 7a17 17 0 0 1-3 4M6 6a17 17 0 0 0-4 6s4 8 10 7a10 10 0 0 0 3-1"/><path d="M9 9a4 4 0 0 0 6 6"/></>,
    bell: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9ZM10 21h4"/></>,
    settings: <><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></>,
    pin: <><path d="m8 3 8 0-1 5 4 5H5l4-5-1-5ZM12 13v8"/></>,
    back: <path d="m14 5-7 7 7 7"/>, up: <path d="m6 14 6-6 6 6"/>, down: <path d="m6 10 6 6 6-6"/>,
    trash: <><path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/></>,
    chat: <path d="M4 4h16v12H9l-5 4V4Z"/>, arrow: <path d="m9 5 7 7-7 7"/>,
    download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></>,
    upload: <><path d="M12 15V3m-5 5 5-5 5 5M4 16v5h16v-5"/></>,
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.radar}</svg>
}
function useRadar(radar: RadarController) { return useSyncExternalStore(radar.subscribe, radar.getSnapshot, radar.getSnapshot) }
function IconButton({ icon, label, onClick, disabled, active }: { icon: string; label: string; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return <button type="button" className={`mr-icon-button ${active ? 'mr-active' : ''}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}><Icon name={icon}/></button>
}
const displayName = (i: Instrument, quote?: Quote) => quote?.instrument.name ?? i.name
function Change({ quote }: { quote?: Quote }) { return <span className={`mr-change ${(quote?.changePercent ?? 0) >= 0 ? 'mr-up' : 'mr-down'}`}>{formatPercent(quote?.changePercent)}</span> }

function BottomBar({ radar }: { radar: RadarController }) {
  const state = useRadar(radar)
  const [page, setPage] = useState(0)
  const [hovered, setHovered] = useState(false)
  useEffect(() => { radar.patch({ bottomMounted: true }); return () => { radar.patch({ bottomMounted: false }) } }, [radar])
  const { config, quotes } = state.snapshot
  const pinnedSet = new Set(config.pinned)
  const pool = config.carousel
    ? [...config.pinned.flatMap(id => config.instruments.find(i => i.id === id) ? [config.instruments.find(i => i.id === id)!] : []), ...config.instruments.filter(i => !pinnedSet.has(i.id))]
    : config.pinned.flatMap(id => config.instruments.find(i => i.id === id) ? [config.instruments.find(i => i.id === id)!] : [])
  const totalPages = Math.max(1, Math.ceil(pool.length / 3))
  const activePage = config.carousel ? page % totalPages : 0
  const intervalMs = Math.max(5, config.carouselIntervalSeconds ?? 15) * 1000
  useEffect(() => {
    if (!config.carousel || totalPages <= 1 || hovered || radar.hidden) return
    const t = setInterval(() => setPage(p => (p + 1) % totalPages), intervalMs)
    return () => clearInterval(t)
  }, [config.carousel, totalPages, hovered, intervalMs, radar.hidden])
  if (radar.hidden) return null
  const unread = state.snapshot.alerts.filter(alert => !alert.read).length
  const visible = config.carousel ? pool.slice(activePage * 3, activePage * 3 + 3) : pool
  return <div className="mr-root mr-bar" data-market-radar="" data-colors={config.colorMode} data-minimal={config.minimalBar ? 'true' : undefined} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
    <button className="mr-brand-button" onClick={() => radar.setOpen(!state.open)} title="打开行情雷达"><Icon size={14}/><span>行情雷达</span></button>
    <div className="mr-tickers">
      {visible.map(i => {
        const original = quotes[i.id]
        const q = original && !state.connected ? { ...original, status: 'error' as const } : original
        const name = displayName(i, q)
        return <button className="mr-ticker" key={i.id} onClick={() => { window.dispatchEvent(new CustomEvent('market-radar-select', { detail: i.id })); radar.setOpen(true) }} title={quoteTooltip(name, q, state.connected ? state.snapshot.errors?.[i.id] : '连接失败')}>
          <span className="mr-ticker-name">{config.minimalBar ? compactSymbol(i) : i.market === 'gold' ? i.symbol : name}</span><strong>{formatPrice(q?.price)}</strong><Change quote={q}/>{(!state.connected || state.snapshot.errors?.[i.id] || (q && q.status !== 'live')) && <span className="mr-stale-dot" aria-label={!state.connected || state.snapshot.errors?.[i.id] ? '连接失败' : quoteStatusText(q!)}/>}
        </button>
      })}
      {!visible.length && <button className="mr-ticker" onClick={() => radar.setOpen(true)}>添加重点自选</button>}
    </div>
    {config.carousel && totalPages > 1 && <span className="mr-bar-page">{activePage + 1}/{totalPages}</span>}
    <span className={`mr-connection-dot ${state.connected ? 'mr-online' : ''}`} title={state.connected ? '行情服务已连接' : '正在连接行情服务'}/>
    {unread > 0 && <button className="mr-alert-count" title="查看未读提醒" aria-label={`${unread} 条未读提醒`} onClick={() => { window.dispatchEvent(new Event('market-radar-alerts')); radar.setOpen(true) }}><Icon name="bell" size={12}/>{unread}</button>}
    <button className="mr-bar-hide" title="隐藏行情并静音（Ctrl/⌘+Shift+F9 恢复）" aria-label="隐藏行情并静音" onClick={() => { void radar.toggleHidden() }}><Icon name="hide" size={13}/></button>
  </div>
}
function AddInstrument({ radar, done }: { radar: RadarController; done: () => void }) {
  const state = useRadar(radar)
  const [market, setMarket] = useState<Market>('cn')
  const [symbol, setSymbol] = useState('')
  const [candidates, setCandidates] = useState<Instrument[]>([])
  const query = useRef(0)
  const [finding, setFinding] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => { query.current++ }, [])
  async function find(e: FormEvent) {
    e.preventDefault(); setError(''); setCandidates([]); setFinding(true)
    const current = ++query.current
    try {
      const results = market === 'cn' && /^\d{6}$/.test(symbol.trim()) ? await radar.api.candidates(symbol.trim()) : [await radar.api.resolve(market, symbol)]
      if (query.current === current) { setCandidates(results); if (!results.length) setError('未找到标的，请输入带交易所前缀的代码重试') }
    }
    catch (e) { if (query.current === current) setError(e instanceof Error ? e.message : '查询失败') }
    finally { if (query.current === current) setFinding(false) }
  }
  return <section className="mr-section"><h3>添加自选</h3><p className="mr-muted">核对市场与标的名称后，加入你的自选。</p>
    <form onSubmit={e => { void find(e) }}>
      <label>市场<select value={market} onChange={e => { query.current++; setFinding(false); setMarket(e.target.value as Market); setCandidates([]); setSymbol(''); setError('') }}>{Object.entries(MARKET_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label>代码{market === 'gold' || market === 'fx'
        ? <select value={symbol} onChange={e => { query.current++; setFinding(false); setSymbol(e.target.value); setCandidates([]); setError('') }}><option value="">{market === 'gold' ? '请选择黄金报价' : '请选择汇率或宏观报价'}</option>{(market === 'gold' ? GOLD : FX).map(i => <option key={i.id} value={i.symbol}>{i.name} · {i.symbol}</option>)}</select>
        : <input autoFocus value={symbol} placeholder={market === 'cn' ? '600519 / sh600519 / 000001' : market === 'hk' ? '00700 / 700 / HSI / HSTECH' : 'AAPL / VOO / BRK.B / .INX'} maxLength={20} onChange={e => { query.current++; setFinding(false); setSymbol(e.target.value); setCandidates([]); setError('') }}/>}</label>
      {market === 'cn' && <p className="mr-muted">六位代码可查询候选；上证指数与平安银行均为 000001，请核对交易所。</p>}
      {market === 'hk' && <p className="mr-muted">港股支持 5 位数字代码（如 00700、700）及恒生指数 HSI、HSTECH、HSCEI。</p>}
      {market === 'fx' && <p className="mr-muted">支持人民币汇率（USDCNH / USDCNY）、美元指数（DXY）及 10 年期美债收益率（US10Y）。</p>}
      <button className="mr-button mr-primary" disabled={!symbol.trim() || finding || !state.connected}>{finding ? '正在查找…' : '查找标的'}</button>
    </form>
    {error && <p className="mr-error" role="alert">{error}</p>}
    {candidates.map(candidate => <div className="mr-candidate" key={candidate.id}><div><strong>{candidate.name}</strong><span>{MARKET_LABEL[candidate.market]} · {candidate.symbol} · {candidate.currency}/{candidate.unit}</span></div><button className="mr-button mr-primary" disabled={state.busy || state.snapshot.config.instruments.some(i => i.id === candidate.id)} onClick={() => {
      void radar.save(c => { if (c.instruments.some(i => i.id === candidate.id)) throw new Error('该标的已在自选中'); c.instruments.push(candidate); if (c.pinned.length < 3) c.pinned.push(candidate.id) }).then(() => { done(); void radar.refresh() }).catch(() => {})
    }}>{state.snapshot.config.instruments.some(i => i.id === candidate.id) ? '已在自选' : '确认添加'}</button></div>)}
  </section>
}
function Rules({ radar, instrumentId }: { radar: RadarController; instrumentId?: string }) {
  const state = useRadar(radar)
  const config = state.snapshot.config
  const [id, setId] = useState(instrumentId ?? config.instruments[0]?.id ?? '')
  const [kind, setKind] = useState<AlertKind>('above')
  const [value, setValue] = useState('')
  const [cooldown, setCooldown] = useState('15')
  const [once, setOnce] = useState(false)
  const [error, setError] = useState('')
  const [notifyNote, setNotifyNote] = useState('')
  const selectedId = config.instruments.some(i => i.id === id) ? id : (config.instruments[0]?.id ?? '')
  const isGoldSelected = selectedId === 'gold:XAU' || selectedId === 'gold:AU9999'
  const effectiveKind = !isGoldSelected && (kind === 'spread_above' || kind === 'spread_below') ? 'above' : kind
  const isSpreadKind = effectiveKind === 'spread_above' || effectiveKind === 'spread_below'
  const rules = config.alerts.filter(a => !instrumentId || a.instrumentId === selectedId)
  return <section className="mr-section"><h3>提醒规则</h3><p className="mr-muted">以最新有效报价判断；先建立基线，再在穿越阈值时提醒。隐藏模式下静音。</p>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.desktopNotify} disabled={state.busy} onChange={e => { void saveDesktopNotify(radar, e.target.checked, setNotifyNote) }}/><span><strong>触发时发送系统桌面通知</strong><small>隐藏模式下依旧静音；需系统允许桌面通知权限。</small></span></label></div>
    {notifyNote && <p className="mr-muted" role="status">{notifyNote}</p>}
    <form onSubmit={e => {
      e.preventDefault(); setError('')
      if (!selectedId) return
      const num = Number(value), cool = Number(cooldown)
      const validVal = isSpreadKind ? (Number.isFinite(num) && Math.abs(num) <= 1000) : (Number.isFinite(num) && num > 0)
      if (!validVal || !Number.isInteger(cool) || cool < 1 || cool > 1440) { setError(isSpreadKind ? '请输入 -1000 至 1000 的价差阈值及 1–1440 分钟冷却' : '请输入正数阈值及 1–1440 分钟冷却时间'); return }
      void radar.save(c => c.alerts.push({ id: crypto.randomUUID(), instrumentId: selectedId, kind: effectiveKind, value: num, cooldownMinutes: cool, enabled: true, ...(once ? { once: true } : {}) })).then(() => { setValue(''); setOnce(false) }).catch(() => {})
    }}>
      <label>标的<select value={selectedId} onChange={e => setId(e.target.value)}>{config.instruments.map(i => <option key={i.id} value={i.id}>{displayName(i, state.snapshot.quotes[i.id])} · {i.symbol}</option>)}</select></label>
      <div className="mr-form-row"><label>条件<select value={effectiveKind} onChange={e => setKind(e.target.value as AlertKind)}><option value="above">价格高于或等于</option><option value="below">价格低于或等于</option><option value="move_up">当日涨幅达到</option><option value="move_down">当日跌幅达到</option><option value="move">当日涨跌幅绝对值达到</option>{isGoldSelected && <><option value="spread_above">沪金价差高于或等于（元/克）</option><option value="spread_below">沪金价差低于或等于（元/克）</option></>}</select></label><label>阈值{effectiveKind.startsWith('move') ? '（%）' : isSpreadKind ? '（元/克）' : ''}<input type="number" min={isSpreadKind ? undefined : '0'} step="any" value={value} onChange={e => setValue(e.target.value)} placeholder={effectiveKind.startsWith('move') ? '3' : isSpreadKind ? '5 或 -5' : '目标价格'} required/></label></div>
      {effectiveKind.startsWith('move') && <p className="mr-muted">请输入正数；例如 3 表示{effectiveKind === 'move_up' ? '上涨 +3%' : effectiveKind === 'move_down' ? '下跌 -3%' : '上涨 +3% 或下跌 -3%'}。</p>}
      <label>冷却时间（分钟）<input type="number" min="1" max="1440" value={cooldown} onChange={e => setCooldown(e.target.value)} required/></label>
      <label className="mr-switch"><input type="checkbox" checked={once} onChange={e => setOnce(e.target.checked)}/><span><strong>一次性提醒</strong><small>穿越触发一次后自动停用并保存，减少重复打扰。</small></span></label>
      <button className="mr-button mr-primary" disabled={state.busy || !selectedId || !value || !state.connected}>添加提醒</button>
    </form>
    {error && <p className="mr-error">{error}</p>}
    <div className="mr-rule-list">{rules.map(rule => {
      const inst = config.instruments.find(i => i.id === rule.instrumentId)
      const label = rule.kind === 'above' ? '价格 ≥' : rule.kind === 'below' ? '价格 ≤' : rule.kind === 'move_up' ? '当日涨幅 ≥' : rule.kind === 'move_down' ? '当日跌幅 ≥' : rule.kind === 'spread_above' ? '沪金价差 ≥' : rule.kind === 'spread_below' ? '沪金价差 ≤' : '|当日涨跌幅| ≥'
      const unit = rule.kind.startsWith('move') ? '%' : rule.kind.startsWith('spread_') ? ' 元/克' : ''
      return <div className="mr-rule" key={rule.id}><label className="mr-switch"><input type="checkbox" checked={rule.enabled} disabled={state.busy} onChange={e => { const enabled = e.target.checked; void radar.save(c => { const target = c.alerts.find(a => a.id === rule.id); if (target) target.enabled = enabled }).catch(() => {}) }}/><span><strong>{inst ? displayName(inst, state.snapshot.quotes[rule.instrumentId]) : rule.instrumentId}</strong><small>{label} {rule.value}{unit} · 冷却 {rule.cooldownMinutes} 分钟{rule.once ? ' · 一次性' : ''}</small></span></label><IconButton icon="trash" label="删除提醒" disabled={state.busy} onClick={() => { void radar.save(c => { c.alerts = c.alerts.filter(a => a.id !== rule.id) }).catch(() => {}) }}/></div>
    })}{!rules.length && <p className="mr-empty-small">尚未设置提醒</p>}</div>
    {!instrumentId && state.snapshot.alerts.length > 0 && <><h3 className="mr-spaced">最近提醒</h3>{state.snapshot.alerts.some(a => !a.read) && <button className="mr-button" onClick={() => { void radar.acknowledgeAlerts(state.snapshot.alerts.filter(a => !a.read).map(a => a.id)) }}>标记已读</button>}{state.snapshot.alerts.map(a => <div className="mr-alert-item" key={a.id}><span>{!a.read && '未读 · '}{a.text}</span><small>{new Date(a.at).toLocaleTimeString('zh-CN', { hour12: false })}</small></div>)}</>}
  </section>
}
function Settings({ radar }: { radar: RadarController }) {
  const state = useRadar(radar)
  const config = state.snapshot.config
  const [pending, setPending] = useState<RadarConfig | null>(null)
  const [error, setError] = useState('')
  const [notifyNote, setNotifyNote] = useState('')
  const input = useRef<HTMLInputElement>(null)
  return <section className="mr-section"><h3>显示与备份</h3>
    <label>涨跌颜色<select value={config.colorMode} disabled={state.busy} onChange={e => { const colorMode = e.target.value as RadarConfig['colorMode']; void radar.save(c => { c.colorMode = colorMode }).catch(() => {}) }}><option value="red-up">红涨绿跌</option><option value="green-up">绿涨红跌</option></select></label>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.minimalBar} disabled={state.busy} onChange={e => { const v = e.target.checked; void radar.save(c => { c.minimalBar = v }).catch(() => {}) }}/><span><strong>底栏防窥极简模式</strong><small>底栏只展示标的代码与灰阶数字，隐藏中文名和红绿涨跌色。</small></span></label></div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.hideHoldings} disabled={state.busy} onChange={e => { const v = e.target.checked; void radar.save(c => { c.hideHoldings = v }).catch(() => {}) }}/><span><strong>隐藏持仓金额与盈亏</strong><small>开启后，自选列表、详情与 AI 对话读取对成本及盈亏统一脱敏。</small></span></label></div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.desktopNotify} disabled={state.busy} onChange={e => { void saveDesktopNotify(radar, e.target.checked, setNotifyNote) }}/><span><strong>系统桌面通知提醒</strong><small>到达阈值时同步弹出系统级通知，隐藏模式下强制静音。</small></span></label></div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.showSparklines} disabled={state.busy} onChange={e => { const v = e.target.checked; void radar.save(c => { c.showSparklines = v }).catch(() => {}) }}/><span><strong>列表显示微缩走势线</strong><small>仅复用内存中已采集或已打开的当日分时数据，绝不新增网络请求。</small></span></label></div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.carousel} disabled={state.busy} onChange={e => { const v = e.target.checked; void radar.save(c => { c.carousel = v; if (v && !c.carouselIntervalSeconds) c.carouselIntervalSeconds = 15 }).catch(() => {}) }}/><span><strong>底栏低频自动轮播</strong><small>自选超过 3 只时按固定节奏分页轮播全部自选（悬停暂停，防窥模式同样生效）。</small></span></label>{config.carousel && <label style={{ marginTop: 8 }}>轮播间隔（秒）<select value={config.carouselIntervalSeconds ?? 15} disabled={state.busy} onChange={e => { const sec = Number(e.target.value); void radar.save(c => { c.carouselIntervalSeconds = sec }).catch(() => {}) }}><option value="10">10 秒</option><option value="15">15 秒</option><option value="30">30 秒</option><option value="60">60 秒</option></select></label>}</div>
    {notifyNote && <p className="mr-muted" role="status">{notifyNote}</p>}
    <div className="mr-setting-note"><Icon name="hide"/><div><strong>一键隐藏并静音</strong><p>Ctrl / ⌘ + Shift + F9 隐藏或恢复，仅在 DSH 窗口获得焦点时生效。</p></div></div>
    <p className="mr-muted">可在宿主的快捷键设置中查找“行情雷达：隐藏或恢复”并修改绑定；macOS 默认为 Command + Shift + F9。</p>
    <div className="mr-button-row"><button className="mr-button" onClick={() => {
      const url = URL.createObjectURL(new Blob([exportConfig(config)], { type: 'application/json' }))
      const link = document.createElement('a'); link.href = url; link.download = `dsh-market-radar-${new Date().toISOString().slice(0, 10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }}><Icon name="download"/>导出配置</button><button className="mr-button" onClick={() => input.current?.click()}><Icon name="upload"/>导入配置</button></div>
    <input hidden ref={input} type="file" accept=".json,application/json" onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ''; if (!file) return
      setPending(null); setError('')
      if (file.size > 1_000_000) { setError('配置文件过大'); return }
      void file.text().then(text => setPending(validateConfig(JSON.parse(text)))).catch(e => setError(e instanceof Error ? e.message : '无法读取配置文件'))
    }}/>
    {pending && <div className="mr-import-preview"><strong>确认替换当前配置</strong><p>{pending.instruments.length} 个自选 · {pending.alerts.length} 条提醒。保留当前隐藏状态。</p><div className="mr-button-row"><button className="mr-button" onClick={() => setPending(null)}>取消</button><button className="mr-button mr-primary" disabled={state.busy} onClick={() => { void radar.save(c => { const { revision, hidden } = c; for (const k of Object.keys(c)) delete (c as unknown as Record<string, unknown>)[k]; Object.assign(c, pending, { revision, hidden }) }).then(() => { setPending(null); radar.notify('配置已导入'); void radar.refresh() }).catch(() => {}) }}>确认导入</button></div></div>}
    {error && <p className="mr-error" role="alert">{error}</p>}
    <div className="mr-source-note"><h3>数据与运行</h3><p>A 股、港股与美股报价来自腾讯财经（异常时自动切至新浪财经备用源），黄金与人民币汇率来自新浪财经；美股走势与美元指数（DXY）/10年期美债收益率（US10Y）主源为 Yahoo Finance（DXY 不可用时自动回退新浪财经），美股日线不可用时自动回退腾讯财经；美国非农/CPI 主源为美国劳工统计局（受限时自动回退圣路易斯联储 FRED 官方镜像）；黄金日线还可能来自上海黄金交易所。免费数据可能存在延迟或暂时不可用。</p><p>监测在 DSH 运行且电脑保持唤醒时进行。自选、持仓和提醒保存在本机当前 profile。</p><p>已内置 A 股、港股与美股官方节假日与半日市日历（覆盖当年及已公告年度，未收录年份自动平滑回退常规交易时段）。</p></div>
    {state.snapshot.diagnostics && state.snapshot.diagnostics.length > 0 && <details className="mr-holdings"><summary><span>连接与数据源诊断</span><Icon name="arrow" size={13}/></summary><div className="mr-holdings-body">{state.snapshot.diagnostics.map(d => <div className="mr-diag-row" key={d.market}><strong>{MARKET_LABEL[d.market]} · {d.activeSource}</strong><span>{d.lastOkAt ? `最近成功 ${EVENT_TIME.format(new Date(d.lastOkAt))}` : '尚未成功'}{d.fallbackCount > 0 ? ` · 备用切源 ${d.fallbackCount} 次` : ''}{d.consecutiveFailures > 0 ? ` · 连续失败 ${d.consecutiveFailures} 次（${d.lastError ?? ''}）` : ''}</span></div>)}</div></details>}
  </section>
}
const EVENT_SOURCE_LABEL = { fed: '美联储', bls: '美国劳工统计局', nyfed: '纽约联储日历', nbs: '国家统计局' }
const EVENT_SOURCE_FALLBACK: Partial<Record<MarketEventSource, { href: string; label: string }>> = {
  fed: { href: 'https://www.federalreserve.gov/newsevents/pressreleases.htm', label: '查看美联储公告' },
  bls: { href: 'https://www.newyorkfed.org/research/calendars/nationalecon_cal', label: '查看纽约联储日历' },
  nyfed: { href: 'https://www.newyorkfed.org/research/calendars/nationalecon_cal', label: '查看纽约联储日历' },
  nbs: { href: 'https://www.stats.gov.cn/sj/zxfb/', label: '查看国家统计局数据发布' },
}
const EVENT_TIME = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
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
        // Browsers can only schedule a timeout up to about 24.8 days away.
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

function MarketEventsDisclosure({ market, load, preview }: { market: Market; load: RadarApi['marketEvents']; preview: RadarApi['marketEventPreview'] }) {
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

function EconomicIndicators({ load, preview }: { load: RadarApi['economicIndicators']; preview: RadarApi['economicIndicatorPreview'] }) {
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

function SnapshotPreview({ radar, preview, onClose }: { radar: RadarController; preview: string; onClose: () => void }) {
  const state = useRadar(radar)
  return <div className="mr-snapshot-preview"><h4>放入对话前预览</h4><pre>{preview}</pre><p className="mr-muted">加入草稿后由你发送，已有文字和附件会保留。</p><div className="mr-button-row"><button className="mr-button" onClick={onClose}>取消</button><button className="mr-button mr-primary" disabled={!state.draftReady} onClick={() => {
    if (radar.insertDraft(preview)) { onClose(); radar.notify('已放入当前对话草稿') }
    else radar.patch({ error: '当前对话暂不能编辑，请返回对话后重试。' })
  }}>放入对话</button></div>{!state.draftReady && <p className="mr-muted">请先打开一个可编辑的 DSH 对话。</p>}</div>
}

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

function InstrumentDetail({ radar, instrument, onBack, onRules }: { radar: RadarController; instrument: Instrument; onBack: () => void; onRules: () => void }) {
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
  return <section className="mr-detail"><button className="mr-text-button mr-back" onClick={onBack}><Icon name="back"/>返回自选</button>
    <div className="mr-detail-heading"><div><span className={`mr-market-tag mr-tag-${instrument.market}`}>{MARKET_LABEL[instrument.market]}</span><h3>{displayInstrument.name}</h3><p>{displayInstrument.symbol} · {displayInstrument.currency}/{displayInstrument.unit}</p></div><IconButton icon="bell" label="设置此标的提醒" onClick={onRules}/></div>
    <div className="mr-detail-price"><strong>{formatPrice(quote?.price)}</strong><Change quote={quote}/></div>
    <div className="mr-detail-status"><span className={`mr-status mr-status-${quote?.status ?? 'unknown'}`}>{quote ? quoteStatusText(quote) : '等待报价'}</span>{quote?.asOf && <span>{formatQuoteTime(displayInstrument, quote.asOf) ?? '时间未知'}</span>}</div>
    {spread && <div className="mr-spread-card"><strong>沪金内外盘价差：{spread.spreadPerGram >= 0 ? '+' : ''}{spread.spreadPerGram.toFixed(2)} 元/克（{formatPercent(spread.spreadPercent)}）</strong><span>伦敦金按 USD/CNH {spread.usdCnh.toFixed(4)} 折合 {spread.xauCnyPerGram.toFixed(2)} 元/克（参考金交所 1 盎司 = 31.1035 克）</span></div>}
    {state.snapshot.errors?.[instrument.id] && <p className="mr-error">{state.snapshot.errors[instrument.id]}</p>}
    <div className="mr-chart-title"><h4>价格走势</h4><span>{displayZone(displayInstrument) === 'America/New_York' ? '纽约时间' : '北京时间'}</span></div>
    <div className="mr-chart-ranges" role="group" aria-label="走势时间范围">{([['1d', '1天'], ['5d', '5天'], ['1m', '1月'], ['6m', '半年'], ['ytd', 'YTD'], ['1y', '1年'], ['5y', '5年'], ['max', 'Max']] as const).map(([value, label]) => <button key={value} type="button" title={value === 'ytd' ? '年初至今' : value === 'max' ? '当前接口及请求上限内的历史' : undefined} className={range === value ? 'mr-selected' : ''} aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>)}</div>
    <div className="mr-compare-bar"><select className="mr-compare-select" aria-label="叠加对比基准" value={compareId} onChange={e => setCompareId(e.target.value)}><option value="">叠加相对强弱基准：无</option>{compareChoices.map(c => <option key={c.id} value={c.id} disabled={range === '1d' && displayZone(c) !== displayZone(displayInstrument)}>{c.name}（{c.symbol}）</option>)}</select>{compareId !== (state.snapshot.config.defaultCompare?.[instrument.id] ?? '') && <button type="button" className="mr-text-button" disabled={state.busy} onClick={() => { void radar.save(c => { c.defaultCompare ??= {}; if (compareId) c.defaultCompare[instrument.id] = compareId; else delete c.defaultCompare[instrument.id] }).then(() => radar.notify('已更新默认对比基准')).catch(() => {}) }}>{compareId ? '设为默认' : '清除默认'}</button>}</div>
    {compareError && <p className="mr-muted">{compareError}</p>}
    {series?.instrumentId === instrument.id && series.range === range ? <PriceChart key={`${instrument.id}:${range}`} series={series} instrument={displayInstrument} comparison={compareTarget && compareSeries?.instrumentId === compareTarget.id && compareSeries.range === range ? { instrument: compareTarget, series: compareSeries } : undefined}/> : <div className="mr-chart-empty">{error || '正在读取走势…'}</div>}
    <HoldingDetails radar={radar} instrument={instrument} quote={quote} hideHoldings={state.snapshot.config.hideHoldings}/>
    <MarketEventsDisclosure market={instrument.market} load={radar.api.marketEvents} preview={radar.api.marketEventPreview}/>
    <div className="mr-detail-data"><div><span>昨收</span><strong>{formatPrice(quote?.previousClose ?? undefined)}</strong></div><div><span>涨跌额</span><strong>{quote?.change == null ? '—' : `${quote.change >= 0 ? '+' : ''}${formatPrice(quote.change)}`}</strong></div><div><span>来源</span><strong>{quote?.source ?? '—'}</strong></div></div>
    <button className="mr-button mr-primary mr-full" disabled={!quote || !state.connected || quote.status === 'error'} onClick={() => { if (quote) setPreview(snapshotText([quote], { goldSpread: spread, hideHoldings: state.snapshot.config.hideHoldings })) }}><Icon name="chat"/>准备行情快照</button>
    {preview && <SnapshotPreview radar={radar} preview={preview} onClose={() => setPreview('')}/>}
  </section>
}
function PortfolioCard({ radar }: { radar: RadarController }) {
  const state = useRadar(radar)
  const config = state.snapshot.config
  if (!config.instruments.some(i => (i.costPrice ?? 0) > 0 && (i.shares ?? 0) > 0)) return null
  const currency = config.portfolioCurrency ?? 'CNY'
  const summary = computePortfolioSummary(config.instruments, state.snapshot.quotes, currency, state.snapshot.fxRates)
  const hide = !!config.hideHoldings
  return <details className="mr-portfolio"><summary><span>持仓总览（{currency}）{summary && summary.count > 0 ? ` · ${hide ? '****' : formatPercent(summary.totalReturnPercent)}` : ''}</span><Icon name="arrow" size={13}/></summary>
    <div className="mr-portfolio-body">
      <div className="mr-portfolio-top"><span className="mr-muted">折算币种</span><div className="mr-event-switcher">{(['CNY', 'USD'] as const).map(c => <button key={c} type="button" className={currency === c ? 'mr-selected' : ''} disabled={state.busy} onClick={() => { void radar.save(cfg => { cfg.portfolioCurrency = c }).catch(() => {}) }}>{c}</button>)}</div></div>
      {summary && summary.count > 0 && <div className="mr-holdings-grid">
        <div><span>估算总市值</span><strong>{hide ? '****' : `${formatMoney(summary.totalMarketValue)} ${currency}`}</strong></div>
        <div><span>累计浮盈</span><strong className={hide ? undefined : summary.totalPnl >= 0 ? 'mr-up' : 'mr-down'}>{hide ? '****' : `${summary.totalPnl >= 0 ? '+' : ''}${formatMoney(summary.totalPnl)} ${currency}`}</strong></div>
        <div><span>总收益率</span><strong className={hide ? undefined : summary.totalReturnPercent >= 0 ? 'mr-up' : 'mr-down'}>{hide ? '****' : formatPercent(summary.totalReturnPercent)}</strong></div>
        <div><span>当日盈亏</span><strong className={hide || summary.dayPnl === null ? undefined : summary.dayPnl >= 0 ? 'mr-up' : 'mr-down'}>{hide ? '****' : summary.dayPnl === null ? '—' : `${summary.dayPnl >= 0 ? '+' : ''}${formatMoney(summary.dayPnl)} ${currency}`}</strong></div>
      </div>}
      {summary && summary.marketWeights.length > 0 && <div className="mr-portfolio-weights">{summary.marketWeights.map(w => <span key={w.market}>{MARKET_LABEL[w.market]} {w.weightPercent.toFixed(1)}%</span>)}</div>}
      {summary && summary.skippedCount > 0 && <p className="mr-muted">有 {summary.skippedCount} 只持仓尚缺参考汇率暂未计入。</p>}
      <p className="mr-portfolio-note">按参考实时汇率折算，非银行实际结售汇价格。</p>
    </div>
  </details>
}
function Dashboard({ radar }: { radar: RadarController }) {
  const state = useRadar(radar)
  const [tab, setTab] = useState<'all' | Market>('all')
  const [groupTab, setGroupTab] = useState<string>('all')
  const [groupMgrOpen, setGroupMgrOpen] = useState(false)
  const [newGroup, setNewGroup] = useState('')
  const [editingGroup, setEditingGroup] = useState<{ id: string; name: string } | null>(null)
  const [page, setPage] = useState<'list' | 'add' | 'rules' | 'settings'>('list')
  const [selected, setSelected] = useState<string | null>(null)
  const [preview, setPreview] = useState('')
  const panel = useRef<HTMLElement>(null)
  const rulesFor = useRef<string | undefined>(undefined)
  useEffect(() => {
    const select = (e: Event) => { setSelected((e as CustomEvent<string>).detail); setPage('list') }
    const alerts = () => { rulesFor.current = undefined; setPage('rules') }
    window.addEventListener('market-radar-select', select)
    window.addEventListener('market-radar-alerts', alerts)
    return () => { window.removeEventListener('market-radar-select', select); window.removeEventListener('market-radar-alerts', alerts) }
  }, [])
  useEffect(() => {
    if (!state.open || radar.hidden) return
    const outside = (e: PointerEvent) => {
      const target = e.target
      if (target instanceof Element && !target.closest('[data-market-radar]')) radar.setOpen(false)
    }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !(e.target instanceof Element && e.target.closest('[role="dialog"]:not(.mr-panel)'))) { e.preventDefault(); radar.setOpen(false) } }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', esc) }
  }, [state.open, radar])
  const config = state.snapshot.config
  const activeGroupTab = groupTab === 'all' || config.groups.some(g => g.id === groupTab) ? groupTab : 'all'
  const instrument = config.instruments.find(i => i.id === selected)
  const list = config.instruments.filter(i => (tab === 'all' || i.market === tab) && (activeGroupTab === 'all' || i.groupId === activeGroupTab))
  const groupPortfolio = activeGroupTab !== 'all' ? computePortfolioSummary(list, state.snapshot.quotes, config.portfolioCurrency ?? 'CNY', state.snapshot.fxRates) : null
  if (radar.hidden) return null
  return <div className="mr-root mr-overlay" data-market-radar="" data-colors={config.colorMode}>
    {!state.bottomMounted && state.connected && <button className="mr-fallback" title="打开行情雷达" onClick={() => radar.setOpen(!state.open)}><Icon/><span>行情</span></button>}
    {state.open && <aside className="mr-panel" ref={panel} role="dialog" aria-modal="false" aria-label="行情雷达" onPointerDown={e => { if (!(e.target instanceof Element && e.target.closest('details.mr-row-menu'))) for (const el of panel.current?.querySelectorAll('details.mr-row-menu[open]') ?? []) el.removeAttribute('open') }}>
      <header className="mr-header"><div className="mr-header-title"><span className="mr-logo"><Icon size={20}/></span><div><h2>行情雷达</h2><p>黄金 · A 股 · 港股 · 美股 · 汇率</p></div></div><div className="mr-header-actions"><IconButton icon="refresh" label="刷新行情" disabled={state.busy} onClick={() => { void radar.refresh() }}/><IconButton icon="hide" label="隐藏行情并静音（Ctrl/⌘+Shift+F9 恢复）" onClick={() => { void radar.toggleHidden() }}/><IconButton icon="close" label="关闭看板" onClick={() => radar.setOpen(false)}/></div></header>
      <nav className="mr-navigation" aria-label="看板页面"><button className={page === 'list' ? 'mr-selected' : ''} onClick={() => { setPage('list'); setSelected(null) }}>自选行情</button><button className={page === 'rules' ? 'mr-selected' : ''} onClick={() => { rulesFor.current = undefined; setPage('rules') }}><Icon name="bell" size={14}/>提醒{state.snapshot.alerts.some(a => !a.read) && <span className="mr-nav-count">{state.snapshot.alerts.filter(a => !a.read).length}</span>}</button><button className={page === 'settings' ? 'mr-selected' : ''} onClick={() => setPage('settings')}><Icon name="settings" size={14}/>设置</button></nav>
      {(state.error || state.snapshot.storageError || !state.connected) && <div className="mr-banner" role="status">{state.error || state.snapshot.storageError || '正在连接行情服务…'}</div>}
      {state.notice && <div className="mr-success" role="status">{state.notice}</div>}
      <div className="mr-panel-scroll">
        {page === 'add' ? <AddInstrument radar={radar} done={() => { setPage('list'); setSelected(null) }}/> : page === 'settings' ? <Settings radar={radar}/> : page === 'rules' ? <Rules key={rulesFor.current ?? 'all'} radar={radar} instrumentId={rulesFor.current}/> : instrument ? <InstrumentDetail key={instrument.id} radar={radar} instrument={instrument} onBack={() => setSelected(null)} onRules={() => { rulesFor.current = instrument.id; setPage('rules') }}/> : <>
          <PortfolioCard radar={radar}/>
          <div className="mr-list-toolbar"><div className="mr-market-tabs" role="tablist" aria-label="市场筛选">{(['all', 'gold', 'cn', 'hk', 'us', 'fx'] as const).map(id => <button role="tab" aria-selected={tab === id} key={id} className={tab === id ? 'mr-selected' : ''} onClick={() => setTab(id)}>{id === 'all' ? '全部' : MARKET_LABEL[id]}</button>)}</div><div style={{ display: 'flex', gap: 4 }}><button type="button" className="mr-text-button" onClick={() => setGroupMgrOpen(o => !o)}>分组</button><IconButton icon="plus" label="添加自选" onClick={() => setPage('add')}/></div></div>
          {(config.groups.length > 0 || groupMgrOpen) && <div className="mr-group-bar">
            {config.groups.length > 0 && <div className="mr-market-tabs"><button className={activeGroupTab === 'all' ? 'mr-selected' : ''} onClick={() => setGroupTab('all')}>全部分组</button>{config.groups.map(g => <button key={g.id} className={activeGroupTab === g.id ? 'mr-selected' : ''} onClick={() => setGroupTab(g.id)}>{g.name}</button>)}</div>}
            {groupPortfolio && groupPortfolio.count > 0 && <p className="mr-muted" style={{ margin: '6px 0 0' }}>分组持仓：{config.hideHoldings ? '****' : `${formatMoney(groupPortfolio.totalMarketValue)} ${groupPortfolio.baseCurrency}（${formatPercent(groupPortfolio.totalReturnPercent)}）`}</p>}
            {groupMgrOpen && <div className="mr-group-mgr">
              <form onSubmit={e => {
                e.preventDefault()
                const name = newGroup.trim()
                if (!name || name.length > 24) return
                const gid = `g-${crypto.randomUUID().slice(0, 8)}`
                void radar.save(c => { c.groups.push({ id: gid, name }) }).then(() => setNewGroup('')).catch(() => {})
              }}><input value={newGroup} maxLength={24} placeholder="新建分组名称（如 核心持仓）" onChange={e => setNewGroup(e.target.value)}/><button className="mr-button mr-primary" disabled={state.busy || !newGroup.trim() || config.groups.length >= 20}>创建</button></form>
              {config.groups.map(g => <div className="mr-group-mgr-item" key={g.id}>{editingGroup?.id === g.id
                ? <form onSubmit={e => {
                    e.preventDefault()
                    const renamed = editingGroup.name.trim()
                    if (!renamed || renamed.length > 24) return
                    void radar.save(c => { const target = c.groups.find(x => x.id === g.id); if (target) target.name = renamed }).then(() => setEditingGroup(null)).catch(() => {})
                  }}><input value={editingGroup.name} maxLength={24} onChange={e => setEditingGroup({ id: g.id, name: e.target.value })}/><button className="mr-button mr-primary" disabled={state.busy || !editingGroup.name.trim()}>保存</button><button type="button" className="mr-text-button" onClick={() => setEditingGroup(null)}>取消</button></form>
                : <><span>{g.name}</span><span style={{ display: 'flex', gap: 8 }}><button type="button" className="mr-text-button" disabled={state.busy} onClick={() => setEditingGroup({ id: g.id, name: g.name })}>改名</button><button type="button" className="mr-text-button mr-danger-text" disabled={state.busy} onClick={() => { if (activeGroupTab === g.id) setGroupTab('all'); void radar.save(c => { c.groups = c.groups.filter(x => x.id !== g.id); for (const inst of c.instruments) if (inst.groupId === g.id) delete inst.groupId }).catch(() => {}) }}>删除</button></span></>}</div>)}
            </div>}
          </div>}
          <div className="mr-list-columns"><span>标的 / 代码</span><span>价格 / 涨跌幅</span></div>
          <div className="mr-watchlist">{list.map(i => {
            const original = state.snapshot.quotes[i.id]
            const quote = original && !state.connected ? { ...original, status: 'error' as const } : original
            const name = displayName(i, quote)
            const pinned = config.pinned.includes(i.id)
            const holding = computeHoldingMetrics(i, quote)
            const closeMenus = (current?: Element | null) => {
              for (const el of panel.current?.querySelectorAll('details.mr-row-menu[open]') ?? []) if (el !== current) el.removeAttribute('open')
            }
            return <div className="mr-quote-row" key={i.id}><button className="mr-quote-main" onClick={() => setSelected(i.id)}><div className="mr-quote-label"><span className={`mr-market-letter mr-tag-${i.market}`}>{MARKET_BADGE[i.market]}</span><div><strong>{name}</strong><span>{compactSymbol(i)}<span className="mr-inline-dot">·</span>{quote ? quoteStatusText(quote) : state.snapshot.errors?.[i.id] ? '连接失败' : '等待报价'}{holding ? (!config.hideHoldings ? ` · 持仓 ${formatPercent(holding.costReturnPercent)}` : ' · 已设持仓') : ''}</span></div></div>{config.showSparklines && state.snapshot.sparklines?.[i.id] && <Sparkline prices={state.snapshot.sparklines[i.id]}/>}<div className="mr-quote-value"><strong>{formatPrice(quote?.price)}</strong><Change quote={quote}/></div></button><IconButton icon="pin" label={pinned ? `取消固定 ${name}` : `固定 ${name} 到行情条`} active={pinned} disabled={state.busy} onClick={() => {
              void radar.save(c => { if (pinned) c.pinned = c.pinned.filter(id => id !== i.id); else { if (c.pinned.length >= 3) throw new Error('行情条已固定三只标的，请先取消一只'); c.pinned.push(i.id) } }).catch(() => {})
            }}/><details className="mr-row-menu" onToggle={e => { if (e.currentTarget.open) closeMenus(e.currentTarget) }}><summary aria-label={`管理 ${name}`}>···</summary><div><button disabled={state.busy || config.instruments[0]?.id === i.id} onClick={() => { closeMenus(); void radar.save(c => { const at = c.instruments.findIndex(v => v.id === i.id); if (at > 0) [c.instruments[at - 1], c.instruments[at]] = [c.instruments[at], c.instruments[at - 1]] }).catch(() => {}) }}>上移</button><button disabled={state.busy || config.instruments.at(-1)?.id === i.id} onClick={() => { closeMenus(); void radar.save(c => { const at = c.instruments.findIndex(v => v.id === i.id); if (at >= 0 && at < c.instruments.length - 1) [c.instruments[at], c.instruments[at + 1]] = [c.instruments[at + 1], c.instruments[at]] }).catch(() => {}) }}>下移</button>{config.groups.map(g => <button key={g.id} disabled={state.busy} onClick={() => { closeMenus(); void radar.save(c => { const t = c.instruments.find(v => v.id === i.id); if (t) { if (t.groupId === g.id) delete t.groupId; else t.groupId = g.id } }).catch(() => {}) }}>{i.groupId === g.id ? `✓ ${g.name}` : `归入：${g.name}`}</button>)}<button onClick={() => { closeMenus(); rulesFor.current = i.id; setPage('rules') }}>设置提醒</button><button className="mr-danger-text" disabled={state.busy} onClick={() => { closeMenus(); void radar.save(c => { c.instruments = c.instruments.filter(v => v.id !== i.id); c.pinned = c.pinned.filter(id => id !== i.id); c.alerts = c.alerts.filter(a => a.instrumentId !== i.id) }).catch(() => {}) }}>移出自选</button></div></details></div>
          })}</div>
          {!list.length && <div className="mr-empty"><Icon size={30}/><h3>这里还没有自选</h3><p>添加你关注的标的，价格就在手边。</p><button className="mr-button mr-primary" onClick={() => setPage('add')}><Icon name="plus"/>添加自选</button></div>}
          <div className="mr-group-snapshot"><button className="mr-button mr-full" disabled={!state.connected || !config.pinned.length || config.pinned.some(id => !state.snapshot.quotes[id] || state.snapshot.errors?.[id])} onClick={() => setPreview(snapshotText(config.pinned.map(id => state.snapshot.quotes[id]), { goldSpread: state.snapshot.goldSpread, hideHoldings: config.hideHoldings }))}><Icon name="chat"/>准备重点自选快照</button><div className="mr-briefing-row">{(['premarket', 'postmarket'] as const).map(mode => <button key={mode} className="mr-button" disabled={!state.connected || !list.some(i => state.snapshot.quotes[i.id])} onClick={() => { const qs = list.flatMap(i => state.snapshot.quotes[i.id] ? [state.snapshot.quotes[i.id]] : []); const pf = computePortfolioSummary(list, state.snapshot.quotes, config.portfolioCurrency ?? 'CNY', state.snapshot.fxRates); setPreview(briefingPromptText(mode, qs, { goldSpread: state.snapshot.goldSpread, portfolio: pf, hideHoldings: config.hideHoldings, diagnostics: state.snapshot.diagnostics })) }}>{mode === 'premarket' ? '盘前晨报' : '盘后复盘'}</button>)}</div>{!config.pinned.length ? <p className="mr-muted">固定自选到底部行情条后可生成快照。</p> : (!state.connected || config.pinned.some(id => !state.snapshot.quotes[id] || state.snapshot.errors?.[id])) && <p className="mr-muted">等待所有重点自选的报价连接后生成快照。</p>}{preview && <SnapshotPreview radar={radar} preview={preview} onClose={() => setPreview('')}/>}</div>
          <EconomicIndicators load={radar.api.economicIndicators} preview={radar.api.economicIndicatorPreview}/>
          <button className="mr-add-row" onClick={() => setPage('add')}><Icon name="plus"/>添加自选标的</button>
          <div className="mr-list-tip"><Icon name="pin" size={13}/><span>固定最多三只到行情条，点击任意标的查看走势。</span></div>
          {state.snapshot.alerts[0] && <button className="mr-latest-alert" onClick={() => { rulesFor.current = undefined; setPage('rules') }}><Icon name="bell"/><span>{state.snapshot.alerts[0].text}</span><Icon name="arrow"/></button>}
        </>}
      </div>
      <footer className="mr-footer"><span><i className={`mr-connection-dot ${state.connected ? 'mr-online' : ''}`}/>{state.connected ? '本地行情服务已连接' : '行情服务未连接'}</span><span>Ctrl / ⌘ + Shift + F9 隐藏</span></footer>
    </aside>}
  </div>
}
function DraftBridge({ radar, inputActions }: { radar: RadarController; inputActions?: InputActions }) {
  useEffect(() => {
    if (!inputActions) return
    return radar.setDraftWriter(text => insertSnapshot(inputActions, text))
  }, [radar, inputActions])
  return null
}
export function createRpcApi(ctx: ClientContext, signal: AbortSignal): RadarApi {
  async function call<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    const response = await ctx.connection.rpc.call('/api', `marketRadar/${method}`, { args }, signal)
    if (!response.ok) throw new Error(response.error.message)
    return response.value as T
  }
  return {
    snapshot: () => call('snapshot'), save: config => call('save', { config }),
    resolve: (market, symbol) => call('resolve', { market, symbol }), candidates: symbol => call('candidates', { symbol }), acknowledgeAlerts: ids => call('acknowledgeAlerts', { ids }), series: (instrumentId, range) => call('series', { instrumentId, range }),
    marketEvents: market => call('marketEvents', { market }),
    marketEventPreview: (market, url) => call('marketEventPreview', { market, url }),
    economicIndicators: () => call('economicIndicators'),
    economicIndicatorPreview: (id, fetchedAt) => call('economicIndicatorPreview', { id, fetchedAt }),
    refresh: () => call('refresh'), visibility: (clientId, open) => call('visibility', { clientId, open }),
  }
}
export function apply(ctx: ClientContext): void {
  const abort = new AbortController()
  const radar = new RadarController(createRpcApi(ctx, abort.signal))
  // Keep the live controller in the plugin closure. Slot business injection
  // adapts objects; passing a mutable class there splits action/read receivers.
  const Ticker = () => <BottomBar radar={radar}/>
  const Overlay = () => <Dashboard radar={radar}/>
  const InputBridge = ({ inputActions }: { inputActions?: InputActions }) => <DraftBridge radar={radar} inputActions={inputActions}/>
  ctx.effect(() => {
    const element = document.createElement('style'); element.dataset.marketRadarStyle = ''; element.textContent = styles; document.head.append(element)
    const toggle = (e: KeyboardEvent) => {
      const primary = e.ctrlKey !== e.metaKey
      if (primary && !e.altKey && e.shiftKey && e.code === 'F9' && !e.repeat && !e.isComposing && !e.getModifierState('AltGraph')) { e.preventDefault(); e.stopPropagation(); void radar.toggleHidden() }
    }
    // Desktop's native keyboard bridge owns configured shortcuts, so register
    // with the public catalog rather than relying on a document key listener.
    let disposeShortcut: (() => void) | undefined
    if (ctx.shortcuts) {
      const command = {
        id: 'market-radar.toggle-visibility', label: () => '行情雷达：隐藏或恢复', aliases: ['market radar', 'hide quotes'],
        defaults: Object.fromEntries(['desktop:windows', 'desktop:macos', 'desktop:linux', 'web:windows', 'web:macos'].map(profile => [profile, { code: 'F9', modifiers: ['primary', 'shift'] }])),
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: () => ({ status: 'handled' as const, run: () => { void radar.toggleHidden() } }),
      }
      try { disposeShortcut = ctx.shortcuts.register(command) }
      catch { disposeShortcut = ctx.shortcuts.register({ ...command, defaults: {} }) }
    } else document.addEventListener('keydown', toggle, true)
    void radar.poll()
    return () => { disposeShortcut?.(); document.removeEventListener('keydown', toggle, true); radar.dispose(); abort.abort(); element.remove() }
  }, 'market-radar client lifecycle')
  ctx.slots.inject('shell.bottom', () => {
    try { return ctx.slots.register({ name: 'shell.bottom', id: 'market-radar-ticker' }, Ticker) }
    catch { radar.patch({ bottomMounted: false }); return () => {} }
  })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'market-radar-overlay', order: 30 }, Overlay))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'market-radar-draft', order: 99 }, InputBridge))
}
