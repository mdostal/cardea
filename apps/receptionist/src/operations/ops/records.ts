// Fields shared by the messages and calls operations (s1-call-records-ops). Ids are typed record
// ids; an error about one names the field, never the value, so caller text cannot reach a message.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';

/** A message or call id: letters, digits and `_ . : -`, at most 128 characters. */
export const recordIdField = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'not a record id; copy the id from the list command');

export const limitField = z.number().int().min(1).max(500).default(50);

/** Outside text the caller said, returned only as marked untrusted data. */
export const callerText = () => untrusted(z.string(), { source: 'party' }).nullable();

/** The name a number is listed under at the phone company (CNAM, PANT-3641): untrusted, provenance `carrier`. */
export const listedText = () => untrusted(z.string(), { source: 'carrier' }).nullable();

/** The number that called, as the phone company sent it (PANT-3747): untrusted, provenance `carrier`. */
export const numberText = () => untrusted(z.string(), { source: 'carrier' }).nullable();

/** Model-written text from caller words: untrusted data with provenance `summary`. */
export const summaryText = () => untrusted(z.string(), { source: 'summary' });
