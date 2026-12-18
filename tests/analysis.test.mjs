import test from "node:test";
import assert from "node:assert/strict";
import {
  percentile,
  pareto,
  analyze,
  csvExport,
  combinedCostProfile,
  combinedCost,
  sourceAudit,
} from "../src/analysis.mjs";
import { familyKey, aggregate } from "../server/identity.mjs";
import { SCORE_SOURCES, SOURCE_NAMES } from "../shared/sources.mjs";
const analyzeSmall = (models, options = {}) =>
  analyze(models, { minOpponents: 1, ...options });
const model = (id, records, openWeights = true) => ({
  id,
  name: id,
  creator: "test",
  openWeights,
  records: Object.fromEntries(
    Object.entries(records).map(([k, v]) => [k, [v]]),
  ),
  representatives: records,
});
test("average ranks handle ties; one-model pool is neutral", () => {
  assert.equal(percentile(5, [1, 5, 5, 9]), 50);
  assert.equal(percentile(1, [1, 5, 5, 9]), 0);
  assert.equal(percentile(9, [1, 5, 5, 9]), 100);
  assert.equal(percentile(7, [7]), 50);
});
test("Pareto retains ties, rejects equal-score expensive choices", () => {
  const rows = [
    { id: "a", cost: 1, composite: 50 },
    { id: "b", cost: 2, composite: 50 },
    { id: "c", cost: 3, composite: 80 },
    { id: "d", cost: 1, composite: 50 },
  ];
  assert.deepEqual(
    pareto(rows).map((r) => r.id),
    ["a", "c", "d"],
  );
});
test("missing-source models remain visible but cannot silently enter strict frontier", () => {
  const r = analyzeSmall(
    [
      model("a", { aa: { score: 10, costTask: 1 }, livebench: { score: 50 } }),
      model("b", { aa: { score: 20, costTask: 0.5 } }),
      model("c", { aa: { score: 5, costTask: 1 }, livebench: { score: 40 } }),
    ],
    { costSource: "aa" },
  );
  assert.equal(r.rows[1].composite, null);
  assert.equal(r.rows[1].plottable, false);
  assert.equal(r.rows[0].frontier, true);
});
test("cost origin changes frontier without changing scores", () => {
  const m = [
    model("a", {
      aa: { score: 10, costTask: 1 },
      vals: { score: 10, costTask: 5 },
    }),
    model("b", {
      aa: { score: 20, costTask: 2 },
      vals: { score: 20, costTask: 1 },
    }),
  ];
  const a = analyzeSmall(m, { costSource: "aa" });
  const v = analyzeSmall(m, { costSource: "vals" });
  assert.deepEqual(
    a.rows.map((r) => r.composite),
    v.rows.map((r) => r.composite),
  );
  assert.equal(a.rows[0].frontier, true);
  assert.equal(v.rows[0].frontier, false);
});
test("OpenCode Go monthly allowance changes only cost and exports its formula", () => {
  const models = [
    model("a", {
      aa: { score: 10, costTask: 16 },
      vals: { score: 10, costTask: 16 },
      opencodego: { apiModelId: "go/a", monthlyUsageGo: 100 },
    }),
    model("b", {
      aa: { score: 20, costTask: 100 },
      vals: { score: 20, costTask: 100 },
      opencodego: { apiModelId: "go/b", monthlyUsageGo: 50 },
    }),
    model("c", {
      aa: { score: 30, costTask: 100 },
      vals: { score: 30, costTask: 100 },
      opencodego: { apiModelId: "go/c", monthlyUsageGo: null },
    }),
    model("d", {
      aa: { score: 40, costTask: 200 },
      vals: { score: 40, costTask: 200 },
      opencodego: { apiModelId: "go/d", monthlyUsageGo: 0 },
    }),
  ];
  const ordinary = analyzeSmall(models, { costSource: "aa" });
  const go = analyzeSmall(models, {
    costSource: "opencodego",
    costSources: ["aa", "vals"],
  });
  const ordinaryScores = new Map(
    ordinary.rows.map((row) => [row.id, row.composite]),
  );
  const byId = new Map(go.rows.map((row) => [row.id, row]));
  assert.deepEqual(
    new Map(go.rows.map((row) => [row.id, row.composite])),
    ordinaryScores,
  );
  assert.ok(Math.abs(byId.get("a").goBaseCost - 0.16) < 1e-12);
  assert.ok(Math.abs(byId.get("a").cost - 0.016) < 1e-12);
  assert.equal(byId.get("b").cost, 0.2);
  assert.equal(byId.get("a").costCoverage, 2);
  assert.equal(byId.get("c").cost, null);
  assert.equal(byId.get("c").plottable, false);
  assert.match(byId.get("c").reason, /未提供正数有限月额度/);
  assert.equal(byId.get("d").plottable, false);
  assert.match(byId.get("d").reason, /月额度为 0/);

  const csv = csvExport(go.rows, {
    costSource: "opencodego",
    openCodeGoFetchedAt: "2026-12-18T00:00:00.000Z",
  });
  assert.ok(csv.includes("OpenCode Go 型号 ID"));
  assert.ok(csv.includes("go/a"));
  assert.ok(
    csv.includes(
      "Go 每月 $10；等效成本 = 综合成本倍数 × 月费 / 单模型月 API 标价额度",
    ),
  );
  assert.ok(csv.includes("Go 计算用综合成本倍数"));
  assert.ok(csv.includes('"0.16"'));
  assert.ok(csv.includes("2026-12-18T00:00:00.000Z"));
});
test("OpenCode Go cost requires a usable composite cost", () => {
  const go = analyzeSmall(
    [
      model("a", {
        aa: { score: 10 },
        vals: { score: 10 },
        opencodego: { monthlyUsageGo: 100 },
      }),
      model("b", {
        aa: { score: 20 },
        vals: { score: 20 },
        opencodego: { monthlyUsageGo: 100 },
      }),
    ],
    { costSource: "opencodego", costSources: ["aa", "vals"] },
  );
  assert.equal(go.rows[0].goBaseCost, null);
  assert.equal(go.rows[0].cost, null);
  assert.equal(go.rows[0].plottable, false);
  assert.match(go.rows[0].reason, /综合成本至少需要 2 个来源/);
});

test("zero and missing costs never appear on logarithmic chart", () => {
  for (const cost of [0, null, undefined]) {
    const r = analyzeSmall(
      [
        model("a", { aa: { score: 10, costTask: cost }, vals: { score: 10 } }),
        model("b", { aa: { score: 20, costTask: 1 }, vals: { score: 20 } }),
      ],
      { costSource: "aa" },
    );
    assert.equal(r.rows[0].plottable, false);
  }
});
test("open frontier is separately computed against open models", () => {
  const r = analyzeSmall(
    [
      model(
        "open",
        { aa: { score: 10, costTask: 1 }, vals: { score: 10 } },
        true,
      ),
      model(
        "closed",
        { aa: { score: 20, costTask: 0.5 }, vals: { score: 20 } },
        false,
      ),
    ],
    { costSource: "aa" },
  );
  assert.equal(r.rows[0].frontier, false);
  assert.equal(r.rows[0].openFrontier, true);
});
test("name grammar joins inference effort but preserves releases and dates", () => {
  assert.equal(
    familyKey("Claude Opus 5.5 (max with fallback)"),
    familyKey("claude-opus-5.5-high"),
  );
  assert.equal(familyKey("GLM-5.3 (max)"), familyKey("glm-5.3-max"));
  assert.notEqual(
    familyKey("Mistral Large 4 Preview"),
    familyKey("Mistral Large 4"),
  );
  assert.notEqual(
    familyKey("DeepSeek V4 Flash Vision"),
    familyKey("DeepSeek V4 Flash 0731"),
  );
  assert.notEqual(
    familyKey("Claude Opus 4.5 20251101"),
    familyKey("Claude Opus 4.5"),
  );
  assert.equal(familyKey("Muse Wonder 1.0"), familyKey("Wonder"));
});
test("Unicode model names remain visible and separate unless their full names normalize equally", () => {
  assert.equal(familyKey("千问"), "千问");
  assert.equal(familyKey("智谱GLM-5.4"), "智谱glm54");
  assert.notEqual(familyKey("智谱GLM-5.4"), familyKey("GLM-5.4"));
  assert.equal(familyKey("cafe\u0301"), familyKey("café"));
  assert.equal(familyKey("कि"), "कि");
  assert.equal(familyKey("Qwen 3.8 Max"), familyKey("Qwen-3.8-Max"));

  const models = aggregate({
    aa: {
      rows: [
        { name: "千问", score: 1 },
        { name: "Qwen", score: 2 },
      ],
    },
  });
  assert.equal(models.length, 2);
  assert.ok(models.some((model) => model.id === "千问"));
});
test("creator-prefixed AA names join the same family only when the suffix is cross-source", () => {
  const g = aggregate({
    aa: {
      rows: [
        {
          name: "Tencent Hy4",
          creator: "Tencent",
          score: 34.5,
          openWeights: true,
        },
        {
          name: "Tencent Hy4 Flash",
          creator: "Tencent",
          score: 24.3,
          openWeights: true,
        },
        {
          name: "Mistral Large 4",
          creator: "Mistral",
          score: 23,
          openWeights: false,
        },
        {
          name: "Amazon Ergo",
          creator: "Amazon",
          score: 38,
          openWeights: true,
        },
      ],
    },
    vals: {
      rows: [
        { name: "Hy4", score: 57.8 },
        { name: "Hy4 Flash", score: 49.1 },
        { name: "Mistral Large 4", score: 50 },
        { name: "Ergo 1.0", score: 56 },
      ],
    },
    modeldial: {
      rows: [
        { name: "HY4", score: 54.6 },
        { name: "HY4-flash", score: 42.2 },
      ],
    },
    superclue: { rows: [{ name: "Hy4", score: 61 }] },
  });
  const hy4 = g.find((m) => m.id === "hy4");
  assert.equal(hy4.name, "Hy4");
  assert.equal(hy4.creator, "Tencent");
  assert.equal(hy4.coverage, 4);
  assert.equal(hy4.representatives.aa.score, 34.5);
  const flash = g.find((m) => m.id === "hy4flash");
  assert.equal(flash.coverage, 3);
  assert.equal(flash.representatives.aa.score, 24.3);
  assert.equal(g.find((m) => m.id === "mistrallarge4").coverage, 2);
  assert.ok(g.some((m) => m.id === "amazonergo"));
  assert.ok(g.some((m) => m.id === "ergo10"));
});
test("new families are discovered without a model whitelist; conflicts stay unconfirmed", () => {
  const g = aggregate({
    aa: { rows: [{ name: "NewModel 99", score: 20, openWeights: true }] },
    livebench: {
      rows: [{ name: "newmodel-99-high", score: 100, openWeights: false }],
    },
  });
  assert.equal(g.length, 1);
  assert.equal(g[0].coverage, 2);
  assert.equal(g[0].openWeights, null);
  assert.equal(g[0].openConflict, true);
});
test("an Arena-only model joins the library with its own evidence as fallback", () => {
  const g = aggregate({
    arena: {
      ingestFormat: "arena-text-overall-v1",
      rows: [
        {
          name: "Arena Only 1",
          rawId: "Arena Only 1",
          score: 1400,
          openWeights: false,
          creator: "Mystery Lab",
        },
      ],
    },
  });
  assert.equal(g.length, 1);
  assert.equal(g[0].representatives.arena.score, 1400);
  // 无 AA / LiveBench / Vals 记录时，Arena 记录兜底模型名与厂商
  assert.equal(g[0].name, "Arena Only 1");
  assert.equal(g[0].creator, "Mystery Lab");
});
test("highest disclosed effort wins within a source, with its cost kept on the same configuration", () => {
  const models = aggregate({
    aa: {
      rows: [
        {
          name: "Model 7 (high)",
          configuration: "Model 7 (High)",
          score: 42,
          costTask: 2,
        },
        {
          name: "Model 7 (max)",
          configuration: "Model 7 (Max)",
          score: 40,
          costTask: null,
        },
        {
          name: "Model 7 (minimal)",
          configuration: "Model 7 (Minimal)",
          score: 45,
          costTask: 1,
        },
      ],
    },
  });
  assert.equal(models[0].representatives.aa.name, "Model 7 (max)");
  assert.equal(models[0].representatives.aa.score, 40);
  assert.equal(models[0].representatives.aa.costTask, null);
});
test("unknown effort or mixed reasoning modes keep the established highest-score choice", () => {
  const unknown = aggregate({
    aa: {
      rows: [
        { name: "Model 8", configuration: "default", score: 50 },
        { name: "Model 8 (max)", configuration: "max", score: 45 },
      ],
    },
  });
  assert.equal(unknown[0].representatives.aa.name, "Model 8");

  const mixedModes = aggregate({
    aa: {
      rows: [
        {
          name: "Model 9 (high)",
          configuration: "Model 9 (High, Reasoning)",
          score: 60,
        },
        {
          name: "Model 9 (max)",
          configuration: "Model 9 (Max, Non-reasoning)",
          score: 50,
        },
      ],
    },
  });
  assert.equal(mixedModes[0].representatives.aa.name, "Model 9 (high)");
});
test("different source effort labels stay in one family with one representative each", () => {
  const models = aggregate({
    aa: {
      rows: [{ name: "Model 10 (max)", score: 40, costTask: 4 }],
    },
    livebench: {
      rows: [{ name: "Model 10 (high)", score: 70, costTask: 2 }],
    },
  });
  assert.equal(models.length, 1);
  assert.equal(models[0].coverage, 2);
  assert.equal(models[0].representatives.aa.name, "Model 10 (max)");
  assert.equal(models[0].representatives.livebench.name, "Model 10 (high)");
});
test("when no scored variant exists, the highest explicit effort still selects its own cost", () => {
  const models = aggregate({
    aa: {
      rows: [
        {
          name: "Model 11 (low)",
          configuration: "Model 11 (Low)",
          score: null,
          costTask: 1,
        },
        {
          name: "Model 11 (high)",
          configuration: "Model 11 (High)",
          score: null,
          costTask: 2,
        },
      ],
    },
  });
  assert.equal(models[0].representatives.aa.name, "Model 11 (high)");
  assert.equal(models[0].representatives.aa.score, null);
  assert.equal(models[0].representatives.aa.costTask, 2);
});
test("measured active configuration still outranks estimated or historical data", () => {
  const g = aggregate({
    aa: {
      rows: [
        { name: "New 1 (low)", score: 20, costTask: 1, estimated: false },
        { name: "New 1 (max)", score: 40, costTask: 100, estimated: true },
      ],
    },
  });
  assert.equal(g[0].representatives.aa.score, 20);
  assert.equal(g[0].representatives.aa.costTask, 1);
});
test("CSV export neutralizes spreadsheet formula injection", () => {
  const csv = csvExport([
    {
      name: '=HYPERLINK("bad")',
      creator: "x",
      available: [],
      representatives: {},
    },
  ]);
  assert.ok(csv.includes("'=HYPERLINK"));
});

// 按引号规则切一行 CSV：字段值里可能含逗号（配置标签如「Name (Max, Default)」），
// 直接 split(",") 会把一个字段算成两个，掩盖表头与数据行的列数不一致。
const csvFields = (line) => {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
};

test("CSV 表头与每一行的列数一致，且每个评分来源都有分数列与配置列", () => {
  // 这条守卫针对一个真实缺陷：数据行按 SCORE_SOURCES 派生来源列，表头却写死四源，
  // 导致第五票接入后表头 39 列、数据行 41 列，第 24 列起整体错位——
  // 「Arena投票数」列里装的其实是 ModelDial 的分数。
  const rows = analyzeSmall([
    model("a", {
      aa: { score: 10, costTask: 2, name: "A (Max)" },
      vals: { score: 20, name: "A" },
      arena: {
        score: 1400,
        voteCount: 500,
        scoreLower: 1390,
        scoreUpper: 1410,
        publishedAt: "2026-10-15",
      },
      modeldial: { score: 30, configuration: "xhigh", name: "A (xhigh)" },
    }),
    model("b", {
      aa: { score: 20, costTask: 1, name: "B" },
      vals: { score: 10, name: "B" },
      arena: {
        score: 1300,
        voteCount: 400,
        scoreLower: 1290,
        scoreUpper: 1310,
        publishedAt: "2026-10-15",
      },
    }),
  ]).rows;
  const csv = csvExport(rows, { lastRefresh: "2026-11-25T00:00:00Z" });
  const lines = csv.split("\r\n");
  const header = csvFields(lines[0].replace(/^\ufeff/, ""));
  assert.equal(lines.length - 1, rows.length, "数据行数应等于入参行数");
  for (const [i, line] of lines.slice(1).entries())
    assert.equal(
      csvFields(line).length,
      header.length,
      `第 ${i + 1} 行列数与表头不一致`,
    );
  for (const source of SCORE_SOURCES) {
    const label = SOURCE_NAMES[source] ?? source;
    assert.ok(header.includes(label), `缺少来源分数列 ${label}`);
    assert.ok(header.includes(`${label}配置`), `缺少来源配置列 ${label}配置`);
  }
});
test("dominator explanation is independent of alphabetical iteration order", () => {
  const r = analyzeSmall(
    [
      model("a", { aa: { score: 10, costTask: 2 }, vals: { score: 10 } }),
      model("z", { aa: { score: 20, costTask: 1 }, vals: { score: 20 } }),
    ],
    { costSource: "aa" },
  );
  assert.deepEqual(r.rows[0].dominatedBy, ["z"]);
});

test("combined cost is normalized geometric mean, not arithmetic USD average", () => {
  const models = [
    model("a", {
      aa: { costTask: 1 },
      vals: { costTask: 10 },
      livebench: { costTask: 100 },
      modeldial: { costTask: 10 },
    }),
    model("b", {
      aa: { costTask: 2 },
      vals: { costTask: 20 },
      livebench: { costTask: 200 },
      modeldial: { costTask: 20 },
    }),
  ];
  const p = combinedCostProfile(models);
  assert.deepEqual(p.medians, {
    aa: 1.5,
    vals: 15,
    livebench: 150,
    modeldial: 15,
  });
  const firstCost = combinedCost(models[0], p);
  assert.ok(Math.abs(firstCost.value - (100 * 2) / 3) < 1e-8);
  assert.deepEqual(
    firstCost.components.find(({ source }) => source === "modeldial"),
    {
      source: "modeldial",
      cost: 10,
      baseline: 15,
      ratio: 10 / 15,
      estimated: false,
      currency: "USD",
    },
  );
  assert.ok(Math.abs(combinedCost(models[1], p).value - (100 * 4) / 3) < 1e-8);
});
test("changing a source currency scale does not change combined relative costs", () => {
  const a = [
    model("a", {
      aa: { costTask: 1 },
      vals: { costTask: 20 },
      livebench: { costTask: 3 },
      modeldial: { costTask: 12 },
    }),
    model("b", {
      aa: { costTask: 2 },
      vals: { costTask: 10 },
      livebench: { costTask: 4 },
      modeldial: { costTask: 18 },
    }),
  ];
  const b = structuredClone(a);
  for (const entry of b) entry.representatives.modeldial.costTask *= 1000;
  const pa = combinedCostProfile(a),
    pb = combinedCostProfile(b);
  const originalCost = combinedCost(a[0], pa).value;
  const scaledCost = combinedCost(b[0], pb).value;
  assert.ok(Number.isFinite(originalCost) && Number.isFinite(scaledCost));
  assert.ok(Math.abs(originalCost - scaledCost) < 1e-9);
});
test("missing-source costs are not imputed or reweighted into combined cost", () => {
  const a = [
    model("a", {
      aa: { score: 1, costTask: 1 },
      vals: { score: 1, costTask: 2 },
      livebench: { score: 1, costTask: 3 },
      modeldial: { score: 1, costTask: 4 },
    }),
    model("b", {
      aa: { score: 2, costTask: 1 },
      vals: { score: 2, costTask: 2 },
    }),
  ];
  const r = analyzeSmall(a, { costSource: "composite", costMinSources: 3 });
  assert.equal(r.costProfile.count, 1);
  assert.equal(r.rows[0].cost, 100);
  assert.equal(r.rows[1].cost, null);
  assert.equal(r.rows[1].plottable, false);
});

test("Arena never enters the combined cost baseline, per-model cost or composite ballots", () => {
  const base = [
    model("a", {
      aa: { score: 9, costTask: 1 },
      vals: { score: 9, costTask: 10 },
      livebench: { score: 9, costTask: 100 },
    }),
    model("b", {
      aa: { score: 5, costTask: 2 },
      vals: { score: 5, costTask: 20 },
      livebench: { score: 5, costTask: 200 },
    }),
  ];
  const withArena = structuredClone(base);
  // 即使脏数据给 Arena 塞了成本，成本基准与几何平均也必须无视它
  withArena[0].representatives.arena = {
    score: 1400,
    costTask: 0.0001,
    voteCount: 4904,
  };
  withArena[1].representatives.arena = { score: 900, costTask: 999 };
  const pb = combinedCostProfile(base);
  const pa = combinedCostProfile(withArena);
  assert.deepEqual(pa.medians, pb.medians);
  assert.equal(pa.sources.includes("arena"), false);
  assert.equal(pa.count, pb.count);
  for (let i = 0; i < 2; i++)
    assert.ok(
      Math.abs(
        combinedCost(base[i], pb).value - combinedCost(withArena[i], pa).value,
      ) < 1e-9,
    );
  const rb = analyzeSmall(base),
    ra = analyzeSmall(withArena);
  assert.deepEqual(
    ra.rows.map((r) => [r.composite, r.cost, r.coverage]),
    rb.rows.map((r) => [r.composite, r.cost, r.coverage]),
  );
});

test("composite CSV carries Arena raw score, votes, interval and publish date", () => {
  const rows = analyzeSmall([
    model("a", {
      aa: { score: 9, costTask: 1 },
      vals: { score: 9, costTask: 1 },
      livebench: { score: 9, costTask: 1 },
      arena: {
        score: 1532.34,
        voteCount: 4904,
        scoreLower: 1500,
        scoreUpper: 1560,
        publishedAt: "2026-10-15",
      },
    }),
  ]).rows;
  const csv = csvExport(rows);
  for (const header of [
    "Arena",
    "Arena配置",
    "Arena投票数",
    "Arena评分区间下限",
    "Arena评分区间上限",
    "Arena发布日期",
  ])
    assert.ok(csv.includes(header), `缺少列 ${header}`);
  assert.ok(csv.includes("1532.34"));
  assert.ok(csv.includes("4904"));
  assert.ok(csv.includes("2026-10-15"));
});

test("source audit restores native source population rather than the shared-source intersection", () => {
  const a = model("a", {
    vals: { name: "A", score: 50, costTask: 2 },
    aa: { score: 1, costTask: 1 },
  });
  const b = model("b", { vals: { name: "B", score: 60, costTask: 1 } });
  const r = sourceAudit([a, b], "a", "vals");
  assert.equal(r.frontier, false);
  assert.deepEqual(r.dominatedBy, ["B"]);
  assert.equal(r.population, 2);
});

test("default two-source cost allows a partial geometric mean but marks its coverage", () => {
  const m = [
    model("full", {
      aa: { score: 10, costTask: 2 },
      vals: { score: 10, costTask: 8 },
      livebench: { score: 10, costTask: 32 },
      modeldial: { score: 10, costTask: 128 },
    }),
    model("two", {
      aa: { score: 20, costTask: 1 },
      vals: { score: 20, costTask: 4 },
    }),
  ];
  const r = analyzeSmall(m);
  assert.equal(r.rows[1].costCoverage, 2);
  assert.ok(Math.abs(r.rows[1].cost - 50) < 1e-8);
  assert.equal(r.rows[1].plottable, true);
  assert.equal(r.rows[1].complete, false);
});

test("an expensive new model cannot evict fully covered models from the frontier", () => {
  const cheap = model("cheap", {
    aa: { score: 50, costTask: 1 },
    vals: { score: 50, costTask: 1 },
    livebench: { score: 50, costTask: 1 },
  });
  const pricey = model("pricey", {
    aa: { score: 90, costTask: 9 },
    vals: { score: 90, costTask: 9 },
    livebench: { score: 90, costTask: 9 },
  });
  const luxury = model("luxury", {
    aa: { score: 99, costTask: 900 },
    vals: { score: 99, costTask: 900 },
    livebench: { score: 99, costTask: 900 },
  });
  const before = new Map(
    analyzeSmall([cheap, pricey]).rows.map((r) => [r.id, r.frontier]),
  );
  for (const row of analyzeSmall([cheap, pricey, luxury]).rows)
    if (before.has(row.id)) assert.equal(row.frontier, before.get(row.id));
});
test("extra source mentions cannot raise an objectively lowest scoring model", () => {
  const full = (score) => ({
    aa: { score, costTask: 1 },
    vals: { score, costTask: 1 },
    livebench: { score, costTask: 1 },
  });
  const models = [
    model("lowest", full(10)),
    model("partial", {
      aa: { score: 20, costTask: 1 },
      vals: { score: 20, costTask: 1 },
    }),
    model("highest", full(30)),
  ];
  const result = analyzeSmall(models, { costSource: "aa" });
  assert.deepEqual(
    result.rows.map((r) => r.winRate),
    [0, 50, 100],
  );
  assert.deepEqual(
    result.rows.map((r) => r.copelandRank),
    [3, 2, 1],
  );
  assert.ok(result.rows[0].composite < result.rows[1].composite);
  assert.ok(result.rows[1].composite < result.rows[2].composite);
  assert.equal(result.btConnected, true);
  assert.equal(Object.hasOwn(result.rows[0], "coverageBonus"), false);
});

test("csv export attaches data time and scoring scope for later review", () => {
  const csv = csvExport(
    [{ name: "a", creator: "x", available: [], representatives: {} }],
    {
      lastRefresh: "2026-10-16T02:05:53.568Z",
      scope: "两榜多数对决 · 至少 2 榜",
    },
  );
  assert.ok(csv.includes("数据时间"));
  assert.ok(csv.includes("2026-10-16T02:05:53.568Z"));
  assert.ok(csv.includes("评分口径"));
  assert.ok(csv.includes("两榜多数对决 · 至少 2 榜"));
});
test("csv export leaves the data time empty instead of throwing on a corrupted timestamp", () => {
  const csv = csvExport(
    [{ name: "a", creator: "x", available: [], representatives: {} }],
    { lastRefresh: "not-a-date" },
  );
  assert.ok(csv.includes("数据时间"));
  assert.ok(!csv.includes("Invalid"));
});

import {
  VALUE_TIER_BOUNDS,
  codingIndices,
  costDollarAnchor,
  valueRanking,
  valueTiers,
} from "../src/analysis.mjs";

test("costDollarAnchor: 可用成本来源中位数的几何平均；不足 2 个来源时返回 null", () => {
  // 合成中位数验 GM 数学；实况锚值随快照漂移，不在单测钉数
  const anchor = costDollarAnchor({
    medians: { aa: 1.576, vals: 3.55, livebench: 0.862, modeldial: 10.477 },
  });
  const expected = Math.exp(
    (Math.log(1.576) + Math.log(3.55) + Math.log(0.862) + Math.log(10.477)) / 4,
  );
  assert.ok(Math.abs(anchor - expected) < 1e-12);
  assert.ok(Math.abs(anchor * 3 - 8) < 0.05);
  // 非有限 / 非正中位数剔除后再计；剩余可用源不足 2 → null
  assert.ok(
    Math.abs(
      costDollarAnchor({
        medians: { aa: 1.5, vals: null, livebench: 0, modeldial: 6 },
      }) - Math.sqrt(1.5 * 6),
    ) < 1e-12,
  );
  assert.equal(
    costDollarAnchor({ medians: { aa: 1.5, vals: null, livebench: 0 } }),
    null,
  );
  assert.equal(costDollarAnchor(undefined), null);
});

test("valueTiers: 预算上限累计分组与推荐——默认上限 [20,100,300]，综合分并列先选低成本再按名称兜底", () => {
  assert.deepEqual(VALUE_TIER_BOUNDS, [20, 100, 300]);
  const available = ["vals", "livebench", "arena", "aa", "modeldial"];
  const rows = [
    {
      id: "cheapTop",
      name: "cheapTop",
      openWeights: true,
      composite: 1000,
      cost: 5,
      available,
    },
    { id: "cheapLow", name: "cheapLow", composite: 900, cost: 9, available },
    // 预算语义：cost=20 纳入 ≤0.2× 与更高预算；cost=100 纳入 ≤1× 及以上预算
    { id: "edgeLow", name: "edgeLow", composite: 950, cost: 20, available },
    { id: "midTop", name: "midTop", composite: 1100, cost: 50, available },
    { id: "edgeMid", name: "edgeMid", composite: 960, cost: 100, available },
    { id: "highTop", name: "highTop", composite: 1200, cost: 150, available },
    { id: "edgeHigh", name: "edgeHigh", composite: 970, cost: 300, available },
    // 全池预算档三模型同分：先选最低成本；同成本时按名称升序兜底
    { id: "globalZeta", name: "zeta", composite: 1300, cost: 400, available },
    { id: "globalAlpha", name: "alpha", composite: 1300, cost: 400, available },
    {
      id: "globalExpensive",
      name: "aaa-expensive",
      composite: 1300,
      cost: 450,
      available,
    },
  ];
  const v = valueTiers(rows);
  // 档名由预算上限派生，含不限预算档
  assert.deepEqual(
    v.tiers.map((t) => t.label),
    ["≤0.2×", "≤1×", "≤3×", "不限预算"],
  );
  assert.deepEqual(
    v.tiers.map((t) => t.count),
    [3, 5, 7, 10],
  );
  assert.deepEqual(
    v.tiers.map((t) => t.champion?.id),
    ["cheapTop", "midTop", "highTop", "globalAlpha"],
  );
  // 冠军即入池行（同一对象）：覆盖榜数与开源标记透传，供卡片行内标注与快筛
  assert.equal(v.tiers[0].champion.covered, 5);
  assert.equal(v.tiers[0].champion.openWeights, true);
  assert.equal(v.rows.length, 10);
  assert.equal(v.excludedCount, 0);
  const paretoIds = new Set(pareto(rows).map((row) => row.id));
  for (const { champion } of v.tiers) {
    assert.ok(
      paretoIds.has(champion.id),
      `${champion.name} must be on the Pareto frontier`,
    );
  }
});

test("valueTiers: 预算上限累计比较，低价高分模型会保留为更高预算的推荐", () => {
  const tiers = valueTiers([
    { id: "deepseek", name: "DeepSeek", composite: 1040, cost: 16 },
    { id: "amazon", name: "Amazon", composite: 1020, cost: 68 },
    { id: "kimi", name: "Kimi", composite: 1052, cost: 110 },
    { id: "premium", name: "Premium", composite: 1100, cost: 350 },
  ]).tiers;
  assert.deepEqual(
    tiers.map((tier) => tier.champion?.id),
    ["deepseek", "deepseek", "kimi", "premium"],
  );
  assert.deepEqual(
    tiers.map((tier) => tier.count),
    [1, 2, 3, 4],
  );
});

test("valueTiers: 空档如实返回 champion=null；预算上限为配置，标签自动派生", () => {
  const rows = [
    { id: "a", name: "a", composite: 1000, cost: 20, available: ["vals"] },
    { id: "b", name: "b", composite: 1100, cost: 400, available: ["vals"] },
  ];
  const v = valueTiers(rows, { bounds: [5, 10] });
  assert.deepEqual(
    v.tiers.map((t) => t.label),
    ["≤0.05×", "≤0.1×", "不限预算"],
  );
  assert.equal(v.tiers[0].champion, null);
  assert.equal(v.tiers[0].count, 0);
  assert.equal(v.tiers[1].champion, null);
  assert.equal(v.tiers[2].count, 2);
  assert.equal(v.tiers[2].champion.id, "b");
});

test("valueTiers: 续排按综合分降序、并列名称兜底、次序不随输入漂移；缺综合分/成本不入榜仅计数披露", () => {
  const available = ["vals", "livebench", "arena", "aa", "modeldial"];
  // 部分覆盖（2 榜）照常入榜不扣分（准入对齐天梯，ADR-0023）；并列组靠名称兜底
  const pool = [
    { id: "top", name: "top", composite: 1300, cost: 100, available },
    {
      id: "partial",
      name: "partial",
      composite: 1400,
      cost: 20,
      available: ["vals", "livebench"],
    },
    { id: "tieBeta", name: "beta", composite: 1000, cost: 100, available },
    { id: "tieAlpha", name: "alpha", composite: 1000, cost: 100, available },
    { id: "mid", name: "mid", composite: 1100, cost: 100, available },
    { id: "noScore", name: "noScore", composite: null, cost: 100, available },
    { id: "noCost", name: "noCost", composite: 1000, cost: null, available },
    { id: "zeroCost", name: "zeroCost", composite: 1000, cost: 0, available },
  ];
  const rankedOf = (order) =>
    valueRanking(valueTiers(order)).ranked.map((r) => r.id);
  // 输入顺序两轮打乱，渲染次序不变（确定性）
  const ids = rankedOf(pool);
  assert.deepEqual(ids, ["partial", "top", "mid", "tieAlpha", "tieBeta"]);
  assert.deepEqual(rankedOf([...pool].reverse()), ids);
  // 缺综合分/成本（含成本为 0）不入榜、不占名次，仅计数披露（ADR-0020 语义）
  const v = valueTiers(pool);
  assert.equal(v.excludedCount, 3);
  assert.equal(v.rows.length, 5);
});

test("valueRanking: 综合视图按综合分降序（ADR-0035 回退键）、并列名称兜底；excludedCount 透传", () => {
  // 原排序键为调整分，随 ADR-0035 单答案层移除——回退键改为综合分降序 + 名称升序
  const available = ["vals", "livebench", "arena"];
  const tiered = valueTiers([
    { id: "a", name: "a", composite: 1200, cost: 100, available },
    { id: "b", name: "b", composite: 1100, cost: 100, available },
    { id: "e1", name: "beta", composite: 1000, cost: 100, available },
    { id: "e2", name: "alpha", composite: 1000, cost: 100, available },
    { id: "noInput", name: "noInput", composite: null, cost: null, available },
  ]);
  const { ranked, excludedCount } = valueRanking(tiered);
  assert.deepEqual(
    ranked.map((r) => r.id),
    ["a", "b", "e2", "e1"],
  );
  assert.equal(excludedCount, 1);
});

test("codingIndices: LiveBench 编程/长程代理/数据分析三轴均分百分位；任一轴缺失即 null", () => {
  const rows = [
    {
      id: "a",
      representatives: {
        livebench: {
          suites: { coding: 90, long_agentic: 70, data_analysis: 80 },
        },
      },
    },
    {
      id: "b",
      representatives: {
        livebench: {
          suites: { coding: 80, long_agentic: 60, data_analysis: 60 },
        },
      },
    },
    {
      // 缺数据分析轴（未实测的后端栈不虚构）→ 整体为 null；browser 轴即使有实测
      // 也不参与编程分（非后端专项，ADR-0022 修订）
      id: "c",
      representatives: {
        livebench: { suites: { coding: 70, long_agentic: 50, browser: 90 } },
      },
    },
    { id: "d", representatives: {} },
  ];
  const m = codingIndices(rows);
  assert.equal(m.get("c"), null);
  assert.equal(m.get("d"), null);
  const ia = m.get("a");
  const ib = m.get("b");
  assert.ok(Number.isFinite(ia) && Number.isFinite(ib));
  assert.ok(ia > ib);
});

test("valueRanking: 编程视图——有编程分者按编程分降序在前，缺失者沉底保持综合序", () => {
  const available = ["vals", "livebench", "arena"];
  const tiered = valueTiers([
    { id: "x", name: "x", composite: 1200, cost: 100, available },
    { id: "y", name: "y", composite: 1100, cost: 100, available },
    { id: "z", name: "z", composite: 1000, cost: 100, available },
    { id: "g", name: "g", composite: null, cost: 100, available },
  ]);
  // z 编程分最高但综合分垫底；y 缺编程分——广度约束下沉底而非消失（ADR-0022）
  const coding = new Map([
    ["x", 80],
    ["z", 90],
  ]);
  const { ranked, excludedCount } = valueRanking(tiered, {
    view: "coding",
    coding,
  });
  assert.deepEqual(
    ranked.map((r) => r.id),
    ["z", "x", "y"],
  );
  // g 无综合分 → 已在 valueTiers 门外，仅计入披露数量
  assert.equal(excludedCount, 1);
  // 综合视图（缺省）不受影响
  const compositeView = valueRanking(tiered);
  assert.deepEqual(
    compositeView.ranked.map((r) => r.id),
    ["x", "y", "z"],
  );
  assert.equal(compositeView.excludedCount, 1);
});
