'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

export interface CustomServer {
  id: string;
  name: string;
  url: string;
  syncedAt: string;
  tools: Array<{ name: string; title: string; description: string; actionType: 'read' | 'write' | 'destructive'; changed: boolean }>;
  /** The active access tokens that may use this server. */
  clientIds: string[];
}

/** The MCP servers this account added. */
export function useCustomServers() {
  const [servers, setServers] = useState<CustomServer[]>([]);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await apiFetch<{ servers: CustomServer[] }>('/api/custom-servers', { signal });
      if (!signal?.aborted) { setServers(result.servers); setFailed(false); }
    } catch {
      if (!signal?.aborted) setFailed(true);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);
  return { servers, failed, reload };
}
