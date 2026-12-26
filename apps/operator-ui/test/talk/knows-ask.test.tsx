// Asking what the company does before the first call (PANT-3524): with nothing stored the page asks, the person says
// it (fake dictation words here), Save asks for knowledge.add with answering, the person approves in place, and the
// assistant then knows something. Invented text only.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KnowsNothing, knowsNowLine, whatWeDoInput, whatWeDoQuestion } from '../../src/talk/knows';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const HEARD = 'Example Studio designs signs and labels for small shops.';

// The microphone is the dictation button's own test; here it hands over words as if they were heard.
vi.mock('../../src/components/DictationButton', async (actual) => ({
  ...(await actual<typeof import('../../src/components/DictationButton')>()),
  DictationButton: ({ onWords }: { onWords(words: string): void }) => (
    <button type="button" onClick={() => onWords(HEARD)}>
      Speak
    </button>
  ),
}));

function ask(add: () => unknown, approve = vi.fn(async (_id: string) => ({ data: {}, untrusted: {} }))) {
  const stored: { id: string; public: boolean }[] = [];
  const { client, calls } = createFakeClient({
    'knowledge.list': () => ({ entries: [...stored] }),
    'knowledge.add': (() => add()) as never,
  });
  renderScreen(<KnowsNothing slug="desk" name="Emily" company="Example Studio" />, {
    services: fakeServices({
      client,
      person: {
        approve: async (id) => {
          stored.push({ id: 'what-we-do', public: true });
          return approve(id);
        },
      },
    }),
  });
  return { calls, approve };
}

describe('asking what the company does', () => {
  it('empty, then spoken, then stored after approval; the next read knows something', async () => {
    const { calls, approve } = ask(() => ({
      kind: 'pending_approval',
      approval: { id: 'ap_example', summary: 'knowledge.add', expires_at: '2026-12-25T10:00:00Z' },
      untrusted: {},
    }));
    const box = (await screen.findByLabelText(whatWeDoQuestion('Example Studio'))) as HTMLTextAreaElement;
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByRole('button', { name: 'Speak' }));
    expect(box.value).toBe(HEARD);
    expect(calls.filter((c) => c.name === 'knowledge.add')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.querySelector('[data-approval="ap_example"]')).not.toBeNull());
    expect(calls.find((c) => c.name === 'knowledge.add')?.input).toEqual(whatWeDoInput('desk', HEARD));
    expect(whatWeDoInput('desk', HEARD)).toEqual({
      slug: 'desk',
      kind: 'info',
      title: 'What we do',
      body: HEARD,
      public: true,
      answering: true,
    });

    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    expect(await screen.findByText(knowsNowLine('Emily'))).toBeTruthy();
    expect(approve).toHaveBeenCalledWith('ap_example');
    await waitFor(() => expect(calls.filter((c) => c.name === 'knowledge.list')).toHaveLength(2));
  });

  it('a refusal from the server is said in plain words and the words stay in the box', async () => {
    const { OperationError } = await import('../../src/api/client');
    ask(() => {
      throw new OperationError('invalid_input', 'change the type first', 400);
    });
    const box = (await screen.findByLabelText(whatWeDoQuestion('Example Studio'))) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: HEARD } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('change the type first')).toBeTruthy();
    expect(box.value).toBe(HEARD);
  });
});
