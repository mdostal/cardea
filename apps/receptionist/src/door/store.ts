// What the shared page of several companies keeps (PANT-4909, D251): the companies with the key each gave it, the
// devices that signed in, the removals a company has not heard of yet, and the address. No caller, conversation or
// setting of a company is ever here. The files lie in one private folder of the user account beside no install,
// `$XDG_CONFIG_HOME/cardea/door` (else `$HOME/.config/cardea/door`), each 0600 and written whole. Trust rules:
// - of a device's token only the SHA-256 digest is kept;
// - removing a device and writing down who still has to hear of it are one write, so neither is lost without the other;
// - the service and a command at the terminal change the same files, each change under a lock and read again for each
//   request, so a removal counts at once in both.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { DOOR_DEVICE, DOOR_KEY } from '../home/door-key.js';
import { mkdirPrivate } from '../home/guards.js';
import { installsFolder } from '../home/installs-list.js';
import { readPrivateFile, withHomeLock, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';
import { UI_DEVICE_LABEL, UI_REMEMBER_MS, UI_SESSION_MS } from '../home/ui-constants.js';

const COMPANIES_FILE = 'companies.json';
const DEVICES_FILE = 'devices.json';
const ADDRESS_FILE = 'address.json';

/** The name of a company in the address: random, so it says nothing, and never used again. */
export const COMPANY_TAG = /^[a-z0-9]{12}$/;
const TAG_LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A device that stays signed in: 30 days from its last use, and a year at most (D252). */
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
/** The last use is written down at most this often. */
const TOUCH_MS = 10 * 60 * 1000;

const company = z.object({
  tag: z.string().regex(COMPANY_TAG),
  name: z.string().min(1),
  /** The company's own folder: it says where its service listens now. */
  folder: z.string().min(1),
  /** Where its service was found when it joined, for one that does not say so itself. */
  address: z.string().optional(),
  key: z.string().regex(DOOR_KEY),
});
export type Company = z.infer<typeof company>;

const device = z.object({
  id: z.string().regex(DOOR_DEVICE),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  label: z.string().regex(UI_DEVICE_LABEL),
  createdAt: z.string(),
  lastUsedAt: z.string(),
  remember: z.boolean(),
  installed: z.boolean(),
});
export type Device = z.infer<typeof device>;

/** A removal `tag` has not confirmed. `label` is kept so that the list can still name the device. */
const owed = z.object({ device: z.string().regex(DOOR_DEVICE), label: z.string(), tag: z.string(), at: z.string() });
export type Owed = z.infer<typeof owed>;

const address = z.object({
  /** `https://name` or `https://name:port`. */
  url: z.string(),
  port: z.number().int(),
});
export type DoorAddress = z.infer<typeof address>;

const companiesFile = z.object({ companies: z.array(company) });
const devicesFile = z.object({ devices: z.array(device), owed: z.array(owed) });
type DevicesFile = z.infer<typeof devicesFile>;

/** The folder of the shared page, or undefined when the account has none (or a test gave none). */
export function doorFolder(env: Readonly<Record<string, string | undefined>>): HomePath | undefined {
  const folder = installsFolder(env);
  return folder === undefined ? undefined : (join(folder, 'door') as HomePath);
}

export const tokenHash = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

function newTag(): string {
  // Bytes from 252 on are thrown away, so every letter is as likely as any other.
  let tag = '';
  while (tag.length < 12) {
    for (const byte of randomBytes(24)) if (byte < 252 && tag.length < 12) tag += TAG_LETTERS[byte % 36];
  }
  return tag;
}

/** When `one` stops being signed in. */
export function endOf(one: Device): number {
  const created = Date.parse(one.createdAt);
  return one.remember
    ? Math.min(Date.parse(one.lastUsedAt) + UI_REMEMBER_MS, created + YEAR_MS)
    : created + UI_SESSION_MS;
}

export type DoorStore = ReturnType<typeof openDoorStore>;

export function openDoorStore(folder: HomePath, clock: () => number = Date.now) {
  mkdirPrivate(folder);
  /** The last reading of each file and the file it was read from; a file is always replaced, never written into. */
  const seen = new Map<string, { mark: string; value: unknown }>();

  function read<T>(name: string, schema: z.ZodType<T>, empty: T): T {
    let mark: string;
    try {
      const found = statSync(join(folder, name), { bigint: true });
      mark = `${found.ino}:${found.mtimeNs}:${found.size}`;
    } catch {
      return empty;
    }
    const before = seen.get(name);
    if (before?.mark === mark) return before.value as T;
    // A file that cannot be read stops the request: taken for empty, the next change would write everybody out of it.
    const value = schema.parse(JSON.parse(readPrivateFile(folder, name) ?? ''));
    seen.set(name, { mark, value });
    return value;
  }
  const write = (name: string, value: unknown) =>
    writePrivateFile(folder, name, `${JSON.stringify({ version: 1, ...(value as object) }, null, 2)}\n`);

  const companies = (): readonly Company[] => read(COMPANIES_FILE, companiesFile, { companies: [] }).companies;
  const kept = (): DevicesFile => read(DEVICES_FILE, devicesFile, { devices: [], owed: [] });

  const changeCompanies = <T>(change: (now: readonly Company[]) => { companies?: Company[]; result: T }): T =>
    withHomeLock(folder, COMPANIES_FILE, () => {
      const { companies: next, result } = change(companies());
      if (next !== undefined) write(COMPANIES_FILE, { companies: next });
      return result;
    });
  const changeDevices = <T>(change: (now: DevicesFile) => Partial<DevicesFile> & { result: T }): T =>
    withHomeLock(folder, DEVICES_FILE, () => {
      const now = kept();
      const { result, ...next } = change(now);
      if (next.devices !== undefined || next.owed !== undefined) write(DEVICES_FILE, { ...now, ...next });
      return result;
    });
  /** `gone` out of the list, and every company on the list of who has to hear of it. */
  const without = (now: DevicesFile, gone: readonly Device[]): Pick<DevicesFile, 'devices' | 'owed'> => {
    const at = new Date(clock()).toISOString();
    const more = gone.flatMap(({ id, label }) => companies().map(({ tag }) => ({ device: id, label, tag, at })));
    return { devices: now.devices.filter((one) => !gone.includes(one)), owed: [...now.owed, ...more] };
  };

  return {
    folder,
    companies,
    company: (tag: string) => companies().find((one) => one.tag === tag),
    /** Adds a company; undefined when its folder is there already. */
    addCompany(input: Omit<Company, 'tag'>): Company | undefined {
      return changeCompanies<Company | undefined>((now) => {
        if (now.some((one) => one.folder === input.folder)) return { result: undefined };
        const added = { tag: newTag(), ...input };
        return { companies: [...now, added], result: added };
      });
    },
    renameCompany(tag: string, name: string): void {
      changeCompanies((now) =>
        now.some((one) => one.tag === tag && one.name !== name)
          ? { companies: now.map((one) => (one.tag === tag ? { ...one, name } : one)), result: undefined }
          : { result: undefined },
      );
    },
    /** Takes a company off the list, with what it still had to hear: without its key its sessions are over. */
    dropCompany(tag: string): void {
      changeCompanies((now) => ({ companies: now.filter((one) => one.tag !== tag), result: undefined }));
      changeDevices((now) => ({ owed: now.owed.filter((one) => one.tag !== tag), result: undefined }));
    },

    devices: (): readonly Device[] => kept().devices.filter((one) => endOf(one) > clock()),
    owed: (): readonly Owed[] => kept().owed,
    addDevice(input: { label: string; remember: boolean; installed: boolean }): { token: string; device: Device } {
      const token = randomBytes(32).toString('base64url');
      const now = new Date(clock()).toISOString();
      const added: Device = {
        id: `dev_${randomBytes(8).toString('hex')}`,
        hash: tokenHash(token),
        ...input,
        createdAt: now,
        lastUsedAt: now,
      };
      changeDevices((all) => ({ devices: [...all.devices, added], result: undefined }));
      return { token, device: added };
    },
    /** The device `token` belongs to, while it is signed in. Its use is written down. */
    signedIn(token: string): Device | undefined {
      const hash = tokenHash(token);
      const now = clock();
      let found: Device | undefined;
      for (const one of kept().devices) {
        if (sameHash(one.hash, hash)) found = one;
      }
      if (found === undefined || endOf(found) <= now) return undefined;
      if (now - Date.parse(found.lastUsedAt) > TOUCH_MS) {
        const lastUsedAt = new Date(now).toISOString();
        changeDevices((all) => ({
          devices: all.devices.map((one) => (one.id === found.id ? { ...one, lastUsedAt } : one)),
          result: undefined,
        }));
      }
      return found;
    },
    renameDevice(id: string, label: string): boolean {
      return changeDevices((now) => {
        if (!now.devices.some((one) => one.id === id)) return { result: false };
        return { devices: now.devices.map((one) => (one.id === id ? { ...one, label } : one)), result: true };
      });
    },
    /** Signs a device out. From now on its token opens nothing, and every company has to hear of it. */
    removeDevice(id: string): Device | undefined {
      return changeDevices<Device | undefined>((now) => {
        const gone = now.devices.find((one) => one.id === id);
        return gone === undefined ? { result: undefined } : { ...without(now, [gone]), result: gone };
      });
    },
    /** The devices whose time is over go like removed ones. */
    dropExpired(): void {
      const over = (one: Device) => endOf(one) <= clock();
      if (!kept().devices.some(over)) return;
      changeDevices((now) => ({ ...without(now, now.devices.filter(over)), result: undefined }));
    },
    /** Writes down that `tag` still has to end a session of `device` that was opened while the device was removed. */
    owe(one: Pick<Owed, 'device' | 'label' | 'tag'>): void {
      changeDevices((now) => ({
        owed: [...now.owed, { ...one, at: new Date(clock()).toISOString() }],
        result: undefined,
      }));
    },
    settled(one: Pick<Owed, 'device' | 'tag'>): void {
      changeDevices((now) => ({
        owed: now.owed.filter(({ device: id, tag }) => id !== one.device || tag !== one.tag),
        result: undefined,
      }));
    },
    /** Removes every signed-in device, pending removal and waiting pairing code. */
    clearDevices(): void {
      changeDevices(() => ({ devices: [], owed: [], result: undefined }));
      rmSync(join(folder, 'ui-pairing.json'), { force: true });
    },

    address: (): DoorAddress | undefined => read(ADDRESS_FILE, address.optional(), undefined),
    setAddress: (next: DoorAddress) => write(ADDRESS_FILE, next),
    clearAddress(): void {
      rmSync(join(folder, ADDRESS_FILE), { force: true });
      seen.delete(ADDRESS_FILE);
    },
  };
}
