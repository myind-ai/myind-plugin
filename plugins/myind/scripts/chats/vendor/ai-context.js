// VENDORED: copied unchanged from ai-chat-organizer/ai-context.js at commit 9b95e0f. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// ai-context.js — how much text a local model can take, and how to give it the RIGHT text.
// Checked against Chrome's docs (developer.chrome.com/docs/ai/prompt-api, /session-management, /scale-summarization,
// 2026-12-15): a session reports contextWindow / contextUsage (older builds: inputQuota / inputUsage) in TOKENS and can
// measure a prompt before it is sent (measureContextUsage, older: measureInputUsage). When a prompt overflows, Chrome
// silently drops the oldest turns (event "contextoverflow", older "quotaoverflow"), or throws QuotaExceededError if even
// that is not enough. Long text must be split at paragraph/sentence boundaries and summarised as a summary of summaries.
// Everything here except chromeSessions() is pure, so Node tests drive it.

export const isUser = r => r === 'user' || r === 'You' || r === 'human' || r === 'Me'; // 'You' = chats saved by the original Meta AI Organizer
export const CHARS_PER_TOKEN = 3.6; // measured average for English chat text; only used when the model can't measure
export const approxTokens = s => Math.ceil(String(s || '').length / CHARS_PER_TOKEN);

// The session's numbers under either API generation.
export function sessionLimits(session){
  if (!session) return null;
  const window = session.contextWindow ?? session.inputQuota ?? null;
  const used = session.contextUsage ?? session.inputUsage ?? 0;
  const m = session.measureContextUsage || session.measureInputUsage;
  return { window, used, free: window == null ? null : window - used, measure: m ? (t => m.call(session, t)) : (async t => approxTokens(t)) };
}

// Characters of source text that fit, leaving room for the answer and the instructions.
export function budgetChars(windowTokens, { reserveTokens = 1200, systemTokens = 250 } = {}){
  if (!windowTokens) return 4200;
  return Math.max(1200, Math.floor((windowTokens - reserveTokens - systemTokens) * CHARS_PER_TOKEN));
}

// Recursive splitter: paragraphs, then lines, then sentences, then words — never mid-word. Overlap carries context over.
export function splitText(text, maxChars, overlap = 200){
  text = String(text || ''); if (text.length <= maxChars) return text ? [text] : [];
  const seps = ['\n\n', '\n', '. ', ' '];
  const pieces = (t, level) => {
    if (t.length <= maxChars || level >= seps.length) return t.length <= maxChars ? [t] : t.match(new RegExp('[\\s\\S]{1,' + maxChars + '}', 'g'));
    return t.split(seps[level]).flatMap((p, i, a) => pieces(p + (i < a.length - 1 ? seps[level] : ''), level + 1));
  };
  const out = []; let cur = '';
  for (const p of pieces(text, 0)){
    if (cur && cur.length + p.length > maxChars){ out.push(cur.trim()); const tail = overlap ? cur.slice(-overlap) : ''; cur = (tail.includes(' ') ? tail.slice(tail.indexOf(' ') + 1) : '') + p; }
    else cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// A chat as text, one block per message. Code blocks shrink to their first lines: they cost many tokens and rarely
// carry the meaning a summary or answer needs.
export function chatText(chat, { codeLines = 12 } = {}){
  const shrink = s => String(s || '').replace(/```[\s\S]*?```/g, b => { const l = b.split('\n'); return l.length <= codeLines + 2 ? b : l.slice(0, codeLines + 1).join('\n') + `\n… (${l.length - codeLines - 2} more code lines)\n\`\`\``; });
  return (chat.title ? '# ' + chat.title + '\n\n' : '') + (chat.messages || []).map(m => (isUser(m.role) ? 'User' : 'AI') + ': ' + shrink(m.text)).join('\n\n');
}

// Best passages of a long text for a question: paragraphs scored by query-term hits, kept in their original order,
// with the opening paragraph always kept (it says what the chat is about).
export function relevantPassages(text, terms, maxChars){
  text = String(text || ''); if (text.length <= maxChars) return text;
  const paras = splitText(text, Math.max(160, Math.min(700, Math.floor(maxChars / 4))), 0); /* passages scale with the budget, so the opening always fits */ const t = (terms || []).map(x => x.toLowerCase()).filter(Boolean);
  const score = p => { const l = p.toLowerCase(); return t.reduce((n, w) => n + (l.split(w).length - 1), 0); };
  const ranked = paras.map((p, i) => ({ p, i, s: i === 0 ? 1e9 : score(p) })).sort((a, b) => b.s - a.s || a.i - b.i);
  const keep = []; let used = 0;
  for (const r of ranked){ if (used + r.p.length + 5 > maxChars) continue; keep.push(r); used += r.p.length + 5; }
  return keep.sort((a, b) => a.i - b.i).map((r, k, a) => (k && r.i !== a[k - 1].i + 1 ? '…\n' : '') + r.p).join('\n\n');
}

// Share a budget between sources: short ones keep everything, the rest split what is left.
export function shareBudget(texts, total){
  const out = new Array(texts.length).fill(0); let left = total; let open = texts.map((t, i) => i);
  while (open.length){ const each = Math.floor(left / open.length); const small = open.filter(i => texts[i].length <= each);
    if (!small.length){ for (const i of open) out[i] = each; break; }
    for (const i of small){ out[i] = texts[i].length; left -= texts[i].length; } open = open.filter(i => !small.includes(i)); }
  return out;
}

// Summary of summaries: summarise chunks that fit, then summarise the joined summaries until they fit too.
// summarize(text, {part, parts, level}) → string. Stops after 4 levels (a runaway model can't loop forever).
export async function summarizeLong(text, maxChars, summarize, onProgress){
  let cur = String(text || '');
  for (let level = 0; level < 4; level++){
    if (cur.length <= maxChars) return summarize(cur, { part: 1, parts: 1, level });
    const chunks = splitText(cur, maxChars, 200); const outs = [];
    for (let i = 0; i < chunks.length; i++){ onProgress && onProgress(`Summarising part ${i + 1} of ${chunks.length}${level ? ' (round ' + (level + 1) + ')' : ''}…`); outs.push(String(await summarize(chunks[i], { part: i + 1, parts: chunks.length, level }) || '').trim()); }
    cur = outs.filter(Boolean).join('\n\n');
  }
  return summarize(cur.slice(0, maxChars), { part: 1, parts: 1, level: 4 });
}

// Fit a prompt into a session: measure it, and if it doesn't fit, shrink the variable part and measure again.
// build(maxChars) → prompt string. Returns {prompt, tokens, free, shrunk}.
export async function fitPrompt(session, build, startChars){
  const lim = sessionLimits(session); let chars = startChars; let prompt = build(chars); let tokens = await lim.measure(prompt); let shrunk = 0;
  while (lim.free != null && tokens > lim.free - 300 && chars > 400 && shrunk < 6){ chars = Math.floor(chars * Math.max(0.3, (lim.free - 300) / tokens) * 0.95); prompt = build(chars); tokens = await lim.measure(prompt); shrunk++; }
  return { prompt, tokens, free: lim.free, shrunk };
}

// Chrome sessions: one base session per system prompt, kept warm and CLONED per request, so the system prompt is not
// re-processed every time (Chrome's session-management guidance). Clones are destroyed after use; bases after 5 idle
// minutes. A clone never sees another request's turns.
export function chromeSessions(LM, baseOptions){
  const bases = new Map(); // key → {session, timer}
  const key = o => JSON.stringify([o.system || '', o.history || []]);
  async function base(o, monitor){
    const k = key(o); const hit = bases.get(k);
    if (hit){ clearTimeout(hit.timer); hit.timer = idle(k); return hit.session; }
    const session = await LM.create({ ...baseOptions, initialPrompts: [...(o.system ? [{ role: 'system', content: o.system }] : []), ...(o.history || [])], ...(monitor ? { monitor } : {}) });
    bases.set(k, { session, timer: idle(k) }); return session;
  }
  function idle(k){ const t = setTimeout(() => drop(k), 300000); t.unref && t.unref(); return t; }
  function drop(k){ const b = bases.get(k); if (b){ try { b.session.destroy(); } catch (e){} bases.delete(k); } }
  return {
    async open(o, monitor){ const b = await base(o, monitor); return b.clone ? await b.clone() : b; },
    close(s){ for (const b of bases.values()) if (b.session === s) return; try { s.destroy(); } catch (e){} },
    clear(){ for (const k of [...bases.keys()]) drop(k); },
    get size(){ return bases.size; },
  };
}
