# Later: a Mac runs and moves companies

Outline, 30 December 2026. An epic of its own, not planned in detail. No ticket yet. Needs slice 3 of `cardea-s35-own-machines`.

**What it gives.** A Mac holds several companies, and a company moves to it and away like between two Linux machines.

**Today**

| | Linux | Mac |
|---|---|---|
| Several companies, each with a service | yes | no: one agent with one fixed name, unknown to the program |
| Stop, start and move by command | yes | no: `systemctl` only |
| Chrome fetched by Cardea, meetings in a browser | yes; on a Pi not proven in a real meeting | no: refused, and no hidden screen |
| Runs with nobody signed in | yes | only as a background agent; sleep stops it |

**Pieces**

1. **launchd as a third kind of service**, one agent per company; the agent of today is taken over as the first one's. The look before a move says when the Mac may fall
   asleep. The go of a move must count the time asleep there too.
2. **Meetings on a Mac: a trial first.** Can real Chrome run with no window, no sound and no focus taken? If not, the hosted helper and dialling in stay the ways, and the look says so.
3. **The sign-in for meetings does not travel** from or to a Mac: Chrome locks it with the Mac's own keychain (general knowledge, not tried).
4. **Signing in.** Cardea cannot tell on a Mac which account a browser or tunnel belongs to (`docs/operator-ui.md`). With several people or machines
   that has to be solved, or every browser there needs a code.

**Until then** the look before a move refuses a Mac on either side and says why.
