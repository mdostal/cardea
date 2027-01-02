/**
 * CLI commands that wrap no operation, each with the reason. A command missing from both the
 * registry and this list fails test/operations/thin-wrappers.test.ts. `command` is the full path
 * after `cardea`, e.g. `receptionist add`.
 */
export interface CommandExclusion {
  command: string;
  reason: string;
}

export const COMMAND_EXCLUSIONS: readonly CommandExclusion[] = [
  {
    command: 'start',
    reason:
      'owns the process: it runs the listeners until it is stopped, so there is nothing for the API or MCP to call',
  },
  {
    command: 'stop',
    reason:
      'asks the service of a home on this computer to stop, through a file in that home (Windows has no SIGTERM, PANT-3724); ' +
      'a running service is not stopped from a network call',
  },
  {
    command: 'mcp',
    reason: 'owns the MCP stdio transport process; it is the MCP server entry itself',
  },
  {
    command: 'memory-server',
    reason: 'owns the bundled MCP memory server stdio process; invoked by memory.mcp, not an operator action',
  },
  // f3-token-cmds: F6b's parity exclusion list names it with the same reason.
  { command: 'token show', reason: 'prints the operator token; never exposed over a control surface' },
  // f6b-approvals: human terminal approval must happen outside API and MCP (D41).
  {
    command: 'approve',
    reason: 'applies a pending approval after human confirmation at a TTY; never exposed over API or MCP (D41)',
  },
  // pant-3072: turning a pending approval down is the same human decision, at the same terminal.
  {
    command: 'refuse',
    reason: 'refuses a pending approval after human confirmation at a TTY; never exposed over API or MCP (D41)',
  },
  // PANT-3542: asking again for a change that ran out is a person's decision too: a helper never asks again (D41).
  {
    command: 'ask-again',
    reason:
      'asks again for a change whose request ran out, after human confirmation at a TTY; a helper can never ask again for its own change, so it is never exposed over API or MCP (D41)',
  },
  // s1-console-channel: a text conversation in the terminal; it has no API or MCP form.
  // ui-auth-session: prints a one-time pairing code that signs a browser in.
  {
    command: 'ui pair',
    reason:
      'prints a pairing code that grants a browser a session; API: a session must be granted at the terminal, ' +
      'never by a network caller; MCP: a model client must never see or hand out a sign-in code',
  },
  // PANT-3320: `cardea setup browser` (setup is the alias of init), the first setup in the browser; it starts
  // the service and prints a pairing code.
  {
    command: 'init browser',
    reason:
      'owns the process like start and prints a pairing code like ui pair; API: a session must be granted at the terminal, ' +
      'never by a network caller; MCP: a model client must never see or hand out a sign-in code',
  },
  // PANT-4909 (D27, D255): one page for all companies on this computer. The commands act outside every install, and the
  // API and MCP belong to one install each: neither may learn of another company or decide who signs in to all of them.
  {
    command: 'door add',
    reason:
      'acts outside every install, and the API and MCP belong to one: a company joins only at the terminal of the account that owns its folder (D255)',
  },
  {
    command: 'door remove',
    reason:
      'acts outside every install, and the API and MCP belong to one: which companies share a page is decided at the terminal (D255)',
  },
  {
    command: 'door list',
    reason: 'acts outside every install, and the API and MCP belong to one: no install may learn of another (D255)',
  },
  {
    command: 'door start',
    reason:
      'acts outside every install, and the API and MCP belong to one: the shared page is a service of the computer, not of a company (D255)',
  },
  {
    command: 'door stop',
    reason:
      'acts outside every install, and the API and MCP belong to one: the shared page is a service of the computer, not of a company (D255)',
  },
  {
    command: 'door address',
    reason:
      'acts outside every install, and the API and MCP belong to one: the address of the shared page is no setting of a company (D255)',
  },
  {
    command: 'door devices remove',
    reason:
      'acts outside every install, and the API and MCP belong to one: the devices signed in to all companies are managed on the shared page and at the terminal (D255)',
  },
  {
    command: 'door serve',
    reason:
      'acts outside every install, and the API and MCP belong to one: it owns the process of the shared page, like start (D255)',
  },
  {
    command: 'door code',
    reason:
      'prints a code that signs a device in to every company; like ui pair it is given at the terminal only, ' +
      'never by a network caller or to a model client (D255)',
  },
  // PANT-3399: the browser demo for people who have not set up Cardea; example data, no instance, no key.
  {
    command: 'demo',
    reason:
      'owns the process like start: it serves the static browser demo until it is stopped; it reads and changes no ' +
      'instance, so there is nothing for the API or MCP to call',
  },
  // PANT-3394: the model key of an install with no receptionist yet, typed at a masked prompt.
  {
    command: 'init model',
    reason:
      'asks a person for a model key at a masked prompt and stores it; a key is entered at the terminal only, never over API or MCP (D41)',
  },
  // c4-a2a-exposure: the token of another agent, made and shown once.
  {
    command: 'a2a peers token',
    reason:
      "makes another agent's token and prints it once, at a terminal only; never exposed over API or MCP, like token show",
  },
  // PANT-2939: the signing secret of the dispatch webhook, shown once.
  {
    command: 'dispatch webhook secret',
    reason:
      "shows the webhook's signing secret once, at a terminal only; never exposed over API or MCP, like a2a peers token",
  },
  // PANT-3224: books a real meeting and drives signed-in browser profiles; asked for at the terminal.
  {
    command: 'check live meeting',
    reason:
      'books a real meeting and joins it with signed-in browser profiles after one approval at a TTY; never exposed over API or MCP (D27)',
  },
  // s20-flayr-link: a person links the install's Flayr account; the key it brings is stored, never shown.
  {
    command: 'character flayr link',
    reason:
      'a person starts a Flayr link at a TTY and approves it on Flayr; the key goes to the secrets, never to an API or MCP caller (written exclusion character.flayr.link)',
  },
  { command: 'talk', reason: 'interactive terminal session, not a request/response operation' },
  // PANT-3007: the try-it conversation in the terminal; try.start, try.say and try.end are its API and MCP form.
  { command: 'try', reason: 'interactive terminal session, not a request/response operation' },
  // s1-phone-twilio: hidden. Since s1-wizard-e2e a call is set up by the wizard and served by `start`;
  // this stays as a development aid that needs no instance home.
  {
    command: 'dev-phone',
    reason:
      'development aid that owns the process: it serves the phone channel from a config file, with no instance home, so there is nothing for the API or MCP to call',
  },
];
