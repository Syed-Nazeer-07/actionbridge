import { Globe, MessageCircle, ListChecks, FolderOpen, Server, Send } from 'lucide-react';

export { ActionBridgeLogo } from './Logo';

// Apps keep their own colour. Those branded blue use a neighbouring hue instead.
const LETTER_TILES = {
  netlify: ['N', '#007A70'],
  railway: ['R', '#7B3FE4'],
  linear: ['L', '#9D2FBF'],
  jira: ['J', '#C2410C'],
  trello: ['T', '#047857'],
} as const;

// Black-and-white marks follow the text colour; cut-outs use the page colour.
const CUT = 'var(--ab-canvas)';

export function ProviderIcon({
  provider,
  className = 'h-5 w-5',
}: {
  provider: string;
  className?: string;
}) {
  if (provider === 'http') return <Globe className={className} strokeWidth={2.2} aria-hidden="true"/>;
  if (provider.startsWith('mcp-')) return <Server className={className} strokeWidth={2.2} aria-hidden="true"/>;
  switch (provider) {
    case 'youtube':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="4.5" width="20" height="15" rx="4.2" fill="#EF4444" />
          <path d="M10 9L15.5 12L10 15V9Z" fill="white" />
        </svg>
      );
    case 'github':
      return (
        <svg
          viewBox="0 0 24 24"
          fill="currentColor"
          className={className}
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
          />
        </svg>
      );
    case 'notion':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="3.5" fill="currentColor" />
          <path
            d="M8 16.5V7.5H10.2L14 13.3V7.5H16V16.5H13.9L10 10.5V16.5H8Z"
            fill={CUT}
          />
        </svg>
      );
    case 'slack':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3.5" y="9" width="7" height="3" rx="1.5" fill="#36C5F0" />
          <rect x="7.5" y="3.5" width="3" height="7" rx="1.5" fill="#36C5F0" />
          <rect x="13.5" y="12" width="7" height="3" rx="1.5" fill="#2EB67D" />
          <rect x="13.5" y="3.5" width="3" height="7" rx="1.5" fill="#2EB67D" />
          <rect x="3.5" y="13.5" width="7" height="3" rx="1.5" fill="#E01E5A" />
          <rect x="7.5" y="13.5" width="3" height="7" rx="1.5" fill="#E01E5A" />
          <rect x="13.5" y="13.5" width="7" height="3" rx="1.5" fill="#ECB22E" />
          <rect x="13.5" y="13.5" width="3" height="7" rx="1.5" fill="#ECB22E" />
        </svg>
      );
    case 'google-calendar':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="4" width="18" height="17" rx="3" fill="#0F9D58" />
          <rect x="5" y="8.5" width="14" height="10.5" rx="1.5" fill="white" />
          <path d="M8 2.5V5.5M16 2.5V5.5" stroke="#0B7A44" strokeWidth="2" strokeLinecap="round" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#0B7A44"
            fontSize="7.5"
            fontWeight="700"
            fontFamily="system-ui, sans-serif"
          >
            31
          </text>
        </svg>
      );
    case 'vercel':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <path d="M12 4L22 20H2Z" fill="currentColor" />
        </svg>
      );
    case 'netlify': case 'railway': case 'linear': case 'jira': case 'trello': {
      // Lettered tiles keep these apart without imitating their logos.
      const [letter, fill] = LETTER_TILES[provider];
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="5" fill={fill} />
          <text x="12" y="16.5" textAnchor="middle" fill="#fff" fontSize="12.5" fontWeight="800" fontFamily="system-ui, sans-serif">{letter}</text>
        </svg>
      );
    }
    case 'gmail': case 'outlook':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="4.5" width="20" height="15" rx="3" fill={provider === 'gmail' ? '#D93025' : '#0E7490'} />
          <path d="M5 8.5L12 13.5L19 8.5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'discord':
      return <MessageCircle className={className + ' text-purple-500'} strokeWidth={2.2} aria-hidden="true"/>;
    case 'telegram':
      return <Send className={className + ' text-teal-500'} strokeWidth={2.2} aria-hidden="true"/>;
    case 'todoist':
      return <ListChecks className={className + ' text-red-500'} strokeWidth={2.2} aria-hidden="true"/>;
    case 'google-drive':
      return <FolderOpen className={className + ' text-emerald-600 dark:text-emerald-400'} strokeWidth={2.2} aria-hidden="true"/>;
    case 'supabase':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M13.6 3L5.2 13.4H11.5L10.4 21L18.8 10.6H12.5L13.6 3Z" fill="#3ECF8E" />
        </svg>
      );
    case 'render':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="4.5" fill="currentColor" />
          <path d="M15.5 8.5A3.5 3.5 0 0 1 12 12H10.5V16H8.5V8.5H15.5Z" fill={CUT} />
        </svg>
      );
    case 'google-docs':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="4" y="2.5" width="16" height="19" rx="2.5" fill="#0F766E" />
          <path d="M8 8.5H16M8 12H16M8 15.5H13" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'spotify':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" fill="#1DB954" />
          <path d="M7.5 9.8C10.8 8.8 14.3 9 16.8 10.5M8.2 12.8C10.9 12 13.8 12.2 16 13.4M8.8 15.6C11 15 13.2 15.2 15 16.2" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'microsoft-teams':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="6" y="6" width="14" height="12" rx="3" fill="#6D28D9" />
          <rect x="3" y="8" width="9" height="9" rx="2" fill="#4C1D95" />
          <path d="M6.2 10.5H8.8M7.5 10.5V14.5" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'gitlab':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 20L3.5 13.5L5.8 5.2L8.7 11.2H15.3L18.2 5.2L20.5 13.5L12 20Z" fill="#FC6D26" />
          <path d="M12 20L8.7 11.2H15.3L12 20Z" fill="#E24329" />
        </svg>
      );
    case 'google-meet':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="6.5" width="12.5" height="11" rx="2.5" fill="#0F9D58" />
          <path d="M15.5 10.5L20.5 7.5V16.5L15.5 13.5V10.5Z" fill="#F4B400" />
        </svg>
      );
    case 'dropbox':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M7.5 4.5L12 7.5L7.5 10.5L3 7.5L7.5 4.5ZM16.5 4.5L21 7.5L16.5 10.5L12 7.5L16.5 4.5ZM3 13.5L7.5 10.5L12 13.5L7.5 16.5L3 13.5ZM12 13.5L16.5 10.5L21 13.5L16.5 16.5L12 13.5ZM7.5 17.5L12 14.5L16.5 17.5L12 20.5L7.5 17.5Z" fill="#0D9488" />
        </svg>
      );
    case 'asana':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="7.5" r="3.4" fill="#F06A6A" />
          <circle cx="7.2" cy="15.8" r="3.4" fill="#F06A6A" />
          <circle cx="16.8" cy="15.8" r="3.4" fill="#F06A6A" />
        </svg>
      );
    case 'figma':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M8.5 4H12V9H8.5A2.5 2.5 0 0 1 8.5 4Z" fill="#F24E1E" />
          <path d="M12 4H15.5A2.5 2.5 0 0 1 15.5 9H12V4Z" fill="#FF7262" />
          <path d="M8.5 9H12V14H8.5A2.5 2.5 0 0 1 8.5 9Z" fill="#A259FF" />
          <circle cx="14.5" cy="11.5" r="2.5" fill="#1ABCFE" />
          <path d="M8.5 14H12V16.5A2.5 2.5 0 1 1 8.5 14Z" fill="#0ACF83" />
        </svg>
      );
    case 'google-forms':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="4" y="2.5" width="16" height="19" rx="2.5" fill="#7C3AED" />
          <circle cx="8.5" cy="8.5" r="1.2" fill="#fff" />
          <path d="M11.5 8.5H16" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="8.5" cy="12" r="1.2" fill="#fff" />
          <path d="M11.5 12H16" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="8.5" cy="15.5" r="1.2" fill="#fff" />
          <path d="M11.5 15.5H16" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'zoom':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2.5" y="6" width="13.5" height="12" rx="3" fill="#0D9488" />
          <path d="M16 10.5L21.5 7.5V16.5L16 13.5V10.5Z" fill="#14B8A6" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="2" />
        </svg>
      );
  }
}

const BADGE_BG: Record<string, string> = {
  youtube: 'bg-rose-500/10 ring-rose-500/20',
  slack: 'bg-fuchsia-500/10 ring-fuchsia-500/20',
  'google-calendar': 'bg-emerald-500/10 ring-emerald-500/20',
  discord: 'bg-purple-500/10 ring-purple-500/20',
  todoist: 'bg-red-500/10 ring-red-500/20',
  telegram: 'bg-teal-500/10 ring-teal-500/20',
  'google-drive': 'bg-emerald-500/10 ring-emerald-500/20',
  supabase: 'bg-emerald-500/10 ring-emerald-500/20',
  render: 'bg-zinc-500/10 ring-zinc-500/20',
  'google-docs': 'bg-teal-500/10 ring-teal-500/20',
  spotify: 'bg-emerald-500/10 ring-emerald-500/20',
  'microsoft-teams': 'bg-purple-500/10 ring-purple-500/20',
  gitlab: 'bg-amber-500/10 ring-amber-500/20',
  'google-meet': 'bg-emerald-500/10 ring-emerald-500/20',
  dropbox: 'bg-teal-500/10 ring-teal-500/20',
  asana: 'bg-rose-500/10 ring-rose-500/20',
  figma: 'bg-purple-500/10 ring-purple-500/20',
  'google-forms': 'bg-purple-500/10 ring-purple-500/20',
  zoom: 'bg-teal-500/10 ring-teal-500/20',
};

export function ProviderBadge({
  provider,
  size = 'md',
}: {
  provider: string;
  size?: 'sm' | 'md';
}) {
  const box = size === 'sm' ? 'h-8 w-8 rounded-lg' : 'h-10 w-10 rounded-xl';
  const icon = size === 'sm' ? 'h-4 w-4' : 'h-5 w-5';
  return (
    <div
      className={`flex shrink-0 items-center justify-center ring-1 ring-inset ${box} ${BADGE_BG[provider] ?? 'bg-zinc-500/10 ring-zinc-500/20'}`}
    >
      <ProviderIcon provider={provider} className={icon} />
    </div>
  );
}
