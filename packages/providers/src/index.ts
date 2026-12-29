import { mailAdapter } from './catalog/mail.js';
import { catalogAdapter } from './catalog/index.js';
import { OAUTH_CATALOG_PROVIDER_IDS, oauthProviderAdapter } from './catalog/oauth-providers.js';
import { TOKEN_PROVIDER_IDS, tokenProviderAdapter } from './catalog/token-providers.js';
import { ProviderRegistry } from './core/registry.js';
import { GitHubAdapter } from './github/index.js';
import { GoogleCalendarAdapter } from './google-calendar/index.js';
import { NotionAdapter } from './notion/index.js';
import { SlackAdapter } from './slack/index.js';
import { DiscordAdapter } from './discord/index.js';
import { TodoistAdapter } from './todoist/index.js';
import { GoogleDriveAdapter } from './google-drive/index.js';
import { YouTubeAdapter } from './youtube/index.js';
import { TelegramAdapter } from './telegram/index.js';

export * from './core/types.js';
export * from './core/http-client.js';
export * from './core/registry.js';
export * from './core/token-manager.js';
export * from './youtube/index.js';
export * from './github/index.js';
export * from './notion/index.js';
export * from './slack/index.js';
export * from './google-calendar/index.js';
export * from './discord/index.js';
export * from './todoist/index.js';
export * from './google-drive/index.js';
export * from './telegram/index.js';
export { GMAIL_SEND_SCOPE } from './catalog/mail.js';

export function createDefaultProviderRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.registerAdapter(new YouTubeAdapter());
  registry.registerAdapter(new GitHubAdapter());
  registry.registerAdapter(new NotionAdapter());
  registry.registerAdapter(new SlackAdapter());
  registry.registerAdapter(new GoogleCalendarAdapter());
  registry.registerAdapter(new DiscordAdapter());
  registry.registerAdapter(new TodoistAdapter());
  registry.registerAdapter(new GoogleDriveAdapter());
  for (const id of ['vercel','netlify','railway','linear','trello','jira'] as const) registry.registerAdapter(catalogAdapter(id));
  registry.registerAdapter(mailAdapter('gmail'));
  registry.registerAdapter(mailAdapter('outlook'));
  registry.registerAdapter(new TelegramAdapter());
  for (const id of TOKEN_PROVIDER_IDS) registry.registerAdapter(tokenProviderAdapter(id));
  for (const id of OAUTH_CATALOG_PROVIDER_IDS) registry.registerAdapter(oauthProviderAdapter(id));
  return registry;
}
