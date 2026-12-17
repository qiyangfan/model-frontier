# Handoff

最后更新：2026-12-17。本文记录当前行为、改动前必须知道的约束、真实待办和近期决策。历史细节以 `docs/adr/` 和 `openspec/archive/` 为准。当前没有进行中的 OpenSpec change；预算上限推荐与帕累托并列处理已归档为 `2026-12-17-budget-capped-value-recommendations`。分价档冠军卡的初始设计归档为 `2026-12-16-tier-champions-value-card`。

## 当前行为

- **主榜**：六个来源各一票；同榜分差先除以离散度（有效分四分位距 ÷ 1.349，零值回退样本标准差），再按固定曲线折算票权。胜份直接用于 Bradley–Terry；Elo 中位数 1000，400 分差约对应 91% 胜份。准入、共同榜、对手数、连通性和同分排序规则见 ADR-0032。
- **模型家族与代表配置**：`familyKey` 对名称做 NFC 规范化与小写转换，归并键保留 Unicode 字母、组合符号和数字；继续去除空格与标点，保留日期、Preview、Vision 等版本区别。名称中的明确 effort 后缀用于跨来源家族归并。`Z.ai` 与 `Z AI` 统一显示为 `Z AI`。同一来源、同一家族先按实测和在用配置优先；同级候选可比较时，只有所有参与候选都明确标出 effort 且推理模式相同时才选最高 effort；否则沿用最高分。没有有效分数时比较全部候选。分数与成本始终来自同一配置，不跨配置借成本。详见 ADR-0036、ADR-0037。
- **性价比卡**：成本指数按各来源中位数归一化后取几何平均，100 表示当前模型池中位数。`VALUE_TIER_BOUNDS = [20, 100, 300]`，推荐上限依次为 ≤0.2×、≤1×、≤3× 和不限预算；每档在成本不超过上限的候选中选综合分最高者，同分先选成本较低者，再按名称升序。候选随预算累计增加，同一模型可以连续获选；推荐位于当前候选集合的帕累托前沿上。仅开源/仅国产快筛会在筛后候选中重选推荐，完整榜单名次仍按全榜口径。美元换算锚 `costDollarAnchor(analysis.costProfile)` 取当前可用来源中位数的几何平均，少于两个有效来源时隐藏；仅供理解，不参与预算判断或排序。详见 ADR-0035。
- **前沿图**：可见前沿成员从完整 `analysis.rows` 按视图和点类图例显隐状态重算；画线时再与预算过滤后的 `chartRows` 求交。预算只隐藏点，不改变前沿成员。分析行上的完整前沿标记与导出不变；tooltip 的支配关系按完整模型集，斩杀区只统计当前图中可见的被支配模型。滚轮分工、log10 成本坐标和样式层约束见仓库根目录 `AGENTS.md`。
- **成本**：综合成本指数使用 AA、Vals、LiveBench、ModelDial 可用来源；任务成本和预算筛选使用 AA、Vals、LiveBench 原始美元。失效来源排除后，成本锚随当前有效来源变化。
- **开放权重判定**：只依据 AA `isOpenWeights`、LiveBench `openweight` 和 Arena 许可证字段；不根据厂商或模型名称猜测。来源冲突时标记「来源有分歧」，未披露时标记「未确认」。开放权重不等同 OSI 认可的开源，也不自动代表允许商用。
- **其他视图**：编程优先按 LiveBench 编程、长程代理、数据分析三轴均分百分位排序；缺分沉底显示「—」。Arena 同名多行取票数最多者，行级校验在去重之前。分别见 ADR-0022、ADR-0034。

## 改动前必读

### AA 抓取链路（`server/adapters.mjs`）

- 当前流程是抓页面、拼接 `self.__next_f.push` 分片、截取 `initialModels` 数组、再解析；保持单请求。
- Flight 分片是 JavaScript 字符串字面量，括号扫描必须识别字符串和转义。保留分层报错与旧缓存，不要静默接受不完整数据。
- `initialModels` 只含当前榜配置，历史与估算标记不再由源站提供。AA 豁免相对跌幅闸门，由 `AA_MIN_ROWS = 200` 把守。
- 所有抓取统一走 `requestSource`；`parseAA` 过滤前先验证条目是对象。

### 前沿图（`src/Chart.jsx`）

- 区域交互依赖 `mousemove` 和 60ms 延迟撤下；重绘前要清除旧定时器。
- `visibleFrontiers` 输入完整分析行，预算过滤后的行只用于画点和与前沿集合求交。不要拿预算后的行重算前沿。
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

## 验证

仓库要求每次代码改动后运行：

1. `npm run test:coverage`（最近验收 207 项；行覆盖率 98.70%、分支 91.00%、函数 96.77%，门槛分别为 92%、85%、90%）。
2. `npm run build`。
3. `npm run test:e2e:fixture`。
4. `npm run lint`、`npm run lint:css`、`npm run format:check`。

当前构建会报告 `antd` 分包约 954 kB，超过 500 kB 提示；这不是构建失败。运行命令与验收细节见仓库根目录 `AGENTS.md`。

## 文件地图

- `src/analysis.mjs`：融合分析、分价档、成本锚、CSV；`src/Chart.jsx`：前沿散点和斩杀区；`src/Portal.jsx`：排行榜、比较和性价比卡；`src/main.jsx`：页面装配与说明。
- `server/adapters.mjs`：六个来源抓取；`server/identity.mjs`：模型家族归并；`server/store.mjs`：抓取编排、缓存和完整性闸门。
- `shared/configuration.mjs`、`shared/representatives.mjs`：配置解析和来源内代表项选择；`shared/creators.mjs`：厂商别名。
- 当前规格在 `openspec/specs/`，已完成变更在 `openspec/archive/`，决策在 `docs/adr/`。

## 近期决策索引

- **2026-12-17**：性价比卡预算上限推荐与当前候选集内帕累托并列处理（ADR-0035；归档 `2026-12-17-budget-capped-value-recommendations`）；最高明确 effort 代表配置与共用解析（ADR-0036）；Unicode 模型归并键（ADR-0037）；美元换算锚（ADR-0035 决策 7）。
- **2026-12-16**：主榜分差票权（ADR-0032）；λ 离散度计价（ADR-0033，后由 ADR-0035 取代）；Arena 同名去重（ADR-0034）；分价档冠军卡初始设计（ADR-0035，归档 `2026-12-16-tier-champions-value-card`）。
- 更早决策见 `docs/adr/` 与对应 `openspec/archive/`，不在本 handoff 重复展开。
