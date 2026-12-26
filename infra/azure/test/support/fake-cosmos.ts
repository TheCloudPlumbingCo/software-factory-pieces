/** An in-memory stand-in for a Cosmos container with partition key `/pk`: create refuses an existing id, and every write has a new etag. */
import type { CosmosItems } from '../../src/PendingResearch'

export interface FakeCosmos extends CosmosItems {
	/** Every stored item of one partition, by id. */
	readonly items: (pk: string) => ReadonlyMap<string, Record<string, unknown>>
}

export const makeFakeCosmos = (): FakeCosmos => {
	const stored = new Map<string, { readonly resource: Record<string, unknown>; readonly etag: string }>()
	let etags = 0
	const key = (id: string, pk: string) => `${pk}|${id}`
	return {
		items: (pk) =>
			new Map([...stored.values()].filter(({ resource }) => resource.pk === pk).map(({ resource }) => [resource.id as string, resource])),
		read: async (id, pk) => stored.get(key(id, pk)),
		create: async (item) => {
			const itemKey = key(item.id as string, item.pk as string)
			if (stored.has(itemKey)) return false
			stored.set(itemKey, { resource: item, etag: `"etag-${++etags}"` })
			return true
		},
		removeIfMatch: async (id, pk, etag) => stored.get(key(id, pk))?.etag === etag && stored.delete(key(id, pk)),
	}
}
