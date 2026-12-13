// A pending data region must not replace the workspace with a loading screen.
// The persistent workspace header reflects aria-busy; screen readers receive
// the status without a large, duplicate visual panel.
export function PageSkeleton({ title, rows: _rows }: { title?: string; rows?: number }) {
  return <div aria-busy="true" aria-label="Pending workspace data">
    {title && <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>}
    <span className="sr-only" role="status">Retrieving workspace data</span>
  </div>;
}
