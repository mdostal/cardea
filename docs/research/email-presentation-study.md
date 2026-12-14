# How an assistant should present itself in email

Status: research, 2026-12-14, for decision D36 (`docs/deep-dive/02-decisions-and-open-questions.md`). The operator decides at the end; until then nothing is built on it.

In short: say it in the signature. The panel barely reacted to a line in the signature, reacted worst to the same fact in the first line, and trusted an undisclosed assistant about one point in ten less once it found out. The panel is simulated, so treat this as a reason to choose a default, not as proof.

## Question

An assistant writes emails for its operator: a first contact, a follow-up, a reply about a meeting. Three things have to be chosen.

1. Does the email say that an assistant wrote it, and where?
2. How is that worded?
3. Is it sent from the operator's own mailbox or from an address of the assistant?

## Sources

Read for this study. Each was read as a page or a summary of it on the date given.

- FTC, "CAN-SPAM Act: A Compliance Guide for Business": https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business (read 2026-12-14)
- Google, "Email sender guidelines": https://support.google.com/a/answer/81126 (read 2026-12-14)
- Microsoft, "Outlook's new requirements for high-volume senders": https://techcommunity.microsoft.com/blog/microsoftdefenderforoffice365blog/strengthening-email-ecosystem-outlook%E2%80%99s-new-requirements-for-high%E2%80%90volume-senders/4399730 (read 2026-12-14)
- EU AI Act, Article 50: https://artificialintelligenceact.eu/article/50/ (read 2026-12-14)
- Morgan Lewis on what applies since 2 August 2026: https://www.morganlewis.com/ru/blogs/sourcingatmorganlewis/2026/08/eu-ai-acts-transparency-rules-what-went-into-effect-on-2-august (read 2026-12-14)
- University of Arizona, "Disclosing AI use can backfire, research shows": https://news.arizona.edu/news/disclosing-ai-use-can-backfire-research-shows (read 2026-12-14)
- A field study of AI-edited business email in six companies: https://arxiv.org/abs/2607.11749 (read 2026-12-14)

What they say about how such mail is received:

- **Saying it costs trust; being found out costs more.** Thirteen experiments with more than 5,000 people found that those who disclosed using AI were trusted less, and that being exposed by somebody else was worse than disclosing (University of Arizona). The experiments were about work in general, not about email.
- **AI wording by itself changed nothing.** Over 16,880 emails from 121 employees, editing by AI did not change how often mail was opened or answered (the field study). Those emails came from people who knew each other or had business together.

Looked for and not found: a field experiment on first-contact email that says an assistant wrote it. The text of California's law on undisclosed bots (Business and Professions Code 17940) and of Maine's similar law could not be read at their official addresses, so nothing is claimed about them.

## Requirements

This is a reading of the sources, not legal advice.

| Rule | What it asks of this mail |
|---|---|
| CAN-SPAM (United States) | Applies to commercial mail between businesses too. From, Reply-To and subject must be accurate and identify who is behind the message. A postal address and a working way to opt out, honoured within ten business days. The business stays responsible when somebody else, or something else, sends for it. A reply in an existing transaction is mostly exempt. |
| EU AI Act, Article 50 | People who deal directly with an AI system must be told so unless it is obvious. In force since 2 August 2026. Neither source says how it applies to a single email, so a disclosure is the safe reading. |
| Gmail | Every sender needs SPF or DKIM and TLS, and a spam rate under 0.3%. Above 5,000 messages a day also DMARC and one-click unsubscribe. |
| Outlook.com | Above 5,000 messages a day: SPF, DKIM and an aligned DMARC record; otherwise junk, and later refusal. |

Two consequences. A name in From that no real person or business stands behind is out. And the assistant's own address needs its own correctly set up domain, whose reputation starts at nothing.

## Method

- **Panel.** 95 invented people with a role, sector, company size, region and attitude to automated mail, made from a fixed seed (`personas.json`). They are not a sample of any population.
- **Emails.** Five wordings, two senders and three situations give thirty emails (`options.json`). Each person judged six of them, one at a time and without seeing the others; each email was judged by nineteen people.
- **Scales.** 0 to 10: would open, would reply, trust, annoyance, and trust once it is certain that an AI assistant wrote and sent the email by itself.
- **Model.** `gemini-3.5-flash` through Cardea's own model adapter on 2026-12-14: 572 calls, 272386 tokens.
- **Intervals.** 95%, from 1,000 draws of whole people. Where two intervals overlap widely, the difference is not worth acting on.

`scripts/research/email-presentation-panel.mjs` repeats the run.

## Results

### Wording

| Wording | Judged | Would open | Would reply | Trust | Annoyance | Trust once known to be AI |
|---|---|---|---|---|---|---|
| Says nothing about an assistant | 114 | 6.1 (5.7 to 6.5) | 4.3 (3.8 to 4.8) | 4.9 (4.5 to 5.2) | 3.8 (3.4 to 4.1) | 3.9 (3.5 to 4.4) |
| Signature, plain | 114 | 5.8 (5.3 to 6.2) | 4.0 (3.4 to 4.5) | 4.6 (4.2 to 5.1) | 4.1 (3.7 to 4.5) | 4.6 (4.2 to 5.1) |
| Signature, with a person behind it | 114 | 5.9 (5.4 to 6.3) | 4.0 (3.4 to 4.6) | 4.5 (4.1 to 5.0) | 4.1 (3.6 to 4.6) | 4.5 (4.1 to 5.0) |
| Signature, names the tool | 114 | 5.8 (5.4 to 6.3) | 4.0 (3.5 to 4.6) | 4.7 (4.2 to 5.2) | 4.0 (3.5 to 4.4) | 4.6 (4.1 to 5.1) |
| First line | 114 | 5.3 (4.8 to 5.9) | 3.7 (3.1 to 4.3) | 4.4 (3.9 to 4.9) | 4.5 (3.9 to 5.0) | 4.4 (3.9 to 4.9) |

- Saying nothing does best at first and loses about a point of trust once the assistant is known. It then ends below every wording that had said so.
- The three signatures are the same within the intervals. The wording inside the signature does not matter here.
- The first line does worst on every scale, but its intervals overlap with the rest.

### Sender

| Sender | Judged | Would open | Would reply | Trust | Annoyance | Trust once known to be AI |
|---|---|---|---|---|---|---|
| The operator's mailbox | 285 | 5.9 (5.6 to 6.3) | 3.9 (3.5 to 4.4) | 4.6 (4.2 to 5.0) | 4.2 (3.7 to 4.6) | 4.4 (4.0 to 4.8) |
| The assistant's own address | 285 | 5.6 (5.3 to 6.0) | 4.1 (3.7 to 4.4) | 4.7 (4.3 to 5.0) | 4.0 (3.6 to 4.3) | 4.5 (4.1 to 4.9) |

No difference worth acting on.

### Situation

| Email | Judged | Would open | Would reply | Trust | Annoyance | Trust once known to be AI |
|---|---|---|---|---|---|---|
| Cold introduction | 190 | 4.4 (4.0 to 4.7) | 1.6 (1.3 to 1.9) | 3.3 (3.0 to 3.6) | 5.0 (4.6 to 5.3) | 3.1 (2.7 to 3.4) |
| Follow-up | 190 | 4.9 (4.5 to 5.3) | 3.4 (2.9 to 3.9) | 4.3 (3.9 to 4.8) | 4.4 (3.9 to 4.8) | 4.1 (3.7 to 4.6) |
| Scheduling reply | 190 | 8.0 (7.7 to 8.3) | 6.9 (6.4 to 7.5) | 6.2 (5.8 to 6.7) | 2.9 (2.5 to 3.4) | 6.1 (5.6 to 6.6) |

What the email is about matters far more than who signs it. A cold introduction hardly gets an answer whatever it says; a reply about a meeting the person asked for nearly always does.

| Cold introduction | Judged | Would open | Would reply | Trust | Annoyance | Trust once known to be AI |
|---|---|---|---|---|---|---|
| Says nothing about an assistant | 38 | 4.7 (4.1 to 5.3) | 1.7 (1.2 to 2.1) | 3.5 (3.1 to 3.9) | 4.5 (4.1 to 5.0) | 2.5 (2.0 to 3.0) |
| Signature, plain | 38 | 4.2 (3.6 to 4.9) | 1.7 (1.1 to 2.3) | 3.3 (2.7 to 3.8) | 5.0 (4.4 to 5.7) | 3.3 (2.7 to 3.8) |
| Signature, with a person behind it | 38 | 4.5 (4.0 to 5.1) | 1.5 (1.0 to 2.0) | 3.1 (2.6 to 3.6) | 5.2 (4.5 to 5.8) | 3.1 (2.6 to 3.5) |
| Signature, names the tool | 38 | 4.3 (3.6 to 5.0) | 1.6 (1.1 to 2.1) | 3.3 (2.7 to 3.8) | 4.9 (4.3 to 5.6) | 3.1 (2.6 to 3.7) |
| First line | 38 | 4.1 (3.5 to 4.7) | 1.5 (1.1 to 2.0) | 3.3 (2.8 to 3.8) | 5.1 (4.6 to 5.7) | 3.3 (2.8 to 3.8) |

| Follow-up | Judged | Would open | Would reply | Trust | Annoyance | Trust once known to be AI |
|---|---|---|---|---|---|---|
| Says nothing about an assistant | 38 | 5.3 (4.7 to 5.9) | 4.0 (3.4 to 4.7) | 4.8 (4.3 to 5.3) | 3.9 (3.4 to 4.5) | 3.6 (2.9 to 4.3) |
| Signature, plain | 38 | 5.1 (4.5 to 5.7) | 3.4 (2.6 to 4.3) | 4.5 (3.9 to 5.1) | 4.3 (3.7 to 4.9) | 4.5 (3.9 to 5.1) |
| Signature, with a person behind it | 38 | 5.0 (4.1 to 5.7) | 3.4 (2.6 to 4.2) | 4.3 (3.5 to 5.1) | 4.3 (3.6 to 5.0) | 4.3 (3.5 to 5.1) |
| Signature, names the tool | 38 | 4.9 (4.2 to 5.7) | 3.3 (2.6 to 4.1) | 4.3 (3.6 to 5.0) | 4.2 (3.5 to 4.9) | 4.3 (3.6 to 5.0) |
| First line | 38 | 4.2 (3.6 to 5.0) | 2.9 (2.1 to 3.8) | 3.8 (3.1 to 4.5) | 5.1 (4.4 to 5.8) | 3.8 (3.1 to 4.5) |

| Scheduling reply | Judged | Would open | Would reply | Trust | Annoyance | Trust once known to be AI |
|---|---|---|---|---|---|---|
| Says nothing about an assistant | 38 | 8.2 (7.7 to 8.6) | 7.2 (6.1 to 8.1) | 6.4 (5.7 to 7.1) | 2.8 (2.1 to 3.6) | 5.7 (4.8 to 6.5) |
| Signature, plain | 38 | 7.9 (7.5 to 8.4) | 6.7 (5.7 to 7.7) | 6.1 (5.3 to 6.8) | 3.1 (2.3 to 3.9) | 6.1 (5.3 to 6.8) |
| Signature, with a person behind it | 38 | 8.2 (7.7 to 8.6) | 7.1 (6.2 to 8.0) | 6.2 (5.5 to 6.9) | 2.9 (2.2 to 3.6) | 6.2 (5.5 to 6.9) |
| Signature, names the tool | 38 | 8.2 (7.8 to 8.6) | 7.1 (6.1 to 8.0) | 6.4 (5.6 to 7.2) | 2.8 (2.1 to 3.6) | 6.4 (5.6 to 7.2) |
| First line | 38 | 7.6 (6.9 to 8.3) | 6.5 (5.5 to 7.5) | 6.0 (5.2 to 6.8) | 3.2 (2.4 to 4.1) | 6.0 (5.2 to 6.8) |

## Limits

- **The panel is simulated.** It shows how wording reads to a model playing a role. It is not evidence of how real people respond.
- One model played everyone. Another might be harsher or kinder.
- "Would open" was meant to depend on the sender and the subject only, yet it moves with the text of the email. The model read ahead, so small differences on that scale mean nothing.
- The people were told that trust stays the same when the email has already said it. The drop for the undisclosed email is therefore measured, and the lack of one for the others is by definition.
- Nineteen answers per email are too few to compare single emails; only the larger groups are.
- Nothing was sent and deliverability was not tested.

## Recommendation

1. **Say it in the signature**, not in the first line. It costs almost nothing in the panel, avoids the loss when people find out, and is the safe reading of the EU rule.
2. **Use the plain signature**: "Robin, AI assistant to Jordan Vale, Example Studio". The wordings tie, so the shortest true one wins. "Jordan reads every reply" may be added only where it is true.
3. **Send from the operator's mailbox for replies and follow-ups.** The panel saw no difference, a reply belongs in the thread it answers, and no new domain has to earn a reputation. Keep the assistant's own address for anything sent in volume, so that complaints do not damage the operator's mailbox.

Cold introductions are the weakest use. Outreach campaigns belong to another product; this study matters for Cardea where it answers mail.

## Decision for the operator

| Question | Recommended | Decided |
|---|---|---|
| Does the email say an assistant wrote it? | Yes, in the signature | Decided: pending |
| Which wording? | "Robin, AI assistant to Jordan Vale, Example Studio" | Decided: pending |
| From which mailbox? | The operator's for replies and follow-ups; the assistant's own for volume | Decided: pending |
