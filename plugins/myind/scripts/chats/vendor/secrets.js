// VENDORED: copied unchanged from ai-chat-organizer/secrets.js at commit 9b95e0f. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// secrets.js — find API keys, tokens and passwords that ended up in saved chats (coding-agent sessions read .env
// files, people paste keys into chats), and hide them. Runs only on this device. Nothing found is ever logged:
// results carry a masked preview (first 4 characters + length), never the value.
// Rules follow common secret-scanner patterns (provider prefixes with fixed shapes); generic rules need a
// keyword next to the value so ordinary words are not flagged.

export const RULES = [
  {id: 'openai', label: 'OpenAI key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g},
  {id: 'anthropic', label: 'Anthropic key', re: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{20,}\b/g},
  {id: 'github', label: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g},
  {id: 'aws', label: 'AWS access key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g},
  {id: 'google', label: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g},
  {id: 'slack', label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g},
  {id: 'stripe', label: 'Stripe secret key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g},
  {id: 'supabase', label: 'Supabase access token', re: /\bsbp_[a-f0-9]{40}\b/g},
  {id: 'nvidia', label: 'NVIDIA key', re: /\bnvapi-[A-Za-z0-9_-]{30,}\b/g},
  {id: 'hf', label: 'Hugging Face token', re: /\bhf_[A-Za-z0-9]{30,}\b/g},
  {id: 'jwt', label: 'JWT / service key', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\b/g},
  {id: 'pem', label: 'Private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----[\s\S]{20,}?-----END (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g},
  {id: 'url-cred', label: 'Password in a URL', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]{6,})@[^\s/]+/gi, group: 1},
  // KEY=value / "password": "value" — needs a secret-sounding name; skips placeholders like xxx, <your-key>, ${VAR}.
  {id: 'assign', label: 'Secret in a setting', re: /\b[A-Z0-9_]*(?:SECRET|TOKEN|API_?KEY|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*[:=]\s*["']?([^\s"'`]{12,})/g, group: 1},
  {id: 'json-pass', label: 'Password', re: /"(?:password|passwd|secret|api_key|apiKey|token|access_token|client_secret)"\s*:\s*"([^"\s]{8,})"/g, group: 1},
];

const PLACEHOLDER = /^(?:x{4,}|\*{4,}|\.{3,}|<[^>]*>|\$\{?[A-Z_]+\}?|your[-_]|example|changeme|placeholder|redacted|dummy|test(?:ing)?$|null$|undefined$|process\.env|os\.environ|getenv)/i;
const MASK = '«hidden secret»';

export function maskPreview(v){ const s = String(v); return s.slice(0, 4) + '… (' + s.length + ' characters)'; }

/** All secrets in one text: [{rule, label, start, end, preview}] (no raw values). */
export function findSecrets(text){
  const t = String(text || ''); if (t.length < 12) return [];
  const out = [];
  for (const r of RULES){
    r.re.lastIndex = 0; let m;
    while ((m = r.re.exec(t))){
      const v = r.group ? m[r.group] : m[0]; if (!v || PLACEHOLDER.test(v) || v === MASK || v.includes('«hidden')) continue;
      if (r.id === 'assign' && !/[0-9]/.test(v) && !/[A-Z].*[a-z]|[a-z].*[A-Z]/.test(v)) continue; // plain words are not keys
      const start = m.index + (r.group ? m[0].indexOf(v) : 0), end = start + v.length;
      if (out.some(o => start < o.end && end > o.start)) continue; // first (most specific) rule wins
      out.push({rule: r.id, label: r.label, start, end, preview: maskPreview(v)});
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export function redactText(text){
  const t = String(text || ''); const hits = findSecrets(t); if (!hits.length) return {text: t, count: 0};
  let out = '', at = 0; for (const h of hits){ out += t.slice(at, h.start) + MASK; at = h.end; }
  return {text: out + t.slice(at), count: hits.length};
}

/** Secrets in a chat: messages and the text of its files. [{msg, file?, rule, label, preview}] */
export function scanChat(c){
  const found = [];
  (c.messages || []).forEach((m, i) => {
    for (const h of findSecrets(m.text)) found.push({msg: i, rule: h.rule, label: h.label, preview: h.preview});
    (m.files || []).forEach((f, j) => { if (typeof f.text === 'string') for (const h of findSecrets(f.text)) found.push({msg: i, file: f.name, fileIndex: j, rule: h.rule, label: h.label, preview: h.preview}); });
  });
  for (const h of findSecrets(c.note)) found.push({msg: -1, rule: h.rule, label: h.label, preview: h.preview, where: 'note'});
  return found;
}

/** A copy of the chat with every secret replaced by «hidden secret». */
export function redactChat(c){
  let count = 0;
  const messages = (c.messages || []).map(m => { const r = redactText(m.text); count += r.count;
    const files = m.files ? m.files.map(f => { if (typeof f.text !== 'string') return f; const x = redactText(f.text); count += x.count; return x.count ? {...f, text: x.text} : f; }) : undefined;
    return {...m, text: r.text, ...(files ? {files} : {})}; });
  const note = redactText(c.note); count += note.count;
  return {chat: {...c, messages, note: note.text, firstPrompt: redactText(c.firstPrompt).text, preview: redactText(c.preview).text, secretsRedactedAt: count ? Date.now() : c.secretsRedactedAt}, count};
}

/** Cached count stored on the chat (c.secretCount) so lists and filters don't rescan every render. */
export function secretCount(c){ if (c._secretHash === c.contentHash && typeof c.secretCount === 'number') return c.secretCount; return scanChat(c).length; }
