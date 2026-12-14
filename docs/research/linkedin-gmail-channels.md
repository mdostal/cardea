# LinkedIn and Gmail as channels: what they allow, and how to connect each

Status: study for decision D54, 2026-12-14. The recommendations wait for the operator. Numbers in brackets point to the sources at the end; every page was read on 2026-12-14.

## The answer

1. **Gmail is straightforward. Build it first.** Cardea uses the operator's own Google client, as `calendar.google` does, asks Gmail for new mail from the operator's machine, and writes drafts. It costs nothing and breaks no rule.
2. **LinkedIn has no permitted way for an assistant to read and answer one member's messages.** Every service that offers it automates the account, which LinkedIn forbids. The price is a risk to the operator's account, not only money.
3. **If the operator already runs outreach through such a service, connect Cardea to that service.** The account is already in it, and the service can say who is in a campaign. Where nobody runs one, Cardea does not connect to LinkedIn: the operator pastes a message and sends the answer.
4. **Cardea can check whether another tool is in a conversation** by asking that tool. If it cannot find out, it stays out.
5. **One thing is missing in Cardea: a reply that waits for approval.** Its text channels answer at once. Both channels need drafts first.

## Gmail

### Ways in

| Way | What it can do | Cost | Risk to the account |
|---|---|---|---|
| **Gmail API with the operator's own client** | Read, label, draft, send [1] | None | None known. The permission can be withdrawn in the Google account at any time |
| IMAP and SMTP with OAuth | Read and send; the same client is needed [6] | None | None known |
| IMAP and SMTP with an app password | Read and send. Needs 2-Step Verification, and is not offered for work or school accounts. Google does not recommend it [7] | None | A password that opens the whole mailbox is stored |

### What the operator's own client is limited to

- **Personal mode fits one operator.** Only the account that created the app can use it. It needs no verification, shows no warning screen, and its permission does not end after seven days [2]. The choice cannot be changed later [3]. In a Workspace organisation an administrator may still have to allow Gmail [2].
- **"Testing" does not work for a receptionist.** The permission ends after seven days [2].
- **The smallest useful permission is still a wide one.** Reading needs `gmail.readonly`, drafting `gmail.compose`, and both are in Google's strictest class. `gmail.compose` can also send [1]. So "drafts only" is something Cardea's code has to guarantee, because Google does not.
- **Model use is allowed for the person's own benefit.** The data may not train a general model, and it may be passed on only to provide a feature the user agreed to [5]. The wizard therefore has to say which model provider will read the mail.

### New mail without a public address

Google recommends asking again at intervals for programs on a person's own device, and not its push service [4]. `history.list` returns what is new since the last time. Google usually keeps that history for at least a week; after a longer break it answers 404 and Cardea has to look through the mailbox again [8].

Asking costs 2 units and reading one full message 60, of 6,000 a minute [9]. Asking every 30 seconds uses 4 of them.

### Recommendation for Gmail

**Build `channel.gmail` on the Gmail API with the operator's own client in Personal mode, asking every 30 seconds, with every reply as a draft in the operator's mailbox.** Sending by itself is a later setting that a person turns on in the terminal (D41). IMAP and SMTP are left to contributors who want other mail providers.

## LinkedIn

### What LinkedIn allows

- **The user agreement forbids it.** Members may not "use bots or other unauthorized automated methods to access the Services, add or download contacts, send or redirect messages", nor share their login or copy cookies [10]. LinkedIn may restrict, suspend or close the account [10].
- **AI agents are named.** The help pages list bots, browser extensions and "AI agents" that automate activity, and say that members who use them risk having the account restricted [11].
- **Approval does not change that.** Reading the inbox and sending through an unapproved tool is the forbidden part, so a person approving each message lowers the number of mistakes but does not make the tool permitted. This is our reading of [10] and [11].
- **The official message interface is closed.** It is for approved partners. Each message must follow from something the member does, which "do[es] not include an automated or scheduled event" [12], and the page describes no way to read an inbox [12].
- **The data access for members covers Europe only.** It is offered in the European Economic Area and Switzerland, and it reads without sending [13].

### Ways in

| Way | What it can do | Cost | Risk to the account |
|---|---|---|---|
| Official interfaces | Nothing for one ordinary member [12][13] | Not offered | None |
| **The operator pastes and sends** | Cardea writes the answer; a person copies the message in and the answer out | None | None: nothing automated touches LinkedIn |
| HeyReach | Reads conversations, sends a message, says which campaigns a person is in, reports new replies [14][15] | From 79 USD a month per sender [16] | Against LinkedIn's rules. In March 2026 LinkedIn removed HeyReach's page and restricted four of its managers' profiles; HeyReach says customers were not affected [17] |
| Unipile | Reads and sends, reports new messages [18]. Connects with the password or the login cookie [19] | From 49 EUR a month for up to 10 accounts [20] | Against LinkedIn's rules. Calls its own access reverse engineering [20] and tells customers to stay under its suggested limits [21] |
| Linked API | Runs the account in a browser of its own | 99 USD a month, or 70 paid yearly [22] | Against LinkedIn's rules. Says itself that neither product is official and neither is free of risk [22] |

We found no independent figure for how often accounts are restricted. The numbers in circulation come from sellers of such tools.

LinkedIn can also send an email for a new message. Sources disagree on whether it contains the text, and LinkedIn does not say. It is worth testing once Gmail works: the mail would at least tell Cardea who wrote.

### Recommendation for LinkedIn

**Connect to the service the operator's outreach already runs on, starting with HeyReach, and nothing else.** It adds no second automated login to the account. Its interface offers what D54 asks for: it answers whether a person is in a campaign and returns the state of that campaign [14]. Cardea reads, drafts, and sends only what a person approved.

**For everyone else the default is paste and send.** The wizard never suggests signing up for such a service. It shows the risk in plain words before it asks for a key.

## Staying out of another tool's conversations

Cardea checks before it drafts anything, in this order:

1. **Ask the tool.** HeyReach takes the address of a LinkedIn profile and returns the person's campaigns, with the state of each and of the person in it [14]. Instantly, as an example for email, takes an email address and returns the matching leads with their campaign and status [23]. If the person is in an active campaign, Cardea does nothing.
2. **Look at the conversation itself.** If the last message from the operator's side was not written by Cardea, somebody else is answering: the operator or a tool. Cardea offers a draft only when asked.
3. **Read the list other products may write.** An operation lets another product say "this person is ours until this date" (D27, D55).
4. **If a check fails, stay out** and tell the operator.

When a campaign has ended, or the person writes about something else, the operator can hand the conversation to Cardea. It does not take it by itself.

## Telling a pitch from a chance

Cardea has the right pieces: `fitCriteria` (what is worth the operator's time) and `questions` (what must be answered first). Two are missing: signs of a pitch that the operator can edit, and an ending for a conversation that Cardea keeps.

| | Worth the operator's time | A pitch to keep |
|---|---|---|
| Who is writing | Says who they are, and it can be checked | Vague, or changes when asked |
| Why this operator | Names something only this operator does | Could be sent to anyone |
| Asked one direct question | Answers it | Answers with another offer |
| What they want next | A conversation about a need they have | Money, a login, a file, another app |
| Result | Handed over with a summary of three lines | Kept, within limits, and closed politely |

Rules in code, whatever the model thinks: at most six replies to a kept conversation; no link or attachment is opened; no price, promise or calendar entry; nothing about the operator beyond the public knowledge. Anything unclear goes to the operator.

Keeping a pitch only saves time when the replies leave without the operator. So this is the first thing to switch on once the drafts have proved good: sending by itself, only to a conversation already judged a pitch, and by mail first.

**Handed over.** The operator's criteria: "companies that need a technical lead for a few days a week".

> **Sam Example:** We are eleven people and our developer leaves in March. A customer of yours said you stepped in for them.
> **Cardea:** Thanks for writing. What would have to be running by March?
> **Sam Example:** The billing. Nobody else knows how it works.

It names a need, a date and a reason for writing here. Cardea hands it over.

**Kept.**

> **Alex Example:** I help leaders like you get 30 qualified leads a month. Open to a quick chat?
> **Cardea:** Which of our services did you have in mind?
> **Alex Example:** We work with all industries! Here is my calendar.
> **Cardea:** What did the last company of our size get out of it?

The answer fits anyone and the question stays open. Cardea goes on asking, and closes after the sixth reply.

**Asked, not guessed.**

> **Kim Example:** We met at the fair in May. Are you still looking for a partner in the north?

Only the operator can know that. Cardea asks them.

## Open questions

1. Which tools run the outreach today, on LinkedIn and by email, and may Cardea have a key that can only read?
2. Is the risk to the LinkedIn account acceptable for approved replies through that tool, or should LinkedIn stay at paste and send?
3. Which mailbox comes first, and may the chosen model provider read its mail?

## Stories

| Story | What it adds | Needs |
|---|---|---|
| Replies that wait | A text channel can hold a reply; approve, change or drop it in the operator UI, the CLI, the API and MCP. On by default for mail and LinkedIn | nothing |
| Who else is talking | The check above as a capability with adapters, the list other products write, "stay out" when unsure | nothing |
| Gmail: read and draft | `channel.gmail`, the wizard step, asking for new mail, drafts in the thread | Replies that wait |
| Outreach tools: HeyReach and Instantly | Two adapters for the check, with keys from the wizard | Who else is talking |
| Pitch or chance | Editable signs of a pitch, the kept conversation and its limits, cases for the safety suite | Replies that wait |
| LinkedIn: paste and send | Paste a message, get a draft, mark it as sent | Replies that wait |
| LinkedIn through HeyReach | Read and send approved replies, after the risk has been shown and accepted in the terminal | Both above, question 2 |

Mail is the widest open door for instructions hidden in text. The Gmail story therefore runs the adversarial suite (D38) on mail bodies, quoted text, signatures and subjects.

## Sources

| | Page | Read | Dated by its publisher |
|---|---|---|---|
| 1 | [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) | 2026-12-14 | no date |
| 2 | [Google: who may use an app](https://support.google.com/cloud/answer/15549945) | 2026-12-14 | no date |
| 3 | [Google: when verification is not needed](https://support.google.com/cloud/answer/13464323) | 2026-12-14 | no date |
| 4 | [Gmail API push notifications](https://developers.google.com/workspace/gmail/api/guides/push) | 2026-12-14 | no date |
| 5 | [Google Workspace user data and developer policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) | 2026-12-14 | no date |
| 6 | [Gmail IMAP and SMTP](https://developers.google.com/workspace/gmail/imap/imap-smtp) | 2026-12-14 | no date |
| 7 | [Google app passwords](https://support.google.com/mail/answer/185833) | 2026-12-14 | no date |
| 8 | [Gmail API: synchronising](https://developers.google.com/workspace/gmail/api/guides/sync) | 2026-12-14 | no date |
| 9 | [Gmail API quota](https://developers.google.com/workspace/gmail/api/reference/quota) | 2026-12-14 | no date |
| 10 | [LinkedIn user agreement, sections 3.4 and 8.2](https://www.linkedin.com/legal/user-agreement) | 2026-12-14 | in force since 2025-11-03 |
| 11 | [LinkedIn: prohibited software](https://www.linkedin.com/help/linkedin/answer/a1341387) | 2026-12-14 | "7 days ago" |
| 12 | [LinkedIn Messages API](https://learn.microsoft.com/en-us/linkedin/shared/integrations/communications/messages) | 2026-12-14 | 2023-12-20 |
| 13 | [LinkedIn member data portability](https://learn.microsoft.com/en-us/linkedin/dma/member-data-portability/member-data-portability-member/) | 2026-12-14 | 2026-04-15 |
| 14 | [HeyReach: campaigns of a lead](https://docs.heyreach.io/hey-reach-api/campaigns/get-campaigns-for-lead.md) | 2026-12-14 | no date |
| 15 | [HeyReach: list of its interface](https://docs.heyreach.io/llms.txt) | 2026-12-14 | no date |
| 16 | [HeyReach prices](https://www.heyreach.io/pricing) | 2026-12-14 | no date |
| 17 | [HeyReach on losing its LinkedIn page](https://www.heyreach.io/blog/heyreach-ban) | 2026-12-14 | 2026-08-07 |
| 18 | [Unipile: new messages](https://developer.unipile.com/docs/new-messages-webhook) | 2026-12-14 | 2026-10-30 |
| 19 | [Unipile: connecting LinkedIn](https://developer.unipile.com/docs/linkedin) | 2026-12-14 | 2026-04-28 |
| 20 | [Unipile prices](https://www.unipile.com/pricing-api/) | 2026-12-14 | no date |
| 21 | [Unipile: limits](https://developer.unipile.com/docs/provider-limits-and-restrictions) | 2026-12-14 | 2026-08-28 |
| 22 | [Linked API compared with Unipile](https://linkedapi.io/vs/unipile) | 2026-12-14 | 2026-07-23 |
| 23 | [Instantly: list leads](https://developer.instantly.ai/api-reference/lead/list-leads.md) | 2026-12-14 | no date |

Nothing here was tried with a real account. Pages 14 to 23 are the sellers' own descriptions of their products.
