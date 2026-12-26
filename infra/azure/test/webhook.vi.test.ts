import { createHmac, generateKeyPairSync } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { makeMemoryPendingResearch, PENDING_TTL_SECONDS, type PendingResearchStore } from '../src/PendingResearch'
import { makeWebhook } from '../src/Webhook'

const { privateKey } = generateKeyPairSync('rsa', {
	modulusLength: 2048,
	privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
	publicKeyEncoding: { type: 'spki', format: 'pem' },
})

const SECRET = 'hook-secret'
const NOW = 1_800_000_000_000
const RUN = 'comment-55'

const commentEvent = (body: string, overrides: Record<string, unknown> = {}) => ({
	action: 'created',
	issue: { number: 9 },
	comment: { id: 55, body, user: { login: 'ana', type: 'User' } },
	repository: { id: 8, name: 'tea-workspace', owner: { login: 'acme' } },
	installation: { id: 7 },
	...overrides,
})

const signed = (event: unknown, options: { readonly secret?: string; readonly type?: string; readonly signature?: string } = {}) => {
	const body = JSON.stringify(event)
	const signature = options.signature ?? `sha256=${createHmac('sha256', options.secret ?? SECRET).update(body).digest('hex')}`
	return new Request('https://broker.example/integrations/github/webhook', {
		method: 'POST',
		headers: { 'x-github-event': options.type ?? 'issue_comment', 'x-hub-signature-256': signature },
		body,
	})
}

interface Call {
	readonly method: string
	readonly path: string
	readonly body: any
}

/** A webhook over a fake GitHub. `answers` overrides the reply for a path that contains the key. */
const setup = (options: { readonly permission?: string; readonly answers?: Record<string, () => Response>; readonly store?: PendingResearchStore } = {}) => {
	const calls: Array<Call> = []
	const moves: Array<unknown> = []
	const logs: Array<string> = []
	const pending = options.store ?? makeMemoryPendingResearch()
	const fetchImpl = (async (url: string, init: RequestInit = {}) => {
		const path = new URL(url).pathname
		calls.push({ method: init.method ?? 'GET', path, body: init.body === undefined ? undefined : JSON.parse(init.body as string) })
		for (const [part, answer] of Object.entries(options.answers ?? {})) if (path.includes(part)) return answer()
		if (path.endsWith('/access_tokens')) return Response.json({ token: 'ghs_repo' }, { status: 201 })
		if (path.endsWith('/permission')) return Response.json({ permission: options.permission ?? 'write' })
		if (path.endsWith('/dispatches')) return new Response(null, { status: 204 })
		return Response.json({}, { status: 201 })
	}) as unknown as typeof fetch
	const webhook = makeWebhook({
		webhookSecret: SECRET,
		mentionName: 'slopcodedev',
		credentials: { appId: '123', privateKey },
		brokerOrigin: 'https://broker.example',
		pending,
		cardMover: {
			projectNumber: async () => 4,
			moveCard: async (input) => void moves.push(input),
		},
		fetchImpl,
		now: () => NOW,
		log: (message, error) => void logs.push(`${message} ${String(error ?? '')}`),
	})
	const to = (part: string) => calls.filter((call) => call.path.endsWith(part))
	return { webhook, calls, moves, logs, pending, to }
}

describe('a research comment', () => {
	it('checks access, saves the run, reacts, dispatches and moves the card', async () => {
		const { webhook, calls, moves, pending, to } = setup()
		const response = await webhook(signed(commentEvent('@slopcodedev /research --ws be look at sizes')))
		expect(response.status).toBe(202)
		expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
			'POST /app/installations/7/access_tokens',
			'GET /repos/acme/tea-workspace/collaborators/ana/permission',
			'POST /repos/acme/tea-workspace/issues/comments/55/reactions',
			'POST /repos/acme/tea-workspace/dispatches',
		])
		expect(to('/reactions')[0]!.body).toEqual({ content: 'eyes' })
		expect(to('/dispatches')[0]!.body).toEqual({
			event_type: 'slopcodebot-research',
			client_payload: {
				task: 'look at sizes',
				workspace: 'be',
				issueNumber: 9,
				deliveryId: RUN,
				runId: RUN,
				brokerOrigin: 'https://broker.example',
			},
		})
		expect(await pending.peek(RUN, NOW)).toEqual({
			deliveryId: RUN,
			repositoryId: '8',
			installationId: '7',
			owner: 'acme',
			repository: 'tea-workspace',
			workspace: 'be',
			issueNumber: 9,
			expiresAt: NOW + PENDING_TTL_SECONDS * 1000,
		})
		expect(moves).toEqual([
			{ installationId: 7, owner: 'acme', repository: 'tea-workspace', issueNumber: 9, projectNumber: 4, column: 'Research' },
		])
	})

	it('uses one token, limited to this repository and to the permissions it needs', async () => {
		const { webhook, to } = setup()
		await webhook(signed(commentEvent('@slopcodedev /research --ws be')))
		expect(to('/access_tokens').map(({ body }) => body)).toEqual([
			{ permissions: { contents: 'write', issues: 'write', pull_requests: 'write' }, repositories: ['tea-workspace'] },
		])
	})

	it('starts one run when GitHub delivers the same comment twice', async () => {
		const { webhook, to } = setup()
		const event = commentEvent('@slopcodedev /research --ws be')
		expect((await webhook(signed(event))).status).toBe(202)
		expect((await webhook(signed(event))).status).toBe(200)
		expect(to('/dispatches')).toHaveLength(1)
	})

	it('starts the run when the reaction fails', async () => {
		const { webhook, to } = setup({ answers: { '/reactions': () => new Response('no', { status: 500 }) } })
		expect((await webhook(signed(commentEvent('@slopcodedev /research --ws be')))).status).toBe(202)
		expect(to('/dispatches')).toHaveLength(1)
	})
})

describe('who may start a run', () => {
	it.each(['admin', 'write'])('allows %s access', async (permission) => {
		const { webhook, to } = setup({ permission })
		await webhook(signed(commentEvent('@slopcodedev /research --ws be')))
		expect(to('/dispatches')).toHaveLength(1)
	})

	it.each(['read', 'none', 'something-new'])('refuses %s access with a thumbs down', async (permission) => {
		const { webhook, to, pending } = setup({ permission })
		expect((await webhook(signed(commentEvent('@slopcodedev /research --ws be')))).status).toBe(200)
		expect(to('/reactions').map(({ body }) => body)).toEqual([{ content: '-1' }])
		expect(to('/dispatches')).toEqual([])
		expect(await pending.peek(RUN, NOW)).toBeUndefined()
	})

	it('refuses an author GitHub does not know', async () => {
		const { webhook, to } = setup({ answers: { '/permission': () => new Response('Not Found', { status: 404 }) } })
		await webhook(signed(commentEvent('@slopcodedev /research --ws be')))
		expect(to('/dispatches')).toEqual([])
	})

	it('starts nothing when the access check itself fails', async () => {
		const { webhook, to } = setup({ answers: { '/permission': () => new Response('oops', { status: 500 }) } })
		await expect(webhook(signed(commentEvent('@slopcodedev /research --ws be')))).rejects.toThrow(/500/)
		expect(to('/dispatches')).toEqual([])
	})
})

describe('signature', () => {
	it.each([
		['another secret', { secret: 'wrong' }],
		['no hex', { signature: 'sha256=' }],
		['a short value', { signature: 'sha256=abcd' }],
		['the old sha1 form', { signature: 'sha1=abcd' }],
	])('refuses %s with 401 and calls nothing', async (_label, options) => {
		const { webhook, calls } = setup()
		expect((await webhook(signed(commentEvent('@slopcodedev /research --ws be'), options))).status).toBe(401)
		expect(calls).toEqual([])
	})

	it('refuses a missing signature', async () => {
		const { webhook } = setup()
		const request = new Request('https://broker.example/integrations/github/webhook', { method: 'POST', body: '{}' })
		expect((await webhook(request)).status).toBe(401)
	})
})

describe('events it ignores', () => {
	const command = '@slopcodedev /research --ws be'
	it.each([
		['another event type', signed(commentEvent(command), { type: 'issues' })],
		['an edited comment', signed(commentEvent(command, { action: 'edited' }))],
		['a comment by a bot', signed(commentEvent(command, { comment: { id: 55, body: command, user: { login: 'x[bot]', type: 'Bot' } } }))],
		['a comment with no command', signed(commentEvent('nice tea'))],
		['a mention with no command', signed(commentEvent('@slopcodedev hello'))],
		['a quoted command', signed(commentEvent(`> ${command}\n\nthanks`))],
		['another bot name', signed(commentEvent('@slopcodebot /research --ws be'))],
	])('%s', async (_label, request) => {
		const { webhook, calls } = setup()
		expect((await webhook(request)).status).toBe(200)
		expect(calls).toEqual([])
	})
})

describe('help and failures', () => {
	it.each([
		['no workspace', '@slopcodedev /research', 'tea-workspace', 'Name the workspace'],
		['a bad workspace id', '@slopcodedev /research --ws=../x', 'tea-workspace', 'not a workspace id'],
		['a repo that is not a workspace repo', '@slopcodedev /research --ws be', 'tea-service', '-workspace'],
	])('answers %s with a comment and starts nothing', async (_label, body, name, text) => {
		const { webhook, to } = setup()
		const repository = { id: 8, name, owner: { login: 'acme' } }
		expect((await webhook(signed(commentEvent(body, { repository })))).status).toBe(200)
		expect(to('/issues/9/comments').map((call) => call.body.body)).toEqual([expect.stringContaining(text)])
		expect(to('/dispatches')).toEqual([])
	})

	it('says so in the issue when GitHub refuses the dispatch, and lets a redelivery try again', async () => {
		let refuse = true
		const { webhook, to, logs, moves } = setup({
			answers: { '/dispatches': () => (refuse ? new Response('not accessible', { status: 403 }) : new Response(null, { status: 204 })) },
		})
		const event = commentEvent('@slopcodedev /research --ws be')
		expect((await webhook(signed(event))).status).toBe(502)
		expect(to('/issues/9/comments')[0]!.body.body).toContain('Could not start the research run')
		expect(logs.join('\n')).toContain('403')
		expect(moves).toEqual([])
		refuse = false
		expect((await webhook(signed(event))).status).toBe(202)
	})

	it('says so in the issue when the run cannot be saved', async () => {
		const store: PendingResearchStore = { ...makeMemoryPendingResearch(), create: () => Promise.reject(new Error('cosmos down')) }
		const { webhook, to } = setup({ store })
		expect((await webhook(signed(commentEvent('@slopcodedev /research --ws be')))).status).toBe(502)
		expect(to('/issues/9/comments')).toHaveLength(1)
		expect(to('/dispatches')).toEqual([])
	})
})
