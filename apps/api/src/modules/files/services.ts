/** What the server's owner sets up once, for every workspace: where files are kept, and how email leaves. */
export interface FileStore {
  put(key: string, bytes: Uint8Array, type: string): Promise<void>;
  /** The content, or null when it is not there. */
  get(key: string): Promise<ReadableStream<Uint8Array> | Uint8Array | null>;
  /** Succeeds when the file is already gone. */
  remove(key: string): Promise<void>;
  maxBytes: number;
  /** The most one workspace may keep. */
  maxTotal?: number;
}
export interface Message {
  to: string;
  subject: string;
  text: string;
  html?: string;
}
export type SendMail = (m: Message) => Promise<void>;

/** For tests and the browser preview. */
export function memoryStore(maxBytes = 25e6) {
  const held = new Map<string, Uint8Array>();
  return {
    held,
    maxBytes,
    async put(key, bytes) {
      held.set(key, bytes);
    },
    get: async (key) => held.get(key) ?? null,
    async remove(key) {
      held.delete(key);
    },
  } satisfies FileStore & { held: Map<string, Uint8Array> };
}
