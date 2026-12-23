import { Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearch } from 'wouter';
import { refresh, send, useGet } from '../api.ts';
import { useProject, useWorkspace } from '../context.tsx';
import { splitMentions } from '@qore/shared/files';
import type { Comment } from '@qore/shared/types';
import { AddFiles, FileList, useUploads } from './files.tsx';
import { MentionBox } from './mention-box.tsx';
import { Ago, Avatar, Button, IconButton } from './basics.tsx';
import { Confirm } from './dialog.tsx';
import { cx } from './text.ts';
import { useToast } from './toast.tsx';

export function Discussion({ type, number }: { type: 'case' | 'run' | 'defect'; number: number }) {
  const { api, can } = useProject(),
    { attempt } = useToast(),
    path = `${api}/comments/${type}/${number}`,
    q = useGet<Comment[]>(path),
    data = q.data ?? [],
    uploads = useUploads({ scope: path }),
    [body, setBody] = useState(''),
    [picked, setPicked] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [remove, setRemove] = useState<Comment | null>(null);
  // A notification links to one comment. It is kept here, because the run page rewrites its own address.
  const wanted = new URLSearchParams(useSearch()).get('comment'),
    [target, setTarget] = useState(wanted),
    list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (wanted) setTarget(wanted);
  }, [wanted]);
  const there = data.some((c) => c.id === target);
  useEffect(() => {
    if (there) list.current?.querySelector('.target')?.scrollIntoView({ block: 'center' });
  }, [target, there]);
  const post = async () => {
    if ((!body.trim() && !uploads.items.length) || busy) return;
    setBusy(true);
    const r = await attempt(
      uploads
        .ready()
        .then((attachmentIds) => send<Comment>('POST', path, { body: body.trim(), mentions: picked, attachmentIds })),
    );
    setBusy(false);
    if (r) {
      setBody('');
      setPicked([]);
      uploads.clear();
      refresh(path);
    }
  };
  return (
    <section className="col" style={{ gap: 16 }} aria-label="Discussion">
      <h2>Discussion</h2>
      {q.error && (
        <p className="form-error row between" role="alert">
          <span>{(q.error as Error).message}</span>
          <Button onClick={() => q.refetch()}>Try again</Button>
        </p>
      )}
      <div ref={list} className="col" style={{ gap: 16 }} hidden={!data.length}>
        {data.map((c) => (
          <Entry
            key={c.id}
            item={c}
            target={c.id === target}
            onSaved={() => refresh(path)}
            onDelete={() => setRemove(c)}
          />
        ))}
      </div>
      {can('comment') ? (
        <AddFiles
          uploads={uploads}
          extra={
            <Button onClick={post} busy={busy}>
              Comment
            </Button>
          }
        >
          <MentionBox
            label="Write a comment"
            value={body}
            onChange={setBody}
            onPick={(id) => setPicked((l) => [...l, id])}
            onSend={post}
            onPaste={uploads.onPaste}
          />
        </AddFiles>
      ) : (
        q.data && !data.length && <p className="mut">No comments.</p>
      )}
      {remove && (
        <Confirm
          title="Delete this comment?"
          body={remove.files.length ? 'Its files are deleted too.' : 'It cannot be brought back.'}
          action="Delete comment"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `${api}/comments/${remove.id}`);
            refresh(path);
          }}
        />
      )}
    </section>
  );
}
function Entry({
  item,
  target,
  onSaved,
  onDelete,
}: {
  item: Comment;
  target: boolean;
  onSaved(): void;
  onDelete(): void;
}) {
  const { api, can } = useProject(),
    { user } = useWorkspace(),
    { attempt } = useToast(),
    [draft, setDraft] = useState<string | null>(null),
    [picked, setPicked] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    mine = item.by?.id === user.id;
  const save = async () => {
    if (busy || draft === null) return;
    setBusy(true);
    // People already mentioned keep their meaning when two share a name.
    const mentions = [...item.mentions.map((m) => m.id), ...picked];
    const r = await attempt(send('PATCH', `${api}/comments/${item.id}`, { body: draft.trim(), mentions }));
    setBusy(false);
    if (r) {
      setDraft(null);
      onSaved();
    }
  };
  return (
    <article className={cx('comment', target && 'target')}>
      <Avatar person={item.by ?? { id: 'api', name: 'API' }} size={30} />
      <div>
        <strong>{item.by?.name ?? 'API'}</strong>{' '}
        <span className="mut small">
          <Ago at={item.at} />
          {item.editedAt && ', edited'}
        </span>
        {draft === null ? (
          item.body && (
            <p className="pre">
              {splitMentions(
                item.body,
                item.mentions.map((m) => m.name),
              ).map((s, i) =>
                s.mention ? (
                  <span
                    key={i}
                    className={cx(
                      'mention',
                      item.mentions.some(
                        (m) => m.id === user.id && m.name.toLowerCase() === s.text.slice(1).toLowerCase(),
                      ) && 'me',
                    )}
                  >
                    {s.text}
                  </span>
                ) : (
                  s.text
                ),
              )}
            </p>
          )
        ) : (
          <div className="col" style={{ marginTop: 6 }}>
            <MentionBox
              autoFocus
              label="Edit your comment"
              value={draft}
              onChange={setDraft}
              onPick={(id) => setPicked((l) => [...l, id])}
              onSend={save}
              onCancel={() => setDraft(null)}
            />
            <div className="row">
              <Button kind="primary" busy={busy} onClick={save} disabled={!draft.trim() && !item.files.length}>
                Save comment
              </Button>
              <Button onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </div>
        )}
        {item.files.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <FileList files={item.files} onDeleted={onSaved} />
          </div>
        )}
      </div>
      {draft === null && can('comment') && (
        <div className="row" style={{ gap: 0, flex: 'none', alignSelf: 'flex-start', flexWrap: 'nowrap' }}>
          {mine && (
            <IconButton
              icon={Pencil}
              label="Edit comment"
              onClick={() => {
                setDraft(item.body);
                setPicked([]);
              }}
            />
          )}
          {(mine || can('delete')) && <IconButton icon={Trash2} label="Delete comment" onClick={onDelete} />}
        </div>
      )}
    </article>
  );
}
