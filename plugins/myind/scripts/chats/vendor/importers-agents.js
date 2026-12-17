// VENDORED: copied unchanged from ai-chat-organizer/importers-agents.js at commit 0fa3fea. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// importers-agents.js — more local coding-agent histories, read from files the user picks:
//  - Cursor agent      ~/.cursor/projects/<flattened path>/agent-transcripts/<id>/<id>.jsonl
//  - Gemini CLI        ~/.gemini/tmp/<project hash>/chats/session-*.json
//  - VS Code Copilot   ~/Library/Application Support/Code/User/workspaceStorage/<hash>/chatSessions/<id>.json(l)
// Formats were read from real files on the owner's Mac (structure only). Pure functions, so Node tests can run them.
// Checked first: importers.js (Claude Code / Codex). Its record shape and title/preview rules are reused here.

const title160 = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 160);
const base = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
function finish(provider, id, cwd, model, messages, firstAt, lastAt, fallbackTitle){
  if (!messages.length) return null;
  const firstUser = messages.find(m => m.role === 'user');
  const project = cwd ? base(cwd) : '';
  return { id: provider + ':' + id, provider, conversationId: id, via: 'import', url: '', cwd: cwd || '', project, model: model || '',
    title: title160(firstUser ? firstUser.text : fallbackTitle), firstPrompt: firstUser ? firstUser.text.slice(0, 2000) : '',
    preview: messages.map(m => m.text).join(' ').replace(/\s+/g, ' ').slice(0, 280), messages, createdAt: firstAt || 0,
    updatedAt: lastAt || firstAt || 0, source: provider, tags: project ? [project] : [] };
}

// ---------- Cursor ----------
// One line per turn: {role:'user'|'assistant', message:{content:[{type:'text',text}|{type:'tool_use',name,input}]}}.
// User text is wrapped in <user_query>; lines with only context blocks (<attached_files>, <git_status>…) are skipped.
// No timestamps in the file: the file's own modified time is used (passed in as opts.mtime).
export function cursorProjectPath(flat, seenPaths = []){
  if (!flat) return '';
  const norm = s => s.replace(/^\//, '').replace(/[\\/._ ]/g, '-');
  for (const p of seenPaths){ if (!p || p[0] !== '/') continue; const segs = p.split('/'); for (let i = segs.length; i > 1; i--){ const cand = segs.slice(0, i).join('/'); if (norm(cand) === flat) return cand; } }
  return ''; // not provable: Cursor turns "/", "." and spaces into "-", so "my-app" and "my/app" look the same
}
/** Readable project name from Cursor's flattened folder when the real path is unknown. */
export function cursorProjectName(flat){ return String(flat || '').replace(/^Users-[^-]+-(Documents-(GitHub-)?|Desktop-|Downloads-|Projects-|code-|dev-)?/, '') || flat; }
const ABS_PATH = /\/(?:Users|home|Volumes|private|opt|srv|workspace)\/[^\s'"`<>()|,;]+/g;
export function parseCursor(text, opts = {}){
  const rel = String(opts.relPath || '');
  const m = /(?:^|\/)projects\/([^/]+)\/agent-transcripts\/(?:[^/]+\/)?([0-9a-f-]{8,})\.jsonl$/i.exec(rel) || /([0-9a-f-]{8,})\.jsonl$/i.exec(rel || opts.fileName || '');
  const flat = m && m.length > 2 ? m[1] : '', id = m ? m[m.length - 1] : String(opts.fileName || 'cursor').replace(/\.jsonl$/, '');
  const messages = []; const seen = []; const at = opts.mtime || 0;
  for (const line of String(text).split('\n')){
    let r; try { r = JSON.parse(line); } catch (e){ continue; }
    if (!r || (r.role !== 'user' && r.role !== 'assistant')) continue;
    const blocks = (r.message && r.message.content) || [];
    const files = [];
    for (const b of blocks){ if (b && b.type === 'text' && seen.length < 400) seen.push(...String(b.text || '').match(ABS_PATH) || []);
      if (b && b.type === 'tool_use' && b.input && typeof b.input === 'object'){ const i = b.input; for (const k of ['path', 'working_directory', 'target_directory']) if (typeof i[k] === 'string') seen.push(i[k]);
      if (b.name === 'Write' && i.path) files.push({name: base(i.path), path: i.path, kind: 'touched', op: 'wrote', text: typeof i.contents === 'string' ? i.contents : undefined});
      else if ((b.name === 'StrReplace' || b.name === 'Delete') && i.path) files.push({name: base(i.path), path: i.path, kind: 'touched', op: b.name === 'Delete' ? 'deleted' : 'edited'}); } }
    let t = blocks.filter(b => b && b.type === 'text').map(b => b.text || '').join('\n\n');
    if (r.role === 'user'){
      const q = [...t.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map(x => x[1].trim()).filter(Boolean);
      t = q.length ? q.join('\n\n') : /<user_query>/.test(t) ? t.split('<user_query>').pop().replace(/<\/?user_query>/g, '').trim() : (/^\s*</.test(t) ? '' : t.trim());
      if (t) messages.push({role: 'user', text: t, at});
    } else {
      t = t.trim(); const prev = messages[messages.length - 1];
      if (prev && prev.role === 'assistant'){ if (t) prev.text += (prev.text ? '\n\n' : '') + t; if (files.length) (prev.files = prev.files || []).push(...files); }
      else if (t || files.length) messages.push({role: 'assistant', text: t || '_' + files.map(f => f.op + ' ' + f.name).join(', ') + '_', at, ...(files.length ? {files} : {})});
    }
  }
  const c = finish('cursor', id, flat ? cursorProjectPath(flat, seen) : '', '', messages.filter(x => x.text.trim()), at, at, 'Cursor session');
  if (c && !c.cwd && flat){ c.project = cursorProjectName(flat); c.tags = [c.project]; }
  return c;
}

// ---------- Gemini CLI ----------
// {sessionId, projectHash, startTime, lastUpdated, messages:[{type:'user'|'gemini'|'info'|'error', content, timestamp, model, toolCalls}]}
export function parseGeminiCli(json, opts = {}){
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  if (!d || !Array.isArray(d.messages)) return null;
  const messages = []; let model = '';
  for (const m of d.messages){
    const at = m.timestamp ? Date.parse(m.timestamp) : 0; const text = String(m.content || '').trim();
    const files = (m.toolCalls || []).map(t => { const a = t.args || {}; if (!a.file_path) return null;
      if (t.name === 'write_file') return {name: base(a.file_path), path: a.file_path, kind: 'touched', op: 'wrote', text: typeof a.content === 'string' ? a.content : undefined};
      if (t.name === 'replace') return {name: base(a.file_path), path: a.file_path, kind: 'touched', op: 'edited'}; return null; }).filter(Boolean);
    if (m.type === 'user'){ if (text) messages.push({role: 'user', text, at}); }
    else if (m.type === 'gemini'){ if (m.model) model = m.model; const prev = messages[messages.length - 1];
      if (prev && prev.role === 'assistant' && !text){ if (files.length) (prev.files = prev.files || []).push(...files); continue; }
      if (text || files.length) messages.push({role: 'assistant', text: text || '_' + files.map(f => f.op + ' ' + f.name).join(', ') + '_', at, model: m.model || '', ...(files.length ? {files} : {})}); }
  }
  const first = d.startTime ? Date.parse(d.startTime) : (messages[0] && messages[0].at) || 0;
  const last = d.lastUpdated ? Date.parse(d.lastUpdated) : (messages[messages.length - 1] && messages[messages.length - 1].at) || first;
  const c = finish('gemini-cli', d.sessionId || String(opts.fileName || '').replace(/\.json$/, ''), opts.cwd || '', model, messages, first, last, 'Gemini CLI session');
  if (c && !c.project && d.projectHash){ c.project = 'project ' + String(d.projectHash).slice(0, 8); c.tags = [c.project]; }
  return c;
}

// ---------- VS Code Copilot Chat ----------
// .json: {sessionId, creationDate, lastMessageDate, customTitle, requests:[{message:{text}, response:[items], timestamp, result}]}
// .jsonl: first line {kind:0, v:<session>}, then {kind:1, k:[path], v} (set) and {kind:2, k:[path], v:[items]} (append).
export function copilotFromJsonl(text){
  let state = null;
  for (const line of String(text).split('\n')){
    let r; try { r = JSON.parse(line); } catch (e){ continue; }
    if (r.kind === 0){ state = r.v; continue; } if (!state || !Array.isArray(r.k)) continue;
    let o = state; for (const k of r.k.slice(0, -1)){ if (o[k] == null) o[k] = {}; o = o[k]; } const last = r.k[r.k.length - 1];
    if (r.kind === 1) o[last] = r.v; else if (r.kind === 2){ if (!Array.isArray(o[last])) o[last] = []; o[last].push(...(Array.isArray(r.v) ? r.v : [r.v])); }
  }
  return state;
}
function copilotText(items){
  const out = []; const files = [];
  for (const i of items || []){
    if (!i) continue;
    if (i.kind == null && typeof i.value === 'string') out.push(i.value);
    else if (i.kind === 'markdownContent' && i.content && typeof i.content.value === 'string') out.push(i.content.value);
    else if (i.kind === 'inlineReference'){ const r = i.inlineReference || {}; const nm = r.name || base(r.fsPath || r.path || (r.location && r.location.uri && r.location.uri.path)); if (nm) out.push('`' + nm + '`'); }
    else if (i.kind === 'textEditGroup' && i.uri){ const p = i.uri.fsPath || i.uri.path || ''; if (p && !files.some(f => f.path === p)) files.push({name: base(p), path: p, kind: 'touched', op: 'edited'}); }
  }
  return {text: out.join('').replace(/\n{3,}/g, '\n\n').trim(), files};
}
export function parseCopilotChat(input, opts = {}){
  const d = typeof input === 'string' ? (input.trimStart().startsWith('{"kind"') ? copilotFromJsonl(input) : JSON.parse(input)) : input;
  if (!d || !Array.isArray(d.requests)) return null;
  const messages = [];
  for (const r of d.requests){
    const at = typeof r.timestamp === 'number' ? r.timestamp : 0; const q = String((r.message && r.message.text) || '').trim();
    if (q) messages.push({role: 'user', text: q, at});
    const {text, files} = copilotText(r.response);
    if (text || files.length) messages.push({role: 'assistant', text: text || '_' + files.map(f => 'edited ' + f.name).join(', ') + '_', at, model: (r.agent && (r.agent.fullName || r.agent.name)) || '', ...(files.length ? {files} : {})});
  }
  const id = d.sessionId || String(opts.fileName || '').replace(/\.jsonl?$/, '');
  const c = finish('copilot-vscode', id, opts.cwd || '', '', messages, d.creationDate || (messages[0] && messages[0].at), d.lastMessageDate || (messages[messages.length - 1] && messages[messages.length - 1].at), 'Copilot chat');
  if (c && d.customTitle) c.title = title160(d.customTitle);
  return c;
}
/** workspace.json → folder path ("file:///Users/x/proj" → "/Users/x/proj"). */
export function workspaceFolder(text){ try { const j = JSON.parse(text); const u = j.folder || j.workspace || ''; return u.startsWith('file://') ? decodeURIComponent(u.slice(7)) : ''; } catch (e){ return ''; } }

/** Which of these formats is this file? Returns a parser result array, or null when it is none of them. */
export function parseAgentFile(text, opts = {}){
  const t = String(text).trimStart(); const head = t.slice(0, 3000);
  if (/^\{"role":"(user|assistant)","message":\{/.test(t)){ const c = parseCursor(text, opts); return c ? [c] : []; }
  if (t.startsWith('{"kind":0')){ const c = parseCopilotChat(text, opts); return c ? [c] : []; }
  if (t.startsWith('{')){
    if (/"projectHash"/.test(head) && /"messages"/.test(t)){ try { const c = parseGeminiCli(JSON.parse(t), opts); return c ? [c] : []; } catch (e){ return []; } }
    if (/"requests"\s*:/.test(t) && /"(responderUsername|requesterUsername)"/.test(head)){ try { const c = parseCopilotChat(JSON.parse(t), opts); return c ? [c] : []; } catch (e){ return []; } }
  }
  return null;
}
