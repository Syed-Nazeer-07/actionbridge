import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

type Tone = 'neutral' | 'positive' | 'caution';

const TONES: Record<Tone, string> = {
  neutral: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300',
  positive: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300',
  caution: 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300',
};

export interface MetricTileProps {
  label: string;
  value: ReactNode;
  detail: ReactNode;
  icon: LucideIcon;
  tone?: Tone;
  children?: ReactNode;
}

export function MetricTile({
  label,
  value,
  detail,
  icon: Icon,
  tone = 'neutral',
  children,
}: MetricTileProps) {
  return (
    <section className="ab-panel ab-metric flex min-h-36 flex-col justify-between p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-xs font-medium leading-5 text-zinc-500 dark:text-zinc-400">
          {label}
        </h2>
        <span aria-hidden="true" className={`rounded-lg p-2 ${TONES[tone]}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <div className="mt-4">
        <div className="text-[1.8rem] font-semibold leading-tight tracking-[-.045em] tabular-nums text-[var(--ab-text)]">
          {value}
        </div>
        <div className="mt-1.5 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
          {detail}
        </div>
        {children}
      </div>
    </section>
  );
}
