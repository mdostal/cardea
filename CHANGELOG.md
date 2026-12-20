# Changelog

## 0.1.0 (first release)

The first version of Cardea an operator can install and run for their own business. Cardea is a
self-hosted receptionist: one install is one front desk, with one or more receptionists, each with its
own rules, memory and adapters. Everything below runs on the operator's own machine; there is no
hosted service and nothing is billed by Cardea.

Each behaviour that needs a real provider, carrier, platform or device has a check in
`docs/live-checks.yaml`. Until that check has passed, the behaviour is marked "not proven live" here:
it is built and tested against the fakes in the repository, but no scripted run against the real
service has been recorded yet.

### What a receptionist does

- Holds a back-and-forth conversation with memory per contact and receptionist, through the
  conversation engine (a separate module with no receptionist logic in it).
- Screens who it talks to against the operator's own criteria, then puts a fit caller through or
  records what they wanted. Forwarding and whisper to the operator are not proven live.
- Answers calls on a number set up by the wizard, buys a number, takes a message and stops recording
  on request: not proven live (first-receptionist acceptance).
- Joins Google Meet meetings from anyone, speaks with its own voice and shows its character on the
  camera: not proven live (meeting live check).
- Books and moves short calls on Cal.com, Calendly or its own Google calendar; a booking made by the
  receptionist for an unknown sender is held for the operator's approval by default.
- Keeps fixed conversation rules the other party cannot change, hard limits in code (memory scope,
  tool access, budgets) and a monitor that can end or hand off a conversation.

### Setting it up

- A setup wizard on the operator's machine chooses the model, voice, carrier, calendar, memory and
  character adapters; every choice can be changed later in settings.
- Turning on responding, raising the level, changing adapters, rotating tokens and entering secrets
  take effect only after the operator approves them at the terminal.
- Moving the install to your own server over SSH is not proven live (own-server check).
- Plivo as the carrier is not proven live (Plivo callbacks check).

### Operating it

- The operator UI, on the operator listener only, shows every conversation live and can take over.
- Every setting and operation is one operation, reachable from the CLI, the operator API and a
  read-only-by-default MCP server.
- Installing the operator UI as an app (PWA) on a phone home screen, with push notifications, is not
  proven live (PWA check).

### Known limits

- Installing needs a terminal, Node 24.15 or newer and git; a packaged installer is a later product.
- The Google Calendar adapter needs a Google Cloud client of the operator's own; Cal.com and Calendly
  need only a sign-in.
- A caller cannot yet move a booked call in conversation; the operator moves it with
  `cardea booking reschedule` (PANT-3213).
- Persona-simulation findings that are still open were accepted by the operator for this release and
  are listed in `docs/research/persona-sim/blockers.yaml`.
