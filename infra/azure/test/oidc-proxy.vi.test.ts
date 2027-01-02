import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import { GITHUB_OIDC_ISSUER, makeOidcVerifier, oidcProxy } from '../src/OidcProxy'
import { makeCosmosPendingResearch, makeMemoryPendingResearch, PENDING_TTL_SECONDS, type PendingResearchStore } from '../src/PendingResearch'
import { makeFakeCosmos } from './support/fake-cosmos'

const AUDIENCE = 'https://broker.example'
const WORKFLOW = 'acme/web/.github/workflows/research-broker.yml@refs/heads/main'
const DELIVERY = 'comment-55'
const NOW = 1_800_000_000_000

let privateKey: CryptoKey
let verify: ReturnType<typeof makeOidcVerifier>

beforeAll(async () => {
	const pair = await generateKeyPair('RS256')
	privateKey = pair.privateKey
	verify = makeOidcVerifier(AUDIENCE, createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }] }))
})

interface TokenOptions {
	readonly claims?: JWTPayload
	readonly issuer?: string
	readonly audience?: string
	readonly expiresIn?: number
}

const token = (options: TokenOptions = {}) =>
	new SignJWT({ repository_id: '8', job_workflow_ref: WORKFLOW, ...options.claims })
		.setProtectedHeader({ alg: 'RS256', kid: 'k1' })
		.setIssuer(options.issuer ?? GITHUB_OIDC_ISSUER)
		.setAudience(options.audience ?? AUDIENCE)
		.setIssuedAt()
		.setExpirationTime(options.expiresIn ?? '5m')
		.sign(privateKey)

const pendingRecord = { deliveryId: DELIVERY, repositoryId: '8', installationId: '7', owner: 'acme', repository: 'web', workspace: 'be', issueNumber: 9 }

const setup = async (store: PendingResearchStore = makeMemoryPendingResearch(), commentFails = false) => {
	await store.create({ ...pendingRecord, expiresAt: Date.now() + 60_000 })
	const warnings: Array<string> = []
	const comments: Array<{ issue: number; markdown: string }> = []
	const proxy = oidcProxy({
		verify,
		store,
		comment: async (pending, markdown) => {
			if (commentFails) throw new Error('GitHub answered 500')
			comments.push({ issue: pending.issueNumber, markdown })
		},
		mintToken: async () => ({ token: 'ghs_minted' }),
		allowedWorkflows: async () => ['other/repo/.github/workflows/x.yml@refs/heads/main', WORKFLOW],
		warn: (reason) => void warnings.push(reason),
	})
	return { store, warnings, comments, proxy }
}

const call = (action: string, jwt: string | undefined, options: { id?: string; method?: string; body?: string } = {}) =>
	new Request(`https://broker.example/research-session/${encodeURIComponent(options.id ?? DELIVERY)}/${action}`, {
		method: options.method ?? 'POST',
		headers: { ...(jwt === undefined ? {} : { authorization: `Bearer ${jwt}` }), 'content-type': 'application/json' },
		...(options.method === 'GET' ? {} : { body: options.body ?? '{"markdown":"done"}' }),
	})

const complete = (jwt: string | undefined, id?: string) => call('complete', jwt, id === undefined ? {} : { id })

const expectRefused = async (response: Response) => {
	expect(response.status).toBe(401)
	expect(await response.text()).toBe('Unauthorized')
}

const stored = (store: PendingResearchStore) => store.peek(DELIVERY, Date.now())

describe.each([
	['in-memory store', () => makeMemoryPendingResearch()],
	['cosmos store', () => makeCosmosPendingResearch(makeFakeCosmos())],
])('oidcProxy over the %s', (_name, makeStore) => {
	it('complete ends the run and posts nothing: the workflow already posted its findings', async () => {
		const store = makeStore()
		const { proxy, comments } = await setup(store)
		expect((await proxy(complete(await token()))).status).toBe(204)
		expect(comments).toEqual([])
		expect(await stored(store)).toBeUndefined()
		await expectRefused(await proxy(complete(await token())))
	})

	it('fail posts the message on the issue and ends the run', async () => {
		const store = makeStore()
		const { proxy, comments } = await setup(store)
		expect((await proxy(call('fail', await token(), { body: '{"markdown":"Research failed."}' }))).status).toBe(204)
		expect(comments).toEqual([{ issue: 9, markdown: 'Research failed.' }])
		expect(await stored(store)).toBeUndefined()
	})

	it.each(['not json', '{}', '{"markdown":3}', 'null'])('fail still reports when its body is %s', async (body) => {
		const { proxy, comments } = await setup(makeStore())
		expect((await proxy(call('fail', await token(), { body }))).status).toBe(204)
		expect(comments).toEqual([{ issue: 9, markdown: 'The research run failed.' }])
	})

	it('keeps the record when the failure comment cannot be posted', async () => {
		const store = makeStore()
		const { proxy, warnings } = await setup(store, true)
		expect((await proxy(call('fail', await token()))).status).toBe(502)
		expect(await stored(store)).toBeDefined()
		expect(warnings.join()).toContain('500')
	})

	it.each([
		['wrong audience', () => token({ audience: 'https://elsewhere.example' })],
		['wrong issuer', () => token({ issuer: 'https://evil.example' })],
		['expired token', () => token({ expiresIn: Math.floor(Date.now() / 1000) - 600 })],
		['wrong repository_id', () => token({ claims: { repository_id: '9' } })],
		['numeric repository_id', () => token({ claims: { repository_id: 8 } })],
		['missing repository_id', () => token({ claims: { repository_id: undefined } })],
		['wrong workflow', () => token({ claims: { job_workflow_ref: 'acme/web/.github/workflows/other.yml@refs/heads/main' } })],
		['workflow ref with a longer branch', () => token({ claims: { job_workflow_ref: `${WORKFLOW}-evil` } })],
		['workflow ref that only starts with an allowed one', () => token({ claims: { job_workflow_ref: `${WORKFLOW}/x` } })],
		['not a jwt', async () => 'not-a-jwt'],
	])('refuses %s with 401 and keeps the record', async (_label, make) => {
		const store = makeStore()
		const { proxy, comments } = await setup(store)
		await expectRefused(await proxy(complete(await make())))
		expect(comments).toEqual([])
		expect(await stored(store)).toBeDefined()
		expect((await proxy(complete(await token()))).status).toBe(204)
	})

	it('refuses an unknown delivery id', async () => {
		const { proxy, comments } = await setup(makeStore())
		await expectRefused(await proxy(complete(await token(), 'comment-0')))
		expect(comments).toEqual([])
	})

	it('refuses an expired record', async () => {
		const store = makeStore()
		await store.create({ ...pendingRecord, expiresAt: Date.now() - 1 })
		const { proxy } = await setup(store)
		await expectRefused(await proxy(complete(await token())))
	})
})

describe('oidcProxy refusals', () => {
	it('refuses a token signed by another key', async () => {
		const { proxy } = await setup()
		const other = await generateKeyPair('RS256')
		const forged = await new SignJWT({ repository_id: '8', job_workflow_ref: WORKFLOW })
			.setProtectedHeader({ alg: 'RS256', kid: 'k1' })
			.setIssuer(GITHUB_OIDC_ISSUER)
			.setAudience(AUDIENCE)
			.setExpirationTime('5m')
			.sign(other.privateKey)
		await expectRefused(await proxy(complete(forged)))
	})

	it('refuses a missing or malformed Authorization header', async () => {
		const { proxy } = await setup()
		await expectRefused(await proxy(complete(undefined)))
		const basic = new Request('https://broker.example/research-session/x/complete', {
			method: 'POST',
			headers: { authorization: 'Basic abc' },
		})
		await expectRefused(await proxy(basic))
	})

	it('refuses everything when no workflow ref is allowed', async () => {
		const store = makeMemoryPendingResearch()
		await store.create({ ...pendingRecord, expiresAt: Date.now() + 60_000 })
		const proxy = oidcProxy({ verify, store, comment: async () => {}, mintToken: async () => ({ token: 't' }), allowedWorkflows: async () => [] })
		await expectRefused(await proxy(complete(await token())))
	})

	it('logs a reason without the token and answers every refusal alike', async () => {
		const { proxy, warnings } = await setup()
		const jwt = await token({ claims: { repository_id: '9' } })
		await expectRefused(await proxy(complete(jwt)))
		expect(warnings).toEqual(['repository_id mismatch'])
		expect(warnings.join()).not.toContain(jwt)
	})

	it('answers 404 for a path or method it does not serve', async () => {
		const { proxy } = await setup()
		const jwt = await token()
		expect((await proxy(call('complete', jwt, { method: 'PUT' }))).status).toBe(404)
		expect((await proxy(call('delete', jwt))).status).toBe(404)
	})
})

describe('cosmos pending store', () => {
	it('writes the item with a ttl in a fixed partition', async () => {
		const cosmos = makeFakeCosmos()
		await makeCosmosPendingResearch(cosmos).create({ ...pendingRecord, expiresAt: NOW })
		expect(cosmos.items('pending-research').get(`research:${DELIVERY}`)).toMatchObject({ ttl: PENDING_TTL_SECONDS, repositoryId: '8' })
	})

	it('uses an item id Cosmos accepts: no slash, backslash, question mark or hash', async () => {
		const cosmos = makeFakeCosmos()
		await makeCosmosPendingResearch(cosmos).create({ ...pendingRecord, expiresAt: NOW })
		for (const id of cosmos.items('pending-research').keys()) expect(id).not.toMatch(/[/\\?#]/)
	})

	it('refuses a second record with the same id', async () => {
		const store = makeCosmosPendingResearch(makeFakeCosmos())
		const record = { ...pendingRecord, expiresAt: Date.now() + 60_000 }
		expect([await store.create(record), await store.create(record)]).toEqual([true, false])
	})

	it('keeps the whole record through create and peek', async () => {
		const store = makeCosmosPendingResearch(makeFakeCosmos())
		const record = { ...pendingRecord, expiresAt: Date.now() + 60_000 }
		await store.create(record)
		expect(await store.peek(DELIVERY, Date.now())).toEqual(record)
	})

	it('lets only one of two racing takes win', async () => {
		const store = makeCosmosPendingResearch(makeFakeCosmos())
		await store.create({ ...pendingRecord, expiresAt: Date.now() + 60_000 })
		expect((await Promise.all([store.take(DELIVERY), store.take(DELIVERY)])).sort()).toEqual([false, true])
	})
})

describe('oidcProxy workflow tokens', () => {
	const setupMinting = async (mint?: (kind: string, pending: unknown) => Promise<{ token: string }>) => {
		const store = makeMemoryPendingResearch()
		await store.create({ ...pendingRecord, expiresAt: Date.now() + 60_000 })
		const asked: Array<{ kind: string; pending: unknown }> = []
		const proxy = oidcProxy({
			verify,
			store,
			comment: async () => {},
			allowedWorkflows: async () => [WORKFLOW],
			mintToken: async (kind, pending) => {
				asked.push({ kind, pending })
				return (mint ?? (async () => ({ token: 'ghs_minted' })))(kind, pending)
			},
		})
		return { proxy, asked, store }
	}

	it.each(['read', 'publish'])('issues the %s token to a verified run and keeps the record', async (kind) => {
		const { proxy, asked, store } = await setupMinting()
		const response = await proxy(call(`token/${kind}`, await token()))
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ token: 'ghs_minted' })
		expect(asked.map((a) => a.kind)).toEqual([kind])
		expect(await store.peek(DELIVERY, Date.now())).toBeDefined()
	})

	it('hands the stored installation and repository to the minter', async () => {
		const { proxy, asked } = await setupMinting()
		await proxy(call('token/publish', await token()))
		expect(asked[0]!.pending).toMatchObject({ installationId: '7', owner: 'acme', repository: 'web' })
	})

	it('refuses a run with the wrong repository_id and mints nothing', async () => {
		const { proxy, asked } = await setupMinting()
		await expectRefused(await proxy(call('token/read', await token({ claims: { repository_id: '9' } }))))
		expect(asked).toEqual([])
	})

	it('refuses every run and mints nothing when the list cannot be read', async () => {
		const store = makeMemoryPendingResearch()
		await store.create({ ...pendingRecord, expiresAt: Date.now() + 60_000 })
		const warnings: Array<string> = []
		let minted = 0
		const proxy = oidcProxy({
			verify,
			store,
			comment: async () => {},
			allowedWorkflows: async () => {
				throw new Error('the allowed workflows file answered 404')
			},
			mintToken: async () => ((minted += 1), { token: 'ghs_minted' }),
			warn: (reason) => void warnings.push(reason),
		})
		await expectRefused(await proxy(call('token/read', await token())))
		expect(minted).toBe(0)
		expect(warnings).toEqual(['allowed workflows unavailable: the allowed workflows file answered 404'])
		expect(await store.peek(DELIVERY, Date.now())).toBeDefined()
	})

	it('reads the list only for a run that it started', async () => {
		const store = makeMemoryPendingResearch()
		let reads = 0
		const proxy = oidcProxy({
			verify,
			store,
			comment: async () => {},
			allowedWorkflows: async () => ((reads += 1), [WORKFLOW]),
			mintToken: async () => ({ token: 'ghs_minted' }),
		})
		await expectRefused(await proxy(call('token/read', await token())))
		expect(reads).toBe(0)
	})

	it('refuses a run from a workflow that is not allowed and mints nothing', async () => {
		const { proxy, asked } = await setupMinting()
		const jwt = await token({ claims: { job_workflow_ref: 'acme/web/.github/workflows/other.yml@refs/heads/main' } })
		await expectRefused(await proxy(call('token/publish', jwt)))
		expect(asked).toEqual([])
	})

	it('refuses an unknown delivery id', async () => {
		const { proxy, asked } = await setupMinting()
		await expectRefused(await proxy(call('token/read', await token(), { id: 'comment-0' })))
		expect(asked).toEqual([])
	})

	it('answers 404 for an unknown kind or a GET', async () => {
		const { proxy } = await setupMinting()
		const jwt = await token()
		expect((await proxy(call('token/admin', jwt))).status).toBe(404)
		expect((await proxy(call('token/read', jwt, { method: 'GET' }))).status).toBe(404)
	})

	it('answers 502 without GitHub text when the minter fails, and logs a reason without a token', async () => {
		const store = makeMemoryPendingResearch()
		await store.create({ ...pendingRecord, expiresAt: Date.now() + 60_000 })
		const warnings: Array<string> = []
		const proxy = oidcProxy({
			verify,
			store,
			comment: async () => {},
			allowedWorkflows: async () => [WORKFLOW],
			mintToken: async () => {
				throw new Error('GitHub installation token request failed: 422 permissions not granted')
			},
			warn: (reason) => void warnings.push(reason),
		})
		const response = await proxy(call('token/publish', await token()))
		expect(response.status).toBe(502)
		expect(await response.text()).toBe('Token not issued')
		expect(warnings[0]).toContain('422')
	})
})
