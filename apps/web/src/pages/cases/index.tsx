import { FolderPlus, Plus, Search, ChevronDown, ChevronRight, X, Trash2, Pencil } from 'lucide-react';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { refresh, send, useGet, type RequestError } from '../../api.ts';
import { useProject, useWorkflows } from '../../context.tsx';
import { Slot } from '../../registry.tsx';
import { PRIORITIES, type CaseSummary, type Suite } from '@qore/shared/types';
import type { CaseQuery } from '@qore/shared/library';
import { DragHandle, focusGrip, type DropTarget } from '../../features/library/drag.tsx';
import { CaseFilters, isFiltering } from '../../features/library/filters.tsx';
import {
  Button,
  cap,
  Chip,
  Confirm,
  cx,
  Empty,
  IconButton,
  Loading,
  Page,
  plural,
  Problem,
  Select,
  useToast,
} from '../../ui/index.tsx';
import { flatten, suiteOptions } from '../../ui/suites.ts';
import { Detail } from './detail.tsx';
import { SuiteForm } from './suite-form.tsx';

export function CasesPage() {
  const { api, base, key, can } = useProject(),
    { attempt, notify } = useToast(),
    [, go] = useLocation(),
    search = useSearch(),
    w = useWorkflows();
  const suite = new URLSearchParams(search).get('suite'),
    [closed, setClosed] = useState<Set<string>>(new Set()),
    [text, setText] = useState(''),
    q = useDeferredValue(text.trim());
  const [f, setF] = useState<CaseQuery>({}),
    [picked, setPicked] = useState<Set<number>>(new Set()),
    [sel, setSel] = useState<number | null>(null),
    [limit, setLimit] = useState(100);
  const [form, setForm] = useState<{ suite?: Suite; parentId?: string | null } | null>(null),
    [remove, setRemove] = useState<Suite | null>(null),
    [removeCases, setRemoveCases] = useState(false),
    [showTree, setShowTree] = useState(false),
    quick = useRef<HTMLInputElement>(null);
  const suites = useGet<Suite[]>(`${api}/suites`).data ?? [],
    tree = useMemo(() => flatten(suites), [suites]);
  const params = new URLSearchParams({
    limit: String(limit),
    ...(suite && { suite }),
    ...(q && { q }),
    ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)),
  });
  const list = useGet<{ total: number; items: CaseSummary[] }>(`${api}/cases?${params}`, {
      placeholderData: (p: any) => p,
    }),
    items = list.data?.items ?? [];
  const all = useGet<{ total: number }>(`${api}/cases?limit=1`).data?.total ?? 0,
    current = tree.find((s) => s.id === suite),
    filtering = !!q || isFiltering(f),
    edit = can('cases:write');
  const active = items.find((k) => k.number === sel) ?? items[0],
    pick = (id: string | null) => {
      go(id ? `${base}/cases?suite=${id}` : `${base}/cases`);
      setPicked(new Set());
      setSel(null);
      setShowTree(false);
    };
  const hidden = new Set<string>();
  for (const s of tree) if (s.parentId && (closed.has(s.parentId) || hidden.has(s.parentId))) hidden.add(s.id);
  const bulk = async (set: Record<string, unknown>) => {
    const r = await attempt(send('POST', `${api}/cases/bulk`, { numbers: [...picked], set }));
    if (r) {
      notify(`Changed ${plural(r.changed, 'case')}`);
      setPicked(new Set());
    }
    refresh(api);
  };
  const inOrder = (numbers: number[]) =>
    numbers.sort((a, b) => items.findIndex((k) => k.number === a) - items.findIndex((k) => k.number === b));
  /** Moves the picked cases together when the one being dragged is among them. */
  const together = (n: number) =>
    picked.has(n) ? items.filter((k) => picked.has(k.number)).map((k) => k.number) : [n];
  const arrange = async (numbers: number[], to: { before?: number; after?: number; suiteId?: string | null }) => {
    await attempt(send('POST', `${api}/cases/arrange`, { numbers, ...to }));
    await refresh(api);
  };
  const dropCase = (n: number) => (t: DropTarget) => {
    if (t.kind === 'case') arrange(together(n), { [t.where]: Number(t.id) });
    else arrange(together(n), { suiteId: t.id === 'none' ? null : t.id });
  };
  const stepCase = async (i: number, by: -1 | 1) => {
    const next = items[i + by];
    if (!next) return;
    await arrange([items[i].number], { [by < 0 ? 'before' : 'after']: next.number });
    focusGrip(`case${items[i].number}`);
  };
  const inside = (id: string, parent: string): boolean => {
    const s = tree.find((x) => x.id === id);
    return !!s && (s.id === parent || (!!s.parentId && inside(s.parentId, parent)));
  };
  const arrangeSuite = async (id: string, to: { before?: string; after?: string; parentId?: string }) => {
    await attempt(send('POST', `${api}/suites/${id}/arrange`, to));
    await refresh(api);
  };
  const stepSuite = async (s: Suite, by: -1 | 1) => {
    const siblings = tree.filter((x) => x.parentId === s.parentId),
      next = siblings[siblings.findIndex((x) => x.id === s.id) + by];
    if (!next) return;
    await arrangeSuite(s.id, { [by < 0 ? 'before' : 'after']: next.id });
    focusGrip(`suite${s.id}`);
  };
  if (list.error) return <Problem error={list.error} retry={list.refetch} />;
  return (
    <Page
      flush
      title="Test cases"
      sub={`${plural(all, 'case')} in ${plural(suites.length, 'suite')}`}
      actions={
        <>
          <Slot name="CasesActions" props={{ suiteId: current?.id ?? null }} />
          {can('cases:write') && (
            <Link className="btn primary" href={`${base}/cases/new${current ? `?suite=${current.id}` : ''}`}>
              <Plus size={17} aria-hidden />
              New case
            </Link>
          )}
        </>
      }
    >
      <div className={cx('repo', !active && 'no-panel')}>
        <section className="tree" aria-label="Suites">
          <div className="row between">
            <h2 style={{ fontSize: 14, paddingLeft: 8 }}>
              <button
                type="button"
                className="btn quiet only-s"
                onClick={() => setShowTree(!showTree)}
                aria-expanded={showTree}
              >
                {current?.name ?? 'All suites'}
                <ChevronDown size={16} aria-hidden />
              </button>
              <span className="hide-s">Suites</span>
            </h2>
            {can('cases:write') && (
              <IconButton
                icon={FolderPlus}
                label="Add suite"
                onClick={() => setForm({ parentId: current?.id ?? null })}
              />
            )}
          </div>
          <div className={cx('col suites', !showTree && 'hide-s')} style={{ gap: 2 }}>
            <button
              type="button"
              className={cx('suite', !suite && 'on')}
              style={{ paddingLeft: 30 }}
              onClick={() => pick(null)}
            >
              All cases<span className="n">{all}</span>
            </button>
            {tree
              .filter((s) => !hidden.has(s.id))
              .map((s) => {
                const kids = tree.some((x) => x.parentId === s.id),
                  shut = closed.has(s.id);
                return (
                  <div
                    key={s.id}
                    className="row suite-row"
                    data-drop={`suite:${s.id}`}
                    style={{ gap: 0, flexWrap: 'nowrap', paddingLeft: s.depth * 16 }}
                  >
                    {kids ? (
                      <button
                        type="button"
                        className="fold"
                        aria-label={shut ? `Show suites in ${s.name}` : `Hide suites in ${s.name}`}
                        onClick={() => {
                          const n = new Set(closed);
                          shut ? n.delete(s.id) : n.add(s.id);
                          setClosed(n);
                        }}
                      >
                        {shut ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                      </button>
                    ) : (
                      <span className="fold" />
                    )}
                    <button
                      type="button"
                      className={cx('suite', suite === s.id && 'on')}
                      style={{ paddingLeft: 6 }}
                      onClick={() => pick(s.id)}
                    >
                      <span style={{ overflowWrap: 'anywhere' }}>{s.name}</span>
                      <span className="n">{s.total}</span>
                    </button>
                    {edit && (
                      <DragHandle
                        id={`suite${s.id}`}
                        label={s.name}
                        accept={(kind, id) =>
                          kind === 'suite' && id !== 'none' && !inside(id, s.id) ? ['before', 'inside', 'after'] : []
                        }
                        onDrop={(t) =>
                          arrangeSuite(s.id, t.where === 'inside' ? { parentId: t.id } : { [t.where]: t.id })
                        }
                        onStep={(by) => stepSuite(s, by)}
                      />
                    )}
                  </div>
                );
              })}
            {!!suites.length && (
              <button
                type="button"
                data-drop="suite:none"
                className={cx('suite', suite === 'none' && 'on')}
                style={{ paddingLeft: 30 }}
                onClick={() => pick('none')}
              >
                No suite
              </button>
            )}
          </div>
        </section>
        <section aria-label="Cases">
          <div className="filters">
            <label className="search">
              <Search size={17} aria-hidden />
              <input
                type="search"
                aria-label="Search cases"
                placeholder={`Search by title, tag or ID, like ${key}-12`}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <CaseFilters
              value={{ ...f, q }}
              suite={suite}
              onChange={(c) => setF({ ...f, ...c })}
              onApply={({ suite: at, q: words, ...rest }) => {
                pick(at && (at === 'none' || tree.some((s) => s.id === at)) ? at : null);
                setText(words ?? '');
                setF(rest);
              }}
            />
            {current && can('cases:write') && (
              <>
                <IconButton
                  icon={Pencil}
                  label={`Edit suite ${current.name}`}
                  onClick={() => setForm({ suite: current })}
                />
                {can('delete') && (
                  <IconButton icon={Trash2} label={`Delete suite ${current.name}`} onClick={() => setRemove(current)} />
                )}
              </>
            )}
          </div>
          {list.isLoading ? (
            <Loading />
          ) : !items.length ? (
            <Empty
              title={filtering ? 'No cases match' : 'No cases here yet'}
              action={
                filtering ? (
                  <Button
                    onClick={() => {
                      setText('');
                      setF({});
                    }}
                  >
                    Clear filters
                  </Button>
                ) : undefined
              }
            >
              {filtering
                ? 'Try fewer filters or a shorter search.'
                : can('cases:write')
                  ? 'Type a title below to add the first one, or import the cases you already have.'
                  : 'A lead can add cases to this suite.'}
            </Empty>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {edit && (
                      <th className="grip-cell">
                        <span className="sr">Move</span>
                      </th>
                    )}
                    {edit && (
                      <th className="tick">
                        <label>
                          <input
                            type="checkbox"
                            aria-label="Select all shown"
                            checked={items.every((k) => picked.has(k.number))}
                            onChange={(e) =>
                              setPicked(e.target.checked ? new Set(items.map((k) => k.number)) : new Set())
                            }
                          />
                        </label>
                      </th>
                    )}
                    <th className="hide-s">ID</th>
                    <th>Title</th>
                    <th className="hide-s">Priority</th>
                    <th className="hide-s">Method</th>
                    <th>Last result</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((k, i) => (
                    <tr
                      key={k.id}
                      data-drop={`case:${k.number}`}
                      className={cx('pick', active?.number === k.number && 'on')}
                      onClick={(e) => {
                        if (!(e.target as HTMLElement).closest('a, label, .grip')) {
                          if (matchMedia('(max-width: 1360px)').matches) go(`${base}/cases/${k.number}`);
                          else setSel(k.number);
                        }
                      }}
                    >
                      {edit && (
                        <td className="grip-cell">
                          <DragHandle
                            id={`case${k.number}`}
                            label={k.title}
                            count={together(k.number).length}
                            accept={(kind, id) =>
                              kind === 'suite'
                                ? ['inside']
                                : together(k.number).includes(Number(id))
                                  ? []
                                  : ['before', 'after']
                            }
                            onDrop={dropCase(k.number)}
                            onStep={(by) => stepCase(i, by)}
                          />
                        </td>
                      )}
                      {edit && (
                        <td className="tick">
                          <label>
                            <input
                              type="checkbox"
                              aria-label={`Select ${k.title}`}
                              checked={picked.has(k.number)}
                              onChange={() => {
                                const n = new Set(picked);
                                n.has(k.number) ? n.delete(k.number) : n.add(k.number);
                                setPicked(n);
                              }}
                            />
                          </label>
                        </td>
                      )}
                      <td className="mut nowrap hide-s">
                        {key}-{k.number}
                      </td>
                      <th scope="row">
                        <Link className="plain" href={`${base}/cases/${k.number}`}>
                          {k.title}
                        </Link>
                        {k.tags.length > 0 && (
                          <span className="mut small"> {k.tags.map((t) => `#${t}`).join(' ')}</span>
                        )}
                      </th>
                      <td className="hide-s">{cap(k.priority)}</td>
                      <td className="hide-s">{cap(k.method)}</td>
                      <td>
                        <Chip status={k.lastResult} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.data && list.data.total > items.length && (
            <Button className="more" onClick={() => setLimit(Math.min(500, limit + 100))} disabled={limit >= 500}>
              {limit >= 500
                ? 'Search or pick a suite to see the rest'
                : `Show more (${items.length} of ${list.data.total})`}
            </Button>
          )}
          {can('cases:write') && suite !== 'none' && (
            <form
              className="quick"
              onSubmit={async (e) => {
                e.preventDefault();
                const title = quick.current!.value.trim();
                if (!title) return;
                quick.current!.value = '';
                const work = send('POST', `${api}/cases`, { title, suiteId: current?.id ?? null });
                try {
                  setSel((await work).number);
                } catch (err) {
                  // Some custom field must be filled in, so carry on in the full form.
                  if (Object.keys((err as RequestError).fields ?? {}).some((k) => k.startsWith('custom.')))
                    return go(
                      `${base}/cases/new?${new URLSearchParams({ title, ...(current && { suite: current.id }) })}`,
                    );
                  await attempt(work);
                  quick.current!.value = title;
                }
                refresh(api);
              }}
            >
              <Plus size={17} aria-hidden />
              <input
                ref={quick}
                aria-label="Add a case"
                enterKeyHint="done"
                placeholder={`Add a case${current ? ` to ${current.name}` : ''}, then press Enter`}
              />
            </form>
          )}
          {picked.size > 0 && (
            <div className="bulk" role="group" aria-label="Change selected cases">
              <strong>{picked.size} selected</strong>
              <Select
                aria-label="Set priority"
                value=""
                onChange={(e) => bulk({ priority: e.target.value })}
                options={[{ value: '', label: 'Priority' }, ...PRIORITIES.map((p) => ({ value: p, label: cap(p) }))]}
              />
              <Select
                aria-label="Set status"
                value=""
                onChange={(e) => bulk({ status: e.target.value })}
                options={[
                  { value: '', label: 'Status' },
                  ...(w?.case.statuses ?? []).map((s) => ({ value: s.key, label: s.label })),
                ]}
              />
              <Select
                aria-label="Move to suite"
                value="-"
                onChange={async (e) => {
                  await arrange(inOrder([...picked]), { suiteId: e.target.value || null });
                  notify(`Moved ${plural(picked.size, 'case')}`);
                  setPicked(new Set());
                }}
                options={[{ value: '-', label: 'Move to' }, ...suiteOptions(suites)]}
              />
              <Select
                aria-label="Copy to suite"
                value="-"
                onChange={async (e) => {
                  const to = e.target.value;
                  const r = await attempt(
                    send<{ numbers: number[] }>('POST', `${api}/cases/copy`, {
                      numbers: [...picked],
                      ...(to !== 'here' && { suiteId: to || null }),
                    }),
                  );
                  if (r) {
                    notify(`Copied ${plural(r.numbers.length, 'case')}`);
                    setPicked(new Set());
                  }
                  refresh(api);
                }}
                options={[
                  { value: '-', label: 'Copy to' },
                  { value: 'here', label: 'The same suite' },
                  ...suiteOptions(suites),
                ]}
              />
              {can('delete') && (
                <Button kind="danger" onClick={() => setRemoveCases(true)}>
                  Delete
                </Button>
              )}
              <IconButton icon={X} label="Clear selection" onClick={() => setPicked(new Set())} />
            </div>
          )}
        </section>
        {active && <Detail number={active.number} />}
      </div>
      {form && <SuiteForm {...form} suites={suites} onClose={() => setForm(null)} />}
      {remove && (
        <Confirm
          title={`Delete ${remove.name}?`}
          body="Suites inside it are deleted too. The test cases are kept and moved to No suite."
          action="Delete suite"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `${api}/suites/${remove.id}`);
            pick(null);
            refresh(api);
          }}
        />
      )}
      {removeCases && (
        <Confirm
          title={`Delete ${plural(picked.size, 'case')}?`}
          body="Results from past runs are kept."
          action={`Delete ${plural(picked.size, 'case')}`}
          onClose={() => setRemoveCases(false)}
          onConfirm={async () => {
            for (const n of picked) await send('DELETE', `${api}/cases/${n}`);
            notify(`Deleted ${plural(picked.size, 'case')}`);
            setPicked(new Set());
            refresh(api);
          }}
        />
      )}
    </Page>
  );
}
