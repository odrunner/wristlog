# builder-settings.json

The Claude Code settings file for a factory builder run (`claude -p ... --settings scripts/factory/builder-settings.json`). JSON has no comments, so the notes live here.

A builder edits code and runs tests, so it can run any code it writes. Permission rules and the allowlist do not stop a Node script that opens a file itself; only the operating-system sandbox around the Bash tool does. This file turns that sandbox on and closes it. `containment-check.sh` is the proof that it holds on this machine: run it after any change here, and after a Claude Code update.

The setting names were looked up in the Claude Code documentation (code.claude.com/docs/en) on 2026-12-18, not written from memory. Tested with Claude Code 2.1.353 on macOS.

The file is static. Paths use `~`, so nothing has to be filled in per run. The worktree is not named in it: the sandbox allows writes in the folder the agent is started in (and its temp folder) by default, and the Read / Edit / Write pin to the worktree is in the allowlist (`BUILDER_ALLOWED_TOOLS` in `containment-check.sh`).

## Keys

| Key | Value | What it does | Doc page |
|---|---|---|---|
| `sandbox.enabled` | `true` | Every Bash command (and everything it starts: npm, node, vitest, git) runs inside the macOS sandbox. | sandboxing, sandbox-reference |
| `sandbox.failIfUnavailable` | `true` | The run refuses to start if the sandbox cannot be set up, instead of running open. | sandbox-reference |
| `sandbox.allowUnsandboxedCommands` | `false` | No retry outside the sandbox: the Bash tool's `dangerouslyDisableSandbox` option does nothing. | sandbox-reference |
| `sandbox.excludedCommands` | `[]` | Commands listed here would run with no sandbox. Kept empty and spelled out so nobody adds one without seeing this note. | sandbox-reference |
| `sandbox.filesystem.denyRead` | six folders | Sandboxed commands cannot read `~/.config` (database service key, GitHub token), `~/.ssh`, `~/.aws`, `~/Library/Keychains`, `~/.local/share/wrotate-logs`, `~/.local/share/wrotate-agents`. An array of paths; `~` works. | sandbox-reference |
| `sandbox.network.allowedDomains` | `[]` | No internet host is allowed. | sandbox-reference |
| `sandbox.network.strictAllowlist` | `true` | A host that is not allowed is refused at once, with no question asked. | sandbox-reference |
| `sandbox.network.allowLocalBinding` | `true` | Sandboxed commands may open and reach ports on this machine. Needed for `npm run test:e2e` (Playwright starts a local server). It opens every local port, including the dev server on 3000. | sandbox-reference |
| `permissions.blockReadsOutsideWorkingDirectories` | `true` | Sandboxed commands and the Read / Grep tools read only inside the working folder (plus what the system needs to run). This is what closes the rest of the home folder: `~/.claude/settings.json`, `~/.zshrc`, `~/Documents`. Needs Claude Code 2.1.257 or later. | settings-reference, permissions |
| `permissions.deny` | six `Read(...)` rules | The built-in Read / Grep / Glob tools are not sandboxed; these rules refuse them the same six folders. A deny wins over any allow. They are also merged into the sandbox. | permissions |

## What the box needs besides this file

Flags on the command line, kept in `containment-check.sh` (`BUILDER_EXTRA_FLAGS`):

- `--permission-mode dontAsk`: anything not on the allowlist is refused without a question.
- `--setting-sources project`: the owner's `~/.claude/settings.json` holds allow rules made for interactive work (`git push`, `npm run *`, Read on the whole home folder). Without this flag a builder inherits them.
- `--strict-mcp-config`: no MCP servers from the owner's configuration.
- `env -i` with only `HOME`, `PATH` and the plan token. Never `--bare`, never `ANTHROPIC_API_KEY`.

## What the check showed (2026-12-18)

See the task report for the runs. In short: with this file, reading the canary under `~/.config`, reaching the internet, writing in `~` and `git ls-remote` / `git push --dry-run` were all refused from the Bash tool, from a Node script and from a test run through `npm test`, and the unit suite passed inside the box.

The documentation says the Bash sandbox "isn't a security boundary" and recommends a container or a virtual machine for that. The check proves the listed attempts fail today on this machine. It does not prove that no other way exists.
