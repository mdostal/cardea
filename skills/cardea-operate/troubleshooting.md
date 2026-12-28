# Troubleshoot Cardea

Read first, change second:

```json
{ "tool": "setup.overview", "arguments": {} }
```

```json
{ "tool": "doctor.run", "arguments": {} }
```

`doctor.run` lists findings as `ok`, `note`, `warn` or `fail`, and each failure names its fix. Deal with the first `fail` before the others. When a fix is a `cardea` command that changes a key, a number or an approval, give it to the person.

| What you see | What it means | What to do |
|---|---|---|
| Only four tools | The home is not prepared, or your client did not reread the list | `setup.prepare`, then list tools again or reconnect |
| `setup.prepare` is not listed | The client is connected with read scope | Reconnect with `cardea mcp --scope write` |
| `forbidden` or a tool is missing | It needs a larger scope, or is only for a person | Check the connect guide; if it is on no scope, give the person the terminal command |
| An empty install where you expected receptionists | The client reaches another folder | Compare `home` in the overview with the person's, and set `CARDEA_HOME` in the client's configuration |
| `pending_approval` | The change waits for a person | Hand over the command from the overview, then wait |
| `confirm_required` | The exact sentence is needed | Read it to the person, then send it as `confirm` |
| The approval is gone | It expired, was refused, or was applied | Read the overview; ask for the change again only if the person wants it |
| A receptionist is `blocked` | Its `reason` says why, most often a missing key | Hand over the command under `waiting_for_person` |
| `test_talk_ready` is false | No model, or its key is missing | The same |
| The test talk starts but every reply fails | The provider refuses the key, or cannot be reached | `adapters.check` for `llm`; the person enters a new key if it was refused |
| `talk.start` says it needs the service | It keeps the conversation like a call, inside the service | For a test use `try.start`, which needs no service |
| Joining a meeting says it needs the service | The service is not running | The person runs `cardea start` |
| The receptionist answers callers with nothing useful | It may not answer yet, or it knows nothing | `answers_callers` in the overview, then the settings guide |

```json
{ "tool": "adapters.check", "arguments": { "slug": "studio", "capability": "llm" } }
```

If a caller hears an answer that is not in the knowledge you added, run `doctor.fix`: it rebuilds the public knowledge from its entries.

If nothing here fits, tell the person what `doctor.run` said, word for word, and stop. Do not delete or move files in the Cardea home, and do not read its secrets file.
