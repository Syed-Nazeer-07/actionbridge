'use client';

import { createContext, useContext, useEffect, useRef, type DependencyList } from 'react';

/** True while the visitor has pressed "Pause motion". */
export const PausedContext = createContext(false);

export type Clock = { sleep: (ms: number) => Promise<void>; paused: () => boolean; signal: AbortSignal };

const STOPPED = Symbol('stopped');
export const prefersStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Runs an illustration loop. It never starts for people who ask for reduced
 * motion, its clock freezes while paused or in a hidden tab, and it stops on unmount.
 */
export function useMotionLoop(loop: (clock: Clock) => Promise<void>, deps: DependencyList = []) {
  const paused = useContext(PausedContext);
  const pausedRef = useRef(paused);
  useEffect(() => { pausedRef.current = paused; }, [paused]);

  useEffect(() => {
    if (prefersStill()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const sleep = (ms: number) => new Promise<void>((resolve, reject) => {
      let left = ms;
      let last = performance.now();
      const tick = (now: number) => {
        if (signal.aborted) return reject(STOPPED);
        if (!pausedRef.current) left -= Math.max(0, Math.min(now - last, 100));
        last = now;
        if (left <= 0) resolve(); else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    loop({ sleep, signal, paused: () => pausedRef.current })
      .catch((error: unknown) => { if (error !== STOPPED) throw error; });
    return () => controller.abort();
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}
