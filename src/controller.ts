import type { RadarApi, RadarConfig, RadarSnapshot } from './types.ts'
import { defaultConfig } from './config.ts'
export interface ViewState {
  snapshot: RadarSnapshot
  open: boolean
  connected: boolean
  bottomMounted: boolean
  error: string
  notice: string
  busy: boolean
  draftReady: boolean
  localHidden: boolean | null
}
export class RadarController {
  private state: ViewState = { snapshot: { config: defaultConfig(), quotes: {}, alerts: [], updatedAt: '' }, open: false, connected: false, bottomMounted: false, error: '', notice: '', busy: false, draftReady: false, localHidden: null }
  private listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false
  private polling = false
  private writer: { token: symbol; insert: (text: string) => boolean } | null = null
  private noticeTimer?: ReturnType<typeof setTimeout>
  private mutation: Promise<unknown> = Promise.resolve()
  private pendingSaves = 0
  private toggleSequence = 0
  private retiredAlertEpochs = new Set<string>()
  private lastAckVisible = false
  private visibilityInFlight: Promise<void> | null = null
  private visibilityPending: { visible: boolean; forceHeartbeat: boolean } | null = null
  private seenAlerts = new Set<string>()
  private alertsPrimed = false
  private lastAlertsEpoch?: string
  readonly clientId = `radar-${crypto.randomUUID()}`
  constructor(readonly api: RadarApi, private notifyDesktop?: (title: string, body: string, tag: string) => void) {}
  private emitDesktopNotification(title: string, body: string, tag: string): void {
    if (this.notifyDesktop) { this.notifyDesktop(title, body, tag); return }
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    try {
      const item = new Notification(title, { body, tag })
      item.onclick = () => {
        window.focus?.()
        window.dispatchEvent(new Event('market-radar-alerts'))
        this.setOpen(true)
      }
    } catch { /* Ignore environments that block direct Notification construction. */ }
  }
  getSnapshot = (): ViewState => this.state
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  patch(value: Partial<ViewState>): void {
    if (this.stopped) return
    this.state = { ...this.state, ...value }
    for (const listener of this.listeners) listener()
  }
  get hidden(): boolean { return this.state.localHidden ?? this.state.snapshot.config.hidden }
  private syncVisibility(forceHeartbeat = false): Promise<void> {
    if (this.stopped) return Promise.resolve()
    const visible = this.state.open && !this.hidden
    if (!visible && !this.lastAckVisible && !this.visibilityInFlight) return Promise.resolve()
    if (this.visibilityInFlight) {
      this.visibilityPending = { visible, forceHeartbeat: forceHeartbeat || (this.visibilityPending?.forceHeartbeat ?? false) }
      return this.visibilityInFlight
    }
    this.visibilityInFlight = this.flushVisibility(visible, forceHeartbeat)
    return this.visibilityInFlight
  }
  private async flushVisibility(visible: boolean, forceHeartbeat: boolean): Promise<void> {
    let targetVisible = visible
    let sendHeartbeat = forceHeartbeat
    try {
      while (!this.stopped) {
        if ((!targetVisible && !this.lastAckVisible) || (targetVisible && this.lastAckVisible && !sendHeartbeat)) {
          const skippedNext = this.visibilityPending
          this.visibilityPending = null
          if (!skippedNext) break
          targetVisible = skippedNext.visible
          sendHeartbeat = skippedNext.forceHeartbeat
          continue
        }
        try {
          await this.api.visibility(this.clientId, targetVisible)
          this.lastAckVisible = targetVisible
        } catch {
          this.visibilityPending = null
          break
        }
        const next = this.visibilityPending
        this.visibilityPending = null
        if (!next) break
        targetVisible = next.visible
        sendHeartbeat = next.forceHeartbeat
      }
    } finally {
      this.visibilityInFlight = null
    }
  }
  private accept(snapshot: RadarSnapshot): void {
    if (snapshot.config.revision < this.state.snapshot.config.revision) return
    const currentEpoch = this.state.snapshot.alertsEpoch
    if (snapshot.alertsEpoch && snapshot.alertsEpoch !== currentEpoch) {
      if (this.retiredAlertEpochs.has(snapshot.alertsEpoch)) return
      if (currentEpoch) this.retiredAlertEpochs.add(currentEpoch)
    }
    if (snapshot.alertsEpoch === this.state.snapshot.alertsEpoch && (snapshot.alertsRevision ?? 0) < (this.state.snapshot.alertsRevision ?? 0)) snapshot = { ...snapshot, alerts: this.state.snapshot.alerts, alertsRevision: this.state.snapshot.alertsRevision }
    if (!this.alertsPrimed || (snapshot.alertsEpoch && snapshot.alertsEpoch !== this.lastAlertsEpoch)) {
      this.alertsPrimed = true
      this.lastAlertsEpoch = snapshot.alertsEpoch
      this.seenAlerts = new Set(snapshot.alerts.map(a => a.id))
    } else {
      for (const alert of snapshot.alerts) {
        if (this.seenAlerts.has(alert.id)) continue
        this.seenAlerts.add(alert.id)
        if (!alert.read && snapshot.config.desktopNotify && !this.hidden) {
          this.emitDesktopNotification('行情雷达提醒', alert.text, alert.id)
        }
      }
    }
    if (this.state.connected && JSON.stringify(this.state.snapshot) === JSON.stringify(snapshot)) return
    if (!this.state.connected) this.patch({ error: '' })
    this.patch({ snapshot, connected: true })
  }
  async poll(): Promise<void> {
    if (this.stopped || this.polling) return
    clearTimeout(this.timer)
    this.polling = true
    try { this.accept(await this.api.snapshot()) }
    catch (error) { this.patch({ connected: false, error: error instanceof Error ? error.message : '与行情服务的连接已中断' }) }
    finally {
      await this.syncVisibility(true)
      this.polling = false
      if (!this.stopped) this.timer = setTimeout(() => { void this.poll() }, this.hidden ? 15_000 : this.state.open ? 3_000 : 5_000)
    }
  }
  setOpen(open: boolean): void {
    this.patch({ open, error: '', notice: '' })
    void this.syncVisibility().catch(() => {})
    if (open && !this.hidden) void this.poll()
  }
  async save(change: (config: RadarConfig) => void): Promise<void> {
    this.pendingSaves++
    this.patch({ busy: true, error: '' })
    const run = this.mutation.then(async () => {
      if (!this.state.connected) throw new Error('行情服务尚未连接，请稍后重试')
      const config = structuredClone(this.state.snapshot.config)
      change(config)
      this.accept(await this.api.save(config))
    })
    this.mutation = run.catch(() => {})
    try { await run }
    catch (error) { this.patch({ error: error instanceof Error ? error.message : '保存失败' }); throw error }
    finally { this.pendingSaves--; this.patch({ busy: this.pendingSaves > 0 }) }
  }
  async toggleHidden(): Promise<void> {
    const sequence = ++this.toggleSequence
    const hidden = !this.hidden
    this.patch({ localHidden: hidden, open: false, notice: '', error: '' })
    void this.syncVisibility().catch(() => {})
    if (!hidden) void this.poll()
    try { await this.save(config => { config.hidden = hidden }); if (sequence === this.toggleSequence) this.patch({ localHidden: null }) }
    catch { /* Stay locally hidden when persisting fails; the shortcut still restores it. */ }
  }
  async refresh(): Promise<void> {
    if (this.state.busy) return
    this.patch({ busy: true, error: '' })
    try { this.accept(await this.api.refresh()) }
    catch (error) { this.patch({ error: error instanceof Error ? error.message : '刷新失败' }) }
    finally { this.patch({ busy: this.pendingSaves > 0 }) }
  }
  async acknowledgeAlerts(ids: string[]): Promise<void> {
    try { this.accept(await this.api.acknowledgeAlerts(ids)) }
    catch (error) { this.patch({ error: error instanceof Error ? error.message : '无法标记提醒已读' }) }
  }
  async clearReadAlerts(): Promise<void> {
    try { this.accept(await this.api.clearReadAlerts()) }
    catch (error) { this.patch({ error: error instanceof Error ? error.message : '无法清空已读提醒' }) }
  }
  notify(notice: string): void {
    clearTimeout(this.noticeTimer)
    this.patch({ notice })
    this.noticeTimer = setTimeout(() => this.patch({ notice: '' }), 3500)
  }
  setDraftWriter(insert: (text: string) => boolean): () => void {
    const token = Symbol()
    this.writer = { token, insert }; this.patch({ draftReady: true })
    return () => { if (this.writer?.token === token) { this.writer = null; this.patch({ draftReady: false }) } }
  }
  insertDraft(text: string): boolean { return this.writer?.insert(text) ?? false }
  dispose(): void {
    this.stopped = true
    this.visibilityPending = null
    clearTimeout(this.timer); clearTimeout(this.noticeTimer)
    if (this.lastAckVisible || this.visibilityInFlight) {
      const sendClose = () => {
        this.lastAckVisible = false
        void this.api.visibility(this.clientId, false).catch(() => {})
      }
      if (this.visibilityInFlight) void this.visibilityInFlight.then(sendClose, sendClose)
      else sendClose()
    }
    this.listeners.clear(); this.writer = null
  }
}
