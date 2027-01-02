export declare function markFinding(
  text: string,
  id: string,
  change: { status: 'fixed' | 'open'; fixed_by?: { ticket: string; test: string }; run?: string },
): string;
