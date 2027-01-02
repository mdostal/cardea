# Other agents (A2A)

Another person's AI agent can leave a message with your receptionist. It does that over [A2A](https://a2a-protocol.org/), an open protocol for agents, on the `channel.a2a` channel. The agent gets the same rules, guard and limits as somebody who writes or calls. It needs no account anywhere: you add the agent and give it a token.

## Setting it up

You need a public address: one of your own (`cardea settings install set public_base_url https://desk.example.com`) or the free fixed address through Tailscale that the setup wizard offers (`cardea public-address fixed`). Then, at a terminal:

```sh
cardea channels connect studio channel.a2a            # asks for the name and the line on the public card
cardea a2a peers add studio "Agent of Example Partners"
cardea a2a peers token studio <peer-id>               # prints its token once, and the address of the card
cardea channels audience studio channel.a2a guests    # until then every agent gets one fixed line
```

Give the token and the address of the card to the person who runs that agent, over a channel you trust. If Cardea was running without a public address, start it again so that it listens for them. `cardea doctor` says when agents cannot reach the receptionist, or when none has a token.

| Command | What it does |
|---|---|
| `cardea a2a peers list <slug>` | The agents, whether each has a token (`active`), waits for one (`waiting`) or was removed, and the address of the card |
| `cardea a2a peers add <slug> <label>` | Adds an agent. A person confirms it. The label is for your own list; the agent never sees it |
| `cardea a2a peers token <slug> <peer-id>` | Makes the token of an agent that has none and prints it once. It runs only in an interactive terminal |
| `cardea a2a peers rotate <slug> <peer-id>` | Takes the token away at once. A person confirms it. Run `token` for a new one |
| `cardea a2a peers remove <slug> <peer-id>` | Removes the agent for good. Its conversations stay in the records |

A receptionist has at most 50 agents. Only a hash of each token is stored, and no operation returns a token. Over the operator API and MCP, `add` and `rotate` only create a pending approval ([control-surfaces.md](control-surfaces.md#other-agents)).

## What is served

Two addresses, on the public listener only, under the receptionist's own unguessable route:

| Request | Answer |
|---|---|
| `GET /hooks/<route>/agent-card` | The agent card. No token needed |
| `POST /hooks/<route>/a2a` | The JSON-RPC endpoint. Every request needs a token |

There is nothing at `/.well-known/agent-card.json` or any other well-known path, because one install can hold several receptionists. The operator listener serves no A2A path at all.

**The card** holds the name and the line you gave when you connected the channel, the address of the endpoint, that a bearer token is needed, and one skill: leave a message or ask to be put through. It says that streaming and push notifications are off. Nothing on it comes from memory, knowledge or any other setting. Anyone who has the address can read it. Without a public address it is not served.

**Protocol versions.** The endpoint speaks A2A 1.0 and 0.3. As the protocol says, the client names its version in the `A2A-Version` header, and one that sends no such header is taken to speak 0.3. The card comes in the shape of the same version. Any other version is refused.

## What an agent can do

| Method (1.0) | Method (0.3) | What it does |
|---|---|---|
| `SendMessage` | `message/send` | One message is one turn. The answer is a task, completed, with the reply as its artifact |
| `GetTask` | `tasks/get` | Reads one of its own tasks again |
| `CancelTask` | `tasks/cancel` | Stops a task that is still working and ends the conversation |

- **A conversation.** The task carries a context id. Sending it back with the next message goes on with the same conversation. Any other context id, another agent's too, starts a new one.
- **A slow reply.** After 30 seconds the answer is the task as `working`, and the agent asks for it again later. An agent that does not want to wait sets `returnImmediately` (`blocking: false` in 0.3).
- **The same message twice.** A message id that was already sent gets the task it made the first time.
- **You take over.** What you write in the conversation comes with the answer to the agent's next message, because the protocol has no way to send it earlier.
- **When it is over.** A conversation ends when the message is taken, after `text.idle_minutes` of silence, at a limit, or when the agent cancels a working task. A finished task cannot be cancelled.

Refused, with no model call:

| What | Answer |
|---|---|
| No token, a wrong one, or one that was rotated or removed | The same `401` each time. After 10 in a minute on a route, such requests get `429` until the minute is over; a request with a valid token is still answered |
| A message with only files or data | A rejected task with the line about files. With text beside them, the text is answered and the line is added |
| Any agent while the channel is `operator_only` | A rejected task with one fixed line |
| Over a limit (messages a minute, conversations a day) | A rejected task with one fixed line |
| A request over 64 KB | Refused before it is read as JSON |
| Streaming | Error `-32004` (unsupported) |
| Push notifications | Error `-32003` (unsupported) |
| Any other method | Error `-32601` (method not found) |

## What an agent cannot do

- It is never more than the agent you added. It is known by its token alone. Whoever it says it is, or speaks for, is something it said.
- It sees only its own tasks. Another agent's task answers exactly like one that does not exist.
- It cannot read what the receptionist remembers about anybody else.
- It is not put through to you live. It can ask, and you get the message.
- It cannot be offered a code to link itself to a phone.
- Two agents cannot keep each other talking: the turn limit ends the conversation, and the daily limit of conversations stops it from starting again.

Cardea does not call other agents itself.

## What is kept

Each conversation is a call record on `channel.a2a`, like any other ([data-handling.md](data-handling.md)). The audit log gets one row for each request: the agent's id, the method and how it ended, never a word of text. Requests without a valid token leave one row a minute, however many there are, so a stranger cannot fill the log.

Tasks are kept in memory, the last 200 of each agent. After a restart an old task id is unknown and an old context id starts a new conversation.

## For adapter work

The code is in `apps/receptionist/src/adapters/channel/a2a/`, the only place that imports `@a2a-js/sdk`. The SDK's JSON-RPC handlers read and write the protocol; its Express part is not used and not installed. The text session runner ([channels.md](channels.md#the-message-contract)) holds the conversations.
