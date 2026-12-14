export interface SurfaceExclusion {
  name: string;
  cli: boolean;
  api: boolean;
  mcp: boolean;
  why_not_cli_or_api?: string;
  why_not_mcp?: string;
}

const STEERED_BY_A_PERSON = 'a live call is steered by a person; an AI client can be misled by caller text';

const WRITTEN_BY_ANYONE =
  'an invitation is written by whoever sends it, and the MCP server hands out the confirmation text; a misled AI client could';

export const EXCLUSIONS: readonly SurfaceExclusion[] = [
  {
    name: 'init',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'Runs before an instance home or operator token exists and creates secrets.env, so no authenticated API listener can serve it.',
    why_not_mcp:
      'Creates the instance home and initial credentials on disk before any MCP client can authenticate or connect.',
  },
  {
    name: 'start',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api: 'Starts and owns the long-running HTTP listener process that serves the operator API itself.',
    why_not_mcp:
      'Owns the long-running service process rather than a request/response tool call an MCP client can invoke.',
  },
  {
    name: 'mcp',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api: 'Owns the stdio MCP transport process on stdin/stdout rather than an HTTP API endpoint.',
    why_not_mcp: 'It is the MCP server entry point itself, not a tool exposed inside an MCP session.',
  },
  {
    name: 'token show',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'Prints or writes the operator credential and is terminal-only so credentials are never returned over HTTP.',
    why_not_mcp: 'Prints a credential; an operator token must never pass through a model or MCP client context.',
  },
  {
    name: 'secret entry',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'Secret values are entered only at a masked terminal prompt or *_FILE reference, never inline in an API request body.',
    why_not_mcp: 'Secret values must never pass through a model or MCP tool arguments; MCP elicitation is deferred.',
  },
  {
    name: 'approve',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'Safety-critical approvals must be confirmed by a human at an interactive TTY, never applied over the HTTP API (D41).',
    why_not_mcp:
      'An LLM or MCP client must never approve its own pending safety-critical change; approval requires a human at a TTY (D41).',
  },
  {
    name: 'calls.live.say',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator steers a live call from the operator API and the CLI.',
    why_not_mcp: STEERED_BY_A_PERSON,
  },
  {
    name: 'calls.live.take',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator steers a live call from the operator API and the CLI.',
    why_not_mcp: STEERED_BY_A_PERSON,
  },
  {
    name: 'calls.live.forward',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator steers a live call from the operator API and the CLI.',
    why_not_mcp: STEERED_BY_A_PERSON,
  },
  {
    name: 'calls.recording.start',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator starts a recording from the operator API and the CLI.',
    why_not_mcp: 'a recording is started by a person; an AI client can be misled by caller text',
  },
  {
    name: 'receptionist.release',
    cli: false,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'No CLI command: it is the step `cardea receptionist remove` asks of the running service, which holds the live calls, and does nothing for a receptionist that is not already being removed.',
    why_not_mcp: 'It ends live calls; only an approved removal calls it, never an AI client.',
  },
  {
    name: 'meetings.approve',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator approves a held meeting from the operator API and the CLI.',
    why_not_mcp: `${WRITTEN_BY_ANYONE} release a held meeting`,
  },
  {
    name: 'meetings.join',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator joins a meeting from the operator API and the CLI.',
    why_not_mcp: `${WRITTEN_BY_ANYONE} place a paid call or walk into a meeting`,
  },
  {
    name: 'meetings.open',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator opens a meeting from the operator API and the CLI.',
    why_not_mcp: `${WRITTEN_BY_ANYONE} pass on the link or the code of a meeting`,
  },
];
