// Insights: summaries, learnings, lessons, plans and open questions an agent writes from the owner's chats, saved as
// aico/insights/<aa>/<id>.json (plan §3.1). The CLI calls no AI: the agent the owner already uses does the thinking, and
// this file only checks and stores what it wrote. Every insight is saved as a draft; only the owner keeps it.
// Checks: the schema, every source chat exists, every quote really is in its chat, no secret anywhere, and a warning
// when it looks like an insight that is already there. Commits stay in the local clone unless --push is given.
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { findSecrets } from '../vendor/secrets.js'
import { INSIGHTS_DIR, mask, queryWords, readChatFile, sha1, toMs } from './chats.mjs'
import { dbFile, git, headOf, isGithubRemote, repoIsPrivate } from './config.mjs'
import { writeHeartbeat } from './heartbeat.mjs'
import { touchHead } from './index-db.mjs'
import { UserError } from './store.mjs'

export const SCHEMA = 'aico.insight/1'
export const KINDS = ['summary', 'learning', 'lesson', 'plan', 'question']
export const STATUSES = ['draft', 'kept', 'dropped']
const FIELDS = new Set(['schema', 'id', 'kind', 'title', 'body', 'sources', 'topics', 'by', 'createdAt', 'status', 'supersedes'])
const ID_RE = /^ins_\d{4}-\d{2}-\d{2}_[a-z0-9]{6}$/
const QUOTE_MAX = 200

export const newId = (now = new Date()) => `ins_${now.toISOString().slice(0, 10)}_${[...randomBytes(6)].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')}`
export const insightPath = (id) => join(INSIGHTS_DIR, sha1(id).slice(0, 2), `${id}.json`)

/** The JSON an agent fills in, as in plan §3.1. */
export function template(agent = 'claude-code') {
	return {
		schema: SCHEMA,
		kind: 'learning',
		title: 'One line: what was learned',
		body: 'Short Markdown. What was learned and why it matters.',
		sources: [{ chat: '<chat id or short id>', quote: 'words copied exactly from the chat, at most 200 characters' }],
		topics: ['topic'],
		by: { agent, model: '<your model id>' },
		supersedes: null,
	}
}

/** Every insight in the clone, newest first. */
export function readInsights(dir) {
	const root = join(dir, INSIGHTS_DIR)
	const out = []
	const walk = (d) => {
		let names
		try {
			names = readdirSync(d, { withFileTypes: true })
		} catch {
			return
		}
		for (const n of names) {
			const p = join(d, n.name)
			if (n.isDirectory()) walk(p)
			else if (n.name.endsWith('.json')) {
				try {
					const j = JSON.parse(readFileSync(p, 'utf8'))
					if (j?.schema === SCHEMA && j.id) out.push({ ...j, path: relative(dir, p) })
				} catch {
					/* not an insight */
				}
			}
		}
	}
	walk(root)
	return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

const flat = (s) =>
	String(s ?? '')
		.normalize('NFC')
		.replace(/[‘’]/g, "'")
		.replace(/[“”]/g, '"')
		.replace(/[*_`#>]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase()

/** The message a quote comes from, or -1. "…" in a quote may skip words; each part must be there, in order. */
export function findQuote(chat, quote) {
	const parts = flat(quote).split(/\s*(?:…|\.\.\.)\s*/).filter((p) => p.length >= 3)
	if (!parts.length) return -1
	return (chat.messages ?? []).findIndex((m) => {
		const t = flat(m.text)
		let at = 0
		for (const p of parts) {
			const i = t.indexOf(p, at)
			if (i < 0) return false
			at = i + p.length
		}
		return true
	})
}

const secretsIn = (ins) => [ins.title, ins.body, ...(ins.topics ?? []), ...(ins.sources ?? []).map((s) => s?.quote)].flatMap((t) => findSecrets(typeof t === 'string' ? t : ''))

const jaccard = (a, b) => {
	const A = new Set(a)
	const B = new Set(b)
	if (!A.size || !B.size) return 0
	let both = 0
	for (const x of A) if (B.has(x)) both++
	return both / (A.size + B.size - both)
}

/** Checks one insight and completes it. { insight, errors, warnings }. `store` resolves chats. */
export function validate(raw, { store, existing = [], agent, model, now = new Date() }) {
	const errors = []
	const warnings = []
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { insight: null, errors: ['not a JSON object'], warnings }
	for (const k of Object.keys(raw)) if (!FIELDS.has(k)) warnings.push(`field "${k}" is not part of ${SCHEMA}; dropped`)
	if (raw.schema !== undefined && raw.schema !== SCHEMA) errors.push(`schema must be "${SCHEMA}"`)
	if (raw.id !== undefined && !ID_RE.test(String(raw.id))) errors.push('id must look like ins_2026-12-15_k3f9q2 (or leave it out)')
	if (!KINDS.includes(raw.kind)) errors.push(`kind must be one of ${KINDS.join(', ')}`)
	const title = typeof raw.title === 'string' ? raw.title.trim() : ''
	if (title.length < 3 || title.length > 160) errors.push('title must be 3–160 characters')
	const body = typeof raw.body === 'string' ? raw.body.trim() : ''
	if (!body || body.length > 6000) errors.push('body must be 1–6000 characters')
	if (raw.status !== undefined && raw.status !== 'draft') warnings.push(`status "${raw.status}" ignored: new insights are drafts, the owner keeps them`)
	const topics = Array.isArray(raw.topics) ? raw.topics.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().toLowerCase().slice(0, 40)).slice(0, 12) : []
	const sources = []
	if (!Array.isArray(raw.sources) || !raw.sources.length) errors.push('sources must list at least one chat: [{ "chat": "<id>", "quote": "…" }]')
	for (const [i, s] of (Array.isArray(raw.sources) ? raw.sources : []).entries()) {
		const ref = typeof s === 'string' ? s : s?.chat
		let row
		try {
			row = store.resolve(ref)
		} catch (e) {
			errors.push(`source ${i + 1}: ${e.message.split('\n')[0]}`)
			continue
		}
		const src = { chat: row.id, provider: row.provider, title: mask(row.title), at: new Date(row.updatedAt || Date.now()).toISOString() }
		const quote = typeof s === 'object' && typeof s.quote === 'string' ? s.quote.trim() : ''
		if (quote) {
			if (quote.length > QUOTE_MAX) errors.push(`source ${i + 1}: quote is longer than ${QUOTE_MAX} characters`)
			const chat = readChatFile(store.dir, row.path)
			const at = chat ? findQuote(chat, quote) : -1
			if (at < 0) errors.push(`source ${i + 1}: the quote is not in chat ${row.short} ("${mask(quote).slice(0, 60)}…"). Copy it exactly from the chat`)
			else if (chat.messages[at].at) src.at = new Date(toMs(chat.messages[at].at)).toISOString()
			src.quote = quote
		}
		sources.push(src)
	}
	const leaks = secretsIn({ title, body, topics, sources: Array.isArray(raw.sources) ? raw.sources : [] })
	if (leaks.length) errors.push(`holds a secret (${[...new Set(leaks.map((l) => l.label))].join(', ')}); refused. Leave secrets out of insights`)
	if (raw.supersedes != null && !existing.some((x) => x.id === raw.supersedes)) errors.push(`supersedes "${raw.supersedes}", which is not an insight here`)
	const insight = {
		schema: SCHEMA,
		id: raw.id ?? newId(now),
		kind: raw.kind,
		title,
		body,
		sources,
		topics,
		by: { agent: raw.by?.agent || agent || 'unknown', model: raw.by?.model || model || '', device: raw.by?.device || hostname().split('.')[0] },
		createdAt: now.toISOString(),
		status: 'draft',
		supersedes: raw.supersedes ?? null,
	}
	if (existing.some((x) => x.id === insight.id)) errors.push(`an insight with id ${insight.id} already exists`)
	const words = queryWords(`${title} ${body}`)
	for (const x of existing) {
		if (x.status === 'dropped') continue
		const same = flat(x.title) === flat(title) || jaccard(words, queryWords(`${x.title} ${x.body}`)) >= 0.6
		if (same) warnings.push(`looks like ${x.id} (${x.kind}, ${x.status}): "${x.title}". Is this a duplicate?`)
	}
	return { insight, errors, warnings }
}

export function writeJson(dir, rel, obj) {
	const file = join(dir, rel)
	mkdirSync(dirname(file), { recursive: true })
	const tmp = `${file}.${process.pid}.tmp`
	writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`)
	renameSync(tmp, file)
}

/**
 * Commits these paths in the clone; pushes only when asked, and never to a repository that is not private. A push also
 * writes the heartbeat (aico/index/heartbeat.json), which is how the extension knows the CLI link works.
 */
export function commit(store, paths, message, { push = false } = {}) {
	// the heartbeat goes only into a commit that is about to be pushed to a private repository (checked again below)
	if (push && repoIsPrivate(store.repo) === true) paths = [...paths, writeHeartbeat(store)]
	const before = headOf(store.dir)
	const add = git(store.dir, ['add', '--', ...paths])
	if (!add.ok) throw new UserError(`git add failed: ${add.err}`)
	const c = git(store.dir, ['commit', '-q', '-m', message, '--', ...paths])
	if (!c.ok) throw new UserError(`git commit failed: ${c.err || c.out}`)
	touchHead(dbFile(), before, headOf(store.dir))
	if (!push) return { pushed: false }
	const priv = repoIsPrivate(store.repo)
	if (priv !== true) throw new UserError(priv === false ? `${store.repo} is PUBLIC: refusing to push chats insights there. The commit stays local.` : `could not confirm ${store.repo} is private (gh api failed); not pushing. The commit stays local.`)
	const pull = git(store.dir, ['pull', '-q', '--rebase'])
	if (!pull.ok) throw new UserError(`pull before push failed: ${pull.err}. The commit stays local.`)
	const p = git(store.dir, ['push', '-q'])
	if (!p.ok) throw new UserError(`push failed: ${p.err}. The commit stays local.`)
	return { pushed: true, remote: isGithubRemote() ? store.repo : 'remote' }
}

/** Parses what `save` was given: one insight, an array, or { insights: [...] }. */
export function parseInput(text) {
	let j
	try {
		j = JSON.parse(text)
	} catch (e) {
		throw new UserError(`not valid JSON: ${e.message}`)
	}
	const list = Array.isArray(j) ? j : Array.isArray(j?.insights) ? j.insights : [j]
	if (!list.length) throw new UserError('no insights in the input')
	return list
}

/** Validates all, and writes all or none. Returns { saved, results, pushed }. */
export function save(store, list, { dryRun = false, push = false, agent, model } = {}) {
	const existing = readInsights(store.dir)
	const results = []
	const batch = []
	for (const raw of list) {
		const r = validate(raw, { store, existing: [...existing, ...batch], agent, model })
		results.push(r)
		if (r.insight) batch.push(r.insight)
	}
	const bad = results.filter((r) => r.errors.length)
	if (bad.length || dryRun) return { saved: [], results, pushed: false, refused: bad.length > 0 }
	const paths = batch.map((x) => insightPath(x.id))
	batch.forEach((x, i) => writeJson(store.dir, paths[i], x))
	const kinds = [...new Set(batch.map((x) => x.kind))].join(', ')
	const c = commit(store, paths, `insights: ${batch.length} draft${batch.length === 1 ? '' : 's'} (${kinds})`, { push })
	return { saved: batch, results, pushed: c.pushed, refused: false }
}

/** Finds an insight by its id or a unique part of it. */
export function findInsight(all, ref) {
	const want = String(ref ?? '').trim()
	const exact = all.find((x) => x.id === want)
	if (exact) return exact
	const found = want.length >= 4 ? all.filter((x) => x.id.includes(want)) : []
	if (found.length === 1) return found[0]
	throw new UserError(found.length ? `"${want}" matches ${found.length} insights: ${found.map((x) => x.id).join(', ')}` : `No insight "${want}". List them: myind-chats insights`)
}

/** keep / drop: sets the status of each insight and commits once. */
export function setStatus(store, refs, status, { push = false } = {}) {
	if (!STATUSES.includes(status)) throw new UserError(`unknown status ${status}`)
	const all = readInsights(store.dir)
	const changed = []
	for (const ref of refs) {
		const x = findInsight(all, ref)
		if (x.status === status) continue
		const { path, ...rest } = x
		writeJson(store.dir, path, { ...rest, status, reviewedAt: new Date().toISOString() })
		changed.push({ ...x, status })
	}
	if (!changed.length) return { changed, pushed: false }
	const c = commit(store, changed.map((x) => x.path), `insights: ${status === 'kept' ? 'keep' : 'drop'} ${changed.map((x) => x.id).join(' ')}`, { push })
	return { changed, pushed: c.pushed }
}
