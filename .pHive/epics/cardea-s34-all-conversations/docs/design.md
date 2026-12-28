# All conversations in one place: design

Condensed from the design round of 28 Dec 2026 (four layouts, thirty simulated personas, one working mock).

## The complaint

One choice in the top bar, kept in one browser, decides what nearly every page shows. A person who rings their own number and opens Conversations sees an empty list when another receptionist is on top, and nothing on the page says that others exist. The calls themselves do not say which number was rung or from which number.

## The layout

The company is at the head of the left menu. To its right, above the page, stands a row: **Everyone**, then the receptionists by group (Front desk, Screeners, Sales, For your team). What is pressed there decides whose conversations each reading page shows, and the page title says it: "Conversations · Everyone at Marrowby Studio". Two to seven receptionists are faces; eight or more are groups first. With one receptionist nothing is drawn.

Pages that work on one receptionist (Talk, its rules, its voice) ask which one on the page and leave the row alone.

## Words

- **Company** is the only word for company, organisation, business and brand.
- **Everyone** is every receptionist of the company that this sign-in may see. "All" is a type of conversation.
- **Kept apart** is a separate Cardea. It is a link and never a count.

## Conversations

One row per conversation, newest first. A call is one row whatever came of it. Types: All, Calls (inside it Missed and Messages), Meetings, Text, Mail, Bookings, Tests. Tests are left out of All. Filters: phone line, when, search over everything stored. The switch **People** shows each caller once; callers with a withheld number are one count, since they cannot be told apart.

## The server part (slices 1 to 4)

| Operation | What it gives |
| --- | --- |
| `receptionist.list` | also job, audience, assistant, still picture, line ids |
| `calls.list`, `calls.show` | also the caller's number, withheld, and the line id |
| `numbers.list` | also the line id, so a page can name a line |
| `conversations.list` | one page across receptionists, counts by type, `next`, `not_read` |
| `conversations.people` | each caller once per company, and the count of withheld calls |
| `conversations.find` | which receptionist holds an id |

`conversations.list` starts with what the call record holds: calls, meetings, typed conversations (`typed`) and tests. Mail and bookings join in s34-types.

Each file is read by itself through the store of its own receptionist and merged in memory: by the time a conversation ended, then receptionist, then id. The cursor is that key. No database is joined to another.

## Companies

Companies are fully separate by default (D10, D58). A separate Cardea is never read. Inside one Cardea, two companies are two brands: the list says whose each row is, the page asks for one company's receptionists at a time, and no operation joins a person across two brands. Sharing between companies is s34-company-sharing and waits for the operator.
