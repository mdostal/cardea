# Connect an AI client to Cardea

Cardea serves its tools over MCP with one command, `cardea mcp`. It works on an empty install too. The person adds it to their client; the client starts the command when it needs it.

Choose the scope:

| Scope | Command | What the client can do |
|---|---|---|
| read | `cardea mcp` | See the setup and the status, change nothing |
| write | `cardea mcp --scope write` | Set up, hold test talks, change settings. Use this for setup |
| full | `cardea mcp --scope full` | Also read messages, transcripts and contacts, and ask for a move to a server or an update |

No scope lets a client approve anything. A client on this machine acts with the person's own authority, so connect only a client you trust, and start with the smallest scope that does the job.

If the client does not find `cardea`, use the full path that `command -v cardea` prints. If the install is not in the usual folder, set `CARDEA_HOME` to it, as below; leave `env` out otherwise.

## Claude Code

```sh
claude mcp add cardea -- cardea mcp --scope write
```

Or in `.mcp.json` in the project:

```json
{
  "mcpServers": {
    "cardea": {
      "command": "cardea",
      "args": ["mcp", "--scope", "write"]
    }
  }
}
```

## Codex

```sh
codex mcp add cardea -- cardea mcp --scope write
```

Or in `config.toml` in the Codex folder:

```toml
[mcp_servers.cardea]
command = "cardea"
args = ["mcp", "--scope", "write"]
```

## Any other MCP client (stdio)

Most clients take the same JSON as above. In general: transport stdio, command `cardea`, arguments `mcp`, `--scope`, `write`. With an install in another folder:

```json
{
  "mcpServers": {
    "cardea": {
      "command": "/full/path/to/cardea",
      "args": ["mcp", "--scope", "write"],
      "env": { "CARDEA_HOME": "/full/path/to/the/home" }
    }
  }
}
```

A running Cardea can also serve MCP over HTTP on its own machine; it is off by default. `docs/control-surfaces.md` in the Cardea source says how.

## The skills

For Claude Code and Codex, the local plug-in bundles all four skills and the MCP connection, with read-only access by default. See `docs/plugins.md` in the source (or the bundled README). Choose write access explicitly before asking it to set up or change an install.

A client without skills reads the same guides as MCP prompts (`set_up`, `daily_use`, `change_settings`, `move_to_server`, `troubleshoot`) or as `cardea://guide/` resources; there is nothing to install. For a client that loads skills from a folder, copy the four folders in `skills/` of the Cardea source into it. After the one-line install that source is in `.local/share/cardea-app/app/skills` in your home folder.

## Check it

Ask the client: "Use Cardea's setup overview and tell me the next step."
