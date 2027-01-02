import type { ResearchFolder } from './folder.ts'

export interface CommentInput {
	readonly folder: ResearchFolder
	/** The page of the saved folder at one commit. The links open exactly that version. */
	readonly folderUrl: string
	readonly runUrl: string
	/** How a person answers, such as `@my-app /research --ws shop`. */
	readonly command: string
}

/** Text from an agent must not notify people, hide text or load pictures. */
const safe = (text: string) => text.replaceAll('@', '@\u200b').replaceAll('<!--', '&lt;!--').replaceAll('![', '[')

/** The comment on the issue. It says only what is in the metadata; the details stay in the document. */
export const makeComment = ({ folder, folderUrl, runUrl, command }: CommentInput): string => {
	const { summary, questions } = folder.research.metadata
	const open = questions.filter(({ answer }) => answer === null)
	const list = open.map(({ id, question, why, options, recommendation }) =>
		[
			`- **${id}.** ${safe(question)}`,
			`  - Why: ${safe(why)}`,
			...(options === undefined ? [] : [`  - Options: ${safe(options.join(' | '))}`]),
			...(recommendation === undefined ? [] : [`  - Recommendation: ${safe(recommendation)}`]),
		].join('\n'),
	)
	return [
		'### Research is ready',
		safe(summary),
		...(open.length === 0 ? ['There are no open questions.'] : ['**Open questions**', list.join('\n'), `To answer, comment \`${command} ${open[0]!.id}: <your answer>\`.`]),
		`Documents: [research](${folderUrl}/${folder.research.name}) · [research questions](${folderUrl}/${folder.questionsName}) · [run](${runUrl})`,
	].join('\n\n')
}
