// import-local: today's Claude Code, Codex and Gemini CLI sessions, read straight from this computer's own logs with the
// extension's own parsers (vendor/importers.js, vendor/importers-agents.js), so they can be searched before the
// extension has imported and synced them. They go to a local cache (~/.myind/chats/local, same layout as the
// repository), never to the repository, unless the owner says --push. Secrets are hidden before anything is written.
// Same id as the extension's import ("claude-code:<session>", "codex-cli:<session>", "gemini-cli:<session>"), so a
// session already in the repository is not duplicated: the repository copy wins when it has as many messages.
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { hashChat } from '../vendor/db.js'
import { parseGeminiCli } from '../vendor/importers-agents.js'
import { parseClaudeCode, parseCodexCli } from '../vendor/importers.js'
import { redactChat, redactText, scanChat } from '../vendor/secrets.js'
import { LOCAL_PREFIX, chatFiles, parseSince, readChatFile } from './chats.mjs'
import { localRoot, localStatePath, readLocalState, readState } from './config.mjs'

/** A session log bigger than this is skipped (a string that size would not fit in memory comfortably). */
const MAX_FILE = 256 * 1024 * 1024

const sha1 = (s) => createHash('sha1').update(String(s)).digest('hex')

/** Where each CLI keeps its sessions on this computer. Respects CLAUDE_CONFIG_DIR and CODEX_HOME. */
export const SOURCES = {
	'claude-code': {
		label: 'Claude Code',
		root: () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'),
		// <project>/<session>.jsonl only: subagent transcripts (<session>/subagents/…) are side chains, not sessions
		files: (root) => listFiles(root, 2, (rel) => /^[^/]+\/[^/]+\.jsonl$/.test(rel)),
		parse: (text, file) => parseClaudeCode(text, file.split('/').pop()),
	},
	'codex-cli': {
		label: 'Codex',
		root: () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'),
		files: (root) => listFiles(root, 6, (rel) => /(^|\/)rollout-[^/]*\.jsonl$/.test(rel)),
		parse: (text, file) => parseCodexCli(text, file.split('/').pop()),
	},
	'gemini-cli': {
		label: 'Gemini CLI',
		root: () => join(homedir(), '.gemini', 'tmp'),
		files: (root) => listFiles(root, 3, (rel) => /^[^/]+\/chats\/session-[^/]*\.json$/.test(rel)),
		parse: (text, file) => parseGeminiCli(text, { fileName: file.split('/').pop() }),
	},
}
export const SOURCE_NAMES = Object.keys(SOURCES)

/** Files under root (at most `depth` folders down) whose path relative to root passes `keep`. */
function listFiles(root, depth, keep) {
	const out = []
	const walk = (d, rel, left) => {
		let names
		try {
			names = readdirSync(d, { withFileTypes: true })
		} catch {
			return
		}
		for (const n of names) {
			const r = rel ? `${rel}/${n.name}` : n.name
			if (n.isDirectory()) {
				if (left > 1) walk(join(d, n.name), r, left - 1)
			} else if (n.isFile() && keep(r)) out.push(join(d, n.name))
		}
	}
	walk(root, '', depth)
	return out
}

/** The path the extension gives this chat in the repository (github-sync.js chatPath). */
export function repoPath(c) {
	const h = sha1(c.id)
	const prov = String(c.provider || 'meta').replace(/[^a-z0-9.-]/gi, '_')
	return join('aico', 'chats', prov, h.slice(0, 2), `${h}.json`)
}

const writePrivate = (file, text) => {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
	const tmp = `${file}.${process.pid}.tmp`
	writeFileSync(tmp, text, { mode: 0o600 })
	renameSync(tmp, file)
}

function writeLocalState(state) {
	mkdirSync(localRoot(), { recursive: true, mode: 0o700 })
	try {
		chmodSync(localRoot(), 0o700)
	} catch {
		/* best effort */
	}
	writePrivate(localStatePath(), `${JSON.stringify(state, null, 1)}\n`)
}

/** The extension's chat file: {schema, chat}, the same as github-sync.js chatFile. */
export const chatFileText = (c) => `${JSON.stringify({ schema: 'aico.chat/1', chat: sortKeys(c) }, null, 1)}\n`
const sortKeys = (c) => Object.fromEntries(Object.keys(c).sort().filter((k) => c[k] !== undefined && !['tokens', '_score', '_secretHash', 'path'].includes(k)).map((k) => [k, c[k]]))

/**
 * A parsed session made ready to keep: content hash of the original (the one the extension computes, so an unchanged
 * session is recognised), the number of secrets found, then every secret (messages, files, title, first prompt) hidden.
 */
export function prepare(chat) {
	const contentHash = hashChat(chat.title, chat.messages)
	const secretCount = scanChat(chat).length + (redactText(chat.title).count ? 1 : 0)
	const red = redactChat(chat).chat
	delete red.note
	return { ...red, title: redactText(red.title).text, contentHash, secretCount, messageCount: red.messages.length }
}

/** Every local-only chat, normalised, with its path marked local:. Empty when import-local never ran. */
export function localChats() {
	const root = localRoot()
	if (!existsSync(join(root, 'aico'))) return []
	return chatFiles(root)
		.map((rel) => readChatFile(root, `${LOCAL_PREFIX}${rel}`))
		.filter(Boolean)
}

/** Messages in the repository's copy of this chat, or -1 when the repository doesn't have it. */
function repoMessages(dir, rel) {
	if (!dir || !existsSync(join(dir, rel))) return -1
	try {
		const j = JSON.parse(readFileSync(join(dir, rel), 'utf8'))
		if (j?.deleted) return Infinity // the owner deleted it in the extension: don't bring it back
		return Array.isArray(j?.chat?.messages) ? j.chat.messages.length : 0
	} catch {
		return 0
	}
}

const stampOf = (root) =>
	sha1(
		chatFiles(root)
			.map((rel) => {
				try {
					const c = JSON.parse(readFileSync(join(root, rel), 'utf8')).chat
					return `${c.id}:${c.contentHash}:${c.messages?.length}`
				} catch {
					return rel
				}
			})
			.join('\n'),
	)

/**
 * Reads the session logs changed since `since` (default 7 days) for the chosen sources, and keeps the ones the
 * repository (the clone at `dir`, may be null) doesn't have in full. Unchanged log files are skipped by size and time.
 * Returns counts and the chats touched: { scanned, parsed, unchanged, added, updated, inRepo, empty, tooBig, pruned, chats }.
 */
export function importLocal(dir, { sources = SOURCE_NAMES, since = '7d', now = Date.now() } = {}) {
	const from = parseSince(since, now)
	if (from == null) throw new Error(`--since "${since}" is not understood (try 2d, 12h, 1w, today)`)
	const state = readLocalState()
	state.files ??= {}
	const root = localRoot()
	const r = { scanned: 0, parsed: 0, unchanged: 0, added: 0, updated: 0, inRepo: 0, empty: 0, tooBig: 0, pruned: 0, failed: 0, bySource: {}, chats: [] }
	for (const name of sources) {
		const src = SOURCES[name]
		if (!src) throw new Error(`unknown source ${name} (${SOURCE_NAMES.join(', ')})`)
		const count = (r.bySource[name] = { files: 0, kept: 0 })
		for (const file of src.files(src.root())) {
			let st
			try {
				st = statSync(file)
			} catch {
				continue
			}
			if (st.mtimeMs < from) continue
			r.scanned++
			count.files++
			const prev = state.files[file]
			if (prev && prev.m === st.mtimeMs && prev.s === st.size) {
				r.unchanged++
				if (prev.rel) {
					count.kept++
					r.chats.push({ id: prev.id, rel: prev.rel, source: name, changed: false })
				}
				continue
			}
			if (st.size > MAX_FILE) {
				r.tooBig++
				state.files[file] = { m: st.mtimeMs, s: st.size, id: null, rel: null, why: 'too big' }
				continue
			}
			let chat = null
			try {
				chat = src.parse(readFileSync(file, 'utf8'), file)
			} catch {
				r.failed++
			}
			r.parsed++
			if (!chat?.id || !chat.messages?.length) {
				r.empty++
				state.files[file] = { m: st.mtimeMs, s: st.size, id: null, rel: null }
				continue
			}
			const rel = repoPath(chat)
			const inRepo = repoMessages(dir, rel)
			if (inRepo >= chat.messages.length) {
				r.inRepo++
				if (existsSync(join(root, rel))) rmSync(join(root, rel), { force: true })
				state.files[file] = { m: st.mtimeMs, s: st.size, id: chat.id, rel: null, inRepo: true }
				continue
			}
			const had = existsSync(join(root, rel))
			writePrivate(join(root, rel), chatFileText({ ...prepare(chat), localFrom: name, importedAt: now }))
			had ? r.updated++ : r.added++
			count.kept++
			state.files[file] = { m: st.mtimeMs, s: st.size, id: chat.id, rel }
			r.chats.push({ id: chat.id, rel, source: name, changed: true })
		}
	}
	// a session the extension has since synced in full is dropped from the local cache
	if (dir && existsSync(join(root, 'aico'))) {
		for (const rel of chatFiles(root)) {
			let n = -1
			try {
				n = JSON.parse(readFileSync(join(root, rel), 'utf8')).chat.messages.length
			} catch {
				/* unreadable: leave it */
			}
			if (n >= 0 && repoMessages(dir, rel) >= n) {
				rmSync(join(root, rel), { force: true })
				for (const v of Object.values(state.files)) if (v.rel === rel) Object.assign(v, { rel: null, inRepo: true })
				r.pruned++
				r.chats = r.chats.filter((x) => x.rel !== rel)
			}
		}
	}
	state.stamp = existsSync(join(root, 'aico')) ? stampOf(root) : ''
	state.lastRun = now
	state.lastSince = since
	writeLocalState(state)
	r.local = existsSync(join(root, 'aico')) ? chatFiles(root).length : 0
	return r
}

/** For doctor and the hook: when import-local last ran, how many sessions are local-only, and whether auto is on. */
export function localStatus() {
	const s = readLocalState()
	const root = localRoot()
	return { lastRun: s.lastRun || 0, local: existsSync(join(root, 'aico')) ? chatFiles(root).length : 0, auto: readState().autoLocal !== false && !process.env.MYIND_CHATS_NO_LOCAL }
}

/** The local files to copy into the clone for --push: [{ rel, text }]. Only chats touched in this run. */
export function pushable(result) {
	const root = localRoot()
	return result.chats
		.filter((x) => x.rel && existsSync(join(root, x.rel)))
		.map((x) => ({ rel: x.rel, text: readFileSync(join(root, x.rel), 'utf8') }))
}

/** After the chats were committed to the clone, they are no longer local-only. */
export function forget(rels) {
	const root = localRoot()
	for (const rel of rels) rmSync(join(root, rel), { force: true })
	const state = readLocalState()
	for (const v of Object.values(state.files ?? {})) if (rels.includes(v.rel)) Object.assign(v, { rel: null, inRepo: true })
	state.stamp = existsSync(join(root, 'aico')) ? stampOf(root) : ''
	writeLocalState(state)
}

