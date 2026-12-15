// The local index: node:sqlite with FTS5, modelled on WorkPulse's brain-db.mjs. Built only from the clone, so it is safe
// to delete and is never committed. It remembers the clone's HEAD; when HEAD moves it is rebuilt into a temp file and
// renamed, so a reader sees the old database or the new one, never half. The graph (vendor/graph.js buildGraph, the
// extension's own code) is computed once per build and its chat↔chat links stored, so `related` and `graph` are instant.
// When node:sqlite or FTS5 is missing, `scanIndex` does the same jobs from the files, slower.
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { buildGraph } from '../vendor/graph.js'
import { chatFiles, readChatFile, shortOf, timeOf, toMs } from './chats.mjs'

const VERSION = '1'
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
		messageCount INTEGER, secretCount INTEGER);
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
		title: c.title || 'Untitled',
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

const graphChat = (c) => ({ id: c.id, title: c.title, firstPrompt: c.firstPrompt, provider: c.provider, category: c.category, folder: c.folder, messages: [{ text: (c.messages ?? []).map((m) => m.text).join(' ').slice(0, 20000) }] })

/** Chat↔chat links from the extension's buildGraph: [{ a, b, weight, why }] with chat ids (no "chat:" prefix). */
export function chatEdges(chats) {
	const g = buildGraph(chats.map(graphChat))
	return g.edges
		.filter((e) => e.source.startsWith('chat:') && e.target.startsWith('chat:'))
		.map((e) => {
			// both ends may have picked the link; say the shared words once
			const words = [...new Set(e.why.flatMap((w) => (w.startsWith('keywords: ') ? w.slice(10).split(', ') : [])))]
			return { a: e.source.slice(5), b: e.target.slice(5), weight: e.weight, why: words.length ? `shared words: ${words.join(', ')}` : e.why.join('; ') }
		})
}

/** Every chat in the clone, read and normalised. */
export function readAll(dir) {
	return chatFiles(dir).map((rel) => readChatFile(dir, rel)).filter(Boolean)
}

function fill(db, chats) {
	const put = db.prepare(`INSERT OR REPLACE INTO chats VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	const doc = db.prepare('INSERT INTO docs (id, title, meta, body) VALUES (?, ?, ?, ?)')
	const edge = db.prepare('INSERT INTO edges VALUES (?, ?, ?, ?)')
	db.exec('BEGIN')
	try {
		for (const c of chats) {
			const r = rowOf(c)
			put.run(r.id, r.short, r.path, r.provider, r.title, r.model, r.createdAt, r.updatedAt, r.url, r.folder, r.category, JSON.stringify(r.tags), JSON.stringify(r.topics), r.summary, r.messageCount, r.secretCount)
			const meta = [r.summary, r.topics.join(' '), r.tags.join(' '), r.category, r.folder, r.model].join('\n')
			doc.run(r.id, r.title, meta, c.messages.map((m) => m.text ?? '').join('\n').slice(0, BODY_MAX))
		}
		for (const e of chatEdges(chats)) edge.run(e.a, e.b, e.weight, e.why)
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
			for (const [k, v] of Object.entries({ version: VERSION, head, dir, chats: count, builtAt: Date.now() })) set.run(k, String(v))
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
		const fresh = meta.version === VERSION && meta.dir === dir && head !== '' && meta.head === head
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
		const r = db.prepare("UPDATE meta SET value = ? WHERE key = 'head' AND value = ?").run(after, before)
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

const parseRow = (r) => (r ? { ...r, tags: JSON.parse(r.tags || '[]'), topics: JSON.parse(r.topics || '[]') } : null)
const phrase = (w) => `"${w.replace(/"/g, '""')}"`

/** An open database with the queries the commands need. */
export function sqlIndex(path) {
	const db = new (sqlite())(path, { readOnly: true })
	return {
		kind: 'sqlite',
		rows: () => db.prepare('SELECT * FROM chats ORDER BY updatedAt DESC').all().map(parseRow),
		row: (id) => parseRow(db.prepare('SELECT * FROM chats WHERE id = ?').get(id)),
		byShort: (prefix) => db.prepare('SELECT * FROM chats WHERE short LIKE ?').all(`${prefix}%`).map(parseRow),
		/** [{ id, matched, rank }] best first: how many words it has, then BM25 (title 10, summary/topics 4, text 1). */
		search(words) {
			const hit = db.prepare(`SELECT id, ${WEIGHTS} AS rank FROM docs WHERE docs MATCH ?`)
			const found = new Map()
			for (const w of words) {
				let rows
				try {
					rows = hit.all(phrase(w))
				} catch {
					continue
				}
				for (const r of rows) {
					const d = found.get(r.id) ?? found.set(r.id, { id: r.id, matched: 0, rank: 0 }).get(r.id)
					d.matched++
					d.rank += r.rank
				}
			}
			return [...found.values()].sort((a, b) => b.matched - a.matched || a.rank - b.rank)
		},
		edges: (id) => db.prepare('SELECT a, b, weight, why FROM edges WHERE a = ? OR b = ?').all(id, id),
		allEdges: () => db.prepare('SELECT a, b, weight, why FROM edges').all(),
		close: () => db.close(),
	}
}

/** The same jobs without SQLite: everything from the files, in memory. Slower, never wrong. */
export function scanIndex(dir) {
	const chats = readAll(dir)
	const rows = chats.map(rowOf).sort((a, b) => b.updatedAt - a.updatedAt)
	const byId = new Map(rows.map((r) => [r.id, r]))
	let edges
	const all = () => (edges ??= chatEdges(chats))
	return {
		kind: 'scan',
		rows: () => rows,
		row: (id) => byId.get(id) ?? null,
		byShort: (prefix) => rows.filter((r) => r.short.startsWith(prefix)),
		search(words) {
			const out = []
			for (const c of chats) {
				const title = (c.title || '').toLowerCase()
				const meta = [c.aiSummary, ...(c.aiTopics ?? []), ...(c.keywords ?? []), ...(c.tags ?? [])].join(' ').toLowerCase()
				const body = c.messages.map((m) => m.text ?? '').join('\n').toLowerCase()
				let matched = 0
				let rank = 0
				for (const w of words) {
					const s = (title.includes(w) ? 10 : 0) + (meta.includes(w) ? 4 : 0) + (body.includes(w) ? 1 : 0)
					if (s) {
						matched++
						rank -= s
					}
				}
				if (matched) out.push({ id: c.id, matched, rank })
			}
			return out.sort((a, b) => b.matched - a.matched || a.rank - b.rank)
		},
		edges: (id) => all().filter((e) => e.a === id || e.b === id),
		allEdges: all,
		close() {},
	}
}
