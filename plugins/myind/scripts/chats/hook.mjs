#!/usr/bin/env node
// Claude Code hooks for the owner's AI chats. Both read only the local index: no network, no rebuild, and any problem
// at all means saying nothing, so a prompt or a session is never slowed down or failed. They print ids and titles,
// never message text.
//   session  SessionStart: one line (counts, new today, drafts waiting). Starts a quiet background sync (and an
//            import of this computer's CLI sessions) when the last one is older than 10 minutes.
//   prompt   UserPromptSubmit: only when the prompt mentions chats, a provider and a day, or a chat id, one line per
//            matching chat.
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { label, mask, parseSince, queryWords, startOfDay, when } from './lib/chats.mjs'
import { PULL_EVERY_MS } from './lib/config.mjs'
import { readInsights } from './lib/insights.mjs'
import { localStatus } from './lib/local.mjs'
import { openFast } from './lib/store.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'myind-chats.mjs')
const MAX_LINES = 5

const PROVIDER_WORDS = [
	[/\bmeta(?:\.ai|\s*ai)\b|\bmetaai\b/i, 'meta'],
	[/\bchat\s?gpt\b|\bopenai chat\b/i, 'chatgpt'],
	[/\bgrok\b/i, 'grok'],
	[/\bclaude(?:\.ai|\s+(?:web|chat|app))\b/i, 'claude'],
	[/\bcodex(?:\s+(?:cli|session|sessions|chat|chats))\b/i, 'codex-cli'],
	[/\bgemini\b/i, 'gemini'],
	[/\bperplexity\b/i, 'perplexity'],
	[/\bdeepseek\b/i, 'deepseek'],
]
const DAY_WORDS = [
	[/\btoday\b|\btonight\b|\bthis (?:morning|afternoon|evening)\b/i, 'today'],
	[/\byesterday\b|\blast night\b/i, 'yesterday'],
	[/\bthis week\b|\blast few days\b|\brecent(?:ly)?\b/i, '7d'],
	[/\blast week\b/i, '14d'],
]
// "my chats", "today's chat", "what did I ask" — not "the chat": in a repo about chats, "fix the chat header" is code.
const CHAT_WORDS = /\b(?:my|our|today'?s|yesterday'?s)\s+(?:[\w.-]+\s+){0,2}(?:chats?|conversations?|chat history)\b|\bwhat did i ask\b|\bi asked\b|\bsearch my chats\b|\banaly[sz]e (?:my|the|these) (?:chats|sessions)\b|\blessons? from my chats\b/i

const line = (r) => `- ${r.short} · ${label(r.provider)} · ${when(r.updatedAt)} · ${mask(r.title).slice(0, 100)}`

// A quiet background `sync --local`: pulls when the last pull is older than 10 minutes, and reads this computer's
// Claude Code / Codex / Gemini CLI sessions of the last 2 days into the local cache (never pushed). Off with
// `myind-chats import-local --auto off` or MYIND_CHATS_NO_LOCAL=1.
function backgroundSync(store) {
	if (process.env.MYIND_CHATS_NO_AUTOSYNC) return
	const local = localStatus()
	const localDue = local.auto && Date.now() - local.lastRun >= PULL_EVERY_MS
	if (Date.now() - (store.lastPull || 0) < PULL_EVERY_MS && !store.stale && !localDue) return
	try {
		spawn(process.execPath, [CLI, 'sync', '--quiet', ...(local.auto ? ['--local'] : [])], { detached: true, stdio: 'ignore' }).unref()
	} catch {
		/* next session */
	}
}

export function sessionLine(store) {
	const rows = store.index.rows()
	const since = startOfDay()
	const fresh = rows.filter((r) => r.updatedAt >= since)
	const by = {}
	for (const r of fresh) by[r.provider] = (by[r.provider] || 0) + 1
	const drafts = readInsights(store.dir).filter((x) => x.status === 'draft').length
	const todayPart = fresh.length ? ` (${fresh.length} new today: ${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${label(p)} ${n}`).join(', ')})` : ''
	return `AI chats: ${rows.length.toLocaleString('en')}${todayPart}${drafts ? ` · ${drafts} insight${drafts === 1 ? '' : 's'} waiting for review` : ''} · read them with: node "${CLI}" (skill myind:chats)`
}

/** The lines to add for a prompt, or [] when it is not about chats. */
export function promptLines(store, prompt) {
	const text = String(prompt ?? '').slice(0, 2000)
	if (!text.trim() || text.trim().startsWith('/')) return []
	const rows = store.index.rows()
	const found = new Map()
	for (const m of text.matchAll(/(?:\bchat:|\[chat:)?\b([0-9a-f]{8})\b/gi)) {
		const hits = store.index.byShort(m[1].toLowerCase())
		if (hits.length === 1) found.set(hits[0].id, hits[0])
	}
	const provider = PROVIDER_WORDS.find(([re]) => re.test(text))?.[1] ?? null
	const day = DAY_WORDS.find(([re]) => re.test(text))?.[1] ?? null
	const aboutChats = CHAT_WORDS.test(text)
	let note = ''
	// a provider and a day count only when the person speaks of their own use ("what did I ask Grok today"), not
	// "update the Grok adapter today"
	const mine = aboutChats || /\b(?:i|i'?ve|me|my)\b/i.test(text)
	if ((provider && day && mine) || (provider && aboutChats) || (aboutChats && day)) {
		const from = parseSince(day ?? '7d')
		const list = rows.filter((r) => (!provider || r.provider === provider) && r.updatedAt >= from)
		for (const r of list.slice(0, MAX_LINES)) found.set(r.id, r)
		if (!list.length) note = `No ${provider ? `${label(provider)} ` : ''}chats since ${when(from)} in the local copy${store.lastPull ? ` (last pulled ${when(store.lastPull)})` : ''}.`
		else if (list.length > MAX_LINES) note = `${list.length - MAX_LINES} more: myind-chats today${provider ? ` --provider ${provider}` : ''} --since ${day ?? '7d'}`
	} else if (aboutChats) {
		const words = queryWords(text.replace(CHAT_WORDS, ' ')).filter((w) => !/^(meta|chatgpt|gpt|grok|claude|codex|gemini|ai|search|find|look|show|tell|check|recall|remember|use|open|read|ask|asked|said|talked|discuss|discussed|chat|chats|conversation|about)$/.test(w)) // request words are not what the chat is about
		if (words.length) {
			const hits = store.index.search(words)
			// strong enough: the chat holds words worth at least 60% of the query's total rarity, so the rare words must
			// match (common ones like "github" + "release" alone never qualify)
			const need = 0.6 * [...hits.idf.values()].reduce((a, b) => a + b, 0)
			for (const h of hits.slice(0, 20)) {
				const r = store.index.row(h.id)
				if (r && !r.auto && (!provider || r.provider === provider) && h.matched >= Math.min(2, words.length) && h.score >= need) found.set(r.id, r)
				if (found.size >= 3) break
			}
		}
	}
	if (!found.size && !note) return []
	return [`AI chats that may be meant (ids and titles only; read one with: node "${CLI}" show <id>):`, ...[...found.values()].slice(0, MAX_LINES + 3).map(line), ...(note ? [note] : [])]
}

function main(mode) {
	const store = openFast()
	if (!store) return
	try {
		if (mode === 'session') {
			console.log(sessionLine(store))
			backgroundSync(store)
		} else if (mode === 'prompt') {
			let prompt = ''
			try {
				prompt = JSON.parse(readFileSync(0, 'utf8'))?.prompt ?? ''
			} catch {
				return
			}
			const lines = promptLines(store, prompt)
			if (lines.length) console.log(lines.join('\n'))
		}
	} finally {
		store.index.close()
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
	try {
		main(process.argv[2])
	} catch {
		// never fail a session or a prompt
	}
}
