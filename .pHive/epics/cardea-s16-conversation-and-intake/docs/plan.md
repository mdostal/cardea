# s16: conversation, judge and intake

## Why
The first real call with a person connected and was heard, but it did not hold a conversation. The receptionist ran on the guest note-taking rules ("take no actions, do not end, go back to listening"), with no company knowledge loaded and answering switched off.

## Hand score of that call: 33 of 100

| Area | Weight | Score | Why |
|---|---|---|---|
| Hearing and speed | 15 | 90 | Understood nearly everything; replies began about a second after each turn |
| Accurate notes | 10 | 80 | Name, company and reason were right; the recap was clumsy |
| Opening | 10 | 40 | The same 17-second text twice; gave the company name as its own name |
| Manner | 5 | 30 | "I hear you…" instead of a reply |
| Showing what it can do | 10 | 25 | One offer, only when asked |
| Moving the call on | 20 | 10 | Asked nothing that moved the call forward |
| Answering questions | 20 | 5 | "I do not have that information", four different ways |
| Ending | 10 | 0 | Refused three requests, then stayed with the recorders |

## Order
1. **Before the next live call:** host stance, company knowledge, short opening, call tools, closing, then a rehearsal with a scripted visitor.
2. **Judge:** scorecard, test-call brief, improvement loop.
3. **Intake:** interview, apply, ways in, a test call per receptionist.
4. **Later:** reactions, raised hand, sharing. The talking character stays in s9.

```mermaid
graph LR
  accTitle: s16 story order
  accDescr: Which stories wait for which
  host-stance --> call-tools
  call-tools --> closing
  scorecard --> improve-loop
  scorecard --> test-call-brief
  host-stance --> intake-interview
  intake-interview --> intake-apply
  knowledge-ready --> intake-apply
  intake-interview --> intake-channels
  intake-apply --> receptionist-test-calls
  test-call-brief --> receptionist-test-calls
  improve-loop --> receptionist-test-calls
  call-tools --> call-extras
```

## Numbers for the next live call
- 70 or more overall, and no area under 50.
- At least 4 of 5 company questions answered from approved knowledge.
- No reply that only repeats the caller; at least three questions that move the call on.
- The call closes within 20 seconds of being asked, and the room is empty within 30 seconds of the last person leaving.
