# Tasks

## 1. 完成预算冠军选择

- [x] 1.1 在 `src/analysis.mjs` 使用累计预算上限、阈值包含边界和综合分/成本/名称排序；更新 `tests/analysis.test.mjs` 并运行 `npm test -- tests/analysis.test.mjs`。
- [x] 1.2 在 `tests/analysis.test.mjs` 验证同分低成本冠军位于当前候选的帕累托前沿；同步更新 `docs/adr/0035-性价比分价档冠军.md` 并确认决策说明与实现一致。

## 2. 完成卡片展示与快筛

- [x] 2.1 在 `src/Portal.jsx` 按预算上限展示候选数和冠军，并在开源/国产快筛后重选；通过 `npm run test:e2e:fixture` 验证筛后推荐和空态。
- [x] 2.2 在 `tests/portal-e2e.mjs` 覆盖预算标签、候选数不减、冠军分数不降、筛后推荐可见；通过固定夹具端到端验证。

## 3. 同步规格与交接

- [x] 3.1 将现有 `ranking` 规格对应要求更新为累计预算语义，保持项目当前规格文件格式；核对该段无旧区间和“筛选不重选冠军”表述。
- [x] 3.2 更新 `docs/handoff.md` 的当前行为、验证基线和近期决策索引；检查它与 ADR 及实现一致。

## 4. 集成验收

- [x] 4.1 运行 `npm run test:coverage`、`npm run build`、`npm run test:e2e:fixture`、`npm run lint`、`npm run lint:css`、`npm run format:check`，并确认 `git diff --check` 通过。
- [x] 4.2 审查最终差异，确认只包含预算推荐实现、对应测试与文档；核对明确的文件暂存范围。

## Workflow follow-up

- 完成复核后，将本变更移入 `openspec/archive/2026-12-17-budget-capped-value-recommendations/change/`，并确认归档内容完整、无进行中的 change。
- 核对 `docs/handoff.md` 的归档路径与已归档目录一致，再显式暂存任务文件并创建一行中文提交。
- 推送前确认目标分支；本次当前跟踪目标为 `origin/main`。
