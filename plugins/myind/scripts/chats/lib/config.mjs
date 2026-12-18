// Where myind-chats keeps things, which repository it reads, and the git calls it makes. The repository (the owner's
// private `ai-chats`) is the truth; the clone and the database under ~/.myind are caches that can be deleted.
// Git and gh use the owner's own login: no token is ever read, stored or printed here.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A pull happens at most this often unless --force. */
export const PULL_EVERY_MS = 10 * 60 * 1000
export const DEFAULT_REPO_NAME = 'ai-chats'

export const home = () => process.env.MYIND_HOME || join(homedir(), '.myind')
export const statePath = () => join(home(), 'chats.json')
export const dbFile = () => process.env.MYIND_CHATS_DB || join(home(), 'chats-v3.db') // one file per index format: 0.7.0 (chats.db) and 0.8.0 never rebuild each other's
/** Sessions read from this computer's CLI logs (import-local) that are not in the repository yet: a cache, never pushed
 * unless the owner says --push. Same file layout as the repository (aico/chats/<provider>/<aa>/<sha1>.json). */
export const localRoot = () => join(home(), 'chats', 'local')
export const localStatePath = () => join(localRoot(), 'state.json')

export function readLocalState() {
	try {
		return JSON.parse(readFileSync(localStatePath(), 'utf8'))
	} catch {
		return { files: {} }
	}
}

/** Part of the index key: changes whenever the local sessions change, so the index is rebuilt with them. */
export function localStamp() {
	const s = readLocalState().stamp
	return s ? `+local:${String(s).slice(0, 12)}` : ''
}

export function readState() {
	try {
		return JSON.parse(readFileSync(statePath(), 'utf8'))
	} catch {
		return {}
	}
}

export function writeState(patch) {
	const next = { ...readState(), ...patch }
	mkdirSync(home(), { recursive: true })
	const tmp = `${statePath()}.${process.pid}.tmp`
	writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`)
	renameSync(tmp, statePath())
	return next
}

/** Runs a program; never throws. { ok, code, out, err } with trimmed text. */
export function run(cmd, args, { cwd, timeout = 120_000, input } = {}) {
	const r = spawnSync(cmd, args, { cwd, timeout, input, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
	return { ok: r.status === 0, code: r.status, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? r.error?.message ?? '').trim() }
}

export const git = (dir, args, opts) => run('git', ['-C', dir, ...args], opts)

/** owner/name of the chats repository: --repo, MYIND_CHATS_REPO, the saved choice, else <gh login>/ai-chats. */
export function resolveRepo(flag) {
	if (flag) return flag
	if (process.env.MYIND_CHATS_REPO) return process.env.MYIND_CHATS_REPO
	const saved = readState().repo
	if (saved) return saved
	const login = run('gh', ['api', 'user', '--jq', '.login'], { timeout: 15_000 })
	return login.ok && login.out ? `${login.out}/${DEFAULT_REPO_NAME}` : null
}

/** The URL git clones from. MYIND_CHATS_REMOTE (a path or URL) replaces GitHub, which is how the tests run offline. */
export const remoteUrl = (repo) => process.env.MYIND_CHATS_REMOTE || `https://github.com/${repo}.git`
export const isGithubRemote = () => !process.env.MYIND_CHATS_REMOTE

export const cloneDir = (repo) => {
	const name = String(repo || DEFAULT_REPO_NAME).split('/').pop()
	return join(home(), 'chats', name)
}

/** The clone in use: the saved one when it exists. Null when nothing has been synced yet. */
export function currentClone() {
	const s = readState()
	if (s.dir && existsSync(join(s.dir, '.git'))) return { repo: s.repo, dir: s.dir, lastPull: s.lastPull || 0 }
	const repo = process.env.MYIND_CHATS_REPO || s.repo
	if (repo && existsSync(join(cloneDir(repo), '.git'))) return { repo, dir: cloneDir(repo), lastPull: s.lastPull || 0 }
	return null
}

export const headOf = (dir) => {
	const r = git(dir, ['rev-parse', 'HEAD'], { timeout: 10_000 })
	return r.ok ? r.out : ''
}

/** HEAD read straight from the files: no git process, for the hooks. */
export function headFast(dir) {
	try {
		const head = readFileSync(join(dir, '.git', 'HEAD'), 'utf8').trim()
		if (!head.startsWith('ref: ')) return head
		const ref = head.slice(5)
		const loose = join(dir, '.git', ref)
		if (existsSync(loose)) return readFileSync(loose, 'utf8').trim()
		const packed = readFileSync(join(dir, '.git', 'packed-refs'), 'utf8')
		return packed.split('\n').find((l) => l.endsWith(` ${ref}`))?.split(' ')[0] ?? ''
	} catch {
		return ''
	}
}

/** Clones (sparse, blobless: only aico/) or pulls. Returns { dir, cloned, pulled, error }. Never pushes. */
export function cloneOrPull(repo, { force = false } = {}) {
	const dir = cloneDir(repo)
	if (!existsSync(join(dir, '.git'))) {
		mkdirSync(join(home(), 'chats'), { recursive: true })
		const c = run('git', ['clone', '-q', '--filter=blob:none', '--sparse', remoteUrl(repo), dir], { timeout: 300_000 })
		if (!c.ok) return { dir, error: `could not clone ${repo}: ${firstLine(c.err)}` }
		const s = git(dir, ['sparse-checkout', 'set', 'aico'], { timeout: 300_000 })
		if (!s.ok) return { dir, error: `could not check out aico/: ${firstLine(s.err)}` }
		writeState({ repo, dir, lastPull: Date.now() })
		return { dir, cloned: true, pulled: true }
	}
	const last = readState().lastPull || 0
	if (!force && Date.now() - last < PULL_EVERY_MS) return { dir, pulled: false }
	const p = git(dir, ['pull', '-q', '--rebase', '--autostash'], { timeout: 120_000 })
	if (!p.ok) return { dir, pulled: false, error: `pull failed: ${firstLine(p.err)}` }
	writeState({ repo, dir, lastPull: Date.now() })
	return { dir, pulled: true }
}

/** Is the GitHub repository private? true / false / null (unknown). */
export function repoIsPrivate(repo) {
	if (!isGithubRemote()) return true
	const r = run('gh', ['api', `repos/${repo}`, '--jq', '.private'], { timeout: 20_000 })
	if (!r.ok) return null
	return r.out === 'true'
}

export const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) ?? ''

export const ageMs = (file) => {
	try {
		return Date.now() - statSync(file).mtimeMs
	} catch {
		return Infinity
	}
}
