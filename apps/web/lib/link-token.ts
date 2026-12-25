'use client';

import { useEffect, useState } from 'react';

/** Reads the token after `#` and takes it out of the address bar. null while loading. */
export function useLinkToken(): string | null {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const found = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (found) {
      window.history.replaceState(null, '', window.location.pathname);
      setToken(found);
    } else setToken((current) => current ?? '');
  }, []);
  return token;
}
