import type { RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { toString } from 'mdast-util-to-string'
import { parseDocument } from 'yaml'

/** A question for a person. Every document has them in one `## Open Questions` section; see "Record Open Questions" in the rpi skill. */
export interface Question {
	readonly id: string
	readonly question: string
	readonly why: string
	readonly options?: ReadonlyArray<string>
	readonly recommendation?: string
	/** `null` until a person answers. */
	readonly answer: string | null
}

/** What programs read from a document. The Markdown is the source; `withMetadata` copies this to the top of the file. */
export interface Metadata {
	readonly summary: string
	readonly questions: ReadonlyArray<Question>
}

export type Reading = { readonly errors: ReadonlyArray<string>; readonly metadata?: undefined } | { readonly errors: readonly []; readonly metadata: Metadata }

const MAX_SUMMARY = 1000
const FIELDS = ['Why', 'Options', 'Recommendation', 'Answer'] as const

const split = (text: string) => {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text)
	return match === null ? undefined : { top: match[1]!, body: match[2]! }
}

/** The values at the top of a document, or the reason that they cannot be read. */
export const readTop = (text: string): { readonly values: Readonly<Record<string, unknown>> } | { readonly error: string } => {
	const parts = split(text)
	if (parts === undefined) return { error: "The file must start with metadata between two '---' lines." }
	const yaml = parseDocument(parts.top)
	if (yaml.errors.length > 0) return { error: `The metadata is not valid YAML: ${yaml.errors[0]!.message.split('\n')[0]}` }
	const values: unknown = yaml.toJS()
	if (typeof values !== 'object' || values === null || Array.isArray(values)) return { error: 'The metadata must be a list of names and values.' }
	return { values: values as Record<string, unknown> }
}

/** Read the summary and the open questions. Each error says how to correct the document, because the agent reads it. */
export const readDocument = (text: string): Reading => {
	const body = split(text)?.body ?? text
	const nodes = fromMarkdown(body).children
	const errors: Array<string> = []

	/** The Markdown of some nodes on one line, with its code marks. */
	const source = (children: ReadonlyArray<RootContent>): string =>
		children.length === 0 ? '' : body.slice(children[0]!.position!.start.offset, children.at(-1)!.position!.end.offset).replace(/\s+/g, ' ').trim()

	const section = (name: string): ReadonlyArray<RootContent> | undefined => {
		const starts = nodes.flatMap((node, index) => (node.type === 'heading' && node.depth === 2 && toString(node) === name ? [index] : []))
		if (starts.length !== 1) {
			errors.push(`The document needs exactly one '## ${name}' heading. It has ${starts.length}.`)
			return undefined
		}
		const end = nodes.findIndex((node, index) => index > starts[0]! && node.type === 'heading' && node.depth <= 2)
		return nodes.slice(starts[0]! + 1, end === -1 ? undefined : end)
	}

	const first = section('Summary')?.[0]
	const summary = first?.type === 'paragraph' ? source([first]) : ''
	if (summary === '') errors.push("'## Summary' must start with one short paragraph that gives the answer.")
	if (summary.length > MAX_SUMMARY) errors.push(`The first paragraph of '## Summary' has ${summary.length} characters. The limit is ${MAX_SUMMARY}.`)

	const questions: Array<{ id: string; question: string; fields: Map<string, string> }> = []
	const content = section('Open Questions') ?? []
	const none = content.length === 1 && toString(content[0]!) === 'None.'
	if (content.length === 0 && errors.every((error) => !error.includes('Open Questions'))) errors.push("'## Open Questions' is empty. Write 'None.' when there are no questions.")
	for (const node of none ? [] : content) {
		if (node.type === 'heading' && node.depth === 3) {
			const match = /^(Q[1-9]\d*)\. (.+)$/.exec(source(node.children))
			if (match === null) errors.push(`Open Questions: write the heading '${toString(node)}' as '### Q1. <question>'.`)
			else if (questions.some(({ id }) => id === match[1])) errors.push(`Open Questions: ${match[1]} is there two times.`)
			else questions.push({ id: match[1]!, question: match[2]!, fields: new Map() })
			continue
		}
		const current = questions.at(-1)
		if (node.type !== 'list' || current === undefined) {
			errors.push(`Open Questions: cannot read '${toString(node).slice(0, 60)}'. Use '### Q1. <question>' and '- Why: <reason>'.`)
			continue
		}
		for (const item of node.children) {
			const match = new RegExp(`^(${FIELDS.join('|')}): (.+)$`).exec(source(item.children))
			if (match === null || item.children.length !== 1) errors.push(`${current.id}: cannot read '${toString(item).slice(0, 60)}'. Use one line that starts with ${FIELDS.map((field) => `'- ${field}:'`).join(', ')}.`)
			else if (current.fields.has(match[1]!)) errors.push(`${current.id}: '- ${match[1]}:' is there two times.`)
			else current.fields.set(match[1]!, match[2]!)
		}
	}
	for (const { id, fields } of questions) if (!fields.has('Why')) errors.push(`${id}: add a '- Why:' line.`)
	if (errors.length > 0) return { errors }

	return {
		errors: [],
		metadata: {
			summary,
			questions: questions.map(({ id, question, fields }) => ({
				id,
				question,
				why: fields.get('Why')!,
				...(fields.has('Options') ? { options: fields.get('Options')!.split('|').map((option) => option.trim()) } : {}),
				...(fields.has('Recommendation') ? { recommendation: fields.get('Recommendation')! } : {}),
				answer: fields.get('Answer') ?? null,
			})),
		},
	}
}

/** The same document with the metadata at the top. Other values at the top stay. */
export const withMetadata = (text: string, metadata: Metadata): string => {
	const { top, body } = split(text)!
	const yaml = parseDocument(top)
	yaml.set('summary', metadata.summary)
	yaml.set('questions', yaml.createNode(metadata.questions))
	return `---\n${yaml.toString({ lineWidth: 0 }).trimEnd()}\n---\n${body}`
}
