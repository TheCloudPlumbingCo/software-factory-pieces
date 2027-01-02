/**
 * The Container App's entry: read the settings, connect Cosmos DB and GitHub, serve HTTP, and stop cleanly on SIGTERM.
 *
 * - `GITHUB_WEBHOOK_SECRET`, `GITHUB_BOT_MENTION_NAME`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`: Key Vault references
 * - `COSMOS_ENDPOINT`, `COSMOS_DATABASE`, `COSMOS_CONTAINER`: where pending runs live. The app signs in with its managed
 *   identity; no key is configured.
 * - `BROKER_PUBLIC_ORIGIN`: the origin the runner calls back, and the OIDC audience
 * - `ALLOWED_WORKFLOWS_FILE`: the GitHub file with the workflows that may ask for tokens, as `owner/repository/path@ref`
 */
import { CosmosClient } from '@azure/cosmos'
import { DefaultAzureCredential } from '@azure/identity'

import { makeGithubAllowedWorkflows, parseGithubFile } from './AllowedWorkflows'
import { githubRepo } from './GithubApp'
import { makeCardMover } from './GithubProjects'
import { makeOidcVerifier, oidcProxy } from './OidcProxy'
import { fromCosmosContainer, makeCosmosPendingResearch } from './PendingResearch'
import { makeServer, shutdown } from './server'
import { makeWebhook } from './Webhook'
import { makeWorkflowTokenMinter } from './WorkflowTokens'

/** How long an open request may finish after SIGTERM. Container Apps allows 30 s before it kills the process. */
const SHUTDOWN_GRACE_MS = 10_000

/** A setting the broker cannot run without. The error names the setting, never a value. */
const setting = (name: string): string => {
	const value = process.env[name]
	if (value === undefined || value === '') throw new Error(`The setting ${name} is missing`)
	return value
}

const credentials = { appId: setting('GITHUB_APP_ID'), privateKey: setting('GITHUB_PRIVATE_KEY') }
const brokerOrigin = setting('BROKER_PUBLIC_ORIGIN')
const cosmos = new CosmosClient({ endpoint: setting('COSMOS_ENDPOINT'), aadCredentials: new DefaultAzureCredential() })
const pending = makeCosmosPendingResearch(
	fromCosmosContainer(cosmos.database(setting('COSMOS_DATABASE')).container(setting('COSMOS_CONTAINER'))),
)

const server = makeServer({
	webhook: makeWebhook({
		webhookSecret: setting('GITHUB_WEBHOOK_SECRET'),
		mentionName: setting('GITHUB_BOT_MENTION_NAME'),
		credentials,
		brokerOrigin,
		pending,
		cardMover: makeCardMover(credentials),
	}),
	researchSession: oidcProxy({
		verify: makeOidcVerifier(brokerOrigin),
		store: pending,
		allowedWorkflows: makeGithubAllowedWorkflows(credentials, parseGithubFile(setting('ALLOWED_WORKFLOWS_FILE'))),
		mintToken: makeWorkflowTokenMinter(credentials),
		comment: async (run, markdown) => {
			const repo = await githubRepo(credentials, { ...run, installationId: Number(run.installationId) })
			await repo.comment(run.issueNumber, markdown)
		},
		warn: (reason) => console.warn(`research-session: ${reason}`),
	}),
})

const port = Number(process.env.PORT ?? 8080)
server.listen(port, () => console.log(`broker listening on :${port}`))

process.on('SIGTERM', () => {
	console.log('SIGTERM: stopping')
	void shutdown(server, SHUTDOWN_GRACE_MS).then(() => process.exit(0))
})
