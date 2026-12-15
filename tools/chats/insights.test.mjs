// save / keep / drop / insights on a fixture repository. Writes commit in the local clone only: the origin never moves.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { makeWorld, SECRET, sh, sha1 } from './helpers.mjs'

let w
let origin
before(() => {
	w = makeWorld()
	assert.equal(w.cli(['sync']).code, 0)
	origin = w.originHead()
})
after(() => w.cleanup())

const good = (extra = {}) => ({
	kind: 'learning',
	title: 'GitHub release assets need a 302 follow without auth',
	body: 'The redirect goes to signed storage; sending the token there breaks the signature.',
	sources: [
		{ chat: sha1('meta:AAA111').slice(0, 8), quote: 'GitHub release assets need a 302 follow without auth.' },
		{ chat: 'claude:DDD444', quote: 'sending the github token there … breaks the signature' },
	],
	topics: ['GitHub', 'downloads'],
	by: { agent: 'claude-code', model: 'test-model' },
	...extra,
})
const save = (list, args = []) => w.cli(['save', '-', '--json', ...args], { input: JSON.stringify(list) })
const localOnly = () => sh('git', ['-C', w.clone, 'log', '--format=%s', 'origin/main..HEAD']).split('\n').filter(Boolean)

test('save: a good insight is completed, written as a draft at aico/insights/<aa>/<id>.json and committed locally', () => {
	const r = save([good()])
	assert.equal(r.code, 0, r.out + r.err)
	const j = r.json()
	assert.equal(j.saved.length, 1)
	const x = j.saved[0]
	assert.match(x.id, /^ins_\d{4}-\d{2}-\d{2}_[a-z0-9]{6}$/)
	assert.equal(x.status, 'draft')
	assert.equal(x.schema, 'aico.insight/1')
	assert.equal(x.sources[0].chat, 'meta:AAA111', 'short id resolved to the full id')
	assert.equal(x.sources[0].provider, 'meta')
	assert.deepEqual(x.topics, ['github', 'downloads'])
	const file = join(w.clone, 'aico', 'insights', sha1(x.id).slice(0, 2), `${x.id}.json`)
	assert.ok(existsSync(file))
	assert.equal(JSON.parse(readFileSync(file, 'utf8')).id, x.id)
	assert.equal(j.pushed, false)
	assert.equal(w.originHead(), origin, 'nothing was pushed')
	assert.deepEqual(localOnly(), ['insights: 1 draft (learning)'])
	const status = w.cli(['doctor', '--json']).json().checks.find((c) => c.what.startsWith('index'))
	assert.match(status.what, /index fresh/, 'a local insight commit does not make the index stale')
})

test('save refuses a quote that is not in the cited chat, and writes nothing', () => {
	const before = w.cli(['insights', '--json']).json().insights.length
	const r = save([good({ title: 'A different idea entirely here', sources: [{ chat: 'meta:AAA111', quote: 'GitHub said to always send the token' }] })])
	assert.equal(r.code, 1)
	assert.match(JSON.stringify(r.json().results[0].errors), /the quote is not in chat/)
	assert.equal(w.cli(['insights', '--json']).json().insights.length, before)
})

test('save refuses a secret in the body or a quote, without printing it', () => {
	const r = save([good({ title: 'Keys in env files', body: `the key was ${SECRET}` })])
	assert.equal(r.code, 1)
	assert.match(JSON.stringify(r.json()), /holds a secret \(OpenAI key\)/)
	assert.ok(!r.out.includes(SECRET))
	const q = save([good({ title: 'Quoted key', sources: [{ chat: 'codex-cli:EEE555', quote: `OPENAI_API_KEY=${SECRET}` }] })])
	assert.equal(q.code, 1)
	assert.ok(!q.out.includes(SECRET))
})

test('save refuses a missing source, an unknown chat, a bad kind; all or nothing for a batch', () => {
	const before = w.cli(['insights', '--json']).json().insights.length
	assert.match(JSON.stringify(save([good({ sources: [] })]).json()), /at least one chat/)
	assert.match(JSON.stringify(save([good({ sources: [{ chat: 'meta:NOPE' }] })]).json()), /No chat matches/)
	assert.match(JSON.stringify(save([good({ kind: 'thought' })]).json()), /kind must be one of/)
	const batch = save([good({ title: 'A fine plan for reels', kind: 'plan', body: 'Make three reels.', sources: [{ chat: 'meta:BBB222' }] }), good({ sources: [] })])
	assert.equal(batch.code, 1)
	assert.equal(w.cli(['insights', '--json']).json().insights.length, before, 'the good one was not saved either')
	assert.equal(w.cli(['save', 'not-json'], { input: '' }).code, 2)
})

test('save warns on a near-duplicate but still saves it as a draft; --dry-run saves nothing', () => {
	const dry = save([good({ title: 'Reel ideas for a diwali sale', kind: 'summary', body: 'Three reel ideas.', sources: [{ chat: 'meta:BBB222' }] })], ['--dry-run'])
	assert.equal(dry.json().saved.length, 0)
	const r = save([good({ body: 'GitHub release assets need a 302 follow without auth; the signature breaks with the token.' })])
	assert.equal(r.code, 0)
	assert.match(JSON.stringify(r.json().results[0].warnings), /looks like ins_.*Is this a duplicate/)
})

test('keep and drop change the status, commit locally, and insights lists by kind, chat and status', () => {
	const all = w.cli(['insights', '--json']).json().insights
	assert.ok(all.length >= 2)
	const [a, b] = all
	const k = w.cli(['keep', a.id, '--json']).json()
	assert.equal(k.changed[0].status, 'kept')
	assert.equal(k.pushed, false)
	assert.equal(w.cli(['drop', b.id.slice(-6)]).code, 0, 'a unique part of the id is enough')
	const listed = w.cli(['insights', '--json']).json().insights
	assert.ok(!listed.some((x) => x.id === b.id), 'dropped ones are hidden by default')
	assert.equal(w.cli(['insights', '--status', 'dropped', '--json']).json().insights[0].id, b.id)
	assert.ok(w.cli(['insights', '--kind', 'learning', '--chat', 'meta:AAA111', '--json']).json().insights.every((x) => x.kind === 'learning'))
	assert.match(w.cli(['keep', a.id]).out, /Nothing changed/)
	assert.equal(w.originHead(), origin, 'still nothing pushed')
	assert.match(w.cli(['related', 'meta:AAA111']).out, /Insights citing it:/)
	assert.match(w.cli(['analyse', 'meta:AAA111']).out, new RegExp(`${a.id} · learning · kept`))
})
