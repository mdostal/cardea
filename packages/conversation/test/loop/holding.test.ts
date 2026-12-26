// PANT-3537: holding lines are held in code, whatever the model writes.
import { describe, expect, it } from 'vitest';
import { beforeParting, createHoldingLines, isHolding } from '../../src/loop/holding.js';

describe('PANT-3537 holding lines', () => {
  it('lets the first one through and takes out one straight after it', () => {
    const lines = createHoldingLines();
    const first = 'Let me think about that. What would the work be?';
    expect(lines.shape(first)).toBe(first);
    lines.said(first);
    expect(lines.shape('Give me a moment on that. Who would pay whom?')).toBe('Who would pay whom?');
  });

  it('keeps the question of a line that holds and asks at once', () => {
    const lines = createHoldingLines();
    lines.said('One moment.');
    expect(lines.shape('While I look into it, what is the project about?')).toBe('What is the project about?');
  });

  it('never lets the same one through twice in a call', () => {
    const lines = createHoldingLines();
    lines.said('Let me think about that. How big is it?');
    lines.said('Thank you, that helps. And when does it start?');
    expect(lines.shape('Let me think about that! And who else is in it?')).toBe('And who else is in it?');
    expect(lines.shape('Let me check my notes on that. And who else is in it?')).toContain('Let me check my notes');
  });

  it('leaves nothing of a reply that only holds again', () => {
    const lines = createHoldingLines();
    lines.said('Hold on.');
    expect(lines.shape('Bear with me.')).toBe('');
  });

  it.each([
    'I was thinking about your ten percent.',
    'Coming back to your offer, it sounds fair.',
    'Somebody will come back to you on Monday.',
    'Let me answer in order.',
    'Tell me about the work.',
  ])('does not take "%s" for one', (line) => {
    expect(isHolding(line)).toBe(false);
  });
});

describe('PANT-3537 the answer in a reply that parts', () => {
  it.each([
    ['Yes, two a year. I will pass your message on. Goodbye!', 'Yes, two a year.'],
    ['We do. We choose them in January.', 'We do. We choose them in January.'],
    ['Thank you for calling. We open at nine.', ''],
  ])('"%s" keeps "%s"', (reply, kept) => {
    expect(beforeParting(reply)).toBe(kept);
  });
});
