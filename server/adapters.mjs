import { parquetReadObjects } from "hyparquet";
import { licenseState } from "./identity.mjs";
import * as cheerio from "cheerio";
import { parse } from "csv-parse/sync";
import readXlsxFile from "read-excel-file/node";
import { SOURCE_NAMES } from "../shared/sources.mjs";
// 展示名从 shared/sources.mjs 派生，只有 url 与口径说明按源各写一份。
export const SOURCE_INFO = {
  arena: {
    url: "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset",
    metric: "Text Overall · 人类盲测偏好",
  },
  aa: {
    url: "https://artificialanalysis.ai/leaderboards/models",
    metric: "Intelligence Index · 任务能力",
  },
  vals: {
    url: "https://www.vals.ai/benchmarks/vals_index",
    metric: "Vals Index · 经济任务",
  },
  livebench: {
    url: "https://livebench.ai/",
    metric: "分类等权均分",
  },
  modeldial: {
    url: "https://modeldial.com/en/leaderboard/coding",
    metric: "Coding Overall · 工程能力",
  },
  superclue: {
    url: "https://www.superclueai.com/homepage",
    metric: "通用中文测评总分",
  },
  opencodego: {
    url: "https://opencode.ai/inference/go/v1/models",
    metric: "Go 单模型月 API 标价额度；不含能力评分",
    catalogOnly: true,
  },
};
// 兜底与 src/presentation.mjs 对齐：新增来源漏配 SOURCE_NAMES 时退回 id，
// 不至于让前端卡片标题变成空白。
for (const [source, info] of Object.entries(SOURCE_INFO))
  info.name = SOURCE_NAMES[source] ?? source;
const number = (s) => {
  const m = String(s ?? "")
    .replaceAll(",", "")
    .match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
};
const prices = (s) =>
  [...String(s).matchAll(/\$([\d.]+)/g)].map((m) => Number(m[1]));
// 每次 HTTP 请求最多 45 秒；超时、网络错误和临时服务端错误只重试一次。
// 把响应体读取放在重试范围内，避免只拿到响应头后下载卡住却无法重试。
const SOURCE_TIMEOUT = 45000;
const SOURCE_RETRY_DELAY = 1000;
function isRetryableSourceError(error) {
  return (
    error instanceof TypeError ||
    error?.name === "AbortError" ||
    error?.name === "TimeoutError" ||
    error?.status === 408 ||
    error?.status === 425 ||
    error?.status === 429 ||
    error?.status >= 500
  );
}
async function requestSource(
  url,
  timeout = SOURCE_TIMEOUT,
  accept = "*/*",
  readBody,
  retry = true,
) {
  const attempts = retry ? 2 : 1;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeout),
        headers: {
          "User-Agent": "ModelFrontier/1.0 (personal local leaderboard reader)",
          Accept: accept,
        },
      });
      if (!response.ok) {
        const error = new Error(`源站返回 HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return await readBody(response);
    } catch (error) {
      if (attempt + 1 >= attempts || !isRetryableSourceError(error))
        throw error;
      await new Promise((resolve) => setTimeout(resolve, SOURCE_RETRY_DELAY));
    }
  }
}
export async function getText(url, timeout = SOURCE_TIMEOUT, retry = true) {
  return requestSource(
    url,
    timeout,
    "text/html,application/json,text/csv,*/*",
    (response) => response.text(),
    retry,
  );
}
// AA 2026-11-25 起撤掉 manifest 加密文件通道（/data/*.txt 全部 404），当前榜全部配置
// 回到页面 Flight 内联：self.__next_f.push 分片拼出载荷文本，模型数组挂在组件参数
// initialModels 上。分片是 JS 字符串字面量，引号在原始 HTML 里呈转义形态。
// 见 docs/adr/0027（取代 0006 的加密链路）。
const FLIGHT_CHUNK_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
const AA_MODELS_MARK = '"initialModels":';
// 内联载荷只含当前榜配置（2026-11-25 实测 290 条），历史条目与估算标记源站不再提供。
// 下限 200 兜底拦截半截载荷；更深的收缩属源站口径变化，走 ADR 流程而非静默放行。
const AA_MIN_ROWS = 200;
const AA_OPEN_FLAG_RATIO = 0.9;
// 指数版本决定分数口径：v4.3.2 与 v5.0 的基准集不同，跨版本不可比。匹配带全称的标题
// 形式，避开更新日志里 "Updated to Intelligence Index v5" 的简称。
const AA_INDEX_VERSION_RE =
  /Artificial Analysis Intelligence Index v(\d+(?:\.\d+)?)/;
export function aaIndexVersion(html) {
  const version = AA_INDEX_VERSION_RE.exec(String(html))?.[1];
  return version ? `Intelligence Index v${version}` : null;
}
// 拼接全部 Flight 文本分片。分片是 JS 字符串字面量，JSON.parse 恰好能还原其转义。
export function aaFlightText(html) {
  let text = "";
  for (const m of String(html).matchAll(FLIGHT_CHUNK_RE)) {
    try {
      text += JSON.parse(m[1]);
    } catch {
      throw new Error("AA 页面结构变化：Flight 分片不是合法字符串字面量");
    }
  }
  if (!text) throw new Error("AA 页面结构变化：找不到 Flight 数据分片");
  return text;
}
// 从 Flight 文本里切出 initialModels 数组。括号配对必须感知字符串字面量：
// 模型名、厂商名里都可能出现 []{} 与引号。
export function aaInlineModels(flight) {
  const markAt = flight.indexOf(AA_MODELS_MARK);
  if (markAt < 0)
    throw new Error("AA 页面结构变化：找不到内联模型数据 initialModels");
  // 值必须就地就是数组：跳过空白后第一个字符不是 [ 即结构变化。若用 indexOf 找
  // 下一个 [，标记的值变成 null/对象时会向前吞掉无关数组，报错也指错方向。
  let cursor = markAt + AA_MODELS_MARK.length;
  while (cursor < flight.length && /\s/.test(flight[cursor])) cursor++;
  if (flight[cursor] !== "[")
    throw new Error("AA 页面结构变化：initialModels 的值不是数组");
  const start = cursor;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = start; i < flight.length; i++) {
    const c = flight[i];
    if (esc) {
      esc = false;
    } else if (inStr) {
      if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
    } else if (c === "[" || c === "{") {
      depth++;
    } else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) throw new Error("AA 页面结构变化：initialModels 数组不完整");
  let models;
  try {
    models = JSON.parse(flight.slice(start, end));
  } catch {
    throw new Error("AA 内联数据解析失败：JSON 不合法");
  }
  return models;
}
export function parseAA(models) {
  if (!Array.isArray(models))
    throw new Error("AA 数据格式变化：模型列表不是数组");
  if (models.length < AA_MIN_ROWS)
    throw new Error(
      `AA 数据不完整：仅解析到 ${models.length} 条，低于 ${AA_MIN_ROWS} 条下限`,
    );
  // 开放权重缺失时不能放行：全表会安静退化成「开放状态未知」，比报错更糟。
  // 分母取可评估的对象行数，否则载荷里混进 null 会把「全都有标记」误判成缺失。
  const objects = models.filter((m) => m && typeof m === "object");
  const flagged = objects.filter(
    (m) => typeof m.isOpenWeights === "boolean",
  ).length;
  if (flagged < objects.length * AA_OPEN_FLAG_RATIO)
    throw new Error("AA 数据缺少开放权重元数据，拒绝替换缓存");
  const rows = objects
    .filter((m) => typeof m.name === "string")
    .map((m) => ({
      name: m.shortName ?? m.name,
      score: Number.isFinite(m.intelligenceIndex) ? m.intelligenceIndex : null,
      costTask: Number.isFinite(m.intelligenceIndexCostPerTask)
        ? m.intelligenceIndexCostPerTask
        : null,
      priceInput: Number.isFinite(m.price1mInputTokens)
        ? m.price1mInputTokens
        : null,
      priceOutput: Number.isFinite(m.price1mOutputTokens)
        ? m.price1mOutputTokens
        : null,
      // 内联载荷的字段名与旧加密载荷不同：速度叫 outputSpeed、延迟叫 timeToFirstToken，
      // 模型代号挪进 release 子对象（ADR-0027）。
      speed: Number.isFinite(m.outputSpeed) ? m.outputSpeed : null,
      latency: Number.isFinite(m.timeToFirstToken) ? m.timeToFirstToken : null,
      creator: m.modelCreatorName,
      openWeights: m.isOpenWeights,
      deprecated: !!m.deprecated,
      // 源站自 2026-11-25 起不再披露估算标记；保留映射以便字段回归时零改动接回。
      estimated: !!m.intelligenceIndexIsEstimated,
      // 代号缺失时回落榜单页：与 Vals/ModelDial 行链接同一先例，不拼 /models/undefined 死链。
      url: m.release?.slug
        ? `https://artificialanalysis.ai/models/${m.release.slug}`
        : SOURCE_INFO.aa.url,
      configuration: m.name,
    }));
  return {
    rows,
    sourceDate: null,
    notes: [
      "源站把当前榜全部配置内联在页面数据载荷里；只含当前榜，历史条目与估算标记源站不再提供。",
      "开放权重状态取自源站字段，不按模型名推测；分数与成本保留源站原始精度。",
    ],
  };
}
function tableRows($, table) {
  return $(table)
    .find("tbody tr")
    .toArray()
    .map((tr) =>
      $(tr)
        .find("td, th")
        .toArray()
        .map((td) => $(td).text().trim()),
    );
}
export function parseVals(html) {
  const $ = cheerio.load(html);
  const table = $("table")
    .toArray()
    .find((t) => $(t).text().includes("Cost / Test"));
  if (!table) throw new Error("Vals 页面结构变化：找不到 Vals Index 表");
  const headers = $(table)
    .find("thead tr")
    .first()
    .children("th, td")
    .toArray()
    .map((cell) => $(cell).text().replace(/\s+/g, " ").trim());
  const columns = {
    name: headers.indexOf("Model"),
    score: headers.indexOf("Accuracy"),
    cost: headers.indexOf("Cost / Test"),
    price: headers.indexOf("Input / Output Cost"),
    duration: headers.findIndex(
      (header) => header === "Duration" || header === "Duration / Test",
    ),
  };
  if (
    [columns.name, columns.score, columns.cost, columns.duration].includes(-1)
  )
    throw new Error("Vals 页面结构变化：缺少必要表头");
  const elements = $(table).find("tbody tr").toArray();
  const rows = tableRows($, table)
    .map((values, index) => ({ values, element: elements[index] }))
    .filter(
      ({ values }) =>
        values.length === headers.length &&
        values[columns.name] &&
        number(values[columns.score]) !== null,
    )
    .map(({ values: r, element }) => {
      const p = prices(r[columns.price]);
      const href = $(element)
        .find("td, th")
        .eq(columns.name)
        .find("a")
        .first()
        .attr("href");
      const slug = /^\/models\/([\w.-]+)$/.exec(href ?? "")?.[1];
      return {
        name: r[columns.name],
        score: number(r[columns.score]),
        costTask: number(r[columns.cost]),
        priceInput: p[0] ?? null,
        priceOutput: p[1] ?? null,
        duration: r[columns.duration],
        url: SOURCE_INFO.vals.url,
        configuration: r[columns.name],
        openWeights: null,
        ...(slug ? { valsSlug: slug } : {}),
      };
    });
  return {
    rows,
    sourceDate:
      $.text().match(/Updated\s+(\d{1,2}\/\d{1,2}\/\d{4})/)?.[1] ?? null,
    notes: ["Cost / Test 只代表 Vals 的任务与执行协议，不等于生产调用预算。"],
  };
}
// Astro 属性按 [类型, 值] 编码；只读取明确公开的数值，不执行源站脚本。
const astroValue = (value) =>
  Array.isArray(value) && value[0] === 0 ? value[1] : undefined;
function valsComparisonPrices(html) {
  const $ = cheerio.load(html);
  const island = $("astro-island")
    .toArray()
    .find((item) =>
      ($(item).attr("component-url") ?? "").includes("/ModelComparison."),
    );
  const props = JSON.parse($(island).attr("props") ?? "null");
  const encoded = props?.initialModels;
  if (!Array.isArray(encoded) || encoded[0] !== 1 || !Array.isArray(encoded[1]))
    throw new Error("Vals 模型对比页结构变化");
  const result = new Map();
  for (const entry of encoded[1]) {
    const model = astroValue(entry);
    const slug = astroValue(model?.slug);
    const key = astroValue(model?.full_key);
    const visible = astroValue(astroValue(model?.metadata)?.show_cost);
    if (
      typeof slug !== "string" ||
      typeof key !== "string" ||
      typeof visible !== "boolean"
    )
      continue;
    const encodedCosts = model.costs_per_million_token;
    if (visible && (!Array.isArray(encodedCosts) || encodedCosts[0] !== 0))
      continue;
    const costs = visible ? encodedCosts[1] : null;
    if (costs !== null && (typeof costs !== "object" || Array.isArray(costs)))
      continue;
    const input = costs === null ? null : astroValue(costs.input);
    const output = costs === null ? null : astroValue(costs.output);
    if (
      [input, output].some(
        (amount) => amount !== null && (!Number.isFinite(amount) || amount < 0),
      )
    )
      continue;
    const prices = { priceInput: input, priceOutput: output };
    result.set(slug, result.has(slug) ? null : prices);
  }
  return result;
}
const VALS_COMPARISON = "https://www.vals.ai/comparison";
function valsComparisonUrl(ids) {
  const url = new URL(VALS_COMPARISON);
  url.searchParams.set("m", ids.join(","));
  return url.href;
}
async function valsComparison(ids) {
  const url = valsComparisonUrl(ids);
  return { url, prices: valsComparisonPrices(await getText(url, 8000)) };
}
async function valsModelKey(slug) {
  const html = await getText(`https://www.vals.ai/models/${slug}`, 8000);
  const $ = cheerio.load(html);
  for (const link of $("a[href]").toArray()) {
    const href = $(link).attr("href");
    if (!href?.startsWith("/comparison?")) continue;
    const url = new URL(href, VALS_COMPARISON);
    const key = url.searchParams.get("modelA");
    if (key) return key;
  }
  throw new Error("Vals 模型对比标识未找到");
}
async function fetchVals() {
  const result = parseVals(await getText(SOURCE_INFO.vals.url));
  const candidates = result.rows.filter(
    (row) => row.priceInput == null && row.priceOutput == null,
  );
  let incomplete = candidates.some((row) => !row.valsSlug);
  const linked = candidates.filter((row) => row.valsSlug);
  // 对比页最多接受七个模型；按页面披露的 slug 校验身份，不依赖返回顺序。
  for (let i = 0; i < linked.length; i += 7) {
    const batch = linked.slice(i, i + 7);
    let comparison;
    try {
      comparison = await valsComparison(batch.map((row) => row.valsSlug));
    } catch {
      incomplete = true;
      continue;
    }
    await Promise.all(
      batch.map(async (row) => {
        let prices = comparison.prices.get(row.valsSlug);
        let priceUrl = comparison.url;
        if (!prices) {
          try {
            const key = await valsModelKey(row.valsSlug);
            const fallback = await valsComparison([key]);
            prices = fallback.prices.get(row.valsSlug);
            priceUrl = fallback.url;
          } catch {
            incomplete = true;
            return;
          }
        }
        if (!prices) {
          incomplete = true;
          return;
        }
        Object.assign(row, prices, { priceUrl });
      }),
    );
  }
  for (const row of result.rows) delete row.valsSlug;
  result.notes.push(
    "输入 / 输出参考单价来自 Vals 官方报价；榜单未披露时从模型对比页补充，可能与任务实测成本采用的费率不同。",
  );
  if (incomplete) throw new Error("Vals 参考单价未能获取，保留上次成功缓存");
  return result;
}
// LiveBench 元数据只取这四个键。正则预编译一次：既免去每条模型解析都重编一遍，也去掉
// 动态构造的正则（键虽是本文件内的固定字面量，仍不该留给 detect-non-literal-regexp 告警）。
const LB_SCALAR_RE = {
  displayName: /(?:^|,)\s*displayName\s*:\s*"([^"]*)"/,
  organization: /(?:^|,)\s*organization\s*:\s*"([^"]*)"/,
  effort: /(?:^|,)\s*effort\s*:\s*"([^"]*)"/,
  url: /(?:^|,)\s*url\s*:\s*"([^"]*)"/,
};
function scalar(body, key) {
  const re = LB_SCALAR_RE[key];
  // 键不在表内时返回 null：不能让它变成 match(undefined) 而命中整个 body
  return re ? (body.match(re)?.[1] ?? null) : null;
}
export function lbMetadata(js) {
  const metadata = {};
  for (const m of js.matchAll(
    /(?:"([^"]+)"|([\w$-]+))\s*:\s*\{([^{}]{0,1800}organization\s*:\s*"[^"]+"[^{}]*)\}/g,
  )) {
    const [, quoted, key, body] = m;
    metadata[quoted ?? key] = {
      name: scalar(body, "displayName"),
      creator: scalar(body, "organization"),
      configuration: scalar(body, "effort"),
      openWeights: /openweight\s*:\s*(?:!0|true)/.test(body) ? true : null,
      url: scalar(body, "url"),
    };
  }
  return metadata;
}
async function lbReleaseMetadata(js, scriptUrl, v2) {
  try {
    const mapName = js.match(/\/\/[#@]\s*sourceMappingURL=([^\s]+)/)?.[1];
    if (!mapName) throw new Error("source map 不存在");
    const mapUrl = new URL(mapName, scriptUrl);
    if (mapUrl.origin !== new URL(SOURCE_INFO.livebench.url).origin)
      throw new Error("source map 来源异常");
    const map = JSON.parse(await getText(mapUrl));
    const sourcePath = v2
      ? "Table/modelLinks.data.js"
      : "v1/Table/modelLinks.js";
    const index = Array.isArray(map.sources)
      ? map.sources.indexOf(sourcePath)
      : -1;
    const source = index >= 0 ? map.sourcesContent?.[index] : null;
    if (typeof source !== "string") throw new Error("缺少模型元数据");
    if (!v2) {
      const metadata = lbMetadata(source);
      if (!Object.keys(metadata).length) throw new Error("旧版元数据格式变化");
      return metadata;
    }
    // v2 的生成文件是 JSON 对象，直接解析，避免执行或猜测压缩脚本中的变量名。
    const match = source.match(
      /\bexport\s+const\s+modelLinks\s*=\s*(\{[\s\S]*\})\s*;\s*$/,
    );
    const models = JSON.parse(match?.[1] ?? "null");
    if (
      !models ||
      typeof models !== "object" ||
      Array.isArray(models) ||
      !Object.values(models).some(
        (model) =>
          typeof model?.displayName === "string" ||
          typeof model?.organization === "string",
      )
    )
      throw new Error("新版元数据格式变化");
    return Object.fromEntries(
      Object.entries(models).map(([key, model]) => [
        key,
        {
          name:
            typeof model?.displayName === "string" ? model.displayName : null,
          creator:
            typeof model?.organization === "string" ? model.organization : null,
          configuration:
            typeof model?.effort === "string" ? model.effort : null,
          openWeights: model?.openweight === true ? true : null,
          url: typeof model?.url === "string" ? model.url : null,
        },
      ]),
    );
  } catch {
    throw new Error("LiveBench 模型元数据无法按版本读取；保留上次数据");
  }
}
export function parseLivebench(csv, costCsv, js) {
  const input = parse(csv, { columns: true, skip_empty_lines: true });
  if (!input.length || !("model" in input[0]))
    throw new Error("LiveBench CSV 表头变化");
  const costs = new Map(
    (costCsv
      ? parse(costCsv, { columns: true, skip_empty_lines: true })
      : []
    ).map((r) => [r.model, r]),
  );
  const metadata = typeof js === "string" ? lbMetadata(js) : js;
  const rows = input.map((r) => {
    const meta = metadata[r.model] ?? {};
    const name = meta.name ?? r.model;
    // LiveBench 把档位单独放在 effort 字段，而单榜「模型配置」列、对比页与 CSV 只读
    // configuration；必须把模型名并进配置标签，否则整列只剩 xhigh/max/high。
    // 部分 displayName 自带档位后缀（如 "Claude Fable 5.2 (xhigh)"），不重复追加。
    const effort = meta.configuration;
    const suites = Object.fromEntries(
      Object.entries(r)
        .filter(
          ([k, v]) => k !== "model" && v !== "" && Number.isFinite(Number(v)),
        )
        .map(([k, v]) => [k, Number(v)]),
    );
    const values = Object.values(suites);
    const score = values.length
      ? values.reduce((a, b) => a + b, 0) / values.length
      : null;
    const c = costs.get(r.model);
    let sumCost = 0,
      sumTasks = 0;
    if (c)
      for (const k of Object.keys(suites)) {
        if (
          c[k] !== "" &&
          c["nq_" + k] !== "" &&
          Number.isFinite(Number(c[k])) &&
          Number(c["nq_" + k]) > 0
        ) {
          sumCost += Number(c[k]);
          sumTasks += Number(c["nq_" + k]);
        }
      }
    const costTask = sumTasks > 0 ? sumCost / sumTasks : null;
    return {
      name,
      score,
      costTask,
      costSuccess:
        costTask !== null && score > 0 ? costTask / (score / 100) : null,
      priceInput: c ? number(c.input_price_per_million) : null,
      priceOutput: c ? number(c.output_price_per_million) : null,
      suites,
      creator: meta.creator,
      openWeights: meta.openWeights ?? null,
      configuration:
        effort && !name.toLowerCase().endsWith(`(${effort.toLowerCase()})`)
          ? `${name} (${effort})`
          : name,
      url: SOURCE_INFO.livebench.url,
      rawId: r.model,
    };
  });
  return {
    rows,
    notes: [
      "本项目对可用分类分数等权平均，与源站 Overall 的权重可能不同；配置来自对应版本的源站元数据。",
      "LiveBench 成本使用每次任务成本，不与每次成功任务成本混用。",
    ],
  };
}
// LiveBench 发布 id 有两种形态：v1 代是虚线日期（"2026-06-25"），数据文件在
// /v1/table_<日期>.csv；v2 代是紧凑日期（"20261014"），数据文件在
// /data/<id>/table.csv。2026-10 站点改版：v1 文件从根目录迁到 /v1/，同时引入 v2
// 目录布局——旧实现「扫 JS 里的虚线日期 + 只猜根路径」因此全部 404（v2 的紧凑 id
// 压根不出现在虚线日期扫描里，见 docs/adr/0008）。现在从入口 JS 枚举两种形态的
// 候选发布（新→旧），每种按「现行布局 → 历史布局」探测，以 CSV 表头校验命中；
// 站点再改版时通常只需往 lbLayouts 里加一项，不必重新踩坑。
const LB_MAX_RELEASES = 12;
const LB_FILE_TIMEOUT = 12000;
const lbDashed = (id) =>
  id.includes("-")
    ? id
    : `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}`;
function lbReleaseIds(js) {
  const dashed = [...js.matchAll(/"(20\d{2}-\d{2}-\d{2})"/g)].map((m) => m[1]);
  const compact = [...js.matchAll(/"(20\d{6})"/g)].map((m) => m[1]);
  return [...new Set([...dashed, ...compact])]
    .map((id) => ({ id, sort: lbDashed(id) }))
    .sort((a, b) => (a.sort < b.sort ? 1 : a.sort > b.sort ? -1 : 0))
    .slice(0, LB_MAX_RELEASES)
    .map((r) => r.id);
}
// 每个候选发布的 [table, cost] 布局对，按该 id 形态的现行布局优先，并交叉探测
// 另一种形态的布局——任一层重新启用或回迁都能接住。
function lbLayouts(id) {
  const under = lbDashed(id).replaceAll("-", "_");
  const v1 = [`v1/table_${under}.csv`, `v1/cost_${under}.csv`];
  const root = [`table_${under}.csv`, `cost_${under}.csv`];
  const v2 = [`data/${id}/table.csv`, `data/${id}/cost.csv`];
  return id.includes("-") ? [v1, root, v2] : [v2, v1, root];
}
export async function fetchLivebench() {
  const html = await getText(SOURCE_INFO.livebench.url);
  const $ = cheerio.load(html);
  const path = $("script[src]")
    .toArray()
    .map((e) => $(e).attr("src"))
    .find((s) => /main\..*\.js/.test(s));
  if (!path) throw new Error("LiveBench 入口脚本位置变化");
  const scriptUrl = new URL(path, SOURCE_INFO.livebench.url);
  const js = await getText(scriptUrl);
  // 文件键与展示发布日期可能不同，保留源站明确给出的日期映射。
  const labels = Object.fromEntries(
    [...js.matchAll(/"(20\d{2}-\d{2}-\d{2})":"(20\d{2}-\d{2}-\d{2})"/g)].map(
      (m) => [m[1], m[2]],
    ),
  );
  const releases = lbReleaseIds(js);
  if (!releases.length)
    throw new Error("LiveBench 发布列表未找到；保留上次数据");
  for (const id of releases) {
    for (const [tablePath, costPath] of lbLayouts(id)) {
      const csv = await getText(
        new URL(tablePath, SOURCE_INFO.livebench.url),
        LB_FILE_TIMEOUT,
        false,
      ).catch((error) => {
        if (isRetryableSourceError(error)) throw error;
        return null;
      });
      // 站点对未命中路径返回 SPA 壳（HTTP 200 + HTML），表头是唯一的拦网；
      // cost 同理，拿到 HTML 壳按缺失处理，不把解析垃圾当成本。
      if (!csv || !csv.startsWith("model,")) continue;
      const cost = await getText(
        new URL(costPath, SOURCE_INFO.livebench.url),
        LB_FILE_TIMEOUT,
        false,
      ).catch((error) => {
        if (isRetryableSourceError(error)) throw error;
        return null;
      });
      const metadata = await lbReleaseMetadata(
        js,
        scriptUrl,
        tablePath.startsWith("data/"),
      );
      return {
        ...parseLivebench(
          csv,
          cost?.startsWith("model,") ? cost : null,
          metadata,
        ),
        sourceDate: labels[id] ?? lbDashed(id),
        releaseKey: id,
      };
    }
  }
  throw new Error("LiveBench 发布文件未找到；保留上次数据");
}
async function fetchAA() {
  const html = await getText(SOURCE_INFO.aa.url);
  const parsed = parseAA(aaInlineModels(aaFlightText(html)));
  return { ...parsed, sourceDate: aaIndexVersion(html) };
}
// Arena 文本总榜使用官方单文件快照，避免依赖页面渲染或不稳定的筛选服务。
export const ARENA_FORMAT = "arena-text-overall-v1";
const ARENA_DATA_URL =
  "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/main/text/latest-00000-of-00001.parquet";
const ARENA_CREATORS = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  meta: "Meta",
  xiaomi: "Xiaomi",
  deepseek: "DeepSeek",
  zai: "Z AI",
  moonshot: "Kimi",
  alibaba: "Alibaba",
  stepfun: "StepFun",
  xai: "xAI",
};
// V8 的 Date.parse 会把「2026-02-30」滚动成 3 月 2 日，必须在解析后回读 UTC 分量
// 确认日、月、年没有进位，才能当真实日历日期接受。
const isValidArenaDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? "")) return false;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const parsed = new Date(t);
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  );
};
export function parseArena(data) {
  if (!Array.isArray(data))
    throw new Error("Arena 数据格式变化：模型列表不是数组");
  const overall = data.filter((r) => r?.category === "overall");
  if (!overall.length) throw new Error("Arena 数据缺少文本 overall 总榜");
  // 逐行有效性校验先于去重：重复组里的坏行照旧拒绝，不给无效行开脱
  for (const r of overall) {
    if (
      typeof r.model_name !== "string" ||
      !r.model_name.trim() ||
      !Number.isFinite(r.rating) ||
      !Number.isFinite(r.vote_count) ||
      r.vote_count < 0 ||
      !Number.isFinite(r.rating_lower) ||
      !Number.isFinite(r.rating_upper) ||
      r.rating_lower > r.rating ||
      r.rating_upper < r.rating ||
      !isValidArenaDate(r.leaderboard_publish_date)
    )
      throw new Error(
        `Arena 文本总榜存在无效的模型、评分、票数、区间或发布日期：${
          typeof r?.model_name === "string" && r.model_name.trim()
            ? r.model_name
            : `第 ${overall.indexOf(r) + 1} 行（无有效名称）`
        }`,
      );
  }
  // 同名多行取票数最多者（ADR-0034）：票数是数据自带的置信度信号，确定性且
  // 不造数（2026-12-15 快照实测上游出现同名双行并存：562 票宽区间的新播种配置
  // 与 41107 票窄区间的既有聚合行）。不按分数取——宽区间新行常带虚高 rating，
  // 按分取会系统性偏新弃旧。去重显式留痕（日志 + notes），不是静默选择。
  const byName = new Map();
  for (const r of overall) {
    const list = byName.get(r.model_name);
    if (list) list.push(r);
    else byName.set(r.model_name, [r]);
  }
  let deduped = 0;
  const picked = [];
  for (const [name, list] of byName) {
    if (list.length === 1) {
      picked.push(list[0]);
      continue;
    }
    deduped += list.length - 1;
    const best = list.reduce((a, b) => (b.vote_count > a.vote_count ? b : a));
    console.warn(
      `Arena 同名配置多行，取票数最多者：${name} ×${list.length}（保留 ${best.vote_count} 票的那行）`,
    );
    picked.push(best);
  }
  const rows = picked.map((r) => {
    // 真实快照存在空串 organization；空串会穿透 ?? 链变成空 creator，必须先归一化
    const organization =
      typeof r.organization === "string" && r.organization.trim()
        ? r.organization.trim()
        : null;
    return {
      rawId: r.model_name,
      name: r.model_name,
      configuration: r.model_name,
      creator: organization
        ? (ARENA_CREATORS[organization] ?? organization)
        : "未披露",
      score: r.rating,
      voteCount: r.vote_count,
      scoreLower: r.rating_lower,
      scoreUpper: r.rating_upper,
      publishedAt: r.leaderboard_publish_date,
      license: r.license ?? null,
      openWeights: licenseState(r.license),
      costTask: null,
      url: SOURCE_INFO.arena.url,
    };
  });
  // 发布日期不一致仍整体拒绝（混合快照红线不变，同名不同日也拒）
  const dates = new Set(overall.map((r) => r.leaderboard_publish_date));
  if (dates.size !== 1)
    throw new Error("Arena 文本总榜发布日期不一致，拒绝混合快照");
  const notes = [
    "Arena 官方 Hugging Face 数据集 text / latest / overall；每模型族取非估算、非历史且分数最高的配置。",
    "人类盲测偏好评分；票数和区间仅属于 Arena，不是综合评分置信度。Arena 未提供任务成本。",
  ];
  if (deduped > 0)
    notes.push(
      `同名配置多行，已按票数最多者取行（本次去重 ${deduped} 行，ADR-0034）`,
    );
  return {
    rows,
    sourceDate: [...dates][0],
    ingestFormat: ARENA_FORMAT,
    notes,
  };
}
// ModelDial 的 Coding 榜是站点唯一的客户端渲染榜单，数据全在 /data/overview.json。
// 该文件是「一个快照、多种 route 与推理档位」的扁平列表，站点默认排名按下面
// 三条规则收敛到「一模型一行」：
//   1. hiddenModelIds 同时匹配 model_id 与 candidate_id（它两种都混着放），排除未发布模型；
//   2. product_kind === "bot" 排除外部产品评测（grok-bot、dot 两条，评测对象是产品不是模型）；
//   3. listing_replaces 指向的那条是旧配置（被本条顶掉），剔旧的、留新的。
// 剩下的按 model_id 分组，每组取源站总分最高的那条，等价于站点
// "Each model defaults to its highest-scoring complete configuration"。
// 分数直接采信源站的 overall_score，不再按五轴权重自算：源站自己的榜单
// 已经把它展示为有效分（含缺轴的降级分），重算会制造一套不同的排名。
const MODELDIAL_DATA_URL = "https://modeldial.com/data/overview.json";
export function parseModelDial(doc) {
  const snapshot = doc?.snapshot?.entries;
  if (!Array.isArray(snapshot))
    throw new Error("ModelDial 数据格式变化：快照条目不是数组");
  const hidden = new Set(doc.hiddenModelIds ?? []);
  const names = doc.displayNames ?? {};
  // listing_replaces 指「本条顶掉的那条旧 route」，要剔的是被顶掉的，不是声明的这条。
  const replaced = new Set(
    snapshot
      .filter((entry) => typeof entry?.listing_replaces === "string")
      .map((entry) => entry.listing_replaces),
  );
  const best = new Map();
  for (const entry of snapshot) {
    if (!entry || typeof entry !== "object") continue;
    if (hidden.has(entry.model_id) || hidden.has(entry.candidate_id)) continue;
    if (entry.product_kind === "bot") continue;
    if (replaced.has(entry.candidate_id)) continue;
    // 没有源站总分的条目无法进入源站榜单，也不替它补算。
    if (
      typeof entry.overall_score !== "number" ||
      !Number.isFinite(entry.overall_score)
    )
      continue;
    const overall = entry.overall_score;
    const id = String(entry.model_id ?? "");
    if (!id) continue;
    const current = best.get(id);
    if (current && overall <= current.score) continue;
    // costTask 沿用缓存字段名，取最高分完整配置的整轮后端评测美元估算费用（ADR-0029）。
    const cost = Number(
      doc.metrics?.[entry.candidate_id]?.backend?.estimated_api_cost_usd,
    );
    best.set(id, {
      name: names[id] ?? id,
      score: overall,
      costTask: Number.isFinite(cost) && cost > 0 ? cost : null,
      // reasoning_effort 缺失时退回 default；站方自己的 unknown 档位原样保留，不替它猜。
      configuration: entry.reasoning_effort ?? "default",
      url: SOURCE_INFO.modeldial.url,
      source: "modeldial",
    });
  }
  const rows = [...best.values()];
  if (!rows.length) throw new Error("ModelDial 数据格式变化：没有可排名条目");
  return {
    rows,
    sourceDate: String(doc?.snapshot?.published_at ?? "").slice(0, 10),
    releaseKey: String(doc?.snapshot?.batch_id ?? ""),
  };
}
export async function fetchModelDial() {
  const doc = await requestSource(
    MODELDIAL_DATA_URL,
    SOURCE_TIMEOUT,
    "*/*",
    (r) => r.json(),
  );
  return parseModelDial(doc);
}
// SuperCLUE 通用中文测评：月更公开 xlsx。文件地址的月份字符串写死在站方前端
// 构建产物里（站方每月重新部署），且旧月文件随新版上线即删除——历史由本项目
// 快照自建，这里只负责找到当前月份。只读「模型名称」「总分」两列：分轴列在
// 7 月期与 11 月期之间已换过一轮（数学推理→数理推理、删科学推理/智能体任务
// 规划、增超长上下文），这两列是唯一稳定契约（ADR-0028）。
const SUPERCLUE_BASE = "https://www.superclueai.com/data/generalboard/";
const SUPERCLUE_SHEET = "总排行榜";
const SUPERCLUE_MIN_ROWS = 12;
export function superclueMonthLabel(date, offset = 0) {
  const d = new Date(date.getFullYear(), date.getMonth() + offset, 1);
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}
export function parseSuperclue(data, label) {
  if (!Array.isArray(data) || data.length === 0)
    throw new Error("SuperCLUE 数据格式变化：工作表为空");
  const headerIndex = data.findIndex(
    (row) => row.includes("模型名称") && row.includes("总分"),
  );
  if (headerIndex === -1)
    throw new Error("SuperCLUE 表结构变化：找不到「模型名称/总分」表头");
  const header = data[headerIndex];
  const nameCol = header.indexOf("模型名称");
  const scoreCol = header.indexOf("总分");
  const rows = [];
  for (const row of data.slice(headerIndex + 1)) {
    const name = typeof row[nameCol] === "string" ? row[nameCol].trim() : "";
    const score =
      typeof row[scoreCol] === "number" ? row[scoreCol] : number(row[scoreCol]);
    // 整行无名字也无分数是工作表尾部补白，跳过；其余缺项都是结构异常，报错
    // 而不是造 0 分或静默丢行（宪法：解析失败明确报错）。
    if (!name && score == null) continue;
    if (!name) throw new Error("SuperCLUE 表结构变化：出现无模型名称的数据行");
    if (!Number.isFinite(score))
      throw new Error(
        `SuperCLUE 行「${name}」的总分不是数字：${String(row[scoreCol])}`,
      );
    rows.push({
      name,
      score,
      url: SOURCE_INFO.superclue.url,
      source: "superclue",
    });
  }
  if (rows.length < SUPERCLUE_MIN_ROWS)
    throw new Error(
      `SuperCLUE 有效行仅 ${rows.length}（下限 ${SUPERCLUE_MIN_ROWS}），疑似半截载荷`,
    );
  const [, y, m] = label.match(/^(\d{4})年(\d{1,2})月$/);
  return {
    rows,
    sourceDate: `${y}-${m.padStart(2, "0")}`,
    releaseKey: label,
    notes: [
      "SuperCLUE 通用中文测评总分（月更）；国外模型站方只给参考分、不参与排名，本项目将其与国内模型同权投票。",
      "站方无数据许可声明，数据出身仅文件名月份；月更发布且旧月文件即删，本项目历史为快照自建。",
    ],
  };
}
export async function fetchSuperclue(now = new Date()) {
  // 当月文件未上线时回退上一月：站方月初换文件的准确窗口未经证实（ADR-0028
  // 待验证项），最多两个候选请求内解决；sourceDate 如实记录命中文件的月份。
  for (const offset of [0, -1]) {
    const label = superclueMonthLabel(now, offset);
    const file = await requestSource(
      `${SUPERCLUE_BASE}${encodeURI(label)}.xlsx`,
      SOURCE_TIMEOUT,
      "*/*",
      (r) => r.arrayBuffer(),
    ).catch((error) => {
      if (isRetryableSourceError(error)) throw error;
      return null;
    });
    if (!file) continue;
    const sheets = await readXlsxFile(Buffer.from(file));
    // v9 的 node 入口返回 [{sheet, data}] 全量工作表；目标表缺失按结构异常报错。
    const data = sheets.find((s) => s.sheet === SUPERCLUE_SHEET)?.data;
    return parseSuperclue(data, label);
  }
  throw new Error("SuperCLUE 当月与上月数据文件均未获取到；保留上次数据");
}
export async function fetchArena() {
  // hyparquet 内部对 file 做 new DataView()，必须传真 ArrayBuffer；
  // Node Buffer 包装会抛 "First argument to DataView constructor must be an ArrayBuffer"。
  const file = await requestSource(
    ARENA_DATA_URL,
    SOURCE_TIMEOUT,
    "*/*",
    (response) => response.arrayBuffer(),
  );
  return parseArena(await parquetReadObjects({ file }));
}

export function parseOpenCodeGo(payload) {
  if (payload?.object !== "list" || !Array.isArray(payload.data))
    throw new Error("OpenCode Go 数据格式变化：模型列表不是 list");
  const chatModels = payload.data.filter((model) => model?.type === "chat");
  const rows = chatModels.map((model) => {
    if (typeof model.id !== "string" || !model.id)
      throw new Error("OpenCode Go 数据格式变化：chat 模型缺少 ID");
    const plan = model.go;
    if (
      !plan ||
      typeof plan !== "object" ||
      Array.isArray(plan) ||
      !Object.hasOwn(plan, "monthly_usage")
    )
      throw new Error("OpenCode Go 数据格式变化：chat 模型缺少 monthly_usage");
    const usage = plan.monthly_usage;
    let monthlyUsageGo = null;
    if (usage !== null) {
      if (typeof usage !== "object" || Array.isArray(usage))
        throw new Error("OpenCode Go 数据格式变化：monthly_usage 不是对象");
      if (!Object.hasOwn(usage, "go"))
        throw new Error(
          "OpenCode Go 数据格式变化：monthly_usage 缺少 Go 额度字段",
        );
      const quota = usage.go;
      if (quota !== null) {
        if (typeof quota !== "number" || !Number.isFinite(quota) || quota < 0)
          throw new Error("OpenCode Go 数据格式变化：Go 月额度不是非负数");
        monthlyUsageGo = quota;
      }
    }
    return {
      name:
        typeof model.name === "string" && model.name ? model.name : model.id,
      apiModelId: model.id,
      canonicalId:
        typeof model.canonical_id === "string" ? model.canonical_id : null,
      monthlyUsageGo,
      url: SOURCE_INFO.opencodego.url,
    };
  });
  if (chatModels.length < 5 || rows.length !== chatModels.length)
    throw new Error("OpenCode Go 数据不完整：chat 模型不足 5 个");
  return { rows };
}

export async function fetchOpenCodeGo() {
  let payload;
  try {
    payload = JSON.parse(await getText(SOURCE_INFO.opencodego.url));
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new Error("OpenCode Go 数据格式变化：响应不是合法 JSON");
    throw error;
  }
  return parseOpenCodeGo(payload);
}

export const FETCHERS = {
  arena: fetchArena,
  aa: fetchAA,
  vals: fetchVals,
  livebench: fetchLivebench,
  modeldial: fetchModelDial,
  superclue: fetchSuperclue,
  opencodego: fetchOpenCodeGo,
};
