# Receptionist names (PANT-3519)

One install often runs several receptionists for the same company. The app shows the company once, at the top, and under it each receptionist by a name of its own, in every place that lists them. The short name (slug) stays what routing and commands use.

- **The usual name** is who answers and what it does: "Ada, screener". With no assistant of its own it is the job alone: "Front desk". Setup stores the job; for a receptionist made before that, it is read from the end of the short name, else it is the front desk.
- **Your own name** is at most 60 characters on one line. Change it in the menu at the top, in Settings under "Name", with `cardea receptionist rename <slug> [name]`, or with the operation `receptionist.rename` over the API and MCP. With no name it goes back to the usual one.
- **Two never read the same.** On a clash the job is added, then the short name. Case, spacing and letter width do not make two names different. Only the receptionists the caller may reach are compared, so a limited session is told of no other. Read all names again after a rename: another one can lose its ending.

The name is for the operator only. Callers never hear it, no prompt is built from it, and it travels as marked `untrusted` operator text. It is not the company name: a greeting, a character preview and a setup answer keep using that. A rename needs no approval, because nothing about how the receptionist answers changes.

**Add another receptionist** in the same menu opens setup at `/settings/setup/<slug>` with that receptionist's company already answered. Several companies in one install are listed under their own names. Receptionists of one install can share public knowledge (D10, D58); a company that must stay apart needs a separate install.

A backup of one receptionist does not carry its name or job. A copy of the whole install does.
