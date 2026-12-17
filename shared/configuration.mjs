const EFFORT_RANK = {
  minimal: 0,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
};

export function configurationSettings(configuration) {
  const normalized = String(configuration ?? "")
    .trim()
    .toLowerCase();
  // 只识别设置括号、明确末尾设置或独立 effort 值，避免把模型名中的 High / Thinking 当作档位。
  const standalone =
    /^(?:xhigh|max|high|medium|low|minimal|reasoning|non-reasoning|thinking|nonthinking)$/.test(
      normalized,
    )
      ? normalized
      : "";
  const suffix =
    normalized.match(
      /[-\s](xhigh|max|high|medium|low|minimal|non-reasoning|reasoning|thinking|nonthinking)(?:[-\s]\d+k)?$/,
    )?.[1] ?? "";
  const text = [
    standalone,
    ...(normalized.match(/\([^)]*\)/g) ?? []),
    suffix,
  ].join(" ");
  return {
    effort:
      text.match(
        /(?:^|[\s(,\-])(xhigh|max|high|medium|low|minimal)(?=$|[\s),\-])/,
      )?.[1] ?? null,
    mode: /non[-\s]?reasoning|non[-\s]?thinking/.test(text)
      ? "non-reasoning"
      : /\breasoning\b|\bthinking\b/.test(text)
        ? "reasoning"
        : null,
    fallback: /\bfallback\b/.test(text),
  };
}

export function effortRank(effort) {
  return Object.hasOwn(EFFORT_RANK, effort) ? EFFORT_RANK[effort] : null;
}
