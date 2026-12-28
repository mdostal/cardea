// "Add a device" on the Devices page (PANT-3603, D135): a one-time code for a phone or another computer, with the
// address to open and its QR code, which holds the address only. The code is kept in this component and nowhere else.
import { useState } from 'react';
import type { NewDevice } from '../api/person';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { PrivateAddress } from './PrivateAddress';
import { useStep } from './step';

/** The QR code: one square for each dark module. Black on white in every theme, so a camera reads it. */
function Qr({ rows, label }: { rows: readonly string[]; label: string }) {
  const path = rows.flatMap((row, y) => [...row].map((cell, x) => (cell === '1' ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  const size = rows.length;
  return (
    <svg
      className="device-qr"
      viewBox={`0 0 ${size} ${size}`}
      width="200"
      height="200"
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

export function AddDevice({ onClose }: { onClose(): void }) {
  const { person } = useServices();
  const [device, setDevice] = useState<NewDevice>();
  const { busy, problem, run } = useStep();
  const add = () => run(async () => setDevice(await person.addDevice()));
  const close = () => {
    setDevice(undefined);
    onClose();
  };

  if (device === undefined) {
    return (
      <div className="actions">
        <Button disabled={busy} onClick={() => void add()}>
          Add a device
        </Button>
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      </div>
    );
  }
  return (
    <section className="card" aria-labelledby="add-device">
      <h2 id="add-device">Add a device</h2>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {device.state === 'ready' ? (
        <>
          <ol>
            <li>
              On the other device, scan this or open <strong>{device.address}</strong>
              <div>
                <Qr rows={device.qr} label={`QR code of ${device.address}`} />
              </div>
            </li>
            <li>
              Type this code there: <strong className="device-code">{device.code}</strong>
            </li>
          </ol>
          <p className="small muted">
            It works once, within {device.minutes} minutes. The device can then do what you can do here, so add only
            your own. You can sign it out on this page.
          </p>
        </>
      ) : device.state === 'no_address' ? (
        <>
          <p>Only this computer can open Cardea so far. Your other devices need a private address first.</p>
          <PrivateAddress onSet={() => void add()} />
        </>
      ) : (
        <>
          <p>
            Add devices in the browser on the computer that runs Cardea: open Devices there and press Add a device. A
            device that signed in with a code cannot add more devices.
          </p>
          <AtATerminal command="cardea ui pair">
            <p className="small muted">On that computer, when it has no browser.</p>
          </AtATerminal>
        </>
      )}
      <div className="actions">
        <Button variant="secondary" onClick={close}>
          Close
        </Button>
      </div>
    </section>
  );
}
