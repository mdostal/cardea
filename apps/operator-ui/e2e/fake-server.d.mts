export declare const CSP: string;
export declare const FAKE_TOKEN: string;
export declare const FAKE_CODE: string;

export interface FakeServer {
  url: string;
  requests: { method: string; url: string; authorization: string | undefined }[];
  close(): Promise<void>;
}

export declare function startFakeServer(options?: { dist?: string }): Promise<FakeServer>;
