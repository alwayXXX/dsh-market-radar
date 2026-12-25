import { useEffect } from 'react'
import { RadarController } from './controller.ts'
import { insertSnapshot } from './draft.ts'
import type { ClientContext, InputActions } from './host-types.ts'
import type { RadarApi } from './types.ts'
import { BottomBar } from './ui/BottomBar.tsx'
import { Dashboard } from './ui/Dashboard.tsx'
import styles from './styles.css'

export const name = 'dsh-market-radar-client'
export const inject = ['slots', 'connection', 'shortcuts']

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
    snapshot: () => call('snapshot'),
    save: config => call('save', { config }),
    resolve: (market, symbol) => call('resolve', { market, symbol }),
    candidates: symbol => call('candidates', { symbol }),
    acknowledgeAlerts: ids => call('acknowledgeAlerts', { ids }),
    clearReadAlerts: () => call('clearReadAlerts'),
    series: (instrumentId, range) => call('series', { instrumentId, range }),
    marketEvents: market => call('marketEvents', { market }),
    marketEventPreview: (market, url) => call('marketEventPreview', { market, url }),
    economicIndicators: () => call('economicIndicators'),
    economicIndicatorPreview: (id, fetchedAt) => call('economicIndicatorPreview', { id, fetchedAt }),
    refresh: () => call('refresh'),
    visibility: (clientId, open) => call('visibility', { clientId, open }),
  }
}

export function apply(ctx: ClientContext): void {
  const abort = new AbortController()
  const radar = new RadarController(createRpcApi(ctx, abort.signal))
  const Ticker = () => <BottomBar radar={radar}/>
  const Overlay = () => <Dashboard radar={radar}/>
  const InputBridge = ({ inputActions }: { inputActions?: InputActions }) => <DraftBridge radar={radar} inputActions={inputActions}/>
  ctx.effect(() => {
    const element = document.createElement('style'); element.dataset.marketRadarStyle = ''; element.textContent = styles; document.head.append(element)
    const toggle = (e: KeyboardEvent) => {
      const primary = e.ctrlKey !== e.metaKey
      if (primary && !e.altKey && e.shiftKey && e.code === 'F9' && !e.repeat && !e.isComposing && !e.getModifierState('AltGraph')) { e.preventDefault(); e.stopPropagation(); void radar.toggleHidden() }
    }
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
