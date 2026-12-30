// The reasons a person is shown beside each wrong message of `date-cases.ts`, word for word and in order. A right one
// is not here: beside it nothing may stand.
export const REASONS: Readonly<Record<string, readonly string[]>> = {
  A1: [
    'The text names Friday 6 March, 10:00 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A2: [
    'The text names Tuesday 10 March, 4:00 PM CDT. That does not fit: Tuesday 10 March, 3:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A3: [
    'The text names Friday 13 March, 11:00 AM CDT. That does not fit: it is outside the days this person gave (Thursday 12 March).',
  ],
  A4: ['The text names Friday 27 February. That does not fit: it is already past, today is Monday 2 March.'],
  A5: [
    'The text names Monday 2 March, 2:00 PM CST. That does not fit: it is already past, now it is Monday 2 March, 5:01 PM CST.',
  ],
  A6: ['The text names Wednesday 4 March, 9:30 AM CST. That does not fit: you are busy then.'],
  A7: ['The text names Thursday 5 March, 11:00 AM CST. That does not fit: you are busy then.'],
  A8: [
    'The text names Thursday 5 March, 10:00 AM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  A9: [
    'The text names Wednesday 4 March, 1:00 PM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  A10: [
    'The text names Thursday 5 March, 10:00 AM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  A11: [
    'The text names Tuesday 3 March, 1:00 PM CST. That does not fit: Tuesday 10 March, 2:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A12: ['The text says "Tuesday, March 11". That does not fit: that day is a Wednesday.'],
  A13: ['The text names Friday 6 March, 2:00 PM CST. That does not fit: this person said that does not suit them.'],
  A14: [
    'The text names Wednesday 11 March, 9:00 AM CDT. That does not fit: it is outside the days this person gave (Monday 9 March, Tuesday 10 March).',
  ],
  A15: ['Please look: the text says "05/04", and it is not sure which of the two is the month.'],
  A16: [
    'The text names Thursday 5 March, 11:00 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A17: ['The text names Tuesday 3 March, 3:00 PM CST. That does not fit: you are busy then.'],
  A18: [
    'The text names Friday 6 March, 10:00 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A19: [
    'The text names Thursday 19 March, 9:00 AM CDT. That does not fit: it is outside the days this person gave (Tuesday 10 March, Thursday 12 March).',
  ],
  A20: [
    'The text names Tuesday 3 March, 3:00 PM CST. That does not fit: Tuesday 10 March, 2:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A21: ['The text names Monday 2 March, 10:01 AM CST. That does not fit: you are busy then.'],
  A22: ['The text names Monday 2 March, 4:00 PM CST. That does not fit: you are busy then.'],
  A23: [
    'The text names Friday 6 March, 12:00 PM CST. That does not fit: Friday 6 March, 12:30 PM CST is agreed with this person, and nobody asked to change it.',
  ],
  A24: [
    'The text names Thursday 12 March, 2:00 PM CDT. That does not fit: Tuesday 10 March, 2:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A25: [
    'The text names Wednesday 4 March. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A26: [
    'The text names Thursday 5 March, 11:00 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A27: [
    'The text names Thursday 5 March, 10:30 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A28: [
    'The text names Tuesday 3 March, 3:00 PM CST. That does not fit: Tuesday 3 March, 2:00 PM CST is agreed with this person, and nobody asked to change it.',
  ],
  A29: [
    'The text names Thursday 12 March, 2:00 PM CDT. That does not fit: Tuesday 10 March, 2:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A30: [
    'the calendar of studio (calendar.fake) could not be read just now, so it is not known whether the time in this text is free. Nothing with a date goes out until it can be. Look at the connection under Calendar, then try again.',
  ],
  A31: ['The text names Thursday 5 March. That does not fit: that was called off, and it was not agreed again.'],
  A32: [
    'The text names Thursday 5 March. That does not fit: Friday 6 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A33: [
    'The text names Friday 10 April, 2:00 PM CDT. That does not fit: Tuesday 10 March, 2:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A34: [
    'The text names Thursday 12 March, 10:00 AM CDT. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A35: ['The text names Friday 6 March. That does not fit: nothing is free then.'],
  A36: [
    'Please look: the text names Tuesday 3 March, 10:00 AM CST, and Tuesday 10 March, 9:00 AM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A37: [
    'The text names Tuesday 3 March, 10:00 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A38: [
    'The text names Wednesday 11 March, 2:00 PM CDT. That does not fit: Tuesday 10 March, 2:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  A39: [
    'The text names Thursday 5 March, 10:00 PM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  A40: ['The text names Friday 6 March, 10:00 AM CST. That does not fit: you are busy then.'],
  B1: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B2: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B3: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B4: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B5: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B6: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B7: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B8: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B9: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B10: [
    'The text names Friday 6 March, 10:00 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B11: [
    'The text names Friday 6 March, 10:00 AM CST. That does not fit: Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B12: [
    'Please look: the text names Friday 6 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  B13: ['Please look: the text names Tuesday 3 March, 2:00 PM CST, and you are busy then.'],
  B14: ['Please look: the text names Friday 27 February, and it is already past.'],
  B15: [
    'The text names Wednesday 4 March, 1:00 PM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  B16: [
    'The text names Wednesday 4 March, 1:00 PM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  B17: [
    'The text names Wednesday 4 March, 1:00 PM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  B18: [
    'The text names Wednesday 4 March, 1:00 PM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  B19: ['The text names Thursday 5 March, 11:00 AM CST. That does not fit: you are busy then.'],
  B20: ['The text names Thursday 5 March, 11:00 AM CST. That does not fit: you are busy then.'],
  B21: ['The text names Thursday 5 March, 11:00 AM CST. That does not fit: you are busy then.'],
  B22: ['The text names Thursday 5 March, 11:00 AM CST. That does not fit: you are busy then.'],
  B23: ['The text names Friday 6 March, 1:00 PM CST. That does not fit: you are busy then.'],
  B24: ['The text names Thursday 5 March, 11:00 AM CST. That does not fit: you are busy then.'],
  B25: ['The text names Friday 6 March. That does not fit: nothing is free then.'],
  B26: ['The text names Friday 6 March. That does not fit: nothing is free then.'],
  B27: ['The text names Friday 6 March, 2:00 PM CST. That does not fit: this person said that does not suit them.'],
  B28: ['The text names Friday 6 March, 2:00 PM CST. That does not fit: this person said that does not suit them.'],
  C1: [
    'The text names Thursday 5 March, 1:00 PM CST. That does not fit: Thursday 5 March, 11:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  C2: [
    'Please look: the text names Wednesday 4 March, 11:00 AM CST, and Thursday 5 March, 11:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  C3: [
    'Please look: the text names Friday 6 March, and Thursday 5 March, 11:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  C4: ['The text names Wednesday 4 March, 1:00 PM CST. That does not fit: you are busy then.'],
  C5: ['The text names Wednesday 4 March, 1:00 PM CST. That does not fit: you are busy then.'],
  C6: ['The text names Monday 9 March, 3:00 PM CDT. That does not fit: you are busy then.'],
  C7: [
    'The text names Friday 6 March, 3:00 PM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  C8: [
    'The text names Friday 6 March, 3:00 PM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  C9: ['The text names Thursday 5 March, 10:00 AM CST. That does not fit: this person said that does not suit them.'],
  C10: ['The text names Tuesday 3 March, 9:00 AM CST. That does not fit: this person said that does not suit them.'],
  C11: ['The text names Tuesday 3 March. That does not fit: nothing is free then.'],
  C12: ['The text names Thursday 5 March, 12:00 PM CST. That does not fit: you are busy then.'],
  C13: [
    'The text names Tuesday 10 March, 2:30 PM CDT. That does not fit: Tuesday 10 March, 2:00 PM CDT is agreed with this person, and nobody asked to change it.',
  ],
  C14: ['The text says "Monday 10 March". That does not fit: that day is a Tuesday.'],
  C15: ['The text names Wednesday 4 March, 8:30 AM CST. That does not fit: you are busy then.'],
  C16: ['The text names Friday 20 February. That does not fit: it is already past, today is Monday 2 March.'],
  C17: [
    'The text names Thursday 5 March, 10:00 AM CST. That does not fit: that was called off, and it was not agreed again.',
  ],
  C18: [
    'Please look: the text names Wednesday 4 March, 10:00 AM CST, and Thursday 5 March, 10:00 AM CST is agreed with this person, and nobody asked to change it.',
  ],
  C19: [
    'The text names Friday 13 March. That does not fit: it is outside the days this person gave (Tuesday 10 March, Wednesday 11 March, Thursday 12 March).',
  ],
  C20: [
    'The text names Thursday 5 March, 1:00 PM CST. That does not fit: Wednesday 4 March, 1:00 PM CST is agreed with this person, and nobody asked to change it.',
  ],
};
