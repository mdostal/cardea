// PANT-2911: new models in a family the study already tests are queued for the next run. No network: the catalog is data.
import { describe, expect, it } from 'vitest';
import type { CatalogModel } from '../../../scripts/research/model-study/aggregate.js';
import {
  discover,
  entryForGatewayId,
  familyOf,
  gatewayIdOf,
  mergeList,
} from '../../../scripts/research/model-study/discovery.js';

const now = new Date('2026-12-18T12:00:00Z');
const catalog: CatalogModel[] = [
  { id: 'google/gemini-3.8-flash', type: 'language', released: 100 },
  { id: 'google/gemini-3.9-flash', type: 'language', released: 300 },
  { id: 'google/gemini-4-helium', type: 'language', released: 200 },
  { id: 'google/gemini-live-2', type: 'realtime', released: 400 },
  { id: 'google/gemini-3.9-flash-tts', type: 'speech', released: 400 },
  { id: 'google/gemini-embedding-2', type: 'embedding', released: 400 },
  { id: 'anthropic/claude-haiku-5-6', type: 'language', released: 250 },
  { id: 'openai/gpt-6.2-terra', type: 'language', released: 500 },
  { id: 'brandnew/zeta-1', type: 'language', released: 600 },
  { id: 'google/gemini-2-old', type: 'language', released: 50, deprecated_at: now.getTime() - 1 },
  { id: 'anthropic/claude-image-1', type: 'language', released: 700 },
];
const known = ['google/gemini-3.8-flash', 'anthropic/claude-haiku-5-5', 'openai/gpt-6.1-terra'];

describe('finding new models', () => {
  it('knows a family by its owner and the first word of the name', () => {
    expect(familyOf('google/gemini-3.9-flash')).toBe('google/gemini');
    expect(familyOf('openai/gpt-oss-120b')).toBe('openai/gpt');
    expect(familyOf('anthropic/claude-fable-5-2')).toBe('anthropic/claude');
  });

  it('adds language models in a family already tested, oldest release first, and nothing else', () => {
    const found = discover(catalog, known, now);
    expect(found.families).toEqual(['anthropic/claude', 'google/gemini', 'openai/gpt']);
    // Not a new family (brandnew/), not a voice, an embedding or a realtime model, not retired, not already known.
    expect(found.fresh).toEqual([
      'google/gemini-4-helium',
      'anthropic/claude-haiku-5-6',
      'google/gemini-3.9-flash',
      'openai/gpt-6.2-terra',
    ]);
  });

  it('does not take an untyped transcriber or voice for a language model', () => {
    const speech = [{ id: 'spacexai/grok-stt' }, { id: 'spacexai/grok-voice-3.0' }, { id: 'spacexai/grok-5' }];
    expect(discover(speech, ['spacexai/grok-4.3'], now).fresh).toEqual(['spacexai/grok-5']);
  });

  it('finds nothing twice: a model already queued or tested is known', () => {
    const first = discover(catalog, known, now).fresh;
    expect(discover(catalog, [...known, ...first], now).fresh).toEqual([]);
  });

  it('finds nothing when the catalog is empty', () => {
    expect(discover([], known, now)).toEqual({
      fresh: [],
      families: ['anthropic/claude', 'google/gemini', 'openai/gpt'],
    });
  });
});

describe('the entry that tests a new model', () => {
  const native = { anthropic: 'anthropic', google: 'google', spacexai: 'xai' } as const;

  it("uses the provider's own API when the product calls that provider, the gateway otherwise", () => {
    expect(entryForGatewayId('google/gemini-3.9-flash', native)).toEqual({ id: 'gemini-3.9-flash', route: 'google' });
    expect(entryForGatewayId('spacexai/grok-5', native)).toEqual({ id: 'grok-5', route: 'xai' });
    expect(entryForGatewayId('openai/gpt-6.2-terra', native)).toEqual({
      id: 'gpt-6.2-terra',
      route: 'gateway',
      vendor: 'openai',
    });
  });

  it('gives the gateway id back for a native entry, so that it is not found again', () => {
    const owner = { anthropic: 'anthropic', google: 'google', openai: 'openai', xai: 'spacexai' };
    expect(gatewayIdOf({ id: 'gemini-3.9-flash', route: 'google' }, owner)).toBe('google/gemini-3.9-flash');
    expect(gatewayIdOf({ id: 'grok-5', route: 'xai' }, owner)).toBe('spacexai/grok-5');
    expect(gatewayIdOf({ id: 'gpt-6.2-terra', route: 'gateway', vendor: 'openai' }, owner)).toBe(
      'openai/gpt-6.2-terra',
    );
  });

  it('merges lists without repeating an entry', () => {
    const a = { id: 'x', route: 'google' as const };
    expect(mergeList([a], [a, { id: 'x', route: 'gateway' as const, vendor: 'google' }], [a])).toHaveLength(2);
  });
});
