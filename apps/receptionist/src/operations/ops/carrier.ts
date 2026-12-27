import { OperationError } from '../registry.js';

/** The carrier's failure in Cardea's own words; anything unexpected names no carrier detail. */
export async function carrier<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OperationError) throw error;
    if (error instanceof Error && error.name === 'NumbersError') throw new OperationError(error.message);
    throw new OperationError(
      `an unexpected ${error instanceof Error ? error.name : 'failure'} at the carrier; nothing more is known here.`,
    );
  }
}
