## Channels

A receptionist answers the phone on its live channel and can hold up to eight text channels beside it, each one a chat service or another message channel. Every channel talks to the same receptionist, with the same memory and the same rules; a channel is only a way in. The phone channel is still chosen as before, in `adapters.channel`; text channels are listed separately, in the receptionist's `channels` settings key, and only the four `channels` operations write that key.

This release ships the mechanism only: no text channel adapter comes with it yet. The adapters for particular chat services arrive in their own stories, and each one has its own page in [adapters.md](adapters.md).

### Connecting a channel

```sh
cardea channels connect studio channel.example                     # asks for its secrets at this terminal
cardea channels connect studio channel.example --settings chat.json  # settings from a file, never secrets
cardea channels list studio
```

- Connecting is in the approval-required class (D41). At a terminal you confirm it, then type the channel's secrets at the prompt; they are stored in the receptionist's own secret namespace and never printed.
- Over the operator API or MCP, `channels.connect` only creates a pending approval (`202`, `pending_approval`). A person applies it with `cardea approve <id>` at a terminal, and that is when the secrets are typed. No secret is ever carried in an API or MCP payload, and a typed confirmation never stands in for the approval.
- A new channel starts for the operator only (`operator_only`): it talks to you and nobody else until you widen it.
- The settings file holds the adapter's own non-secret settings. The stored entry is `{ id, settings, audience }`; at most eight entries, one per adapter.

`cardea start` starts every connected channel of a ready receptionist beside its phone channel. A channel that fails to start is reported and the others run: `cardea status` lists each channel with its state (`running`, `failed` with the reason, or `not_started`), and `cardea doctor` names the one that did not start. While the service runs, it reads the settings again every two seconds, so a channel connected, widened, narrowed or disconnected from another terminal starts, changes or stops without a restart. When the service stops, every channel is stopped once.

### Audiences

Each channel has an audience:

| Audience | Who the channel answers | How to set it |
|---|---|---|
| `operator_only` | You only. Messages from anyone else get no reply | The default; narrowing back to it is a confirmed change (`--yes` on the CLI, or the exact `confirm` text over the API and MCP) |
| `guests` | Anyone who writes to it, screened like a caller on the phone | Approval-required: at a terminal a person confirms it; over the API or MCP it only creates a pending approval |

```sh
cardea channels audience studio channel.example guests          # a person confirms at the prompt
cardea channels audience studio channel.example operator_only   # narrow it again
```

### Disconnecting

```sh
cardea channels disconnect studio channel.example   # confirm at the prompt, or --yes in a script
```

Disconnecting is a confirmed change. Open conversations on the channel finish and are recorded first; then the entry, the channel's secrets and its public route are removed. A request to the old public route then gets the same `404` as any unknown address, and the phone channel keeps answering.

### Notices

An `operator_only` channel whose adapter can send notices gets one short message when something needs you, on any channel of the same receptionist:

- a message was taken;
- a conversation ended because a forward failed, no operator was available, or a limit was reached.

A notice holds what happened, the time, the channel it happened on and a link to the matching page of the operator UI on the operator listener (`/ui/messages` for a taken message). It is sent once per outcome, never per turn, and only after the outcome is stored. A notice that cannot be sent is logged without any text and changes nothing about the conversation. Channels that answer guests never get notices.

Text you write back in reply to a notice is never a command: nothing reads it as one.

#### The caller's words in a notice

By default a notice carries no caller text. To add the message summary, turn on `notices.include_summary`:

```sh
cardea settings set studio notices.include_summary true   # a person confirms at the prompt
```

This is a protected setting: at a terminal a person confirms it, and over the API or MCP `settings.set` only creates a pending approval. With it on, the summary is sent as plain text: control and direction characters become spaces and it is cut at 500 characters.

### Text limits

The `text` key sets the limits of text conversations. Each is an ordinary setting (`cardea settings set studio text.idle_minutes 60`) and none can go above its hard bound:

| Key | Default | Upper bound |
|---|---|---|
| `text.idle_minutes` | 30 | 240 |
| `text.messages_per_minute` | 20 | 20 |
| `text.sessions_per_contact_day` | 10 | 10 |
| `text.sessions_per_day` | 200 | 200 |

### What leaves the machine

- Everything a text channel sends goes to that channel's provider: the receptionist's replies, and for an `operator_only` channel the notices.
- A notice carries the outcome, the time, the channel name and a link to your operator UI. The link is only reachable where the operator listener is (by default this machine).
- The caller's words leave the machine in a notice only when `notices.include_summary` is on, which only a person at a terminal can turn on.
- A channel's secrets stay in the receptionist's secret store. They are typed at a terminal and never shown, exported in a settings document, or sent over the API or MCP.

### Operations

| Operation | Class | Scopes |
|---|---|---|
| `channels.list` | read | `read` |
| `channels.connect` | approval-required | `admin` |
| `channels.audience` | approval-required to `guests`; confirmed to `operator_only` | `admin` |
| `channels.disconnect` | confirmed | `admin` |

[control-surfaces.md](control-surfaces.md#channels) has the surface details.
