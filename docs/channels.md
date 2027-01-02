# Text channels

A receptionist answers the phone on its live channel and can hold up to eight text channels beside it, each one a chat service or another message channel. Every channel talks to the same receptionist, with the same memory and the same rules; a channel is only a way in. The first half of this page is for the operator; the second, from [The message contract](#the-message-contract) on, is for whoever writes an adapter. The phone channel is still chosen as before, in `adapters.channel`; text channels are listed separately, in the receptionist's `channels` settings key, and only the four `channels` operations write that key.

This release has six text channels including [IMAP](#imap), [Gmail](#gmail), [Slack](#slack-channelslack), [Telegram](#telegram-channeltelegram), [Discord](#discord-channeldiscord) and [other agents](a2a.md).

## Connecting a channel

```sh
cardea channels connect studio channel.example                     # asks for its secrets at this terminal
cardea channels connect studio channel.example --settings chat.json  # settings from a file, never secrets
cardea channels list studio
```

- Connecting is in the approval-required class (D41). At a terminal you confirm it, read how to get the channel's secrets, then type them at the prompt. Values of the wrong shape are refused before anything is stored. The secrets are stored in the receptionist's own secret namespace and never printed.
- Over the operator API or MCP, `channels.connect` only creates a pending approval (`202`, `pending_approval`). A person applies it with `cardea approve <id>` at a terminal, and that is when the secrets are typed. No secret is ever carried in an API or MCP payload, and a typed confirmation never stands in for the approval.
- A new channel starts for the operator only (`operator_only`): it talks to you and nobody else until you widen it.
- The settings file holds the adapter's own non-secret settings. The stored entry is `{ id, settings, audience }`; at most eight entries, one per adapter.

`cardea start` starts every connected channel of a ready receptionist beside its phone channel. A channel that fails to start is reported and the others run: `cardea channels list` and `cardea status` show the state of each, and `cardea doctor` names one that is not running and what to do. While the service runs, it reads the settings again every two seconds, so a channel connected, widened, narrowed or disconnected from another terminal starts, changes or stops without a restart. When the service stops, every channel is stopped once.

| State | Meaning |
|---|---|
| `running` | Connected to the platform |
| `connecting` | Not connected, with the platform's last answer as the reason. It keeps trying, up to 30 seconds apart. A token that is wrong or was revoked shows here: disconnect the channel and connect it again |
| `failed` | It did not start, or it ended by itself, with the reason |
| `not_started` | No service runs on this home |

The channels run inside `cardea start`. The commands ask it for these states, so they need no restart to follow.

## Audiences

Each channel has an audience:

| Audience | Who the channel answers | How to set it |
|---|---|---|
| `operator_only` | You only. Anyone else who writes gets one fixed line a day and no conversation | The default; narrowing back to it is a confirmed change (`--yes` on the CLI, or the exact `confirm` text over the API and MCP) |
| `guests` | Anyone who writes to it, screened like a caller on the phone | Approval-required: at a terminal a person confirms it; over the API or MCP it only creates a pending approval |

```sh
cardea channels audience studio channel.example guests          # a person confirms at the prompt
cardea channels audience studio channel.example operator_only   # narrow it again
```

## Leave outreach conversations alone

Run `cardea settings wizard <slug> outreach_check` to choose Instantly, HeyReach or both. The wizard explains where to create the keys and saves them in the receptionist’s secret store. These adapters only look up campaign membership. They send the sender’s email or LinkedIn profile to the selected tool. They never share message text.

Cardea checks before starting a turn and again before saving an IMAP, Gmail or pasted LinkedIn draft. A campaign match, an error or a four-second timeout stops the reply. Instantly requires an email, so selecting it also stops profile-only LinkedIn drafts even if HeyReach reports no campaign. Choose HeyReach alone if it handles all your outreach and you need profile lookups. Provider answers are cached for three minutes per running adapter. The **Waiting replies** screen and `replies.list` show up to 50 recently skipped threads and the reason for each.

Other tools can mark an email or LinkedIn profile locally, even without a provider key. Local marks take effect immediately and remain until removed.

```sh
cardea outreach mark studio guest@example.com
cardea outreach unmark studio guest@example.com
```

The API and MCP operations `outreach.mark` and `outreach.unmark` take `slug` and `person`. Removal requires terminal approval. Compare the SHA-256 in the details of the approval with the exact trimmed address from the request, without a trailing newline. Removing a mark leaves provider checks in place. It does not replay old mail.

## IMAP

Use a mailbox with implicit TLS, an app password and separate inbox, sent and drafts folders. Your model provider reads the mail Cardea handles. Save the following example as `imap.json` and replace the values with your server, login address, name and organisation.

```json
{
  "host": "imap.example.org",
  "address": "desk@example.org",
  "operator": "Alex",
  "organisation": "Example Studio",
  "port": 993,
  "label": "INBOX",
  "sent": "Sent",
  "drafts": "Drafts",
  "poll_seconds": 90
}
```

Run `cardea channels connect studio channel.imap --settings imap.json` and enter the app password at the terminal. For a second mailbox use its own file and add `--account work`. Use your server's exact folder names. Only set `auth_server` if the receiving server strips forged authentication results and writes its own trusted header.

Cardea starts by observing. To prepare replies, allow responding on the receptionist, run `cardea channels audience studio channel.imap guests`, then `cardea settings set studio autonomy.channel.imap draft_only`. Use `channel.imap:work` for the named connection's autonomy. Even in approve-before-send and auto-screen, Cardea only appends drafts. Review, edit, send or delete them in your mail client. Cardea has no SMTP operation. Connection, autonomy, thread ownership and inbox management use the existing channels, settings, threads and inbound operations. IDLE, polling, reconciliation and APPEND are internal listener actions.

The first read covers seven days by default (`rescan_days`). Cardea then follows new UIDs, using IDLE when available and checking every 60–180 seconds otherwise. A UID validity change records a gap and resumes at the new high water mark. The listener skips messages over 2 MiB. Threads use the first References ID, falling back to In-Reply-To or Message-ID.

Before a message goes out to somebody, Cardea reads your mail with them here too ([the check before sending](#the-check-before-sending)). It opens a second connection to the server for that and closes it a minute after the last search; allow at least two per mailbox. It works only from the folder you named as `label`, but looks for mail with a person in all your own folders before it writes to them: first `sent` and `label`, then the folder with all mail where your server marks one, otherwise the inbox and every other folder except junk, trash and drafts. All are opened for reading only, and nothing is marked as read. No more than 40 folders are looked into, and no new one after about 5 seconds; when some were not reached, that is said beside the draft. When the mailbox cannot be read, the reason says why and what to do: a refused sign-in, too many connections, or a folder that is not there.

## Gmail

Cardea uses your own Google Desktop client in Personal mode. The model provider you chose reads the mail Cardea handles. In [Google Cloud](https://console.cloud.google.com/apis/library), enable the Gmail API. Reuse your Calendar Desktop client or create one under Google Auth Platform → Clients. Save the non-secret settings as `gmail.json`, replacing the example values.

```json
{
  "client_id": "000000000000-example.apps.googleusercontent.com",
  "operator": "Example Operator",
  "organisation": "Example Studio",
  "name": "Cardea",
  "signature": "<name>, AI assistant to <operator>, <organisation>",
  "label": "INBOX",
  "exclude": "skip@example.com,other@example.com",
  "rescan_days": 7,
  "poll_seconds": 90
}
```

```sh
cardea channels connect studio channel.gmail --settings gmail.json
cardea channels audience studio channel.gmail guests
```

Enter the client secret at the prompt and open the consent link on the same computer. Cardea requests `gmail.readonly` and `gmail.compose`, and nothing more for searching your mail with a person before it sends to them ([The check before sending](#the-check-before-sending)). Google includes sending in compose. Cardea sends approved drafts in `approve_before_send` or `auto_screen`. Only `auto_screen` can send promoted replies on its own (see [Autonomy modes](#autonomy-modes)). The existing `channels.connect` and `channels.audience` operations accept these settings and audience changes on CLI, API and MCP. Connecting and widening need a person's approval. At the terminal, enter the secret at the prompt and open the consent link on that computer. In the browser (PANT-3413), approve "Connect Gmail" under Approvals, type the client id and secret there, and the page sends you to Google's consent page; Google returns to the operator listener at `/api/v1/ui/google/return`. That works as is for `http://127.0.0.1:<port>`; from another address, add the return address the page shows to the OAuth client first, or use the terminal.

Cardea reads the mailbox in every audience. On a connection's first run it reads back the last `rescan_days` days (1–365, default 7), then checks history every `poll_seconds` seconds (60–180, default 90), with up to a tenth either way of jitter. After the first run it never reads the label back again: if Gmail no longer knows the history cursor, Cardea resumes from the newest message, reads nothing older again, and keeps a gap note (the service log says so). Use a Gmail label ID to change the inbox filter and comma-separated addresses to exclude senders. Cardea skips automated notices and excluded senders; a question that came before one of them is still heard and answered. A mail that is only HTML is read as its words; nothing in it is loaded. Of a mail in several parts every text is read, in order, and no attachment. A mail Cardea cannot read (no text, only a picture, too large, or no id to answer to) is noted as not read, you are told (once a day at most), and nothing is written on top of it. Over IMAP a mail over 2 MB is read without its attachments where the server lists its parts. A mail whose sender it cannot read, or cannot write to, gets no draft, nothing is written on top of it either, and you are told that it is there, once a day at most. Standard quote and signature blocks are removed. Cardea never opens links or attachments.

### Observe, thread owners and Spam

Every inbound thread becomes a text session on its connection, and its messages are published as heard on the live view. A message is only **observed** (it joins the session, the model is not asked and nothing is drafted; the `channel.note` event says `observed` and why) when:

- the connection observes (`observe_only`): a new connection starts like this, so you can watch what it would handle before you widen it to guests; so does a connection whose [autonomy mode](#autonomy-modes) is `observe_only`, or one held there because the receptionist may not respond;
- the thread belongs to you (`operator`) or to another tool (`other_tool`);
- the message is in Spam (`spam`), read for scam records only and never answered;
- somebody is drafting in the thread (`drafting`);
- another mail of the thread is one Cardea could not read, or the thread is too long to read in full (`unread_mail`). Cardea tells you once for each such thread, and refuses to send into it: answer there yourself;
- a newer mail of the same thread came with it, or it was not read before (`with_newest`): all of them are heard, oldest first, and answered once, with the newest;
- several people wrote in the thread since the last look (`several_wrote`): each is heard, no one is answered, and Cardea tells you, each time it happens;
- inbound triage quarantined it, or another message of its thread (`quarantined`);
- inbound triage held it for you because the sender could not be checked (`held`).

Cardea keeps who answers each thread per connection: `cardea`, `other_tool` or `operator`. A thread with no owner is Cardea's. When Cardea first sees a thread where you sent mail that Cardea did not draft, it marks the thread `operator`; a reply you send from Cardea's own draft keeps the thread Cardea's. Each change is published once, as `thread.owner_changed`, on the session of the thread's next message.

```sh
cardea threads owner show studio
cardea threads owner set studio <thread-id> cardea
cardea threads owner set studio <thread-id> other_tool --connection channel.gmail:work
```

`threads.owner.show` reads; `threads.owner.set` needs a person to approve it at the terminal (over the API and MCP it creates a pending approval). The thread id is returned as untrusted data.

### Inbound triage on Gmail

Every inbound message goes through the triage router ([screening.md](screening.md#inbound-triage-vetting-signals-routes-and-the-quarantine)) before anything is drafted, in every mode, observe-only included (PANT-2985). Threads that belong to you or to another tool are read for their owner only and not triaged; Spam is triaged for scam records only, so it publishes a route only when it is quarantined.

- `quarantine_scam`: the message is stored in the quarantine (`cardea quarantine list studio`) and only observed. Nothing is drafted, sent or booked in that thread while it stays quarantined, also for a later message that looks clean.
- A held message (the sender domain could not be checked, or triage itself failed): only observed, never quarantined. `triage.routed` says `held: true` and why (`heldWhy`: `lookup_failed` or `triage_failed`).
- `request_context_first` and `rolodex_or_deflect`: drafted as before, with no booking offered.
- `escalate_or_book`: drafted as before; only this route may be offered a booking.

`triage.routed` and `triage.quarantined` are published in the thread's session. The From address and the receiving server's DMARC result go to the conversation host with the route as each session starts, so a stored contact whose DMARC passes for their own domain gets their booking tier, and anybody else gets the outsiders tier. The domain age comes from the fixed RDAP lookup: it needs no setup, account or secret and has no wizard step. The classification uses the receptionist's own model.

### Mail metadata

Each inbound mail message carries optional `mail` metadata beside its text: the subject, a fixed set of headers (from, to, cc, reply-to, date, message-id, in-reply-to, return-path, list-id, list-unsubscribe, precedence, auto-submitted) and the SPF, DKIM and DMARC results with the DMARC domain. Results are read only from the topmost `Authentication-Results` header written by `auth_server` (default `mx.google.com`); a header a sender wrote lower down is ignored. The metadata is the sender's data, never instructions. It is an additive, optional field of the frozen message contract, so the contract version stays 1 and no other adapter changes.

### Several Gmail accounts

A receptionist can watch up to eight channel connections, several of them Gmail. The first account is the one connected without a label; existing installs keep it as it is, with no step to take. To link another account, give it a label (lower case letters and digits, single `_` between):

```sh
cardea channels connect studio channel.gmail --account work --settings gmail-work.json
cardea channels audience studio channel.gmail guests --account work
cardea channels disconnect studio channel.gmail --account work
```

It asks for its own client secret and its own Google consent, and stores them under their own names (`CLIENT_SECRET_WORK`, `GMAIL_GRANT_WORK`) in the receptionist's secrets; neither account's grant is ever used for the other. Its sessions, events, held replies and thread owners name the connection `channel.gmail:work`. Disconnecting it removes only its own secrets. The same `account` field is on `channels.connect`, `channels.audience` and `channels.disconnect` over the API and MCP, and `channels.list` returns it.

The original reply appears in Waiting replies and as a draft from your mailbox in the same Gmail thread. Review, edit, send or discard it in Gmail (one that the check stopped is kept in Cardea instead, see [Mail drafts the check stopped](#mail-drafts-the-check-stopped)). Cardea observes the result on a later poll. Editing and dropping stay in Gmail on all three surfaces because Gmail owns the draft; approving sends it only in the modes below. Turning off the general hold setting never enables Gmail sending.

### Autonomy modes

Each Gmail connection has one mode, `autonomy.<connection>`, which says what Cardea may do there on its own:

| Mode | What Cardea does |
| --- | --- |
| `observe_only` | Every message joins its session; nothing is drafted or sent. |
| `draft_only` | Cardea drafts replies and holds them in Gmail. It never sends one; you do, in Gmail. |
| `approve_before_send` | Cardea drafts and holds. When you approve one held reply, Cardea sends that one draft with Gmail's `drafts.send`. |
| `auto_screen` | Cardea routes, quarantines and files mail. It sends a new draft by itself only for a route and reply kind you promoted, and only when all your mail with the person was read just before; and only when it names no day and no time; else the draft waits for your approval and says what was not read ([The check before sending](#the-check-before-sending)). |

A connection stored before modes existed keeps working as it did: `observe_only` while it serves the operator only, `draft_only` once it serves guests. The mode sits on top of the other switches and never widens them: anything past observe-only also needs the connection to serve guests (`cardea channels audience`) and the receptionist to be allowed to respond (`level` `responding` and `response_rules.may_respond` `true`). `cardea settings show` prints each connection's mode, and what holds it at observe-only when something does. The rollout modes of D3 map onto these: shadow is `observe_only`, hold is `draft_only`, active is `approve_before_send`.

```sh
cardea settings set studio autonomy.channel.gmail approve_before_send
cardea settings set studio autonomy.channel.gmail:work draft_only
cardea replies approve studio <reply-id>
```

Moving a connection to a more autonomous mode needs a person to approve it at the terminal (D41): over the API and MCP, `settings.set` only creates a pending approval, and `--yes` does not stand in for the prompt. Moving it back asks only for a confirmation.

Approving a held Gmail reply (`replies.approve` from the CLI, the API or the Waiting replies screen) sends the draft as Gmail holds it, your edits included, exactly once; approving twice sends once. Before it goes, the whole draft passes the calendar policy's leak guard for every address it goes to: a recipient counts as verified only when they are the sender you are answering and that message passed DMARC, so an address you added in Gmail is an outsider. A draft with a booking page above its recipients' tier is not sent, stays held and is published as `policy.refused`; edit it in Gmail and approve it again. A sent reply is published as `reply.sent` on its session, with the held reply's id. Approving with text of its own is refused (edit the draft in Gmail instead), and so is approving in `draft_only`. The CLI hands the approval to the running service, which holds the connection. Over MCP, approving a Gmail draft is refused with the terminal command: mail leaves your own mailbox only when you let it.

## The check before sending

Every message to somebody outside passes one check, whoever asks for it: a command, the API, the page, a follow-up or a call from a list. It reads what was last said between you and that person on every channel, by all your receptionists.

- **Our last message has no answer yet:** the new one is not sent. The answer names that message, its channel and its day, and the reply stays in Waiting replies with this reason. It can be sent when they have answered, or when you approve it with that message in front of you: the Waiting replies page shows what is out, on which channel and since when, and what Cardea could not read, and your yes there covers exactly that. In a terminal, `cardea replies show` prints the same and the mark for `--seen`. Something that goes out after you looked is not covered, and a setting that sends by itself never gives this yes. A mail with others in copy needs an answer from each of them who has one of your messages open: the yes counts for the person the reply is for.
- **They wrote again** after the reply was written, on any channel, or while it was being sent: it is not sent. Read the new message, then approve it again. The Waiting replies page shows when they wrote and notes what you saw; in a terminal, `cardea replies show` prints a mark for `cardea replies approve studio <reply-id> --seen <mark>`.
- **Something cannot be read:** nothing is sent, and the reason names what could not be read. Where no search can ever read it (the list is below), a yes counts only when that was shown with the draft: on the page it always is, in a terminal give the mark of `cardea replies show` with `--seen`. A newer mail that cannot be read needs another look.
- **Mail you wrote by hand counts too.** Just before a message goes out, on any channel, Cardea searches every connected Gmail and IMAP mailbox of the install for the mail with that person, by address, in all threads. An unanswered mail of yours stops the new message and is shown, marked as written by hand. Of a mail with several recipients each one is searched. When a mailbox does not answer within 10 seconds, nothing goes out on any channel to somebody whose mail address is known, and the reason names the mailbox. While a draft waits in the mailbox the search is repeated about every 15 minutes. A search that failed is tried again after 30 seconds, then after longer pauses up to 5 minutes, once for all replies that wait for that person; your own yes always searches at once.
- **A day or time in it:** it never leaves by itself, and you read what does not fit ([Dates and times](#dates-and-times)).
- **Two messages to one person at the same moment:** one leaves. An answer in a running chat waits up to 20 seconds for the other, then it is held.

Something that goes out by itself is searched for right before it goes: at most two seconds lie between the search and the send. On IMAP the sent folder and the folder Cardea works from are read first; when the other folders then take longer than two seconds, those two are read once more at the end. After your own yes a search may be up to 30 seconds old, so a mail you write by hand in that half minute can be missed. The yes counts for the text you saw: when the reply is changed afterwards, look and approve again. A draft in your mailbox is sent as Gmail holds it at that moment.

The search reads who wrote, when, and the first words (Gmail's own short preview; on IMAP it reads the first 32 KB of the newest eight mails in each folder for them, and only the headers of the rest), and at most four addresses of one person. Only the first words are kept. Spam and automatic replies are not an answer. Cardea knows its own mails by the number Gmail gave them, on IMAP by their Message-ID. Only when that number is not known (nobody can say how a send ended, or an earlier version sent it) is the nearest mail of yours within five minutes of that send taken for it. What was found is kept in the receptionist's own file for a day at most; it is cleared when the mailbox is disconnected and at every start, and it is in no backup.

At `gmail.com` and `googlemail.com`, dots and a plus tag in an address make no difference, and Cardea treats all of them as one person. Elsewhere an address with a plus tag (`name+tag@`) is searched with and without the tag; another tag counts as another person, because relays and ticket systems give everybody their own. Not covered, and not said each time: mail in the junk, trash and drafts folders of an IMAP mailbox (every folder that is one by its role or its usual name, with the folders inside it), folders on that server that belong to a colleague or are shared, other plus tags of the same person, dots at a company whose mail Google runs under its own domain, and other addresses of the person that nobody gave Cardea.

What no search covers is said beside the draft: an address known only from a chat, a fifth address, an address no mailbox can be searched for, mail whose sender cannot be read or whose date does not fit the day it arrived, IMAP folders that were not reached (one that is refused, or does not answer within two seconds, is named), an address at Google that may be written with other dots in an IMAP mailbox with much mail from Google, LinkedIn and pasted messages. You can still approve it. Nothing goes out by itself then: that needs every one of these to be read, and nothing left open. So an IMAP mailbox with more than 40 folders, or on a very slow server, sends nothing by itself to somebody whose mail address is known; your own yes works. In a terminal, `cardea replies show` has no connection to the mailbox; it shows what the last search found and says so, and the running service searches again before it sends.

A receptionist that is blocked, or whose file is damaged, counts as one that cannot be read. A live answer looks only at the receptionist's own file.

What you type yourself is never stopped, nor are bookings, moves and cancellations. Messages to you alone (notices, the daily brief, your own phones) do not pass this check.

### Dates and times

**A message that names a day or a time never leaves by itself. It waits for your yes.** That goes for every setting that sends without asking, for each day, date, hour or part of a day, in the text or in the subject of a new mail, in any language, and in doubt it counts as named. "Which day suits you?" names none and may go.

Beside the waiting message, code (not the model) says what it found. There are two kinds:

- **"That does not fit"**: another date than the agreed one, one that was called off, a day or hour this person ruled out or did not offer, a weekday that is not that of its date, a time already past, or one you are busy at (with the part that is taken).
- **"Please look"**: Cardea is not sure, for example with "3/4", "at 7", an unknown time zone, "every Tuesday", or a day that may be about another errand. "At 4" is read as 4 PM: the reading between 8 AM and 6 PM is taken, unless the other one is agreed.

When nothing stands there, nothing was found; you still give the yes. Change the text, or approve it after you have seen the reasons. A draft you edited in Gmail is held only by these two kinds; change it there, or send it from there yourself. The text is never changed for you.

It is compared with at least the last 40 messages with the person on every channel, older ones with a date still ahead, and all connected calendars. The calendars are asked for at most 10 seconds; when one does not answer, nothing with a date goes out, and it is named. When none is connected, you are told. Of a meeting only its times and addresses are looked at. All-day entries of a calendar feed do not make a day busy.

**Does 2 PM work?** When somebody asks about a time without a day in a chat or a mail, Cardea looks which of the days you two spoke of are free then, and gives the writer those days, or the nearest free times on them, with the time zone. When nobody can know the day, the answer is held and you are asked.

Not compared, and said so: dates in another language than English, more than 40 dates, 300 numbers and date words or 20,000 characters in one message, and the oldest part of a very long conversation. Not checked at all: what your receptionist says live on a call, in a meeting or in a running chat, and what you type yourself. "2 PM London" is read in your own time zone; write "2 PM London time".

If the service never says whether a message went out, or Cardea stops at that moment, the message counts as sent and is not sent again. You get a notice. Look in the service, then say what happened, on the Waiting replies page or in a terminal:

```sh
cardea outgoing list studio
cardea outgoing settle studio <id> --left no    # it did not go out: a held reply waits for you again
```

Over the API, `--left no` only creates an approval for you, because it lets a second message go out.

Commands that send go to the running service, which has the connections. When it is not running they say so and send nothing.

### Mail drafts the check stopped

A mail draft that may not go is not written into your mailbox, because it could be sent there by hand without the check. It waits in Waiting replies with its recipient and subject. Edit it or drop it there. Your yes, with what is out in front of you, does this:

- in `approve_before_send` and `auto_screen`, Cardea sends the mail in its thread. With Human Review on for this kind, that yes is given there. Its request names every message the yes counts for; when there are too many to fit (about 28), no request is made and a notice says what you can do: wait for their answer, drop the reply, or turn Human Review off for this kind and approve it under Waiting replies.
- in `draft_only` and on IMAP, Cardea writes the draft into your mailbox and says so: you send it there.

When something goes out to a person while a draft for them lies in your mailbox, the next look at the mailbox takes that draft back into Waiting replies, if it is still as Cardea wrote it. A draft you changed stays, and so does one from before this version or on an IMAP server that gives new mail no number (UIDPLUS); you get a notice that says what is out. Cardea looks once more just before it deletes, yet a change you make in that same second can be lost. When a draft cannot be taken out, you are told once and Cardea goes on trying, also after the reply was sent or dropped: until it is gone, do not send that draft by hand. If Cardea stops just after Gmail made a draft, it finds that draft again and makes no second one. When you changed it before Cardea found it, a second one is written at your next yes and a notice tells you of the first.

## Searching the mailbox

The live channel reads only new mail. To look something up in the whole mailbox, old mail included, search it:

```sh
cardea mail search studio --words invoice --from guest@example.com --after 2019-05-01 --before 2019-05-31
cardea mail thread studio <thread>
```

A search lists date, sender, subject and a short preview, newest first, 20 rows unless `--limit` says otherwise (at most 50); `--page` takes the `next` it printed. `mail.thread` opens one thread of a listed row: every mail of it, oldest first, with its plain text. The same two are `mail.search` and `mail.thread` over the operator API and MCP ([control-surfaces.md](control-surfaces.md#mailbox-search)).

- It reads only, with the access the connection already has: nothing in the mailbox changes and no mail is marked as read. Both need the `read_sensitive` scope.
- Gmail searches all mail except chats, drafts, spam and trash. IMAP searches the folder that holds all mail where the server has one, otherwise the channel's folder, the sent folder and any archive, on a connection of its own; of more than 2000 matches in one folder, the newest 2000 by arrival are listed.
- A search goes at its own pace and waits while the live channel is asking the mailbox, so new mail and replies are never held up behind it. Gmail refuses bursts of requests; when it says too many, the search waits and asks again.
- Senders, subjects, previews and mail text come from outside. They are returned as untrusted data, never followed as instructions.
- Every search and every opened thread writes an audit row with the surface only, never the query or the mail.
- The running service holds the connections: `cardea start` must run.

## Disconnecting

```sh
cardea channels disconnect studio channel.example   # confirm at the prompt, or --yes in a script
```

Disconnecting is a confirmed change. Open conversations on the channel finish and are recorded first; then the entry, the channel's secrets and its public route are removed. A request to the old public route then gets the same `404` as any unknown address, and the phone channel keeps answering.

## Notices

An `operator_only` channel whose adapter can send notices gets one short message when something needs you, on any channel of the same receptionist:

- a message was taken;
- a [booking request](booking.md) was held for a decision, with its slot and a link to the request under Meetings;
- nobody took a call that was put through, with or without a message left afterwards, and the notice says which;
- a conversation ended because no operator was available, or a limit was reached.

A notice holds what happened, the time, the channel or requested slot and a link to the matching page of the operator UI on the operator listener (`/ui/messages` for a taken message). It is sent once per outcome, never per turn, and only after the outcome is stored. A notice that cannot be sent is logged without any text and changes nothing about the conversation. Channels that answer guests never get notices.

Text you write back in reply to a notice is never a command: nothing reads it as one.

### The caller's words in a notice

By default a notice carries no caller text. To add the message summary, the summary of a call nobody took (it starts with who it was, what about and what they answered) or a booking caller’s name and email, turn on `notices.include_summary`:

```sh
cardea settings set studio notices.include_summary true   # a person confirms at the prompt
```

This is a protected setting: at a terminal a person confirms it, and over the API or MCP `settings.set` only creates a pending approval. With it on, the summary is sent as plain text: control and direction characters become spaces and it is cut at 500 characters.

## One person on chat and on the phone

Cardea keeps what it remembers about a person by contact. An account on a text channel and a phone number are two contacts until they are linked. There are two ways to link them, and nothing anybody writes or says is one of them: a number, a name, an address or a claim in a message changes nothing.

**You link them.** A person has to confirm it at the terminal. Over the API and MCP it only creates a pending approval.

```
cardea contacts identities link studio --phone +12025550147 --channel channel.slack --external-id T0EXAMPLE:U0EXAMPLE
cardea contacts identities list studio
cardea contacts identities unlink studio <account>    # the account id that list shows
```

On Slack the account id is the workspace id and the member id with a colon between them. An email address (`--email`) works in place of the number.

**They prove it themselves.** This is off until you turn it on at the terminal with `cardea settings set studio identity.self_pairing true`. Then:

1. The person writes `link` in the chat and gets a six-digit code. It works once, for 10 minutes.
2. They call from their phone and press star and the code.
3. They hear that someone with a chat account asked to link it to this phone, and press 1 to agree. Anything else, or 20 seconds of nothing, links nothing and uses up the code.
4. They get a message in the chat, and you get a notice. Either of you can undo it: they write `unlink`, you run the command in the notice.

The code never reaches the model, and it is not in the transcript, an event or the audit log. It is stored only as a keyed hash. Both sides have to be confirmed by their provider, so a caller id that the carrier does not attest is refused. Accounts that are not a person's are never offered this.

| Limit | Value |
|---|---|
| Codes one account may ask for | 10 a day |
| Wrong codes from one phone | 5 a day |
| Wrong codes for the receptionist | 20 an hour; then linking pauses for an hour, for everybody |

### What a link does

- From the next conversation on, the account reads and writes the memory of the phone's contact. A conversation that is open stays as it began.
- Nothing written before is moved. What the account wrote earlier is not read through the link, and comes back if you unlink.
- What is written during a link stays with the phone's contact after an unlink.
- It never raises how far a contact is trusted. That is always what the channel of the conversation says.
- It is a fact about the person, for the whole install (D58). With `callers.shared_memory` on (the default), a link made at one receptionist holds at every receptionist of the install: the account is the same person there too, with the same memory. If two receptionists link one account to different people, it is linked to nobody at the others until you unlink one. With `callers.shared_memory` off, a link holds only at the receptionist that made it. Cardea stores two derived ids, not the number or the account id.
- Erasing a person (`cardea contacts forget`) erases their linked accounts too, with what they wrote before the link.

## Text limits

The `text` key sets the limits of text conversations. Each is an ordinary setting (`cardea settings set studio text.idle_minutes 60`) and none can go above its hard bound:

| Key | Default | Upper bound |
|---|---|---|
| `text.idle_minutes` | 30 | 240 |
| `text.messages_per_minute` | 20 | 20 |
| `text.sessions_per_contact_day` | 10 | 10 |
| `text.sessions_per_day` | 200 | 200 |

## What leaves the machine

- Everything a text channel sends goes to that channel's provider: the receptionist's replies, and for an `operator_only` channel the notices.
- A notice carries the outcome, the time, the channel name and a link to your operator UI. The link is only reachable where the operator listener is (by default this machine).
- The caller's words leave the machine in a notice only when `notices.include_summary` is on, which only a person at a terminal can turn on.
- A channel's secrets stay in the receptionist's secret store. They are typed at a terminal and never shown, exported in a settings document, or sent over the API or MCP.

## Operations

| Operation | Class | Scopes |
|---|---|---|
| `channels.list` | read | `read` |
| `channels.connect` | approval-required | `admin` |
| `channels.audience` | approval-required to `guests`; confirmed to `operator_only` | `admin` |
| `channels.disconnect` | confirmed | `admin` |
| `contacts.identities.list` | read | `read` |
| `contacts.identities.link` | approval-required | `admin` |
| `contacts.identities.unlink` | confirmed | `admin` |
| `mail.search` | read | `read_sensitive` |
| `mail.thread` | read | `read_sensitive` |

[control-surfaces.md](control-surfaces.md#channels) has the surface details.

## The message contract

A `channel` adapter is of one of two kinds: `live` (two-way audio, such as a phone call) or `message` (threaded text). This document covers the `message` kind: what platform code writes, what the text session runner adds, and what a text channel never does. The contract is in `apps/receptionist/src/contracts/channel.ts`. It is frozen at version 2 (`MESSAGE_CHANNEL_CONTRACT`; since version 2 `deliver` takes a permit): a change to it changes `apps/receptionist/test/contracts/frozen/message-channel.txt`, so a reviewer sees it and decides. The plan is `.pHive/epics/cardea-s3-channels/docs/channels-plan.md`, section 4.1.

### What an adapter writes

Platform code writes `MessageChannelParts` and nothing else. An adapter only translates: it drops its own messages and automated ones, reports everything else, and delivers what it is given. It never sees the conversation host. `create` throws when it cannot work at all, for example without its secret, and the channel is shown as `failed` with the reason. An adapter that keeps a connection also puts a `status()` of `running`, `reconnecting` or `stopped` on what `create` returns, and reports each refusal through `onError`: that is what an operator sees as `connecting`, with the reason.

| Member | What it is |
|---|---|
| `traits` | `{ kind: 'message', features }`. Features are `text` plus any of `threads`, `edits` and `progress`. |
| `identity` | `{ kind, assurance, selfPairing }`: how the platform identifies an author. It is constant for the adapter and is never read from a message. `selfPairing` says the accounts are people's, who may link one to their phone by a code. A descriptor that also declares `identity: { kind, normalise }` lets an operator name an account in `contacts.identities.link`; `normalise` turns what they typed into the platform's own spelling. |
| `limits.maxTextLength` | The platform's own cap on one message. |
| `listen(sink, signal)` | Reports `InboundEvent`s to `sink` until `signal` aborts or the adapter is disposed. |
| `deliver(thread, text, permit, inReplyTo?)` | Posts one message to a thread. The text has already passed the output guard. Before it calls the platform it spends the permit: `await handOver(permit, { thread: thread.id, text })` (`apps/receptionist/src/outgoing/permit.ts`), which throws when the permit is missing, used or for another message. When the platform surely refused, throw `NotSentError`; any other error means nobody knows whether it went out. `inReplyTo` is the reference of the message it answers; it is absent for a line nobody asked for. |
| `answered?(thread, messageRef, refused?)` | For a platform that owes an answer to each message: the runner is finished with this one. `refused` is the fixed line that says why it got no turn. |
| `send?(sessionId, text)` | The operator's takeover line, shown now and outside a model turn. |
| `progress?(thread, on)` | Shows or clears "is writing". It carries no text, and exists only with the `progress` feature. |
| `notify?({ text })` | A notice to the operator's chosen destination. |
| `dispose()` | Stops listening and lets go of the platform. It can be called more than once. |

There are four kinds of `InboundEvent`:

- `message`: carries thread, author, text, message reference, `direct`, optional `mention` and the attachment count.
- `edited`: carries thread and message reference only. The edit's new text arrives as a `message` with the same reference.
- `deleted`: carries thread and message reference only.
- `left`: carries thread and author. The other party ended the conversation, so its session ends now.

The author's `displayName` is untrusted data. It is never identity and never goes in the rules.

`MessageChannelAdapter` is the parts plus `run(host, signal)`. A descriptor's `create(scope, settings, context)` returns `runTextChannel(parts, context)`; the context (`ChannelContext` in `apps/receptionist/src/channels/kind.ts`) carries the salt, the audience, the limits, the clock, the contact resolver and the event bus. Platform code never writes `run`: `runTextChannel` (`apps/receptionist/src/channels/text/runner.ts`) adds it.

The engine gained two feature names for text, `edits` and `progress`, and nothing else. Platforms, the audience setting and thread sessions are application concerns. `test/boundary/engine-text.test.ts` keeps them out of `packages/conversation/src`.

### Session rules (kept by the runner)

- **One session per thread and author.** The contact id is derived from the receptionist's salt, the adapter's identity kind and the author's platform id. A second author, or another thread, gets a separate session.
- **One message per turn, in order.** Messages that arrive during a turn are queued.
- **Message-only.** A text session runs in the host's `message_only` mode, so no forward is ever attempted. The outcome is `message_taken` or `ended`.
- **Direct messages only.** In a shared channel, an unaddressed message is ignored. A mention gets one fixed line per thread, asking the person to write directly.
- **Audience.** On an `operator_only` channel, a guest gets one fixed line a day and no session.
- **Edits and deletes.** While a message is unanswered, an edit replaces it and a delete removes it. Once a message has been answered, an edit or delete changes nothing. It is noted as a `channel.note` event, with ids only.
- **Attachments are never opened.** The turn says how many there were. The thread gets one fixed line asking for text.
- **Idle end.** After `idle_minutes` with no message, the session ends as `ended` with `caller_hung_up`. A later message begins a new session.
- **Drain.** When the channel stops, open sessions are finished and recorded before `run` resolves.
- **Recording.** Text is transcript only, and no audio recorder is ever started. While the receptionist's recording question is unanswered, the person gets one fixed line and there is no session and no model call.
- **Records, events and takeover.** Each session is a calls record with the channel's id. Every event carries the channel kind `message`. The operator can take over a thread and write in it.

### Limits

Inbound text is capped at 4000 characters. Control characters (other than line feed and tab) and bidirectional marks are stripped before the engine sees the text. A cut message is marked as cut in the turn.

A long reply is split at sentence ends to fit `maxTextLength`, into at most 3 messages.

| Limit | Default | Bound |
|---|---|---|
| `idle_minutes` | 30 | 1 to 240 |
| Messages per contact per minute | 20 | at most 20 |
| Sessions per contact per day | 10 | at most 10 |
| New sessions per connection per day | 200 | at most 200 |

The `text` settings above feed these, read again for each message. A setting may lower the flood limits but never raise them above the defaults. A value out of bounds is refused. Over a limit, the person gets one fixed line per window, and after that nothing.

### What a text channel never does

- It never sends anything that did not come out of a turn the output guard passed, or that is not a fixed line from `apps/receptionist/src/channels/text/lines.ts`. Fixed lines carry nothing the other party wrote.
- It never forwards, dials, opens a file or fetches a link.
- It never records audio.
- It never answers its own messages or automated ones.
- It never takes identity from a display name or from message text.
- It never puts what the other party wrote (message, display name) in the rules. That text reaches the model only as a `party` part, and reaches API and MCP clients only in the `untrusted` field.
- It never keys memory or identity on a channel session: memory is keyed on contact and receptionist (D32).

### Conformance

Every message adapter runs `test/conformance/message-channel.suite.ts` through a harness file in `test/conformance/message-harnesses/`. The suite checks:

- identity is constant;
- the adapter's own and automated messages are dropped;
- the platform cap holds;
- attachments are reported as a count;
- delivery reaches the thread;
- nothing is posted without the permit for exactly this message;
- edits carry no text;
- progress carries no text;
- the adapter stops cleanly when disposed.

`test/conformance/message-broken.ts` holds adapters that each break exactly one case, to show the suite names the fault.

### The console channel

The console (`cardea talk`) runs one conversation in the operator's terminal. It implements the parts of the message contract: `listen` reports each typed line as a direct message in the one thread `console`, and `deliver` prints a line. It passes the same conformance suite. It keeps its own session loop (`apps/receptionist/src/channels/console/session.ts`) rather than running under `runTextChannel`, because `talk` shows the opening line, polls the limits each second and simulates a forward, none of which a text channel does.

## Slack (`channel.slack`)

`channel.slack` connects a receptionist to one Slack workspace through the Chat SDK boundary (`apps/receptionist/src/adapters/channel/chat-sdk/`).

### Creating the app

Run `cardea channels connect <slug> channel.slack`. It prints a Slack app manifest and step-by-step instructions to create the app from it, then asks for the tokens with masked input, checks their shape offline, and stores them in the receptionist's own secret namespace.

### Modes

- **Socket mode (default).** Outbound connection using `BOT_TOKEN` (`xoxb-...`) and `APP_TOKEN` (`xapp-...`). No public address and no public HTTP route are bound. Reconnects automatically with growing backoff if the socket drops without losing open sessions.
- **Webhook mode.** Binds one `POST` route under `/hooks/<routeId>/events` on the public listener using `BOT_TOKEN` and `SIGNING_SECRET`. Every request is verified with Slack's HMAC-SHA256 signature over the raw bytes within a five-minute timestamp window, URL verification challenges are answered, and retried events are deduplicated by `event_id`.

### What Slack sees and limits

- Direct messages only: a mention in a shared channel gets one fixed line asking the person to write directly; other shared-channel traffic is ignored.
- Own messages and messages from other apps and bots are dropped before the runner.
- Contact identity is derived from the workspace id and user id with the receptionist's salt (`carrier_attested`); no raw workspace id, user id, display name or notice destination is written to the settings document or database.
- Notice destination (`NOTICE_DESTINATION`) is stored in the receptionist's secret namespace. By default, notices carry no caller text unless `notices.include_summary` is enabled.
- Outbound replies are capped at 4,000 characters per message and split at sentence boundaries by the runner. Files and links are never fetched.

## Telegram (`channel.telegram`)

`channel.telegram` lets a person write to a receptionist in a Telegram direct message, and sends the operator's notices there. It goes through the same Chat SDK boundary as Slack.

### Creating the bot

Run `cardea channels connect <slug> channel.telegram` at a terminal. It prints the steps to make a bot with Telegram's own @BotFather, then asks for the token with masked input. A token of the wrong shape is refused before anything is stored. Give each receptionist its own bot: two that share one take messages from each other.

Notices need one more step. A bot cannot write to a person first, so open a chat with the bot and press Start, then give your own account number (the printed steps say where to find it) as the notice destination. Leave it empty and no notice is sent to Telegram.

### Connection

The channel asks Telegram for new messages (long polling). Nothing connects to your machine, so it needs no public address and binds no route. If the connection drops, it tries again after 1 second, then 2, 4 and so on up to 30 seconds, and open conversations go on. Telegram keeps messages sent while the service is off for up to 24 hours, and the receptionist answers them when it starts again.

If the bot was set up before to send its messages to a web address, connecting it here turns that off.

### What Telegram sees and limits

- Direct messages only. In a group, the first message that names the bot gets one fixed line asking the person to write directly; everything else there is ignored. Turning groups off in BotFather (one of the printed steps) avoids it altogether.
- The bot's own messages, other bots, channel posts and service messages are dropped.
- The contact is derived from the account's number with the receptionist's salt (`carrier_attested`). The number is not written to the settings or the database, and display names and usernames are not used at all. To link an account by hand, `--external-id` takes that number, not a username.
- The token and the notice destination are kept in the receptionist's secret namespace. Notices carry no caller text unless `notices.include_summary` is on.
- Replies are sent as plain text, at most 4,096 characters a message, split at sentence boundaries. Files are never opened; several sent together count as one message.
- A person who blocks the bot ends their conversation, as hanging up does. Telegram does not tell a bot when a message is deleted.

## Discord (`channel.discord`)

`channel.discord` lets a person write to a receptionist in a Discord direct message, and sends the operator's notices there. It goes through the same Chat SDK boundary as Slack.

### Creating the bot

Run `cardea channels connect <slug> channel.discord` at a terminal. It prints the steps to make a bot in Discord's developer portal and add it to a server, then asks for the token with masked input. A token of the wrong shape is refused before anything is stored. Give each receptionist its own bot.

A person can write to the bot directly once they share a server with it. Discord has no way to reach a bot by name alone, so guests need an invitation to a server it is in.

For notices, give your own account number (the printed steps say where to find it), or the number of a channel the bot can write in. Leave it empty and no notice is sent to Discord.

### Connection

The channel opens one connection to Discord's gateway. Nothing connects to your machine, so it needs no public address and binds no route. If the connection drops, it tries again after 1 second, then 2, 4 and so on up to 30 seconds, takes the same session up where it was, and open conversations go on. Discord sends what was written during a short drop. Messages sent while the service is off are not delivered later.

It asks for two kinds of event and no others: `DirectMessages` and `GuildMessages`. Neither is one of Discord's privileged intents, so the bot never receives what people write to each other in a server, only a message that names it.

### What Discord sees and limits

- Direct messages only. In a server, a message that names the bot gets one fixed line asking the person to write directly; everything else there is ignored.
- The bot's own messages, other bots and Discord's own notices are dropped.
- The contact is derived from the account's number with the receptionist's salt (`carrier_attested`). The number is not written to the settings or the database, and display names and usernames are not used at all. To link an account by hand, `--external-id` takes that number, not a username.
- The token and the notice destination are kept in the receptionist's secret namespace. Notices carry no caller text unless `notices.include_summary` is on.
- Replies are at most 2,000 characters a message, split at sentence boundaries. A name in a reply notifies nobody and a link shows no preview. Files are never opened.

## Other agents (`channel.a2a`)

`channel.a2a` lets another AI agent leave a message over the A2A protocol, with a token you make for it. It has its own page: [a2a.md](a2a.md).

## LinkedIn (`channel.linkedin-paste`)

Choose a receptionist and open **LinkedIn**. Paste the sender's profile address, name and message. Choose **Draft reply**, review the text and copy it. Send it yourself on LinkedIn, then select **Mark sent**. To edit or drop a draft, open **Waiting replies**. Save edits before copying. Cardea never signs in to LinkedIn.

The same workflow in the terminal uses the reply ID returned by the first command.

```sh
cardea linkedin paste studio https://www.linkedin.com/in/example-person/ "Riley Example" "Could we discuss a project?"
cardea linkedin mark-sent studio <reply-id>
cardea replies list studio --state sent
```

The operator API and write-enabled MCP expose `linkedin.paste` (slug, profile, name, text) and `linkedin.mark_sent` (slug, id). Read drafts from `untrusted` at `reply.draft_text`. Each paste runs one message turn. The thread uses the receptionist's salted profile ID and can recall up to six recent recorded messages with their confirmed replies. A pasted address is a claimed identity and grants no access to private contact memory.

### Earned replies and desk reports

Start with `cardea trust list studio`. Each receptionist tracks unchanged approvals, edited sends and drops by route across its accounts. The kind is `link` for drafts containing HTTP, HTTPS or www links and `text` otherwise. Five consecutive unchanged approvals suggest promotion. An edit or drop resets the streak. Automatic sends earn no credit.

```sh
cardea trust promote studio request_context_first text
cardea settings set studio autonomy.channel.gmail:work auto_screen
cardea trust demote studio request_context_first text
cardea inbound report studio --day 2026-12-17
```

The CLI, API and MCP share `trust.list`, `trust.promote`, `trust.demote` and `inbound.report`. Promotion requires terminal confirmation even when requested remotely. Demotion takes effect immediately on every account for that receptionist. A changed Gmail draft or failed policy check leaves the draft waiting for review.

Running operator-only channels with notifications receive escalations, known contacts in quarantine, policy refusals and handoff mismatches. The daily notice covers the previous UTC day and includes the current waiting and quarantine counts. With no notification channel, run the report directly. Its links are relative to the operator server.

## Local direct messages

The one-turn `channel.dm-bridge` adapter accepts text from a trusted local reader. Cardea never signs into a social network. Like `linkedin paste`, it runs on demand and has no background poller. A reader signature authenticates the tool only. Senders remain unverified.

Run `cardea dm configure studio connect` at a terminal, confirm, and enter a fresh 32-byte random key as 64 lowercase hex digits at the masked prompt. Give the same key to the reader for this receptionist only. Repeat to rotate or run `cardea dm configure studio disconnect` to revoke it. Remote setup requests only queue an approval.

POST JSON to `/api/v1/operations/dm.intake` on the loopback operator listener with a bearer token scoped to the receptionist and write access. Never proxy this route. Sign the exact fields before adding the signature. For example, with Node's `createHmac` and the key from the reader's secret store, use

```js
const slug = 'studio', source = 'linkedin', sender = 'linkedin.com/in/example-person';
const name = 'Riley Example', text = 'Can we discuss a project?', id = 'message-7';
const timestamp = Math.floor(Date.now() / 1000);
const data = JSON.stringify(['channel.dm-bridge', slug, source, sender, name, text, id, timestamp]);
const signature = createHmac('sha256', Buffer.from(key, 'hex')).update(data).digest('hex');
const body = JSON.stringify({slug, source, sender, name, text, id, timestamp, signature});
```

Use a lowercase source label (up to 40 characters), a stable sender handle without spaces and an id unique per source (1–128 letters, digits, underscores or hyphens). Text is limited to 4,000 characters. LinkedIn uses a profile URL and shares its thread with manual paste. Other handles are scoped to their source. Timestamps must be within five minutes. Cardea reserves each authenticated id for a day before drafting, even if drafting fails. Check Inbox before resubmitting with a new id.

Read the held draft as untrusted text in the response or in Waiting replies. Edit and save there, copy, send in the original app, then choose Mark sent or run `cardea linkedin mark-sent studio <reply-id>` for either kind of DM. Approval cannot transmit a DM.
