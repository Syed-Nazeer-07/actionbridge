export const URL_PLACEHOLDER = 'https://YOUR-ENDPOINT/mcp';
export const TOKEN_PLACEHOLDER = 'YOUR_ACTIONBRIDGE_TOKEN';

export const CLIENTS = [
  { name: 'Claude Code', where: 'in your terminal', how: 'One command' },
  { name: 'Cursor', where: 'in your editor', how: 'Paste a small JSON file' },
  { name: 'VS Code', where: 'with agent mode', how: 'Add it to your workspace' },
] as const;

export function ClientIcon({ index }: { index: number }) {
  return (
    <svg className="lp-ico" viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {index === 0 && <path stroke="#d97757" strokeWidth="2.3" d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" />}
      {index === 1 && <path stroke="currentColor" strokeWidth="1.8" d="M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10" />}
      {index === 2 && <path stroke="#a855f7" strokeWidth="2.2" d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" />}
    </svg>
  );
}
