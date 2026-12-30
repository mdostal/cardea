# What Cardea stores about a caller, and how to erase it

You hold other people's data when you run a receptionist. This page says what is stored, how to erase one person, how to export what is known, how to set how long things are kept, and what Cardea cannot erase for you. It is not legal advice.

## What is stored

Everything below is in the receptionist's own directory, `<home>/receptionists/<slug>/`. A receptionist never reads another's; only the check before sending and the erasing of a person look into all of them. Nothing is encrypted at rest.

| What | Where | Contains |
| --- | --- | --- |
| Contact | knowledge graph in `cardea.db`, or the memory adapter you chose | name, phone numbers, email addresses, notes and the relation you set |
| Remembered calls | `cardea.db`, or the memory adapter you chose | a short summary of earlier calls, keyed on the contact |
| Card | `cardea.db`, or the memory adapter you chose | up to 40 short lines about one caller, written by the model from their calls: who they are, what they want, dates, promises ([memory.md](memory.md#one-card-for-each-caller)) |
| Calls | `cardea.db` | times, channel, outcome, the model's summary; for a phone call also the caller's number, or that it was withheld, the name it is listed under, and which of your lines was dialled, by an id (D157) |
| Transcripts and events | `cardea.db` | what was said, turn by turn; not kept when recording was off |
| Words of a running meeting | `cardea.db` | what is being said in a meeting Cardea is in, written as it is said so that a crash loses nothing; moved into the transcript when it ends or at the next start, gone when the meeting or its contact is erased, and nothing after "stop recording" |
| Private assistant history | `cardea.db` call events | notes, source quotes, room lines and outcomes while recording, erased with the transcript |
| Messages | `cardea.db` | the name, number, reason and note the caller left |
| Record of messages | `cardea.db` | one row for every message heard and every one that left, on every channel: when, which way, which channel, and its words. Nothing is worded here after "stop recording", and the words go with `transcripts_days`; the day and the channel stay. Also which derived ids were given together (a caller's mail address, a booking), which only says "maybe the same person" |
| Replies and mail | `cardea.db` | replies that wait for you or were sent, the mails that came in with sender, subject and a short preview, quarantined ones, and the lists you were given to write to. The platform's own id of a chat stays with a reply only until it is sent or dropped; after "stop recording" its words go then too |
| Your mail with somebody, as a search found it before a message went out | `cardea.db` | who wrote, when, and the first words (Gmail's short preview, or up to 300 characters from IMAP), by derived id. Each search replaces the last; it goes after a day, when the mailbox is disconnected, at every start, and when you forget the person. No backup holds it |
| Messages being sent | `instance.db` | one row for each message on its way or sent, so that two receptionists never write to one person at the same moment: derived ids, channel, time and what became of it. No words, no title, no name. Sent ones older than 30 days go at the next start; forgetting a person deletes theirs |
| Contact links | `cardea.db` | which account on a text channel is which contact, as two derived ids; hashes of pairing codes, for a day |
| Other agents | `cardea.db` | the label you gave each agent, its id, when it was added, and a hash of its token |
| Last greeting and assistant | `cardea.db` | under the contact's derived id: the greeting this caller heard last and the assistant they met, so the next call can differ or stay the same |
| Recordings | a Twilio line: the carrier, under your account; a Plivo line: `recordings/` on this machine, the carrier's copy being deleted; a meeting: `recordings/` on this machine | audio |
| Audit | `cardea.db` | what was done and when, with ids; never what was said |
| Passes of Google Meet panels | `meet-panel.json` in Cardea's own folder, for the whole install | for each browser with [the panel](meetings.md#cardea-in-google-meets-side-panel): a hash of its pass, the receptionist, the browser's kind ("Chrome on Linux"), who approved it by session id, and from when to when; and the number of your Google project. Nothing of a meeting. A pass goes when it is withdrawn, or with the next new one after its 30 days |

Private assistant events stay in memory until call end. A crash loses the unsaved history. The operator can read the history in Calls. Over the API and MCP, `calls.show` requires install-wide reach and `read_sensitive` for this part. The words are under `untrusted`. Ordinary event replay omits private events. Transcript expiry and forgetting the contact remove the stored history. Erasure here cannot recall a message already delivered to Slack.

A caller is keyed on a contact id, a hash of the phone number made with the install's salt (per install, D58).

The number itself is kept with the call since D157, so you can see who rang and call back. It stays on this machine. It is in no log, no event, no question to a model and nothing a caller hears; an operation returns it only to a token with `read_sensitive`. Calls from before have none.

## Erase one person

```bash
cardea contacts forget <slug> --phone <number>
cardea contacts forget <slug> --email <address>
cardea contacts forget <slug> --contact <id>     # the id that calls show and messages show print
```

The command shows how much it found, then asks. It cannot be undone and `--yes` does not apply. Over the operator API and MCP it only creates a pending approval, which a person applies with `cardea approve <id>` after seeing the same counts.

It erases the contact with its notes and interactions, remembered calls and card, calls with their number, transcripts and events and the operator's own call-screen notes of those calls, messages, booking requests, local recordings, recordings at a carrier that offers deletion, and the audit rows that name the person. One audit row stays: the time and how many of each were deleted, never who. Text is overwritten in the database file and its write-ahead log, not only unlinked.

- **Their messages go in every receptionist of the install.** Replies held and sent, mail that came in, the lists they were on, bookings and the record of who wrote last. A reply that was waiting can no longer be sent. A change that waited for an approval and names the person, by any address on their contact card, is dropped, a second request to forget them included, and the command says so. Calls and contacts are erased only in the receptionist you name.
- **"Do not write to me" stays.** Of a person who asked that on a list, only the derived id and that wish are kept, so that no later list reaches them.
- **Drafts in your mailbox stay there.** Cardea does not send them any more; the command reminds you to delete them.
- **A receptionist whose file cannot be opened is named.** Repair it and run the command again.
- **All numbers of the person go.** An email address finds the contact, and every number stored for that contact is erased with it.
- **Linked chat accounts go too.** Everything stored under an account that is [linked](channels.md#one-person-on-chat-and-on-the-phone) to the contact is erased with it, also what it wrote before the link.
- **People who share a number are erased together.** Cardea cannot tell them apart.
- **The memory adapter goes first.** If the adapter you chose cannot erase one person, the command refuses and changes nothing.
- **It can be run again.** If the carrier or an external memory system cannot be reached half way, the command says so and the next run finishes the work.
- **A call in progress is written when it ends.** If the person is on the phone now, run the command again afterwards.

## Export what is known

```bash
cardea memory export <slug> --to <file>                    # the whole knowledge
cardea memory export <slug> --to <file> --phone <number>   # one person
```

The file is JSON Lines: one record for every node, key and edge, then a trailer with the counts. A file without its trailer is not complete. The export of one person also holds their remembered calls; read their calls and messages with `cardea calls show` and `cardea messages show`.

The file holds names and numbers, so it is made with mode 0600, is never written over an existing file and is refused inside a git work tree. Over the operator API and MCP an export needs an approval and goes directly under `<home>/exports/`. Text in it may come from callers: treat it as data.

## Finding what was said

The search box on the Conversations page, `cardea conversations search <words>`, and the operation `conversations.search` on the API and MCP find lines of transcripts, of the written notes, action items and your own notes. Every word must be in the line, in any order; parts of words are found, and accents and capitals do not matter. What you type is only ever words: there is no query syntax.

- **Where the words are.** In an index in the receptionist's own database file (migration 0083), nowhere else. It holds no word that is not also in the conversation it came from.
- **What is deleted is not found.** A line leaves the index in the same transaction that deletes it, whoever does it: `contacts forget`, a period that passed, a deleted meeting or note. The index keeps three-letter pieces of deleted words in its own pages until they are cleaned out. Forgetting and the sweep do that before they finish; for anything else the running service does it within seconds.
- **When new words are found.** Some seconds after a conversation ends, while Cardea runs. After an upgrade the earlier conversations are added in short steps, newest first; the start does not wait for it, and it stands still while anybody is in a conversation. Until then the answer says in `waiting` how many conversations are not ready.
- **Who can search.** A token needs `read_sensitive`, as for a transcript, and sees only the receptionists it may reach: neither lines nor their number of any other. A receptionist has no such tool in a conversation.

## Set how long things are kept

Everything is kept until you set a period, meetings too: title, transcript and notes stay unless you set `meetings.keep_days`. Only a meeting's link goes by itself, as soon as it is over ([meetings.md](meetings.md#what-is-stored-and-for-how-long)).

```bash
cardea settings set <slug> retention.transcripts_days 90
cardea settings set <slug> retention.recordings_days 30
cardea settings set <slug> retention.contacts_days 365
cardea settings set <slug> meetings.keep_days 90
cardea settings set <slug> retention.transcripts_days keep   # back to keeping
cardea retention run <slug> --dry-run                        # what would be deleted now
cardea retention run <slug>
```

A period is 1 to 3650 days. Setting one asks for confirmation, because it deletes data; over the operator API and MCP it needs an approval. The sweep runs when `cardea start` starts and once a day after that, for every receptionist with a period or with a meeting past its time.

| Setting | What is deleted | What stays |
| --- | --- | --- |
| `transcripts_days` | transcript, events, summary, the caller's number and the name it is listed under, and [score](scorecard.md) of calls that ended longer ago, also from the search of earlier conversations, and the operator's own call-screen notes of those calls' meetings (and any older than the period) | the call with its times, outcome and dialled line, messages, the short remembered summary of the contact and their card |
| `recordings_days` | local recordings, and recordings at a carrier that offers deletion | the id of a recording the carrier still holds |
| `contacts_days` | contacts with the relation `imported` or `unknown` and no call, message, mail or interaction in the period and nothing open with them (a reply that waits, a place on a list), erased from this receptionist only, see below; also which greeting and which assistant a caller had last, when that is older than the period | every contact you gave another relation, and every contact with no relation stored |

`contacts_days` looks at one receptionist, so it erases there and nowhere else: the shared desk, messages of your other receptionists, messages whose end is not known and changes that wait for your approval stay as they are, also when they name the person. To take those out too, use `cardea contacts forget`, which tells you what went. Every sweep also drops replies that waited longer than `replies.expire_days`, and finishes an erase that stopped half way, whatever the periods are.

The card of a caller holds what was worth keeping from their calls, so it outlives the transcripts. To let its lines go with the transcripts they came from:

```bash
cardea settings set <slug> retention.card_follows_transcripts true
```

A line then goes when the transcript of every call that said it is deleted, and so does an earlier value from such a call. A line that a later call said again stays until that one is deleted too. Turning this on deletes data sooner, so it asks for confirmation, and over the operator API and MCP it needs an approval. `contacts forget` erases the card at once, whatever this setting says.

## What Cardea cannot erase

- **What Google's script saw.** While the [side panel in Google Meet](meetings.md#cardea-in-google-meets-side-panel) is open, its page runs one script from Google, which can read what the panel shows: names, words and notes of that meeting. Google's own terms hold for it. Without the panel nothing of this is loaded.
- **Backups already made** still hold the person. Delete those backups, or erase the person again after a restore. The database copies an update kept on this machine (see [updates](updates.md)) are deleted with the person, except the copy of an update that has not ended yet; the command says so.
- **Recordings held by the provider** when it offers no deletion or refuses. The command counts them and lists their ids, so you can delete them in the provider's console.
- **Logs held by the provider**: the carrier's own call log, and what a speech or model provider keeps.
- **Data in an external memory system** beyond what its adapter's erase removes.
- **Exports you made**, and copies of them.
- **Blocks the file system or disk keeps** after they were overwritten, such as snapshots. Use full-disk encryption if that matters.
