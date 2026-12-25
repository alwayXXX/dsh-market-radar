import { useEffect, useState } from 'react'
import type { RadarController } from '../controller.ts'
import { formatPrice, quoteStatusText, quoteTooltip } from '../snapshot.ts'
import { Change, compactSymbol, displayName, Icon, usePriceFlash, useRadar } from './shared.tsx'

export function BottomBar({ radar }: { radar: RadarController }) {
  const state = useRadar(radar)
  const [page, setPage] = useState(0)
  const [hovered, setHovered] = useState(false)
  useEffect(() => { radar.patch({ bottomMounted: true }); return () => { radar.patch({ bottomMounted: false }) } }, [radar])
  const { config, quotes } = state.snapshot
  const flash = usePriceFlash(quotes)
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
        const dir = flash[i.id]
        return <button className="mr-ticker" key={i.id} onClick={() => { window.dispatchEvent(new CustomEvent('market-radar-select', { detail: i.id })); radar.setOpen(true) }} title={quoteTooltip(name, q, state.connected ? state.snapshot.errors?.[i.id] : '连接失败')}>
          <span className="mr-ticker-name">{config.minimalBar ? compactSymbol(i) : i.market === 'gold' ? i.symbol : name}</span>
          <strong className={dir ? `mr-flash-${dir}` : undefined}>{formatPrice(q?.price)}</strong>
          <Change quote={q}/>
          {(!state.connected || state.snapshot.errors?.[i.id] || (q && q.status !== 'live')) && <span className="mr-stale-dot" aria-label={!state.connected || state.snapshot.errors?.[i.id] ? '连接失败' : quoteStatusText(q!)}/>}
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
