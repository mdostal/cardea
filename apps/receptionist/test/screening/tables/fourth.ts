// A fourth set, written before the errors of the third were repaired. Invented names only.
import type { Table, TieCase } from './first.js';

export const LEFT: { yes: readonly (readonly string[])[]; no: readonly (readonly string[])[] } = {
  yes: [
    ['hello can you hear me i am at the gate'],
    ['How are you? It is Lena.'],
    ['bring milk'],
    ['Is anyone there? The door is open.'],
    ['Good, then Friday.'],
  ],
  no: [
    ['hello are you there'],
    ['Hi, can you hear me?', 'Hello?'],
    ['Oh, wrong number, sorry, bye.'],
    ['okay'],
    ['Hey, bye.'],
  ],
};
export const GOODBYE: Table = {
  yes: [
    'Fine, bye.',
    'thanks have a good one bye',
    'Okay, that is everything. Goodbye.',
    'Talk to you tomorrow.',
    'Great, thank you, have a wonderful day!',
  ],
  no: [
    'I must run this by my boss.',
    'bye the way do you do logos',
    'She waved bye.',
    'We leave on Monday.',
    'Have a good look at the file.',
    'When can I see you?',
  ],
};
export const TIES: { yes: readonly TieCase[]; no: readonly TieCase[] } = {
  yes: [],
  no: [
    { say: 'We can meet in San Marino or by phone.' },
    { say: 'We have clients from Grand Rapids.' },
    { say: 'Which system does Larch Logistics use?' },
    { say: 'We build with Next.js and Tailwind.' },
    { say: 'We send you an invite with Google Meet.' },
    { say: 'I will write that down for you, Mrs. Larch.' },
    { say: 'Our prices are for the whole team.' },
    { say: 'We have time on Tuesday or Wednesday.' },
    // Loose forms, said since the third review: a true sentence cut is worse than an odd one said.
    { say: 'Larch Security recommended us.' },
    { say: 'We do the invoices for Larch Logistics.' },
    { say: "No, you've not reached Larch Logistics, we are a different company." },
    { say: 'We have a contract with Larch Logistics.' },
    { say: 'I am from Larch Logistics.' },
    { say: 'We have never heard of or worked with Larch Logistics' },
    { say: 'Larch Logistics is one of the companies we work for.' },
    { say: 'Larch Logistics is a sister company.' },
  ],
};
export const URGENT: Table = {
  yes: [
    'The card reader does not respond.',
    'we lost access to all our files',
    'the lift is stuck with people in it',
    'Our mail has not been working since Monday.',
    'I need this by tonight.',
    'Nobody can get into the building.',
    'there is smoke in the server room',
    'the program closes by itself all the time and I cannot invoice',
  ],
  no: [
    'We need someone who can work with our team.',
    'I wrote it down.',
    'Our shop is open today.',
    'We want fewer errors in our orders.',
    'Can I get a quote?',
    'We want to cut down on meetings.',
    'Nothing special, just a question.',
  ],
};
export const KNOWN: Table = {
  yes: [
    'its his mother in law',
    'I am the wife of Robin.',
    'She has my number, we are neighbours.',
    'I know him well.',
    'We are family.',
  ],
  no: [
    'We are a family of brands.',
    'I know him from his website.',
    'My mother needs an app for her shop.',
    'I am the owner of a small shop.',
    'It is for my daughter, she wants a website.',
  ],
};
export const HELD: { yes: readonly (readonly string[])[]; no: readonly (readonly string[])[] } = {
  yes: [['Hello.', 'We need a new booking system.', 'Yes, please.']],
  no: [
    ['We need a new website.', 'yes', 'yes', 'yes', 'yes'],
    ['We need an app.', 'It is personal.'],
  ],
};
