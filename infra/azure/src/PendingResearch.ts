import type { Container } from '@azure/cosmos'

/**
 * How long a run may call the broker. It must be longer than the slowest workflow run, or its last report is refused.
 */
export const PENDING_TTL_SECONDS = 60 * 60

/** What the broker remembers about a run between the dispatch and the workflow's `complete` or `fail`. */
export interface PendingResearch {
	/** The run's id in the callback paths: `comment-<GitHub comment id>`. */
	readonly deliveryId: string
	/** The numeric GitHub repository id, as a string; the OIDC `repository_id` claim must equal it. */
	readonly repositoryId: string
	readonly installationId: string
	/** The repository the workflow runs in; the publish token is limited to it. */
	readonly owner: string
	readonly repository: string
	/** The workspace id (a folder under `workspaces/`); the read token is limited to the repos its `workspace.json` lists. */
	readonly workspace: string
	/** Where a failure is reported. */
	readonly issueNumber: number
	/** Epoch ms; checked on read because Cosmos removes expired items lazily. */
	readonly expiresAt: number
}

export interface PendingResearchStore {
	/** Save a new record; false when one with this id already exists. */
	readonly create: (record: PendingResearch) => Promise<boolean>
	/** The record, without consuming it; `undefined` when unknown or expired. */
	readonly peek: (deliveryId: string, nowMs: number) => Promise<PendingResearch | undefined>
	/** Consume the record; true for exactly one caller even when several race. */
	readonly take: (deliveryId: string) => Promise<boolean>
}

/** For tests; `nowMs` of `peek` decides expiry. */
export const makeMemoryPendingResearch = (): PendingResearchStore => {
	const records = new Map<string, PendingResearch>()
	return {
		create: async (record) => !records.has(record.deliveryId) && records.set(record.deliveryId, record) === records,
		peek: async (deliveryId, nowMs) => {
			const record = records.get(deliveryId)
			return record !== undefined && record.expiresAt > nowMs ? record : undefined
		},
		take: async (deliveryId) => records.delete(deliveryId),
	}
}

/** What the store needs from a Cosmos container; `fromCosmosContainer` adapts the real SDK, tests pass a fake. */
export interface CosmosItems {
	readonly read: (id: string, pk: string) => Promise<{ readonly resource: Record<string, unknown>; readonly etag: string } | undefined>
	/** False when an item with this id already exists. */
	readonly create: (item: Record<string, unknown>) => Promise<boolean>
	/** Delete one item only if its etag still matches; false when it is gone or changed. */
	readonly removeIfMatch: (id: string, pk: string, etag: string) => Promise<boolean>
}

const hasCode = (error: unknown, ...codes: ReadonlyArray<number>) =>
	typeof error === 'object' && error !== null && 'code' in error && codes.includes(error.code as number)

/** @param container - a container with partition key `/pk` */
export const fromCosmosContainer = (container: Container): CosmosItems => ({
	read: async (id, pk) => {
		const { resource, etag } = await container.item(id, pk).read<Record<string, unknown>>()
		return resource === undefined ? undefined : { resource, etag }
	},
	create: async (item) => {
		try {
			await container.items.create(item)
			return true
		} catch (error) {
			if (hasCode(error, 409)) return false
			throw error
		}
	},
	removeIfMatch: async (id, pk, etag) => {
		try {
			await container.item(id, pk).delete({ accessCondition: { type: 'IfMatch', condition: etag } })
			return true
		} catch (error) {
			if (hasCode(error, 404, 412)) return false
			throw error
		}
	},
})

/** One partition for every record: a callback knows only the run id, and a point read needs the partition key. */
export const PENDING_PARTITION = 'pending-research'

const itemId = (deliveryId: string) => `research:${deliveryId}`

/** Records in Cosmos DB, each with its own `ttl` (the container's default ttl is -1). */
export const makeCosmosPendingResearch = (items: CosmosItems): PendingResearchStore => ({
	create: (record) =>
		items.create({ ...record, id: itemId(record.deliveryId), pk: PENDING_PARTITION, ttl: PENDING_TTL_SECONDS }),
	peek: async (deliveryId, nowMs) => {
		const found = await items.read(itemId(deliveryId), PENDING_PARTITION)
		if (found === undefined) return undefined
		const record = found.resource as unknown as PendingResearch
		if (record.expiresAt <= nowMs) return undefined
		const { repositoryId, installationId, owner, repository, workspace, issueNumber, expiresAt } = record
		return { deliveryId, repositoryId, installationId, owner, repository, workspace, issueNumber, expiresAt }
	},
	// An etag-guarded delete: of two racing callers only one wins.
	take: async (deliveryId) => {
		const found = await items.read(itemId(deliveryId), PENDING_PARTITION)
		if (found === undefined) return false
		return items.removeIfMatch(itemId(deliveryId), PENDING_PARTITION, found.etag)
	},
})
