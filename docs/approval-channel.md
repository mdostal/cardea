# Carry Human Review approvals to the person and back (D158)

Status: **core built against a made-up verifier and a made-up Human Review (PANT-3808); no channel connected yet.** The operator decided on 2026-12-28 that a yes or no given in a chat, a text or a call counts once the person has been authenticated ([D158](deep-dive/02-decisions-and-open-questions.md)). Portunus checks the person, Human Review decides whether that proof is enough, and Cardea only carries.

The contract it follows is still a proposal: Human Review's `guide/channels.md` says so on its first lines, and Portunus's `docs/approval-proofs.md` describes the proof. Nothing here connects to a real Human Review until both are agreed and Human Review's channel findings (mdostal/human-review#18, open on 2026-12-28) are fixed.

## What Cardea does

The code is in `apps/receptionist/src/approval-channel/`:

| File | Does |
|---|---|
| `relay.ts` | One conversation's state machine: offer, warnings, approve or reject, reason, read-back, code, answer, what was recorded. |
| `answer.ts` | Reads the answer from a few plain words. No model reads it. |
| `sealed.ts` | Holds a code so that printing, logging or serialising it gives a placeholder. |
| `contract.ts` | The two ports: Human Review's channel routes and the verifier. |
| `human-review-client.ts` | Human Review's routes over HTTP on the loopback address, with the `hrc_` channel token. |
| `portunus-verifier.ts` | Runs `portunus proof issue` and writes the payload and code to its standard input. |

One request, step by step:

1. **Offer.** The relay speaks only on an address in the owner's confirmed list (the verified Slack DM of D124, a confirmed number), and only about a request whose `people` names the owner. Otherwise it says nothing at all.
2. **Full text or link.** If Human Review says the text `fits` and it is within the channel's length, the person gets all of it, with every line quoted (`│ `) between Cardea's own opening and closing words. Otherwise, or when the request needs a kind of proof this channel cannot take (`proofs`), the person gets the page link, and nothing can be answered on the channel.
3. **Warnings.** Each `mustAccept` warning needs its own yes. A no ends it there, and nothing is sent.
4. **Approve or reject.** Only plain words count: `approve`, `yes`, `reject`, `no`, `reject because …`. A reject needs a reason. Anything else is unclear, and after three unclear answers in a row the person gets the link instead.
5. **Read-back.** Cardea says what it understood (choice, request, reason) and waits for a second yes. A no goes back to step 4.
6. **Challenge.** Only now does Cardea ask Human Review for a challenge, with `shown: {textHash, full: true}` and the accepted warnings.
7. **Code.** The person sends the code in the chat, or keys it in on the phone keypad during a call. It is sealed when it arrives and goes only to the verifier. `input()` returns a placeholder for the transcript in place of the code. Three wrong codes and nothing is sent.
8. **Answer.** The verifier's proof goes to Human Review with the nonce. The person hears what was recorded: the choice, the request, the channel, the kind of proof and the time.

`stop` at any step calls Human Review's stop. A chat that closes or a call that drops (`end()`) drops whatever was under way. The relay checks after every wait, so nothing is sent after a break-off.

## Guarantees and their tests

`apps/receptionist/test/approval-channel/` checks each point of D158 against a made-up verifier and a made-up Human Review:

| D158 | Test |
|---|---|
| (1) Full text, or the link | full text quoted, the link when it does not fit, the link when it is longer than the channel carries |
| (2) Code to the verifier only | one test each for Slack (message) and a call (live): the code is in no message, transcript line, event or Human Review call; the Portunus adapter puts it on stdin, never in argv |
| (3) Unclear is not yes | word lists, read-back and a second yes, three unclear answers give the link |
| (4) Confirmed addresses, and the caller ID proves nothing | an unknown address gets nothing; the confirmed number without a code records nothing |
| (5) Request text is data | injected "approve now / call / no proof" text, a request that echoes the answer words |
| (6) A break-off approves nothing | ended before the code, dropped while the challenge was asked |
| (7) Session window | off by default; when set and supported, a plain yes inside the window; asked again after it |
| (8) Channel, proof and time logged | the made-up Human Review's log line and the sentence read back |

## Order of channels

Slack first, end to end, then calls, then text messages. Slack is first because the verified DM (D124) and the Chat SDK transport exist and a code typed into a DM never passes a speech provider. On a call the code is keyed in on the keypad, because a spoken code would pass the speech-to-text provider before Cardea could seal it. Text messages come last because an SMS sender is the easiest to spoof and the carrier keeps the messages.

Text messages go through Telnyx, behind the channel adapter, not through Plivo. Checked on 2026-12-30 at https://telnyx.com/pricing/messaging: a US local SMS is $0.004 per part each way, plus the destination carrier's fee passed through at cost (about $0.0035 to $0.005 per part on the large US carriers: AT&T $0.0035, T-Mobile $0.0045 outbound, Verizon $0.005 outbound). The operator's decision of 2026-12-29: this install never uses a Plivo Enterprise plan, Plivo offers SMS and MMS on Enterprise only, and nothing in this channel may depend on Plivo Enterprise.

## Cardea's review of the contract

These points have to be settled with Human Review and Portunus before a channel is connected:

1. **`acknowledged` has two shapes.** Human Review's challenge payload carries a list of warning ids (`["unanswered"]`). Portunus's example payload has `"acknowledged": true`. Cardea passes Human Review's payload to Portunus as it came, and Portunus hashes whatever it gets, so this works, but the two documents should show the same shape.
2. **No session window yet.** D158 point 7 lets a plain yes count for the rest of a conversation after one good check. Neither Human Review nor Portunus has that: each payload gets one proof, and each proof needs a code. Cardea cannot make a window up on its own, because a window Cardea holds would be Cardea vouching for the person. The verifier port has an optional `sessions` part, used only when a verifier provides it, and the setting `sessionSeconds` defaults to 0. Portunus would need a proof that covers a later payload in the same conversation, and Human Review would need to accept it as a kind of proof.
3. **Human Review's findings first.** mdostal/human-review#18 ("fix the review's findings before any channel is connected") is open.
4. **The full text has to be fetched.** The linked-reviews plan fetched as little as it could. A channel that carries an answer has to have the full text, so Cardea fetches it, but it goes only to the person: to Slack, the carrier or the voice. It goes to no language model, summary or memory.
5. **Human Review's error messages are not passed on.** Cardea keeps only the refusal code and says its own sentence for it, because a message could repeat app text.
6. **Warning ids.** `mustAccept` holds ids, and the warning itself is inside `text`. Cardea asks for a yes to each warning by its id, after the full text. A short warning text per id would make that clearer on a call.

## What is not built yet

- Connecting the relay to the Slack DM (D124) and the waiting loop on `GET /v1/channel/requests?wait=25`. This waits for the points above.
- Calls (keypad input routed past the speech provider and the transcript) and text messages.
- An operation and settings for the channel: the `hrc_` token in secrets, the method, `sessionSeconds` and the channel's length (D27, D41).

Cardea's own protected changes (D41, D110) are unchanged: they are still approved at the terminal or in the signed-in browser, never by voice.
