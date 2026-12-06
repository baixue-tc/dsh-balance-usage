# 余额与用量 · Balance & Usage for DeepSeek Harness

![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)
![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4c6ef5.svg)
![version](https://img.shields.io/github/v/tag/baixue-tc/dsh-balance-usage?label=version)

在 **DeepSeek Harness（DSH）** 侧边栏左下角、账号头像正上方放一行小面板，随时看到：

- 今天花了多少钱（按 token 用量估算）
- 账号还剩多少钱
- 当前模型在这个时段的 token 单价（高峰价 / 空闲半价）

侧栏展开时显示三行，折叠成 56px 图标时显示硬币图标；点击打开详情弹层。

```text
今日  ¥0.42
余额  ¥7.32 · 空闲半价
Flash 命中¥0.02 · 未命中¥1 · 输出¥4 /M
```

弹层里还有：今日输入/输出/缓存命中 token 明细、充值余额与赠送余额、当前模型的完整价目表、高峰/空闲状态、下次切换时间，以及一个手动刷新按钮。

## 功能

- **今日消耗**：汇总今天有活动的会话（含子代理）的 `tokenUsage` 投影，按当前时段单价算出金额。
- **剩余余额**：由本插件的 Host 半区通过账号服务读取充值钱包 + 赠送钱包（有 CNY 显示 ¥，否则显示 $），客户端每 30 秒读取一次本地路由；读不到时回退到“设置 → 账号”的共享快照。未登录显示 `—`。
- **当前模型价格**：`deepseek-flash` / `deepseek-v4-pro` 的输入（缓存命中、未命中）与输出单价，自动跟随高峰/空闲时段切换。Host 每 24 小时从官方价格页抓取并解析（抓取失败时 30 分钟后重试）；`prices.json` 工作流和内置表作为离线回退。
- **时段提示**：小圆点绿色表示空闲（半价），橙色表示高峰（全价）；弹层显示下一次切换时间。
- **交互**：刷新按钮始终可点；请求 6 秒超时、9 秒兜底，失败会保留上一次金额并提示原因，不会卡在“刷新中”。
- **隐私**：插件不落盘、无遥测；不读取消息正文。客户端只访问本机的 `127.0.0.1` 路由；外部请求只有 Host 抓取官方价格页（回退时读取公开的 `prices.json`）。

## 安装

要求：DSH 的 Web 或 Desktop profile（自带 `sidebar.footer.action` 席位、Host 的 `webServer` 与账号服务）。安装后无需重启，刷新页面即可。

### 从 GitHub（推荐）

1. 打开 DSH → **插件（Plugins）** → **Add plugin / 添加插件**。
2. 粘贴仓库地址：

   ```text
   https://github.com/baixue-tc/dsh-balance-usage
   ```

3. 安装完成后刷新页面，左下角头像上方会出现这一行。

### 从本地文件夹

1. 把本仓库下载/解压到任意固定目录（例如 `D:\dsh-plugins\dsh-balance-usage`）。
2. **Plugins → Add plugin**，填入该文件夹的**绝对路径**。
3. 刷新页面。

### 更新

- GitHub 安装：在 **Plugins** 里对该插件重新安装最新版，或重新粘贴仓库地址。
- 文件夹安装：替换文件夹里的文件后，在 Plugins 里关闭再启用一次，或重启 DSH。

### 卸载

在 **Plugins** 里关闭或移除 `@local/dsh-balance-usage` 即可，不会影响会话数据。

## 价格与时段

价格来自 DeepSeek 官方价目表（[模型 & 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)，2026-12-06 核对），单位：**元 / 百万 tokens**。

| 模型 | 时段 | 输入（缓存命中） | 输入（缓存未命中） | 输出 |
|---|---|---:|---:|---:|
| `deepseek-flash` | 高峰 | ¥0.04 | ¥2 | ¥8 |
| `deepseek-flash` | 空闲 | ¥0.02 | ¥1 | ¥4 |
| `deepseek-v4-pro` | 高峰 | ¥0.30 | ¥9 | ¥27 |
| `deepseek-v4-pro` | 空闲 | ¥0.15 | ¥4.5 | ¥13.5 |

**时段规则**：北京时间周一至周五 `09:00–12:00`、`14:00–18:00` 为高峰（不含中国法定节假日）；其余时间——包括周末和法定节假日全天——都是空闲时段，价格为高峰的一半。

**价格自动同步**：插件的 Host 半区每 24 小时抓取官方价格页的 Markdown 表格并解析，客户端直接使用 Host 返回的官方价格；抓取失败时保留上一次结果，并等待 30 分钟再试。仓库里的 `prices.json` 由 [`.github/workflows/update-prices.yml`](.github/workflows/update-prices.yml) 每天同步，作为离线/回退来源，失败时再用 `client.js` 的内置表。因此官方调价后**不需要你手动改代码**。

旧模型名 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 按 Flash 价格计算。

## 数据口径与限制

- **今日消耗是估算，不是账单。** token 用量按“当前时段”的单价统一计价，不区分每笔请求当时是高峰还是空闲。
- 会话的 `tokenUsage` 是整段会话的累计值：跨天会话会把全部用量计入今天；分叉会话会继承源会话前缀的用量，可能重复计入。
- `cacheWriteTokens` 按缓存未命中价计入（DeepSeek 按命中/未命中计费，通常为 0）。
- 余额由 Host 通过账号服务读取（与“设置 → 账号与余额”同一数据源），客户端每 30 秒访问本机路由；未登录或读取失败时显示 `—`，不会伪造成 0。读取失败但此前已有金额时，面板会保留旧金额并标注失败原因。
- 节假日表覆盖 2026 年与 2027 年；**2027 年日期为暂定**，国务院公布后请按下方说明更新。
- 价格优先使用 Host 从官方页面解析的结果；Host 抓取失败时回退到 `prices.json` 或内置表。三者都来自官方价格，不会凭空生成数字。

## 常见问题

**余额一直显示 `—` / 读取失败？**
先看 **设置 → 账号与余额** 是否能显示余额。若那里也没有，说明账号未登录或账号服务不可用；若那里正常、但面板状态行显示“余额来自账号页”，说明浏览器没能访问本机路由。可先在本机执行以下命令确认路由（端口以 DSH 实际地址为准）：

```powershell
curl.exe "http://127.0.0.1:56833/dsh-balance-usage/state?locale=zh-CN&tz=28800"
```

返回 JSON 里的 `balance` 就是 Host 读到的余额；若命令正常但插件仍不更新，请带上弹层状态行文字反馈。

**弹层一直显示“刷新中”？**
当前版本刷新按钮始终可点；请求 6 秒超时，另有 9 秒兜底，最多几秒就会回到“刷新”，并保留上一次的金额。弹层底部的状态行会显示版本号和最近一次余额更新时间，若显示“刷新失败（原因）”，请带上该文字和 DSH 版本反馈。

**今日金额比预期高？**
检查是否有跨天会话或分叉会话；这两种情况会多算，属于已知限制。也确认当前时段（高峰/空闲）与你的预期一致。

**价格和官网不一致？**
先看弹层里的价格来源：显示“已从官方页面同步”说明 Host 刚解析过官方价格；显示“内置官方价格（未同步）”说明 Host 抓取失败且回退到了内置表。官方页面结构变化导致解析失败时，可手动运行工作流 **Sync DeepSeek prices**，或按下一节修改内置表。

## 配置与维护

所有可调项都在 [`client.js`](client.js) 顶部：

| 内容 | 位置 |
|---|---|
| 官方价格抓取（Host，优先） | `index.js`（每 24 小时抓取官方 Markdown 并解析，失败 30 分钟后重试） |
| 仓库价格快照（回退） | `prices.json`，由 GitHub 工作流自动更新 |
| 工作流抓取脚本 | `scripts/update-prices.mjs`、`.github/workflows/update-prices.yml` |
| 内置价格（离线回退） | `client.js` 的 `DEFAULT_MODELS` |
| 旧模型名映射 | `MODEL_ALIASES` |
| 法定节假日 | `HOLIDAY_RANGES`（需人工维护） |
| 余额请求超时 / 掉线兜底 | `BALANCE_TIMEOUT_MS` / `BALANCE_IDLE_MS` |

改完后：文件夹安装的关闭再启用插件（或重启 DSH）；GitHub 安装的重新安装最新版。只改 `prices.json` 的话，Host 抓取失败时已安装的插件会使用它（客户端启动或每 24 小时读取）。

**2027 年节假日**：把 `HOLIDAY_RANGES` 中 2027 年的区间替换为国务院公布的日期即可（格式 `YYYY-MM-DD..YYYY-MM-DD`）。

## 兼容性

- 在 **2026-12 的 DSH Desktop** 上开发和验证；依赖以下稳定接口：
  - `sidebar.footer.action` 客户端席位
  - 会话列表的 `tokenUsage`、`modelSelection` 投影
  - Host 的 `webServer` 路由、账号服务 `deepseekAccount`
- 余额与官方价格由本 bundle 的 Host 半区提供；如果 Host 没有 `webServer`（极简组装），客户端会回退到“设置 → 账号”的共享余额快照与内置/GitHub 价格，不会报错。
- 价格同步依赖 Host 能访问官方价格页；若你的环境屏蔽了 `api-docs.deepseek.com`，则使用 `prices.json` 或内置表。
- 如果未来 DSH 修改席位名、投影 key 或账号接口，需要少量适配；价格/节假日不依赖 DSH 版本变化。

## 文件结构

```text
.
├── package.json        # bundle 清单、client 入口、显示元数据
├── cordis.patch.yml    # 插入 balance-usage 插件行
├── index.js            # Host 半区：本地余额/价格路由 + 官方价格解析
├── client.js           # 浏览器半区：席位注册、数据、样式、文案
├── prices.json         # 官方价格快照（Host 抓取失败时的回退）
├── scripts/
│   └── update-prices.mjs # 抓取官方价格页 Markdown 并解析
├── .github/workflows/
│   └── update-prices.yml # 每天定时同步 prices.json
├── locale/
│   ├── en.json         # 插件页标题/描述
│   └── zh.json
├── icon.svg            # 插件图标（硬币 + ¥）
├── README.md
└── LICENSE
```

## 开发与验证

- 本地开发：用 **Plugins → Add plugin** 指向本仓库目录即可链接安装，改 `client.js` 后在插件页关闭再启用，或刷新页面。
- 已检查：`client.js` 语法、locale JSON、bundle patch YAML、插件行在 DSH 中为 `active`，并用离线渲染 harness 覆盖了展开/折叠、弹层、高峰/空闲两套时钟以及余额成功/拒绝/超时/共享快照四种状态。
- 未覆盖：不同 DSH 版本下的真实浏览器视觉与席位加载（没有浏览器控制时无法截图验证）；如果你的版本有差异，欢迎提 issue。

## 隐私

- 读取范围：会话列表中的 token 用量与模型选择投影、账号余额；**不读取消息正文**。
- 客户端只访问本机 `127.0.0.1` 上的 `/dsh-balance-usage/state` 路由；该路由仅接受本机连接，只允许 `dsh-app://` 与 `127.0.0.1/localhost` 来源，其他网页来源返回 403。
- 余额由 Host 通过 DSH 账号服务读取，与设置页一致；Host 只在内存中缓存余额 5 秒、官方价格 24 小时，不写盘。
- 外部请求只有 Host 抓取 DeepSeek 官方价格页；回退时读取公开的 `prices.json`（jsDelivr / GitHub Raw），请求不含任何用户数据。
- 无第三方脚本、无统计、无远程配置。

## English

A sidebar-footer widget for DeepSeek Harness showing today's estimated spend, the remaining DeepSeek account balance, and the current model's token prices (peak / off-peak). Install it from **Plugins → Add plugin** with `https://github.com/baixue-tc/dsh-balance-usage`, then refresh the page. The balance refreshes in the background about every 30 seconds through a loopback-only Host route that reads the account service, with the Account settings snapshot as a fallback; the Refresh action always stays clickable. The Host parses the official DeepSeek pricing page every 24 hours (retrying a failed fetch after 30 minutes); `prices.json` (synced by a scheduled workflow) and built-in values are offline fallbacks. A DeepSeek account sign-in is only needed for the balance. MIT licensed.

## License

[MIT](LICENSE) © 2026 baixue-tc
