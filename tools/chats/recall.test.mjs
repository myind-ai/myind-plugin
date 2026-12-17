// The context engine: automated sessions left out, ranking through the extension's retrieval.js, a token budget,
// insights first, recall/topics/cluster commands, and a hook that stays quiet on code requests.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fixtureChats, makeWorld, sha1 } from './helpers.mjs'

const short = (id) => sha1(id).slice(0, 8)
const MIN = 60_000
const now = Date.now()
const msg = (role, text) => ({ role, text, at: now - MIN })
const session = (id, first, extra = {}) => ({ id, provider: 'claude-code', title: first.slice(0, 60), createdAt: now - 2 * MIN, updatedAt: now - MIN, url: '', folder: 'Inbox', tags: [], category: 'Other', keywords: [], aiSummary: '', aiTopics: [], messages: [msg('user', first), msg('assistant', 'done')], messageCount: 2, secretCount: 0, ...extra })
const automated = [
	session('claude-code:obs1', 'Condense the tool payload below about the github release redirect into an observation', { cwd: '/Users/t/.claude-mem/observer-sessions/-1' }),
	...Array.from({ length: 5 }, (_, i) => session(`codex-cli:img${i}`, `Use the built-in image_gen tool to create exactly one github release banner number ${i}`, { provider: 'codex-cli' })),
]
const kept = { schema: 'aico.insight/1', id: 'ins_2026-12-15_keep01', kind: 'lesson', title: 'Follow a GitHub release redirect without auth', body: 'Drop the Authorization header on the 302 to storage, or the signed URL fails with 403.', sources: [{ chat: 'meta:AAA111', provider: 'meta', title: 'GitHub release download redirect' }], topics: ['github', 'redirect'], by: { agent: 'claude-code' }, createdAt: new Date(now).toISOString(), status: 'kept', supersedes: null }

let w
before(() => {
	w = makeWorld({ chats: [...fixtureChats(), ...automated], insights: [kept] })
	assert.equal(w.cli(['sync']).code, 0)
})
after(() => w.cleanup())

test('automated sessions are left out of lists, search and ask; --all brings them back', () => {
	const ids = (args) => w.cli([...args, '--json']).json()
	const listed = ids(['today', '--since', '30d']).chats.map((c) => c.id)
	assert.ok(!listed.some((id) => /obs1|img/.test(id)), listed.join(' '))
	assert.equal(ids(['today', '--since', '30d', '--all']).chats.filter((c) => /obs1|img/.test(c.id)).length, 6)
	assert.equal(ids(['search', 'image_gen banner']).results.length, 0)
	assert.ok(ids(['search', 'image_gen banner', '--all']).results.length >= 5)
	assert.ok(!ids(['ask', 'github release redirect']).chats.some((c) => /obs1|img/.test(c.id)))
	assert.equal(w.cli(['show', short('claude-code:obs1')]).code, 0, 'an automated session still opens by id')
})

test('ask: kept insights first, then direct matches quoted, within the token budget', () => {
	const text = w.cli(['ask', 'github release 302 redirect without auth']).out
	const learned = text.indexOf('## What you already learned')
	assert.ok(learned > 0 && learned < text.indexOf('## [chat:'), 'insights before chats')
	assert.match(text, /\[ins:ins_2026-12-15_keep01\] lesson · Follow a GitHub release redirect without auth/)
	assert.ok(!/## \[chat:[0-9a-f]{8}\] Fix sqlite fts5 index/.test(text), 'a chat matched only by expansion words is not quoted')
	const small = w.cli(['ask', 'github release redirect', '--budget', '300', '--json']).json()
	assert.ok(small.tokens <= 300, `tokens ${small.tokens}`)
	assert.ok(small.more.length >= 1, 'what did not fit is listed by id')
})

test('a kept insight nudges its chat up for the same words (feedback from decisions)', async () => {
	const { learnFromInsights } = await import('../../plugins/myind/scripts/chats/lib/recall.mjs')
	const { learnedBoost } = await import('../../plugins/myind/scripts/chats/vendor/retrieval.js')
	const learn = learnFromInsights([kept, { ...kept, id: 'x', status: 'dropped', sources: [{ chat: 'claude:DDD444' }] }, { ...kept, id: 'y', status: 'draft', sources: [{ chat: 'chatgpt:GGG777' }] }])
	assert.ok(learnedBoost(learn, 'github release redirect', 'meta:AAA111') > 0)
	assert.ok(learnedBoost(learn, 'github release redirect', 'claude:DDD444') < 0)
	assert.equal(learnedBoost(learn, 'github release redirect', 'chatgpt:GGG777'), 0, 'a draft decides nothing yet')
})

test('recall: insights, chats and topics as ids and titles only, no message text', () => {
	const r = w.cli(['recall', 'github release redirect'])
	assert.equal(r.code, 0)
	assert.match(r.out, /Learned:\n {2}\[ins:ins_2026-12-15_keep01\]/)
	assert.match(r.out, new RegExp(short('meta:AAA111')))
	assert.ok(!r.out.includes('Drop the Authorization header when following'), 'no message text')
	assert.ok(r.out.length < 1600, `recall is short (${r.out.length} chars)`)
})

test('topics, graph cluster:n and analyse --cluster n work on the keyword graph', () => {
	const t = w.cli(['topics', '--json']).json()
	assert.ok(t.clusters.length >= 1, JSON.stringify(t))
	const c = t.clusters[0]
	assert.ok(c.size >= 3 && c.label.length > 0)
	const g = w.cli(['graph', `cluster:${c.id}`, '--json']).json()
	assert.equal(g.nodes.length, c.size)
	assert.match(w.cli(['analyse', '--cluster', String(c.id)]).out, /# Analysis pack: \d chats/)
	assert.equal(w.cli(['graph', 'cluster:999']).code, 2)
})

test('the prompt hook stays quiet on code requests about chats, and still answers questions about my chats', () => {
	const prompt = (text) => w.hook('prompt', JSON.stringify({ prompt: text })).out
	for (const p of ['fix the chat header layout in the reader', 'update the chat capture adapter for grok today', 'refactor the chat list component', 'improve the flow and all the chat context and history']) assert.equal(prompt(p), '', p)
	assert.match(prompt('search my chats for the github release redirect'), /GitHub release download redirect/)
	assert.ok(!prompt('search my chats for the github release redirect').includes(short('claude-code:obs1')), 'never an automated session')
	assert.match(prompt("use yesterday's ChatGPT chat about colours"), /Wedding app colours/)
})
