import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { type Metadata, readDocument, readTop } from './document.ts'

export interface ResearchFolder {
	readonly research: { readonly name: string; readonly text: string; readonly metadata: Metadata }
	readonly questionsName: string
}

const MAX_BYTES = 1_000_000

/**
 * Check the documents of the research phase.
 *
 * @param repos - the `repos` of workspace.json, as owner/name. The research must list each one as read.
 */
export const readResearchFolder = (folder: string, repos: ReadonlyArray<string>): { readonly errors: ReadonlyArray<string> } | ({ readonly errors: readonly [] } & ResearchFolder) => {
	let names: ReadonlyArray<string>
	try {
		if (!lstatSync(folder).isDirectory()) throw new Error()
		names = readdirSync(folder).sort()
	} catch {
		return { errors: ['The task directory does not exist. Write the documents there.'] }
	}
	const errors: Array<string> = []
	const documents: Array<{ name: string; text: string; type: unknown; values: Readonly<Record<string, unknown>> }> = []
	for (const name of names) {
		const stat = lstatSync(join(folder, name))
		// A link could point at a file of the runner. Nothing may read or save it.
		if (!stat.isFile() || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(name)) errors.push(`'${name}' is not a Markdown file. Remove it from the task directory.`)
		else if (stat.size > MAX_BYTES) errors.push(`${name}: the file is larger than 1 MB.`)
		else {
			const text = readFileSync(join(folder, name), 'utf8')
			const top = readTop(text)
			if ('error' in top) errors.push(`${name}: ${top.error}`)
			else documents.push({ name, text, type: top.values.type, values: top.values })
		}
	}
	const only = (type: string) => {
		const found = documents.filter((document) => document.type === type)
		if (found.length !== 1) errors.push(`The task directory needs exactly one document with 'type: ${type}'. It has ${found.length}.`)
		return found.length === 1 ? found[0] : undefined
	}
	const questions = only('research-questions')
	const research = only('research')
	if (research === undefined) return { errors }

	const listed = Array.isArray(research.values.repos) ? (research.values.repos as ReadonlyArray<{ identifier?: unknown; sha?: unknown } | null>) : []
	for (const repo of repos) {
		const short = repo.split('/').at(-1)!
		const entry = listed.find((item) => String(item?.identifier).split('/').at(-1) === short)
		if (entry === undefined || entry === null) errors.push(`${research.name}: '${short}' is in the workspace but not in 'repos' at the top. Search it, then add it with its commit.`)
		else if (!/^[0-9a-f]{40}$/.test(String(entry.sha))) errors.push(`${research.name}: the 'sha' of '${short}' must be the full commit in repos/${short}/.git/HEAD.`)
	}
	const reading = readDocument(research.text)
	errors.push(...reading.errors.map((error) => `${research.name}: ${error}`))
	if (errors.length > 0 || reading.metadata === undefined || questions === undefined) return { errors }
	return { errors: [], research: { name: research.name, text: research.text, metadata: reading.metadata }, questionsName: questions.name }
}
