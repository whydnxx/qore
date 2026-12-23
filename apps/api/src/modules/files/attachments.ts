import { z } from 'zod';
import {
  ApiError,
  endpoint,
  findProject,
  invalid,
  madeIt,
  notFound,
  person,
  projectParams,
  writableProject,
  type Ctx,
  type Endpoint,
  type Env,
} from '../../kernel.ts';
import { readBody } from '../../body.ts';
import { can, type Permission } from '@qore/shared/permissions';
import { FILE_SUBJECTS, MAX_FILES_PER_POST, fileSize, type FileInfo, type FileSubject } from '@qore/shared/files';

const column: Record<FileSubject, string> = {
  case: 'case_id',
  defect: 'defect_id',
  result: 'result_id',
  comment: 'comment_id',
};
const needs: Record<FileSubject, Permission> = {
  case: 'cases:write',
  defect: 'defects:write',
  result: 'execute',
  comment: 'comment',
};
/** Needs the attachment aliased as f. */
const cols = `f.id, f.name, f.size, f.type, ${person('f.uploaded_by')} as by, f.created_at as at,
  case when f.case_id is not null then 'case' when f.defect_id is not null then 'defect' when f.result_id is not null then 'result' when f.comment_id is not null then 'comment' end as "on"`;
const isDraft = `num_nonnulls(f.case_id, f.defect_id, f.result_id, f.comment_id) = 0`;
/** SQL for the files of a row, as a list. For queries on results and comments. */
export const filesOf = (subject: FileSubject, id: string) =>
  `coalesce((select jsonb_agg(to_jsonb(x) order by x.at, x.id) from (select ${cols} from attachments f where f.${column[subject]} = ${id} and f.ready) x), '[]')`;

/** The body field for files that were uploaded first and belong to what is being posted. */
export const attachmentIds = z
  .array(z.uuid())
  .max(MAX_FILES_PER_POST, `Attach at most ${MAX_FILES_PER_POST} files at a time.`)
  .describe('IDs of files you uploaded and have not attached to anything yet');
export async function attachFiles(c: Ctx, projectId: string, subject: FileSubject, id: string, files: string[] = []) {
  const wanted = [...new Set(files)];
  if (!wanted.length) return;
  // Only the one who uploaded a file may post it, so an ID can't be used to reach a colleague's unposted file.
  const got = await c.sql(
    `update attachments f set ${column[subject]} = $1 where id = any($2::uuid[]) and project_id = $3 and ready and ${isDraft} and uploaded_by is not distinct from $4 and token_id is not distinct from $5 returning id`,
    [id, wanted, projectId, c.actor.userId, c.actor.token?.id ?? null],
  );
  if (got.length !== wanted.length)
    throw invalid('A file you attached is no longer there. Remove it and attach it again.');
}

async function findSubject(c: Ctx, p: { id: string; key: string }, type: FileSubject, ref: string) {
  const gone = notFound(`That ${type}`);
  const one = async (sql: string) => {
    const [r] = await c.sql(sql, [p.id, ref]);
    if (!r) throw gone;
    return r as { id: string; name: string };
  };
  if (type === 'case' || type === 'defect') {
    if (!/^\d{1,9}$/.test(ref)) throw gone;
    return one(
      type === 'case'
        ? `select id, '${p.key}-' || number as name from cases where project_id = $1 and number = $2`
        : `select id, 'BUG-' || number as name from defects where project_id = $1 and number = $2`,
    );
  }
  if (!z.uuid().safeParse(ref).success) throw gone;
  return one(
    type === 'result'
      ? `select x.id, 'a result in run ' || r.number as name from results x join runs r on r.id = x.run_id where r.project_id = $1 and x.id = $2`
      : `select id, 'a comment' as name from comments where project_id = $1 and id = $2`,
  );
}

// ---- content
const starts = (b: Uint8Array, at: number, s: string) => [...s].every((ch, i) => b[at + i] === ch.charCodeAt(0));
/** Decided from the content, because a browser acts on the type and a sender can claim any. Unknown means "just a file". */
export function fileType(b: Uint8Array): string {
  if (starts(b, 0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (starts(b, 0, '\xff\xd8\xff')) return 'image/jpeg';
  if (starts(b, 0, 'GIF8')) return 'image/gif';
  if (starts(b, 0, 'RIFF') && starts(b, 8, 'WEBP')) return 'image/webp';
  if (starts(b, 4, 'ftypavi')) return 'image/avif';
  if (starts(b, 4, 'ftyphei') || starts(b, 4, 'ftypmif')) return 'image/heic';
  if (starts(b, 4, 'ftypqt')) return 'video/quicktime';
  if (starts(b, 4, 'ftyp')) return 'video/mp4';
  if (starts(b, 0, '\x1a\x45\xdf\xa3')) return 'video/webm';
  if (starts(b, 0, '%PDF-')) return 'application/pdf';
  if (starts(b, 0, 'PK\x03\x04')) return 'application/zip';
  const head = b.subarray(0, 8192);
  if (head.length && !head.includes(0)) {
    try {
      // "stream" allows a character cut in half at the end of the sample.
      new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
      return 'text/plain';
    } catch {
      /* not text */
    }
  }
  return 'application/octet-stream';
}
/** Keeps the last part of a path, without characters that could hide what the file is or break a header. */
export const fileName = (s: string) => {
  const clean = (s.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  if (!clean || /^\.+$/.test(clean)) return 'file';
  if (clean.length <= 200) return clean;
  const end = /\.[^.]{1,12}$/.exec(clean)?.[0] ?? '';
  return [...clean].slice(0, 180 - end.length).join('') + end;
};
export function dispositionOf(name: string) {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, '_'),
    full = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${full}`;
}

const tooBig = (max: number) => new ApiError(413, 'too_large', `That file is over the limit of ${fileSize(max)}.`);
async function readUpload(request: Request, max: number) {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data') || !request.body)
    throw invalid('Send the file as "file" in a multipart form.');
  const form = await readBody(request, (b) => b.formData(), {
    // The form adds a little around the file.
    max: max + 64 * 1024,
    tooLarge: tooBig(max),
    unreadable: invalid('The upload was cut off. Try again.'),
  });
  const file = form.get('file');
  if (!(file instanceof Blob)) throw invalid('Send the file as "file" in a multipart form.');
  if (file.size > max) throw tooBig(max);
  if (!file.size) throw invalid('That file is empty.');
  // Browsers send a quote in a file name as %22, and Bun leaves it that way.
  const name = ((file as File).name ?? '').replaceAll('%22', '"');
  return { name: fileName(name), bytes: new Uint8Array(await file.arrayBuffer()) };
}
const store = (env: Env) => {
  if (!env.files) throw new ApiError(503, 'no_storage', 'This server has no file storage set up.');
  return env.files;
};
const fileParams = projectParams.extend({ id: z.uuid() });
const target = z.object({
  type: z.enum(FILE_SUBJECTS).optional().describe('What to attach it to. Leave out to attach it later'),
  ref: z.string().optional().describe('The number of the case or defect, or the ID of the result or comment'),
});

export const attachmentEndpoints: Endpoint[] = [
  endpoint({
    method: 'get',
    path: '/attachment-limits',
    tag: 'Attachments',
    summary: 'Get the largest file this server takes, in bytes',
    perm: 'view',
    handle: async (c) => ({ maxBytes: c.env.files?.maxBytes ?? 0 }),
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/attachments',
    tag: 'Attachments',
    summary: 'Upload a file, and attach it if you say to what',
    perm: 'comment',
    params: projectParams,
    query: target,
    rawBody: 'multipart/form-data',
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        { type, ref } = c.query,
        files = store(c.env);
      if (!type !== !ref) throw invalid('Send both "type" and "ref", or neither.');
      if (type && !can(c.actor.role, needs[type]))
        throw new ApiError(403, 'not_allowed', 'Your role does not allow that. Ask a workspace admin.');
      const subject = type && (await findSubject(c, p, type, ref!));
      if (type === 'comment') {
        const [m] = await c.sql(`select created_by, token_id from comments where id = $1`, [subject!.id]);
        if (!madeIt(c.actor, m.created_by, m.token_id))
          throw new ApiError(403, 'not_allowed', 'You can only add files to your own comments.');
      }
      return async (): Promise<FileInfo> => {
        const { name, bytes } = await readUpload(c.request, files.maxBytes),
          kind = fileType(bytes);
        // The row comes first. If storing fails or the server stops here, clean-up finds it and removes both.
        const id = await c.again(async (d) => {
          if (files.maxTotal) {
            // Holding the workspace's row keeps uploads at the same moment from each fitting in the same room.
            await d.sql(`select 1 from workspaces where id = $1 for update`, [c.workspaceId]);
            const [{ used }] = await d.sql(`select coalesce(sum(size), 0)::bigint as used from attachments`);
            if (Number(used) + bytes.length > files.maxTotal)
              throw new ApiError(
                413,
                'storage_full',
                `This workspace has used its ${fileSize(files.maxTotal)} for files. Delete some, or ask whoever runs this server for more.`,
              );
          }
          const [f] = await d.sql(
            `insert into attachments (workspace_id, project_id, ${type ? column[type] : 'case_id'}, name, size, type, uploaded_by, via, token_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
            [
              c.workspaceId,
              p.id,
              subject?.id ?? null,
              name,
              bytes.length,
              kind,
              c.actor.userId,
              c.actor.via,
              c.actor.token?.id,
            ],
          );
          return f.id as string;
        });
        const key = `${c.workspaceId}/${id}`;
        try {
          await files.put(key, bytes, kind);
        } catch (e) {
          console.error('Storing a file:', e);
          await c.again((d) => d.sql(`delete from attachments where id = $1`, [id]));
          throw new ApiError(502, 'storage_failed', 'The file could not be stored. Try again in a moment.');
        }
        const saved = await c.again(async (d) => {
          const [f] = await d.sql(`update attachments f set ready = true where id = $1 returning ${cols}`, [id]);
          if (f && subject)
            await d.record({
              event: 'file.added',
              summary: `attached ${name} to ${subject.name}`,
              type: type!,
              ref: type === 'case' ? subject.name : type === 'defect' ? ref : null,
              projectId: p.id,
              projectKey: p.key,
              data: { id, name },
            });
          return f as FileInfo | undefined;
        });
        if (saved) return saved;
        // What it belonged to was deleted meanwhile.
        await files.remove(key).catch(() => {});
        throw notFound(`That ${type ?? 'file'}`);
      };
    },
  }),
  endpoint({
    method: 'get',
    path: '/projects/{project}/attachments',
    tag: 'Attachments',
    summary: 'List the files on a case, defect, result or comment',
    perm: 'view',
    params: projectParams,
    query: z.object({ type: z.enum(FILE_SUBJECTS), ref: z.string() }),
    async handle(c) {
      const p = await findProject(c, c.params.project),
        s = await findSubject(c, p, c.query.type, c.query.ref);
      // Evidence is attached to the failed result, and the developer looks at the defect. Show it there too.
      const also =
        c.query.type === 'defect'
          ? `or f.result_id in (select x.id from results x join defects d on d.run_case_id = x.run_case_id where d.id = $1 and x.created_at <= d.created_at)`
          : '';
      return c.sql(
        `select ${cols} from attachments f where (f.${column[c.query.type]} = $1 ${also}) and f.ready order by f.created_at, f.id limit 500`,
        [s.id],
      );
    },
  }),
  endpoint({
    method: 'get',
    path: '/projects/{project}/attachments/{id}',
    tag: 'Attachments',
    summary: 'Download a file',
    perm: 'view',
    params: fileParams,
    async handle(c) {
      const p = await findProject(c, c.params.project),
        files = store(c.env);
      const [f] = await c.sql(
        `select id, name, size, type from attachments f where id = $1 and project_id = $2 and ready and (not ${isDraft} or (uploaded_by is not distinct from $3 and token_id is not distinct from $4))`,
        [c.params.id, p.id, c.actor.userId, c.actor.token?.id ?? null],
      );
      if (!f) throw notFound('That file');
      return async () => {
        const body = await files.get(`${c.workspaceId}/${f.id}`).catch((e) => {
          console.error('Reading a file:', e);
          throw new ApiError(502, 'storage_failed', 'The file could not be read. Try again in a moment.');
        });
        if (!body) throw notFound('The content of that file');
        // Always a download and never a page: a file someone uploaded must not run as part of QORE.
        return new Response(body as Uint8Array<ArrayBuffer> | ReadableStream, {
          headers: {
            'content-type': f.type === 'text/plain' ? 'text/plain; charset=utf-8' : f.type,
            'content-length': String(f.size),
            'content-disposition': dispositionOf(f.name),
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
            'cross-origin-resource-policy': 'same-origin',
            'cache-control': 'private, max-age=3600',
          },
        });
      };
    },
  }),
  endpoint({
    method: 'delete',
    path: '/projects/{project}/attachments/{id}',
    tag: 'Attachments',
    summary: 'Delete a file',
    perm: 'comment',
    params: fileParams,
    async handle(c) {
      const p = await writableProject(c, c.params.project);
      const [f] = await c.sql(
        `select f.name, f.uploaded_by, f.token_id, ${isDraft} as draft from attachments f where id = $1 and project_id = $2`,
        [c.params.id, p.id],
      );
      const own = f && madeIt(c.actor, f.uploaded_by, f.token_id);
      if (!f || (f.draft && !own)) throw notFound('That file');
      if (!own && !can(c.actor.role, 'delete'))
        throw new ApiError(403, 'not_allowed', 'You can only delete files you added.');
      await c.sql(`delete from attachments where id = $1`, [c.params.id]);
      if (!f.draft)
        await c.record({
          event: 'file.removed',
          summary: `deleted the file ${f.name}`,
          type: 'file',
          projectId: p.id,
          projectKey: p.key,
          data: { id: c.params.id, name: f.name },
        });
    },
  }),
];

/** Forgets files nobody posted within a day, and uploads that never finished. */
export const dropDrafts = (env: Env) =>
  env.db.tx((sql) =>
    sql(`delete from attachments f where (${isDraft} or not ready) and created_at < now() - interval '1 day'`),
  );
/** Removes the content of files whose rows are gone. */
export async function emptyTrash(env: Env) {
  if (!env.files) return;
  // Held for ten minutes: if storage is down, or this server stops, the file is tried again later.
  const keys = await env.db.tx((sql) =>
    sql(
      `update file_trash set next_try_at = now() + interval '10 minutes' where key in (select key from file_trash where next_try_at <= now() order by next_try_at limit 100 for update skip locked) returning key`,
    ),
  );
  const gone: string[] = [];
  for (const { key } of keys)
    await env.files.remove(key).then(
      () => gone.push(key),
      (e) => console.error('Removing a stored file:', e),
    );
  if (gone.length) await env.db.tx((sql) => sql(`delete from file_trash where key = any($1)`, [gone]));
}
