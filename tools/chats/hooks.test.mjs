// The SessionStart and UserPromptSubmit hooks: ids and titles only, quiet when not relevant or not set up, fast, and
// never an error.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { CHATS, makeWorld, sha1 } from './helpers.mjs'

let w
before(() => {
	w = makeWorld()
	assert.equal(w.cli(['sync']).code, 0)
	w.cli(['save', '-'], { input: JSON.stringify({ kind: 'plan', title: 'Three reels for the sale', body: 'Shoot them.', sources: [{ chat: 'meta:BBB222' }] }) })
})
after(() => w.cleanup())

const prompt = (text, env) => w.hook('prompt', JSON.stringify({ prompt: text, session_id: 's', hook_event_name: 'UserPromptSubmit' }), env)

test('SessionStart: one line with counts, new today by provider, drafts waiting, and the CLI path', () => {
	const r = w.hook('session')
	assert.equal(r.code, 0)
	const lines = r.out.trim().split('\n')
	assert.equal(lines.length, 1)
	assert.match(lines[0], /^AI chats: 7 \(2 new today: Meta AI 2\) · 1 insight waiting for review · read them with: node ".*myind-chats\.mjs"/)
})

test('UserPromptSubmit: a provider and a day lists that day\'s chats, one line each, never message text', () => {
	const r = prompt('what did I ask Meta AI today?')
	assert.equal(r.code, 0)
	const lines = r.out.trim().split('\n')
	assert.match(lines[0], /^AI chats that may be meant/)
	assert.deepEqual(lines.slice(1).map((l) => l.split(' · ')[0]), [`- ${sha1('meta:AAA111').slice(0, 8)}`, `- ${sha1('meta:BBB222').slice(0, 8)}`])
	assert.ok(!r.out.includes('Drop the Authorization header'), 'no message text')
	assert.match(prompt('use yesterday\'s ChatGPT chat about colours').out, /Wedding app colours/)
	assert.match(prompt('my Grok chats this week').out, /No Grok chats since/)
})

test('UserPromptSubmit: a chat id, or "my chats" plus words, finds them; other prompts get nothing', () => {
	assert.match(prompt(`continue from ${sha1('claude:DDD444').slice(0, 8)} please`).out, /Release downloads failing/)
	assert.match(prompt('search my chats for the github release redirect').out, /GitHub release download redirect/)
	assert.equal(prompt('search my chats and tell me what I asked').out, '', 'request words alone match nothing')
	for (const p of ['fix the failing test in src/app.ts', 'refactor the Meta AI adapter', 'commit 1a2b3c4d and push', '/myind:chats', '']) assert.equal(prompt(p).out, '', p)
})

test('hooks stay quiet and succeed with no clone, bad input, or a broken index', () => {
	const empty = { MYIND_HOME: join(w.root, 'nowhere') }
	assert.deepEqual([w.hook('session', '', empty).out, w.hook('session', '', empty).code], ['', 0])
	assert.deepEqual([prompt('my Meta AI chat today', empty).out, prompt('x', empty).code], ['', 0])
	const bad = w.hook('prompt', 'not json')
	assert.deepEqual([bad.out, bad.code, bad.err], ['', 0, ''])
	assert.equal(w.hook('session', '', { MYIND_CHATS_DB: join(w.root, 'missing.db') }).out, '')
})

test('hooks are fast on the local index (under 1 s each, process start included)', (t) => {
	const s = w.hook('session')
	const p = prompt('what did I ask Meta AI today?')
	t.diagnostic(`session ${s.ms.toFixed(0)} ms, prompt ${p.ms.toFixed(0)} ms`)
	assert.ok(s.ms < 1000, `session took ${s.ms} ms`)
	assert.ok(p.ms < 1000, `prompt took ${p.ms} ms`)
})

test('hooks.json runs both hooks through the plugin root and can never fail', () => {
	const hooks = JSON.parse(readFileSync(join(CHATS, '..', '..', 'hooks', 'hooks.json'), 'utf8')).hooks
	const cmds = (ev) => hooks[ev].flatMap((h) => h.hooks.map((x) => x.command))
	assert.ok(cmds('SessionStart').includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/chats/hook.mjs" session 2>/dev/null || true'))
	assert.ok(cmds('UserPromptSubmit').includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/chats/hook.mjs" prompt 2>/dev/null || true'))
	assert.ok(hooks.UserPromptSubmit[0].hooks.every((h) => h.timeout <= 5))
})
