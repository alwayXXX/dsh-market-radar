# 行情雷达 · dsh-market-radar

在 DeepSeek Harness 桌面端查看黄金、A 股、港股、美股与人民币汇率行情。底部行情条最多固定 3 只自选，点开看板即可查看多周期走势、黄金内外盘价差、持仓盈亏、市场事件与经济数据、配置桌面弹窗提醒，也可让 DSH 对话中的 AI 通过只读工具直接查询实时行情。

[English](#english) · [插件目录](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/alwayXXX__dsh-market-radar.yml) · [npm](https://www.npmjs.com/package/dsh-market-radar) · [GitHub Releases](https://github.com/alwayXXX/dsh-market-radar/releases)

## 功能概览

- **五市场自选与黄金折溢价**：支持黄金（`XAU`、`AU9999`）、A 股、港股（个股与恒指/恒生科技/国企指数）、美股及人民币汇率（`USDCNH`、`USDCNY`）；黄金详情页自动按 `USD/CNH` 汇率计算伦敦金折合人民币克价及沪金内外盘实时价差。
- **多周期走势、相对强弱对比与微缩线**：提供 1 天至 Max 走势图（支持鼠标悬停、方向键读数与叠加基准归 `0%` 强弱对比及超额 `Δ%`），美股日线以 Yahoo Finance 为主源，不可用时自动回退腾讯财经前复权日线；可在设置开启零额外网络请求的列表微缩走势线。
- **多币种持仓汇总与隐私防窥**：支持为任一自选设置成本价与可选数量计算单标收益率与浮盈，并在列表顶部提供自动按实时 `USD/CNH` 与 `HKD/CNY` 折算的「多币种持仓总览」（支持 `CNY`/`USD` 切换），同时提供「底栏防窥极简模式」和「隐藏持仓金额与盈亏」开关。
- **高阶提醒与 AI 协同**：支持价格、涨跌幅方向、**沪金内外盘价差（±元/克）**以及**一次性触发后自动停用**提醒与系统桌面通知；向 DSH Agent 注册只读工具 `market_radar_query` 在对话内查行情，或手动将行情快照写入对话草稿。

## 安装

宿主要求 **DSH `>=0.2.1-rc.1 <0.3.0-0`**、**Node.js `>=24.9.0`**。

- **桌面端安装**：在 DSH「插件」页直接搜索安装，或从 [GitHub Releases](https://github.com/alwayXXX/dsh-market-radar/releases) 下载适配当前宿主的 `.tgz` 后在「插件」页选择本地安装。
- **CLI 安装**：先完整退出 DSH（包括托盘），将下面示例中的安装目录替换为实际路径，执行后重新打开 DSH：

```powershell
& '你的安装目录\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add 'dsh-market-radar'
```

安装本地包时，把 `dsh-market-radar` 替换为 `.tgz` 文件的绝对路径；指定版本时写 `dsh-market-radar@版本号`。

## 使用指南

1. **管理自选与自定义分组**
   点击底部行情条（或右上角回退入口）打开看板，点 `+` 添加标的，点图钉固定到底栏；在工具栏点「分组」可创建、切换或删除自定义分组（通过行末 `···` 菜单可调整顺序、归入分组、设置提醒或移出）。在「设置」中可按需开启「底栏低频自动轮播」（悬停暂停，防窥模式同样生效）。
   - **黄金**：`XAU`（美元/盎司）、`AU9999`（人民币/克）。
   - **A 股**：支持输入 6 位代码检索交易所候选，也可直接输入带前缀代码（如 `sh600519`、`sz000001`、`sh000001`）。
   - **港股**：支持 5 位数字代码（如 `00700` 或 `700`）以及恒生指数 `HSI`、恒生科技 `HSTECH`、国企指数 `HSCEI`。
   - **美股**：支持个股与 ETF（如 `AAPL`、`VOO`）、带点股类（如 `BRK.B`）以及主要指数（`.INX`、`.DJI`、`.IXIC`、`.NDX`）。
   - **汇率与宏观**：支持 `USDCNH`（美元兑离岸人民币）、`USDCNY`（美元兑在岸人民币）、`DXY`（美元指数）及 `US10Y`（10 年期美债收益率）。

2. **价格走势、时区与黄金价差**
   - **美股、汇率与宏观**：支持美股纽约时间，以及 `DXY`/`US10Y`（Yahoo Finance 5 分钟分时与多周期历史，`DXY` 支持新浪财经报价回退）。
   - **相对强弱叠加对比**：在详情页走势上方可选择基准指数（上证指数、恒生指数、标普 500、国际金、美元指数）或任意自选进行以起点归 `0%` 的双线强弱对比，并计算实时超额涨跌（`Δ%`；跨时区对比自动限制在 5 天及以上日线/长周期）。
   - **设置微缩走势线**：在「设置」中开启「列表显示微缩走势线」后，仅复用已缓存或采集的分时点位渲染，不触发额外网络请求。
   - **黄金内外盘价差**：查看 `XAU` 或 `AU9999` 详情时会自动展示按离岸人民币汇率折算的内外盘价差。

3. **多币种持仓汇总与防窥设置**
   在标的详情展开「持仓成本与盈亏」录入成本价（数量可选），自选顶部会自动出现可折叠的「持仓总览（`CNY` / `USD`）」，按新浪财经参考汇率实时折算各市场总市值、累计/当日浮盈与仓位占比（不存储任何交易流水）。在「设置」中可随时开启：
   - **底栏防窥极简模式**：底栏只展示精简代码与灰阶数字，隐藏中文名称与红绿涨跌色；
   - **隐藏持仓金额与盈亏**：在列表、详情及 AI 快照中对成本和盈亏统一脱敏。

4. **市场事件与经济数据**
   - A 股详情展示国家统计局近期发布；美股与黄金详情展示美联储公告与下一次美国 CPI 计划时间；港股详情可在两者间切换。
   - 自选看板底部可展开「经济数据」查看**中国制造业 PMI**、**中国 CPI 同比**与美国非农就业月度变化、美国 CPI 同比，支持按需调用 DSH 模型生成解读。

5. **高阶提醒、桌面通知与快捷键**
   支持「价格高于/低于」「当日涨幅/跌幅/涨跌幅绝对值达到」，以及针对 `XAU`/`AU9999` 的「**沪金内外盘价差（±元/克）**」提醒，均可勾选「**一次性提醒**」（触发一次即自动停用并落盘保存，不再重复打扰）。在「提醒」或「设置」开启「系统桌面通知提醒」且系统授权后，新触发的提醒会同步弹出桌面通知。DSH 获得焦点时按 **Ctrl+Shift+F9**（Windows）或 **Command+Shift+F9**（macOS）可一键隐藏界面并强制静音全部提醒。

6. **AI 投研工作台与对话工具（`market_radar_query` 2.0）**
   如果当前对话启用了插件工具，DSH 中的 AI 可调用只读工具 `market_radar_query` 查询自选报价（`watchlist`）、单标的行情与走势（`quote`）、官方事件与中美指标（`events`），或通过 `briefing` 一键聚合「盘前晨报 / 盘后复盘」上下文（含多标的区间强弱、多币种持仓汇总、宏观事件与数据源诊断，严格受「隐藏持仓金额与盈亏」脱敏保护）；看板内也可点「准备重点自选快照」「盘前晨报」或「盘后复盘」预览后放入对话草稿。老版本（`v1`）本地配置会在 `0.3.0` 启动时无损自动升级为 `v2` 并保留 `.v1-backup` 备份。

## 数据来源与机制

| 用途 | 来源 |
| --- | --- |
| A 股、港股、美股报价与分时；A 股/港股日线；美股日线备用源；在岸人民币备用日线 | 腾讯财经（`qt.gtimg.cn`、`web.ifzq.gtimg.cn`） |
| 黄金与汇率报价、`XAU` 分时和日线、外汇日线、`DXY` 备用报价 | 新浪财经（`hq.sinajs.cn`、`stock2.finance.sina.com.cn`、`vip.stock.finance.sina.com.cn`） |
| 美股五日及日线主源、`DXY` / `US10Y` 报价与走势 | Yahoo Finance（`query1.finance.yahoo.com`） |
| `Au99.99` 日线 | 上海黄金交易所（`www.sge.com.cn`） |
| A 股市场事件与**中国制造业 PMI / CPI** | 国家统计局数据发布 RSS（`www.stats.gov.cn`） |
| 美股及黄金市场事件 | 美联储（`www.federalreserve.gov`）、美国劳工统计局（`www.bls.gov`）、纽约联储（`www.newyorkfed.org`） |
| 美国经济数据 | 美国劳工统计局公开 API（`api.bls.gov`，受限时自动回退圣路易斯联储 `fred.stlouisfed.org` 官方镜像） |

- **刷新与时段**：看板打开或有提醒规则启用时通常每 15 秒刷新一次，其余时间每 60 秒刷新一次；过期报价不触发提醒。内置 A 股（2026）、港股（2026–2027 含半日市）与美股（2026–2027 含 13:00 ET 提前收市）官方节假日日历（直接标注「节假日休市」或「半日提前休市」，未收录年份自动回退周历），支持 A 股/港股/美股报价主源异常时自动切至新浪财经备用源，并在「设置 -> 连接与数据源诊断」中展示切源与故障状态。
- **本地与隐私**：行情与宏观数据由本机 DSH 宿主直连官方/公开接口，无需 API Key。自选、持仓与提醒保存在本机当前 profile；AI 解读与只读工具仅在用户主动触发或对话调用时传输行情上下文。

## 卸载与免责声明

在 DSH「插件」页直接卸载，或退出桌面端后用 CLI 执行 `plugin --profile desktop remove 'dsh-market-radar'`（建议先在「设置」导出 JSON 备份）。

本插件仅供个人查看行情与公开信息参考，不构成投资建议、交易建议或收益承诺。第三方行情、折溢价估算与 AI 判断可能存在延迟、误差或中断，请以交易所及相关官方机构为准并自行承担投资风险。

[问题反馈](https://github.com/alwayXXX/dsh-market-radar/issues) · [MIT 许可证](https://github.com/alwayXXX/dsh-market-radar/blob/main/LICENSE)

## English

DSH Market Radar brings gold, China A-share, Hong Kong stock, US stock, and RMB FX quotes to the DeepSeek Harness desktop app.

### Key Capabilities
- **Multi-market watchlist & Macro anchors**: Track gold (`XAU`, `AU9999`), China A-shares (`sh`/`sz`/`bj`), HK stocks and indices (`00700`, `HSI`, `HSTECH`, `HSCEI`), US equities/ETFs/indices (`AAPL`, `VOO`, `BRK.B`, `.INX`, `.DJI`, `.IXIC`, `.NDX`), RMB FX (`USDCNH`, `USDCNY`), and global macro anchors (`DXY` US Dollar Index, `US10Y` 10Y US Treasury Yield). Gold details show live domestic/international spread (`Au99.99` vs `XAU` converted via `USD/CNH`).
- **Resilient charts, benchmark overlay & sparklines**: View 1D–Max charts, overlay a `0%`-indexed benchmark curve (`Δ%` excess return across shared timeframes), toggle zero-request watchlist sparklines, inspect official exchange holiday/half-day statuses and auto-failover source diagnostics in Settings, and fall back seamlessly across Tencent/Sina/Yahoo sources.
- **Holdings, portfolio FX summary & alerts**: Enter cost basis and shares per instrument, view multi-currency **Portfolio Overview** converted via live `USD/CNH` and `HKD/CNY` (`CNY`/`USD`), toggle **Hide holdings** or **Minimal bottom bar**, and configure one-shot or gold domestic/international spread (`±CNY/g`) threshold alerts alongside desktop notifications (`Ctrl/Cmd+Shift+F9` hides and mutes).
- **DSH AI Research Workbench**: Exposes a read-only `market_radar_query` agent tool supporting `watchlist`, `quote`, `events`, and comprehensive `briefing` mode (with interval performance comparison, portfolio weighting strictly redacted under `hideHoldings`, CN/US macro indicators, and source health diagnostics), plus custom watchlist groups, optional bottom-bar low-frequency carousel, and lossless `v1 → v2` config migration with `.v1-backup`.

### Install, Data & Disclaimer
- Requires DSH `>=0.2.1-rc.1 <0.3.0-0` and Node.js `>=24.9.0`. Install from the DSH Plugins page, [GitHub Releases](https://github.com/alwayXXX/dsh-market-radar/releases), or CLI.
- All data is fetched directly from Tencent Finance, Sina Finance, Yahoo Finance, Shanghai Gold Exchange, NBS, Federal Reserve, BLS, and NY Fed without API keys; configs stay local per DSH profile.
- For personal informational reference only—not investment or trading advice.
