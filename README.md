# 行情雷达 · dsh-market-radar

DeepSeek Harness（DSH）桌面端轻量跨市场行情与盯盘插件：底部行情条低打扰展示重点自选，看板支持多周期走势、黄金内外盘价差、多币种持仓汇总、中美宏观事件与指标、价格/价差提醒，以及只读工具 `market_radar_query` 与对话草稿协同。

[English](#english) · [npm](https://www.npmjs.com/package/dsh-market-radar) · [Releases](https://github.com/alwayXXX/dsh-market-radar/releases) · [Issues](https://github.com/alwayXXX/dsh-market-radar/issues)

## 安装

要求 **DSH `>=0.2.1-rc.1 <0.4.0-0`**、**Node.js `>=24.9.0`**。在 DSH「插件」页直接搜索或本地安装 `.tgz`，或退出 DSH 后通过 CLI 安装：

```powershell
& '你的安装目录\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add 'dsh-market-radar'
```

## 市场与核心功能

- **支持市场**：黄金（`XAU`、`AU9999`，按实时 `USD/CNH` 计算沪金内外盘价差）、A 股（6 位代码检索候选或 `sh`/`sz`/`bj` 前缀）、港股（5 位代码与 `HSI`/`HSTECH`/`HSCEI`）、美股（`AAPL`/`VOO`/`BRK.B` 及 `.INX`/`.DJI`/`.IXIC`/`.NDX`）、汇率与宏观（`USDCNH`、`USDCNY`、`DXY`、`US10Y`）。
- **看板与走势**：提供常用标的快添、自定义分组、表头视图排序（默认/涨跌幅/盈亏）、底栏轮播、左/右侧停靠与微缩走势线；1 天至 Max 走势图含区间涨跌/极值读数、持仓成本与目标价参考虚线、归 `0%` 基准相对强弱对比（`Δ%`）。
- **持仓、防窥与提醒**：按标的录入成本与数量，在顶部折算 `CNY`/`USD` 持仓总览；支持底栏极简防窥与隐藏持仓脱敏。提醒支持价格、涨跌幅、沪金价差（±元/克）、一次性触发自动停用、内联改阈值、清空已读与桌面通知（`US10Y` 约 15 分钟固定延迟，已适配 25 分钟评估窗口）；**Ctrl/⌘+Shift+F9** 一键隐藏并静音。
- **宏观与 AI 协同**：展示国家统计局（近期发布、中国 PMI/CPI）、美联储、BLS/纽约联储与 FRED 公开数据并支持按需模型解读；只读工具 `market_radar_query` 支持 `watchlist`、`quote`、`events`、`briefing` 与 `alerts`；快照与晨报/复盘预览支持「放入对话」和「复制文本」。

## 数据源与免责声明

直连腾讯财经、新浪财经、Yahoo Finance、上海黄金交易所、国家统计局、美联储、BLS、纽约联储与 FRED 公开接口（零 API Key），内置 2026–2027 年 A 股/港股/美股节假日与半日市日历及主备自动切源诊断；配置保存在本机当前 profile。数据与解读仅供个人参考，不构成投资建议。

## English

Lightweight multi-market ticker and watchlist panel for DeepSeek Harness (`>=0.2.1-rc.1 <0.4.0-0`, Node `>=24.9.0`). Supports Gold (`XAU`/`AU9999` spread), CN/HK/US equities & indices, RMB FX, and `DXY`/`US10Y` with 1D–Max charts, cost/alert reference lines, benchmark overlay, multi-currency holdings, left/right docking, alerts (`Ctrl/Cmd+Shift+F9` mute/hide), CN/US macro indicators, and read-only `market_radar_query` (`watchlist`, `quote`, `events`, `briefing`, `alerts`). Direct keyless public feeds; local profile storage; informational only.
