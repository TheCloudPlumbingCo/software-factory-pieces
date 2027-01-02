import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

const pkg = join(import.meta.dirname, '..')
const repoRoot = join(pkg, '../../..')

let root: string
let client: string

const write = (path: string, text: string) => {
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, text)
}
const skill = (folder: string) => write(join(folder, 'SKILL.md'), '---\nname: x\ndescription: x\n---\n')

/** Stands in for `npx skills install`: makes a folder for each skill in the lock file of the current folder. */
const FAKE_NPX = `#!/usr/bin/env bash
for name in $(jq -r '.skills | keys[]' skills-lock.json); do
  mkdir -p ".agents/skills/$name" && echo x > ".agents/skills/$name/SKILL.md"
done
`

const remoteRepo = (name: string, skills: ReadonlyArray<string> = []) => {
	const repo = join(root, `remote/acme/${name}.git`)
	write(join(repo, 'README.md'), name)
	for (const path of skills) skill(join(repo, path))
	for (const args of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'first']]) {
		const git = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args]
		expect(spawnSync('git', git, { cwd: repo }).status).toBe(0)
	}
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'open-workspace-'))
	client = join(root, 'client')
	write(join(root, 'bin/npx'), FAKE_NPX)
	chmodSync(join(root, 'bin/npx'), 0o755)
	remoteRepo('api', ['.claude/skills/deploy'])
	remoteRepo('infra', ['.agents/skills/deploy'])
	write(join(client, 'AGENTS.md'), 'rules for people who edit this repo')
})

const open = (repos: unknown, env: Record<string, string> = {}) => {
	write(join(client, 'workspaces/shop/workspace.json'), JSON.stringify({ name: 'shop', repos }))
	const result = spawnSync('bash', [join(pkg, 'open-workspace.sh')], {
		cwd: client,
		env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: root, CLONE_BASE: join(root, 'remote'), WORKSPACE: 'shop', ...env },
		encoding: 'utf8',
	})
	return { code: result.status, out: result.stdout + result.stderr }
}

describe('open-workspace.sh', () => {
	it('clones exactly the listed repos and keeps their commit', () => {
		expect(open(['acme/api'])).toMatchObject({ code: 0 })
		expect(readdirSync(join(client, 'repos'))).toEqual(['api'])
		expect(readFileSync(join(client, 'repos/api/.git/HEAD'), 'utf8')).toMatch(/^[0-9a-f]{40}\n$/)
	})

	it("puts the client's guide first and the factory's rules last, without the repo's own rules", () => {
		write(join(client, 'workspaces/shop/AGENTS.md'), '# Workspace: shop\n')
		expect(open(['acme/api']).code).toBe(0)
		const guide = readFileSync(join(client, 'AGENTS.md'), 'utf8')
		expect(guide).toMatch(/^# Workspace: shop\n\n# Rules for a remote run\n/)
		expect(guide).not.toContain('people who edit')
	})

	it('works without a guide', () => {
		expect(open(['acme/api']).code).toBe(0)
		expect(readFileSync(join(client, 'AGENTS.md'), 'utf8')).toMatch(/^# Rules for a remote run\n/)
	})

	it('links every skill where Claude Code looks, also two repo skills with one name', () => {
		write(join(client, 'skills-lock.json'), JSON.stringify({ skills: { 'threat-review': {} } }))
		expect(open(['acme/api', 'acme/infra']).code).toBe(0)
		const links = readdirSync(join(client, '.claude/skills')).sort()
		expect(links).toEqual(['api--deploy', 'infra--deploy', 'rpi', 'threat-review'])
		for (const name of links) {
			expect(lstatSync(join(client, '.claude/skills', name)).isSymbolicLink()).toBe(true)
			expect(existsSync(join(client, '.claude/skills', name, 'SKILL.md'))).toBe(true)
		}
	})

	it.each(['.agents/skills/rpi', '.claude/skills/rpi'])("refuses a client skill at %s, a factory name", (path) => {
		skill(join(client, path))
		expect(open(['acme/api'])).toMatchObject({ code: 1, out: expect.stringContaining("'rpi' belongs to the factory") })
	})

	it("refuses a client lock file with a factory skill", () => {
		write(join(client, 'skills-lock.json'), JSON.stringify({ skills: { rpi: {} } }))
		expect(open(['acme/api'])).toMatchObject({ code: 1, out: expect.stringContaining("'rpi' belongs to the factory") })
	})

	it('refuses a client flow, because nothing reads it yet', () => {
		write(join(client, 'workspaces/shop/flow.yml'), 'phases: {}\n')
		expect(open(['acme/api'])).toMatchObject({ code: 1, out: expect.stringContaining('not supported yet') })
	})

	it.each([
		['no workspace', ['acme/api'], '', 'not a valid workspace id'],
		['a path as the workspace', ['acme/api'], '../shop', 'not a valid workspace id'],
		['an unknown workspace', ['acme/api'], 'other', "no workspace 'other'"],
		['an empty list', [], 'shop', 'owner/name'],
		['a repo that is not owner/name', ['acme/../api'], 'shop', 'owner/name'],
		['two repos with one folder name', ['acme/api', 'other/api'], 'shop', 'same name'],
		['a repo it cannot clone', ['acme/missing'], 'shop', 'Could not clone acme/missing'],
	])('stops on %s', (_name, repos, WORKSPACE, message) => {
		expect(open(repos, { WORKSPACE })).toMatchObject({ code: 1, out: expect.stringContaining(message) })
	})
})

describe('check-skills.sh', () => {
	const check = (log: string) => {
		skill(join(client, '.claude/skills/rpi'))
		write(join(root, 'agent.log'), log)
		return spawnSync('bash', [join(pkg, 'check-skills.sh'), join(root, 'agent.log')], { cwd: client, encoding: 'utf8' }).status
	}
	const init = (skills: ReadonlyArray<string>) => `noise\n${JSON.stringify({ type: 'system', subtype: 'init', skills })}\n`

	it('passes when Claude found the skill', () => expect(check(init(['loop', 'rpi']))).toBe(0))
	it('fails when Claude did not find it', () => expect(check(init(['loop']))).toBe(1))
	it('fails when the log has no list', () => expect(check('noise\n')).toBe(1))
})

describe('the shared workflow', () => {
	const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8')

	it('runs the steps of the research phase in flows/default.yml, in that order', () => {
		const phase = /\n  research:\n([\s\S]*?)\n  design:\n/.exec(read('flows/default.yml'))?.[1] ?? ''
		const steps = [...phase.matchAll(/uses: rpi\/(\S+)/g)].map((match) => match[1])
		const prompt = read('.github/workflows/research.md').split('\n# Research\n')[1] ?? ''
		expect(steps).toEqual(['create-research-questions', 'create-research'])
		expect([...prompt.matchAll(/\(`(create-[a-z-]+)`\)/g)].map((match) => match[1])).toEqual(steps)
	})

	it('has its prompt in the lock file, because the caller has no research.md', () => {
		const prompt = read('.github/workflows/research.md').split('\n# Research\n')[1] ?? ''
		const line = prompt.split('\n').find((text) => text.includes('Read `AGENTS.md`')) ?? ''
		expect(line).not.toBe('')
		expect(read('.github/workflows/research.lock.yml')).toContain(line)
	})

	it('gives the right to push to one job only, and that job has no agent', () => {
		const jobs = read('.github/workflows/research.lock.yml').split(/\n(?=  [a-z_]+:\n)/)
		const pushing = jobs.filter((job) => /\n      contents: write/.test(job))
		expect(pushing.map((job) => job.trim().split(':')[0])).toEqual(['save_documents'])
		expect(pushing[0]).not.toContain('claude-code')
	})

	it('gets every permission it needs from the example caller', () => {
		const needed = new Set<string>()
		for (const block of read('.github/workflows/research.lock.yml').matchAll(/\n    permissions:\n((?:      .*\n)+)/g)) {
			for (const line of (block[1] ?? '').matchAll(/^\s+([a-z-]+): (read|write)/gm)) needed.add(`${line[1]}: ${line[2]}`)
		}
		const granted = read('examples/workspace/.github/workflows/factory.yml')
		expect(needed.size).toBeGreaterThan(0)
		for (const permission of needed) {
			const [name] = permission.split(':')
			expect(granted.includes(permission) || granted.includes(`${name}: write`), permission).toBe(true)
		}
	})
})
