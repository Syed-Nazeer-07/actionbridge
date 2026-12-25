export const CLIENT_NAMES = ['Claude Code', 'Cursor', 'VS Code', 'Other'] as const;
export type ClientName = (typeof CLIENT_NAMES)[number];

/** The exact text to paste into each client for this endpoint and token. */
export function clientSetup(client: ClientName, url: string, token: string): { where: string; code: string } {
  const server = { url, headers: { Authorization: `Bearer ${token}` } };
  switch (client) {
    case 'Claude Code':
      return { where: 'Run in your terminal', code: `claude mcp add --transport http actionbridge ${url} --header "Authorization: Bearer ${token}"` };
    case 'Cursor':
      return { where: 'Save as ~/.cursor/mcp.json', code: JSON.stringify({ mcpServers: { actionbridge: server } }, null, 2) };
    case 'VS Code':
      return { where: 'Save as .vscode/mcp.json', code: JSON.stringify({ servers: { actionbridge: { type: 'http', ...server } } }, null, 2) };
    default:
      return { where: 'Any client that speaks Streamable HTTP', code: `Endpoint: ${url}\nHeader:   Authorization: Bearer ${token}` };
  }
}
