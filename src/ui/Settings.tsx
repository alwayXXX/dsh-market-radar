import { useRef, useState } from 'react'
import { exportConfig, validateConfig } from '../config.ts'
import type { RadarController } from '../controller.ts'
import type { RadarConfig } from '../types.ts'
import { EVENT_TIME, Icon, MARKET_LABEL, saveDesktopNotify, useRadar } from './shared.tsx'

export function Settings({ radar }: { radar: RadarController }) {
  const state = useRadar(radar)
  const config = state.snapshot.config
  const [pending, setPending] = useState<RadarConfig | null>(null)
  const [error, setError] = useState('')
  const [notifyNote, setNotifyNote] = useState('')
  const input = useRef<HTMLInputElement>(null)
  return <section className="mr-section"><h3>显示与备份</h3>
    <div className="mr-form-row">
      <label>涨跌颜色<select value={config.colorMode} disabled={state.busy} onChange={e => { const colorMode = e.target.value as RadarConfig['colorMode']; void radar.save(c => { c.colorMode = colorMode }).catch(() => {}) }}><option value="red-up">红涨绿跌</option><option value="green-up">绿涨红跌</option></select></label>
      <label>看板停靠<select value={config.panelSide ?? 'right'} disabled={state.busy} onChange={e => { const side = e.target.value as 'right' | 'left'; void radar.save(c => { c.panelSide = side }).catch(() => {}) }}><option value="right">右侧停靠</option><option value="left">左侧停靠</option></select></label>
    </div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.minimalBar} disabled={state.busy} onChange={e => { const v = e.target.checked; void radar.save(c => { c.minimalBar = v }).catch(() => {}) }}/><span><strong>底栏防窥极简模式</strong><small>底栏只展示标的代码与灰阶数字，隐藏中文名和红绿涨跌色。</small></span></label></div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.hideHoldings} disabled={state.busy} onChange={e => { const v = e.target.checked; void radar.save(c => { c.hideHoldings = v }).catch(() => {}) }}/><span><strong>隐藏持仓金额与盈亏</strong><small>开启后，自选列表、详情与 AI 对话读取对成本及盈亏统一脱敏。</small></span></label></div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.desktopNotify} disabled={state.busy} onChange={e => { void saveDesktopNotify(radar, e.target.checked, setNotifyNote) }}/><span><strong>系统桌面通知提醒</strong><small>到达阈值时同步弹出系统级通知，隐藏模式下强制静音。</small></span></label></div>
    <div className="mr-setting-toggle"><label className="mr-switch"><input type="checkbox" checked={!!config.showSparklines} disabled={state.busy} onChange={e => { const v = e.target.checked; void radar.save(c => { c.showSparklines = v }).catch(() => {}) }}/><span><strong>列表显示微缩走势线</strong><small>优先复用内存采样，看板打开时对前 6 只支持分时的可见标的按需低频补全。</small></span></label></div>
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
      void file.text().then(text => setPending(validateConfig(JSON.parse(text)))).catch(err => setError(err instanceof Error ? err.message : '无法读取配置文件'))
    }}/>
    {pending && <div className="mr-import-preview"><strong>确认替换当前配置</strong><p>{pending.instruments.length} 个自选 · {pending.alerts.length} 条提醒。保留当前隐藏状态。</p><div className="mr-button-row"><button className="mr-button" onClick={() => setPending(null)}>取消</button><button className="mr-button mr-primary" disabled={state.busy} onClick={() => { void radar.save(c => { const { revision, hidden } = c; for (const k of Object.keys(c)) delete (c as unknown as Record<string, unknown>)[k]; Object.assign(c, pending, { revision, hidden }) }).then(() => { setPending(null); radar.notify('配置已导入'); void radar.refresh() }).catch(() => {}) }}>确认导入</button></div></div>}
    {error && <p className="mr-error" role="alert">{error}</p>}
    <div className="mr-source-note"><h3>数据与运行</h3><p>A 股、港股与美股报价来自腾讯财经（异常时自动切至新浪财经备用源），黄金、人民币汇率与美元指数（DXY）报价主源为新浪财经（DXY 异常时自动回退 Yahoo Finance）；美股历史走势与 10 年期美债收益率（US10Y）主源为 Yahoo Finance（US10Y 存在约 15 分钟交易所固定延迟），美股日线不可用时自动回退腾讯财经；美国非农/CPI 主源为美国劳工统计局（受限时自动回退圣路易斯联储 FRED 官方镜像）；黄金日线还可能来自上海黄金交易所。免费数据可能存在延迟或暂时不可用。</p><p>监测在 DSH 运行且电脑保持唤醒时进行。自选、持仓和提醒保存在本机当前 profile。</p><p>已内置 A 股、港股与美股官方节假日与半日市日历（覆盖 2026–2027 年，未收录年份自动平滑回退常规交易时段）。</p></div>
    {state.snapshot.diagnostics && state.snapshot.diagnostics.length > 0 && <details className="mr-holdings"><summary><span>连接与数据源诊断</span><Icon name="arrow" size={13}/></summary><div className="mr-holdings-body">{state.snapshot.diagnostics.map(d => <div className="mr-diag-row" key={d.market}><strong>{MARKET_LABEL[d.market]} · {d.activeSource}</strong><span>{d.lastOkAt ? `最近成功 ${EVENT_TIME.format(new Date(d.lastOkAt))}` : '尚未成功'}{d.fallbackCount > 0 ? ` · 备用切源 ${d.fallbackCount} 次` : ''}{d.consecutiveFailures > 0 ? ` · 连续失败 ${d.consecutiveFailures} 次（${d.lastError ?? ''}）` : ''}</span></div>)}</div></details>}
  </section>
}
