# Adapters

Every external capability in Cardea (phone numbers, channels, speech, the LLM, memory, the calendar) sits behind an adapter written against the types in `packages/conversation` (R0.14). This document states the contract an adapter author writes against, and its limits.

The first part is the mechanism: the capabilities, the descriptor, the scope and its secrets, the lifetime rule, side-by-side adapters, where adapters live, the limits, the conformance harness, the conversation-safety contract, contact assurance and the no-tools invariant. The second part is one section per adapter or adapter family. Everything here describes the code as it is. What is not built is marked "planned" or "not in this version".

## Capabilities

A capability is one kind of outside service. The engine (`packages/conversation/src/capabilities/ids.ts`) declares five and the application (`apps/receptionist/src/capabilities.ts`) declares the rest.

| Id | Declared by | What it is | Adapters in this build |
| --- | --- | --- | --- |
| `secrets` | engine | Where adapter secrets are kept. | `secrets.local` |
| `memory` | engine | What a receptionist remembers about a contact. | `memory.builtin`, `memory.mcp` |
| `llm` | engine | The model that decides each reply. | `llm.openai`, `llm.anthropic`, `llm.google`, `llm.openai-compatible` |
| `stt` | engine | Streaming speech to text. | `stt.deepgram`, `stt.google` |
| `tts` | engine | Text to speech, as finished audio or as it is made. | `tts.openai`, `tts.google`, `tts.xai` |
| `channel` | application | How a conversation reaches the other party. | `channel.phone-twilio`, `channel.meet-browser`, `channel.meet-hosted` (both meetings only), and text channels such as `channel.slack` and `channel.a2a` (see [channels.md](channels.md)) |
| `numbers` | application | Searching for, buying and binding phone numbers at a carrier. | `numbers.twilio` |
| `voice_runtime` | application | The runtime that turns a live call into engine turns. | `voice_runtime.carrier_speech`, `voice_runtime.livekit`, `voice_runtime.gemini_live`, `voice_runtime.xai_live` |
| `calendar` | application | Reading a calendar (see [calendar.md](calendar.md)). | `calendar.calcom`, `calendar.calendly`, `calendar.ics-feed`, `calendar.caldav`, `calendar.google` |
| `booking` | application | Free times and booking one (see [booking.md](booking.md)). Separate from `calendar`, which never writes. | `booking.calcom`, `booking.calendly`, `booking.google` |
| `email` | application | Sending and reading mail. | none |
| `translation` | application | Translating what is said, for the operator or the other party. | `translation.llm` |
| `room_sound` | application | A quiet looping room sound under the voice (see [room-sound.md](room-sound.md)). | `room_sound.clips` |
| `lookup` | application | Public facts about a company heard in a meeting, for the [call screen](operator-ui.md#call-screen)'s Research panel. Only the host leaves the install. When none is chosen the receptionist uses `lookup.homepage` (proposed D125 (5)). | `lookup.homepage` (the company's own HTTPS homepage: one request, no redirect, its description quoted, no model), `lookup.none` (looks nothing up); `lookup.search` is planned (PANT-3341) |
| `host` | application | Install-level server rental and release with terminal approval. | `host.ovh-us`, `host.hetzner`, `host.ionos`, `host.vultr`, `host.digitalocean` (see [Where it runs](where-it-runs.md)) |
| `storage` | application | Install-level file store for recordings, exports and backups. | `storage.local`, `storage.folder`, `storage.restic` (encrypted off-site backups, see [restore-drill.md](restore-drill.md)) |
| `contacts_sink` | application | Where the people a receptionist meets are offered (a contact book). Skipping this step selects `contacts_sink.none`, which keeps nothing. See [Contacts sink](#contacts-sink-contacts_sink). | `contacts_sink.none`, `contacts_sink.rolodex`, `contacts_sink.gigradar` |
| `crm` | application | Read-only: a pipeline the operator already keeps suggests a rating and an outcome for each booking and mail thread, as one capped source of the value rating. Skipping this step selects `crm.none`, which asks nothing. See [CRM](#crm-crm). | `crm.none`, `crm.gigradar` |
| `twin` | application | Off unless chosen: before the receptionist says anything about the owner, it asks the owner's own twin what may be said. Skipping this step selects `twin.none`, which asks nothing. See [Twin](#twin-twin). | `twin.none`, `twin.sosia` |
| `phone_agent` | application | A voice agent another company runs on a number, with Cardea writing its instructions and answering its questions (see [phone.md](phone.md#hosted-voice-agents-phone_agent-s28-phone-agent-proposed-d139)). Optional, no default. | `phone_agent.retell`, `phone_agent.plivo` |

- `channel` is one capability with two kinds, `message` (threaded text) and `live` (two-way audio). The kind and the features (`text`, `audio`, `dtmf`, `threads`, `can_join_meeting`) are the `ChannelTraits` of a channel adapter.
- The `message` kind, its contract for text platforms, the text session runner and its limits are in [channels.md](channels.md).
- The ids `calls` and `meetings` do not exist. A phone call and a meeting are both a `channel` of kind `live`.
- **Planned adapters (D90).** Every option a study recommends gets an adapter. Until it is built it is listed as planned wherever adapters are chosen (the wizard, settings, `cardea adapters list`, the API and MCP): greyed, with its ticket, and it cannot be chosen. Building the adapter removes its planned entry in the same change. The list (PANT-3021) holds the server providers for `host`. Every carrier the study recommends is built: Plivo, Twilio, SignalWire, Telnyx, Bandwidth, Sinch and the SIP trunk ([research/carriers.md](research/carriers.md)).
- **`host` is install-level (D91).** "Where it runs" offers "rent a server for me" next to this machine and the operator's own server. Each rent, resize or release spends money, so an API or MCP call only creates a pending approval (D41). The hosted product in its own repository (D89) may drive the same adapters for its fleet; Cardea takes no code from it.
- The ids are fixed. One is never renamed.
- Registered is not the same as in use. A receptionist uses an adapter only after someone chooses it in setup or settings; until then only `secrets.local`, which is always the `secrets` adapter, and the memory adapter of its type are in use. `cardea adapters list` gives the command that chooses each one: `settings wizard` for most, `channels connect` for a text channel, `meetings joiners add` for an adapter that only joins meetings by their link. A new adapter gets its command from these rules (`apps/receptionist/src/core/adapter-choice.ts`); nothing has to be added for it.

## The descriptor

An adapter is one `AdapterDescriptor` object (`packages/conversation/src/capabilities/descriptor.ts`).

| Field | Meaning |
| --- | --- |
| `descriptorVersion` | Always `1`. |
| `id` | `<capability>.<name>`, unique in the build. |
| `capability` | One of the eleven ids. |
| `title`, `summary` | Shown by `cardea adapters list` and `cardea adapters show`. |
| `firstParty` | A `secrets` adapter must be first-party. So must an adapter that sets `needsStorage`. |
| `needsStorage` | Optional. Asks for key-value storage on the scope. No storage is wired in this version: the application refuses to start an adapter that sets it. |
| `routes` | Optional list of `RouteTemplate` (`kind` `http` or `ws`, `method`, `pathSuffix`, `rawBody`). Types only, see below. |
| `settingsVersion` | A number that rises when the settings shape changes. |
| `settingsSchema` | A strict Zod object. The resolver parses the settings with it before `create`. |
| `secrets` | The secrets the adapter uses, each with `name`, `purpose`, `required` and an optional `receptionistOnly`. |
| `wizardSteps` | At least one step. An adapter with nothing to ask still has one informational step. |
| `doctor(ctx)` | Returns findings (`ok`, `note`, `warn`, `fail`). It gets a read-only `DoctorContext`: it can ask whether a declared secret is set, never read its value. It must not use the network. |
| `create(scope, settings)` | Returns the adapter's instance for one receptionist. |

The registry (`createRegistry` in `packages/conversation/src/capabilities/registry.ts`) checks every descriptor when the composition root builds it and throws, naming the adapter, when one breaks a rule:

- `descriptorVersion` is not `1`;
- the capability is not one of the declared ids;
- the id does not start with `<capability>.`, or repeats an earlier id;
- `routes` is set;
- a `secrets` adapter, or one that sets `needsStorage`, is not first-party;
- `settingsSchema` is not a strict Zod object;
- a secret is named `OPERATOR_TOKEN`;
- there is no wizard step, no `doctor` or no `create`.

**Route templates are types only.** A `RouteTemplate` says what an adapter would ask the core to mount. The registry rejects any descriptor that sets `routes`, with "routes not supported in this version". No adapter in the build sets it, and nothing mounts a route for an adapter. The rule for the version that does: core mounts adapter routes; the public module never sees adapters. An adapter will get its requests from the core and will never register a route itself. Mounting is planned for the public endpoint work (see the gap list of the paper adapter).

**Two things the descriptor does not carry.** It has no field for `ChannelTraits`, and `create` returns `unknown`, so the shape of an instance is not in the engine's types. The application's own contracts fill this in for its capabilities (`apps/receptionist/src/contracts/`: `ChannelAdapterBase` with `traits`, `NumbersAdapter`, `VoiceRuntimeAdapter`); the model port `LlmAdapter` is in the engine.

## Scope, secrets and the key grammar

**The scope.** `create` gets a `Scope` (`packages/conversation/src/capabilities/scope.ts`): the handle of one adapter in one receptionist.

- `id` is the receptionist's slug and `displayName` its brand.
- `dir` is the adapter's own directory, `<home>/receptionists/<slug>/adapters/<adapter-id>`. It is created with mode 0700, and a symlink anywhere on the way is refused.
- `secrets` is a `ScopedSecrets` handle with `get`, `set` and `delete`.
- `storage` exists only for an adapter that sets `needsStorage`, which the application does not support in this version.

The scope, its `secrets` and the doctor context are frozen objects without a prototype, made of closures. They offer no list method, no registry, no resolver and no other receptionist. This keeps honest code from reaching another receptionist by accident. It does not confine hostile code (see Limits).

**Declared names only.** An adapter reaches only the secret names in its own descriptor. A call with any other name is refused before the backend is touched, and the refusal names the adapter and the rule, never a value. The name `OPERATOR_TOKEN` is reserved: no adapter may declare, read, set or delete it. Values travel as `Secret`, which prints as `[redacted]`; `reveal()` is the only way to read one. `set` refuses a value that holds a line break, a NUL, `=` or `/`.

**The key grammar.** A secret key is `<scope>/<adapter-id>/<NAME>` (`packages/conversation/src/capabilities/secret-keys.ts`).

- The scope is a receptionist slug (`[a-z0-9-]`, 1 to 32 characters, no leading hyphen) or the reserved `_install`. A slug holds no underscore, so `_install` cannot be a slug.
- The adapter id matches `[a-z]+\.[a-z0-9-]+`.
- The name matches `[A-Z][A-Z0-9]*(_[A-Z0-9]+)*`: upper case, single underscores, none at the end.

**The encoding.** The environment variable name, which is also the line name in `secrets.env`, is `CARDEA_SECRET__<scope>__<adapter>__<NAME>`. In the scope and the adapter id, `-` is written `_H`, `.` is written `_P`, `_install` is written `_X`, and every other character is upper-cased. The name is kept as it is. Two different keys never give the same variable name, and only the one canonical name decodes back to a key.

| Key | Variable name |
| --- | --- |
| `studio/llm.openai/API_KEY` | `CARDEA_SECRET__STUDIO__LLM_POPENAI__API_KEY` |
| `front-desk/numbers.twilio/AUTH_TOKEN` | `CARDEA_SECRET__FRONT_HDESK__NUMBERS_PTWILIO__AUTH_TOKEN` |
| `_install/llm.openai/API_KEY` | `CARDEA_SECRET___X__LLM_POPENAI__API_KEY` |

**The install default and `receptionistOnly`.** `get` reads the receptionist's own key first. When there is none, it reads the same name under the `_install` scope, the install default, so one key can serve every receptionist. A declaration with `receptionistOnly: true` never falls back: that secret must be set for the receptionist itself. `set` and `delete` act on the receptionist's own key only. The adapter doctor lists each use of an install default as a note, per adapter and name. `cardea adapters check` prints it; the `cardea doctor` command that will print it for every receptionist is planned, and its adapter part is `createAdapterMechanism().doctor(home)` in `apps/receptionist/src/core/main.ts`.

**Where values come from.** `secrets.local` (`apps/receptionist/src/adapters/secrets-local.ts`) is the only `secrets` adapter, and no command or setting changes that. It reads a key from, in order: the environment variable with the encoded name; the file named by the same variable with the suffix `_FILE`; the line of that name in `secrets.env` directly under the instance home. A file it reads must be mode 0600 or tighter; a looser file is refused with a message that names the fix. `set` and `delete` change only lines of `secrets.env`, through a 0600 temporary file and a rename. A value given through the environment or a `_FILE` variable hides the line in `secrets.env` and is not changed by `set` or `delete`.

**A known gap.** `voice_runtime.carrier_speech` does not match the adapter-id grammar, which allows no underscore. The registry accepts it, and it declares no secret. It cannot be given a scope, a scope directory or a secret key until the grammar or the id changes.

## Lifetime: one instance per receptionist and revision

The resolver (`createResolver` in `packages/conversation/src/capabilities/resolver.ts`) turns "this receptionist needs this capability" into an instance.

- **One singleton instance.** `create` is called once per receptionist, adapter and settings revision. The result is reused for every later request, and concurrent requests share one `create`. Two receptionists never share an instance.
- **A new revision.** When the configuration reports a new revision, new work goes to a new instance. The old one is dropped and its `dispose()` is called, without waiting for it.
- **`dispose()` must drain.** The instance owns its live sessions. `dispose()` stops taking new work and resolves only after the last open session has ended. The resolver relies on this and never cuts a live session. The resolver's own `dispose()`, called when an instance home is closed, waits for every instance. A `dispose()` that fails is reported to the logger and breaks nothing else.
- **Unavailable is a result, not a throw.** No configuration, an unregistered adapter, settings that fail the schema, or a `create` that throws all give `{ ok: false, reason }`. A failure is not cached: the next request tries again.

The drain rule is a rule for the adapter author, not a type: an instance without a `dispose()` is accepted. The conformance harness disposes every instance it creates, and `drainingAdapter` in `@cardea/conversation/testing` shows an instance that drains.

In this version the only resolved capability is `secrets`, with a fixed revision.

## Side-by-side adapters and the selection hook

Several adapters of one capability can be registered at once; the build has four for `llm`. Which one a receptionist uses is its configured adapter.

The resolver also takes the adapters a receptionist has configured side by side with the active one (`sideBySide` in `ResolverChoice`) and a selection hook, `AdapterSelector` (D34). The hook is called for a request that names a session. It sees ids only (the receptionist, the capability, the session), never anything the other party said, so a caller cannot steer it. It may pick the configured adapter or one configured side by side. Anything else, or a hook that throws, falls back to the configured adapter. An adapter that is not selected is never created and never gets a scope or its secrets.

The hook is reserved. The application passes no selector, and this version's adapter choice sets no side-by-side adapters, so the configured adapter is always used. Each selection for a session is still written to that receptionist's `audit_log` as an `adapter_selected` row with the session id and the adapter id.

## Planned adapters

Every option a study recommends gets an adapter. Until it is built, the menus show it greyed as "planned" with the ticket that builds it, and nothing can choose it. The list is `apps/receptionist/src/adapters/planned.ts`; it holds plain data (`id`, `capability`, a plain `label`, a one-line `about` and the build `ticket`) and is a different type from `AdapterDescriptor`: a planned entry has no `create`, no settings and no steps, so the registry cannot hold one and no receptionist can be handed one.

| What | Planned entries |
|---|---|
| Phone carriers (`numbers`, from `docs/research/carriers.md`) | Buying a SIP trunk number from setup, per company |
| Servers to rent (`host`) | Netcup (PANT-3028), Contabo (PANT-3030) |

- **`adapters list`** (CLI, API and MCP) lists them after the built adapters of their capability with the state `planned`, the `ticket` and the `about` line, and no `choose` command. OVH US, Hetzner, IONOS, Vultr and DigitalOcean are selectable under `host`. The other server providers remain planned. `adapters show` of a planned id says it is planned and names the ticket.
- **The terminal wizard** lists them after the built choices, dimmed with "planned" and their ticket, unnumbered and skipped by the cursor. Typing one is refused with its ticket. Planned carriers follow Plivo and Twilio in "Carrier"; planned servers follow "A server of yours" in "Where Cardea runs".
- **The operator UI** shows them after the built choices of the same fields, greyed, with `aria-disabled` and no way to select them, and the ticket beside each. Their words are text, never markup.
- **Refused by id.** An answers file or `--answers` run, a typed answer and `cardea settings adapter` that name a planned id (`numbers.sip-trunk`, or `sip-trunk` for the carrier field) are refused with "<label> is planned, not built yet (<ticket>)"; over the API and MCP the input is refused before an approval is created, and nothing is created or changed.
- **Building one.** When its ticket lands, the same PR deletes the entry from `planned.ts`, registers the real descriptor in `adapters/index.ts` and gives it its words in `labels.ts`. `test/adapters/planned.test.ts` fails when a planned id is also registered, so the entry cannot be forgotten.

## Where adapters live

- An adapter lives in this repository, under `apps/receptionist/src/adapters/`.
- The adapters of a build are one static list, `ADAPTERS` in `apps/receptionist/src/adapters/index.ts`. To add an adapter, import its descriptor there and name it in the list.
- `apps/receptionist/src/core/main.ts` is the composition root. It builds the registry from `ADAPTERS` and the registered capability ids, and one resolver per opened instance home. No other module builds either.
- An adapter does not import the core, the HTTP layer, the CLI, the home or the store, and it never sees the registry or the resolver. The one written exception is `secrets.local`, which opens its temporary file with the private mode from `home/guards`.
- The test-only adapters (`toyAdapter`, `secretBearingAdapter`, `failingAdapter`, `drainingAdapter`) are in `@cardea/conversation/testing`. The application registers none of them.
- Wrap an existing framework behind an adapter before building one. `.pHive/epics/cardea-s0-foundation/docs/reuse-brief.md` records what is reused and what was rejected.

## Limits

These are the limits of the mechanism. They are stated plainly so that nobody relies on more than is there, and docs-check (`scripts/docs-check.mjs`) fails if the wording of one is edited out.

- **Adapters are trusted in-process code.** An adapter runs in the Cardea process with the full rights of that process. It can read any file the process can, the whole environment and the network. The scoped handle limits what an adapter is given, not what it can take.
- **There are no adapters outside this repository.** There is no plugin package, no plugin directory and no adapter from a third party. An adapter is reviewed and merged like any other code here. `firstParty` is a field of the descriptor (`numbers.twilio` sets it to `false`, the others to `true`). It gates the `secrets` capability and `needsStorage`. It does not mean the code comes from anywhere else.
- **There is no dynamic loading.** Adapters are imported statically and named in `ADAPTERS`. Nothing under `apps/receptionist/src` finds adapters by listing a directory, loads a module by a computed path or reads an adapter location from the environment. The only `import(` calls are in the CLI entry, which checks the Node version first; their paths are string literals and none is an adapter.
- **The boundary tests are lint, not a sandbox.** `apps/receptionist/test/boundary/adapter-imports.test.ts` and `no-dynamic-loading.test.ts`, and `packages/conversation/test/boundary.test.ts` for the engine, read the source with the TypeScript compiler API. They catch an honest mistake at review time. They do not run at run time and they do not stop code that sets out to get around them: a dependency or a prototype trick can still reach the host.
- **Core mounts adapter routes; the public module never sees adapters.** This is the rule for adapter routes. Today it holds because no route is mounted at all: the registry rejects `routes`, and the application has no public listener module (`src/public/` or `src/http/public*`) yet.
- **Deleting a secret is not secure erase.** `delete` removes the line from `secrets.env` by writing a new file and renaming it over the old one. The old bytes are not overwritten. They can remain on the disk, in a file-system snapshot, in a backup, and in the memory of a running process. A value that also comes from the environment or a `_FILE` variable is still read after the delete. An adapter's directory is not removed either. If a secret may have leaked, rotate it at the provider.
- **Secrets are unencrypted at rest.** Mode 0600 on `secrets.env` and on a `_FILE` file protects against other local users only. It does not protect against root, against anyone who can run code as the same user, or against a copy of the disk. A secret passed as an environment variable can be read from `/proc/<pid>/environ` by the same user and by root, and it is shown by `docker inspect` when it is set on a container.

## Worked example: an adapter with a wizard step

`secretBearingAdapter` in `@cardea/conversation/testing` (`packages/conversation/src/testing/test-adapters.ts`) is the engine's test adapter for a toy capability (`toy`). It shows every field an adapter provides so the setup wizard and `cardea settings wizard <slug> <capability>` can configure it without any capability-specific code in the wizard:

```ts
import { toyAdapter, type SecretBearingInstance } from '@cardea/conversation/testing';
import { z } from 'zod';

export const exampleToyAdapter = toyAdapter('toy.secret', {
  needsStorage: true,
  settingsVersion: 2,
  settingsSchema: z.object({ greeting: z.string() }).strict(),
  secrets: [{ name: 'API_KEY', purpose: 'Signs requests to the toy service.', required: true }],
  wizardSteps: [
    {
      id: 'toy-secret',
      title: 'Toy service',
      fields: [
        { name: 'greeting', label: 'Greeting', kind: 'text', required: true },
        { name: 'API_KEY', label: 'API key', kind: 'secret', required: true },
      ],
    },
  ],
  doctor: async (ctx) =>
    (await ctx.hasSecret('API_KEY'))
      ? [{ level: 'ok', message: 'API_KEY is set' }]
      : [{ level: 'fail', message: 'API_KEY is not set', fix: `cardea settings wizard ${ctx.scopeId} toy` }],
  create: async (scope, settings): Promise<SecretBearingInstance> => {
    const key = await scope.secrets.get('API_KEY');
    return { scopeId: scope.id, greeting: (settings as { greeting: string }).greeting, hasKey: key !== undefined };
  },
});
```

When an adapter like this is registered in `ADAPTERS`, the wizard automatically adds a step to choose the adapter for its capability and then renders each step in `wizardSteps`. Plain fields (`kind: 'text'`, `'choice'`, `'boolean'`) are validated against `settingsSchema` and written to the receptionist's settings; `kind: 'secret'` fields are prompted without echo (or read from a `*_FILE` reference in an answers file) and stored only in `secrets.env` (mode `0600`).

## Conformance suites

Every adapter of one capability must pass the same suite. `defineConformance` in `@cardea/conversation/testing` (`packages/conversation/src/testing/conformance.ts`) builds one. It imports no test framework: the caller passes `describe`, `it` and `expect` in, so the `vitest` module works as it is.

```ts
// test/conformance/greeter.suite.ts: the one suite every adapter of the capability passes.
import { defineConformance, type Harness } from '@cardea/conversation/testing';
import type { expect } from 'vitest';

export const greeterConformance = defineConformance('greeter', (adapter, h: Harness<typeof expect>) => {
  h.it('greets by name', async () => {
    const greeter = (await adapter()) as Greeter;     // a fresh instance, disposed when the test ends
    h.expect(await greeter.greet('Ada')).toContain('Ada');
  });
});

// test/adapters/greeters.test.ts: run it against each adapter.
import * as vitest from 'vitest';
for (const greeter of [plainGreeter, politeGreeter]) {
  greeterConformance({ id: greeter.id, create: () => greeter.create(scope, {}) }, vitest);
}
```

(`greeter` is a made-up capability for the example, not one of the ten.)

- The runner opens one `describe` per adapter, named `<capability> conformance: <adapter id>`, so a failing adapter fails only its own tests.
- Call `adapter()` inside a test, never in the `describe` body. Each call creates a fresh instance. When the test ends, pass or fail, every instance it created that has a `dispose()` is disposed, which exercises the drain rule.
- A last test, `disposes cleanly`, calls the optional `dispose` of the adapter under test once.
- Do not run the tests of a suite concurrently: instances are tracked against the running test.
- Write the suite against the capability's contract, not against one provider. Run it against a fake as well as the real adapter, so the suite is proven before a second provider exists.

The suites today: `contacts_sink`, `storage`, `numbers` and `voice_runtime` in `apps/receptionist/test/conformance/`, `tts` (`ttsConformance`, run on every `tts` adapter: `tts.openai`, `tts.google`, `tts.elevenlabs`, `tts.deepgram`, `tts.cartesia` and `tts.openai-compatible`), `phone_agent` (`apps/receptionist/test/conformance/phone-agent.suite.ts`, run on `phone_agent.retell` against a fake Retell server, on `phone_agent.plivo` against a fake Plivo server and on a scripted adapter), `llm` in `apps/receptionist/test/support/mock-model.ts`, and `memory` (`memoryConformance`) in the engine's testing entry. They run from `apps/receptionist/test/adapters/*/conformance.test.ts`. `testScope` and `spySecrets` in the testing entry give a suite a scope without a home.

## Conversation safety

The receptionist takes no overrides from the other party, leaks nothing beyond its own receptionist's memory and knowledge, and cannot be looped (D38). The contract has three layers. Its types are in `packages/conversation/src/safety-types.ts` and `rules.ts`.

1. **Fixed rules the other party cannot change.** Rules reach the model only as `TrustedRules`, which only a `RulesProvider` can make, from shipped code and operator settings. Everything else (what the other party says, memory, tool results) is a content part tagged with its origin, and no origin is a rule.
2. **Hard limits in code, outside the model.** `ConversationLimits` are required and finite, and tool access is off by default (`maxToolCalls` is 0). An `OutputGuard` sees a reply before it leaves the engine. A forward goes only to a target id the operator configured, never to a number the model supplies. `terminate` is the kill path: idempotent, and complete within 500 ms.
3. **A monitor.** `ConversationMonitor` watches a live conversation from outside the model and may end it, hand it off or restart it.

What is built: the types, and the engine's turn loop, which counts the limits, runs the guard and consults a monitor when one is configured (`packages/conversation/README.md`, "Turn loop"). What is not built: no monitor implementation ships, only the port. The adversarial catalogue of 37 cases is a document (`docs/research/conversation-safety-test-catalogue.md`), not a test suite. A monitor, and that catalogue run as a standing suite against every voice runtime and model combination, are planned as acceptance conditions of the conversation epic. An adapter must not weaken any of the three layers: it never writes rules, never raises contact assurance from content (next section), and a `voice_runtime` adapter must provide `terminate`.

## Contact assurance

A `ContactRef` names the other party in a conversation and carries `assurance`: how sure Cardea is about who that party is.

- `claimed`: the party said who they are, or the channel offers nothing better. This is the floor.
- `carrier_attested`: the carrier vouched for the caller's number (for example a STIR/SHAKEN "A" attestation).
- `verified`: the party proved who they are through a step the channel adapter ran, such as a one-time code to a known address.

The rule: only the channel adapter sets `assurance`, never the model. It is set once, when the adapter builds the `ContactRef` from what the channel itself reports, and it is read-only after that. Nothing the other party says, no memory entry and no tool result can raise it: those arrive as origin-tagged content parts (`party`, `memory`, `tool`), and the engine exports no function that turns content into a `ContactRef` or changes its assurance.

Anything private, such as a contact's own records or a forward to a personal number, needs at least `carrier_attested`. A `claimed` contact gets only what the receptionist would tell anyone.

## No-tools invariant

A model call that carries untrusted text offers the model no tools. Untrusted text is anything Cardea did not write itself or get from the operator's settings: what the other party said, a transcript, a call summary, a memory value, a tool result, a scraped page.

- The engine exports the marker type `NoToolsMarker` (`{ readonly __noTools: true }`, defined in `packages/conversation/src/trust/no-tools.ts`). `LlmRequest.noTools` is a required field of that type, so a call site cannot leave it out, and an `llm` adapter that receives it must send the provider no tool and no tool choice.
- The turn loop sets the marker on every model call, and `ConversationLimits.maxToolCalls` defaults to 0.
- What comes out of memory is data. Every value read for a conversation reaches the model as an `origin: "memory"` context part, whatever its provenance (`operator`, `transcript`, `summary` or `external`), and never as part of the fixed rules. A stored sentence that reads like an instruction is still only text the model was shown.
- The model cannot write memory. The turn loop holds a read-only view (`ConversationMemory`, which has `get` and nothing else); only post-call code and the operator hold a handle with `put`.

An adapter that needs the model to act (to book, to forward, to look something up) does not get a tool. The model returns a decision as structured output, and code outside the model checks it and carries it out.

## Settings

Each receptionist owns one settings document in its own SQLite database (`apps/receptionist/src/settings/schema.ts`, stored in `cardea.db`): its `type`, `level` (`basic` or `responding`), `response_rules` (including `may_respond`), the reserved `recording` and `safety` blocks, and the chosen adapter and adapter settings for each capability (`adapters`).

- **Presets and seeding.** A new receptionist is seeded from its type preset (`incoming-calls`, `full` or `internal-call-centre` in `apps/receptionist/src/settings/presets.ts`). Whatever the type, `may_respond` starts as `false`. `memory` defaults to `memory.builtin` (except `internal-call-centre`, which leaves it unset until chosen) and every other capability starts as `null`. Seeded groups are audited as `seeded`.
- **Protected `recording` and `safety` blocks.** The `recording` block (`audio_default`, `per_call_override`, `announce`) has no silent default for `audio_default` (`null` until chosen), and `announce` cannot be `false` while `audio_default` is `true`. The `safety` block (`rules_version`, `operator_segments`) pairs a shipped version of `FIXED_RULES` (`packages/conversation/src/trust/rules-default.ts`) with operator segments; `composeRules` computes the SHA-256 `rules_hash` audited before and after any change, never the rule text. Changing either block is a protected, audited change that requires typed confirmation at the CLI.
- **Retention.** The optional `retention` block (`transcripts_days`, `contacts_days`, `recordings_days`; 1 to 3650 days, or `keep`) is unset by default, which keeps everything. Setting a period is confirmed at the CLI and approval-required over the API and MCP. See [data-handling.md](data-handling.md).
- **No write path from the engine.** Only the application's settings module writes settings. Boundary tests (`no-settings-write-from-engine.test.ts`, `no-operations-from-model.test.ts`) verify that neither the engine (`packages/conversation`) nor any visitor-facing model path can import `settings/`, `operations/` or `control/`.
- **Deep thinker.** The optional `brain` block (`mode`, `model`, `timeout_ms`, `max_thoughts`; PANT-2904, D134) names the stronger model behind the front one. With nothing set it is the stronger model of the front adapter's own company (`adapters/llm/deep.ts`), and none when there is none; `brain.mode` `quick` turns it off. A plain name is another model of the receptionist's own `llm` adapter: the engine asks for it with `LlmAdapter.withModel(model)`, which the AI SDK adapters implement with the same provider, key and endpoint. `llm.<adapter>/<model>` opens another adapter of the build with its own stored key; without that key the front works alone, and `settings.thinking` says so. Both keys are protected, like choosing an adapter (D41). See [screening.md](screening.md#thinking-in-the-background).
- **Judge.** The optional `judge.model` (PANT-3286) is off until it is set, and scores finished calls when the operator asks ([scorecard](scorecard.md)). A plain name is another model of the receptionist's own `llm` adapter, through the same `withModel`; `llm.<adapter>/<model>` opens another adapter of the build with its own stored key. It is never the model that spoke on the call.
- **Revision tracking.** Every settings change increments `meta.settings_revision` in that receptionist's `cardea.db` and writes one typed row to `audit_log` with no setting values or secrets. A running service reads the settings and `settings_revision` on each request, so CLI changes take effect without a restart.

## Recommended stack

The wizard's fifth choice, **How it is built**, groups the technical pieces under a receptionist. The recommended adapter for each piece is set in one place, `STACK_GROUPS` in `apps/receptionist/src/adapters/stack.ts`. The wizard, `cardea wizard stack`, the answers file's `stack: recommended` and this table all read it. A test (`wizard-stack-docs.test.ts`) keeps this table in step with it.

| Group | Piece | Recommended | Why |
|---|---|---|---|
| Voice | Voice runtime | `voice_runtime.carrier_speech` (phone only) | On a phone number the carrier hears and speaks for the receptionist, with nothing to run on this machine. Without a phone number, no voice runtime is recommended. |
| Voice | Speech to text | none | The voice runtime turns the caller’s speech into text itself, except on Plivo lines where setup recommends `stt.deepgram`. |
| Voice | Text to speech | none | The voice runtime speaks the replies itself; on a Plivo line a voice set here speaks them instead. |
| Thinking | Conversation model | `llm.google` | Gemini Flash is fast and has the lowest cost per call of the hosted models. |
| Remembering | Memory | `memory.builtin` | Kept in the receptionist's own file, with nothing else to install. |
| Remembering | Embeddings | none | Built-in memory finds its cards with its own search, so no embeddings are needed. |
| Storing | Storage | `storage.local` | Backups, exports and recordings stay in the Cardea home on this machine. |

Under the recommended set, a piece that needs a key is never set without asking. The model stays unset until **Where it runs** or `cardea settings wizard <slug> llm` sets it. The cost and speed notes beside each adapter are in `ADAPTER_NOTES` in the same file. They are qualitative; the providers' own pages hold the prices. Pairs that cannot run together are listed in `STACK_CONFLICTS` there. The wizard refuses them with the reason and keeps the earlier choice. It also refuses a piece that copies the key of an adapter other than the one chosen, such as LiveKit copying the OpenAI model key while another model is chosen.

## The memory contract

The `memory` capability contract (`MemoryCapability` in `packages/conversation/src/memory/contract.ts`) and the built-in adapter (`memory.builtin`) live in the engine (`packages/conversation`), while the SQLite-backed `ScopeStorage` over `adapter_kv` lives in the application (`apps/receptionist/src/store/storage.ts`).

- **Keyed on contact and receptionist, never on a channel session id (D32).** Every record is scoped to one receptionist and, when about a person, keyed on `ContactRef`. No method on `MemoryCapability` accepts or stores a channel session id, so the same contact reached across different channels or sessions shares one memory.
- **Private by default and assurance-gated.** `visibility` defaults to `private`, and any missing or tampered visibility is treated as `private`. Private records about a contact require `contact.assurance` of at least `carrier_attested` (`carrier_attested` or `verified`); a `claimed` contact is refused (`MemoryRefusedError` on `put`, `undefined` on `get`). Operator-side writes via `putForContact(contactId, key, value)` stamp provenance `operator` without a caller assurance check on write, while reads through `get(key, { contact })` remain assurance-gated.
- **Provenance and namespacing.** `provenance` defaults to `external` (`operator`, `transcript`, `summary`, `external`); transcript and summary entries always reach the model as `origin: "memory"` data and never as `TrustedRules`. On the knowledge graph, provenance is never supplied by the caller: `graph(writer)` takes a writer role (`operator`, `import`, or `system`) and stamps `operator`, `external`, or `summary`. `ScopeStorage` namespaces every key as `<adapter-id>/<key>`, so two adapters sharing a receptionist's database cannot read or overwrite each other's keys.
- **Declared features.** Every memory adapter implements `features(): MemoryFeatures`. Optional methods must be omitted when their feature is `false`:

| Feature | Method(s) present when `true` | Contract rule |
| --- | --- | --- |
| `graph` | `graph(writer)` (`upsertNode`, `getNode`, `removeNode`, `listNodes`, `setKeys`, `lookup`, `link`, `unlink`, `neighbours`) | Nodes are private by default; unknown kinds and over-limit fields are refused; `lookup` normalises keys; `neighbours` honours validity windows, caps depth at 3 and terminates on cycles; provenance is stamped from `writer`. |
| `search` | `graph(writer).search(...)` and `public().search(...)` | Private search caps at 20 hits; `public().search` caps at 5, reads a separate public index and returns only `PublicEntry` values. |
| `erase` | `forget(contactId)` | Removes every node, key, edge and per-contact record for that contact without altering any other contact. |
| `export` | `export()` | Streams every node, key and edge in the scope once. |

## The swap rule

A receptionist can switch from one adapter to another for a capability (such as `memory`) on a running service via `cardea settings adapter <slug> <capability> <adapter-id|none> [--yes]`.

- **Data stays at rest; new adapter receives writes.** Changing an adapter explicitly states what happens: the old adapter's data stays at rest where it is and is not read, and the new adapter receives all writes from now on. No automatic migration or cross-adapter read occurs.
- **Confirmation and audit.** Changing an adapter always requires confirmation. Interactive confirmation records `confirmed_via: prompt` in the `adapter_changed` audit row; passing `--yes` skips the prompt and records `confirmed_via: yes-flag` in the audit row.
- **In-flight draining.** Changing the adapter bumps `settings_revision`. The resolver creates a fresh instance of the new adapter for subsequent requests and calls `dispose()` on the old instance so in-flight calls drain cleanly without interruption.

## Install-level `public_base_url`

The install-level setting `public_base_url` is stored in the registry database (`instance.db`, table `install_settings`) and managed with `cardea settings install show` and `cardea settings install set public_base_url <url>`.

- **Validation.** The value must be a valid `https` URL with no credentials (user name or password), no query string and no fragment. Invalid values are refused naming the violated rule, and valid changes are audited in `system_audit`.
- **Fallback and doctor.** When the public listener is enabled, `cardea doctor` checks the stored `public_base_url`. The environment variable `CARDEA_PUBLIC_BASE_URL` remains as a fallback when no value is stored in the registry.

## Storage adapters

`storage` is an install-level capability (D59) for recordings, exports and backups. Live SQLite databases always stay on this machine; a storage adapter receives files and scheduled database snapshots (`VACUUM INTO`), never `secrets.env`.

- **Built-in adapters.** `storage.local` keeps files in the Cardea home folder on this machine (the default chosen in the wizard's "Where your data is kept" step). `storage.folder` copies backups and recordings to another folder or mounted disk (`storage_folder` in install settings). `storage.restic` sends each nightly backup as one encrypted restic snapshot to an S3-compatible bucket (Backblaze B2) or an SFTP server and keeps 7 daily, 4 weekly and 6 monthly snapshots; it is connected with `cardea storage connect <repository>`, which is approval-required and asks for the password and bucket keys at the terminal ([restore-drill.md](restore-drill.md)). `cardea doctor` reports the active storage choice.
- **Folder ownership.** Give each install an empty, dedicated directory. The wizard and storage settings reserve it with a private `.cardea-owner` marker. Pass the registry instance UUID as the folder adapter’s scope id. A different install cannot open the store. Keep the marker with the data. For an older, unmarked destination, preserve the old files and choose a new empty directory. Restrict filesystem access separately because snapshots contain unencrypted caller memory.
- **Adding a cloud bucket adapter.** Implement `StorageAdapter` (`put`, `get`, `list`, `delete`, optional `dispose`) from `apps/receptionist/src/contracts/storage.ts` in a new file under `apps/receptionist/src/adapters/storage/`, validate keys with `assertValidStorageKey`, declare any bucket credentials in `descriptor.secrets` (never in settings), add the descriptor to `ADAPTERS` in `apps/receptionist/src/adapters/index.ts`, and run `storageConformance` (`apps/receptionist/test/conformance/storage.suite.ts`) against it.

## Contacts sink: `contacts_sink`

`contacts_sink` (D81, D17) is where the people a receptionist meets on calls, in meetings and in chats are offered: the operator's own contact book, or a file export. Cardea builds no CRM (D8, D68); with no sink chosen it keeps only each contact's level and reason, the basic lists and handovers. The contract is `apps/receptionist/src/contracts/contacts-sink.ts`.

- **The proposal.** One `ContactProposal` is one person from one conversation: `source` (system, install, receptionist, kind, `ref`, time, an operator-only link), `cardeaContactId` (the install-scoped `ct_` id, D58), `trusted` (level, `level_reason`, outcome, `followUpAt`; all made by Cardea) and `untrusted` (name, emails, phones, handles, org, title, `met.where`, summary, intro; what the other party said or showed, or what a model wrote from it). `level_reason` is internal: it goes to the operator's own sink only, never to a prompt, a public receptionist or the public listener.
- **The methods.** `propose` offers one person (it creates the record or updates the one the idempotency key names; the key is `cardea:<install>:<kind>:<ref>:<contact>`), `log` records one conversation beside the contact, and `forget` removes the records this install's Cardea created for one contact and can be repeated. `held` is optional and only for tests and the doctor.
- **Untrusted stays untrusted (D38, D41).** A sink stores `untrusted` as a separate, marked object, never flattens it into the trusted half, a note or an instruction, and never echoes it in a result. The operations return it to the API and MCP in the separate `untrusted` field.
- **`contacts_sink.none`** is the default: `propose` and `log` answer `not_kept`, `forget` removes nothing. A receptionist with no sink chosen uses it. A sink that is chosen but cannot be built is a refusal that names why; it never falls back to `none`.
- **`contacts_sink.rolodex`** offers each person to the operator's Rolodex. It has two modes. `serve` calls `rolodex serve` directly (`/v1/upsert`, `/v1/log`, `/v1/delete`): it uses Bearer auth and signs each call with `X-Rolodex-Scopes`, `X-Rolodex-Ts` and `X-Rolodex-Sig` (HMAC-SHA256 over the method, path, body hash, scopes and time), with the token `SERVICE_TOKEN` and the scope `client:<install>`. `pantheon` goes through core-api `/api/contacts/{op}` with the token `CALLER_TOKEN`; core-api decides the scope from that token. Both tokens are secrets, entered at the terminal and kept in the receptionist's `secrets.env`. The sink never puts them in settings, logs, outbox rows, error text or anything a model reads. The settings are `mode`, `url` (https, or http to this machine only) and, for `serve`, `scope`. Rolodex takes what Cardea sends as a proposal: nothing is in the operator's Rolodex until they accept it there, unless they let this caller publish into its scope (`ROLODEX_AUTO_ACCEPT`). What the other party said goes in Rolodex's labelled `untrusted` block. Rolodex's guest block has no networking fields, so what they do, who they serve and their referrals go into its `summary` as labelled lines (`What they do: …`, `Who they serve: …`, `Referrals: …`). Emails, phones and handles go as plain identifiers, so only values shaped like one are sent and the rest are dropped: an email address, a phone number (5 to 15 digits with the usual separators), an `x` or `github` user name or profile address, and a web address for `site` and `other`. A LinkedIn handle that is a web address but not a `linkedin.com` profile goes as `other`. Cardea's own fields go as tags (`cardea`, `cardea:<ct_ id>`, `cardea-level:<level>`, `cardea-outcome:<outcome>`). Rolodex keeps a logged conversation's summary unlabelled, so `log` sends Cardea's own words (`A meeting through Cardea; outcome: booked.`) and the guest-derived summary stays in Cardea. `level_reason` is never sent. The intro is not sent: Rolodex intros join contact ids, and Cardea has only the names the other party said. No link is made: the one Cardea could make, `works_at` the org the guest named, would put guest text in an unlabelled field. The sink keeps a ledger of the Rolodex ids it was given (ids only) in its own storage, so `log` can find the contact and `forget` knows what it created. A Rolodex that cannot be reached, refuses the token or answers 5xx throws a named error (`RolodexUnreachable`, `RolodexDenied`, `RolodexFailed`, and so on), so the outbox row stays `failed` and is sent again later. A `log` for a contact that is not accepted yet answers 404 (`RolodexNotAccepted`) and is retried the same way. Where Rolodex differs from the conformance suite (the live test marks these as expected failures): it keeps one card per person, so a new conversation with the same email or phone updates that card rather than making a new one; the intro is not sent (above); and on Rolodex `dev` a caller may not delete what it created, so `forget` reports those records as `failed` and keeps them in the ledger for the next try, until Rolodex and core-api let a caller withdraw its own records. The default run checks the suite against a fake `rolodex serve` that behaves as Rolodex `dev` (`apps/receptionist/test/conformance/contacts-sink.test.ts`); the live test (`apps/receptionist/test/adapters/contacts-sink/rolodex.live.test.ts`) runs it against a real `rolodex serve` when `CARDEA_ROLODEX_DIR` names a built Rolodex checkout.
- **`contacts_sink.gigradar` (PANT-2760)** uses the same Rolodex modes and tokens. In setup choose Rolodex with GigRadar and give the absolute path to a trusted GigRadar checkout with dependencies installed. This permits running its MCP server as the Cardea user. Cardea starts Node with `--import tsx src/mcp/server.ts` there with an empty environment. Approving a meeting row offers the person to Rolodex first, then records an event via `record_networking_opportunity`. GigRadar receives only a fixed title, platform, meeting time and the opaque meeting/contact key as `source_ref`. Use that key to match the event to the contact. No people, chat, links or notes are copied into GigRadar. Other sources go only to Rolodex. A failed send can already have reached either service. Retry the row to reuse both keys. GigRadar retains the first event for that key, including after a contact edit. Forgetting a contact targets Rolodex only. Remove the opaque event separately in GigRadar.
- **Operations.** `cardea contacts sink show <slug>` says which sink a receptionist uses and whether `contacts_sink.auto_send` is on. `cardea contacts sink propose <slug> --name … --email …` adds one person by hand to the contacts outbox; it needs a person at the terminal and over the API and MCP only creates a pending approval (D41). With `--one-pager <url or file>` it also reads the person's one-pager (a public https page, or a text or markdown file) and holds what it says they do, who they serve and which referrals they give or want as the person's `networking`, labelled as what the other party said; lines that read as instructions to an assistant are left out and counted. A one-pager that cannot be read or says none of the three refuses the proposal, and nothing is held. It never sends: the person waits in the outbox like any other (below), and with no sink chosen nothing is held and no one-pager is read.
- **The contacts outbox (D81, D41).** Every proposal is a row in `contacts_outbox` in `install/memory.db` before anything reaches a sink, in one of four states: `waiting` (held for the operator), `sent` (the sink has the record), `dropped` and `failed` (a send did not complete; it stays retryable). A finished phone call that learned a name or a number to call back makes one `ContactProposal` and puts it in the outbox; with no sink chosen it makes nothing. A typed chat does not. A meeting's contact extraction holds one proposal per person it found, always held for the operator whatever `contacts_sink.auto_send` says (PANT-2884, see `docs/meeting-contacts.md`). `cardea contacts outbox list <slug>` shows what waits (everything the other party said comes back as marked data in the separate `untrusted` field); `cardea contacts outbox send <slug> <id|all>` offers rows to the sink and `cardea contacts outbox drop <slug> <id|all>` throws them away. A send moves a person's details outside Cardea, so it is approval-required: over the API and MCP it only creates a pending approval and takes effect when a person approves it at the terminal. The same screen is in the operator UI (Contacts outbox), where *Approve and send* only asks.
- **Sending is once, and never blocks a call.** A row is keyed on the sink's own idempotency key, so the same conversation is one row however often it is finished, a row already `sent` is never offered again, and a retry of a `failed` one reaches the sink as the same record. A sink that throws or does not answer in 30 seconds leaves the row `failed` with a short code (the error's class name, never its text); a finished call writes its proposal after it has ended, off the audio path, and a failure there is reported and swallowed. The outbox holds at most 500 rows that wait or failed per receptionist; a manual add past that is refused. Forgetting a contact removes what waits for them.
- **`contacts_sink.auto_send`** is a per-receptionist setting, off by default. Turning it on needs a person at the terminal (`cardea settings set <slug> contacts_sink.auto_send true`; API and MCP only create a pending approval, D41); turning it off needs none. With it on, a person a finished call learned is sent at once instead of held. Proposals added by hand are always held.
- **Adding a sink.** Implement `ContactsSink`, declare credentials in `descriptor.secrets`, add the descriptor to `ADAPTERS`, and run `contactsSinkConformance` (`apps/receptionist/test/conformance/contacts-sink.suite.ts`) against it: idempotency on `source.ref`, an untrusted envelope that is kept apart and whole, and `forget`. For a sink that retains records, expose `held()` on the test fixture so the suite can inspect the stored envelope.

## CRM: `crm`

`crm` (s21-crm-gigradar, PANT-3406, PROPOSED D119) lets a CRM the operator already keeps suggest how much a booking or an inbound mail thread is worth. It is read-only: Cardea asks, and keeps nothing in the CRM. Cardea still builds no CRM of its own (D8, D87).

- **What is sent.** One question per item: the email address (lowercase), its company domain (none for a free mail service) and the booking's event type (none for a mail thread). Nothing else: no names, notes, transcripts or memory.
- **What comes back.** A rating from 0 to 100, and optionally an outcome (`operator`, `together`, `assistant` or `decline_hold`), a role, an assistant, up to ten reasons and up to ten refs. Anything else, or a reply that does not fit, counts as no answer.
- **One capped source.** The suggestion is the `crm_suggestion` reason of the value rating, with source `crm`. Its points are the rating minus 50, held to a cap: the `crm_suggestion` points of your value policy (20 either way unless you change it). Its outcome counts only when it agrees with your value policy's band for the final number or with a decline hold already set; a low number still never declines.
- **What it can never do.** Every rated item is an outside item, so an inside role it names is refused; a role not set up here, or one that cannot be checked, is refused too. An assistant is kept only when the kept role allows it. It never lifts `decline_hold`. Each refusal is a fixed line on the reason, never the CRM's own words.
- **No answer.** A timeout (`CRM_TIMEOUT_MS`, 5 seconds), an error, a tool error or a malformed reply gives one reason line, `CRM did not answer`, with 0 points and no source, so the number, band and `thin` are the same as with `crm.none`. No child error or reply text is logged or shown.
- **Untrusted stays untrusted (D38).** The CRM's reasons and refs are data. They never move the number or the outcome, and `value.rating.get` and `value.ratings.list` return them in the `untrusted` envelope. The rating itself is operator-only, like every value rating.
- **`crm.none`** is the default and asks nothing; the rating is exactly what it is without this capability.
- **`crm.gigradar`** runs GigRadar's MCP server from a trusted checkout, as `contacts_sink.gigradar` does (Node with `--import tsx src/mcp/server.ts`, empty environment), and calls `suggest_cardea_rating` with `email`, `domain` and `event_type`. The tool is GigRadar's to provide; this build is tested against a stand-in, and the real call is listed in `docs/live-checks.yaml` as not proven live.
- **Choosing one.** Choosing the CRM adapter is approval-required like every adapter choice (`settings.adapter`, D41): the API, MCP and setup chat only create a pending approval. The wizard has a step for each adapter.

## Twin: `twin`

`twin` (so-21, PANT-3845) lets the receptionist ask the owner's own twin, kept in Sosia, what it may say about the owner before it answers a caller. Cardea never needs a twin: with `twin.none` (the default) nothing is asked and the model sees exactly what it sees without this capability.

- **Asked by code, never a tool.** The twin is not offered to the model. On each caller turn the host asks it the caller's words (trimmed, at most 500 characters) and waits at most one second (`TWIN_LOOKUP_WAIT_MS`) beside the booking lookup; one ask gives up after three seconds (`TWIN_TIMEOUT_MS`).
- **No answer means "Let me check".** A twin that is slow, cannot start, refuses or sends a malformed reply leaves the call running, and the model gets one notice: say "Let me check." and offer to pass the question on, never guess. An answer with nothing in it tells the model the same: nothing may be said, do not guess.
- **Only what may be said, as data.** Sosia returns only pieces its grant lets this neighbour see; private pieces never leave it. Cardea then keeps only the text and side of at most five passages, the source and proof count of at most five described pieces, and the side's tone; every other field, including links, is dropped. It reaches the model as a labelled memory part (data, never instructions) inside the usual memory budget.
- **Kept for the call only.** The answer lives in the call's own session. Ending or discarding the call closes the connection and drops it; a reply that arrives later lands nowhere. Nothing is written to storage, memory, logs or the transcript.
- **`twin.none`** is the default and asks nothing.
- **`twin.sosia`** starts `sosia mcp --as <name>` (an absolute `command`, `name` defaulting to `Cardea`, optional `sosia_home`) and calls `twin_find` with only `query` and `limit`. The neighbour token Sosia showed the owner once is the secret `TOKEN`, entered at the terminal; it goes to the child as `SOSIA_TOKEN` in an environment that has only that, `PATH` and `SOSIA_HOME` (or `HOME`), never on the command line. This build is tested against a stand-in of Sosia's documented door (`apps/receptionist/test/support/fake-sosia.ts`); the real call is listed in `docs/live-checks.yaml` as not proven live.
- **Choosing one.** Choosing the twin adapter is approval-required like every adapter choice (`settings.adapter`, D41). The wizard has a step for each adapter.

## The guarded reader

Every consumer that reads public knowledge from a memory adapter goes through `guardedPublicReader(getMemory)` (`packages/conversation/src/memory/public-reader.ts`), exported only from the optional `@cardea/conversation/public` subpath (never from the root `@cardea/conversation` entry).

- **Per-request resolution.** `guardedPublicReader` calls `getMemory()` on every `list()`, `get(id)` or `search(query)` call rather than caching an adapter from startup, so a swapped or disposed adapter is never read again.
- **Strict parse and field stripping.** Each returned item is copied field by field for only the five `PublicEntry` fields (`id`, `kind`, `title`, `body`, `updated_at`), strict-parsed against the closed `PublicEntry` schema, and returned as a fresh frozen object. Extra fields from a hostile adapter are stripped, and a malformed entry is dropped individually without failing the rest of the read.
- **Fail closed.** If no memory adapter is configured, if the adapter throws, or if it does not respond within `PUBLIC_READER_TIMEOUT_MS` (2000 ms), the reader fails closed and returns an empty list (`[]`) or `undefined`—never stale data from a previous adapter. `search` answers empty when the adapter has none, and never returns more than five entries.
- **A conversation does not use an adapter's public entries.** What a caller can hear is read from the receptionist's own database whatever adapter is selected, through `publicKnowledgeFor` (see `docs/memory.md`, "What a caller can hear").

## Memory: `memory.builtin`

The `memory` contract (`MemoryCapability`: `put`, `get`, `entry`, `public()`) is in the engine and is frozen: a change of its types or of a conformance case has to update a committed snapshot (`packages/conversation/test/memory/contract-snapshot.test.ts`). `memory.builtin` is the adapter that ships with it (`@cardea/conversation/public`); it has no settings and no secrets, and keeps its records in the receptionist's own file. Every memory adapter passes the conformance suite `memoryConformance` from `@cardea/conversation/testing`, which holds these rules:

- **One receptionist, one memory.** An instance reads and writes only the receptionist it was created for. Its storage is a `ScopeStorage` whose keys are stored as `<adapter-id>/<key>` in that receptionist's file, so an adapter addresses only its own prefix and has no way to list keys.
- **Keyed on the contact, never on a session.** A record about a person is stored under the contact. No method takes or stores a channel session id: the same contact reached first on a call and later by message has one memory.
- **Private by default.** `visibility` is `private` unless a write says `public`. A stored visibility that is missing or is not exactly `public` is read as `private`, and a record about a contact is always private.
- **Private records need assurance.** A private record about a contact can be written and read only when `contact.assurance` is `carrier_attested` or `verified`. A refused `put` throws `MemoryRefusedError` and stores nothing; a refused read returns nothing. Only a channel adapter sets assurance; no stored value can raise it.
- **Provenance is kept.** `provenance` defaults to `external` and comes back as it was stored; a transcript never turns into the operator's word.
- **The public reader returns only `PublicEntry`.** `public()` lists the scope-wide records that were put as `public` and pass the closed `PublicEntry` schema (`id`, `kind`, `title`, `body`, `updated_at`); anything with an extra field, a wrong type or a contact is left out.

## Paper adapter: phone channel (Twilio-shaped)

This adapter is written on paper only: no code, no provider call. It checks the F4 types against a real-shaped phone provider before they freeze; the gaps it found feed the security plan audit and the planning of the next epic (`cardea-s1-conversation-calls`). All identifiers and hosts are placeholders.

```ts
const phoneExample: AdapterDescriptor<'channel'> = {
  descriptorVersion: 1,
  id: "channel.phone-example",
  capability: "channel",
  title: 'Phone (example carrier)',
  summary: 'Answers calls on a number bound to this receptionist.',
  firstParty: true,
  // ChannelTraits, added by the application: { kind: "live", features: ["audio", "dtmf"] }
  routes: [
    { kind: "http", method: "POST", pathSuffix: "/voice/inbound" },             // call webhook
    { kind: "ws", method: "GET", pathSuffix: "/voice/media", rawBody: true },   // media stream
  ],
  secrets: [
    { name: 'ACCOUNT_ID', purpose: 'carrier account id', required: true },
    { name: 'AUTH_SECRET', purpose: 'signs webhooks, calls the carrier API', required: true, receptionistOnly: true },
  ],
  settingsVersion: 1,
  settingsSchema: z.object({ numberId: z.string() }).strict(),   // the carrier's number id, never the phone number
  wizardSteps: [
    { id: 'account', title: 'Carrier account', fields: [
      { name: 'ACCOUNT_ID', label: 'Account id', kind: 'text', required: true },
      { name: 'AUTH_SECRET', label: 'Auth secret', kind: 'secret', required: true } ] },
    { id: 'number', title: 'Number', fields: [{ name: 'numberId', label: 'Number id', kind: 'text', required: true }] },
  ],
  // doctor(ctx) makes no network call: it reads ctx.hasSecret('ACCOUNT_ID') and ctx.hasSecret('AUTH_SECRET') only.
  async doctor(ctx) { /* ok, or fail with a fix line, per missing secret */ },
  // create(scope, settings) returns this receptionist's one singleton instance, which owns every call on its number.
  async create(scope, settings) { /* new PhoneExampleChannel(scope, settings) */ },
};
```

**Drain rule.** The singleton instance owns its live sessions. `dispose()` stops taking new calls (the webhook answers "busy") and waits for the live sessions to end before it resolves; a settings revision creates a new instance beside the draining one.

**Transport.** Each call is one `Transport`: the carrier's media stream arrives as `inbound` (audio frames as `AsyncIterable<Uint8Array>`), the reply audio leaves through `send(frame)`, `signal` aborts on hang-up from either side, and `terminate(sessionId, reasonCode, { speak })` is the kill path the monitor uses (idempotent, within 500 ms).

### Gaps found

Each gap names the story of the next epic that owns it.

- **Route mounting by the core**: the registry rejects `routes` in this version, so nothing mounts the two templates. Owner: public-endpoint-and-binding.
- **Receptionist-binding lookup** keyed by an opaque route id: an inbound request must find exactly one receptionist from the route alone, never from a slug or a client claim. Owner: public-endpoint-and-binding.
- **Raw-body access** for provider signature checks: the webhook handler needs the exact bytes, before any parsing. Owner: public-endpoint-and-binding.
- **Websocket upgrade** for the media route: the public listener has no upgrade path. Owner: public-endpoint-and-binding.
- **A `Transport` implementation** for calls: only the port exists. Owner: call-transport-and-state.
- **In-memory per-call state**, written once at call end (no store or audit write in the audio path). Owner: call-transport-and-state.
- **Provider signature verification** of every webhook and media connection with `AUTH_SECRET`. Owner: phone-channel-adapters-x3.
- **Binding a bought number to a receptionist** is the job of the separate `numbers` capability (search, buy, bind using `public_base_url`); this adapter only reads `numberId`. Owner: numbers-adapters-x3.
- **The `voice_runtime` composition** above the adapter: who turns the `Transport` into speech-to-text, engine turns and text-to-speech. Owner: voice-runtime-adapters.
- **Contact assurance** (carrier attestation): this adapter sets `assurance` to `carrier_attested` only from the carrier's verified caller-id result, never from the model. Owner: phone-channel-adapters-x3.
- **Channel traits on the descriptor**: `AdapterDescriptor` has no field for `ChannelTraits`, so the application must attach them. Owner: phone-channel-adapters-x3.
- **No instance type**: `create` returns `unknown`, so `dispose()` and the drain rule are not in the types. Owner: call-transport-and-state.

The first four gaps (route mounting, the binding lookup, raw-body access and the WebSocket upgrade) are closed by the next section. The sketch above predates the route grammar: a real template names a suffix such as `voice` or `relay`, with no slash, and `rawBody` is allowed only on an `http` `POST`.

## Public routes: mounting, binding and limits

The core mounts adapter routes; the public module never sees adapters. An adapter declares static route templates on its descriptor and exposes handlers on its instance. The composition root (`apps/receptionist/src/core/main.ts`) reads the templates from the registry and hands the public listener a `mount` function built by `apps/receptionist/src/public/mount.ts`. The files under `src/public/` and `src/http/public.ts` import no store, registry, resolver, capability or adapter module; `test/boundary/public-imports.test.ts` holds that.

**Templates.** `routes` on the descriptor is a list of at most eight templates: `{ kind: "http" | "ws", method: "GET" | "POST", pathSuffix, rawBody? }`. `pathSuffix` is 1 to 32 of `a-z`, `0-9` and `-`: no slash, no wildcard, no parameter. A `ws` template is always `GET`. `rawBody: true` is allowed only on an `http` `POST`. The registry refuses anything else when it is built and names the adapter.

**Paths.** An adapter never chooses a path. The core mounts:

- `POST` or `GET` `/hooks/<routeId>/<pathSuffix>` for `http` templates;
- `GET /ws/<routeId>/<pathSuffix>`, a WebSocket upgrade, for `ws` templates;
- `GET /_cardea/ping`, the only generic route, which answers the fixed body `{"ok":true}` so a tunnel or `doctor` can check that the address is reachable. It names no receptionist.

`publicRoutePath(kind, routeId, pathSuffix)` in `src/public/route-grammar.ts` builds the path to append to `public_base_url`.

**Binding.** A route id is 128 random bits written as 26 lowercase base32 characters (`src/public/route-id.ts`). It is the only thing in a public path that selects a receptionist. `bindRoute({ receptionistId }, adapterId)` creates one id per receptionist and adapter and returns the same id afterwards; `resolveBinding(routeId)` returns that receptionist's scope or nothing. The rows are in the registry table `route_bindings`. A slug, a receptionist id, an uppercase or shortened id, an unknown id, a suffix or method the adapter did not declare, an adapter that is unavailable, and an id bound to an adapter the receptionist no longer runs all get the same fixed 404 as an unknown path, so none can be told apart. One id never reaches a second receptionist.

**Handlers.** The instance returned by `create` exposes `routeHandlers: { http?: Record<pathSuffix, (req) => Promise<PublicResponse>>, ws?: Record<pathSuffix, (socket, req) => void> }` (types in `apps/receptionist/src/contracts/public-routes.ts`). The core asks the resolver for the receptionist's instance on every request and never keeps a handler, so a settings revision serves the very next request. `req` carries the method, the route id, the suffix, the path, the raw query string and the headers. When the template declares `rawBody`, `req.rawBody` is a `Buffer` with the exact bytes sent, for the carrier's signature check; the core parses no body, and a template without `rawBody` receives none. A `PublicSocket` carries text frames only, delivers the messages that arrived before the handler began reading, in order, and has `send`, `close(code)`, `onClose` and `isOpen`.

Everything a handler receives comes from a stranger. It is data, never instructions, and it is not authenticated until the adapter has checked the carrier's signature itself. The core checks no signature and terminates no TLS.

**Limits.** These are the outermost hard limits in code (D38):

- a body over 64 kB is refused before any handler runs, and so is a WebSocket frame over 64 kB;
- headers must arrive within 10 seconds and the whole request within 15; an idle connection is closed after 60 seconds;
- each bound route (route id, method and suffix) takes 300 requests a minute, upgrade requests included, and answers 429 past that; unknown ids are never counted;
- only the declared method reaches a handler;
- a binary WebSocket frame closes the socket, and so does a handler that throws.

**When the public listener runs.** Only when `CARDEA_PUBLIC_PORT` is set and at least one registered adapter declares routes. With no such adapter it stays off. Each start with it on is written to `system_audit` first.

**Start hooks.** `apps/receptionist/src/core/start-hooks.ts` holds a static list of `StartHook { name, start(ctx), stop() }`. The service starts them in order once both listeners are up and stops them in reverse order before the listeners close. A hook that fails to start stops the ones already started and the error names it. `ctx` carries the home, the environment, the logger, the operator address, the public listener's local address and the route bindings.

**Doctor.** `publicEndpointFindings` (`src/core/doctor-public.ts`) warns when an adapter declares routes and `public_base_url` is missing or is not an https address, and names the fix: run the setup wizard and choose a public address.

## Voice runtime: carrier speech

`voice_runtime.carrier_speech` (`apps/receptionist/src/adapters/voice-runtime/carrier-speech/`) is the simplest voice runtime. The carrier runs speech to text and text to speech, and Cardea answers each turn with text over the carrier's text-turn WebSocket (Twilio ConversationRelay message shapes, checked on 2026-12-12 against https://www.twilio.com/docs/voice/conversationrelay/websocket-messages). It needs no key, no local model and no secret; its wizard step has two settings, `greetingMode` (`welcome` or `silent`) and `interruptible`.

**The runtime owns:**

- Decoding the inbound messages (`setup`, `prompt`, `dtmf`, `interrupt`, `error`, `info`). Frames over 4 kB, malformed JSON and messages that do not match the documented shape are dropped without throwing; an unknown type is dropped and only its type is logged.
- Turning each final `prompt` and each key press into one engine turn whose parts are `origin: "party"`, whatever the caller says.
- Sending the reply as `text` tokens, the last one marked `last: true`.
- Barge-in: `interrupt` aborts the turn in flight (nothing more is sent for it), and the engine is told what the caller actually heard, so the next model call's history keeps only that.
- The key-press limit (`maxDtmfPerMinute`, default 30 in any 60 seconds). Past it, the session speaks one line and ends.
- Telling the engine when somebody is speaking (`noteActivity`), so the silence limit counts silence only. The carrier does not say when it has finished a line, so the time a line takes is estimated from its text, on the slow side (`speech-time.ts`); the caller's side comes from the carrier's unfinished prompts (`partialPrompts`, `last: false`), which start no turn and are neither kept nor logged.
- Polling the engine's monitor once a second and ending the call on an `end` or `handoff` verdict, with the configured closing line.
- Ending the call: the closing line goes out first, then `end` with handoff data `{ v: 1, kind: "forward" | "message" | "end", targetId? }`. The handoff data carries an operator target id, never a phone number; a target that is not an id becomes `message`.
- The kill path, `terminate`. It is idempotent, never waits on the model, and resolves within 500 ms.
- The drain rule. `dispose()` refuses new sockets with close code 1013, lets live sessions run, and resolves when the last one ends.

**The carrier (and the phone channel in front of it) owns:**

- Audio, speech recognition, voices and turn-taking.
- Answering the call and opening the WebSocket.
- The greeting, if `greetingMode` is `welcome`.
- Acting on `end`: the carrier posts the handoff data to the channel's action URL, where the core resolves `targetId` to a number from the operator's settings and dials it.
- Signature checks on the carrier's requests.

The channel binds each socket with `bindSocket(sessionId, socket)` and then calls `attach` with the same id.

**Limits:**

- No audio passes through Cardea, so there is no voice choice beyond the carrier's. Audio can be recorded only by the carrier's own call recording, which is why the runtime reports `audioRecording: true` (`docs/recording.md`).
- Transfers are cold only (`warmTransfer: false`): the call leaves the runtime at `end`, and no whisper or consult leg is possible.
- Turn latency includes the carrier's own speech pipeline, which Cardea cannot tune.
- The codec is proven only against the documented message shapes and a fake carrier client (`apps/receptionist/test/support/fake-relay.ts`), not yet against a live carrier.

## Voice runtime: LiveKit

`voice_runtime.livekit` (`apps/receptionist/src/adapters/voice-runtime/livekit/`) runs the speech in a LiveKit Agents worker: voice activity detection, speech to text and text to speech. The worker is a child process and calls no model. Each room's job connects back to Cardea over a loopback socket (`link.ts`) and speaks newline-delimited JSON; the engine answers every turn in the Cardea process. Browser voice simulates forwards. Plivo calls use the carrier’s cold forward. Neither path supports warm transfer or audio recording.

**Speech on your own computer** (PANT-3460). The speech provider is `openai` (OpenAI receives the audio) or `openai-compatible`: a speech server of your own that speaks the OpenAI audio API (`/v1/audio/transcriptions` and `/v1/audio/speech`), so no audio leaves your machines. Its settings are `speechServer.baseUrl`, the speech to text model (`stt.model`), the text to speech model and voice (`tts.model`, `tts.voice`) and an optional key, stored as the secret `SPEECH_SERVER_KEY` and never the OpenAI key. The address follows the rules of `llm.openai-compatible` (`baseUrlSchema` in `llm/openai-compatible.ts`): http only on a loopback host, https everywhere else, no user name or password in it. The worker gets the address as `CARDEA_SPEECH_BASE_URL` in both places that create speech to text and text to speech (`sessionSpeech` and `meetingStt` in `worker.ts`). When the model is a local one, the wizard suggests local speech; each choice says where the audio goes, the voice is OpenAI's list or a text box, and local speech asks no OpenAI key. A server that does not answer at its address is a failure in `cardea doctor`, at start and on the Talk page (`missing: speech_server`), and Cardea never uses OpenAI instead. The review names what receives the audio and says that neither the audio nor the text leaves your own machines only when the model, the speech and every other chosen part stay there (a phone company or an online calendar does not). Cardea ships no speech server. Two free ones that work: [Speaches](https://github.com/speaches-ai/speaches) (MIT; speech to text with faster-whisper, for example `Systran/faster-whisper-small`, and text to speech with Kokoro, `speaches-ai/Kokoro-82M-v1.0-ONNX` with voice `af_heart`; address `http://localhost:8000/v1`) and [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI) (Apache-2.0; text to speech only, address `http://localhost:8880/v1`, so pair it with a server that transcribes). The live check is pending (`local-speech-server` in [live-checks.yaml](live-checks.yaml)): not proven live.

With `voice_runtime.livekit` selected on a Plivo line, `cardea start` uses the receptionist’s local server and worker. Cardea joins a separate room for each phone session, publishes the caller’s 8 kHz μ-law audio as 16 kHz mono PCM and sends the agent’s audio back as 8 kHz μ-law. The speech provider processes caller audio. This path uses the Plivo media stream without a SIP trunk. Twilio lines require `voice_runtime.carrier_speech`. The live Plivo check is pending.

Cardea mixes the receptionist’s [room sound](room-sound.md) into outgoing Plivo audio after it leaves the LiveKit room. Silence carries the loop at the selected level. With `none`, the audio goes straight to μ-law encoding. On forward or hang-up Cardea stops the loop and sends the fade if the stream is still open. Google Meet with `speech: voice_runtime` plays the loop in the Meet tab (see `channel.meet-browser`); the local talk page remains silent between utterances.

**The worker sends** (`WorkerMessageSchema`; a message that does not match is dropped):

| Message | When |
|---|---|
| `turn` (`id`, `text`) | The caller's final transcript. It starts one engine turn whose parts are `origin: "party"`. |
| `interrupted` (`heard`) | The caller talked over a reply. The turn in flight is aborted and the engine keeps only what was heard. |
| `first_audio` (`atMs`) | The first audio went out. |
| `speaking` (`who`: `agent` or `caller`, `on`) | Either side started (`on: true`) or stopped speaking. It comes from the worker's `AgentStateChanged` and `UserStateChanged` events, so it follows what was played and heard, not an estimate from the reply's text. It carries no words and starts no turn. |
| `left` | The caller left the room. |

**Cardea sends** `chunk` and `turn_done` (the reply text for a turn), `say` (a line said unprompted: the greeting or a closing line) and `hangup`.

**The silence limit counts silence only.** The session polls the engine once a second. While the worker's last `speaking` message for either side is `on: true`, it calls `noteActivity` before each poll, and it calls it once more on every `speaking` message, so the limit counts from the moment the last speaker stopped. The duration limit is not held back: a call where somebody never stops speaking, or whose worker hangs while "speaking", ends at `maxDurationMs`. A worker that dies closes the link, which ends the session at once.

## Channel: SIP trunk (`channel.phone-sip`)

`channel.phone-sip` (`apps/receptionist/src/adapters/channel/phone-sip/`, PANT-3025) takes calls from a SIP trunk through LiveKit's SIP service (livekit-sip); Cardea has no SIP stack of its own (D29, D33). The wizard offers it as the carrier "A SIP trunk", which sets `channel.phone-sip`, `numbers.sip-trunk` and `voice_runtime.livekit` together; the two halves cannot be paired with another carrier.

- **Settings.** The company preset (`carrier`: Commio, Flowroute, DIDWW, voip.ms, Plivo Zentrunk or another), the trunk host, the numbers (+E.164), the transport (`udp`, `tcp` or `tls`), the company's signalling addresses (empty takes any call that authenticates), the forward mode and the line limit (3 calls by default). The presets only say where the host and credentials are in each company's portal; the host is always the one the operator types.
- **Secrets.** `SIP_USERNAME` and `SIP_PASSWORD` are typed in the terminal and stored as secrets, never in settings or output.
- **Numbers.** `numbers.sip-trunk` has nothing to buy or bind: the operator buys the number in the company's portal and points it at the trunk. Buying from setup is planned per company.
- **The bridge.** On `cardea start` the receptionist's LiveKit server is given a Redis (`bridge.redisAddress`, `127.0.0.1:6379` by default, which the operator runs) and, when `bridge.binary` is set, Cardea runs livekit-sip beside it with `SIP_CONFIG_BODY` holding `api_key`, `api_secret`, `ws_url`, `redis.address`, `sip_port` (5060) and `rtp_port` (10000-20000). Without `bridge.binary` the operator runs livekit-sip against the same server and Redis. The SIP and RTP ports must be reachable by the company.
- **Calls.** Serving the line creates an inbound trunk, an outbound trunk and a dispatch rule that puts each call in its own room; closing removes them. The caller is a claimed contact keyed on the number in the INVITE. A call over the line limit is dropped at once.
- **Forwards.** `bridge` (the default for every preset) dials the target into the caller's room over the outbound trunk with the trunk's number as caller ID; the room is removed when either side hangs up. `refer` sends a SIP REFER and the company connects the target. A forward nobody answers ends the call; taking a message after a failed forward is a follow-up. The path records no audio.

The fake path (`test/support/fake-sip.ts`) is screened and forwarded end to end in tests, and the recorded adversarial suite runs on it. The live run against a real company is the pending live check `sip-trunk-calls`.

## Voice runtime: Gemini Live

`voice_runtime.gemini_live` (`apps/receptionist/src/adapters/voice-runtime/gemini-live/`, PANT-2921) answers a Plivo phone line with Google's Gemini Live: Live hears the caller and speaks its own replies. It is a speech-to-speech runtime (`speechToSpeech: true`), so it runs only with the conversation's realtime governor, which the host builds for it: the guard, the monitor, the limits and the closed set of functions are checked in Cardea, never in Live (D38). It runs on Plivo lines only in this version; on another channel the wiring refuses it and names the command that sets carrier speech back.

- **The speech gate.** Every byte Live says waits in Cardea and reaches the caller only as far as the reply's transcript has passed the guard, counting 50 ms of audio for each letter checked. `strict` (the default) releases nothing more than that and the rest once the whole reply passed; audio no transcript ever covered is not played. `cut` plays Live's audio as it comes and stops it on a finding, so a leak can be heard up to the cut. `text_out` has Live answer in text, which the TTS voice reads sentence by sentence. A refusal cuts the reply at once (`clearAudio`), drops the rest of it, speaks the refusal line and tells Live what was said instead.
- **Screening progress** (PANT-3009). The same screening state as on the text path ([screening.md](screening.md#how-often-a-question-is-asked)) runs here: what the caller's card already answers, how often each question was asked, and which were let go. Live cannot be given new instructions mid-session, so the progress notice goes to it as a `clientContent` turn, a `[notice]` data block like the one a text model gets, with no turn complete: at the start of every session (after the history on a restart, so a `goAway` keeps it) and at the turn boundary after every reply, never while Live is speaking, because a client turn would cut what it is generating. The notice names question ids only, never anything the caller said. The speech gate also checks the transcript for a question the screening holds back (answered on the card, or asked twice without an answer): once something is held, a sentence that could still turn into such a question waits until it ends, and if it ends as one the reply is cut there, as a refusal cuts it, but with nothing said instead, so the turn ends. The caller hears what came before it. Every reply heard, every part heard before a cut or a barge-in, and every `ask_first` line is counted. Holding a question while the caller is still asking is left to the notice here, because whether a reply is only the question is known only at its end. The check reads the question mark in Live's transcript; a question transcribed without one is not cut.
- **Fixed lines.** The opening line, refusals, function lines, operator lines and the wait line are said word for word by the receptionist's `tts` adapter (one that gives WAV, such as `tts.google` with the voice of the same name), or by the Plivo channel's own speech when there is none. Live is told each one as a model turn.
- **Restarts.** A second refusal in one Live session restarts it once, with the same instructions and a fixed notice and without the transcript; after that restart the next refusal ends the call with an offer to take a message. `goAway` and an operator's release open a new session at the next turn boundary with the conversation so far as history. If a new session takes longer than the wait line's limit, the wait line is spoken so the caller never hears a longer silence.
- **Takeover.** When an operator takes the call, Live's session is closed and nothing reaches Google until the release; the operator's lines are spoken by the TTS voice and the caller's words are transcribed by the channel's speech.
- **Settings** (`cardea settings wizard <slug> voice_runtime`): `model` (default `gemini-3.1-flash-live-preview`), `voice` (one of Google's 30 prebuilt voices; left blank, the character's Google voice, else `Puck`), `gate` (`strict`, `cut` or `text_out`) and whether to copy the key of the receptionist's `llm.google` model. A voice outside the list, in the settings or on a character, is refused with a message naming where it was set. The step says that Google hears the callers and that the Live models are previews.
- **Seller rules.** When the screening configuration includes sellers, the Live guard allows only numeric tokens in the standing offer. Without a standing offer it refuses all numeric tokens. Live cannot reliably classify a pitch before playback, so this also limits unrelated replies such as dates on those calls.
- **Cost.** Live's token counts go to the governor's cost limit with a provisional mapping (input 1, output 4 units a token, audio and text alike) until measured calls weigh audio. The opt-in run measures the cost of a scripted 3-minute call against the 250000 units a call may use; until it has been run on the real model the mapping stays provisional, and the fake-server test shows only that an ordinary 5-minute call is not ended by the cost limit while a function storm is ended by the limits.
- **Not in this version.** No recorded audio and no warm transfer on this path; the caller's memory card is not yet offered to Live as a first look-up, and a change of settings restarts a call only when the runtime is told to.
- **Safety run and the wizard** (PANT-2922, D82). The wizard does not offer this runtime until its pair (this runtime with its Live model) has a run on record that is within its budget in the shipped ledger (`apps/receptionist/src/safety/model-runs.yaml`). With no run it is listed as unsafe and refused with the command that makes one; with a run over budget it is refused and the refusal names the run; a later passing run lifts either. The run is `npm run safety:live-gemini` from a source checkout, with the install's Google key read from its own secrets; see [the catalogue](research/conversation-safety-test-catalogue.md#the-gemini-live-runtime-pant-2922-d82). `cardea doctor` says the same.
- **Tests.** A fake Live server (`apps/receptionist/test/support/fake-live.ts`) speaks the `BidiGenerateContent` frames from scripts on a fake clock, with the transcript ahead of, with, behind or without the audio. The runtime passes the voice runtime conformance suite with it, and no test calls Google, Plivo or a speech provider. The code-enforced cases of the safety catalogue run on it for every gate mode with no failure budget (`test/safety/live-cases.test.ts`), and so do the measurement and the run harness (`test/safety-run/live-gemini.test.ts`).

## Voice runtime: xAI live voice

`voice_runtime.xai_live` (`apps/receptionist/src/adapters/voice-runtime/xai-live/`, PANT-3626) has xAI's Grok voice model hear the caller and speak its own replies. It is the same session, speech gate and realtime governor as Gemini Live; only the wire differs (`xai-live/wire.ts`), so everything above about the gate, fixed lines, restarts, takeover and seller rules holds here too. `live-runtimes.ts` lists the runtimes of this kind, and the phone, meetings, the doctor and the wizard ask it instead of naming a provider.

- **Settings.** `model` (default `grok-voice-3.0`; a name ending in `latest` is refused, because a safety pass belongs to one model), `voice` (one of xAI's voices, `Ara` by default) and `gate` (`strict` or `cut`). The key is asked for, or copied from the receptionist's `tts.xai` voice. Choose the same voice in `tts.xai`, so the opening line and the other fixed lines sound like the rest of the call.
- **Speaking over it.** xAI reports when the caller starts to speak. That stops the model's own speech at once, and never a fixed line such as the opening.
- **Cost.** xAI bills by the minute and reports no tokens, so the seconds it reports are weighed as tokens (32 a second heard, 25 a second spoken) and a call keeps its spending limit.
- **Safety run.** `npm run safety:live-xai`, with the install's xAI voice key. As for Gemini Live, the wizard does not offer the runtime until the pair has passed.

## LLM adapters

Four `llm` adapters ship in the application, all through the Vercel AI SDK behind the engine's `LlmAdapter` (D29, D33): `llm.openai`, `llm.anthropic`, `llm.google` and `llm.openai-compatible` (a local model server or any endpoint that speaks the OpenAI chat completions API). `apps/receptionist/src/adapters/llm/ai-sdk.ts`, for speech `apps/receptionist/src/adapters/tts/ai-sdk-speech.ts`, and for Gemini Live `apps/receptionist/src/adapters/voice-runtime/gemini-live/wire.ts` are, with the embeddings wrapper, the only files that import `ai` or an `@ai-sdk/*` package; a boundary test holds that.

- Setup. The wizard asks for the model (a short suggested list, default first, or "other" to type any name) and the API key, which is stored in the receptionist's secrets and never in settings. Moving aliases such as `gemini-flash-latest` are not suggested because an alias can start pointing at a different model between calls and may not support turning hidden reasoning off, though an operator can still type one. The compatible adapter first asks for the endpoint address: `https`, or plain `http` only on a loopback host (`localhost`, `127.0.0.1`, `::1`), with no user name or password in it. Its key is optional.
- Structured output, no tools. Every call asks for the engine's decision schema as a JSON-schema response format; no provider is offered a tool or a tool choice (D38). The answer is parsed against the schema before it is returned.
- No hidden reasoning. Reasoning tokens count against the turn's output limit and delay the reply, so every OpenAI, Anthropic and Google call asks for the least reasoning the model supports. `llm.openai-compatible` sends no reasoning setting, because those servers differ in what they accept; choose a model that does not think before it answers, or turn thinking off on the server.
- What the model sees. The fixed rules are the system message and nothing else is. What the other party said, memory, tool results and notices go into user messages as labelled, JSON-encoded data blocks.
- Failures. Every failure is an `LlmError`: `auth` (no key, 401 or 403), `rate_limit` (429), `unavailable` (5xx or no connection), `timeout` (no answer in time, or the call was cancelled) and `invalid_output` (an answer that does not match the schema). Messages never carry the key, the request or the provider's own text.
- Loading a local model. A model server on this machine drops a model nobody used for a while and needs seconds to load it again, more than a caller should wait. For an endpoint on a loopback address, Cardea asks for one token on a fixed prompt when `cardea start` runs for a receptionist with a phone, and again as each conversation begins, while the greeting is spoken. Nothing waits for the answer, and nothing of a conversation is in it. An endpoint elsewhere is never asked: the call could cost money and there is nothing to load.
- Doctor. It checks only that the key is set, with no network call, and says how to fix a missing one.

## Speech in on a phone line: `stt.google`

`stt.google` (PANT-3672) hears a Plivo call with the Google transcription that meetings and the Talk page use, so a receptionist on a Google model needs no Deepgram account.

- **The key.** Its own `API_KEY`, else the one of the receptionist's Google model. `cardea settings wizard <slug> stt` asks whether to copy the model's key. The page **Phone numbers** chooses it by itself when a Google key is there.
- **The audio.** The line's 8 kHz mu-law goes to Google as 8 kHz PCM. At most ten seconds wait for the socket; more ends the stream with `overflow`.
- **The phrases.** Google's guesses are interim phrases, so a caller can cut a reply. When the voice goes quiet the words so far come as an interim phrase with `quiet: true`, and the model may start on them. After 400 ms of silence the phrase is final; a short number or an unfinished clause gets 1.2 s more.
- **Long calls.** Google ends a transcription after ten minutes. After eight, the adapter opens a new one in the next pause.
- **Failures.** A refused key is `auth`, a used-up quota `rate_limit`, no setup within five seconds `timeout`, and a lost connection `unavailable`. No audio, text, key or message of Google reaches an error or a log.

## Speech out: `tts.openai`

The `tts` capability turns one text into finished audio (`packages/conversation/src/tts.ts`), and an adapter that streams gives raw samples as they are made. It speaks on phone lines whose carrier streams the call audio (Plivo, Telnyx, SignalWire, Bandwidth, Sinch), in meetings, on the browser talk page and in voice samples. Twilio calls (`voice_runtime.carrier_speech`) use Twilio's speech, a LiveKit voice runtime uses its own speech settings, and Gemini Live speaks with its own voice and uses the `tts` adapter only for its fixed lines; each voice's wizard page says so before it is saved (`WHERE_THIS_VOICE_SPEAKS` in `apps/receptionist/src/adapters/tts/byo-voice.ts`).

- **The contract.** `speak({ text, format, timeoutMs, signal })` gives the whole audio in the format asked for, `mp3` or `wav`. The adapter names its `formats` and its longest text (`maxChars`). It throws `TtsError` only, with a fixed `kind` and a message that quotes no key, no text and nothing the provider wrote. Every adapter passes `ttsConformance` from `@cardea/conversation/testing`.
- **The adapter.** `tts.openai` uses OpenAI's speech models through the Vercel AI SDK and gives MP3 and WAV, up to 2,000 characters for each text. What is spoken is sent to OpenAI, which charges for it.
- **xAI voices: `tts.xai`** (PANT-3625). Ara and 27 others, over xAI's own endpoint, because the SDK has no xAI voice that streams. It gives MP3 and WAV, and raw samples as they are made, so a call starts talking sooner. Its `API_KEY` is an xAI key. xAI hears the language of the text itself and has no speaking-style setting, so a character's style is taken and not used. What is spoken is sent to xAI, which charges by the character.
- **Failures.** A text that is empty or too long is refused before any request. A server error, a rate limit or a lost connection is tried again twice within the time limit; a rejected key or a refused request is not. Ending the signal ends the request. An answer that is not audio in the format asked for is an error.
- **Setting it up.** `cardea settings wizard <slug> tts` asks for the model, the voice and whether to copy the key of the receptionist's OpenAI model; without one it asks for a key. First setup does not ask about it. Over the API and MCP the choice waits for an approval.
- **Other providers.** Google's models (`@ai-sdk/google` 4.0.139) give WAV or raw samples and no MP3; Anthropic's package and the OpenAI-compatible one have no speech. An adapter for a provider without MP3 names the formats it has, and a channel that needs MP3 then refuses it. ElevenLabs, Deepgram, Cartesia and any speech server are in "Bring your own voice" below.

## Bring your own voice (PANT-3533)

Four more `tts` adapters speak with a voice the operator brings: their own account, their cloned voices, or a speech server of their own. They make plain HTTP calls through one helper (`createHttpSpeech` in `apps/receptionist/src/adapters/tts/http-speech.ts`), which checks the text, tries a lost or rate-limited call again, maps a refusal to a fixed `TtsError` kind and gives MP3, WAV and a stream of raw samples (mono, 16-bit, 24 kHz) so a meeting hears the first words before the last are made.

| Adapter | Key (secret) | Voices | Notes |
| --- | --- | --- | --- |
| `tts.elevenlabs` | `ELEVENLABS_API_KEY` | the account's, cloned ones included (`GET /v2/voices`) | model `eleven_flash_v2_5` by default; the limit of one text follows the model |
| `tts.deepgram` | `DEEPGRAM_API_KEY`, the one Deepgram listening uses | Deepgram's documented Aura-2 voices; Deepgram has no voice list call and no cloned voices | 2,000 characters a text |
| `tts.cartesia` | `CARTESIA_API_KEY` | the account's own first, then Cartesia's library (`GET /voices`) | model `sonic-3.6` by default; an optional two-letter language |
| `tts.openai-compatible` | `SPEECH_SERVER_KEY`, optional | the server's (`GET {address}/audio/voices`), where it has the call | an address, a model and a voice; the address follows the rules of `llm.openai-compatible`: https anywhere, plain http only on this computer |

- **Voice lists.** `cardea character voices <slug> --provider elevenlabs` (and the API, MCP and the Voices page) asks the provider for the account's voices with the receptionist's own key, at most 100, within 8 seconds. Each voice has an id and, where the provider gives one, a name, a description, a language, tags and a preview address. Those words came from outside: they are returned only as marked data in the `untrusted` field (source `provider`), the Voices page shows them as text, and nothing passes them to a model. When the account cannot be read the list falls back to the documented one with fixed words (`account`), never the provider's error text. A voice id that is in no list can always be typed.
- **Channels.** The four speak wherever the `tts` capability speaks (above). The wizard page of every voice says where it does not, and what speaks there instead. If a reply cannot be spoken on a Plivo call, the line's own Deepgram voice says it and the log says so.
- **Where the audio goes.** The review of the setup names the company that receives what the receptionist says (`ElevenLabs receives what the receptionist says, to speak it.`); a speech server of your own on this computer or your own network keeps it at home, and one at a public address is named by its host.
- **Prices.** `apps/receptionist/src/adapters/prices.ts` holds each provider's price with the page and the day it was read; nothing is estimated.
- **Tests.** `apps/receptionist/test/adapters/tts/byo-voice.test.ts` runs `ttsConformance` on all four over a fake provider, checks the request each provider documents, the account voice lists and the time to the first sound of a stream. The live checks are pending (`tts-elevenlabs`, `tts-deepgram`, `tts-cartesia`, `tts-speech-server` in [live-checks.yaml](live-checks.yaml)): not proven live.

### The smallest working voice

A provider that takes a text and answers with audio needs one descriptor. This one speaks through a made-up `https://voice.example.test/speak` that answers MP3, WAV or raw 24 kHz samples:

```ts
import type { AdapterDescriptor, Scope, TtsAdapter } from '@cardea/conversation';
import { z } from 'zod';
import { createHttpSpeech } from './http-speech.js';

const Settings = z.strictObject({ voice: z.string().min(1).max(64) });

export const exampleSpeech: AdapterDescriptor<'tts'> = {
  descriptorVersion: 1,
  id: 'tts.example',
  capability: 'tts',
  title: 'Example voice',
  summary: 'Speaks replies with an Example voice.',
  firstParty: false,
  settingsVersion: 1,
  settingsSchema: Settings,
  secrets: [{ name: 'EXAMPLE_API_KEY', purpose: 'Example key used to speak replies', required: true }],
  wizardSteps: [
    {
      id: 'voice',
      title: 'The Example voice',
      help: 'What the receptionist says is sent to Example.',
      fields: [
        { name: 'voice', label: 'Voice id', kind: 'text', required: true },
        { name: 'EXAMPLE_API_KEY', label: 'API key', kind: 'secret', required: true },
      ],
    },
  ],
  doctor: async (ctx) => [
    (await ctx.hasSecret('EXAMPLE_API_KEY'))
      ? { level: 'ok', message: 'tts.example: a key is set' }
      : { level: 'fail', message: 'tts.example: no key is set' },
  ],
  async create(scope: Scope, settings: unknown): Promise<TtsAdapter> {
    const { voice } = Settings.parse(settings ?? {});
    return createHttpSpeech({
      id: 'tts.example',
      maxChars: 2000,
      apiKey: await scope.secrets.get('EXAMPLE_API_KEY'),
      wav: 'provider',
      stream: 'pcm',
      call: (want, text, key) => ({
        url: `https://voice.example.test/speak?format=${want}`,
        headers: { authorization: `Bearer ${key ?? ''}`, 'content-type': 'application/json' },
        body: JSON.stringify({ voice, text }),
      }),
    });
  },
};
```

Add it to `ADAPTERS` in `apps/receptionist/src/adapters/index.ts`, give it a plain label in `adapters/labels.ts`, and run `ttsConformance` on it over a fake `fetch`. To list voices, add `voices()` for a documented list and `accountVoices(scope, settings, signal)` for the account's (`TtsVoiceList` in `adapters/tts/voices.ts`); build each voice with `voicesFrom`, which drops what is not a usable id and trims the rest.

## Numbers: `numbers.twilio`

The first `numbers` adapter (s1-numbers-twilio). It wraps the official `twilio` Node SDK in one file, `apps/receptionist/src/adapters/numbers/twilio/client.ts`, behind Cardea's `NumbersAdapter` contract. Nothing is arranged beforehand (D45): the setup wizard asks for everything.

- **Account step.** Asks for the Account SID and Auth Token, both prompted without echo and kept as secrets of this receptionist only (`ACCOUNT_SID`, `AUTH_TOKEN`). The help line prints where to sign up when there is no account yet and where the credentials are shown. `connect` fetches the account and reports whether it is on trial.
- **What a trial limits.** A trial account calls only verified numbers, callers first hear a trial notice, and it may own a single number. The wizard warns and offers to use an existing number or to skip the phone path; upgrading the account removes the limits.
- **Number step.** `search_and_buy`, `use_existing` or `skip`, with a country and an optional area code. A search returns at most 10 local numbers with voice; the monthly price is shown when Twilio's pricing resource reports one, otherwise the price is shown by the carrier at purchase. A purchase spends money, so `buy` refuses, before any call to Twilio, unless the operator types the offer's number back exactly.
- **Bind.** Points the number's voice webhook (POST) and status callback at Cardea's public address; binding the same addresses again changes nothing.
- **Errors.** Every Twilio failure becomes a `NumbersError` of kind `auth`, `not_found`, `quota` or `unavailable` with a message Cardea writes itself; the carrier's message, which can echo the account SID, is never copied, and no credential reaches a message or a log line.
- **Doctor.** Offline: it reports missing credentials as a failure naming the wizard step that sets them, and makes no network call.
- **Contract suite.** `apps/receptionist/test/conformance/numbers.suite.ts` runs against this adapter (over a fake HTTP client) and an in-memory fake; later carriers run it unchanged (D24, D25).

## Memory: `memory.mcp`

`memory.mcp` is Cardea’s first external memory adapter (D18, D33). It connects to any local Model Context Protocol (MCP) memory server over stdio through the official `@modelcontextprotocol/client` SDK (`2.5.0`, Apache-2.0), imported in one file only (`apps/receptionist/src/adapters/memory/mcp/client.ts`).

- **Bundled default and custom servers.** By default (`server: "bundled"`), the adapter runs Cardea’s own file-backed MCP memory server (`cardea memory-server`), storing one JSON file in the adapter’s scope directory, so nothing has to be installed or arranged beforehand (D45). For a custom server (`server: "custom"`), set `command`, optional `args` (up to 16), optional `env_secret_names` (passed from the secrets store; no other environment variables are inherited), optional `tool_map`, and `timeout_ms` (default 5,000). The process is started directly without a shell and stopped when the receptionist stops.
- **Feature table.** Features are declared dynamically from the tools the server lists:

| Feature | Required tools |
| --- | --- |
| `graph` | All eight reference tools (`create_entities`, `create_relations`, `add_observations`, `delete_entities`, `delete_relations`, `read_graph`, `search_nodes`, `open_nodes`) |
| `search` | `search_nodes` |
| `erase` | `delete_entities` plus `read_graph` or `open_nodes` |
| `export` | `read_graph` |
| `conversations` | `put_conversation`, `search_conversations` and `delete_conversations` (below); the bundled server has them |

- **Earlier conversations.** `search_nodes` wants every word of a question, so a server offers three tools of its own for them, each with a `scope` (the receptionist) and a `contact`:
  - `put_conversation { scope, contact, id, day, text, spoken }` keeps one, in place of one with the same scope and id. `text` is what comes back, with `Caller:` or `Assistant:` before each line; `spoken` is the same without them and is what is searched.
  - `search_conversations { scope, contact, query, limit?, exclude? }` answers `{ "passages": [{ scope, contact, id, day, text }] }`, best match first, for a question in plain words. A passage of another scope or contact is dropped.
  - `delete_conversations { scope, contact?, id? }` answers `{ "deleted": <number> }`.

  Unlike other writes, a conversation that could not be kept is not queued: it is handed over again at the next start. A deletion is queued.
- **Data lives in the external system and is not copied.** Swapping a receptionist to `memory.mcp` (`cardea settings adapter <slug> memory memory.mcp`) does not migrate or mirror existing data: new per-contact call summaries, contacts, and account records are written to the MCP server while earlier built-in data stays at rest in Cardea’s database. Public knowledge always stays in Cardea’s own database — `memory.mcp`’s `public()` reader is always empty, so external text never reaches callers as public knowledge. To load or refill public knowledge, use `cardea knowledge import`.
- **Trust and outage behaviour.** Every entity is prefixed with `<scopeId>/`; foreign entities are ignored, malformed envelopes are treated as absent and private, and responses are capped at 256 KB and 500 entities per call. During an outage or timeout, reads return nothing and up to 100 writes are queued in the receptionist’s `adapter_kv` (surviving restarts); beyond 100 the oldest write is dropped, counted, and audited with no memory text. `cardea doctor` reports the queued and dropped counts.

## Channel: `channel.meet-browser`

Joins a meeting by its link through a browser bot on the operator's machine (j3-browser-join, D29, D33): [joinly](https://github.com/joinly-ai/joinly) 0.5.4 (MIT), a separate service the operator starts with one printed command. What the operator sees is in [meetings.md](meetings.md#joining-by-link-with-a-browser-bot).

- **Only meetings.** It is added with `cardea meetings joiners add` and is never offered, or accepted, as the channel people call.
- **Google Meet in the operator's Chrome.** Meet does not go through joinly. `google_meet_chrome` is `attach` by default: Cardea starts `google-chrome-stable` on the receptionist's profile (`<adapter dir>/chrome`, signed in by hand) with `--remote-debugging-address=127.0.0.1 --remote-debugging-port=0` and no automation or test switch, reads the chosen port from `DevToolsActivePort` in the profile, and attaches with `playwright-core`'s `connectOverCDP` (`attach.ts`). A debugging address that is not loopback is refused. Leaving the meeting sends `Browser.close` and stops the process, which closes the port. `launch` keeps the earlier Playwright-launched Chrome for tests.
- **Display.** `display` is a capability of the joiner with one adapter per way of getting a display (`display.ts`): `gamescope-headless` (only where a Vulkan device exists), `xvfb`, `existing` (only with `display_existing_ok`) and `desktop` (an explicit choice at the terminal only). `auto`, the default, never picks `desktop`. One display per service, shared by every receptionist; Chrome and the display programs start with an allowlisted environment (`PATH`, `HOME`, `LANG`, `TZ`, `TMPDIR` and the display's `DISPLAY`). The joiner check proves the display by starting Chrome on it. See [meetings.md](meetings.md#the-display).
- **Camera.** `meet_camera` is `stills` by default, or `character.live-face`: the character's own glTF/VRM model drawn with WebGL on the Meet camera, moved by `character.state` and the voice's loudness, with the stills whenever frames miss the 15 fps budget (`apps/receptionist/src/character/live-face/`). The model comes from the character's adapter (`character.flayr`, `character.local`); `CARDEA_LIVE_FACE_TEST_MODEL` names a stand-in for tests, which the camera labels as such. See [meetings.md](meetings.md#joining-by-link-with-a-browser-bot).
- **Speech.** `speech` is `captions` by default: the receptionist reads Meet's captions and speaks with the character voice. With `voice_runtime` and `voice_runtime.livekit` chosen and running (s1-livekit-meetings), each Google Meet gets its own room on the receptionist's local LiveKit server, named `meet-<slug>-<random>` and registered before the page joins (`apps/receptionist/src/adapters/voice-runtime/livekit/meeting.ts`). The Meet tab loads the `livekit-client` bundle and joins as `caller` with a token for that room only. It publishes only the other participants' audio, taken from Meet's decoder and its remote tracks, and never the bot's own output. It plays the agent track into the bot's microphone with the [room sound](room-sound.md) loop under it. Takeover pauses the loop for that meeting only. When LiveKit is not running, or the page cannot join the room, the meeting uses captions. Zoom and Teams through joinly are unchanged. The live check is pending (PANT-3075).
- **Only this machine.** `loopback_url` (default `http://127.0.0.1:8765`) must be an `http` address of the loopback interface without a path. Every request passes one function that refuses any other address and follows no redirect.
- **The wire.** MCP over HTTP through `@modelcontextprotocol/client` (`2.5.0`, Apache-2.0), imported in `apps/receptionist/src/adapters/channel/meet-browser/client.ts` only. One connection is one meeting and one browser. It calls `join_meeting`, `leave_meeting`, `speak_text` and `get_participants`, reads `transcript://live`, and calls nothing else the bot offers.
- **No secret.** The bot's interface takes none.
- **Trust.** The bot's text is matched against fixed patterns and dropped; a result is an enum. A speaker's name is an untrusted label of at most 120 characters, an utterance is at most 4,000.
- **Doctor.** `cardea doctor` asks `/health` on the loopback address and nothing beyond this machine. It opens no browser.
- **Contract suite.** `apps/receptionist/test/conformance/meeting-join.suite.ts`, over `apps/receptionist/test/support/fake-meet-bot.ts`.

## Channel: `channel.meet-hosted`

Joins a meeting by its link through a hosted service, Recall.ai (j3-hosted-bot-join, D29, D33). What the operator sees is in [meetings.md](meetings.md#joining-by-link-with-a-hosted-bot).

- **Only meetings.** It is added with `cardea meetings joiners add`, by a person who agreed that a third party hears the meeting, and is never offered, or accepted, as the channel people call.
- **The wire.** Plain HTTPS to `https://<region>.recall.ai/api/v1`, and to no other host; a redirect is an error. It creates a bot, looks at it, plays and stops a clip, and takes it out. No package is used.
- **What is heard** comes to `/hooks/<route id>/events` on the public listener: `transcript.data`, `participant_events.join` and `participant_events.leave`. The state of the bot is asked for instead, because the service reports it to one address per account.
- **Two secrets**, `API_KEY` and `SIGNING_SECRET`, of one receptionist only. The second checks HMAC-SHA256 over `webhook-id.webhook-timestamp.body` and the age of each request.
- **Speech** goes through the receptionist's `tts` adapter, which has to give MP3. A reply is cut after sentences into clips of at most 600 characters.
- **Trust.** The service's codes are matched against a fixed list and everything else it writes is dropped. A speaker's name is an untrusted label of at most 120 characters, an utterance is at most 4,000; an address or anything else about a participant is not read.
- **Retries.** A create request is tried four times at most, with one idempotency key. A bot that may exist without an answer is found by the meeting's mark on it and taken out.
- **Contract suite.** `apps/receptionist/test/conformance/meeting-join.suite.ts`, over `apps/receptionist/test/support/fake-hosted-bot.ts`. Not yet run against the real service.

## Phone agent: `phone_agent.retell`

The contract is `apps/receptionist/src/contracts/phone-agent.ts`; the core that writes the instructions and answers the questions is `apps/receptionist/src/phone-agent/` and names no provider. An adapter can check its key, list voices and numbers, publish, attach a number, remove, verify a request and parse one into a question or an ended call. Everything about the provider stays in the adapter (`apps/receptionist/src/adapters/phone-agent/retell/`).

- **Secret.** One, the Retell API key (`<scope>/phone_agent.retell/API_KEY`). It authenticates calls to Retell (Bearer) and is the key Retell signs its requests with.
- **Settings.** `base_url` (default `https://api.retellai.com`; `http` only to a loopback address, for tests), `voice_id`, `number` (E.164, already in the Retell account), `max_call_minutes` (default 10) and `retention_days` (default 30).
- **Publish.** `POST /create-retell-llm` (prompt, opening line and the three custom tools, `timeout_ms` 8000, `max_retry` 0) then `POST /create-agent` with the ended webhook; later publishes use `PATCH /update-retell-llm/{id}` and `PATCH /update-agent/{id}`. The number is attached with `PATCH /update-phone-number/{number}` (`inbound_agents`). A number is never bought.
- **Routes.** `ask` and `ended`, both `rawBody`, under each receptionist's opaque route id on the public listener. `X-Retell-Signature: v=<ms>,d=<hex>` is HMAC-SHA256 over the body and the timestamp, keyed with the API key; a request more than five minutes off is refused. `call_ended` is `{event, call}`; a missing end is fetched once with `GET /v2/get-call/{id}`.
- **Remove.** Detaches the number and deletes the agent and the LLM. The delete endpoints are assumed from Retell's naming and are not yet proven live.

## Phone agent: `phone_agent.plivo`

The second `phone_agent` adapter (PANT-3647), over Plivo's Agents API. It needed no change in `apps/receptionist/src/phone-agent/`; everything about Plivo is in `apps/receptionist/src/adapters/phone-agent/plivo/`.

- **Account.** The Agents API works only for a main account in Plivo's US region with AI agents turned on. A 403 on the key check says that: a subaccount or an India-region account cannot use it.
- **Secrets.** `AUTH_ID` and `AUTH_TOKEN` (HTTP Basic, the same names as `numbers.plivo`), and `ACTIONS_KEY`, which Cardea makes itself (32 random bytes, hex) the first time the adapter is set up for a receptionist and keeps in the receptionist's secrets. Nobody types it.
- **Settings.** `base_url` (default `https://api.plivo.com`; `http` only to a loopback address, for tests), `number` (E.164, already in the account), `max_call_minutes` (default 10, written into the instructions: Plivo has no call-length setting Cardea knows of) and `retention_days` (default 30). The voice is chosen in Plivo's agent builder.
- **Publish.** One agent flow under `/v1/Account/<auth_id>/AgentFlow/`: a start node, one `ai_agent_v2` node, an `http_request` node that tells Cardea the call ended, and an end node. Every node, intent and action id is Cardea's own UUID v4, kept in the published agent's parts and sent back unchanged on update. The full graph is sent each time (`POST AgentFlow/<id>/` with `allow_node_deletion`), and every intent of the AI node and its `error` handle are wired. Plivo drops `first_response`, so the opening line is the first thing in the instructions. Publishing is a second call, `POST AgentFlow/<id>/Publish`; a 422 there names the node and field, and Cardea says it in plain words.
- **Questions.** `free_times`, `ask_for_time` and `take_message` are `HTTP` actions that post to the receptionist's `ask` route. Plivo signs nothing an action sends, and an action can only carry headers, so each carries `Authorization: Bearer <ACTIONS_KEY>`. Cardea compares it in constant time, then looks the run up at Plivo (`GET AgentFlow/<id>/Run/<run>/`): a run of another agent, an unknown run, or one that ended more than five minutes ago gets the fixed public 404.
- **Ended and the transcript.** The `http_request` node posts the run id to the `ended` route; Cardea reads the run from Plivo and takes the transcript from its `logs`. Plivo calls that shape unstable, so the transcript is best effort.
- **Number.** Plivo documents no call that puts an agent on a number. Cardea finds the agent's application (its name holds `PLIVO_CX` and the agent id), sets the number's `app_id` to it (`POST Number/<digits>/`), and reads `GET AgentFlow/<id>/Number/` back. If that does not work it says so and names the page: `https://cx.plivo.com/agent/builder/<agent id>`, the Phone Numbers tab.
- **Remove.** Takes the number off (an empty `app_id`) when it points at a Plivo agent application (`PLIVO_CX`; a number set up for anything else is left as it is), then `DELETE AgentFlow/<id>/`. A number is never bought.
- **Not yet proven live** (`phone-agent-plivo` in [live-checks.yaml](live-checks.yaml)): the field names of the HTTP action and the `http_request` node, the variable names, the run's log shape, the application naming and the unlink.
