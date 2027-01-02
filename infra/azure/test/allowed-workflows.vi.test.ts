import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { makeGithubAllowedWorkflows, parseAllowedWorkflows, parseGithubFile } from '../src/AllowedWorkflows'

const { privateKey } = generateKeyPairSync('rsa', {
	modulusLength: 2048,
	privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
	publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const RESEARCH = 'acme/factory/.github/workflows/research.lock.yml@refs/heads/main'
const pending = { deliveryId: 'd', repositoryId: '8', installationId: '7', owner: 'acme', repository: 'web', workspace: 'be', issueNumber: 9, expiresAt: 0 }
const FILE = parseGithubFile('acme/factory/config/allowed-workflows.json@main')

const fakeGithub = (answers: ReadonlyArray<{ status: number; text: string }>, tokenStatus = 201) => {
	const calls: Array<{ url: string; init: RequestInit }> = []
	let read = 0
	const fetchImpl = (async (url: string, init: RequestInit) => {
		calls.push({ url, init })
		if (url.includes('/access_tokens')) return new Response(JSON.stringify({ token: 'ghs_list' }), { status: tokenStatus })
		const answer = answers[Math.min(read++, answers.length - 1)]!
		return new Response(answer.text, { status: answer.status })
	}) as unknown as typeof fetch
	return { calls, list: makeGithubAllowedWorkflows({ appId: '123', privateKey }, FILE, fetchImpl) }
}
const file = (...workflows: ReadonlyArray<string>) => ({ status: 200, text: JSON.stringify({ workflows }) })

describe('makeGithubAllowedWorkflows', () => {
	it('reads the file on its ref with a token that can only read that repository', async () => {
		const { calls, list } = fakeGithub([file(RESEARCH)])
		expect(await list(pending)).toEqual([RESEARCH])
		expect(calls[0]!.url).toContain('/app/installations/7/access_tokens')
		expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ permissions: { contents: 'read' }, repositories: ['factory'] })
		expect(calls[1]!.url).toBe('https://api.github.com/repos/acme/factory/contents/config/allowed-workflows.json?ref=main')
	})

	it('sees a change at the next call', async () => {
		const { list } = fakeGithub([file(RESEARCH), file()])
		expect(await list(pending)).toEqual([RESEARCH])
		expect(await list(pending)).toEqual([])
	})

	it('throws when GitHub does not give the file or a token', async () => {
		await expect(fakeGithub([{ status: 404, text: '' }]).list(pending)).rejects.toThrow('answered 404')
		await expect(fakeGithub([file(RESEARCH)], 422).list(pending)).rejects.toThrow('422')
	})
})

describe('parseAllowedWorkflows', () => {
	it.each([
		['not JSON', 'nope'],
		['null', 'null'],
		['no list', '{}'],
		['a text as the list', `{"workflows":"${RESEARCH}"}`],
		['an entry that is not text', '{"workflows":[3]}'],
		['an entry without a ref', '{"workflows":["acme/factory/.github/workflows/research.lock.yml"]}'],
		['a wildcard', '{"workflows":["acme/factory/.github/workflows/*@refs/heads/main"]}'],
		['one bad entry next to a good one', JSON.stringify({ workflows: [RESEARCH, '*'] })],
	])('refuses %s', (_name, text) => {
		expect(() => parseAllowedWorkflows(text)).toThrow()
	})

	it("accepts this repository's own list", () => {
		const text = readFileSync(join(import.meta.dirname, '../../../config/allowed-workflows.json'), 'utf8')
		expect(parseAllowedWorkflows(text).length).toBeGreaterThan(0)
	})
})

describe('parseGithubFile', () => {
	it('reads each part', () => {
		expect(parseGithubFile('acme/factory/config/list.json@release/1')).toEqual({
			owner: 'acme',
			repository: 'factory',
			path: 'config/list.json',
			ref: 'release/1',
		})
	})
	it.each(['', 'acme/factory', 'acme/factory/list.json', 'acme/factory/../list.json@main', 'acme/factory//list.json@main', 'acme/factory/list.json?x=1@main'])(
		'refuses %j',
		(value) => expect(() => parseGithubFile(value)).toThrow('owner/repository/path@ref'),
	)
})
