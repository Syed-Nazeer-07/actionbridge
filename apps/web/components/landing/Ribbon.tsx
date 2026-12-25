'use client';

import { useEffect, useRef, useState } from 'react';
import { ProviderIcon } from '@/components/ProviderIcon';
import { ACTION_COUNT, PROVIDERS } from '@/lib/provider-directory';
import { prefersStill } from './motion';

const TOOLS = 'github_search_issues,slack_send_message*,telegram_send_message*,gmail_send_email*,sheets_append_row*,notion_create_page*,youtube_get_channel_analytics,todoist_create_task*,github_read_file,discord_list_channels,slack_search_messages,github_create_branch*,notion_query_data_source,youtube_post_comment*,todoist_list_tasks,github_list_pull_requests,notion_append_blocks*'.split(',');

/** Two drifting rows: the apps, then real tool names marked read or write. */
export function Marquee() {
  return (
    <section className="lp-rows" aria-label="Supported apps">
      <div className="lp-row">
        {[false, true].map(copy => (
          <ul key={String(copy)} aria-hidden={copy || undefined}>
            {PROVIDERS.map(({ id, name }) => <li key={id}><ProviderIcon provider={id} />{name}</li>)}
          </ul>
        ))}
      </div>
      <div className="lp-row lp-row-tools" aria-hidden="true">
        {[false, true].map(copy => (
          <ul key={String(copy)}>
            {TOOLS.map(tool => {
              const write = tool.endsWith('*');
              return <li key={tool}>{tool.replace('*', '')}<span className="lp-tag" data-tone={write ? 'w' : ''}>{write ? 'write' : 'read'}</span></li>;
            })}
          </ul>
        ))}
      </div>
    </section>
  );
}

const STATS = [
  [PROVIDERS.length, 'apps you can connect today'],
  [ACTION_COUNT, 'actions your AI can call'],
  [1, 'endpoint to add to your client'],
  [0, 'write tools switched on until you say so'],
] as const;

function Count({ to }: { to: number }) {
  const node = useRef<HTMLElement>(null);
  const [value, setValue] = useState<number>(to);
  useEffect(() => {
    if (!node.current || prefersStill()) return;
    let frame = 0;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      let start: number | undefined;
      const step = (now: number) => {
        start ??= now;
        const k = Math.min(1, (now - start) / 1100);
        const ease = 1 - Math.pow(1 - k, 3);
        // Zero counts down to nothing; the others count up.
        setValue(Math.round(to === 0 ? ACTION_COUNT * (1 - ease) : to * ease));
        if (k < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    });
    observer.observe(node.current);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [to]);
  return <b ref={node}>{value}</b>;
}

export function Stats() {
  return (
    <ul className="lp-stats">
      {STATS.map(([count, label]) => <li key={label}><Count to={count} /><span>{label}</span></li>)}
    </ul>
  );
}
