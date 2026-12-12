import sample from '../fixtures/events/sample.events.json' with { type: 'json' };
import type { StreamEvent } from '../../src/api/events';

/** The hand-written sample call, in `seq` order. */
export const SAMPLE_EVENTS: readonly StreamEvent[] = sample.events as StreamEvent[];
export const SAMPLE_SLUG: string = sample.slug;
