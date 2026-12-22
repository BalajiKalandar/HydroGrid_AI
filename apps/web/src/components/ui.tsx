import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, CircleDashed, Info, type LucideIcon } from 'lucide-react';

/** Panel: the single container style used by every screen. */
export function Card({ title, subtitle, children, actions, icon: Icon, className = '', bodyClassName = '' }: {
  title?: ReactNode; subtitle?: ReactNode; children: ReactNode; actions?: ReactNode; icon?: LucideIcon; className?: string; bodyClassName?: string;
}) {
  return (
    <section className={`rounded-lg border border-line bg-panel ${className}`}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-[13px] font-semibold tracking-wide text-ink">
              {Icon && <Icon size={14} className="shrink-0 text-accent" />}{title}
            </h3>
            {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
        </header>
      )}
      <div className={`p-4 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export type Tone = 'default' | 'good' | 'warn' | 'bad';
const TONE_ICON: Record<Exclude<Tone, 'default'>, { icon: LucideIcon; color: string; label: string }> = {
  good: { icon: CheckCircle2, color: 'text-ok', label: 'normal' },
  warn: { icon: AlertTriangle, color: 'text-warn', label: 'warning' },
  bad: { icon: AlertOctagon, color: 'text-crit', label: 'alarm' },
};

/** Split "12.3 MW" into number and unit so the unit can sit smaller beside the figure. */
function splitUnit(value: ReactNode): [ReactNode, string | null] {
  if (typeof value !== 'string') return [value, null];
  const m = value.match(/^([+−\-±]?[\d.,]+|—)\s?(.*)$/);
  return m && m[2] ? [m[1], m[2]] : [value, null];
}

/** KPI tile. Status is carried by icon + label, never by colour alone. */
export function Stat({ label, value, hint, tone = 'default', accent }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; accent?: string }) {
  const t = tone === 'default' ? undefined : TONE_ICON[tone];
  const [num, unit] = splitUnit(value);
  return (
    <div className="relative overflow-hidden rounded-lg border border-line bg-panel px-3 py-2.5">
      {accent && <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: accent }} aria-hidden />}
      <div className="flex items-start justify-between gap-2">
        <div className="text-[11px] font-medium uppercase tracking-wider text-ink-3">{label}</div>
        {t && <t.icon size={14} className={`shrink-0 ${t.color}`} aria-label={t.label} />}
      </div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-xl font-semibold text-ink tabular-nums">{num}</span>
        {unit && <span className="text-xs font-medium text-ink-2">{unit}</span>}
      </div>
      {hint && <div className="mt-0.5 truncate text-xs text-ink-3" title={typeof hint === 'string' ? hint : undefined}>{hint}</div>}
    </div>
  );
}

export type BadgeTone = 'slate' | 'blue' | 'amber' | 'red' | 'green' | 'violet' | 'cyan';
const BADGE: Record<BadgeTone, string> = {
  slate: 'border-line-strong bg-panel-2 text-ink-2',
  blue: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  cyan: 'border-cyan-400/30 bg-cyan-400/10 text-cyan-300',
  amber: 'border-amber-400/30 bg-amber-400/10 text-amber-300',
  red: 'border-red-500/40 bg-red-500/15 text-red-300',
  green: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  violet: 'border-violet-400/30 bg-violet-400/10 text-violet-300',
};

export function Badge({ children, tone = 'slate', title }: { children: ReactNode; tone?: BadgeTone; title?: string }) {
  return <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${BADGE[tone]}`}>{children}</span>;
}

export type StatusKind = 'ok' | 'warn' | 'alarm' | 'off' | 'info';
const STATUS_STYLE: Record<StatusKind, { dot: string; text: string; icon: LucideIcon }> = {
  ok: { dot: 'bg-ok', text: 'text-emerald-300', icon: CheckCircle2 },
  warn: { dot: 'bg-warn', text: 'text-amber-300', icon: AlertTriangle },
  alarm: { dot: 'bg-crit', text: 'text-red-300', icon: AlertOctagon },
  off: { dot: 'bg-ink-3', text: 'text-ink-3', icon: CircleDashed },
  info: { dot: 'bg-accent', text: 'text-sky-300', icon: Info },
};

/** Equipment/system status: dot + icon + label. */
export function Status({ kind, children, pulse = false }: { kind: StatusKind; children: ReactNode; pulse?: boolean }) {
  const s = STATUS_STYLE[kind];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${s.text}`}>
      <span className={`inline-block h-2 w-2 rounded-full ${s.dot} ${pulse ? 'hg-pulse' : ''}`} aria-hidden />
      <s.icon size={12} aria-hidden />{children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line-strong bg-panel/60 p-6 text-center text-sm text-ink-3">{children}</div>;
}

export function Planned({ milestone, children }: { milestone: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-amber-400/40 bg-amber-400/5 p-4 text-sm text-amber-200">
      <Badge tone="amber">Planned · {milestone}</Badge>
      <p className="mt-2">{children}</p>
    </div>
  );
}

export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
      {rows.map(([k, v]) => [
        <dt key={`${k}-k`} className="text-ink-3">{k}</dt>,
        <dd key={`${k}-v`} className="text-right font-medium tabular-nums text-ink">{v}</dd>,
      ])}
    </dl>
  );
}

/** Screen title row shared by all seven screens. */
export function PageHeader({ title, eyebrow, accent, children }: { title: string; eyebrow?: string; accent?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex items-center gap-3">
        {accent && <span className="h-9 w-1 rounded-full" style={{ background: accent }} aria-hidden />}
        <div>
          {eyebrow && <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-3">{eyebrow}</div>}
          <h2 className="text-xl font-semibold text-ink">{title}</h2>
        </div>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

type Variant = 'primary' | 'ghost' | 'danger' | 'outline';
const BTN: Record<Variant, string> = {
  primary: 'bg-accent-strong text-white hover:bg-sky-400',
  ghost: 'text-ink-2 hover:bg-panel-3 hover:text-ink',
  outline: 'border border-line-strong text-ink-2 hover:border-accent hover:text-ink',
  danger: 'border border-red-500/50 text-red-300 hover:bg-red-500/15',
};

export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button {...props} className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${BTN[variant]} ${className}`} />;
}

/** Shared table style for engineering tables. */
export const TABLE = 'w-full text-[13px] [&_th]:py-1.5 [&_th]:pr-3 [&_th]:text-left [&_th]:text-[11px] [&_th]:font-semibold [&_th]:uppercase [&_th]:tracking-wider [&_th]:text-ink-3 [&_td]:py-1.5 [&_td]:pr-3 [&_tbody_tr]:border-t [&_tbody_tr]:border-line';
