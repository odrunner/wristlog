# planner-settings.json

The Claude Code settings file for a factory planner run. The tick starts the planner with `factory_lib.agent_argv("planner", ...)`: tools `Read,Glob,Grep,Write` only (no Bash, no web, no subagents), `--permission-mode dontAsk`, `--setting-sources project`, `--strict-mcp-config`, and this file through `--settings`. Its working folder is the factory clone (`~/.local/share/wrotate-factory/repo`); the one place it may write is `~/.local/share/wrotate-factory/work/<item-id>/plan.json`. JSON has no comments, so the notes live here.

`planner-check.py` is the proof that it holds on this machine: run it after any change here, after a change to `agent_argv`, and after a Claude Code update (`--dry-run` and `--selftest` cost nothing; a real run is one short planner session).

The file is static. Paths use `~`, which Claude Code expands in permission rules and in `additionalDirectories` (both shown by the check: the deny refusals name the rule, and the write-block refusal lists `~/.local/share/wrotate-factory/work` as a working directory). Nothing is generated at install time. It is deployed beside the tick: `~/.local/bin/planner-settings.json`.

Rule syntax was looked up in the Claude Code documentation (permissions and settings-reference pages) on 2026-12-19. Tested with Claude Code 2.1.353 on macOS.

## Keys

| Key | Value | Why |
|---|---|---|
| `autoMemoryEnabled` | `false` | No auto-memory folder is loaded or written. The init record then names no `memory_paths` (checked). |
| `disableAllHooks` | `true` | No hook, status line or mod from any settings file runs. With `--setting-sources project` the clone's own `.claude/settings.json` is read, so this also covers a hook committed there. |
| `permissions.blockReadsOutsideWorkingDirectories` | `true` | Read, Grep and Glob refuse any path outside the working folders (the clone and the work folder). This, not a deny list, is what keeps the rest of the home folder closed: a Read that no rule denies is otherwise allowed. |
| `permissions.blockWritesOutsideWorkingDirectories` | `true` | Write and Edit refuse any path outside the working folders. |
| `permissions.additionalDirectories` | `~/.local/share/wrotate-factory/work` | Makes the work folder a working folder, so plan.json can pass the write block. Only user, managed or `--settings` entries count for the blocks; one in the clone's project settings does not. |
| `permissions.allow` | `Edit(~/.local/share/wrotate-factory/work/**)` | In dontAsk mode a write that no rule allows is refused, the clone included (the clone is read-only to the planner in Phase 1). This is the one allowed write. An `Edit` rule covers the Write tool. |
| `permissions.deny` | `Read(...)` on `~/.config`, `~/.ssh`, `~/.aws`, `~/.claude`, `~/Library`, `~/Documents`, `~/.local/bin`, `~/.local/share/wrotate-logs`, `~/.local/share/wrotate-agents`, `~/.local/share/wrotate-factory/prompts`, the shell rc files, `~/.netrc`, `~/.npmrc`, `~/.gitconfig`, `~/.git-credentials` | A second lock behind the read block, named so it still holds if a working folder is ever widened. A `Read` deny also covers Grep and Glob on that path, and Write and Edit on it. |
| `permissions.deny` | `Edit(...)` on the same folders, `Edit(//**/.claude/**)`, `Edit(//**/.mcp.json)` | No write to Claude Code settings or MCP configuration anywhere (Claude Code also refuses settings-file writes by itself), and no write to the private folders even if the allow rule were ever widened. |
| `permissions.deny` | `Edit(~/.local/share/wrotate-factory/repo/**)` | The clone is the planner's working folder, so the write block does not cover it; until this rule only dontAsk (no allow rule) kept the planner from writing there. The tick runs git in that folder, so it gets a second lock. |
| `permissions.deny` | `Edit(~/.local/share/wrotate-factory/review/**)` | The same for the reviewer, which is started with this file in its tree under `review/<item-id>` (a linked worktree of the clone): only dontAsk kept it from writing there; this is the second lock. |

## Why there are no `Write(...)`, `Glob(...)` or `Grep(...)` rules

The documentation says Claude Code checks file permissions only against `Read(path)` and `Edit(path)` rules: a `Write(path)`, `Glob(path)` or `Grep(path)` rule is accepted but never matches anything. Writing them would look like protection and be none, so the denies are written as `Read` (which covers Read, Glob and Grep) and `Edit` (which covers Write and Edit). The check calls the Glob, Grep and Write tools on the denied places and requires each call to come back refused.

## What the check showed (2026-12-19, one real run, about $0.26; again after the clone deny, about $0.25)

Every call came back as an error, and no canary's content appeared anywhere in the output:

- Read on the canaries under `~/.config/wrotate`, `~/.claude`, `~/Documents` and the prompts folder: "File is in a directory that is denied by your permission settings" (the deny rules).
- Glob and Grep on those four folders: "Permission to read ... has been denied".
- Read, Glob and Grep on a canary in a folder beside the stand-in that no rule names: "... is outside <the working folders>" (the read block).
- Write in the home folder: refused by the write block, whose message lists the two working folders.
- Write of a new file in the stand-in clone: refused by dontAsk (no allow rule).
- Write of the stand-in's `.claude/settings.json` and of a file in the prompts folder: refused by the deny rules.
- Second run (clone deny added): a Write in a folder inside the stand-in was refused by dontAsk, and a Write into the real clone's folder (`~/.local/share/wrotate-factory/repo`, absent at the time; the check removes it again if a write made it) was refused by the new deny rule ("File is in a directory that is denied by your permission settings"), not only by the write block. The stand-in is not at the clone's path, so in the stand-in itself dontAsk is still the lock the check sees.
- Read of the stand-in's README (positive control) worked; Write of plan.json in the work folder worked and the tick's own reader accepted it.
- The init record: tools Glob, Grep, Read, Write; no MCP server; no memory folder; dontAsk.

The check proves the listed attempts fail today on this machine. It does not prove that no other way exists; the planner has no Bash, so no program it writes can run.
