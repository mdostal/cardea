# Receptionist names (PANT-3519)

One install often runs several receptionists for the same company. The app shows the company, and beside it each receptionist by a name and a face of its own, in every place that lists them ([Whose page it is](operator-ui.md#whose-page-it-is-pant-3817)). The short name (slug) stays what routing and commands use.

- **The usual name** is who answers and what it does: "Ada, screener". With no assistant of its own it is the job alone: "Front desk". Setup stores the job; for a receptionist made before that, it is read from the end of the short name, else it is the front desk.
- **Your own name** is at most 60 characters on one line. Change it where you choose a receptionist (press the company, or on a phone the bar under the header), in Settings under "Name", with `cardea receptionist rename <slug> [name]`, or with the operation `receptionist.rename` over the API and MCP. With no name it goes back to the usual one.
- **Two never read the same.** On a clash the job is added, then the short name. Case, spacing and letter width do not make two names different. Only the receptionists the caller may reach are compared, so a limited session is told of no other. Read all names again after a rename: another one can lose its ending.

The name is for the operator only. Callers never hear it, no prompt is built from it, and it travels as marked `untrusted` operator text. It is not the company name: a greeting, a character preview and a setup answer keep using that. `receptionist.list` gives the name with the job, the side it works for, who answers by default, whether that assistant has a still picture, and the ids of its phone lines, so a page can draw and group the list (PANT-3747). A rename needs no approval, because nothing about how the receptionist answers changes.

**Add another receptionist** in the same place opens setup at `/settings/setup/<slug>` with that receptionist's company already answered. Several companies in one install are listed under their own names. Receptionists of one install can share public knowledge (D10, D58); a company that must stay apart needs a separate install.

A backup of one receptionist does not carry its name or job. A copy of the whole install does.

## A company, or a person (PANT-4260)

A receptionist answers for a company or for a person. **Personal** is a choice of its own wherever Cardea asks for a company: in setup, when you add a company, and in Settings under "Who it answers for". A name is optional: "Personal", or "Personal: Ann Example". The menus and lists show it in that form.

- **Callers never hear the word Personal.** They hear the person's name. Without one, the greeting leaves it out ("Hello, this is Robin."), and the receptionist says it answers for a person, not a company.
- **A person is not asked for company facts.** Setup skips the website and what the company does, and the setup talk skips the questions about the business and its people.
- **Change it at any time, in both directions**, in Settings, with the command below, or with the operation `receptionist.answers_for` over the API and MCP. Callers hear the change, so it needs your approval; an API or MCP client only creates a pending one. Knowledge, contacts, calls, messages and every line you wrote yourself stay. Only the usual greeting changes with it. A line of your own that names the company still names it: read those once after a change.

```bash
cardea receptionist answers-for <slug> --personal                 # a person who gives no name
cardea receptionist answers-for <slug> "Ann Example" --personal   # a person by name
cardea receptionist answers-for <slug> "Example Studio"           # a company
```

With `--together`, every receptionist that answers for the same one now changes too, so they stay under one heading. A script gives the same form as the company: `--brand Personal` or `--brand "Personal: Ann Example"`.

## Separate Cardeas on this computer (PANT-3663, D140)

A company that must stay apart gets a Cardea of its own: its own home folder, service, port, receptionists, keys and memory (see [Two homes on one machine](where-it-runs.md#two-homes-on-one-machine)). On the computer Cardea runs on, the list of companies then has two parts:

- **Companies**: this install's, as above. Their receptionists can share public knowledge.
- **Kept apart**: the other Cardeas of this computer, each a plain link to its own page, such as `http://127.0.0.1:8762/`. Choosing one opens that Cardea in the same window. It signs a browser on this computer in by itself (D133), so no code is asked. Nothing of this install goes with you.

**Add a company, or Personal** below them asks whom the new Cardea answers for, a company by its name or a person ([Personal](#a-company-or-a-person-pant-4260)), and makes a new, empty Cardea in a folder beside this one, `cardea-<name>`. Nothing of this install is copied: no receptionist, key, token, setting or memory. Where this install runs as a user service, the new one gets a service of its own with the next free ports (8762, then 8772, and so on), and its setup page opens. Where it does not (macOS, a machine with no user manager, Cardea started in a window), the menu shows the one command to run in a terminal and the link to open once it runs. At a terminal the same is `CARDEA_HOME="$HOME/cardea-<name>" cardea setup prepare`, then `cardea where service install` with the same `CARDEA_HOME`. One is made at a time.

The list of Cardeas holds a name and a local address per install and nothing else. It is one private file of your user account, `cardea/installs.json` in `$XDG_CONFIG_HOME` (usually `$HOME/.config`), never inside any install, so a backup, a copy or a move of an install does not carry it. Each Cardea adds itself when it starts on this computer, and keeps its name current when the menu is opened.

**A Cardea that does not answer** (PANT-3702). When the list of companies opens, it shows the separate Cardeas at once and then asks each listed address whether anything answers; the list does not wait for that. One that has not answered within a second is shown with its name and "not running" instead of a link. Beside it, **Remove** asks once, "Remove … from this list?", and then takes the entry off the list. Only the entry goes: that Cardea's home folder, files and service are not touched, and it adds itself again the next time it starts. One that answers by the time you confirm stays listed, and this Cardea never lists or removes itself. Nobody needs to edit the file (D133).

The check goes only to the address on the list (`http://127.0.0.1:<port>/`), follows no redirect, and carries no token, cookie or other header of your browser; any answer at all, a redirect included, counts as running.

Who sees it: only a browser signed in on the computer and user account Cardea runs as, whose session reaches every receptionist of this install. A device signed in elsewhere, a page reached through a proxy, a session given some receptionists only, and every browser when `CARDEA_UI_SIGN_IN=code` is set see no "Kept apart" part and no "Add a company, or Personal", so they never learn that another install exists. The same rule covers the "not running" check and Remove: any other browser is told nothing and nothing is checked or removed. The API with a token and MCP have no form of any of these (`POST /api/v1/ui/installs`, `installs-route.ts`): adding a company, the check and removing an entry are excluded from them in writing (D140).
