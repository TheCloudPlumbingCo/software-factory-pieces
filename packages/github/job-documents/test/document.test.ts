import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { readDocument, readTop, withMetadata } from '../src/document.ts'
import { body, Q1, top } from './fixtures.ts'

const read = (input: Parameters<typeof body>[0]) => readDocument(top('research') + body(input))

describe('readDocument', () => {
	it('reads the first paragraph and the questions, with their code marks', () => {
		expect(read({})).toEqual({
			errors: [],
			metadata: {
				summary: 'The delay is set in `api`.',
				questions: [{ id: 'Q1', question: 'Which profile does `prod` use?', why: 'It is not in the repositories.', answer: null }],
			},
		})
	})

	it('reads a choice and its answer', () => {
		const questions = `${Q1}- Options: No | Yes\n- Recommendation: Yes, it is simpler.\n- Answer: Yes: both.\n`
		expect(read({ questions }).metadata?.questions[0]).toMatchObject({ options: ['No', 'Yes'], recommendation: 'Yes, it is simpler.', answer: 'Yes: both.' })
	})

	it('accepts a document without questions', () => expect(read({ questions: 'None.\n' }).metadata?.questions).toEqual([]))

	it('reads a value that continues on the next line', () => {
		expect(read({ questions: '### Q1. Which?\n\n- Why: It is not\n  in the code.\n' }).metadata?.questions[0]?.why).toBe('It is not in the code.')
	})

	it.each([
		['a question without a reason', { questions: '### Q1. Which?\n' }, "Q1: add a '- Why:' line."],
		['a question without a number', { questions: '### Which?\n\n- Why: x\n' }, "'### Q1. <question>'"],
		['a number used twice', { questions: Q1 + '\n' + Q1 }, 'Q1 is there two times'],
		['a free list', { questions: '1. Which?\n' }, "cannot read 'Which?'"],
		['an unknown field', { questions: `${Q1}- Status: open\n` }, "cannot read 'Status: open'"],
		['a list under a field', { questions: '### Q1. Which?\n\n- Why: x\n  - more\n' }, 'Q1: cannot read'],
		['an empty section', { questions: '' }, "Write 'None.'"],
		['a summary that is a list', { summary: '- one' }, 'one short paragraph'],
		['a long summary', { summary: 'x'.repeat(1001) }, 'The limit is 1000'],
	])('refuses %s', (_name, input, message) => {
		expect(read(input).errors.join('\n')).toContain(message)
	})

	it.each(['Summary', 'Open Questions'])("refuses a document without '## %s', and with two", (name) => {
		const text = body()
		expect(readDocument(text.replace(`## ${name}`, '## Other')).errors.join()).toContain(`exactly one '## ${name}' heading. It has 0`)
		expect(readDocument(`${text}\n## ${name}\n\nNone.\n`).errors.join()).toContain('It has 2')
	})

	it('does not read a heading inside a code block', () => {
		expect(read({ summary: 'Short.\n\n```md\n## Open Questions\n```' }).errors).toEqual([])
	})
})

describe('withMetadata', () => {
	const text = top('research') + body({ summary: 'One: "two" # three' })
	const once = withMetadata(text, readDocument(text).metadata!)

	it('adds the fields, and keeps the other values and the text', () => {
		const result = readTop(once)
		expect(result).toMatchObject({ values: { type: 'research', topic: 'Retries: how they work', summary: 'One: "two" # three', questions: [{ id: 'Q1', answer: null }] } })
		expect(once.endsWith(body({ summary: 'One: "two" # three' }))).toBe(true)
	})

	it('gives the same file the second time', () => expect(withMetadata(once, readDocument(once).metadata!)).toBe(once))
})

describe('readTop', () => {
	it.each([
		['no metadata', '# Title\n', "two '---' lines"],
		['broken YAML', '---\ntopic: a: b\n---\n', 'not valid YAML'],
		['a list', '---\n- a\n---\n', 'names and values'],
	])('refuses %s', (_name, text, message) => expect(readTop(text)).toEqual({ error: expect.stringContaining(message) }))
})

describe('the templates of the rpi skill that a run installs', () => {
	const lock = JSON.parse(readFileSync(join(import.meta.dirname, '../../open-workspace/skills-lock.json'), 'utf8'))
	const { source, commit, skillPath } = lock.skills.rpi
	const base = `https://raw.githubusercontent.com/${source}/${commit}/${skillPath.replace('SKILL.md', 'references')}`

	// They are in another repository. This fails when a new version of the skill does not fit this check.
	it.each(['create-research', 'iterate-research'])('%s fits the check when it is filled in', async (step) => {
		const response = await fetch(`${base}/${step}/references/research_template.md`)
		expect(response.status).toBe(200)
		const filled = (await response.text())
			.replace(/^---\n[\s\S]*?\n---\n/, top('research'))
			.replace(/^<Use the format.*>\n\n/m, '')
			.replace(/<([^>\n]+)>/g, '$1')
		const { errors, metadata } = readDocument(filled)
		expect(errors).toEqual([])
		expect(metadata?.questions).toMatchObject([{ id: 'Q1', answer: null }])
	}, 20_000)
})
