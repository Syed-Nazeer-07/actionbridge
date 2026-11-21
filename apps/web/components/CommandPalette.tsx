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
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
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

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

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
              void navigator.clipboard.writeText(endpointUrl);
              toast.success('Copied MCP endpoint URL to clipboard.');
            },
          },
        ]
      : []),
  ];

  const filtered = actions.filter(
    (a) => !query.trim() || a.label.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-zinc-950/60 px-4 pt-24 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <Search className="h-4 w-4 text-zinc-400" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page or action..."
            className="w-full bg-transparent text-sm outline-none placeholder:text-zinc-400"
          />
          <kbd className="rounded border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">No matching commands.</div>
          ) : (
            filtered.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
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
      </div>
    </div>
  );
}
