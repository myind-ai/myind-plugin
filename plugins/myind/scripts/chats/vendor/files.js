// VENDORED: copied unchanged from ai-chat-organizer/files.js at commit 0fa3fea. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// files.js — files that belong to a chat, kept as data instead of being flattened into the text.
// A message may carry `files: [{name, kind, mime?, size?, text?, url?, id?, lang?}]`:
//   kind: 'upload'    a file you attached (an .md, PDF, CSV, image…)
//         'generated' a file the AI produced (code-interpreter output, a document)
//         'image'     an image (uploaded or generated)
//         'artifact'  Claude artifact / ChatGPT canvas — a document the AI wrote and revised (text kept, last version)
//         'touched'   a file a CLI agent (Claude Code / Codex) read, wrote or patched
// `text` is stored when the site gives it (Claude extracted_content, artifacts, canvas, CLI writes); binaries keep name,
// type, size and the site's link (links can expire — the chat's own page is always linked too).
// Pure functions: no chrome.* / DOM, so they run under node --test.

const EXT_MIME = { md:'text/markdown', markdown:'text/markdown', txt:'text/plain', csv:'text/csv', json:'application/json', html:'text/html',
  js:'text/javascript', ts:'text/typescript', jsx:'text/javascript', tsx:'text/typescript', py:'text/x-python', dart:'text/x-dart', css:'text/css', sql:'text/x-sql',
  sh:'text/x-sh', yaml:'text/yaml', yml:'text/yaml', xml:'application/xml', svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif',
  webp:'image/webp', pdf:'application/pdf', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
const MIME_EXT = Object.fromEntries(Object.entries(EXT_MIME).reverse().map(([e, m]) => [m, e]));
Object.assign(MIME_EXT, {'text/markdown':'md', 'text/plain':'txt', 'image/jpeg':'jpg', 'text/javascript':'js', 'text/yaml':'yaml', 'application/vnd.ant.react':'jsx', 'application/vnd.ant.code':'txt', 'application/vnd.ant.mermaid':'mmd'});
const LANG_EXT = {python:'py', javascript:'js', typescript:'ts', jsx:'jsx', tsx:'tsx', html:'html', css:'css', markdown:'md', json:'json', bash:'sh', shell:'sh', sql:'sql', dart:'dart', yaml:'yaml', svg:'svg', mermaid:'mmd'};

export const extOf = name => { const m = String(name || '').toLowerCase().match(/\.([a-z0-9]{1,8})$/); return m ? m[1] : ''; };
export function mimeOf(f){ return f.mime || EXT_MIME[extOf(f.name)] || ''; }
export function isTextFile(f){ const m = mimeOf(f); return typeof f.text === 'string' || /^text\/|json|xml|javascript|typescript|svg|yaml|x-sh|vnd\.ant\./.test(m); }
export function isImage(f){ return f.kind === 'image' || /^image\//.test(mimeOf(f)); }
export function isMarkdown(f){ return /markdown/.test(mimeOf(f)) || /^(md|markdown)$/.test(extOf(f.name)); }

/** Give a file a name with a sensible extension (artifacts and canvases often come without one). */
export function fileName(f){
  let n = String(f.name || f.title || '').replace(/[\u0000-\u001f\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || (f.kind === 'image' ? 'image' : 'file');
  if (!extOf(n)){ const e = LANG_EXT[String(f.lang || '').toLowerCase()] || MIME_EXT[f.mime] || (isImage(f) ? 'png' : typeof f.text === 'string' ? 'md' : ''); if (e) n += '.' + e; }
  return n;
}

/** Clean a raw file entry from an adapter/importer; drops entries with nothing to show. */
export function normFile(raw){
  if (!raw) return null;
  const f = { name: String(raw.name || raw.title || '').trim(), kind: raw.kind || 'upload' };
  for (const k of ['mime', 'url', 'id', 'lang', 'path', 'op']) if (raw[k]) f[k] = String(raw[k]);
  if (raw.size != null && isFinite(+raw.size)) f.size = +raw.size;
  if (typeof raw.text === 'string' && raw.text.length) f.text = raw.text.length > 2e6 ? raw.text.slice(0, 2e6) : raw.text;
  if (!f.name && !f.text && !f.url) return null;
  f.name = fileName(f);
  return f;
}

/** Every file in a chat, in message order, with the message it came from. Same file twice (same kind+name+text) → once. */
export function chatFiles(chat){
  const out = []; const seen = new Set();
  (chat.messages || []).forEach((m, i) => { for (const f of m.files || []){
    const key = f.kind + '|' + (f.id || f.name) + '|' + (f.text ? f.text.length + ':' + f.text.slice(0, 64) : f.url || '');
    if (seen.has(key)) continue; seen.add(key); out.push({...f, msg: i, role: m.role}); } });
  return out;
}

/** Files across many chats, newest chat first: [{file, chat}] — used by the Files view and the export. */
export function allFiles(chats, {kinds, query, sources} = {}){
  const q = String(query || '').toLowerCase().trim(); const ks = kinds && kinds.length ? new Set(kinds) : null; const ss = sources && sources.length ? new Set(sources) : null;
  const out = [];
  for (const c of [...chats].sort((a, b) => (b.updatedAt || b.savedAt || 0) - (a.updatedAt || a.savedAt || 0))){
    if (ss && !ss.has(c.provider || 'meta')) continue;
    for (const f of chatFiles(c)){
      if (ks && !ks.has(f.kind)) continue;
      if (q && !(f.name.toLowerCase().includes(q) || (f.text && f.text.toLowerCase().includes(q)) || String(c.title || '').toLowerCase().includes(q))) continue;
      out.push({file: f, chat: c});
    }
  }
  return out;
}

/** Coarse type for the Files filter. */
export function typeGroup(f){
  const e = extOf(f.name), m = mimeOf(f);
  if (isMarkdown(f)) return 'markdown';
  if (isImage(f)) return 'image';
  if (/^(js|jsx|ts|tsx|py|dart|css|html|sql|sh|java|kt|swift|go|rs|rb|php|c|cc|cpp|h|cs|mmd|ipynb)$/.test(e) || /vnd\.ant\.(react|code|mermaid)|javascript|typescript|x-python|x-sh|text\/html/.test(m)) return 'code';
  if (/^(csv|tsv|json|xlsx|xls|xml|yaml|yml|parquet)$/.test(e) || /csv|json|spreadsheet|xml|yaml/.test(m)) return 'data';
  if (/^(pdf|docx?|pptx?|txt|rtf|odt|epub)$/.test(e) || /pdf|word|presentation|text\/plain/.test(m)) return 'document';
  return 'other';
}
export const TYPE_LABEL = { markdown:'Markdown', code:'Code', image:'Images', document:'Documents', data:'Data', other:'Other' };

export const KIND_LABEL = { upload:'You attached', generated:'AI made', image:'Image', artifact:'Document (artifact / canvas)', touched:'File the agent worked on' };
export function humanSize(n){ if (!(n >= 0)) return ''; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (n >= 1024 && i < 3){ n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i]; }

/** One-line reference used inside the message text, so search, Markdown and older views still mention the file. */
export function fileMention(f){ return '📎 ' + f.name + (f.size ? ' (' + humanSize(f.size) + ')' : ''); }
/** Image address safe to show as a thumbnail (http(s) or a data: image), else '' for a placeholder. */
export function thumbSrc(f){ const u = String((f && f.url) || ''); return isImage(f || {}) && /^(https?:\/\/|data:image\/)/i.test(u) ? u : ''; }
