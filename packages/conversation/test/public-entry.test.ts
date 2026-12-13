// R0.8, B5.17: the public entry is a closed list of five fields with fixed
// limits. The pinned JSON Schema fails when a field is added, removed or loosened.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PublicEntrySchema } from '../src/public.js';

const valid = {
  id: 'faq-hours',
  kind: 'faq',
  title: 'Opening hours',
  body: 'Open on weekdays.',
  updated_at: '2026-01-15',
};

describe('B5.17 public entry', () => {
  it('PublicEntry field list is pinned', () => {
    // The pinned shape: a change to any field, limit or the closed flag changes this schema.
    expect(z.toJSONSchema(PublicEntrySchema)).toMatchInlineSnapshot(`
      {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "additionalProperties": false,
        "properties": {
          "body": {
            "maxLength": 4000,
            "type": "string",
          },
          "id": {
            "pattern": "^[a-z0-9-]{1,64}$",
            "type": "string",
          },
          "kind": {
            "enum": [
              "faq",
              "offer",
              "info",
            ],
            "type": "string",
          },
          "title": {
            "maxLength": 200,
            "type": "string",
          },
          "updated_at": {
            "format": "date",
            "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$",
            "type": "string",
          },
        },
        "required": [
          "id",
          "kind",
          "title",
          "body",
          "updated_at",
        ],
        "type": "object",
      }
    `);

    expect(Object.keys(PublicEntrySchema.shape)).toEqual(['id', 'kind', 'title', 'body', 'updated_at']);
    expect(PublicEntrySchema.safeParse(valid).success).toBe(true);

    // Closed: an extra field fails the parse.
    expect(PublicEntrySchema.safeParse({ ...valid, contact: 'someone' }).success).toBe(false);
    // Every field is required.
    for (const field of Object.keys(valid)) {
      const { [field as keyof typeof valid]: _dropped, ...rest } = valid;
      expect(PublicEntrySchema.safeParse(rest).success, field).toBe(false);
    }
    // The limits hold at their edges.
    const accepts = (patch: Partial<Record<keyof typeof valid, string>>) =>
      PublicEntrySchema.safeParse({ ...valid, ...patch }).success;
    expect(accepts({ id: 'a'.repeat(64) })).toBe(true);
    expect(accepts({ id: 'a'.repeat(65) })).toBe(false);
    expect(accepts({ id: '' })).toBe(false);
    expect(accepts({ id: 'Faq_Hours' })).toBe(false);
    for (const kind of ['faq', 'offer', 'info']) expect(accepts({ kind }), kind).toBe(true);
    expect(accepts({ kind: 'private' })).toBe(false);
    expect(accepts({ title: 'x'.repeat(200) })).toBe(true);
    expect(accepts({ title: 'x'.repeat(201) })).toBe(false);
    expect(accepts({ body: 'x'.repeat(4000) })).toBe(true);
    expect(accepts({ body: 'x'.repeat(4001) })).toBe(false);
    expect(accepts({ updated_at: '2026-13-01' })).toBe(false);
    expect(accepts({ updated_at: 'yesterday' })).toBe(false);
  });
});
