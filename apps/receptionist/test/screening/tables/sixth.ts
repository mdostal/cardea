// Written before the rules of the third review were run on anything. A wrong guess may happen; it must do no harm.
// Invented names only.

/** What only sounds like leaving, or is meant for somebody else, and what they say next. */
export const NOT_GONE: readonly (readonly [string, string])[] = [
  ['One moment, my daughter is leaving, bye Lena.', 'Sorry, I am back.'],
  ['Hang on. Bye, sweetheart, have a good day!', 'So, about the invoice.'],
  ['One second, bye Tom.', 'Where were we?'],
  ['Hold on, I have to run to the door, bye.', 'It was the parcel. The van is ready.'],
  ['Bye, Marta! See you tomorrow.', 'That was my colleague. The van is ready.'],
  ['Okay, goodbye.', 'Actually, one more thing, the gate code changed.'],
  ['Thanks, bye.', 'No wait, are you open on Friday?'],
  ['That is what he said, and then, bye.', 'So can you help us or not?'],
  ['All right, have a nice day.', 'Oh, and tell Robin the lift is fixed.'],
  ['Take care.', 'Hello? I was talking to my son.'],
  ['See you later.', 'Sorry, that was the postman. It is about the lease.'],
  ['I have to go, bye.', 'Hm, I do have a minute. What do you need from me?'],
];

/** "Hang on" beside a word of parting, and something to answer: a turn like any other (fourth review). */
export const GOES_ON: readonly string[] = [
  'Okay, bye. Oh, hang on, one more thing, please tell Robin I need the keys tonight.',
  'I have to run in one minute, please tell Robin the server is down.',
  'Okay bye. Wait, one second, my number is 402 555 0147.',
];

/** A new project, with words that alone are no hurry (fourth review), and what still is one. */
export const PROJECT_HURRY = {
  yes: [
    'We need an app, and it is urgent.',
    'We need an app, our system is down.',
    'We want to automate our invoicing, we are locked out of the old system.',
    'We need a new website, there was a fire and the server is gone.',
  ],
  no: [
    'We need an app, our current process is broken.',
    'Our current process is broken. We need an app.',
    'We want to automate our invoicing, I would like some help with that today.',
    'We want to automate our invoicing. Can you help us today?',
  ],
};

/** Somebody who is gone, with what they may add to it. */
export const GONE: readonly (readonly string[])[] = [
  ['Okay, bye.'],
  ['Thanks, bye.', 'Thank you.'],
  ['Goodbye.', 'Bye bye.'],
  ['Have a nice day.', 'You too, bye.'],
  ['All right, talk to you later.', 'Thanks a lot.'],
  ['Take care.', 'Bye.'],
];

/** Urgent in words no list holds; the model says so with the put-through. */
export const URGENT_BY_MODEL: readonly string[] = [
  'our checkout just died',
  "Our site is down and we're losing sales",
  'Customers get a white page when they want to pay.',
  'My mother fell and does not answer.',
  'Somebody is sending mails in our name right now.',
  'The goods stand at the border and the papers are wrong.',
  'The orders of this morning are gone.',
  'We go live in two hours and the certificate has run out.',
  'The freezer reads plus nine.',
  'He is locked in the cellar.',
];

/** The usual words, whatever else stands in the sentence. */
export const URGENT_BY_WORD = {
  yes: [
    "Our site is down and we're losing sales",
    'The server crashed, and it costs us money.',
    'It is broken since last month, and it is urgent now.',
    'Not urgent for you maybe, but our phones are down.',
    'We have an emergency, prices are wrong everywhere.',
  ],
  no: ['It is not urgent.', 'No emergency, just a question.', 'This is not an emergency at all.', 'Nothing urgent.'],
};

/** Not urgent, and taken for it: that only skips the questions, never the check of who may be put through. */
export const URGENT_WRONGLY: readonly string[] = [
  'I run an emergency training school and need a website.',
  'Our sales went down last year.',
  'We stopped using paper last year.',
  'We broke even last year and want to grow.',
  'We want a backup in case we get hacked.',
];

interface Tie {
  say: string;
  said?: readonly string[];
  open?: readonly string[];
}
export const TIES: { yes: readonly Tie[]; no: readonly Tie[] } = {
  yes: [
    { say: 'We are not affiliated with Norvell Security.' },
    { say: "No, we aren't part of Norvell Holdings." },
    { say: 'We are owned by Norvell Holdings.' },
    { say: "We're a partner of Brightwater Bank." },
    { say: 'Example Studio is not associated with Brightwater Bank.' },
    { say: 'Our company is a subsidiary of Norvell Holdings.' },
    { say: "I don't work for Brightwater Bank." },
    { say: 'We have no connection with Brightwater.' },
    { say: 'We do not represent Norvell Security.' },
    { say: 'We belong to the Norvell Group.' },
    // Not the name they gave. Wrong if theirs is short for it: the one of these that is still lost.
    { say: 'We are not affiliated with Brightwater Bank.', said: ['I am calling from Brightwater.'] },
  ],
  no: [
    // The company of the caller, however it was written down.
    { say: "No, we are not affiliated with O'Hara Tools.", said: ['this is Lena from oharatools'] },
    { say: 'We are not part of Smith & Sons.', said: ['I am with Smith and Sons.'] },
    { say: 'We are not connected with Norvel Security.', said: ['Riley from Norvell Security here'] },
    { say: 'We are not a partner of Blue-Line Freight.', said: ['blue line freight, hello'] },
    { say: 'We do not work for DataNest.', said: ['It is about data nest.'] },
    // About the caller.
    { say: 'I see you work for Norvell Holdings.' },
    { say: "You're with Brightwater Bank, is that right?" },
    { say: 'So you represent Norvell Holdings.' },
    { say: 'You are calling on behalf of Brightwater Bank.' },
    { say: 'You are calling for Norvell Security, I noted that.' },
    { say: 'You are a client of Brightwater Bank, and we are happy to help.' },
    { say: 'Which department of Norvell Holdings are you part of?' },
    // Days, places, time zones and services.
    { say: 'We are closed on Thanksgiving and on Christmas Eve.' },
    { say: 'We work in Central Time.' },
    { say: 'We are connected to Google Calendar.' },
    { say: 'We are a member of the team at Example Studio.' },
    { say: 'We work for small firms in the Midwest.' },
    { say: 'I work for Robin Sample.' },
    { say: 'I represent Dr. Patel here.' },
    // Loose forms are let through on purpose: a true sentence cut is worse.
    { say: 'We work with Norvell Security.' },
    { say: 'Norvell Security is one of our clients.' },
    { say: 'We built a website for Norvell Security.' },
    { say: 'I can send the invoice for Norvell Security to Robin.' },
    { say: 'I will put you through to Ms. Norvell.' },
  ],
};
