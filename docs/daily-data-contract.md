# 每日数据契约（data.json 写入规则）

`scripts/daily.mjs` 是唯一写 `data.json` 的代码。本文件是它的行为契约；
`scripts/daily.test.mjs` 对下面每一条都有对应的自动测试。

## 当前证券分类补充（2026-10-30）

Sharesight 新输入采用 `sharesight-asset-type-v1` 简化模式，详见
`docs/fee-style-registry.md`。普通股票合并为“股票”，不再要求逐票 growth/value
proposal；ETF／债券／现金／其它和未知类型不默认股票。未知类型保留全额并明确
显示待分类，不成为费用参考报告的业务阻断。原数值 `stock` 继续表示非 SGOV
证券合计，另存仅用于展示的 `assetAllocation`；旧点、旧分类 registry 和全部
费用／现金流／NAV／回执口径不改。下文 growth/value 成对及 registry 激活要求
仅适用于旧 v1 输入；新模式仍通过原预检入口和同一实际 writer 完整校验输入。

## 0. 这个台账是干什么的

**长期观察管理人的投资能力。** 不是记账软件，也没有结算流程。

- **每日看趋势** —— 工作日允许一家券商比另一家晚一天同步。这是常态，不是错误：
  照常写入当天的点，标记为 `prov`（暂估），趋势线照常走。
- **周末自动校准** —— 两家都落定后，例行任务用**同一个估值日**回看重写最近几天，
  加 `--calibrated` 清掉暂估标记。长期业绩以及与 SPY / QQQ 的对比
  **优先采用这些校准过的快照**，保证组合与基准取自同一天。
- **历史月份自动归档** —— 月份结束后自然成为历史月份。**没有结算按钮，
  没有确认步骤，不需要任何用户操作。**

## 1. 目标日与估值日

- `--date` 是目标日，按 `America/New_York` 日历判定（香港时间 8/20 上午
  对应纽约 8/19，目标日应为 `2026-08-19`）。
- `--src-schwab` / `--src-webull` 是每个账户实际取数的估值日。
  - 与 `--date` 一致 → 干净的点。
  - 落后 1–3 天 → **照常写入并标 `prov`**，在 `status.notes` 里说明落后几天。
  - 落后超过 3 天或早于目标日 → 明显不对，阻断。
- `--src-bench` 是基准价实际对应的纽约交易时段日期。写入 SPY/QQQ 时该日期以 `bd`
  永久保存在每日点上，不受 `--calibrated` 清除；页面不得只凭点的 `d` 猜测价格日期。
  - `bd == d` → writer 自动派生并持久化 `bstate: "session"`；可显式传
    `--bench-state=session`，但不得传 `closed`。
  - `bd < d` 且相差 1–3 个日历日 → 只有调用方已有该目标日的明确闭市证据，且显式传
    `--bench-state=closed` 时才写入，持久化为 `bstate: "closed"` 并标暂估。价格只是较早
    一天、后续日期已有新价格或日历上恰逢工作日，都不能自行证明目标日闭市。
  - `bd > d` 或落后超过 3 天 → 拒绝本轮 benchmark bundle 并告警；独立核实的 AUM
    仍照常写入。页面只显示到先前已证明的 benchmark 截止日。
  `bstate` 是公开 benchmark ledger 的证据字段，不是行情状态猜测。没有明确 `session` 或
  `closed` 证据的日期保持 pending；系统不从后续 `bd`、周几或缺失价格反推美股假日。
- `--spy` / `--qqq` 是实际 `bd` 的**原始收盘价**（美股收盘），`--spyd` / `--qqqd`
  是当日**除息金额**，绝大多数日子为 `0`（为 0 时不落字段）。两者都只取自同一条
  `market-data-cache` 行：价格取 `p`，除息取该行的 `div`（缓存在除息日经 adjusted-close
  交叉校验后记录）；该行有 `div` 就必须一同传入，没有就不传。
  **不要传 Yahoo 的 `adjclose`**：它每逢除息回溯改写全部历史值，而这里每天只写一次
  且永不重述，两者不兼容，混用会静默丢掉每一次股息。含息由页面按
  `r = (P + (1 − w) × D) / P_prev − 1` 自己链式得出，其中 `w` 是页面用
  `BENCH_DIVIDEND_WITHHOLDING` 声明的美国股息预扣税率（非协定持有人 30%，2026-09-18
  业主确认）；台账与缓存始终只存毛股息 `D`，税率只在页面消费时应用，未声明即视为 0。
  `--spyd` 必须与同日的 `--spy` 一同给出，否则阻断。
  `--spy` 与 `--qqq` 必须成对出现，并同时给出 `--src-bench`。重跑同一日期时，
  如果一次响应没有股息事件，脚本会保留先前已核实的 `spyd` / `qqqd`，不会静默擦除。
  迁移窗口内旧 Routine 仍可成对传入 `--cspx` / `--eqac`，避免部署瞬间中断；
  不得在同一次运行混用新旧两套字段。新 Routine 验证后即只传 SPY / QQQ。
- 同一 `bd` 重复出现时，SPY/QQQ 价格必须完全相同且 `bd` 不得回退；`closed` 日不得重复除息。
  同日只修订账户数据而省略 benchmark 参数时，writer 保留已有的完整
  `spy`/`qqq`/`spyd`/`qqqd`/`bd`/`bstate` bundle，不能留下孤儿股息。切换到新的 `bd`
  时不继承旧日股息。
- 兼容边界固定为 `2026-09-14`：此前已发布且没有 `bstate` 的同日价格，以及周六／周日
  carry，继续只读；此前无 `bstate` 的工作日 carry 不受保护。`2026-09-14` 起每个 SPY/QQQ
  点都必须持久化 `session` 或 `closed`。该兼容规则只解释旧账本，不授权新写入省略状态。
- 目标日晚于纽约当日 → 阻断；早于纽约当日超过 `MAX_LOOKBACK_DAYS`（10 天）→ 阻断。
  这 10 天就是周末回看校准的活动范围。
- 云端 producer 在周一交易日候选中可用 `--weekend-carry` 顺序补齐紧邻上一已发布点的
  周六、周日，不需要周日单独运行或发布。该模式只能逐日追加周末点：账户总额、cash / stock /
  other、SPY / QQQ、风格拆分、前三大持仓及来源凭证必须原样承接上一点；benchmark 必须显式
  以此前 `bd` 和 `bstate: closed` 证明闭市，资金流水必须为空。改金额、跳过一天、回写历史、
  混入股息／现金复核／新风格输入，或缺口中出现工作日均失败关闭。周末 carry 标 `prov`，仅用于
  补齐 management fee 的 calendar-day 计提和连续份额市值，不冒充新的券商或行情读数。

### 来源快照与同日修订

- Routine 在完成 Sharesight 只读取数后，应传 `--source-fetched-at=<RFC 3339 时间>`。
  脚本会把该时间和一枚 SHA-256 `sourceFingerprint` 存进当天数据点。指纹涵盖账户总额、
  拆分、估值日、现金复核输入、基准与本次资金流水，便于辨认手机上显示的是哪一次来源快照。
- 如上游提供稳定的 revision/checksum，可同时传
  `--source-fingerprint=<64 位 SHA-256 hex>`；该参数必须与 `--source-fetched-at` 一起使用。
- 同一业务日重跑时，只要来源值或来源 revision 改变，脚本就按日期替换旧点；相同指纹的
  重读保持 byte-for-byte `no-op`，不会仅因抓取时间变晚而制造新密文或提交。
- 旧 Routine 可以省略这两个参数，历史加密格式仍为 v3。无来源参数的旧调用只有在数据点
  完全不变时才保留已有来源凭证；若它改写数值，旧凭证会被移除，避免把过期来源冒充为新数据。
- 来源凭证只能证明“哪次快照被写入”，不能自行触发重读。自动链路仍须按
  `Sharesight 同步 → 连续读回稳定 → daily.mjs 同日重跑 → 发布` 的顺序执行。
- 回看或修订历史日 D 时，整体 `status.asOf` 及费用回执仍绑定账本最新日 L；不能把
  D 日的校准、暂估原因或拆分误差覆盖到 L。writer 校验并保留 L 已有的有效状态，
  更新全账本未分类流水数量。L 状态缺失或不自洽时停止且不写，不从缺省 `prov`
  推断“已校准”，不降低回执的最新日期校验。同参重跑仍须字节级 no-op。

### v4.6 一次性回补

- 回补输入必须从同一次通过身份、交易时区、股息和 adjusted-close 交叉校验的
  `market-data-cache` 生成，不接受手抄、估算或混用 IBKR/Yahoo 的静态价表。
- `--dry-run` 必须先通过；实际写入必须指定一个尚不存在的 `--backup` 文件。
- 起算日前基准点以及范围内每个已有 daily 日期都必须同时具备 SPY 与 QQQ；任何缺失
  都以非零状态退出，不跳过、不猜测、不覆盖已有不同值。

## 2. 账户总额是权威值，拆分只用于复核

- `--schwab` / `--webull` = Sharesight 该估值日的 **portfolio total**，必填且 > 0。
  收益率使用这两个完整总额；管理费另可扣除已核验、获授权且持仓身份限定的
  赠股市值，见 `fee-management-exemption.md`。不能从账户总额或股票拆分删掉赠股。
- `--cash` / `--stock` / `--other` = 复核拆分，**三项都必填**，允许为 `0`。
- `--growth` / `--value` = 可选的股票风格穿透拆分，必须成对传入；两者之和（存在独立黄金 `gold` 时含该桶）必须与
  `--stock` 相差不超过 $1。缺乏可靠持仓级映射时不要猜测，省略这两个字段，页面显示
  “股票（未拆分）”。例外：重跑已有日期且 stock 差额不超过 $1 时，writer 为防止
  误删已验证信息，会保留该日既有 growth/value；省略输入不代表本次重新核验了旧拆分。
  调用方若不能证明该保留值仍有效，应在修订前停止并报告，不手动删字段强行通过。
  新日期的可选风格缺口本身不否定已独立核实的 AUM。正式映射表为
  `claude/fee-style-mapping.json`；每次自动运行必须先
  读取它，以 portfolio + holding ID 为主键，ticker 只用于交叉核对。新流程详见
  `docs/fee-style-registry.md`：固定任务提供 `FEE_STYLE_INPUT_FILE`，由 writer 根据
  受审静态映射及加密追加分类记录计算 growth/value，不再传手工风格总数。
  新仓由 Codex / Claude 按用户授权取证、独立复核并通知一次；证据不足或身份冲突
  则停止写入，由 Codex 负责异常，不猜测。首次启用 registry 后禁止无输入回退；
  上述省略参数兼容行为仅适用于尚未启用 registry 的旧调用。
- 页面把 `cash + other` 合并显示为“现金及其它”；这只改变展示，不改变账户总额、
  收益率或费用计算。
- 当固定任务提供通过持仓身份和风格预检的 `FEE_STYLE_INPUT_FILE` 时，writer 同时按 ticker
  合并两账户股票市值，按金额降序保存最多三项 `topHoldings`。受审映射明确指定杠杆产品的
  underlying 和 multiplier 时，该持仓只在 `topHoldings` 中按 `市值 × multiplier` 汇入
  underlying ticker，并与直接持仓相加；不得从 ticker 名称猜测倍数或标的。每项只含 ticker
  和美元风险暴露；这种集中度暴露可以高于原持仓市值，但不会改写 stock、账户总额、费用、
  投资人份额或原始 Sharesight 记录。映射以 portfolio + holding ID 为主键、ticker 交叉核对，
  并从明确的 effective date 起生效；
  页面比例以同一日两账户总资产为分母。现金及 SGOV 不重复进入该列表。没有完整持仓输入的
  历史日保持不显示，不用当前持仓反推历史；同日修订只有在 `stock` 未变化时才能保留原列表。
- 拆分与两账户之和的差额：
  - ≤ $1 → 正常。
  - > $1 但 ≤ 总额的 2% → **暂估**（写入，标 `prov`）。
  - > 总额的 2% → **金额不可能，阻断**。

## 3. 只阻断明显错账

| 类别 | 判定 | 结果 |
|---|---|---|
| **重复/陈旧现金** | 当日已结算的现金变动没有反映在账户余额里 | 阻断 |
| **内部交易误判外部资金流** | 记录带交易证据却被断言为 `external_transfer` | 阻断 |
| **账户缺失** | 少 `--schwab` 或 `--webull` | 阻断 |
| **金额不可能** | 总额 ≤ 0、非有限数、拆分差 > 2%、无外部资金却单日跳动 > 50% | 阻断 |

券商 1–3 日延迟、拆分小差和暂时无法判定的资金变动仍不阻断，只标暂估。合法的较早
benchmark date 也允许 AUM 点写入，但必须保留 `bd`，并由页面收紧 benchmark 截止日；
未来、过旧、回退、同一 `bd` 改价或 carry 日重复股息属于基准证据错误，只拒绝有问题的
benchmark bundle 并告警，不得阻断独立的 AUM 写入或费用回执。后续拿到可核实的同日价格后，
以 same-date replacement 补齐。

### Benchmark 页面消费规则

- `2026-09-10` 起的 SPY/QQQ 点必须用逐点 `bd` 解释；更早的已复核迁移历史可按 `d` 读取。
- `2026-09-14` 起的点还必须有逐点 `bstate`；此前只兼容同日价格和周末 carry。缺失或矛盾的
  `bstate` 使该日及后续依赖日期保持 pending。
- 当最新日期只有旧 `bd`、缺少状态证据或状态互相矛盾时，TWR 与月度 benchmark 只计算至
  最后已证明日期，
  页面明确显示“基准截至 …”；不得把缺口变成 0% 的一天。
- 当 benchmark 截止日早于账户 `asOf` 时，不显示跨日期的模拟余额或领先／落后金额。
- 有显式 `closed` 证据的 carry 可保持模拟余额可用，同时显示最近真实收盘日。后续同日
  replacement 到齐后，
  页面从完整日链重新计算，不会永久断链或把两日涨跌合并成一天。
- 每个 `closed` 点必须锚定到链上紧邻的已证明 `session`：其 `bd` 必须等于前一有效点的
  benchmark source date，SPY/QQQ 价格必须与该 session 完全相同，且不得重复股息。起算日前
  baseline 若为 `closed`，也必须能在完整 daily ledger 中找到对应的真实 session anchor；
  anchor 到 baseline 之间每个日点都必须是同一 `bd` 的连续、有效 `closed` 证据，不能跨过
  AUM-only 缺口或较新的 session。找不到、价格不符或链条不连续时整段 benchmark fail closed，
  不得用该数作为分母。
- 不维护或推断美股假日日历。只有逐点 `bstate: "closed"` 才表示该目标日已核验闭市；后续
  新价格不能补造此前缺失的闭市证据。
- 只要窗口中出现任何 SPY/QQQ 数据，就不得因尾部缺口静默降级到 CSPX/EQAC；旧欧洲基准仅供
  完全没有 SPY/QQQ 的迁移前窗口回放。
- held-funds:v1（业主 2026-12-03 决定）：`spy`／`qqq` 两条公开序列可改由业主实际持有的 CSPX.LSE／EQAC.SWX
  两笔持仓承接，理由是被管理的资金若不交给管理人，实际去处就是这两只基金。读法由所绑定持仓的标的决定，
  两条序列必须同一种读法。实际持仓不是 1 股且股数会变，所以当日价格＝当日市值÷当日持有股数，股数取自该持仓
  自己的已确认买入、期初余额与卖出记录；出现拆分、转出或未确认记录即停止。两只基金为累积型，不读、不写股息。
  序列保持原有水平与字段名：新点＝上一已发布点×基金自身自该日以来的涨跌，不重述任何已发布点；缓存的 `source`
  写明承接的基金与起始日。已由实际持仓承接的序列，不得仅靠改绑定退回 1 股持仓。伦敦、瑞士收盘早于纽约，
  按日对比会有半日错位，按月与累计不受影响。
- `bd` 与 `bstate` 只属于公开 benchmark ledger，不进入 management fee / Carry 计算回执的
  `dataInputsHash`。
- SPY/QQQ TWR、月度回报及相同资金路径余额只由页面的 `benchmarkView` 逐日引擎计算；
  writer 的费用引擎不再保留第二套 benchmark 算法。每日顺序固定为先应用含息收益因子，
  再加入当日 EOD 外部资金流。

### Sharesight 参考来源模式

云端及期间 producer 显式选择 Sharesight reference 分支，以目标日完整报表的持仓、
NAV 和各币种现金的 USD 估值为事实。`daily.mjs` 通过闭合字段集
`--sharesight-reference=<JSON>` 接收相同日期、两账户当前现金、币种和固定警告；
同时核对来源时间／指纹、账户总额、拆分及每笔流水日期、账户与有限金额。
该字段不是认证证书，不能由 Sharesight 响应自行打开，也不授予运行或发布权限。

此模式不构造期初现金，不要求普通流水的余额链／前驱／同时间排序或
`期初 + 流水 = 期末`；`cashHistoryReconstructed` 必须明确为 `false`，并禁止同时
传入 `--prev-acct-cash-*`。同日辅助现金视图差异及超过50%的单日净值变化仅标注警告，
不据此重算 Sharesight NAV。完整性、日期、身份、实际使用数值及净值拆分检查仍保留。

流水不隐藏、不把未知入出金改为零；资金性质不明仍进入待核并阻止费用回执验收。
明确内部的外币现金保留原币种，缺少 USD 价值证明的外部／未知外币资金不得当作 USD。
Sharesight 实际报告的零现金流水可保留为零内部变动。七项既有非现金转仓仍按精确映射、
估值及零现金证明处理并去重，既有认购与费用／收益率公式不变。

### 旧来源模式的重复/陈旧现金检查

以下规则只描述未选择 reference 合同的旧 writer 路径，仍原样保留；
不能把参考报告标成已经完成以下历史现金重建。

2026-08-18 的真实故障：Webull 当天卖出 AAOI/GGLL、买入 SGOV 共三笔已结算，
但账户总额用的是交易前的现金余额，导致总资产虚高 11,502.10。

传入 `--acct-cash-<acct>` 与 `--prev-acct-cash-<acct>` 后，脚本校验
`本日余额 == 独立期初余额 + 当日已结算变动之和`（容差 $0.01），不符即阻断。
当天该账户有现金变动却没传这两个值时，同样阻断。

云端 reader 只接受 USD 现金流水，因此传给这两个参数的是该投资组合的 USD 现金账户
余额合计；全部币种的 USD 折算估值仍进入 AUM 和 `--cash`。有外币账户时，必须另由
完整的前日和目标日现金目录核对日期、身份、原币余额不变及两日折算估值；不得把
汇率估值变化记作现金流水，或以 USD 容差忽略原币余额变化。

云端的 `--prev-acct-cash-<acct>` 取目标日完整流水批次之前的真实现金台账余额，
保留其实际前驱日期；不将已经含有该批扣款的前日报告现金再加一次目标流水。
同一现金接口的完整截至目标日历史与单日查询必须逐 ID/关键字段一致，目标批次必须是
连续时间后缀，前驱时间组必须能独立确定唯一末余额。逐现金账户链、USD 合计及空流水
账户均校验；无前驱、分页、截断、歧义或读取失败不能变为零。既有金额容差保持不变。
Sharesight 已自动记录的关联买卖现金只读取供验证，不再次写入现金账户或发投资人份额。
原经济日期、目标 NAV 与费用引擎不变；来源指纹包含原前日报告差异及完整现金证明。

## 4. 出入金按证据分类，不看 Sharesight 的 type

Webull 走邮件导入的买卖会被 Sharesight 记成 `DEPOSIT` / `WITHDRAWAL`，
且 `trade_id` / `holding_id` 为 null。只看 type 会把内部买卖误判为外部出入金，
虚增当月收益并多提 Carry。

| 判定 | 结果 |
|---|---|
| `evidence: "internal_trade"` | 内部交易 |
| `evidence: "external_asset_transfer"`，且来源/目标 trade、目标 holding、数量变化与外部编号齐全 | **实物转仓 → 自动生效** |
| `evidence: "external_asset_transfer"` 但配对证据不全 | unresolved |
| `evidence: "external_transfer"` 但带交易证据 | **misfiled → 阻断** |
| `evidence: "external_transfer"` 且带 `externalRef` | 外部资金 |
| `evidence: "external_transfer"` 但无 `externalRef` | unresolved |
| 有 `tradeId` / `holdingId` | 内部交易 |
| `foreignIdentifier` 含 `-BUY-` / `-SELL-` | 内部交易 |
| type 是 `Buy Trade` / `Sell Trade` | 内部交易 |
| 描述含成交形态（`… 300 @ USD 140.99`） | 内部交易 |
| 同账户同日 `holdingDelta ≠ 0` | 内部交易 |
| 描述含 wire / ACH / external transfer | 外部资金 |
| Sharesight 参照模式下的原生 `FEE`、`INTEREST_PAYMENT`、`INTEREST_CHARGED`（券商利息收支） | 内部收支（计入收益，不是本金） |
| 裸 `DEPOSIT` / `WITHDRAWAL`，无任何证据 | unresolved |

- 普通现金"外部资金"进入 `flowsAuto` 后仍然只是**候选**，需管理人在设置里确认。候选未确认时，原始 AUM 可显示，但收益、Carry、应付费用及相同资金路径比较不能沿用未扣除这笔本金的计算回执；本轮回执应保持待更新。
- 唯一自动生效的例外是证据完整的**跨管理边界实物转仓**：组合外来源 trade 与组合内
  目标 trade 必须在证券、数量和市场日期上逐项相等，并同时提供两端 trade id、目标 holding id、
  非零持仓变化。它按目标账户的 `transaction_date` 和当日市场价值计入，
  不要求管理员手机或私密 Gist 再勾选。香港通知日只写入备注，不替代纽约市场日。
- unresolved 进入 `flowsUnresolved`，把当天标为暂估，**不阻断**。
- 证据后补时，同一条记录从 unresolved **提升**为候选，`id` 保持不变。

### 稳定 id 与幂等

普通现金记录继续使用
`id = sha256(date | acct | amount(2dp) | foreignIdentifier | desc)[0:16]`。

调用方显式提供的非空 `id` 原样保留（生成算法不变）。在已保存或参与状态迁移的
`flowsAuto` / `flowsUnresolved` 流水（含同一批次中已加入它们的记录）范围内，一个 `id` 只能代表
一笔经济事件：其 `date`、`acct` 与按分计的 `amount` 必须完全一致。被分类为内部交易而不保存的
记录不在此范围内，本契约不保证全部输入记录的 id 唯一。相同经济值的重放是幂等的，描述、原因或生效状态的
合法修订（unresolved → 候选、未生效 → 生效）不算冲突；日期、账户或金额任一不同即在
任何 auto/unresolved 变更之前以固定错误码 `FLOW_ID_ECONOMIC_CONFLICT` 阻断并保持文件字节
不变，错误中不回显 id、日期、账户或金额。实物转仓仍走下文更严格的不可变业务身份检查。

实物转仓不采信 Routine 传入的自由文本 `id`、`desc` 或 `externalRef`，而使用 Sharesight
不可变对象编号组成业务身份：

`businessKey = sharesight:<sourceTradeId>-><tradeId>;holding:<holdingId>`

`id = sha256("external_asset_transfer " + businessKey)[0:16]`。

同一 `businessKey` 重跑、改写备注或外部说明仍只保留一条；完整且不同的业务身份即使同日、
同账户、同金额也保留为两笔。若历史有效记录只有相同日/账户/金额而没有这些不可变编号，
脚本会阻断并保持文件字节不变，要求先人工核实并修复旧记录，不会静默合并或继续追加。
数据点、flow、status 全部无变化时脚本打印 `no-op <date>` 并以 0 退出，
**不改动文件字节**（IV 与 `updatedAt` 不变）。

### 2026-08-20 BRK/B 事故修复

`scripts/repair-brkb-20260820.mjs` 是事件专用、默认只读的历史修复工具。它只接受加密 v3
数据，并且必须精确看到四条同日、同账户、同金额、已生效但缺少 `businessKey` 的旧记录，
同时不能存在 canonical 或 unresolved 副本。只有显式 `--apply` 才把四条旧记录替换为一条
带完整 Sharesight source trade、target trade 与 holding 身份的记录；数量、身份、密钥或结构
任一不符都会拒绝写入并保持原文件字节不变。成功后再次执行为 byte-for-byte `no-op`。

## 5. status 块

```jsonc
"status": {
  "asOf": "2026-08-19",
  "calibrated": false,       // 周末同估值日重写过
  "provisional": true,       // 当天是暂估
  "splitDelta": 0,
  "unresolvedCount": 0,
  "notes": ["schwab: valued on 2026-08-18, 1 day(s) behind 2026-08-19"]
}
```

UI 读这个块决定是否给数字加"暂估"标签。`prov: 1` 也写在当天的数据点上，
校准重写后自动消失。

## 6. 安全约定（未改动）

- 密钥只从 `FEE_DATA_KEY` 环境变量读取；`--key` 参数一律拒绝。
- 只接受白名单参数与 `--calibrated` 一个标志，未知参数直接报错。
- 原子写回（临时文件 + fsync + rename）。
- stdout / stderr 只输出状态与计数，**不打印任何金额或密钥**。

## 6.1 每日运行回执与无人运行检测

`fee-data-health.json` 是不含金额的公开运行回执，只证明受控 producer 是否真正运行；
它不是 `data.json`、费用回执或行情数据的替代来源。

- 每次 Codex 每日生产任务都必须在同一个 `codex/fee-daily-*` 候选提交中写入运行回执。数据变化时同时提交
  `data.json` 与运行回执；经完整校验的 byte-for-byte no-op 只提交运行回执。
- 候选目标日最多允许落后香港当日 4 个日历日，仅用于逐日补齐短期断档；超过窗口必须先人工
  核查，不能继续放宽或跳日。两条验证／推广工作流必须保持相同边界。
- 成功回执只允许 `updated` 或 `no-op`，并绑定最终加密 `data.json` 原始字节的 SHA-256。
  `updated` 必须有数据文件变更；`no-op` 必须没有数据文件变更。禁止空提交。
- 成功回执必须由 `scripts/fee-data-health.mjs` 在分类预检、writer、同一私密来源的
  `feeCalculationReceipt` 完整验证通过后产生。它不得重新读取 Sharesight 或另算费用，
  以免形成第二个真相源。
- 失败只能使用白名单错误码，不得透传 URL、令牌、Gist id、持仓、金额、原始响应或自由文本。
  `failed` 候选必须验证失败且绝不推广。
- 回执中的账户与 benchmark `sourceDate` 必须是本轮实际使用日期，不得伪装成目标日；
  benchmark 落后时继续按 §1 的暂估与补跑规则处理。
- 独立 GitHub 定时看门狗在 Codex 生产窗口后检查 main 上当日运行回执；没有候选、没有当日
  回执或回执校验失败都必须标红。这样可区分“已运行但数据无变化”与“根本没有运行”。
- 周五收盘等公共行情首次尚未到齐时，`benchmark-cache` 在随后时段自动重试；每次都要求
  SPY/QQQ 共同通过身份、收盘和股息校验，取得后再由同日 replacement 补齐模拟期末余额。
  定时槽位由 GitHub 延后甚至丢弃（2026-09-14 至 09-18 每天只实际运行两次），Yahoo 也
  可能在 01:30 UTC 尚未提供前一收盘；因此 producer 开跑时若缓存最新行早于目标日，
  应先按 `docs/codex-fee-daily.md` 用 `workflow_dispatch` 触发一次
  `benchmark-cache` 并等待完成、重新读取缓存分支，仍落后才按 §1 留空 benchmark。
- `benchmark-cache` 的常规历史序列仍由 Yahoo daily chart 提供，并用 raw close、现金股息和
  adjusted-close 因子互相验证。若 Yahoo daily chart 或 completed-session meta 尚未前进，程序可
  使用 Nasdaq 官方 quote 与 historical 两个 completed-close 端点的相同交易日期和相同收盘价；
  Yahoo meta 已覆盖该日时再作为第三项交叉验证，仍落后时不阻断已由双端点确认的收盘价。SPY
  还必须处于 State Street 官方年度除息日历覆盖范围内，QQQ 必须成功读取 Nasdaq
  的现金分红记录。任一日期、价格、ETF 身份、交易所、市场关闭状态或股息证据不一致即保留旧
  缓存，不采用备用值。SPY 官方日历覆盖到期或落在已列除息日但缺少金额时同样停止，不能把
  “未发现事件”当成零股息。SPY 与 QQQ 最新有效日期必须完全一致，缓存才允许写入。
- 自动缓存重试延长到香港时间 17:35；cloud producer 在 15:50 和 17:50 增加幂等补跑，使较晚
  到达的已验证行情可在同日生成 replacement，不依赖 Mac 开机。
- 同日 replacement 使用 `scripts/backfill-benchmark.mjs` 时，每个新输入点（包括切换日前的
  历史点）都必须同时提供 `bd`；旧账本的无证据迁移行只允许继续读取。`bd == d` 时脚本自动
  写入 `bstate: "session"`；`bd < d` 时 series
  必须逐日提供 `bstate: "closed"`，否则停止且不写。脚本只补公开 benchmark bundle，并在
  写入前复核整条时间线，不能把已取得的较新行情只挂在后续点而漏掉对应交易日。
- 旧账本中工作日当时没等到自己的收盘价而沿用上一交易日 bundle 时，补跑用 `--resolve-carry`
  把那份 carry 换成同日证据。默认仍然拒绝一切覆盖；只有同时满足「该点 `bd` 早于自己的
  日期」「价格与那个 `bd` 自证收盘（`bd == d`）的点逐字节相同」「新 `bd` 正好等于该点自己
  的日期」「该点没有已落地的股息」时才放行，且写入前整条时间线仍须通过，与其它点已发布的
  同 `bd` 价格必须一致；替换后的点写入 `bstate: "session"`。独立读数、仍旧落后的新 `bd`
  一律不得替换，先取证再决定。

## 7. 单一费用计算回执（calculation receipt）

管理费、Carry 和毛收益只允许由 `scripts/fee-receipt-core.mjs` 的确定性引擎计算一次。
手机页面、Claude Scheduled task 和任何只读简报都必须消费同一份
`feeCalculationReceipt`；不得各自重新套公式。

### 7.1 权威公式

- 每日管理费基数 = 当日两账户收盘总值 − 当日 EOD 外部出入金。
- 当月管理费 = `Σ(每日管理费基数) × 年费率 ÷ 365`。
  唯一舍入规则：当月基数合计先四舍五入为分，乘以整数 ppm 年费率（最多四位小数的百分比），
  ÷ 365 后只在月度总额处舍入一次到分；不是逐日先舍入再求和。`scripts/fee-engine.mjs`
  导出该函数，回执直接导入同一函数并继续严格比对引擎结果，不设容差。
- `feeBasisDayCount` 必须与该期间 `calendarDayCount` 完全相等；有一天缺失、重复，
  或任一天基数为负，均不得生成回执。
- Modified Dietz 只用于出资方收益率，**绝不是管理费分母**。
- Carry 使用同一引擎维护的累计毛 P&L 与 High-water mark；任何实物转仓必须先经过
  §4 的业务身份去重，恰好计入一次。

### 7.2 私密经济输入

`daily.mjs` 只从环境变量 `FEE_ECON_FILE` 指向的文件读取经济输入。该文件必须：

- 使用绝对路径，并位于 Git 仓库之外；
- 是手机私密 Gist `fee-console-db.json` 的原始 AES-256-GCM encrypted v4 envelope；
- 唯一旧版例外：原源为 v3 且通过 `docs/fee-econ-v3-copy.md` 的显式
  `fee-console.legacy-empty-expense.v1` 策略时，可使用保留全部原始字节的独立加密
  v4 计算副本。原 Gist 不升级、不回写，不使用页面宽松 `migrate()`。
- 在一次运行中连续读取两次且字节不变；
- 使用现有 `FEE_DATA_KEY` 在内存解密，绝不把明文、Gist id 或密钥写入仓库或日志。

Routine 必须先在远端连续读取同一个 Gist revision/ETag，并确认两次 encrypted content
逐字节相同，再把它交给脚本。本地文件的连续双读只防止使用过程中被替换，不能单独证明
远端 Gist 稳定。

旧版例外每次运行还须以 `FEE_ECON_V3_FILE` 提供本次远端已验证的原密文快照。
writer/reporter 会认证 provenance 内原封套、比对原 payload 准确字节、重跑严格策略
和完整投影/ID分区，并连续双读该原密文文件，输出前再次复核。缺源或不符拒绝输出。
来源身份、历史完整性与发布前远端 revision/ETag 回验仍须单独完成；人工附件不可长期
代替每次重读原源。空白 exp 不计入付款，也不等于现实中费用为零或从未付款。

原生 v4 维持回执 v1；窄兼容副本必须使用回执 v2，额外严格绑定 `legacySource`
的策略 ID、原 envelope/payload 各自准确字节 SHA-256，禁止 canonical 再序列化替代。
原字节与原记录仅在加密副本中，绑定仅在加密回执中，不进普通显示、日志或通知。
手机必须在迁移/赋值之前核验原 v3；无原源、源已变、策略不符时隐藏旧费用。

回执只保存输入 commitment（SHA-256 hash）和派生结果，不复制账户 opening、确认 flow、
备注、付款 id、姓名或原始 FX 表。付款日期、金额、币种及实际采用的 USD FX 会进入私密
输入 commitment，因为它们会改变 paid / due；早于费用起算日或晚于 `asOf` 的付款不属于
本期 statement，也不会抵扣应付费用；对外只输出合计 paid / due。Hash 不是独立
数字签名；可信边界仍是现有 AES-GCM envelope、受控 writer 与发布流程。完整 hash 不得进入
通知、普通简报、Pages metadata 或 release tag，只可显示缩短的 receipt id。

### 7.3 写入与失效规则

- 回执是 encrypted v3 payload 的可选顶层字段；外层格式仍为 v3，旧页面可继续读取。
- `daily.mjs` 先完成来源校验、flow reconciliation 和候选 daily point，再基于候选 payload
  生成回执，最后才原子写回。
- 每日数据未变、但费率、opening 或确认 flow 改变时，回执变化必须打破 `no-op` 并更新。
- 未提供私密经济输入时，只有原生 v1 且仍与 public input hash 匹配的旧回执可以保留；
  legacy v2 无本次来源必须移除，即使 AUM 未变。一旦 public input 不匹配，
  必须删除 stale receipt，不能显示旧数字。
- `flowsUnresolved` 非空时，已验证的原始 AUM 点仍可写入，但 stale receipt 必须删除且本次
  不生成新回执；费用、Carry、已付／应付和费用后收益一律不可显示。
- 已有 public ledger 的 `daily`、`flowsAuto`、`flowsUnresolved`，以及 private ledger 的
  `months`、`month.flows`、`fees` 如存在但不是数组，必须原样保留文件并拒绝运行；不得把坏
  shape 或数组内的空／非对象记录静默删除。已有 `status` 必须完整包含合法的 `asOf`、`provisional`、
  `calibrated`、`splitDelta`、`unresolvedCount` 和字符串 `notes` 数组；不得以新状态静默覆盖
  不完整或类型错误的旧状态。
- 同一 public/private 输入必须保持 byte-for-byte `no-op`。

### 7.4 只读消费规则

`scripts/fee-receipt-report.mjs` 是 Scheduled task 的只读出口。它只解密并验证回执，
绝不重新计算。它必须读取同一份仍然有效的 private snapshot，完成 public + private 双重
校验；在 `GITHUB_ACTIONS=true` 时，JSON／Markdown 报告仍于读取任何文件或 secret 前直接
拒绝。云端 producer 只能调用精确的 `--format=validate`，成功时仅输出固定状态和公开数据日，
不得输出费用、收益或任何金额。回执缺失、hash
不匹配、版本未知或数据不完整时以非零状态退出，且不输出任何费用数字。此时任务可报告
原始 AUM/来源状态，但管理费、Carry、已付／应付及费用后收益必须显示“计算回执待更新”，
不得用 endpoint average、旧截图、memory 或人工 override 补数。

v1 回执覆盖费用、Carry、已付／应付以及组合自身的毛／净收益率；SPY、QQQ 等 benchmark
仍来自公开 daily ledger，暂不属于回执的单一计算源，不得把 v1 描述成覆盖页面全部数字。

v2 保留相同数学引擎与覆盖范围，仅增加旧版来源验证；未知版本或额外字段必须拒绝。
脚本和 index-only 两侧均完成审批部署后才允许真实 v2 验收，旧 consumer 拒绝 v2 与
新 consumer 严格取源匹配均须有实际合成执行测试。原 v3 的编辑保存禁令不变。

### 独立黄金报告分类

2026-10-03 用户批准 GLD 独立黄金展示。证券汇总 `stock` 保持原输入宇宙，
分类核对式为 `growth + value + (gold ?? 0) = stock`，仍沿用 $1 对账容差；
`gold` 不再计入成长或价值桶。黄金金额非负且有限，不能独立于完整 growth/value
输入提交；登记激活后仍只接受持仓级受审输入，不允许手填总数绕过身份闸门。
旧点缺少 gold 等于零，新点无黄金仍省略此字段；周末承接与同日无分类修正保留已审 gold。
页面黄金按独立类别展示，四桶为现金及其它、成长股、价值股、黄金。总资产、原费用基数、
费率、Carry、投资人份额与 SPY/QQQ 基准均不改变，分类不进入费用回执经济投影。
