// Contacts as operations (M5-K, plan section 4.11): people and organizations in the selected memory
// adapter's knowledge graph, always private. A person is named by phone or email, never by a raw id;
// an adapter with no graph is a plain refusal naming it. Names are text from outside the operator's
// own typing (often copied from a mail or a call), so they come back as marked data with a source.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { OPERATOR_RELATION_VALUES } from '../../knowledge/kinds.js';
import { CONTACT_KINDS, type Contact, type ContactRef, LINK_RELATIONS } from '../../knowledge/service.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { withKnowledge } from './knowledge-access.js';

export const emailField = z.string().trim().toLowerCase().email().max(254);
export const phoneField = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ().-]{3,32}$/, 'must be a phone number, such as +15555550123');
const domainField = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'must be a domain, such as example.com');
const nameField = z.string().trim().min(1).max(200);
const dateField = z.iso.date();

const relationOutput = () =>
  z.strictObject({
    rel: z.enum(LINK_RELATIONS),
    value: untrusted(z.string(), { source: 'operator' }),
    valid_from: z.string().nullable(),
    valid_to: z.string().nullable(),
    status: z.enum(['current', 'ended', 'future']),
  });

const contactOutput = () =>
  z.strictObject({
    kind: z.enum(CONTACT_KINDS),
    name: untrusted(z.string(), { source: 'operator' }),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    domain: z.string().nullable(),
    relations: z.array(relationOutput()),
  });

const present = (contact: Contact): z.infer<ReturnType<typeof contactOutput>> => ({
  kind: contact.kind,
  name: contact.name,
  email: contact.email,
  phone: contact.phone,
  domain: contact.domain,
  relations: contact.relations.map((relation) => ({ ...relation })),
});

const refOf = (input: {
  email?: string | undefined;
  phone?: string | undefined;
  domain?: string | undefined;
  name?: string | undefined;
}): ContactRef => ({
  ...(input.email !== undefined ? { email: input.email } : {}),
  ...(input.phone !== undefined ? { phone: input.phone } : {}),
  ...(input.domain !== undefined ? { domain: input.domain } : {}),
  ...(input.name !== undefined ? { name: input.name } : {}),
});

// --- contacts.add ------------------------------------------------------------------------------

const addInput = z
  .strictObject({
    slug: slugField,
    kind: z.enum(CONTACT_KINDS).default('person'),
    name: nameField,
    email: emailField.optional(),
    phone: phoneField.optional(),
    domain: domainField.optional(),
  })
  .refine((input) => input.kind !== 'person' || input.email !== undefined || input.phone !== undefined, {
    message: 'a person needs --email or --phone, so it can be named later',
    path: ['email'],
  });

const addOutput = z.strictObject({ contact: contactOutput(), created: z.boolean(), adapter: z.string() });

export const contactsAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'contacts.add',
  description:
    "Add a person or organization to the receptionist's knowledge graph, with email, phone and domain keys; contacts are always private.",
  input: addInput,
  output: addOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    return withKnowledge(ctx, input.slug, async (knowledge) => {
      const { contact, created } = await knowledge.addContact(input.kind, input.name, {
        email: input.email,
        phone: input.phone,
        domain: input.domain,
      });
      return { contact: present(contact), created, adapter: knowledge.contactsAdapter };
    });
  },
};

// --- contacts.show / find ----------------------------------------------------------------------

const refInput = z
  .strictObject({
    slug: slugField,
    email: emailField.optional(),
    phone: phoneField.optional(),
    domain: domainField.optional(),
  })
  .refine((input) => input.email !== undefined || input.phone !== undefined || input.domain !== undefined, {
    message: 'name the contact by --email, --phone or --domain',
    path: ['email'],
  });

const showOutput = z.strictObject({ contact: contactOutput() });

export const contactsShowOperation: Operation<typeof refInput, typeof showOutput> = {
  name: 'contacts.show',
  description: 'Show one contact, named by email, phone or domain, with its relations and whether each has ended.',
  input: refInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, input) {
    return withKnowledge(ctx, input.slug, async (knowledge) => {
      const contact = await knowledge.showContact(refOf(input));
      if (contact === undefined) {
        throw new RefusedOperationError(
          `There is no such contact on ${input.slug}; run cardea contacts find ${input.slug}.`,
        );
      }
      return { contact: present(contact) };
    });
  },
};

const findInput = z
  .strictObject({
    slug: slugField,
    email: emailField.optional(),
    phone: phoneField.optional(),
    domain: domainField.optional(),
    name: z.string().trim().min(1).max(200).optional(),
  })
  .refine(
    (input) =>
      input.email !== undefined || input.phone !== undefined || input.domain !== undefined || input.name !== undefined,
    { message: 'search by --email, --phone, --domain or --name', path: ['name'] },
  );

const findOutput = z.strictObject({ contacts: z.array(contactOutput()) });

export const contactsFindOperation: Operation<typeof findInput, typeof findOutput> = {
  name: 'contacts.find',
  description: 'Find contacts by email, phone, domain or words in their name.',
  input: findInput,
  output: findOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, input) {
    return withKnowledge(ctx, input.slug, async (knowledge) => ({
      contacts: (await knowledge.findContacts(refOf(input))).map(present),
    }));
  },
};

// --- contacts.link -----------------------------------------------------------------------------

const linkInput = z
  .strictObject({
    slug: slugField,
    email: emailField.optional(),
    phone: phoneField.optional(),
    rel: z.enum(LINK_RELATIONS),
    value: z.enum(OPERATOR_RELATION_VALUES).optional(),
    org_domain: domainField.optional(),
    org_name: nameField.optional(),
    valid_from: dateField.optional(),
    valid_to: dateField.optional(),
  })
  .refine((input) => input.email !== undefined || input.phone !== undefined, {
    message: 'name the person by --email or --phone',
    path: ['email'],
  })
  .refine((input) => input.rel !== 'relates_to_operator' || input.value !== undefined, {
    message: `relates_to_operator needs --value (${OPERATOR_RELATION_VALUES.join(', ')})`,
    path: ['value'],
  })
  .refine((input) => input.rel !== 'works_at' || input.org_domain !== undefined || input.org_name !== undefined, {
    message: 'works_at needs --org-domain or --org-name',
    path: ['org_domain'],
  })
  .refine(
    (input) => input.valid_from === undefined || input.valid_to === undefined || input.valid_from <= input.valid_to,
    { message: 'valid_to is before valid_from', path: ['valid_to'] },
  );

export const contactsLinkOperation: Operation<typeof linkInput, typeof showOutput> = {
  name: 'contacts.link',
  description:
    'Link a person: works_at an organization, or relates_to_operator as client, past_client, partner, colleague, vendor, friend, imported or unknown, with an optional valid_from and valid_to.',
  input: linkInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    return withKnowledge(ctx, input.slug, async (knowledge) => ({
      contact: present(
        await knowledge.linkContact(refOf({ email: input.email, phone: input.phone }), {
          rel: input.rel,
          value: input.value,
          organization:
            input.rel === 'works_at' ? refOf({ domain: input.org_domain, name: input.org_name }) : undefined,
          valid_from: input.valid_from,
          valid_to: input.valid_to,
        }),
      ),
    }));
  },
};

export const CONTACTS_OPERATIONS = [
  contactsAddOperation,
  contactsShowOperation,
  contactsFindOperation,
  contactsLinkOperation,
] as const;
