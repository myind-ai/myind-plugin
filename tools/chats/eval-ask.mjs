#!/usr/bin/env node
// Known-item retrieval eval for `myind-chats ask` on the owner's REAL library (the local clone + local sessions).
// Prints numbers only, never chat text. Method: the extension's scripts/eval-retrieval.mjs (knowledge-rag's MRR@5 /
// Recall@5): a later question of a chat becomes the query and is REMOVED from the index, so the chat must be found
// from the rest of it. Automated sessions are left out of queries and corpus, as ask leaves them out.
// Run: node tools/chats/eval-ask.mjs [--queries 200]
import { automatedIds } from '../../plugins/myind/scripts/chats/vendor/sessions.js'
import * as X from '../../plugins/myind/scripts/chats/vendor/retrieval.js'
import { buildGraph } from '../../plugins/myind/scripts/chats/vendor/graph.js'
import { currentClone } from '../../plugins/myind/scripts/chats/lib/config.mjs'
import { memoryIndex, readAll } from '../../plugins/myind/scripts/chats/lib/index-db.mjs'
import { displayTitle, queryWords } from '../../plugins/myind/scripts/chats/lib/chats.mjs'
import { rankChats } from '../../plugins/myind/scripts/chats/lib/recall.mjs'

const nq = Number(process.argv[process.argv.indexOf('--queries') + 1]) || 200
const clone = currentClone()
if (!clone) throw new Error('no clone: run myind-chats sync first')
const every = readAll(clone.dir)
const auto = automatedIds(every)
const chats = every.filter((c) => !auto.has(c.id) && (c.messages ?? []).length >= 2)

let seed = 7
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const Q = []
for (const c of chats.filter((c) => c.messages.filter((m) => m.role === 'user' && String(m.text).length > 40).length >= 3).sort(() => rnd() - 0.5)) {
	if (Q.length >= nq) break
	const us = c.messages.map((m, i) => [m, i]).filter(([m, i]) => m.role === 'user' && i >= 2 && String(m.text).length > 40 && !/^<|^\[|^Caveat/.test(m.text))
	if (!us.length) continue
	const [m, i] = us[Math.floor(rnd() * us.length)]
	const words = X.terms(m.text).filter((w) => w.length > 2).slice(0, 10)
	if (words.length >= 3) Q.push({ id: c.id, drop: i, q: words.join(' ') })
}
const dropped = new Map(Q.map((q) => [q.id, q.drop]))
const corpus = chats.map((c) => (dropped.has(c.id) ? { ...c, messages: c.messages.filter((_, i) => i !== dropped.get(c.id)) } : c))
const byId = new Map(corpus.map((c) => [c.id, c]))

let t0 = Date.now()
const index = memoryIndex(corpus)
const indexMs = Date.now() - t0
const store = { index, dir: clone.dir }
const load = (r) => byId.get(r.id)

// 0.7.0's ask: FTS hits, then each chat's single best message (rarity-weighted words), best first
function oldAsk(q) {
	const words = queryWords(q)
	const hits = index.search(words)
	const found = []
	for (const h of hits.slice(0, 30)) {
		const c = byId.get(h.id)
		if (!c) continue
		const best = Math.max(0, ...c.messages.map((m) => words.filter((w) => String(m.text ?? '').toLowerCase().includes(w)).reduce((n, w) => n + (hits.idf.get(w) ?? 1), 0)))
		if (best > 0) found.push({ id: h.id, best, score: h.score })
	}
	return found.sort((a, b) => b.best - a.best || b.score - a.score).map((f) => f.id)
}
t0 = Date.now()
const fullIx = X.buildIndex(corpus.map((c) => ({ ...c, title: displayTitle(c) })))
const graph = buildGraph(corpus)
const fullMs = Date.now() - t0
const methods = {
	'0.7.0 ask (FTS + best message)': oldAsk,
	'FTS5 search order': (q) => index.search(queryWords(q)).map((h) => h.id),
	'NEW: FTS candidates + graph + retrieval.js': (q) => rankChats(store, q, { k: 10, load, insights: [] }).picks.map((p) => p.chat.id),
	'reference: retrieval.js over everything': (q) => X.retrieve(fullIx, q, { k: 10, graph }).picks.map((p) => p.chat.id),
}
const out = { chats: corpus.length, automatedLeftOut: auto.size, queries: Q.length, indexMs, fullIndexAndGraphMs: fullMs, results: {} }
for (const [set, QS] of [['10-word', Q], ['4-word', Q.map((q) => ({ ...q, q: q.q.split(' ').slice(0, 4).join(' ') }))]]) {
	for (const [name, f] of Object.entries(methods)) {
		let mrr = 0
		let r1 = 0
		let r5 = 0
		const t = Date.now()
		for (const q of QS) {
			const k = f(q.q).slice(0, 5).indexOf(q.id)
			if (k >= 0) {
				mrr += 1 / (k + 1)
				r5++
				if (!k) r1++
			}
		}
		out.results[`${set} · ${name}`] = { 'MRR@5': +(mrr / QS.length).toFixed(3), 'R@1': +(r1 / QS.length).toFixed(3), 'R@5': +(r5 / QS.length).toFixed(3), msPerQuery: +((Date.now() - t) / QS.length).toFixed(1) }
	}
}
console.log(JSON.stringify(out, null, 1))
