import type { ZodObject } from 'zod';
import type { DoctorContext, DoctorFinding } from '../doctor-types.js';
import type { AdapterGuide, WizardStep } from '../wizard-types.js';
import type { Scope } from './scope.js';

/**
 * A static route an adapter asks the core to mount. The registry checks every template against the
 * route grammar (`routesViolation`); the application mounts it under a path that carries an opaque
 * route id, never under a path the adapter chooses.
 */
export interface RouteTemplate {
  kind: 'http' | 'ws';
  method: 'GET' | 'POST';
  pathSuffix: string;
  rawBody?: true;
}

/** One secret an adapter declares. Undeclared names are unreachable through `ScopedSecrets`. */
export interface SecretDeclaration {
  name: string;
  purpose: string;
  required: boolean;
  receptionistOnly?: boolean;
}

/**
 * What an adapter tells the registry about itself (R0.14). Adapters are
 * trusted in-process code that lives in this repository; nothing is loaded
 * dynamically.
 */
export interface AdapterDescriptor<C extends string> {
  /** The registry rejects any other value, naming the adapter. */
  descriptorVersion: 1;
  id: `${C}.${string}`;
  capability: C;
  title: string;
  summary: string;
  firstParty: boolean;
  needsStorage?: boolean;
  /** Static templates only, each following the route grammar; at most twelve. */
  routes?: readonly RouteTemplate[];
  settingsVersion: number;
  /** A strict Zod object for the adapter's settings. */
  // biome-ignore lint/suspicious/noExplicitAny: any settings shape is allowed; the registry checks strictness later
  settingsSchema: ZodObject<any>;
  secrets: readonly SecretDeclaration[];
  wizardSteps: readonly WizardStep[];
  /** How to get the account and keys this adapter needs (PANT-3360); every adapter with an account carries one. */
  guide?: AdapterGuide;
  doctor(ctx: DoctorContext): Promise<DoctorFinding[]>;
  /** Called once per receptionist and settings revision; the result is that receptionist's singleton instance. */
  create(scope: Scope, settings: unknown): Promise<unknown>;
}
