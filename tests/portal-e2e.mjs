import { chromium } from "playwright";
import { shareHash } from "../src/share.mjs";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
const base = process.env.FRONTIER_URL ?? "http://localhost:4317";
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const tab = async (name) => {
  const target = page.getByRole("tab", { name, exact: true });
  const clipped = await target.evaluate((el) => {
    const wrap = el.closest(".ant-tabs-nav-wrap").getBoundingClientRect();
    const tab = el.getBoundingClientRect();
    return tab.left < wrap.left || tab.right > wrap.right;
  });
  if (clipped) {
    await page.locator(".portal-tabs .ant-tabs-nav-more").click();
    await page.getByRole("option", { name, exact: true }).click();
    return;
  }
  await target.click();
};
const source = async (name) => {
  await page
    .locator(".ranking-intro .ant-segmented-item")
    .filter({ hasText: name })
    .click();
};
const overflow = async () => {
  await page.waitForFunction(
    () => document.documentElement.scrollWidth <= innerWidth,
  );
};
try {
  await mkdir("test-artifacts", { recursive: true });
  await page.goto(base + "/#overview");
  await page.evaluate(() => {
    localStorage.removeItem("frontier:preferences");
    localStorage.removeItem("frontier:comparison");
  });
  await page.reload();
  await page
    .getByRole("heading", { name: "综合能力领先", exact: true })
    .waitFor();
  await page.locator(".leader-row").first().waitFor();
  await page.getByRole("button", { name: "计算方法", exact: true }).click();
  const methodDrawer = page.getByRole("dialog");
  await methodDrawer.getByText(/全量发现六站模型/).waitFor();
  await methodDrawer.getByText(/六榜各一票，票不再只看输赢方向/).waitFor();
  await methodDrawer.getByRole("button", { name: "Close" }).click();
  await methodDrawer.waitFor({ state: "hidden" });
  await page.waitForFunction(() => {
    const saved = JSON.parse(localStorage.getItem("frontier:preferences"));
    return saved && !("preset" in saved) && !("scoringVersion" in saved);
  });
  await page.waitForFunction(() => !location.hash.includes("score="));
  assert.equal(
    await page.getByRole("tab", { name: "OpenCode Go", exact: true }).count(),
    1,
  );
  // 性价比首选卡片（ADR-0020/0023）：完整榜单至少 1 行、名次徽章从 1 起、夹具存在
  // 「暂无法评估」披露行；不写模型名与具体行数，不钉认证态（夹具重生成后认证与否可能翻转）
  const valueCard = page.locator(".value-pick-card");
  await valueCard
    .getByRole("heading", { name: "性价比首选", exact: true })
    .waitFor();
  assert.equal((await valueCard.locator(".leader-row").count()) >= 1, true);
  assert.equal(
    await valueCard.locator(".leader-row .rank-badge").first().textContent(),
    "1",
  );
  // 子串匹配「暂无法评估」披露行：不钉数量（随夹具数据漂移），只验证诚实披露存在
  await valueCard.getByText("暂无法评估").waitFor();
  // 编程优先视图（ADR-0022）：切换后榜单仍至少 1 行、名次徽章从 1 起；不钉编程名次，
  // 不钉夹具的编程数据覆盖（重生成后可能变化）。点击用 exact 匹配段控标签——
  // 编程视图说明文案里也含「综合性价比」字样，子串匹配会 strict 撞车
  await valueCard.getByText("编程优先", { exact: true }).click();
  assert.equal((await valueCard.locator(".leader-row").count()) >= 1, true);
  assert.equal(
    await valueCard.locator(".leader-row .rank-badge").first().textContent(),
    "1",
  );
  await valueCard.getByText("综合性价比", { exact: true }).click();
  // 快速筛选 chips（value-filter-chip）：仅开源/仅国产。开源与国产计数随夹具漂移，
  // 断言容差——chip 未置灰时点击后行数不增且恢复原行数；置灰（0 命中）只验存在。
  const openChip = valueCard
    .locator(".value-filter-chip", { hasText: "仅开源" })
    .first();
  const cnChip = valueCard
    .locator(".value-filter-chip", { hasText: "仅国产" })
    .first();
  await openChip.waitFor();
  await cnChip.waitFor();
  const rowsAll = await valueCard.locator(".leader-row").count();
  assert.ok(rowsAll >= 1);
  for (const chip of [openChip, cnChip]) {
    if (await chip.isDisabled()) continue;
    const chipLabel = (await chip.textContent()).trim();
    await chip.click();
    await page.waitForFunction(
      (label) =>
        [
          ...document.querySelectorAll(".value-pick-card .value-filter-chip"),
        ].some(
          (button) =>
            button.textContent.includes(label) &&
            button.getAttribute("aria-pressed") === "true",
        ),
      chipLabel,
    );
    const visibleModels = new Set(
      await valueCard
        .locator(".leader-row .model-link")
        .evaluateAll((models) =>
          models.map((model) => model.textContent.replace(/\s+/g, " ").trim()),
        ),
    );
    const championsAfter = await valueCard
      .locator(".tier-champion-row")
      .evaluateAll((tiers) =>
        tiers.map((tier) => ({
          champion:
            tier
              .querySelector(".model-link")
              ?.textContent.replace(/\s+/g, " ")
              .trim() ?? null,
          text: tier.textContent.replace(/\s+/g, " ").trim(),
          candidates: Number(tier.textContent.match(/(\d+) 个候选/)?.[1] ?? 0),
          score: Number(tier.querySelector(".leader-score b")?.textContent),
        })),
      );
    assert.equal(championsAfter.length, 4);
    assert.deepEqual(await valueCard.locator(".tier-badge").allTextContents(), [
      "≤0.2×",
      "≤1×",
      "≤3×",
      "不限预算",
    ]);
    assert.ok(
      championsAfter.every(
        (champion, index) =>
          index === 0 ||
          champion.candidates >= championsAfter[index - 1].candidates,
      ),
      "预算越高，候选数不能减少",
    );
    assert.ok(
      championsAfter
        .map((champion) => champion.score)
        .filter(Number.isFinite)
        .every(
          (score, index, scores) => index === 0 || score >= scores[index - 1],
        ),
      "预算提高时，推荐综合分不能下降",
    );
    for (const champion of championsAfter) {
      assert.ok(
        champion.champion === null || visibleModels.has(champion.champion),
        `筛选后的档冠军必须在当前可见模型中：${champion.champion}`,
      );
      if (champion.champion === null) {
        assert.match(champion.text, /该预算内暂无具备综合分与综合成本的候选/);
      }
    }
    // 名次徽章保持全榜口径：筛后首行徽章号 ≤ 全部行数（可跳号，不恒为 1）
    const firstBadge = Number(
      await valueCard.locator(".leader-row .rank-badge").first().textContent(),
    );
    assert.ok(firstBadge >= 1 && firstBadge <= rowsAll);
    await chip.click(); // 再次点击取消筛选
    await page.waitForFunction(
      (label) =>
        [
          ...document.querySelectorAll(".value-pick-card .value-filter-chip"),
        ].some(
          (button) =>
            button.textContent.includes(label) &&
            button.getAttribute("aria-pressed") === "false",
        ),
      chipLabel,
    );
    await page.waitForFunction(
      (n) =>
        document.querySelectorAll(".value-pick-card .leader-row").length === n,
      rowsAll,
    );
  }
  assert.equal(await valueCard.locator(".leader-row").count(), rowsAll);
  await page.goto(base + "/#stability?");
  await page
    .getByRole("heading", { name: "综合能力领先", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("tab", { name: "成本敏感性", exact: true }).count(),
    0,
  );
  await overflow();
  await page.screenshot({
    path: "test-artifacts/overview.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "对比开放权重领先模型", exact: true })
    .click();
  await page
    .getByRole("img", { name: "各榜排名分对比图", exact: true })
    .waitFor();
  assert.equal(await page.locator(".compare-facts").count(), 2);
  await page
    .getByRole("cell", { name: "Artificial Analysis · 排名分", exact: true })
    .waitFor();
  await page
    .getByRole("cell", { name: "Vals · 排名分", exact: true })
    .waitFor();
  await page
    .getByRole("cell", { name: "LiveBench · 排名分", exact: true })
    .waitFor();
  await page
    .getByRole("cell", { name: "Arena · 排名分", exact: true })
    .waitFor();
  await page
    .getByRole("cell", { name: "Arena · 投票数", exact: true })
    .waitFor();
  await page
    .getByRole("cell", {
      name: "ModelDial · 整轮后端评测估算费用（美元）",
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page.locator(".compare-selector .ant-select-selection-item").count(),
    3,
  );
  await overflow();
  await page.screenshot({ path: "test-artifacts/compare.png", fullPage: true });
  await page.reload();
  await page
    .getByRole("img", { name: "各榜排名分对比图", exact: true })
    .waitFor();
  assert.equal(
    await page.locator(".compare-selector .ant-select-selection-item").count(),
    3,
  );
  await page.getByRole("button", { name: "清空对比", exact: true }).click();
  await page
    .getByText("从排行榜勾选模型，或在上方搜索添加", { exact: true })
    .waitFor();
  await tab("融合排行榜");
  await page
    .locator(".controls .control-help")
    .getByText(
      /PK 对决：AA、Vals、LiveBench、Arena、ModelDial、SuperCLUE 各一票，票按同榜分差折成票权/,
    )
    .waitFor();
  assert.equal(
    await page
      .locator(".ranking-main-table")
      .getByRole("columnheader", { name: "数据提示", exact: true })
      .count(),
    0,
  );
  await page
    .locator(".ranking-main-table .ant-table-tbody tr[data-row-key]")
    .first()
    .waitFor();
  await overflow();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出当前榜单", exact: true }).click();
  const csv = await downloadPromise;
  assert.equal(csv.suggestedFilename(), "model-ranking.csv");
  const fusionCsv = await readFile(await csv.path(), "utf8");
  assert.ok(fusionCsv.includes("PK主积分"));
  assert.ok(fusionCsv.includes("评分口径"), "导出缺少评分口径列");
  assert.ok(fusionCsv.includes("数据时间"), "导出缺少数据时间列");
  const boxes = page.locator(
    ".ranking-main-table .ant-table-tbody tr[data-row-key] .ant-checkbox-input",
  );
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.getByRole("button", { name: "对比所选模型", exact: true }).click();
  await page
    .getByRole("img", { name: "各榜排名分对比图", exact: true })
    .waitFor();
  assert.equal(
    await page.locator(".compare-selector .ant-select-selection-item").count(),
    2,
  );
  await tab("融合排行榜");
  await source("Artificial Analysis");
  assert.equal(
    await page
      .getByRole("checkbox", { name: "包含历史配置", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page
      .getByRole("checkbox", { name: "包含估算配置", exact: true })
      .count(),
    0,
  );
  const nativeDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出当前榜单", exact: true }).click();
  const native = await nativeDownload;
  assert.equal(native.suggestedFilename(), "aa-ranking.csv");
  const nativeText = await readFile(await native.path(), "utf8");
  assert.ok(nativeText.includes("原始总分"));
  assert.ok(!nativeText.includes("综合分"));
  // 从当前排行榜行动态提取两个不同厂商名，验证实时预览、多选 chip OR 并集与一键清空
  const [firstTerm, secondTerm] = await page.evaluate(() => {
    const creators = [
      ...new Set(
        [...document.querySelectorAll(".ranking-table tr[data-row-key]")]
          .map((r) => r.querySelector("td small")?.textContent?.trim())
          .filter(Boolean),
      ),
    ];
    return creators.slice(0, 2);
  });
  assert.ok(firstTerm && secondTerm, "排行榜需至少有两个不同厂商供多选验证");
  const rankingSearch = page.getByRole("combobox", {
    name: "排行榜搜索",
    exact: true,
  });
  await rankingSearch.fill(firstTerm);
  await page.waitForFunction(
    (term) =>
      [...document.querySelectorAll(".ranking-table tr[data-row-key]")].every(
        (r) => r.textContent.toLowerCase().includes(term.toLowerCase()),
      ),
    firstTerm,
  );
  assert.ok(
    (await page.locator(".ranking-table tr[data-row-key]").count()) > 0,
  );
  await rankingSearch.press("Enter");
  await page
    .locator(".ranking-filters .ant-select-selection-item", {
      hasText: firstTerm,
    })
    .waitFor();
  await rankingSearch.fill(secondTerm);
  await rankingSearch.press("Enter");
  await page
    .locator(".ranking-filters .ant-select-selection-item", {
      hasText: secondTerm,
    })
    .waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    ([a, b]) => {
      const rows = [
        ...document.querySelectorAll(".ranking-table tr[data-row-key]"),
      ];
      return (
        rows.length > 0 &&
        rows.every((r) => {
          const text = r.textContent.toLowerCase();
          return (
            text.includes(a.toLowerCase()) || text.includes(b.toLowerCase())
          );
        })
      );
    },
    [firstTerm, secondTerm],
  );
  await page
    .locator(".ranking-filters .search-chip-select .ant-select-clear")
    .click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(
        ".ranking-filters .search-chip-select .ant-select-selection-item",
      ).length === 0,
  );
  await source("Vals");
  await page
    .getByText(
      "Vals 的原始总分与原生任务成本。不同任务协议和推理配置不能视为统一实验。",
      { exact: true },
    )
    .waitFor();
  await page
    .locator(".ranking-table")
    .getByRole("columnheader", {
      name: "输入 / 输出参考单价 USD 每百万 token",
      exact: true,
    })
    .waitFor();
  await source("LiveBench");
  await page
    .getByText(
      "LiveBench 分类分数的等权均分与原生任务成本；源站 Overall 可能采用不同权重。",
      { exact: true },
    )
    .waitFor();
  await page
    .locator(".ranking-table")
    .getByRole("columnheader", { name: "分类等权均分", exact: true })
    .waitFor();
  await source("Arena");
  await page
    .getByText(
      "Arena 文本总榜原始偏好评分；票数、区间与发布日期直接来自源站，不是融合置信度。该来源不提供任务成本。",
      { exact: true },
    )
    .waitFor();
  await page
    .locator(".ranking-table")
    .getByText("盲测投票数", { exact: false })
    .first()
    .waitFor();
  const arenaDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出当前榜单", exact: true }).click();
  const arenaCsvFile = await arenaDownload;
  assert.equal(arenaCsvFile.suggestedFilename(), "arena-ranking.csv");
  const arenaCsv = await readFile(await arenaCsvFile.path(), "utf8");
  assert.ok(arenaCsv.includes("原始总分"));
  assert.ok(arenaCsv.includes("投票数"), "Arena 导出缺少投票数列");
  assert.ok(arenaCsv.includes("发布日期"), "Arena 导出缺少发布日期列");
  await source("ModelDial");
  const modelDialTable = page.locator(".ranking-main-table");
  const dollarCell = page.getByRole("cell", { name: /^\$\d/ });
  const pricedRow = modelDialTable
    .locator("tr[data-row-key]")
    .filter({ has: dollarCell })
    .first();
  const modelDialCost = await pricedRow
    .getByRole("cell", { name: /^\$\d/ })
    .first()
    .innerText();
  await pricedRow.locator(".model-link").click();
  const modelDialDetail = page.getByRole("dialog");
  const costDetails = modelDialDetail.getByRole("table").filter({
    has: page.getByRole("columnheader", { name: "基准中位数", exact: true }),
  });
  const costCells = costDetails
    .getByRole("row")
    .filter({ hasText: "ModelDial" })
    .getByRole("cell");
  assert.equal(await costCells.nth(1).innerText(), modelDialCost);
  assert.match(await costCells.nth(2).innerText(), /^\$\d/);
  await costDetails
    .getByRole("columnheader", { name: "原始成本（美元）", exact: true })
    .waitFor();
  await modelDialDetail
    .getByText(`整轮后端评测估算费用（美元） ${modelDialCost}`)
    .waitFor();
  await modelDialDetail.getByRole("button", { name: "Close" }).click();
  await modelDialDetail.waitFor({ state: "hidden" });
  await modelDialTable
    .getByRole("columnheader", {
      name: "整轮后端评测估算费用（美元）",
      exact: true,
    })
    .waitFor();
  const modelDialDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出当前榜单", exact: true }).click();
  const modelDialCsvFile = await modelDialDownload;
  const modelDialCsv = await readFile(await modelDialCsvFile.path(), "utf8");
  const [modelDialHeader] = modelDialCsv.split("\r\n", 1);
  assert.ok(modelDialHeader.includes('"整轮后端评测估算费用（美元）"'));
  await source("融合总榜");
  await page.screenshot({
    path: "test-artifacts/rankings.png",
    fullPage: true,
  });
  const coverageDiagnostic = page.locator(".coverage-cohort-diagnostic");
  const coverageSummary = coverageDiagnostic.locator("summary");
  await coverageSummary.click();
  await coverageDiagnostic
    .getByText(/只纳入所选榜单都有有效分的模型/)
    .waitFor();
  const coverageCount = Number(
    (await coverageSummary.innerText()).match(/· (\d+) 个模型/)?.[1],
  );
  const coverageSelect = coverageDiagnostic.getByRole("combobox", {
    name: "同一组榜单对照",
  });
  await coverageSelect.waitFor();
  let selectedCoverageMask = null;
  let selectedCoverageLabel = null;
  if (coverageCount >= 2) {
    const coverageTable = coverageDiagnostic.locator(".coverage-cohort-table");
    await coverageTable
      .getByRole("columnheader", { name: "对照 PK 积分", exact: true })
      .waitFor();
    await coverageDiagnostic
      .locator(".coverage-cohort-table")
      .getByRole("columnheader", { name: "主榜名次", exact: true })
      .waitFor();
    await coverageSelect.click();
    const coverageOptions = page.getByRole("option");
    const coverageOptionCount = await coverageOptions.count();
    assert.ok(coverageOptionCount >= 1, "榜单组合对照选项为空");
    if (coverageOptionCount > 1) {
      const initialCoverageMask = await page.evaluate(() =>
        new URLSearchParams(location.hash.split("?")[1] ?? "").get("cm"),
      );
      await coverageOptions.nth(1).click();
      await page.waitForFunction((previous) => {
        const current = new URLSearchParams(
          location.hash.split("?")[1] ?? "",
        ).get("cm");
        return current && current !== previous;
      }, initialCoverageMask);
      // 地址栏同步有 250ms 去抖（见 main.jsx 的 shareTarget effect）：上面检测到的
      // 变化可能仍是上一次待写入的旧值，此刻读 cm 会与选择器显示的口径不一致。
      // 等一个完整去抖窗口再读，保证 cm 与标签同源。
      await page.waitForTimeout(400);
      selectedCoverageMask = await page.evaluate(() =>
        new URLSearchParams(location.hash.split("?")[1] ?? "").get("cm"),
      );
      selectedCoverageLabel = await coverageSelect
        .locator("xpath=..")
        .innerText();
      assert.ok(selectedCoverageMask, "选择榜单组合后分享链接没有 cm 参数");
      await page.reload();
      await coverageSummary.click();
      await page.waitForFunction((expectedLabel) => {
        const select = document.querySelector("#coverage-mask-select");
        return select?.parentElement?.innerText.trim() === expectedLabel;
      }, selectedCoverageLabel);
      assert.equal(
        await page.evaluate(() =>
          new URLSearchParams(location.hash.split("?")[1] ?? "").get("cm"),
        ),
        selectedCoverageMask,
        "重开分享链接后榜单组合参数发生变化",
      );
      assert.equal(
        await coverageDiagnostic
          .getByRole("combobox", { name: "同一组榜单对照" })
          .locator("xpath=..")
          .innerText(),
        selectedCoverageLabel,
        "重开分享链接后没有恢复所选榜单组合",
      );
    }
  } else {
    await coverageDiagnostic
      .getByText(/没有至少两个模型拥有相同的两榜以上有效数据/)
      .waitFor();
  }
  await coverageSummary.click();
  // 厂商快捷筛选：chip 多选叠加、再次点击反选，激活态以「|」并入 cr 写入分享链接
  await page
    .locator(".ranking-table .creator-chip", { hasText: "DeepSeek" })
    .click();
  await page.waitForFunction(() => {
    const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
    return params.get("cr") === "DeepSeek";
  });
  assert.ok(
    (await page.locator(".ranking-main-table tr[data-row-key]").count()) > 0,
  );
  await page.waitForFunction(() =>
    [
      ...document.querySelectorAll(".ranking-main-table tr[data-row-key]"),
    ].every((r) => r.textContent.includes("DeepSeek")),
  );
  // 叠加 Kimi：两厂商并存，行都来自其中之一；反选 DeepSeek 后只剩 Kimi
  await page
    .locator(".ranking-table .creator-chip", { hasText: "Kimi" })
    .click();
  await page.waitForFunction(() => {
    const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
    return params.get("cr") === "DeepSeek|Kimi";
  });
  await page.waitForFunction(() => {
    const rows = [
      ...document.querySelectorAll(".ranking-main-table tr[data-row-key]"),
    ];
    return (
      rows.length > 0 &&
      rows.every(
        (r) =>
          r.textContent.includes("DeepSeek") || r.textContent.includes("Kimi"),
      )
    );
  });
  await page
    .locator(".ranking-table .creator-chip", { hasText: "DeepSeek" })
    .click();
  await page.waitForFunction(() => {
    const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
    return params.get("cr") === "Kimi";
  });
  await page.waitForFunction(() =>
    [
      ...document.querySelectorAll(".ranking-main-table tr[data-row-key]"),
    ].every((r) => r.textContent.includes("Kimi")),
  );
  await page
    .locator('.ranking-table .creator-chip[aria-pressed="true"]')
    .click();
  await page.waitForFunction(() => !location.hash.includes("cr="));
  // 探索页表格厂商过滤与帕累托快选互相独立。
  await tab("前沿探索");
  await page
    .getByRole("combobox", { name: "表格厂商筛选", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "表格厂商筛选", exact: true })
    .fill("Kimi");
  await page.getByRole("option", { name: "Kimi", exact: true }).click();
  // 多选下拉选完不自动收起，先关掉再继续，避免遮挡后续点击
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => location.hash.includes("cr=Kimi"));
  assert.ok((await page.locator(".models-panel tr[data-row-key]").count()) > 0);
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".models-panel tr[data-row-key]")].every(
      (r) => r.textContent.includes("Kimi"),
    ),
  );
  // 帕累托快选 chips：点击写入 pv（不再镜像进搜索框），多选叠加、再次点击反选
  await page
    .locator(".pareto-vendor-search .creator-chip", { hasText: "DeepSeek" })
    .click();
  await page.waitForFunction(() => {
    const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
    return params.get("cr") === "Kimi" && params.get("pv") === "DeepSeek";
  });
  assert.equal(
    await page.getByRole("combobox", { name: "帕累托搜索" }).inputValue(),
    "",
  );
  assert.equal(
    await page
      .locator(".chart-heading .search-chip-select .ant-select-selection-item")
      .count(),
    0,
  );
  assert.match(await page.locator(".search-hint").innerText(), /全部点位保留/);
  // 叠加 Anthropic 成双值，反选 DeepSeek 后只剩 Anthropic
  await page
    .locator(".pareto-vendor-search .creator-chip", { hasText: "Anthropic" })
    .click();
  await page.waitForFunction(() => {
    const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
    return params.get("pv") === "DeepSeek|Anthropic";
  });
  await page
    .locator(".pareto-vendor-search .creator-chip", { hasText: "DeepSeek" })
    .click();
  await page.waitForFunction(() => {
    const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
    return params.get("pv") === "Anthropic";
  });
  assert.ok(
    (await page.locator(".models-panel tr[data-row-key]").count()) > 0,
    "帕累托快选不应清除表格厂商过滤",
  );
  await page
    .locator('.pareto-vendor-search .creator-chip[aria-pressed="true"]')
    .click();
  await page.waitForFunction(() => {
    const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
    return params.get("pv") === null && params.get("cr") === "Kimi";
  });
  await page
    .locator('.models-panel .creator-chip[aria-pressed="true"]')
    .click();
  await page.waitForFunction(() => !location.hash.includes("cr="));
  // 探索页「过滤模型表格」多选 chip（从当前表头两行取厂商验证 OR 并集与 URL q 参数）
  const [tableTermA, tableTermB] = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll(".models-panel tr[data-row-key]")]
        .map((r) => r.querySelector("td small")?.textContent?.trim())
        .filter(Boolean),
    ),
  ]);
  assert.ok(tableTermA && tableTermB);
  const tableSearch = page.getByRole("combobox", {
    name: "过滤模型表格",
    exact: true,
  });
  await tableSearch.fill(tableTermA);
  await tableSearch.press("Enter");
  await tableSearch.fill(tableTermB);
  await tableSearch.press("Enter");
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    ([a, b]) => {
      const rows = [
        ...document.querySelectorAll(".models-panel tr[data-row-key]"),
      ];
      return (
        rows.length > 0 &&
        rows.every((r) => {
          const text = r.textContent.toLowerCase();
          return (
            text.includes(a.toLowerCase()) || text.includes(b.toLowerCase())
          );
        })
      );
    },
    [tableTermA, tableTermB],
  );
  await page
    .locator(".models-panel .search-chip-select .ant-select-clear")
    .click();
  await page.waitForFunction(() => !location.hash.includes("q="));
  // 模型范围三值决定「谁在视图里」与哪条前沿线成立；全部模型视图下三条线三选一。
  // 仅国产：全球前沿线退出（对其余点算前沿不成立），国产前沿自动选中。
  await page
    .getByLabel("模型范围")
    .getByText("仅国产", { exact: true })
    .click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".chart-legend button")].every(
      (b) => !b.textContent.includes("全球前沿"),
    ),
  );
  const legendLine = (name) => page.locator(".chart-legend").getByText(name);
  const cnLegend = legendLine("国产前沿");
  await cnLegend.waitFor();
  assert.equal(await cnLegend.getAttribute("aria-pressed"), "true");
  await page
    .getByLabel("模型范围")
    .getByText("全部模型", { exact: true })
    .click();
  // 切回全部模型：全球前沿回归并保持选中；点国产前沿即互斥切换
  const globalLegend = legendLine("全球前沿");
  await globalLegend.waitFor();
  assert.equal(await globalLegend.getAttribute("aria-pressed"), "true");
  assert.equal(await cnLegend.getAttribute("aria-pressed"), "false");
  await cnLegend.click();
  assert.equal(await cnLegend.getAttribute("aria-pressed"), "true");
  assert.equal(await globalLegend.getAttribute("aria-pressed"), "false");
  await globalLegend.click();
  assert.equal(await globalLegend.getAttribute("aria-pressed"), "true");
  await tab("融合排行榜");
  // 能力维度、口径差异、预算筛选与分享链接
  await page
    .getByRole("checkbox", { name: "LiveBench 能力维度", exact: true })
    .check();
  await page
    .locator(".ranking-main-table")
    .getByRole("columnheader", { name: /编程/ })
    .waitFor();
  await page
    .getByRole("checkbox", { name: "LiveBench 能力维度", exact: true })
    .uncheck();
  assert.equal(
    await page
      .getByRole("group", { name: "覆盖口径差异", exact: true })
      .count(),
    0,
    "融合排行榜不再展示覆盖口径差异面板",
  );
  await page
    .getByRole("combobox", { name: "预算成本来源", exact: true })
    .click();
  const budgetOptions = page.locator(
    ".ant-select-dropdown:visible .ant-select-item-option",
  );
  await budgetOptions.first().waitFor();
  assert.deepEqual(await budgetOptions.allTextContents(), [
    "不限制",
    "Artificial Analysis",
    "Vals",
    "LiveBench",
  ]);
  await budgetOptions
    .filter({ has: page.getByText("Artificial Analysis", { exact: true }) })
    .click();
  await page
    .getByRole("spinbutton", { name: "预算上限，美元每次任务", exact: true })
    .fill("1");
  await page.locator(".budget-note").waitFor();
  assert.equal(
    await page.getByText("该来源当前被质量排除", { exact: false }).count(),
    0,
  );
  await overflow();
  await page
    .getByRole("spinbutton", { name: "预算上限，美元每次任务", exact: true })
    .fill("");
  await page
    .getByRole("combobox", { name: "预算成本来源", exact: true })
    .click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ has: page.getByText("不限制", { exact: true }) })
    .click();
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  await page
    .getByRole("switch", { name: "排除过期或失败缓存", exact: true })
    .check();
  await page.getByRole("button", { name: "复制分享链接", exact: true }).click();
  await page.getByRole("button", { name: "已复制链接", exact: true }).waitFor();
  const shareLink = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(
    shareLink.includes("#rankings?") &&
      shareLink.includes("es=1") &&
      shareLink.includes("sel="),
    "分享链接缺少口径参数：" + shareLink,
  );
  await page
    .getByRole("switch", { name: "排除过期或失败缓存", exact: true })
    .uncheck();
  await page.goto(base + "/#rankings?p=equal&ms=3");
  await page.reload();
  await page
    .locator(".scoring-context")
    .getByText(/六榜各一票/)
    .waitFor();
  await page
    .locator(".scoring-context")
    .getByText(/至少 2 榜/)
    .waitFor();
  // 同文档粘贴分享链接（仅 hash 变化、不重载）也必须恢复口径，而不是被状态同步覆盖。
  await page.evaluate(() => {
    location.hash = "#rankings?cs=vals&ms=1";
  });
  await page
    .locator(".scoring-context")
    .getByText(/至少 2 榜/)
    .waitFor();
  await page
    .locator(".ranking-main-table")
    .getByRole("columnheader", { name: "Vals 每次测试成本", exact: true })
    .waitFor();
  // 带参数链接缺省字段一律取默认值（与 reload 一致），不回落本地偏好：上一步已把 cs=vals 写入本地偏好。
  await page.goto(base + "/#rankings?p=equal&ms=1");
  await page.reload();
  await page
    .locator(".ranking-main-table")
    .getByRole("columnheader", {
      name: "综合相对成本（基准 1 倍）",
      exact: true,
    })
    .waitFor();
  // 当前成本与质量设置跨页面保留，评分规则始终相同。
  await tab("模型对比");
  await page
    .locator(".scoring-context")
    .getByText(/六榜各一票/)
    .waitFor();
  await page
    .locator(".scoring-context")
    .getByText(/至少 10 个有效对手/)
    .waitFor();
  assert.equal(
    await page.locator(".compare-selector .ant-select-selection-item").count(),
    2,
  );
  // 带过时参数的地址仍统一使用当前规则；正式积分与原始分差同时可查。
  // 不写死模型 ID：对比对沿用上面从排行榜勾选的前两行，随当前数据自愈，
  // 夹具与实时数据都能给出裁决（写死 ID 会在源站下架模型后超时）。
  await page.evaluate(() => {
    location.hash = "#compare?score=majority";
  });
  await page.locator(".majority-comparison").waitFor();
  await page
    .locator(".majority-comparison")
    .getByRole("columnheader", { name: "共同有效榜", exact: true })
    .waitFor();
  await page
    .locator(".majority-comparison")
    .getByText(/\d+\/\d+ 榜 · (计入 PK|不计 PK)/)
    .waitFor();
  // 票数随来源清单变化，只锁定「有裁决」与 Arena 计票列存在
  await page
    .locator(".majority-comparison")
    .getByRole("columnheader", { name: "Arena", exact: true })
    .waitFor();
  // 结果列带票数、净票权与胜份；数值随来源清单与夹具漂移，只锁格式不锁数值
  await page
    .locator(".majority-comparison")
    .getByText(
      /∶\d+（\d+ 平票）· 净票权 [+-]?\d+\.\d+ · 胜份 \d\.\d+ · (左方获胜|右方获胜|对决平局)/,
    )
    .waitFor();
  await page.reload();
  await page
    .locator(".majority-comparison")
    .getByText(
      /∶\d+（\d+ 平票）· 净票权 [+-]?\d+\.\d+ · 胜份 \d\.\d+ · (左方获胜|右方获胜|对决平局)/,
    )
    .waitFor();
  await page.evaluate(() => {
    location.hash = "#compare?score=majority2";
  });
  await page
    .getByRole("cell", {
      name: "榜单位次均值（仅 PK 同分排序）",
      exact: true,
    })
    .waitFor();
  await page.reload();
  await page
    .getByRole("cell", {
      name: "榜单位次均值（仅 PK 同分排序）",
      exact: true,
    })
    .waitFor();
  await tab("融合排行榜");
  assert.equal(
    await page.getByRole("combobox", { name: "权重预设", exact: true }).count(),
    0,
  );
  assert.equal(
    await page
      .getByRole("combobox", { name: "最低榜单覆盖", exact: true })
      .count(),
    0,
  );
  await page
    .locator(".ranking-main-table")
    .getByRole("columnheader", { name: "PK 主积分", exact: true })
    .waitFor();
  const opponentCount = page
    .locator(".ranking-main-table")
    .getByText(/\d+ 个对手/)
    .first();
  await opponentCount.hover();
  await page.getByText(/双方共有 2 个有效评分榜/).waitFor();
  const majorityExport = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出当前榜单", exact: true }).click();
  const majorityCsv = await readFile(
    await (await majorityExport).path(),
    "utf8",
  );
  assert.ok(majorityCsv.includes("6 榜各一票、票权按同榜分差折算"));
  assert.ok(
    majorityCsv.includes(
      "6 榜各一票·票权按同榜分差折算 Bradley-Terry（主榜至少 10 个有效对手，位次均值仅同分排序）",
    ),
  );
  assert.ok(majorityCsv.includes("2 个离散度给半票"));
  assert.ok(majorityCsv.includes("离散度 Artificial Analysis"));
  assert.ok(majorityCsv.includes("位次均值仅同分排序"));
  assert.ok(majorityCsv.includes("主榜至少 10 个有效对手"));
  assert.ok(majorityCsv.includes("BT强度θ"));
  assert.ok(majorityCsv.includes("现行综合分（Copeland）"));
  assert.ok(majorityCsv.includes("名次差"));
  assert.ok(majorityCsv.includes("双方共有2个有效评分榜的对局数"));
  await tab("模型对比");
  await page.locator(".method-comparison").waitFor();
  await page
    .locator(".method-comparison")
    .getByRole("columnheader", { name: "BT 名次", exact: true })
    .waitFor();
  await page
    .locator(".method-comparison")
    .getByRole("columnheader", {
      name: "现行 Copeland 胜率",
      exact: true,
    })
    .waitFor();
  // 全默认分享也必须覆盖接收方不同的本机偏好。
  const receiver = await browser.newPage();
  try {
    await receiver.addInitScript(() =>
      localStorage.setItem(
        "frontier:preferences",
        JSON.stringify({
          costSchemaVersion: 2,
          costSource: "aa",
          excludeStale: true,
        }),
      ),
    );
    await receiver.goto(base + "/" + shareHash("rankings"));
    await receiver
      .locator(".ranking-main-table")
      .getByRole("columnheader", {
        name: "综合相对成本（基准 1 倍）",
        exact: true,
      })
      .waitFor();
    for (const retired of ["允许 AA 估算分数", "排除历史配置"]) {
      assert.equal(
        await receiver
          .getByRole("switch", { name: retired, exact: true })
          .count(),
        0,
        "已退役空转开关不应再渲染：" + retired,
      );
    }
    assert.equal(
      await receiver
        .getByRole("switch", { name: "排除过期或失败缓存", exact: true })
        .isChecked(),
      false,
      "默认分享不应继承接收方偏好：排除过期或失败缓存",
    );
  } finally {
    await receiver.close();
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await overflow();
  await page.screenshot({
    path: "test-artifacts/compare-mobile.png",
    fullPage: true,
  });
  await tab("综合总览");
  await overflow();
  await page.screenshot({
    path: "test-artifacts/overview-mobile.png",
    fullPage: true,
  });
  await tab("融合排行榜");
  await overflow();
  await page.screenshot({
    path: "test-artifacts/rankings-mobile.png",
    fullPage: true,
  });
  await page.locator(".ranking-main-table .ant-table-content").evaluate((e) => {
    e.scrollLeft = 450;
  });
  assert.ok(
    (await page
      .locator(".ranking-main-table .ant-table-content")
      .evaluate((e) => e.scrollLeft)) > 0,
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 812, height: 375 });
  await overflow();
  await tab("模型对比");
  await overflow();
  await page.goBack();
  await page
    .getByRole("tab", { name: "融合排行榜", exact: true })
    .getAttribute("aria-selected")
    .then((v) => assert.equal(v, "true"));
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        passed: true,
        pages: 5,
        checks: [
          "overview",
          "six-source rankings",
          "arena native board and evidence",
          "native full configurations",
          "native export",
          "fusion export metadata",
          "search",
          "row selection",
          "comparison persistence",
          "raw cost and suites",
          "livebench suite columns",
          "scope difference panel removed",
          "single scoring rule without formula parameters",
          "default share overrides recipient preferences",
          "majority ballots, raw differences and export",
          "budget filter",
          "share link copy and restore",
          "share defaults override local prefs",
          "shared current settings",
          "375px pages",
          "landscape",
          "reduced motion",
        ],
        errors,
      },
      null,
      2,
    ),
  );
} catch (e) {
  await page.screenshot({
    path: "test-artifacts/portal-failure.png",
    fullPage: true,
  });
  throw e;
} finally {
  await browser.close();
}
