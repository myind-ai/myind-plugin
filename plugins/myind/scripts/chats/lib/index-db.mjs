// The local index: node:sqlite with FTS5, modelled on WorkPulse's brain-db.mjs. Built only from the clone, so it is safe
// to delete and is never committed. It remembers the clone's HEAD; when HEAD moves it is rebuilt into a temp file and
// renamed, so a reader sees the old database or the new one, never half. The graph (vendor/graph.js buildGraph, the
// extension's own code) is computed once per build and its chat↔chat links stored, so `related` and `graph` are instant.
// When node:sqlite or FTS5 is missing, `scanIndex` does the same jobs from the files, slower.
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'
// graph.js and sessions.js are needed only to (re)build the index, not on every hook run: loaded on first use
// (require of an ES module, Node 22.12+), which takes ~80-120 ms off each prompt hook under load.
const need = createRequire(import.meta.url)
let G, S
const graphMod = () => (G ??= need('../vendor/graph.js'))
const buildGraph = (...a) => graphMod().buildGraph(...a)
const communities = (...a) => graphMod().communities(...a)
const tokenizeLocal = (...a) => graphMod().tokenizeLocal(...a)
const automatedIds = (...a) => (S ??= need('../vendor/sessions.js')).automatedIds(...a)
import { chatFiles, displayTitle, readChatFile, shortOf, timeOf, toMs } from './chats.mjs'
import { localStamp } from './config.mjs'
import { localChats } from './local.mjs'

const VERSION = '3'
/** The index remembers the clone's HEAD plus a stamp of the local sessions (import-local), so either change rebuilds it. */
const keyed = (head) => (head ? `${head}${localStamp()}` : head)
const TOKENIZE = `porter unicode61 categories 'L* N* Co Mn Mc'`
const WEIGHTS = 'bm25(docs, 0, 10, 4, 1)'
const BODY_MAX = 200_000
const LOCK_MS = 120_000

let loaded
/** DatabaseSync or null, without the ExperimentalWarning some Node versions print (a hook's output stays clean). */
export function sqlite() {
	if (loaded !== undefined) return loaded
	loaded = null
	if (process.env.MYIND_CHATS_TEST === 'no-sqlite') return loaded
	const emit = process.emitWarning
	process.emitWarning = (w, ...rest) => {
		const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type
		if (type !== 'ExperimentalWarning' || !/sqlite/i.test(String(w))) emit.call(process, w, ...rest)
	}
	try {
		loaded = process.getBuiltinModule('node:sqlite')?.DatabaseSync ?? null
	} catch {
		loaded = null
	} finally {
		process.emitWarning = emit
	}
	return loaded
}

/** Null when the database can be used, else why not. */
export function unavailable() {
	const DatabaseSync = sqlite()
	if (!DatabaseSync) return 'node:sqlite is not available in this Node'
	try {
		const db = new DatabaseSync(':memory:')
		try {
			db.exec(`CREATE VIRTUAL TABLE t USING fts5(a, tokenize="${TOKENIZE}")`)
		} finally {
			db.close()
		}
		return null
	} catch {
		return "this Node's SQLite has no FTS5"
	}
}

const SCHEMA = `
	CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
	CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, short TEXT, path TEXT, provider TEXT, title TEXT, model TEXT,
		createdAt INTEGER, updatedAt INTEGER, url TEXT, folder TEXT, category TEXT, tags TEXT, topics TEXT, summary TEXT,
		messageCount INTEGER, secretCount INTEGER, auto INTEGER DEFAULT 0, cluster INTEGER);
	CREATE TABLE IF NOT EXISTS clusters (id INTEGER PRIMARY KEY, label TEXT, size INTEGER, latest INTEGER);
	CREATE INDEX IF NOT EXISTS chats_short ON chats(short);
	CREATE INDEX IF NOT EXISTS chats_time ON chats(updatedAt);
	CREATE TABLE IF NOT EXISTS edges (a TEXT, b TEXT, weight REAL, why TEXT);
	CREATE INDEX IF NOT EXISTS edges_a ON edges(a);
	CREATE INDEX IF NOT EXISTS edges_b ON edges(b);
	CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(id UNINDEXED, title, meta, body, tokenize="${TOKENIZE}");
`

/** The row kept for a chat: everything a list needs, no message text. */
export function rowOf(c) {
	const topics = [...new Set([...(c.aiTopics ?? []), ...(c.keywords ?? [])])].filter((t) => typeof t === 'string')
	return {
		id: c.id,
		short: shortOf(c.id),
		path: c.path,
		provider: c.provider,
		title: displayTitle(c),
		model: c.model || '',
		createdAt: toMs(c.createdAt),
		updatedAt: timeOf(c),
		url: c.url || '',
		folder: c.folder || '',
		category: c.category || '',
		tags: (c.tags ?? []).filter((t) => typeof t === 'string'),
		topics,
		summary: c.aiSummary || '',
		messageCount: (c.messages ?? []).length,
		secretCount: Number(c.secretCount) || 0,
	}
}

// The display title, not the raw one: a site that gives every chat the same page title would otherwise link them all.
const graphChat = (c) => ({ id: c.id, title: displayTitle(c), firstPrompt: c.firstPrompt, provider: c.provider, category: c.category, folder: c.folder, messages: [{ text: (c.messages ?? []).map((m) => m.text).join(' ').slice(0, 20000) }] })

/**
 * The keyword graph of the chats a person typed (automated sessions are left out: they would link everything to
 * everything through their shared template): chat↔chat links, and topic clusters from the extension's communities()
 * (weighted label propagation), each labelled by the words most of its chats share. Clusters under 3 chats are dropped.
 */
export function graphOf(chats) {
	const g = buildGraph(chats.map(graphChat))
	const edges = linksOf(g)
	const clusters = []
	const member = new Map()
	const byId = new Map(chats.map((c) => [c.id, c]))
	for (const group of communities(g)) {
		if (group.length < 3) continue
		const label = clusterLabel(group)
		const id = clusters.length + 1
		const ids = group.map((n) => n.id.slice(5))
		const latest = Math.max(0, ...ids.map((x) => timeOf(byId.get(x) ?? {})))
		clusters.push({ id, label: label || `topic ${id}`, size: group.length, latest })
		for (const x of ids) member.set(x, id)
	}
	return { edges, clusters, member }
}

// Parts of a home folder path ("/Users/<name>/Documents/…") that agent sessions repeat in every prompt.
const PATH_WORDS = new Set(['users', 'home', 'documents', 'desktop', 'downloads', 'library', 'private', 'tmp', ...homedir().toLowerCase().split(/[\\/]/).filter(Boolean)])
// Words that name nothing: link and markup debris, and short codes from URLs (reel ids like "hvrq", "dmpr").
const JUNK = /^(?:https?|www|com|org|net|html?|utm_\w*|img_\w*|scontent|cdn|div|span|const|let|var|classname|class|style|props|return|function|true|false|null|undefined|json|src|href|png|jpg|jpeg|webp|mp4)$/
const named = (w) => w.length >= 3 && !JUNK.test(w) && !/\d/.test(w) && !w.includes('_') && /[aeiouy]/.test(w) && !(w.length <= 4 && !/[aeiouy][^aeiouy]*[aeiouy]|^[^aeiouy]?[aeiouy][^aeiouy]{0,2}$/.test(w))

/**
 * A cluster's name: the words most of its chats share, title words counted twice (titles are what a person wrote or
 * a site chose to name the chat), body keywords once; link debris and URL codes never.
 */
export function clusterLabel(group) {
	const score = new Map()
	const chats = new Map()
	const add = (w, n, id) => {
		if (!named(w) || PATH_WORDS.has(w)) return
		score.set(w, (score.get(w) || 0) + n)
		chats.set(w, (chats.get(w) ?? new Set()).add(id))
	}
	for (const n of group) {
		for (const w of new Set(tokenizeLocal(n.label))) add(w, 2, n.id)
		for (const w of (n.keywords ?? []).slice(0, 8)) add(w, 1, n.id)
	}
	// a word from one chat only (a reel id in its title) names that chat, not the topic
	return [...score].filter(([w]) => chats.get(w).size >= 2).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 4).map(([w]) => w).join(' · ')
}

/** Chat↔chat links from the extension's buildGraph: [{ a, b, weight, why }] with chat ids (no "chat:" prefix). */
export const chatEdges = (chats) => linksOf(buildGraph(chats.map(graphChat)))

function linksOf(g) {
	return g.edges
		.filter((e) => e.source.startsWith('chat:') && e.target.startsWith('chat:'))
		.map((e) => {
			// both ends may have picked the link; say the shared words once
			const words = [...new Set(e.why.flatMap((w) => (w.startsWith('keywords: ') ? w.slice(10).split(', ') : [])))]
			return { a: e.source.slice(5), b: e.target.slice(5), weight: e.weight, why: words.length ? `shared words: ${words.join(', ')}` : e.why.join('; ') }
		})
}

/**
 * Every chat in the clone, read and normalised, plus the sessions import-local read from this computer that the
 * repository does not have yet (or has fewer messages of). A repository copy with as many messages wins.
 */
export function readAll(dir) {
	const repo = chatFiles(dir).map((rel) => readChatFile(dir, rel)).filter(Boolean)
	const local = localChats()
	if (!local.length) return repo
	const at = new Map(repo.map((c, i) => [c.id, i]))
	for (const c of local) {
		const i = at.get(c.id)
		if (i === undefined) repo.push(c)
		else if ((c.messages ?? []).length > (repo[i].messages ?? []).length) repo[i] = c
	}
	return repo
}

function fill(db, chats) {
	const auto = automatedIds(chats)
	const { edges, clusters, member } = graphOf(chats.filter((c) => !auto.has(c.id)))
	const put = db.prepare(`INSERT OR REPLACE INTO chats VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	const cl = db.prepare('INSERT INTO clusters VALUES (?, ?, ?, ?)')
	const doc = db.prepare('INSERT INTO docs (id, title, meta, body) VALUES (?, ?, ?, ?)')
	const edge = db.prepare('INSERT INTO edges VALUES (?, ?, ?, ?)')
	db.exec('BEGIN')
	try {
		for (const c of chats) {
			const r = rowOf(c)
			put.run(r.id, r.short, r.path, r.provider, r.title, r.model, r.createdAt, r.updatedAt, r.url, r.folder, r.category, JSON.stringify(r.tags), JSON.stringify(r.topics), r.summary, r.messageCount, r.secretCount, auto.has(r.id) ? 1 : 0, member.get(r.id) ?? null)
			const meta = [r.summary, r.topics.join(' '), r.tags.join(' '), r.category, r.folder, r.model].join('\n')
			doc.run(r.id, r.title, meta, c.messages.map((m) => m.text ?? '').join('\n').slice(0, BODY_MAX))
		}
		for (const e of edges) edge.run(e.a, e.b, e.weight, e.why)
		for (const c of clusters) cl.run(c.id, c.label, c.size, c.latest)
		db.exec('COMMIT')
	} catch (e) {
		db.exec('ROLLBACK')
		throw e
	}
}

/** Builds the database at `path` from the clone and swaps it in. Returns { chats, ms }. */
export function rebuildFile(path, dir, head) {
	const t0 = Date.now()
	mkdirSync(dirname(path), { recursive: true })
	const tmp = `${path}.${process.pid}.tmp`
	rmSync(tmp, { force: true })
	closeSync(openSync(tmp, 'wx', 0o600)) // private chats: readable by this user only, from the first byte
	try {
		const DatabaseSync = sqlite()
		const db = new DatabaseSync(tmp)
		let count = 0
		try {
			db.exec(SCHEMA)
			const chats = readAll(dir)
			count = chats.length
			fill(db, chats)
			const set = db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)')
			for (const [k, v] of Object.entries({ version: VERSION, head: keyed(head), dir, chats: count, builtAt: Date.now() })) set.run(k, String(v))
		} finally {
			db.close()
		}
		renameSync(tmp, path)
		return { chats: count, ms: Date.now() - t0 }
	} finally {
		rmSync(tmp, { force: true })
		rmSync(`${tmp}-journal`, { force: true })
	}
}

/** fresh / stale / missing / corrupt / unavailable, compared with the clone's HEAD. */
export function dbState(path, { head = '', dir = '' } = {}) {
	const why = unavailable()
	if (why) return { state: 'unavailable', why }
	if (!existsSync(path)) return { state: 'missing' }
	let db
	try {
		db = new (sqlite())(path, { readOnly: true })
		const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map((r) => [r.key, r.value]))
		const fresh = meta.version === VERSION && meta.dir === dir && head !== '' && meta.head === keyed(head)
		return { state: fresh ? 'fresh' : 'stale', chats: Number(meta.chats) || 0, builtAt: Number(meta.builtAt) || 0, head: meta.head }
	} catch (e) {
		return { state: 'corrupt', why: e.message }
	} finally {
		db?.close()
	}
}

/**
 * After a local commit that only added or changed insights (which are not in the index), moves the index's HEAD along
 * so the next command doesn't rebuild everything. Only when the index was fresh at `before`.
 */
export function touchHead(path, before, after) {
	if (unavailable() || !existsSync(path) || !before || !after) return false
	let db
	try {
		db = new (sqlite())(path)
		const r = db.prepare("UPDATE meta SET value = ? WHERE key = 'head' AND value = ?").run(keyed(after), keyed(before))
		return r.changes === 1
	} catch {
		return false
	} finally {
		db?.close()
	}
}

export function lock(path) {
	const file = `${path}.lock`
	mkdirSync(dirname(path), { recursive: true })
	try {
		if (Date.now() - statSync(file).mtimeMs > LOCK_MS) rmSync(file, { force: true })
	} catch {
		/* no lock */
	}
	try {
		const fd = openSync(file, 'wx')
		writeSync(fd, String(process.pid))
		closeSync(fd)
		return true
	} catch {
		return false
	}
}
export const unlock = (path) => rmSync(`${path}.lock`, { force: true })

/**
 * Combines the hits of each word. A word found in most chats ("app", "add") says little, so each word counts by how
 * rare it is (idf); a chat scores the sum over the words it has. Ties go to BM25 (title 10, summary/topics 4, text 1).
 * The result carries `idf`, a Map word → weight, for callers that score passages the same way.
 */
export function rankHits(per, total) {
	const N = Math.max(1, total)
	const idf = new Map([...per].map(([w, rows]) => [w, Math.log((N + 1) / (new Set(rows.map((r) => r.id)).size + 1)) + 0.1]))
	const found = new Map()
	for (const [w, rows] of per) {
		for (const r of rows) {
			const d = found.get(r.id) ?? found.set(r.id, { id: r.id, matched: 0, score: 0, rank: 0, words: new Set() }).get(r.id)
			if (d.words.has(w)) continue
			d.words.add(w)
			d.matched++
			d.score += idf.get(w)
			d.rank += r.rank
		}
	}
	const out = [...found.values()].map(({ words, ...d }) => d).sort((a, b) => b.score - a.score || a.rank - b.rank)
	out.idf = idf
	return out
}

const parseRow = (r) => (r ? { ...r, tags: JSON.parse(r.tags || '[]'), topics: JSON.parse(r.topics || '[]') } : null)
const phrase = (w) => `"${w.replace(/"/g, '""')}"`

/** An open database with the queries the commands need. `all` keeps automated sessions in lists and searches. */
export function sqlIndex(path, { all = false } = {}) {
	return openSql(new (sqlite())(path, { readOnly: true }), { all })
}

/** The same index built in memory from chats (tests and the retrieval eval). */
export function memoryIndex(chats, { all = false } = {}) {
	const db = new (sqlite())(':memory:')
	db.exec(SCHEMA)
	fill(db, chats)
	return openSql(db, { all })
}

function openSql(db, { all = false } = {}) {
	const hidden = all ? new Set() : new Set(db.prepare('SELECT id FROM chats WHERE auto = 1').all().map((r) => r.id))
	return {
		kind: 'sqlite',
		automated: hidden.size,
		rows: () => db.prepare(`SELECT * FROM chats ${all ? '' : 'WHERE auto = 0'} ORDER BY updatedAt DESC`).all().map(parseRow),
		clusters: () => db.prepare('SELECT * FROM clusters ORDER BY size DESC, latest DESC').all(),
		row: (id) => parseRow(db.prepare('SELECT * FROM chats WHERE id = ?').get(id)),
		byShort: (prefix) => db.prepare('SELECT * FROM chats WHERE short LIKE ?').all(`${prefix}%`).map(parseRow),
		/** [{ id, matched, rank }] best first: how many words it has, then BM25 (title 10, summary/topics 4, text 1). */
		/** [{ id, matched, score, rank }] best first (see rankHits). */
		search(words) {
			const hit = db.prepare(`SELECT id, ${WEIGHTS} AS rank FROM docs WHERE docs MATCH ?`)
			const per = new Map()
			for (const w of words) {
				try {
					per.set(w, hit.all(phrase(w)).filter((r) => !hidden.has(r.id)))
				} catch {
					per.set(w, [])
				}
			}
			const total = db.prepare('SELECT count(*) AS n FROM chats').get().n - hidden.size
			const out = rankHits(per, total)
			// words that sit close together (within 12 words) in one chat count twice: "sign in with apple" in one
			// sentence beats "sign", "apple" and "flutter" scattered over a long session
			if (words.length >= 2 && words.length <= 6) {
				let near = []
				try {
					near = db.prepare('SELECT id FROM docs WHERE docs MATCH ?').all(`NEAR(${words.map(phrase).join(' ')}, 12)`)
				} catch {
					/* not worth failing a search for */
				}
				const bonus = [...out.idf.values()].reduce((a, b) => a + b, 0)
				const close = new Set(near.map((r) => r.id).filter((id) => !hidden.has(id)))
				for (const d of out) if (close.has(d.id)) {
					d.score += bonus
					d.near = true
				}
				const idf = out.idf
				out.sort((a, b) => b.score - a.score || a.rank - b.rank)
				out.idf = idf
			}
			return out
		},
		edges: (id) => db.prepare('SELECT a, b, weight, why FROM edges WHERE a = ? OR b = ?').all(id, id),
		allEdges: () => db.prepare('SELECT a, b, weight, why FROM edges').all(),
		close: () => db.close(),
	}
}

/** The same jobs without SQLite: everything from the files, in memory. Slower, never wrong. */
export function scanIndex(dir, { all: keepAuto = false } = {}) {
	const every = readAll(dir)
	const auto = automatedIds(every)
	const chats = keepAuto ? every : every.filter((c) => !auto.has(c.id))
	const typed = every.filter((c) => !auto.has(c.id))
	let g
	const graph = () => (g ??= graphOf(typed))
	const rows = every.map((c) => ({ ...rowOf(c), auto: auto.has(c.id) ? 1 : 0 })).sort((a, b) => b.updatedAt - a.updatedAt)
	const byId = new Map(rows.map((r) => [r.id, r]))
	const listed = rows.filter((r) => keepAuto || !r.auto)
	const all = () => graph().edges
	return {
		kind: 'scan',
		automated: keepAuto ? 0 : auto.size,
		rows: () => listed.map((r) => ({ ...r, cluster: graph().member.get(r.id) ?? null })),
		clusters: () => graph().clusters.slice().sort((a, b) => b.size - a.size || b.latest - a.latest),
		row: (id) => byId.get(id) ?? null,
		byShort: (prefix) => rows.filter((r) => r.short.startsWith(prefix)),
		search(words) {
			const per = new Map(words.map((w) => [w, []]))
			for (const c of chats) {
				const title = displayTitle(c).toLowerCase()
				const meta = [c.aiSummary, ...(c.aiTopics ?? []), ...(c.keywords ?? []), ...(c.tags ?? [])].join(' ').toLowerCase()
				const body = c.messages.map((m) => m.text ?? '').join('\n').toLowerCase()
				for (const w of words) {
					const s = (title.includes(w) ? 10 : 0) + (meta.includes(w) ? 4 : 0) + (body.includes(w) ? 1 : 0)
					if (s) per.get(w).push({ id: c.id, rank: -s })
				}
			}
			return rankHits(per, chats.length)
		},
		edges: (id) => all().filter((e) => e.a === id || e.b === id),
		allEdges: all,
		close() {},
	}
}
