// Setting up the Google Meet side panel (PANT-4315): the manifest Google's console takes, filled in with the operator's
// own address, and the steps there one by one. Google's pages, read on 30 December 2026: developers.google.com/workspace/
// meet/add-ons/guides (deploy-add-on, add-on-security, publish). Cardea opens nothing at Google and signs in nowhere.
import { MEET_KIT, PANEL_PAGE } from './passes.js';

/** The project's own public picture: Google shows it beside the name, and cannot load one from a private address. */
const LOGO = 'https://mdostal.github.io/cardea/demo/icon-192.png';
const CONSOLE = 'https://console.cloud.google.com';

export interface PanelStep {
  title: string;
  detail: string;
  /** The page at Google it happens on. */
  opens?: string;
}

/** The https address of the operator's page, or undefined where Google Meet could not frame it. */
export function panelAddress(operatorUrl: string | undefined): string | undefined {
  if (operatorUrl === undefined) return undefined;
  const { protocol, origin } = new URL(operatorUrl);
  return protocol === 'https:' ? `${origin}${PANEL_PAGE}` : undefined;
}

export const NO_ADDRESS =
  'First Cardea needs an https address that your own browser reaches. Google Meet shows the panel from that address, and takes no other. Set one under Private address; it does not have to be reachable by anybody else.';
export const NEEDS_WORKSPACE =
  'You need a Google Workspace account. A private add-on is for the people of one Workspace organisation; an account ending in @gmail.com can only publish to everybody.';
export const CHROME_ASKS =
  'Your address is a private one, so Chrome asks once whether meet.google.com may reach your local network. Allow it, or the panel stays empty.';
export const FROM_GOOGLE = `While the panel is open in Google Meet, its page loads one script from Google (${MEET_KIT}). It tells the panel the code of the meeting. No other page of Cardea loads it.`;

/** What Google calls DEPLOYMENT.JSON. */
export function panelManifest(address: string): string {
  const { origin } = new URL(address);
  return `${JSON.stringify(
    {
      addOns: {
        common: { name: 'Cardea', logoUrl: LOGO },
        meet: { web: { sidePanelUrl: address, supportsScreenSharing: false, addOnOrigins: [origin], logoUrl: LOGO } },
      },
    },
    null,
    2,
  )}\n`;
}

export function panelSteps(): PanelStep[] {
  return [
    {
      title: 'Choose your project',
      detail:
        'Sign in with your Workspace account and choose your own project: the one Cardea already uses, or a new one.',
      opens: `${CONSOLE}/projectselector2/home/dashboard`,
    },
    {
      title: 'Copy the project number',
      detail: 'It is on the first page of the project, only digits. Put it in here: Google asks the panel for it.',
      opens: `${CONSOLE}/home/dashboard`,
    },
    {
      title: 'Turn on two services',
      detail:
        'Search for "Google Workspace Marketplace SDK" and press Enable, then the same for "Google Workspace add-ons API". Take the SDK, not the Marketplace API.',
      opens: `${CONSOLE}/apis/library/appsmarket-component.googleapis.com`,
    },
    {
      title: 'Make the deployment',
      detail:
        'On the page of the Marketplace SDK open "HTTP deployments", press "Create new deployment", give it any id such as cardea-panel, press Next, paste the text below and press Submit.',
      opens: `${CONSOLE}/apis/api/appsmarket-component.googleapis.com/googleapps_sdk_gsao`,
    },
    {
      title: 'Install it for yourself',
      detail:
        'In the list of HTTP deployments press Install beside it. That installs it for your account alone. Do not publish it.',
      opens: `${CONSOLE}/apis/api/appsmarket-component.googleapis.com/googleapps_sdk_gsao`,
    },
    {
      title: 'Open it in a meeting',
      detail:
        'In Google Meet press "Meeting tools" and choose Cardea under your add-ons. The panel shows a code: type it here, once for each browser.',
      opens: 'https://meet.google.com',
    },
  ];
}
