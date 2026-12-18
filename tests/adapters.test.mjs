import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import readXlsxFile from "read-excel-file/node";
import {
  SOURCE_INFO,
  FETCHERS,
  ARENA_FORMAT,
  aaFlightText,
  aaInlineModels,
  aaIndexVersion,
  parseAA,
  parseArena,
  parseVals,
  parseLivebench,
  parseModelDial,
  parseSuperclue,
  parseOpenCodeGo,
  superclueMonthLabel,
  fetchSuperclue,
} from "../server/adapters.mjs";

// AA 的内联载荷挂在 Flight 文本分片里；分片是 JS 字符串字面量，引号呈转义形态。
// 按真实页面形态拆成多段 push。
function inlineHtml(models, { chunks = 2 } = {}) {
  const flight = '"initialModels":' + JSON.stringify(models);
  const size = Math.ceil(flight.length / chunks);
  const pushes = [];
  for (let i = 0; i < flight.length; i += size)
    pushes.push(
      "<script>self.__next_f.push([1," +
        JSON.stringify(flight.slice(i, i + size)) +
        "])</script>",
    );
  return pushes.join("");
}
function serveAA(html) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url === SOURCE_INFO.aa.url) return new Response(html, { status: 200 });
    throw new Error("测试未预期的请求：" + url);
  };
  return () => {
    globalThis.fetch = original;
  };
}
const filler = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `id-${i}`,
    release: { slug: `model-${i}`, name: `Model ${i}` },
    name: `Model ${i}`,
    shortName: `Model ${i}`,
    deprecated: false,
    isOpenWeights: i % 2 === 0,
    intelligenceIndex: 10 + i * 0.25,
    intelligenceIndexCostPerTask: i % 4 === 0 ? 0.01 * i : "$undefined",
    price1mInputTokens: 1 + i,
    price1mOutputTokens: 2 + i,
    outputSpeed: 100 + i,
    timeToFirstToken: 0.5,
    modelCreatorName: "Creator",
  }));
test("AA index version is recorded because v4.3.2 and v5.0 scores are not comparable", () => {
  assert.equal(
    aaIndexVersion('x"name":"Artificial Analysis Intelligence Index v5.0"y'),
    "Intelligence Index v5.0",
  );
  // 更新日志里的简称「Updated to Intelligence Index v5」不是版本标签
  assert.equal(
    aaIndexVersion('"description":"Updated to Intelligence Index v5"'),
    null,
  );
  assert.equal(aaIndexVersion("<h1>challenge</h1>"), null);
});
test("AA inline ingestion retains full precision, cost, effort and openness", async () => {
  const html =
    '<meta content="Artificial Analysis Intelligence Index v5.0">' +
    inlineHtml([
      ...filler(199),
      {
        id: "legacy-99",
        release: { slug: "legacy-99", name: "Legacy 99" },
        name: "Legacy 99 (max)",
        shortName: null,
        deprecated: true,
        isOpenWeights: true,
        intelligenceIndex: 12.345,
        intelligenceIndexCostPerTask: 0.002,
        price1mInputTokens: "$undefined",
        price1mOutputTokens: "$undefined",
        outputSpeed: 50,
        timeToFirstToken: 1.5,
        modelCreatorName: "Old",
      },
    ]);
  const restore = serveAA(html);
  try {
    const result = await FETCHERS.aa();
    assert.equal(result.rows.length, 200);
    const r = result.rows.find((x) => x.name === "Legacy 99 (max)");
    assert.equal(r.score, 12.345);
    assert.equal(r.costTask, 0.002);
    assert.equal(r.openWeights, true);
    assert.equal(r.deprecated, true);
    // 源站 2026-11-25 起不再披露估算标记：映射保留，字段缺席时恒为 false（ADR-0027）
    assert.equal(r.estimated, false);
    assert.equal(r.priceInput, null);
    assert.equal(r.priceOutput, null);
    assert.equal(r.speed, 50);
    assert.equal(r.latency, 1.5);
    assert.equal(r.creator, "Old");
    assert.equal(r.url, "https://artificialanalysis.ai/models/legacy-99");
    assert.equal(r.configuration, "Legacy 99 (max)");
    // shortName 缺失时回落到 name；isOpenWeights 逐行保留
    assert.equal(result.rows.filter((x) => x.openWeights === false).length, 99);
    assert.equal(result.sourceDate, "Intelligence Index v5.0");
  } finally {
    restore();
  }
});
test("AA flight chunks concatenate across pushes and slicing respects strings", () => {
  const models = [
    ...filler(5),
    // 模型名与厂商名里出现括号、引号与反斜杠：配对切割必须跳过字符串字面量
    {
      id: "tricky",
      release: { slug: "tricky", name: 'Weird ["model"] {} \\ "x"' },
      name: 'Weird ["model"] {} \\ "x"',
      shortName: null,
      deprecated: false,
      isOpenWeights: true,
      intelligenceIndex: 1,
      intelligenceIndexCostPerTask: "$undefined",
      price1mInputTokens: "$undefined",
      price1mOutputTokens: "$undefined",
      outputSpeed: "$undefined",
      timeToFirstToken: "$undefined",
      modelCreatorName: 'C["1"]{\\}',
    },
  ];
  const flight = aaFlightText(inlineHtml(models, { chunks: 3 }));
  assert.deepEqual(aaInlineModels(flight), models);
});
test("AA rejects truncated payloads and payloads missing openness metadata", () => {
  assert.throws(() => parseAA(filler(199)), /不完整/);
  const noFlags = filler(200).map((m, i) =>
    i < 50 ? { ...m, isOpenWeights: undefined } : m,
  );
  assert.throws(() => parseAA(noFlags), /开放权重/);
  assert.throws(() => parseAA("<h1>challenge</h1>"), /模型列表不是数组/);
  // 载荷里混进非对象条目时跳过该行，而不是让 typeof 解引抛 TypeError
  const mixed = [null, undefined, "x", 42, ...filler(200)];
  assert.equal(parseAA(mixed).rows.length, 200);
});
test("AA inline failures fail clearly instead of returning invented data", async () => {
  // 挑战页/壳页：没有 Flight 分片
  assert.throws(
    () => aaFlightText("<h1>challenge</h1>"),
    /找不到 Flight 数据分片/,
  );
  // 分片不是合法字符串字面量
  assert.throws(
    () => aaFlightText('<script>self.__next_f.push([1,"\\x"])</script>'),
    /不是合法字符串字面量/,
  );
  // 没有 initialModels 标记
  assert.throws(() => aaInlineModels('"otherKey":[1]'), /找不到内联模型数据/);
  // 标记后的值不是数组：必须就地报错，而不是 indexOf 向前吞掉后面的无关数组
  assert.throws(
    () => aaInlineModels('"initialModels":null,"other":[1,2]'),
    /initialModels 的值不是数组/,
  );
  // 数组被截断
  const flight = '"initialModels":' + JSON.stringify(filler(200));
  assert.throws(
    () => aaInlineModels(flight.slice(0, flight.length - 30)),
    /数组不完整/,
  );
  // 标记后不是合法 JSON
  assert.throws(() => aaInlineModels('"initialModels":["\\x"]'), /解析失败/);
  // 整条链路在第一步就明确失败
  const restore = serveAA("<h1>challenge</h1>");
  try {
    await assert.rejects(() => FETCHERS.aa(), /找不到 Flight 数据分片/);
  } finally {
    restore();
  }
});
test("Vals model row uses th rather than td and keeps cost separate from token pricing", () => {
  const r = parseVals(
    '<p>Updated 10/13/2026</p><table><thead><tr><th>Rank</th><th>Model</th><th>Accuracy</th><th>Cost / Test</th><th>Input / Output Cost</th><th>Input / Output Tokens</th><th>Duration</th></tr></thead><tbody><tr><td>1</td><th scope="row">New 99</th><td>61.15%</td><td>$3.24</td><td>$2 / $10</td><td>4B / 2M</td><td>12m</td></tr></tbody></table>',
  );
  assert.equal(r.rows[0].name, "New 99");
  assert.equal(r.rows[0].score, 61.15);
  assert.equal(r.rows[0].costTask, 3.24);
  assert.equal(r.rows[0].priceOutput, 10);
  assert.equal(r.rows[0].duration, "12m");
});
test("Vals parses the current six-column table without inventing token prices", () => {
  const r = parseVals(
    '<p>Updated 10/24/2026</p><table><thead><tr><th>Rank</th><th>Model</th><th>Accuracy</th><th>Cost / Test</th><th>Tokens / Test</th><th>Duration / Test</th></tr></thead><tbody><tr><td>1</td><th scope="row">Model A</th><td>70.85%</td><td>$18.70</td><td>78.59m</td><td>1h26m</td></tr><tr><td>2</td><th scope="row">Model B</th><td>0%</td><td>-</td><td>5.95m</td><td>7m27s</td></tr></tbody></table>',
  );
  assert.equal(r.sourceDate, "10/24/2026");
  assert.deepEqual(
    r.rows.map(
      ({ name, score, costTask, priceInput, priceOutput, duration }) => ({
        name,
        score,
        costTask,
        priceInput,
        priceOutput,
        duration,
      }),
    ),
    [
      {
        name: "Model A",
        score: 70.85,
        costTask: 18.7,
        priceInput: null,
        priceOutput: null,
        duration: "1h26m",
      },
      {
        name: "Model B",
        score: 0,
        costTask: null,
        priceInput: null,
        priceOutput: null,
        duration: "7m27s",
      },
    ],
  );
});
test("Vals uses column headers and rejects missing required headers", () => {
  const html =
    '<table><thead><tr><th>Cost / Test</th><th>Duration / Test</th><th>Accuracy</th><th>Model</th></tr></thead><tbody><tr><td>$3.24</td><td>12m</td><td>61.15%</td><th scope="row">New 99</th></tr></tbody></table>';
  const row = parseVals(html).rows[0];
  assert.equal(row.name, "New 99");
  assert.equal(row.score, 61.15);
  assert.equal(row.costTask, 3.24);
  assert.equal(row.duration, "12m");
  assert.throws(() => parseVals(html.replace("Accuracy", "Other")), /结构变化/);
});
const valsHtml = (slugs) =>
  `<table><thead><tr><th>Rank</th><th>Model</th><th>Accuracy</th><th>Cost / Test</th><th>Tokens / Test</th><th>Duration / Test</th></tr></thead><tbody>${slugs.map((slug, i) => `<tr><td>${i + 1}</td><th><a href="/models/${slug}">Model ${i}</a></th><td>50%</td><td>$1</td><td>2m</td><td>3m</td></tr>`).join("")}</tbody></table>`;
const valsComparison = (models) => {
  const props = {
    initialModels: [
      1,
      models.map(({ slug, key, input, output, visible = true }) => [
        0,
        {
          slug: [0, slug],
          full_key: [0, key],
          metadata: [0, { show_cost: [0, visible] }],
          costs_per_million_token: [
            0,
            { input: [0, input], output: [0, output] },
          ],
        },
      ]),
    ],
  };
  const escaped = JSON.stringify(props).replaceAll('"', "&quot;");
  return `<astro-island component-url="/_astro/ModelComparison.test.js" props="${escaped}"></astro-island>`;
};
test("Vals reference prices use precise official values and match model identity", async () => {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    requests.push(url);
    if (url.pathname === "/benchmarks/vals_index")
      return new Response(valsHtml(["lab_a", "lab_b", "lab_c"]));
    if (url.pathname === "/models/lab_c")
      return new Response(
        '<a href="/comparison?modelA=lab%2Finternal-c">Compare Models</a>',
      );
    if (url.pathname === "/comparison") {
      const keys = url.searchParams.get("m");
      if (keys === "lab/internal-c")
        return new Response(
          valsComparison([
            {
              slug: "lab_c",
              key: "lab/internal-c",
              input: 0.075,
              output: 0.25,
            },
          ]),
        );
      return new Response(
        valsComparison([
          {
            slug: "lab_b",
            key: "lab/b",
            input: 99,
            output: 99,
            visible: false,
          },
          { slug: "lab_a", key: "lab/a", input: 0.435, output: 0.87 },
        ]),
      );
    }
    throw new Error("测试未预期的请求：" + url);
  };
  try {
    const result = await FETCHERS.vals();
    assert.equal(result.rows[0].priceInput, 0.435);
    assert.equal(result.rows[0].priceOutput, 0.87);
    assert.match(
      result.rows[0].priceUrl,
      /^https:\/\/www\.vals\.ai\/comparison\?/,
    );
    assert.equal(result.rows[1].priceInput, null);
    assert.equal(result.rows[1].priceOutput, null);
    assert.equal(result.rows[2].priceInput, 0.075);
    assert.equal(result.rows[2].priceOutput, 0.25);
    assert.equal(result.rows[0].costTask, 1);
    assert.ok(requests.some((url) => url.pathname === "/models/lab_c"));
    assert.ok(result.notes.some((note) => note.includes("参考单价")));
  } finally {
    globalThis.fetch = original;
  }
});
test("Vals rejects refresh when the reference price lookup fails", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    return url.pathname === "/benchmarks/vals_index"
      ? new Response(valsHtml(["lab_a"]))
      : new Response("unavailable", { status: 503 });
  };
  try {
    await assert.rejects(() => FETCHERS.vals(), /参考单价.*未能获取/);
  } finally {
    globalThis.fetch = original;
  }
});
test("Vals reports changed price metadata instead of treating it as undisclosed", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/benchmarks/vals_index")
      return new Response(valsHtml(["lab_a"]));
    if (url.pathname === "/comparison")
      return new Response(
        valsComparison([
          { slug: "lab_a", key: "lab/a", input: 1, output: 2 },
        ]).replaceAll("costs_per_million_token", "changed_cost_field"),
      );
    return new Response("<p>missing comparison link</p>");
  };
  try {
    await assert.rejects(() => FETCHERS.vals(), /参考单价.*未能获取/);
  } finally {
    globalThis.fetch = original;
  }
});
test("Vals reference lookups respect the seven-model comparison limit", async () => {
  const original = globalThis.fetch;
  const slugs = Array.from({ length: 8 }, (_, i) => `lab_model-${i}`);
  const batches = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/benchmarks/vals_index")
      return new Response(valsHtml(slugs));
    if (url.pathname === "/comparison") {
      const batch = url.searchParams.get("m").split(",");
      batches.push(batch);
      return new Response(
        valsComparison(
          batch.map((slug) => ({
            slug,
            key: slug.replace("_", "/"),
            input: 0.435,
            output: 0.87,
          })),
        ),
      );
    }
    throw new Error("测试未预期的请求：" + url);
  };
  try {
    const result = await FETCHERS.vals();
    assert.deepEqual(
      batches.map((batch) => batch.length),
      [7, 1],
    );
    assert.equal(result.rows.length, 8);
    assert.ok(result.rows.every((row) => row.priceInput === 0.435));
  } finally {
    globalThis.fetch = original;
  }
});
test("LiveBench correctly distinguishes cost per task from successful-task cost", () => {
  const js =
    'const meta={"new-99":{url:"https://example.com",organization:"New",displayName:"New 99",effort:"max",openweight:!0}}';
  const r = parseLivebench(
    "model,coding,reasoning\nnew-99,50,100\n",
    "model,coding,nq_coding,reasoning,nq_reasoning,input_price_per_million,output_price_per_million\nnew-99,20,10,10,20,1,2\n",
    js,
  ).rows[0];
  assert.equal(r.score, 75);
  assert.equal(r.costTask, 1);
  assert.equal(r.costSuccess, 1 / 0.75);
  assert.equal(r.openWeights, true);
  assert.equal(r.name, "New 99");
});
test("LiveBench configuration label keeps the model name without repeating the effort suffix", () => {
  const js =
    'const meta={"new-99":{organization:"New",displayName:"New 99 (xhigh)",effort:"xhigh"}}';
  const r = parseLivebench("model,coding\nnew-99,50\n", "", js).rows[0];
  assert.equal(r.name, "New 99 (xhigh)");
  assert.equal(r.configuration, "New 99 (xhigh)");
  // 无空格写法（"Name(xhigh)"）同样视为已含档位后缀
  const js2 =
    'const meta={"new-98":{organization:"New",displayName:"New 98(xhigh)",effort:"xhigh"}}';
  const r2 = parseLivebench("model,coding\nnew-98,50\n", "", js2).rows[0];
  assert.equal(r2.configuration, "New 98(xhigh)");
});
// LiveBench 摄取编排：v1 发布文件在 /v1/table_<日期>.csv，v2 在
// /data/<紧凑日期>/table.csv；站点对未命中路径可能返回 SPA 壳（HTTP 200 + HTML），
// 表头校验是唯一拦网。布局与双形态 id 的来历见 docs/adr/0008。
const LB_HOME =
  '<html><head><script src="/static/js/main.test.js"></script></head></html>';
const LB_JS = [
  'const _e=["20261014"];',
  'const Me=e=>e.slice(0,4)+"-"+e.slice(4,6)+"-"+e.slice(6,8);',
  'const Oe=[...["2024-06-24","2026-06-25"].map((e=>({id:e,label:e,gen:"v1"}))),..._e.map((e=>({id:e,label:Me(e),gen:"v2"})))];',
  'const meta={"new-99":{url:"https://example.com",organization:"New",displayName:"New 99",effort:"max",openweight:!0}};',
  'const legacy={"new-99":{url:"https://example.com",organization:"Old",displayName:"Old 99",effort:"low",openweight:!0}};',
  "//# sourceMappingURL=main.test.js.map",
].join("\n");
const LB_MAP = JSON.stringify({
  sources: ["Table/modelLinks.data.js", "v1/Table/modelLinks.js"],
  sourcesContent: [
    `export const modelLinks = ${JSON.stringify({
      "new-99": {
        url: "https://example.com",
        organization: "New",
        displayName: "New 99",
        effort: "max",
        openweight: true,
      },
    })};`,
    'export const modelLinks = {"new-99": {url: "https://example.com", organization: "Old", displayName: "Old 99", effort: "low", openweight: true}, "base": {organization: "Old", variants: [{rawName: "new-99-variant", displayName: "Variant 99"}]}};',
  ],
});
const LB_TABLE = "model,coding,reasoning\nnew-99,50,100\n";
const LB_COST =
  "model,coding,nq_coding,reasoning,nq_reasoning,input_price_per_million,output_price_per_million\nnew-99,20,10,10,20,1,2\n";
const LB_SPA = "<!doctype html><title>livebench.ai</title>";
// routes 登记 pathname → 响应体；未登记的路径一律 404（源站对缺失文件的行为）。
// getText 只接受 2xx，404 即抛错被摄取层捕获后继续探测下一个布局。
function serveLivebench(routes) {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(
      typeof input === "string" ? input : String(input?.url ?? input),
    );
    seen.push(url.pathname);
    const hit =
      routes[url.pathname] ??
      (url.pathname === "/static/js/main.test.js.map" ? LB_MAP : undefined);
    return hit === undefined
      ? new Response("", { status: 404 })
      : new Response(hit, { status: 200 });
  };
  return { seen, restore: () => (globalThis.fetch = original) };
}
test("LiveBench ingestion picks the newest release across v1/v2 id forms and layouts", async () => {
  const { seen, restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    "/data/20261014/table.csv": LB_TABLE,
    "/data/20261014/cost.csv": LB_COST,
  });
  try {
    const r = await FETCHERS.livebench();
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0].name, "New 99");
    assert.equal(r.rows[0].configuration, "New 99 (max)");
    assert.equal(r.sourceDate, "2026-10-14");
    assert.equal(r.releaseKey, "20261014");
    assert.equal(seen[0], "/");
    assert.ok(seen.includes("/static/js/main.test.js"));
    // 最新发布首发命中：不再继续探测旧布局
    assert.equal(seen.filter((p) => p.includes("table")).length, 1);
  } finally {
    restore();
  }
});
test("LiveBench ingestion falls back from v2 layout to v1 layout for older releases", async () => {
  const { seen, restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    "/v1/table_2026_06_25.csv": LB_TABLE,
    "/v1/cost_2026_06_25.csv": LB_COST,
  });
  try {
    const r = await FETCHERS.livebench();
    assert.equal(r.sourceDate, "2026-06-25");
    assert.equal(r.releaseKey, "2026-06-25");
    assert.equal(r.rows[0].name, "Old 99");
    assert.equal(r.rows[0].configuration, "Old 99 (low)");
    assert.ok(
      seen.indexOf("/data/20261014/table.csv") <
        seen.indexOf("/v1/table_2026_06_25.csv"),
    );
  } finally {
    restore();
  }
});
test("LiveBench v1 leaves unsupported nested variant metadata unknown", async () => {
  const { restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    "/v1/table_2026_06_25.csv":
      "model,coding,reasoning\nnew-99-variant,50,100\n",
  });
  try {
    const row = (await FETCHERS.livebench()).rows[0];
    assert.equal(row.name, "new-99-variant");
    assert.equal(row.configuration, "new-99-variant");
    assert.equal(row.openWeights, null);
  } finally {
    restore();
  }
});
test("LiveBench refuses ambiguous metadata if the matching source map is invalid", async () => {
  const { restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    "/static/js/main.test.js.map": "not a source map",
    "/data/20261014/table.csv": LB_TABLE,
  });
  try {
    await assert.rejects(() => FETCHERS.livebench(), /LiveBench.*元数据/);
  } finally {
    restore();
  }
});
test("LiveBench rejects a nonempty registry whose model metadata disappeared", async () => {
  const { restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    "/static/js/main.test.js.map": JSON.stringify({
      sources: ["Table/modelLinks.data.js"],
      sourcesContent: ['export const modelLinks = {"new-99": null};'],
    }),
    "/data/20261014/table.csv": LB_TABLE,
  });
  try {
    await assert.rejects(() => FETCHERS.livebench(), /LiveBench.*元数据/);
  } finally {
    restore();
  }
});
test("LiveBench ingestion still accepts the pre-migration root layout", async () => {
  const { restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    "/table_2026_06_25.csv": LB_TABLE,
    "/cost_2026_06_25.csv": LB_COST,
  });
  try {
    const r = await FETCHERS.livebench();
    assert.equal(r.sourceDate, "2026-06-25");
    assert.equal(r.rows.length, 1);
  } finally {
    restore();
  }
});
test("LiveBench ingestion rejects SPA shell responses instead of parsing them as data", async () => {
  const { seen, restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    // v2 布局返回 200 但内容是 SPA 壳：必须跳过并落到 v1 真实数据
    "/data/20261014/table.csv": LB_SPA,
    "/v1/table_2026_06_25.csv": LB_TABLE,
  });
  try {
    const r = await FETCHERS.livebench();
    assert.equal(r.sourceDate, "2026-06-25");
    assert.equal(r.rows[0].score, 75);
    assert.ok(seen.includes("/data/20261014/table.csv"));
  } finally {
    restore();
  }
});
test("LiveBench ingestion treats an HTML-shell cost file as missing, not as costs", async () => {
  const { restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
    "/data/20261014/table.csv": LB_TABLE,
    "/data/20261014/cost.csv": LB_SPA,
  });
  try {
    const r = await FETCHERS.livebench();
    assert.equal(r.rows[0].costTask, null);
    assert.equal(r.rows[0].priceInput, null);
    assert.equal(r.rows[0].priceOutput, null);
    assert.equal(r.rows[0].score, 75);
  } finally {
    restore();
  }
});
test("LiveBench ingestion failures name the broken contract instead of inventing data", async () => {
  const { restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": LB_JS,
  });
  try {
    await assert.rejects(() => FETCHERS.livebench(), /发布文件未找到/);
  } finally {
    restore();
  }
  const noList = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js": "console.log('no releases here')",
  });
  try {
    await assert.rejects(() => FETCHERS.livebench(), /发布列表未找到/);
  } finally {
    noList.restore();
  }
  const noScript = serveLivebench({ "/": "<html><p>改版了</p></html>" });
  try {
    await assert.rejects(() => FETCHERS.livebench(), /入口脚本位置变化/);
  } finally {
    noScript.restore();
  }
});
test("parser structure drift fails clearly instead of returning invented data", () => {
  assert.throws(() => parseVals("<h1>new</h1>"), /结构变化/);
});
test("AA missing-value sentinels become null instead of invalid prices", () => {
  const r = parseAA([
    ...filler(199),
    {
      name: "Missing costs",
      isOpenWeights: true,
      intelligenceIndex: 10,
      intelligenceIndexCostPerTask: "$undefined",
      price1mInputTokens: "$undefined",
      price1mOutputTokens: "$undefined",
    },
  ]).rows.at(-1);
  assert.equal(r.costTask, null);
  assert.equal(r.priceInput, null);
  assert.equal(r.priceOutput, null);
  // release 缺失时链接回落榜单页，不拼 /models/undefined 死链
  assert.equal(r.url, SOURCE_INFO.aa.url);
});

test("LiveBench retains a source release label distinct from the file key", async () => {
  const { restore } = serveLivebench({
    "/": LB_HOME,
    "/static/js/main.test.js":
      LB_JS + '\nconst labels={"2026-06-25":"2026-06-26"};',
    "/v1/table_2026_06_25.csv": LB_TABLE,
  });
  try {
    const result = await FETCHERS.livebench();
    assert.equal(result.releaseKey, "2026-06-25");
    assert.equal(result.sourceDate, "2026-06-26");
  } finally {
    restore();
  }
});

// Arena 单文件 Parquet 的记录形状（2026-10-15 实测）：
// model_name / organization / license / rating / rating_lower / rating_upper /
// vote_count / category / leaderboard_publish_date。
const arenaRow = (over = {}) => ({
  model_name: "Gemini 4 Argon (High)",
  organization: "google",
  license: "proprietary",
  rating: 1532.3375436695164,
  rating_lower: 1500,
  rating_upper: 1560,
  vote_count: 4904,
  category: "overall",
  leaderboard_publish_date: "2026-10-15",
  ...over,
});
test("Arena ingestion keeps the overall split with raw rating, votes, interval and date", () => {
  const r = parseArena([
    arenaRow(),
    arenaRow({
      model_name: "Llama 4 Maverick",
      organization: "meta",
      license: "Llama 4 Community License",
      rating: 0,
      rating_lower: -5,
      rating_upper: 5,
      vote_count: 0,
    }),
    arenaRow({ model_name: "Coder 1", category: "webdev" }),
  ]);
  assert.equal(r.rows.length, 2);
  assert.equal(r.ingestFormat, ARENA_FORMAT);
  assert.equal(r.sourceDate, "2026-10-15");
  const g = r.rows[0];
  assert.equal(g.rawId, "Gemini 4 Argon (High)");
  assert.equal(g.name, "Gemini 4 Argon (High)");
  assert.equal(g.configuration, "Gemini 4 Argon (High)");
  assert.equal(g.creator, "Google");
  assert.equal(g.score, 1532.3375436695164);
  assert.equal(g.voteCount, 4904);
  assert.equal(g.scoreLower, 1500);
  assert.equal(g.scoreUpper, 1560);
  assert.equal(g.publishedAt, "2026-10-15");
  assert.equal(g.openWeights, false);
  assert.equal(g.costTask, null);
  assert.equal(g.url, SOURCE_INFO.arena.url);
  // 零分与零票按有限数接纳；区间允许跨零；已知开源许可证识别为开放权重
  const l = r.rows[1];
  assert.equal(l.score, 0);
  assert.equal(l.voteCount, 0);
  assert.equal(l.scoreLower, -5);
  assert.equal(l.openWeights, true);
  assert.equal(l.creator, "Meta");
});
test("Arena accepts negative ratings and unknown licenses without inventing openness", () => {
  const r = parseArena([
    arenaRow({
      model_name: "Old Model",
      organization: "mystery-lab",
      license: null,
      rating: -3.5,
      rating_lower: -10,
      rating_upper: 3,
      vote_count: 120,
    }),
    // 真实快照存在 50 条 organization 为空串的记录，不能让空串穿透为空 creator
    arenaRow({ model_name: "Blank Org", organization: "" }),
  ]);
  assert.equal(r.rows[0].score, -3.5);
  assert.equal(r.rows[0].creator, "mystery-lab");
  assert.equal(r.rows[1].creator, "未披露");
  assert.equal(r.rows[0].openWeights, null);
});
test("Arena rejects missing overall split and mixed publish dates", () => {
  assert.throws(() => parseArena("nope"), /模型列表不是数组/);
  assert.throws(
    () => parseArena([arenaRow({ category: "webdev" })]),
    /缺少文本 overall 总榜/,
  );
  assert.throws(
    () =>
      parseArena([
        arenaRow(),
        arenaRow({
          model_name: "Other",
          leaderboard_publish_date: "2026-10-08",
        }),
      ]),
    /发布日期不一致/,
  );
});
test("Arena same-name duplicates resolve to the most-voted row (ADR-0034)", () => {
  // 同名不同票：保留票数多的既有聚合行，丢弃刚播种的新行（不按分取——新行常虚高）
  const r = parseArena([
    arenaRow({
      model_name: "Qwen3.8-27B",
      rating: 1443.14,
      rating_lower: 1418.7,
      rating_upper: 1467.6,
      vote_count: 562,
    }),
    arenaRow({
      model_name: "Qwen3.8-27B",
      rating: 1437.79,
      vote_count: 41107,
      rating_lower: 1433,
      rating_upper: 1442,
    }),
    arenaRow({ model_name: "Solo" }),
  ]);
  assert.equal(r.rows.length, 2);
  const q = r.rows.find((x) => x.rawId === "Qwen3.8-27B");
  assert.equal(q.score, 1437.79);
  assert.equal(q.voteCount, 41107);
  // 去重显式留痕：notes 追加一条，不是静默选择
  assert.ok(r.notes.at(-1).includes("票数最多"));
  // 同名同票并列：取先出现者，去重为 1 行
  const tie = parseArena([arenaRow(), arenaRow()]);
  assert.equal(tie.rows.length, 1);
  assert.ok(tie.notes.at(-1).includes("票数最多"));
  // 同名但发布日期不同：仍整体拒绝（混合快照红线不变，去重不越权）
  assert.throws(
    () =>
      parseArena([
        arenaRow({ model_name: "Dup", vote_count: 10 }),
        arenaRow({
          model_name: "Dup",
          vote_count: 500,
          leaderboard_publish_date: "2026-10-08",
        }),
      ]),
    /发布日期不一致/,
  );
  // 重复组里混入无效行：有效性校验先于去重，照旧拒绝
  assert.throws(
    () =>
      parseArena([
        arenaRow({ model_name: "Dup" }),
        arenaRow({ model_name: "Dup", rating: Number.NaN }),
      ]),
    /无效的模型、评分、票数、区间或发布日期/,
  );
});
test("Arena rejects invalid names, ratings, intervals, votes and dates instead of clipping them", () => {
  const bad = (over) => () => parseArena([arenaRow(over)]);
  const invalid = /无效的模型、评分、票数、区间或发布日期/;
  assert.throws(bad({ model_name: "  " }), invalid);
  assert.throws(bad({ model_name: null }), invalid);
  assert.throws(bad({ rating: Number.NaN }), invalid);
  assert.throws(bad({ rating: undefined }), invalid);
  assert.throws(bad({ rating_lower: 1600 }), invalid);
  assert.throws(bad({ rating_upper: 1500 }), invalid);
  assert.throws(bad({ rating_lower: "1500" }), invalid);
  assert.throws(bad({ vote_count: -1 }), invalid);
  assert.throws(bad({ vote_count: Number.NaN }), invalid);
  assert.throws(bad({ leaderboard_publish_date: "2026/10/15" }), invalid);
  assert.throws(bad({ leaderboard_publish_date: "2026-02-30" }), invalid);
  assert.throws(bad({ leaderboard_publish_date: "Oct 15, 2026" }), invalid);
});
test("Arena download failures and corrupted files fail clearly instead of inventing rows", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    await assert.rejects(() => FETCHERS.arena(), /HTTP 404/);
  } finally {
    globalThis.fetch = original;
  }
  // 非 Parquet 字节（HTML 错误页伪装 200）必须在解码层失败，不能产出部分数据
  globalThis.fetch = async () =>
    new Response("<!doctype html><title>Unexpected</title>", { status: 200 });
  try {
    await assert.rejects(() => FETCHERS.arena());
  } finally {
    globalThis.fetch = original;
  }
});

// ModelDial：站点 Coding 榜的客户端数据源是 overview.json，分数直接采信
// 源站公布的 overall_score；未发布模型与 bot 条目必须剔掉。
const modelDialDoc = (overrides = {}) => ({
  displayNames: { "anthropic/claude-fable-5.2": "Claude Fable 5.2" },
  hiddenModelIds: ["union-alpha", "qwen4-max-preview"],
  ...(overrides.metrics ? { metrics: overrides.metrics } : {}),
  snapshot: {
    published_at: "2026-11-23T08:34:44.710Z",
    batch_id: "overall-abc",
    entries: [
      {
        model_id: "anthropic/claude-fable-5.2",
        candidate_id: "Claude:claude-fable-5.2:xhigh",
        reasoning_effort: "xhigh",
        backend_score: 60,
        frontend_score: 40,
        knowledge_score: 80,
        aesthetic_score: 90,
        maintainability_score: 70,
        overall_score: 68,
      },
      // 同模型另一档位，分数更低 → 应被最高分配置顶掉
      {
        model_id: "anthropic/claude-fable-5.2",
        candidate_id: "Claude:claude-fable-5.2:low",
        reasoning_effort: "low",
        backend_score: 30,
        frontend_score: 20,
        knowledge_score: 40,
        aesthetic_score: 50,
        maintainability_score: 30,
        overall_score: 34,
      },
      // 未发布模型，站点自己也藏着 → 不入榜
      {
        model_id: "union-alpha",
        candidate_id: "opencode:union-alpha:default",
        backend_score: 99,
        frontend_score: 99,
        knowledge_score: 99,
        aesthetic_score: 99,
        maintainability_score: 99,
        overall_score: 99,
      },
      // 外部产品（bot）评估，不是模型 → 不入榜
      {
        model_id: "dot",
        product_kind: "bot",
        backend_score: 99,
        frontend_score: 99,
        knowledge_score: 99,
        aesthetic_score: 99,
        maintainability_score: 99,
        overall_score: 99,
      },
      ...(overrides.extraEntries ?? []),
    ],
  },
});

test("ModelDial: 直接采信源站总分，每模型只留最高分配置", () => {
  const r = parseModelDial(modelDialDoc());
  assert.equal(r.rows.length, 1);
  const row = r.rows[0];
  assert.equal(row.name, "Claude Fable 5.2");
  assert.equal(row.configuration, "xhigh");
  assert.equal(row.source, "modeldial");
  assert.equal(row.score, 68);
  assert.equal(r.sourceDate, "2026-11-23");
  assert.equal(r.releaseKey, "overall-abc");
});

test("ModelDial: 缺轴但有源站总分照样保留，无源站总分的条目跳过", () => {
  // Step 5 的 knowledge_score 为 null，但源站仍公布三大维度总评 55.08；
  // 不能因为缺一个轴就把整条删掉。
  const nullAxis = modelDialDoc();
  nullAxis.snapshot.entries[0].maintainability_score = null;
  nullAxis.snapshot.entries[0].overall_score = 55.08;
  const kept = parseModelDial(nullAxis);
  assert.equal(kept.rows.length, 1);
  assert.equal(kept.rows[0].configuration, "xhigh");
  assert.equal(kept.rows[0].score, 55.08);
  // 完整五轴但没有源站总分的条目也不替它补算
  const noOverall = modelDialDoc({
    extraEntries: [
      {
        model_id: "meta/llama-5-70b",
        candidate_id: "openrouter:meta/llama-5-70b:default",
        backend_score: 50,
        frontend_score: 50,
        knowledge_score: 50,
        aesthetic_score: 50,
        maintainability_score: 50,
      },
    ],
  });
  assert.deepEqual(
    parseModelDial(noOverall).rows.map((row) => row.name),
    ["Claude Fable 5.2"],
  );
  const noEntries = modelDialDoc();
  delete noEntries.snapshot.entries;
  assert.throws(() => parseModelDial(noEntries), /ModelDial/);
  const allUnscored = modelDialDoc();
  for (const entry of allUnscored.snapshot.entries) delete entry.overall_score;
  assert.throws(() => parseModelDial(allUnscored), /没有可排名条目/);
});

test("ModelDial: 新 route 顶掉旧 route 的条目仍按最高分取，且不会重复计入", () => {
  const doc = modelDialDoc({
    extraEntries: [
      {
        model_id: "google/gemini-4-neon",
        candidate_id: "openrouter:google/gemini-4-neon:high",
        reasoning_effort: "high",
        listing_replaces: "piax-web:gemini-4-neon:high",
        backend_score: 50,
        frontend_score: 50,
        knowledge_score: 50,
        aesthetic_score: 50,
        maintainability_score: 50,
        overall_score: 50,
      },
      // 被顶掉的旧 route：即使分数更高也不算数
      {
        model_id: "google/gemini-4-neon",
        candidate_id: "piax-web:gemini-4-neon:high",
        reasoning_effort: "high",
        backend_score: 99,
        frontend_score: 99,
        knowledge_score: 99,
        aesthetic_score: 99,
        maintainability_score: 99,
        overall_score: 99,
      },
    ],
  });
  const r = parseModelDial(doc);
  assert.deepEqual(r.rows.map((x) => x.name).sort(), [
    "Claude Fable 5.2",
    "google/gemini-4-neon",
  ]);
  // 新 route 的 50 分胜出，旧 route 的 99 分被 listing_replaces 挡掉
  assert.equal(r.rows.find((x) => x.name === "google/gemini-4-neon").score, 50);
});

test("ModelDial: hiddenModelIds 混放两种形态，按 model_id 与 candidate_id 都要挡住", () => {
  // 站点那份清单里既有裸 model_id，也有带 route 前缀的 candidate_id 长 id，
  // 只匹配一种会漏掉未发布模型。
  const doc = modelDialDoc({
    extraEntries: [
      {
        model_id: "nvidia/nemotron-3-ultra-550b-a55b",
        candidate_id:
          "openrouter-opus55:nvidia/nemotron-3-ultra-550b-a55b:free:default",
        backend_score: 99,
        frontend_score: 99,
        knowledge_score: 99,
        aesthetic_score: 99,
        maintainability_score: 99,
        overall_score: 99,
      },
    ],
  });
  doc.hiddenModelIds = [
    ...doc.hiddenModelIds,
    "openrouter-opus55:nvidia/nemotron-3-ultra-550b-a55b:free:default",
  ];
  assert.deepEqual(
    parseModelDial(doc).rows.map((x) => x.name),
    ["Claude Fable 5.2"],
  );
});

// SuperCLUE：月更公开 xlsx，地址月份写死在站方前端构建产物里且旧月即删。
// 只读「模型名称/总分」两列——分轴列站方每月可能变更，不是稳定契约（ADR-0028）。
test("SuperCLUE: 只读模型名称/总分两列，忽略分轴列与补白行", () => {
  const data = [
    ["排名", "模型名称", "机构", "总分", "智能体编程", "超长上下文"],
    ["-", "Gemini-4-Argon", "Google", 73.62, 65.38, 95.63],
    [1, "Qwen4-Max", "阿里巴巴", 61.61, 57.69, 77.8],
    [2, "Kimi-K3.1-Pro", "月之暗面", 61.46, 57.69, 87.25],
    [3, "Hy4", "腾讯", 61.01, 57.69, 88.86],
    [4, "DeepSeek-V4.1-Flash-1017", "深度求索", 58.95, 65.38, 66.25],
    [5, "GLM-5.3", "智谱AI", 50.66, 53.85, 77.6],
    ["-", "Grok-4.7", "xAI", 49.66, 50, 30.17],
    [6, "GLM-5.3-Flash", "智谱AI", 47.18, 50, 57.61],
    [7, "Qwen3.8-Max-0902", "阿里巴巴", 43.22, 42.31, 44.38],
    [8, "MiniMax M3.1-Flash", "稀宇科技", 41.35, 46.15, 51.86],
    [9, "Step-5-Preview", "阶跃星辰", 41.23, 46.15, 49.39],
    [10, "MiMo-V2.6-Flash", "小米集团", 36.4, 42.31, 35.74],
    [null, null, null, null, null, null],
    [11, "LongCat-2.5-Preview", "美团", 39.59, 42.31, 42.14],
  ];
  const r = parseSuperclue(data, "2026年11月");
  assert.equal(r.rows.length, 13);
  // 补白行被跳过，前后行原序保留
  assert.equal(r.rows[2].name, "Kimi-K3.1-Pro");
  assert.equal(r.rows[12].name, "LongCat-2.5-Preview");
  assert.deepEqual(r.rows[0], {
    name: "Gemini-4-Argon",
    score: 73.62,
    url: SOURCE_INFO.superclue.url,
    source: "superclue",
  });
  assert.equal(r.sourceDate, "2026-11");
  assert.equal(r.releaseKey, "2026年11月");
});

test("SuperCLUE: 表头漂移、缺名缺分与半截载荷必须报错，不静默造数据", () => {
  assert.throws(
    () => parseSuperclue([["排名", "模型", "总分"]], "2026年11月"),
    /表头/,
  );
  assert.throws(
    () =>
      parseSuperclue(
        [
          ["模型名称", "总分"],
          ["A", "不是数字"],
        ],
        "2026年11月",
      ),
    /总分不是数字/,
  );
  assert.throws(
    () =>
      parseSuperclue(
        [
          ["模型名称", "总分"],
          [null, 5],
        ],
        "2026年11月",
      ),
    /无模型名称/,
  );
  // 有效行数低于下限：两列都在但只剩一条，视同半截载荷
  assert.throws(
    () =>
      parseSuperclue(
        [
          ["模型名称", "总分"],
          ["A", 1],
        ],
        "2026年11月",
      ),
    /半截载荷/,
  );
});

test("SuperCLUE: 月份标签与跨年回退", () => {
  assert.equal(superclueMonthLabel(new Date(2026, 10, 26)), "2026年11月");
  assert.equal(superclueMonthLabel(new Date(2026, 10, 26), -1), "2026年10月");
  assert.equal(superclueMonthLabel(new Date(2027, 0, 5), -1), "2026年12月");
});

test("SuperCLUE: 真实 xlsx 夹具经解析库读到总分列并过解析器", async () => {
  const sheets = await readXlsxFile(
    fileURLToPath(new URL("./fixtures/superclue-board.xlsx", import.meta.url)),
  );
  const data = sheets.find((s) => s.sheet === "总排行榜")?.data;
  const r = parseSuperclue(data, "2026年11月");
  assert.equal(r.rows.length, 14);
  assert.ok(r.rows.every((row) => row.name && Number.isFinite(row.score)));
  assert.ok(r.rows.some((row) => row.name === "Gemini-4-Argon"));
});

test("ModelDial: 成本跟随最高分完整配置的路由，缺失时留空（ADR-0029）", () => {
  const doc = modelDialDoc({
    metrics: {
      "Claude:claude-fable-5.2:xhigh": {
        backend: { estimated_api_cost_usd: 22.3 },
      },
      "Claude:claude-fable-5.2:low": {
        backend: { estimated_api_cost_usd: 1.2 },
      },
    },
  });
  const r = parseModelDial(doc);
  // 取最高分路由（xhigh）的成本，不取最便宜的
  assert.equal(r.rows[0].costTask, 22.3);
  // 无 metrics 时成本留空，不造数
  const bare = parseModelDial(modelDialDoc());
  assert.equal(bare.rows[0].costTask, null);
});

test("SuperCLUE: 当月文件未上线时回退上一月，sourceDate 如实记录命中月份", async () => {
  const realFetch = global.fetch;
  const requested = [];
  const fixtureBytes = await readFile(
    fileURLToPath(new URL("./fixtures/superclue-board.xlsx", import.meta.url)),
  );
  // 模拟站方月初尚未部署当月文件：当月 404、上月命中。
  global.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).includes("2027%E5%B9%B41%E6%9C%88"))
      return {
        ok: false,
        status: 404,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () =>
        fixtureBytes.buffer.slice(
          fixtureBytes.byteOffset,
          fixtureBytes.byteOffset + fixtureBytes.byteLength,
        ),
    };
  };
  try {
    const r = await fetchSuperclue(new Date(2027, 0, 5));
    assert.deepEqual(requested.length, 2, "当月与上月各请求一次");
    assert.match(requested[0], /2027%E5%B9%B41%E6%9C%88/);
    assert.match(requested[1], /2026%E5%B9%B412%E6%9C%88/);
    assert.equal(r.sourceDate, "2026-12");
    assert.equal(r.releaseKey, "2026年12月");
    assert.ok(r.rows.length >= 12);
  } finally {
    global.fetch = realFetch;
  }
});

test("OpenCode Go parses only chat models and preserves missing monthly quota", () => {
  const payload = {
    object: "list",
    data: [
      ...Array.from({ length: 5 }, (_, i) => ({
        type: "chat",
        id: `vendor/model-${i}`,
        name: `Model ${i}`,
        canonical_id: `canonical-${i}`,
        go: { monthly_usage: i === 0 ? null : { go: i === 1 ? null : 20 + i } },
      })),
      { type: "embedding", id: "vendor/embed", name: "Embedding" },
    ],
  };
  const result = parseOpenCodeGo(payload);
  assert.equal(result.rows.length, 5);
  assert.equal(result.rows[0].monthlyUsageGo, null);
  assert.equal(result.rows[1].monthlyUsageGo, null);
  assert.equal(result.rows[2].monthlyUsageGo, 22);
  assert.equal(result.rows[0].canonicalId, "canonical-0");
  assert.equal(result.rows[0].url, SOURCE_INFO.opencodego.url);
  assert.throws(
    () => parseOpenCodeGo({ object: "list", data: payload.data.slice(0, 4) }),
    /不足 5 个/,
  );
  const missingMonthlyUsage = structuredClone(payload);
  delete missingMonthlyUsage.data[2].go.monthly_usage;
  assert.throws(
    () => parseOpenCodeGo(missingMonthlyUsage),
    /缺少 monthly_usage/,
  );
  const missingGoQuota = structuredClone(payload);
  missingGoQuota.data[2].go.monthly_usage = {};
  assert.throws(() => parseOpenCodeGo(missingGoQuota), /缺少 Go 额度字段/);
  const invalidQuota = structuredClone(payload);
  invalidQuota.data[2].go.monthly_usage.go = -1;
  assert.throws(() => parseOpenCodeGo(invalidQuota), /非负数/);
});

test("OpenCode Go fetcher reads the public catalog endpoint", async () => {
  const originalFetch = globalThis.fetch;
  const payload = {
    object: "list",
    data: Array.from({ length: 5 }, (_, i) => ({
      type: "chat",
      id: `catalog/model-${i}`,
      name: `Catalog Model ${i}`,
      go: { monthly_usage: { go: 100 } },
    })),
  };
  let requestedUrl;
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  try {
    const result = await FETCHERS.opencodego();
    assert.equal(requestedUrl, SOURCE_INFO.opencodego.url);
    assert.equal(result.rows.length, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
