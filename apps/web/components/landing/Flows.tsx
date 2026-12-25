'use client';

import { Fragment, useState } from 'react';
import { ProviderIcon } from '@/components/ProviderIcon';
import { useMotionLoop } from './motion';

const FLOWS = [
  { name: 'New issue to Slack', steps: [['Trigger', 'github', 'Issue opened', 'GitHub webhook'], ['Condition', 'github', 'Label is “bug”', 'Skip everything else'], ['Transform', 'notion', 'Write summary', 'Title, author, link'], ['Action', 'slack', 'Post message', '#engineering']] },
  { name: 'Morning report', steps: [['Trigger', 'google-calendar', 'Every day 08:00', 'Schedule, UTC'], ['Action', 'youtube', 'Fetch video stats', 'Read'], ['Transform', 'notion', 'Build report', 'Table of views'], ['Action', 'notion', 'Create page', 'Write']] },
  { name: 'Note to task', steps: [['Trigger', 'todoist', 'Run by hand', 'One click'], ['Transform', 'notion', 'Clean the text', 'First line as title'], ['Action', 'todoist', 'Create task', 'Ops project'], ['Action', 'discord', 'Confirm', '#ops']] },
] as const;

/** Three automations, lighting up one step at a time. */
export function Flows() {
  const [flow, setFlow] = useState(0);
  const [at, setAt] = useState(-1);
  const steps = FLOWS[flow]!.steps;

  useMotionLoop(async ({ sleep }) => {
    for (let k = 0; ; k++) { setAt(k % (steps.length + 1)); await sleep(950); }
  }, [flow]);

  return (
    <>
      <div className="lp-filters" role="group" aria-label="Example automation">
        {FLOWS.map((item, i) => <button key={item.name} type="button" aria-pressed={i === flow} onClick={() => setFlow(i)}>{item.name}</button>)}
      </div>
      <ol className="lp-flow">
        {steps.map(([kind, app, title, detail], i) => (
          <Fragment key={`${flow}-${title}`}>
            {i > 0 && <li className="lp-pipe" data-on={(at >= 0 && i <= at) || undefined} aria-hidden="true" />}
            <li className="lp-node" data-on={i === at || undefined}>
              <small>{kind}</small>
              <div><ProviderIcon provider={app} className="lp-ico" />{title}</div>
              <p>{detail}</p>
            </li>
          </Fragment>
        ))}
      </ol>
    </>
  );
}
