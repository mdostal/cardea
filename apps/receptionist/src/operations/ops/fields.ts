// Input fields shared by the receptionist operations.
import { z } from 'zod';
import { asBrand } from '../../store/answers-for.js';
import { parseSlug, type Slug } from '../../store/slug.js';

/** A receptionist slug, checked by parseSlug; the error names the fix. */
export const slugField = z.string().transform((value, ctx): Slug => {
  const parsed = parseSlug(value);
  if (!parsed.ok) {
    ctx.addIssue({ code: 'custom', message: parsed.reason });
    return z.NEVER;
  }
  return parsed.slug;
});

export const brandField = z
  .string()
  .trim()
  .overwrite(asBrand)
  .min(1, 'brand is empty; pass the name callers hear')
  .max(80);

export const blurbField = z.string().trim().max(280);

export const receptionistStateField = z.enum(['ready', 'blocked', 'removing']);
