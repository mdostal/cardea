// Adapter findings for `cardea doctor` and `cardea adapters check` (R0.14, B4.3, B4.8, B4.16).
//
// One adapter's `doctor` is run for one receptionist with a read-only context. The run never throws:
// a check that throws becomes a `warn` finding naming the adapter. Every finding passes `redact()`
// and is then scrubbed of the values of the adapter's own secrets before it is returned, so neither
// a finding nor a thrown message can show one. Each secret read from the install default is listed
// as a `note`, and each required secret that has no value is a `fail` ("required secret missing")
// with the fix. Nothing here uses the network: adapter checks are offline.
import {
  type AdapterDescriptor,
  createDoctorContext,
  createScopedSecrets,
  type DoctorFinding,
  type SecretBackend,
} from '@cardea/conversation';
import { redact } from '../log/redact.js';

const REDACTED = '[redacted]';
const LEVELS: readonly DoctorFinding['level'][] = ['ok', 'note', 'warn', 'fail'];
/** Shorter values are not searched for: replacing them would garble ordinary words. */
const SCRUB_MIN_LENGTH = 4;

/** One finding of one adapter in one receptionist. */
export interface AdapterFinding {
  receptionist: string;
  adapter: string;
  level: DoctorFinding['level'];
  message: string;
  fix?: string;
}

/** What one adapter check needs: the receptionist, the adapter and where its secrets live. */
export interface AdapterDoctorTarget {
  /** The receptionist's slug. */
  receptionist: string;
  displayName: string;
  adapter: AdapterDescriptor<string>;
  /** The adapter's own directory under the receptionist. */
  dir: string;
  backend: SecretBackend;
  env(name: string): string | undefined;
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The findings of one adapter check and the scrubber that keeps its secret values out of any other text. */
export interface AdapterInspection {
  findings: AdapterFinding[];
  /** Replaces every value of the adapter's own secrets in `value` with "[redacted]". */
  scrub(value: string): string;
}

/**
 * Runs `target.adapter.doctor` and returns its findings under the receptionist and adapter id,
 * followed by one `note` per secret that is read from the install default. Never throws.
 */
export async function inspectAdapter(target: AdapterDoctorTarget): Promise<AdapterInspection> {
  const { receptionist, adapter } = target;
  const installDefaults = new Set<string>();
  const values = new Set<string>();
  const raw: unknown[] = [];

  const scrub = (value: string): string => {
    let out = value;
    for (const secret of values) out = out.split(secret).join(REDACTED);
    return out;
  };

  /** One finding as plain, redacted strings; anything else an adapter put on it is dropped. */
  const clean = (finding: unknown): AdapterFinding => {
    const safe = redact(finding);
    const fields = (typeof safe === 'object' && safe !== null ? safe : { message: safe }) as Record<string, unknown>;
    const level = LEVELS.find((known) => known === fields.level) ?? 'warn';
    const out: AdapterFinding = { receptionist, adapter: adapter.id, level, message: scrub(asText(fields.message)) };
    if (fields.fix !== undefined) out.fix = scrub(asText(fields.fix));
    return out;
  };

  try {
    // An adapter that declares no secret needs no secrets handle; every name is undeclared for it.
    const secrets =
      adapter.secrets.length === 0
        ? undefined
        : createScopedSecrets({
            scopeId: receptionist,
            adapterId: adapter.id,
            specs: adapter.secrets,
            backend: target.backend,
            onInstallDefaultUse: (name) => installDefaults.add(name),
          });
    // Reading every declared name finds each install-default use and the values to keep out of findings.
    for (const spec of adapter.secrets) {
      try {
        const value = (await secrets?.get(spec.name))?.reveal();
        if (value !== undefined && value.length >= SCRUB_MIN_LENGTH) values.add(value);
        // A receptionist is never reported ready while a value its adapter requires is missing (B6.17).
        if (spec.required && (value === undefined || value === '')) {
          raw.push({
            level: 'fail',
            message: `${adapter.id}: required secret missing: ${spec.name}`,
            fix: `Run the setup wizard for ${receptionist} and enter ${spec.name} at the ${adapter.id} step; it is kept in secrets.env in the Cardea home.`,
          });
        }
      } catch (error) {
        raw.push({
          level: 'warn',
          message: `${adapter.id}: the secret ${spec.name} cannot be read: ${text(error)}`,
        });
      }
    }
    const ctx = createDoctorContext({
      scopeId: receptionist,
      displayName: target.displayName,
      dir: target.dir,
      hasSecret: async (name) => {
        if (secrets === undefined)
          throw new Error(`adapter ${adapter.id}: it declares no secret, so none can be asked for`);
        return (await secrets.get(name)) !== undefined;
      },
      env: (name) => target.env(name),
    });
    const findings: unknown = await adapter.doctor(ctx);
    if (Array.isArray(findings)) raw.push(...findings);
    else raw.push({ level: 'warn', message: `${adapter.id}: the doctor check returned no list of findings` });
  } catch (error) {
    raw.push({
      level: 'warn',
      message: `${adapter.id}: the doctor check could not run: ${text(error)}`,
      fix: `Run cardea adapters check ${receptionist} ${adapter.capability} again; if it repeats, the adapter has a fault.`,
    });
  }

  for (const spec of adapter.secrets) {
    if (!installDefaults.has(spec.name)) continue;
    raw.push({
      level: 'note',
      message: `${adapter.id}: ${spec.name} is read from the install default; ${receptionist} has no value of its own`,
    });
  }
  return { findings: raw.map(clean), scrub };
}

/** The findings of one adapter in one receptionist. Never throws. */
export async function adapterFindings(target: AdapterDoctorTarget): Promise<AdapterFinding[]> {
  return (await inspectAdapter(target)).findings;
}

/** The findings of every target, in order. One target's failure never stops the others. */
export async function allAdapterFindings(targets: readonly AdapterDoctorTarget[]): Promise<AdapterFinding[]> {
  const findings: AdapterFinding[] = [];
  for (const target of targets) findings.push(...(await adapterFindings(target)));
  return findings;
}
