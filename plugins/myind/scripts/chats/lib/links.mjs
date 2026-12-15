// Which agents on this computer can use myind-chats, read from their own files (nothing is changed here):
//   Claude Code  the myind plugin in installed_plugins.json, and whether that version has the chats skill
//   Codex        the myind-chats skill and AGENTS.md block in $CODEX_HOME
//   AGENTS.md    every instructions file `setup --agents` wrote, plus ./AGENTS.md and ~/.gemini/GEMINI.md
// A block whose CLI path no longer exists (the plugin moved or updated) is reported so `setup` can be run again.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readState } from './config.mjs'
import { START, blockCli, codexHome, geminiFile } from './setup.mjs'

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')

/** { state: 'linked' | 'old' | 'not-installed', version, path, why } */
export function claudeCodeLink() {
	let plugins = {}
	try {
		plugins = JSON.parse(readFileSync(join(claudeDir(), 'plugins', 'installed_plugins.json'), 'utf8')).plugins ?? {}
	} catch {
		return { state: 'not-installed', why: 'the myind plugin is not installed in Claude Code' }
	}
	const key = Object.keys(plugins).find((k) => k.startsWith('myind@'))
	const entry = key ? [].concat(plugins[key]).at(-1) : null
	if (!entry) return { state: 'not-installed', why: 'the myind plugin is not installed in Claude Code' }
	const skill = entry.installPath && existsSync(join(entry.installPath, 'skills', 'chats', 'SKILL.md'))
	return skill
		? { state: 'linked', version: entry.version, path: entry.installPath }
		: { state: 'old', version: entry.version, path: entry.installPath, why: `myind ${entry.version} is installed but has no chats skill (update the plugin)` }
}

const fileLink = (file) => {
	const present = (() => {
		try {
			return readFileSync(file, 'utf8').includes(START)
		} catch {
			return false
		}
	})()
	const cli = present ? blockCli(file) : null
	return { file, present, cli, pathOk: !present || !cli || existsSync(cli) }
}

/** { state: 'linked' | 'partial' | 'not-set-up', skill, agents, pathOk } */
export function codexLink() {
	const skillFile = join(codexHome(), 'skills', 'myind-chats', 'SKILL.md')
	const skillCli = blockCli(skillFile)
	const skill = !!skillCli || (existsSync(skillFile) && readFileSync(skillFile, 'utf8').includes('myind-chats'))
	const agents = fileLink(join(codexHome(), 'AGENTS.md'))
	const pathOk = agents.pathOk && (!skillCli || existsSync(skillCli))
	const state = skill && agents.present ? 'linked' : skill || agents.present ? 'partial' : 'not-set-up'
	return { state, skill, skillFile, agents: agents.present, agentsFile: agents.file, pathOk }
}

/** Every instructions file worth checking, with whether it has the block and whether its path still exists. */
export function agentsLinks(cwd = process.cwd()) {
	const files = new Set([...(readState().agentsFiles ?? []), join(cwd, 'AGENTS.md'), geminiFile()])
	files.delete(join(codexHome(), 'AGENTS.md')) // reported under Codex
	return [...files].map(fileLink)
}

export function links(cwd) {
	return { claudeCode: claudeCodeLink(), codex: codexLink(), agents: agentsLinks(cwd) }
}
