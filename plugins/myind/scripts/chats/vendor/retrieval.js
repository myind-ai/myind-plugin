// VENDORED: copied unchanged from ai-chat-organizer/retrieval.js at commit 9b95e0f. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// retrieval.js — which passages of which saved chats go into the local model's small context window.
// Pipeline (all on this device, pure functions, tested in tests/retrieval.test.mjs):
//   1. passages  : every message is a passage (long ones split at paragraph/sentence boundaries)
//   2. BM25      : Okapi BM25 (k1 1.2, b 0.75) over passages; the chat title is added to each of its passages with
//                  weight 2 (a light BM25F), so a chat ABOUT the topic beats one that mentions it once
//   3. expansion : pseudo-relevance feedback (RM3-style) — the most distinctive words of the top passages are added to
//                  the query at weight 0.35, so "rate limit" also finds the chat that only says "429" and "backoff"
//   4. graph     : personalised PageRank over the app's chat graph (graph.js keyword + memory links), seeded by the
//                  top chats, pulls in closely linked chats that share no query word
//   5. learning  : what you marked helpful / not helpful, and which sources you opened, for which query words
//   6. MMR       : maximal marginal relevance, so the final sources are relevant AND not near-copies of each other
// Every pick carries `why` (score parts), shown in Ask so the ranking can be checked.
import { splitText, isUser } from './ai-context.js';

const STOP = new Set('a an the and or of to in on for with is are was were be by at from as it this that these those you your we our they their he she his her its not no yes if but so do does did can could will would should may might have has had what when where who why how which there here than then also just about into over more most some any all each very too only own same other such up out use using used i me my mine us them him like get got make made want need please thanks thank ok okay hi hello'.split(' '));
// Light English stemming: enough to join plural/verb forms ("limits"/"limited"/"limiting") without a dictionary.
export function stem(w){
  if (w.length <= 4 || /[^a-z]/.test(w)) return w;
  return w.replace(/(ies)$/, 'y').replace(/(sses)$/, 'ss').replace(/([^s])s$/, '$1').replace(/(ing|edly|ed)$/, '').replace(/(.)\1$/, '$1') || w;
}
export function terms(text){ return (String(text || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) || []).filter(t => t.length > 1 && !STOP.has(t)).map(stem); }

// ---------- 1 + 2: passages and BM25 ----------
export function buildIndex(chats, { maxPassage = 900, titleWeight = 2 } = {}){
  const passages = []; const df = new Map(); let total = 0;
  for (const c of chats){
    const titleTerms = terms(c.title);
    (c.messages || []).forEach((m, mi) => {
      for (const text of splitText(String(m.text || ''), maxPassage, 0)){
        const tf = new Map(); for (const t of terms(text)) tf.set(t, (tf.get(t) || 0) + 1);
        for (const t of titleTerms) tf.set(t, (tf.get(t) || 0) + titleWeight);
        let len = 0; for (const v of tf.values()) len += v; if (!len) continue;
        passages.push({ chatId: c.id, msg: mi, role: m.role, text, tf, len }); total += len;
        for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
      }
    });
  }
  const N = passages.length;
  const idf = t => { const n = df.get(t) || 0; return Math.log(1 + (N - n + 0.5) / (n + 0.5)); };
  return { passages, df, N, avgdl: N ? total / N : 1, idf, chats: new Map(chats.map(c => [c.id, c])) };
}

export function bm25(index, query, { k1 = 1.2, b = 0.75 } = {}){
  const q = query instanceof Map ? query : new Map(terms(query).map(t => [t, 1]));
  const out = new Float64Array(index.N);
  for (const [t, w] of q){ const idf = index.idf(t); if (!index.df.get(t)) continue;
    index.passages.forEach((p, i) => { const f = p.tf.get(t); if (f) out[i] += w * idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * p.len / index.avgdl)); }); }
  return out;
}

// ---------- 3: pseudo-relevance feedback ----------
export function expandQuery(index, query, scores, { topChats = 3, add = 6, weight = 0.35 } = {}){
  const q = new Map(terms(query).map(t => [t, 1]));
  // RM3 expands from the top DOCUMENTS: here the top chats' whole text, not one passage (that is often just the question)
  const chatScore = new Map(); scores.forEach((v, i) => { if (v > 0){ const id = index.passages[i].chatId; chatScore.set(id, Math.max(chatScore.get(id) || 0, v)); } });
  const best = new Set([...chatScore].sort((a, b) => b[1] - a[1]).slice(0, topChats).map(([id]) => id));
  const gain = new Map(); const titleT = new Set();
  for (const id of best) for (const t of terms(index.chats.get(id)?.title)) titleT.add(t);
  for (const p of index.passages){ if (!best.has(p.chatId)) continue;
    for (const [t, f0] of p.tf){ const f = titleT.has(t) ? f0 - 2 : f0; if (f <= 0 || q.has(t) || t.length < 3 || /^\d+$/.test(t)) continue; const n = index.df.get(t) || 0; if (n < 2) continue; gain.set(t, (gain.get(t) || 0) + (f / p.len) * index.idf(t) * (chatScore.get(p.chatId) || 0)); } }
  const extra = [...gain].filter(([t]) => (index.df.get(t) || 0) <= Math.max(3, index.N * 0.2)).sort((a, b) => b[1] - a[1]).slice(0, add);
  for (const [t] of extra) q.set(t, weight);
  return { query: q, added: extra.map(([t]) => t) };
}

// ---------- 4: graph ----------
// graph: {edges:[{source,target,weight}]} from graph.js. Chats are 'chat:<id>'; memory nodes link chats too.
export function personalizedPageRank(graph, seeds, { alpha = 0.15, iters = 20 } = {}){
  const adj = new Map(); const addE = (a, b, w) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, w]); };
  for (const e of graph.edges || []){ if (!/^(chat|mem):/.test(e.source) || !/^(chat|mem):/.test(e.target)) continue; addE(e.source, e.target, e.weight || 1); addE(e.target, e.source, e.weight || 1); }
  const total = [...seeds.values()].reduce((a, b) => a + b, 0) || 1; const p0 = new Map([...seeds].map(([k, v]) => [k, v / total]));
  let r = new Map(p0);
  for (let it = 0; it < iters; it++){
    const next = new Map([...p0].map(([k, v]) => [k, alpha * v]));
    for (const [n, val] of r){ const out = adj.get(n); if (!out) { next.set(n, (next.get(n) || 0) + (1 - alpha) * val); continue; }
      const sum = out.reduce((a, [, w]) => a + w, 0); for (const [m, w] of out) next.set(m, (next.get(m) || 0) + (1 - alpha) * val * w / sum); }
    r = next;
  }
  return r;
}

// ---------- 5: learning ----------
// learn = {chats: {id: {up, down, opened}}, pairs: {"term|id": n}} kept in chrome.storage by the caller.
export function recordFeedback(learn, query, chatIds, kind){
  const L = { chats: { ...(learn?.chats || {}) }, pairs: { ...(learn?.pairs || {}) } };
  const qt = [...new Set(terms(query))].slice(0, 12); const sign = kind === 'down' ? -1 : 1; const step = kind === 'opened' ? 0.5 : 1;
  for (const id of chatIds){ const c = { up: 0, down: 0, opened: 0, ...(L.chats[id] || {}) }; c[kind] = (c[kind] || 0) + 1; L.chats[id] = c;
    for (const t of qt){ const k = t + '|' + id; L.pairs[k] = Math.max(-5, Math.min(20, (L.pairs[k] || 0) + sign * step)); } }
  const keys = Object.keys(L.pairs); if (keys.length > 20000) for (const k of keys.slice(0, keys.length - 20000)) delete L.pairs[k];
  return L;
}
export function learnedBoost(learn, query, chatId){
  if (!learn) return 0; const c = learn.chats?.[chatId]; let b = 0;
  if (c) b += 0.15 * Math.log1p(c.up || 0) + 0.05 * Math.log1p(c.opened || 0) - 0.2 * Math.log1p(c.down || 0);
  for (const t of new Set(terms(query))){ const v = learn.pairs?.[t + '|' + chatId]; if (v) b += 0.2 * Math.sign(v) * Math.log1p(Math.abs(v)); }
  return Math.max(-0.8, Math.min(0.8, b)); // feedback nudges; it never replaces relevance on its own
}

// ---------- 6: MMR ----------
const jac = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); };
export function mmr(items, k, lambda = 1){
  const pool = [...items]; const out = [];
  while (out.length < k && pool.length){
    let best = 0, bestV = -Infinity;
    pool.forEach((it, i) => { const sim = out.length ? Math.max(...out.map(o => jac(o.terms, it.terms))) : 0; const v = sim >= 0.9 ? -Infinity : lambda * it.score - (1 - lambda) * sim; /* lambda 1 = rank order, near-copies skipped */ if (v > bestV){ bestV = v; best = i; } });
    if (bestV === -Infinity) break; // only near-copies of picked sources are left
    out.push(pool.splice(best, 1)[0]);
  }
  return out;
}

// first passage of each message of a chat (built once per index)
function byMsg(index, chatId){ index._byMsg = index._byMsg || new Map(); if (!index._byMsg.has(chatId)){ const m = new Map(); for (const p of index.passages) if (p.chatId === chatId && !m.has(p.msg)) m.set(p.msg, p); index._byMsg.set(chatId, m); } return index._byMsg.get(chatId); }

// ---------- all together ----------
// Returns up to k chats: {chat, score, passages:[{msg, text, score}], why:{bm25, expansion, graph, learned}}, plus the
// expansion words. Scores are normalised to the best chat = 1 so the parts can be compared.
// Defaults come from the real-library eval (docs/research/chrome-ai-context-and-retrieval.md): BM25 alone ranked the
// right chat first 84% of the time vs 28% for the old word count; always-on expansion, graph and MMR each LOWERED that.
// So: expansion only when BM25 finds little ('auto'), graph neighbours only fill slots AFTER the word matches, and
// diversity only drops near-copies.
export function retrieve(index, query, { k = 6, graph = null, learn = null, passagesPerChat = 4, expand = 'auto', diverse = true } = {}){
  if (!index.N) return { picks: [], added: [] };
  const first = bm25(index, query); const hitChats = new Set(); first.forEach((v, i) => { if (v > 0) hitChats.add(index.passages[i].chatId); });
  const doExpand = expand === true || (expand === 'auto' && hitChats.size < k);
  const { query: q2, added } = doExpand ? expandQuery(index, query, first) : { query: null, added: [] }; const s = q2 ? bm25(index, q2) : first;
  const byChat = new Map();
  s.forEach((v, i) => { if (v <= 0) return; const p = index.passages[i]; if (!byChat.has(p.chatId)) byChat.set(p.chatId, []); byChat.get(p.chatId).push({ i, v, onlyExpansion: first[i] <= 0 }); });
  const lexical = new Map(); for (const [id, list] of byChat){ list.sort((a, b) => b.v - a.v); lexical.set(id, list[0].v + 0.25 * (list[1]?.v || 0) + 0.1 * (list[2]?.v || 0)); }
  const top = Math.max(1e-9, ...lexical.values());
  const rows = new Map(); for (const [id, v] of lexical) rows.set(id, { bm25: v / top, graph: 0, learned: learnedBoost(learn, query, id) });
  if (graph){
    const seeds = new Map([...lexical].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, v]) => ['chat:' + id, v / top]));
    const pr = personalizedPageRank(graph, seeds); const prTop = Math.max(1e-9, ...[...pr].filter(([n]) => n.startsWith('chat:') && !seeds.has(n)).map(([, v]) => v));
    for (const [n, v] of pr){ if (!n.startsWith('chat:') || seeds.has(n)) continue; const id = n.slice(5); if (!index.chats.has(id)) continue;
      const row = rows.get(id) || { bm25: 0, graph: 0, learned: learnedBoost(learn, query, id) }; row.graph = 0.35 * v / prTop; rows.set(id, row); }
  }
  for (const [id, r] of [...rows]) if (!lexical.has(id) && r.learned < 0) rows.delete(id);
  const scoreOf = r => r.bm25 > 0 ? 1 + r.bm25 + r.learned : r.graph + r.learned; // a word match always ranks above a graph-only neighbour
  const items = [...rows].map(([id, r]) => ({ id, why: r, score: scoreOf(r) })).filter(x => x.score > 0.05).sort((a, b) => b.score - a.score).slice(0, k * 4);
  for (const it of items){ const list = byChat.get(it.id) || []; const ps = (list.length ? list.slice(0, passagesPerChat).map(x => index.passages[x.i]) : index.passages.filter(p => p.chatId === it.id).slice(0, 2));
    // adjacent context (knowledge-rag expands hits with neighbouring chunks): in a chat the neighbour that matters is the
    // other half of the exchange — a matched question brings its answer, a matched answer brings its question.
    const all = byMsg(index, it.id); const have = new Set(ps.map(p => p.msg + ':' + p.text.length)); const extra = [];
    for (const p of ps){ const nb = all.get(isUser(p.role) ? p.msg + 1 : p.msg - 1); if (nb && !have.has(nb.msg + ':' + nb.text.length) && !ps.includes(nb)){ extra.push({ ...nb, neighbour: true }); have.add(nb.msg + ':' + nb.text.length); } }
    it.passages = [...ps, ...extra].sort((a, b) => a.msg - b.msg).map(p => ({ msg: p.msg, role: p.role, text: p.text, ...(p.neighbour ? { neighbour: true } : {}) })); it.terms = new Set(ps.flatMap(p => [...p.tf.keys()])); }
  const picks = (diverse ? mmr(items, k) : items.slice(0, k)).map(it => ({ chat: index.chats.get(it.id), score: +it.score.toFixed(3), passages: it.passages, why: { bm25: +it.why.bm25.toFixed(2), graph: +it.why.graph.toFixed(2), learned: +it.why.learned.toFixed(2), expansionOnly: (byChat.get(it.id) || []).every(x => x.onlyExpansion) } }));
  return { picks, added };
}
