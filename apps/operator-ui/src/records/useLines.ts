import { useEffect, useMemo, useState } from 'react';
import { type PhoneEntry, untrustedAt } from '../api/operations';
import { useScope } from '../app/scope';
import { useServices } from '../app/services';
import { readable } from '../screens/PhoneLine';

export interface Line {
  id: string;
  name: string;
  number: string;
}

/** The phone lines of the chosen company, in the operator's own words; none while they cannot be read. */
export function useLines(): readonly Line[] {
  const { client } = useServices();
  const { company, chosen } = useScope();
  const [entries, setEntries] = useState<readonly (PhoneEntry & { label: string })[]>([]);
  useEffect(() => {
    let live = true;
    client.call('numbers.list', {}).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        setEntries(
          result.data.numbers.map((entry, i) => ({
            ...entry,
            label: untrustedAt(result.untrusted, `numbers[${i}].label`)?.text ?? '',
          })),
        );
      },
      () => {
        // The conversations still show; only their line is not named.
      },
    );
    return () => {
      live = false;
    };
  }, [client]);
  return useMemo(() => {
    const of = company?.receptionists ?? chosen;
    return entries
      .filter((entry) => of.some(({ slug }) => slug === entry.receptionist || slug === entry.account))
      .map(({ id, label, number }) => ({ id, number, name: label || readable(number) }));
  }, [entries, company, chosen]);
}
