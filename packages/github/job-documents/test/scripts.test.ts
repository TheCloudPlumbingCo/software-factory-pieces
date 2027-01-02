import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import { body, Q1, REPOS, top, write, writeDocuments } from './fixtures.ts'

const pkg = join(import.meta.dirname, '..')
const TASK = '.agents/artifacts/issue-7'

let root: string
let remote: string
const env = (extra: Record<string, string> = {}) => ({
	PATH: `${join(root, 'bin')}:${process.env.PATH}`,
	HOME: root,
	GIT_CONFIG_NOSYSTEM: '1',
	ISSUE: '7',
	WORKSPACE: 'shop',
	BOT: 'my-app[bot]',
	RUN_URL: 'https://x/run/1',
	REPO_URL: 'https://x/acme/shop-workspace',
	FACTORY_SHA: 'f'.repeat(40),
	GITHUB_REPOSITORY: 'acme/shop-workspace',
	GITHUB_TOKEN: 'token',
	GH_AW_DETECTION_CONCLUSION: 'success',
	GH_AW_AGENT_OUTPUT: join(root, 'agent_output.json'),
	GITHUB_OUTPUT: join(root, 'output'),
	RETRY_SECONDS: '0',
	...extra,
})
const git = (cwd: string, ...args: ReadonlyArray<string>) => {
	const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', env: env() })
	expect(result.stderr + result.stdout, args.join(' ')).toSatisfy(() => result.status === 0)
	return result.stdout.trim()
}
const run = (script: string, cwd: string, args: ReadonlyArray<string> = [], extra = {}) => {
	const result = spawnSync('bash', [join(pkg, script), ...args], { cwd, env: env(extra), encoding: 'utf8' })
	return { code: result.status, out: result.stdout + result.stderr, last: result.stdout.trim().split('\n').at(-1) ?? '' }
}
const checkout = (name: string) => {
	git(root, 'clone', '-q', '--depth', '1', `file://${remote}`, name)
	return join(root, name)
}
const files = (ref: string) => git(remote, 'ls-tree', '-r', '--name-only', ref).split('\n')

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), 'scripts-')))
	remote = join(root, 'remote/acme/shop-workspace.git')
	const seed = join(root, 'seed')
	write(join(seed, 'workspaces/shop/workspace.json'), JSON.stringify({ repos: REPOS }))
	write(join(seed, '.gitignore'), '.agents/\n')
	git(root, 'init', '-q', '-b', 'main', seed)
	git(seed, 'add', '.')
	git(seed, 'commit', '-qm', 'first')
	git(root, 'clone', '-q', '--bare', seed, remote)
	write(join(root, 'agent_output.json'), JSON.stringify({ items: [{ type: 'save_documents', change: 'Found the\n\ndelay' }] }))
	write(join(root, 'bin/gh'), `#!/usr/bin/env bash\ncp "\${@: -1}" "${root}/comment.md"\necho https://x/comment\n`)
	chmodSync(join(root, 'bin/gh'), 0o755)
})

describe('publish-documents.sh', () => {
	const publish = (name: string, extra = {}) => {
		writeDocuments(join(root, 'docs'))
		return run('publish-documents.sh', checkout(name), [join(root, 'docs')], extra)
	}

	it('saves the documents on the branch of the issue, and links to that commit', () => {
		expect(publish('a')).toMatchObject({ code: 0, out: expect.stringContaining('Saved as') })
		expect(readFileSync(join(root, 'output'), 'utf8')).toBe('url=https://x/comment\n')
		expect(files('issue-7').filter((file) => file.startsWith(TASK))).toHaveLength(3)
		expect(files('main').some((file) => file.startsWith('.agents'))).toBe(false)
		expect(git(remote, 'log', '-1', '--format=%B', 'issue-7')).toBe(`research: issue #7\n\nFound the delay\n\nRun: https://x/run/1\nFactory: ${'f'.repeat(40)}`)
		expect(git(remote, 'show', `issue-7:${TASK}/03-research-retries.md`)).toMatch(/summary: The delay is set in `api`\.\nquestions:\n {2}- id: Q1\n/)
		const comment = readFileSync(join(root, 'comment.md'), 'utf8')
		expect(comment).toContain(`https://x/acme/shop-workspace/blob/${git(remote, 'rev-parse', 'issue-7')}/${TASK}/03-research-retries.md`)
		expect(comment).toContain('`@my-app /research --ws shop Q1: <your answer>`')
	})

	it.each(['warning', 'failure', ''])("saves nothing when the threat check says '%s'", (GH_AW_DETECTION_CONCLUSION) => {
		expect(publish('a', { GH_AW_DETECTION_CONCLUSION })).toMatchObject({ code: 1, out: expect.stringContaining('Nothing is saved') })
		expect(git(remote, 'branch', '--list', 'issue-7')).toBe('')
		expect(existsSync(join(root, 'comment.md'))).toBe(false)
	})

	it('saves nothing when a document is not correct', () => {
		writeDocuments(join(root, 'docs'), top('research') + body({ questions: '### Which?\n' }))
		expect(run('publish-documents.sh', checkout('a'), [join(root, 'docs')])).toMatchObject({ code: 1, out: expect.stringContaining('::error::03-research-retries.md: Open Questions') })
		expect(git(remote, 'branch', '--list', 'issue-7')).toBe('')
	})
})

describe('save-documents.sh', () => {
	it('adds a commit for a second run, and keeps the files of other jobs', () => {
		writeDocuments(join(root, 'docs'))
		const first = run('save-documents.sh', checkout('a'), [join(root, 'docs')]).last
		write(join(root, 'more/04-design.md'), 'design')
		const second = run('save-documents.sh', checkout('b'), [join(root, 'more')]).last
		expect(git(remote, 'rev-parse', 'issue-7', 'issue-7~1')).toBe(`${second}\n${first}`)
		expect(files('issue-7').filter((file) => file.startsWith(TASK))).toHaveLength(4)
	})

	it('makes no commit when nothing changed', () => {
		writeDocuments(join(root, 'docs'))
		const first = run('save-documents.sh', checkout('a'), [join(root, 'docs')])
		expect(run('save-documents.sh', checkout('b'), [join(root, 'docs')])).toMatchObject({ code: 0, last: first.last })
	})

	it('keeps both when two jobs save at the same time', async () => {
		const jobs = ['a', 'b', 'c'].map((name) => {
			write(join(root, `docs-${name}/${name}.md`), name)
			return { cwd: checkout(name), docs: join(root, `docs-${name}`) }
		})
		const codes = await Promise.all(
			jobs.map(({ cwd, docs }) => new Promise((done) => spawn('bash', [join(pkg, 'save-documents.sh'), docs], { cwd, env: env() }).on('close', done))),
		)
		expect(codes).toEqual([0, 0, 0])
		expect(files('issue-7').filter((file) => file.startsWith(TASK))).toEqual(['a', 'b', 'c'].map((name) => `${TASK}/${name}.md`))
	})

	it('fails when it cannot push', () => {
		write(join(remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n')
		chmodSync(join(remote, 'hooks/pre-receive'), 0o755)
		writeDocuments(join(root, 'docs'))
		expect(run('save-documents.sh', checkout('a'), [join(root, 'docs')])).toMatchObject({ code: 1, out: expect.stringContaining('Could not push') })
	})
})

describe('restore-documents.sh', () => {
	const restore = (cwd: string, extra = {}) => run('restore-documents.sh', cwd, [], { CLONE_BASE: `file://${join(root, 'remote')}`, ...extra })

	it('gets the documents of the last run', () => {
		writeDocuments(join(root, 'docs'))
		run('save-documents.sh', checkout('a'), [join(root, 'docs')])
		const next = checkout('b')
		expect(restore(next).code).toBe(0)
		expect(readdirSync(join(next, TASK))).toHaveLength(3)
		expect(git(next, 'rev-parse', 'HEAD')).toBe(git(remote, 'rev-parse', 'main'))
		expect(readFileSync(join(next, '.git/config'), 'utf8')).not.toContain('extraheader')
	})

	it('makes an empty folder for a new issue', () => {
		const next = checkout('a')
		expect(restore(next)).toMatchObject({ code: 0, last: 'No earlier documents.' })
		expect(readdirSync(join(next, TASK))).toEqual([])
	})

	it('stops when it cannot read the repo, and on a strange issue number', () => {
		const next = checkout('a')
		expect(restore(next, { GITHUB_REPOSITORY: 'acme/missing' })).toMatchObject({ code: 1, out: expect.stringContaining('Could not read') })
		expect(restore(next, { ISSUE: '7/../x' }).code).toBe(1)
	})
})

describe('collect-documents.sh', () => {
	const collect = (cwd: string) => run('collect-documents.sh', cwd, [], { OUT: join(root, 'out') })

	it('copies the documents, and gives the same text to the threat check', () => {
		writeDocuments(join(root, 'work', TASK))
		symlinkSync('/etc/hosts', join(root, 'work', TASK, '09-link.md'))
		expect(collect(join(root, 'work')).code).toBe(0)
		expect(readdirSync(join(root, 'out/agent/documents'))).toHaveLength(3)
		const patch = readFileSync(join(root, 'out/aw-documents.patch'), 'utf8')
		expect(patch.match(/^\+\+\+ b\/.*$/gm)).toHaveLength(3)
		for (const line of body().split('\n').filter(Boolean)) expect(patch).toContain(`\n+${line}\n`)
	})

	it('does not follow a link to another folder', () => {
		writeDocuments(join(root, 'other'))
		write(join(root, 'work/.agents/artifacts/x'), '')
		symlinkSync(join(root, 'other'), join(root, 'work', TASK))
		expect(collect(join(root, 'work'))).toMatchObject({ code: 1, out: expect.stringContaining('is a link') })
	})
})

describe('bundle/main.mjs', () => {
	const main = (...args: ReadonlyArray<string>) => spawnSync('node', [join(pkg, 'bundle/main.mjs'), ...args], { encoding: 'utf8' })

	it('is made from the current source', () => {
		const sources = readdirSync(join(pkg, 'src')).sort().map((name) => `src/${name}`)
		const hash = createHash('sha256')
		for (const path of ['package.json', ...sources]) hash.update(readFileSync(join(pkg, path)))
		expect(readFileSync(join(pkg, 'bundle/main.mjs'), 'utf8').split('\n')[0], 'Run `bun run build`.').toContain(hash.digest('hex'))
	})

	it('tells the agent what to correct, and exits 0 so that the agent can read it', () => {
		const map = join(root, 'seed/workspaces/shop/workspace.json')
		writeDocuments(join(root, 'docs'))
		expect(main('check', join(root, 'docs'), map)).toMatchObject({ status: 0, stdout: 'No errors.\n' })
		writeDocuments(join(root, 'docs'), top('research') + body({ questions: Q1.replace('- Why', '- Because') }))
		expect(main('check', join(root, 'docs'), map)).toMatchObject({ status: 0, stdout: expect.stringMatching(/^Correct these errors[\s\S]*Q1: add a '- Why:' line\./) })
	})
})
