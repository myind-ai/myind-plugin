// One place that gets every command its data: the clone (pulled when older than 10 minutes), a fresh index (rebuilt
// when HEAD moved), and ids resolved from what a person types: a full id, the 8-character short id, or the start of
// the provider's own conversation id.
import { cloneOrPull, currentClone, dbFile, headFast, headOf, resolveRepo } from './config.mjs'
import { readChatFile } from './chats.mjs'
import { dbState, lock, rebuildFile, scanIndex, sqlIndex, unavailable, unlock } from './index-db.mjs'

export class UserError extends Error {}

/** Makes the index match the clone's HEAD. Returns { rebuilt, ms, chats, state }. */
export function ensureIndex(dir, { force = false } = {}) {
	if (unavailable()) return { rebuilt: false, state: 'unavailable' }
	const path = dbFile()
	const head = headOf(dir)
	const st = dbState(path, { head, dir })
	if (st.state === 'fresh' && !force) return { rebuilt: false, state: 'fresh', chats: st.chats }
	if (!lock(path)) return { rebuilt: false, state: st.state, busy: true }
	try {
		const r = rebuildFile(path, dir, head)
		return { rebuilt: true, state: 'fresh', ...r }
	} finally {
		unlock(path)
	}
}

/**
 * The clone and an open index for a command. `pull` pulls first when the last pull is older than 10 minutes (offline
 * is fine: the local copy is used and a note goes to stderr). Throws UserError when nothing has been synced yet.
 */
export function openStore({ pull = true, quiet = false, all = false } = {}) {
	let clone = currentClone()
	if (!clone) throw new UserError('No chats here yet. Run: myind-chats sync   (it clones your private ai-chats repository)')
	if (pull && !process.env.MYIND_CHATS_OFFLINE) {
		const r = cloneOrPull(clone.repo)
		if (r.error && !quiet) process.stderr.write(`note: ${r.error}; using the local copy\n`)
		clone = currentClone() ?? clone
	}
	const ix = ensureIndex(clone.dir)
	const index = ix.state === 'fresh' ? sqlIndex(dbFile(), { all }) : scanIndex(clone.dir, { all })
	return { ...clone, index, chat: (id) => loadChat(clone.dir, index, id), resolve: (ref) => resolveChat(index, ref) }
}

/** For the hooks: never pulls, never rebuilds, never throws. Null when there is no clone or no usable index. */
export function openFast() {
	try {
		const clone = currentClone()
		if (!clone || unavailable()) return null
		const head = headFast(clone.dir)
		const st = dbState(dbFile(), { head, dir: clone.dir })
		if (st.state !== 'fresh' && st.state !== 'stale') return null
		return { ...clone, stale: st.state === 'stale', index: sqlIndex(dbFile()) }
	} catch {
		return null
	}
}

/** A chat row from what was typed. Throws UserError with the candidates when it is unknown or ambiguous. */
export function resolveChat(index, ref) {
	const want = String(ref ?? '').trim().replace(/^\[?chat:/, '').replace(/\]$/, '')
	if (!want) throw new UserError('Give a chat id (the 8-character short id is enough).')
	const exact = index.row(want)
	if (exact) return exact
	let found = /^[0-9a-f]{4,40}$/i.test(want) ? index.byShort(want.toLowerCase()) : []
	if (!found.length) {
		const low = want.toLowerCase()
		found = index.rows().filter((r) => r.id.toLowerCase().split(':').slice(1).join(':').startsWith(low) || r.id.toLowerCase().startsWith(low))
	}
	if (found.length === 1) return found[0]
	if (!found.length) throw new UserError(`No chat matches "${want}". Try: myind-chats search "<words>"`)
	throw new UserError(`"${want}" matches ${found.length} chats; use more characters:\n${found.slice(0, 8).map((r) => `  ${r.short}  ${r.provider}  ${r.title}`).join('\n')}`)
}

/** The whole chat (messages included) for a typed id. */
export function loadChat(dir, index, ref) {
	const row = resolveChat(index, ref)
	const chat = readChatFile(dir, row.path)
	if (!chat) throw new UserError(`The file for ${row.short} (${row.path}) is missing or unreadable; run: myind-chats sync --force`)
	return { row, chat }
}

export { resolveRepo }
