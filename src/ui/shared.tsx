import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { FX, GOLD, instrumentFor } from '../config.ts'
import type { RadarController } from '../controller.ts'
import { computeHoldingMetrics, formatPercent } from '../snapshot.ts'
import type { FxRates, Instrument, Market, PricePoint, Quote } from '../types.ts'

export const MARKET_LABEL: Record<Market, string> = { gold: '黄金', cn: 'A 股', hk: '港股', us: '美股', fx: '汇率' }
export const MARKET_BADGE: Record<Market, string> = { gold: '金', cn: 'A', hk: 'HK', us: 'US', fx: 'FX' }
export const EVENT_TIME = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export const QUICK_PRESETS: Instrument[] = [
  { ...instrumentFor('cn', 'sh000001'), name: '上证指数', unit: '点' },
  { ...instrumentFor('cn', 'sz399006'), name: '创业板指', unit: '点' },
  { ...instrumentFor('cn', 'sh000688'), name: '科创50', unit: '点' },
  { ...instrumentFor('hk', 'HSTECH'), name: '恒生科技', unit: '点' },
  { ...instrumentFor('us', '.NDX'), name: '纳斯达克100', unit: '点' },
  { ...instrumentFor('us', '.INX'), name: '标普500', unit: '点' },
  { ...GOLD[0], name: '伦敦金' },
  { ...GOLD[1], name: '沪金99' },
  { ...FX[0], name: '离岸人民币' },
  { ...FX[2], name: '美元指数' },
  { ...FX[3], name: '10Y美债' },
]

export const NO_INTRADAY_IDS = new Set(['gold:AU9999', 'fx:USDCNH', 'fx:USDCNY'])

export type SortMode = 'default' | 'pct-desc' | 'pct-asc' | 'pnl-desc'

export function sortWatchlist(
  list: Instrument[],
  quotes: Record<string, Quote>,
  mode: SortMode,
  fxRates?: FxRates,
  hideHoldings?: boolean,
): Instrument[] {
  if (mode === 'default') return list
  const copy = [...list]
  if (mode === 'pct-desc' || mode === 'pct-asc') {
    const dir = mode === 'pct-desc' ? -1 : 1
    copy.sort((a, b) => {
      const pa = quotes[a.id]?.changePercent
      const pb = quotes[b.id]?.changePercent
      if (pa == null && pb == null) return 0
      if (pa == null) return 1
      if (pb == null) return -1
      return (pa - pb) * dir
    })
    return copy
  }
  if (hideHoldings) return list
  const toCny = (cur: Instrument['currency']) => cur === 'CNY' ? 1 : cur === 'USD' ? (fxRates?.usdCnh ?? 7.2) : (fxRates?.hkdCny ?? 0.9)
  const score = (inst: Instrument): { tier: number; val: number } => {
    const m = computeHoldingMetrics(inst, quotes[inst.id])
    if (!m) return { tier: 2, val: 0 }
    if (m.totalPnl !== undefined) return { tier: 0, val: m.totalPnl * toCny(inst.currency) }
    return { tier: 1, val: m.costReturnPercent }
  }
  copy.sort((a, b) => {
    const sa = score(a), sb = score(b)
    if (sa.tier !== sb.tier) return sa.tier - sb.tier
    return sb.val - sa.val
  })
  return copy
}

export function downsampleSparkline(points: PricePoint[]): number[] {
  if (points.length < 4) return []
  if (points.length <= 24) return points.map(p => p.price)
  const sampled: number[] = []
  for (let idx = 0; idx < 24; idx++) sampled.push(points[Math.round(idx * (points.length - 1) / 23)].price)
  return sampled
}

export const compactSymbol = (i: Instrument) => i.market === 'cn' || i.market === 'hk' ? i.symbol.replace(/^(?:sh|sz|bj|hk)/, '') : i.symbol
export const displayName = (i: Instrument, quote?: Quote) => quote?.instrument.name ?? i.name

export async function saveDesktopNotify(radar: RadarController, enabled: boolean, setNote: (msg: string) => void): Promise<void> {
  setNote('')
  if (enabled && typeof Notification !== 'undefined') {
    let permission = Notification.permission
    if (permission === 'default') permission = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission)
    if (permission === 'denied') setNote('系统或浏览器已禁止通知权限，请在系统设置中放行后重试。')
  }
  await radar.save(c => { c.desktopNotify = enabled }).catch(() => {})
}

export function useRadar(radar: RadarController) {
  return useSyncExternalStore(radar.subscribe, radar.getSnapshot, radar.getSnapshot)
}

export function usePriceFlash(quotes: Record<string, Quote>): Record<string, 'up' | 'down'> {
  const prev = useRef<Map<string, number>>(new Map())
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const [flash, setFlash] = useState<Record<string, 'up' | 'down'>>({})
  useEffect(() => {
    const changed: Record<string, 'up' | 'down'> = {}
    for (const [id, q] of Object.entries(quotes)) {
      if (q.status !== 'live' || !Number.isFinite(q.price)) continue
      const old = prev.current.get(id)
      if (old !== undefined && q.price !== old) {
        changed[id] = q.price > old ? 'up' : 'down'
      }
      prev.current.set(id, q.price)
    }
    const keys = Object.keys(changed)
    if (!keys.length) return
    setFlash(cur => ({ ...cur, ...changed }))
    for (const id of keys) {
      const existing = timers.current.get(id)
      if (existing) clearTimeout(existing)
      timers.current.set(id, setTimeout(() => {
        timers.current.delete(id)
        setFlash(cur => {
          if (!(id in cur)) return cur
          const next = { ...cur }
          delete next[id]
          return next
        })
      }, 750))
    }
  }, [quotes])
  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer)
    timers.current.clear()
  }, [])
  return flash
}

export function Icon({ name = 'radar', size = 16 }: { name?: string; size?: number }) {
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
    copy: <><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></>,
    dockLeft: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></>,
    dockRight: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></>,
    edit: <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5Z"/>,
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.radar}</svg>
}

export function IconButton({ icon, label, onClick, disabled, active }: { icon: string; label: string; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return <button type="button" className={`mr-icon-button ${active ? 'mr-active' : ''}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}><Icon name={icon}/></button>
}

export function Change({ quote }: { quote?: Quote }) {
  return <span className={`mr-change ${(quote?.changePercent ?? 0) >= 0 ? 'mr-up' : 'mr-down'}`}>{formatPercent(quote?.changePercent)}</span>
}

export function SnapshotPreview({ radar, preview, onClose }: { radar: RadarController; preview: string; onClose: () => void }) {
  const state = useRadar(radar)
  const [copied, setCopied] = useState(false)
  async function copyText() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('剪贴板不可用')
      await navigator.clipboard.writeText(preview)
      setCopied(true)
      radar.notify('已复制到剪贴板')
      setTimeout(() => setCopied(false), 2000)
    } catch {
      radar.patch({ error: '无法写入剪贴板，请手动选中文本复制。' })
    }
  }
  return <div className="mr-snapshot-preview">
    <h4>放入对话前预览</h4>
    <pre>{preview}</pre>
    <p className="mr-muted">加入草稿后由你发送，已有文字和附件会保留。</p>
    <div className="mr-button-row">
      <button type="button" className="mr-button" onClick={onClose}>取消</button>
      <button type="button" className="mr-button" onClick={() => { void copyText() }}><Icon name="copy" size={13}/>{copied ? '已复制' : '复制文本'}</button>
      <button type="button" className="mr-button mr-primary" disabled={!state.draftReady} onClick={() => {
        if (radar.insertDraft(preview)) { onClose(); radar.notify('已放入当前对话草稿') }
        else radar.patch({ error: '当前对话暂不能编辑，请返回对话后重试。' })
      }}>放入对话</button>
    </div>
    {!state.draftReady && <p className="mr-muted">请先打开一个可编辑的 DSH 对话；也可直接点击「复制文本」。</p>}
  </div>
}
