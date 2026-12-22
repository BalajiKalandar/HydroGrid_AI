import { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts';

export interface SeriesSpec {
  name: string; data: number[]; color: string; type?: 'line' | 'bar'; area?: boolean; stack?: string; axis?: 0 | 1; dashed?: boolean;
}

/** Time-series chart over run steps with a marker at the shared selected step. */
export function TimeChart({ labels, series, step, yName, y2Name, height = 240, thresholds = [] }: {
  labels: string[]; series: SeriesSpec[]; step?: number; yName: string; y2Name?: string; height?: number;
  thresholds?: { value: number; label: string; color: string }[];
}) {
  const option = useMemo<echarts.EChartsOption>(() => ({
    animation: false,
    grid: { left: 56, right: y2Name ? 56 : 16, top: 36, bottom: 52 },
    legend: { top: 0, type: 'scroll', textStyle: { fontSize: 11 } },
    tooltip: { trigger: 'axis', valueFormatter: v => (typeof v === 'number' ? v.toFixed(3) : String(v)) },
    xAxis: { type: 'category', data: labels, name: 'IST', nameLocation: 'middle', nameGap: 26, nameTextStyle: { fontSize: 10 }, axisLabel: { fontSize: 10, interval: 'auto', hideOverlap: true } },
    yAxis: [
      { type: 'value', name: yName, nameTextStyle: { fontSize: 11 }, scale: true },
      ...(y2Name ? [{ type: 'value' as const, name: y2Name, nameTextStyle: { fontSize: 11 }, scale: true, splitLine: { show: false } }] : []),
    ],
    series: series.map((s, i) => ({
      name: s.name, type: s.type ?? 'line', data: s.data, yAxisIndex: s.axis ?? 0, stack: s.stack, showSymbol: false,
      itemStyle: { color: s.color }, lineStyle: { color: s.color, width: 2, type: s.dashed ? 'dashed' : 'solid' },
      areaStyle: s.area ? { opacity: 0.25 } : undefined,
      markLine: i === 0 ? {
        symbol: 'none', silent: true, animation: false,
        data: [
          ...(step !== undefined ? [{ xAxis: step, lineStyle: { color: '#0f172a', type: 'dashed' as const, width: 1 }, label: { show: false } }] : []),
          ...thresholds.map(t => ({ yAxis: t.value, lineStyle: { color: t.color, type: 'dotted' as const }, label: { formatter: t.label, fontSize: 10, position: 'insideEndTop' as const } })),
        ],
      } : undefined,
    })),
  }), [labels, series, step, yName, y2Name, thresholds]);
  return <EChart option={option} height={height} />;
}

export function EChart({ option, height }: { option: echarts.EChartsOption; height: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  useEffect(() => {
    const instance = echarts.init(ref.current!);
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(ref.current!);
    return () => { observer.disconnect(); instance.dispose(); chart.current = null; };
  }, []);
  useEffect(() => { chart.current?.setOption(option, true); }, [option]);
  return <div ref={ref} style={{ height }} className="w-full" />;
}
