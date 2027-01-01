// The one place the notification prompt opens: a button the operator presses. Shown on the install
// page; the settings screen and the empty live panel embed it when their stories land.
import { useState } from 'react';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import {
  askPermission,
  type NotificationState,
  notificationState,
  OWN_APP_NOTIFIES,
  setToneEnabled,
  toneEnabled,
} from './permission';

const STATE_TEXT: Record<Exclude<NotificationState, 'default'>, string> = {
  granted: 'Call notifications are on.',
  denied: 'This browser blocks notifications for Cardea. Allow them in the site settings to get them.',
  company: `${OWN_APP_NOTIFIES} The banner and tab title still show here when a call starts.`,
  insecure: 'Notifications need an https address. The banner and tab title still show when a call starts.',
  unsupported: 'This browser cannot show notifications here. The banner and tab title still show when a call starts.',
};

export function AlertSwitch() {
  const [state, setState] = useState<NotificationState>(() => notificationState());
  const [tone, setTone] = useState(toneEnabled);

  return (
    <div className="alert-switch">
      {state === 'default' ? (
        <Button onClick={() => void askPermission().then(setState)}>Turn on call notifications</Button>
      ) : (
        <StatusLine tone={state === 'granted' ? 'ok' : 'info'}>{STATE_TEXT[state]}</StatusLine>
      )}
      <label>
        <input
          type="checkbox"
          checked={tone}
          onChange={(event) => {
            setToneEnabled(event.target.checked);
            setTone(event.target.checked);
          }}
        />{' '}
        Play a short tone when a call starts
      </label>
    </div>
  );
}
