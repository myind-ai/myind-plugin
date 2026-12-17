#!/usr/bin/env node
// Copies the extension's pure modules into plugins/myind/scripts/chats/vendor and records each file's sha256 and the
// commit in SOURCE.json (vendor.test.mjs checks both). Run: node tools/chats/vendor.mjs <ai-chat-organizer checkout>
// The checkout must be clean for these files, so the recorded commit really holds them.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const FILES = ['graph.js', 'importers.js', 'importers-agents.js', 'sessions.js', 'db.js', 'categories.js', 'files.js', 'secrets.js', 'retrieval.js', 'ai-context.js']
const ext = process.argv[2]
if (!ext) throw new Error('usage: node tools/chats/vendor.mjs <ai-chat-organizer checkout>')
const git = (...a) => execFileSync('git', ['-C', ext, ...a], { encoding: 'utf8' }).trim()
const dirty = git('status', '--porcelain', '--', ...FILES)
if (dirty) throw new Error(`these files have uncommitted changes in ${ext}:\n${dirty}`)
const commit = git('rev-parse', 'HEAD')
const VENDOR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'myind', 'scripts', 'chats', 'vendor')
const files = {}
for (const f of FILES) {
	const text = readFileSync(join(ext, f), 'utf8')
	writeFileSync(join(VENDOR, f), `// VENDORED: copied unchanged from ai-chat-organizer/${f} at commit ${commit.slice(0, 7)}. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).\n${text}`)
	files[f] = createHash('sha256').update(text).digest('hex')
}
writeFileSync(join(VENDOR, 'SOURCE.json'), `${JSON.stringify({ repo: 'ai-chat-organizer', commit, files }, null, 2)}\n`)
console.log(`vendored ${FILES.length} files at ${commit.slice(0, 7)}`)
