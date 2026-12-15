// A throwaway world for the myind-chats tests: a local bare "ai-chats" origin seeded with fixture chats in the
// extension's format (aico/chats/<provider>/<aa>/<sha1(id)>.json), a temp MYIND_HOME and CODEX_HOME, and a fake gh.
// Nothing touches the network, the real repository, ~/.myind or ~/.codex.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const CHATS = join(HERE, '..', '..', 'plugins', 'myind', 'scripts', 'chats')
export const CLI = join(CHATS, 'myind-chats.mjs')
export const HOOK = join(CHATS, 'hook.mjs')

export const sha1 = (s) => createHash('sha1').update(s).digest('hex')
export const SECRET = 'sk-proj-Abcdefghijklmnopqrstuvwxyz123456'

const MIN = 60_000
const DAY = 86_400_000

/** The fixture chats. Times are relative to now so "today" always means today. */
export function fixtureChats(now = Date.now()) {
	const today = Math.max(now - 2 * MIN, new Date(now).setHours(0, 0, 30, 0))
	const msg = (role, text, at) => ({ role, text, at })
	const chat = (id, provider, title, at, messages, extra = {}) => ({ id, provider, title, createdAt: at - 5 * MIN, updatedAt: at, url: `https://example.com/${id}`, folder: 'Inbox', tags: [], category: 'Other', keywords: [], aiSummary: '', aiTopics: [], messages, messageCount: messages.length, secretCount: 0, ...extra })
	return [
		chat('meta:AAA111', 'meta', 'GitHub release download redirect', today, [
			msg('user', 'Why does my GitHub release asset download fail with a 302 redirect?', today - 4 * MIN),
			msg('assistant', 'GitHub release assets need a 302 follow without auth. Drop the Authorization header when following the redirect to the storage host.', today - 3 * MIN),
		], { aiTopics: ['github', 'downloads'] }),
		chat('meta:BBB222', 'meta', 'Reel script ideas for diwali', today - MIN, [
			msg('user', 'Give me three reel script ideas for a diwali sale', today - 3 * MIN),
			msg('assistant', 'One: a countdown reel. Two: a before and after reel. Three: a customer story reel.', today - 2 * MIN),
		]),
		chat('chatgpt:CCC333', 'chatgpt', 'Wedding app colours', now - DAY - 3 * MIN, [
			msg('user', 'wedding app colour palette with five variants', now - DAY - 5 * MIN),
			msg('assistant', 'Use ivory, maroon and gold as the base palette, with a soft rose accent.', now - DAY - 4 * MIN),
		]),
		chat('claude:DDD444', 'claude', 'Release downloads failing', now - 3 * DAY, [
			msg('user', 'curl on the github release asset returns 302 and then 403 from storage', now - 3 * DAY - 2 * MIN),
			msg('assistant', 'The redirect goes to a signed storage URL; sending the github token there breaks the signature. Follow the redirect without auth.', now - 3 * DAY - MIN),
		]),
		chat('codex-cli:EEE555', 'codex-cli', 'Fix sqlite fts5 index', now - 10 * DAY, [
			msg('user', `the .env has OPENAI_API_KEY=${SECRET} and search is slow`, now - 10 * DAY - 2 * MIN),
			msg('assistant', 'Build an fts5 virtual table with the porter tokenizer and rebuild it into a temp file, then rename it.', now - 10 * DAY - MIN),
		], { secretCount: 1, cwd: '/work/app' }),
		chat('grok:FFF666', 'grok', 'हिंदी कविता', now - 40 * DAY, [msg('user', 'बारिश पर एक छोटी कविता लिखो', now - 40 * DAY - MIN), msg('assistant', 'बादल गरजे, बूँदें नाचीं, धरती ने ली साँस।', now - 40 * DAY)]),
		chat('chatgpt:GGG777', 'chatgpt', 'curl follow github redirect', now - 5 * DAY, [
			msg('user', 'curl -L on a github release download redirect drops the token?', now - 5 * DAY - MIN),
			msg('assistant', 'curl -L keeps the header unless --location-trusted is off; the github release redirect needs no auth.', now - 5 * DAY),
		]),
	]
}

export const chatPath = (c) => join('aico', 'chats', c.provider, sha1(c.id).slice(0, 2), `${sha1(c.id)}.json`)

export function sh(cmd, args, opts = {}) {
	const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts })
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`)
	return r.stdout.trim()
}

const GIT_ENV = { GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 't@example.com' }

const FAKE_GH = `#!/usr/bin/env node
const a = process.argv.slice(2).join(' ');
if (a === 'auth status') { process.stdout.write('Logged in'); process.exit(0) }
if (a.startsWith('api user')) { process.stdout.write('tester'); process.exit(0) }
if (a.startsWith('api repos/')) { process.stdout.write('true'); process.exit(0) }
process.exit(1)
`

/** A world: { root, origin, seed, env, cli(args, opts), hook(mode, input), addChat(chat), cleanup() }. */
export function makeWorld({ chats = fixtureChats(), insights = [] } = {}) {
	const root = mkdtempSync(join(tmpdir(), 'myind-chats-'))
	const origin = join(root, 'origin.git')
	const seed = join(root, 'seed')
	const bin = join(root, 'bin')
	mkdirSync(bin)
	writeFileSync(join(bin, 'gh'), FAKE_GH)
	chmodSync(join(bin, 'gh'), 0o755)
	const env = {
		...process.env,
		...GIT_ENV,
		HOME: join(root, 'home'),
		MYIND_HOME: join(root, 'home', '.myind'),
		CODEX_HOME: join(root, 'home', '.codex'),
		MYIND_CHATS_REMOTE: origin,
		MYIND_CHATS_REPO: 'tester/ai-chats',
		MYIND_CHATS_NO_AUTOSYNC: '1',
		PATH: `${bin}${delimiter}${process.env.PATH}`,
	}
	delete env.MYIND_CHATS_DB
	delete env.MYIND_CHATS_OFFLINE
	delete env.MYIND_CHATS_TEST
	mkdirSync(env.HOME, { recursive: true })
	sh('git', ['init', '-q', '--bare', '-b', 'main', origin])
	sh('git', ['clone', '-q', origin, seed], { env })
	const put = (rel, obj) => {
		mkdirSync(dirname(join(seed, rel)), { recursive: true })
		writeFileSync(join(seed, rel), `${JSON.stringify(obj, null, 2)}\n`)
	}
	writeFileSync(join(seed, 'README.md'), '# chats\n')
	put(join('other', 'not-chats.json'), { not: 'chats' })
	put(join('aico', 'settings.json'), { folders: ['Inbox'] })
	for (const c of chats) put(chatPath(c), { schema: 'aico.chat/1', chat: c })
	for (const x of insights) put(join('aico', 'insights', sha1(x.id).slice(0, 2), `${x.id}.json`), x)
	sh('git', ['-C', seed, 'add', '-A'], { env })
	sh('git', ['-C', seed, 'commit', '-q', '-m', 'seed'], { env })
	sh('git', ['-C', seed, 'push', '-q', 'origin', 'HEAD:main'], { env })
	const world = {
		root,
		origin,
		seed,
		env,
		cli(args, { input, extraEnv = {} } = {}) {
			const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...env, ...extraEnv }, input })
			return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) }
		},
		hook(mode, input = '', extraEnv = {}) {
			const t0 = performance.now()
			const r = spawnSync(process.execPath, [HOOK, mode], { encoding: 'utf8', env: { ...env, ...extraEnv }, input })
			return { code: r.status, out: r.stdout, err: r.stderr, ms: performance.now() - t0 }
		},
		addChat(c, message = 'add chat') {
			put(chatPath(c), { schema: 'aico.chat/1', chat: c })
			sh('git', ['-C', seed, 'add', '-A'], { env })
			sh('git', ['-C', seed, 'commit', '-q', '-m', message], { env })
			sh('git', ['-C', seed, 'push', '-q', 'origin', 'HEAD:main'], { env })
		},
		originHead: () => sh('git', ['--git-dir', origin, 'rev-parse', 'main']),
		clone: join(root, 'home', '.myind', 'chats', 'ai-chats'),
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	}
	return world
}

/** Sets process.env to the world's for in-process imports, and returns a function that puts it back. */
export function useEnv(world) {
	const saved = { ...process.env }
	Object.assign(process.env, world.env)
	return () => {
		for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
		Object.assign(process.env, saved)
	}
}
