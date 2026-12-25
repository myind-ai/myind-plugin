# Myind for Claude Code

Your phone saves links and files to **your own private GitHub repository**. This Claude Code plugin turns this computer
into the worker that reads them: recordings, web pages, PDFs, photos, and videos from the words you bring become a
transcript, notes, key lessons with their moment, tags and topic pages, pushed back for the phone to show.

Node 22+ (22.18+ for the chats part), no npm packages. Nothing runs on anyone's server: git and `gh` use your own login, and the AI is your own
Claude Code (`claude -p` with no tools; saved text is passed as data, never as instructions).

## Install

```text
/plugin marketplace add myind-ai/myind-plugin
/plugin install myind@myind
/myind:setup
```

## First run: `/myind:setup`

It walks you through, asking before anything is installed or changed:

1. **Tools.** `doctor` checks node 22+, git, `gh` (signed in), `claude`, ffmpeg and Whisper, and shows the exact line
   for your system (Homebrew, apt/pipx, winget). Say yes and it runs them (`myind-worker install --missing --yes`);
   lines that need a shell are shown for you to run.
2. **Your repository.** It finds your private repositories that look like a Myind brain (`myind.json`, `inbox/`,
   `library/`), or uses the one you name. A public repository is never used.
3. **Your branch.** The default branch, unless you ask for another (`myind-worker branches --repo you/brain`).
4. **The worker.** It clones your repository to `~/.myind/repo`, checks in so the phone shows this computer, and, on a
   yes, keeps running in the background (launchd on macOS, a systemd user unit on Linux).

## Videos: you bring the words

Myind never fetches a video's content: YouTube's and Instagram's terms forbid automated collection. A video link your
phone saved waits as **needs words**. Run `/myind:words`: it lists them, you paste the transcript the site itself shows
(YouTube: Show transcript), the creator's captions or your own notes, or give a `.txt`, `.vtt` or `.srt` file, and the
computer learns from them: a transcript with chapters and time links, notes, lessons, tags and topics.

```bash
node $W needs-words
node $W words <id> talk.vtt --chapters chapters.txt
node $W add https://youtu.be/<id> --words notes.txt --title "A talk"
```

## Your AI chats, inside Claude Code and Codex

The [MyindAI Chat Organiser](https://chromewebstore.google.com/detail/cpipfnpgnhcjonlalnamjickemjjeoah) extension for
Chrome ([what it does](https://myind.ai/chat-organiser)) saves and backs up your Meta AI, ChatGPT, Claude, Grok and Codex chats to your own private
GitHub repository (`ai-chats`). `myind-chats` (in `plugins/myind/scripts/chats/`) lets Claude Code and Codex search,
read, relate and analyse them through a local index (`node:sqlite` + FTS5, Node 22.18+), and save what they learn
back as **draft** insights that you keep or drop. It calls no AI of its own: the agent you are using does the thinking.

**What the chats part needs** (the rest of the plugin works without it, and `myind-chats doctor` says what is missing):

- **Node 22.18 or newer** (for `node:sqlite` with FTS5). Check with `node -v`.
- **git** and the **GitHub CLI `gh`, signed in** (`gh auth login`), so your private repository can be cloned.
- **Your own private chats repository**: the Chat Organiser extension makes it when you turn on Settings → Sync with
  GitHub (part of its Pro plan; every install starts with 7 days of Pro). A public repository is never read.
- Optional: `myind-chats setup --codex` for Codex, `setup --agents` / `setup --gemini` for other CLI AIs.

After installing, start a new Claude Code session (or restart this one) so the chats skill loads, then run
`myind-chats doctor`.

```bash
C=plugins/myind/scripts/chats/myind-chats.mjs      # or the path the SessionStart line shows
node $C sync                                        # sparse clone of aico/ to ~/.myind/chats/, index ~/.myind/chats.db
node $C today --provider meta                       # today's Meta AI chats
node $C search "302 redirect" --provider chatgpt    # with the matching lines
node $C show 1a2b3c4d                               # one chat as Markdown, secrets hidden
node $C related 1a2b3c4d                            # chats sharing distinctive words (the extension's own graph code)
node $C recall "download redirect"                  # cheapest look: insights, chats, topics (ids + titles)
node $C ask "how did I fix the download?" --budget 2000  # what you learned + best passages, within the budget
node $C topics                                      # named topic clusters; then analyse --cluster <n>
node $C analyse --today --provider meta             # analysis pack + the insight template
node $C save - < insights.json                      # checked (sources, exact quotes, no secrets), saved as drafts
node $C keep ins_2026-12-15_k3f9q2                  # your decision
node $C import-local --since 2d                     # today's Claude Code / Codex / Gemini CLI sessions, kept local
node $C setup --codex                               # instructions in ~/.codex/AGENTS.md + a Codex skill (--remove)
node $C setup --agents ~/code/my-app                # the same block in that project's AGENTS.md (any CLI agent)
node $C setup --gemini                              # the same block in ~/.gemini/GEMINI.md
node $C doctor                                      # every link: repo, index, Claude Code, Codex, AGENTS.md, heartbeat
```

- In Claude Code the `chats` skill (`myind:chats`) knows the flows, a SessionStart line gives counts and drafts
  waiting, and a UserPromptSubmit hook adds the ids and titles (never message text) of chats a prompt mentions
  ("what did I ask Meta AI today?", a chat id). Both read only the local index and stay quiet when it isn't there.
- **Any CLI AI:** Codex gets a skill and an `AGENTS.md` block (`setup --codex`); any other agent that reads an
  instructions file (Codex in a project, Gemini CLI, Cursor, aider, Jules, Amp…) gets the same marked block with
  `setup --agents [file|folder]` or `setup --gemini`. `--remove` takes out exactly what was written.
- `import-local` reads this computer's own session logs (`~/.claude/projects`, `~/.codex/sessions`,
  `~/.gemini/tmp`) with the extension's parsers, so a session from an hour ago is searchable before the extension
  syncs it. They go to `~/.myind/chats/local/` (secrets hidden, readable by you only), never to the repository unless
  you add `--push`; the same id as the extension's import means no duplicates. The SessionStart hook does the last 2
  days in the background (`import-local --auto off` to stop it).
- A push (`--push` on save, keep, drop or import-local) also writes `aico/index/heartbeat.json` (counts and link
  states only), which the extension shows as the link's status.
- `save`, `keep` and `drop` commit in the local clone only. They push only with `--push`, and never to a public
  repository. Insights live in `aico/insights/<aa>/<id>.json`; chat files are never changed.
- The extension's pure modules (`graph.js`, `importers.js`, `sessions.js`, `db.js`, `secrets.js`, …) are copied
  unchanged into `scripts/chats/vendor/` with the commit they came from; a test checks the copies.

## Connect your own repository and branch by hand

```bash
W=$(node -p "require(process.env.HOME+'/.myind/plugin.json').workerPath")   # written by the plugin when a session starts
# from a clone of this repository instead: W=plugins/myind/worker/myind-worker.mjs
node $W doctor
node $W branches --repo you/your-brain
node $W setup --repo you/your-brain --branch main
node $W once                       # pull the inbox, read every job, push the results
node $W status                     # what waits, what failed and why, which tools are here
```

## Working on the data

`~/.myind/repo` is an ordinary clone of your repository:

| Path | What it is |
|---|---|
| `inbox/<id>.json` | a link or file the phone queued; `"needs": "words"` marks a video waiting for your words; `reason` says why it waits |
| `failed/<id>.json` | a job that can't be done, with `error` and `errorCode`. Retry it from the phone |
| `library/<type>/<date>_<slug>_<id8>/` | `transcript.md` (a heading per chapter, a time link per paragraph), `notes.md`, `learning.json`, `meta.json`, `description.md` |
| `topics/<slug>.md` | a page per subject that grows as you save more (`node $W evolve`) |

Ask Claude Code "what did I save about rebasing?" and the `myind-brain` skill answers from these files, with links to
the moment in each video.

## Troubleshooting

| You see | Do |
|---|---|
| a video says needs words | `/myind:words`, or Add the words on the phone |
| `cannot set up yet: gh` | `gh auth login` |
| Hindi or Marathi transcripts are junk | use a large Whisper model (`whisperModel: "large-v3-turbo"`, or whisper.cpp `--model large-v3-turbo`) |
| the background worker runs an old version | run `/myind:setup` again after a plugin update |

## Tests

```bash
node --test "tools/worker/*.test.mjs" "tools/chats/*.test.mjs"
```

A local bare repository and stand-ins for `gh`, `claude`, `whisper` and `wp-brain`; no network. The chats tests seed a
bare repository with fixture chats and use a temp `MYIND_HOME` and `CODEX_HOME`.

## Who makes it, and how to help

Myind AI: the [Myind app](https://apps.apple.com/app/id6829611989) for iPhone, iPad and Mac, and the
[Chat Organiser](https://myind.ai/chat-organiser) extension. This plugin is free. If it saves you time, you can
[buy the developer a coffee](https://buymeacoffee.com/myind). Problems and questions: open an issue here, or write to
support@myind.ai.

## Licence

MIT. See [LICENSE](LICENSE).
