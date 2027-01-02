import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const SHA = 'a'.repeat(40)
export const REPOS = ['acme/api', 'acme/infra']

export const top = (type: string, repos: ReadonlyArray<string> = ['api', 'infra']) =>
	`---\ntype: ${type}\ntopic: "Retries: how they work"\nrepos:\n${repos.map((repo) => `  - identifier: ${repo}\n    sha: ${SHA}\n`).join('')}---\n`

export const Q1 = '### Q1. Which profile does `prod` use?\n\n- Why: It is not in the repositories.\n'

export const body = ({ summary = 'The delay is set in `api`.', questions = Q1 } = {}) =>
	`\n# Research: Retries\n\n## Summary\n\n${summary}\n\nMore detail.\n\n## Detailed Findings\n\nFree text.\n\n### Any heading\n\n## Open Questions\n\n${questions}`

export const write = (path: string, text: string) => {
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, text)
}

/** A complete task directory. */
export const writeDocuments = (folder: string, research = top('research') + body()) => {
	write(join(folder, '01-request-retries.md'), `${top('request', [])}\nThe request.\n`.replace('repos:\n', ''))
	write(join(folder, '02-research-questions-retries.md'), `${top('research-questions')}\n## Questions\n\n1. Where?\n`)
	write(join(folder, '03-research-retries.md'), research)
}
