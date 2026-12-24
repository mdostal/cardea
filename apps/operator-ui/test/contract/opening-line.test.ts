// The opening line the Characters preview shows is the one the receptionist says (PANT-3380).
import { describe, expect, it } from 'vitest';
import {
  renderOpeningLine,
  DEFAULT_MEETING_OPENING_LINE as SERVER_DEFAULT,
} from '../../../receptionist/src/meetings/behaviour/lines.ts';
import { DEFAULT_MEETING_OPENING_LINE, openingLine } from '../../src/screens/opening-line';

describe('the opening line in the character preview', () => {
  it('uses the default line of the server', () => {
    expect(DEFAULT_MEETING_OPENING_LINE).toBe(SERVER_DEFAULT);
  });

  it.each([
    ['default', 'Ada', 'Example Desk'],
    ['default', 'Example  desk', 'Example Desk'],
    ['Hi, {name} here for {answersFor}. {receptionistName} listens.', 'Ada', 'Example Desk'],
  ])('renders %j as the server does', (setting, name, answersFor) => {
    const template = setting === 'default' ? SERVER_DEFAULT : setting;
    expect(openingLine(setting, name, answersFor)).toBe(
      renderOpeningLine(template, { receptionistName: name, answersFor }),
    );
  });
});
