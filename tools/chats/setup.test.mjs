// setup --codex on a temp HOME/CODEX_HOME: adds the marked AGENTS.md block and a Codex skill, is idempotent, and
// --remove takes out exactly what it wrote.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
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
	assert.match(w.cli(['doctor']).out, /ok   Codex: skill and AGENTS.md block in /)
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

test('setup --agents writes the block into a project\'s AGENTS.md (folder or file), keeps the owner\'s text, and --remove undoes it', () => {
	const proj = join(w.root, 'proj')
	mkdirSync(proj, { recursive: true })
	writeFileSync(join(proj, 'AGENTS.md'), '# Project rules\n\nUse pnpm.\n')
	const r = w.cli(['setup', '--agents', proj])
	assert.equal(r.code, 0, r.err)
	assert.match(r.out, /added the myind-chats block in .*proj\/AGENTS.md/)
	const text = readFileSync(join(proj, 'AGENTS.md'), 'utf8')
	assert.ok(text.startsWith('# Project rules\n\nUse pnpm.\n\n<!-- myind-chats:start -->'))
	assert.ok(text.includes(`node "${CLI}" import-local`))
	assert.match(w.cli(['setup', '--agents', join(proj, 'AGENTS.md')]).out, /updated/)
	assert.equal(readFileSync(join(proj, 'AGENTS.md'), 'utf8').split('<!-- myind-chats:start -->').length, 2)
	assert.match(w.cli(['doctor']).out, new RegExp(`ok   instructions: ${join(proj, 'AGENTS.md').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} has the myind-chats block`))
	w.cli(['setup', '--agents', proj, '--remove'])
	assert.equal(readFileSync(join(proj, 'AGENTS.md'), 'utf8'), '# Project rules\n\nUse pnpm.\n')
})

test('setup --agents with a file name (CLAUDE.md) and --gemini (~/.gemini/GEMINI.md) work the same way', () => {
	const proj = join(w.root, 'proj2')
	mkdirSync(proj, { recursive: true })
	w.cli(['setup', '--agents', join(proj, 'CLAUDE.md')])
	assert.ok(readFileSync(join(proj, 'CLAUDE.md'), 'utf8').startsWith('<!-- myind-chats:start -->'))
	const g = w.cli(['setup', '--gemini'])
	assert.equal(g.code, 0, g.err)
	const gemini = join(w.env.HOME, '.gemini', 'GEMINI.md')
	assert.ok(readFileSync(gemini, 'utf8').includes('myind-chats'))
	assert.match(w.cli(['doctor']).out, /GEMINI.md has the myind-chats block/)
	w.cli(['setup', '--gemini', '--remove'])
	w.cli(['setup', '--agents', join(proj, 'CLAUDE.md'), '--remove'])
	assert.ok(!existsSync(gemini) && !existsSync(join(proj, 'CLAUDE.md')), 'files it created are removed again')
})

test('doctor reports a block whose CLI path no longer exists, and the Claude Code plugin state', () => {
	const proj = join(w.root, 'proj3')
	mkdirSync(proj, { recursive: true })
	writeFileSync(join(proj, 'AGENTS.md'), '<!-- myind-chats:start -->\nrun node "/nowhere/myind-chats.mjs" today\n<!-- myind-chats:end -->\n')
	const d = w.cli(['doctor'], { extraEnv: {} })
	assert.doesNotMatch(d.out, /proj3/, 'a project it never wrote and is not the cwd is not scanned')
	const r = spawnSync(process.execPath, [CLI, 'doctor'], { cwd: proj, env: w.env, encoding: 'utf8' })
	assert.match(r.stdout, /FIX  instructions: .*proj3\/AGENTS.md points at a myind-chats that no longer exists/)
	assert.equal(r.status, 1)
	// Claude Code: an old myind without the chats skill, then one with it
	const plug = join(w.env.HOME, '.claude', 'plugins')
	const old = join(w.root, 'cache', 'myind', '0.5.0')
	const cur = join(w.root, 'cache', 'myind', '0.7.0')
	mkdirSync(old, { recursive: true })
	mkdirSync(join(cur, 'skills', 'chats'), { recursive: true })
	writeFileSync(join(cur, 'skills', 'chats', 'SKILL.md'), '---\nname: chats\n---\n')
	mkdirSync(plug, { recursive: true })
	const install = (path, version) => writeFileSync(join(plug, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'myind@myind': [{ scope: 'user', installPath: path, version }] } }))
	install(old, '0.5.0')
	assert.match(w.cli(['doctor']).out, /FIX  Claude Code: myind 0.5.0 is installed but has no chats skill/)
	install(cur, '0.7.0')
	assert.match(w.cli(['doctor']).out, /ok   Claude Code: myind 0.7.0 plugin with the chats skill and hooks/)
})
