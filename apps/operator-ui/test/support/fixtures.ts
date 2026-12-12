import type { StreamEvent } from '../../src/api/events';
import sample from '../fixtures/events/sample.events.json' with { type: 'json' };

/** The hand-written sample call, in `seq` order. */
export const SAMPLE_EVENTS: readonly StreamEvent[] = sample.events as unknown as StreamEvent[];
export const SAMPLE_SLUG: string = sample.slug;
