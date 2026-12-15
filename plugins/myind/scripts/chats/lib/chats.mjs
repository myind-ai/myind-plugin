// Reading chat files from the clone, and turning them into text an agent can read. Every piece of chat text that leaves
// this module goes through the extension's own secret rules (vendor/secrets.js), so a key in a chat is never printed.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { normalizeChat, providerLabel } from '../vendor/db.js'
import { findSecrets, redactText } from '../vendor/secrets.js'
import { localRoot } from './config.mjs'

/** Rows of sessions imported from this computer (import-local) carry this prefix on their path. */
export const LOCAL_PREFIX = 'local:'

export const CHATS_DIR = join('aico', 'chats')
export const INSIGHTS_DIR = join('aico', 'insights')

export const sha1 = (s) => createHash('sha1').update(String(s)).digest('hex')
/** The short id shown everywhere: the first 8 characters of sha1(id), which is also the chat's file name. */
export const shortOf = (id) => sha1(id).slice(0, 8)
export const mask = (s) => redactText(String(s ?? '')).text
export const hasSecret = (s) => findSecrets(String(s ?? '')).length > 0
export const label = providerLabel

/** Every chat file under aico/chats, as paths relative to the clone. */
export function chatFiles(dir) {
	const root = join(dir, CHATS_DIR)
	const out = []
	const walk = (d) => {
		let names
		try {
			names = readdirSync(d, { withFileTypes: true })
		} catch {
			return
		}
		for (const n of names) {
			if (n.isDirectory()) walk(join(d, n.name))
			else if (n.isFile() && n.name.endsWith('.json')) out.push(relative(dir, join(d, n.name)))
		}
	}
	walk(root)
	return out.sort()
}

/** One chat file: the normalised chat, or null when the file isn't a chat. */
export function readChatFile(dir, rel) {
	try {
		const local = rel.startsWith(LOCAL_PREFIX)
		const j = JSON.parse(readFileSync(local ? join(localRoot(), rel.slice(LOCAL_PREFIX.length)) : join(dir, rel), 'utf8'))
		const c = j?.chat
		if (!c || typeof c.id !== 'string') return null
		const chat = normalizeChat({ ...c, messages: Array.isArray(c.messages) ? c.messages : [] })
		return { ...chat, path: rel }
	} catch {
		return null
	}
}

const GENERIC = /^(?:untitled|new chat|new conversation|chat|conversation)$/i
const clean = (t) =>
	String(t ?? '')
		.replace(/<image\b[^>]*>(?:<\/image>)?/gi, ' ')
		.replace(/\[image\]/gi, ' ')
		.split('\n')
		.map((l) => l.replace(/\s+/g, ' ').trim())
		.find((l) => /\p{L}.*\p{L}.*\p{L}/u.test(l)) ?? ''

/**
 * A title worth showing. Some sites give every chat the page's title ("Meta AI - Your AI Assistant for …" on all of
 * them), and agent sessions start with an image tag: then the first line of what was asked is used instead.
 */
export function displayTitle(c) {
	const t = clean(c.title).replace(/^\(\d+\)\s*/, '')
	const lbl = providerLabel(c.provider)
	const generic = !t || GENERIC.test(t) || t === lbl || t.startsWith(`${lbl} - `) || t.startsWith(`${lbl} | `)
	if (!generic) return t.slice(0, 160)
	const first = clean(c.firstPrompt) || clean((c.messages ?? []).find((m) => m.role === 'user')?.text)
	return (first || t || 'Untitled').slice(0, 120)
}

const num = (v) => (typeof v === 'number' ? v : Date.parse(v) || 0)
export const timeOf = (c) => num(c.updatedAt) || num(c.createdAt)

// ── time ────────────────────────────────────────────────────────────────────

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const pad = (n) => String(n).padStart(2, '0')

/** "15 Dec 10:02" this year, "15 Dec 2025 10:02" before. Local time. */
export function when(ms) {
	if (!ms) return '?'
	const d = new Date(ms)
	const year = d.getFullYear() === new Date().getFullYear() ? '' : ` ${d.getFullYear()}`
	return `${d.getDate()} ${MONTHS[d.getMonth()]}${year} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const startOfDay = (ms = Date.now()) => {
	const d = new Date(ms)
	d.setHours(0, 0, 0, 0)
	return d.getTime()
}

/** --since value → epoch ms. "2d", "12h", "30m", "1w", "today", "yesterday", or a date. Null when not understood. */
export function parseSince(v, now = Date.now()) {
	if (v == null || v === '') return null
	const s = String(v).trim().toLowerCase()
	if (s === 'today') return startOfDay(now)
	if (s === 'yesterday') return startOfDay(now) - 86_400_000
	const m = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|h|d|w)$/)
	if (m) return now - Number(m[1]) * { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2]]
	const t = Date.parse(v)
	return Number.isNaN(t) ? null : t
}

// ── text ────────────────────────────────────────────────────────────────────

/** Words of a query: lower-case letters/digits (any script), 2+ characters, no filler. */
const FILLER = new Set('a an the and or of to in on for with is are was were be by at from as it this that you your we our they not no if but so do does did can could will would should what when where who why how my me i about chat chats ask asked tell show find use using today yesterday'.split(' '))
export function queryWords(text) {
	const found = String(text ?? '').normalize('NFC').toLowerCase().match(/[\p{L}\p{N}\p{Mn}\p{Mc}][\p{L}\p{N}\p{Mn}\p{Mc}_-]*/gu) ?? []
	return [...new Set(found.filter((w) => w.length > 1 && !FILLER.has(w)))].slice(0, 16)
}

/** A one-line, masked, shortened piece of text around the first of `words`. */
export function snippet(text, words, width = 160) {
	const t = mask(String(text ?? '').replace(/\s+/g, ' ').trim())
	const low = t.toLowerCase()
	let at = -1
	for (const w of words) {
		const i = low.indexOf(w)
		if (i >= 0 && (at < 0 || i < at)) at = i
	}
	if (t.length <= width) return t
	const start = Math.max(0, at < 0 ? 0 : at - Math.floor(width / 3))
	return `${start > 0 ? '…' : ''}${t.slice(start, start + width).trim()}${start + width < t.length ? '…' : ''}`
}

/** The lines of the chat's messages holding the most of the words: [{ msg, role, line }], at most `max`, in chat order. */
export function matchingLines(chat, words, max = 3) {
	if (!words.length) return []
	const found = []
	for (const [i, m] of (chat.messages ?? []).entries()) {
		for (const [j, line] of String(m.text ?? '').split('\n').entries()) {
			const low = line.toLowerCase()
			const n = words.filter((w) => low.includes(w)).length
			if (n) found.push({ msg: i, j, n, role: m.role, line })
		}
		if (found.length > 400) break
	}
	return found
		.sort((a, b) => b.n - a.n || a.msg - b.msg || a.j - b.j)
		.slice(0, max)
		.sort((a, b) => a.msg - b.msg || a.j - b.j)
		.map((x) => ({ msg: x.msg, role: x.role, line: snippet(x.line, words) }))
}

const who = (role, chat) => (role === 'user' ? 'You' : role === 'assistant' ? label(chat.provider) : role || 'note')

/** The header lines every view of a chat starts with. */
export function chatHeader(chat) {
	const topics = [...new Set([...(chat.aiTopics ?? []), ...(chat.tags ?? [])])].filter(Boolean)
	return [
		`# ${mask(displayTitle(chat))}`,
		'',
		`- id: \`${chat.id}\` (short \`${shortOf(chat.id)}\`)`,
		`- ${label(chat.provider)}${chat.model ? ` · ${chat.model}` : ''} · started ${when(num(chat.createdAt))} · updated ${when(timeOf(chat))}`,
		chat.url ? `- link: ${chat.url}` : null,
		chat.folder && chat.folder !== 'Inbox' ? `- folder: ${chat.folder}` : null,
		topics.length ? `- topics: ${topics.slice(0, 12).join(', ')}` : null,
		chat.aiSummary ? `- summary: ${mask(chat.aiSummary)}` : null,
		chat.secretCount ? `- ${chat.secretCount} secret(s) in this chat are hidden as «hidden secret»` : null,
	].filter((l) => l !== null)
}

/** A chat as Markdown: header, then messages (the last `tail`, each cut at `cap` characters unless `full`). */
export function chatMarkdown(chat, { tail = 40, full = false, cap = 4000 } = {}) {
	const msgs = chat.messages ?? []
	const from = full || !tail ? 0 : Math.max(0, msgs.length - tail)
	const lines = chatHeader(chat)
	lines.push(`- messages: ${msgs.length}${from ? ` (the last ${msgs.length - from} shown; --full for all)` : ''}`, '')
	for (let i = from; i < msgs.length; i++) {
		const m = msgs[i]
		let text = mask(m.text ?? '')
		if (!full && text.length > cap) text = `${text.slice(0, cap)}\n\n… (${text.length - cap} more characters: --full)`
		lines.push(`## ${who(m.role, chat)}${m.at ? ` · ${when(num(m.at))}` : ''}`, '', text, '')
	}
	return `${lines.join('\n').trim()}\n`
}

export { who as speaker, num as toMs }

export const exists = (dir, rel) => existsSync(join(dir, rel))
