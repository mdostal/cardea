export interface SurfaceExclusion {
  name: string;
  cli: boolean;
  api: boolean;
  mcp: boolean;
  why_not_cli_or_api?: string;
  why_not_mcp?: string;
}

function terminalOnly(name: string, reason: string): SurfaceExclusion {
  return { name, cli: true, api: false, mcp: false, why_not_cli_or_api: reason, why_not_mcp: reason };
}

export const EXCLUSIONS: readonly SurfaceExclusion[] = [
  terminalOnly('init', 'Creates the instance and its first credential before a client can authenticate.'),
  terminalOnly('start', 'Starts and owns the listener process.'),
  terminalOnly('mcp', 'Starts the MCP transport process.'),
  terminalOnly('token show', 'Displays the operator credential only at the terminal.'),
  terminalOnly('secret entry', 'Secret values are entered only at a masked terminal prompt, never over API or MCP.'),
  terminalOnly('approve', 'Safety-critical approvals must be confirmed by a human at a TTY, never over API or MCP.'),
];
