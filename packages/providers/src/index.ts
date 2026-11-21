import { ProviderRegistry } from './core/registry.js';
import { GitHubAdapter } from './github/index.js';
import { GoogleCalendarAdapter } from './google-calendar/index.js';
import { NotionAdapter } from './notion/index.js';
import { SlackAdapter } from './slack/index.js';
import { YouTubeAdapter } from './youtube/index.js';

export * from './core/types.js';
export * from './core/http-client.js';
export * from './core/registry.js';
export * from './core/token-manager.js';
export * from './youtube/index.js';
export * from './github/index.js';
export * from './notion/index.js';
export * from './slack/index.js';
export * from './google-calendar/index.js';

export function createDefaultProviderRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.registerAdapter(new YouTubeAdapter());
  registry.registerAdapter(new GitHubAdapter());
  registry.registerAdapter(new NotionAdapter());
  registry.registerAdapter(new SlackAdapter());
  registry.registerAdapter(new GoogleCalendarAdapter());
  return registry;
}
