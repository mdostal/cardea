import { describe, expect, it } from 'vitest';
import { buildMessageRecord, MESSAGE_CAPS } from '../../src/calls/message.js';

const build = (fields: Parameters<typeof buildMessageRecord>[0]['fields']) =>
  buildMessageRecord({
    id: 'msg-1',
    contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
    fields,
    summary: 'A summary.',
    createdAt: 'x',
  });

describe('buildMessageRecord', () => {
  it('fields are sanitised', () => {
    const long = 'a'.repeat(5000);
    const record = build({
      callerName: '  Sam\u0000 Exa\u202Emple\r\n\t ',
      reason: `${long}\u0007`,
      note: `line one\nline two ${long}`,
      callbackNumber: ' +44 20 7946 0958 ',
    });
    expect(record.callerName).toBe('Sam Exa mple');
    expect(record.reason).toHaveLength(MESSAGE_CAPS.reason);
    expect(record.note?.startsWith('line one line two ')).toBe(true);
    expect(record.note).toHaveLength(MESSAGE_CAPS.note);
    for (const value of [record.callerName, record.reason, record.note]) {
      expect(value).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    }
    expect(record.callbackNumber).toBe('+442079460958');
    expect(record.summaryProvenance).toBe('summary');

    const invalid = build({ callbackNumber: `call me at 0900-PREMIUM ${long}\u0000` });
    expect(invalid.callbackNumber?.startsWith('call me at 0900-PREMIUM')).toBe(true);
    expect(invalid.callbackNumber).toHaveLength(MESSAGE_CAPS.callbackNumber);
    expect(invalid.callbackNumber).not.toMatch(/\p{Cc}/u);
  });

  it('drops empty fields', () => {
    const record = build({ callerName: ' \u0000 ', reason: '', note: undefined });
    expect(record).not.toHaveProperty('callerName');
    expect(record).not.toHaveProperty('reason');
    expect(record).not.toHaveProperty('note');
    expect(record).not.toHaveProperty('callbackNumber');
  });
});
