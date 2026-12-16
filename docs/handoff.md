# Handoff

最后更新：2026-12-16。当日四批已实施、评审、归档并提交：主榜分差票权（ADR-0032）→ λ 离散度计价（ADR-0033，当日即被 0035 取代）→ Arena 同名去重（ADR-0034）→ 性价比卡改分价档冠军（ADR-0035）。本档重写为「当前行为 + 改前必读 + 待办 + 决策索引」，历史叙事收敛到 `docs/adr/` 与 `openspec/archive/`（每轮一行见文末索引）。

## 当前行为（2026-12-16 终态）

- **主榜**：六榜各一票，票权按同榜分差折算——分差先除以该榜离散度（入围模型有效分的四分位距 ÷ 1.349，为 0 回退样本标准差，随 `analyze` 输出 `voteScales`）消量纲，再经固定曲线折成票权（2 个离散度给半票）；一场对局的结果是胜份 `0.5 + 平均票权 ÷ 2` 直接进 Bradley-Terry（Gamma(2,1) 先验，Elo 尺度中位 1000，400 分差 ≈ 91% 胜份）。战绩胜平负与 Copeland 诊断按净票权方向裁决（恰为 0 才平）。两榜准入、≥2 共同有效榜、10 有效对手、连通性门槛、辅助同分排序、显示与评分分离全部不变（ADR-0032；取代 ADR-0010/0013/0015 的相应条款）。
- **性价比首选卡**：分价档冠军——档界 `VALUE_TIER_BOUNDS = [10, 100, 300]`（池中位价的 0.1× / 1× / 3×，模块级配置，档名自动派生），冠军区四行置顶各列档内综合分最高（精确并列名称升序兜底），空档如实披露；下方完整榜单按综合分降序续排（说明声明不做成本折算）。**无认证、无加冕、无调整分**——ADR-0019 单答案决策层（调整分/λ/认证/首选徽章）经实证结构性失效整体移除（ADR-0035，取代 0019/0032 决策 7/0033）。快筛 chips（仅开源/仅国产）作用于冠军区与列表，名次保持全榜口径。
- **编程优先视图**（ADR-0022 经修订）：LiveBench「编程 / 长程代理 / 数据分析」三轴均分百分位降序，缺编程分沉底「—」不消失；回退排序综合分降序 + 名称兜底；编程视图不做成本折算。
- **成本**：综合相对成本指数 = AA / Vals / LiveBench / ModelDial 四源「除以本源中位再几何平均」（100 = 池中位，ADR-0003/0029）；每次任务成本与预算筛选只用 AA / Vals / LiveBench 原始美元。
- **Arena 摄取**：同名多行取票数最多者（票数=数据自带置信度信号，不按分取），行级有效性校验先于去重，发布日期不一致仍整体拒绝，去重显式留痕（ADR-0034）。
- **验证基线**：197 单测、覆盖率门禁 行 92 / 分支 85 / 函数 90（当前 98.66/91.10/96.88）、三套夹具 E2E、lint / lint:css / format 三检。

## 改 `server/adapters.mjs` 的 AA 链路前必读

- **当前链路（ADR-0027）**：抓页面 → `aaFlightText` 拼 `self.__next_f.push` 分片 → `aaInlineModels` 切 `initialModels` 数组 → `parseAA`。单请求，无解密。
- **Flight 分片是 JS 字符串字面量**：`JSON.parse` 恰好能还原其转义，不要自己写正则反转义。
- **括号配对必须感知字符串字面量**：模型/厂商名里有 `[]{}"\`，盲数括号会切错；`aaInlineModels` 的 `inStr`/`esc` 状态机为此而设。
- **`initialModels` 只含当前榜配置（约 290 条）**：历史与估算标记源站不再提供，行级 `estimated` 恒 false——不是 bug，别「找回」全量 766 条的死通道。
- **结构变化的报错阶梯**：找不到 Flight 分片 → 找不到 `initialModels` → 数组不完整 → JSON 不合法，全部保留缓存不静默。
- **跌幅闸门豁免 AA**（相对跌幅比对会拒绝「全量基线→内联基线」契约迁移）；AA 完整性由 `AA_MIN_ROWS`（200）把守。
- **开放权重闸门的分母是可评估对象行数**而非 `models.length`，否则载荷混进 `null` 会误判并指错方向。
- **抓取统一走 `requestSource`**；`lbMetadata.scalar` 用预编译正则表 `LB_SCALAR_RE`，未登记键返回 null——不要改成 `match(undefined)`（会命中整个 body）。
- **`parseAA` 行过滤必须防非对象条目**，与上方闸门标准一致。
- 官方免费 API 的 1 位小数是服务端行为、无 `isOpenWeights`（Pro 档升级路径见待办）。

## 改 `src/Chart.jsx` 前必读

- **驱动事件用 `mousemove` 不是 `mouseover`**（zrender `_hovered` 离开不重置）；单次 mousemove 派发顺序 `mouseout` → `mousemove` → `mouseover`，撤下用 60ms 延迟定时器——`paintZone` 必须 `clearTimeout(retract)` 后再绘制，回归测试覆盖「A→B 静止后区域仍在」。
- **markArea 按系列 `id` 合并**：`notMerge` 整表重建会抹掉区域，`paintedZone.current` 每次重算置 null；区域用轴坐标，平移缩放自动跟随。
- 滚轮分工 / log10 编码 / Tailwind 铁律 / exhaustive-deps 豁免见 `AGENTS.md`。

## 待办与已知取舍

- **待 owner 指令：池中位美元锚一行文案**（方案已定未实施）：档界保持指数空间，卡片加一行换算锚——常数 = 四源成本中位几何平均（今日 ≈$2.67，即指数 100 ≈ $2.7），四档折算 <$0.27 / <$2.7 / <$8 / ≥$8，明示近似。绝对美元分档已评估否决（四源任务定义不同、原始美元跨源不可比，综合美元随覆盖源集漂移）；「X 元以下最强」由主榜预算筛选（单源美元）承担。
- **跌幅闸门无人工 override**：AA 合法永久缩水时只能人工介入——刻意 fail-safe（诚实性优先），加 override 属新功能，未做。
- **AA 的 `sourceDate` 仍为 `null`**：免费 API 无对应字段；Pro 档升级路径需另立 ADR。
- **chip 计数口径**：取当前视图完整行池，不被搜索/开放状态裁剪（与厂商下拉一致，既定取舍）。
- **斩杀区在口径切换后不自动重绘**：需移动鼠标才重现（tooltip 同），行为一致。
- **家族身份触发重审（ADR-0025）**：跨源同名异写不合并；源站出现官方统一 id 或仅差「+」的双边有效分时再修，并处理分享旧 id 兼容。

## 运行与验证（AGENTS.md 之外的坑）

- 浏览器实测必须 `chromium.launch({ channel: "chrome", headless: true })`（playwright headless shell 未安装）；E2E 默认打 4317，`FRONTIER_URL` 可覆盖。
- `node:test` 的 `mock.restore` 在本机 Node 不存在，测试显式保存/还原 `globalThis.fetch`。
- CI（`.github/workflows/ci.yml`）：单 job `npm ci` → 三检 → coverage → build → `npm run refresh`（数据退出版本控制后显式落数据再跑 E2E，任一站失败即红）→ 起服务轮询就绪 → 三套 E2E → 败时传截图。runner 钉 `ubuntu-26.04`、第三方 action 钉完整 SHA（升级时 SHA 与版本注释一起改）、actionlint 标签在 `.github/actionlint.yaml`；YAML 行宽 80（CJK 按字符计）。

## 文件地图

- `src/analysis.mjs` 主榜计票（`voteScale`/`voteWeight`/`majorityMatch`/`fitBradleyTerry`）、分价档（`VALUE_TIER_BOUNDS`/`valueTiers`/`valueRanking`）、编程分（`codingIndices`）、CSV；`src/Chart.jsx` 前沿散点/斩杀区；`src/main.jsx` 探索页与 FAQ；`src/Portal.jsx` 门户六页（性价比卡在 `Overview`）；`src/portal.mjs` 行池/预算/导出；`src/share.mjs` 分享编解码。
- `server/adapters.mjs` 六站摄取（AA 内联载荷、Arena 同名去重）；`server/store.mjs` 抓取编排与落库闸门；`server/index.mjs` 单服务前后一体 + 定时抓取；`data/snapshot.json` 聚合产物（退出版本控制，ADR-0007）。
- 规格在 `openspec/specs/<能力>/spec.md`；ADR 在 `docs/adr/`；进行中变更在 `openspec/changes/`（当前为空）。

## 决策与轮次索引（详情见对应 ADR 与归档提案）

- **2026-12-16 四批**：主榜分差票权与胜份（ADR-0032，归档 `2026-12-16-margin-vote-share-bt`）；λ 离散度计价（ADR-0033，实施当日被 0035 取代，市场斜率实测数据仍有效，归档 `2026-12-16-spread-denominated-value-lambda`）；Arena 同名多行取票数最多者（ADR-0034）；性价比卡改分价档冠军、移除单答案决策层（ADR-0035，归档 `2026-12-16-tier-champions-value-card`）。当晚全量评审：修正调研文档 Sol 冠军数字误标（GPT-6.2 Sol 的 1076.8@0.53× 曾被标到冠军 GPT-6.1 Sol 名下，实冠军 1082.8@0.73× 无漂移）、E2E 净票权正则零值加固。
- 2026-11-26：SuperCLUE 第六评分源 + ModelDial 进成本（ADR-0028/0029）。
- 2026-11-25：死质量开关退役；多选 chip 搜索统一；AA 内联载荷适配与切割器加固（ADR-0027）；ModelDial 第五源与 AA 行级 estimated 退役（ADR-0026）。
- 2026-11-24：Arena 覆盖核查、LiveBench 配置标签与搜索修复。
- 2026-11-17：图表厂商多选、点身厂商色、重叠浮层点名、配色二轮。
- 2026-11-15：Arena 源代理自动探测（`scripts/with-proxy.mjs`）。
- 2026-11-14：移除 source-health 每日定时巡检（ADR-0014 修订）。
- 2026-11-11：编程优先视图（ADR-0022 + 轴选型修订 browser→data_analysis）、快筛仅开源/仅国产与帕累托国产（ADR-0024）、准入对齐天梯 + 缺榜罚分（ADR-0023，罚分后经 0026 移除）、性价比完整榜单（ADR-0020）、成本调整决策层初版（ADR-0019，已随 0035 退役）。
- 2026-10-30：前沿图修饰键滚轮缩放（门控在 `src/chartNav.mjs`）。
- 2026-10-20：PK 主积分改 Bradley-Terry（ADR-0015）、最低有效对手门槛（ADR-0016）、CI 解耦与抓取重试加固。
- 2026-10-19：多数对决（ADR-0010/0011/0012）、Arena 第四评分来源（ADR-0013）。
- 2026-10-16：建仓治理（宪法/质量门禁/CI）与 Tailwind v4 迁移（ADR-0005）。
