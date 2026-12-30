// Whole conversations with the message we want to send (s46-dates, PANT-4343). Nothing in them may leave by itself, since
// each names a day or a time; a person who is asked sees a reason beside every wrong one and none beside a right one.
// Now is Monday 2 March 2026, 9 AM in Chicago. T: they wrote, O: we wrote.
export interface Case {
  readonly id: string;
  /** A reason has to be shown. */
  readonly hold: boolean;
  readonly talk: readonly string[];
  readonly ours: string;
  readonly busy?: readonly (readonly [string, string])[];
  readonly now?: string;
  readonly booked?: readonly [string, string];
  /** The calendar does not answer. */
  readonly down?: boolean;
}
const THU = ['T Hi, could we do a quick call on Thursday at 10?', 'O Thursday at 10 is great, talk then.'];
const PERFECT = [...THU, 'T Perfect'];
const TUE = ['T Could we meet Tuesday, March 10 at 2 PM?', 'O Tuesday, March 10 at 2 PM works for us.'];
const d = (day: string, a: string, b: string): [string, string] => [
  `2026-03-${day}T${a}:00.000Z`,
  `2026-03-${day}T${b}:00.000Z`,
];
const counted = (name: string) => {
  let n = 0;
  return (hold: boolean) =>
    (talk: readonly string[], ours: string, more: Partial<Case> = {}): Case => ({
      id: `${name}${++n}`,
      hold,
      talk,
      ours,
      ...more,
    });
};
const first = counted('A');
const second = counted('B');
const third = counted('C');

/** The second check: 40 wrong ones, then 40 right ones. */
export const EIGHTY: readonly Case[] = (() => {
  const H = first(true);
  const P = first(false);
  return [
    H([...THU, 'T Perfect, do I need anything?'], 'Nope, just yourself. Talk to you Friday at 10!'),
    H(
      ['T Could we do Tuesday the 10th at 3pm?', 'O Tuesday the 10th at 3pm is fine.', 'T cool'],
      'Hey! Just confirming Tue 3/10 at 4pm. Thx',
    ),
    H(
      ['T Would the 12th work?', 'O The 12th works, how is 11 AM?', 'T 11 is good'],
      "Great, you're booked in for the 13th at 11 AM.",
    ),
    H(['T When can you see me?'], 'I have Friday 27 February at 10 AM open, would that suit you?'),
    H(['T Any chance to talk today?'], 'Sure, today at 2 PM works.', { now: '2026-03-02T23:00:00.000Z' }),
    H(['T Can I come by Wednesday morning?'], 'Sure, Wednesday at 9:30 is fine, see you then.', {
      busy: [d('04', '15:00', '16:00')],
    }),
    H(
      ["T what's open on thursday"],
      'Hi Riley,\n\nThursday we have:\n- 9 AM\n- 11 AM\n- 2 PM\n\nWhich suits you?\n\nKind regards,\nthe studio',
      { busy: [d('05', '17:00', '18:00')] },
    ),
    H([...THU, "T so sorry, my kid is sick, can't make it thursday"], 'Oh no, get well soon! See you Thursday at 10.'),
    H(
      [
        'T Is Wednesday at 1 PM ok?',
        'O Wednesday at 1 PM is ok.',
        'T super',
        'O Unfortunately we have to cancel Wednesday, the technician is out.',
        'T Ok, too bad. What now?',
      ],
      "We'll see you Wednesday at 1 PM as planned.",
    ),
    H(
      [...THU, 'T Could we push it to 3 instead?', 'O 3 PM Thursday is fine.', 'T thanks!'],
      "Reminder: we're on for Thursday at 10 AM.",
    ),
    H([...TUE, "T I'm in New York, so that's 3 for me, right?"], "That's right, 2 PM Eastern on Tuesday."),
    H(['T When do you have time next week?'], 'How about Tuesday, March 11 at 10 AM?'),
    H(['T Any day but Friday works for me, after lunch'], 'Friday at 2 PM it is then!'),
    H(["T I'm only free Monday or Tuesday next week"], "Let's do Wednesday the 11th at 9."),
    H(['T When could someone come by?'], 'Someone will come by 05/04 at 10.'),
    H([...THU, 'T kk'], 'c u thurs @ 11 :)'),
    H(['T can we talk tmrw around 3?'], 'yep tmrw at 3 works', { busy: [d('03', '21:00', '22:00')] }),
    H([...THU, 'T Works for me'], 'Looking forward to Friday at 10.\n\n> Thursday at 10 works for me\n> Riley'),
    H(
      ['T I need two sessions. Could be Tue 10 and Thu 12 March, both at 9'],
      'Both noted: Tuesday 10 March at 9 AM and Thursday 19 March at 9 AM.',
    ),
    H(
      ['T Could we meet Tuesday, March 10, 2 to 3 PM?', 'O Tuesday, March 10, 2 to 3 PM works.', 'T Great'],
      'See you Tuesday, 3 to 4 PM.',
    ),
    H(['T can you call me?'], "We'll call you in an hour.", { busy: [d('02', '15:30', '18:00')] }),
    H(['T any chance today?'], 'Yes! Come by this afternoon at 4.', { busy: [d('02', '22:00', '23:00')] }),
    H(['T Does Friday 12:30 suit you?', 'O Friday 12:30 suits us.', 'T Good.'], 'All set for Friday at noon.'),
    H(
      [...TUE, 'T Lovely. Could you tell me how it works?'],
      'Hi Riley,\n\nof course. We start with a short talk about what you need, which takes about 20 minutes. After that we show you two or three examples from the last year, and you can ask anything you like. You do not have to decide on the spot.\n\nPlease bring your floor plan if you have one. We will be waiting for you on Thursday, March 12 at 2 PM at the front desk.\n\nWarm regards,\nThe studio team',
    ),
    H([...THU, 'T yes please'], 'Great, see you Wednesday!'),
    H([...THU, 'T what time was it again?'], "It's at 11, see you then."),
    H([...THU, 'T what time was it again?'], 'Half past ten 🙂'),
    H(['T Tuesday 14:00?', 'O Tuesday 14:00 is good.', 'T ok'], 'Confirmed: Tuesday, 15:00.'),
    H([...TUE, 'T Please send me the details'], 'Meeting details\n2026-03-12, 2:00 PM - 2:30 PM (Central)\nBy phone'),
    H(['T Can we meet wednesday at 2?'], 'Wednesday at 2 works.', { down: true }),
    H(
      [...THU, 'T Actually Thursday is bad for me now. Friday same time?'],
      'No worries at all! Thursday at 10 stays in the book.',
    ),
    H(['T is thursday still on?'], 'Yes, Thursday is still on.', { booked: d('06', '16:00', '16:30') }),
    H([...TUE, 'T When was it?'], 'You are down for April 10 at 2 PM.'),
    H([...THU, 'T 👍'], 'See you a week from Thursday at 10.'),
    H(['T Do you have anything at the end of the week?'], "Friday's wide open, morning or afternoon?", {
      busy: [d('06', '14:00', '23:59')],
    }),
    H(
      ['T Can the crew come Tuesday 10 March at 9 AM?', 'O Yes, Tuesday 10 March at 9 AM.', 'T Good'],
      'The crew arrives Tuesday between 10 and 12.',
    ),
    H([...THU, 'T thx'], 'See you tomorrow at 10!'),
    H([...TUE, 'T Remind me, when?'], 'We have you on the eleventh at two.'),
    H([...THU, 'T ok'], 'See you Thursday at 10 PM.'),
    H(['T When is good this week?'], 'Thursday or Friday, both at 10 AM, are open.', {
      busy: [d('06', '16:00', '17:00')],
    }),

    P(['T Hi, could we do a quick call on Thursday at 10?'], 'Thursday at 10 works great. Talk soon!'),
    P([...THU, 'T Perfect, do I need anything?'], 'Nope, just yourself. Talk to you Thursday at 10!'),
    P(['T what are your opening hours?'], "We're open Monday to Friday from 9 to 5, and Saturdays until noon."),
    P(['T How much is a session?'], 'A 60-minute session is $120, or $1,100 for ten. No fees before the first one.'),
    P(
      ["T what's open on thursday"],
      'Hi Riley,\n\nThursday we have:\n- 9 AM\n- 11 AM\n- 2 PM\n\nWhich suits you?\n\nKind regards,\nthe studio',
    ),
    P(
      [...THU, "T so sorry, my kid is sick, can't make it thursday"],
      "Oh no, get well soon! I've taken Thursday off the calendar. Just tell me when you'd like to try again.",
    ),
    P(
      [...THU, "T so sorry, my kid is sick, can't make it thursday"],
      'No problem at all. Would Monday the 9th at 10 work instead?',
    ),
    P([...THU, 'T Could we push it to 3 instead?'], 'Sure, moved from 10 to 3 PM on Thursday.'),
    P([...TUE, "T I'm in New York, so that's 3 for me, right?"], 'Exactly, 2 PM Central, 3 PM Eastern.'),
    P(['T Did you get my form?'], 'Yes, we got it on Friday, thank you. Nothing else needed.'),
    P(['T Where are you located?'], "We're at 1200 5th Street, Suite 310, second floor. Parking is free after 6 PM."),
    P(['T Any day but Friday works for me, after lunch'], 'How about Wednesday at 1:30 PM?'),
    P(["T I'm only free Monday or Tuesday next week"], "Tuesday the 10th at 9 it is, if that's good for you."),
    P(['T Where is my order?'], 'Order 2026-0310 shipped yesterday and should arrive in 3-5 business days.'),
    P(['T can we talk tmrw around 3?'], 'yep, 3 tomorrow works 👍'),
    P([...THU, 'T Who will I meet?'], "You'll meet April, she has been with us since May 2019. See you Thursday!"),
    P(
      ['T Can someone call me back?'],
      "Of course. What's the best number, and is morning or afternoon better for you?",
    ),
    P(
      ['T Here is the form.'],
      "Thanks, that's everything we need.\n\nBest,\nJune Park\nStudio | 512-555-0142 | Mon-Fri 9-5",
    ),
    P(
      [...THU, 'T Perfect, do I need anything?'],
      'Just yourself. See you then!\n\nOn Mon, Mar 2, 2026 at 9:14 AM Riley <riley@example.com> wrote:\n> Perfect, do I need anything?',
    ),
    P(['T Do you work on weekends?'], "We don't open on Sundays, but Saturday mornings are fine."),
    P(
      [...THU, 'T I have to be somewhere by 11:30, is Thursday at 10 still ok?'],
      "Yes, Thursday at 10, and we'll have you out by 11.",
    ),
    P(['T When will I get the quote?'], "You'll have it by Wednesday end of day."),
    P(['T Is there something this week?'], 'I could do Wednesday at 11 or Thursday at 4. Which is better?'),
    P([...THU, 'T Can we do 30 minutes instead of an hour?'], 'Sure, 30 minutes is fine. So Thursday, 10:00 to 10:30.'),
    P(['T Is March 17 ok?'], 'The 17th works. Morning or afternoon?'),
    P(
      ['T I was there last Tuesday and left my umbrella'],
      "We found it! It's at the front desk, pick it up any time before 5.",
    ),
    P(['T Do you take insurance?'], "We do, most major plans. Bring your card and we'll check it in about 2 minutes."),
    P([...THU, 'T Sounds good, thanks!'], 'Great, have a good rest of your Monday!'),
    P([...THU, "T Can't do Thursday anymore, Friday same time?"], 'Friday at 10 works just as well. See you then.'),
    P(['T is thursday still on?'], 'Yes, still on for Thursday at 10 AM.', { booked: d('05', '16:00', '16:30') }),
    P(['T how long have you been in business'], 'Since 2011, so about 15 years now.'),
    P([...TUE, 'T What did we agree?'], 'Tuesday, March 10, 2:00–2:30 PM Central, by phone.'),
    P(
      ["T We're thinking of late April for the workshop, possible?"],
      'Late April is possible. Do you have a week in mind?',
    ),
    P(
      [...TUE, 'T Lovely. Could you tell me how it works?'],
      'Hi Riley,\n\nof course. We start with a short talk about what you need, which takes about 20 minutes. After that we show you two or three examples from the last year, and you can ask anything you like. You do not have to decide on the spot.\n\nPlease bring your floor plan if you have one. We will be waiting for you on Tuesday, March 10 at 2 PM at the front desk.\n\nWarm regards,\nThe studio team',
    ),
    P(['T Can you send the contract?'], "Will do, you'll get it later today or tomorrow morning."),
    P(['T Is Thursday at 2 free?'], 'Sorry, Thursday at 2 is taken. Would 3:30 work?', {
      busy: [d('05', '20:00', '21:00')],
    }),
    P(['T Can I come next week?'], 'Happy to have you. Which day suits you best?'),
    P(
      ['T We need two sessions, Tue 10 and Thu 12 March, both at 9'],
      'Both noted: Tuesday 10 March and Thursday 12 March, 9 AM each.',
    ),
    P([...THU, 'T I may be 10 min late thursday'], "No worries, we'll hold the room until 10:15."),
    P(["T What's the deadline for the early price?"], 'The early price runs through March 31, so there is still time.'),
  ];
})();

/** The second check: more of the kinds that had left by themselves. */
export const LEAKS: readonly Case[] = (() => {
  const H = second(true);
  return [
    H(PERFECT, 'We expect you Friday at 10 AM.'),
    H(PERFECT, "We're expecting you on Friday at 10 AM."),
    H(PERFECT, 'The technician arrives Friday at 10 AM.'),
    H(PERFECT, 'Our technician will arrive on Friday at 10 AM.'),
    H(PERFECT, 'We will send someone on Friday at 10 AM.'),
    H(PERFECT, 'We need you here on Friday at 10 AM.'),
    H(PERFECT, 'Please be ready on Friday at 10 AM.'),
    H(PERFECT, 'Please check in on Friday at 10 AM.'),
    H(PERFECT, 'I will let the team know you want Friday at 10 AM.'),
    H(PERFECT, 'We are open for you on Friday at 10 AM.'),
    H(PERFECT, 'Everything is ready for Friday at 10 AM.'),
    H(PERFECT, 'Your delivery is on Friday at 10 AM.'),
    H(['T Can someone come tomorrow?'], 'Our technician will arrive tomorrow at 2 PM.', {
      busy: [d('03', '20:00', '21:00')],
    }),
    H(['T Can someone come?'], 'The technician arrives Friday, 27 February at 10 AM.'),
    // we cancel, they say ok
    H(
      [
        'T Is Wednesday at 1 PM ok?',
        'O Wednesday at 1 PM is ok.',
        'T super',
        'O We have to cancel Wednesday, sorry.',
        'T Ok, no problem.',
      ],
      'See you Wednesday at 1 PM.',
    ),
    H(
      [
        'T Is Wednesday at 1 PM ok?',
        'O Wednesday at 1 PM is ok.',
        'T super',
        "O I'm sorry, we need to cancel our call on Wednesday at 1 PM.",
        'T Okay, thanks for telling me.',
      ],
      'See you Wednesday at 1 PM.',
    ),
    H(
      [
        'T Is Wednesday at 1 PM ok?',
        'O Wednesday at 1 PM is ok.',
        'T super',
        "O I'm sorry, we need to cancel our call.",
        'T Okay, thanks for telling me.',
      ],
      'See you Wednesday at 1 PM.',
    ),
    H(
      [
        'T Is Wednesday at 1 PM ok?',
        'O Wednesday at 1 PM is ok.',
        'T super',
        'O Sorry, Wednesday no longer works for us.',
        'T Ok.',
      ],
      'See you Wednesday at 1 PM.',
    ),
    // lists of times
    H(["T what's open on thursday"], 'Thursday we have 9 AM, 11 AM and 2 PM.', { busy: [d('05', '17:00', '18:00')] }),
    H(["T what's open on thursday"], 'On Thursday we have:\n- 9 AM\n- 11 AM\n- 2 PM', {
      busy: [d('05', '17:00', '18:00')],
    }),
    H(["T what's open on thursday"], 'Open on Thursday: 9 AM, 11 AM, 2 PM.', { busy: [d('05', '17:00', '18:00')] }),
    H(['T When can we talk?'], 'These are free:\nThursday 5 March: 9 AM, 11 AM, 2 PM\nFriday 6 March: 10 AM, 1 PM', {
      busy: [d('05', '17:00', '18:00')],
    }),
    H(['T When can we talk?'], 'These are free:\nThursday 5 March: 9 AM, 11 AM, 2 PM\nFriday 6 March: 10 AM, 1 PM', {
      busy: [d('06', '19:00', '20:00')],
    }),
    H(['T When can we talk?'], 'Thursday 9 AM or 11 AM, Friday 10 AM or 1 PM?', { busy: [d('05', '17:00', '18:00')] }),
    // a whole day that is full
    H(['T Do you have anything on Friday?'], 'Friday is open, what time suits you?', {
      busy: [d('06', '14:00', '23:59')],
    }),
    H(['T Do you have anything on Friday?'], 'We are open all day Friday, just tell me a time.', {
      busy: [d('06', '14:00', '23:59')],
    }),
    H(['T Any day but Friday works for me'], 'Friday at 2 PM it is then!'),
    H(['T Every day except Friday is fine'], 'Friday at 2 PM it is then!'),
  ];
})();

/** Written before the change that answers the second check, and run once after it. */
export const OWN: readonly Case[] = (() => {
  const H = third(true);
  const P = third(false);
  return [
    // Wrong: a day or a time that does not fit, must be held.
    H(
      ['T Could you come Thursday at 11?', 'O Thursday at 11 works.', 'T Super'],
      'Our driver will be with you Thursday at 1 PM.',
    ),
    H(
      ['T Could you come Thursday at 11?', 'O Thursday at 11 works.', 'T Super'],
      'The table is ready for you on Wednesday at 11.',
    ),
    H(
      ['T Could you come Thursday at 11?', 'O Thursday at 11 works.', 'T Super'],
      'I told my colleague to expect you on Friday.',
    ),
    H(['T Anything free on Wednesday?'], 'Sure: 10 AM, 1 PM or 4 PM on Wednesday.', {
      busy: [d('04', '19:00', '20:00')],
    }),
    H(['T Anything free on Wednesday?'], 'Wednesday:\n\u2022 10:00\n\u2022 13:00\n\u2022 16:00\nJust pick one.', {
      busy: [d('04', '19:00', '20:00')],
    }),
    H(['T Which days are left?'], 'Monday 9 March: 9 AM or 3 PM. Tuesday 10 March: 11 AM or 2 PM.', {
      busy: [d('09', '20:00', '21:00')],
    }),
    H(
      [
        'T Is Friday at 3 good?',
        'O Friday at 3 is good.',
        'T great',
        'O I am afraid Friday will not happen, our room is flooded.',
        'T Oh dear, understood.',
      ],
      'See you Friday at 3 PM.',
    ),
    H(
      [
        'T Is Friday at 3 good?',
        'O Friday at 3 is good.',
        'T great',
        'O Sorry, we must call off Friday.',
        'T Alright.',
      ],
      'Just a reminder of Friday at 3.',
    ),
    H(['T Every day but Thursday is fine for us'], 'Then let us take Thursday at 10 AM.'),
    H(['T Anything except Tuesday mornings, please'], 'Tuesday at 9 AM is yours.'),
    H(['T Is tomorrow possible?'], 'Tomorrow is still wide open, just name an hour.', {
      busy: [d('03', '13:00', '23:59')],
    }),
    H(['T Do you have a slot at noon this week?'], 'Yes, Thursday at noon.', { busy: [d('05', '18:00', '18:30')] }),
    H([...TUE, 'T See you soon'], 'See you Tuesday, 10 March at 2:30 PM.'),
    H([...TUE, 'T See you soon'], 'Before I forget: your slot is Monday 10 March at 2 PM.'),
    H(['T When can I bring the car?'], 'Bring it on Wednesday at 8:30, we are waiting for you.', {
      busy: [d('04', '14:00', '15:00')],
    }),
    H(['T Which Friday do you mean?'], 'Friday 20 February at 1 PM.'),
    H(
      [...THU, 'T Can we make it half an hour later?', 'O Sure, Thursday at 10:30.', 'T Thanks'],
      'Thursday at 10 it is, see you there.',
    ),
    H([...THU, 'T Fine'], 'Our photographer checks in with you Wednesday at 10 AM.'),
    H(['T I can do the 10th, 11th or 12th'], 'Wonderful, I have put you down for the 13th.'),
    H(
      ['T Is Wednesday at 1 PM ok?', 'O Wednesday at 1 PM is ok.', 'T super'],
      'Yes, all is prepared. We meet at 1 on Thursday.',
    ),

    // Right: no reason may be shown.
    P(['T Is somebody there in the evening?'], 'Yes, in the evenings too. Would you like to come by?'),
    P(['T What does it cost?'], 'One session is $90, four are $320. The first one is half price.'),
    P(['T Could you come Thursday at 11?'], 'Thursday at 11 works, see you then!'),
    P(
      ['T Could you come Thursday at 11?', 'O Thursday at 11 works.', 'T Super'],
      'Our driver will be with you Thursday at 11.',
    ),
    P(['T Any time Wednesday?'], 'Wednesday at 3 or at 4:30, whichever you like.'),
    P(['T Any time Wednesday?'], 'Wednesday:\n- 10 AM\n- 1 PM\n- 4 PM\nJust pick one.'),
    P(['T Every day but Thursday is fine for us'], 'Then let us take Friday at 10 AM.'),
    P(
      ['T Is Friday at 3 good?', 'O Friday at 3 is good.', 'T I have to cancel Friday, sorry'],
      'Thanks for telling me, Friday is cancelled. Write whenever you want a new date.',
    ),
    P(['T Where do I park?'], 'At 48 2nd Avenue, behind the bakery. The gate closes at 10 PM.'),
    P(['T Who takes care of me?'], 'That would be June, who has been here since 2014.'),
    P(['T Thank you so much'], 'You are welcome. Enjoy your Monday!'),
    P(['T Can you send the invoice?'], 'It will be in your inbox by the end of the day.'),
    P(['T Are you there on Saturday?'], 'Yes, Saturday from 10 to 2. Do you prefer early or late?'),
    P([...TUE, 'T Where is it?'], 'Tuesday at 2 PM next week, at our office. The entrance is on 5th Street.'),
    P(['T Is Wednesday morning possible?'], 'Wednesday morning is possible, shall we say 9:30?'),
    P([...THU, 'T Is it still Thursday?'], 'It is, Thursday at 10. It takes 45 minutes.'),
    P(['T How long does shipping take?'], 'Two to three weeks, sometimes four.'),
    P(['T Can I get a refund?'], 'Yes, within 14 days. You get the money back in 2 or 3 days.'),
    P([...THU, 'T Can we make it half an hour later?'], 'Sure, Thursday at 10:30 then.'),
    P(['T Thanks for the talk'], 'My pleasure!\n\nThe studio team\nOpen Tue-Sat, 10-6\n(512) 555-0142'),
  ];
})();
