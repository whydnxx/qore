import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { cx } from './text.ts';

type Notify = (message: string, action?: { label: string; run(): void }) => void;

const ToastContext = createContext<{ notify: Notify; attempt<T>(work: Promise<T>): Promise<T | undefined> }>(null!);

export const useToast = () => useContext(ToastContext);

export function Toasts({ children }: { children: ReactNode }) {
  const [items, set] = useState<
    { id: number; message: string; bad?: boolean; action?: { label: string; run(): void } }[]
  >([]);
  const push = useCallback((t: { message: string; bad?: boolean; action?: { label: string; run(): void } }) => {
    const id = Math.random();
    set((l) => [...l.slice(-2), { id, ...t }]);
    setTimeout(() => set((l) => l.filter((x) => x.id !== id)), t.bad || t.action ? 9000 : 4000);
  }, []);
  const notify = useCallback<Notify>((message, action) => push({ message, action }), [push]);
  /** Runs a change that has no form to show its error in. */
  const attempt = useCallback(
    async <T,>(work: Promise<T>) => {
      try {
        return await work;
      } catch (e) {
        push({ message: (e as Error).message, bad: true });
        return undefined;
      }
    },
    [push],
  );
  return (
    <ToastContext value={{ notify, attempt }}>
      {children}
      <div className="toasts" role="status">
        {items.map((t) => (
          <div key={t.id} className={cx('toast', t.bad && 'bad')}>
            {t.message}
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  t.action!.run();
                  set((l) => l.filter((x) => x !== t));
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext>
  );
}
