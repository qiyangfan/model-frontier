import { configurationSettings, effortRank } from "./configuration.mjs";

// 非估算、非历史配置优先；候选配置可比较时取最高 effort，否则沿用最高分。
export function selectRepresentative(rows) {
  if (!rows.length) return undefined;
  const quality = (a, b) =>
    Number(!!a.estimated) - Number(!!b.estimated) ||
    Number(!!a.deprecated) - Number(!!b.deprecated);
  const first = [...rows].sort(quality)[0];
  const candidates = rows.filter(
    (r) =>
      !!r.estimated === !!first.estimated &&
      !!r.deprecated === !!first.deprecated,
  );
  const scored = candidates.filter((r) => Number.isFinite(r.score));
  const pool = scored.length ? scored : candidates;
  const ranked = pool.map((row) => ({
    row,
    settings: configurationSettings(row.configuration ?? row.name),
  }));
  const comparableEffort =
    ranked.every(({ settings }) => settings.effort !== null) &&
    ranked.every(({ settings }) => settings.mode === ranked[0].settings.mode);
  return ranked.sort(
    (a, b) =>
      (comparableEffort
        ? effortRank(b.settings.effort) - effortRank(a.settings.effort)
        : 0) ||
      (Number.isFinite(b.row.score) ? b.row.score : -Infinity) -
        (Number.isFinite(a.row.score) ? a.row.score : -Infinity) ||
      (a.row.costTask ?? Infinity) - (b.row.costTask ?? Infinity),
  )[0].row;
}
