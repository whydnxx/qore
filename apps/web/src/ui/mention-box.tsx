import { useId, useRef, useState, type ClipboardEvent, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { useMembers, useWorkspace } from '../context.tsx';
import type { Member } from '@qore/shared/types';
import { Avatar } from './basics.tsx';
import { Textarea } from './form.tsx';

/** What is typed after the last "@" before the cursor. Two words, because people have two names. */
const asking = /(?:^|[^\p{L}\p{N}_.+-])@([^\s@]*(?: [^\s@]+)?)$/u;

/** A text box that offers people when you type "@". `onPick` says who was chosen, for when two share a name. */
export function MentionBox({
  value,
  onChange,
  onPick,
  onSend,
  onCancel,
  onPaste,
  label,
  autoFocus,
  ref,
}: {
  value: string;
  onChange(v: string): void;
  onPick(id: string): void;
  onSend(): void;
  onCancel?(): void;
  onPaste?(e: ClipboardEvent): void;
  label: string;
  autoFocus?: boolean;
  ref?: Ref<HTMLTextAreaElement>;
}) {
  const people = useMembers(),
    { user } = useWorkspace(),
    id = useId(),
    own = useRef<HTMLTextAreaElement>(null),
    [query, setQuery] = useState<string | null>(null),
    [on, setOn] = useState(0);
  const q = query?.toLowerCase() ?? '',
    found =
      query === null
        ? []
        : people
            .filter(
              (p) => p.id !== user.id && (p.name.toLowerCase().includes(q) || p.email.toLowerCase().startsWith(q)),
            )
            .slice(0, 6),
    open = found.length > 0;
  const look = (t: HTMLTextAreaElement) => {
    const typed = t.selectionStart === t.selectionEnd ? asking.exec(t.value.slice(0, t.selectionStart)) : null;
    setQuery(typed ? typed[1] : null);
    setOn(0);
  };
  const pick = (p: Member) => {
    const t = own.current!,
      end = t.selectionStart,
      start = end - query!.length,
      after = value.slice(end),
      added = p.name + (after.startsWith(' ') ? '' : ' ');
    // At once, so that what is typed next lands after the name.
    flushSync(() => {
      onChange(value.slice(0, start) + added + after);
      onPick(p.id);
      setQuery(null);
    });
    const at = start + added.length;
    t.focus();
    t.setSelectionRange(at, at);
  };
  return (
    <div className="mention-box">
      <Textarea
        ref={(t: HTMLTextAreaElement | null) => {
          own.current = t;
          if (typeof ref === 'function') ref(t);
          else if (ref) ref.current = t;
        }}
        rows={2}
        value={value}
        autoFocus={autoFocus}
        aria-label={label}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${on}` : undefined}
        placeholder="Write a comment. Type @ to mention someone."
        onChange={(e) => {
          onChange(e.target.value);
          look(e.target);
        }}
        onClick={(e) => look(e.currentTarget)}
        onBlur={() => setQuery(null)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          // While a character is being composed, keys belong to the input method.
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            setQuery(null);
            onSend();
          } else if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setOn((on + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
          } else if (open && ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab')) {
            e.preventDefault();
            pick(found[on]);
          } else if (e.key === 'Escape') {
            if (open) {
              e.preventDefault();
              e.stopPropagation();
              setQuery(null);
            } else onCancel?.();
          } else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) setQuery(null);
        }}
      />
      {open && (
        <div role="listbox" id={id} aria-label="People" className="mention-list">
          {found.map((p, i) => (
            <div
              key={p.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === on}
              className={i === on ? 'on' : ''}
              // Keeps the cursor in the text box.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setOn(i)}
              onClick={() => pick(p)}
            >
              <Avatar person={p} size={28} />
              <span className="about">
                <span>{p.name}</span>
                <span className="mut small">{p.email}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      <span className="sr" role="status">
        {open && `${found.length} people found. Use the arrow keys.`}
      </span>
    </div>
  );
}
