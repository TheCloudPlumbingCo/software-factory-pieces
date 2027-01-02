import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose'

import type { AllowedWorkflows } from './AllowedWorkflows'
import type { PendingResearch, PendingResearchStore } from './PendingResearch'
import type { MintWorkflowToken, WorkflowTokenKind } from './WorkflowTokens'

export const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com'
const GITHUB_JWKS_URL = `${GITHUB_OIDC_ISSUER}/.well-known/jwks`

/** Checks signature, issuer, audience and exp/nbf of a GitHub OIDC token; throws when any fails. */
export type OidcVerifier = (jwt: string) => Promise<JWTPayload>

/**
 * @param audience - the value the runner asked for; the token's `aud` must equal it
 * @param keys - GitHub's JWKS by default (cached and refetched by jose); tests pass a local set
 */
export const makeOidcVerifier = (
	audience: string,
	keys: JWTVerifyGetKey = createRemoteJWKSet(new URL(GITHUB_JWKS_URL)),
): OidcVerifier => {
	return async (jwt) => {
		const { payload } = await jwtVerify(jwt, keys, { issuer: GITHUB_OIDC_ISSUER, audience, algorithms: ['RS256'] })
		return payload
	}
}

export interface OidcProxyOptions {
	readonly verify: OidcVerifier
	readonly store: PendingResearchStore
	/** Gives the allowed `job_workflow_ref` values; one must equal the claim exactly. When it throws, the run is refused. */
	readonly allowedWorkflows: AllowedWorkflows
	/** Makes the GitHub tokens a workflow asks for at `token/read` and `token/publish`. */
	readonly mintToken: MintWorkflowToken
	/** Posts a comment on the issue the run belongs to. */
	readonly comment: (run: PendingResearch, markdown: string) => Promise<void>
	readonly now?: () => number
	/** Where the reason for a refusal goes; never a token. */
	readonly warn?: (reason: string) => void
}

const unauthorized = () => new Response('Unauthorized', { status: 401 })

type Route = { readonly deliveryId: string } & (
	| { readonly action: 'complete' | 'fail' }
	| { readonly action: 'token'; readonly kind: WorkflowTokenKind }
)

const parsePath = (url: string): Route | undefined => {
	const match = /^\/research-session\/([^/]+)\/(?:(complete|fail)|token\/(read|publish))\/?$/.exec(new URL(url).pathname)
	if (match === null) return undefined
	try {
		const deliveryId = decodeURIComponent(match[1]!)
		return match[3] === undefined
			? { deliveryId, action: match[2] as 'complete' | 'fail' }
			: { deliveryId, action: 'token', kind: match[3] as WorkflowTokenKind }
	} catch {
		return undefined
	}
}

/** GitHub refuses a comment over 65,536 characters. */
const MAX_COMMENT = 60_000

/** The `markdown` a workflow sends with `fail`; a general sentence when the body is not usable. */
const failureText = async (request: Request): Promise<string> => {
	const body = (await request.json().catch(() => null)) as { readonly markdown?: unknown } | null
	const markdown = body?.markdown
	return typeof markdown === 'string' && markdown.trim() !== '' ? markdown.slice(0, MAX_COMMENT) : 'The research run failed.'
}

/**
 * `POST research-session/{deliveryId}/{token/read|token/publish|complete|fail}`: the calls of a workflow run. The run
 * proves itself with a GitHub OIDC token on every call. Every refusal is the same bare 401 (the reason goes to `warn`)
 * and leaves the record alone. `complete` and `fail` end the run and delete the record; otherwise it expires.
 */
export const oidcProxy =
	(options: OidcProxyOptions) =>
	async (request: Request): Promise<Response> => {
		const warn = options.warn ?? (() => {})
		const now = options.now ?? Date.now
		const refuse = (reason: string) => (warn(reason), unauthorized())
		const route = parsePath(request.url)
		if (route === undefined || request.method !== 'POST') return new Response('Not found', { status: 404 })
		const { deliveryId } = route
		const header = request.headers.get('authorization')
		const jwt = header !== null && /^Bearer\s+\S+$/i.test(header) ? header.split(/\s+/)[1]! : undefined
		if (jwt === undefined) return refuse('missing bearer token')

		let claims: JWTPayload
		try {
			claims = await options.verify(jwt)
		} catch (error) {
			// jose error names the failed check and never carries the token.
			return refuse(`token rejected: ${error instanceof Error ? error.name : 'unknown'}`)
		}
		let pending
		try {
			pending = await options.store.peek(deliveryId, now())
		} catch {
			return refuse('pending store unavailable')
		}
		if (pending === undefined) return refuse('unknown or expired delivery')
		if (typeof claims.repository_id !== 'string' || claims.repository_id !== pending.repositoryId) {
			return refuse('repository_id mismatch')
		}
		const workflowRef = claims.job_workflow_ref
		let allowed: ReadonlyArray<string>
		try {
			allowed = await options.allowedWorkflows(pending)
		} catch (error) {
			return refuse(`allowed workflows unavailable: ${error instanceof Error ? error.message : 'unknown'}`)
		}
		if (typeof workflowRef !== 'string' || !allowed.includes(workflowRef)) {
			// GitHub signed this value. It is not a secret, and it shows which entry is missing.
			return refuse(`job_workflow_ref not allowed: ${String(workflowRef)}`)
		}

		if (route.action === 'token') {
			// The record stays: the workflow asks for both tokens, and `complete` or `fail` ends it.
			try {
				const { token } = await options.mintToken(route.kind, pending)
				return new Response(JSON.stringify({ token }), { status: 200, headers: { 'content-type': 'application/json' } })
			} catch (error) {
				// GitHub's message can name a permission; it never holds a token.
				warn(`token not issued: ${error instanceof Error ? error.message : 'unknown'}`)
				return new Response('Token not issued', { status: 502 })
			}
		}
		// `complete` posts nothing: the workflow has already put its findings on the issue.
		if (route.action === 'fail') {
			try {
				await options.comment(pending, await failureText(request))
			} catch (error) {
				warn(`failure not reported: ${error instanceof Error ? error.message : 'unknown'}`)
				return new Response('Comment not posted', { status: 502 })
			}
		}
		await options.store.take(deliveryId).catch(() => warn('record not deleted; it expires'))
		return new Response(null, { status: 204 })
	}
