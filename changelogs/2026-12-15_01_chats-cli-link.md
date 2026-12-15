# myind-chats 0.7.0: this computer's CLI sessions, any CLI agent, and link states

**Date:** 2026-12-15
**Type:** Feature

## Summary

The link between the MyindAI Chat Organiser's chats and the CLI agents now covers the whole flow. `import-local` reads
this computer's Claude Code, Codex and Gemini CLI session logs with the extension's own parsers, so a session from an
hour ago is searchable before the extension syncs it; they stay in a local cache unless the owner adds `--push`.
`setup --agents` / `--gemini` give any agent that reads an instructions file the same commands Codex gets.
`doctor` reports every link, and a push writes a small heartbeat the extension shows as the link's status.

## Changes

- `import-local [--since 7d] [--claude-code] [--codex-cli] [--gemini-cli] [--push]`: reads `~/.claude/projects/*/*.jsonl`
  (not subagent transcripts), `$CODEX_HOME/sessions/**/rollout-*.jsonl`, `~/.gemini/tmp/*/chats/session-*.json` with
  `parseClaudeCode`, `parseCodexCli`, `parseGeminiCli` (vendored, unchanged). Same ids as the extension's import, so a
  session the repository already has (as many messages or more) is skipped, and one it gets later is dropped from the
  cache. Secrets hidden before writing (title, messages, files, first prompt); `secretCount` and the extension's
  `contentHash` kept. Unchanged log files are skipped by size and time. Cache: `~/.myind/chats/local/` (0700/0600).
- The index key is the clone's HEAD plus a stamp of the local cache, so an import rebuilds the index; `readAll` merges
  local sessions (a repository copy with as many messages wins). `show` reads `local:` paths from the cache.
- `import-local --auto on|off`; the SessionStart hook's background job is now `sync --quiet --local` (pull when older
  than 10 min, import the last 2 days when the last import is older than 10 min).
- `import-local --push`: copies the touched sessions into the clone, commits, pushes (private repository only).
- `setup --agents [file|folder]` (default `./AGENTS.md`) and `setup --gemini` (`~/.gemini/GEMINI.md`): the marked
  block; idempotent; `--remove` restores the file exactly or deletes a file it created. Files it wrote are remembered.
- `doctor`: local sessions and auto state, Claude Code plugin (installed / old without the chats skill / not
  installed), Codex skill + AGENTS.md, each AGENTS.md / GEMINI.md block (FIX when its CLI path no longer exists), heartbeat.
- Heartbeat `aico/index/heartbeat.json` (`aico.heartbeat/1`: agent, version, device, at, counts, link states; no chat
  text or titles), written only in a commit that is pushed to a private repository.
- Version 0.7.0 (plugin.json, package.json, worker/version.mjs).

## Files Created

- `plugins/myind/scripts/chats/lib/local.mjs`, `lib/links.mjs`, `lib/heartbeat.mjs`
- `tools/chats/local.test.mjs` (7 tests)

## Files Modified

- `plugins/myind/scripts/chats/myind-chats.mjs`: `import-local`, `setup --agents/--gemini`, doctor links, `sync --local`, help
- `lib/setup.mjs`: block write/remove shared by Codex and `--agents`; instructions mention `import-local`
- `lib/config.mjs`: `localRoot`, `readLocalState`, `localStamp`
- `lib/index-db.mjs`: keyed index state, `readAll` merges local sessions
- `lib/chats.mjs`: `local:` paths
- `lib/insights.mjs`: `commit` and `writeJson` exported; heartbeat added to pushed commits
- `hook.mjs`: background `sync --local`
- `tools/chats/setup.test.mjs`: `--agents`, `--gemini`, doctor link states (3 tests)
- `skills/chats/SKILL.md`, `README.md`, `plugins/myind/README.md`

## Proof

- Tests: `npm test` 146/149 at first run, the 2 failures were the version check before `worker/version.mjs` was
  bumped; re-run of those files 20/20; `tools/chats/local.test.mjs` 7/7, `tools/chats/setup.test.mjs` 7/7.
- Real data (counts only): `import-local --since 1d` read 242 session files (233 Claude Code, 9 Codex, 0 Gemini CLI),
  kept 232 Claude Code sessions locally (10 MB), 9 Codex sessions were already in the repository; 20.7 s with the
  index rebuild; a re-run skips unchanged files (live sessions still change, so it takes ~12 s). Index: 1,401 chats.
- Live Claude Code: `claude -p --plugin-dir <worktree>/plugins/myind` loaded `myind:chats`, ran myind-chats 3 times
  (search, more searches, show), answered in 5 bullets with 7 citations to 6 real chats (all today's Claude Code
  sessions found through import-local). The owner's global config was not changed.
- Live Codex: `codex exec` (codex-cli 0.177.4) with a temp `CODEX_HOME` after `setup --codex` read the myind-chats
  skill, ran search / ask / show, answered in 5 bullets citing 2 real chats. `~/.codex` was not changed; the temp
  home (with a copy of auth.json) was deleted afterwards.
- Not proven: `--push` and the heartbeat against the real repository (owner's word needed); the owner's installed
  plugin is still 0.5.0, so the installed Claude Code has no chats skill until 0.7.0 is pushed and updated.
