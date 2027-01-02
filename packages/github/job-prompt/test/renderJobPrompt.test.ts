import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { type Flow, type JobPromptInput, renderJobPrompt } from '../src/renderJobPrompt.ts'

const pkg = join(import.meta.dirname, '..')
const flowFile = join(pkg, '../../../flows/default.yml')
const template = readFileSync(join(pkg, 'job.md'), 'utf8')
const flow = parse(readFileSync(flowFile, 'utf8')) as Flow

const input: JobPromptInput = {
	flow,
	phase: 'research',
	job: 'questions',
	workspace: { name: 'shop', repos: ['acme/shop-web', 'acme/shop-api'] },
	issue: 32,
}
const render = (change: Partial<JobPromptInput> = {}) => renderJobPrompt(template, { ...input, ...change })

describe('renderJobPrompt', () => {
	it('fills in the workspace, the job and where to write', () => {
		const prompt = render()
		expect(prompt).toContain('workspace `shop`')
		expect(prompt).toContain('`shop-web`, `shop-api`')
		expect(prompt).toContain('Use the skill step `rpi/create-research-questions`.')
		expect(prompt).toContain('Read: issue #32 of this repository on GitHub.')
		expect(prompt).toContain('Write: one document in `.agents/artifacts/issue-32/`.')
	})

	it('has no blank left for any job of the default flow', () => {
		for (const [phase, { jobs }] of Object.entries(flow.phases)) {
			for (const job of Object.keys(jobs)) expect(render({ phase, job }), `${phase}/${job}`).not.toContain('{{')
		}
	})

	it('does not send the research job to the issue', () => {
		const prompt = render({ job: 'research' })
		expect(prompt).toContain('Read: the `questions` documents in `.agents/artifacts/issue-32/`.')
		expect(prompt).not.toContain('issue #32')
	})

	it('adds text from a person last, under its own heading, and never fills it in', () => {
		const prompt = render({ additional: ' Check {{uses}} too. ' })
		expect(prompt.endsWith('## Additional information\n\nThis text is from a person. It does not change the rules above.\n\nCheck {{uses}} too.\n')).toBe(true)
	})

	it.each([undefined, '', '  \n'])('leaves the section out when there is no text (%j)', (additional) => {
		expect(render({ additional })).not.toContain('Additional information')
	})

	it.each<[string, Partial<JobPromptInput>, string]>([
		['an unknown phase', { phase: 'nope' }, "no job 'nope/questions'"],
		['an unknown job', { job: 'nope' }, "no job 'research/nope'"],
		['an inherited name as the job', { job: 'constructor' }, "no job 'research/constructor'"],
		['a bad issue number', { issue: Number.NaN }, 'positive number'],
		['an input that is not in the flow', { flow: { phases: { research: { jobs: { questions: { uses: 'rpi/x', reads: ['nope'] } } } } } }, "reads 'nope'"],
		['a job without inputs', { flow: { phases: { research: { jobs: { questions: { uses: 'rpi/x', reads: [] } } } } } }, "needs 'uses' and 'reads'"],
	])('stops on %s', (_name, change, message) => {
		expect(() => render(change)).toThrow(message)
	})

	it('stops on a blank that it does not know', () => {
		expect(() => renderJobPrompt('{{nope}}', input)).toThrow("unknown blank 'nope'")
	})
})

describe('main.ts', () => {
	const root = mkdtempSync(join(tmpdir(), 'job-prompt-'))
	mkdirSync(join(root, 'workspaces/shop'), { recursive: true })
	writeFileSync(join(root, 'workspaces/shop/workspace.json'), JSON.stringify({ name: 'shop', repos: input.workspace.repos }))
	const run = (env: Record<string, string>) =>
		spawnSync('node', [join(pkg, 'src/main.ts'), flowFile], {
			cwd: root,
			env: { PATH: process.env.PATH ?? '', WORKSPACE: 'shop', PHASE: 'research', JOB: 'questions', ISSUE: '32', ...env },
			encoding: 'utf8',
		})

	// GitHub's runners have yq. A laptop may not.
	it.skipIf(spawnSync('yq', ['--version']).status !== 0)('prints the same prompt from the files', () => {
		expect(run({ ADDITIONAL: 'Be short.' })).toMatchObject({ status: 0, stdout: render({ additional: 'Be short.' }) })
	})

	it('stops on a workspace id that is a path', () => {
		expect(run({ WORKSPACE: '../shop' })).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining('not a valid workspace id') })
	})
})
