// The question before a meeting action: the sheet of the live controls, with the operation's own
// confirmation text, which is sent back word for word. One question at a time; leaving the screen
// answers it with no.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { Confirm } from '../api/client';
import { ConfirmSheet, type ConfirmSheetProps } from '../live/ConfirmSheet';

export type Question = Omit<ConfirmSheetProps, 'text' | 'onAnswer'>;

export function useAsk(): { ask(question: Question): Confirm; sheet: ReactNode } {
  const [open, setOpen] = useState<(Question & { text: string }) | null>(null);
  const answer = useRef<((accepted: boolean) => void) | null>(null);
  useEffect(() => () => answer.current?.(false), []);

  const reply = (accepted: boolean) => {
    answer.current?.(accepted);
    answer.current = null;
    setOpen(null);
  };
  return {
    ask: (question) => (text) =>
      new Promise<boolean>((resolve) => {
        answer.current = resolve;
        setOpen({ ...question, text });
      }),
    sheet: open ? <ConfirmSheet {...open} onAnswer={reply} /> : null,
  };
}
