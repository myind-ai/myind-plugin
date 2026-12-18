// VENDORED: copied unchanged from ai-chat-organizer/sessions.js at commit 9b95e0f. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// sessions.js — coding-agent sessions (Claude Code, Codex CLI, Cursor, Gemini CLI, VS Code Copilot):
// which project folder they ran in, and the command that reopens them in the terminal.
// Pure functions; the reader shows "Copy resume command" and the Chats sidebar groups sessions by project.

export const AGENT_PROVIDERS = ['claude-code', 'codex-cli', 'cursor', 'gemini-cli', 'copilot-vscode'];
export const isAgentChat = c => AGENT_PROVIDERS.includes(c && c.provider);

/** Full working folder when known, else ''. Old imports kept only the last folder name (project). */
export function sessionFolder(c){ return (c && c.cwd) || ''; }
/** Name used to group sessions: the folder's last part (same as c.project). */
export function projectName(c){ return (c && (c.project || (c.cwd ? c.cwd.split(/[\\/]/).filter(Boolean).pop() : ''))) || ''; }

const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'"; // POSIX shell single-quote

/**
 * The command that continues this session where it stopped, or null when the tool has none.
 * Returns {cmd, note}. `note` says where to run it when the folder is unknown or the command is not exact.
 */
export function resumeCommand(c){
  if (!c || !c.conversationId) return null;
  const id = c.conversationId, dir = sessionFolder(c), cd = dir ? 'cd ' + q(dir) + ' && ' : '';
  const where = dir ? '' : 'Run it inside the project folder' + (c.project ? ' “' + c.project + '”' : '') + ' — this session was imported before folders were kept; import it again to add the cd.';
  switch (c.provider){
    case 'claude-code': return {cmd: cd + 'claude --resume ' + id, note: where};
    case 'codex-cli': return {cmd: cd + 'codex resume ' + id, note: where};
    case 'cursor': return {cmd: cd + 'cursor-agent --resume ' + id, note: (where ? where + ' ' : '') + 'Needs the Cursor CLI (cursor-agent).'};
    case 'gemini-cli': return {cmd: 'gemini --resume ' + id, note: 'Run it inside the project folder' + (c.project ? ' (' + c.project + ')' : '') + '; Gemini CLI keeps only a hash of the folder. Needs a Gemini CLI version with --resume.'};
    case 'copilot-vscode': return dir ? {cmd: 'code ' + q(dir), note: 'Opens the project in VS Code; the chat is in the Chat view’s history.'} : null;
    default: return null;
  }
}

/** Sessions grouped by project, biggest first: [{project, count, last}] */
export function projectGroups(chats){
  const m = new Map();
  for (const c of chats){ if (!isAgentChat(c)) continue; const p = projectName(c) || '(no folder)'; const g = m.get(p) || {project: p, count: 0, last: 0}; g.count++; g.last = Math.max(g.last, c.updatedAt || 0); m.set(p, g); }
  return [...m.values()].sort((a, b) => b.count - a.count || b.last - a.last);
}

// ── Automated sessions ──────────────────────────────────────────────────────
// Not every agent session was typed by a person. Background tools run Claude Code / Codex for themselves (claude-mem's
// observer: 506 "Condense the tool payload…" runs on the owner's machine, in ~/.claude-mem/observer-sessions) and
// scripts fire the same one-shot prompt dozens of times (image batches). On the owner's library these were ~810 of 991
// agent sessions, and they won search, Ask and the graph over real chats. They stay saved; they are only left out of
// the list, Ask, the graph and the CLI's search unless asked for.
const TOOL_DIRS = /[\\/]\.claude-mem[\\/]|[\\/]observer-sessions(?:[\\/]|$)/;
const firstAsk = c => { const m = (c.messages || []).find(x => x && (x.role === 'user' || x.role === 'You')); return String((m && m.text) || c.firstPrompt || ''); };
/** What a scripted prompt starts with: tags and paths removed, lower case, single spaces, first 40 characters. */
export function automationKey(c){
  return firstAsk(c).replace(/<[^>]{0,400}>/g, ' ').replace(/(?:^|\s)(?:\/|~\/)[^\s]+/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 40);
}
const userTurns = c => (c.messages || []).filter(x => x && (x.role === 'user' || x.role === 'You')).length || (c.firstPrompt ? 1 : 0);
/**
 * Ids of agent sessions no person typed: run from a tool's own folder, or one of `repeat`+ sessions that open with the
 * same prompt and have at most `maxTurns` user turns (a person who talks back is never counted). Web chats never are.
 */
export function automatedIds(chats, { repeat = 5, maxTurns = 2 } = {}){
  const out = new Set(); const groups = new Map();
  for (const c of chats || []){
    if (!isAgentChat(c)) continue;
    if (TOOL_DIRS.test(sessionFolder(c))) { out.add(c.id); continue; }
    if (userTurns(c) > maxTurns) continue;
    const k = automationKey(c); if (k.length < 20) continue;
    if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c.id);
  }
  for (const ids of groups.values()) if (ids.length >= repeat) for (const id of ids) out.add(id);
  return out;
}

/**
 * Import-time split (request 64, P2): which of the `incoming` chats are automated, counted together with the library
 * that is already saved (a scripted prompt's 5th copy may arrive in a later import). Returns {keep, skipped}.
 */
export function splitAutomated(incoming, existing = []){
  const auto = automatedIds([...existing.filter(c => !incoming.some(i => i.id === c.id)), ...incoming]);
  const keep = [], skipped = [];
  for (const c of incoming) (auto.has(c.id) ? skipped : keep).push(c);
  return { keep, skipped };
}
