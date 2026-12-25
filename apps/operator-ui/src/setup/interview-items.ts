/** The questions of the setup interview in the page's own words, for the answers beside them. */
const LABELS: Readonly<Record<string, string>> = {
  business: 'What you do',
  company_name: 'Company',
  callers: 'Who calls',
  how_many: 'How many receptionists',
  people: 'Your own people',
  may_say: 'May tell anybody',
  never_say: 'Never talks about',
  hand_over: 'Always for a person',
  hand_over_to: 'Who takes those',
  booking: 'Appointments',
  hours: 'Hours',
  time_zone: 'Time zone',
  unknown: 'When it does not know',
  tone: 'How it sounds',
  name: 'Its name',
  voice: 'Its voice',
  other: 'Also',
  purpose: 'Its job',
  call_kinds: 'Calls it takes',
  levels: 'Who it is for',
};

export const itemLabel = (item: string): string => LABELS[item] ?? item.replaceAll('_', ' ');
