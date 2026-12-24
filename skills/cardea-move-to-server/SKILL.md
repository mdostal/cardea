---
name: cardea-move-to-server
description: Keep Cardea running all the time, either as a service on this machine or by moving a receptionist to the operator's own server over SSH, through its MCP server. Use when someone wants Cardea always on, started at boot, or on a server.
---

# Keep Cardea running, or move it to a server

First find out which one the person needs. A receptionist that answers a phone or joins meetings must run all the time. A machine that is always on is enough; a server is for when there is none.

```json
{ "tool": "where.show", "arguments": {} }
```

## Rules

- A move, a rental and an update wait for a person's approval. Give them the command from `setup.overview` and wait. Never run it yourself.
- Keys never travel with a move and never go through the chat. The person types them again on the server.
- Never delete the copy on this machine until the person has heard the one on the server work.

## Always on, on this machine

Needs `cardea mcp --scope write`. Ask the person first: it makes Cardea start at boot.

```json
{ "tool": "where.service.install", "arguments": { "kind": "systemd" } }
```

If the answer names a command for the administrator, give it to the person.

## Move to the person's own server

Needs `cardea mcp --scope full`.

Check with the person:

1. `ssh <host>` works from this machine without asking for a password.
2. The server runs Linux with systemd, and has Node 24.15 or newer with npm, or Podman.
3. The receptionist held a good test talk here.

Then ask for the move:

```json
{ "tool": "where.move", "arguments": { "slug": "studio", "host": "user@server.example.org" } }
```

The answer is a `pending_approval`. The person runs the command from the overview. Cardea is then copied to the server, built and started there; this takes some minutes.

The receptionist on the server is blocked until its keys are entered there. The end of the move prints one command per key, like this one, and the person runs each:

```sh
ssh -t <host> .local/share/cardea/bin/cardea settings wizard <slug> llm
ssh -t <host> .local/share/cardea/bin/cardea doctor
```

To open its browser app, the person keeps a tunnel open and goes to `http://127.0.0.1:18752/ui/`:

```sh
ssh -N -L 18752:127.0.0.1:8752 <host>
```

You are still connected to this machine, not to the server. To work with the one on the server, the person adds a second MCP server to your client whose command is `ssh` with the arguments `<host>`, `.local/share/cardea/bin/cardea`, `mcp`, `--scope`, `write`.

## After the move

1. The person calls it or holds a test talk on the server.
2. Only one copy may answer the phone. Once the server's copy is good, the person removes this one: `cardea receptionist remove <slug> --backup-to <folder>`, which keeps a backup first.

## No server yet

`host.quote` shows prices to rent one. Renting costs money every month: the person runs `cardea host rent <slug>` with the plan and price they chose, and approves it at the terminal. Give the price per month and how to stop it (`cardea host release <service>`) before they decide.

## Updates

`update.check` says whether a newer version exists, here or on a `host`. `update.apply` (full scope) asks for it; a person approves.

```json
{ "tool": "update.check", "arguments": {} }
```
