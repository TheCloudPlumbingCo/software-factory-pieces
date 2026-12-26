/** The HTTP server, on a free port, over fake handlers. */
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { makeServer, MAX_BODY_BYTES, shutdown, type ServerRoutes } from '../src/server'

const servers: Array<ReturnType<typeof makeServer>> = []

const start = async (overrides: Partial<ServerRoutes> = {}) => {
	const seen: Array<{ readonly route: string; readonly url: string; readonly method: string; readonly body: string; readonly headers: Headers }> = []
	const record = (route: string, status: number) => async (request: Request) => {
		seen.push({ route, url: request.url, method: request.method, body: await request.text(), headers: request.headers })
		return new Response(`${route}-reply`, { status, headers: { 'x-from': route } })
	}
	const routes: ServerRoutes = {
		webhook: record('webhook', 200),
		researchSession: record('research', 200),
		...overrides,
	}
	const logs: Array<string> = []
	const server = makeServer(routes, (message) => logs.push(message))
	servers.push(server)
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	return { base, seen, logs, server }
}

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => shutdown(server, 1_000)))
})

describe('makeServer', () => {
	it('answers GET /healthz with 200', async () => {
		const { base } = await start()
		const response = await fetch(`${base}/healthz`)
		expect(response.status).toBe(200)
		expect(await response.text()).toBe('ok')
	})

	it('sends the webhook to its handler with the exact body bytes and lower-case headers', async () => {
		const { base, seen } = await start()
		const body = '{"text":"ça 🚀"}'
		const response = await fetch(`${base}/integrations/github/webhook`, {
			method: 'POST',
			headers: { 'X-GitHub-Event': 'issue_comment', 'content-type': 'application/json' },
			body,
		})
		expect(response.status).toBe(200)
		expect(response.headers.get('x-from')).toBe('webhook')
		expect(await response.text()).toBe('webhook-reply')
		expect(seen).toHaveLength(1)
		expect(seen[0]?.body).toBe(body)
		expect(seen[0]?.headers.get('x-github-event')).toBe('issue_comment')
		expect(seen[0]?.method).toBe('POST')
	})

	it('only accepts POST on the webhook path', async () => {
		const { base, seen } = await start()
		expect((await fetch(`${base}/integrations/github/webhook`)).status).toBe(404)
		expect(seen).toEqual([])
	})

	it('sends /research-session/{id}/{action} to the research proxy', async () => {
		const { base, seen } = await start()
		const response = await fetch(`${base}/research-session/d-1/complete`, { method: 'POST', body: '{"markdown":"done"}' })
		expect(response.status).toBe(200)
		expect(seen[0]?.route).toBe('research')
		expect(seen[0]?.body).toBe('{"markdown":"done"}')
		expect((await fetch(`${base}/research-session/d-1/complete`, { method: 'DELETE' })).status).toBe(404)
		expect((await fetch(`${base}/research-session/d-1`, { method: 'POST' })).status).toBe(404)
	})

	it('sends /research-session/{id}/token/{read|publish} to the research proxy', async () => {
		const { base, seen } = await start()
		for (const kind of ['read', 'publish']) {
			const response = await fetch(`${base}/research-session/comment-55/token/${kind}`, { method: 'POST' })
			expect(response.status).toBe(200)
		}
		expect(seen.map(({ route }) => route)).toEqual(['research', 'research'])
		expect((await fetch(`${base}/research-session/d-1/token/admin`, { method: 'POST' })).status).toBe(404)
		expect((await fetch(`${base}/research-session/d-1/token/read/extra`, { method: 'POST' })).status).toBe(404)
	})

	it('builds an https URL when the proxy sets x-forwarded-proto', async () => {
		const { base, seen } = await start()
		await fetch(`${base}/research-session/d-1/fail`, { method: 'POST', headers: { 'x-forwarded-proto': 'https' } })
		expect(seen[0]?.url.startsWith('https://')).toBe(true)
	})

	it('returns 404 for an unknown path and for the removed routes', async () => {
		const { base } = await start()
		for (const path of ['/skills', '/deliveries/d-1']) expect((await fetch(`${base}${path}`)).status).toBe(404)
		expect((await fetch(`${base}/nope`)).status).toBe(404)
	})

	it('returns 500 and logs when a handler throws', async () => {
		const { base, logs } = await start({ webhook: () => Promise.reject(new Error('boom')) })
		const response = await fetch(`${base}/integrations/github/webhook`, { method: 'POST', body: '{}' })
		expect(response.status).toBe(500)
		expect(logs).toContain('request failed')
	})

	it('returns 204 with no body', async () => {
		const { base } = await start({ webhook: () => Promise.resolve(new Response(null, { status: 204 })) })
		const response = await fetch(`${base}/integrations/github/webhook`, { method: 'POST' })
		expect(response.status).toBe(204)
		expect(await response.text()).toBe('')
	})

	it('returns 413 for a body over the limit', async () => {
		const { base } = await start()
		const response = await fetch(`${base}/integrations/github/webhook`, { method: 'POST', body: new Uint8Array(MAX_BODY_BYTES + 1) })
		expect(response.status).toBe(413)
	})
})

describe('shutdown', () => {
	it('lets an open request finish, then closes', async () => {
		let release!: () => void
		const gate = new Promise<void>((resolve) => (release = resolve))
		const { base, server } = await start({
			webhook: async () => {
				await gate
				return new Response('late', { status: 200 })
			},
		})
		const pending = fetch(`${base}/integrations/github/webhook`, { method: 'POST' })
		await new Promise((resolve) => setTimeout(resolve, 50))
		const closing = shutdown(server, 5_000)
		release()
		expect(await (await pending).text()).toBe('late')
		await closing
		expect(server.listening).toBe(false)
	})

	it('gives up after the grace time', async () => {
		const { base, server } = await start({ webhook: () => new Promise<Response>(() => {}) })
		void fetch(`${base}/integrations/github/webhook`, { method: 'POST' }).catch(() => {})
		await new Promise((resolve) => setTimeout(resolve, 50))
		const started = Date.now()
		await shutdown(server, 150)
		expect(Date.now() - started).toBeLessThan(2_000)
	})
})
