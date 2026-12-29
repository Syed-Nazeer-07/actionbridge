export const CLIENT_NAMES = [
  'Claude Code',
  'Cursor',
  'VS Code',
  'Claude Desktop',
  'Windsurf',
  'Other',
] as const;
export type ClientName = (typeof CLIENT_NAMES)[number];

export const CLIENT_OSES = ['windows', 'macos', 'linux'] as const;
export type ClientOs = (typeof CLIENT_OSES)[number];

export const CLIENT_OS_LABELS: Record<ClientOs, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
};

export interface ClientCompatibilityInfo {
  transport: string;
  auth: string;
  requirements: string;
  notes: string;
}

export interface ClientSetupGuide {
  where: string;
  code: string;
  steps: string[];
  testCommand: string;
  reconnectSteps: string[];
  compatibility: ClientCompatibilityInfo;
}

export function detectClientOs(): ClientOs {
  if (typeof navigator === 'undefined') return 'macos';
  const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`.toLowerCase();
  if (platform.includes('win')) return 'windows';
  if (platform.includes('mac') || platform.includes('iphone') || platform.includes('ipad')) return 'macos';
  return 'linux';
}

function buildTestCommand(os: ClientOs, url: string, token: string): string {
  const payload =
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"actionbridge-check","version":"1.0.0"}}}';
  if (os === 'windows') {
    return [
      `$body = '${payload}'`,
      `Invoke-RestMethod -Method Post -Uri "${url}" -Headers @{ Authorization = "Bearer ${token}"; Accept = "application/json, text/event-stream" } -ContentType "application/json" -Body $body`,
    ].join('\n');
  }
  return [
    `curl -sS -X POST "${url}" \\`,
    `  -H "Authorization: Bearer ${token}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "Accept: application/json, text/event-stream" \\`,
    `  -d '${payload}'`,
  ].join('\n');
}

function pathByOs(os: ClientOs, paths: Record<ClientOs, string>): string {
  return paths[os];
}

/** OS-aware configuration, verification, reconnection and compatibility details for each AI client. */
export function clientSetup(
  client: ClientName,
  url: string,
  token: string,
  os: ClientOs = 'macos'
): ClientSetupGuide {
  const bearerServer = { url, headers: { Authorization: `Bearer ${token}` } };
  const testCommand = buildTestCommand(os, url, token);
  const shellLabel = os === 'windows' ? 'PowerShell' : 'your terminal';

  switch (client) {
    case 'Claude Code':
      return {
        where: `Run in ${shellLabel}`,
        code: `claude mcp add --transport http actionbridge ${url} --header "Authorization: Bearer ${token}"`,
        steps: [
          `Open ${shellLabel} and verify Claude Code CLI is installed (claude --version).`,
          'Run the command above to register the remote HTTP MCP server for your user or project scope.',
          'Start Claude Code and run /mcp inside a session to confirm "actionbridge" reports connected.',
        ],
        testCommand,
        reconnectSteps: [
          'Generate a replacement token above (copy the new token once).',
          `Remove the stale server in ${shellLabel}: claude mcp remove actionbridge`,
          'Re-run the updated claude mcp add command with the new token and restart Claude Code.',
        ],
        compatibility: {
          transport: 'Streamable HTTP (native)',
          auth: 'Bearer token or OAuth 2.1 (RFC 8414 / 9728)',
          requirements: 'Claude Code CLI with HTTP MCP support',
          notes: 'Supports direct remote Streamable HTTP URLs with zero local Node bridge.',
        },
      };

    case 'Cursor': {
      const configPath = pathByOs(os, {
        windows: 'Save as %USERPROFILE%\\.cursor\\mcp.json',
        macos: 'Save as ~/.cursor/mcp.json',
        linux: 'Save as ~/.cursor/mcp.json',
      });
      return {
        where: configPath,
        code: JSON.stringify({ mcpServers: { actionbridge: bearerServer } }, null, 2),
        steps: [
          `Create or open ${configPath.replace(/^Save as /, '')}.`,
          'Paste the JSON snippet above into mcpServers (keep existing entries if the file already exists).',
          'Open Cursor Settings -> Tools & MCP (or reload the window) and verify ActionBridge turns green.',
        ],
        testCommand,
        reconnectSteps: [
          `Open ${configPath.replace(/^Save as /, '')} and replace the Authorization Bearer value with your new token.`,
          'Save the file, toggle the ActionBridge MCP switch off/on in Cursor Settings -> Tools & MCP (or restart Cursor).',
          'Ask Cursor to list tools or run "Check connection" here.',
        ],
        compatibility: {
          transport: 'Streamable HTTP (native)',
          auth: 'Bearer header or dynamic OAuth 2.1',
          requirements: 'Cursor 0.48+ recommended for remote Streamable HTTP',
          notes: 'Use project .cursor/mcp.json only if it is gitignored so your token stays out of git.',
        },
      };
    }

    case 'VS Code': {
      const userSettingsPath = pathByOs(os, {
        windows: 'Save as .vscode\\mcp.json (or %APPDATA%\\Code\\User\\mcp.json)',
        macos: 'Save as .vscode/mcp.json (or ~/Library/Application Support/Code/User/mcp.json)',
        linux: 'Save as .vscode/mcp.json (or ~/.config/Code/User/mcp.json)',
      });
      return {
        where: userSettingsPath,
        code: JSON.stringify({ servers: { actionbridge: { type: 'http', ...bearerServer } } }, null, 2),
        steps: [
          `Open ${userSettingsPath.replace(/^Save as /, '')} in VS Code.`,
          'Paste the JSON block using the top-level "servers" key with "type": "http".',
          'Click the "Start" CodeLens above the server entry (or restart Agent mode in Copilot Chat).',
        ],
        testCommand,
        reconnectSteps: [
          'Generate a replacement token above and update the Authorization header inside mcp.json.',
          'Click Restart in the VS Code mcp.json CodeLens or run "MCP: List Servers" from the Command Palette.',
          'Confirm status updates to Connected here after the first request.',
        ],
        compatibility: {
          transport: 'Streamable HTTP (native "type": "http")',
          auth: 'Bearer header or OAuth 2.1',
          requirements: 'VS Code 1.99+ with Copilot / Agent MCP enabled',
          notes: 'Keep .vscode/mcp.json out of version control when embedding a personal bearer token.',
        },
      };
    }

    case 'Claude Desktop': {
      const desktopPath = pathByOs(os, {
        windows: 'Save in %APPDATA%\\Claude\\claude_desktop_config.json',
        macos: 'Save in ~/Library/Application Support/Claude/claude_desktop_config.json',
        linux: 'Save in ~/.config/Claude/claude_desktop_config.json',
      });
      return {
        where: desktopPath,
        code: JSON.stringify(
          {
            mcpServers: {
              actionbridge: {
                command: os === 'windows' ? 'npx.cmd' : 'npx',
                args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${AB_MCP_AUTH}'],
                env: { AB_MCP_AUTH: `Bearer ${token}` },
              },
            },
          },
          null,
          2
        ),
        steps: [
          `Open ${desktopPath.replace(/^Save in /, '')} (or use Settings -> Connectors in newer Claude Desktop builds with ${url}).`,
          'When using claude_desktop_config.json, make sure Node.js 18+ is installed so mcp-remote can bridge stdio to Streamable HTTP.',
          'Fully quit and relaunch Claude Desktop, then check the hammer/connector menu for ActionBridge.',
        ],
        testCommand,
        reconnectSteps: [
          'Generate a new token in ActionBridge and update env.AB_MCP_AUTH in claude_desktop_config.json.',
          'Quit Claude Desktop completely from the system tray/menu bar and reopen it.',
          'Verify connection status switches to Connected after Claude initializes.',
        ],
        compatibility: {
          transport: 'Remote Connectors (native) or stdio via mcp-remote',
          auth: 'OAuth 2.1 (Connectors) or Bearer header via mcp-remote',
          requirements: 'Node.js 18+ if using local claude_desktop_config.json',
          notes: 'On Linux, community/Flatpak builds may store config under XDG_CONFIG_HOME/Claude/.',
        },
      };
    }

    case 'Windsurf': {
      const windsurfPath = pathByOs(os, {
        windows: 'Save as %USERPROFILE%\\.codeium\\windsurf\\mcp_config.json',
        macos: 'Save as ~/.codeium/windsurf/mcp_config.json',
        linux: 'Save as ~/.codeium/windsurf/mcp_config.json',
      });
      return {
        where: windsurfPath,
        code: JSON.stringify(
          {
            mcpServers: {
              actionbridge: {
                serverUrl: url,
                headers: { Authorization: `Bearer ${token}` },
              },
            },
          },
          null,
          2
        ),
        steps: [
          `Open ${windsurfPath.replace(/^Save as /, '')} (or Windsurf Settings -> Cascade -> MCP -> Manage Plugins -> View raw config).`,
          'Paste the serverUrl and Authorization header entry under mcpServers.',
          'Click Refresh in Windsurf\'s MCP panel to load your permitted tools.',
        ],
        testCommand,
        reconnectSteps: [
          `Open ${windsurfPath.replace(/^Save as /, '')} and replace the Authorization Bearer value.`,
          'Press Refresh in the Windsurf Cascade MCP panel.',
          'Run a harmless read in Cascade and verify "Connected" updates above.',
        ],
        compatibility: {
          transport: 'Streamable HTTP (uses "serverUrl" key)',
          auth: 'Bearer token header',
          requirements: 'Windsurf IDE with Cascade MCP support',
          notes: 'Windsurf expects "serverUrl" rather than "url" inside mcp_config.json.',
        },
      };
    }

    default:
      return {
        where: `Any client that speaks Streamable HTTP (${CLIENT_OS_LABELS[os]})`,
        code: `Endpoint: ${url}\nHeader:   Authorization: Bearer ${token}\nAccept:   application/json, text/event-stream`,
        steps: [
          `Point your MCP client at the Streamable HTTP endpoint (${url}).`,
          'Configure it to send the Authorization: Bearer header with your token, or use RFC 8414 / 9728 OAuth 2.1 discovery.',
          `Verify connectivity from ${shellLabel} with the handshake test command before testing inside your client.`,
        ],
        testCommand,
        reconnectSteps: [
          'Generate a replacement token and update the Authorization header in your MCP client or OAuth session.',
          'Restart the client or force a new initialize handshake.',
          'Run "Check connection" to verify authenticated client activity is detected.',
        ],
        compatibility: {
          transport: 'Streamable HTTP (MCP specification 2025-03-26)',
          auth: 'Bearer Personal Token or OAuth 2.1 PKCE (S256)',
          requirements: 'Client must send Accept: application/json, text/event-stream',
          notes: 'Protected Resource (RFC 9728) and Authorization Server (RFC 8414) metadata URLs are available below.',
        },
      };
  }
}
