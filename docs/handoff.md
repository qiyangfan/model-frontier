# Handoff

最后更新：2026-12-18。本文记录当前行为、改动前必须知道的约束、已完成决策和验收结果。历史细节以 `docs/adr/` 与 `openspec/archive/` 为准。当前没有进行中的 OpenSpec change；OpenCode Go 额度帕累托已归档到 `openspec/archive/2026-12-18-opencode-go-pareto/change/`。预算上限推荐与帕累托并列处理归档于 `2026-12-17-budget-capped-value-recommendations`；分价档冠军卡初始设计归档于 `2026-12-16-tier-champions-value-card`。

## 当前行为

- **主榜**：六个来源各一票；同榜分差先除以离散度（有效分四分位距 ÷ 1.349，零值回退样本标准差），再按固定曲线折算票权。胜份直接用于 Bradley–Terry；Elo 中位数 1000，400 分差约对应 91% 胜份。准入、共同榜、对手数、连通性和同分排序规则见 ADR-0032。
- **模型家族与代表配置**：`familyKey` 对名称做 NFC 规范化与小写转换，归并键保留 Unicode 字母、组合符号和数字；继续去除空格与标点，保留日期、Preview、Vision 等版本区别。名称中的明确 effort 后缀用于跨来源家族归并。`Z.ai` 与 `Z AI` 统一显示为 `Z AI`。同一来源、同一家族先按实测和在用配置优先；同级候选可比较时，只有所有参与候选都明确标出 effort 且推理模式相同时才选最高 effort；否则沿用最高分。没有有效分数时比较全部候选。分数与成本始终来自同一配置，不跨配置借成本。详见 ADR-0036、ADR-0037。
- **性价比卡**：成本指数按各来源中位数归一化后取几何平均，100 表示当前模型池中位数。`VALUE_TIER_BOUNDS = [20, 100, 300]`，推荐上限依次为 ≤0.2×、≤1×、≤3× 和不限预算；每档在成本不超过上限的候选中选综合分最高者，同分先选成本较低者，再按名称升序。候选随预算累计增加，同一模型可以连续获选；推荐位于当前候选集合的帕累托前沿上。仅开源/仅国产快筛会在筛后候选中重选推荐，完整榜单名次仍按全榜口径。美元换算锚 `costDollarAnchor(analysis.costProfile)` 取当前可用来源中位数的几何平均，少于两个有效来源时隐藏；仅供理解，不参与预算判断或排序。详见 ADR-0035。
- **前沿图**：可见前沿成员从完整 `analysis.rows` 按视图和点类图例显隐状态重算；画线时再与预算过滤后的 `chartRows` 求交。预算只隐藏点，不改变前沿成员。分析行上的完整前沿标记与导出不变；tooltip 的支配关系按完整模型集，斩杀区只统计当前图中可见的被支配模型。滚轮分工、log10 成本坐标和样式层约束见仓库根目录 `AGENTS.md`。
- **成本**：综合成本指数使用 AA、Vals、LiveBench、ModelDial 可用来源；任务成本和预算筛选使用 AA、Vals、LiveBench 原始美元。失效来源排除后，成本锚随当前有效来源变化。
- **OpenCode Go 额度帕累托**：独立页签从公开接口 `https://opencode.ai/inference/go/v1/models` 定期读取 chat 型号和 Go 月 API 标价额度。Go 月费固定为 $10。横轴为 `现有综合成本倍数 × ($10 ÷ 单模型月 API 标价额度)`，其中综合成本倍数是 `combinedCost.value ÷ 100`；纵轴沿用六榜 Bradley–Terry 主积分。横轴结果是相对成本“倍数”，不是美元金额或真实单任务账单；例如 `0.16 × ($10 ÷ $100) = 0.016` 倍，不代表 `$100` 额度变成 `$625`。目录只在 `familyKey` 唯一匹配时关联到已有评分模型，不进入评分聚合或历史；缺少正额度、匹配、综合成本或质量分的目录行仍显示原因但不进图。目录刷新失败保留旧缓存并标 stale。此页不改变普通综合成本、预算筛选或分享参数。CSV 保留 API 型号 ID、$10 月费、原始额度、综合成本倍数、计算结果、未入图原因和目录时间。决策见 ADR-0038。
- **开放权重判定**：只依据 AA `isOpenWeights`、LiveBench `openweight` 和 Arena 许可证字段；不根据厂商或模型名称猜测。来源冲突时标记「来源有分歧」，未披露时标记「未确认」。开放权重不等同 OSI 认可的开源，也不自动代表允许商用。
- **其他视图**：编程优先按 LiveBench 编程、长程代理、数据分析三轴均分百分位排序；缺分沉底显示「—」。Arena 同名多行取票数最多者，行级校验在去重之前。分别见 ADR-0022、ADR-0034。

## 改动前必读

### AA 抓取链路（`server/adapters.mjs`）

- 当前流程是抓页面、拼接 `self.__next_f.push` 分片、截取 `initialModels` 数组、再解析；保持单请求。
- Flight 分片是 JavaScript 字符串字面量，括号扫描必须识别字符串和转义。保留分层报错与旧缓存，不要静默接受不完整数据。
- `initialModels` 只含当前榜配置，历史与估算标记不再由源站提供。AA 豁免相对跌幅闸门，由 `AA_MIN_ROWS = 200` 把守。
- 所有抓取统一走 `requestSource`；`parseAA` 过滤前先验证条目是对象。

### OpenCode Go 目录

- 新目录源是 `catalogOnly`：不要把目录记录传入 `aggregate()`、历史归档或评分身份索引；新增目录源本身不能增加主榜模型。
- 解析器只接受结构完整的 chat 项；`monthly_usage: null` 和 `monthly_usage.go: null` 是明确的无额度值，字段缺失或额度无效则让刷新失败，避免不完整响应覆盖缓存。
- 挂接只用现有 `familyKey` 精确匹配，匹配不唯一时保持未匹配，不添加自动别名或模糊规则。
- 新成本依赖现有综合成本基准；普通 `COST_SOURCES`、预算选择器和分享白名单不包含 OpenCode Go。改这些边界前先读 ADR-0038。

### 前沿图（`src/Chart.jsx`）

- 区域交互依赖 `mousemove` 和 60ms 延迟撤下；重绘前要清除旧定时器。
- `visibleFrontiers` 输入完整分析行，预算过滤后的行只用于画点和与前沿集合求交。不要拿预算后的行重算前沿成员。
- markArea 按系列 `id` 合并；图表整表重建时要重置已绘区域状态。滚轮和 log10 坐标细节见 `AGENTS.md`。

### 样式与测试

- Tailwind 工具类不能覆盖 antd 内部样式；覆盖 `.ant-*` 写入 `src/style.css`。Tailwind 导入保持字符串格式；响应式断点用项目自定义变体。
- 三套 E2E 使用 `tests/fixtures/snapshot.json`，断言不得固定模型、厂商或源站会变化的数量；用页面当前状态取锚点。
- `npm run test:e2e:fixture` 会自行启动 4318 服务；需要真实数据时才使用 4317，并先检查端口与 `/api/status`。

## 待办与已知取舍

- AA 合法缩减时没有人工 override；当前选择失败即保留旧缓存，避免未经确认地接收大幅缩水。
- AA 免费接口没有发布日期，`sourceDate` 保持 `null`；Pro 接口升级需另立决策。
- 性价比卡 chip 数量按当前视图完整行池计算，不受搜索和开放状态过滤影响。
- 图表口径切换后，斩杀区和 tooltip 要等下一次鼠标移动才重现。
- 跨来源同名异写不自动合并；出现官方统一 ID 或明确稳定对应关系时再评估，并处理旧分享链接兼容。
- OpenCode Go 的相对成本公式不提供真实美元/任务价格；若未来要给出该价格，需要同一任务定义下的基准美元成本和可复算的任务用量数据。

## 验证

仓库要求每次代码改动后运行：

1. `npm run test:coverage`（最近验收 212 项通过；行覆盖率 98.31%、分支 91.04%、函数 96.62%，门槛分别为 92%、85%、90%）。
2. `npm run build`。
3. `npm run test:e2e:fixture`（主、Portal、Evidence 三套均通过，`pageErrors: []`）。
4. `npm run lint`、`npm run lint:css`、`npm run format:check`。

最近构建会报告 charts 分包约 601 kB、antd 分包约 954 kB，超过 500 kB 提示线但构建成功。全仓 `format:check` 曾被 `.playwright-mcp/` 下两个被忽略的临时 YAML 文件挡住；本次改动文件的 Prettier 定向检查通过。运行命令和完整验收步骤见仓库根目录 `AGENTS.md`。

## 文件地图

- `src/analysis.mjs`：融合分析、分价档、成本锚、Go 等效成本和 CSV；`src/Chart.jsx`：前沿散点、Go 成本说明和斩杀区；`src/GoPareto.jsx`：Go 目录表和独立前沿视图；`src/Portal.jsx`：排行榜、比较和性价比卡；`src/main.jsx`：页面装配与说明。
- `server/adapters.mjs`：来源抓取与解析（含 OpenCode Go 目录）；`server/identity.mjs`：模型家族归并；`server/store.mjs`：抓取编排、缓存和完整性闸门；`shared/sources.mjs`：来源信息、Go 月费与等效成本函数。
- `shared/configuration.mjs`、`shared/representatives.mjs`：配置解析和来源内代表项选择；`shared/creators.mjs`：厂商别名。
- 当前规格在 `openspec/specs/`，已归档变更在 `openspec/archive/`，决策在 `docs/adr/`。

## 近期决策索引

- **2026-12-18**：OpenCode Go 额度独立接入；横轴使用“现有综合成本倍数 × $10 / API 标价月额度”，维持相对倍数单位，不解释成美元成本（ADR-0038；归档 `2026-12-18-opencode-go-pareto`）。
- **2026-12-17**：性价比卡预算上限推荐与当前候选集内帕累托并列处理（ADR-0035；归档 `2026-12-17-budget-capped-value-recommendations`）；最高明确 effort 代表配置与共用解析（ADR-0036）；Unicode 模型归并键（ADR-0037）；美元换算锚（ADR-0035 决策 7）。
- **2026-12-16**：主榜分差票权（ADR-0032）；λ 离散度计价（ADR-0033，后由 ADR-0035 取代）；Arena 同名去重（ADR-0034）；分价档冠军卡初始设计（ADR-0035，归档 `2026-12-16-tier-champions-value-card`）。
- 更早决策见 `docs/adr/` 与对应 `openspec/archive/`，不在本 handoff 重复展开。
