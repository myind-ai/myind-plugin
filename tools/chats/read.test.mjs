// sync, the index, and the read commands, on a fixture repository.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fixtureChats, makeWorld, SECRET, sha1 } from './helpers.mjs'

const short = (id) => sha1(id).slice(0, 8)
let w
before(() => {
	w = makeWorld()
	const r = w.cli(['sync'])
	assert.equal(r.code, 0, r.err)
})
after(() => w.cleanup())

test('sync clones aico/ sparsely, builds the index keyed on HEAD, and counts per provider', () => {
	assert.ok(existsSync(join(w.clone, 'aico', 'chats')))
	assert.ok(!existsSync(join(w.clone, 'other')), 'sparse: folders outside aico/ are not checked out')
	const j = w.cli(['sync', '--json']).json()
	assert.equal(j.chats, 7)
	assert.deepEqual(j.providers, { meta: 2, chatgpt: 2, claude: 1, 'codex-cli': 1, grok: 1 })
	assert.equal(j.pulled, false, 'pulled under 10 minutes ago: no pull')
	assert.equal(j.index.rebuilt, false, 'HEAD did not move: no rebuild')
	assert.ok(existsSync(join(w.env.MYIND_HOME, 'chats-v3.db')))
})

test('a new commit upstream: sync --force pulls and rebuilds; without --force it waits 10 minutes', () => {
	const now = Date.now()
	w.addChat({ id: 'meta:HHH888', provider: 'meta', title: 'Kite festival plan', createdAt: now - 1000, updatedAt: now - 500, messages: [{ role: 'user', text: 'plan a kite festival', at: now - 900 }] })
	assert.equal(w.cli(['today', '--provider', 'meta', '--json', '--offline']).json().chats.length, 2)
	const j = w.cli(['sync', '--force', '--json']).json()
	assert.equal(j.pulled, true)
	assert.equal(j.index.rebuilt, true)
	assert.equal(j.chats, 8)
	assert.equal(j.head, w.originHead())
	assert.equal(w.cli(['today', '--provider', 'meta', '--json']).json().chats.length, 3)
})

test('today: provider filter (key or label), --since, newest first', () => {
	const meta = w.cli(['today', '--provider', 'Meta AI', '--json']).json().chats
	assert.ok(meta.every((c) => c.provider === 'meta'))
	assert.deepEqual(meta.map((c) => c.id).slice(-2), ['meta:AAA111', 'meta:BBB222'])
	const two = w.cli(['today', '--since', '2d', '--json']).json().chats.map((c) => c.id)
	assert.ok(two.includes('chatgpt:CCC333') && !two.includes('claude:DDD444'))
	const all = w.cli(['today', '--since', '60d', '--json']).json().chats
	assert.equal(all.length, 8)
	assert.ok(all.every((c, i) => i === 0 || all[i - 1].updatedAt >= c.updatedAt))
	assert.equal(w.cli(['today', '--provider', 'nope']).code, 2)
	assert.equal(w.cli(['today', '--since', 'whenever']).code, 2)
})

test('search: rarer words count more, title matches rank first, filters apply, matching lines shown', () => {
	const r = w.cli(['search', 'github release redirect', '--json']).json()
	assert.deepEqual(r.results.slice(0, 3).map((x) => x.matched), [3, 3, 3])
	assert.equal(r.results[0].id, 'meta:AAA111', 'all three words in its title')
	assert.ok(r.results[0].lines.some((l) => /302 redirect/.test(l.line)))
	const p = w.cli(['search', 'github redirect', '--provider', 'claude', '--json']).json()
	assert.deepEqual(p.results.map((x) => x.id), ['claude:DDD444'])
	assert.equal(w.cli(['search', 'release wedding', '--json']).json().results[0].id, 'chatgpt:CCC333', 'one rare word beats one common word')
	assert.match(w.cli(['search', 'xylophone']).out, /Nothing matches/)
	const hi = w.cli(['search', 'कविता', '--json']).json()
	assert.equal(hi.results[0]?.id, 'grok:FFF666', 'Devanagari words are found')
})

test('search without SQLite scans the files and finds the same best chat', () => {
	const r = w.cli(['search', 'github release redirect', '--json'], { extraEnv: { MYIND_CHATS_TEST: 'no-sqlite' } }).json()
	assert.equal(r.results[0].id, 'meta:AAA111')
	assert.equal(w.cli(['today', '--since', '60d', '--json'], { extraEnv: { MYIND_CHATS_TEST: 'no-sqlite' } }).json().chats.length, 8)
})

test('show: Markdown with secrets hidden, short ids and provider ids accepted, --tail', () => {
	const r = w.cli(['show', short('codex-cli:EEE555')])
	assert.equal(r.code, 0, r.err)
	assert.ok(!r.out.includes(SECRET), 'the key is never printed')
	assert.match(r.out, /OPENAI_API_KEY=«hidden secret»/)
	assert.match(r.out, /^# Fix sqlite fts5 index/)
	assert.ok(!w.cli(['show', 'codex-cli:EEE555', '--json']).out.includes(SECRET))
	assert.equal(w.cli(['show', 'EEE5', '--json']).json().id, 'codex-cli:EEE555', 'start of the provider id')
	const t = w.cli(['show', 'meta:AAA111', '--tail', '1', '--json']).json()
	assert.equal(t.messages.length, 1)
	assert.equal(t.messages[0].role, 'assistant')
	assert.match(w.cli(['show', 'meta:AAA111', '--tail', '1']).out, /the last 1 shown/)
	assert.equal(w.cli(['show', 'zzzz9999']).code, 2)
})

test('related: neighbours come from shared distinctive words (the extension buildGraph), with the words', () => {
	const r = w.cli(['related', 'meta:AAA111', '--json']).json()
	const ids = r.related.map((x) => x.id)
	assert.ok(ids.includes('claude:DDD444') && ids.includes('chatgpt:GGG777'))
	assert.ok(!ids.includes('meta:BBB222'), 'same provider and day is not a link')
	assert.ok(r.related.every((x) => /^shared words: /.test(x.why)))
	assert.match(w.cli(['related', 'meta:BBB222']).out, /no chat shares enough distinctive words/)
})

test('graph: around a chat, by topic, and the most connected; --json gives nodes and edges', () => {
	const g = w.cli(['graph', 'meta:AAA111', '--json']).json()
	assert.ok(g.nodes.length >= 3)
	assert.ok(g.edges.every((e) => g.nodes.some((n) => n.id === e.a) && g.nodes.some((n) => n.id === e.b)))
	assert.deepEqual(w.cli(['graph', 'topic:downloads', '--json']).json().nodes.map((n) => n.id), ['meta:AAA111'])
	assert.match(w.cli(['graph']).out, /Most connected chats \(8 chats/)
})

test('ask: a context pack of only the chats that hold the answer, trimmed, with ids to cite', () => {
	const r = w.cli(['ask', 'how did I fix the 302 download redirect?', '--json']).json()
	const ids = r.chats.map((c) => c.id)
	assert.ok(ids.length >= 2 && ids.length <= 6)
	assert.equal(ids[0], 'meta:AAA111')
	assert.ok(!ids.includes('meta:BBB222') && !ids.includes('grok:FFF666') && !ids.includes('chatgpt:CCC333'))
	assert.ok(r.chats.every((c) => c.passages.length > 0))
	const text = w.cli(['ask', 'how did I fix the 302 download redirect?']).out
	assert.match(text, /Cite as \[chat:<short>\] or \[ins:<id>\]/)
	assert.match(text, /\(≈\d+ tokens of 2000\)/)
	assert.match(text, new RegExp(`\\[chat:${short('meta:AAA111')}\\]`))
	assert.match(w.cli(['ask', 'what about xylophones?']).out, /No chat or insight mentions/)
})

test('analyse: the chats as Markdown, existing insights, the template; --today picks today', () => {
	const r = w.cli(['analyse', 'meta:AAA111', short('claude:DDD444'), '--json']).json()
	assert.deepEqual(r.chats.map((c) => c.id), ['meta:AAA111', 'claude:DDD444'])
	assert.equal(r.template.schema, 'aico.insight/1')
	assert.ok(r.rules.some((x) => /Never invent a source/.test(x)))
	const text = w.cli(['analyse', '--today', '--provider', 'meta']).out
	assert.match(text, /# Analysis pack: 3 chats/)
	assert.match(text, /"schema": "aico.insight\/1"/)
	assert.match(text, /Reel script ideas/)
	assert.ok(!w.cli(['analyse', 'codex-cli:EEE555']).out.includes(SECRET))
	assert.equal(w.cli(['analyse']).code, 2)
})

test('a site-wide page title is replaced by the first line asked; image tags are dropped', async () => {
	const { displayTitle } = await import('../../plugins/myind/scripts/chats/lib/chats.mjs')
	assert.equal(displayTitle({ provider: 'meta', title: '(1) Meta AI - Your AI Assistant for Images, Shopping and More', firstPrompt: '[image]\nplan my kite festival\nmore' }), 'plan my kite festival')
	assert.equal(displayTitle({ provider: 'codex-cli', title: '<image name=[Image #1] path="a.png"></image> fix the header' }), 'fix the header')
	assert.equal(displayTitle({ provider: 'chatgpt', title: 'Wedding App Colors' }), 'Wedding App Colors')
	assert.equal(displayTitle({ provider: 'meta', title: 'Meta AI', messages: [{ role: 'user', text: 'hello there friend' }] }), 'hello there friend')
})

test('fixture is the shape the extension writes', () => {
	assert.equal(fixtureChats().length, 7)
})
