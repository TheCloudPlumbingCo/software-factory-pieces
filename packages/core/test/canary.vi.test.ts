import { describe, expect, it } from '@effect/vitest'
import { DeliveryId } from '@humanlayer/channels-delivery'
import { Effect } from 'effect'

import { parseResearchCommand } from '../src/channels/ResearchCommand'

describe('core canary', () => {
	it.effect('resolves the shared libraries and parses a command', () =>
		Effect.sync(() => {
			expect(DeliveryId).toBeDefined()
			expect(parseResearchCommand('@bot /research x', 'bot')._tag).not.toBe('NotResearch')
		}),
	)
})
