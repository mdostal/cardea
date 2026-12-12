// The D34 selection hook. Selection must not be steerable by guest content,
// so the context carries ids only, never caller text.

/** What a selector sees: ids only, no content from the conversation. */
export interface SelectorContext<C extends string> {
  scopeId: string;
  capability: C;
  sessionId: string;
}

/** Picks the adapter for one session; `undefined` falls back to the configured adapter. */
export type AdapterSelector<C extends string> = (ctx: SelectorContext<C>) => { adapterId: string } | undefined;

/** The default selector: always the adapter configured in settings. */
export function defaultSelector(configuredAdapterId: string): AdapterSelector<string> {
  return () => ({ adapterId: configuredAdapterId });
}
