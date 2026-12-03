/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Local-dev override of the API origin; production builds use the committed default. */
  readonly VITE_OXY_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/**
 * Minimal ambient type for the lazily-imported `qrcode` package, scoped to the
 * single function the "Sign in with Oxy" QR screen calls. Validated against
 * `qrcode@1.5.x`. Avoids pulling `@types/qrcode` (full Node stream surface).
 */
declare module 'qrcode' {
  export interface QRCodeToDataURLOptions {
    margin?: number;
    width?: number;
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
    color?: { dark?: string; light?: string };
  }
  export function toDataURL(text: string, options?: QRCodeToDataURLOptions): Promise<string>;
}
