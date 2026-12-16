/**
 * The apps a person can connect. Each is a vendor-hosted remote MCP server (Streamable HTTP) reached only
 * from this server, with the person's own OAuth token. Endpoints checked December 2026:
 *   Google Workspace: one MCP server per product, https://<product>mcp.googleapis.com/mcp/v1; needs your
 *     own OAuth client (Web application); no dynamic client registration.
 *     https://developers.google.com/workspace/guides/configure-mcp-servers
 *   Slack: https://mcp.slack.com/mcp; needs your own Slack app (user-token OAuth, MCP enabled).
 *     https://docs.slack.dev/ai/slack-mcp-server
 *   Notion: https://mcp.notion.com/mcp; OAuth discovered from the server and the client registered
 *     automatically, so no setup. https://developers.notion.com/guides/mcp/build-mcp-client
 */

export interface Scope {
  scope: string;
  /** What it lets the agent do, in plain words, for the settings page. */
  plain: string;
}

/** OAuth with a client you registered with the vendor (endpoints known). */
export interface StaticAuth {
  kind: "static";
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  clientId: string;
  clientSecret: string;
  /** Extra parameters for the authorization URL (e.g. Google's access_type=offline). */
  extraParams?: Record<string, string>;
}

/** OAuth found from the MCP server itself (RFC 9728 + RFC 8414), with dynamic client registration. */
export interface DiscoveredAuth {
  kind: "discover";
}

export interface ConnectorDef {
  /** Short id: tools appear to the agent as mcp__<id>__<tool>. Letters, digits and hyphens. */
  id: string;
  name: string;
  /** One line, for the settings page and for the agent when suggesting it. */
  description: string;
  url: string;
  scopes: Scope[];
  auth: StaticAuth | DiscoveredAuth;
}

const GOOGLE = {
  issuer: "https://accounts.google.com",
  authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenEndpoint: "https://oauth2.googleapis.com/token",
  revocationEndpoint: "https://oauth2.googleapis.com/revoke",
  // A refresh token, every time (Google sends one only on first consent otherwise).
  extraParams: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
};
// Sign-in scopes so the settings page can say which account is connected.
const IDENTITY: Scope[] = [
  { scope: "openid", plain: "Know it's you" },
  { scope: "email", plain: "See your email address" },
];

/** The connectors this server offers, from its environment: an app appears only once it can work. */
export function connectorsFromEnv(env: NodeJS.ProcessEnv): ConnectorDef[] {
  const out: ConnectorDef[] = [];
  const google = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { ...GOOGLE, kind: "static" as const, clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : null;
  if (google) {
    out.push(
      {
        id: "gmail",
        name: "Gmail",
        description: "Search and read your email, and draft replies. Sending needs your approval.",
        url: env.MCP_GMAIL_URL || "https://gmailmcp.googleapis.com/mcp/v1",
        scopes: [
          ...IDENTITY,
          { scope: "https://www.googleapis.com/auth/gmail.readonly", plain: "Read your email" },
          { scope: "https://www.googleapis.com/auth/gmail.compose", plain: "Write drafts (sending asks you first)" },
        ],
        auth: google,
      },
      {
        id: "drive",
        name: "Google Drive",
        description: "Find and read files in your Drive, and save new files there.",
        url: env.MCP_DRIVE_URL || "https://drivemcp.googleapis.com/mcp/v1",
        scopes: [
          ...IDENTITY,
          { scope: "https://www.googleapis.com/auth/drive.readonly", plain: "Find and read your files" },
          { scope: "https://www.googleapis.com/auth/drive.file", plain: "Create files, and change files it created" },
        ],
        auth: google,
      },
      {
        id: "calendar",
        name: "Google Calendar",
        description: "See your calendars and events, check free time, and add or change events with your approval.",
        url: env.MCP_CALENDAR_URL || "https://calendarmcp.googleapis.com/mcp/v1",
        scopes: [
          ...IDENTITY,
          { scope: "https://www.googleapis.com/auth/calendar.calendarlist.readonly", plain: "See your list of calendars" },
          { scope: "https://www.googleapis.com/auth/calendar.events.freebusy", plain: "See when you're free or busy" },
          { scope: "https://www.googleapis.com/auth/calendar.events", plain: "See, add and change events (changes ask you first)" },
        ],
        auth: google,
      },
    );
  }
  if (env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET) {
    out.push({
      id: "slack",
      name: "Slack",
      description: "Search messages and files, read channels and threads. Posting needs your approval.",
      url: env.MCP_SLACK_URL || "https://mcp.slack.com/mcp",
      scopes: [
        { scope: "search:read.public", plain: "Search public channels" },
        { scope: "search:read.private", plain: "Search private channels you're in" },
        { scope: "search:read.im", plain: "Search your direct messages" },
        { scope: "search:read.files", plain: "Search files" },
        { scope: "channels:history", plain: "Read public channels" },
        { scope: "groups:history", plain: "Read private channels you're in" },
        { scope: "im:history", plain: "Read your direct messages" },
        { scope: "users:read", plain: "See people's names and profiles" },
        { scope: "chat:write", plain: "Post messages as you (asks you first)" },
      ],
      auth: {
        kind: "static",
        issuer: "https://slack.com",
        authorizationEndpoint: "https://slack.com/oauth/v2_user/authorize",
        tokenEndpoint: "https://slack.com/api/oauth.v2.user.access",
        revocationEndpoint: undefined,
        clientId: env.SLACK_CLIENT_ID,
        clientSecret: env.SLACK_CLIENT_SECRET,
      },
    });
  }
  if (env.CONNECTOR_NOTION !== "off") {
    out.push({
      id: "notion",
      name: "Notion",
      description: "Search and read your Notion pages and databases, and add or edit pages with your approval.",
      url: env.MCP_NOTION_URL || "https://mcp.notion.com/mcp",
      scopes: [{ scope: "", plain: "The pages and databases you choose when connecting" }],
      auth: { kind: "discover" },
    });
  }
  return out;
}
