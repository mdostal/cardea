// What setup does about "Where it runs" once the receptionist exists (s11-where-it-runs):
//
// - own server: nothing moves. A pending approval for `where.move` is left, whatever surface ran
//   setup, and a person approves it at the terminal (D41) with `cardea approve <id>`.
// - this machine with "start at boot": the user service is installed, when a person runs setup at the
//   terminal; a remote client only gets the command that does it.
// - a model on this machine: one check call times it; a model too slow for calls gets a warning.
//
// A failure here never undoes the receptionist: it is reported with the command that retries it.
import type { Answers } from '@cardea/conversation';
import { DIGITALOCEAN } from '../adapters/host/digitalocean.js';
import { HETZNER } from '../adapters/host/hetzner.js';
import { IONOS } from '../adapters/host/ionos.js';
import { OVH, regions } from '../adapters/host/ovh-us.js';
import { VULTR } from '../adapters/host/vultr.js';
import { slowModelWarning } from '../adapters/llm/latency.js';
import { withApprovalsStore } from '../control/approvals/store.js';
import type { HomePath } from '../home/resolve.js';
import type { SetupBy } from '../operations/types.js';
import type { Slug } from '../store/slug.js';
import { moveSummary } from '../where/move.js';
import { rentSummary } from '../where/rental.js';
import type { HomeServiceKind, WhereServices } from '../where/services.js';
import {
  LOCAL_MODEL_ADAPTER,
  WHERE_ADDRESS_KEY,
  WHERE_HOST_KEY,
  WHERE_SERVICE_KEY,
  wantsOwnServer,
  wantsRental,
  wantsServiceAtBoot,
} from './steps/where.js';

/**
 * A person in the browser reads these lines on the finished page (PANT-3649): renting a server is decided at a
 * terminal on purpose, so the page names Settings, Where it runs, which keeps the commands under At a terminal.
 */
export const RENT_ON_THE_PAGE =
  'Nothing rented yet. Renting a server is decided at a terminal on purpose: Settings, Where it runs has the commands under At a terminal.';

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The lines setup reports about where the receptionist runs, or none when nothing was asked. */
export async function settleWhere(
  where: WhereServices | undefined,
  home: HomePath,
  slug: Slug,
  answers: Answers,
  by: Pick<SetupBy, 'via' | 'onPage'>,
): Promise<string[]> {
  const lines: string[] = [];
  if (wantsRental(answers)) {
    const provider = answers['where.provider'];
    if (
      by.onPage === true &&
      (provider === HETZNER || provider === IONOS || provider === VULTR || provider === DIGITALOCEAN)
    )
      return [RENT_ON_THE_PAGE];
    if (provider === HETZNER)
      return [
        `Nothing rented yet. Run cardea host quote --provider host.hetzner --json at the terminal, then cardea host rent ${slug} --provider host.hetzner --plan <plan> --region <region> --monthly-usd <amount> --ssh-id <id>`,
      ];
    if (provider === IONOS || provider === VULTR || provider === DIGITALOCEAN)
      return [
        `Nothing rented yet. Run cardea host quote --provider ${provider} at the terminal, then cardea host rent ${slug} --provider ${provider} --plan <plan> --region <${provider === IONOS ? 'location' : 'region'}> --monthly-usd <amount>`,
      ];
    if (!where?.host || (answers['where.provider'] ?? OVH) !== OVH)
      return ['No matching server provider available. Nothing rented.'];
    try {
      const address = String(answers[WHERE_ADDRESS_KEY] ?? '').trim();
      const input = { slug, ...(await where.host.quote(String(answers['where.region'] ?? regions[0]))), address };
      const summary = rentSummary(input);
      const pending = await withApprovalsStore(home, (store) =>
        store.request({ operation: 'host.rent', receptionistSlug: slug, input, summary, surface: by.via }),
      );
      return [summary, `Nothing rented yet. To approve at the terminal run cardea approve ${pending.id}`];
    } catch {
      return [
        by.onPage === true
          ? `Could not prepare the rental. ${RENT_ON_THE_PAGE}`
          : 'Could not prepare the rental. Nothing rented. Run cardea host quote to try again.',
      ];
    }
  }
  if (wantsOwnServer(answers)) {
    const host = String(answers[WHERE_HOST_KEY] ?? '').trim();
    const input = { slug, host };
    const pending = await withApprovalsStore(home, (store) =>
      store.request({
        operation: 'where.move',
        receptionistSlug: slug,
        input,
        summary: moveSummary(input),
        surface: by.via,
      }),
    );
    lines.push(
      `where: moving ${slug} to ${host} waits for you at the terminal: cardea approve ${pending.id}`,
      'Until then it runs on this machine; nothing was installed on the server.',
    );
  } else if (wantsServiceAtBoot(answers)) {
    // On Windows the first choice is the sign-in task (PANT-3728): there is no systemd there.
    const kind: HomeServiceKind =
      answers[WHERE_SERVICE_KEY] === 'podman' ? 'podman' : (where?.defaultKind ?? 'systemd');
    const retry = `cardea where service install --kind ${kind}`;
    if (where === undefined) {
      lines.push(
        by.onPage === true
          ? 'where: this build cannot install a service here.'
          : `where: this build cannot install a service here; run ${retry}.`,
      );
    } else if (by.via !== 'cli' && by.onPage === true) {
      lines.push('where: to start Cardea with the computer, press Start Cardea at boot on Settings, Where it runs.');
    } else if (by.via !== 'cli') {
      lines.push(`where: a person installs the service at the terminal: ${retry}`);
    } else {
      try {
        const installed = await where.installService(home, kind);
        lines.push(...installed.lines.map((line) => `where: ${line}`));
      } catch (error) {
        lines.push(`where: the service was not installed (${text(error)}). Run ${retry} to try again.`);
      }
    }
  }
  // A model meant for the server runs there, not here: the server checks it once it runs.
  if (where !== undefined && !wantsOwnServer(answers) && answers['adapters.llm'] === LOCAL_MODEL_ADAPTER) {
    try {
      const { check } = await where.checkModel(home, slug);
      if (check.checked) {
        lines.push(
          check.slow
            ? `model: ${slowModelWarning(check.latencyMs)}`
            : `model: the check call passed; the local model answered in ${check.latencyMs} ms.`,
        );
      } else if (check.reason === 'failed') {
        lines.push(
          by.onPage === true
            ? `model: the check call failed (${check.message}). Press Time my local model on Settings, How it runs once the server runs.`
            : `model: the check call failed (${check.message}). Run cardea where model check ${slug} once the server runs.`,
        );
      }
    } catch (error) {
      lines.push(`model: the check call could not run (${text(error)}).`);
    }
  }
  return lines;
}
