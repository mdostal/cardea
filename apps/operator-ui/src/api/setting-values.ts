// The install operation returns structured values but accepts one string per change.
export function installFields(settings: Record<string, unknown>): Record<string, string | null> {
  return Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [
      key,
      value === null || typeof value === 'string' ? value : JSON.stringify(value),
    ]),
  );
}
