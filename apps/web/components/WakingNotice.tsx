'use client';

import { useEffect, useState } from 'react';
import { slowServerEvent } from '@/lib/api';

/** The free host sleeps when idle. Say so instead of leaving a spinner unexplained. */
export function WakingNotice() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const update = (event: Event) => setSlow((event as CustomEvent<boolean>).detail);
    window.addEventListener(slowServerEvent, update);
    return () => window.removeEventListener(slowServerEvent, update);
  }, []);
  return <div role="status" className="ab-waking" hidden={!slow}>{slow && 'Still waiting for the server. If it was asleep, waking takes about a minute.'}</div>;
}
