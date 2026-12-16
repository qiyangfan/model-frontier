import test from "node:test";
import assert from "node:assert/strict";
import {
  analyze,
  majorityMatch,
  voteWeight,
  voteScale,
  fitBradleyTerry,
  csvExport,
} from "../src/analysis.mjs";
import { rankedModels } from "../src/portal.mjs";
import { applyEvidencePolicy } from "../src/evidence.mjs";
import { SCORE_SOURCES } from "../shared/sources.mjs";
// 来源清单跟着 SCORE_SOURCES 走，新增一票时这些夹具不必逐个改。
const model = (id, scores) => {
  const representatives = Object.fromEntries(
    SCORE_SOURCES.flatMap((s, i) =>
      scores[i] == null ? [] : [[s, { score: scores[i], costTask: 1 }]],
    ),
  );
  // 成本基准取「全源齐价」样本；夹具默认给 modeldial 占位成本，
  // 使三源时代的成本语义（成本可算、基准可建）在四源下保持成立。
  representatives.modeldial ??= { score: null, costTask: 1 };
  return { id, name: id, openWeights: true, representatives };
};
const run = (models, options = {}) =>
  analyze(models, { minOpponents: 1, ...options });
const record = (wins, draws, losses, opponents, shared = {}) => ({
  wins,
  draws,
  losses,
  opponents,
  opponentsBySharedSources: Object.fromEntries(
    Array.from({ length: SCORE_SOURCES.length - 1 }, (_, i) => [
      i + 2,
      shared[i + 2] ?? 0,
    ]),
  ),
});
// 单场定胜负（share=1）、Gamma(2,1) 先验下的已知 BT 解：强度比 2，Elo 围绕 1000 对称。
const oneWinGap = (400 / Math.LN10) * (Math.log(2) / 2);
// 一场对局、胜份 share 下的精确 BT 解：MM 平衡时 S = s_a+s_b = 2，
// s_i = (share_i + 1) × 2/3；Elo 差只由 share 决定（二元 share=1 时即 oneWinGap）。
const eloFromShare = (share) =>
  1000 + (400 / Math.LN10) * (Math.log((share + 1) / (2 - share)) / 2);

// ─── 票权函数（ADR-0032）：奇对称、单调、有界，2 个离散度处半票 ───

test("vote weight is odd, monotone, capped, and gives half weight at two dispersions", () => {
  assert.equal(voteWeight(0), 0);
  assert.ok(Math.abs(voteWeight(2) - 0.5) < 1e-12);
  assert.ok(Math.abs(voteWeight(-2) + 0.5) < 1e-12, "票权是奇函数");
  assert.ok(Math.abs(voteWeight(0.1) + voteWeight(-0.1)) < 1e-12);
  assert.ok(voteWeight(0.1) > 0);
  assert.ok(
    voteWeight(0.1) < voteWeight(1) && voteWeight(1) < voteWeight(2),
    "分差越大票权越大",
  );
  assert.ok(voteWeight(5) > voteWeight(2) && voteWeight(5) < 1, "票权有上界 1");
  // ADR-0032 证据表：0.1 / 1 / 2 / 5 个离散度 ≈ 0.03 / 0.27 / 0.5 / 0.88
  assert.ok(Math.abs(voteWeight(0.1) - 0.03) < 0.005);
  assert.ok(Math.abs(voteWeight(1) - 0.27) < 0.005);
  assert.ok(Math.abs(voteWeight(5) - 0.88) < 0.005);
});

test("voteScale falls back to SD when the IQR is zero and reports zero on degenerate input", () => {
  assert.equal(voteScale([]), 0);
  assert.equal(voteScale([7]), 0);
  assert.equal(voteScale([5, 5, 5]), 0, "全同分无离散度，票权为 0");
  // n=2 时两个四分位下标都落在首元素，四分位距恒 0 → 回退样本标准差
  assert.ok(Math.abs(voteScale([0, 10]) - 10 / Math.SQRT2) < 1e-12);
  const spread = [0, 1, 2, 3, 100, 101, 102, 103];
  const q1 = spread[Math.floor(0.25 * (spread.length - 1))];
  const q3 = spread[Math.floor(0.75 * (spread.length - 1))];
  assert.ok(Math.abs(voteScale(spread) - (q3 - q1) / 1.349) < 1e-12);
});

// ─── 分差票权对决：胜份替代「票数多者胜」 ───

test("win share replaces majority counting: two narrow wins outrank one crushing loss", () => {
  const a = model("a", [51, 51, 0]),
    b = model("b", [50, 50, 100]);
  // 显式离散度：窄榜分差 1 → 票权 0.27；宽榜分差 100 → 2 个离散度 → 半票反方向
  const scales = { aa: 1, vals: 1, livebench: 50 };
  const match = majorityMatch(a, b, { scales });
  assert.deepEqual([match.leftWins, match.rightWins, match.tied], [2, 1, 0]);
  const expectedShare = 0.5 + (2 * voteWeight(1) - voteWeight(2)) / 6;
  assert.ok(Math.abs(match.share - expectedShare) < 1e-12);
  assert.equal(match.result, 1);
  assert.equal(match.ballots[2].difference, -100);
  const result = analyze([a, b], { minOpponents: 1 });
  assert.equal(result.required, 2);
  // 胜份进入 BT：一场对局 S=2 的精确解，险胜场的等级分差小于整场获胜
  const poolMatch = majorityMatch(a, b, { scales: result.voteScales });
  assert.ok(
    Math.abs(result.rows[0].composite - eloFromShare(poolMatch.share)) < 1e-6,
  );
  assert.ok(Math.abs(result.rows[0].composite - 1000) < oneWinGap);
  assert.deepEqual(
    result.rows.map((r) => r.winRate),
    [100, 0],
  );
  assert.deepEqual(
    result.rows.map((r) => r.copelandRank),
    [1, 2],
  );
  assert.deepEqual(result.rows[0].record, record(1, 0, 0, 1, { 3: 1 }));
});

test("identical win sets with different margins no longer produce identical strength", () => {
  // 两组胜场集合完全相同（左方 4∶0 与 3∶1 获胜），但一组全是险胜、另一组含碾压败仗
  const close = [model("a", [51, 51, 51, 51]), model("b", [50, 50, 50, 50])];
  const mixed = [model("c", [51, 51, 51, 0]), model("d", [50, 50, 50, 100])];
  const rc = run(close);
  const rm = run(mixed);
  const shareOf = (result) =>
    majorityMatch(result.rows[0], result.rows[1], {
      scales: result.voteScales,
    }).share;
  // 裁决一致：强方都赢
  assert.deepEqual(
    rc.rows.map((r) => r.record.wins),
    [1, 0],
  );
  assert.deepEqual(
    rm.rows.map((r) => r.record.wins),
    [1, 0],
  );
  // 强度不同：全险胜的胜份与等级分差都更大（碾压败仗抵掉一条险胜票）
  assert.ok(shareOf(rc) > shareOf(rm));
  assert.ok(rc.rows[0].composite - 1000 > rm.rows[0].composite - 1000);
});

test("score-margin cycles produce tied scores with deterministic competition ranks", () => {
  const models = [
    model("a", [3, 1, 2]),
    model("b", [2, 3, 1]),
    model("c", [1, 2, 3]),
  ];
  const result = run(models);
  // 三方分差轮廓对称（各持 1 胜 1 负、票权之和相等）→ 强度与战绩完全打平
  for (const r of result.rows) {
    assert.equal(r.composite, 1000);
    assert.equal(r.winRate, 50);
    assert.equal(r.copelandRank, 1);
    assert.deepEqual(r.record, record(1, 0, 1, 2, { 3: 2 }));
  }
  assert.deepEqual(
    rankedModels(result.rows).map((r) => r.rank),
    [1, 1, 1],
  );
  assert.deepEqual(
    run([...models].reverse()).rows.map((r) => r.composite),
    [1000, 1000, 1000],
  );
});

test("opponent records group matches by the number of shared valid score sources", () => {
  const result = run([
    model("full-a", [5, 5, 5, 5, 5]),
    model("full-b", [4, 4, 4, 4, 4]),
    model("three", [3, 3, 3, null, null]),
    model("two", [2, 2, null, null, null]),
  ]);
  // 按来源总数推导期望，加票不必回来改数字
  const buckets = (counts) =>
    Object.fromEntries(
      Array.from({ length: SCORE_SOURCES.length - 1 }, (_, i) => [
        i + 2,
        counts[i + 2] ?? 0,
      ]),
    );
  assert.deepEqual(
    result.rows.map((row) => row.record.opponentsBySharedSources),
    [
      buckets({ 2: 1, 3: 1, 5: 1 }),
      buckets({ 2: 1, 3: 1, 5: 1 }),
      buckets({ 2: 1, 3: 2 }),
      buckets({ 2: 3 }),
    ],
  );
  for (const row of result.rows) {
    assert.equal(
      Object.values(row.record.opponentsBySharedSources).reduce(
        (total, count) => total + count,
        0,
      ),
      row.record.opponents,
    );
  }
});

test("a zero net weight still counts as a draw; direction-only ties get half a match", () => {
  const a = model("a", [1, 10, 5]),
    b = model("b", [2, 9, 5]);
  // 窄票 −0.5 + 宽票 +0.5 + 同分票 0 → 净票权恰为 0 → 该场平局
  const scales = { aa: 0.5, vals: 0.5, livebench: 1 };
  const match = majorityMatch(a, b, { scales });
  assert.equal(match.result, 0);
  assert.equal(match.share, 0.5);
  for (const r of run([a, b]).rows) {
    assert.equal(r.composite, 1000);
    assert.equal(r.winRate, 50);
    assert.deepEqual(r.record, record(0, 1, 0, 1, { 3: 1 }));
  }
  // 同票数布局换成分差不对称就不再判平
  assert.equal(
    majorityMatch(a, model("c", [1, 10, 4]), {
      scales: { aa: 1, vals: 1, livebench: 1 },
    }).result,
    1,
  );
  assert.equal(majorityMatch(a, a).tied, 3);
});

test("missing scores and estimates never enter the formal cohort", () => {
  const a = model("a", [3, 3, 3]),
    b = model("b", [2, 2, 2]),
    partial = model("partial", [100]);
  const estimate = model("estimate", [4, 4, 4]);
  estimate.representatives.aa.estimated = true;
  estimate.representatives.vals.estimated = true;
  const result = run([a, b, partial, estimate]);
  assert.equal(result.cohort, 2);
  for (const r of result.rows.slice(2)) {
    assert.equal(r.composite, null);
    assert.equal(r.record, null);
    assert.equal(r.plottable, false);
    assert.equal(r.frontier, false);
  }
  assert.equal(majorityMatch(a, partial).result, null);
  assert.equal(majorityMatch(a, estimate).result, null);
  const withRecords = [a, b].map((m) => ({
    ...m,
    records: Object.fromEntries(
      Object.entries(m.representatives).map(([s, r]) => [s, [r]]),
    ),
  }));
  const removed = applyEvidencePolicy(
    withRecords,
    { vals: { stale: true } },
    { excludeStale: true },
  );
  assert.equal(run(removed).cohort, 2);
});

test("zero or one eligible model never gets an invented neutral score", () => {
  assert.equal(run([]).cohort, 0);
  const a = run([model("a", [1, 1, 1]), model("b", [2, null])]);
  assert.equal(a.rows[0].composite, null);
  assert.match(a.rows[0].reason, /没有对手/);
  assert.equal(a.rows[0].record.opponents, 0);
  assert.equal(rankedModels(a.rows)[0].rank, null);
});

test("costs do not change ballots, ranks or opponents; exports include exact results", () => {
  const models = [
    model("a", [3, 3, 3]),
    model("b", [2, 2, 2]),
    model("c", [1, 1, 1]),
  ];
  models[1].representatives.aa.costTask = null;
  const a = run(models),
    b = run(models, { costSource: "aa" });
  assert.deepEqual(
    a.rows.map((r) => r.composite),
    b.rows.map((r) => r.composite),
  );
  assert.equal(b.rows[1].plottable, false);
  assert.deepEqual(
    a.rows.map((r) => r.record.opponents),
    [2, 2, 2],
  );
  assert.deepEqual(
    rankedModels(a.rows)
      .filter((r) => r.id === "b")
      .map((r) => r.rank),
    [2],
  );
  const csv = csvExport(a.rows, { scope: "分差票权 v1" });
  assert.match(csv, /PK主积分/);
  assert.match(csv, /榜单位次均值（仅PK同分排序）/);
  assert.match(csv, /评分公式/);
  assert.match(csv, /对手数/);
  assert.match(csv, /双方共有2个有效评分榜的对局数/);
  assert.match(csv, /双方共有3个有效评分榜的对局数/);
  assert.match(csv, /双方共有4个有效评分榜的对局数/);
  // 档位上限跟着来源数走，加票时自动多一列
  for (let n = 2; n <= SCORE_SOURCES.length; n += 1)
    assert.match(csv, new RegExp(`双方共有${n}个有效评分榜的对局数`));
  assert.match(csv, /6 榜各一票、票权按同榜分差折算/);
  // 方法说明附各榜离散度，使票权可由原始分复算
  assert.match(csv, /离散度 /);
});

test("two-source rule admits two-source models but never counts a one-source overlap", () => {
  const rows = [
    model("a", [3, 3, 3]),
    model("b", [2, 2]),
    model("c", [null, 1, 1]),
  ];
  const result = run(rows, {});
  assert.equal(result.required, 2);
  assert.equal(result.cohort, 3);
  assert.deepEqual(
    result.rows.map((r) => r.record.opponents),
    [2, 1, 1],
  );
  assert.deepEqual(
    result.rows.map((r) => r.winRate),
    [100, 0, 0],
  );
  assert.ok(result.rows[0].composite > result.rows[1].composite);
  // 胜场集合相同（都是 1 负 0 胜），但 b 输给 a 的票权小于 c → 强度不再同分
  assert.ok(result.rows[1].composite > result.rows[2].composite);
  assert.equal(majorityMatch(rows[1], rows[2]).result, null);
  assert.equal(
    majorityMatch(rows[0], rows[1], {
      scales: { aa: 1, vals: 1, livebench: 1 },
    }).result,
    1,
  );
  assert.deepEqual(
    rankedModels(result.rows).map((r) => [r.id, r.rank]),
    [
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ],
  );
  assert.equal(run(rows.slice(1), {}).rows[0].composite, null);
});

test("coverage cohorts use a fixed source mask and ignore extra model scores", () => {
  const a = model("a", [10, 10, 0, 0]);
  const b = model("b", [0, 0, 10, 10]);
  const c = model("c", [9, 9]);
  const d = model("d", [1, null, 100, 100]);
  const result = run([a, b, c, d]);
  const aaVals = result.coverageCohorts.find(({ id }) => id === "aa+vals");

  assert.deepEqual(aaVals.sources, ["aa", "vals"]);
  assert.equal(aaVals.count, 3);
  assert.deepEqual(
    aaVals.rows.map(({ id }) => id),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    aaVals.rows.map(({ record, winRate }) => [record.opponents, winRate]),
    [
      [2, 100],
      [2, 0],
      [2, 50],
    ],
  );
  assert.ok(aaVals.rows[0].composite > aaVals.rows[2].composite);
  assert.ok(aaVals.rows[2].composite > aaVals.rows[1].composite);
  assert.ok(
    Number.isFinite(result.rows.find(({ id }) => id === "a").composite),
  );
});

test("coverage cohorts reuse the main-board scales instead of recomputing per cohort", () => {
  // 第四个模型把主榜 aa 离散度拉大；若对照组按组内样本重算，a/b 的 aa 票权会不同
  const a = model("a", [10, 10]);
  const b = model("b", [0, 0]);
  const stretch = model("stretch", [100, null]);
  const result = run([a, b, stretch]);
  const cohort = result.coverageCohorts.find(({ id }) => id === "aa+vals");
  assert.ok(cohort, "夹具应产生 aa+vals 对照组");
  const shareMain = majorityMatch(a, b, {
    sources: ["aa", "vals"],
    scales: result.voteScales,
  }).share;
  // 对照组 a 的等级分与「按主榜离散度折算的胜份」的精确解一致（一场对局 S=2）
  assert.ok(
    Math.abs(cohort.rows[0].composite - eloFromShare(shareMain)) < 1e-6,
  );
});

test("coverage cohorts prefer more sources before larger sample size", () => {
  const a = model("a", [3, 3, 3]);
  const b = model("b", [2, 2, 2]);
  const c = model("c", [4, 4]);
  const { coverageCohorts } = run([a, b, c]);

  assert.deepEqual(coverageCohorts[0].sources, ["aa", "vals", "livebench"]);
  assert.equal(coverageCohorts[0].count, 2);
  assert.equal(coverageCohorts.find(({ id }) => id === "aa+vals").count, 3);
});

test("coverage cohorts omit single-model and non-shared source combinations", () => {
  const single = run([model("only", [1, 1, 1, 1])]);
  const split = run([
    model("left", [1, 1]),
    model("right", [null, null, 1, 1]),
  ]);

  assert.deepEqual(single.coverageCohorts, []);
  assert.deepEqual(split.coverageCohorts, []);
});

test("symmetric margins keep composites tied; auxiliary never alters matches or Pareto", () => {
  // 三方各持同一组分差轮廓的循环（a>b>c>a，票权净值相等）→ 强度精确打平
  const models = [
    model("a", [3, 1, 2]),
    model("b", [2, 3, 1]),
    model("c", [1, 2, 3]),
    model("d", [0, 0, 0]),
  ];
  const result = run(models, {});
  assert.equal(result.rows[0].composite, result.rows[2].composite);
  assert.equal(result.rows[0].composite, 1000);
  assert.ok(result.rows[3].composite < 1000);
  assert.deepEqual(
    rankedModels(result.rows).map((r) => [r.id, r.rank]),
    [
      ["a", 1],
      ["b", 1],
      ["c", 1],
      ["d", 4],
    ],
  );
  for (const r of result.rows.slice(0, 3))
    assert.equal(
      r.frontier,
      true,
      "辅助分不应参与相同主积分与相同成本下的支配判定",
    );
  assert.equal(result.rows[3].frontier, false);
  assert.deepEqual(
    result.rows.map((r) => [r.record.wins, r.record.losses]),
    [
      [2, 1],
      [2, 1],
      [2, 1],
      [0, 3],
    ],
  );
});

test("rankBy breaks composite ties with the auxiliary mean, deterministically", () => {
  const rows = [
    { id: "x", name: "x", composite: 1000, auxiliary: 0.4 },
    { id: "y", name: "y", composite: 1000, auxiliary: 0.7 },
    { id: "z", name: "z", composite: 999, auxiliary: 0.9 },
  ];
  assert.deepEqual(
    rankedModels(rows).map((r) => [r.id, r.rank]),
    [
      ["y", 1],
      ["x", 2],
      ["z", 3],
    ],
  );
});

test("mathematically equal auxiliary averages remain exactly equal across summation orders", () => {
  const scores = [
    [6, 5, 2],
    [2, 4, 4],
    [7, 6, 1],
    [5, 1, 3],
    [3, 7, 6],
    [4, 2, 7],
    [1, 3, 5],
  ];
  const rows = run(scores.map((scores, i) => model(String(i), scores))).rows;
  assert.equal(
    rows[0].auxiliary,
    rows[5].auxiliary,
    "两个模型排名分的精确平均均为 500/9，不应被浮点加法次序拆成不同名次",
  );
  assert.ok(Number.isFinite(rows[0].composite));
  assert.ok(Number.isFinite(rows[5].composite));
});

// ─── 票数相同不再判平：净票权方向定裁决 ───

test("four ballots: a 2-2 split follows the net weight, not the vote count", () => {
  const a = model("a", [51, 51, 0, 10]),
    b = model("b", [50, 50, 100, 20]),
    ref = model("ref", [70, 70, 50, 25]);
  // 票数 2∶2 相同；但宽榜的碾压败仗（归一后约 2.7 个离散度）压过两条窄胜票
  const match = majorityMatch(a, b);
  assert.deepEqual([match.leftWins, match.rightWins, match.tied], [2, 2, 0]);
  const run2 = run([a, b, ref]);
  const decided = majorityMatch(a, b, { scales: run2.voteScales });
  assert.equal(decided.result, -1, "净票权为负：右方凭分差拿下整场");
  assert.ok(decided.share < 0.5, "分差更大的一方拿到高于一半的胜份");
  assert.deepEqual(
    run2.rows.map((r) => r.winRate),
    [0, 50, 100],
  );
  const [rowA, rowB, rowRef] = run2.rows;
  assert.ok(rowRef.composite > rowB.composite);
  assert.ok(rowB.composite > rowA.composite);
  assert.deepEqual(
    run2.rows.map((r) => [r.record.wins, r.record.losses]),
    [
      [0, 2],
      [1, 1],
      [2, 0],
    ],
  );
  const c = model("c", [51, 51, 51, 0]),
    d = model("d", [50, 50, 50, 100]);
  const decidedResult = run([c, d]);
  assert.deepEqual(
    decidedResult.rows.map((r) => r.winRate),
    [100, 0],
  );
  assert.ok(decidedResult.rows[0].composite > decidedResult.rows[1].composite);
});

test("a missing Arena ballot leaves the remaining ballots' margins decisive", () => {
  const a = model("a", [51, 51, 0, null]),
    b = model("b", [50, 50, 100, null]);
  const scales = { aa: 1, vals: 1, livebench: 50 };
  const match = majorityMatch(a, b, { scales });
  assert.equal(match.sharedSources, 3);
  assert.deepEqual([match.leftWins, match.rightWins, match.tied], [2, 1, 0]);
  assert.equal(match.result, 1);
  assert.equal(match.ballots.find((x) => x.source === "arena").vote, null);
});

test("one shared source never stages a contest even when Arena joins it", () => {
  const a = model("a", [5, 5, null, null]),
    b = model("b", [1, null, 1, 1]);
  // a 只有 aa/vals，b 有 livebench/arena——零个共同有效榜
  assert.equal(majorityMatch(a, b).result, null);
  // 仅在 Arena 一榜重合仍不计
  const c = model("c", [5, 5, 5, 5]),
    d = model("d", [null, null, null, 1]);
  const match = majorityMatch(c, d);
  assert.deepEqual(
    match.ballots.filter((x) => x.vote !== null).map((x) => x.source),
    ["arena"],
  );
  assert.equal(match.sharedSources, 1);
  assert.equal(match.result, null);
});

test("a stale Arena source is excluded like any other stale source", () => {
  const a = model("a", [3, 3, 3, 3]),
    b = model("b", [2, 2, 2, 2]);
  const withRecords = [a, b].map((m) => ({
    ...m,
    records: Object.fromEntries(
      Object.entries(m.representatives).map(([s, r]) => [s, [r]]),
    ),
  }));
  const removed = applyEvidencePolicy(
    withRecords,
    { arena: { stale: true } },
    { excludeStale: true },
  );
  assert.equal(removed[0].representatives.arena, undefined);
  const match = majorityMatch(removed[0], removed[1], {
    scales: { aa: 1, vals: 1, livebench: 1 },
  });
  assert.equal(match.sharedSources, 3);
  assert.equal(match.result, 1);
});

test("the auxiliary average spans all four sources with Arena included", () => {
  // b 以净票权连胜 a、c，c 再胜 a：战绩 2-0-1 / 1-0-1 / 0-0-2；辅助分为四源百分位精确平均。
  const models = [
    model("a", [9, 1, 5, 1]),
    model("b", [5, 9, 1, 9]),
    model("c", [1, 5, 9, 5]),
  ];
  const result = run(models);
  assert.deepEqual(
    result.rows.map((r) => [r.id, r.auxiliary]),
    [
      ["a", 37.5],
      ["b", 62.5],
      ["c", 50],
    ],
  );
  assert.deepEqual(
    result.rows.map((r) => r.winRate),
    [0, 100, 50],
  );
  assert.ok(result.rows[1].composite > result.rows[2].composite);
  assert.ok(result.rows[2].composite > result.rows[0].composite);
  // 撤掉 Arena 后三源辅助分同为 50，证明第四票真实进入辅助平均
  const withoutArena = run(
    models.map((m) => ({
      ...m,
      representatives: Object.fromEntries(
        Object.entries(m.representatives).filter(([s]) => s !== "arena"),
      ),
    })),
  );
  assert.deepEqual(
    withoutArena.rows.map((r) => r.auxiliary),
    [50, 50, 50],
  );
});

// ─── Bradley-Terry：胜份等价性、赛程校正、有限性、顺序不变与连通性门槛 ───

const sourceModel = (id, score, sources) => ({
  id,
  name: id,
  openWeights: true,
  representatives: Object.fromEntries(
    sources.map((source) => [source, { score, costTask: 1 }]),
  ),
});

test("fractional shares reduce to the binary rule when shares are 0, 0.5 or 1", () => {
  // share=1（整胜）的 BT 解与旧「只记胜负」逐位一致（等级分只做 6 位小数展示舍入）
  const win = fitBradleyTerry([{ left: "a", right: "b", share: 1 }]);
  assert.ok(Math.abs(win.ratings.get("a") - (1000 + oneWinGap)) < 1e-4);
  assert.ok(Math.abs(win.ratings.get("b") - (1000 - oneWinGap)) < 1e-4);
  // share=0 反向整胜
  const lost = fitBradleyTerry([{ left: "a", right: "b", share: 0 }]);
  assert.ok(lost.ratings.get("b") > lost.ratings.get("a"));
  // share=0.5 等价旧「平局半胜」：双方强度相同
  const tie = fitBradleyTerry([{ left: "a", right: "b", share: 0.5 }]);
  assert.equal(tie.ratings.get("a"), tie.ratings.get("b"));
  assert.equal(tie.thetas.get("a"), tie.thetas.get("b"));
});

test("BT corrects a soft schedule that inflates Copeland win rate", () => {
  // s 对弱组（w/c/d/e）的碾压差远大于强组对它的压制差：w 只打弱组刷胜率，
  // s 直胜 w 且只输给更强的 a/b——BT 按对手强度与票权还原真实座次。
  const all = ["aa", "vals", "livebench", "arena"];
  const narrow = ["aa", "vals"];
  const strong = ["livebench", "arena"];
  const models = [
    sourceModel("a", 100, strong),
    sourceModel("b", 97, strong),
    sourceModel("s", 96, all),
    sourceModel("w", 80, narrow),
    sourceModel("c", 78, narrow),
    sourceModel("d", 76, narrow),
    sourceModel("e", 74, narrow),
  ];
  const result = run(models);
  const row = (id) => result.rows.find((r) => r.id === id);
  // 软赛程：w 只打 weak 组，Copeland 胜率高于 s；但 s 碾压 w，且只小负给更强的 a/b。
  assert.ok(row("w").winRate > row("s").winRate);
  assert.ok(row("s").composite > row("w").composite);
  assert.equal(row("a").copelandRank, 1);
  assert.equal(row("e").record.wins, 0);
  assert.ok(Number.isFinite(row("a").composite));
  assert.ok(Number.isFinite(row("e").composite));
});

test("BT ratings are finite for undefeated and winless models and keep input order irrelevant", () => {
  const models = [
    sourceModel("top", 30, ["aa", "vals"]),
    sourceModel("mid", 20, ["aa", "vals"]),
    sourceModel("bottom", 10, ["aa", "vals"]),
  ];
  const forward = run(models),
    backward = run([...models].reverse());
  const ratings = (result) =>
    Object.fromEntries(result.rows.map((r) => [r.id, r.composite]));
  assert.deepEqual(ratings(forward), ratings(backward));
  assert.ok(ratings(forward).top > ratings(forward).mid);
  assert.ok(ratings(forward).mid > ratings(forward).bottom);
  assert.ok(Object.values(ratings(forward)).every(Number.isFinite));
});

test("a disconnected match graph yields no global ranking instead of prior-connected components", () => {
  const result = run([
    sourceModel("a", 20, ["aa", "vals"]),
    sourceModel("b", 10, ["aa", "vals"]),
    sourceModel("c", 20, ["livebench", "arena"]),
    sourceModel("d", 10, ["livebench", "arena"]),
  ]);
  assert.equal(result.btConnected, false);
  assert.equal(result.btComponents, 2);
  for (const row of result.rows) {
    assert.equal(row.composite, null);
    assert.equal(row.theta, null);
    assert.equal(row.copelandRank, null);
    assert.equal(row.plottable, false);
    assert.match(row.reason, /互不相连/);
  }
  assert.deepEqual(
    result.rows.map((r) => r.winRate),
    [100, 0, 100, 0],
  );
  assert.deepEqual(
    rankedModels(result.rows).map((r) => r.rank),
    [null, null, null, null],
  );
});

test("analyze reports per-board vote scales and degenerate boards scale to zero", () => {
  const result = run([model("a", [10, 0]), model("b", [0, 10])]);
  assert.ok(result.voteScales.aa > 0);
  assert.ok(result.voteScales.vals > 0);
  // 未覆盖的榜单没有样本 → 离散度 0
  assert.equal(result.voteScales.livebench, 0);
  // 该榜入围模型全同分 → 离散度 0，该榜票权为 0（z 不做除法）；
  // 剩下唯一有离散度的榜凭分差定胜负
  const tied = run([model("x", [5, 5, 1]), model("y", [5, 5, 2])]);
  assert.equal(tied.voteScales.aa, 0);
  assert.equal(tied.voteScales.vals, 0);
  assert.ok(tied.voteScales.livebench > 0);
  const match = majorityMatch(tied.rows[0], tied.rows[1], {
    scales: tied.voteScales,
  });
  assert.equal(match.ballots[0].weight, 0);
  assert.ok(match.ballots[2].weight < 0);
  assert.equal(match.result, -1);
});

test("CSV exports BT strength and the Copeland diagnostic beside the Elo main score", () => {
  const a = model("a", [3, 3, 3]),
    b = model("b", [2, 2, 2]);
  const result = analyze([a, b], { minOpponents: 1 });
  const rows = result.rows;
  const csv = csvExport(rows);
  for (const header of [
    "PK主积分",
    "BT强度θ",
    "现行综合分（Copeland）",
    "现行综合分名次",
    "名次差",
  ])
    assert.ok(csv.includes(header), `缺少列 ${header}`);
  assert.match(csv, /票权按同榜分差折算/);
  assert.match(csv, /Bradley-Terry/);
  // 胜份经一场对局的精确 BT 解换算等级分，验证 share 真实进入拟合
  const share = majorityMatch(a, b, { scales: result.voteScales }).share;
  assert.ok(Math.abs(rows[0].composite - eloFromShare(share)) < 1e-6);
  assert.match(csv, /100\.0000/);
  assert.match(csv, /"0"/);
});

test("main ranking requires ten effective opponents while low-sample matches still inform the fit", () => {
  const models = [
    model("x", [100, 100, null, null]),
    model("c", [90, 90, 100, 100]),
    ...Array.from({ length: 11 }, (_, i) => model("o" + i, [null, null, 0, 0])),
  ];
  const gated = analyze(models);
  const x = gated.rows.find((r) => r.id === "x");
  const c = gated.rows.find((r) => r.id === "c");
  assert.equal(gated.requiredOpponents, 10);
  assert.equal(x.record.opponents, 1);
  assert.equal(x.winRate, 100);
  assert.equal(x.rankEligible, false);
  assert.equal(x.composite, null);
  assert.equal(x.theta, null);
  assert.equal(x.btRank, null);
  assert.equal(x.copelandRank, null);
  assert.equal(x.plottable, false);
  assert.equal(x.frontier, false);
  assert.match(x.reason, /有效对手不足 10（当前 1）/);
  assert.equal(c.record.opponents, 12);
  assert.equal(c.rankEligible, true);
  assert.ok(Number.isFinite(c.composite));
  assert.ok(c.btRank >= 1);
  assert.equal(gated.rows.filter((r) => r.composite != null).length, 12);

  const ungated = analyze(models, { minOpponents: 1 });
  const x2 = ungated.rows.find((r) => r.id === "x");
  assert.equal(x2.rankEligible, true);
  assert.ok(Number.isFinite(x2.composite));
  assert.ok(x2.btRank >= 1);
  assert.equal(
    ungated.rows.find((r) => r.id === "c").composite,
    c.composite,
    "门槛只影响展示资格，不改变拟合结果",
  );

  const xLoses = models.map((m) =>
    m.id === "x"
      ? {
          ...m,
          representatives: {
            aa: { score: 0, costTask: 1 },
            vals: { score: 0, costTask: 1 },
          },
        }
      : m,
  );
  const cWins = analyze(xLoses).rows.find((r) => r.id === "c");
  assert.equal(cWins.record.losses, 0);
  assert.ok(cWins.theta > c.theta, "低样本模型的对局仍进入 BT 拟合");

  const csv = csvExport(gated.rows, { minOpponents: 10 });
  assert.ok(csv.includes("主榜至少 10 个有效对手"));
  assert.ok(csv.includes("有效对手不足 10（当前 1）"));
});
