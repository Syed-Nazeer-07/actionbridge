import { ImageResponse } from 'next/og';

export const alt = 'ActionBridge: one MCP endpoint, with your approval built in';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: 80, background: '#08090a', color: '#ffffff' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 24, fontSize: 40 }}>
          <svg width="80" height="80" viewBox="0 0 40 40" fill="none" strokeWidth="4.8" strokeLinecap="round">
            <rect width="40" height="40" rx="10" fill="#131619" />
            <path d="M7 29V22a9 9 0 0 1 18 0" stroke="#ffffff" />
            <path d="M33 11v7a9 9 0 0 1-18 0" stroke="#19e68c" />
            <path d="M25 21v1" stroke="#ffffff" />
          </svg>
          ActionBridge
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', fontSize: 76, lineHeight: 1.1, letterSpacing: -2 }}>
          <span>Your AI does the work.</span>
          <span style={{ color: '#19e68c' }}>You approve what matters.</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', height: 6, marginBottom: 28, backgroundImage: 'linear-gradient(90deg, #19e68c, #c8ff3d)' }} />
          <div style={{ display: 'flex', fontSize: 32, color: '#98a19d' }}>One MCP endpoint for Claude Code, Cursor and VS Code</div>
        </div>
      </div>
    ),
    size,
  );
}
