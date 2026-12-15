// The heartbeat: aico/index/heartbeat.json in the owner's private repository, written only in a commit that is being
// pushed (--push). The extension reads it to show "Linked: myind-chats pushed 3 min ago from <device>". It holds counts
// and link states only: no chat text, no titles, no paths, no tokens.
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInsights, writeJson } from './insights.mjs'
import { links } from './links.mjs'
import { localStatus } from './local.mjs'

export const HEARTBEAT = 'aico/index/heartbeat.json'
export const HEARTBEAT_SCHEMA = 'aico.heartbeat/1'

export function pluginVersion() {
	try {
		const here = dirname(fileURLToPath(import.meta.url))
		return JSON.parse(readFileSync(join(here, '..', '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).version || ''
	} catch {
		return ''
	}
}

/** The heartbeat object (pure apart from reading counts). */
export function heartbeatOf(store, now = Date.now()) {
	const insights = readInsights(store.dir)
	const l = links()
	return {
		schema: HEARTBEAT_SCHEMA,
		agent: 'myind-chats',
		version: pluginVersion(),
		device: (process.env.MYIND_DEVICE || hostname().split('.')[0] || 'this computer').slice(0, 60),
		at: new Date(now).toISOString(),
		chats: store.index.rows().length,
		localOnly: localStatus().local,
		insights: insights.length,
		drafts: insights.filter((x) => x.status === 'draft').length,
		links: { claudeCode: l.claudeCode.state, codex: l.codex.state, agentsFiles: l.agents.filter((a) => a.present).length },
	}
}

/** Writes the heartbeat into the clone and returns its path (relative to the clone). */
export function writeHeartbeat(store) {
	writeJson(store.dir, HEARTBEAT, heartbeatOf(store))
	return HEARTBEAT
}

/** The heartbeat in the clone (last pushed from any computer), or null. */
export function readHeartbeat(dir) {
	try {
		const j = JSON.parse(readFileSync(join(dir, HEARTBEAT), 'utf8'))
		return j?.schema === HEARTBEAT_SCHEMA ? j : null
	} catch {
		return null
	}
}
