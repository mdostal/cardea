// The one step the setup chat cannot do: choosing the model and typing its key. A key never goes through the page
// or the chat (D41), so today this is one command at a terminal. It is a component of its own, with the state of
// the model in and "look again" out, so another way of giving the key replaces only this file.
import type { SetupChat } from '../api/operations';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';

export interface ModelKeyStepProps {
  model: SetupChat['model'];
  busy: boolean;
  onCheck(): void;
}

export const MODEL_TITLE = 'First, a model for your assistant to think with';

export function ModelKeyStep({ model, busy, onCheck }: ModelKeyStepProps) {
  return (
    <section className="card" aria-labelledby="model-step-title">
      <h2 id="model-step-title">{MODEL_TITLE}</h2>
      {model.problem ? <StatusLine tone="bad">{model.problem}</StatusLine> : null}
      <p>
        Open a terminal on the machine Cardea runs on and type this. It asks which model you want and for its key. The
        key stays on that machine and never comes through this page.
      </p>
      <p className="approval-command">
        <code>{model.command}</code>
        <Button variant="secondary" disabled={busy} onClick={onCheck}>
          Check again
        </Button>
      </p>
      <p className="small muted">You can already fill in the plan by hand.</p>
    </section>
  );
}
