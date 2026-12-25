import { ActionBridgeLogo } from '@/components/ProviderIcon';

const CLIENT_Y = [50, 135, 220];
const APP_Y = [30, 75, 120, 165, 210, 250];
const CLIENT_NAMES = ['claude', 'cursor', 'vscode'];
const APP_NAMES = ['github', 'slack', 'notion', 'youtube', 'drive', 'todoist'];

function Node({ x, y, label }: { x: number; y: number; label: string }) {
  return (
    <g>
      <rect className="lp-node-box" x={x} y={y - 15} width={label.length * 7.5 + 22} height="30" rx="9" />
      <text x={x + 11} y={y + 4}>{label}</text>
    </g>
  );
}

const nodes = () => (
  <>
    {CLIENT_Y.map((y, i) => <Node key={y} x={10} y={y} label={CLIENT_NAMES[i]!} />)}
    {APP_Y.map((y, i) => <Node key={y} x={390} y={y} label={APP_NAMES[i]!} />)}
  </>
);

/** The same three clients and six apps, wired without and with one gate. */
export function BeforeAfter() {
  return (
    <div className="lp-ba">
      <div>
        <h3>Without ActionBridge</h3>
        <p>Every client holds every key, with no single place to say no.</p>
        <svg viewBox="0 0 500 270" role="img" aria-label="Every AI client wired separately to every app">
          {CLIENT_Y.flatMap((y, i) => APP_Y.map((z, j) => (
            <path key={`${y}-${z}`} className="lp-dash lp-dash-bad" d={`M90 ${y}C220 ${y} 260 ${z} 390 ${z}`} style={{ animationDelay: `-${(i + j) / 7}s` }} />
          )))}
          {nodes()}
        </svg>
      </div>
      <div>
        <h3>With ActionBridge</h3>
        <p>Clients hold one limited token. Keys and rules live in one place.</p>
        <div className="lp-after">
          <svg viewBox="0 0 500 270" role="img" aria-label="Every AI client wired to ActionBridge, which connects to the apps">
            {CLIENT_Y.map(y => <path key={y} className="lp-dash lp-dash-good" d={`M90 ${y}C150 ${y} 150 135 212 135`} />)}
            {APP_Y.map(z => <path key={z} className="lp-dash lp-dash-good" d={`M288 135C340 135 335 ${z} 390 ${z}`} />)}
            {nodes()}
          </svg>
          <ActionBridgeLogo className="lp-after-mark" />
        </div>
      </div>
    </div>
  );
}
