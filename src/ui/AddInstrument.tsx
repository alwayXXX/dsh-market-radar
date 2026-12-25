import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FX, GOLD } from '../config.ts'
import type { RadarController } from '../controller.ts'
import type { Instrument, Market } from '../types.ts'
import { MARKET_LABEL, QUICK_PRESETS, useRadar } from './shared.tsx'

export function AddInstrument({ radar, done }: { radar: RadarController; done: () => void }) {
  const state = useRadar(radar)
  const [market, setMarket] = useState<Market>('cn')
  const [symbol, setSymbol] = useState('')
  const [candidates, setCandidates] = useState<Instrument[]>([])
  const query = useRef(0)
  const [finding, setFinding] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => { query.current++ }, [])
  const existingIds = new Set(state.snapshot.config.instruments.map(i => i.id))
  const availablePresets = QUICK_PRESETS.filter(p => !existingIds.has(p.id))

  async function find(e: FormEvent) {
    e.preventDefault(); setError(''); setCandidates([]); setFinding(true)
    const current = ++query.current
    try {
      const results = market === 'cn' && /^\d{6}$/.test(symbol.trim()) ? await radar.api.candidates(symbol.trim()) : [await radar.api.resolve(market, symbol)]
      if (query.current === current) { setCandidates(results); if (!results.length) setError('未找到标的，请输入带交易所前缀的代码重试') }
    }
    catch (err) { if (query.current === current) setError(err instanceof Error ? err.message : '查询失败') }
    finally { if (query.current === current) setFinding(false) }
  }

  function addPreset(preset: Instrument) {
    void radar.save(c => {
      if (c.instruments.some(i => i.id === preset.id)) return
      c.instruments.push({ ...preset })
      if (c.pinned.length < 3) c.pinned.push(preset.id)
    }).then(() => {
      radar.notify(`已添加 ${preset.name}`)
      void radar.refresh()
    }).catch(() => {})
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
    {candidates.map(candidate => <div className="mr-candidate" key={candidate.id}><div><strong>{candidate.name}</strong><span>{MARKET_LABEL[candidate.market]} · {candidate.symbol} · {candidate.currency}/{candidate.unit}</span></div><button className="mr-button mr-primary" disabled={state.busy || existingIds.has(candidate.id)} onClick={() => {
      void radar.save(c => { if (c.instruments.some(i => i.id === candidate.id)) throw new Error('该标的已在自选中'); c.instruments.push(candidate); if (c.pinned.length < 3) c.pinned.push(candidate.id) }).then(() => { done(); void radar.refresh() }).catch(() => {})
    }}>{existingIds.has(candidate.id) ? '已在自选' : '确认添加'}</button></div>)}
    {availablePresets.length > 0 && <div className="mr-presets"><h4>常用核心标的快添</h4><div className="mr-preset-chips">{availablePresets.map(p => <button key={p.id} type="button" className="mr-preset-chip" disabled={state.busy || !state.connected} onClick={() => addPreset(p)} title={`${MARKET_LABEL[p.market]} · ${p.symbol}`}>+ {p.name}</button>)}</div></div>}
  </section>
}
