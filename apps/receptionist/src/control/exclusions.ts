export interface SurfaceExclusion {
  name: string;
  cli: boolean;
  api: boolean;
  mcp: boolean;
  why_not_cli_or_api?: string;
  why_not_mcp?: string;
}

const STEERED_BY_A_PERSON =
  'a live call is steered by a person: what the caller says could mislead an AI client into speaking, taking over or forwarding for them. It may end a call or give it back';

const WRITTEN_BY_ANYONE =
  'an invitation is written by whoever sends it, and the MCP server hands out the confirmation text; a misled AI client could';

export const EXCLUSIONS: readonly SurfaceExclusion[] = [
  // s46-gate (D181): the operator's word on a message whose end is unknown.
  {
    name: 'outgoing.settle',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator looks in the service and says what became of the message. Over the API, saying that it did not go out waits for approval.',
    why_not_mcp:
      'Only a person can look whether the message went out. A misled client saying it did not would clear the way for a second one.',
  },
  // PANT-4293: the page sends a recording as bytes; the other surfaces name a file.
  {
    name: 'room_sound.upload',
    cli: false,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'A terminal has the file: cardea room_sound add <file> does the same from its path.',
    why_not_mcp:
      'Megabytes of sound do not belong in a tool call, and a recording of a room is made by a person. An MCP client names a file with room_sound.add, which a person approves.',
  },
  {
    name: 'dm.intake',
    cli: false,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Only a signed local HTTP post has a loopback peer. Use linkedin paste for manual entry.',
    why_not_mcp: 'Only local readers post signed messages. No model may impersonate a reader.',
  },
  {
    name: 'desk.intake',
    cli: false,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Only a signed local HTTP post has a loopback peer. Use desk paste for manual entry.',
    why_not_mcp: 'Only the local desk reader posts signed messages. No model may impersonate it.',
  },
  {
    name: 'desk.screen.resolve',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded: the operator records the check from the terminal or the operator API.',
    why_not_mcp:
      "Only the operator's own independent check clears a suspected sender; an AI client can be misled by the sender's text.",
  },
  {
    name: 'init',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'Runs before an instance home or operator token exists and creates secrets.env, so no authenticated API listener can serve it.',
    why_not_mcp:
      'It takes protected values from files and settles a whole first setup in one unreviewed step. An MCP client does the same in parts, each with its own rules: setup.prepare, wizard.next and receptionist.add.',
  },
  {
    name: 'setup.prepare',
    cli: true,
    api: false,
    mcp: true,
    why_not_cli_or_api:
      'The operator API needs a prepared home and its token before it can listen, so there is nothing left for it to prepare.',
    why_not_mcp: 'Not excluded there: it creates an empty home with no receptionist and returns no credential.',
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
      'Secret values are entered at a masked terminal prompt or *_FILE reference, never as the input of an operation. The model key may also be given by a signed-in person in the browser (its own route, D110).',
    why_not_mcp: 'Secret values must never pass through a model or MCP tool arguments; MCP elicitation is deferred.',
  },
  {
    name: 'approve',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'A person decides an approval, at an interactive TTY or in a signed-in browser session (its own route, D110); a client with an API token never does (D41).',
    why_not_mcp:
      'An LLM or MCP client must never approve its own pending safety-critical change; approval requires a person (D41, D110).',
  },
  // PANT-3665 (D141): the operator's own number and the code keyed on a call to it.
  {
    name: 'operator phone',
    cli: false,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'A signed-in person types their own number and code on the page (its own route, D110); a client with an API token could make Cardea ring anybody.',
    why_not_mcp:
      'An AI client must never choose who is rung, or learn the code that proves the operator is on the phone; it only asks for a call to the number already confirmed.',
  },
  // PANT-3542: asking again for a change whose request ran out is a person's decision, like approving it.
  {
    name: 'ask-again',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'A person asks again for a change that ran out, at an interactive TTY or in a signed-in browser session (the approval route, D110); a client with an API token never does (D41).',
    why_not_mcp:
      'A helper can never ask again for its own change or make its request last longer; only a person can (D41).',
  },
  // PANT-3005: a flag of the `talk` command (itself a COMMAND_EXCLUSIONS entry), not an operation; no operation
  // input takes it, so nothing over the network can raise a caller from a claim to vouched.
  {
    name: 'talk --vouched',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      "Vouches for a typed caller's identity, which opens that caller's memory card; only the operator at the terminal may, as for an approval (D41), never an HTTP request.",
    why_not_mcp:
      "A model client must never claim a verified identity for a caller: it could be misled by caller text into reading or writing someone's memory (D38).",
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
    why_not_mcp:
      'whether somebody is recorded is decided by a person; an AI client can be misled by caller text. It may stop a recording',
  },
  {
    // PANT-5011 (D269): the owner picks the folders on Google's own page, opened from this machine.
    name: 'drive.connect',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      "Google's picker answers a listener on the machine that opened it, and the choice of what Cardea may read is the owner's, made at the terminal; the API can still see and end the connection with drive.status and drive.disconnect",
    why_not_mcp:
      'which of the owner\'s files Cardea may read is chosen by a person; an AI client could be misled into widening it',
  },
  {
    // s7-recording-playback: the operator UI plays it through GET /api/v1/calls/:slug/:id/recording instead.
    name: 'calls.recording.fetch',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      "binary audio does not fit the operator API's JSON envelope; the operator listener's playback route streams it to the UI behind the token and read_sensitive",
    why_not_mcp: "a caller's recorded voice must not pass into a model or an MCP client's context",
  },
  {
    // s20-camera-mirror: the operator UI shows it through GET /api/live/:session/camera on the operator
    // listener; it is a route, not an operation, on no surface.
    name: 'calls.live.camera',
    cli: false,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      "a live picture is kept in memory for the operator's live view only; it has no place in the operator API's JSON envelope or a terminal, and the operator listener's camera route serves it behind the token and read_sensitive",
    why_not_mcp: "a picture of a live conversation must not pass into a model or an MCP client's context",
  },
  {
    name: 'calls.live.voice',
    cli: false,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      "the character's live voice is relayed in memory to the operator's live view only, while the operator listens; a sound stream has no place in the operator API's JSON envelope or a terminal, and the operator listener's voice route streams it behind the token and read_sensitive without storing it",
    why_not_mcp: "the sound of a live conversation must not pass into a model or an MCP client's context",
  },
  {
    // s20-room-picture: the operator UI shows it through GET /api/live/:session/room beside the camera route;
    // it is a route, not an operation, on no surface.
    name: 'calls.live.room',
    cli: false,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      "a picture of a meeting room is kept in memory for the operator's live view only; it has no place in the operator API's JSON envelope or a terminal, and the operator listener's room route serves it behind the token and read_sensitive",
    why_not_mcp: "a picture of the people in a live meeting must not pass into a model or an MCP client's context",
  },
  {
    // PANT-3421: the operator UI's live face reads the model through GET /api/v1/characters/:ref/model on the
    // operator listener; it is a route, not an operation, on no surface.
    name: 'characters.model',
    cli: false,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      "a binary 3D model has no place in the operator API's JSON envelope or a terminal, and the character folder already holds the file; the operator listener's model route serves it to the live face behind the token and read",
    why_not_mcp: 'a 3D model is art for the live face, not text a model or an MCP client can use',
  },
  {
    name: 'receptionist.release',
    cli: false,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'No CLI command: it is the step `cardea receptionist remove` asks of the running service, which holds the live calls, and does nothing for a receptionist that is not already being removed.',
    why_not_mcp:
      'It is one step of an approved removal and ends live calls; an AI client asks for the whole removal with receptionist.remove, which a person approves.',
  },
  {
    name: 'meetings.admit',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Operators control admission on the CLI and API.',
    why_not_mcp:
      'Whoever knocks writes the name shown at the door, so an AI client could be talked into letting a stranger in. A person decides.',
  },
  {
    name: 'meetings.decline',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator declines a meeting from the operator API and the CLI.',
    why_not_mcp:
      'An invitation is written by whoever sends it, and declining deletes its link for good: a misled AI client could drop a real meeting. Only the operator takes a receptionist out of a meeting (D50).',
  },
  {
    name: 'meetings.intro.approve',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator answers a waiting intro from the operator API and the CLI.',
    why_not_mcp: "It posts into a meeting in the operator's name; that is the operator's word, never an AI client's.",
  },
  {
    name: 'meetings.companion.reply.ask',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator asks from the live view, the operator API and the CLI.',
    why_not_mcp:
      "It has the internal assistant ask the room in the operator's name; that is the operator's word, never an AI client's.",
  },
  {
    name: 'meetings.companion.reply.say',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator says a line from the live view, the operator API and the CLI.',
    why_not_mcp:
      "It speaks in a meeting word for word in the operator's name, like calls.live.say; never an AI client's word.",
  },
  {
    name: 'meetings.companion.room_line.approve',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator says yes to a room line from the live view, the operator API and the CLI.',
    why_not_mcp:
      "It lets the internal assistant speak or post in a meeting in the operator's name; that is the operator's word, never an AI client's.",
  },
  {
    name: 'meetings.capture.start',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator starts local capture on the CLI, the operator API and the app.',
    why_not_mcp:
      'Local capture opens the room audio of a meeting only after the operator confirms and says they told everyone (D97); an AI client could claim a notice nobody gave.',
  },
  {
    name: 'meetings.leave',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator ends a live meeting from the operator API and the CLI.',
    why_not_mcp:
      'A live meeting is steered by a person: an AI client can be misled by what is said in it. It may send a receptionist in, never take it out (D50).',
  },
  {
    name: 'meetings.yours.unsend',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator takes an assistant back out from the operator API and the CLI.',
    why_not_mcp:
      'Text in an invitation could talk an AI client into it. Only the operator takes a receptionist out of a meeting (D50).',
  },
  {
    name: 'meetings.open',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api: 'Not excluded there: the operator opens a meeting from the operator API and the CLI.',
    why_not_mcp: `${WRITTEN_BY_ANYONE} pass on the link or the code of a meeting`,
  },
  // s20-flayr-link (D112 b): a Flayr link stores a read key at once, so only a person starts one: at the
  // terminal (`cardea character flayr link`) or in the signed-in browser's own route. Status and unlink are operations.
  {
    name: 'character.flayr.link',
    cli: true,
    api: false,
    mcp: false,
    why_not_cli_or_api:
      'A link stores a Flayr key the moment it is approved (D112), so a person starts it: at the terminal or in a signed-in browser session (its own route, D110); a client with an API token never does.',
    why_not_mcp:
      'A model must never start a link that stores a key; a misled AI client could hand someone a code that links their Flayr account to this install.',
  },
  // s24-own-notes (proposed D125): the operator's own notes on the call screen.
  {
    name: 'screen.note.add',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator adds their own note from the call screen, the operator API and the CLI.',
    why_not_mcp:
      "An own note is the operator's word on the call record, marked as theirs; an AI client must never write, change or remove it.",
  },
  {
    name: 'screen.note.edit',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator edits their own note from the call screen, the operator API and the CLI.',
    why_not_mcp:
      "An own note is the operator's word on the call record, marked as theirs; an AI client must never write, change or remove it.",
  },
  {
    name: 'screen.note.delete',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator deletes their own note from the call screen, the operator API and the CLI.',
    why_not_mcp:
      "An own note is the operator's word on the call record, marked as theirs; an AI client must never write, change or remove it.",
  },
  {
    name: 'screen.note.pin',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator pins their own note from the call screen, the operator API and the CLI.',
    why_not_mcp:
      "An own note is the operator's word on the call record, marked as theirs; an AI client must never write, change or remove it.",
  }, // s24-ask-cardea (proposed D125 (3)): the operator's typed question to Cardea on the call screen.
  {
    name: 'screen.ask',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator asks Cardea from the call screen, the operator API and the CLI.',
    why_not_mcp:
      'The s22 boundary (D114): an AI client may read what the inside step wrote but never drive it. A question runs a model over the call, the inside levels and the private notes; a misled client could ask it to dig out what it should not see.',
  },
  // s24-research (proposed D125 (5)): a lookup on the call screen.
  {
    name: 'screen.lookup',
    cli: true,
    api: true,
    mcp: false,
    why_not_cli_or_api:
      'Not excluded there: the operator presses Look up on the call screen, or runs it from the operator API and the CLI.',
    why_not_mcp:
      "A lookup sends a host heard in the call out of the install on the operator's own press; an AI client must never make the install reach out to a site, and a page's text must never come back to it as a tool result.",
  },
];
