import type { EChartsCoreOption } from 'echarts/core';
import type { Candle, IntradayPoint } from './market';
import { fmtNumber, fmtPrice, fmtSmart, toNumber } from './format';

const UP = '#f25f6b';
const DOWN = '#18c596';
const FLAT = '#93a4bb';
const GOLD = '#efc36b';
const TEXT = '#dbe5f3';
const MUTED = '#7d8ea6';
const GRID_LINE = 'rgba(148, 163, 184, 0.10)';
const AXIS_LINE = 'rgba(148, 163, 184, 0.22)';
const FONT = 'Inter, "PingFang SC", "Microsoft YaHei", sans-serif';
const TOOLTIP_BG = 'rgba(9, 15, 27, 0.96)';
const TOOLTIP_BORDER = 'rgba(148, 163, 184, 0.24)';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function tooltipStyle() {
  return {
    backgroundColor: TOOLTIP_BG,
    borderColor: TOOLTIP_BORDER,
    borderWidth: 1,
    padding: [10, 12] as [number, number],
    textStyle: { color: TEXT, fontSize: 12, fontFamily: FONT },
    extraCssText: 'border-radius:10px;box-shadow:0 14px 40px rgba(0,0,0,.45);',
    confine: true,
    transitionDuration: 0,
  };
}

function tooltipRow(label: string, value: string, color?: string): string {
  return `<div style="display:flex;justify-content:space-between;gap:22px;line-height:1.85;"><span style="color:${MUTED}">${escapeHtml(label)}</span><span style="font-variant-numeric:tabular-nums;color:${color || TEXT};font-weight:600;">${escapeHtml(value)}</span></div>`;
}

function movingAverage(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = [];
  let sum = 0;
  for (let i = 0; i < closes.length; i += 1) {
    sum += closes[i]!;
    if (i >= period) sum -= closes[i - period]!;
    out.push(i >= period - 1 ? Number((sum / period).toFixed(3)) : null);
  }
  return out;
}

function klineAxisLabel(label: string): string {
  // "2026-12-18" → "12-18"; intraday style labels stay intact.
  if (/^\d{4}-\d{2}-\d{2}$/.test(label)) return label.slice(5);
  return label;
}

export function buildKlineOption(candles: Candle[], title = ''): EChartsCoreOption {
  const closes = candles.map((c) => c.close);
  const xLabels = candles.map((c) => c.label);
  const ma5 = movingAverage(closes, 5);
  const ma10 = movingAverage(closes, 10);
  const ma20 = movingAverage(closes, 20);
  const volumes = candles.map((c) => (c.volume === null ? null : c.volume));
  const volumeColors = candles.map((c) => (c.close >= c.open ? UP : DOWN)).map((color) => ({ color }));
  const visible = Math.min(candles.length, 90);
  const zoomStart = candles.length > 0 ? Math.max(0, 100 - (visible / candles.length) * 100) : 0;

  const option: EChartsCoreOption = {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { fontFamily: FONT, color: TEXT },
    legend: {
      top: 4,
      left: 4,
      itemWidth: 14,
      itemHeight: 2,
      itemGap: 18,
      icon: 'roundRect',
      textStyle: { color: MUTED, fontSize: 11 },
      data: ['MA5', 'MA10', 'MA20'],
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', lineStyle: { color: 'rgba(148,163,184,.4)', type: 'dashed' }, crossStyle: { color: 'rgba(148,163,184,.4)' }, label: { backgroundColor: '#24314d', color: '#e7eefb' } },
      ...tooltipStyle(),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params];
        const first = list[0] as { dataIndex?: number } | undefined;
        const index = typeof first?.dataIndex === 'number' ? first.dataIndex : -1;
        const c = candles[index];
        if (!c) return '';
        const prev = index > 0 ? candles[index - 1] : undefined;
        const change = prev ? c.close - prev.close : null;
        const pct = prev && prev.close !== 0 ? (change! / prev.close) * 100 : null;
        const changeColor = change === null ? MUTED : change > 0 ? UP : change < 0 ? DOWN : FLAT;
        const maRow = [
          ['MA5', ma5[index]],
          ['MA10', ma10[index]],
          ['MA20', ma20[index]],
        ]
          .filter(([, value]) => value !== null && value !== undefined)
          .map(([label, value]) => tooltipRow(String(label), fmtNumber(value, 2)))
          .join('');
        return [
          `<div style="font-weight:650;margin-bottom:4px;color:#f0f5ff;">${escapeHtml(c.label)}${title ? ` · ${escapeHtml(title)}` : ''}</div>`,
          tooltipRow('开盘', fmtPrice(c.open)),
          tooltipRow('最高', fmtPrice(c.high), UP),
          tooltipRow('最低', fmtPrice(c.low), DOWN),
          tooltipRow('收盘', fmtPrice(c.close), changeColor),
          tooltipRow('涨跌额', change === null ? '—' : `${change > 0 ? '+' : ''}${fmtPrice(change)}`, changeColor),
          tooltipRow('涨跌幅', pct === null ? '—' : `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`, changeColor),
          tooltipRow('成交量', c.volume === null ? '—' : fmtSmart(c.volume)),
          tooltipRow('成交额', c.amount === null ? '—' : fmtSmart(c.amount)),
          maRow ? `<div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(148,163,184,.16);">${maRow}</div>` : '',
        ].join('');
      },
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: [
      { left: 10, right: 62, top: 42, height: '56%', containLabel: true },
      { left: 10, right: 62, top: '74%', height: '13%', containLabel: true },
    ],
    xAxis: [
      {
        type: 'category',
        data: xLabels,
        boundaryGap: true,
        axisLine: { lineStyle: { color: AXIS_LINE } },
        axisTick: { show: false },
        axisLabel: { color: MUTED, fontSize: 11, margin: 12, hideOverlap: true, formatter: (value: string) => klineAxisLabel(value) },
        splitLine: { show: false },
        axisPointer: { z: 100 },
      },
      {
        type: 'category',
        gridIndex: 1,
        data: xLabels,
        boundaryGap: true,
        axisLine: { lineStyle: { color: AXIS_LINE } },
        axisTick: { show: false },
        axisLabel: { show: false },
        axisPointer: { show: false },
      },
    ],
    yAxis: [
      {
        scale: true,
        position: 'right',
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: MUTED, fontSize: 11, formatter: (value: number) => (Math.abs(value) >= 10000 ? fmtSmart(value, 2) : fmtNumber(value, 2)) },
        splitLine: { lineStyle: { color: GRID_LINE, type: 'dashed' } },
      },
      {
        scale: true,
        gridIndex: 1,
        position: 'right',
        splitNumber: 2,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: MUTED, fontSize: 10, formatter: (value: number) => fmtSmart(value, 1) },
        splitLine: { show: false },
      },
    ],
    dataZoom: [
      { type: 'inside', xAxisIndex: [0, 1], start: zoomStart, end: 100, filterMode: 'none', zoomOnMouseWheel: true, moveOnMouseMove: true },
      {
        type: 'slider',
        xAxisIndex: [0, 1],
        bottom: 4,
        height: 18,
        start: zoomStart,
        end: 100,
        borderColor: 'rgba(148,163,184,.12)',
        backgroundColor: 'rgba(10,17,31,.6)',
        fillerColor: 'rgba(91,140,255,.16)',
        handleStyle: { color: '#5b8cff', borderColor: '#5b8cff' },
        moveHandleStyle: { color: 'rgba(91,140,255,.45)' },
        textStyle: { color: MUTED, fontSize: 10 },
        dataBackground: { lineStyle: { color: 'rgba(148,163,184,.28)' }, areaStyle: { color: 'rgba(148,163,184,.08)' } },
        selectedDataBackground: { lineStyle: { color: 'rgba(91,140,255,.6)' }, areaStyle: { color: 'rgba(91,140,255,.15)' } },
        brushSelect: false,
        showDetail: false,
      },
    ],
    series: [
      {
        name: 'K线',
        type: 'candlestick',
        data: candles.map((c) => [c.open, c.close, c.low, c.high]),
        itemStyle: { color: UP, color0: DOWN, borderColor: UP, borderColor0: DOWN, borderWidth: 1 },
        barMaxWidth: 14,
        emphasis: { itemStyle: { borderWidth: 1.5 } },
      },
      {
        name: 'MA5',
        type: 'line',
        data: ma5,
        showSymbol: false,
        smooth: true,
        connectNulls: false,
        lineStyle: { width: 1.2, color: GOLD },
        itemStyle: { color: GOLD },
        emphasis: { disabled: true },
        z: 3,
      },
      {
        name: 'MA10',
        type: 'line',
        data: ma10,
        showSymbol: false,
        smooth: true,
        connectNulls: false,
        lineStyle: { width: 1.2, color: '#75a7ff' },
        itemStyle: { color: '#75a7ff' },
        emphasis: { disabled: true },
        z: 3,
      },
      {
        name: 'MA20',
        type: 'line',
        data: ma20,
        showSymbol: false,
        smooth: true,
        connectNulls: false,
        lineStyle: { width: 1.2, color: '#c28eff' },
        itemStyle: { color: '#c28eff' },
        emphasis: { disabled: true },
        z: 3,
      },
      {
        name: '成交量',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: volumes.map((value, i) => ({ value, itemStyle: volumeColors[i] })),
        barMaxWidth: 12,
        emphasis: { disabled: true },
      },
    ],
  };
  return option;
}

function timePart(label: string): string {
  const match = label.match(/(\d{1,2}:\d{2})/);
  return match ? match[1]! : label;
}

export function intradayTrend(points: IntradayPoint[], preClose: number | null): 'up' | 'down' | 'flat' {
  if (!points.length) return 'flat';
  const last = points[points.length - 1]!.price;
  if (preClose === null || preClose <= 0) return 'flat';
  if (last > preClose) return 'up';
  if (last < preClose) return 'down';
  return 'flat';
}

export function buildIntradayOption(points: IntradayPoint[], preClose: number | null, title = ''): EChartsCoreOption {
  // 上游分钟接口的成交量/额为当日累计值。均价用累计额(元)/累计量(手)/100 元/股。
  // 分钟量取累计差分；首笔保留若为当日区间首条则可直接计量，不能将上午累计额当成首分钟成交额。
  const minuteVolume = points.map((p, i) => p.volume === null ? null : (i === 0 ? (p.volume === 0 ? 0 : null) : p.volume - (points[i - 1]!.volume ?? 0)));
  const settledVolume = points.map((p, i) => {
    if (p.volume === null) return null;
    if (p.volume === 0) return 0;
    if (i === 0 || points[i - 1]!.volume === null) return null;
    const delta = p.volume - points[i - 1]!.volume!;
    return delta >= 0 ? delta : null;
  });
  const sameDay = points.filter((p) => p.avg !== null);
  const observedAvg = sameDay.length >= 2 || (sameDay.length === 1 && sameDay[0]!.avg !== null);
  const labels = points.map((point) => point.label);
  const trend = intradayTrend(points, preClose);
  const priceColor = trend === 'up' ? UP : trend === 'down' ? DOWN : '#d7e1f1';
  const hasPreClose = preClose !== null && preClose > 0;
  const prices = points.map((p) => p.price);
  const lastPrice = prices.length ? prices[prices.length - 1]! : null;
  const lastPct = hasPreClose && lastPrice !== null ? ((lastPrice - preClose!) / preClose!) * 100 : points.length ? points[points.length - 1]!.pct : null;

  let yMin: number | undefined;
  let yMax: number | undefined;
  let pctMin: number | undefined;
  let pctMax: number | undefined;
  if (hasPreClose) {
    const maxDeviation = Math.max(Math.abs(Math.max(...prices) - preClose!), Math.abs(preClose! - Math.min(...prices)), preClose! * 0.003);
    const padded = maxDeviation * 1.12;
    yMin = preClose! - padded;
    yMax = preClose! + padded;
    pctMin = ((yMin - preClose!) / preClose!) * 100;
    pctMax = ((yMax - preClose!) / preClose!) * 100;
  }

  const xLabels = labels.map(timePart);

  const option: EChartsCoreOption = {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { fontFamily: FONT, color: TEXT },
    legend: {
      top: 4,
      left: 4,
      itemWidth: 14,
      itemHeight: 2,
      itemGap: 18,
      icon: 'roundRect',
      textStyle: { color: MUTED, fontSize: 11 },
      data: ['价格', '均价'],
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', lineStyle: { color: 'rgba(148,163,184,.4)', type: 'dashed' }, crossStyle: { color: 'rgba(148,163,184,.4)' }, label: { backgroundColor: '#24314d', color: '#e7eefb' } },
      ...tooltipStyle(),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params];
        const first = list[0] as { dataIndex?: number } | undefined;
        const index = typeof first?.dataIndex === 'number' ? first.dataIndex : -1;
        const point = points[index];
        if (!point) return '';
        const change = hasPreClose ? point.price - preClose! : null;
        const pct = hasPreClose ? (change! / preClose!) * 100 : point.pct;
        const color = pct === null ? MUTED : pct > 0 ? UP : pct < 0 ? DOWN : FLAT;
        return [
          `<div style="font-weight:650;margin-bottom:4px;color:#f0f5ff;">${escapeHtml(point.label)}${title ? ` · ${escapeHtml(title)}` : ''}</div>`,
          tooltipRow('价格', fmtPrice(point.price), color),
          tooltipRow('均价', point.avg === null ? '—' : fmtPrice(point.avg), GOLD),
          tooltipRow('涨跌额', change === null ? '—' : `${change > 0 ? '+' : ''}${fmtPrice(change)}`, color),
          tooltipRow('涨跌幅', pct === null ? '—' : `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`, color),
          tooltipRow('第 ' + (index + 1) + ' 根历史分钟量（差分）', settledVolume[index] === null ? '—' : fmtSmart(settledVolume[index])),
          tooltipRow('成交额', point.amount === null ? '—' : fmtSmart(point.amount)),
        ].join('');
      },
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: [
      { left: 10, right: 58, top: 42, height: '55%', containLabel: true },
      { left: 10, right: 58, top: '76%', height: '13%', containLabel: true },
    ],
    xAxis: [
      {
        type: 'category',
        data: xLabels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: AXIS_LINE } },
        axisTick: { show: false },
        axisLabel: { color: MUTED, fontSize: 11, margin: 12, hideOverlap: true, interval: 'auto' },
        axisPointer: { label: { formatter: (params: { value?: string }) => String(params.value ?? '') } },
      },
      {
        type: 'category',
        gridIndex: 1,
        data: xLabels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: AXIS_LINE } },
        axisTick: { show: false },
        axisLabel: { show: true, color: MUTED, fontSize: 10, formatter: (_value: number, index: number) => points[index]?.label ?? '' },
        axisPointer: { show: false },
      },
    ],
    yAxis: [
      {
        scale: !hasPreClose,
        min: yMin,
        max: yMax,
        position: 'left',
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: MUTED, fontSize: 11, formatter: (value: number) => fmtNumber(value, Math.abs(value) < 1 ? 3 : 2) },
        splitLine: { lineStyle: { color: GRID_LINE, type: 'dashed' } },
      },
      {
        scale: !hasPreClose,
        min: pctMin,
        max: pctMax,
        position: 'right',
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: MUTED,
          fontSize: 11,
          formatter: (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`,
          show: hasPreClose,
        },
        splitLine: { show: false },
      },
      {
        scale: true,
        gridIndex: 1,
        splitNumber: 2,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: MUTED, fontSize: 10, formatter: (value: number) => fmtSmart(value, 1) },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: '价格',
        type: 'line',
        data: prices,
        showSymbol: false,
        smooth: false,
        connectNulls: false,
        lineStyle: { width: 1.6, color: priceColor },
        itemStyle: { color: priceColor },
        areaStyle: {
          color: {
            type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: trend === 'down' ? 'rgba(24,197,150,.20)' : 'rgba(242,95,107,.20)' },
              { offset: 1, color: 'rgba(10,17,31,0)' },
            ],
          },
        },
        markLine: hasPreClose
          ? {
              silent: true,
              symbol: 'none',
              animation: false,
              lineStyle: { type: 'dashed', color: 'rgba(180,196,220,.45)', width: 1 },
              label: { color: MUTED, fontSize: 10, position: 'insideEndTop', formatter: `昨收 ${fmtPrice(preClose)}` },
              data: [{ yAxis: preClose }],
            }
          : undefined,
        z: 4,
      },
      {
        name: '均价',
        type: 'line',
        data: points.map((point) => {
          if (point.avg !== null) return point.avg;
          if (point.volume && point.amount !== null) return point.amount / point.volume / 100;
          return null;
        }),
        showSymbol: false,
        smooth: true,
        connectNulls: false,
        lineStyle: { width: 1.2, color: GOLD },
        itemStyle: { color: GOLD },
        emphasis: { disabled: true },
        z: 3,
      },
      {
        name: '成交量',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 2,
        data: points.map((point, i) => ({
          value: settledVolume[i],
          itemStyle: { color: hasPreClose ? (point.price >= preClose! ? 'rgba(242,95,107,.65)' : 'rgba(24,197,150,.65)') : 'rgba(125,142,166,.65)' },
        })),
        barMaxWidth: 8,
        emphasis: { disabled: true },
      },
    ],
  };
  void lastPct;
  return option;
}

export function klineOptionOrThrow(candles: Candle[], title = ''): EChartsCoreOption {
  const option = buildKlineOption(candles, title);
  if (!toNumber(candles[0]?.close)) throw new Error('No plottable candles');
  return option;
}
