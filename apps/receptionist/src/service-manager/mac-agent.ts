// The macOS start-at-login agent. The installer writes its file (with the person's consent, and
// `--no-service` skips it); nothing in this module writes or removes it. After an update the running
// program asks the agent to start the new one, with the two commands below, and `cardea stop` names the
// command that stops it by hand.
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The label of the agent the installer writes. */
export const LAUNCH_AGENT_LABEL = 'local.cardea';

/** The agent's file: in the user's own Library folder. */
export function launchAgentPath(home: string = homedir()): string {
  return join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
}

const TOOL = 'launchctl';

export const macAgent = {
  /**
   * The domain the agent is in: the person's screen session, or the background session for an agent that
   * was installed with nobody signed in at the screen (its file says so).
   */
  domain: (agentFileText: string, uid: number): string =>
    `${/<string>Background<\/string>/.test(agentFileText) ? 'user' : 'gui'}/${uid}`,
  /** Loads the agent from its file. */
  bootstrap: (domain: string, agentFile: string): string[] => [TOOL, 'bootstrap', domain, agentFile],
  /** Starts an agent that is already loaded. */
  kickstart: (domain: string): string[] => [TOOL, 'kickstart', `${domain}/${LAUNCH_AGENT_LABEL}`],
  /**
   * What a person types to stop the agent by hand, for a hint. With the text of the agent's file it names the
   * session the file says (see `domain`); without it, the screen session.
   */
  stopByHand: (agentFileText = ''): string =>
    `${TOOL} bootout ${/<string>Background<\/string>/.test(agentFileText) ? 'user' : 'gui'}/$(id -u)/${LAUNCH_AGENT_LABEL}`,
} as const;
