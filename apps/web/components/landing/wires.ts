import type { Clock } from './motion';

const NS = 'http://www.w3.org/2000/svg';
export type Wires = { in: SVGPathElement[]; out: Record<string, SVGPathElement> };

/** Draws the curves from each client to the gate and from the gate to each app. */
export function drawWires(svg: SVGSVGElement, stage: HTMLElement): Wires {
  const box = stage.getBoundingClientRect();
  const point = (node: Element, side: 'left' | 'right') => {
    const r = node.getBoundingClientRect();
    return { x: (side === 'right' ? r.right : r.left) - box.left, y: r.top + r.height / 2 - box.top };
  };
  const wires: Wires = { in: [], out: {} };
  svg.replaceChildren();
  const gate = stage.querySelector('[data-gate]');
  if (!gate) return wires;
  const add = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const path = document.createElementNS(NS, 'path');
    const mid = (a.x + b.x) / 2;
    path.setAttribute('d', `M${a.x} ${a.y}C${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`);
    svg.appendChild(path);
    return path;
  };
  stage.querySelectorAll('[data-client]').forEach(node => wires.in.push(add(point(node, 'right'), point(gate, 'left'))));
  stage.querySelectorAll<HTMLElement>('[data-app]').forEach(node => { wires.out[node.dataset.app!] = add(point(gate, 'right'), point(node, 'left')); });
  return wires;
}

/** Sends a short comet along a wire. Waits the same time when wires are hidden. */
export function sendPacket(svg: SVGSVGElement | null, path: SVGPathElement | undefined, colour: string, ms: number, back: boolean, clock: Clock) {
  if (!svg || !path?.isConnected || !svg.getBoundingClientRect().width) return clock.sleep(ms);
  const length = path.getTotalLength();
  const dots = [6, 4, 2.7].map((radius, i) => {
    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('r', String(radius));
    dot.style.fill = colour;
    dot.style.opacity = String(1 - i * 0.32);
    svg.appendChild(dot);
    return dot;
  });
  path.style.stroke = colour;
  return new Promise<void>((resolve) => {
    let progress = 0;
    let last = performance.now();
    const step = (now: number) => {
      if (!clock.paused()) progress += Math.max(0, Math.min(now - last, 60)) / ms;
      last = now;
      dots.forEach((dot, i) => {
        let k = Math.max(0, Math.min(1, progress - i * 0.05));
        k = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        const at = path.getPointAtLength(length * (back ? 1 - k : k));
        dot.setAttribute('cx', String(at.x));
        dot.setAttribute('cy', String(at.y));
      });
      if (progress < 1.1 && path.isConnected && !clock.signal.aborted) return void requestAnimationFrame(step);
      dots.forEach(dot => dot.remove());
      path.style.stroke = '';
      resolve();
    };
    requestAnimationFrame(step);
  });
}
