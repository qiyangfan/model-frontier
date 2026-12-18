import { Alert, Empty, Table, Tag } from "antd";
import Chart from "./Chart.jsx";
import { costFormat, formatTime, money } from "./presentation.mjs";
import { OPENCODE_GO_MONTHLY_PRICE_USD } from "../shared/sources.mjs";

const columns = [
  {
    title: "OpenCode Go 型号",
    dataIndex: "name",
    render: (name, row) => (
      <div className="min-w-[190px]">
        <b className="block text-[#345766]">{name}</b>
        <small className="text-[10px] text-[#91a1ac]">{row.apiModelId}</small>
      </div>
    ),
  },
  {
    title: "月额度（API 标价）",
    dataIndex: "monthlyUsageGo",
    render: (value) =>
      Number.isFinite(value) ? money(value) : "未提供有限额度",
  },
  {
    title: "现有综合成本倍数",
    dataIndex: "qualityModel",
    render: (model) =>
      Number.isFinite(model?.goBaseCost)
        ? costFormat(model.goBaseCost * 100, "composite")
        : "无法计算",
  },
  {
    title: "Go 等效成本",
    dataIndex: "qualityModel",
    render: (model) =>
      Number.isFinite(model?.cost)
        ? costFormat(model.cost, "opencodego")
        : "无法计算",
  },
  {
    title: "本站质量分",
    dataIndex: "qualityModel",
    render: (model) => model?.composite?.toFixed(1) ?? "—",
  },
  {
    title: "本站匹配模型",
    dataIndex: "qualityModel",
    render: (model) => model?.name ?? "—",
  },
  {
    title: "状态",
    dataIndex: "qualityModel",
    render: (model, row) => {
      if (!row.matchedModelId)
        return <Tag>{row.matchReason ?? "本站暂无匹配模型"}</Tag>;
      if (!Number.isFinite(row.monthlyUsageGo))
        return <Tag color="orange">未提供有限额度，未入图</Tag>;
      if (row.monthlyUsageGo <= 0)
        return (
          <Tag color="orange">
            {row.monthlyUsageGo === 0
              ? "月额度为 0，未入图"
              : "额度不是正数，未入图"}
          </Tag>
        );
      if (!model) return <Tag color="orange">本站质量分不足</Tag>;
      if (!model.plottable)
        return <Tag color="orange">{model.reason ?? "不满足绘图条件"}</Tag>;
      return model.frontier ? (
        <Tag color="green">帕累托前沿</Tag>
      ) : (
        <Tag color="blue">已绘制，非前沿</Tag>
      );
    },
  },
];

export default function GoPareto({
  source,
  catalog,
  rows,
  chartRef,
  onSelect,
}) {
  const plotted = rows.filter((row) => row.plottable).length;
  const matched = catalog.filter((row) => row.matchedModelId).length;
  const frontier = rows.filter((row) => row.frontier).length;

  return (
    <>
      <section className="panel mb-[18px] p-[22px] max-760:p-[15px]">
        <div className="eyebrow">
          {`OPENCODE GO · $${OPENCODE_GO_MONTHLY_PRICE_USD} / MONTH`}
        </div>
        <h2 className="mt-[7px] mb-[8px] text-[20px] font-semibold text-[#345766]">
          Go 额度等效成本 / 六榜质量前沿
        </h2>
        <p className="mb-[16px] text-[11px] leading-[1.9] text-[#718592]">
          横轴 = 现有综合成本倍数 ×（$10 月费 ÷ 单模型月 API
          标价额度）。例如综合成本为 0.16 倍、月额度为 $100 时，Go 等效成本为
          0.016
          倍。纵轴沿用本站六榜融合质量分，不改变原有评分和综合成本。OpenCode
          官方目录每次刷新更新；没有有限额度、可用综合成本或本站质量分的型号不进入帕累托图。
        </p>
        <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-[12px] max-760:grid-cols-1">
          <div className="rounded-[9px] bg-[#f7faf9] p-[13px]">
            <small className="block text-[10px] text-[#8a9e96]">目录型号</small>
            <b className="mt-[3px] block text-[18px] tabular-nums text-[#345766]">
              {source?.count ?? 0}
            </b>
          </div>
          <div className="rounded-[9px] bg-[#f7faf9] p-[13px]">
            <small className="block text-[10px] text-[#8a9e96]">
              匹配本站模型
            </small>
            <b className="mt-[3px] block text-[18px] tabular-nums text-[#345766]">
              {matched}
            </b>
          </div>
          <div className="rounded-[9px] bg-[#f7faf9] p-[13px]">
            <small className="block text-[10px] text-[#8a9e96]">
              可绘制点 / 前沿点
            </small>
            <b className="mt-[3px] block text-[18px] tabular-nums text-[#345766]">
              {plotted} / {frontier}
            </b>
          </div>
        </div>
        <p className="mt-[12px] mb-0 text-[10px] text-[#8c9ba5]">
          Go 目录最近成功获取：{formatTime(source?.fetchedAt)}
        </p>
        {source?.error && (
          <Alert
            className="mt-[14px]"
            type="warning"
            showIcon
            title={
              source.stale
                ? "OpenCode Go 刷新失败，当前使用上次成功获取的额度数据。"
                : "OpenCode Go 刷新失败，尚无可用额度数据。"
            }
            description={source.error}
          />
        )}
        {!source?.count && !source?.error && (
          <Alert
            className="mt-[14px]"
            type="info"
            showIcon
            title="尚未获取 OpenCode Go 目录。"
            description="点击页面上方的“从源站刷新”获取公开额度数据。"
          />
        )}
      </section>
      <section className="panel min-w-0 overflow-hidden pt-[23px] px-[23px] pb-[16px] max-760:pt-[20px] max-760:px-[13px] max-760:pb-[14px]">
        {plotted > 0 ? (
          <Chart
            rows={rows}
            frontierRows={rows}
            focus="all"
            onSelect={onSelect}
            chartRef={chartRef}
            costSource="opencodego"
            costProfile={null}
            highlightIds={null}
            searchActive={false}
          />
        ) : (
          <div className="flex h-[448px] items-center justify-center">
            <Empty description="当前没有同时具备本站质量分、可计算综合成本和有限 Go 月额度的可绘制模型。" />
          </div>
        )}
      </section>
      <section className="panel models-panel mt-[18px] overflow-hidden">
        <div className="table-toolbar flex items-center justify-between gap-[20px] px-[24px] py-[22px] max-1180:flex-col max-1180:items-start max-760:px-[17px]">
          <div>
            <h2>
              Go 目录型号{" "}
              <span className="ml-[6px] inline-block rounded-[5px] border border-[#dfede6] bg-[#f1f8f4] px-[7px] py-[1px] text-[10px] font-medium text-[#5d8d7e]">
                {catalog.length}
              </span>
            </h2>
            <p className="mb-0 mt-[7px] text-[10px] leading-[1.8] text-[#8c9ba5]">
              表格保留未匹配型号和无有限额度型号，并显示未进入图表的原因。
            </p>
          </div>
        </div>
        <Table
          rowKey="apiModelId"
          columns={columns}
          dataSource={catalog}
          pagination={{
            defaultPageSize: 15,
            showSizeChanger: true,
            pageSizeOptions: [15, 30, 60],
            showTotal: (count) => `${count} 个 Go 型号`,
          }}
          scroll={{ x: 1120 }}
          size="middle"
        />
      </section>
    </>
  );
}
