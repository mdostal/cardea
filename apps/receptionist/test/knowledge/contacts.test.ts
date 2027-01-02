// M5.28: a person with an email and a phone, linked as a past client for a closed period, is found by
// either key, and contacts.show reports that the relation has ended.
import { describe, expect, it } from 'vitest';
import { knowledgeHome } from './ops-support.js';

interface ShownContact {
  name: string;
  email: string | null;
  phone: string | null;
  relations: { rel: string; value: string; valid_from: string | null; valid_to: string | null; status: string }[];
}

const PERSON = { slug: 'studio', kind: 'person', name: 'Sam Example', email: 'Sam@Example.com', phone: '+13125550123' };

describe('M5.28 find by key and relation window', () => {
  it('finds a past client by either key and shows the relation as ended', async () => {
    const h = await knowledgeHome();
    const added = (await h.invoke('contacts.add', PERSON)) as { created: boolean; adapter: string };
    expect(added.created).toBe(true);
    expect(added.adapter).toBe('memory.builtin');

    await h.invoke('contacts.link', {
      slug: 'studio',
      email: 'sam@example.com',
      rel: 'relates_to_operator',
      value: 'past_client',
      valid_from: '2021-01-01',
      valid_to: '2023-06-30',
    });

    const byEmail = (await h.invoke('contacts.show', { slug: 'studio', email: 'sam@example.com' })) as {
      contact: ShownContact;
    };
    const byPhone = (await h.invoke('contacts.show', { slug: 'studio', phone: '+13125550123' })) as {
      contact: ShownContact;
    };
    expect(byPhone.contact).toEqual(byEmail.contact);
    expect(byEmail.contact.email).toBe('sam@example.com');
    expect(byEmail.contact.relations).toEqual([
      {
        rel: 'relates_to_operator',
        value: 'past_client',
        valid_from: '2021-01-01',
        valid_to: '2023-06-30',
        status: 'ended',
      },
    ]);

    const found = (await h.invoke('contacts.find', { slug: 'studio', phone: '+13125550123' })) as {
      contacts: ShownContact[];
    };
    expect(found.contacts.map((contact) => contact.name)).toEqual(['Sam Example']);
  });

  it('adding the same person again changes nothing new', async () => {
    const h = await knowledgeHome();
    await h.invoke('contacts.add', PERSON);
    const again = (await h.invoke('contacts.add', { ...PERSON, phone: undefined })) as { created: boolean };
    expect(again.created).toBe(false);
    const found = (await h.invoke('contacts.find', { slug: 'studio', email: 'sam@example.com' })) as {
      contacts: unknown[];
    };
    expect(found.contacts).toHaveLength(1);
  });

  it('links a person to the organization they work at', async () => {
    const h = await knowledgeHome();
    await h.invoke('contacts.add', PERSON);
    await h.invoke('contacts.add', { slug: 'studio', kind: 'organization', name: 'Example Co', domain: 'example.com' });
    const linked = (await h.invoke('contacts.link', {
      slug: 'studio',
      phone: '+13125550123',
      rel: 'works_at',
      org_domain: 'example.com',
    })) as { contact: ShownContact };
    expect(linked.contact.relations).toEqual([
      { rel: 'works_at', value: 'Example Co', valid_from: null, valid_to: null, status: 'current' },
    ]);
  });

  it('refuses a relation value outside the closed list, a person without a key, and a reversed period', async () => {
    const h = await knowledgeHome();
    await h.invoke('contacts.add', PERSON);
    await expect(
      h.invoke('contacts.link', {
        slug: 'studio',
        email: 'sam@example.com',
        rel: 'relates_to_operator',
        value: 'boss',
      }),
    ).rejects.toThrow();
    await expect(h.invoke('contacts.add', { slug: 'studio', kind: 'person', name: 'No Keys' })).rejects.toThrow(
      /email|phone/,
    );
    await expect(
      h.invoke('contacts.link', {
        slug: 'studio',
        email: 'sam@example.com',
        rel: 'relates_to_operator',
        value: 'client',
        valid_from: '2024-01-01',
        valid_to: '2023-01-01',
      }),
    ).rejects.toThrow(/before valid_from/);
    await expect(h.invoke('contacts.show', { slug: 'studio', email: 'nobody@example.com' })).rejects.toThrow();
  });

  it('works from the CLI, naming the person by email', async () => {
    const h = await knowledgeHome();
    const add = await h.run(['contacts', 'add', 'studio', '--name', 'Sam Example', '--email', 'sam@example.com']);
    expect(add.err).toBe('');
    const link = await h.run([
      'contacts',
      'link',
      'studio',
      'relates_to_operator',
      '--email',
      'sam@example.com',
      '--value',
      'client',
    ]);
    expect(link.err).toBe('');
    expect(link.code).toBe(0);
    const show = await h.run(['contacts', 'show', 'studio', '--email', 'sam@example.com', '--json']);
    expect(show.code).toBe(0);
    expect(show.out).toContain('client');
  });
});
