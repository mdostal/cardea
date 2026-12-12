export declare const LOGO_DIR: string;
export declare const PUBLIC_DIR: string;
export declare const PAPER: string;
export declare const TEAL: string;

export interface Mark {
  arch: string;
  bars: string[];
  colours: { arch: string; bar: string; voice: string };
}

export declare function readMark(file: string): Mark;
export declare function faviconSvg(): string;
export declare function ico(pngs: { size: number; png: Buffer }[]): Buffer;
export declare function generateIcons(): Promise<Map<string, Buffer>>;
