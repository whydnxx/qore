import type { QoreOptions } from './options.d.ts';
type Handlers = Record<'before:run' | 'after:spec' | 'after:run', (...args: any[]) => any>;
export declare function qore(on: (event: any, handler: any) => void, options?: QoreOptions): Handlers;
