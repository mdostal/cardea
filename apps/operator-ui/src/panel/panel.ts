// Cardea in Google Meet's side panel (PANT-4315, D197). A page of its own, without the app: it has a pass and no
// sign-in, and asks the panel's own routes only. Rules:
// - Without a pass it shows a code and nothing about the meeting. A pass that is refused is forgotten, and everything
//   that was on the page with it.
// - Names, words, notes and answers come from people in the meeting or from a model: they are set as text and never
//   read as HTML.
// - Google's kit is loaded only in a frame, from the address the page was served with. It is asked for the meeting's
//   code and nothing is given to it. Google closes a panel that does not report to it within ten seconds, so that is
//   done at once, with or without a pass.
const API = '/api/v1/panel/';
const PASS_KEY = 'cardea.panel.pass';
export const LOOK_MS = 3_000;

interface Kit {
  addon: {
    createAddonSession(options: { cloudProjectNumber: string }): Promise<{
      createSidePanelClient(): Promise<{ getMeetingInfo(): Promise<{ meetingCode: string }> }>;
    }>;
  };
}

interface Line {
  by: 'guest' | 'cardea' | 'you';
}
interface View {
  data: {
    state: 'not_here' | 'joining' | 'listening' | 'stopped';
    from: 'in_the_meeting' | 'this_computer' | null;
    how?: 'quiet' | 'only_listens' | 'may_speak';
    lines: Line[];
    points: { kind: 'point' | 'agreed' | 'open' }[];
  };
  untrusted: Record<string, { text: string } | undefined>;
}

const SAYS: Record<View['data']['state'], string> = {
  not_here: 'Cardea is not in this meeting.',
  joining: 'Cardea is on its way in. Let it in when Google Meet asks.',
  listening: 'Cardea is listening and takes notes.',
  stopped: 'Somebody asked that nothing more is written down. Cardea stopped.',
};
/** While it listens: whether it speaks there. */
const HOW: Record<NonNullable<View['data']['how']>, string> = {
  quiet: 'Cardea was told to be quiet. It still listens and takes notes.',
  only_listens: 'Cardea only listens and takes notes.',
  may_speak: SAYS.listening,
};
const WHO = { guest: 'Guest', cardea: 'Cardea', you: 'You' } as const;
const KINDS = { point: '', agreed: 'Agreed: ', open: 'Open: ' } as const;

class NoPass extends Error {}

export interface PanelParts {
  page: Document;
  /** True in Google Meet's frame. */
  framed: boolean;
  fetch: typeof fetch;
  /** Loads Google's kit from this address. */
  loadKit(address: string): Promise<Kit>;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  wait?(ms: number): Promise<void>;
}

/** The code of the meeting this panel is open in, from Google's kit. */
async function meetingCode({ page, loadKit }: PanelParts): Promise<string> {
  const { kit = '', project = '' } = page.documentElement.dataset;
  const meet = await loadKit(kit);
  const session = await meet.addon.createAddonSession({ cloudProjectNumber: project });
  return (await (await session.createSidePanelClient()).getMeetingInfo()).meetingCode;
}

/** Runs the panel until `signal` ends it. */
export async function runPanel(parts: PanelParts, signal?: AbortSignal): Promise<void> {
  const { page } = parts;
  const wait = parts.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const part = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const found = page.getElementById(id);
    if (found === null) throw new Error(`the panel has no ${id}`);
    return found as T;
  };
  const say = (text: string) => {
    if (part('says').textContent !== text) part('says').textContent = text;
  };
  const show = (id: string, shown: boolean) => {
    part(id).hidden = !shown;
  };

  if (!parts.framed) return say('This page belongs in Google Meet. Open it there, under Meeting tools.');
  if (!page.documentElement.dataset.project)
    return say(
      'Not set up yet: in Cardea, under Settings, Ways into your meetings, type the number of your Google project.',
    );
  let meeting: string;
  try {
    meeting = await meetingCode(parts);
  } catch {
    return say('Google Meet did not answer. Close the panel and open it again.');
  }

  // A browser that keeps nothing in a frame asks for a code each time.
  let pass: string | null = null;
  try {
    pass = parts.storage?.getItem(PASS_KEY) ?? null;
  } catch {}
  const keep = (value: string | null) => {
    pass = value;
    try {
      if (value === null) parts.storage?.removeItem(PASS_KEY);
      else parts.storage?.setItem(PASS_KEY, value);
    } catch {}
  };

  async function post<T>(name: string, body: object, needsPass = true): Promise<T> {
    const answer = await parts.fetch(`${API}${name}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(needsPass && pass !== null ? { authorization: `Bearer ${pass}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (answer.status === 401) throw new NoPass();
    const said = (await answer.json()) as T & { error?: { message?: string } };
    if (!answer.ok) throw new Error(said.error?.message ?? 'That did not work.');
    return said;
  }

  let drawn = '';
  const clear = () => {
    drawn = '';
    for (const id of ['lines', 'points', 'answer', 'problem', 'confirm-text']) part(id).replaceChildren();
    part<HTMLInputElement>('question').value = '';
    for (const id of ['meeting', 'confirm']) show(id, false);
  };

  function draw(view: View): void {
    const { state, from, how, lines, points } = view.data;
    const there = state !== 'not_here';
    if (from === 'this_computer') say('Cardea hears this meeting from your computer and takes notes.');
    else say(state === 'listening' && how !== undefined ? HOW[how] : SAYS[state]);
    show('meeting', true);
    show('notes', !there && part('confirm').hidden);
    if (there) show('confirm', false);
    show('stop', there);
    show('ask', there && from !== null);
    const now = JSON.stringify(view);
    if (now === drawn) return;
    drawn = now;
    const text = (path: string) => view.untrusted[path]?.text ?? '';
    show('noted', points.length > 0);
    part('points').replaceChildren(
      ...points.map(({ kind }, at) => {
        const item = page.createElement('li');
        item.textContent = `${KINDS[kind]}${text(`points[${at}].text`)}`;
        return item;
      }),
    );
    show('heard', lines.length > 0);
    const list = part('lines');
    const atTheEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.replaceChildren(
      ...lines.map(({ by }, at) => {
        const item = page.createElement('li');
        const who = page.createElement('strong');
        who.textContent = (by === 'guest' ? text(`lines[${at}].name`) : '') || WHO[by];
        item.append(who, text(`lines[${at}].text`));
        return item;
      }),
    );
    if (atTheEnd) list.scrollTop = list.scrollHeight;
  }

  /** Shows a code and waits for the person's yes; a code that ran out is followed by a new one. */
  async function getPass(): Promise<void> {
    clear();
    const { code, secret } = await post<{ code: string; secret: string }>('code', {}, false);
    say('This browser is not approved yet.');
    part('code').textContent = code;
    show('asking', true);
    try {
      while (signal?.aborted !== true) {
        await wait(LOOK_MS);
        const found = await post<{ state: string; pass?: string }>('pass', { secret }, false);
        if (found.pass !== undefined) return keep(found.pass);
      }
    } catch (error) {
      if (!(error instanceof NoPass)) throw error;
    } finally {
      show('asking', false);
      part('code').textContent = '';
    }
  }

  const look = async () => draw(await post<View>('meeting', { code: meeting }));

  /** One press: the button waits, what went wrong is said, and the meeting is read again. */
  const press = (id: string, act: () => Promise<void>) => async (event?: Event) => {
    event?.preventDefault();
    const button = part<HTMLButtonElement>(id);
    if (button.disabled) return;
    button.disabled = true;
    // Beside the button: the place for an answer is hidden while Cardea is not in the meeting.
    const wrong = part(id === 'send' ? 'answer' : 'problem');
    part('problem').textContent = '';
    try {
      await act();
      await look();
    } catch (error) {
      if (error instanceof NoPass) {
        keep(null);
        clear();
      } else wrong.textContent = error instanceof Error ? error.message : 'That did not work.';
    } finally {
      button.disabled = false;
    }
  };
  const askToSend = async (confirm?: string) => {
    const found = await post<{ confirm?: string }>('notes', { code: meeting, ...(confirm ? { confirm } : {}) });
    part('confirm-text').textContent = found.confirm ?? '';
    show('confirm', found.confirm !== undefined);
    if (found.confirm !== undefined) part('no').focus();
  };
  part('notes').onclick = press('notes', () => askToSend());
  part('yes').onclick = press('yes', () => askToSend(part('confirm-text').textContent ?? ''));
  part('no').onclick = press('no', async () => show('confirm', false));
  part('stop').onclick = press('stop', async () => void (await post('stop', { code: meeting })));
  part<HTMLFormElement>('ask').onsubmit = press('send', async () => {
    const question = part<HTMLInputElement>('question').value.trim();
    if (question === '') return;
    part('answer').textContent = 'Cardea is thinking.';
    const { data, untrusted } = await post<{ data: { state: string }; untrusted: View['untrusted'] }>('ask', {
      code: meeting,
      question,
    });
    part('answer').textContent =
      untrusted.answer?.text ?? (data.state === 'thinking' ? 'No answer yet. Ask again in a moment.' : 'No answer.');
  });

  while (signal?.aborted !== true) {
    try {
      if (pass === null) await getPass();
      else {
        await look();
        await wait(LOOK_MS);
      }
    } catch (error) {
      if (error instanceof NoPass) {
        keep(null);
        clear();
      } else {
        say('Cardea does not answer. Trying again.');
        await wait(LOOK_MS);
      }
    }
  }
}
