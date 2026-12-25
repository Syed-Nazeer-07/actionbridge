// Two interlocking spans: one from your AI (white), one from your apps (green).
// Keep app/icon.svg and the social image in step.
export function ActionBridgeLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" fill="none" strokeWidth="4.8" strokeLinecap="round" xmlns="http://www.w3.org/2000/svg" className={className} style={{ borderRadius: '25%', boxShadow: '0 0 0 1px var(--ab-border-strong)' }} aria-hidden="true">
      <rect width="40" height="40" fill="#0b0c0e" />
      <path d="M7 29V22a9 9 0 0 1 18 0" stroke="#fff" />
      <path d="M33 11v7a9 9 0 0 1-18 0" stroke="#19e68c" />
      <path d="M25 21v1" stroke="#fff" />
    </svg>
  );
}
