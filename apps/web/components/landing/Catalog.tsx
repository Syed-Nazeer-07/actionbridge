'use client';

import { useState } from 'react';
import { ProviderIcon } from '@/components/ProviderIcon';
import { PROVIDERS } from '@/lib/provider-directory';

const CATEGORIES = ['All', 'Development', 'Productivity', 'Communication', 'Media'] as const;

/** Every app. Hover, focus or tap a card to see what an AI could do with it. */
export function Catalog() {
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('All');
  return (
    <>
      <div className="lp-filters" role="group" aria-label="App category">
        {CATEGORIES.map(name => <button key={name} type="button" aria-pressed={name === category} onClick={() => setCategory(name)}>{name}</button>)}
      </div>
      <ul className="lp-catalog" aria-label="Integrations">
        {PROVIDERS.map((app) => {
          const off = category !== 'All' && app.category !== category;
          return (
            <li key={app.id} className="lp-app" tabIndex={off ? -1 : 0} data-off={off || undefined} inert={off} aria-label={app.name}>
              <span className="lp-logo"><ProviderIcon provider={app.id} /></span>
              <h3>{app.name}</h3>
              <p>{app.category}</p>
              <div className="lp-counts">
                <span className="lp-tag">{app.read} read</span>
                {app.write > 0 && <span className="lp-tag" data-tone="w">{app.write} write</span>}
              </div>
              <ul>
                {app.examples.read.map(action => <li key={action}><span>{action}</span><span className="lp-tag">read</span></li>)}
                {app.examples.write.map(action => <li key={action}><span>{action}</span><span className="lp-tag" data-tone="w">write</span></li>)}
                {app.write === 0 && <li className="lp-muted">This app can only list names today.</li>}
              </ul>
            </li>
          );
        })}
      </ul>
    </>
  );
}
