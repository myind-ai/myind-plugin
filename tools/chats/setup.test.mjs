// setup --codex on a temp HOME/CODEX_HOME: adds the marked AGENTS.md block and a Codex skill, is idempotent, and
// --remove takes out exactly what it wrote.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { CLI, makeWorld } from './helpers.mjs'

let w
let codex
before(() => {
	w = makeWorld()
	codex = w.env.CODEX_HOME
})
after(() => w.cleanup())

const OWN = '# My own Codex rules\n\nAlways run the tests.\n'

test('adds the block after the owner\'s own text, with this CLI\'s path, and a skill with frontmatter', () => {
	mkdirSync(codex, { recursive: true })
	writeFileSync(join(codex, 'AGENTS.md'), OWN)
	const r = w.cli(['setup', '--codex'])
	assert.equal(r.code, 0, r.err)
	const text = readFileSync(join(codex, 'AGENTS.md'), 'utf8')
	assert.ok(text.startsWith(OWN))
	assert.match(text, /<!-- myind-chats:start -->[\s\S]*today --provider meta[\s\S]*<!-- myind-chats:end -->\n$/)
	assert.ok(text.includes(`node "${CLI}"`))
	const skill = readFileSync(join(codex, 'skills', 'myind-chats', 'SKILL.md'), 'utf8')
	assert.match(skill, /^---\nname: myind-chats\ndescription: ".*my Meta AI chat.*"\n---\n/)
	assert.match(w.cli(['doctor']).out, /Codex: AGENTS.md has the myind-chats block/)
})

test('running it again replaces the block instead of adding a second one', () => {
	w.cli(['setup', '--codex'])
	const text = readFileSync(join(codex, 'AGENTS.md'), 'utf8')
	assert.equal(text.split('<!-- myind-chats:start -->').length, 2)
	assert.match(w.cli(['setup', '--codex']).out, /updated the myind-chats block/)
})

test('--remove restores the owner\'s file exactly and removes only its own skill', () => {
	mkdirSync(join(codex, 'skills', 'other'), { recursive: true })
	writeFileSync(join(codex, 'skills', 'other', 'SKILL.md'), '---\nname: other\n---\n')
	const r = w.cli(['setup', '--codex', '--remove'])
	assert.equal(r.code, 0)
	assert.equal(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), OWN)
	assert.ok(!existsSync(join(codex, 'skills', 'myind-chats')))
	assert.ok(existsSync(join(codex, 'skills', 'other', 'SKILL.md')))
	assert.match(w.cli(['setup', '--codex', '--remove']).out, /nothing to remove/)
})

test('with no AGENTS.md it creates one, and --remove deletes the file it created; --no-skill skips the skill', () => {
	const other = join(w.root, 'codex2')
	const env = { CODEX_HOME: other }
	w.cli(['setup', '--codex', '--no-skill'], { extraEnv: env })
	assert.ok(readFileSync(join(other, 'AGENTS.md'), 'utf8').startsWith('<!-- myind-chats:start -->'))
	assert.ok(!existsSync(join(other, 'skills')))
	w.cli(['setup', '--codex', '--remove'], { extraEnv: env })
	assert.ok(!existsSync(join(other, 'AGENTS.md')))
	assert.equal(w.cli(['setup']).code, 2, 'setup without --codex explains Claude Code needs none')
})
