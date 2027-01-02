import { githubHeaders, installationToken, type AppCredentials } from './GithubApp'
import type { PendingResearch } from './PendingResearch'

/**
 * The `job_workflow_ref` values that may ask for tokens and report. It throws when the list cannot be read; the caller
 * must then refuse. A list from another place, such as Azure App Configuration, can have the same shape.
 */
export type AllowedWorkflows = (pending: PendingResearch) => Promise<ReadonlyArray<string>>

/** Where the list is: a file on one branch, tag or commit of a GitHub repository. */
export interface GithubFile {
	readonly owner: string
	readonly repository: string
	readonly path: string
	readonly ref: string
}

/** Read `owner/repository/path/to/file@ref`. It throws on anything else, so a bad setting stops the broker at the start. */
export const parseGithubFile = (value: string): GithubFile => {
	const match = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._/-]+)@([A-Za-z0-9._/-]+)$/.exec(value)
	if (match === null || match[3]!.split('/').some((part) => part === '' || part === '.' || part === '..')) {
		throw new Error('ALLOWED_WORKFLOWS_FILE is not owner/repository/path@ref')
	}
	return { owner: match[1]!, repository: match[2]!, path: match[3]!, ref: match[4]! }
}

const WORKFLOW_REF = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml@[A-Za-z0-9._/-]+$/

/** The file is `{ "workflows": ["owner/repo/.github/workflows/file.yml@ref"] }`. One bad entry makes the whole file invalid. */
export const parseAllowedWorkflows = (text: string): ReadonlyArray<string> => {
	let workflows: unknown
	try {
		workflows = (JSON.parse(text) as { readonly workflows?: unknown } | null)?.workflows
	} catch {
		throw new Error('the allowed workflows file is not valid JSON')
	}
	if (!Array.isArray(workflows) || !workflows.every((entry) => typeof entry === 'string' && WORKFLOW_REF.test(entry))) {
		throw new Error("the allowed workflows file needs a 'workflows' list of owner/repo/.github/workflows/file.yml@ref")
	}
	return workflows as ReadonlyArray<string>
}

/**
 * Read the list from GitHub on each call, so a merged change counts at once. The token reaches only the repository of the
 * file. It comes from the run's installation, so that repository and the workspace repository need the same owner.
 *
 * @param fetchImpl - the HTTP function; tests pass a fake
 */
export const makeGithubAllowedWorkflows =
	(credentials: AppCredentials, file: GithubFile, fetchImpl: typeof fetch = fetch): AllowedWorkflows =>
	async (pending) => {
		const { token } = await installationToken(credentials, Number(pending.installationId), {
			permissions: { contents: 'read' },
			repositories: [file.repository],
			fetchImpl,
		})
		const origin = credentials.apiOrigin ?? 'https://api.github.com'
		const response = await fetchImpl(
			`${origin}/repos/${file.owner}/${file.repository}/contents/${file.path}?ref=${encodeURIComponent(file.ref)}`,
			{ headers: { ...githubHeaders(token), accept: 'application/vnd.github.raw+json' } },
		)
		if (!response.ok) throw new Error(`the allowed workflows file answered ${response.status}`)
		return parseAllowedWorkflows(await response.text())
	}
