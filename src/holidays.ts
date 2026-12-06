import type { Market } from './types.ts'

// Official exchange holiday & early-close tables (< 2 KB). Unlisted years fall back to weekday schedules cleanly.
const CN_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-02', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-23',
  '2026-04-06', '2026-05-01', '2026-05-04', '2026-05-05', '2026-06-19', '2026-09-25', '2026-10-01', '2026-10-02',
  '2026-10-05', '2026-10-06', '2026-10-07',
])

const HK_HOLIDAYS = new Set([
  '2026-01-01', '2026-02-17', '2026-02-18', '2026-02-19', '2026-04-03', '2026-04-06', '2026-04-07', '2026-05-01',
  '2026-05-25', '2026-06-19', '2026-07-01', '2026-10-01', '2026-10-19', '2026-12-25',
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-03-29', '2027-04-05', '2027-05-13', '2027-06-09',
  '2027-07-01', '2027-09-16', '2027-10-01', '2027-10-08', '2027-12-27',
])
const HK_HALF_DAYS = new Set(['2026-02-16', '2026-12-24', '2026-12-31', '2027-02-05', '2027-12-24', '2027-12-31'])

const US_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07',
  '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06',
  '2027-11-25', '2027-12-24',
])
const US_HALF_DAYS = new Set(['2026-11-27', '2026-12-24', '2027-11-26'])

export const CALENDAR_COVERAGE = { cn: [2026], hk: [2026, 2027], us: [2026, 2027] } as const

export function marketHolidayState(market: Market, dateStr: string, minute: number): 'holiday' | 'half-day' | null {
  if (market === 'cn') return CN_HOLIDAYS.has(dateStr) ? 'holiday' : null
  if (market === 'hk') {
    if (HK_HOLIDAYS.has(dateStr)) return 'holiday'
    if (HK_HALF_DAYS.has(dateStr) && minute >= 720) return 'half-day'
  }
  if (market === 'us') {
    if (US_HOLIDAYS.has(dateStr)) return 'holiday'
    if (US_HALF_DAYS.has(dateStr) && minute >= 780) return 'half-day'
  }
  return null
}
