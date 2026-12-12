// The one operations registry. Add an operation by defining it under ops/ and listing it here; the
// CLI wraps it with registerOperationCommand and F6b exposes it on the operator API and MCP.
import { adaptersCheckOperation, adaptersListOperation, adaptersShowOperation } from './ops/adapters.js';
import { initOperation } from './ops/init.js';
import { receptionistAddOperation, receptionistListOperation } from './ops/receptionist.js';
import { statusGetOperation } from './ops/status.js';
import { createOperationRegistry } from './registry.js';

export const ALL_OPERATIONS = [
  initOperation,
  receptionistAddOperation,
  receptionistListOperation,
  adaptersListOperation,
  adaptersShowOperation,
  adaptersCheckOperation,
  statusGetOperation,
] as const;

export const operations = createOperationRegistry(ALL_OPERATIONS);
