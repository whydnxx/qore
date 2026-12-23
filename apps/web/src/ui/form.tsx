import { ChevronDown } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { RequestError } from '../api.ts';
import { cap, cx } from './text.ts';
import { Button } from './basics.tsx';

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cx('field', error && 'bad', className)}>
      <span className="label">{label}</span>
      {children}
      {error ? (
        <span className="error" role="alert">
          {error}
        </span>
      ) : (
        hint && <span className="hint">{hint}</span>
      )}
    </label>
  );
}

export const Input = (p: ComponentProps<'input'>) => (
  <input autoComplete="off" {...p} data-autofocus={p.autoFocus || undefined} className={cx('input', p.className)} />
);

export const Textarea = (p: ComponentProps<'textarea'>) => (
  <textarea rows={3} {...p} data-autofocus={p.autoFocus || undefined} className={cx('input', p.className)} />
);

export function Select({
  options,
  ...p
}: Omit<ComponentProps<'select'>, 'children'> & { options: readonly (string | { value: string; label: string })[] }) {
  return (
    <span className="select">
      <select {...p} className={cx('input', p.className)}>
        {options.map((o) =>
          typeof o === 'string' ? (
            <option key={o} value={o}>
              {cap(o)}
            </option>
          ) : (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ),
        )}
      </select>
      <ChevronDown size={16} aria-hidden />
    </span>
  );
}

/** A form that sends its named fields, shows the server's message beside the right one, and keeps what was typed. */
export function Form({
  onSubmit,
  children,
  className,
  submit,
  onCancel,
  danger,
}: {
  onSubmit(values: Record<string, string>): Promise<unknown>;
  children: ReactNode | ((errors: Record<string, string>) => ReactNode);
  className?: string;
  submit?: string;
  onCancel?(): void;
  danger?: boolean;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({}),
    [general, setGeneral] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <form
      className={cx('form', className)}
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setErrors({});
        setGeneral('');
        try {
          await onSubmit(
            Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => typeof v === 'string')) as Record<
              string,
              string
            >,
          );
        } catch (err) {
          const r = err as RequestError;
          setErrors(r.fields ?? {});
          setGeneral(r.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {typeof children === 'function' ? children(errors) : children}
      {general && !Object.keys(errors).length && (
        <p className="form-error" role="alert">
          {general}
        </p>
      )}
      {submit && (
        <div className="actions">
          {onCancel && <Button onClick={onCancel}>Cancel</Button>}
          <Button type="submit" kind={danger ? 'danger' : 'primary'} busy={busy}>
            {submit}
          </Button>
        </div>
      )}
    </form>
  );
}
