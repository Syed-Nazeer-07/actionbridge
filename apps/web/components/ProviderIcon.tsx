import { Cloud, Mail, SquareKanban, MessageCircle, ListChecks, FolderOpen } from 'lucide-react';

export function ActionBridgeLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return <svg viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" className={className} aria-hidden="true">
    <rect width="40" height="40" rx="6" fill="#111722" />
    <path d="M8 27V13h6l12 14h6V13" stroke="#edf4fa" strokeWidth="3.2" strokeLinejoin="round" strokeLinecap="square" />
    <path d="M8 27h8M24 13h8" stroke="#8be3ef" strokeWidth="3.2" strokeLinecap="square" />
  </svg>;
}

export function ProviderIcon({
  provider,
  className = 'h-5 w-5',
}: {
  provider: string;
  className?: string;
}) {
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
          className={`${className} text-zinc-900 dark:text-zinc-100`}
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
          <rect
            x="3"
            y="3"
            width="18"
            height="18"
            rx="3.5"
            className="fill-zinc-900 dark:fill-zinc-100"
          />
          <path
            d="M8 16.5V7.5H10.2L14 13.3V7.5H16V16.5H13.9L10 10.5V16.5H8Z"
            className="fill-white dark:fill-zinc-900"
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
          <rect x="3" y="4" width="18" height="17" rx="3" fill="#2563EB" />
          <rect x="5" y="8.5" width="14" height="10.5" rx="1.5" fill="white" />
          <path d="M8 2.5V5.5M16 2.5V5.5" stroke="#1D4ED8" strokeWidth="2" strokeLinecap="round" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#1D4ED8"
            fontSize="7.5"
            fontWeight="700"
            fontFamily="system-ui, sans-serif"
          >
            31
          </text>
        </svg>
      );
    case 'vercel': case 'netlify': case 'railway':
      return <Cloud className={className} aria-hidden="true"/>;
    case 'gmail': case 'outlook':
      return <Mail className={className} aria-hidden="true"/>;
    case 'jira': case 'trello': case 'linear':
      return <SquareKanban className={className} aria-hidden="true"/>;
    case 'discord':
      return <MessageCircle className={className + ' text-indigo-500'} strokeWidth={2.2} aria-hidden="true"/>;
    case 'todoist':
      return <ListChecks className={className + ' text-red-500'} strokeWidth={2.2} aria-hidden="true"/>;
    case 'google-drive':
      return <FolderOpen className={className + ' text-emerald-600 dark:text-emerald-400'} strokeWidth={2.2} aria-hidden="true"/>;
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
  github: 'bg-zinc-500/10 ring-zinc-500/20',
  notion: 'bg-zinc-500/10 ring-zinc-500/20',
  slack: 'bg-fuchsia-500/10 ring-fuchsia-500/20',
  'google-calendar': 'bg-sky-500/10 ring-sky-500/20',
  discord: 'bg-indigo-500/10 ring-indigo-500/20',
  todoist: 'bg-red-500/10 ring-red-500/20',
  'google-drive': 'bg-emerald-500/10 ring-emerald-500/20',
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
      className={`flex shrink-0 items-center justify-center ring-1 ring-inset ${box} ${
        BADGE_BG[provider] ?? 'bg-zinc-500/10 ring-zinc-500/20'
      }`}
    >
      <ProviderIcon provider={provider} className={icon} />
    </div>
  );
}
