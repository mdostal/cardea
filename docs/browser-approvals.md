# Approve changes and enter the model key in the signed-in browser (D110)

Status: **built (PANT-3397); amends D41 and D93.** The operator decided on 2026-12-23 that a signed-in person can approve changes and enter keys in the browser. How a decision is confirmed was left to the build and is described here.

## Why

People set Cardea up in the browser; the terminal is the extra. Before this, setup stopped at the first protected change and at the first key with a command to type in a terminal.

D41 keeps protected changes away from AI clients, because a model on the API or MCP can be misled by text a caller planted. A person at their own signed-in browser is not such a client.

## How it works

- **Who.** A browser session (`ui` token, made with a one-time code printed at the terminal) that may write, from a page of the operator listener itself. The operator token, an API token and MCP are refused, and so is a page of another origin. A session limited to some receptionists decides only what is about those.
- **Approving.** Wherever a change waits, the page shows what it changes, with **Approve** and **Turn it down**. Each change takes its own click; nothing is approved by going on to the next page. It is applied through the same path as `cardea approve`, once, and the audit names the browser session. No operation approves, so the operator API and MCP still have no way to do it.
- **The model's key.** The setup chat's first step, and the page after the step by step setup, take the model and its key. The key goes from a password box into one request, is written to the secret store of the install, and is tried once against the model. It is in no page state, browser storage, address, answer, log line or audit row, and nothing reads it back. One key serves every receptionist of the install that uses that provider.
- **Install-wide asks.** A change to the whole install, such as giving an assistant a character on the Characters screen (`assistants.set`) or applying an interview, may be asked for by a session that reaches every receptionist. A session limited to some receptionists may not even ask (PANT-3380).
- **Linking Flayr (s20-flayr-link, D112).** "Link Flayr" on the Characters screen starts an RFC 8628 device-code link for a session that reaches every receptionist: Cardea asks Flayr for a code, the page shows it and opens Flayr's link page, and Cardea polls Flayr until a read-only key arrives or the code runs out (ten minutes at most). The key goes from Flayr's answer straight to the install's secret store; the page only learns `waiting`, `linked`, `expired`, `denied` or `failed`. Unlinking from the browser is a request that waits for approval. `cardea character flayr link` does the same at a terminal.
- **Adding and refreshing Flayr characters (s20-flayr-pick-import).** "Add from Flayr" lists the linked account's characters; the receptionist fetches each still and serves it only when the bytes are a PNG, JPEG or WebP image. A session that reaches every receptionist may import the picked character into the library after confirming it (`character.import` with only `flayr`; decision 6); a folder, the bundled character or a receptionist named in the call is refused, and giving the character to an assistant is `assistants.set`, which asks. "Refresh from Flayr" first shows what would change (`character.flayr.changes`), then stores a pending approval (`character.refresh`) tied to that preview. Under D110 a signed-in person with access to every receptionist can approve a library refresh in the browser, even when assistants wear the character. The page names those assistants beside Approve. Requests from the API, MCP and browser stay pending until a person decides. A request by slug or without the preview fingerprint (`expect`) requires the terminal. Flayr's names and changes are shown as text. A 402 or 429 from Flayr reads "Flayr says this account cannot export characters yet" and is not retried.
- **AI clients still only ask.** The operator API with a token, MCP and the setup chat's own model create pending approvals and never decide one or see a key.

The three routes are `POST /api/v1/ui/approval`, `POST /api/v1/ui/model` and `POST /api/v1/ui/flayr` (`apps/receptionist/src/control/ui/person-route.ts`). They are not operations; starting a Flayr link is the written exclusion `character.flayr.link`.

## What stays at a terminal

- Pairing a device (`cardea ui pair`).
- A change that asks for a code there (the desk's rules) or is confirmed part by part (`cardea setup apply`).
- A change that needs a key of its own typed with it (a text channel, a rented server, remote backup).
- Admin changes outside setup: tokens, updates, backup and restore, removing a receptionist, letting another agent in, sharing or moving an install.
- Keys other than the model's: the page shows the command for each. A Flayr key is linked instead (above) or pasted in the setup wizard.

A new admin operation stays at the terminal until it is named in `person-route.ts`.

## What this does not protect against

The session token is what proves the person. A script or browser extension that can read the page, or a program that drives the signed-in browser, could press Approve as the person could. The listener is reachable on the machine itself or the operator's private network only, a session can be revoked under Devices, and pairing needs the terminal. A device check such as a passkey could be added per approval later; it needs `localhost` or https addresses.
