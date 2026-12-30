const EMAIL_IN = /[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"'.!?]+/g;

/** The mail addresses in what somebody wrote or said. */
export const emailsIn = (text: string): string[] => [...new Set(text.match(EMAIL_IN) ?? [])].slice(0, 5);
