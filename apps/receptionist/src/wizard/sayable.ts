// What a caller could hear from one receptionist, read through the public reader a conversation uses,
// for the wizard's answering step to list before a person confirms.
import type { HomePath } from '../home/resolve.js';
import { publicKnowledgeFor } from '../knowledge/public-knowledge.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import type { AnswersAsk } from './steps/answers.js';

export async function sayableEntries(home: HomePath, slug: Slug): Promise<AnswersAsk['sayable']> {
  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  try {
    return await publicKnowledgeFor(await stores.get(slug)).list();
  } finally {
    await stores.closeAll();
    await registry.close();
  }
}
