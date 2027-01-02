// Contacts: the list of people (`ContactList`, PANT-3425), and one person's card (M6-07, D53), which shows a caller's card, the conversations each line comes from,
// and their recent conversations. The operator can correct a line, add one or remove one.
// Every text from the card or conversation summary is rendered through `UntrustedText` as text, never HTML.

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import {
  type CardKind,
  type CardLineView,
  type ContactCardRef,
  type ContactCardShowOutput,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { NoReceptionist, useChosen } from '../app/chosen';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { whenInList } from '../records/text';
import { ContactList } from './ContactList';

const CARD_KINDS: readonly CardKind[] = ['identity', 'contact', 'preference', 'project', 'date', 'promise', 'other'];

type LookupBy = 'contact' | 'phone' | 'email';

interface LoadedCard {
  data: ContactCardShowOutput;
  untrusted: Untrusted;
}

function buildRef(slug: string, by: LookupBy, query: string): ContactCardRef {
  const trimmed = query.trim();
  if (by === 'phone') return { slug, phone: trimmed };
  if (by === 'email') return { slug, email: trimmed };
  return { slug, contact: trimmed };
}

/** The newest name this person gave, for the title; the card itself holds only what it remembers. */
function usePersonName(slug: string | null, contact: string | undefined): Untrusted[string] | undefined {
  const { client } = useServices();
  const [name, setName] = useState<Untrusted[string]>();
  useEffect(() => {
    setName(undefined);
    if (!slug || !contact) return;
    let live = true;
    client.call('contacts.list', { slug, limit: 200 }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const at = (result.data.people ?? []).findIndex((person) => person.contact_id === contact);
        if (at >= 0) setName(untrustedAt(result.untrusted, `people[${at}].names[0].name`));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, slug, contact]);
  return name;
}

export interface ContactCardProps {
  /** Optional initial contact id (when rendered directly in tests). */
  contactId?: string;
}

export function ContactCardScreen(props: ContactCardProps = {}) {
  const params = useParams<{ contactId?: string }>();
  const initialContact = props.contactId ?? (params.contactId ? decodeURIComponent(params.contactId) : '');
  const { client } = useServices();
  const chosen = useChosen();
  const { slug } = chosen;

  const [lookupBy, setLookupBy] = useState<LookupBy>('contact');
  const [query, setQuery] = useState(initialContact);
  const [activeRef, setActiveRef] = useState<ContactCardRef | null>(() =>
    slug && initialContact ? { slug, contact: initialContact } : null,
  );
  const [loaded, setLoaded] = useState<LoadedCard | null>(null);
  const name = usePersonName(slug, loaded?.data.contact_id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add form state
  const [newKind, setNewKind] = useState<CardKind>('other');
  const [newName, setNewName] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newOn, setNewOn] = useState('');

  // Edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');

  const loadCard = useCallback(
    async (ref: ContactCardRef) => {
      setBusy(true);
      setError(null);
      try {
        const res = await client.call('contacts.card.show', ref);
        if (res.kind !== 'done') {
          setError('Could not load the caller card.');
          return;
        }
        setLoaded({ data: res.data, untrusted: res.untrusted });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load the caller card.');
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  useEffect(() => {
    if (slug && initialContact) {
      const ref: ContactCardRef = { slug, contact: initialContact };
      setLookupBy('contact');
      setQuery(initialContact);
      setActiveRef(ref);
      void loadCard(ref);
    }
  }, [slug, initialContact, loadCard]);

  const onLookup = (event: FormEvent) => {
    event.preventDefault();
    if (!slug || query.trim() === '') return;
    const ref = buildRef(slug, lookupBy, query);
    setActiveRef(ref);
    setEditingId(null);
    void loadCard(ref);
  };

  const onAdd = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeRef || newName.trim() === '' || newValue.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.call('contacts.card.set', {
        ...activeRef,
        kind: newKind,
        name: newName.trim(),
        value: newValue.trim(),
        ...(newOn.trim() !== '' ? { on: newOn.trim() } : {}),
      });
      if (res.kind !== 'done') {
        setError('Could not add the line.');
        return;
      }
      setNewName('');
      setNewValue('');
      setNewOn('');
      await loadCard(activeRef);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the line.');
    } finally {
      setBusy(false);
    }
  };

  const onSaveEdit = async (line: CardLineView) => {
    if (!activeRef || editValue.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.call('contacts.card.set', {
        ...activeRef,
        line: line.id,
        value: editValue.trim(),
      });
      if (res.kind !== 'done') {
        setError('Could not update the line.');
        return;
      }
      setEditingId(null);
      setEditValue('');
      await loadCard(activeRef);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the line.');
    } finally {
      setBusy(false);
    }
  };

  const onRemove = async (lineId: number) => {
    if (!activeRef) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.call('contacts.card.remove', { ...activeRef, line: lineId });
      if (res.kind !== 'done') {
        setError('Could not remove the line.');
        return;
      }
      await loadCard(activeRef);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the line.');
    } finally {
      setBusy(false);
    }
  };

  // A card found by the look-up form has the list's own address, so the link alone would not leave it.
  const backToList = () => {
    setActiveRef(null);
    setLoaded(null);
    setQuery('');
    setError(null);
  };

  if (!slug) {
    return <NoReceptionist chosen={chosen}>Pick a receptionist to inspect a caller's card.</NoReceptionist>;
  }

  return (
    <section className="stack" aria-label="Contact card">
      {activeRef ? (
        <p className="small">
          <Link href="/contacts" onClick={backToList}>
            ‹ Contacts
          </Link>
        </p>
      ) : null}
      <header className="row between">
        {activeRef && name ? (
          <UntrustedCard mark="Name shown as text, as the person gave it">
            <h1>
              <UntrustedText {...name} label="Name" inline bare />
            </h1>
          </UntrustedCard>
        ) : (
          <h1>{activeRef ? 'Contact' : 'Contacts'}</h1>
        )}
      </header>

      {activeRef ? null : <ContactList key={slug} slug={slug} />}
      <details className="technical">
        <summary>Look up by id, number or email</summary>
        <form className="row" onSubmit={onLookup} aria-label="Find contact card">
          <label className="sr-only" htmlFor="card-lookup-by">
            Look up by
          </label>
          <select
            className="field"
            id="card-lookup-by"
            value={lookupBy}
            onChange={(e) => setLookupBy(e.target.value as LookupBy)}
          >
            <option value="phone">Phone</option>
            <option value="email">Email</option>
            <option value="contact">Contact ID</option>
          </select>
          <label className="sr-only" htmlFor="card-lookup-query">
            Contact identifier
          </label>
          <input
            className="field"
            id="card-lookup-query"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              lookupBy === 'phone' ? '+13125550123' : lookupBy === 'email' ? 'alex@example.com' : 'contact id'
            }
          />
          <Button type="submit" variant="secondary" disabled={busy || query.trim() === ''}>
            Show card
          </Button>
        </form>
      </details>

      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {busy && !loaded ? <Loading what="the card" /> : null}

      {loaded ? (
        <div className="stack">
          <section className="stack" aria-label="Card lines">
            <h2>Remembered lines</h2>
            {loaded.data.lines.length === 0 ? (
              <EmptyState title="Nothing remembered yet">
                It remembers what a person says once their number or address is confirmed. You can add a line below.
              </EmptyState>
            ) : (
              <ul className="stack" data-testid="card-lines">
                {loaded.data.lines.map((line, index) => {
                  const nameText = untrustedAt(loaded.untrusted, `lines[${index}].name`);
                  const valueText = untrustedAt(loaded.untrusted, `lines[${index}].value`);
                  const byText = untrustedAt(loaded.untrusted, `lines[${index}].by`);
                  const isEditing = editingId === line.id;
                  return (
                    <li key={line.id} className="card stack" data-line-id={line.id} data-provenance={line.provenance}>
                      <div className="row between">
                        <div className="row">
                          <span className="badge">{line.kind}</span>
                          <span className="badge">{line.provenance}</span>
                          {nameText ? (
                            <UntrustedText
                              inline
                              text={nameText.text}
                              source={nameText.source}
                              truncated={nameText.truncated}
                              label="Subject"
                            />
                          ) : null}
                        </div>
                        <div className="row">
                          {isEditing ? (
                            <>
                              <Button type="button" onClick={() => void onSaveEdit(line)} disabled={busy}>
                                Save
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() => setEditingId(null)}
                                disabled={busy}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() => {
                                  setEditingId(line.id);
                                  setEditValue(valueText?.text ?? '');
                                }}
                                disabled={busy}
                              >
                                Correct
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() => void onRemove(line.id)}
                                disabled={busy}
                              >
                                Remove
                              </Button>
                            </>
                          )}
                        </div>
                      </div>

                      {isEditing ? (
                        <input
                          className="field"
                          type="text"
                          aria-label={`Correct line ${line.id}`}
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                        />
                      ) : valueText ? (
                        <UntrustedText
                          text={valueText.text}
                          source={valueText.source}
                          truncated={valueText.truncated}
                          label="Card line"
                        />
                      ) : null}

                      <div className="row small muted">
                        {byText ? (
                          <UntrustedText
                            inline
                            text={byText.text}
                            source={byText.source}
                            truncated={byText.truncated}
                            label="Said by"
                          />
                        ) : null}
                        <span>{line.at.slice(0, 10)}</span>
                        {line.on ? <span>on {line.on}</span> : null}
                        {line.done ? <span>done {line.done.slice(0, 10)}</span> : null}
                        {line.calls.length > 0 ? (
                          <span>
                            From{' '}
                            {line.calls.map((callId, ci) => (
                              <span key={callId}>
                                {ci > 0 ? ', ' : ''}
                                <Link href={`/calls/${encodeURIComponent(callId)}`}>conversation {ci + 1}</Link>
                              </span>
                            ))}
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <form className="card stack" onSubmit={(e) => void onAdd(e)} aria-label="Add card line">
            <h2>Add a line</h2>
            <div className="row">
              <select
                className="field"
                aria-label="Kind"
                value={newKind}
                onChange={(e) => setNewKind(e.target.value as CardKind)}
              >
                {CARD_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind}
                  </option>
                ))}
              </select>
              <input
                className="field"
                type="text"
                aria-label="Subject"
                placeholder="Subject (e.g. delivery of the desk)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                className="field"
                type="text"
                aria-label="Value"
                placeholder="What is remembered"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
              />
              <input
                className="field"
                type="text"
                aria-label="Date (optional)"
                placeholder="YYYY-MM-DD"
                value={newOn}
                onChange={(e) => setNewOn(e.target.value)}
              />
              <Button type="submit" disabled={busy || newName.trim() === '' || newValue.trim() === ''}>
                Add line
              </Button>
            </div>
          </form>

          <section className="stack" aria-label="Recent conversations">
            <h2>Last conversations</h2>
            {loaded.data.conversations.length === 0 ? (
              <EmptyState title="No conversations to show">
                Conversations show here once the person's number or address is confirmed. All of them are under{' '}
                <Link href="/calls">Calls</Link>.
              </EmptyState>
            ) : (
              <ul className="stack" data-testid="card-conversations">
                {loaded.data.conversations.map((conv, index) => {
                  const summary = untrustedAt(loaded.untrusted, `conversations[${index}].summary`);
                  return (
                    <li key={conv.id} className="card stack">
                      <div className="row between">
                        <Link href={`/calls/${encodeURIComponent(conv.id)}`}>
                          <time dateTime={conv.ended_at}>{whenInList(conv.ended_at)}</time>
                        </Link>
                      </div>
                      {summary ? (
                        <UntrustedText
                          text={summary.text}
                          source={summary.source}
                          truncated={summary.truncated}
                          label="Conversation summary"
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </section>
  );
}
