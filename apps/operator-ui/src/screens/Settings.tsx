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
// The first page holds what is changed most (the name and the answering switch) and the way to every other area, each
// at an address of its own (PANT-3612): one page with all of it ran to five thousand pixels.
//
// The same route carries the browser wizard: `/settings/setup` sets up a new receptionist,
// `/settings/setup/<receptionist>` another one for the same business (PANT-3519), and
// `/settings/reconfigure/<capability>` reconfigures one capability of the selected one.

import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { SettingsView } from '../api/operations';
import { installFields } from '../api/setting-values';
import { AnswersForSetting } from '../app/AnswersForSetting';
import { ApproveHere } from '../app/ApproveHere';
import { NoReceptionist, useChosen } from '../app/chosen';
import { NameSetting } from '../app/RenameReceptionist';
import { useReceptionists } from '../app/receptionists';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { customizeRolePath } from '../customize/paths';
import { BookingSetting } from '../meetings/BookingMode';
import { NotesDestination } from '../meetings/NotesDestination';
import { NotesTo } from '../meetings/NotesTo';
import { hasBrowserJoiner } from '../meetings/text';
import { MeetingWays } from '../settings/MeetingWays';
import { isTerminalOnly, terminalCommands } from '../settings/meetings';
import { PutThrough } from '../settings/PutThrough';
import { groupOf, isProtected, PROTECTED_NOTE } from '../settings/protected';
import { Recording } from '../settings/Recording';
import { ImproveForOthers } from '../share/ImproveForOthers';
import { ThinkingPart } from '../thinking/ThinkingPart';
import { WhoTakesABooking } from '../value/BookingPolicy';
import { APPROVALS_PATH, WAITING } from '../wizard/Review';
import { Wizard } from '../wizard/Wizard';
import { Answering } from './Answering';
import { ConnectCalendar } from './ConnectCalendar';
import { ConnectionList } from './ConnectionList';
import { isCalendarToBook } from './connect-next';
import { HowItFits } from './HowItFits';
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
/** How it books and who takes a booking. */
export const BOOKINGS_PATH = `${SETTINGS_PATH}/bookings`;
/** Who gets through, which phones ring and what happens when nobody answers (PANT-3738). */
export const PUT_THROUGH_PATH = `${SETTINGS_PATH}/put-through`;
/** Whether calls are recorded, what callers hear and how long the sound is kept (PANT-3736). */
export const RECORDING_PATH = `${SETTINGS_PATH}/recording`;
/** For each meeting service, the ways into its meetings in the order they are tried (PANT-4311). */
export const MEETING_WAYS_PATH = `${SETTINGS_PATH}/meeting-ways`;
export const THINKING_PATH = `${SETTINGS_PATH}/thinking`;
/** What it is connected to: the phone, the calendar, the model and the rest. */
export const CONNECTIONS_PATH = `${SETTINGS_PATH}/connections`;
export const SHARE_PATH = `${SETTINGS_PATH}/share`;
/** The full list by technical name. */
export const EVERY_PATH = `${SETTINGS_PATH}/all`;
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
      <p className="small muted">This is decided at a terminal on purpose, so no page changes it.</p>
      <AtATerminal command={terminalCommands(slug, name)} />
    </li>
  );
}

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'ready'; settings: SettingsView; install: Record<string, string | null> | null };

/** A group's name as a heading: "Response rules" for `response_rules`. */
const areaName = (group: string) => `${group.charAt(0).toUpperCase()}${group.slice(1)}`.replaceAll(/[_-]/g, ' ');

/** The areas with a page of their own under Settings; the first page keeps the name and the switch. */
const AREAS = {
  bookings: 'Bookings',
  'put-through': 'Put through',
  recording: 'Call recording',
  'meeting-ways': 'Ways into your meetings',
  thinking: 'How it thinks',
  connections: 'Connections',
  share: 'Improve for others',
  all: 'Every setting',
} as const;
type Area = keyof typeof AREAS;
const isArea = (page: string | undefined): page is Area => page !== undefined && page in AREAS;

function ReceptionistSettings({ slug, area }: { slug: string; area?: Area }) {
  const { client } = useServices();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [find, setFind] = useState('');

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

  if (area === 'bookings') {
    return (
      <>
        <BookingSetting settings={settings.settings} changed={reload} set={setOne} />
        <WhoTakesABooking key={`booking-policy-${slug}`} slug={slug} />
      </>
    );
  }
  if (area === 'put-through') {
    return (
      <PutThrough
        key={settings.settings.map(({ value }) => String(value)).join()}
        slug={slug}
        view={settings}
        set={setOne}
        changed={reload}
      />
    );
  }
  if (area === 'recording') {
    return (
      <Recording
        key={settings.settings.map(({ value }) => String(value)).join()}
        view={settings}
        set={setOne}
        changed={reload}
      />
    );
  }
  if (area === 'meeting-ways') return <MeetingWays key={`ways-${slug}`} slug={slug} set={setOne} />;
  if (area === 'thinking') return <ThinkingPart key={`thinking-${slug}`} slug={slug} />;
  if (area === 'share') return <ImproveForOthers key={`share-${slug}`} slug={slug} />;
  if (area === 'connections') {
    return (
      <>
        <section className="card">
          <h2>Mail threads</h2>
          <p>No page connects a mail account yet. Approve a waiting mail connection on the Approvals page.</p>
          <AtATerminal command={`cardea channels connect ${slug} <adapter> --settings <file>`}>
            <p className="small muted">
              The email section of the channels guide names the adapter and its settings file. Enter secrets only when
              prompted.
            </p>
          </AtATerminal>
        </section>
        <HowItFits adapters={settings.adapters} />
        <ConnectionList adapters={settings.adapters} />
      </>
    );
  }
  if (area === 'all') {
    return (
      <div className="every-setting">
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
        <label className="filter-search">
          <span className="small muted">Find a setting </span>
          <input
            className="field"
            type="search"
            placeholder="A word, like booking or voice"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        </label>
        {[...groups].map(([group, all]) => {
          const words = find.trim().toLowerCase();
          const rows = all.filter((row) => `${group} ${row.setting}`.toLowerCase().includes(words));
          if (rows.length === 0) return null;
          return (
            // Closed until opened or searched: the page is a list of areas first.
            <details
              key={`${group}-${words === ''}`}
              open={words !== ''}
              className="card settings-group"
              data-group={group}
            >
              <summary>
                <h2>{areaName(group)}</h2>{' '}
                <span className="small muted">{rows.length === 1 ? '1 setting' : `${rows.length} settings`}</span>
              </summary>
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
            </details>
          );
        })}
        {settings.settings.some((row) => row.setting === 'meetings.joiners' && hasBrowserJoiner(String(row.value))) ? (
          <JoinerSignIn key={slug} slug={slug} />
        ) : null}
        <NotesTo />
        <NotesDestination key={`notes-${slug}`} slug={slug} />
        <section className="card settings-group" aria-label="adapters" data-group="adapters">
          <h2>adapters</h2>
          <p className="small muted">
            <Lock /> Changing an adapter {PROTECTED_NOTE}; most keys are typed in the page when you approve it.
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
      </div>
    );
  }

  return (
    <>
      <NameSetting slug={slug} />
      <AnswersForSetting key={slug} slug={slug} />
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
    </>
  );
}

/** One line of the first page: where it goes, and what is there. */
function AreaLink({ href, title, children }: { href: string; title: string; children: ReactNode }) {
  return (
    <li>
      <Link href={href}>{title}</Link>
      <span className="small muted">{children}</span>
    </li>
  );
}

/** Every other part of Settings, grouped by what a person comes here for. */
function Areas({ slug, addAnother }: { slug: string | null; addAnother: string }) {
  return (
    <nav aria-label="More settings" className="setting-areas">
      {slug ? (
        <section className="card" aria-labelledby="areas-receptionist">
          <h2 id="areas-receptionist">This receptionist</h2>
          <ul>
            <AreaLink href={customizeRolePath(slug)} title="Voice, manner and face">
              How it sounds, its first words and its face.
            </AreaLink>
            <AreaLink href={RULES_PATH} title="Your rules">
              Who gets through, what is urgent and what sellers hear.
            </AreaLink>
            <AreaLink href={BOOKINGS_PATH} title="Bookings">
              Ask you first or book at once, and who takes the meeting.
            </AreaLink>
            <AreaLink href={PUT_THROUGH_PATH} title="Put through">
              Who may reach you, which phones ring, and what the caller hears when nobody answers.
            </AreaLink>
            <AreaLink href={RECORDING_PATH} title="Call recording">
              Whether calls are recorded, what callers hear and how long the sound is kept.
            </AreaLink>
            <AreaLink href={MEETING_WAYS_PATH} title="Ways into your meetings">
              For Google Meet, Zoom, Teams and Webex: what is tried first, and what comes next when it fails.
            </AreaLink>
            <AreaLink href={THINKING_PATH} title="How it thinks">
              A quick model, with or without a deeper one behind it.
            </AreaLink>
            <AreaLink href={CONNECTIONS_PATH} title="Connections">
              Phone, calendar, model and email. For Mail threads, follow the instructions here to connect a mailbox.
            </AreaLink>
          </ul>
        </section>
      ) : null}
      <section className="card" aria-labelledby="areas-install">
        <h2 id="areas-install">Your Cardea</h2>
        <ul>
          <AreaLink href={addAnother} title="Add another receptionist">
            For another job or another business.
          </AreaLink>
          {slug ? (
            <>
              <AreaLink href={WHERE_PATH} title="Where it runs">
                This computer or a server, updates and backups.
              </AreaLink>
              <AreaLink href={VOICES_PATH} title="How it runs">
                Who runs the call, the model, the voices: speed, cost and who hears it.
              </AreaLink>
            </>
          ) : null}
          <AreaLink href={DEVICES_PATH} title="Devices">
            Phones and computers that are signed in.
          </AreaLink>
          {slug ? (
            <>
              <AreaLink href={SHARE_PATH} title="Improve for others">
                Off unless you switch it on.
              </AreaLink>
              <AreaLink href={EVERY_PATH} title="Every setting">
                The full list by technical name, for fine tuning.
              </AreaLink>
            </>
          ) : null}
        </ul>
      </section>
    </nav>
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
  const chosen = useChosen();
  const { slug } = chosen;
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

  if (isArea(params.page)) {
    return (
      <section aria-labelledby="screen-title" className="settings-screen">
        <p className="back">
          <Link href={SETTINGS_PATH}>Back to Settings</Link>
        </p>
        <h1 id="screen-title">{AREAS[params.page]}</h1>
        {slug ? <ReceptionistSettings key={slug} slug={slug} area={params.page} /> : <NoReceptionist chosen={chosen} />}
        {params.page === 'all' ? (
          <p className="small muted">
            <Lock /> = {PROTECTED_NOTE} (see <Link href={APPROVALS_PATH}>pending approvals</Link>).
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <section aria-labelledby="screen-title" className="settings-screen">
      <h1 id="screen-title">Settings</h1>
      {slug ? <ReceptionistSettings key={slug} slug={slug} /> : <NoReceptionist chosen={chosen} />}
      <Areas slug={slug} addAnother={addAnotherPath(own?.organisation ? own.slug : undefined)} />
    </section>
  );
}
