// The read commands: today, search, show, related, graph, ask, analyse. Each returns { text, json }: plain text for a
// person or an agent, JSON for tools. Chat text is always masked (chats.mjs); lists carry ids and titles only.
import { PROVIDERS } from '../vendor/db.js'
import { chatHeader, chatMarkdown, label, mask, matchingLines, parseSince, queryWords, readChatFile, snippet, speaker, startOfDay, toMs, when } from './chats.mjs'
import { readInsights, template } from './insights.mjs'
import { matchingInsights, pack, rankChats } from './recall.mjs'
import { UserError } from './store.mjs'
import { approxTokens } from '../vendor/ai-context.js'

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
	} else if (/^cluster:/i.test(target)) {
		const c = store.index.clusters().find((x) => `cluster:${x.id}` === target.toLowerCase())
		ids = clusterRows(store, target).slice(0, o.limit || 40).map((r) => r.id)
		title = `cluster:${c.id} "${c.label}": ${c.size} chats${ids.length < c.size ? ` (the ${ids.length} most connected)` : ''}`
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

/** A row filter for --provider / --since / --topic, checked once (a bad value fails before any work). */
function rowFilter(o) {
	filterRows([], o)
	return (r) => filterRows([r], o).length > 0
}

const pickJson = (p) => ({ ...brief(p.row), score: p.score, why: p.why, passages: p.passages.map((x) => ({ msg: x.msg, role: x.role, text: mask(x.text) })) })

/**
 * Context pack for a question, within --budget tokens (default 2000): kept insights first, then the best passages
 * (recall.mjs: FTS candidates + graph neighbours, ranked by the extension's retrieval.js, nudged by insight decisions).
 */
export function ask(store, question, o = {}) {
	if (!String(question ?? '').trim()) throw new UserError('Ask a question: myind-chats ask "how did I fix the 302 download?"')
	const words = queryWords(question)
	if (!words.length) throw new UserError('That question has no words to look for.')
	const insights = readInsights(store.dir)
	const { picks, added } = rankChats(store, question, { k: Math.min(Number(o.limit) || 6, 10), filter: rowFilter(o), insights })
	const budget = Math.max(300, Number(o.budget) || 2000)
	const p = pack({ question, picks, insights, words, added, budget })
	return { text: p.text, json: { question, words, budget, tokens: p.tokens, added, insights: p.insights ?? [], more: p.left, chats: picks.map(pickJson) } }
}

/**
 * The cheapest look: what you learned on it, which chats, which topics. Ids and titles only (≈ 150–400 tokens), so
 * an agent can decide what to open before it spends tokens on passages.
 */
export function recall(store, question, o = {}) {
	const words = queryWords(question)
	if (!words.length) throw new UserError('Give words to recall: myind-chats recall "sign in with apple"')
	const insights = readInsights(store.dir)
	const { picks, added } = rankChats(store, question, { k: Math.min(Number(o.limit) || 8, 15), filter: rowFilter(o), insights })
	const ins = matchingInsights(insights, words, 5)
	const clusters = new Map(store.index.clusters().map((c) => [c.id, c]))
	const touched = new Map()
	for (const p of picks) if (p.row.cluster && clusters.has(p.row.cluster)) touched.set(p.row.cluster, clusters.get(p.row.cluster))
	const lines = [`Recall: ${question}`]
	if (ins.length) lines.push('', 'Learned:', ...ins.map((x) => `  [ins:${x.id}] ${x.kind}${x.status === 'draft' ? ' (draft)' : ''} · ${mask(x.title)}`))
	lines.push('', picks.length ? 'Chats:' : 'No chat mentions it.')
	for (const p of picks) lines.push(`  ${line(p.row)}${p.why.bm25 ? '' : '  (linked)'}`)
	if (touched.size) lines.push('', `Topics: ${[...touched.values()].map((c) => `cluster:${c.id} (${c.label}, ${c.size})`).join(' · ')}`)
	if (added.length) lines.push(`Also searched for: ${added.join(', ')}`)
	if (picks.length) lines.push('', `Next: ask "${question}" for the passages · show <id> · graph <id>`)
	return { text: lines.join('\n'), json: { question, words, added, insights: ins.map(({ path, ...x }) => x), chats: picks.map((p) => ({ ...brief(p.row), score: p.score, why: p.why, cluster: p.row.cluster ?? null })), topics: [...touched.values()] } }
}

/** Topic clusters of the keyword graph (communities over chats a person typed), biggest first. */
export function topics(store, o = {}) {
	const all = store.index.clusters()
	const list = all.slice(0, Number(o.limit) || 25)
	const chats = store.index.rows().length
	if (!list.length) return { text: 'No topics yet: too few chats share distinctive words.', json: { clusters: [] } }
	const text = [`${all.length} topics over ${chats} chats (shared distinctive words; automated sessions left out). Open one: graph cluster:<n> · analyse --cluster <n>`, ...list.map((c) => `  cluster:${String(c.id).padEnd(4)} ${String(c.size).padStart(4)} chats  latest ${when(c.latest).padEnd(12)}  ${c.label}`)].join('\n')
	return { text, json: { total: all.length, clusters: list } }
}

/** The rows of one cluster, the most connected first. */
export function clusterRows(store, n) {
	const id = Number(String(n).replace(/^cluster:/, ''))
	if (!Number.isInteger(id) || !store.index.clusters().some((c) => c.id === id)) throw new UserError(`No topic cluster ${n}. See: myind-chats topics`)
	const deg = (r) => store.index.edges(r.id).reduce((a, e) => a + e.weight, 0)
	return store.index.rows().filter((r) => r.cluster === id).map((r) => [r, deg(r)]).sort((a, b) => b[1] - a[1] || b[0].updatedAt - a[0].updatedAt).map(([r]) => r)
}

export const RULES = [
	'Never invent a source: every insight cites chats from this pack by id, and every quote is copied exactly (save checks it).',
	'One insight per idea. kind: summary (one or more chats in short), learning (what was understood), lesson (a rule for next time), plan (next steps), question (left open).',
	'Do not repeat an insight that already exists (listed below); save warns on near-duplicates.',
	'Leave secrets out. Everything is saved as a draft; the owner keeps or drops it.',
]

/**
 * One chat as Markdown within `share` tokens: replies are shortened first (each message 2500 → 1200 → 600 → 300
 * characters), then older messages are left out (the last 60 → 30 → 16 → 8). Every chat keeps its header and id.
 */
export function fitChat(c, share, tail = 60) {
	let md = ''
	for (const t of [tail, 30, 16, 8].filter((t, i) => i === 0 || t < tail))
		for (const cap of [2500, 1200, 600, 300]) {
			md = chatMarkdown(c, { tail: t, cap })
			if (approxTokens(md) <= share) return md
		}
	return md
}

export function analyse(store, refs, o = {}) {
	let rows
	if (refs.length) rows = refs.map((r) => store.resolve(r))
	else if (o.cluster) rows = clusterRows(store, o.cluster)
	else if (o.today || o.since || o.provider || o.topic) rows = filterRows(store.index.rows(), { provider: o.provider, since: o.since ?? (o.today ? 'today' : undefined), topic: o.topic })
	else throw new UserError('Which chats? Give ids, or --today [--provider meta], --since 2d, --topic x, --cluster n')
	rows = rows.slice(0, Math.min(Number(o.limit) || 4, 8))
	if (!rows.length) throw new UserError('No chats match. Try: myind-chats today --since 2d')
	const ids = new Set(rows.map((r) => r.id))
	const existing = readInsights(store.dir).filter((x) => x.status !== 'dropped' && (x.sources ?? []).some((s) => ids.has(s.chat)))
	// The pack stays within --budget tokens (default 6000): rules, template and saved insights first, the rest shared
	// equally between the chats (request 64: fewer tokens, every chat still citable).
	const budget = Math.max(1500, Number(o.budget) || 6000)
	const share = Math.max(300, Math.floor((budget - 900 - existing.length * 30) / rows.length))
	const chats = rows.map((r) => {
		const c = readChatFile(store.dir, r.path)
		return { row: r, markdown: c ? fitChat(c, share, Number(o.tail) || 60) : `${chatHeader({ ...r, messages: [] }).join('\n')}\n(file missing)\n` }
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
	const tokens = approxTokens(text)
	const footed = `${text}\n---\n(≈${tokens} tokens of ${budget}; \`show <id> --full\` for a whole chat, or --budget ${budget * 2})\n`
	return { text: footed, json: { tokens, budget, rules: RULES, template: tpl, existing: existing.map(({ path, ...x }) => x), chats: chats.map((c) => ({ ...brief(c.row), markdown: c.markdown })) } }
}

export { startOfDay }
