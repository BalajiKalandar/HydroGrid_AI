import { useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from 'echarts/charts';
import {
  AxisPointerComponent, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent,
  type GridComponentOption, type LegendComponentOption, type MarkLineComponentOption, type TooltipComponentOption,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { Table2 } from 'lucide-react';
import { CHROMES } from '../lib/palette.ts';
import { usePrefs } from '../lib/preferences.ts';
import { useApp } from '../store.ts';

export interface SeriesSpec {
  /** null = no value for that hour (drawn as a gap, never as zero). */
  name: string; data: (number | null)[]; color: string; type?: 'line' | 'bar'; area?: boolean; stack?: string;
  /** 1 = draw in a second panel below with its own y-scale (small multiples; never a dual-axis chart). */
  axis?: 0 | 1; dashed?: boolean;
}

// Modular ECharts: register only what TimeChart draws (about a third of the full bundle).
echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, AxisPointerComponent, CanvasRenderer]);
type ChartOption = echarts.ComposeOption<LineSeriesOption | BarSeriesOption | GridComponentOption | LegendComponentOption | TooltipComponentOption | MarkLineComponentOption>;

const fmt = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? (Math.abs(v) >= 1000 ? v.toLocaleString('en-IN', { maximumFractionDigits: 0 }) : v.toFixed(Math.abs(v) >= 100 ? 1 : 3)) : '—');

/**
 * Time-series chart over run steps with a marker at the shared selected step. Clicking a point moves
 * the shared timeline to that hour. Series with axis 1 go to a second stacked panel (same time axis).
 */
export function TimeChart({ labels, series, step, yName, y2Name, height = 240, thresholds = [] }: {
  labels: string[]; series: SeriesSpec[]; step?: number; yName: string; y2Name?: string; height?: number;
  thresholds?: { value: number; label: string; color: string }[];
}) {
  const [table, setTable] = useState(false);
  const setStep = useApp(s => s.setStep);
  const theme = usePrefs(s => s.theme);
  const CHROME = CHROMES[theme];
  const axisText = { color: CHROME.ink3, fontSize: 10 };
  const split = series.some(s => s.axis === 1);
  const total = split ? Math.round(height * 1.45) : height;
  const option = useMemo<ChartOption>(() => {
    // Legends with many series wrap to a second row instead of paging, so every series stays named.
    const wrapLegend = series.length > 5;
    const top = wrapLegend ? 72 : 52, gap = 34, bottom = 40;
    const plot = total - top - bottom - (split ? gap : 0);
    const h0 = split ? Math.round(plot * 0.62) : plot;
    const h1 = plot - h0;
    const grids = split
      ? [{ left: 58, right: 16, top, height: h0 }, { left: 58, right: 16, top: top + h0 + gap, height: h1 }]
      : [{ left: 58, right: 16, top, bottom }];
    const xAxis = grids.map((_, i) => ({
      type: 'category' as const, data: labels, gridIndex: i, boundaryGap: series.some(s => s.type === 'bar'),
      axisLine: { lineStyle: { color: CHROME.axis } }, axisTick: { show: false },
      axisLabel: { ...axisText, show: i === grids.length - 1, interval: 'auto' as const, hideOverlap: true },
      name: i === grids.length - 1 ? 'IST' : undefined, nameLocation: 'middle' as const, nameGap: 24, nameTextStyle: axisText,
    }));
    const yAxis = grids.map((_, i) => ({
      type: 'value' as const, gridIndex: i, name: i === 0 ? yName : y2Name, scale: true,
      nameTextStyle: { ...axisText, align: 'left' as const, padding: [0, 0, 0, -44] }, nameGap: 12,
      axisLabel: axisText, splitNumber: i === 0 ? 4 : 2,
      splitLine: { lineStyle: { color: CHROME.grid } }, axisLine: { show: false },
    }));
    const firstInGrid = new Set<number>();
    return {
      animation: false,
      backgroundColor: 'transparent',
      textStyle: { fontFamily: 'Inter, Segoe UI, system-ui, sans-serif' },
      grid: grids,
      legend: { top: 0, left: 0, right: 28, type: wrapLegend ? 'plain' : 'scroll', icon: 'roundRect', itemWidth: 10, itemHeight: 4, itemGap: 14,
        textStyle: { color: CHROME.ink2, fontSize: 11 }, pageTextStyle: { color: CHROME.ink2 }, inactiveColor: CHROME.inactive },
      tooltip: {
        trigger: 'axis', backgroundColor: CHROME.tooltip, borderColor: CHROME.axis, textStyle: { color: CHROME.ink, fontSize: 12 },
        axisPointer: { type: 'line', lineStyle: { color: CHROME.cursor, width: 1, opacity: 0.5 }, link: [{ xAxisIndex: 'all' }] },
        valueFormatter: v => fmt(v),
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      xAxis, yAxis,
      series: series.map(s => {
        const g = split && s.axis === 1 ? 1 : 0;
        const first = !firstInGrid.has(g);
        firstInGrid.add(g);
        return {
          name: s.name, type: s.type ?? 'line', data: s.data, xAxisIndex: g, yAxisIndex: g, stack: s.stack, showSymbol: false,
          symbolSize: 8, smooth: false, barMaxWidth: 14, barCategoryGap: '28%',
          itemStyle: { color: s.color, borderColor: s.type === 'bar' && s.stack ? CHROME.surface : undefined, borderWidth: s.type === 'bar' && s.stack ? 1 : 0 },
          lineStyle: { color: s.color, width: 2, type: s.dashed ? 'dashed' : 'solid' },
          areaStyle: s.area ? { opacity: 0.18 } : undefined,
          emphasis: { focus: 'series' },
          markLine: first ? {
            symbol: 'none', silent: true, animation: false,
            data: [
              ...(step !== undefined ? [{ xAxis: step, lineStyle: { color: CHROME.cursor, type: 'solid' as const, width: 1, opacity: 0.7 }, label: { show: false } }] : []),
              ...(g === 0 ? thresholds.map(t => ({ yAxis: t.value, lineStyle: { color: t.color, type: 'dashed' as const, width: 1 },
                label: { formatter: t.label, fontSize: 10, color: t.color, position: 'insideEndTop' as const } })) : []),
            ],
          } : undefined,
        };
      }),
    };
  }, [labels, series, step, yName, y2Name, thresholds, split, total, theme]);
  return (
    <div className="relative">
      <button type="button" onClick={() => setTable(!table)} aria-pressed={table} title={table ? 'Show chart' : 'Show data table'}
        className="absolute -top-1 right-0 z-10 rounded p-1 text-ink-3 hover:bg-panel-3 hover:text-ink">
        <Table2 size={14} /><span className="sr-only">{table ? 'Show chart' : 'Show data table'}</span>
      </button>
      {table ? <DataTable labels={labels} series={series} height={total} step={step} />
        : <EChart option={option} height={total} onPick={index => setStep(index)} />}
    </div>
  );
}

function DataTable({ labels, series, height, step }: { labels: string[]; series: SeriesSpec[]; height: number; step?: number }) {
  return (
    <div style={{ maxHeight: height }} className="overflow-auto pr-6 text-xs">
      <table className="w-full tabular-nums">
        <thead className="sticky top-0 bg-panel text-left text-ink-3">
          <tr><th className="py-1 pr-3 font-medium">IST</th>{series.map(s => <th key={s.name} className="py-1 pr-3 font-medium">{s.name}</th>)}</tr>
        </thead>
        <tbody>
          {labels.map((l, i) => (
            <tr key={i} className={`border-t border-line ${i === step ? 'bg-sky-500/10 text-ink' : 'text-ink-2'}`}>
              <td className="py-0.5 pr-3">{l}</td>{series.map(s => <td key={s.name} className="py-0.5 pr-3">{fmt(s.data[i])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function EChart({ option, height, onPick }: { option: ChartOption; height: number; onPick?: (dataIndex: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.EChartsType | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const instance = echarts.init(ref.current!, undefined, { renderer: 'canvas' });
    chart.current = instance;
    // Click anywhere in the plot moves the shared timeline to that hour.
    instance.getZr().on('click', e => {
      if (!pick.current) return;
      const point = [e.offsetX, e.offsetY];
      if (!instance.containPixel({ gridIndex: 'all' } as never, point)) return;
      const [index] = instance.convertFromPixel({ xAxisIndex: 0 } as never, point) as unknown as number[];
      if (Number.isFinite(index)) pick.current(Math.max(0, Math.round(index)));
    });
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(ref.current!);
    return () => { observer.disconnect(); instance.dispose(); chart.current = null; };
  }, []);
  useEffect(() => { chart.current?.setOption(option, true); }, [option]);
  return <div ref={ref} style={{ height }} className="w-full cursor-crosshair" />;
}
