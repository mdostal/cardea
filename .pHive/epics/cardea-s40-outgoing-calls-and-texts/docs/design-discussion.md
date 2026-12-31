# Outgoing sales calls and texts to people who agreed

Plan for the operator, 29 December 2026, second version, after the grill (`grill-record.md`, answers at the end). Nothing is built before it is
read, and no call or text goes to anyone.

## Goal

Press Call or Text beside a person who has agreed to it. The assistant has a real conversation, stops at once and for good when asked, and the page
says what came of it and what is next.

## It says at once that it is automated

This is already your decision (D136, D137, 26 December): a call that Cardea places says that it is automated. Calls that **come in** do not say it by themselves; that
stays. So the wish "the assistant never says it is AI" does not reach outgoing calls. The federal rule read today does not ask for the word AI, but for the
company at once, a way to say no within two seconds after that, and a phone number. The FCC proposed in August 2024 to require the word too.

The beginning, always the same and always from code:

> "Hello, this is Josie, the automated voice of Example Studio. Say stop or press 9 at any time and we will not call again. Am I speaking with Robin?"
> After the yes: "You asked us to call about the kitchen quote. Is this a good time?"

The reason comes only after the person has said who they are. The phone number of the company is said at the end, and at any time when asked.

## Three kinds of call, chosen by code

| Kind | When | Needs |
|---|---|---|
| **Call back** | The person asked for this call: on a call, in a message, in a booking. One call, one topic, within 30 days | Their request, stored with its words |
| **Sales** | Everything else that wants to sell or win somebody | A written yes |
| **Own test** | Between own numbers, to the operator's phone | As decided for those |

Whoever starts the call cannot choose. Without a stored request it is a sales call. In a call back the assistant sells nothing beyond the topic.

## The written yes

It holds the number, calls or texts or both, for which company, the exact words, the day, and the proof.

- What counts as proof is a list the operator confirms once with a lawyer's advice: a signed form or contract to begin with. A ticked box or a text counts only
  when the operator adds it.
- **The number has to be shown to be theirs:** it called us and the network vouched for it, or it answered a text or a call to confirm. Until then the yes opens nothing.
  Otherwise anybody could enter somebody else's number.
- Only a signed-in person can enter a yes. API, MCP and other products can hand one over; it waits for a person.
- It ends with a stop, or on a date the operator sets. There is no fixed time.
- Cardea has no booking page or site chat of its own yet that could ask. Until it has one, the yes is entered by hand with its proof.

## The locks, all in code

Calls and texts go out only when all are open. A closed one says why on the page.

1. The kind and what it needs (above), for this number, this way and this company.
2. No stop and no wait.
3. Between 9 and 18 o'clock on a weekday where the person is. The place comes from their address. **With only a number, every time zone of the USA must be inside 8 to 21**,
   which leaves a few hours in the afternoon, Eastern time, since a number says little about where somebody lives.
4. At most 3 tries for one reason, one a day; 20 calls and 50 texts a day for the line.
5. A person approved this call, with the number and the reason as they are now. If either changes, the approval is gone.
6. The line was named for outgoing calls. None is by default.

**The way that exists today is closed first.** Outreach lists can already dial up to 200 numbers after one approval, with a spoken text and without these locks. It goes through
the same locks or it does not dial. That is the first story, and useful whatever becomes of the rest.

## The call

- After the beginning, an outgoing role: one reason, two questions at most, an offer of a time, no pressure.
- **Stop.** Key 9 always works, in code. By voice: a list of phrases in code, and the model as a second ear that can only add a stop. When in doubt it asks once: "Shall I take
  you off our list?" The stop is stored, then said: "Done. We will not call again. Goodbye."
- It holds for calls and texts, all receptionists, and **this number whoever spoke**, since the number was reached. That goes further than plan s39, which limits claimed addresses, and
  is right here: a wrong stop costs a call, a missed one breaks the law. Only the person themselves or a person at the page with a new proof can end it.
- Only on lines with Cardea's own speech. Live voices may speak on before code has heard the stop, so they do not call out.
- Another person answers: no reason is told; "I will try again another time. Goodbye."
- **Voicemail:** the beginning may land on it, since Plivo says "a machine" only after the call was answered. Then the call ends at once. A message is not left. The page says
  "voicemail".
- Recorded only when announced.
- Result and next step: talked, booked, call back on, no answer, voicemail, somebody else, stop.

What comes with a person from another product (name, reason, notes) is shown to the operator and spoken only as approved. It never instructs the model.

## Texts

An adapter `channel.sms-plivo` on the same number. Drafts wait for a yes, as in mail. The first text to somebody is a kind of message the channel contract does not know today; it gets
"open a thread", used by mail too.

### Who may get a text (the operator's rules, 31 December)

1. **Back and forth with somebody who signed up or wrote first.**
2. **What somebody asked for in a call or a video meeting**, such as a follow-up or a link. A spoken yes in a video meeting counts like one on the phone. The assistant asks in fixed words and texts only after a clear yes. Stored are: who said it, their number, when, in which call or meeting, the words of the question and of the answer. In a meeting the number is asked for and read back, because the meeting does not show it. A yes from an unnamed voice, or for somebody else, opens nothing. The first text asks for YES.
3. **The operator's own contacts, for personal things: a case of its own, later, with the mobile app.** No sign-up steps. It does not go out from the business number:
   - The phone companies' rules ([CTIA, sections 3.3, 4 and 5.1](https://api.ctia.org/wp-content/uploads/2023/05/230523-CTIA-Messaging-Principles-and-Best-Practices-FINAL.pdf)) count whoever writes for a business as the business. A first text then needs the receiver's own permission; a spoken one is enough. The operator's word that they are fine with it is not that permission, and a line about STOP does not replace it. The business registration names account and customer messages, not private ones.
   - From the operator's own phone it is an ordinary private message. So the assistant writes it, the page opens the phone's message app with person and text filled in, and the operator presses Send. The calendar entry is made as tentative after their yes. Cardea does not see the answer there; the operator taps "They said yes" or "no".
   - When the contact texts the assistant's number first, it may answer there about that matter. The operator can share a card for this.

- STOP, UNSUBSCRIBE, END, CANCEL, QUIT, REVOKE, OPT OUT: stored and answered once. HELP: company and number. Both without a model. Any other clear no counts too.
- A text from a number is not proof of who writes. It gets no knowledge of earlier calls.
- "Text me the link" on a call: that one text, as asked for.
- Registration is a guided step: company, purpose, sample, the price before each step, then waiting some days.

## On the page

No list of customers grows here (D68, D87). Beside a contact that Cardea has from a call, a booking or the connected address book: the yes with its words, waits and stops, Call and
Text, and the reason when they are closed.

## Keeping

| What | How long |
|---|---|
| The yes and its proof | until it ends, then 5 years, also after erasure, set apart and used only to answer a complaint. **To be checked by a lawyer** |
| A stop | for good, as a bare id |
| The call and its text | like every call |

## First cut, in this order

1. Today's outreach calls go through the locks. The yes, its proof and the page.
2. The conversation, to the operator's own confirmed phone only.
3. Calls to people with a request or a yes, after the operator has heard three of the second step.
4. Receiving texts, STOP and HELP; then sending.

"At the agreed time" comes after that: a call back the person asked for on a day, approved beforehand by the operator.

## Not in it

Calling without a yes or a request, abroad, many at once, buying or finding addresses (D55, D87), live voices calling out.

## Risks

- A wrong yes is expensive in the USA. The rules stand in one file with the day they were read. **This plan is no legal advice; somebody who knows the law should read the yes, the
  beginning and the times before step 3.** State laws, California and Utah among them, could not be read.
- A number marked as spam. Hence a line of its own and small limits.

## Questions, with the default taken

1. Which line may call out? Default: none until you name one; better not the business line.
2. Will a lawyer look at it before step 3? Default: step 3 waits for it.
3. Pay for text registration now ($4.50 and $15 once, $1.50 a month)? Yes, the operator said on 31 December.

## Answers to the grill

| Finding | Answer |
|---|---|
| C1 already decided | No longer a question; the beginning says "automated". |
| H1 today's calls without locks | Closed first, story 1. |
| T1 the first sentence | Company, way out, then who is there, then the reason; the number at the end. |
| H2 somebody else's number | Shown to be theirs before it opens anything; only a person enters a yes; what counts as signed is a list confirmed with advice. |
| T2 what a stop covers | The number, everywhere, whoever spoke. |
| T3 voicemail | The beginning may land on it, nothing more. |
| V1 which kind | Code decides from what is stored. |
| H3 no page to ask on | By hand until there is one. |
| H4 live voices, hearing a stop | Not on live voices; key, phrases and model together; asks once when in doubt. |
| T4 approval and changes | Tied to number and reason; outside text never instructs. |
| C2 decision, settings | Proposed D168; locks, lines, yes and limits are protected (D41). Step 2 rings the operator's own phone (D141) and does not need D163. |
| T5 keeping | The table above; no fixed 18 months. |
| H5 time zone | Without an address, only hours that fit everywhere. |
| P1 towards a CRM | No list of its own; the contract gets "open a thread". |
