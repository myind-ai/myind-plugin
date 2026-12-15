// import-local on a temp HOME: Claude Code, Codex and Gemini CLI session logs are read with the extension's parsers,
// kept in the local cache (never in the repository without --push), searchable, deduplicated against the repository,
// secrets hidden, unchanged files skipped, and --push commits them with the heartbeat.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chatPath, makeWorld, SECRET, sh } from './helpers.mjs'

let w
const iso = (ms) => new Date(ms).toISOString()
const NOW = Date.now()

function claudeSession(home, project, id, turns) {
	const dir = join(home, '.claude', 'projects', project)
	mkdirSync(dir, { recursive: true })
	const lines = []
	turns.forEach(([role, text], i) => {
		const at = iso(NOW - (turns.length - i) * 60_000)
		if (role === 'user') lines.push({ type: 'user', sessionId: id, cwd: `/work/${project}`, timestamp: at, message: { role: 'user', content: text } })
		else lines.push({ type: 'assistant', sessionId: id, cwd: `/work/${project}`, timestamp: at, message: { id: `m${i}`, role: 'assistant', model: 'claude-test', content: [{ type: 'text', text }] } })
	})
	const file = join(dir, `${id}.jsonl`)
	writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)
	return file
}

function codexSession(home, id, turns) {
	const dir = join(home, '.codex', 'sessions', '2026', '12', '15')
	mkdirSync(dir, { recursive: true })
	const lines = [{ timestamp: iso(NOW - 600_000), type: 'session_meta', payload: { id, cwd: '/work/app' } }]
	for (const [role, text] of turns) lines.push({ timestamp: iso(NOW - 300_000), type: 'event_msg', payload: { type: role === 'user' ? 'user_message' : 'agent_message', message: text } })
	const file = join(dir, `rollout-2026-12-15T10-00-00-${id}.jsonl`)
	writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)
	return file
}

function geminiSession(home, id, turns) {
	const dir = join(home, '.gemini', 'tmp', 'abc123hash', 'chats')
	mkdirSync(dir, { recursive: true })
	const file = join(dir, `session-${id}.json`)
	writeFileSync(file, JSON.stringify({ sessionId: id, projectHash: 'abc123hash', startTime: iso(NOW - 600_000), lastUpdated: iso(NOW - 60_000), messages: turns.map(([role, text]) => ({ type: role === 'user' ? 'user' : 'gemini', content: text, timestamp: iso(NOW - 120_000), model: 'gemini-test' })) }))
	return file
}

const localFiles = (root) => {
	const out = []
	const walk = (d) => {
		if (!existsSync(d)) return
		for (const n of readdirSync(d, { withFileTypes: true })) n.isDirectory() ? walk(join(d, n.name)) : out.push(join(d, n.name))
	}
	walk(join(root, 'home', '.myind', 'chats', 'local', 'aico'))
	return out
}

before(() => {
	// the repository already has codex-cli:EEE555 with 2 messages (fixture)
	w = makeWorld()
	assert.equal(w.cli(['sync']).code, 0)
	const home = w.env.HOME
	claudeSession(home, 'zebra-app', 'cc-1111', [
		['user', 'How do I make the zebra onboarding carousel faster?'],
		['assistant', `Preload the zebra images. Never paste keys like ${SECRET} in chat.`],
	])
	// a subagent transcript: not a session, must be ignored
	mkdirSync(join(home, '.claude', 'projects', 'zebra-app', 'cc-1111', 'subagents'), { recursive: true })
	writeFileSync(join(home, '.claude', 'projects', 'zebra-app', 'cc-1111', 'subagents', 'agent-x.jsonl'), '{"type":"user","isSidechain":true}\n')
	codexSession(home, 'cx-2222', [['user', 'quokka migration plan for the payments table'], ['assistant', 'Add the quokka column, backfill, then switch reads.']])
	// same id as the repository's fixture chat, with fewer messages than the repo copy → not kept
	codexSession(home, 'EEE555', [['user', 'search is slow']])
	geminiSession(home, 'gm-3333', [['user', 'pelican pricing page ideas'], ['assistant', 'Three tiers, pelican badge on the middle one.']])
})
after(() => w.cleanup())

test('reads Claude Code, Codex and Gemini CLI sessions into the local cache and nothing into the repository', () => {
	const headBefore = w.originHead()
	const status = sh('git', ['-C', w.clone, 'status', '--porcelain'])
	const r = w.cli(['import-local', '--json'])
	assert.equal(r.code, 0, r.err)
	const j = r.json()
	assert.equal(j.added, 3, JSON.stringify(j))
	assert.equal(j.inRepo, 1, 'codex-cli:EEE555 is already in the repository with more messages')
	assert.equal(j.local, 3)
	assert.deepEqual(Object.fromEntries(Object.entries(j.bySource).map(([k, v]) => [k, v.files])), { 'claude-code': 1, 'codex-cli': 2, 'gemini-cli': 1 })
	assert.equal(w.originHead(), headBefore, 'nothing pushed')
	assert.equal(sh('git', ['-C', w.clone, 'status', '--porcelain']), status, 'nothing written into the clone')
	const files = localFiles(w.root)
	assert.equal(files.length, 3)
	for (const f of files) assert.equal(statSync(f).mode & 0o777, 0o600, 'local copies are private')
})

test('the local sessions are searchable, listed today, and shown with secrets hidden', () => {
	const s = w.cli(['search', 'zebra carousel', '--json', '--offline']).json()
	assert.equal(s.results[0].id, 'claude-code:cc-1111')
	assert.ok(w.cli(['search', 'quokka', '--offline']).out.includes('quokka'))
	assert.ok(w.cli(['search', 'pelican', '--offline', '--json']).json().results.some((x) => x.id === 'gemini-cli:gm-3333'))
	const today = w.cli(['today', '--provider', 'claude-code', '--offline']).out
	assert.match(today, /zebra onboarding/)
	const shown = w.cli(['show', 'claude-code:cc-1111', '--offline'])
	assert.equal(shown.code, 0, shown.err)
	assert.ok(!shown.out.includes(SECRET))
	assert.match(shown.out, /hidden secret/)
	const raw = readFileSync(localFiles(w.root).find((f) => readFileSync(f, 'utf8').includes('cc-1111')), 'utf8')
	assert.ok(!raw.includes(SECRET), 'the secret is not even in the local copy')
	assert.equal(JSON.parse(raw).chat.secretCount, 1)
})

test('a second run skips unchanged files; a changed file is read again', () => {
	const j = w.cli(['import-local', '--json']).json()
	assert.equal(j.unchanged, 4)
	assert.equal(j.added + j.updated, 0)
	const file = claudeSession(w.env.HOME, 'zebra-app', 'cc-1111', [
		['user', 'How do I make the zebra onboarding carousel faster?'],
		['assistant', 'Preload the zebra images.'],
		['user', 'and the walrus splash screen?'],
		['assistant', 'Same: preload the walrus asset.'],
	])
	utimesSync(file, new Date(), new Date(Date.now() + 5000))
	const k = w.cli(['import-local', '--claude-code', '--json']).json()
	assert.equal(k.updated, 1)
	assert.ok(w.cli(['search', 'walrus', '--offline']).out.includes('walrus'))
})

test('--since leaves old session files out', () => {
	const old = codexSession(w.env.HOME, 'cx-old', [['user', 'ancient narwhal question'], ['assistant', 'narwhal answer']])
	const t = new Date(Date.now() - 30 * 86_400_000)
	utimesSync(old, t, t)
	const j = w.cli(['import-local', '--codex', '--since', '2d', '--json']).json()
	assert.equal(j.scanned, 2, 'the 30-day-old file is not even read')
	assert.equal(w.cli(['search', 'narwhal', '--offline', '--json']).json().results.length, 0)
})

test('a session the repository gets in full later is dropped from the local cache (no duplicate)', () => {
	const gm = JSON.parse(readFileSync(localFiles(w.root).find((f) => readFileSync(f, 'utf8').includes('gm-3333')), 'utf8')).chat
	w.addChat({ ...gm, localFrom: undefined }, 'extension imported the gemini session')
	assert.equal(w.cli(['sync', '--force']).code, 0)
	const j = w.cli(['import-local', '--json']).json()
	assert.equal(j.pruned, 1)
	const hits = w.cli(['search', 'pelican', '--offline', '--json']).json().results.filter((x) => x.id === 'gemini-cli:gm-3333')
	assert.equal(hits.length, 1)
})

test('--push commits the local sessions (secrets hidden) and the heartbeat, then they are no longer local-only', () => {
	const j = w.cli(['import-local', '--push', '--json']).json()
	assert.equal(j.pushed, true, JSON.stringify(j))
	const tree = sh('git', ['--git-dir', w.origin, 'ls-tree', '-r', '--name-only', 'main'])
	assert.ok(tree.includes(chatPath({ id: 'claude-code:cc-1111', provider: 'claude-code' })))
	assert.ok(tree.includes(chatPath({ id: 'codex-cli:cx-2222', provider: 'codex-cli' })))
	assert.ok(tree.includes('aico/index/heartbeat.json'))
	const hb = JSON.parse(sh('git', ['--git-dir', w.origin, 'show', 'main:aico/index/heartbeat.json']))
	assert.equal(hb.schema, 'aico.heartbeat/1')
	assert.equal(hb.agent, 'myind-chats')
	assert.ok(hb.chats >= 9 && typeof hb.at === 'string')
	assert.ok(!JSON.stringify(hb).includes('zebra'), 'no titles or text in the heartbeat')
	const pushed = sh('git', ['--git-dir', w.origin, 'show', `main:${chatPath({ id: 'claude-code:cc-1111', provider: 'claude-code' })}`])
	assert.ok(!pushed.includes(SECRET))
	assert.equal(JSON.parse(pushed).schema, 'aico.chat/1')
	assert.equal(localFiles(w.root).length, 0)
	assert.match(w.cli(['doctor']).out, /heartbeat: pushed/)
})

test('--auto off is remembered and reported by doctor', () => {
	assert.equal(w.cli(['import-local', '--auto', 'off']).code, 0)
	assert.match(w.cli(['doctor']).out, /automatic off/)
	w.cli(['import-local', '--auto', 'on'])
	assert.equal(w.cli(['import-local', '--auto', 'maybe']).code, 2)
})
