import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { AwsClient } from 'aws4fetch';
import type { FileStore } from './services.ts';

export function diskStore(dir: string, maxBytes: number): FileStore {
  const root = resolve(dir);
  const at = (key: string) => {
    if (!/^[0-9a-f-]+\/[0-9a-f-]+$/.test(key)) throw new Error(`Not a file key: ${key}`);
    return join(root, key);
  };
  return {
    maxBytes,
    async put(key, bytes) {
      const path = at(key),
        partial = `${path}.${randomUUID()}.part`;
      await mkdir(dirname(path), { recursive: true });
      // Renaming is atomic, so a crash never leaves half a file under the real name.
      try {
        await writeFile(partial, bytes);
        await rename(partial, path);
      } catch (e) {
        await rm(partial, { force: true });
        throw e;
      }
    },
    async get(key) {
      const file = await open(at(key)).catch((e) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      return file && (Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>);
    },
    remove: (key) => rm(at(key), { force: true }),
  };
}

export interface S3Options {
  /** With the scheme, such as https://s3.eu-central-1.amazonaws.com or http://minio:9000. */
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}
/**
 * Amazon S3 and anything that speaks its API. The bucket goes in the path, which every one of them accepts. The address
 * comes from the server's owner, not from a workspace, so it may be private and skips the outbound guard.
 */
export function s3Store(
  o: S3Options,
  maxBytes: number,
  send: (req: Request, init?: RequestInit) => Promise<Response> = fetch,
): FileStore {
  const aws = new AwsClient({ ...o, service: 's3' }),
    base = `${o.endpoint.replace(/\/$/, '')}/${o.bucket}/`;
  const call = async (method: string, key: string, body?: Uint8Array, type?: string) => {
    const req = await aws.sign(base + key, {
      method,
      body: body as Uint8Array<ArrayBuffer> | undefined,
      headers: type ? { 'content-type': type } : {},
    });
    const res = await send(req, { signal: AbortSignal.timeout(120_000) });
    if (res.ok) return res;
    const said = /<Code>([^<]+)/.exec(await res.text().catch(() => ''))?.[1];
    if (res.status === 404 && said !== 'NoSuchBucket') return null;
    throw new Error(`File storage refused ${method} with ${res.status} ${said ?? ''}`.trim());
  };
  return {
    maxBytes,
    async put(key, bytes, type) {
      if (!(await call('PUT', key, bytes, type))) throw new Error('File storage did not find the bucket.');
    },
    get: async (key) => (await call('GET', key))?.body ?? null,
    async remove(key) {
      await (await call('DELETE', key))?.body?.cancel();
    },
  };
}

/** Reads the FILES_ and S3_ settings. See .env.example. */
export function storageFrom(env: Record<string, string | undefined>): FileStore {
  const mb = Number(env.FILES_MAX_MB || 25);
  if (!(mb > 0 && mb <= 500)) throw new Error('FILES_MAX_MB must be a number from 1 to 500.');
  const total = Number(env.FILES_TOTAL_MB || 5000);
  if (!(total >= mb)) throw new Error('FILES_TOTAL_MB must be a number, and at least FILES_MAX_MB.');
  const maxTotal = total * 1e6;
  if (!env.S3_BUCKET) return { ...diskStore(env.FILES_DIR || '.data/files', mb * 1e6), maxTotal };
  const need = (k: string) => {
    if (!env[k]) throw new Error(`Set ${k} too, or remove S3_BUCKET to keep files on disk.`);
    return env[k];
  };
  const region = env.S3_REGION || 'us-east-1';
  const s3 = s3Store(
    {
      bucket: env.S3_BUCKET,
      region,
      endpoint: env.S3_ENDPOINT || `https://s3.${region}.amazonaws.com`,
      accessKeyId: need('S3_ACCESS_KEY_ID'),
      secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    },
    mb * 1e6,
  );
  return { ...s3, maxTotal };
}
