// Install guidance on the dashboard (S12.01): a card above the live panel until Cardea runs as an
// installed app or the operator puts it away. It gives the steps for the device it is on, turns the
// browser's install offer into a button where there is one, and links to the install page for the
// rest. "Not now" is remembered in this browser only (a flag, nothing about any call).

import { useState } from 'react';
import { Link } from 'wouter';
import { atDoor, shared } from '../api/place';
import { Button } from '../components/Button';
import { deviceOf, INSTALL_PATH, install, installed, STEPS, useInstallPrompt } from '../screens/InstallHint';

export const INSTALL_CARD_KEY = 'cardea.ui.install-card';

function hiddenBefore(): boolean {
  try {
    return shared.get(INSTALL_CARD_KEY) === 'hidden';
  } catch {
    return false;
  }
}

function hideForGood() {
  try {
    shared.set(INSTALL_CARD_KEY, 'hidden');
  } catch {
    // Storage refused (private mode): the card goes for this page only.
  }
}

export function InstallCard() {
  const [hidden, setHidden] = useState(() => installed() || hiddenBefore());
  const offer = useInstallPrompt();
  if (hidden) return null;

  const device = deviceOf();
  const phone = device !== 'desktop';
  const secure = window.isSecureContext === true;
  const notNow = () => {
    hideForGood();
    setHidden(true);
  };

  return (
    <section className="card install-card" aria-labelledby="install-card-title" data-device={device}>
      <details>
        <summary>
          <h2 id="install-card-title">Add the Cardea app</h2>
        </summary>
        {secure ? (
          <>
            <p>
              Cardea opens in a window of its own
              {atDoor() ? ', with all your companies' : ', straight from this install'}. No app store is involved.
            </p>
            <p>{STEPS[device]}</p>
            {phone ? null : (
              <p className="small muted">
                On a phone, open Cardea at the https address you set up for this install, then add it to the home
                screen.
              </p>
            )}
          </>
        ) : (
          <p>
            {phone
              ? 'Installing on a phone needs an https address of your own in front of the operator listener.'
              : 'Installing needs a secure address: open Cardea at 127.0.0.1 or localhost on this computer.'}{' '}
            Everything else works as it is.
          </p>
        )}
        <p className="small">
          <Link href={INSTALL_PATH}>All the steps</Link>
        </p>
      </details>
      <div className="actions">
        {secure && offer ? <Button onClick={() => install(offer)}>Add the Cardea app</Button> : null}
        <Button variant="quiet" onClick={notNow}>
          Not now
        </Button>
      </div>
    </section>
  );
}
