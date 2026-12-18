# myind-chats 0.8.0: audit fixes (index file per version, analyse budget, faster hook)

**Date:** 2026-12-18
**Type:** Fix

## Summary

An audit of analyse / fetch / context on the owner's real library (request 64) found three things. `ask` took 9–14 s
because the installed 0.7.0 hooks and 0.8.0 shared `~/.myind/chats.db` and rebuilt each other's index; a cited chat
once failed to open mid-rebuild. `analyse --today` handed the agent ≈9.5k tokens for 4 chats. Every prompt hook loaded
the graph modules it only needs when the index is rebuilt. The worker version had been left at 0.7.0.

## Changes

- `lib/config.mjs`: index file `chats-v3.db` (one file per index format).
- `lib/read.mjs`: `analyse` stays within `--budget` (default 6000 tokens): rules, template and saved insights first,
  the rest shared equally; `fitChat` shortens replies (2500 → 1200 → 600 → 300 characters) before dropping older
  messages (60 → 30 → 16 → 8); footer with the token count; `--json` carries `tokens` and `budget`.
- `lib/index-db.mjs`: `vendor/graph.js` and `vendor/sessions.js` load on first use (require of an ES module; the CLI
  already needs Node 22.18+).
- `worker/version.mjs`: 0.8.0. `myind-chats.mjs` help and `skills/chats/SKILL.md`: the analyse budget.

## Measured (real library, load average 45–120)

| | Before | After |
|---|---|---|
| `ask` | 9.6 / 14.1 / 12.6 / 0.9 s | 0.6–1.0 s |
| `analyse --today` (4 chats) | 38,329 chars | 9,464 chars (≈2,606 tokens of 6,000) |
| prompt hook | ~1,000–1,080 ms | 795–983 ms |

## Tests

`npm test`: 155, 154 pass, 1 skipped, 0 fail (load average 14; the hook-speed test failed only at load 100+).
Vendored modules refreshed at ai-chat-organizer `9b95e0f`.

## Files Modified

- `plugins/myind/scripts/chats/lib/config.mjs`, `lib/read.mjs`, `lib/index-db.mjs`, `myind-chats.mjs`,
  `plugins/myind/worker/version.mjs`, `plugins/myind/skills/chats/SKILL.md`, `tools/chats/read.test.mjs`

## 0.8.1 (same day, end-to-end check after install)

- `hook.mjs`: request words ("search", "find", "show", "tell", "chat", "about" …) no longer count as what a chat is
  about, and a match needs 60% of the query's rarity (was 50%). "search my chats and tell me what I asked" now
  matches nothing instead of any chat that says "search". Test added in `tools/chats/hooks.test.mjs`.
- Version 0.8.1 in `package.json`, `plugin.json`, `worker/version.mjs`.
