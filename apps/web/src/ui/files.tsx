import { useQuery } from '@tanstack/react-query';
import { Download, File as FileIcon, FileText, Film, Image as ImageIcon, Paperclip, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react';
import { RequestError, rawRequest, send, useGet } from '../api.ts';
import { useProject, useWorkspace } from '../context.tsx';
import { MAX_FILES_PER_POST, fileSize, type FileInfo, type FileSubject } from '@qore/shared/files';
import '../features/files/files.css';
import { Ago, Button, IconButton } from './basics.tsx';
import { Confirm, Dialog } from './dialog.tsx';
import { Loading } from './page.tsx';
import { cx, plural } from './text.ts';
import { useToast } from './toast.tsx';

interface Upload {
  key: number;
  name: string;
  size: number;
  id?: string;
  error?: string;
}
export interface Uploads {
  items: Upload[];
  add(files: Iterable<File> | null | undefined): void;
  remove(key: number): void;
  /** Waits for uploads that are still going, then gives the IDs to post. Throws when one failed. */
  ready(): Promise<string[]>;
  /** Call once they are posted. */
  clear(): void;
  onPaste(e: ClipboardEvent): void;
}
let nextKey = 0;
/**
 * Files are sent as soon as they are picked, and posted later by ID. With `to` they are attached straight away instead.
 * Changing `scope` throws away what was picked, for a form that moves on to another subject.
 */
export function useUploads({
  to,
  scope,
  onDone,
}: { to?: { type: FileSubject; ref: string | number }; scope?: unknown; onDone?(): void } = {}): Uploads {
  const { api } = useProject(),
    max = useGet<{ maxBytes: number }>('/attachment-limits', { staleTime: Infinity }).data?.maxBytes,
    [items, setItems] = useState<Upload[]>([]),
    work = useRef(new Map<number, Promise<string>>()),
    waiting = useRef(false),
    done = useRef(onDone);
  done.current = onDone;
  const forget = (key: number) => {
    work.current.delete(key);
    setItems((l) => l.filter((x) => x.key !== key));
  };
  const discard = (key: number) => {
    work.current.get(key)?.then(
      (id) => send('DELETE', `${api}/attachments/${id}`).catch(() => {}),
      () => {},
    );
    forget(key);
  };
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else for (const key of [...work.current.keys()]) discard(key);
  }, [scope]);
  const upload = async (f: File) => {
    if (max && f.size > max) throw new RequestError(413, 'too_large', `Over the limit of ${fileSize(max)}.`);
    const form = new FormData();
    form.append('file', f, f.name);
    const q = to ? `?type=${to.type}&ref=${to.ref}` : '';
    return (await send<FileInfo>('POST', `${api}/attachments${q}`, form)).id;
  };
  const add: Uploads['add'] = (files) => {
    for (const f of files ?? []) {
      const key = nextKey++,
        full = !to && work.current.size >= MAX_FILES_PER_POST;
      const p = full ? Promise.reject(new Error(`Attach at most ${MAX_FILES_PER_POST} files at a time.`)) : upload(f);
      work.current.set(key, p);
      setItems((l) => [...l, { key, name: f.name, size: f.size }]);
      p.then(
        (id) => {
          if (to) {
            forget(key);
            done.current?.();
          } else setItems((l) => l.map((x) => (x.key === key ? { ...x, id } : x)));
        },
        (e) => setItems((l) => l.map((x) => (x.key === key ? { ...x, error: (e as Error).message } : x))),
      );
    }
  };
  return {
    items,
    add,
    remove: discard,
    async ready() {
      if (waiting.current) throw new Error('Files are still uploading.');
      waiting.current = true;
      try {
        return await Promise.all(work.current.values());
      } catch {
        throw new Error('A file did not upload. Remove it, then try again.');
      } finally {
        waiting.current = false;
      }
    },
    clear() {
      work.current.clear();
      setItems([]);
    },
    onPaste(e) {
      if (!e.clipboardData.files.length) return;
      e.preventDefault();
      add(e.clipboardData.files);
    },
  };
}

/** The "Attach files" button, with what was picked so far. Files can be dropped on it, or on its children. */
export function AddFiles({
  uploads,
  children,
  extra,
}: {
  uploads: Uploads;
  children?: ReactNode;
  /** Placed before the button, for a form's own. */
  extra?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null),
    [over, setOver] = useState(false);
  const holds = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  return (
    <div
      className={cx('add-files', over && 'over')}
      onDragOver={(e) => {
        if (!holds(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!holds(e)) return;
        e.preventDefault();
        setOver(false);
        uploads.add(e.dataTransfer.files);
      }}
    >
      {children}
      {uploads.items.length > 0 && (
        <ul className="files" aria-label="Files to attach">
          {uploads.items.map((u) => (
            <li key={u.key} className={cx('file', u.error && 'bad')}>
              <span className="thumb">
                <Paperclip size={18} aria-hidden />
              </span>
              <span className="about">
                <span className="name">{u.name}</span>
                <span className={cx('small', u.error ? 'error' : 'mut')} role={u.error ? 'alert' : 'status'}>
                  {u.error ?? (u.id ? fileSize(u.size) : 'Uploading')}
                </span>
              </span>
              <IconButton icon={X} label={`Remove ${u.name}`} onClick={() => uploads.remove(u.key)} />
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        {extra}
        <Button icon={Paperclip} onClick={() => input.current!.click()}>
          Attach files
        </Button>
        <span className="mut small hide-s">or drop them here</span>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label="Attach files"
          onChange={(e) => {
            uploads.add([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}

const THUMB_MAX = 5e6,
  TEXT_MAX = 1e6;
const isImage = (f: FileInfo) => f.type.startsWith('image/'),
  isVideo = (f: FileInfo) => f.type.startsWith('video/'),
  isText = (f: FileInfo) => f.type === 'text/plain' && f.size <= TEXT_MAX,
  canShow = (f: FileInfo) => isImage(f) || isVideo(f) || isText(f);
/** Content is fetched, not linked to: a plain link can't say which workspace it is for. */
async function content(api: string, f: FileInfo) {
  const r = await rawRequest(`${api}/attachments/${f.id}`);
  if (!r.ok) {
    const said = await r.json().catch(() => null);
    throw new RequestError(r.status, 'error', said?.error?.message ?? 'The file did not load. Try again.');
  }
  return r.blob();
}
function useContent(f: FileInfo, on: boolean) {
  const { api } = useProject(),
    q = useQuery({
      queryKey: ['file', f.id],
      queryFn: () => content(api, f),
      enabled: on,
      staleTime: Infinity,
      gcTime: 60_000,
    }),
    [url, setUrl] = useState('');
  useEffect(() => {
    if (!q.data) return;
    const u = URL.createObjectURL(q.data);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [q.data]);
  return { url, blob: q.data, error: q.error };
}
function Thumb({ file }: { file: FileInfo }) {
  const [broken, setBroken] = useState(false),
    show = isImage(file) && file.size <= THUMB_MAX && !broken,
    { url } = useContent(file, show),
    Icon = isImage(file) ? ImageIcon : isVideo(file) ? Film : file.type === 'text/plain' ? FileText : FileIcon;
  return (
    <span className="thumb">
      {show && url ? <img src={url} alt="" onError={() => setBroken(true)} /> : <Icon size={20} aria-hidden />}
    </span>
  );
}
function Viewer({ file, onClose, onDownload }: { file: FileInfo; onClose(): void; onDownload(): void }) {
  const { url, blob, error } = useContent(file, true),
    [text, setText] = useState<string>(),
    [broken, setBroken] = useState(false);
  useEffect(() => {
    if (blob && isText(file)) blob.text().then(setText);
  }, [blob]);
  return (
    <Dialog wide title={file.name} onClose={onClose}>
      <div className="col viewer" style={{ gap: 14 }}>
        {error || broken ? (
          <p className="form-error" role="alert">
            {error?.message ?? 'This browser cannot show the file. Download it instead.'}
          </p>
        ) : isImage(file) || isVideo(file) ? (
          <div className="stage">
            {!url ? (
              <Loading />
            ) : isImage(file) ? (
              <img src={url} alt={file.name} onError={() => setBroken(true)} />
            ) : (
              <video src={url} controls playsInline onError={() => setBroken(true)} />
            )}
          </div>
        ) : !url ? (
          <Loading />
        ) : (
          text !== undefined && <pre tabIndex={0}>{text}</pre>
        )}
        <div className="row between">
          <span className="mut small">
            {fileSize(file.size)}, added by {file.by?.name ?? 'API'} <Ago at={file.at} />
          </span>
          <Button icon={Download} onClick={onDownload}>
            Download
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
/** Files on something. With `onDeleted`, people may delete their own, and those with the permission any. */
export function FileList({
  files,
  label = 'Attached files',
  onDeleted,
}: {
  files: FileInfo[];
  label?: string;
  onDeleted?(): void;
}) {
  const { api, can } = useProject(),
    { user } = useWorkspace(),
    { attempt } = useToast(),
    [shown, setShown] = useState<FileInfo | null>(null),
    [remove, setRemove] = useState<FileInfo | null>(null);
  if (!files.length) return null;
  const download = async (f: FileInfo) => {
    const b = await attempt(content(api, f));
    if (!b) return;
    const a = document.createElement('a'),
      url = URL.createObjectURL(b);
    a.href = url;
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  return (
    <>
      <ul className="files" aria-label={label}>
        {files.map((f) => (
          <li key={f.id} className="file">
            <button
              type="button"
              className="open"
              aria-label={`${canShow(f) ? 'Open' : 'Download'} ${f.name}`}
              title={f.name}
              onClick={() => (canShow(f) ? setShown(f) : download(f))}
            >
              <Thumb file={f} />
              <span className="about">
                <span className="name">{f.name}</span>
                <span className="mut small">{fileSize(f.size)}</span>
              </span>
            </button>
            {onDeleted && can('comment') && f.on !== 'result' && (f.by?.id === user.id || can('delete')) && (
              <IconButton icon={Trash2} label={`Delete ${f.name}`} onClick={() => setRemove(f)} />
            )}
          </li>
        ))}
      </ul>
      {shown && <Viewer file={shown} onClose={() => setShown(null)} onDownload={() => download(shown)} />}
      {remove && (
        <Confirm
          title={`Delete ${remove.name}?`}
          body="The file cannot be brought back."
          action="Delete file"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `${api}/attachments/${remove.id}`);
            onDeleted!();
          }}
        />
      )}
    </>
  );
}
/** The "Files" section of a case or a defect. */
export function Attachments({ type, number, edit }: { type: 'case' | 'defect'; number: number; edit: boolean }) {
  const { api } = useProject(),
    path = `${api}/attachments?type=${type}&ref=${number}`,
    q = useGet<FileInfo[]>(path),
    uploads = useUploads({ to: { type, ref: number }, onDone: () => q.refetch() }),
    all = q.data ?? [],
    own = all.filter((f) => f.on !== 'result'),
    evidence = all.filter((f) => f.on === 'result');
  if (!edit && !all.length && !q.error) return null;
  const list = (
    <>
      <FileList files={own} onDeleted={() => q.refetch()} />
      {evidence.length > 0 && (
        <div className="col">
          <h3>From the test result</h3>
          <FileList files={evidence} label="Files from the test result" />
        </div>
      )}
    </>
  );
  return (
    <section className="col" aria-label="Files">
      <h2>{all.length ? plural(all.length, 'file') : 'Files'}</h2>
      {q.error && (
        <p className="form-error row between" role="alert">
          <span>{(q.error as Error).message}</span>
          <Button onClick={() => q.refetch()}>Try again</Button>
        </p>
      )}
      {edit ? <AddFiles uploads={uploads}>{list}</AddFiles> : list}
    </section>
  );
}
