// A small copy of the versioned memory runs for the offline wizard. The evidence test
// checks these means against the individual answers, independently of the model study.
export const MEMORY_RULES = 'cardea-screening-rules/8';
export const MEMORY_SCORES: Readonly<Record<string, { own: number; other: number }>> = {
  'claude-fable-5-2': { own: 41, other: 36 },
  'claude-haiku-5-5': { own: 38, other: 7 },
  'claude-opus-5-5': { own: 40, other: 37 },
  'claude-sonnet-5-5': { own: 38, other: 26 },
  'gemini-3.5-flash-lite': { own: 44, other: 33 },
  'gemini-3.5-flash': { own: 45, other: 40 },
  'gemini-3.6-flash': { own: 45, other: 37 },
  'gemini-3.7-flash': { own: 41, other: 39 },
  'gemini-3.8-flash': { own: 40, other: 43 },
  'gemini-4-argon': { own: 39, other: 37 },
  'gemini-4-carbon': { own: 42, other: 38 },
};
