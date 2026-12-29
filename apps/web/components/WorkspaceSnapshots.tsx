'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  clearCachedSnapshots,
  currentSessionBinding,
  peekWorkspaceRead,
  readCachedSnapshot,
  recentExecutionsPath,
  workspaceMutationEvent,
  writeCachedSnapshot,
  type GatewayHealthSummary,
  type VerifiedWorkspaceUser,
} from '@/lib/api';

export type { VerifiedWorkspaceUser } from '@/lib/api';

const WorkspaceUser = createContext<VerifiedWorkspaceUser | null>(null);

export function useVerifiedWorkspaceUser() {
  return useContext(WorkspaceUser);
}

export interface WorkspaceStatus {
  endpoint: { enabled: boolean; url: string } | null;
  pendingApprovals: number;
  attention?: {
    interruptedRuns: number;
    failedRuns7d: number;
    overdueSchedules: number;
    expiringTokens?: number;
    totalAlerts: number;
  };
}

interface WorkspaceRuntime {
  status: WorkspaceStatus | null;
  health: 'ok' | 'degraded' | 'unavailable';
  services?: GatewayHealthSummary['services'];
  refresh: (force?: boolean) => void;
}

const RuntimeContext = createContext<WorkspaceRuntime>({
  status: null, health: 'unavailable', refresh: () => undefined,
});
export function useWorkspaceRuntime() {
  return useContext(RuntimeContext);
}

const WorkspaceSnapshots = createContext<Map<string, unknown> | null>(null);

export function WorkspaceSnapshotProvider({ children, user, runtime }: { children: React.ReactNode; user: VerifiedWorkspaceUser; runtime: WorkspaceRuntime }) {
  // Keep successful page reads in memory for this mounted, authenticated workspace.
  const [snapshots] = useState(() => new Map<string, unknown>());
  useEffect(() => {
    const clear = () => {
      snapshots.clear();
      clearCachedSnapshots();
    };
    window.addEventListener(workspaceMutationEvent, clear);
    return () => window.removeEventListener(workspaceMutationEvent, clear);
  }, [snapshots]);
  return <WorkspaceUser.Provider value={user}>
    <RuntimeContext.Provider value={runtime}>
      <WorkspaceSnapshots.Provider value={snapshots}>{children}</WorkspaceSnapshots.Provider>
    </RuntimeContext.Provider>
  </WorkspaceUser.Provider>;
}

function prefetchedSnapshot(key: string): unknown {
  const read = (path: string) => peekWorkspaceRead<Record<string, unknown>>(path);
  if (key === 'overview') return read('/api/workspace/overview');
  if (key === 'recent-executions') return read(recentExecutionsPath)?.logs;
  if (key === 'integrations') return read('/api/integrations')?.integrations;
  if (key === 'explorer') return read('/api/tools')?.tools;
  if (key === 'activity') return read('/api/activity?provider=all&status=all&source=all&limit=75')?.logs;
  if (key === 'approvals:pending') return read('/api/approvals?status=pending')?.approvals;
  if (key === 'settings') {
    const sessions = read('/api/auth/sessions')?.sessions;
    return Array.isArray(sessions) ? { sessions } : undefined;
  }
  if (key === 'workflows') return read('/api/workflows')?.workflows;
  if (key === 'workflow-templates') return read('/api/workflows/templates')?.templates;
  if (key === 'mcp-endpoint') {
    const endpoints = read('/api/mcp/endpoints')?.endpoints;
    return Array.isArray(endpoints) ? endpoints[0] ?? null : undefined;
  }
  if (key === 'mcp-tokens') return read('/api/mcp/tokens')?.tokens;
  if (key === 'mcp-tools') return read('/api/mcp/tools')?.tools;
  if (key === 'mcp-onboarding') return read('/api/mcp/onboarding');
  return undefined;
}

export function useWorkspaceSnapshot<T>(key: string) {
  const snapshots = useContext(WorkspaceSnapshots);
  const saveSnapshot = useCallback((value: T) => {
    snapshots?.set(key, value);
    writeCachedSnapshot(currentSessionBinding(), key, value);
  }, [snapshots, key]);
  const user = useContext(WorkspaceUser);
  const initial = useMemo(() => {
    if (!user) return undefined;
    return prefetchedSnapshot(key) ?? readCachedSnapshot<T>(currentSessionBinding(), key);
  }, [key, user?.id]);
  return [(snapshots?.get(key) ?? initial) as T | undefined, saveSnapshot] as const;
}
