import { validateOwnUrl } from '../../src/tunnel/own-url.js';
import type {
  LocalAddress,
  TunnelHandle,
  TunnelProvider,
  TunnelProviderId,
  UrlChangeListener,
} from '../../src/tunnel/port.js';
import type { InstallSettingsPort, InstallTunnelKey, TunnelSetting } from '../../src/tunnel/setting.js';
import { parseTunnelSetting } from '../../src/tunnel/setting.js';

/**
 * Stands in for the f5-settings-model install service: validates each key and records one audit row per change
 * that names the key and never the value, as that service will.
 */
export function fakeInstallSettings(initial: { public_base_url?: string; tunnel?: TunnelSetting } = {}) {
  const doc = { ...initial };
  const audit: { action: 'install_setting_changed'; key: InstallTunnelKey }[] = [];
  const port: InstallSettingsPort = {
    read: () => ({ ...doc }),
    set(key, value) {
      if (key === 'tunnel.provider') doc.tunnel = parseTunnelSetting({ provider: value });
      else doc.public_base_url = validateOwnUrl(value);
      audit.push({ action: 'install_setting_changed', key });
    },
  };
  return { port, audit, doc };
}

export interface FakeHandle extends TunnelHandle {
  emit(url: string): void;
  stopped: number;
}

/** A provider that hands out the given addresses in turn; each handle can announce a new address. */
export function fakeProvider(id: TunnelProviderId, urls: string[]) {
  const handles: FakeHandle[] = [];
  const starts: LocalAddress[] = [];
  const provider: TunnelProvider = {
    id,
    async start(local) {
      starts.push(local);
      const listeners: UrlChangeListener[] = [];
      let current = urls[handles.length] ?? 'https://missing.trycloudflare.com';
      const handle: FakeHandle = {
        get publicUrl() {
          return current;
        },
        onUrlChange: (listener) => void listeners.push(listener),
        emit(url) {
          current = url;
          for (const listener of listeners) listener(url);
        },
        stopped: 0,
        async stop() {
          handle.stopped += 1;
        },
      };
      handles.push(handle);
      return handle;
    },
  };
  return { provider, handles, starts };
}
