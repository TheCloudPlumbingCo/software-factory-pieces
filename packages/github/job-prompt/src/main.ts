/**
 * Prints the prompt of one job. Run it at the root of a workspace repo: `node main.ts <flow file>`.
 * Node 22.18 or later runs this file without a build. `yq` is on GitHub's Ubuntu runners.
 *
 *   env: WORKSPACE, PHASE, JOB, ISSUE, and optionally ADDITIONAL
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { type Flow, renderJobPrompt } from './renderJobPrompt.ts'

const setting = (name: string): string => {
	const value = process.env[name]
	if (value === undefined || value === '') throw new Error(`${name} is not set.`)
	return value
}

try {
	const flowFile = process.argv[2]
	if (flowFile === undefined) throw new Error('Give the flow file.')
	const workspace = setting('WORKSPACE')
	if (!/^[a-z0-9][a-z0-9-]*$/.test(workspace)) throw new Error('WORKSPACE is not a valid workspace id.')
	process.stdout.write(
		renderJobPrompt(readFileSync(new URL('../job.md', import.meta.url), 'utf8'), {
			flow: JSON.parse(execFileSync('yq', ['-o=json', '.', flowFile], { encoding: 'utf8' })) as Flow,
			phase: setting('PHASE'),
			job: setting('JOB'),
			workspace: {
				name: workspace,
				repos: (JSON.parse(readFileSync(`workspaces/${workspace}/workspace.json`, 'utf8')) as { repos: string[] }).repos,
			},
			issue: Number(setting('ISSUE')),
			additional: process.env.ADDITIONAL,
		}),
	)
} catch (error) {
	console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
	process.exitCode = 1
}
