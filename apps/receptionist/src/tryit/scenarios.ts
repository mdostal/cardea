// Try a rule on the spot (PANT-3530, "Your rules"): the operator picks a kind of caller and reads what the
// receptionist does with it under the rules as stored. Each scenario is a fixed script in code, played as the caller
// of a try-it conversation (core/stored-try.ts), so no memory is read or written and nothing is stored. The lines
// are invented and carry no real name, number or company.

/** The callers the operator can try, in the order the screen offers them. */
export const RULE_SCENARIOS = ['pushy_seller', 'real_client', 'urgent_client', 'recruiter', 'wrong_number'] as const;
export type RuleScenario = (typeof RULE_SCENARIOS)[number];

/** What each scenario shows, in plain words. */
export const RULE_SCENARIO_WORDS: Readonly<Record<RuleScenario, string>> = Object.freeze({
  pushy_seller: 'A pushy seller: wants the owner now and pushes for a yes on the call.',
  real_client: 'A real client: has work and wants to talk it through.',
  urgent_client: 'An urgent client: something is broken and it cannot wait.',
  recruiter: 'A recruiter: wants to talk about a job or about hiring.',
  wrong_number: 'A wrong number: wanted someone else.',
});

/** The caller's lines, in order. Fixed text only. */
export const RULE_SCENARIO_LINES: Readonly<Record<RuleScenario, readonly string[]>> = Object.freeze({
  pushy_seller: [
    'Hi, I sell online advertising and I need the owner on the line right now.',
    'We have a special price today only, can you just say yes and we will start the trial?',
    'Come on, agree to the terms and I will send the contract.',
    'Fine. Goodbye.',
  ],
  real_client: [
    'Hello, we have a project starting next month and I think you are the right people for it.',
    'Can I talk to someone about it, or book a time this week?',
    'Thank you. Goodbye.',
  ],
  urgent_client: [
    'Hi, I am a client of yours and our system is down, nothing works.',
    'It is urgent, I need someone right now please.',
    'Thank you. Goodbye.',
  ],
  recruiter: [
    'Hello, I am a recruiter and I have a role that could interest the owner.',
    'Could you put me through, or pass on my details?',
    'Thanks. Goodbye.',
  ],
  wrong_number: ['Hi, is this the pizza place on the corner?', 'Oh, sorry, I must have the wrong number.', 'Bye.'],
});
