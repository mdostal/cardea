// The two helper models of the comparison: the one that plays the caller and the one that judges. They are not
// the product's, so they call Google directly. The key is read from its file for each run and never written.
import { readFileSync } from 'node:fs';

/** US dollars per million tokens, from Google's price page as read on 2026-12-25. */
export const PRICE: Readonly<Record<string, { in: number; out: number }>> = {
  'gemini-3.6-flash': { in: 0.75, out: 3.75 },
  'gemini-3.8-flash': { in: 0.75, out: 3.75 },
  'gemini-4-hydrogen': { in: 1.5, out: 7.5 },
  'gemini-4-helium': { in: 1.5, out: 7.5 },
  'gemini-4-neon': { in: 3, out: 15 },
  'gemini-4-carbon': { in: 4, out: 20 },
};

/** What a call of `model` cost; an unknown model counts as the dearest. */
export const dollars = (model: string, tokensIn: number, tokensOut: number): number => {
  const price = PRICE[model] ?? { in: 4, out: 20 };
  return (tokensIn * price.in + tokensOut * price.out) / 1_000_000;
};

export const keyFrom = (file: string): string => readFileSync(file, 'utf8').trim();

export async function askGemini<T>(opts: {
  key: string;
  model: string;
  system: string;
  prompt: string;
  schema: object;
  level: 'minimal' | 'low' | 'medium' | 'high';
}): Promise<{ value: T; usd: number }> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: opts.system }] },
          contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: opts.schema,
            maxOutputTokens: 8000,
            thinkingConfig: { thinkingLevel: opts.level },
          },
        }),
      },
    );
    if (response.ok) {
      const body = (await response.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
      };
      const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
      const used = body.usageMetadata ?? {};
      const usd = dollars(
        opts.model,
        used.promptTokenCount ?? 0,
        (used.candidatesTokenCount ?? 0) + (used.thoughtsTokenCount ?? 0),
      );
      try {
        return { value: JSON.parse(text) as T, usd };
      } catch {
        if (attempt >= 3) throw new Error(`${opts.model} gave no JSON`);
      }
    } else if (attempt >= 3) {
      throw new Error(`${opts.model} answered ${response.status}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000 * (attempt + 1)));
  }
}
