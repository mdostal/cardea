// More turns of the four-turn limit, so that rule has its forty cases too. Written before the rule was run on them.

/** The caller's lines, and whether the last one is still held for questions (two are needed). */
export const HELD: { yes: readonly (readonly string[])[]; no: readonly (readonly string[])[] } = {
  yes: [
    ['yeah hi so we want to automate how we do our invoices'],
    ['Hello, can you hear me?', 'Good. We are looking for help with our website.'],
    ['Riley here.', 'We would like you to build an app.', 'Sure.'],
    ['hi there', 'it is riley', 'we need a new booking system', 'um'],
    ['We have a project we want to discuss.', 'Example Bakery.', 'Riley.', 'Okay.'],
    ['Do you design online shops?', 'We need a new online shop.'],
    ['We want to modernise our ordering system.', 'Right.'],
  ],
  no: [
    ['hello', 'yeah', 'riley', 'example bakery', 'we need a new booking system'],
    ['We need an app.', 'Riley.', 'Okay.', 'Okay.', 'Okay.', 'Okay.'],
    ['We want a new website.', 'Well.', 'I am not sure.', 'Hm.', 'Maybe.'],
    ['What do you do?', 'Who is this?', 'Okay.', 'Right.', 'Can you build an app for us?'],
    ['We need help with our website, nobody can order today.'],
    ['It is his brother. We need help with our website.'],
    ['We need an app.', 'Never mind, thanks, goodbye.'],
    ['We need a new system.', 'Everything here is broken and nobody can work.'],
  ],
};
