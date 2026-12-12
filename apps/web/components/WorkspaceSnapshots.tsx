'use client';

import { createContext, useCallback, useContext, useState } from 'react';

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

export function useWorkspaceSnapshot<T>(key: string) {
  const snapshots = useContext(WorkspaceSnapshots);
  const saveSnapshot = useCallback((value: T) => {
    snapshots?.set(key, value);
  }, [snapshots, key]);
  return [snapshots?.get(key) as T | undefined, saveSnapshot] as const;
}
