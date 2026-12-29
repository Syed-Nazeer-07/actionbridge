'use client';

import {
  Activity,
  Blocks,
  Play,
  Plug,
  Copy,
  LayoutDashboard,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useTheme } from './ThemeProvider';
import { useToast } from './ToastProvider';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  endpointUrl?: string;
}

export function CommandPalette({ open, onClose, endpointUrl }: CommandPaletteProps) {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const { toast } = useToast();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    if (dialog && !dialog.open) dialog.showModal();
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => {
      if (dialog?.open) dialog.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open]);

  if (!open) return null;

  const actions = [
    { id: 'nav-overview', label: 'Go to Home', group: 'Navigate', icon: LayoutDashboard, run: () => router.push('/overview') },
    { id: 'nav-approvals', label: 'Go to Approvals', group: 'Navigate', icon: ShieldCheck, run: () => router.push('/approvals') },
    { id: 'nav-mcp', label: 'Go to AI clients', group: 'Navigate', icon: Plug, run: () => router.push('/mcp') },
    { id: 'nav-integrations', label: 'Go to Apps', group: 'Navigate', icon: Blocks, run: () => router.push('/integrations') },
    { id: 'nav-workflows', label: 'Go to Automations', group: 'Navigate', icon: Workflow, run: () => router.push('/workflows') },
    { id: 'nav-explorer', label: 'Go to Try a tool', group: 'Navigate', icon: Play, run: () => router.push('/explorer') },
    { id: 'nav-activity', label: 'Go to Activity', group: 'Navigate', icon: Activity, run: () => router.push('/activity') },
    { id: 'nav-settings', label: 'Go to Settings', group: 'Navigate', icon: Settings, run: () => router.push('/settings') },
    { id: 'act-connect-app', label: 'Connect an app', group: 'Quick Actions', icon: Blocks, run: () => router.push('/integrations') },
    { id: 'act-create-workflow', label: 'Create an automation', group: 'Quick Actions', icon: Workflow, run: () => router.push('/workflows') },
    { id: 'act-create-token', label: 'Generate AI client token', group: 'Quick Actions', icon: Plug, run: () => router.push('/mcp') },
    {
      id: 'act-theme',
      label: `Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Theme`,
      group: 'Preferences',
      icon: theme === 'dark' ? Sun : Moon,
      run: () => toggleTheme(),
    },
    ...(endpointUrl
      ? [
          {
            id: 'act-copy-mcp',
            label: 'Copy MCP Streamable HTTP Endpoint URL',
            group: 'Quick Actions',
            icon: Copy,
            run: () => {
              void navigator.clipboard.writeText(endpointUrl).then(() => toast.success('Copied MCP endpoint URL to clipboard.')).catch(() => toast.error('Could not copy endpoint URL.'));
            },
          },
        ]
      : []),
  ];

  const filtered = actions.filter(
    (a) => !query.trim() || a.label.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <dialog
        ref={dialogRef}
        data-command-palette=""
        aria-label="Command palette"
        aria-modal="true"
        className="ws-command-palette ws-command-dialog w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--ab-border-strong)] bg-[var(--ab-surface)] text-[var(--ab-text)] shadow-2xl"
        onCancel={(event) => { event.preventDefault(); onClose(); }}
        onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const focusables = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input,button:not([disabled])'));
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--ab-border)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--ab-muted-text)]" />
          <input
            type="text"
            ref={inputRef}
            aria-label="Search commands"
            aria-controls="command-results"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                dialogRef.current?.querySelector<HTMLButtonElement>('#command-results button')?.focus();
              }
            }}
            placeholder="Jump to page or action..."
            className="w-full bg-transparent text-sm text-[var(--ab-text)] outline-none placeholder:text-[var(--ab-muted-text)]"
          />
          <button type="button" aria-label="Close command palette" onClick={onClose} className="ws-command-close">
            <X size={18}/>
          </button>
        </div>

        <p role="status" className="sr-only">{filtered.length ? filtered.length + ' commands available' : 'No matching commands'}</p>
        <div id="command-results" className="max-h-[min(60vh,22rem)] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--ab-muted-text)]">No matching commands.</div>
          ) : (
            filtered.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                    event.preventDefault();
                    const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button') ?? []);
                    const index = buttons.indexOf(event.currentTarget);
                    if (event.key === 'ArrowDown') buttons[index + 1]?.focus();
                    else if (index === 0) inputRef.current?.focus();
                    else buttons[index - 1]?.focus();
                  }}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className="ws-command-item flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs text-[var(--ab-text)] transition-colors hover:bg-[var(--ab-surface-muted)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Icon className="h-4 w-4 text-[var(--ab-muted-text)]" />
                    {item.label}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--ab-muted-text)]">{item.group}</span>
                </button>
              );
            })
          )}
        </div>
    </dialog>
  );
}
