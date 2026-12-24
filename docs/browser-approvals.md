# Approve changes and enter keys in the signed-in browser (proposal, D110)

Status: **PROPOSED, waiting for the operator's decision (PANT-3397). Nothing here is built.** Until the operator says yes, D41 and D93 stand as written: protected changes take effect only after `cardea approve <id>` at a terminal, and keys are typed only at a terminal.

## Why

On the operator's setup call of 2026-12-23 the assistant could only read out a terminal wizard, and the call failed. People set Cardea up in the browser; the terminal is the extra. The browser wizard (`cardea setup browser`, PANT-3320) takes a person as far as the first protected change or the first key, then shows a terminal command (`docs/operator-ui.md`, "Signing in" and "Approvals"). Someone who does not use a terminal cannot finish setup.

D41 keeps protected changes away from AI clients because a model on the API or MCP can be misled by text a caller planted. That reason does not apply to a person at their own signed-in browser, as long as the browser can tell the person apart from a script, an extension or an AI that drives the page.

## What changes

1. **A signed-in person may approve in the browser.** A browser session (`ui` token, `docs/control-surfaces.md#browser-sessions`) may approve or refuse a pending approval for its own receptionists after it confirms the sign-in again (below). The terminal path (`cardea approve`, D93) stays as it is.
2. **A signed-in person may enter keys in the browser.** A key is typed into a write-only field and sent once, together with the approval it belongs to. It is never shown again (not even its last characters), never logged, never put in an audit row, an event, a push or an error, and never returned by any operation. The answer only says that it was stored.
3. **One confirmation covers a whole reviewed setup.** The review screen lists every protected change and the name of every key that will be stored. One confirmation approves exactly that list. Any change to the list after the review voids the confirmation, and the person reviews again. This is the browser side of the batch confirmation that `intake.apply` and `receptionist.add` already use (`confirm.batch`).
4. **AI clients still only ask.** The operator API with a token, and MCP, keep creating pending approvals and never approve, never refuse and never take a key. A setup assistant that runs inside the browser (the setup chat) is an AI client too: it can prepare the review, but it cannot start or answer the confirmation.

## Confirming the sign-in again

Signing in today is an eight-character code from `cardea ui pair` typed into the browser, and then a bearer token kept in the tab. A token alone does not prove a person is there: an extension, an injected script or an AI that drives the browser holds the same token. The confirmation must therefore be something such a client cannot do by itself.

| Option | What the person does | For | Against |
| --- | --- | --- | --- |
| **A. Passkey (recommended)** | Right after signing in with the code, the browser offers "Use this device to approve changes" and makes a passkey (WebAuthn, user verification required). To approve, the device asks for Touch ID, Face ID, Windows Hello or the device PIN. | Built into every current browser and phone. Needs a real gesture on the device, so a script, an extension or an AI that drives the page cannot finish it. The challenge is bound to the exact list being approved. Nothing new to remember. Stronger than D93, which a pseudo-terminal can answer. | Needs a device with screen lock. Needs `localhost` or an https operator address: WebAuthn does not accept an IP address such as `127.0.0.1`, which is what `cardea setup browser` prints today. |
| B. A new code from the terminal | A new terminal command would print a code; the person types it in the browser. | Small change. | Still needs a terminal, so it does not solve the problem. |
| C. A password set at first sign-in | The person picks a password and types it to approve. | Works everywhere. | A new secret to keep and reset; a password manager or an AI with the page open can fill it; weaker than A. |
| D. A recent sign-in | Approving works for N minutes after signing in with the code. | No extra step. | The token is the only proof, which is what D41 is there to stop. |

With A, a browser without a passkey keeps today's behaviour: the approval waits and the screen shows the terminal command.

### How option A would work

- **Making the passkey.** Offered only in the first ten minutes after a code sign-in, in that same session; the code came from a terminal on the install, so the passkey inherits that trust. Later, or on another device, the person signs in with a new code first. One passkey per browser session; signing out or revoking the session (`ui.sessions.revoke`) deletes it. Passkeys show on the Devices page.
- **The confirmation.** The server makes a one-time challenge from a hash of the session id, the ids of the pending approvals in the review, each one's stored input and summary, the names of the keys sent, and a random nonce. It lasts two minutes and is used once. The browser asks the device; the server checks the signature, user verification, the origin and the hash, then applies every approval in the list through the same path as `cardea approve` (`confirmedVia: 'passkey'`, approver `ui:<session id>`). If the list changed, nothing is applied.
- **Who can start it.** Only the app's own review dialog, after a click by the person. The setup chat and any operation input cannot open it, and the server takes no "approved" flag from a request body.
- **Keys.** The field is `type="password"` with `autocomplete="off"`, its value is never stored in app state, `sessionStorage`, `localStorage` or the address, and it is cleared after sending. The value goes in the confirmation request only, so it is stored only when that confirmation passes; a key check (PANT-3360) may run before. The listener's request logging drops that route's body. The audit row records the key's name, the receptionist and the approval id.
- **Limits.** A session limited to some receptionists approves only for those. Five failed confirmations in a minute lock the session's confirmations for that minute. Every approval and refusal is audited as from the browser.
- **Address.** `cardea setup browser` and `cardea ui pair` print `http://localhost:<port>/ui/...` instead of `http://127.0.0.1:<port>/ui/...` so a passkey works on this machine; the Tailscale and own-URL operator addresses are already https.

## What stays terminal only (proposed; the operator may change this list)

- Pairing a device (`cardea ui pair`, its written exclusion stays).
- Rotating or making tokens, and every other `admin` operation.
- Letting another agent in or giving it a token (`a2a.peers.add`, `a2a.peers.rotate`).
- Anything that would widen what a browser may do, including turning browser approval off and on again (below).

## Questions for the operator

1. Do you agree that a signed-in person may approve protected changes and enter keys in the browser?
2. Which confirmation: **A (passkey, recommended)**, B, C or D?
3. Is the "stays terminal only" list right?
4. Should browser approval be on by default for a new install? Proposed: on, with an install setting `approvals.browser` that anyone may turn off and only the terminal may turn back on.

## If the answer is yes

D110 becomes LOCKED and D41's text gains "or, for a person at a signed-in browser, the confirmation in D110". The work splits into small PRs:

1. Print `localhost` addresses; passkey registration and the Devices list (server and UI).
2. The bound challenge and approve or refuse from the Approvals screen, one approval at a time.
3. The write-only key field and its route, with log and audit checks.
4. One confirmation for a reviewed setup in the browser wizard.
5. Tests: a passkey from a virtual authenticator in headless Chromium approves; a token without the passkey, an MCP call, an API token, the setup chat, a changed list, a replayed challenge and a session for another receptionist are all refused; a key appears in no log, audit row, event or answer; `docs/control-surfaces.md` and `docs/operator-ui.md` updated, and `test/build/no-approve-call.test.ts` replaced by a test that only the review dialog can approve.
