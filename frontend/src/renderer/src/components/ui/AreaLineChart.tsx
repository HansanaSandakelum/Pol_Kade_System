import { useId } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatMoney } from '@renderer/lib/money';
import { themeColor, useUiStore } from '@renderer/stores/uiStore';

/** Accent line with a soft gradient fill and quiet axes. Values are cents. Follows the theme. */
export function AreaLineChart({ data, height = 220, xKey = 'label', yKey = 'value', money = true }: {
  data: Record<string, string | number>[];
  height?: number;
  xKey?: string;
  yKey?: string;
  money?: boolean;
}) {
  useUiStore((s) => s.theme); // re-render on theme change so colours are re-read
  const gradId = `fill-${useId().replace(/:/g, '')}`;
  const accent = themeColor('accent');
  const muted = themeColor('muted');
  const line = themeColor('line');
  const fmt = (v: number) => (money ? formatMoney(v) : String(v));
  const short = (v: number) => {
    const r = money ? v / 100 : v;
    return Math.abs(r) >= 1_000_000 ? `${(r / 1_000_000).toFixed(1)}M` : Math.abs(r) >= 1000 ? `${Math.round(r / 1000)}k` : String(Math.round(r));
  };
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity={0.35} />
            <stop offset="100%" stopColor={accent} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={line} strokeDasharray="3 4" />
        <XAxis dataKey={xKey} tickLine={false} axisLine={false} tick={{ fill: muted, fontSize: 11 }} minTickGap={24} />
        <YAxis tickLine={false} axisLine={false} tick={{ fill: muted, fontSize: 11 }} tickFormatter={short} width={48} />
        <Tooltip
          formatter={(v: number) => [fmt(v), money ? 'Sales' : 'Value']}
          cursor={{ stroke: muted, strokeDasharray: '3 3' }}
          contentStyle={{ borderRadius: 12, border: `1px solid ${line}`, background: themeColor('raised'), color: themeColor('ink'), fontSize: 12 }}
          labelStyle={{ color: muted }}
          itemStyle={{ color: themeColor('ink') }}
        />
        <Area type="monotone" dataKey={yKey} stroke={accent} strokeWidth={2} fill={`url(#${gradId})`} dot={false} activeDot={{ r: 4, fill: accent, stroke: themeColor('card') }} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
