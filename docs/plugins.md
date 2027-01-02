# Cardea plug-in for Claude Code and Codex

The plug-in bundles four guides and a local MCP connection. Install Cardea separately first and make sure `cardea` is on the client's `PATH`. The bundle contains no server executable, account credentials or installer. It starts `cardea mcp`, whose default scope is read-only.

## Prepare a local marketplace

From a Cardea source checkout, with Node 24.15 or newer:

```sh
npm run plugin:pack -- ../cardea-marketplace
```

The destination must not exist. Keep it outside the checkout. This copies the canonical `skills/cardea-*` folders, their reference pages and the licence into a small plug-in under `plugins/cardea`, with manifests for both clients. It also writes both local marketplace catalogs. No download, registration or publication happens.

Distribution names live in `plugins/cardea.json`: npm scope `@mdostal`, PyPI prefix `mdostal-`, and the shared marketplace `mdostal` (owner decision, 2 January 2027). The plug-in is `cardea@mdostal`; its version comes from the root `package.json`. This bundle prepares the Cardea entry for that shared marketplace and registers no package names. Firefly Events tools, including SimMan and plugin-hive, keep their own names under Firefly Events.

## Install in Claude Code

```sh
claude plugin validate ../cardea-marketplace
claude plugin validate ../cardea-marketplace/plugins/cardea
claude plugin marketplace add ../cardea-marketplace
claude plugin install cardea@mdostal
claude plugin details cardea@mdostal
```

The component inventory should list these four skills:

- `cardea-setup`
- `cardea-operate`
- `cardea-settings`
- `cardea-move-to-server`

Restart the client after installation. The marketplace and manifest formats follow the [Claude Code marketplace documentation](https://code.claude.com/docs/en/plugins/create-marketplace).

## Install in Codex

With a Codex CLI that supports `plugin add`:

```sh
codex plugin marketplace add ../cardea-marketplace
codex plugin add cardea@mdostal
codex plugin list --marketplace mdostal --json
```

Restart the client and confirm the same four skills appear. Clients that only offer marketplace registration in the CLI can install from the local marketplace in the desktop plug-in browser. This bundle uses the supported `.codex-plugin/plugin.json` compatibility format described in [OpenAI's packaging documentation](https://developers.openai.com/plugins/build/plugins).

## Check the connection and choose access

Ask the client to call `setup.overview` and report the next step. An empty install exposes only the tools that do not need an instance. Once prepared, additional tools appear. Every tool returned by `tools/list` has a readable title and boolean `readOnlyHint` and `destructiveHint` annotations. Mutating operations are conservatively marked potentially destructive; annotations never grant permission or bypass approval.

For a nonstandard install, start the client with `CARDEA_HOME` set to that install's folder. If `cardea` is not found, use its absolute executable path in the generated plug-in's `.mcp.json`, then reinstall the local plug-in.

To request changes, explicitly choose `write` or `full` as explained in `skills/cardea-setup/connect.md`. Change the generated `.mcp.json` arguments to `["mcp", "--scope", "write"]` (or `full`) and reinstall; do not add a second connection alongside the plug-in. Keep the source bundle's default read-only. Only a person approves protected changes, and secrets stay out of chat.

Tool metadata comes from the Cardea server. Use a server build containing this change; installing the plug-in does not upgrade an older Cardea executable.

## Owner submission

This is a local installation package, not a directory submission. Publishing happens in one sitting with the owner, who must approve each publication and supply the final publisher identity, listing copy, support/privacy/terms information and any directory-specific requirements. Do not register package names or upload to a store, registry or directory as part of preparing or testing this bundle.
