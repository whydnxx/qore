import { Component, useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { RequestError } from '../api.ts';
import { Button, Strip } from './basics.tsx';
import { useTitle } from './hooks.ts';
import { cx } from './text.ts';

export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="empty">
    <Strip value="uuuu|uuu|uuuuu" height={30} label="" />
    <h2>{title}</h2>
    {children && <p>{children}</p>}
    {action}
  </div>
);

export function Loading() {
  const [show, set] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => set(true), 250);
    return () => clearTimeout(t);
  }, []);
  return show ? (
    <div className="loading" role="status">
      Loading
    </div>
  ) : null;
}

export function Problem({ error, retry }: { error: unknown; retry?(): void }) {
  return (
    <div className="empty">
      <h2>{(error as RequestError).status === 404 ? 'This page does not exist' : 'This did not load'}</h2>
      <p>{(error as Error).message}</p>
      {retry && <Button onClick={retry}>Try again</Button>}
    </div>
  );
}

/** Unlike wouter's own, this also acts when one redirect directly replaces another. */
export function Redirect({ to }: { to: string }) {
  const [, go] = useLocation();
  useEffect(() => go(to, { replace: true }), [to]);
  return null;
}

export class Catch extends Component<{ children: ReactNode; at: string; retry?(): void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(p: { at: string }) {
    if (p.at !== this.props.at && this.state.error) this.setState({ error: null });
  }
  render() {
    return this.state.error ? (
      <div className="empty">
        <h2>This page stopped working</h2>
        <p>{this.state.error.message}</p>
        <Button onClick={this.props.retry ?? (() => this.setState({ error: null }))}>Try again</Button>
      </div>
    ) : (
      this.props.children
    );
  }
}

export function Page({
  title,
  sub,
  actions,
  children,
  flush,
}: {
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  flush?: boolean;
}) {
  useTitle(title);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {sub && <p>{sub}</p>}
        </div>
        {actions && <div className="head-actions">{actions}</div>}
      </header>
      <div className={cx('page', flush && 'flush')}>{children}</div>
    </>
  );
}
