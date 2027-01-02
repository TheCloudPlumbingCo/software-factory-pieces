import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import { makeComment } from '../src/comment.ts'
import { readResearchFolder } from '../src/folder.ts'
import { body, Q1, REPOS, SHA, top, write, writeDocuments } from './fixtures.ts'

let folder: string
beforeEach(() => {
	folder = join(mkdtempSync(join(tmpdir(), 'folder-')), 'issue-7')
	writeDocuments(folder)
})
const errors = () => readResearchFolder(folder, REPOS).errors.join('\n')

describe('readResearchFolder', () => {
	it('accepts a complete folder', () => {
		expect(readResearchFolder(folder, REPOS)).toMatchObject({ errors: [], questionsName: '02-research-questions-retries.md', research: { name: '03-research-retries.md' } })
	})

	it('names a repo that the research did not search', () => {
		writeDocuments(folder, top('research', ['api']) + body())
		expect(errors()).toContain("'infra' is in the workspace but not in 'repos'")
	})

	it('accepts owner/name, and refuses a short commit', () => {
		writeDocuments(folder, top('research', ['acme/api', 'infra']) + body())
		expect(errors()).toBe('')
		writeDocuments(folder, top('research').replace(SHA, 'abc1234') + body())
		expect(errors()).toContain("the 'sha' of 'api' must be the full commit")
	})

	it('refuses a missing and a second research document', () => {
		write(join(folder, '04-research-again.md'), top('research') + body())
		expect(errors()).toContain("exactly one document with 'type: research'. It has 2")
		rmSync(join(folder, '04-research-again.md'))
		rmSync(join(folder, '03-research-retries.md'))
		expect(errors()).toContain('It has 0')
	})

	it('refuses a link and a file that is not Markdown', () => {
		symlinkSync('/etc/hosts', join(folder, '09-link.md'))
		write(join(folder, 'run.sh'), 'x')
		expect(errors()).toContain("'09-link.md' is not a Markdown file")
		expect(errors()).toContain("'run.sh' is not a Markdown file")
	})

	it('says so when the folder does not exist', () => {
		expect(readResearchFolder(join(folder, 'no'), REPOS).errors).toEqual([expect.stringContaining('does not exist')])
	})
})

describe('makeComment', () => {
	const comment = (questions: string, summary?: string) => {
		writeDocuments(folder, top('research') + body({ questions, ...(summary === undefined ? {} : { summary }) }))
		const result = readResearchFolder(folder, REPOS)
		if (!('research' in result)) throw new Error(result.errors.join())
		return makeComment({ folder: result, folderUrl: 'https://x/blob/c1', runUrl: 'https://x/run', command: '@bot /research --ws shop' })
	}

	it('has the summary, the open questions and links to one commit', () => {
		expect(comment(Q1)).toBe(
			[
				'### Research is ready',
				'The delay is set in `api`.',
				'**Open questions**',
				'- **Q1.** Which profile does `prod` use?\n  - Why: It is not in the repositories.',
				'To answer, comment `@bot /research --ws shop Q1: <your answer>`.',
				'Documents: [research](https://x/blob/c1/03-research-retries.md) · [research questions](https://x/blob/c1/02-research-questions-retries.md) · [run](https://x/run)',
			].join('\n\n'),
		)
	})

	it('leaves out an answered question', () => {
		expect(comment(`${Q1}- Answer: mysql\n`)).toContain('There are no open questions.')
	})

	it('does not notify people, hide text or load a picture', () => {
		const text = comment(Q1, 'Ask @everyone <!-- hidden --> ![x](https://evil/x.png)')
		expect(text).not.toContain('@everyone')
		expect(text).not.toContain('<!--')
		expect(text).not.toContain('![')
	})
})
