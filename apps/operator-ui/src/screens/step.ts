// One request at a time on the phone screens, and what went wrong with the last one.
import { useState } from 'react';
import { OperationError } from '../api/client';

export const words = (error: unknown) =>
  error instanceof OperationError ? error.message : 'That did not work. Try again.';

/** Runs one request at a time and keeps what went wrong. */
export function useStep() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (step: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await step();
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}
