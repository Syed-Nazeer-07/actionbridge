'use client';

import { createContext, useCallback, useContext, useState } from 'react';

const WorkspaceSnapshots = createContext<Map<string, unknown> | null>(null);

export function WorkspaceSnapshotProvider({ children }: { children: React.ReactNode }) {
  // Keep successful page reads in memory for this mounted, authenticated workspace.
  const [snapshots] = useState(() => new Map<string, unknown>());
  return <WorkspaceSnapshots.Provider value={snapshots}>{children}</WorkspaceSnapshots.Provider>;
}

export function useWorkspaceSnapshot<T>(key: string) {
  const snapshots = useContext(WorkspaceSnapshots);
  const saveSnapshot = useCallback((value: T) => {
    snapshots?.set(key, value);
  }, [snapshots, key]);
  return [snapshots?.get(key) as T | undefined, saveSnapshot] as const;
}
