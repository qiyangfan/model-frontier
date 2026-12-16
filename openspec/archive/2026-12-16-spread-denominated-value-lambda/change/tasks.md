# 任务：性价比调整分按离散度计价

## 1. 核心公式（src/analysis.mjs）

- [x] 1.1 `adjustedScores(rows, { lambda = 0.25, spread } = {})`：spread 未传入时用 `voteScale`（同一函数，与主榜票权同源）对入池行（有综合分者）的综合分现算；`adjusted = composite − lambda × spread × log2(cost/100)`；返回值增加 `spread` 字段；注释块改写为 ADR-0033 口径（错位史、政策常数出处 0.25 ≈ 0.262）
- [x] 1.2 `certifyNoBrainer(scored, { lambdaList = [0, 0.0625, 0.125, 0.25, 0.5, 1] } = {})`：分档扫描与排序键同构地乘上 `scored.spread`；支配一致性违规检查不变
- [x] 1.3 烟测：真实 /api/data 上手算 Ember 1145.3 与 Astra 1136.2，第 1 名 Ember、扫描在 0.125/0.25 档间换人（交点 ≈0.248）→ 未认证

## 2. 展示层（src/Portal.jsx）

- [x] 2.1 认证通过文案：「成本折价从 0 调到 1 个典型差距，首选都是同一个」（去掉「扣几分」「从 0 调到 10」）
- [x] 2.2 未认证展开态：分档区间表行改「每贵一倍扣典型差距 0%–25% → 模型」（百分比格式化，档位对应 0/6.25/12.5/25/50/100%）；未认证总述句不再提「缺榜罚分」（陈旧文案修复）
- [x] 2.3 未认证压缩态文案修复：去掉「缺榜罚分下证据不全」，改为支配矛盾白话
- [x] 2.4 卡片脚注重写：白话公式 + 当前典型差距数值（随数据自动更新）；去掉「− 10·log2 − 15×缺榜数」旧公式
- [x] 2.5 卡片简介句补默认力度（每贵一倍按四分之一个典型差距折算）；`sweepRuns` 与加冕注释同步

## 3. 测试（tests/）

- [x] 3.1 `tests/analysis.test.mjs`：adjustedScores/certifyNoBrainer 全部用例按离散度计价重算（显式 spread 便于断言；默认值 0.25、默认网格、spread 透出、回退路径）；分叉用例改为在 [0,1] 网格上覆盖交点；支配违规与唯一候选、部分覆盖、并列兜底用例保持结构
- [x] 3.2 `tests/portal.test.mjs` / `tests/portal-e2e.mjs`：核对是否钉了旧文案（「扣几分」「从 0 调到 10」「缺榜罚分」），有则同步；E2E 维持不钉认证态、不钉模型名

## 4. 文档与规格

- [x] 4.1 ADR-0019 状态行注记「λ 计价与默认值已被 ADR-0033 修订」；ADR-0032 关联行注记「决策 7 的 λ 折算已被 ADR-0033 取代」
- [x] 4.2 README：核对无性价比/无脑选段落（仅 PK 规则描述），无可改项
- [x] 4.3 本变更 delta 合入 `openspec/specs/ranking/spec.md`（逐字校验），变更目录归档 `openspec/archive/2026-12-16-spread-denominated-value-lambda/`
- [x] 4.4 `docs/handoff.md` 顶部新增本轮小节（错位量化、决策、实现要点、检验数字、未 commit）

## 5. 验证

- [x] 5.1 `npm run test:coverage`（含门禁）、`npm run build`、`npm run test:e2e:fixture` 三套全绿
- [x] 5.2 `npm run lint` / `lint:css` / `format:check` 全绿
- [x] 5.3 重启 4317 实核：卡片第 1 名 Ember、未认证 + 区间表（0–25% → Astra，50–100% → Ember）、脚注离散度 ≈ 74.8、主榜前 12 不变
