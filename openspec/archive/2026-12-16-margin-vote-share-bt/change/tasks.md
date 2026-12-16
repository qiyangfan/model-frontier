# 任务：主榜计分引入分差——近线性票权与分数胜份

- 状态：已完成（2026-12-16，owner 指示按 openspec 任务清单执行；全量验证见第 7 组，结果记录于 docs/handoff.md 最新一轮）。
- 行号写于 2026-12-16，开工时以实际代码为准。
- 纪律：不擅自 `git commit` / `git push`；E2E 断言不钉模型名与数量；用户可见文案不含 ADR 编号与内部术语。

## 0. 前置

- [x] 0.1 owner 确认 ADR-0032，特别是决策 7（性价比层 λ 与分档随刻度乘 0.25）；确认后把 ADR 状态由「提议」改为「已接受」并写明授权
- [x] 0.2 给被修订的 ADR 补状态行：ADR-0015（决策 1、2、4）、ADR-0013（「2∶2 判平、不用原始分差裁决」）、ADR-0019（λ 与分档）、ADR-0010（「不把原始分差加权混入主积分」），写法沿用「已接受（… 部分已被 ADR-xxxx 取代）」

## 1. 核心算法（`src/analysis.mjs`）

- [x] 1.1 新增离散度函数：输入某榜入围模型的有效分，返回「第 75 百分位 − 第 25 百分位」÷ 1.349，百分位取升序第 `⌊p × (n − 1)⌋` 个；四分位距为 0 时回退样本标准差；样本不足或全同分时返回 0（此时该榜所有分差为 0，票权为 0）
- [x] 1.2 新增票权函数：`tanh(z × atanh(0.5) ÷ 2)`；`z = 0` 返回 0，不做除法
- [x] 1.3 `majorityMatch(left, right, { sources, scales })`：每张票在 `difference`、`vote` 之外增加归一化分差与 `weight`；返回值增加 `netWeight`（全部票权之和）与 `share`（左方胜份 `0.5 + netWeight ÷ (2n)`）；`result` 改为净票权的符号；`leftWins / rightWins / tied` 仍按票的方向计数；共同有效榜不足两榜时 `share`、`result` 为 null
- [x] 1.4 `majorityRecords`：对局携带 `share`；`wins / draws / losses` 按裁决（净票权符号）计数；`opponents`、`opponentsBySharedSources` 不变
- [x] 1.5 `fitBradleyTerry`：每场对局给左方加 `share`、右方加 `1 − share`；`share ∈ {0, 0.5, 1}` 时结果与现行实现逐位一致；先验、迭代上限、阈值、Elo 换算不动
- [x] 1.6 `analyze`：用与百分位同一份样本（现有 `pool`）计算各榜离散度，结果对象新增 `voteScales`；来源组合对照（`coverageCohorts`）调用 `majorityRecords` 时传入主榜 `voteScales`，不按组重算
- [x] 1.7 更新文件头部与相关注释（「每榜只比较该榜原始分」「平局半胜」等），简体中文

## 2. 性价比层（`src/analysis.mjs`）

- [x] 2.1 `adjustedScores` 默认 `lambda = 2.5`；`certifyNoBrainer` 默认 `lambdaList = [0, 0.625, 1.25, 2.5, 5, 10]`；更新 `λ=10` 的校准注释，写明随主积分刻度乘 0.25
- [x] 2.2 `src/Portal.jsx` 性价比首选卡：分档文案与「每贵一倍扣 X 分」随新网格显示，区间合并逻辑不变

## 3. 展示与文案

- [x] 3.1 `src/Portal.jsx` 对比页「两两 PK 结果与同榜原始分差」表：调用 `majorityMatch` 时传入 `analysis.voteScales`；逐榜单元格显示「差 ±x · 票权 ±0.xx · 左胜 / 右胜 / 平票」；结果列显示双方票数、净票权与胜份；说明段写出计票规则与各榜离散度
- [x] 3.2 `src/Portal.jsx`「方法对照：BT 与现行 Copeland 胜率」说明：Copeland 按「净票权方向的裁决场次」计，不再称「原始胜率」
- [x] 3.3 PK 主积分说明（`src/Portal.jsx` 的 tooltip 与对比页指标说明、`src/main.jsx` 的表头 tooltip）：「400 分差约等于 10∶1 预测胜率」改为「相差 400 分的两个模型对决，强者预计拿到约 91% 的胜份」，并说明胜份不是获胜概率
- [x] 3.4 `src/main.jsx` 比较口径与 FAQ（「如何确定每榜票数」「如何计算 PK 主积分」及相邻三段）：改为新计票规则；删去「BT 只使用每场对局的胜负，不使用原始分差」「原始分差不混入积分」等旧表述
- [x] 3.5 全仓检索旧表述并统一：`多数对决`、`每榜一票`（保留但补票权）、`领先榜数多者胜`、`平局半胜`、`预测胜率`、`不引入新权重`、`不将原始分差加进主积分`；范围 `src/`、`README.md`、`docs/handoff.md`

## 4. 导出

- [x] 4.1 `csvExport`：列不变；方法说明改为「六榜各一票、票权按同榜分差折算、对局结果为胜份」并附各榜离散度；胜 / 平 / 负为裁决计数

## 5. 测试

- [x] 5.1 `tests/majority.test.mjs`：按新规则重写「每榜一票、2∶2 判平」类用例；新增票权函数性质（奇对称、单调、`w(0) = 0`、`w(2) = 0.5`、`|w| < 1`）、险胜与碾压得到不同强度、胜场集合相同但分差不同不再同分、2∶2 按净票权定胜份
- [x] 5.2 `tests/analysis.test.mjs`：BT 对 `0 / 0.5 / 1` 结果与分数结果的一致性；离散度退化回退；`voteScales` 输出；对照组沿用主榜离散度；连通性与低样本对局进拟合的既有用例按新规则校准
- [x] 5.3 `tests/analysis.test.mjs` 的 `adjustedScores` / `certifyNoBrainer` / `valueRanking` 用例：默认 λ 与分档改为新值，认证与分叉逻辑的用例数据按新刻度调整
- [x] 5.4 `tests/portal.test.mjs`：证据深度等依赖「裁决」语义的用例按净票权裁决校准
- [x] 5.5 `tests/portal-e2e.mjs`：更新受影响的文案与格式断言（方法抽屉「多数对决，六榜各一票」、比较口径「PK 多数对决 … 各一票」、对比页「∶\d+（\d+ 平票）· …」结果格式、CSV「6 榜多数对决」与方法说明）；`tests/e2e.mjs` 的 FAQ 标题断言视标题是否改名同步；不钉模型名与数量

## 6. 文档

- [x] 6.1 `README.md`：功能列表、口径两段与 FAQ 中涉及计票规则、Elo 解释、「BT 只使用胜负」的表述
- [x] 6.2 `docs/handoff.md`：PK 规则段（`majorityMatch` / `majorityRecords` / `fitBradleyTerry` 职责）与「规则要点」
- [x] 6.3 `openspec/project.md` 约定一句的 PK 规则出处补 ADR-0032
- [x] 6.4 合入后：`specs/ranking/spec.md`（本目录）整段替换主规格对应需求、删除「六榜多数对决与两榜准入」、抬头补 ADR-0032，然后删除本变更目录

## 7. 验证与汇报

- [x] 7.1 `npm run test:coverage`（含覆盖率门禁）
- [x] 7.2 `npm run build`
- [x] 7.3 `npm run test:e2e:fixture`（三套夹具 E2E）
- [x] 7.4 `npm run lint`、`npm run lint:css`、`npm run format:check`
- [x] 7.5 重启 4317 核对真实数据：主榜无完全同分组；对比页任取一场，用原始分与各榜离散度手算票权与胜份，与页面一致；性价比卡分档文案与新网格一致
- [x] 7.6 汇报结果（含真实数据下主榜前 12 的变化），等待 commit 指示
