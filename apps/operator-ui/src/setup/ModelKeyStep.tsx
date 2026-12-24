// The step before the setup chat can think: choosing the model and giving its key, here or at a terminal (D110).
import type { SetupChat } from '../api/operations';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { ModelKeyForm } from './ModelKeyForm';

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
      <p>Pick a model and paste its key. You make the key on that company's own site.</p>
      <ModelKeyForm onReady={onCheck} />
      <details>
        <summary className="small">Do it at a terminal instead</summary>
        <p className="approval-command">
          <code>{model.command}</code>
          <Button variant="secondary" disabled={busy} onClick={onCheck}>
            Check again
          </Button>
        </p>
      </details>
      <p className="small muted">You can already fill in the plan by hand.</p>
    </section>
  );
}
