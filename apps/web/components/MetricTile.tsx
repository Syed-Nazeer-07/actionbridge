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
    <section className="ws-metric">
      <div className="flex items-start justify-between gap-3">
        <h2 className="ws-metric-label">
          {label}
        </h2>
        <span aria-hidden="true" className={`ws-metric-icon ${TONES[tone]}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <div className="ws-metric-body">
        <div className="ws-metric-value">
          {value}
        </div>
        <div className="ws-metric-detail">
          {detail}
        </div>
        {children}
      </div>
    </section>
  );
}
