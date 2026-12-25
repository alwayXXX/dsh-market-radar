import type { AlertEvent, AlertRule, GoldSpread, Quote } from './types.ts'
interface RuleState { fingerprint: string; inside: boolean; lastAt: number; lastQuote: number; lastValue: number }
export class AlertEngine {
  private state = new Map<string, RuleState>()
  reset(): void { this.state.clear() }
  evaluate(rules: AlertRule[], quotes: Record<string, Quote>, now: number, hidden: boolean, goldSpread?: GoldSpread): AlertEvent[] {
    const active = new Set(rules.filter(r => r.enabled).map(r => r.id))
    for (const id of this.state.keys()) if (!active.has(id)) this.state.delete(id)
    const events: AlertEvent[] = []
    for (const rule of rules) {
      if (!rule.enabled) continue
      let value = NaN
      let stamp = NaN
      let quoteForText: Quote | undefined
      let maxAge = 120_000
      if (rule.kind === 'spread_above' || rule.kind === 'spread_below') {
        const xau = quotes['gold:XAU'], au = quotes['gold:AU9999']
        if (!goldSpread || !xau || !au || xau.status !== 'live' || au.status !== 'live' || !xau.asOf || !au.asOf) {
          const old = this.state.get(rule.id); if (old) old.lastQuote = 0; continue
        }
        const xAge = now - Date.parse(xau.asOf), aAge = now - Date.parse(au.asOf)
        if (xAge > 120_000 || xAge < -120_000 || aAge > 120_000 || aAge < -120_000) {
          const old = this.state.get(rule.id); if (old) old.lastQuote = 0; continue
        }
        value = goldSpread.spreadPerGram
        stamp = Math.max(Date.parse(xau.asOf), Date.parse(au.asOf))
      } else {
        const q = quotes[rule.instrumentId]
        const old = this.state.get(rule.id)
        const fixedDelayMacro = !!q && (rule.instrumentId === 'fx:US10Y' || (rule.instrumentId === 'fx:DXY' && q.source.includes('Yahoo')))
        maxAge = fixedDelayMacro ? 25 * 60_000 : 120_000
        const statusOk = !!q && (q.status === 'live' || (fixedDelayMacro && q.status === 'delayed'))
        const age = q?.asOf ? now - Date.parse(q.asOf) : NaN
        if (!q || !statusOk || !q.asOf || !Number.isFinite(age) || age > maxAge || age < -120_000) {
          if (old) old.lastQuote = 0
          continue
        }
        value = rule.kind === 'move' ? Math.abs(q.changePercent ?? NaN)
          : rule.kind === 'move_up' || rule.kind === 'move_down' ? q.changePercent ?? NaN : q.price
        stamp = Date.parse(q.asOf)
        quoteForText = q
      }
      const old = this.state.get(rule.id)
      if (!Number.isFinite(value) || !Number.isFinite(stamp)) { if (old) old.lastQuote = 0; continue }
      const inside = rule.kind === 'below' || rule.kind === 'spread_below' ? value <= rule.value
        : rule.kind === 'move_down' ? value <= -rule.value : value >= rule.value
      const fingerprint = `${rule.instrumentId}:${rule.kind}:${rule.value}:${rule.cooldownMinutes}`
      if (!old || old.fingerprint !== fingerprint || now - old.lastQuote > maxAge + 60_000 || stamp < old.lastQuote) {
        this.state.set(rule.id, { fingerprint, inside, lastAt: old?.lastAt ?? 0, lastQuote: stamp, lastValue: value })
        continue
      }
      // Some feeds update price several times while retaining a minute-precision timestamp.
      if (stamp === old.lastQuote && value === old.lastValue) continue
      if (inside && !old.inside && now - old.lastAt >= rule.cooldownMinutes * 60_000 && !hidden) {
        old.lastAt = now
        const signed = (n: number) => `${n >= 0 ? '+' : ''}${n}`
        const text = (rule.kind === 'spread_above' || rule.kind === 'spread_below')
          ? `沪金内外盘价差 ${rule.kind === 'spread_above' ? '高于或等于' : '低于或等于'} ${signed(rule.value)} 元/克 · 当前 ${value >= 0 ? '+' : ''}${value.toFixed(2)} 元/克`
          : `${quoteForText!.instrument.name} ${rule.kind === 'above' ? `价格达到或高于 ${rule.value}` : rule.kind === 'below' ? `价格达到或低于 ${rule.value}` : rule.kind === 'move_up' ? `当日涨幅达到 +${rule.value}%` : rule.kind === 'move_down' ? `当日跌幅达到 -${rule.value}%` : `当日涨跌幅绝对值达到 ${rule.value}%`} · 当前 ${quoteForText!.price} ${quoteForText!.instrument.currency}`
        events.push({ id: `${rule.id}-${now}`, ruleId: rule.id, instrumentId: rule.instrumentId, text, at: new Date(now).toISOString() })
      }
      old.inside = inside
      old.lastQuote = stamp
      old.lastValue = value
    }
    return events
  }
}
