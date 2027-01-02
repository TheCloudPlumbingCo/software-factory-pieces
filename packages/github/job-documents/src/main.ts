/**
 * The command that the shared workflow runs, as bundle/main.mjs. The bundle needs only Node, so a run installs nothing.
 *
 *   check   <folder> <workspace.json>   print the errors. It exits 0, because the agent must read them.
 *   finish  <folder> <workspace.json>   stop on an error, or write the metadata at the top of the research document
 *   comment <folder> <workspace.json>   print the comment. env: FOLDER_URL, RUN_URL, COMMAND
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeComment } from './comment.ts'
import { withMetadata } from './document.ts'
import { readResearchFolder } from './folder.ts'

const [command, folder = '', workspaceFile = ''] = process.argv.slice(2)
const setting = (name: string): string => {
	const value = process.env[name]
	if (value === undefined || value === '') throw new Error(`${name} is not set.`)
	return value
}

try {
	const { repos } = JSON.parse(readFileSync(workspaceFile, 'utf8')) as { readonly repos: ReadonlyArray<string> }
	const result = readResearchFolder(folder, repos)
	if (command === 'check') {
		console.log(result.errors.length === 0 ? 'No errors.' : `Correct these errors, then call check_result again:\n${result.errors.map((error) => `- ${error}`).join('\n')}`)
	} else if (!('research' in result)) {
		for (const error of result.errors) console.error(`::error::${error}`)
		process.exitCode = 1
	} else if (command === 'finish') {
		writeFileSync(join(folder, result.research.name), withMetadata(result.research.text, result.research.metadata))
	} else if (command === 'comment') {
		console.log(makeComment({ folder: result, folderUrl: setting('FOLDER_URL'), runUrl: setting('RUN_URL'), command: setting('COMMAND') }))
	} else throw new Error(`There is no command '${command}'.`)
} catch (error) {
	console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
	process.exitCode = 1
}
