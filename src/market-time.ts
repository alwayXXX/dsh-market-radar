import { marketHolidayState } from './holidays.ts'
import type { ClosedReason, Instrument, MarketSession, QuoteStatus } from './types.ts'
export function zonedParts(time: number, zone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(time)
  return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]))
}
export function sourceTime(value: string, zone: string): string | null {
  const m = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})[ T]?(\d{2}):?(\d{2}):?(\d{2})$/.exec(value.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m.map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null
  const target = Date.UTC(y, mo - 1, d, h, mi, s)
  let utc = target
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(utc, zone)
    utc += target - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  }
  const p = zonedParts(utc, zone)
  if (p.year !== y || p.month !== mo || p.day !== d || p.hour !== h || p.minute !== mi || p.second !== s) return null
  return new Date(utc).toISOString()
}
export function usSession(now: number): MarketSession {
  const p = zonedParts(now, 'America/New_York')
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
  if (weekday === 0 || weekday === 6) return 'closed'
  const minute = p.hour * 60 + p.minute
  if (minute >= 240 && minute < 570) return 'pre'
  if (minute >= 570 && minute < 960) return 'regular'
  if (minute >= 960 && minute < 1200) return 'after'
  return 'closed'
}
/** Recurring hours + static official holiday/early-close calendar. */
export function closedReason(instrument: Instrument, now: number): ClosedReason | null {
  if (instrument.market === 'cn' || instrument.market === 'hk' || instrument.market === 'us') {
    const zone = instrument.market === 'us' ? 'America/New_York' : 'Asia/Shanghai'
    const p = zonedParts(now, zone)
    const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
    const minute = p.hour * 60 + p.minute
    if (weekday >= 1 && weekday <= 5) {
      const dateStr = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
      const holiday = marketHolidayState(instrument.market, dateStr, minute)
      if (holiday) return holiday
    }
  }
  if (instrument.market === 'us') return usSession(now) !== 'regular' ? 'regular' : null
  const zone = instrument.symbol === 'US10Y' ? 'America/Chicago' : instrument.market === 'fx' || instrument.symbol === 'XAU' ? 'America/New_York' : 'Asia/Shanghai'
  const p = zonedParts(now, zone)
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
  const minute = p.hour * 60 + p.minute
  if (instrument.symbol === 'US10Y') return weekday === 0 || weekday === 6 || minute < 440 || minute >= 840 ? 'regular' : null
  if (instrument.market === 'fx') return weekday === 6 || (weekday === 0 && minute < 1020) || (weekday === 5 && minute >= 1020) ? 'regular' : null
  if (instrument.market === 'hk') return weekday === 0 || weekday === 6 || minute < 570 || (minute >= 720 && minute < 780) || minute >= 960 ? 'regular' : null
  if (instrument.market === 'cn') return weekday === 0 || weekday === 6 || minute < 570 || (minute >= 690 && minute < 780) || minute >= 900 ? 'regular' : null
  if (instrument.symbol === 'XAU') {
    if (weekday === 6 || (weekday === 0 && minute < 1080) || (weekday === 5 && minute >= 1020)) return 'regular'
    return minute >= 1020 && minute < 1080 ? 'regular' : null
  }
  const day = weekday >= 1 && weekday <= 5 && ((minute >= 540 && minute < 690) || (minute >= 810 && minute < 930))
  const night = weekday >= 1 && weekday <= 5 && minute >= 1200
  const early = weekday >= 2 && weekday <= 6 && minute < 150
  return day || night || early ? null : 'regular'
}
export function scheduledClosed(instrument: Instrument, now: number): boolean {
  return closedReason(instrument, now) !== null
}
export function quoteStatus(instrument: Instrument, asOf: string | null, now: number): QuoteStatus {
  if (!asOf) return 'unknown'
  const age = now - Date.parse(asOf)
  if (!Number.isFinite(age) || age < -120_000) return 'unknown'
  if (scheduledClosed(instrument, now)) return 'closed'
  return age <= 120_000 ? 'live' : 'delayed'
}
