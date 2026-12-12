import { LoaderCircle } from 'lucide-react';

export function PageSkeleton({ title, rows: _rows }: { title?: string; rows?: number }) {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading content">
      {title && <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>}
      <div role="status" className="flex items-center gap-2.5 rounded-lg border border-[var(--ab-border)] bg-[var(--ab-surface)] px-4 py-3 text-sm text-[var(--ab-muted-text)]">
        <LoaderCircle size={16} className="shrink-0 animate-spin motion-reduce:animate-none text-[var(--ab-accent)]" aria-hidden="true"/>
        <span>Loading workspace data…</span>
      </div>
    </div>
  );
}
