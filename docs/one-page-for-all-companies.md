# One page for all your companies

Being built (epic s51, D250 to D256). Not proven live.

Every company has a Cardea of its own: its own service, folder, databases and keys (D58). A small service beside them, called the door in the code and in this document, gives your devices one address and one sign-in for all of them. It passes calls on and holds nothing of a company. A Cardea that never joined it works as before.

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
