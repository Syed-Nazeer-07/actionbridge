# MCP Client Integration Guide

ActionBridge implements the **Model Context Protocol (MCP)** over **Streamable HTTP** (`@modelcontextprotocol/server@2.4.0` + `@modelcontextprotocol/node@2.1.2`).

## Endpoints & Discovery

Assuming the API is reachable at `http://127.0.0.1:4000` (or via Next.js proxy at `http://127.0.0.1:3000`):

- **Streamable HTTP MCP Endpoint:** `POST / GET / DELETE /mcp` (or `/mcp/<endpoint-slug>`)
- **RFC 9728 Protected Resource Metadata:** `GET /.well-known/oauth-protected-resource/mcp`
- **RFC 8414 Authorization Server Metadata:** `GET /.well-known/oauth-authorization-server`
- **RFC 7591 Dynamic Client Registration:** `POST /oauth/register`
- **OAuth 2.1 Authorization & Token Endpoints:** `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`

Unauthenticated requests to `/mcp` return HTTP `401` with:
```http
WWW-Authenticate: Bearer error="invalid_token", resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"
```

## Connecting with the Official MCP Inspector

```bash
# List authorized tools
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:4000/mcp \
  --transport http \
  --method tools/list \
  --header "Authorization: Bearer ab_mcp_..."

# Call a read tool
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:4000/mcp \
  --transport http \
  --method tools/call \
  --tool-name github_get_repository \
  --tool-arg owner=modelcontextprotocol \
  --tool-arg repo=typescript-sdk \
  --header "Authorization: Bearer ab_mcp_..."
```

## Connecting VS Code

Open the VS Code tab on the MCP Server page and copy the Streamable HTTP configuration into `.vscode/mcp.json`. Replace the placeholder locally with a scoped token. Keep the file containing the token out of version control.

```json
{
  "servers": {
    "actionbridge": {
      "type": "http",
      "url": "http://127.0.0.1:4000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_ACTIONBRIDGE_MCP_TOKEN>"
      }
    }
  }
}
```

## Agent credential permission profiles

Create a separate access token per agent in MCP Server. The token label identifies the credential; choose providers, read/write scope, expiry, and an optional exact tool allowlist and call cap. Use **Edit policy** to change the tool list and cap for an existing active personal or OAuth-issued token.

- Inherit endpoint permissions: no additional tool restriction; existing tokens retain this behavior after migration.
- Selected tools: only explicitly selected names can be discovered or executed; selecting none blocks all calls.
- Agent call limit: a database-serialized 60-second window counts permitted tool attempts across tools and survives API process restarts. It is an additional fixed-window cap, not a sliding-window or provider quota guarantee.
- Endpoint, connection, provider, scope, per-tool approval and existing rate limits remain in effect. Revocation and policy changes affect subsequent requests, not an already-started external operation.
- Approvals belong to the originating MCP credential and endpoint. A second agent cannot reuse them.

An agent profile is currently per credential rather than a shared identity across all tokens issued to the same OAuth client.

## Write Actions & Human Approval Workflow

Write and destructive tools (`github_create_issue`, `youtube_post_comment`, `slack_send_message`, `notion_create_page`, `gcal_create_event`, etc.) are disabled by default and require explicit approval when enabled:

1. If an AI client calls a write tool without `_approvalId`, ActionBridge **blocks execution** and returns an error payload containing `code: "APPROVAL_REQUIRED"`, `approvalId`, and `approvalUrl` (`http://127.0.0.1:3000/approvals`).
2. The user reviews the exact tool name and canonical JSON arguments in the **Approvals** dashboard and clicks **Approve Once**.
3. The AI client retries the exact same tool call with `_approvalId: "<uuid>"`. ActionBridge verifies the arguments hash matches byte-for-byte, atomically marks the approval `consumed`, and executes the operation.

## Adding your own MCP servers

On **Apps**, choose **Add server** and give a name, the server's `https://` address and, if it needs one, a token (sent as `Authorization: Bearer ...`). Its tools then appear to your clients as `mcp_<name>__<tool>` and follow the same rules, approvals and history as built-in apps.

- Every tool starts blocked. A tool counts as a write unless the server marks it read-only; that label is the server's own claim.
- If a tool's definition changes, it is turned off and waiting approvals for it are cancelled until you review it.
- Only public HTTPS addresses are accepted. Redirects and private or reserved addresses are refused, and replies are limited to 2 MB and 30 seconds.
- Not supported yet: servers that require browser (OAuth) sign-in, and calling these tools from automations.

## Documented Client Limitations

- **Clients without dynamic OAuth 2.1 discovery (RFC 9728/7591):** Use a Personal MCP Access Token created in `/mcp` and pass `Authorization: Bearer ab_mcp_...`.
- **Stateless per-request tool list caching:** Clients that aggressively cache `tools/list` in memory may need a reconnect or `listTools({ cacheMode: 'bypass' })` after you toggle tools in the dashboard.
- **Interactive elicitation:** Because not all MCP clients implement mid-call MCP elicitation prompts, ActionBridge uses out-of-band dashboard approvals (`_approvalId`) so sensitive actions remain secure across every client.
