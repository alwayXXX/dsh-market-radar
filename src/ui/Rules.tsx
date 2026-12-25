import { useState } from 'react'
import type { RadarController } from '../controller.ts'
import type { AlertKind, AlertRule } from '../types.ts'
import { displayName, IconButton, saveDesktopNotify, useRadar } from './shared.tsx'

export function Rules({ radar, instrumentId }: { radar: RadarController; instrumentId?: string }) {
  const state = useRadar(radar)
  const config = state.snapshot.config
  const [id, setId] = useState(instrumentId ?? config.instruments[0]?.id ?? '')
  const [kind, setKind] = useState<AlertKind>('above')
  const [value, setValue] = useState('')
  const [cooldown, setCooldown] = useState('15')
  const [once, setOnce] = useState(false)
  const [error, setError] = useState('')
  const [notifyNote, setNotifyNote] = useState('')
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const selectedId = config.instruments.some(i => i.id === id) ? id : (config.instruments[0]?.id ?? '')
  const isGoldSelected = selectedId === 'gold:XAU' || selectedId === 'gold:AU9999'
  const effectiveKind = !isGoldSelected && (kind === 'spread_above' || kind === 'spread_below') ? 'above' : kind
  const isSpreadKind = effectiveKind === 'spread_above' || effectiveKind === 'spread_below'
  const rules = config.alerts.filter(a => !instrumentId || a.instrumentId === selectedId)
  const showUs10yNote = selectedId === 'fx:US10Y' || rules.some(r => r.instrumentId === 'fx:US10Y')

  function saveInlineThreshold(rule: AlertRule) {
    if (!editing || editing.id !== rule.id) return
    setError('')
    const num = Number(editing.value)
    const spreadRule = rule.kind === 'spread_above' || rule.kind === 'spread_below'
    const validVal = spreadRule ? (Number.isFinite(num) && Math.abs(num) <= 1000) : (Number.isFinite(num) && num > 0)
    if (!validVal) {
      setError(spreadRule ? '价差阈值须在 -1000 至 1000 之间' : '阈值须为正数')
      return
    }
    void radar.save(c => {
      const target = c.alerts.find(a => a.id === rule.id)
      if (!target) return
      target.value = num
      if (target.once && !target.enabled) target.enabled = true
    }).then(() => {
      setEditing(null)
      radar.notify('已更新提醒阈值')
    }).catch(() => {})
  }

  return <section className="mr-section"><h3>提醒规则</h3><p className="mr-muted">以最新有效报价判断；先建立基线，再在穿越阈值时提醒。隐藏模式下静音。</p>
    {showUs10yNote && <p className="mr-muted" role="note">提示：10 年期美债收益率（US10Y）源站存在约 15 分钟交易所固定延迟，非休市时段提醒评估采用 25 分钟新鲜度窗口。</p>}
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
      const isEditing = editing?.id === rule.id
      return <div className="mr-rule" key={rule.id}>
        <label className="mr-switch">
          <input type="checkbox" checked={rule.enabled} disabled={state.busy} onChange={e => { const enabled = e.target.checked; void radar.save(c => { const target = c.alerts.find(a => a.id === rule.id); if (target) target.enabled = enabled }).catch(() => {}) }}/>
          <span>
            <strong>{inst ? displayName(inst, state.snapshot.quotes[rule.instrumentId]) : rule.instrumentId}</strong>
            {isEditing
              ? <span className="mr-rule-edit" onClick={e => e.preventDefault()}>
                  <input type="number" step="any" value={editing.value} onChange={e => setEditing({ id: rule.id, value: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveInlineThreshold(rule) } else if (e.key === 'Escape') setEditing(null) }}/>
                  <button type="button" className="mr-button mr-primary" disabled={state.busy} onClick={() => saveInlineThreshold(rule)}>保存</button>
                  <button type="button" className="mr-text-button" onClick={() => setEditing(null)}>取消</button>
                </span>
              : <small>{label} {rule.value}{unit} · 冷却 {rule.cooldownMinutes} 分钟{rule.once ? ' · 一次性' : ''}</small>}
          </span>
        </label>
        <div className="mr-rule-actions">
          {!isEditing && <IconButton icon="edit" label="修改阈值" disabled={state.busy} onClick={() => { setError(''); setEditing({ id: rule.id, value: String(rule.value) }) }}/>}
          <IconButton icon="trash" label="删除提醒" disabled={state.busy} onClick={() => { if (isEditing) setEditing(null); void radar.save(c => { c.alerts = c.alerts.filter(a => a.id !== rule.id) }).catch(() => {}) }}/>
        </div>
      </div>
    })}{!rules.length && <p className="mr-empty-small">尚未设置提醒</p>}</div>
    {!instrumentId && state.snapshot.alerts.length > 0 && <>
      <div className="mr-alerts-header">
        <h3 className="mr-spaced">最近提醒</h3>
        <div className="mr-button-row">
          {state.snapshot.alerts.some(a => !a.read) && <button type="button" className="mr-button" onClick={() => { void radar.acknowledgeAlerts(state.snapshot.alerts.filter(a => !a.read).map(a => a.id)) }}>标记已读</button>}
          {state.snapshot.alerts.some(a => a.read) && <button type="button" className="mr-button" onClick={() => { void radar.clearReadAlerts() }}>清空已读</button>}
        </div>
      </div>
      {state.snapshot.alerts.map(a => <div className="mr-alert-item" key={a.id}><span>{!a.read && '未读 · '}{a.text}</span><small>{new Date(a.at).toLocaleTimeString('zh-CN', { hour12: false })}</small></div>)}
    </>}
  </section>
}
