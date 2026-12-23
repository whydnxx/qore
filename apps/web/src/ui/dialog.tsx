import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { cx } from './text.ts';
import { IconButton } from './basics.tsx';
import { Form } from './form.tsx';

export function Dialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  // A layout effect, because the browser only gives focus back if the dialog closes while it is still in the page.
  useLayoutEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    // React's autoFocus runs before the dialog is open, so it does nothing here and Close would get the focus.
    (d.querySelector<HTMLElement>('[data-autofocus]') ?? d.querySelector<HTMLElement>('form .input'))?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={cx(wide && 'wide')}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialog-body">
        <header>
          <h2 id={id}>{title}</h2>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Confirm({
  title,
  body,
  action,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  action: string;
  onConfirm(): Promise<unknown>;
  onClose(): void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <Form
        submit={action}
        danger
        onCancel={onClose}
        onSubmit={async () => {
          await onConfirm();
          onClose();
        }}
      >
        <p>{body}</p>
      </Form>
    </Dialog>
  );
}
