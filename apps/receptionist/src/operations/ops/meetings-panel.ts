// Cardea in Google Meet's side panel (PANT-4315, D197): what setting it up needs, and the browsers that have a pass.
//
// - `meetings.panel.show` says what is missing first (an https address the operator's browser reaches), then gives the
//   steps in Google's console and the manifest to paste there, and lists the passes of one receptionist.
// - `meetings.panel.set` keeps the number of the operator's Google project, which is no secret, and files the manifest.
// - `meetings.panel.withdraw` takes one pass away; the panel is refused on its next request.
// Approving the code a panel shows is not an operation: only a signed-in browser has it, as for "Add a device"
// (control/ui/panel-route.ts). A pass opens the panel's own routes and no operation.
import { z } from 'zod';
import { writePrivateFile } from '../../home/private-file.js';
import { listPasses, PASS_ID, projectNumberOf, setProjectNumber, withdrawPass } from '../../panel/passes.js';
import {
  CHROME_ASKS,
  FROM_GOOGLE,
  NEEDS_WORKSPACE,
  NO_ADDRESS,
  panelAddress,
  panelManifest,
  panelSteps,
} from '../../panel/setup.js';
import { projectLogo } from '../../settings/install.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';

/** Where the manifest is filed in the install's folder. */
export const PANEL_MANIFEST_FILE = 'meet-panel-deployment.json';

const addressOf = async (ctx: OperationContext): Promise<string | undefined> =>
  panelAddress((await ctx.services.operatorAddress?.get(ctx.home))?.url);

const showInput = z.strictObject({ slug: slugField });
const showOutput = z.strictObject({
  receptionist: z.string(),
  /** Null until Cardea has an https address; then nothing below can be done yet. */
  address: z.string().nullable(),
  /** What is needed or good to know, the most important first. */
  needs: z.array(z.string()),
  project_number: z.string().nullable(),
  steps: z.array(z.strictObject({ title: z.string(), detail: z.string(), opens: z.string().nullable() })),
  /** The JSON Google's console asks for. */
  manifest: z.string().nullable(),
  from_google: z.string(),
  passes: z.array(
    z.strictObject({ id: z.string(), device: z.string(), created_at: z.string(), expires_at: z.string() }),
  ),
});

export const meetingsPanelShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'meetings.panel.show',
  description:
    "What setting up Cardea in Google Meet's side panel needs: the https address, the steps in Google's console, the manifest to paste there; and the browsers that have a pass for this receptionist's panel.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const address = await addressOf(ctx);
    return {
      receptionist: slug,
      address: address ?? null,
      needs: address === undefined ? [NO_ADDRESS] : [NEEDS_WORKSPACE, CHROME_ASKS],
      project_number: projectNumberOf(ctx.home) ?? null,
      steps:
        address === undefined
          ? []
          : panelSteps().map(({ title, detail, opens }) => ({ title, detail, opens: opens ?? null })),
      manifest: address === undefined ? null : panelManifest(address, await projectLogo(ctx.home)),
      from_google: FROM_GOOGLE,
      passes: listPasses(ctx.home, slug).map(({ id, device, createdAt, expiresAt }) => ({
        id,
        device,
        created_at: createdAt,
        expires_at: expiresAt,
      })),
    };
  },
};

const setInput = z.strictObject({
  project_number: z
    .string()
    .trim()
    .regex(/^[0-9]{6,20}$/, 'the project number is only digits; it is on the first page of your Google project'),
});
const setOutput = z.strictObject({ project_number: z.string(), filed_as: z.string() });

export const meetingsPanelSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'meetings.panel.set',
  description:
    "Keep the number of your own Google project, which Google asks the side panel for, and file the add-on's manifest with your address in the install's folder. Refused while Cardea has no https address.",
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { project_number }) {
    const address = await addressOf(ctx);
    if (address === undefined) throw new RefusedOperationError(NO_ADDRESS);
    writePrivateFile(ctx.home, PANEL_MANIFEST_FILE, panelManifest(address, await projectLogo(ctx.home)));
    setProjectNumber(ctx.home, project_number);
    return { project_number, filed_as: PANEL_MANIFEST_FILE };
  },
};

const withdrawInput = z.strictObject({
  slug: slugField,
  pass: z.string().regex(PASS_ID, 'the id of a pass, from meetings panel show'),
});
const withdrawOutput = z.strictObject({ pass: z.string(), withdrawn: z.literal(true) });

export const meetingsPanelWithdrawOperation: Operation<typeof withdrawInput, typeof withdrawOutput> = {
  name: 'meetings.panel.withdraw',
  description:
    "Take the pass of one browser's Google Meet side panel away. It is refused on its next request and shows a code again.",
  input: withdrawInput,
  output: withdrawOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, pass }) {
    if (!withdrawPass(ctx.home, slug, pass))
      throw new RefusedOperationError(`There is no such pass for ${slug}; run cardea meetings panel show ${slug}.`);
    return { pass, withdrawn: true };
  },
};

export const MEETINGS_PANEL_OPERATIONS = [
  meetingsPanelShowOperation,
  meetingsPanelSetOperation,
  meetingsPanelWithdrawOperation,
] as const;
