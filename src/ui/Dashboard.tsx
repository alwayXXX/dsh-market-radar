import { useEffect, useMemo, useRef, useState } from 'react'
import { Sparkline } from '../chart.tsx'
import type { RadarController } from '../controller.ts'
import { briefingPromptText, computeHoldingMetrics, computePortfolioSummary, formatMoney, formatPercent, formatPrice, quoteStatusText, snapshotText } from '../snapshot.ts'
import type { Market } from '../types.ts'
import { AddInstrument } from './AddInstrument.tsx'
import { EconomicIndicators } from './EventsAndEconomics.tsx'
import { InstrumentDetail } from './InstrumentDetail.tsx'
import { Rules } from './Rules.tsx'
import { Settings } from './Settings.tsx'
import { Change, compactSymbol, displayName, downsampleSparkline, Icon, IconButton, MARKET_BADGE, MARKET_LABEL, NO_INTRADAY_IDS, SnapshotPreview, sortWatchlist, usePriceFlash, useRadar, type SortMode } from './shared.tsx'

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

const SORT_LABEL: Record<SortMode, string> = { default: '价格 / 涨跌幅', 'pct-desc': '涨跌幅 ↓', 'pct-asc': '涨跌幅 ↑', 'pnl-desc': '盈亏 ↓' }

export function Dashboard({ radar }: { radar: RadarController }) {
  const state = useRadar(radar)
  const [tab, setTab] = useState<'all' | Market>('all')
  const [groupTab, setGroupTab] = useState<string>('all')
  const [groupMgrOpen, setGroupMgrOpen] = useState(false)
  const [newGroup, setNewGroup] = useState('')
  const [editingGroup, setEditingGroup] = useState<{ id: string; name: string } | null>(null)
  const [page, setPage] = useState<'list' | 'add' | 'rules' | 'settings'>('list')
  const [selected, setSelected] = useState<string | null>(null)
  const [preview, setPreview] = useState('')
  const [sortMode, setSortMode] = useState<SortMode>('default')
  const [lazySparks, setLazySparks] = useState<Record<string, number[]>>({})
  const sparkAttempted = useRef<Set<string>>(new Set())
  const panel = useRef<HTMLElement>(null)
  const rulesFor = useRef<string | undefined>(undefined)
  const flash = usePriceFlash(state.snapshot.quotes)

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
  const isLeft = config.panelSide === 'left'
  const activeGroupTab = groupTab === 'all' || config.groups.some(g => g.id === groupTab) ? groupTab : 'all'
  const instrument = config.instruments.find(i => i.id === selected)
  const list = useMemo(
    () => config.instruments.filter(i => (tab === 'all' || i.market === tab) && (activeGroupTab === 'all' || i.groupId === activeGroupTab)),
    [config.instruments, tab, activeGroupTab],
  )
  const hasHoldings = !config.hideHoldings && list.some(i => computeHoldingMetrics(i, state.snapshot.quotes[i.id]) !== null)
  const effectiveSort: SortMode = sortMode === 'pnl-desc' && !hasHoldings ? 'default' : sortMode
  const displayList = useMemo(
    () => sortWatchlist(list, state.snapshot.quotes, effectiveSort, state.snapshot.fxRates, config.hideHoldings),
    [list, state.snapshot.quotes, effectiveSort, state.snapshot.fxRates, config.hideHoldings],
  )
  const activeAlertIds = useMemo(() => new Set(config.alerts.filter(a => a.enabled).map(a => a.instrumentId)), [config.alerts])
  const groupPortfolio = activeGroupTab !== 'all' ? computePortfolioSummary(list, state.snapshot.quotes, config.portfolioCurrency ?? 'CNY', state.snapshot.fxRates) : null

  // On-demand low-frequency sparkline backfill for up to 6 visible intraday-capable instruments.
  const visibleIdsKey = list.map(i => i.id).join(',')
  useEffect(() => {
    if (!state.open || radar.hidden || !state.connected || !config.showSparklines || page !== 'list' || selected) return
    const candidates = list
      .filter(i => !NO_INTRADAY_IDS.has(i.id) && (state.snapshot.sparklines?.[i.id]?.length ?? 0) < 4 && (lazySparks[i.id]?.length ?? 0) < 4 && !sparkAttempted.current.has(i.id))
      .slice(0, 6)
    if (!candidates.length) return
    let cancelled = false
    void (async () => {
      for (const item of candidates) {
        if (cancelled) break
        sparkAttempted.current.add(item.id)
        try {
          const s = await radar.api.series(item.id, '1d')
          if (!cancelled && s.points.length >= 4) {
            const pts = downsampleSparkline(s.points)
            setLazySparks(prev => ({ ...prev, [item.id]: pts }))
          }
        } catch { /* ignore and keep marked attempted to avoid closed-market loops */ }
        if (!cancelled) await new Promise(resolve => setTimeout(resolve, 250))
      }
    })()
    return () => { cancelled = true }
  }, [state.open, radar.hidden, state.connected, config.showSparklines, page, selected, visibleIdsKey])

  function cycleSort() {
    setSortMode(cur => cur === 'default' ? 'pct-desc' : cur === 'pct-desc' ? 'pct-asc' : cur === 'pct-asc' ? (hasHoldings ? 'pnl-desc' : 'default') : 'default')
  }

  if (radar.hidden) return null
  return <div className="mr-root mr-overlay" data-market-radar="" data-colors={config.colorMode}>
    {!state.bottomMounted && state.connected && <button className={`mr-fallback${isLeft ? ' is-left' : ''}`} title="打开行情雷达" onClick={() => radar.setOpen(!state.open)}><Icon/><span>行情</span></button>}
    {state.open && <aside className={`mr-panel${isLeft ? ' is-left' : ''}`} ref={panel} role="dialog" aria-modal="false" aria-label="行情雷达" onPointerDown={e => { if (!(e.target instanceof Element && e.target.closest('details.mr-row-menu'))) for (const el of panel.current?.querySelectorAll('details.mr-row-menu[open]') ?? []) el.removeAttribute('open') }}>
      <header className="mr-header"><div className="mr-header-title"><span className="mr-logo"><Icon size={20}/></span><div><h2>行情雷达</h2><p>黄金 · A 股 · 港股 · 美股 · 汇率</p></div></div><div className="mr-header-actions"><IconButton icon={isLeft ? 'dockRight' : 'dockLeft'} label={isLeft ? '切换看板至右侧停靠' : '切换看板至左侧停靠'} disabled={state.busy} onClick={() => { void radar.save(c => { c.panelSide = isLeft ? 'right' : 'left' }).catch(() => {}) }}/><IconButton icon="refresh" label="刷新行情" disabled={state.busy} onClick={() => { void radar.refresh() }}/><IconButton icon="hide" label="隐藏行情并静音（Ctrl/⌘+Shift+F9 恢复）" onClick={() => { void radar.toggleHidden() }}/><IconButton icon="close" label="关闭看板" onClick={() => radar.setOpen(false)}/></div></header>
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
          <div className="mr-list-columns"><span>标的 / 代码</span><button type="button" className={`mr-sort-button${effectiveSort !== 'default' ? ' mr-active' : ''}`} title="点击切换视图排序（不改写自选配置顺序）" onClick={cycleSort}>{SORT_LABEL[effectiveSort]}</button></div>
          <div className="mr-watchlist">{displayList.map(i => {
            const original = state.snapshot.quotes[i.id]
            const quote = original && !state.connected ? { ...original, status: 'error' as const } : original
            const name = displayName(i, quote)
            const pinned = config.pinned.includes(i.id)
            const holding = computeHoldingMetrics(i, quote)
            const sparkPrices = state.snapshot.sparklines?.[i.id] ?? lazySparks[i.id]
            const dir = flash[i.id]
            const hasAlert = activeAlertIds.has(i.id)
            const closeMenus = (current?: Element | null) => {
              for (const el of panel.current?.querySelectorAll('details.mr-row-menu[open]') ?? []) if (el !== current) el.removeAttribute('open')
            }
            return <div className="mr-quote-row" key={i.id}><button className="mr-quote-main" onClick={() => setSelected(i.id)}><div className="mr-quote-label"><span className={`mr-market-letter mr-tag-${i.market}`}>{MARKET_BADGE[i.market]}</span><div><span className="mr-row-name-line"><strong>{name}</strong>{hasAlert && <span className="mr-row-alert" title="已启用提醒" aria-label="已启用提醒"><Icon name="bell" size={11}/></span>}</span><span>{compactSymbol(i)}<span className="mr-inline-dot">·</span>{quote ? quoteStatusText(quote) : state.snapshot.errors?.[i.id] ? '连接失败' : '等待报价'}{holding ? (!config.hideHoldings ? ` · 持仓 ${formatPercent(holding.costReturnPercent)}` : ' · 已设持仓') : ''}</span></div></div>{config.showSparklines && sparkPrices && sparkPrices.length >= 4 && <Sparkline prices={sparkPrices}/>}<div className="mr-quote-value"><strong className={dir ? `mr-flash-${dir}` : undefined}>{formatPrice(quote?.price)}</strong><Change quote={quote}/></div></button><IconButton icon="pin" label={pinned ? `取消固定 ${name}` : `固定 ${name} 到行情条`} active={pinned} disabled={state.busy} onClick={() => {
              void radar.save(c => { if (pinned) c.pinned = c.pinned.filter(id => id !== i.id); else { if (c.pinned.length >= 3) throw new Error('行情条已固定三只标的，请先取消一只'); c.pinned.push(i.id) } }).catch(() => {})
            }}/><details className="mr-row-menu" onToggle={e => { if (e.currentTarget.open) closeMenus(e.currentTarget) }}><summary aria-label={`管理 ${name}`}>···</summary><div><button disabled={state.busy || effectiveSort !== 'default' || config.instruments[0]?.id === i.id} title={effectiveSort !== 'default' ? '请切回默认顺序后调序' : undefined} onClick={() => { closeMenus(); void radar.save(c => { const at = c.instruments.findIndex(v => v.id === i.id); if (at > 0) [c.instruments[at - 1], c.instruments[at]] = [c.instruments[at], c.instruments[at - 1]] }).catch(() => {}) }}>上移</button><button disabled={state.busy || effectiveSort !== 'default' || config.instruments.at(-1)?.id === i.id} title={effectiveSort !== 'default' ? '请切回默认顺序后调序' : undefined} onClick={() => { closeMenus(); void radar.save(c => { const at = c.instruments.findIndex(v => v.id === i.id); if (at >= 0 && at < c.instruments.length - 1) [c.instruments[at], c.instruments[at + 1]] = [c.instruments[at + 1], c.instruments[at]] }).catch(() => {}) }}>下移</button>{config.groups.map(g => <button key={g.id} disabled={state.busy} onClick={() => { closeMenus(); void radar.save(c => { const t = c.instruments.find(v => v.id === i.id); if (t) { if (t.groupId === g.id) delete t.groupId; else t.groupId = g.id } }).catch(() => {}) }}>{i.groupId === g.id ? `✓ ${g.name}` : `归入：${g.name}`}</button>)}<button onClick={() => { closeMenus(); rulesFor.current = i.id; setPage('rules') }}>设置提醒</button><button className="mr-danger-text" disabled={state.busy} onClick={() => { closeMenus(); void radar.save(c => { c.instruments = c.instruments.filter(v => v.id !== i.id); c.pinned = c.pinned.filter(id => id !== i.id); c.alerts = c.alerts.filter(a => a.instrumentId !== i.id) }).catch(() => {}) }}>移出自选</button></div></details></div>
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
