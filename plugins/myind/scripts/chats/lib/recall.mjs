// Finding the right chats for a question, and packing what matters into a small, fixed number of tokens.
//
//   1. candidates  FTS5 BM25 over the whole library (index-db.mjs search: rarity-weighted words, phrase-near bonus),
//                  plus the keyword-graph neighbours of the best five, so a chat that says it differently still comes in
//   2. ranking     the extension's own retrieval.js on those candidates: BM25 over passages (title-weighted), query
//                  expansion when few chats match, personalised PageRank over the graph, MMR to drop near-copies
//   3. learning    the owner's decisions on insights are feedback: a chat behind a KEPT insight is a little more
//                  likely to come back for the same words, one behind a DROPPED insight a little less
//   4. packing     what you already learned (kept insights) first, then passages best-first until the token budget
//                  is spent; each line says where it came from, so the agent cites [chat:<short>] / [ins:<id>]
// The extension's Ask and this CLI rank with the same code (vendor/retrieval.js, copied unchanged).
import { approxTokens } from '../vendor/ai-context.js'
import * as X from '../vendor/retrieval.js'
import { label, mask, queryWords, readChatFile, shortOf, snippet, speaker, toMs, when } from './chats.mjs'
import { readInsights } from './insights.mjs'

const CANDIDATES = 40
const NEIGHBOURS = 5

/** retrieval.js "learn" from insight decisions: kept → up, dropped → down, for the words of the insight. */
export function learnFromInsights(insights) {
	let learn = { chats: {}, pairs: {} }
	for (const x of insights) {
		if (x.status !== 'kept' && x.status !== 'dropped') continue
		const ids = (x.sources ?? []).map((s) => s.chat).filter(Boolean)
		if (ids.length) learn = X.recordFeedback(learn, `${x.title} ${(x.topics ?? []).join(' ')}`, ids, x.status === 'kept' ? 'up' : 'down')
	}
	return learn
}

/**
 * The best chats for a question: [{ row, chat, score, passages, why }] and the expansion words. `rows` limits which
 * chats may come back (filters); `load(row)` reads a chat (default: its file in the clone).
 */
export function rankChats(store, question, { k = 6, filter = (r) => true, load, insights } = {}) {
	const words = queryWords(question)
	if (!words.length) return { picks: [], added: [], words }
	const read = load ?? ((r) => readChatFile(store.dir, r.path))
	const cand = new Map()
	for (const h of store.index.search(words)) {
		const r = store.index.row(h.id)
		if (r && !r.auto && filter(r)) cand.set(r.id, r)
		if (cand.size >= CANDIDATES) break
	}
	const seeds = [...cand.keys()].slice(0, NEIGHBOURS)
	const edges = []
	for (const id of seeds) {
		for (const e of store.index.edges(id)) {
			const other = e.a === id ? e.b : e.a
			if (!cand.has(other)) {
				const r = store.index.row(other)
				if (!r || r.auto || !filter(r)) continue
				cand.set(other, r)
			}
		}
	}
	const rows = [...cand.values()]
	const chats = []
	const byId = new Map()
	const stems = words.map((w) => w.slice(0, 5))
	for (const r of rows) {
		const c = read(r)
		if (!c) continue
		chats.push({ ...c, title: r.title, messages: focus(c.messages ?? [], stems) })
		byId.set(r.id, r)
	}
	if (!chats.length) return { picks: [], added: [], words }
	const set = new Set(byId.keys())
	for (const id of set) for (const e of store.index.edges(id)) if (e.a === id && set.has(e.b)) edges.push({ source: `chat:${e.a}`, target: `chat:${e.b}`, weight: e.weight })
	const ix = X.buildIndex(chats)
	const learn = learnFromInsights(insights ?? readInsights(store.dir))
	const r = X.retrieve(ix, question, { k, graph: { edges }, learn })
	return { picks: r.picks.map((p) => ({ ...p, row: byId.get(p.chat.id) })), added: r.added, words }
}

/**
 * Only the 5 messages holding the most query words (by first 5 letters, so "limits" finds "limited"), each cut to
 * windows around the words, with the message before and after (first 800 characters); the rest become empty so message numbers stay the same. A long agent session is mostly tool
 * output: indexing all of it for every question cost ~1 s and found nothing more (tools/chats/eval-ask.mjs).
 * A chat with no word at all (a graph neighbour) keeps its first two messages.
 */
export function focus(messages, stems) {
	const n = messages.map((m) => {
		const t = String(m.text ?? '').toLowerCase()
		return stems.filter((w) => t.includes(w)).length
	})
	// the TOP messages by how many different words they hold; ties go to the earlier message
	const top = new Set(n.map((v, i) => [v, i]).filter(([v]) => v > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, TOP).map(([, i]) => i))
	const hit = messages.map((_, i) => top.has(i))
	const cut = (m, keep) => ({ ...m, text: keep })
	if (!hit.some(Boolean)) return messages.map((m, i) => cut(m, i < 2 ? String(m.text ?? '').slice(0, WINDOW) : ''))
	return messages.map((m, i) => (hit[i] ? cut(m, windows(String(m.text ?? ''), stems)) : hit[i - 1] || hit[i + 1] ? cut(m, String(m.text ?? '').slice(0, NEIGHBOUR)) : cut(m, '')))
}

const WINDOW = 1500
const NEIGHBOUR = 800
const TOP = 5
/** A long message cut to at most 2 windows of WINDOW characters around its first hits (tool output is mostly noise). */
function windows(text, stems) {
	if (text.length <= 2 * WINDOW) return text
	const low = text.toLowerCase()
	const at = []
	for (const w of stems) {
		let i = low.indexOf(w)
		while (i >= 0 && at.length < 12) {
			at.push(i)
			i = low.indexOf(w, i + WINDOW)
		}
	}
	at.sort((a, b) => a - b)
	const out = []
	let end = -1
	for (const i of at) {
		if (out.length >= 2) break
		const from = Math.max(0, i - WINDOW / 3)
		if (from < end) continue
		end = from + WINDOW
		out.push(text.slice(from, end))
	}
	return out.join(' … ')
}

/** Kept (and draft) insights whose title, body or topics hold the question's words, best first. */
export function matchingInsights(insights, words, max = 4) {
	if (!words.length) return []
	const need = Math.min(2, words.length)
	return insights
		.filter((x) => x.status !== 'dropped')
		.map((x) => {
			const t = `${x.title} ${x.body} ${(x.topics ?? []).join(' ')}`.toLowerCase()
			return { x, n: words.filter((w) => t.includes(w)).length }
		})
		.filter((m) => m.n >= need)
		.sort((a, b) => b.n - a.n || (a.x.status === 'kept' ? -1 : 1) - (b.x.status === 'kept' ? -1 : 1))
		.slice(0, max)
		.map((m) => m.x)
}

const insightLine = (x) => `- [ins:${x.id}] ${x.kind}${x.status === 'draft' ? ' (draft)' : ''} · ${mask(x.title)} — ${mask(String(x.body ?? '').replace(/\s+/g, ' ')).slice(0, 220)}`

/**
 * Packs the picks into at most `budget` tokens (approxTokens, the extension's measure). Passages start at `width`
 * characters and shrink to half when space runs short; a chat that no longer fits is listed as one line instead.
 */
export function pack({ question, picks, insights, words, added = [], budget = 2000, width = 600, rules = true }) {
	const out = [`# Context pack: ${question}`]
	if (rules) out.push('', 'Answer only from these chats and insights. Cite as [chat:<short>] or [ins:<id>]. If they do not answer it, say so.')
	let used = approxTokens(out.join('\n'))
	const push = (text) => {
		const t = approxTokens(text) + 1
		if (used + t > budget) return false
		out.push(text)
		used += t
		return true
	}
	const ins = matchingInsights(insights, words)
	if (ins.length) {
		push('\n## What you already learned')
		for (const x of ins) push(insightLine(x))
	}
	const left = []
	let shown = 0
	// a chat found only through expansion words or a graph link is listed, not quoted, when direct matches exist:
	// it helps the ranking find things (eval-ask.mjs) but its passages rarely answer the question
	const direct = picks.filter((p) => p.why.bm25 > 0 && !p.why.expansionOnly)
	const related = direct.length >= 2 ? picks.filter((p) => !direct.includes(p)) : []
	for (const p of picks) {
		if (related.includes(p)) continue
		const r = p.row
		const head = `\n## [chat:${r.short}] ${mask(r.title)}\n${label(r.provider)} · ${when(r.updatedAt)}${p.why.graph > 0 && !p.why.bm25 ? ' · linked to the chats above' : ''}`
		const lines = (w) => p.passages.map((x) => `> **${speaker(x.role, p.chat)}**: ${(x.text.length <= w ? mask(x.text) : snippet(x.text, words, w)).replace(/\n+/g, ' ')}`)
		const full = [head, ...lines(width)].join('\n')
		const half = [head, ...lines(Math.floor(width / 2)).slice(0, 2)].join('\n')
		if (push(full) || push(half)) shown++
		else left.push(r)
	}
	if (!shown && !ins.length) {
		return { text: `${out[0]}\n\nNo chat or insight mentions ${words.join(', ')}.`, tokens: used, shown, left: [] }
	}
	const rel = related.length ? `\nRelated (not quoted): ${related.map((p) => `${p.row.short} ${mask(p.row.title).slice(0, 50)}`).join(' · ')}` : ''
	const tail = left.length ? `\n${left.length} more matched: ${left.map((r) => r.short).join(' ')} (show <id>, or --budget ${budget * 2})` : ''
	const more = added.length ? `\nAlso searched for: ${added.join(', ')}` : ''
	const foot = `${rel}${tail}${more}\n(≈${used} tokens of ${budget})`
	out.push(foot)
	return { text: out.join('\n'), tokens: used + approxTokens(foot), shown, left: left.map((r) => r.short), related: related.map((p) => p.row.short), insights: ins.map((x) => x.id) }
}

export const brief = (r) => ({ id: r.id, short: r.short ?? shortOf(r.id), provider: r.provider, title: mask(r.title), updatedAt: r.updatedAt, url: r.url })
export { toMs }
