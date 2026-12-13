'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { peekWorkspaceRead } from '@/lib/api';

export interface VerifiedWorkspaceUser {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  signInMethod?: 'google' | 'password';
}

const WorkspaceUser = createContext<VerifiedWorkspaceUser | null>(null);

export function useVerifiedWorkspaceUser() {
  return useContext(WorkspaceUser);
}

const WorkspaceSnapshots = createContext<Map<string, unknown> | null>(null);

export function WorkspaceSnapshotProvider({ children, user }: { children: React.ReactNode; user: VerifiedWorkspaceUser }) {
  // Keep successful page reads in memory for this mounted, authenticated workspace.
  const [snapshots] = useState(() => new Map<string, unknown>());
  return <WorkspaceUser.Provider value={user}><WorkspaceSnapshots.Provider value={snapshots}>{children}</WorkspaceSnapshots.Provider></WorkspaceUser.Provider>;
}

function prefetchedSnapshot(key: string): unknown {
  const read = (path: string) => peekWorkspaceRead<Record<string, unknown>>(path);
  if (key === 'integrations') return read('/api/integrations')?.integrations;
  if (key === 'explorer') return read('/api/tools')?.tools;
  if (key === 'activity') return read('/api/activity?provider=all&status=all&source=all&limit=75')?.logs;
  if (key === 'approvals:pending') return read('/api/approvals?status=pending')?.approvals;
  if (key === 'settings') {
    const sessions = read('/api/auth/sessions')?.sessions;
    return Array.isArray(sessions) ? { sessions } : undefined;
  }
  if (key === 'workflows') {
    const workflows = read('/api/workflows')?.workflows;
    const templates = read('/api/workflows/templates')?.templates;
    return Array.isArray(workflows) && Array.isArray(templates) ? { workflows, templates } : undefined;
  }
  if (key === 'mcp') {
    const endpoints = read('/api/mcp/endpoints')?.endpoints;
    const tokens = read('/api/mcp/tokens')?.tokens;
    const tools = read('/api/mcp/tools')?.tools;
    return Array.isArray(endpoints) && Array.isArray(tokens) && Array.isArray(tools)
      ? { endpoint: endpoints[0] ?? null, tokens, tools } : undefined;
  }
  return undefined;
}

export function useWorkspaceSnapshot<T>(key: string) {
  const snapshots = useContext(WorkspaceSnapshots);
  const saveSnapshot = useCallback((value: T) => {
    snapshots?.set(key, value);
  }, [snapshots, key]);
  const user = useContext(WorkspaceUser);
  const initial = useMemo(() => user ? prefetchedSnapshot(key) : undefined, [key, user?.id]);
  return [(snapshots?.get(key) ?? initial) as T | undefined, saveSnapshot] as const;
}
