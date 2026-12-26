// Settings of the selected receptionist: the groups `settings.show` returns, the adapter of every
// capability and the install settings. An ordinary setting is edited in place and saved through
// ConfirmButton with `settings.set`. A setting in the approval-required class (D41) carries a lock
// and the note that it takes effect only after approval at a terminal: changing it answers 202, the
// screen shows the pending approval, and the value shown stays the one in force. "Reconfigure" opens
// the wizard for one capability; adapters change there, never by name here. How it books comes first, in
// plain words ("Ask me first" or "Book it straight away", PANT-3416), then who takes a booking and how far
// Cardea assigns on its own (PANT-3506): saving the policy or raising a level is approved in the page.
//
// A protected meeting setting is stricter: it is shown with the command that changes it and has no
// control at all (j3-meetings-ui), since it decides what an outsider's invitation can do. Where the internal
// assistant's private notes go is set and verified here (PANT-3505), each step approved in the page.
//
// The same route carries the browser wizard: `/settings/setup` sets up a new receptionist,
// `/settings/setup/<receptionist>` another one for the same business (PANT-3519), and
// `/settings/reconfigure/<capability>` reconfigures one capability of the selected one.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { SettingsView } from '../api/operations';
import { installFields } from '../api/setting-values';
import { ApproveHere } from '../app/ApproveHere';
import { NameSetting } from '../app/RenameReceptionist';
import { useReceptionists } from '../app/receptionists';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { customizeRolePath } from '../customize/paths';
import { BookingSetting } from '../meetings/BookingMode';
import { NotesDestination } from '../meetings/NotesDestination';
import { hasBrowserJoiner } from '../meetings/text';
import { isTerminalOnly, terminalCommands } from '../settings/meetings';
import { groupOf, isProtected, PROTECTED_NOTE } from '../settings/protected';
import { ImproveForOthers } from '../share/ImproveForOthers';
import { ThinkingPart } from '../thinking/ThinkingPart';
import { WhoTakesABooking } from '../value/BookingPolicy';
import { APPROVALS_PATH, WAITING } from '../wizard/Review';
import { Wizard } from '../wizard/Wizard';
import { Answering } from './Answering';
import { ConnectCalendar } from './ConnectCalendar';
import { ConnectionList } from './ConnectionList';
import { isCalendarToBook } from './connect-next';
import { JoinerSignIn } from './JoinerSignIn';
import { SHARED_BEFORE } from './Knowledge';
import { PhoneLine } from './PhoneLine';
import { addAnotherPath, SETUP_PATH } from './setup-paths';
import { VoicesAndModels } from './VoicesAndModels';
import { WhereItRuns } from './WhereItRuns';
import { RULES_PATH, YourRules } from './YourRules';

export const SETTINGS_PATH = '/settings';
export { SETUP_PATH };
/** Getting a phone number: company, keys, number, restart (PANT-3453). */
export const PHONE_PATH = `${SETTINGS_PATH}/phone`;
/** From this computer to a server, the steps of docs/deploy.md (PANT-3529). */
export const WHERE_PATH = `${SETTINGS_PATH}/where`;
/** What each voice and model changes, with samples (PANT-3529). */
export const VOICES_PATH = `${SETTINGS_PATH}/voices`;
export const DEVICES_PATH = '/devices';
export const reconfigurePath = (capability: string) => `${SETTINGS_PATH}/reconfigure/${encodeURIComponent(capability)}`;

type Value = string | number | boolean;

type Saved =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

function Lock() {
  return (
    <span className="lock" title={PROTECTED_NOTE}>
      <span aria-hidden="true">🔒</span>
      <span className="sr-only">Protected: {PROTECTED_NOTE}</span>
    </span>
  );
}

function SettingRow({
  name,
  value,
  locked,
  save,
  changed,
}: {
  name: string;
  value: Value | null;
  locked: boolean;
  save(value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  /** The change was approved here and took effect. */
  changed(): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });

  const run = async (confirm: Confirm) => {
    if (draft === null) return;
    try {
      const result = await save(draft, confirm);
      setSaved(result.kind === 'pending_approval' ? { kind: 'pending', approval: result.approval } : { kind: 'saved' });
      setDraft(null);
    } catch (error) {
      setSaved({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };

  return (
    <li className="setting" data-setting={name} data-protected={locked ? 'yes' : 'no'}>
      <div className="setting-h">
        <span className="setting-name">{name}</span>
        <span className="setting-value" data-value>
          {value === null ? '-' : String(value)}
        </span>
        {locked ? <Lock /> : null}
      </div>
      {locked ? <p className="small muted">Changing this {PROTECTED_NOTE}.</p> : null}
      {draft === null ? (
        <Button
          variant="secondary"
          aria-label={`Change ${name}`}
          onClick={() => {
            setSaved({ kind: 'idle' });
            setDraft(value === null ? '' : String(value));
          }}
        >
          Change
        </Button>
      ) : (
        <div className="setting-edit">
          <label className="lbl">
            New value for {name}
            <input
              className="field"
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <div className="actions">
            <Button variant="secondary" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <ConfirmButton label={locked ? 'Ask for approval' : 'Save'} run={run} />
          </div>
        </div>
      )}
      {saved.kind === 'saved' ? <StatusLine tone="ok">Saved</StatusLine> : null}
      {saved.kind === 'pending' ? (
        <div className="pending-approval" data-approval={saved.approval.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere id={saved.approval.id} onApproved={changed} />
        </div>
      ) : null}
      {saved.kind === 'failed' ? <StatusLine tone="bad">{saved.message}</StatusLine> : null}
    </li>
  );
}

/** A setting only a person at the terminal changes: its value and the command, and nothing to press. */
function TerminalRow({ slug, name, value }: { slug: string; name: string; value: Value | null }) {
  return (
    <li className="setting" data-setting={name} data-protected="yes">
      <div className="setting-h">
        <span className="setting-name">{name}</span>
        <span className="setting-value" data-value>
          {value === null ? '-' : String(value)}
        </span>
        <span className="lock" title="Changed at the terminal only">
          <span aria-hidden="true">🔒</span>
          <span className="sr-only">Protected: changed at the terminal only</span>
        </span>
      </div>
      <p className="small muted">At the terminal:</p>
      {terminalCommands(slug, name).map((command) => (
        <p key={command} className="setting-command">
          <code>{command}</code>
        </p>
      ))}
    </li>
  );
}

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'ready'; settings: SettingsView; install: Record<string, string | null> | null };

function ReceptionistSettings({ slug }: { slug: string }) {
  const { client } = useServices();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [every, setEvery] = useState(false);

  const load = useCallback(async () => {
    const shown = await client.call('settings.show', { slug });
    if (shown.kind !== 'done') return;
    // The install settings need an admin session; without one the group is left out.
    const install = await client.call('settings.install.show', {}).then(
      (result) => (result.kind === 'done' ? installFields(result.data) : null),
      () => null,
    );
    setLoaded({ kind: 'ready', settings: shown.data, install });
  }, [client, slug]);

  useEffect(() => {
    setLoaded({ kind: 'loading' });
    load().catch(() => setLoaded({ kind: 'failed' }));
  }, [load]);

  const reload = () => void load().catch(() => {});

  /** After a change that took effect the values are read again; a pending one changes nothing. */
  const saving =
    (send: (value: string, confirm: Confirm) => Promise<CallResult<unknown>>) =>
    async (value: string, confirm: Confirm) => {
      const result = await send(value, confirm);
      if (result.kind === 'done') await load().catch(() => {});
      return result;
    };

  if (loaded.kind === 'loading') return <Loading what="settings" lines={6} />;
  if (loaded.kind === 'failed') {
    const retry = () => {
      setLoaded({ kind: 'loading' });
      load().catch(() => setLoaded({ kind: 'failed' }));
    };
    return <Failed retry={retry}>The settings could not be read.</Failed>;
  }

  const { settings, install } = loaded;
  const setOne = (key: string, value: string, confirm: Confirm) =>
    saving((v: string, c) => client.call('settings.set', { slug, key, value: v }, { confirm: c }))(value, confirm);
  const groups = new Map<string, SettingsView['settings']>();
  for (const row of settings.settings) {
    const group = groupOf(row.setting);
    groups.set(group, [...(groups.get(group) ?? []), row]);
  }

  return (
    <>
      <NameSetting slug={slug} />
      <Answering
        settings={settings.settings}
        set={setOne}
        share={
          settings.knowledge_entries?.some(({ level }) => level === 'public')
            ? (confirm) =>
                client.call(
                  'knowledge.facts.share',
                  { slug, list: SHARED_BEFORE, others: [], answering: true },
                  { confirm },
                )
            : undefined
        }
        changed={reload}
      />
      <ThinkingPart key={`thinking-${slug}`} slug={slug} />
      <BookingSetting settings={settings.settings} changed={reload} set={setOne} />
      <WhoTakesABooking key={`booking-policy-${slug}`} slug={slug} />
      <ImproveForOthers key={`share-${slug}`} slug={slug} />
      <ConnectionList adapters={settings.adapters} />
      {/* Dozens of controls by technical name: drawn only once someone opens it (PANT-3425). */}
      <details className="every-setting" onToggle={(event) => setEvery(event.currentTarget.open)}>
        <summary>
          Every setting
          <span className="small muted"> The full list by technical name, for fine tuning</span>
        </summary>
        {every ? (
          <>
            {settings.knowledge_entries?.length ? (
              <section className="card settings-group" aria-label="Knowledge entries">
                <h2>Knowledge entries</h2>
                <ul className="settings">
                  {settings.knowledge_entries.map(({ id, level }) => (
                    <li className="setting" key={id}>
                      <span className="setting-name">{id}</span> <span className="setting-value">{level}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {[...groups].map(([group, rows]) => (
              <section key={group} className="card settings-group" aria-label={group} data-group={group}>
                <h2>{group}</h2>
                <ul className="settings">
                  {rows.map((row) =>
                    isTerminalOnly(row.setting) ? (
                      <TerminalRow key={row.setting} slug={slug} name={row.setting} value={row.value} />
                    ) : (
                      <SettingRow
                        changed={reload}
                        key={row.setting}
                        name={row.setting}
                        value={row.value}
                        locked={isProtected(row.setting)}
                        save={saving((value, confirm) =>
                          client.call('settings.set', { slug, key: row.setting, value }, { confirm }),
                        )}
                      />
                    ),
                  )}
                </ul>
              </section>
            ))}
            {settings.settings.some(
              (row) => row.setting === 'meetings.joiners' && hasBrowserJoiner(String(row.value)),
            ) ? (
              <JoinerSignIn key={slug} slug={slug} />
            ) : null}
            <NotesDestination key={`notes-${slug}`} slug={slug} />
            <section className="card settings-group" aria-label="adapters" data-group="adapters">
              <h2>adapters</h2>
              <p className="small muted">
                <Lock /> Changing an adapter {PROTECTED_NOTE}; keys other than the model's are typed at the terminal.
              </p>
              <ul className="settings">
                {settings.adapters.map((row) => (
                  <li key={row.capability} className="setting" data-capability={row.capability} data-protected="yes">
                    <div className="setting-h">
                      <span className="setting-name">{row.capability}</span>
                      <span className="setting-value">{row.adapter ?? 'none'}</span>
                      <Lock />
                    </div>
                    <Link href={reconfigurePath(row.capability)} aria-label={`Reconfigure ${row.capability}`}>
                      Reconfigure
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
            {install ? (
              <section className="card settings-group" aria-label="install" data-group="install">
                <h2>install</h2>
                <ul className="settings">
                  {Object.entries(install).map(([key, value]) => (
                    <SettingRow
                      changed={reload}
                      key={key}
                      name={key}
                      value={value}
                      locked
                      save={saving((next, confirm) =>
                        client.call('settings.install.set', { key, value: next }, { confirm }),
                      )}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : null}
      </details>
    </>
  );
}

/** Setup for the business a receptionist already answers for: it starts once the list says which one that is. */
function AddAnother({ of }: { of: string }) {
  const { list, failed } = useReceptionists();
  if (!list && !failed) return <Loading what="the receptionist" />;
  const company = list?.find((one) => one.slug === of)?.organisation;
  return <Wizard key={of} company={company || undefined} />;
}

export function Settings() {
  const { slug } = useSelection();
  const own = useReceptionists().list?.find((one) => one.slug === slug);
  const params = useParams<{ page?: string; capability?: string }>();

  if (params.page === 'setup') return params.capability ? <AddAnother of={params.capability} /> : <Wizard />;
  if (params.page === 'phone' && slug) return <PhoneLine key={slug} slug={slug} />;
  if (params.page === 'where' && slug) return <WhereItRuns key={slug} slug={slug} />;
  if (params.page === 'voices' && slug) return <VoicesAndModels key={slug} slug={slug} />;
  if (params.page === 'rules') return <YourRules />;
  if (params.page === 'reconfigure' && params.capability && isCalendarToBook(params.capability) && slug) {
    return <ConnectCalendar key={slug} slug={slug} />;
  }
  if (params.page === 'reconfigure' && params.capability && slug) {
    return <Wizard key={params.capability} slug={slug} capability={params.capability} />;
  }

  return (
    <section aria-labelledby="screen-title" className="settings-screen">
      <h1 id="screen-title">Settings</h1>
      {/* Above the settings list, which runs to dozens of rows: at the end of it, the way into the
          wizard sat about ten thousand pixels down (PANT-2703, Ariadne's map). */}
      <nav className="actions" aria-label="More settings">
        <Link href={addAnotherPath(own?.organisation ? own.slug : undefined)}>Add another receptionist</Link>
        <Link href={WHERE_PATH}>Where it runs</Link>
        <Link href={VOICES_PATH}>Voices and models</Link>
        {slug ? <Link href={customizeRolePath(slug)}>Voice, persona and character</Link> : null}
        <Link href={RULES_PATH}>Your rules</Link>
        <Link href={DEVICES_PATH}>Devices</Link>
      </nav>
      {slug ? <ReceptionistSettings key={slug} slug={slug} /> : <EmptyState title="No receptionist selected" />}
      <p className="small muted">
        <Lock /> = {PROTECTED_NOTE} (see <Link href={APPROVALS_PATH}>pending approvals</Link>).
      </p>
    </section>
  );
}
