# Later: link with a key, one sign-in, one token

Outline, 30 December 2026. An epic of its own, not planned in detail. Takes over PANT-4197 (connection) and PANT-4198 (join). Needs slices 1 to 3 of
`cardea-s35-own-machines`.

**What it gives.** `cardea join <key>`, or the key in the card's device file, and the new machine shows up by itself under Machines. Then one sign-in opens every
company on every machine, and one token serves programs.

**Pieces**

1. **`machine_link` as an adapter** (D205). First SSH with a key of Cardea's own that can start nothing but Cardea's side; then a listener of its own for machines without SSH: TLS
   with a shared secret of 32 random bytes, no certificates, never reachable from the internet. A Test machine never gets a way into a real one.
2. **Joining.** A key good once, for 15 minutes; 24 hours to 7 days in a device file. A person presses Yes and chooses Test or Real. Before that the machine gets no data.
3. **Fetching** what a company needs on the new machine: the signed release for its processor, Chrome, tools.
4. **One sign-in** (D210). One machine is the door; "Open" gives a session of one company on another machine. No page or answer spans two companies.
5. **One token** (`one-token`): for named companies, reading by default, one company per request.

**What has to be answered first** (grill of 30 December)

- Who is asked for a code when a page is opened from another machine (PANT-4558), before any ticket is of use.
- Walk it through from a desktop that runs no Cardea, with the companies on a machine without a screen: which address, which program answers, what serves the page after the
  company has moved, and how a new door is chosen when the old one is dead.
- Somebody else's company on one of the machines: it can be kept out of the shared sign-in, and "everything" is chosen when a device is added, never given.
- A local address is never used again for another company, so a browser does not carry sign-in or page data over.

**Not known:** whether a password or passkey is wanted. The operator said "one password"; today there is a code per browser.
