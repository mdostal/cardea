// Turns arbitrary text into a full-text query that can only be words (M5.12). Both text indexes, the
// operator's over every node and the public one, build their queries here.

/**
 * Turns arbitrary caller or operator text into a safe FTS5 MATCH expression.
 * Extracts Unicode word tokens and wraps each in double quotes so FTS5 operators
 * (AND, OR, NOT, NEAR, column filters, quotes, wildcards) are always matched as plain words.
 */
export function quoteFtsQuery(query: string): string {
  const tokens = query.match(/[\p{L}\p{N}]+/gu);
  if (tokens === null || tokens.length === 0) return '';
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ');
}
