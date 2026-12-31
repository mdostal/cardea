# One page for all your companies

Being built (epic s51, D250 to D256). Not proven live.

Every company has a Cardea of its own: its own service, folder, databases and keys (D58). A small service beside them, called the door in the code and in this document, gives your devices one address and one sign-in for all of them. It passes calls on and holds nothing of a company. A Cardea that never joined it works as before.

## Setting it up

On the computer the companies run on, at a terminal:

```sh
cardea door add <company folder>     # once for each company, by the folder it keeps its data in
cardea door address                  # the private address, shown before it is taken
cardea door start                    # now, and whenever this computer starts
cardea door code                     # a one-time code, for each device
```

Open the address on the device, type the code, and every company on the page is there. A company you add later appears on the devices that are signed in already; no new code is needed. A company has to run a version of Cardea that knows this page.

| Command | What it does |
|---|---|
| `cardea door add <folder>` | Adds a company. |
| `cardea door remove <company>` | Takes one off the page, by its name. The company and its own address stay as they are. |
| `cardea door list` | The companies, whether each runs, and the shared address. |
| `cardea door address` | Shows the address, or chooses it once. `--port` names a port, `--yes` skips the question. |
| `cardea door start`, `cardea door stop` | The service. Stopping keeps address, companies and devices. |
| `cardea door code` | A code, printed at a terminal only. It works once, within 30 minutes. |
| `cardea door devices` | The devices that are signed in. |
| `cardea door devices remove <device>` | Signs one out of every company, by its number or name. |

These commands act outside every company, so the operator API and MCP do not have them (D27, D255).

**The address.** It is published with Tailscale Serve, over https, for the devices in your own Tailscale only. It takes port 443, or the next free one of 8443 to 8449, and says so before. It then stays: icons on home screens and sign-ins belong to it. Without an address the page works on this computer only, at `http://127.0.0.1:8740/ui/` (another port with `CARDEA_DOOR_PORT`).

**Never on the internet.** With Tailscale Funnel on for that address the page does not start, and a call that came through Funnel is refused.

**The service** is the systemd user unit `one-cardea.service`. It is named so that the commands that list and update companies do not take it for one. It holds no secret. Its files are in `cardea/door/` in the config folder of your account (`$XDG_CONFIG_HOME`, else `.config`), readable by you only: the companies with their keys, the devices with a digest of each token, the address, and a waiting code.

**Going back.** `cardea door stop`. Every company still opens at its own address, with the sign-ins it had there. To take everything back, remove each company as well.

## How it works

Your device has one token, for the shared page. For each company you open, the door holds a session of that company, in memory only, and puts its token in place of yours. Your device never gets a token of a company, and a company never gets yours.

**What passes.** An exact list of routes (`src/door/routes.ts`): the operations a browser may call, the approvals and settings of the page, both live streams, recordings, characters, talking and dictation. A route that is on no list is refused, and a test fails until somebody decides on it. Paths written in an unusual way are refused; of the escapes only `%3A` passes, which numbers of conversations hold.

**What is done elsewhere.** Google sign-in, the panel in Google Meet, adding a company, and programs that use the API or MCP keep to the company's own address. The page says so where it matters.

**What is checked.** The name the page was asked by, where a change comes from, and the token. What another program wrote about the caller (`x-forwarded-for`, `via`, cookies and the like) is thrown away, and the door says itself that the call came through it.

**Devices.** A sign-in lasts 30 days from its last use, a year at most; on a device that is not to be remembered, 12 hours. A removed device is out at once, with everything it has open. A company that is not running then is told as soon as it runs; until then nobody can use that sign-in, because the door no longer passes it on.

**Limits.** Five wrong codes lock signing in for a minute. A device has at most 32 streams and sockets open. A talk needs its token within five seconds. A slow reader is held back, never stored: the company then drops sound or ends the stream, as it does at its own address.

**A company that is away** answers `company_down`; the others go on, and it comes back by itself.

**What you trust.** The door holds a key to every company you add, so whoever can read your files on this computer can open them all. That was so before: the companies' own keys are in the same account. Tailscale carries the calls; the name of this computer appears in public certificate logs.

## What a company does for it

A company joins with a key of 32 random bytes. It keeps only the key's digest, in the private file `door-key.json` of its folder. With the key the door can do three things and nothing else:

| Call | What it does |
|---|---|
| `POST /api/v1/door/session` | Opens a browser session for one device, or renews it. The number stays the same; the token before stops. |
| `POST /api/v1/door/session/end` | Ends the session of one device. |
| `GET /api/v1/door/hello` | Says the company's name and version. |

All three answer 404 in a company that never joined. Wrong keys have a limit of their own.

Such a session reaches every receptionist of that company, is never an administrator, and carries a mark that says where it came from. Because of the mark, and not only because of a forwarding header, it never counts as the computer Cardea runs on. It cannot:

- add a device;
- see or add the other companies on that computer;
- open the side panel of Google Meet;
- start a Google sign-in. An approval that would start one says so in place of its button, and names the page where it works.

**Removing a device in one company.** The Devices page of a company marks these sessions. Removed there, the device stays out of that company only, until it signs in at the shared address again.

**What is written down.** The company's own record holds joining, each session opened, each one ended or removed, and leaving, with the device's number and name. It never holds a key or a token.

**Leaving.** When the key goes, every session made with it ends at once.
