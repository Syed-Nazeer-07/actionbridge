'use client';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  tone?: 'green' | 'amber';
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  tone = 'green',
}: ToggleSwitchProps) {
  return (
    <span className="relative inline-flex h-5 w-9 shrink-0 items-center">
      <input
        type="checkbox"
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden="true"
        className={`h-5 w-9 rounded-full bg-zinc-200 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-500/40 peer-disabled:opacity-50 dark:bg-zinc-700 ${tone === 'amber' ? 'peer-checked:bg-amber-500 dark:peer-checked:bg-amber-500' : 'peer-checked:bg-emerald-600 dark:peer-checked:bg-emerald-500'}`}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform peer-checked:translate-x-4"
      />
    </span>
  );
}
