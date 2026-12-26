import { createHmac, timingSafeEqual } from 'node:crypto'

import { nextColumn, parseResearchCommand } from '@software-factory/core'

import { githubRepo, type AppCredentials } from './GithubApp'
import type { CardMover } from './GithubProjects'
import { PENDING_TTL_SECONDS, type PendingResearchStore } from './PendingResearch'

/** The `repository_dispatch` event type the workspace repo's workflow listens for. */
export const RESEARCH_EVENT_TYPE = 'slopcodebot-research'

export interface WebhookOptions {
	readonly webhookSecret: string
	/** The bot's name in a comment, without the `@`. */
	readonly mentionName: string
	readonly credentials: AppCredentials
	/** The broker's public origin; the runner calls it back. */
	readonly brokerOrigin: string
	readonly pending: PendingResearchStore
	readonly cardMover: CardMover
	/** The HTTP function; tests pass a fake. */
	readonly fetchImpl?: typeof fetch
	readonly now?: () => number
	/** Where a problem goes; never a token. */
	readonly log?: (message: string, error?: unknown) => void
}

/** The parts of GitHub's `issue_comment` payload the broker reads. GitHub sends this event for issues and pull requests. */
interface IssueCommentEvent {
	readonly action: string
	readonly issue: { readonly number: number }
	readonly comment: { readonly id: number; readonly body: string; readonly user: { readonly login: string; readonly type: string } }
	readonly repository: { readonly id: number; readonly name: string; readonly owner: { readonly login: string } }
	readonly installation: { readonly id: number }
}

const hasValidSignature = (secret: string, body: Uint8Array, header: string | null): boolean => {
	const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
	const received = Buffer.from(header ?? '')
	return expected.length === received.length && timingSafeEqual(expected, received)
}

/**
 * The GitHub webhook: `@bot /research --ws <workspace> [notes]` in a comment starts one workflow run. All the work
 * happens inside the request, so nothing waits in memory. An error becomes a failed delivery in the GitHub App's
 * settings, where it can be sent again.
 */
export const makeWebhook = (options: WebhookOptions) => {
	const log = options.log ?? console.error
	const now = options.now ?? Date.now

	return async (request: Request): Promise<Response> => {
		const body = new Uint8Array(await request.arrayBuffer())
		if (!hasValidSignature(options.webhookSecret, body, request.headers.get('x-hub-signature-256'))) {
			return new Response('Unauthorized', { status: 401 })
		}
		if (request.headers.get('x-github-event') !== 'issue_comment') return new Response('Ignored')
		const event = JSON.parse(new TextDecoder().decode(body)) as IssueCommentEvent
		if (event.action !== 'created' || event.comment.user.type === 'Bot') return new Response('Ignored')
		const command = parseResearchCommand(event.comment.body, options.mentionName)
		if (command._tag === 'NotResearch') return new Response('Ignored')

		const { comment, repository } = event
		const target = {
			installationId: event.installation.id,
			owner: repository.owner.login,
			repository: repository.name,
			issueNumber: event.issue.number,
		}
		const repo = await githubRepo(options.credentials, target, options.fetchImpl)
		const react = (content: 'eyes' | '-1') =>
			repo.react(comment.id, content).catch((error: unknown) => log('could not react to the comment', error))
		const help = async (text: string) => {
			await repo.comment(target.issueNumber, text)
			return new Response('Answered with help')
		}

		if (!(await repo.canWrite(comment.user.login))) {
			await react('-1')
			return new Response('The author has no write access')
		}
		if (!repository.name.endsWith('-workspace')) {
			return help('Use `/research` in a workspace repo. Its name ends with `-workspace`.')
		}
		if (command._tag === 'MissingWorkspace') return help('Name the workspace after /research, for example `/research --ws be`.')
		if (command._tag === 'InvalidWorkspace') {
			return help('That is not a workspace id. Use lowercase letters, digits and dashes, for example `--ws be`.')
		}

		// The comment names the run, so GitHub sending the same comment twice finds the record and starts nothing.
		const runId = `comment-${comment.id}`
		const { workspace } = command
		try {
			const created = await options.pending.create({
				deliveryId: runId,
				repositoryId: String(repository.id),
				installationId: String(target.installationId),
				owner: target.owner,
				repository: target.repository,
				workspace,
				issueNumber: target.issueNumber,
				expiresAt: now() + PENDING_TTL_SECONDS * 1000,
			})
			if (!created) return new Response('Already started')
			await react('eyes')
			// GitHub stores this payload. Never put a credential in it.
			await repo.dispatch(RESEARCH_EVENT_TYPE, {
				task: command.notes,
				workspace,
				issueNumber: target.issueNumber,
				deliveryId: runId,
				runId,
				brokerOrigin: options.brokerOrigin,
			})
		} catch (error) {
			log(`could not start run ${runId}`, error)
			await options.pending.take(runId).catch((failure: unknown) => log(`could not delete the record of ${runId}`, failure))
			await repo.comment(target.issueNumber, 'Could not start the research run. The broker log has the reason.')
			return new Response('Could not start the run', { status: 502 })
		}

		// The mover logs its own problems: a card that does not move never fails the run.
		const column = nextColumn('research', 'HandedOff')
		const projectNumber = await options.cardMover.projectNumber({ ...target, workspace })
		if (column !== undefined && projectNumber !== undefined) await options.cardMover.moveCard({ ...target, projectNumber, column })
		return new Response('Started', { status: 202 })
	}
}
