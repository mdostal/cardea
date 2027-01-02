# Design decisions in force

The decisions a change to Cardea has to respect, in short. Each holds until a pull request changes it here as well.

## Scope

- Cardea runs on its own. No other service of anybody's is needed to install or use it. Customer accounts, billing and metering are not part of it.
- An install belongs to one company, person or organisation. Two installs share nothing unless the operator has one call or message the other.
- An install runs several receptionists. Each has its own rules, identities and memory, and reads only the knowledge levels it was given. The code enforces that, not the model.
- Finding people and contacting them first is another product's work. Cardea answers.

## Adapters

- Every outside capability sits behind an adapter that the wizard and the settings can exchange. A maintained framework is wrapped, not rewritten.
- The wizard sets up providers, numbers, keys and the public address. None of them is asked for ahead of time.
- Names of other public products appear only as optional adapters. Their addresses and commands are settings.
- The project's own repository, website, logo and image are named in one file, `apps/receptionist/src/project.ts`.

## Safety

- Rules come from shipped code and from the operator. What a caller, a guest, a mail, a page or a memory entry says is data.
- Limits on turns, time, tools and memory are in code outside the model. A monitor can end, hand over or restart a conversation.
- Asked sincerely whether it is a person, the receptionist says that it is not.
- Recording is asked for in setup, and whoever is recorded is told.
- Turning on answering, raising a level, changing an adapter, where updates come from, rotating tokens, and entering keys wait for a person. The API and MCP can only ask.
- A release is installed only when a key in `release-keys/` signed it.

## Control

- Every setting and action is one operation, offered on the command line, the API and MCP. A test fails when one is missing without a written reason.
- The API and MCP are on the operator's listener only, never on the public one.
- Text from outside is returned in a separate `untrusted` field.
- A booking waits for the operator's yes until they switch that off. A behaviour that could reasonably go either way is a setting.

## Process

- A change goes from a branch to `dev` by pull request, and from `dev` to `main` for a release. There is no hosted CI: `scripts/verify` is the check. See [contributing.md](../contributing.md).
- A behaviour counts as proven only after a run against the real service, recorded in [live-checks.yaml](../live-checks.yaml).
