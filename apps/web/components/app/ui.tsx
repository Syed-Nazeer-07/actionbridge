import { ProviderIcon } from '@/components/ProviderIcon';

export function PageHeader({ title, intro, children }: { title: string; intro: string; children?: React.ReactNode }) {
  return (
    <div className="ws-head">
      <div><h1>{title}</h1><p>{intro}</p></div>
      {children && <div className="ws-row">{children}</div>}
    </div>
  );
}

export type Tone = 'ok' | 'wait' | 'deny';

export function Tag({ tone, children }: { tone?: Tone; children: React.ReactNode }) {
  return <span className="ws-tag" data-tone={tone}>{children}</span>;
}

export function StatCard({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: Tone;
}) {
  return (
    <div className="ws-card ws-kpi">
      <div className="ws-kpi-label">
        <span>{label}</span>
        {tone && <span className="ws-kpi-dot" data-tone={tone} aria-hidden="true" />}
      </div>
      <div className="ws-kpi-value">{value}</div>
      {hint && <p className="ws-kpi-hint">{hint}</p>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="ws-empty">
      {icon && <div className="ws-empty-icon" aria-hidden="true">{icon}</div>}
      <h3>{title}</h3>
      <p>{description}</p>
      {action && <div className="ws-row justify-center">{action}</div>}
    </div>
  );
}

export function ServiceStatusItem({
  name,
  statusLabel,
  detail,
  tone,
}: {
  name: string;
  statusLabel: string;
  detail: string;
  tone?: Tone;
}) {
  return (
    <div className="ws-service-item">
      <div className="ws-service-head">
        <strong>{name}</strong>
        <Tag tone={tone}>{statusLabel}</Tag>
      </div>
      <p className="ws-small ws-muted ws-break">{detail}</p>
    </div>
  );
}

export function AppIcon({ provider, size = 34 }: { provider: string; size?: number }) {
  return (
    <span aria-hidden="true" className="grid shrink-0 place-items-center rounded-lg border border-[var(--ab-border)] bg-[var(--ab-surface-muted)]" style={{ width: size, height: size }}>
      <ProviderIcon provider={provider} className="h-[55%] w-[55%]" />
    </span>
  );
}

/** A short relative time, such as "3 min ago". */
export function ago(value: string | null | undefined): string {
  if (!value) return 'never';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(value)) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(value).toLocaleDateString();
}

/** "github_create_issue" -> "Create issue" for headings; the exact name stays visible beside it. */
export function actionLabel(toolName: string): string {
  if (toolName.startsWith('http_')) return toolName.slice(5).toUpperCase() + ' request';
  const words = (toolName.startsWith('mcp_') && toolName.includes('__')
    ? toolName.slice(toolName.indexOf('__') + 2).replaceAll('_', ' ')
    : toolName.split('_').slice(1).join(' ')) || toolName;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
