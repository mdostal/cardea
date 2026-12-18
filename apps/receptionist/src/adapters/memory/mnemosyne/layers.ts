// S13.14. Mnemosyne #79 identifies a layer by owner and slug separately.
import { createHash } from 'node:crypto';
import { join } from 'node:path';

function layer<const Id extends string>(
  id: Id,
  description: string,
  read: string,
  write: string,
  backend: 'markdown-file' | 'vector' = 'markdown-file',
) {
  return {
    id,
    owner: 'cardea' as const,
    description,
    isolationBoundary: id,
    whenToUse: { read: [read], write: [write] },
    backend,
    exportable: id !== 'channel-conversations',
  };
}

/** Fresh manifest for each SDK handle. Never include foreign layers here. */
export function cardeaManifest() {
  return {
    layers: [
      layer('personal-calendar', 'Private booking windows and hard blocks', 'check-availability', 'update-hours'),
      layer('receptionist-persona', 'Approved voice and greetings', 'greet-caller', 'edit-greeting'),
      layer('channel-conversations', 'Private channel transcripts', 'resume-thread', 'log-call', 'vector'),
      layer('screening-policies', 'Admission and escalation rules', 'screen-call', 'edit-policy'),
    ],
  };
}

export type CardeaLayer = ReturnType<typeof cardeaManifest>['layers'][number]['id'];

// A host may inject an independently authorised, read-only GigRadar capability.
// It never receives a Cardea key, calendar, conversation or ambient search query.
export interface ScamReader {
  recall(id: 'scam-forensics', intent: 'check-offer', indicator: string): Promise<unknown>;
}

export function bindMemoryLayers(spaceId: string, scopeId: string, scamReader?: ScamReader) {
  // Neither an operator-supplied space name nor a scope is a path component.
  const namespace = createHash('sha256')
    .update(JSON.stringify([spaceId, scopeId]))
    .digest('hex');
  return (id: CardeaLayer) => {
    const manifest = cardeaManifest();
    const entry = manifest.layers.find((item) => item.id === id);
    if (!entry) throw new Error('Unknown Cardea memory layer');
    return {
      spaceId,
      scopeId,
      name: `cardea:${id}`,
      // Pass these options to the optional SDK's createMemory. It appends
      // owner/boundary/id to the private root and authorises each intent.
      options: (privateRoot: string) => ({
        root: join(privateRoot, namespace),
        manifest: { layers: [entry] },
        owner: entry.owner,
        isolationBoundary: entry.isolationBoundary,
      }),
      ...(id === 'screening-policies' && scamReader
        ? { checkOffer: (indicator: string) => scamReader.recall('scam-forensics', 'check-offer', indicator) }
        : {}),
    };
  };
}
