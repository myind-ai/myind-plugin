#!/usr/bin/env node
// myind-chats: the owner's AI chats (backed up by the Chat Organiser extension to a private GitHub repository) for
// Claude Code and Codex. Node 22.18+, no npm packages, no AI calls, no token stored: git and gh use the owner's login.
// Writes (save, keep, drop) commit in the local clone only; they push only with --push, which needs the owner's word.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { label, when } from './lib/chats.mjs'
import { cloneOrPull, currentClone, dbFile, headOf, repoIsPrivate, resolveRepo, run, writeState } from './lib/config.mjs'
import { dbState, unavailable } from './lib/index-db.mjs'
import { KINDS, parseInput, readInsights, save, setStatus, STATUSES } from './lib/insights.mjs'
import { analyse, ask, graph, related, search, show, today } from './lib/read.mjs'
import { hasCodexBlock, setupCodex } from './lib/setup.mjs'
import { ensureIndex, openStore, UserError } from './lib/store.mjs'

export const CLI = fileURLToPath(import.meta.url)
const BOOL = new Set(['json', 'full', 'force', 'today', 'push', 'dry-run', 'remove', 'codex', 'no-skill', 'offline', 'quiet', 'help', 'reindex'])

export function parseArgs(argv) {
	const pos = []
	const o = {}
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]
		if (a === '-') pos.push(a)
		else if (a.startsWith('--')) {
			const [k, v] = a.slice(2).split(/=(.*)/s)
			if (v !== undefined) o[k] = v
			else if (BOOL.has(k)) o[k] = true
			else o[k] = argv[++i]
		} else if (a === '-h') o.help = true
		else pos.push(a)
	}
	return { pos, o }
}

const HELP = `myind-chats: your AI chats (from the Chat Organiser extension's private repo), for Claude Code and Codex

  sync [--repo owner/ai-chats] [--force] [--reindex]   clone or pull (at most every 10 min), rebuild the index when HEAD moved
  doctor                                   check Node, sqlite, git, gh, the repo, the clone and the index
  today [--provider meta] [--since 2d]     chats updated today (or since)
  search "words" [--provider] [--since] [--topic] [--limit 10]
  show <id> [--tail 40] [--full]           one chat as Markdown, secrets hidden
  related <id>                             chats sharing distinctive words, and insights citing it
  graph [<id> | topic:x | #tag | folder:x] the neighbourhood as text (--json for tools)
  ask "question"                           context pack: the best 3–6 chats, trimmed to what matters, with ids
  analyse <id>… | --today [--provider]     analysis pack: chats + existing insights + the insight template
  save <file | ->  [--dry-run]             check and save insights as drafts (commit in the local clone)
  keep <insight-id>… / drop <insight-id>…  the owner's decision (commit in the local clone)
  insights [--kind lesson] [--chat <id>] [--status draft]
  setup --codex [--remove] [--no-skill]    add/remove the instructions in ~/.codex/AGENTS.md (+ a Codex skill)

  Every command: --json for JSON. Ids: the full id, the 8-character short id, or the start of the provider's id.
  save/keep/drop never push unless --push is given (and only to a private repository).`

function sync(o) {
	const repo = resolveRepo(o.repo)
	if (!repo) throw new UserError('Which repository? myind-chats sync --repo <owner>/ai-chats   (gh is not signed in, so it could not be guessed)')
	const t0 = Date.now()
	if (o.repo) writeState({ repo })
	const r = cloneOrPull(repo, { force: !!o.force })
	if (r.error) throw new UserError(r.error)
	const t1 = Date.now()
	const ix = ensureIndex(r.dir, { force: !!o.reindex })
	const store = openStore({ pull: false })
	const rows = store.index.rows()
	store.index.close()
	const counts = {}
	for (const x of rows) counts[x.provider] = (counts[x.provider] || 0) + 1
	const insights = readInsights(r.dir)
	const json = { repo, dir: r.dir, head: headOf(r.dir), cloned: !!r.cloned, pulled: !!r.pulled, gitMs: t1 - t0, index: ix, chats: rows.length, providers: counts, insights: insights.length, drafts: insights.filter((x) => x.status === 'draft').length }
	const text = [
		`${r.cloned ? 'cloned' : r.pulled ? 'pulled' : 'up to date (pulled under 10 min ago; --force to pull now)'} ${repo} in ${((t1 - t0) / 1000).toFixed(1)} s · HEAD ${json.head.slice(0, 7)}`,
		`${rows.length.toLocaleString('en')} chats: ${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${label(p)} ${n}`).join(', ')}`,
		ix.rebuilt ? `index rebuilt in ${(ix.ms / 1000).toFixed(1)} s` : ix.state === 'unavailable' ? `no index (${unavailable()}); commands scan the files` : ix.busy ? 'index: another rebuild is running' : 'index already fresh',
		`insights: ${insights.length} (${json.drafts} draft${json.drafts === 1 ? '' : 's'} waiting)`,
	].join('\n')
	return { text, json }
}

function doctor() {
	const rows = []
	const add = (ok, what, fix = '') => rows.push({ ok, what, fix })
	const [maj, min] = process.versions.node.split('.').map(Number)
	add(maj > 22 || (maj === 22 && min >= 18), `node ${process.versions.node} (needs 22.18+)`, 'install Node 22.18 or newer')
	const why = unavailable()
	add(!why, why ? `index: ${why}` : 'node:sqlite with FTS5', 'newer Node; commands still work by scanning files')
	const g = run('git', ['--version'], { timeout: 5000 })
	add(g.ok, g.ok ? g.out : 'git missing', 'install git')
	const gh = run('gh', ['auth', 'status'], { timeout: 10_000 })
	add(gh.ok, gh.ok ? 'gh signed in' : 'gh not signed in', 'gh auth login')
	const clone = currentClone()
	const repo = clone?.repo ?? resolveRepo()
	if (repo) {
		const p = repoIsPrivate(repo)
		add(p === true, p === true ? `${repo} reachable, private` : p === false ? `${repo} is PUBLIC` : `${repo} not reachable`, p === false ? 'make the repository private' : 'check the name: myind-chats sync --repo owner/ai-chats')
	} else add(false, 'no repository chosen', 'myind-chats sync --repo owner/ai-chats')
	if (clone) {
		const head = headOf(clone.dir)
		add(!!head, `clone ${clone.dir} at ${head.slice(0, 7)}, last pull ${clone.lastPull ? when(clone.lastPull) : 'never'}`, 'myind-chats sync --force')
		const st = dbState(dbFile(), { head, dir: clone.dir })
		add(st.state === 'fresh', `index ${st.state}${st.chats ? ` (${st.chats} chats, built ${when(st.builtAt)})` : ''}`, 'myind-chats sync')
	} else add(false, 'no clone yet', 'myind-chats sync')
	add(true, hasCodexBlock() ? 'Codex: AGENTS.md has the myind-chats block' : 'Codex: not set up (optional: myind-chats setup --codex)')
	const text = rows.map((r) => `${r.ok ? 'ok  ' : 'FIX '} ${r.what}${r.ok || !r.fix ? '' : `\n      → ${r.fix}`}`).join('\n')
	return { text, json: { ok: rows.every((r) => r.ok), checks: rows }, code: rows.every((r) => r.ok) ? 0 : 1 }
}

function listInsights(store, o) {
	let all = readInsights(store.dir)
	if (o.kind && !KINDS.includes(o.kind)) throw new UserError(`--kind is one of ${KINDS.join(', ')}`)
	if (o.status && !STATUSES.includes(o.status)) throw new UserError(`--status is one of ${STATUSES.join(', ')}`)
	const chat = o.chat ? store.resolve(o.chat).id : null
	all = all.filter((x) => (!o.kind || x.kind === o.kind) && (o.status ? x.status === o.status : x.status !== 'dropped') && (!chat || (x.sources ?? []).some((s) => s.chat === chat)))
	const text = all.length ? all.map((x) => `${x.id}  ${x.kind.padEnd(8)}  ${x.status.padEnd(7)}  ${x.title}\n      from ${(x.sources ?? []).map((s) => `${s.provider}:${String(s.title).slice(0, 40)}`).join(' · ')}`).join('\n') : 'No insights yet.'
	return { text, json: { insights: all.map(({ path, ...x }) => x) } }
}

function readInput(arg) {
	if (!arg) throw new UserError('save needs a file or - (stdin)')
	try {
		return arg === '-' ? readFileSync(0, 'utf8') : readFileSync(arg, 'utf8')
	} catch (e) {
		throw new UserError(`cannot read ${arg === '-' ? 'stdin' : arg}: ${e.code ?? e.message}`)
	}
}

function saveCmd(store, arg, o) {
	const r = save(store, parseInput(readInput(arg)), { dryRun: !!o['dry-run'], push: !!o.push, agent: o.agent || process.env.MYIND_AGENT, model: o.model })
	const lines = []
	r.results.forEach((x, i) => {
		const name = x.insight ? `${x.insight.id} · ${x.insight.kind} · ${x.insight.title}` : `insight ${i + 1}`
		lines.push(`${x.errors.length ? 'REFUSED' : r.saved.length ? 'saved draft' : 'ok'}  ${name}`)
		for (const e of x.errors) lines.push(`   error: ${e}`)
		for (const w of x.warnings) lines.push(`   warning: ${w}`)
	})
	if (r.refused) lines.push('Nothing was saved: fix the errors and save again.')
	else if (r.saved.length) lines.push(`Committed in the local clone${r.pushed ? ' and pushed' : ' (not pushed; the owner decides when: --push)'}. The owner keeps or drops each: myind-chats keep <id>`)
	else lines.push('Checked only (--dry-run).')
	return { text: lines.join('\n'), json: { saved: r.saved, pushed: r.pushed, refused: r.refused, results: r.results.map((x) => ({ id: x.insight?.id ?? null, errors: x.errors, warnings: x.warnings })) }, code: r.refused ? 1 : 0 }
}

export function main(argv) {
	const { pos, o } = parseArgs(argv)
	const [cmd, ...rest] = pos
	if (!cmd || o.help || cmd === 'help') return { text: HELP }
	if (cmd === 'sync') return sync(o)
	if (cmd === 'doctor') return doctor()
	if (cmd === 'setup') {
		if (!o.codex) throw new UserError('setup --codex [--remove]: Claude Code needs no setup (the plugin brings the skill and hooks)')
		const r = setupCodex(CLI, { remove: !!o.remove, skill: !o['no-skill'] })
		return { text: r.done.join('\n'), json: r }
	}
	const store = openStore({ pull: !o.offline, quiet: !!o.quiet })
	try {
		switch (cmd) {
			case 'today':
				return today(store, o)
			case 'search':
				return search(store, rest.join(' '), o)
			case 'show':
			case 'refer':
				return show(store, rest[0], o)
			case 'related':
				return related(store, rest[0], o)
			case 'graph':
				return graph(store, rest[0], o)
			case 'ask':
				return ask(store, rest.join(' '), o)
			case 'analyse':
			case 'analyze':
				return analyse(store, rest, o)
			case 'save':
				return saveCmd(store, rest[0], o)
			case 'keep':
			case 'drop': {
				if (!rest.length) throw new UserError(`${cmd} <insight-id>…`)
				const r = setStatus(store, rest, cmd === 'keep' ? 'kept' : 'dropped', { push: !!o.push })
				const text = r.changed.length ? `${r.changed.map((x) => `${x.id} → ${x.status}`).join('\n')}\nCommitted in the local clone${r.pushed ? ' and pushed' : ' (not pushed: --push)'}.` : 'Nothing changed.'
				return { text, json: { changed: r.changed.map(({ path, ...x }) => x), pushed: r.pushed } }
			}
			case 'insights':
				return listInsights(store, o)
			default:
				throw new UserError(`Unknown command "${cmd}".\n\n${HELP}`)
		}
	} finally {
		store.index.close()
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === (await import('node:fs')).realpathSync(process.argv[1])) {
	const { o } = parseArgs(process.argv.slice(2))
	try {
		const r = main(process.argv.slice(2))
		process.stdout.write(`${o.json ? JSON.stringify(r.json ?? { text: r.text }, null, 2) : r.text}\n`)
		process.exitCode = r.code ?? 0
	} catch (e) {
		if (o.json) process.stdout.write(`${JSON.stringify({ error: e.message })}\n`)
		else process.stderr.write(`myind-chats: ${e instanceof UserError ? e.message : e.stack}\n`)
		process.exitCode = e instanceof UserError ? 2 : 1
	}
}

