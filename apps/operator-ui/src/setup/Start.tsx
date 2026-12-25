// The first page of an install with no receptionist (PANT-3394): talk it through (PANT-3461), write what you want in
// a chat, or answer the questions of the setup wizard one by one. All of them make the same thing.
import { Link, useRoute } from 'wouter';
import { SETUP_PATH } from '../screens/Settings';
import { SetupChat } from './SetupChat';
import { TALK_SETUP_PATH, TalkSetup } from './TalkSetup';

export const START_PATH = '/start';
export const CHAT_PATH = `${START_PATH}/chat`;

export function Start() {
  const [chat] = useRoute(CHAT_PATH);
  const [talk] = useRoute(TALK_SETUP_PATH);
  if (chat) return <SetupChat />;
  if (talk) return <TalkSetup />;
  return (
    <section aria-labelledby="start-title">
      <h1 id="start-title">Set up your assistant</h1>
      <p>Nothing is made until you say so, and it answers nobody until you switch that on.</p>
      <ul className="start-choices">
        <li>
          <Link href={TALK_SETUP_PATH} className="card">
            <strong>Talk it through</strong>
            <span>
              A conversation of about fifteen minutes, by voice or typing. It asks, you answer, and it drafts everything
              for you to check.
            </span>
          </Link>
        </li>
        <li>
          <Link href={CHAT_PATH} className="card">
            <strong>Tell me what you want</strong>
            <span>Write it in your own words. You see the plan fill in and can change any part of it.</span>
          </Link>
        </li>
        <li>
          <Link href={SETUP_PATH} className="card">
            <strong>Step by step</strong>
            <span>Answer one short page after another and choose every detail yourself.</span>
          </Link>
        </li>
      </ul>
    </section>
  );
}
