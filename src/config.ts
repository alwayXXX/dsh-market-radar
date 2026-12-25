import type { Instrument, Market, RadarConfig, AlertRule, WatchlistGroup } from './types.ts'

export const GOLD: Instrument[] = [
  { id: 'gold:XAU', market: 'gold', symbol: 'XAU', name: '国际现货金', currency: 'USD', unit: '盎司' },
  { id: 'gold:AU9999', market: 'gold', symbol: 'AU9999', name: 'Au99.99', currency: 'CNY', unit: '克' },
]
export const FX: Instrument[] = [
  { id: 'fx:USDCNH', market: 'fx', symbol: 'USDCNH', name: '美元兑离岸人民币', currency: 'CNY', unit: '美元' },
  { id: 'fx:USDCNY', market: 'fx', symbol: 'USDCNY', name: '美元兑在岸人民币', currency: 'CNY', unit: '美元' },
  { id: 'fx:DXY', market: 'fx', symbol: 'DXY', name: '美元指数', currency: 'USD', unit: '点' },
  { id: 'fx:US10Y', market: 'fx', symbol: 'US10Y', name: '10年期美债收益率', currency: 'USD', unit: '%' },
]
export const HK_INDICES: Record<string, string> = { HSI: '恒生指数', HSTECH: '恒生科技指数', HSCEI: '国企指数' }
export function instrumentFor(market: Market, raw: string): Instrument {
  if (!['gold', 'cn', 'hk', 'us', 'fx'].includes(market)) throw new Error('请选择支持的市场')
  if (typeof raw !== 'string' || raw.length > 40) throw new Error('标的代码格式无效')
  const value = raw.trim()
  if (market === 'gold') {
    const gold = GOLD.find(i => i.symbol === value.toUpperCase())
    if (!gold) throw new Error('黄金支持 XAU 或 AU9999')
    return { ...gold }
  }
  if (market === 'fx') {
    const rawCode = value.toUpperCase().replace('/', '')
    const code = rawCode === 'DX-Y.NYB' ? 'DXY' : rawCode === '^TNX' || rawCode === 'TNX' ? 'US10Y' : rawCode
    const fx = FX.find(i => i.symbol === code)
    if (!fx) throw new Error('汇率与宏观支持 USDCNH、USDCNY、DXY（美元指数）或 US10Y（10年期美债）')
    return { ...fx }
  }
  if (market === 'hk') {
    const upper = value.toUpperCase()
    const idxKey = upper.startsWith('HK') ? upper.slice(2) : upper
    if (Object.hasOwn(HK_INDICES, idxKey)) {
      const symbol = `hk${idxKey}`
      return { id: `hk:${symbol}`, market: 'hk', symbol, name: HK_INDICES[idxKey], currency: 'HKD', unit: '点' }
    }
    if (/^\d{1,5}$/.test(value)) {
      const symbol = `hk${value.padStart(5, '0')}`
      return { id: `hk:${symbol}`, market: 'hk', symbol, name: symbol, currency: 'HKD', unit: '股' }
    }
    if (/^hk\d{5}$/i.test(value)) {
      const symbol = `hk${value.slice(2)}`
      return { id: `hk:${symbol}`, market: 'hk', symbol, name: symbol, currency: 'HKD', unit: '股' }
    }
    throw new Error('港股请填写 5 位代码（如 00700、hk00700）或指数 HSI、HSTECH、HSCEI')
  }
  const symbol = market === 'cn' ? value.toLowerCase() : value.toUpperCase()
  if (market === 'cn' && !/^(sh|sz|bj)\d{6}$/.test(symbol)) throw new Error('A 股请填写交易所前缀，例如 sh600519、sz000001')
  if (market === 'us' && !/^[A-Z.][A-Z0-9.-]{0,14}$/.test(symbol)) throw new Error('请填写有效的美股代码，例如 AAPL、VOO、.INX')
  const index = market === 'cn' ? /^(sh000|sz399|bj899)\d{3}$/.test(symbol) : symbol.startsWith('.')
  return { id: `${market}:${symbol}`, market, symbol, name: symbol, currency: market === 'cn' ? 'CNY' : 'USD', unit: index ? '点' : '股' }
}
export function defaultConfig(): RadarConfig {
  const cn = { ...instrumentFor('cn', 'sh000001'), name: '上证指数', unit: '点' as const }
  const us = { ...instrumentFor('us', 'VOO'), name: '标普500 ETF', unit: '份' as const }
  const instruments = [...GOLD.map(i => ({ ...i })), cn, us]
  return { version: 2, revision: 0, instruments, groups: [], pinned: [GOLD[0].id, cn.id, us.id], alerts: [], hidden: false, colorMode: 'red-up' }
}
export const BENCHMARK_INSTRUMENTS: Instrument[] = [
  { ...instrumentFor('cn', 'sh000001'), name: '上证指数', unit: '点' },
  { ...instrumentFor('hk', 'HSI'), name: '恒生指数', unit: '点' },
  { ...instrumentFor('us', '.INX'), name: '标普500', unit: '点' },
  { ...GOLD[0] },
  { ...FX[2] },
]
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export function migrateConfig(raw: unknown): { config: RadarConfig; migratedFrom?: number } {
  if (!record(raw) || (raw.version !== 1 && raw.version !== 2) || !Array.isArray(raw.instruments) || raw.instruments.length > 100) throw new Error('配置格式无效：需要版本 1 或 2，最多 100 个自选')
  const rawGroups = raw.version === 2 && raw.groups !== undefined ? raw.groups : []
  if (!Array.isArray(rawGroups) || rawGroups.length > 20) throw new Error('分组配置格式无效：最多 20 个分组')
  const groups: WatchlistGroup[] = rawGroups.map(g => {
    if (!record(g) || typeof g.id !== 'string' || !/^[\w-]{1,40}$/.test(g.id) || typeof g.name !== 'string' || !g.name.trim() || g.name.trim().length > 24) throw new Error('分组名称或标识无效')
    return { id: g.id, name: g.name.trim() }
  })
  const groupIds = new Set(groups.map(g => g.id))
  if (groupIds.size !== groups.length) throw new Error('分组 ID 重复')
  const instruments: Instrument[] = raw.instruments.map(v => {
    if (!record(v) || typeof v.symbol !== 'string' || typeof v.market !== 'string') throw new Error('自选标的格式无效')
    const base = instrumentFor(v.market as Market, v.symbol)
    if (v.id !== base.id) throw new Error('标的市场与代码不一致')
    if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 80) throw new Error('标的名称无效')
    if (v.costPrice !== undefined && (typeof v.costPrice !== 'number' || !Number.isFinite(v.costPrice) || v.costPrice <= 0)) throw new Error('持仓成本与数量须为正数')
    if (v.shares !== undefined && (typeof v.shares !== 'number' || !Number.isFinite(v.shares) || v.shares <= 0)) throw new Error('持仓成本与数量须为正数')
    if (v.groupId !== undefined && (typeof v.groupId !== 'string' || !groupIds.has(v.groupId))) throw new Error('标的所属分组不存在')
    return {
      ...base,
      name: v.name.trim(),
      unit: base.market === 'gold' || base.market === 'fx' ? base.unit : base.unit === '点' || v.unit === '点' ? '点' : v.unit === '份' ? '份' : '股',
      ...(v.costPrice !== undefined ? { costPrice: v.costPrice } : {}),
      ...(v.shares !== undefined ? { shares: v.shares } : {}),
      ...(typeof v.groupId === 'string' ? { groupId: v.groupId } : {}),
    }
  })
  const ids = new Set(instruments.map(i => i.id))
  if (ids.size !== instruments.length) throw new Error('配置包含重复标的')
  if (!Array.isArray(raw.pinned) || raw.pinned.length > 3 || raw.pinned.some(v => typeof v !== 'string' || !ids.has(v)) || new Set(raw.pinned).size !== raw.pinned.length) throw new Error('行情条最多固定三个已有标的')
  if (!Array.isArray(raw.alerts) || raw.alerts.length > 200) throw new Error('提醒规则格式无效')
  const alerts: AlertRule[] = raw.alerts.map(v => {
    if (!record(v) || typeof v.id !== 'string' || !/^[\w-]{1,80}$/.test(v.id) || typeof v.instrumentId !== 'string' || !ids.has(v.instrumentId) || !['above', 'below', 'move', 'move_up', 'move_down', 'spread_above', 'spread_below'].includes(v.kind as string) || typeof v.value !== 'number' || !Number.isFinite(v.value) || typeof v.enabled !== 'boolean' || typeof v.cooldownMinutes !== 'number' || !Number.isInteger(v.cooldownMinutes) || v.cooldownMinutes < 1 || v.cooldownMinutes > 1440 || (v.once !== undefined && typeof v.once !== 'boolean')) throw new Error('提醒规则无效：阈值格式错误，冷却为 1–1440 分钟')
    const spreadKind = v.kind === 'spread_above' || v.kind === 'spread_below'
    if (spreadKind) {
      if (v.instrumentId !== 'gold:AU9999' && v.instrumentId !== 'gold:XAU') throw new Error('黄金价差提醒仅支持 XAU 或 AU9999')
      if (Math.abs(v.value) > 1000) throw new Error('黄金价差阈值绝对值须不超过 1000')
    } else if (v.value <= 0) throw new Error('提醒规则无效：阈值须为正数，冷却为 1–1440 分钟')
    return { id: v.id, instrumentId: v.instrumentId, kind: v.kind as AlertRule['kind'], value: v.value, enabled: v.enabled, cooldownMinutes: v.cooldownMinutes, ...(typeof v.once === 'boolean' ? { once: v.once } : {}) }
  })
  if (new Set(alerts.map(a => a.id)).size !== alerts.length) throw new Error('提醒规则 ID 重复')
  if (typeof raw.hidden !== 'boolean' || !['red-up', 'green-up'].includes(raw.colorMode as string)) throw new Error('显示设置无效')
  if (raw.portfolioCurrency !== undefined && raw.portfolioCurrency !== 'CNY' && raw.portfolioCurrency !== 'USD') throw new Error('显示设置无效')
  if (raw.panelSide !== undefined && raw.panelSide !== 'right' && raw.panelSide !== 'left') throw new Error('显示设置无效')
  if (raw.carouselIntervalSeconds !== undefined && (!Number.isInteger(raw.carouselIntervalSeconds) || (raw.carouselIntervalSeconds as number) < 5 || (raw.carouselIntervalSeconds as number) > 120)) throw new Error('轮播间隔须为 5–120 秒')
  let defaultCompare: Record<string, string> | undefined
  if (raw.defaultCompare !== undefined) {
    if (!record(raw.defaultCompare) || Object.keys(raw.defaultCompare).length > 100) throw new Error('对比基准设置无效')
    const validTargets = new Set([...ids, ...BENCHMARK_INSTRUMENTS.map(b => b.id)])
    defaultCompare = {}
    for (const [k, v] of Object.entries(raw.defaultCompare)) {
      if (typeof v !== 'string' || k.length > 80 || v.length > 80) throw new Error('对比基准设置无效')
      if (ids.has(k) && validTargets.has(v) && k !== v) defaultCompare[k] = v
    }
  }
  for (const key of ['minimalBar', 'hideHoldings', 'desktopNotify', 'showSparklines', 'carousel'] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') throw new Error('显示设置无效')
  }
  const config: RadarConfig = {
    version: 2,
    revision: Number.isSafeInteger(raw.revision) && Number(raw.revision) >= 0 ? Number(raw.revision) : 0,
    instruments,
    groups,
    pinned: raw.pinned as string[],
    alerts,
    hidden: raw.hidden,
    colorMode: raw.colorMode as RadarConfig['colorMode'],
    ...(typeof raw.minimalBar === 'boolean' ? { minimalBar: raw.minimalBar } : {}),
    ...(typeof raw.hideHoldings === 'boolean' ? { hideHoldings: raw.hideHoldings } : {}),
    ...(typeof raw.desktopNotify === 'boolean' ? { desktopNotify: raw.desktopNotify } : {}),
    ...(typeof raw.showSparklines === 'boolean' ? { showSparklines: raw.showSparklines } : {}),
    ...(raw.portfolioCurrency === 'CNY' || raw.portfolioCurrency === 'USD' ? { portfolioCurrency: raw.portfolioCurrency } : {}),
    ...(typeof raw.carousel === 'boolean' ? { carousel: raw.carousel } : {}),
    ...(typeof raw.carouselIntervalSeconds === 'number' ? { carouselIntervalSeconds: raw.carouselIntervalSeconds } : {}),
    ...(defaultCompare && Object.keys(defaultCompare).length ? { defaultCompare } : {}),
    ...(raw.panelSide === 'left' || raw.panelSide === 'right' ? { panelSide: raw.panelSide } : {}),
  }
  return { config, ...(raw.version === 1 ? { migratedFrom: 1 } : {}) }
}
export function validateConfig(raw: unknown): RadarConfig {
  return migrateConfig(raw).config
}
export function exportConfig(config: RadarConfig): string {
  return JSON.stringify({ ...config, revision: 0 }, null, 2)
}
