# What Cardea is

Cardea is an AI receptionist you run yourself. It answers phone calls, joins meetings and replies in text channels, finds out what the other person wants, and then puts them through, offers a time or takes a message.

It exists because an open booking link costs the two sides unequally: a stranger spends seconds to take half an hour of your day. Cardea has the first conversation, so only the people you want reach your calendar or your phone.

## The parts

- **The conversation engine** (`packages/conversation`) holds a conversation and remembers it. It knows nothing about receptionists.
- **The receptionist** (`apps/receptionist`) adds screening rules, forwarding, booking, messages, channels, meetings, the setup wizard, the command line, the API and the MCP server.
- **The operator's page** (`apps/operator-ui`) shows every conversation live and lets you take over.
- **Adapters** connect phone companies, models, voices, calendars, memory and channels. Each kind has one contract and one shared set of tests, so one can be exchanged for another. See [adapters.md](../adapters.md).

## Where to read on

- [The design decisions in force](02-decisions-and-open-questions.md)
- [Control surfaces](../control-surfaces.md): every operation and who may use it
- [Data handling](../data-handling.md) and [the security policy](../../SECURITY.md)
- [Settings](../settings.md), [channels](../channels.md), [meetings](../meetings.md), [memory](../memory.md)
- [Live checks](../live-checks.yaml): what has been proven against a real service, and what has not
