import { createSign } from 'node:crypto'

/** The GitHub App credentials the broker signs in with. */
export interface AppCredentials {
	readonly appId: string
	/** The App's PEM private key. Literal `\n` sequences are turned into newlines, as Key Vault values often hold them. */
	readonly privateKey: string
	readonly apiOrigin?: string
}

const base64url = (input: Buffer | string) => Buffer.from(input).toString('base64url')

/** A short-lived JWT that proves we are the App. GitHub allows at most 10 minutes. */
export const appJwt = (credentials: AppCredentials, nowMs: number): string => {
	const nowSeconds = Math.floor(nowMs / 1000)
	const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
	const payload = base64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 9 * 60, iss: credentials.appId }))
	const key = credentials.privateKey.replace(/\\n/g, '\n')
	const signature = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(key)
	return `${header}.${payload}.${base64url(signature)}`
}

export const githubHeaders = (token: string) => ({
	accept: 'application/vnd.github+json',
	authorization: `Bearer ${token}`,
	'x-github-api-version': '2022-11-28',
	'user-agent': 'software-factory-broker',
})

/** What GitHub answers to an installation token request: the token and the permissions it holds. */
export interface InstallationToken {
	readonly token: string
	readonly permissions?: Readonly<Record<string, string>>
}

/**
 * Get an installation token for the App. Without `permissions` the token has every permission the App holds on the
 * installation. With `permissions` the token is narrowed to those, such as
 * `{ organization_projects: 'write' }`; GitHub answers 422 when the App does not hold one of them.
 *
 * @param fetchImpl - the HTTP function; tests pass a fake
 */
export const installationToken = async (
	credentials: AppCredentials,
	installationId: number,
	options: {
		readonly permissions?: Readonly<Record<string, string>>
		/** Repository names (not owner/name) the token may reach. Without it the token reaches every repo of the installation. */
		readonly repositories?: ReadonlyArray<string>
		readonly fetchImpl?: typeof fetch
		readonly nowMs?: number
	} = {},
): Promise<InstallationToken> => {
	const fetchImpl = options.fetchImpl ?? fetch
	const origin = credentials.apiOrigin ?? 'https://api.github.com'
	const narrowed = options.permissions !== undefined || options.repositories !== undefined
	const tokenResponse = await fetchImpl(`${origin}/app/installations/${installationId}/access_tokens`, {
		method: 'POST',
		headers: narrowed
			? { ...githubHeaders(appJwt(credentials, options.nowMs ?? Date.now())), 'content-type': 'application/json' }
			: githubHeaders(appJwt(credentials, options.nowMs ?? Date.now())),
		...(narrowed
			? {
					body: JSON.stringify({
						...(options.permissions === undefined ? {} : { permissions: options.permissions }),
						...(options.repositories === undefined ? {} : { repositories: options.repositories }),
					}),
				}
			: {}),
	})
	if (!tokenResponse.ok) {
		throw new Error(`GitHub installation token request failed: ${tokenResponse.status} ${await tokenResponse.text()}`)
	}
	return (await tokenResponse.json()) as InstallationToken
}

/** What the broker does in the repository a comment came from. Each method throws with GitHub's status when it fails. */
export interface GithubRepo {
	/** True when the user has write access or higher. */
	readonly canWrite: (login: string) => Promise<boolean>
	readonly react: (commentId: number, content: 'eyes' | '-1') => Promise<void>
	readonly comment: (issueNumber: number, markdown: string) => Promise<void>
	readonly dispatch: (eventType: string, clientPayload: Readonly<Record<string, unknown>>) => Promise<void>
}

/** The dispatch needs Contents write. A comment needs Issues write, or Pull requests write on a pull request. */
const REPO_PERMISSIONS = { contents: 'write', issues: 'write', pull_requests: 'write' } as const

/**
 * Sign in to one repository. The token reaches only that repository and lasts at most 1 hour.
 *
 * @param fetchImpl - the HTTP function; tests pass a fake
 */
export const githubRepo = async (
	credentials: AppCredentials,
	target: { readonly installationId: number; readonly owner: string; readonly repository: string },
	fetchImpl: typeof fetch = fetch,
): Promise<GithubRepo> => {
	const { token } = await installationToken(credentials, target.installationId, {
		permissions: REPO_PERMISSIONS,
		repositories: [target.repository],
		fetchImpl,
	})
	const base = `${credentials.apiOrigin ?? 'https://api.github.com'}/repos/${target.owner}/${target.repository}`
	const fail = async (path: string, response: Response) =>
		new Error(`GitHub answered ${response.status} for ${path}: ${(await response.text()).slice(0, 300)}`)
	const post = async (path: string, body: unknown) => {
		const response = await fetchImpl(`${base}${path}`, {
			method: 'POST',
			headers: { ...githubHeaders(token), 'content-type': 'application/json' },
			body: JSON.stringify(body),
		})
		if (!response.ok) throw await fail(path, response)
	}
	return {
		canWrite: async (login) => {
			const path = `/collaborators/${encodeURIComponent(login)}/permission`
			const response = await fetchImpl(`${base}${path}`, { headers: githubHeaders(token) })
			if (response.status === 404) return false
			if (!response.ok) throw await fail(path, response)
			// GitHub reports the maintain role as `write` here, and triage as `read`.
			const { permission } = (await response.json()) as { readonly permission?: string }
			return permission === 'admin' || permission === 'write'
		},
		react: (commentId, content) => post(`/issues/comments/${commentId}/reactions`, { content }),
		comment: (issueNumber, markdown) => post(`/issues/${issueNumber}/comments`, { body: markdown }),
		dispatch: (eventType, clientPayload) => post('/dispatches', { event_type: eventType, client_payload: clientPayload }),
	}
}
