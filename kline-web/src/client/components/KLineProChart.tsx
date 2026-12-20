import { useEffect, useMemo, useRef } from 'react';
import { init, dispose, type Chart, type KLineData } from 'klinecharts';
import * as echarts from 'echarts';
import type { Candle, IntradayPoint } from '../market';
import { buildIntradayOption } from '../charts';

export type MainIndicator = 'MA' | 'EMA' | 'BOLL' | 'NONE';
export type SubIndicator = 'VOL' | 'MACD' | 'KDJ' | 'RSI' | 'WR';
export type DrawTool = 'straightLine' | 'horizontalRayLine' | 'fibonacciLine';

/** 把后端日/周/月标签转换为毫秒时间戳（按北京时间开盘基准）。 */
function parseBarTimestamp(label: string, fallbackIndex: number): number {
  const s = label.trim();
  // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T00:00:00+08:00`);
    if (Number.isFinite(t)) return t;
  }
  // YYYY-MM (月K)
  if (/^\d{4}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}-01T00:00:00+08:00`);
    if (Number.isFinite(t)) return t;
  }
  // YYYY-Wnn (ISO 周K)
  const wm = s.match(/^(\d{4})-W(\d{2})$/);
  if (wm) {
    const year = Number(wm[1]);
    const week = Number(wm[2]);
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const dayOfWeek = jan4.getUTCDay() || 7;
    const mondayWeek1 = jan4.getTime() - (dayOfWeek - 1) * 86_400_000;
    return mondayWeek1 + (week - 1) * 7 * 86_400_000;
  }
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) return parsed;
  return Date.UTC(2025, 0, 1) + fallbackIndex * 86_400_000;
}

const A_SHARE_STYLES = {
  grid: {
    show: true,
    horizontal: { show: true, size: 1, color: '#1a202e', style: 'dashed' as const, dashedValue: [3, 3] },
    vertical: { show: true, size: 1, color: '#161b26', style: 'dashed' as const, dashedValue: [3, 3] },
  },
  candle: {
    bar: {
      upColor: '#F23645',
      downColor: '#089981',
      noChangeColor: '#8A94A6',
      upBorderColor: '#F23645',
      downBorderColor: '#089981',
      noChangeBorderColor: '#8A94A6',
      upWickColor: '#F23645',
      downWickColor: '#089981',
      noChangeWickColor: '#8A94A6',
    },
    priceMark: {
      show: true,
      high: { show: true, color: '#B8C4D8', textSize: 11 },
      low: { show: true, color: '#B8C4D8', textSize: 11 },
      last: {
        show: true,
        upColor: '#F23645',
        downColor: '#089981',
        noChangeColor: '#8A94A6',
        line: { show: true, size: 1, dashedValue: [4, 4] },
        text: { show: true, size: 11, color: '#FFFFFF', paddingLeft: 4, paddingRight: 4, paddingTop: 2, paddingBottom: 2, borderRadius: 2 },
      },
    },
  },
  indicator: {
    ohlc: { upColor: 'rgba(242, 54, 69, 0.72)', downColor: 'rgba(8, 153, 129, 0.72)', noChangeColor: '#8A94A6' },
    bars: [{ upColor: 'rgba(242, 54, 69, 0.72)', downColor: 'rgba(8, 153, 129, 0.72)', noChangeColor: '#8A94A6' }],
    lines: [
      { size: 1.2, color: '#F5B942' },
      { size: 1.2, color: '#5DA3FA' },
      { size: 1.2, color: '#C084FC' },
      { size: 1.2, color: '#38BDF8' },
      { size: 1.2, color: '#FB7185' },
    ],
  },
  xAxis: {
    axisLine: { show: true, color: '#222938' },
    tickText: { color: '#6E7B91', size: 11 },
    tickLine: { color: '#222938' },
  },
  yAxis: {
    axisLine: { show: true, color: '#222938' },
    tickText: { color: '#6E7B91', size: 11 },
    tickLine: { color: '#222938' },
  },
  separator: {
    size: 1,
    color: '#222938',
    fill: true,
    activeBackgroundColor: 'rgba(41, 98, 255, 0.25)',
  },
  crosshair: {
    show: true,
    horizontal: {
      show: true,
      line: { show: true, style: 'dashed' as const, dashedValue: [4, 2], size: 1, color: '#4B5973' },
      text: { show: true, size: 11, color: '#FFFFFF', backgroundColor: '#253147', borderRadius: 2 },
    },
    vertical: {
      show: true,
      line: { show: true, style: 'dashed' as const, dashedValue: [4, 2], size: 1, color: '#4B5973' },
      text: { show: true, size: 11, color: '#FFFFFF', backgroundColor: '#253147', borderRadius: 2 },
    },
  },
};

/**
 * 专业金融 K 线主图（基于 KLineChart v10）。
 * 支持 A 股红涨绿跌、日/周/月周期、主图均线/布林带、副图量能/MACD/KDJ/RSI/WR 以及交互画线。
 */
export function KLineProChart({
  code,
  period,
  candles,
  mainIndicator,
  subIndicator,
  drawRequest,
  clearDrawSeq,
  height = '100%',
}: {
  code: string;
  period: 'day' | 'week' | 'month';
  candles: Candle[];
  mainIndicator: MainIndicator;
  subIndicator: SubIndicator;
  drawRequest: { tool: DrawTool; seq: number } | null;
  clearDrawSeq: number;
  height?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  const subPaneIdRef = useRef<string | null>(null);
  const barsRef = useRef<KLineData[]>([]);

  const klineData = useMemo<KLineData[]>(() => {
    return candles.map((c, idx) => ({
      timestamp: parseBarTimestamp(c.label, idx),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume ?? 0,
      turnover: c.amount ?? undefined,
    }));
  }, [candles]);

  barsRef.current = klineData;

  // 初始化 KLineChart 实例与 ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = init(el, {
      locale: 'zh-CN',
      timezone: 'Asia/Shanghai',
      styles: A_SHARE_STYLES,
    });
    if (!chart) return;
    chartRef.current = chart;

    chart.setDataLoader({
      getBars: ({ callback }) => {
        callback(barsRef.current, false);
      },
    });
    chart.setSymbol({ ticker: code, pricePrecision: 2, volumePrecision: 0 });
    chart.setPeriod({ span: 1, type: period });

    const ro = new ResizeObserver(() => {
      chartRef.current?.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      subPaneIdRef.current = null;
      chartRef.current = null;
      dispose(el);
    };
    // 仅挂载/卸载时创建销毁实例，标的和周期切换走增量更新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 同步标的、周期与 K 线数据
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setSymbol({ ticker: code, pricePrecision: 2, volumePrecision: 0 });
    chart.setPeriod({ span: 1, type: period });
    chart.resetData();
  }, [code, period, klineData]);

  // 切换主图技术指标（MA / EMA / BOLL / NONE）
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.removeIndicator({ paneId: 'candle_pane' });
    if (mainIndicator !== 'NONE') {
      chart.createIndicator(
        {
          name: mainIndicator,
          paneId: 'candle_pane',
          ...(mainIndicator === 'MA' ? { calcParams: [5, 10, 20, 60] } : {}),
        },
        true,
      );
    }
  }, [mainIndicator]);

  // 切换副图技术指标（VOL / MACD / KDJ / RSI / WR）
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (subPaneIdRef.current) {
      chart.removeIndicator({ paneId: subPaneIdRef.current });
      subPaneIdRef.current = null;
    }
    const createdPaneId = chart.createIndicator(subIndicator, false);
    if (createdPaneId) {
      subPaneIdRef.current = createdPaneId;
      chart.setPaneOptions({ id: createdPaneId, height: 118, minHeight: 80 });
    }
  }, [subIndicator]);

  // 响应画线工具激活
  useEffect(() => {
    if (!drawRequest || drawRequest.seq === 0) return;
    chartRef.current?.createOverlay(drawRequest.tool);
  }, [drawRequest]);

  // 响应一键清除画线
  useEffect(() => {
    if (clearDrawSeq === 0) return;
    chartRef.current?.removeOverlay();
  }, [clearDrawSeq]);

  return (
    <div
      ref={containerRef}
      style={{ height, minHeight: 360 }}
      className="w-full select-none bg-terminal-bg"
      aria-label={`${code} 专业 K 线图表`}
    />
  );
}

/** 专业暗黑分时图（价格线 + 均价黄线 + 昨收基准虚线 + 分时量柱）。 */
export function IntradayProChart({
  points,
  preClose,
  title,
  height = '100%',
}: {
  points: IntradayPoint[];
  preClose: number | null;
  title: string;
  height?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const option = useMemo(() => buildIntradayOption(points, preClose, title), [points, preClose, title]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = echarts.init(el);
    instanceRef.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    instanceRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  return <div ref={ref} style={{ height, minHeight: 360 }} className="w-full bg-terminal-bg" aria-label={`${title} 分时走势图`} />;
}
