export declare function plan(
  selected: string,
  changed: string[],
  pool?: string,
): { args: string[]; groups?: string[]; build?: boolean } | null;
