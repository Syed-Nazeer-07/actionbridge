import { Bot, Workflow } from 'lucide-react';
import { ActionBridgeLogo, ProviderIcon } from './ProviderIcon';

export function BridgePreview() {
  return <figure className="ab-bridge-preview" aria-label="AI and workflows connect to apps through ActionBridge">
    <div className="ab-bridge-grid" aria-hidden="true">
      <div className="ab-bridge-column">
        <div className="ab-bridge-tile"><Bot size={27} strokeWidth={1.6}/><span>AI clients</span></div>
        <div className="ab-bridge-tile"><Workflow size={27} strokeWidth={1.6}/><span>Workflows</span></div>
      </div>
      <svg className="ab-bridge-lines" viewBox="0 0 100 160" preserveAspectRatio="none" aria-hidden="true"><path d="M0 40 H26 Q50 40 50 64 V72 Q50 80 64 80 H100 M0 120 H26 Q50 120 50 96 V88 Q50 80 64 80 H100"/><path className="ab-bridge-signal" d="M0 40 H26 Q50 40 50 64 V72 Q50 80 64 80 H100 M0 120 H26 Q50 120 50 96 V88 Q50 80 64 80 H100"/></svg>
      <div className="ab-bridge-hub"><div className="ab-bridge-mark"><ActionBridgeLogo className="h-14 w-14 sm:h-20 sm:w-20"/></div><span>ActionBridge</span></div>
      <svg className="ab-bridge-lines ab-bridge-right" viewBox="0 0 100 160" preserveAspectRatio="none" aria-hidden="true"><path d="M0 80 H36 Q50 80 50 72 V64 Q50 40 74 40 H100 M0 80 H36 Q50 80 50 88 V96 Q50 120 74 120 H100"/><path className="ab-bridge-signal" d="M0 80 H36 Q50 80 50 72 V64 Q50 40 74 40 H100 M0 80 H36 Q50 80 50 88 V96 Q50 120 74 120 H100"/></svg>
      <div className="ab-bridge-column">
        <div className="ab-bridge-tile"><ProviderIcon provider="github" className="h-7 w-7"/><span>GitHub</span></div>
        <div className="ab-bridge-tile"><ProviderIcon provider="slack" className="h-7 w-7"/><span>Slack</span></div>
      </div>
    </div>
    <figcaption className="ab-bridge-caption">One connection layer. Your choice of tools.</figcaption>
  </figure>;
}
