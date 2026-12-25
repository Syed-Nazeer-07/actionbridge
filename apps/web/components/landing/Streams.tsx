'use client';

import { useContext, useEffect, useRef } from 'react';
import { PausedContext, prefersStill } from './motion';

/** Faint requests drifting towards the middle of the hero. Decoration only. */
export function Streams() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const paused = useContext(PausedContext);
  const pausedRef = useRef(paused);
  useEffect(() => { pausedRef.current = paused; }, [paused]);

  useEffect(() => {
    const node = canvas.current;
    const draw = node?.getContext('2d');
    if (!node || !draw) return;
    const still = prefersStill();
    let dashes: { y: number; at: number; speed: number; width: number; left: boolean; tone: number }[] = [];
    let frame = 0;
    const size = () => {
      node.width = node.offsetWidth;
      node.height = node.offsetHeight;
      dashes = [];
      for (let y = 14; y < node.height; y += 17) {
        for (let i = 0; i < 3; i++) {
          dashes.push({ y, at: Math.random(), speed: 0.0006 + Math.random() * 0.0016, width: 8 + Math.random() * 46, left: Math.random() < 0.5, tone: Math.random() });
        }
      }
    };
    // Reading styles or the scroll position every frame forces layout, so colours
    // are read when the theme changes and visibility comes from an observer.
    let colours: string[] = [];
    const readColours = () => {
      const style = getComputedStyle(node);
      colours = ['--ab-a', '--ab-a2', '--ab-wait', '--ab-border-strong'].map(name => style.getPropertyValue(name).trim());
    };
    const paint = (steps: number) => {
      const [a, a2, wait, line] = colours;
      draw.clearRect(0, 0, node.width, node.height);
      for (const dash of dashes) {
        dash.at = (dash.at + dash.speed * steps) % 1;
        const half = node.width / 2;
        const x = dash.left ? dash.at * half : node.width - dash.at * half - dash.width;
        draw.fillStyle = dash.tone > 0.86 ? a! : dash.tone > 0.8 ? a2! : dash.tone > 0.77 ? wait! : line!;
        draw.globalAlpha = Math.min(1, (1 - dash.at) * 1.6) * (dash.tone > 0.77 ? 0.85 : 0.7);
        draw.fillRect(x, dash.y, dash.width, 5);
      }
    };
    // Phones keep a still picture: the mask hides most of it and it costs battery.
    const moving = !still && window.matchMedia('(min-width: 720px)').matches;
    let visible = true;
    let last = performance.now();
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      // About 30 frames a second is enough for slow drifting dashes.
      if (now - last < 32) return;
      const steps = Math.min(100, now - last) / 16.7;
      last = now;
      if (visible && !pausedRef.current) paint(steps);
    };
    const redraw = () => { readColours(); paint(0); };
    size();
    redraw();
    if (moving) frame = requestAnimationFrame(loop);
    const seen = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; });
    seen.observe(node);
    const theme = new MutationObserver(redraw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const resize = () => { if (node.offsetWidth === node.width && node.offsetHeight === node.height) return; size(); paint(0); };
    window.addEventListener('resize', resize);
    return () => { cancelAnimationFrame(frame); seen.disconnect(); theme.disconnect(); window.removeEventListener('resize', resize); };
  }, []);

  return <canvas ref={canvas} className="lp-streams" aria-hidden="true" />;
}
