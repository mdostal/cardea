// The first page of an install with no receptionist (PANT-3394). Since PANT-3527 it is the first five minutes: one
// page with four places, Your company, Your receptionist, Talk and Connect (first/FirstFive.tsx). The long spoken
// interview (PANT-3461), the setup chat and the step-by-step wizard stay as small links under it.
import { useRoute } from 'wouter';
import { FirstFive } from './first/FirstFive';
import { CHAT_PATH, TALK_SETUP_PATH } from './paths';
import { SetupChat } from './SetupChat';
import { TalkSetup } from './TalkSetup';

export { CHAT_PATH, START_PATH, START_STEPS, START_TALK, START_TYPE } from './paths';

export function Start() {
  const [chat] = useRoute(CHAT_PATH);
  const [talk] = useRoute(TALK_SETUP_PATH);
  if (chat) return <SetupChat />;
  if (talk) return <TalkSetup />;
  return <FirstFive />;
}
