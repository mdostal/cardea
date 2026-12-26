// The first page of an install with no receptionist (PANT-3394). Speaking is the one main way (PANT-3518): a large
// "Talk it through" starts the voice talk (PANT-3461). Writing it in a chat and the step-by-step wizard stay as small
// links under it. All of them make the same thing.
import { Link, useRoute } from 'wouter';
import { SETUP_PATH } from '../screens/Settings';
import { SetupChat } from './SetupChat';
import { TALK_SETUP_PATH, TalkSetup } from './TalkSetup';

export const START_PATH = '/start';
export const CHAT_PATH = `${START_PATH}/chat`;
export const START_TALK = 'Talk it through';
export const START_TYPE = 'Type it instead';
export const START_STEPS = 'Step by step';

export function Start() {
  const [chat] = useRoute(CHAT_PATH);
  const [talk] = useRoute(TALK_SETUP_PATH);
  if (chat) return <SetupChat />;
  if (talk) return <TalkSetup />;
  return (
    <section aria-labelledby="start-title">
      <h1 id="start-title">Set up your assistant</h1>
      <p>Nothing is made until you say so, and it answers nobody until you switch that on.</p>
      <div className="start-main">
        <Link href={TALK_SETUP_PATH} className="btn btn-primary btn-call">
          {START_TALK}
        </Link>
        <p>
          Speak with it for about fifteen minutes. It asks, you answer, and it drafts everything for you to check.
        </p>
      </div>
      <ul className="start-other" aria-label="Other ways">
        <li>
          <Link href={CHAT_PATH}>{START_TYPE}</Link>
        </li>
        <li>
          <Link href={SETUP_PATH}>{START_STEPS}</Link>
        </li>
      </ul>
    </section>
  );
}
