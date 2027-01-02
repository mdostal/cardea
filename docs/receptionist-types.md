# Receptionist types

Cardea ships three receptionist types. A type decides both the initial defaults (`TYPE_PRESETS` in `apps/receptionist/src/settings/presets.ts`) and the runtime knowledge behaviour (`TYPE_BEHAVIOUR` in `apps/receptionist/src/types/behaviour.ts`). Settings cannot widen what a type is allowed to receive.

The setup wizard makes a `full` receptionist, which answers nobody until answering is switched on. The approval on the [Knowledge screen](knowledge.md#the-knowledge-screen) turns an `incoming-calls` receptionist into a `full` one when answering is ticked, and says so.

## Behaviour table

| Type | Knowledge behaviour | What it can say | What it cannot say |
| --- | --- | --- | --- |
| `incoming-calls` | `none` | Screens callers, forwards to a configured target, or takes a message. | Never receives any knowledge part, whatever the stored settings say. `settings.rules.set answers` is refused for this type; the wizard shows no `answers` or `accounts` step. |
| `full` | `public` | Screens callers and, when `level: responding`, `may_respond: true`, and `response_rules.answers` are set, answers questions from public operator knowledge ([response-rules.md](response-rules.md)). | Never reads private knowledge or per-caller account records. |
| `internal-call-centre` | `account` | Answers a caller from their own account records listed in `response_rules.accounts.keys`, when the channel adapter provides assurance at or above `min_assurance`. May also answer from public knowledge if `response_rules.answers` is set. | Never reads keys outside `response_rules.accounts.keys`, never reads another contact's records, and never discusses account details when assurance is below `min_assurance`. |

## Account answers and assurance

An `internal-call-centre` receptionist reads account records through `apps/receptionist/src/answers/accounts-provider.ts`:

- Contact identity and assurance (`claimed`, `carrier_attested`, `verified`) come **only** from the channel adapter, never from what the caller says.
- `min_assurance: carrier_attested` (default) means the carrier vouches for the calling number, **not** for who is holding the phone. Only list keys in `response_rules.accounts.keys` that you would share with anyone calling from that number.
- `min_assurance: verified` means account answers are **off**, because no channel can produce `verified` assurance until in-call verification exists. `cardea settings rules show <slug>` states this explicitly.
- When assurance is below `min_assurance`, no account data is read and a `system_notice` tells the model not to discuss account details and to offer a message instead.
- Values are rendered as text, capped at 200 characters each and 2,000 characters in total.

Creating `response_rules.accounts`, adding a key, or lowering `min_assurance` (`verified` to `carrier_attested`) are approval-required operations (D41): over the API and MCP they create a pending approval. Removing a key or raising the floor are confirmed operations.

## Setting up `internal-call-centre` with `memory.mcp`

1. Run the setup wizard and choose `internal-call-centre`. The memory step offers external adapters (such as `memory.mcp`) first, and the `accounts` step collects `min_assurance` and the allowed keys.
2. Enable responding and configure the allowed account keys:
   ```sh
   cardea settings set desk level responding
   cardea settings set desk response_rules.may_respond true
   cardea settings rules set desk accounts --min-assurance carrier_attested --fields plan,renewal_date
   ```
3. Load account records through Cardea's operator commands (never by writing directly to the external store, because records are keyed by Cardea's salted `contactIdFor` id):
   ```sh
   cardea memory account set desk --phone +13035550101 plan "Pro Annual"
   cardea memory account import desk accounts.csv --dry-run
   cardea memory account import desk accounts.csv
   cardea memory account show desk --phone +13035550101
   ```
   `memory.account.show` requires `read_sensitive` and returns values in the `untrusted` field. `memory.account.set` and `memory.account.import` require `write` and are approval-required over the API and MCP.
