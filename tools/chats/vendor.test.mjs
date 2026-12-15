// The extension's pure modules, copied into the plugin, import in Node and are unchanged copies.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { CHATS } from './helpers.mjs'

const VENDOR = join(CHATS, 'vendor')
const source = JSON.parse(readFileSync(join(VENDOR, 'SOURCE.json'), 'utf8'))
const bodyOf = (text) => text.slice(text.indexOf('\n') + 1)

test('every vendored module imports in Node, db.js included (IndexedDB is opened only when called)', async () => {
	const graph = await import(join(VENDOR, 'graph.js'))
	const importers = await import(join(VENDOR, 'importers.js'))
	const sessions = await import(join(VENDOR, 'sessions.js'))
	const db = await import(join(VENDOR, 'db.js'))
	const secrets = await import(join(VENDOR, 'secrets.js'))
	assert.equal(typeof graph.buildGraph, 'function')
	assert.equal(typeof importers.parseCodexCli, 'function')
	assert.equal(typeof importers.parseClaudeCode, 'function')
	assert.equal(typeof sessions.resumeCommand, 'function')
	assert.equal(db.providerOf({ url: 'https://chatgpt.com/c/1' }), 'chatgpt')
	assert.equal(db.providerLabel('meta'), 'Meta AI')
	assert.equal(secrets.redactText('key sk-proj-Abcdefghijklmnopqrstuvwxyz123456').count, 1)
})

test('each copy is the extension file at the recorded commit, with only the header line added', () => {
	assert.match(source.commit, /^[0-9a-f]{40}$/)
	for (const [file, hash] of Object.entries(source.files)) {
		const text = readFileSync(join(VENDOR, file), 'utf8')
		assert.match(text.split('\n')[0], new RegExp(`^// VENDORED: copied unchanged from ai-chat-organizer/${file.replace('.', '\\.')} at commit ${source.commit.slice(0, 7)}`))
		assert.equal(createHash('sha256').update(bodyOf(text)).digest('hex'), hash, `${file} was edited here`)
	}
})

test('drift: when the extension checkout is next to this one, say which files changed since the copy', (t) => {
	const ext = process.env.AICO_REPO || join(CHATS, '..', '..', '..', '..', '..', 'ai-chat-organizer')
	if (!existsSync(join(ext, 'graph.js'))) return t.skip('extension checkout not here')
	const drift = Object.entries(source.files).filter(([f, h]) => createHash('sha256').update(readFileSync(join(ext, f), 'utf8')).digest('hex') !== h)
	if (drift.length) t.diagnostic(`changed in the extension since ${source.commit.slice(0, 7)}: ${drift.map(([f]) => f).join(', ')} (copy again)`)
})
