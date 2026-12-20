'use client';

import {
  Activity,
  Blocks,
  Compass,
  Copy,
  LayoutDashboard,
  Moon,
  Search,
  Server,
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
    { id: 'nav-overview', label: 'Go to Overview', group: 'Navigate', icon: LayoutDashboard, run: () => router.push('/overview') },
    { id: 'nav-integrations', label: 'Go to Integrations', group: 'Navigate', icon: Blocks, run: () => router.push('/integrations') },
    { id: 'nav-mcp', label: 'Go to MCP Server', group: 'Navigate', icon: Server, run: () => router.push('/mcp') },
    { id: 'nav-explorer', label: 'Go to Tool Explorer', group: 'Navigate', icon: Compass, run: () => router.push('/explorer') },
    { id: 'nav-approvals', label: 'Go to Approvals', group: 'Navigate', icon: ShieldCheck, run: () => router.push('/approvals') },
    { id: 'nav-workflows', label: 'Go to Workflows', group: 'Navigate', icon: Workflow, run: () => router.push('/workflows') },
    { id: 'nav-activity', label: 'Go to Activity Log', group: 'Navigate', icon: Activity, run: () => router.push('/activity') },
    { id: 'nav-settings', label: 'Go to Settings', group: 'Navigate', icon: Settings, run: () => router.push('/settings') },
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
        className="ws-command-palette ws-command-dialog w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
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
        <div className="flex items-center gap-2.5 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <Search className="h-4 w-4 text-zinc-400" />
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
            className="w-full bg-transparent text-sm outline-none placeholder:text-zinc-400"
          />
          <button type="button" aria-label="Close command palette" onClick={onClose} className="ws-command-close">
            <X size={18}/>
          </button>
        </div>

        <p role="status" className="sr-only">{filtered.length ? filtered.length + ' commands available' : 'No matching commands'}</p>
        <div id="command-results" className="max-h-[min(60vh,22rem)] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">No matching commands.</div>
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
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs hover:bg-indigo-50 hover:text-indigo-700 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-200"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Icon className="h-4 w-4 text-zinc-400" />
                    {item.label}
                  </span>
                  <span className="font-mono text-[10px] text-zinc-400">{item.group}</span>
                </button>
              );
            })
          )}
        </div>
    </dialog>
  );
}
