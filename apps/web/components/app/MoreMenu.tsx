'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** A "More" button that holds a row's less common actions. */
export function MoreMenu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);

  // Closes on Escape or a click elsewhere. Blur is not used: some browsers do not focus clicked buttons.
  useEffect(() => {
    const close = (event: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        menu.querySelector('summary')?.focus();
      } else if (menu.contains(event.target as Node)) return;
      menu.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);

  return (
    <details ref={ref} className="ws-more">
      <summary className="ws-btn ws-btn-sm" aria-label={label}>More</summary>
      <div onClick={(event) => {
        const menu = ref.current;
        if (!menu || !(event.target as HTMLElement).closest('button')) return;
        menu.querySelector('summary')?.focus(); // a dialog opened by the action returns focus here
        menu.open = false;
      }}>{children}</div>
    </details>
  );
}
