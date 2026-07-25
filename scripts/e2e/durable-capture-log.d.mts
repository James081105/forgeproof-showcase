export class DurableRawLog {
  readonly path: string;
  constructor(path: string);
  open(): Promise<void>;
  append(value: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export class DurableJsonlLog {
  readonly path: string;
  constructor(path: string);
  open(): Promise<void>;
  append(event: string, payload?: Record<string, unknown>): Promise<void>;
  close(): Promise<void>;
}

export function durableJson(filePath: string, value: unknown): Promise<void>;
export function fileDigest(filePath: string): Promise<{ bytes: number; sha256: string }>;
