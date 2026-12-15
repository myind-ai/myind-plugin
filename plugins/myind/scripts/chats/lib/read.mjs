// The read commands: today, search, show, related, graph, ask, analyse. Each returns { text, json }: plain text for a
// person or an agent, JSON for tools. Chat text is always masked (chats.mjs); lists carry ids and titles only.
import { PROVIDERS } from '../vendor/db.js'
import { chatHeader, chatMarkdown, label, mask, matchingLines, parseSince, queryWords, readChatFile, snippet, speaker, startOfDay, toMs, when } from './chats.mjs'
import { readInsights, template } from './insights.mjs'
import { UserError } from './store.mjs'

/** "meta", "Meta AI", "chatgpt", "claude code" → the provider key. */
export function providerKey(v) {
	if (!v) return null
	const s = String(v).trim().toLowerCase().replace(/[\s_]+/g, '-')
	if (PROVIDERS[s]) return s
	for (const [k, l] of Object.entries(PROVIDERS)) if (l.toLowerCase().replace(/[\s_]+/g, '-') === s) return k
	const alias = { 'meta-ai': 'meta', metaai: 'meta', gpt: 'chatgpt', openai: 'chatgpt', 'claude.ai': 'claude', codex: 'codex-cli', 'claude-cli': 'claude-code' }
	if (alias[s]) return alias[s]
	throw new UserError(`Unknown provider "${v}". One of: ${Object.keys(PROVIDERS).join(', ')}`)
}

const topicMatch = (r, t) => {
	const want = String(t).toLowerCase()
	return [...r.topics, ...r.tags, r.category].some((x) => String(x || '').toLowerCase().includes(want))
}

/** Filters a list of rows by --provider, --since, --topic. */
export function filterRows(rows, { provider, since, topic } = {}) {
	const p = providerKey(provider)
	const from = since != null ? parseSince(since) : null
	if (since != null && from == null) throw new UserError(`--since "${since}" is not understood. Use 2d, 12h, 1w, today, yesterday or a date`)
	return rows.filter((r) => (!p || r.provider === p) && (from == null || r.updatedAt >= from) && (!topic || topicMatch(r, topic)))
}

export const line = (r) => `${r.short}  ${when(r.updatedAt).padEnd(12)}  ${label(r.provider).padEnd(10)}  ${mask(r.title)}${r.messageCount ? `  (${r.messageCount} msgs)` : ''}`
const brief = (r) => ({ id: r.id, short: r.short, provider: r.provider, title: mask(r.title), createdAt: r.createdAt, updatedAt: r.updatedAt, messages: r.messageCount, url: r.url })

export function today(store, o = {}) {
	const since = o.since ?? 'today'
	const all = filterRows(store.index.rows(), { provider: o.provider, since, topic: o.topic })
	const rows = all.slice(0, Number(o.limit) || 50)
	const what = `${o.provider ? `${label(providerKey(o.provider))} ` : ''}chats since ${when(parseSince(since))}`
	const count = rows.length < all.length ? `${all.length} ${what} (newest ${rows.length}; --limit N for more)` : `${all.length} ${what}`
	const text = rows.length ? `${count}:\n${rows.map(line).join('\n')}` : `No ${what}.`
	return { text, json: { since: parseSince(since), total: all.length, chats: rows.map(brief) } }
}

export function search(store, q, o = {}) {
	if (!String(q ?? '').trim()) throw new UserError('Give words to search for: myind-chats search "302 redirect"')
	let words = queryWords(q)
	if (!words.length) words = String(q).toLowerCase().split(/\s+/).filter(Boolean)
	const hits = store.index.search(words)
	const byId = new Map(filterRows(hits.map((h) => store.index.row(h.id)).filter(Boolean), o).map((r) => [r.id, r]))
	const out = []
	for (const h of hits) {
		const r = byId.get(h.id)
		if (!r) continue
		const chat = readChatFile(store.dir, r.path)
		out.push({ ...brief(r), matched: h.matched, of: words.length, lines: chat ? matchingLines(chat, words) : [] })
		if (out.length >= (o.limit || 10)) break
	}
	if (!out.length) return { text: `Nothing matches "${q}".`, json: { query: q, words, results: [] } }
	const text = out.map((r, i) => [`${i + 1}. ${r.short} · ${label(r.provider)} · ${when(r.updatedAt)} · ${r.title}  (${r.matched}/${r.of} words)`, ...r.lines.map((l) => `   ${l.role === 'user' ? 'You' : label(r.provider)}: ${l.line}`)].join('\n')).join('\n')
	return { text, json: { query: q, words, results: out } }
}

export function show(store, ref, o = {}) {
	const { row, chat } = store.chat(ref)
	const tail = o.tail != null ? Number(o.tail) : 40
	const text = chatMarkdown(chat, { tail, full: !!o.full })
	const from = o.full || !tail ? 0 : Math.max(0, chat.messages.length - tail)
	return { text, json: { ...brief(row), model: row.model, topics: row.topics, tags: row.tags, summary: mask(row.summary), messages: chat.messages.slice(from).map((m) => ({ role: m.role, at: toMs(m.at) || null, text: mask(m.text) })) } }
}

const other = (e, id) => (e.a === id ? e.b : e.a)

export function related(store, ref, o = {}) {
	const row = store.resolve(ref)
	const near = store.index
		.edges(row.id)
		.map((e) => ({ row: store.index.row(other(e, row.id)), weight: e.weight, why: e.why }))
		.filter((n) => n.row)
		.sort((a, b) => b.weight - a.weight)
		.slice(0, o.limit || 8)
	const cites = readInsights(store.dir).filter((x) => x.status !== 'dropped' && (x.sources ?? []).some((s) => s.chat === row.id))
	const lines = [`Related to ${row.short} · ${label(row.provider)} · ${mask(row.title)}`]
	if (!near.length) lines.push('  no chat shares enough distinctive words with it')
	for (const n of near) lines.push(`  ${line(n.row)}\n      ${n.why}`)
	if (cites.length) lines.push('', 'Insights citing it:', ...cites.map((x) => `  ${x.id}  ${x.kind}  ${x.status}  ${x.title}`))
	return { text: lines.join('\n'), json: { chat: brief(row), related: near.map((n) => ({ ...brief(n.row), weight: n.weight, why: n.why })), insights: cites.map(({ path, ...x }) => x) } }
}

export function graph(store, target, o = {}) {
	const ix = store.index
	let ids
	let title
	if (!target) {
		const deg = new Map()
		for (const e of ix.allEdges()) for (const id of [e.a, e.b]) deg.set(id, (deg.get(id) || 0) + e.weight)
		ids = [...deg.entries()].sort((a, b) => b[1] - a[1]).slice(0, o.limit || 15).map(([id]) => id)
		const all = ix.rows().length
		title = `Most connected chats (${all} chats, ${ix.allEdges().length} keyword links, ${all - deg.size} with none)`
	} else if (/^(topic|folder):/i.test(target) || target.startsWith('#')) {
		const [kind, value] = target.startsWith('#') ? ['tag', target.slice(1)] : [target.split(':')[0].toLowerCase(), target.slice(target.indexOf(':') + 1)]
		const v = value.toLowerCase()
		const pick = { topic: (r) => topicMatch(r, v), tag: (r) => r.tags.some((t) => t.toLowerCase() === v), folder: (r) => r.folder.toLowerCase() === v }[kind]
		ids = ix.rows().filter(pick).slice(0, o.limit || 40).map((r) => r.id)
		title = `${kind} "${value}": ${ids.length} chats`
	} else {
		const center = store.resolve(target)
		const set = new Set([center.id])
		const first = ix.edges(center.id).sort((a, b) => b.weight - a.weight)
		for (const e of first) set.add(other(e, center.id))
		for (const e of first) for (const e2 of ix.edges(other(e, center.id)).sort((a, b) => b.weight - a.weight).slice(0, 3)) if (set.size < (o.limit || 25)) set.add(other(e2, other(e, center.id)))
		ids = [...set]
		title = `Around ${center.short} · ${mask(center.title)}`
	}
	const set = new Set(ids)
	const edges = ix.allEdges().filter((e) => set.has(e.a) && set.has(e.b))
	const nodes = ids.map((id) => ix.row(id)).filter(Boolean)
	const short = new Map(nodes.map((n) => [n.id, n.short]))
	const lines = [title, ...nodes.map((n) => {
		const links = edges.filter((e) => e.a === n.id || e.b === n.id).map((e) => short.get(other(e, n.id)))
		return `  ${line(n)}${links.length ? `\n      ↔ ${links.join(' ')}` : ''}`
	})]
	return { text: lines.join('\n'), json: { target: target || null, nodes: nodes.map(brief), edges } }
}

/**
 * The passages of a chat that answer the words: messages scored by the rarity-weighted words they hold (a passage
 * needs at least half the best score), plus the reply after a matching question. `best` is the top message's score:
 * chats are compared on one passage holding the words together, not on words scattered over a long session.
 */
function passages(chat, words, idf, max = 4, width = 700) {
	const weight = (w) => idf?.get(w) ?? 1
	const scored = chat.messages
		.map((m, i) => {
			const t = String(m.text ?? '').toLowerCase()
			return { i, s: words.filter((w) => t.includes(w)).reduce((n, w) => n + weight(w), 0) }
		})
		.filter((x) => x.s > 0)
		.sort((a, b) => b.s - a.s || a.i - b.i)
	const best = scored[0]?.s ?? 0
	const top = scored.filter((x) => x.s * 2 >= best).slice(0, max)
	const pick = new Set()
	for (const s of top) {
		pick.add(s.i)
		if (chat.messages[s.i].role === 'user' && chat.messages[s.i + 1]?.role === 'assistant') pick.add(s.i + 1)
	}
	const list = [...pick].sort((a, b) => a - b).map((i) => {
		const m = chat.messages[i]
		const t = String(m.text ?? '')
		return { msg: i, role: m.role, at: toMs(m.at) || null, text: t.length <= width ? mask(t) : snippet(t, words, width) }
	})
	return { list, best }
}

export function ask(store, question, o = {}) {
	if (!String(question ?? '').trim()) throw new UserError('Ask a question: myind-chats ask "how did I fix the 302 download?"')
	const words = queryWords(question)
	if (!words.length) throw new UserError('That question has no words to look for.')
	const max = Math.min(Number(o.limit) || 6, 10)
	const hits = store.index.search(words)
	const found = []
	for (const h of hits.slice(0, 30)) {
		const r = store.index.row(h.id)
		if (!r || !filterRows([r], o).length) continue
		const chat = readChatFile(store.dir, r.path)
		if (!chat) continue
		const p = passages(chat, words, hits.idf)
		if (p.list.length) found.push({ row: r, chat, ...p, score: h.score })
	}
	found.sort((a, b) => b.best - a.best || b.score - a.score)
	const top = found[0]?.best || 0
	const chosen = found.filter((f, i) => i < 3 || f.best * 1.5 >= top).filter((f) => f.best * 3 >= top).slice(0, max)
	const head = [`# Context pack: ${question}`, '', 'Answer only from these chats. Cite each point as [chat:<short id>]. If they do not answer it, say so; never fill gaps from memory as if the owner had said it.', '']
	if (!chosen.length) return { text: `${head[0]}\n\nNo chat mentions ${words.join(', ')}.`, json: { question, words, chats: [] } }
	const body = chosen.map((f) => [`## [chat:${f.row.short}] ${mask(f.row.title)}`, `${label(f.row.provider)} · ${when(f.row.updatedAt)} · id \`${f.row.id}\``, '', ...f.list.map((p) => `> **${speaker(p.role, f.chat)}**${p.at ? ` (${when(p.at)})` : ''}: ${p.text.replace(/\n/g, '\n> ')}\n`)].join('\n'))
	return { text: [...head, ...body].join('\n'), json: { question, words, chats: chosen.map((f) => ({ ...brief(f.row), passages: f.list })) } }
}
export const RULES = [
	'Never invent a source: every insight cites chats from this pack by id, and every quote is copied exactly (save checks it).',
	'One insight per idea. kind: summary (one or more chats in short), learning (what was understood), lesson (a rule for next time), plan (next steps), question (left open).',
	'Do not repeat an insight that already exists (listed below); save warns on near-duplicates.',
	'Leave secrets out. Everything is saved as a draft; the owner keeps or drops it.',
]

export function analyse(store, refs, o = {}) {
	let rows
	if (refs.length) rows = refs.map((r) => store.resolve(r))
	else if (o.today || o.since || o.provider || o.topic) rows = filterRows(store.index.rows(), { provider: o.provider, since: o.since ?? (o.today ? 'today' : undefined), topic: o.topic })
	else throw new UserError('Which chats? Give ids, or --today [--provider meta], --since 2d, --topic x')
	rows = rows.slice(0, Math.min(Number(o.limit) || 4, 8))
	if (!rows.length) throw new UserError('No chats match. Try: myind-chats today --since 2d')
	const ids = new Set(rows.map((r) => r.id))
	const existing = readInsights(store.dir).filter((x) => x.status !== 'dropped' && (x.sources ?? []).some((s) => ids.has(s.chat)))
	const chats = rows.map((r) => {
		const c = readChatFile(store.dir, r.path)
		return { row: r, markdown: c ? chatMarkdown(c, { tail: Number(o.tail) || 60, cap: 2500 }) : `${chatHeader({ ...r, messages: [] }).join('\n')}\n(file missing)\n` }
	})
	const tpl = template(o.agent || 'claude-code')
	const text = [
		`# Analysis pack: ${rows.length} chat${rows.length === 1 ? '' : 's'}`,
		'',
		'Read the chats, then write insights as a JSON array and save them with `myind-chats save -` (stdin) or a file.',
		'',
		...RULES.map((r) => `- ${r}`),
		'',
		'## Insight template',
		'',
		'```json',
		JSON.stringify([tpl], null, 2),
		'```',
		'',
		'## Insights already saved on these chats',
		'',
		...(existing.length ? existing.map((x) => `- ${x.id} · ${x.kind} · ${x.status} · ${x.title}`) : ['- none']),
		'',
		...chats.map((c) => `---\n\n${c.markdown}`),
	].join('\n')
	return { text, json: { rules: RULES, template: tpl, existing: existing.map(({ path, ...x }) => x), chats: chats.map((c) => ({ ...brief(c.row), markdown: c.markdown })) } }
}

export { startOfDay }
