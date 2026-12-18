import {
  SCORE_SOURCES,
  COST_SOURCES,
  COST_CURRENCY,
  SOURCE_NAMES,
  OPENCODE_GO_MONTHLY_PRICE_USD,
  openCodeGoEquivalentCost,
} from "../shared/sources.mjs";
export { COST_SOURCES } from "../shared/sources.mjs";
// 展示名跟着评分来源清单派生：加一票只需改 shared/sources.mjs 一处。
export const NAMES = Object.fromEntries(
  SCORE_SOURCES.map((source) => [source, SOURCE_NAMES[source] ?? source]),
);
// Gamma(2,1) 弱先验等价于各加 1 个伪胜场与 1 个伪对手，保证全胜/全败模型强度有限。
const BT_PRIOR = 1;
const BT_TOLERANCE = 1e-13;
const BT_MAX_ITERATIONS = 2000;
const ELO_SCALE = 400 / Math.LN10;
const DEFAULT_MIN_OPPONENTS = 10;
export function rankBy(rows, valueOf) {
  const sorted = [...rows].sort(
    (a, b) =>
      (valueOf(b) ?? -Infinity) - (valueOf(a) ?? -Infinity) ||
      (b.auxiliary ?? -Infinity) - (a.auxiliary ?? -Infinity) ||
      a.name.localeCompare(b.name),
  );
  let lastValue = null,
    lastAuxiliary = null,
    rank = null;
  return sorted.map((r, i) => {
    const value = valueOf(r);
    if (Number.isFinite(value)) {
      if (lastValue !== value || lastAuxiliary !== (r.auxiliary ?? null))
        rank = i + 1;
      lastValue = value;
      lastAuxiliary = r.auxiliary ?? null;
      return { ...r, rank };
    }
    return { ...r, rank: null };
  });
}
function percentileFraction(score, pool) {
  if (pool.length === 1) return [50n, 1n];
  const less = pool.filter((v) => v < score).length;
  const equal = pool.filter((v) => v === score).length;
  return [100n * BigInt(2 * less + equal - 1), 2n * BigInt(pool.length - 1)];
}
export function percentile(score, pool) {
  const [numerator, denominator] = percentileFraction(score, pool);
  return Number(numerator) / Number(denominator);
}
function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}
function percentileSummary(model, sources, pool) {
  // 先按有理数精确求和再转数值，避免累加顺序将数学同分拆成不同名次。
  let numerator = 0n,
    denominator = 1n;
  const percentiles = {};
  for (const source of sources) {
    const [n, d] = percentileFraction(
      model.representatives[source].score,
      pool[source],
    );
    percentiles[source] = Number(n) / Number(d);
    numerator = numerator * d + n * denominator;
    denominator *= d;
  }
  denominator *= BigInt(sources.length);
  const divisor = gcd(numerator, denominator);
  return {
    percentiles,
    auxiliary: Number(numerator / divisor) / Number(denominator / divisor),
  };
}
export function pareto(rows) {
  return rows.filter(
    (r) =>
      !rows.some(
        (o) =>
          o.id !== r.id &&
          o.cost <= r.cost &&
          o.composite >= r.composite &&
          (o.cost < r.cost || o.composite > r.composite),
      ),
  );
}
function median(values) {
  const a = [...values].sort((a, b) => a - b);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}
export function combinedCostProfile(models, costSources = COST_SOURCES) {
  const eligible =
    costSources.length < 2
      ? []
      : models.filter((m) =>
          costSources.every((s) => {
            const r = m.representatives[s];
            return (
              Number.isFinite(r?.costTask) && r.costTask > 0 && !r.estimated
            );
          }),
        );
  return {
    count: eligible.length,
    sources: costSources,
    medians: Object.fromEntries(
      COST_SOURCES.map((s) => [
        s,
        eligible.length && costSources.includes(s)
          ? median(eligible.map((m) => m.representatives[s].costTask))
          : null,
      ]),
    ),
  };
}
export function combinedCost(model, profile, minSources = 3) {
  const components = COST_SOURCES.map((source) => {
    const r = model.representatives[source];
    const cost = r?.costTask;
    const baseline = profile.medians[source];
    return {
      source,
      cost,
      baseline,
      ratio: cost > 0 && baseline > 0 ? cost / baseline : null,
      estimated: !!r?.estimated,
      currency: COST_CURRENCY[source] ?? "USD",
    };
  });
  const available = components.filter(
    (c) => Number.isFinite(c.ratio) && c.ratio > 0 && !c.estimated,
  );
  if (available.length < minSources)
    return { value: null, components, coverage: available.length };
  return {
    value:
      100 *
      Math.exp(
        available.reduce((sum, c) => sum + Math.log(c.ratio), 0) /
          available.length,
      ),
    components,
    coverage: available.length,
  };
}
// ══════════ 主榜计票（ADR-0032：分差票权 + 胜份） ══════════
// 每榜仍一票，但票不再只看符号：分差先除以该榜离散度消量纲，再经固定票权函数折成
// 票权；一场对局的结果是胜份 = 0.5 + 平均票权 ÷ 2，直接进 Bradley-Terry。
// 票权函数 tanh(z × atanh(0.5) ÷ 2) 的含义是「分差 2 个离散度处给半票」：
// 0.5493… = atanh(0.5) 是纯数学换算；「2」取自实测——票的方向与其余榜共识的一致率
// 在约 1.5 个离散度内近似正比、之后趋平，2 是平台的中点（模拟在 1.5–3 区间不可区分）。
const VOTE_HALF_SHARE = 2;
export function voteWeight(z) {
  if (!Number.isFinite(z) || z === 0) return 0;
  return Math.tanh((z * Math.atanh(0.5)) / VOTE_HALF_SHARE);
}

// 榜内离散度：该榜入围模型有效分的四分位距 ÷ 1.349（正态一致性换算），只用于消除
// 各榜量纲；百分位取升序第 ⌊p × (n − 1)⌋ 个。四分位距为 0 时回退样本标准差；
// 样本不足或全同分返回 0——此时该榜所有票的票权为 0。
export function voteScale(values) {
  const sorted = [...(values ?? [])]
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const n = sorted.length;
  if (n < 2) return 0;
  const q1 = sorted[Math.floor(0.25 * (n - 1))];
  const q3 = sorted[Math.floor(0.75 * (n - 1))];
  const iqr = q3 - q1;
  if (iqr > 0) return iqr / 1.349;
  const mean = sorted.reduce((sum, v) => sum + v, 0) / n;
  const variance =
    sorted.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  return sd > 0 ? sd : 0;
}

// 每榜只比较该榜原始分；分差经离散度归一后折成票权，缺失或估算条目不参与。
export function majorityMatch(
  left,
  right,
  { sources = SCORE_SOURCES, scales = {} } = {},
) {
  const ballots = sources.map((source) => {
    const a = left.representatives[source],
      b = right.representatives[source];
    const valid =
      Number.isFinite(a?.score) &&
      Number.isFinite(b?.score) &&
      !a.estimated &&
      !b.estimated;
    const difference = valid ? a.score - b.score : null;
    const scale = scales[source] ?? 0;
    const z = valid && scale > 0 ? difference / scale : 0;
    return {
      source,
      difference,
      vote: valid ? Math.sign(difference) : null,
      z: valid ? z : null,
      weight: valid ? voteWeight(z) : null,
    };
  });
  const leftWins = ballots.filter((b) => b.vote === 1).length;
  const rightWins = ballots.filter((b) => b.vote === -1).length;
  const tied = ballots.filter((b) => b.vote === 0).length;
  const sharedSources = ballots.filter((b) => b.vote !== null).length;
  const complete = sharedSources >= 2;
  const netWeight = ballots.reduce((sum, b) => sum + (b.weight ?? 0), 0);
  // 胜份按共同榜数取平均而非求和：榜数多不增加这场对局在拟合里的分量。
  const share = complete ? 0.5 + netWeight / (2 * sharedSources) : null;
  return {
    ballots,
    leftWins,
    rightWins,
    tied,
    complete,
    sharedSources,
    netWeight,
    share,
    // 裁决按净票权方向，只用于战绩与 Copeland 诊断，不进入拟合（拟合用胜份）。
    result: complete ? Math.sign(netWeight) : null,
  };
}

function majorityRecords(models, sources = SCORE_SOURCES, scales = {}) {
  const records = new Map(
    models.map((m) => [
      m.id,
      {
        wins: 0,
        draws: 0,
        losses: 0,
        opponents: 0,
        opponentsBySharedSources: Object.fromEntries(
          Array.from({ length: Math.max(0, sources.length - 1) }, (_, i) => [
            i + 2,
            0,
          ]),
        ),
      },
    ]),
  );
  const contests = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      const match = majorityMatch(models[i], models[j], { sources, scales });
      const { result, share } = match;
      if (result === null) continue;
      const a = records.get(models[i].id),
        b = records.get(models[j].id);
      a.opponents++;
      b.opponents++;
      a.opponentsBySharedSources[match.sharedSources]++;
      b.opponentsBySharedSources[match.sharedSources]++;
      if (result === 0) {
        a.draws++;
        b.draws++;
      } else if (result > 0) {
        a.wins++;
        b.losses++;
      } else {
        a.losses++;
        b.wins++;
      }
      contests.push({
        left: models[i].id,
        right: models[j].id,
        share,
      });
    }
  }
  return { records, contests };
}

export function fitBradleyTerry(contests) {
  const index = new Map(),
    neighbors = [],
    wins = [];
  const node = (id) => {
    if (!index.has(id)) {
      index.set(id, neighbors.length);
      neighbors.push([]);
      wins.push(0);
    }
    return index.get(id);
  };
  for (const { left, right, share } of contests) {
    const a = node(left),
      b = node(right);
    neighbors[a].push(b);
    neighbors[b].push(a);
    // 左方记 share 胜、右方记 1 − share 胜；share ∈ {0, 0.5, 1} 时与只记胜负逐位一致。
    wins[a] += share;
    wins[b] += 1 - share;
  }
  const count = neighbors.length;
  if (!count)
    return {
      connected: true,
      components: 0,
      ratings: new Map(),
      thetas: new Map(),
    };
  const seen = new Uint8Array(count);
  let components = 0;
  for (let start = 0; start < count; start++) {
    if (seen[start]) continue;
    components++;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      for (const next of neighbors[stack.pop()]) {
        if (!seen[next]) {
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
  }
  if (components > 1)
    return {
      connected: false,
      components,
      ratings: new Map(),
      thetas: new Map(),
    };
  let strength = new Float64Array(count).fill(1);
  for (let iteration = 0; iteration < BT_MAX_ITERATIONS; iteration++) {
    const next = new Float64Array(count);
    let maxChange = 0;
    for (let i = 0; i < count; i++) {
      const current = strength[i];
      let denominator = 0;
      for (const other of neighbors[i])
        denominator += 1 / (current + strength[other]);
      const value = (wins[i] + BT_PRIOR) / (denominator + BT_PRIOR);
      next[i] = value;
      maxChange = Math.max(maxChange, Math.abs(value - current) / current);
    }
    strength = next;
    if (maxChange < BT_TOLERANCE) break;
  }
  const thetas = new Map(),
    sortedTheta = new Array(count);
  for (const [id, i] of index) {
    const theta = Math.log(strength[i]);
    thetas.set(id, theta);
    sortedTheta[i] = theta;
  }
  sortedTheta.sort((a, b) => a - b);
  const middle = Math.floor(count / 2);
  const medianTheta =
    count % 2
      ? sortedTheta[middle]
      : (sortedTheta[middle - 1] + sortedTheta[middle]) / 2;
  const ratings = new Map();
  for (const [id, theta] of thetas)
    ratings.set(
      id,
      Number((1000 + ELO_SCALE * (theta - medianTheta)).toFixed(6)),
    );
  return { connected: true, components, thetas, ratings };
}

export function analyze(
  models,
  {
    costSource = "composite",
    costMinSources = 2,
    costSources = COST_SOURCES,
    minOpponents = DEFAULT_MIN_OPPONENTS,
  } = {},
) {
  const profile = combinedCostProfile(models, costSources);
  const sources = SCORE_SOURCES;
  const required = 2;
  const eligible = models.filter(
    (m) =>
      sources.filter((s) => {
        const r = m.representatives[s];
        return Number.isFinite(r?.score) && !r.estimated;
      }).length >= required,
  );
  const pool = Object.fromEntries(
    sources.map((s) => [
      s,
      eligible
        .map((m) => m.representatives[s])
        .filter((r) => Number.isFinite(r?.score) && !r.estimated)
        .map((r) => r.score),
    ]),
  );
  // 各榜离散度与百分位同用一份入围样本（ADR-0032），随结果输出，使票权可由原始分复算。
  const voteScales = Object.fromEntries(
    sources.map((s) => [s, voteScale(pool[s])]),
  );
  const { records: matches, contests } = majorityRecords(
    eligible,
    sources,
    voteScales,
  );
  const bt = fitBradleyTerry(contests);
  const rows = models.map((m) => {
    const available = sources.filter((s) => {
      const r = m.representatives[s];
      return Number.isFinite(r?.score) && !r.estimated;
    });
    const covered = sources.length > 0 && available.length >= required;
    const record = matches.get(m.id) ?? null;
    const valid = covered && record.opponents > 0;
    const rankEligible = valid && record.opponents >= minOpponents;
    let composite = null;
    let winRate = null;
    let theta = null;
    let percentiles = {};
    let auxiliary = null;
    if (valid) {
      ({ percentiles, auxiliary } = percentileSummary(m, available, pool));
      winRate = (100 * (record.wins + 0.5 * record.draws)) / record.opponents;
      if (rankEligible && bt.connected) {
        composite = bt.ratings.get(m.id) ?? null;
        theta = bt.thetas.get(m.id) ?? null;
      }
    }
    const costRecord = m.representatives[costSource];
    const goQuota = costRecord?.monthlyUsageGo;
    const combined = combinedCost(m, profile, costMinSources);
    const goBaseCost = Number.isFinite(combined.value)
      ? combined.value / 100
      : null;
    const cost =
      costSource === "composite"
        ? combined.value
        : costSource === "opencodego"
          ? openCodeGoEquivalentCost(goBaseCost, goQuota)
          : costRecord?.costTask;
    const reason = !covered
      ? `需要 ${required} 个有效榜单，目前 ${available.length} 个`
      : !valid
        ? `PK 对决至少需要 ${required} 榜共同有效的对手，当前没有对手`
        : !bt.connected
          ? `对局图分为 ${bt.components} 个互不相连的组，无法给出单一全局排名`
          : !rankEligible
            ? `有效对手不足 ${minOpponents}（当前 ${record.opponents}），仅展示原始战绩`
            : !Number.isFinite(cost)
              ? costSource === "composite"
                ? `综合成本至少需要 ${costMinSources} 个来源的有效成本`
                : costSource === "opencodego"
                  ? goQuota === 0
                    ? "OpenCode Go 月额度为 0，无法计算等效成本"
                    : !Number.isFinite(goQuota) || goQuota < 0
                      ? "OpenCode Go 未提供正数有限月额度，无法计算等效成本"
                      : !Number.isFinite(goBaseCost)
                        ? `综合成本至少需要 ${costMinSources} 个来源的有效成本`
                        : "OpenCode Go 等效成本无法计算"
                  : "所选来源未披露任务成本"
              : cost <= 0
                ? "成本为 0 或低于源站精度，未放入对数图"
                : null;
    return {
      ...m,
      composite,
      winRate,
      theta,
      rankEligible,
      auxiliary,
      record,
      costCoverage: combined.coverage,
      percentiles,
      available,
      complete: available.length === sources.length,
      cost: Number.isFinite(cost) ? cost : null,
      goBaseCost: costSource === "opencodego" ? goBaseCost : null,
      costUnit:
        costSource === "composite"
          ? "相对成本指数"
          : costSource === "opencodego"
            ? "综合成本倍数 × Go 月费 / API 标价额度（倍）"
            : "USD / task",
      costComponents: combined.components,
      plottable: !reason,
      reason,
      frontier: false,
      openFrontier: false,
    };
  });
  const btRanks = new Map(
    rankBy(rows, (r) => r.composite).map((r) => [r.id, r.rank]),
  );
  const copelandRanks = bt.connected
    ? new Map(
        rankBy(
          rows.filter((r) => Number.isFinite(r.composite)),
          (r) => r.winRate,
        ).map((r) => [r.id, r.rank]),
      )
    : new Map();
  for (const row of rows) {
    row.btRank = btRanks.get(row.id) ?? null;
    row.copelandRank = copelandRanks.get(row.id) ?? null;
  }
  const coverageCohorts = [];
  for (let mask = 1; mask < 1 << sources.length; mask++) {
    const selectedSources = sources.filter((_, index) => mask & (1 << index));
    if (selectedSources.length < required) continue;
    const cohort = eligible.filter((m) =>
      selectedSources.every((source) => {
        const score = m.representatives[source];
        return Number.isFinite(score?.score) && !score.estimated;
      }),
    );
    if (cohort.length < 2) continue;
    const { records, contests: cohortContests } = majorityRecords(
      cohort,
      selectedSources,
      // 票权函数与离散度沿用主榜（ADR-0032）：同一对模型在任一对照组里票权相同，
      // 不按组重算，避免同名次在不同对照间不可比。
      voteScales,
    );
    const cohortBt = fitBradleyTerry(cohortContests);
    const cohortPool = Object.fromEntries(
      selectedSources.map((source) => [
        source,
        cohort.map((m) => m.representatives[source].score),
      ]),
    );
    const cohortRows = cohort.map((m) => {
      const record = records.get(m.id);
      const { auxiliary } = percentileSummary(m, selectedSources, cohortPool);
      return {
        id: m.id,
        name: m.name,
        creator: m.creator,
        openWeights: m.openWeights,
        composite: cohortBt.connected
          ? (cohortBt.ratings.get(m.id) ?? null)
          : null,
        theta: cohortBt.connected ? (cohortBt.thetas.get(m.id) ?? null) : null,
        winRate:
          record.opponents > 0
            ? (100 * (record.wins + 0.5 * record.draws)) / record.opponents
            : null,
        auxiliary,
        record,
      };
    });
    coverageCohorts.push({
      id: selectedSources.join("+"),
      sources: selectedSources,
      count: cohort.length,
      rows: cohortRows,
    });
  }
  coverageCohorts.sort(
    (a, b) => b.sources.length - a.sources.length || b.count - a.count,
  );
  const plotted = rows.filter((r) => r.plottable);
  const front = new Set(pareto(plotted).map((r) => r.id));
  const openFront = new Set(
    pareto(plotted.filter((r) => r.openWeights === true)).map((r) => r.id),
  );
  for (const r of rows) {
    r.frontier = front.has(r.id);
    r.openFrontier = openFront.has(r.id);
  }
  for (const r of rows) {
    r.dominatedBy = !Number.isFinite(r.composite)
      ? []
      : plotted
          .filter(
            (o) =>
              o.frontier &&
              o.id !== r.id &&
              o.cost <= r.cost &&
              o.composite >= r.composite &&
              (o.cost < r.cost || o.composite > r.composite),
          )
          .map((o) => o.name);
  }
  return {
    rows,
    sources,
    required,
    requiredOpponents: minOpponents,
    cohort: eligible.length,
    voteScales,
    coverageCohorts,
    plotted: plotted.length,
    costProfile: profile,
    btConnected: bt.connected,
    btComponents: bt.components,
  };
}

const isoTime = (value) => {
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : "";
};
export function csvExport(rows, meta = {}) {
  // 共同有效榜数从 2 起（majorityRecords 要求至少两榜才配对），到来源总数为止。
  const sharedBuckets = Array.from(
    { length: Math.max(0, SCORE_SOURCES.length - 1) },
    (_, i) => i + 2,
  );
  const header = [
    "模型",
    "厂商",
    "开放权重",
    "覆盖榜数",
    "PK主积分",
    "BT强度θ",
    "现行综合分（Copeland）",
    "现行综合分名次",
    "名次差",
    "成本来源数",
    "成本值",
    "成本单位",
    ...(meta.costSource === "opencodego"
      ? [
          "OpenCode Go 型号 ID",
          "Go 计划月费（USD）",
          "Go 计算用综合成本倍数",
          "Go 单模型月额度（USD API 标价）",
        ]
      : []),
    "全球前沿",
    "开放权重前沿",
    "未入图原因",
    ...SCORE_SOURCES.map((s) => NAMES[s]),
    ...SCORE_SOURCES.map((s) => `${NAMES[s]}配置`),
    "Arena投票数",
    "Arena评分区间下限",
    "Arena评分区间上限",
    "Arena发布日期",
    "数据时间",
    "评分口径",
    "评分公式",
    "胜场",
    "平场",
    "负场",
    "对手数",
    ...sharedBuckets.map((n) => `双方共有${n}个有效评分榜的对局数`),
    "榜单位次均值（仅PK同分排序）",
  ];
  const scope = typeof meta.scope === "string" ? meta.scope : "";
  const dataTime = isoTime(meta.openCodeGoFetchedAt ?? meta.lastRefresh);
  const minOpponents = Number.isFinite(meta.minOpponents)
    ? meta.minOpponents
    : 10;
  // 离散度随方法说明导出：读者可从原始分复算任意一场的票权与胜份（ADR-0032）。
  const scalesNote = SCORE_SOURCES.map((s) => {
    const scale = meta.voteScales?.[s];
    return `${NAMES[s]} ${Number.isFinite(scale) ? scale.toFixed(1) : "—"}`;
  }).join("、");
  const btRanks = new Map(
    rankBy(rows, (r) => r.composite).map((r) => [r.id, r.rank]),
  );
  const btRank = (r) =>
    Number.isFinite(r.rank)
      ? r.rank
      : Number.isFinite(r.btRank)
        ? r.btRank
        : (btRanks.get(r.id) ?? null);
  const rankDelta = (r) => {
    const current = btRank(r);
    return Number.isFinite(r.copelandRank) && Number.isFinite(current)
      ? r.copelandRank - current
      : null;
  };
  const safe = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const goCsvNumber = (value) =>
    Number.isFinite(value) ? Number(value.toPrecision(12)) : value;
  return (
    "\ufeff" +
    [
      header,
      ...rows.map((r) => [
        r.name,
        r.creator,
        r.openWeights === true
          ? "是"
          : r.openWeights === false
            ? "否"
            : "未确认",
        r.available.length,
        r.composite?.toFixed(4),
        r.theta?.toFixed(6),
        r.winRate?.toFixed(4),
        r.copelandRank,
        rankDelta(r),
        r.costCoverage,
        meta.costSource === "opencodego"
          ? goCsvNumber(r.cost)
          : r.costUnit === "相对成本指数" && r.cost != null
            ? r.cost / 100
            : r.cost,
        r.costUnit === "相对成本指数" ? "基准倍数" : r.costUnit,
        ...(meta.costSource === "opencodego"
          ? [
              r.representatives.opencodego?.apiModelId,
              OPENCODE_GO_MONTHLY_PRICE_USD,
              goCsvNumber(r.goBaseCost),
              r.representatives.opencodego?.monthlyUsageGo,
            ]
          : []),
        r.frontier ? "是" : "否",
        r.openFrontier ? "是" : "否",
        r.reason,
        ...SCORE_SOURCES.map((s) => r.representatives[s]?.score),
        ...SCORE_SOURCES.map((s) => r.representatives[s]?.configuration),
        r.representatives.arena?.voteCount,
        r.representatives.arena?.scoreLower,
        r.representatives.arena?.scoreUpper,
        r.representatives.arena?.publishedAt,
        dataTime,
        scope,
        meta.costSource === "opencodego"
          ? `OpenCode Go 每月 $${OPENCODE_GO_MONTHLY_PRICE_USD}；等效成本 = 综合成本倍数 × 月费 / 单模型月 API 标价额度；数据时间 ${dataTime}`
          : `${SCORE_SOURCES.length} 榜各一票、票权按同榜分差折算（分差除以该榜离散度后经固定曲线折算，2 个离散度给半票）、对局结果为胜份的 Bradley-Terry MAP（Gamma(2,1) 先验；离散度 ${scalesNote}；胜/平/负按净票权方向裁决计数；PK主积分为 Elo 尺度，主榜至少 ${minOpponents} 个有效对手，位次均值仅同分排序）`,
        r.record?.wins,
        r.record?.draws,
        r.record?.losses,
        r.record?.opponents,
        ...sharedBuckets.map((n) => r.record?.opponentsBySharedSources?.[n]),
        r.auxiliary?.toFixed(4),
      ]),
    ]
      .map((r) => r.map(safe).join(","))
      .join("\r\n")
  );
}

// Reproduce one source on its own full source population; no common-cohort restriction.
export function sourceAudit(models, modelId, source) {
  const target = models.find((m) => m.id === modelId);
  if (!target) return null;
  const candidates = models
    .flatMap((m) =>
      (m.records[source] ?? [])
        .filter(
          (r) => Number.isFinite(r.score) && !r.estimated && !r.deprecated,
        )
        .map((r, i) => {
          let cost = r.costTask;
          let basis = "每次任务 USD";
          if (source === "livebench") {
            cost = r.costSuccess;
            basis = "每次成功任务 USD";
          }
          return {
            ...r,
            id: m.id + ":" + i,
            modelId: m.id,
            composite: r.score,
            cost,
            basis,
          };
        }),
    )
    .filter((r) => Number.isFinite(r.cost) && r.cost > 0);
  const targets = candidates.filter((r) => r.modelId === modelId);
  const frontIds = new Set(pareto(candidates).map((r) => r.id));
  const preferred = targets.sort((a, b) => b.score - a.score)[0];
  if (!preferred)
    return { source, available: false, reason: "源站缺少有效分数或可用成本" };
  const dominates = candidates
    .filter(
      (o) =>
        o.modelId !== modelId &&
        o.cost <= preferred.cost &&
        o.score >= preferred.score &&
        (o.cost < preferred.cost || o.score > preferred.score),
    )
    .sort((a, b) => b.score - a.score);
  return {
    source,
    available: true,
    name: preferred.name,
    score: preferred.score,
    cost: preferred.cost,
    basis: preferred.basis,
    frontier: frontIds.has(preferred.id),
    anyVariantOnFrontier: targets.some((r) => frontIds.has(r.id)),
    dominatedBy: [...new Set(dominates.map((r) => r.name))].slice(0, 4),
    population: candidates.length,
  };
}

// ══════════ ADR-0035：性价比分价档冠军（取代 ADR-0019 单答案决策层） ══════════
// ADR-0019 的单答案层（调整分排序 + λ 认证 + 首选加冕，计价单位经 ADR-0033 改离散度）
// 在真实数据上结构性失效，且不是参数可修复的问题：线性调整分 composite −
// λ·离散度·log2(成本/100) 的 argmax 只能落在成本-质量凸包顶点上——当前入池模型的
// 凸包只有最便宜与最强两个有意义端点，其余模型全部在两点连线下方（最好的中间选项仍低
// 约 0.25 个离散度）。λ 无论取什么值，答案都在两极之间摇摆；认证（[0,1] 全区间
// argmax 唯一）因两端交点必然落在区间中间而几乎永不可过——卡片永久输出
// 「未认证 + 两极区间表」。λ 校准史（市场斜率两次实测、离散度计价）保留在 ADR 文档，
// 代码不再承载。改为按预算上限给答案：只约束候选，不折算质量×价格；每档选不超过该上限的模型中综合分最高者。
// 档界定义在综合相对成本指数上（100 = 池中位价，ADR-0003 口径），默认 20/100/300
// （即中位价的 0.2× / 1× / 3×）；模块级配置常量，新增/调整档位沿同一路径工作，
// 不产生散落分支。预算上限只影响推荐候选与展示，不影响任何分数、主榜名次、前沿与导出。
export const VALUE_TIER_BOUNDS = [20, 100, 300];

// 档名由预算上限派生（≤0.2× / ≤1× / ≤3× / 不限预算），配置单源：改档界档名自动跟随。
function tierLabel(high) {
  const multiple = (v) => `${v / 100}×`;
  if (high === Infinity) return "不限预算";
  return `≤${multiple(high)}`;
}

// 分价档冠军。准入与天梯一致（ADR-0023）：有综合分（≥2 榜的拟合产物）+ 综合成本，
// 缺榜不除名；缺综合分/成本的行不入榜、不占名次，仅返回数量供卡片尾部披露
// （ADR-0020 语义，长尾逐个列出无信息量也不构成排名主张）。
// 每档冠军 = 预算上限内综合分最高；综合分并列时优先选成本更低者，再按名称升序兜底，
// 因每档候选包含当前集合中所有更便宜模型，冠军不会被集合内更便宜且分数不低的模型支配。
// 空档返回 champion=null，由卡片如实披露；完整榜单仍按综合分降序、名称升序续排。
export function valueTiers(rows, { bounds = VALUE_TIER_BOUNDS } = {}) {
  const eligible = rows.filter(
    (r) =>
      Number.isFinite(r.composite) && Number.isFinite(r.cost) && r.cost > 0,
  );
  const out = eligible.map((r) => ({
    id: r.id,
    name: r.name,
    creator: r.creator,
    // openWeights 透传：性价比卡「仅开源」快筛按此判定（展示层过滤）
    openWeights: r.openWeights,
    composite: r.composite,
    cost: r.cost,
    // 覆盖榜数：行内 N/6 标注（available = 有效榜清单，与主榜口径同源）
    covered: r.covered ?? r.available?.length ?? 0,
    complete: r.complete === true,
  }));
  const tiers = [];
  for (const high of [...bounds, Infinity]) {
    // 各档是累计预算上限：更便宜的模型仍参与更高预算档的比较。
    const members = out.filter((r) => high === Infinity || r.cost <= high);
    const champion = members.length
      ? [...members].sort(
          (a, b) =>
            b.composite - a.composite ||
            a.cost - b.cost ||
            a.name.localeCompare(b.name),
        )[0]
      : null;
    tiers.push({
      label: tierLabel(high),
      count: members.length,
      champion,
    });
  }
  return {
    bounds,
    tiers,
    rows: out,
    excludedCount: rows.length - eligible.length,
  };
}

// ADR-0035 决策 7：档界美元换算锚取当前 profile 中有效成本来源中位数的几何平均，
// 只用于把当前口径的 0.2× / 1× / 3× 折成美元直觉，不参与分组与计分；
// 有效来源不足 2 时返回 null，卡片隐藏换算行。
export function costDollarAnchor(profile) {
  const medians = Object.values(profile?.medians ?? {}).filter(
    (v) => Number.isFinite(v) && v > 0,
  );
  if (medians.length < 2) return null;
  return Math.exp(
    medians.reduce((sum, v) => sum + Math.log(v), 0) / medians.length,
  );
}

// ADR-0022（经 2026-11-11 修订）：编程优先排序视图。编程分 = LiveBench「编程 / 长程代理 /
// 数据分析」三轴均分百分位（后端编码三件套：算法编码 + 长任务代理 + 数据处理/SQL；与榜单
// 百分位同刻度 0~100）；任一轴缺失即 null——未实测的能力不虚构。轴选型锚定 owner 后端场景：
// browser（浏览器操作）与 design（文档/前端设计）不是后端专项，browser 曾被混入、实证对
// 「强编码×未接浏览器」模型构成拖累/对「高浏览器×弱编码」模型构成抬升，双向失真，删；
// reasoning 与 coding 秩相关仅 0.448（n=29）——它是通用轴而非后端代理，混入即镜头漂移回
// 综合，拒。LiveBench suites 整包发布（7 轴覆盖恒一致），轴选择不产生额外置 null。
// 纯排序展示：编程视图不做成本折算（ADR-0035）。
export function codingIndices(rows) {
  const AXES = ["coding", "long_agentic", "data_analysis"];
  const pools = Object.fromEntries(
    AXES.map((axis) => [
      axis,
      rows
        .map((r) => r.representatives?.livebench?.suites?.[axis])
        .filter(Number.isFinite),
    ]),
  );
  const index = new Map();
  for (const r of rows) {
    const suites = r.representatives?.livebench?.suites;
    const parts = AXES.map((axis) => {
      const v = suites?.[axis];
      return Number.isFinite(v) ? percentile(v, pools[axis]) : null;
    });
    index.set(
      r.id,
      parts.every(Number.isFinite)
        ? parts.reduce((a, b) => a + b, 0) / parts.length
        : null,
    );
  }
  return index;
}

// ADR-0020/0035：完整性价比榜单的单一排序——综合分降序，精确并列按名称升序，
// 渲染次序确定（不随输入顺序漂移）。无法评估的行已在 valueTiers 门外
// （excludedCount 仅计数披露）。原调整分排序键随 ADR-0035 移除。
// ADR-0022：view="coding" 时按编程分降序；缺编程分的沉到尾部（未实测不参与
// 比较，也不消失——广度约束），缺省排序回退综合分降序 + 名称兜底。
export function valueRanking(
  tiered,
  { view = "composite", coding = null } = {},
) {
  const byComposite = (a, b) =>
    b.composite - a.composite || a.name.localeCompare(b.name);
  const byCoding = (a, b) => {
    const ca = coding?.get(a.id) ?? null;
    const cb = coding?.get(b.id) ?? null;
    if (ca == null && cb == null) return byComposite(a, b);
    if (ca == null) return 1;
    if (cb == null) return -1;
    return cb - ca || byComposite(a, b);
  };
  const cmp = view === "coding" ? byCoding : byComposite;
  const ranked = [...tiered.rows].sort(cmp);
  return { ranked, excludedCount: tiered.excludedCount };
}
