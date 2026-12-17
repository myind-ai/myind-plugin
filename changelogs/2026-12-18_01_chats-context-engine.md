# myind-chats 0.8.0: context engine (automated sessions out, shared ranking, token budget, topics)

**Date:** 2026-12-18
**Type:** Feature

## Summary

On the owner's real library, 862 of 991 Claude Code / Codex sessions were not typed by a person: 506 claude-mem
observer runs ("Condense the tool payload…", run from `~/.claude-mem/observer-sessions`), 47 memory-observer runs and
~260 scripted one-shot prompts (image batches, voice-over scripts). They won search, the prompt hook and every `ask`
pack, so Claude Code was handed tool output instead of the owner's chats. They are now marked by the extension's own
rule (`sessions.js automatedIds`, vendored) and left out everywhere unless `--all`. `ask` now ranks with the
extension's `retrieval.js` over FTS5 candidates plus graph neighbours, uses the owner's keep/drop decisions on insights
as feedback, starts with kept insights and stays inside a token budget. New `recall` (ids and titles only) and
`topics` (named clusters of the keyword graph, `graph cluster:n`, `analyse --cluster n`).

## Measured (tools/chats/eval-ask.mjs, owner's real library, 895 typed chats, 200 known-item questions)

| 10-word questions | MRR@5 | right chat first | in top 5 | ms/question |
|---|---|---|---|---|
| 0.7.0 ask | 0.417 | 33% | 56% | 123 |
| 0.8.0 ask | **0.586** | **50.5%** | **71.5%** | 208 |
| retrieval.js over everything (reference) | 0.556 | 47.5% | 71% | 86 |

4-word questions: 0.352 → 0.393 MRR@5. Timings were taken on a loaded machine (load 15–35).
Packs on three real questions: 2,465–3,083 tokens of mostly observer output before → ≈1,900–2,000 of real chats now
(budget 2000). Prompt hook on 9 test prompts: 4 false triggers (incl. "fix the chat header layout") → 0; the 5 real
asks still answer.

## Changes

- `lib/index-db.mjs`: index v3, `auto` and `cluster` columns, `clusters` table; keyword graph over typed chats only;
  `clusterLabel` names clusters from title words shared by 2+ chats (URL codes, markup and home-path words dropped);
  `memoryIndex(chats)` for tests and the eval; every list/search leaves automated sessions out unless `all`.
- `lib/recall.mjs` (new): `rankChats` (FTS5 top 40 + graph neighbours of the top 5 → `retrieval.js`), `focus` (top 5
  messages per chat, windows around the words: buildIndex 510 → 137 ms on a real question), `learnFromInsights`,
  `matchingInsights`, `pack` (insights first, passages best first, shrink then list by id when over budget;
  expansion/graph-only chats listed as "Related", not quoted).
- `lib/read.mjs`: `ask` on the new engine with `--budget`; `recall`, `topics`, `clusterRows`; `graph cluster:n`;
  `analyse --cluster n`.
- `hook.mjs`: "the chat" no longer counts as asking about chats; provider + day needs the person's own use ("I", "my");
  search matches must carry half the query's rarity; automated sessions never listed.
- `myind-chats.mjs`: `recall`, `topics`, `--all`, help text. `skills/chats/SKILL.md`: spend tokens recall → ask → show,
  topics/cluster flow. Version 0.8.0.
- `tools/chats/vendor.mjs` (new): re-vendors the extension modules (now with `retrieval.js`, `ai-context.js`) and
  records hashes at ai-chat-organizer `0fa3fea` (branch feature/auto-sessions).

## Files Created

- `plugins/myind/scripts/chats/lib/recall.mjs`, `plugins/myind/scripts/chats/vendor/retrieval.js`,
  `plugins/myind/scripts/chats/vendor/ai-context.js`, `tools/chats/vendor.mjs`, `tools/chats/eval-ask.mjs`,
  `tools/chats/recall.test.mjs`

## Files Modified

- `plugins/myind/scripts/chats/lib/index-db.mjs`, `lib/store.mjs`, `lib/read.mjs`, `myind-chats.mjs`, `hook.mjs`,
  `vendor/*` (refreshed), `skills/chats/SKILL.md`, `tools/chats/read.test.mjs`, `README.md`,
  `plugins/myind/.claude-plugin/plugin.json`, `package.json` (0.8.0)

## Tests

`npm test`: 155 tests, 154 pass, 1 skipped (pre-existing). Not proven: a live Claude Code session on 0.8.0 (the
installed plugin is 0.7.0 until this branch is pushed and the plugin updated — owner's word).
