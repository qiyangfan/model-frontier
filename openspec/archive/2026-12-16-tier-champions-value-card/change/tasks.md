# 任务：性价比卡改分价档冠军

## 1. 核心层（src/analysis.mjs）

- [x] 1.1 新增档界常量 `VALUE_TIER_BOUNDS = [10, 100, 300]`（成本指数，100=池中位价）与档名（<0.1× / 0.1–1× / 1–3× / ≥3×）；配置数组驱动，不写散落分支
- [x] 1.2 新增 `valueTiers(rows)`：准入不变（有综合分 ≥2 榜语义 + 综合成本）；每档冠军 = 档内综合分最高（精确并列按名称升序兜底），输出各档 { 档名, 冠军|null, 档内数 } 与按综合分降序续排的完整榜单（并列同规则兜底）、excludedCount；无综合分/成本的行不入榜不占名次
- [x] 1.3 删除 `adjustedScores` / `certifyNoBrainer` 及其注释块（ADR-0019 决策层史保留在 ADR 文档，代码注释收敛到 ADR-0035 口径）；`valueRanking` 缺省回退由调整分改为综合分降序 + 名称升序（编程视图排序键不变）
- [x] 1.4 烟测：实时 /api/data 四档冠军 = Ember / Sol / Neon / Astra（档规模 6/24/14/5）；夹具 = MiMo Pro / Sol / Argon / Opus（实施烟测即输出 Sol 1082.8@0.73×；调研初稿曾误把档亚军 GPT-6.2 Sol 的 1076.8@0.53× 标到冠军名下，评审经两份快照比对纠正——冠军自始为 GPT-6.1 Sol，无漂移；4317 重启复核见 5.3）

## 2. 展示层（src/Portal.jsx）

- [x] 2.1 verdict 改调 `valueTiers`；删除 crowned / sweepRuns / cert 相关派生与「首选」徽章、认证/未认证文案、分档区间表、调整分显示列
- [x] 2.2 冠军区：四行置顶（档名 + 模型 + 综合分 + 成本倍数 + N/6 覆盖标注），空档行「该档暂无具备综合分与综合成本的候选」；下方完整列表按综合分降序续排，说明声明「列表按综合分排列，不做成本折算，成本倍数并排自行对照」
- [x] 2.3 快筛 chips 作用于冠军区与列表（冠军被筛走时该档显示空档文案）；唯一候选/无法评估/空态文案改分价档口径（空态「未产生分价档结论」）
- [x] 2.4 编程视图文案删「市场斜率校准/不产出调整分」表述，改为「编程视图不做成本折算」；卡片 intro 改分价档语义（每档一个最强，档界=池中位价的 0.1×/1×/3×）
- [x] 2.5 标题「性价比首选」与锚点 `value-pick-card`、`value-filter-chip` 等类名原样保留（E2E 零改动）

## 3. 测试（tests/）

- [x] 3.1 `tests/analysis.test.mjs`：adjustedScores/certifyNoBrainer 用例块替换为 valueTiers 用例——档界分组、档冠军与并列兜底、空档、续排确定性、缺综合分/成本不入榜、快筛字段透传（openWeights/covered）；valueRanking 用例改新回退键
- [x] 3.2 核对 portal.test.mjs / portal-e2e.mjs 无钉死断言需改（预期零改动；若有残留 λ 文案断言一并清理）

## 4. 文档与规格

- [x] 4.1 ADR-0019 / ADR-0032 / ADR-0033 状态或关联行补「已被 ADR-0035 取代/修订」注记
- [x] 4.2 本变更 delta 合入 `openspec/specs/ranking/spec.md`（逐字校验），变更目录归档 `openspec/archive/<当日>-tier-champions-value-card/`
- [x] 4.3 `docs/handoff.md` 顶部新增本轮小节（结构失效证据、档界敏感性、实现要点、检验数字、未 commit）

## 5. 验证

- [x] 5.1 `npm run test:coverage`（含门禁）、`npm run build`、`npm run test:e2e:fixture` 三套全绿
- [x] 5.2 `npm run lint` / `lint:css` / `format:check` 全绿
- [x] 5.3 重启 4317 实核：四档冠军与调研预期一致、空档与续排文案如实、主榜与编程视图不变、快筛行为正常
