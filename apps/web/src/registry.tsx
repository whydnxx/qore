import type { LucideIcon } from 'lucide-react';
import type { ComponentType } from 'react';
import type { Permission } from '@qore/shared/permissions';
import type { CaseDetail, Defect, Plan, RunCase, RunDetail } from '@qore/shared/types';
import { features } from './features/index.ts';

/**
 * Where a feature plugs into the app. A feature lives in its own folder under features/ and exports one of these,
 * so it can be added or removed without touching the core pages. Every component renders inside the usual providers.
 */
export interface Feature {
  name: string;
  /** Extra pages in the project menu. `path` is one word, such as "shared-steps". */
  projectPages?: { path: string; label: string; icon: LucideIcon; perm?: Permission; component: ComponentType }[];
  /** Extra tabs in workspace settings. */
  settings?: { path: string; label: string; perm?: Permission; component: ComponentType }[];
  /** Buttons beside "New case" on the test cases page. `suiteId` is the suite being viewed. */
  CasesActions?: ComponentType<{ suiteId: string | null }>;
  /** Extra fields in the case editor. Values are saved in the case's `custom` object. */
  CaseFields?: ComponentType<{
    value: Record<string, unknown>;
    onChange(v: Record<string, unknown>): void;
    disabled: boolean;
    /** What the server said, by "custom." and the field's id. */
    errors?: Record<string, string>;
  }>;
  /** Tools beside the steps in the case editor. `apply` changes the open form; nothing is saved until the person saves. */
  CaseTools?: ComponentType<{ draft: CaseDraft; apply(change: Partial<CaseDraft>): void }>;
  /** Sections under a saved case, a case being run, a run's heading, and a defect. */
  CasePanel?: ComponentType<{ item: CaseDetail }>;
  RunCasePanel?: ComponentType<{ run: RunDetail; item: RunCase }>;
  RunPanel?: ComponentType<{ run: RunDetail }>;
  /** Buttons beside "Start run" on a test plan. */
  PlanActions?: ComponentType<{ plan: Plan }>;
  DefectPanel?: ComponentType<{ item: Defect }>;
  /** Shown at the foot of the side menu, for something like a notifications bell. */
  SideItem?: ComponentType;
  /** Icon buttons in the top bar on a phone, where the side menu is closed. */
  TopItem?: ComponentType;
  /** Buttons in the heading of the overview page. */
  OverviewActions?: ComponentType;
}
export type CaseDraft = Pick<
  CaseDetail,
  | 'title'
  | 'description'
  | 'preconditions'
  | 'steps'
  | 'parameters'
  | 'priority'
  | 'severity'
  | 'type'
  | 'method'
  | 'tags'
  | 'automationId'
  | 'suiteId'
  | 'custom'
>;
type Slot = { [K in keyof Feature]-?: NonNullable<Feature[K]> extends ComponentType<any> ? K : never }[keyof Feature];
type Props<K extends Slot> = NonNullable<Feature[K]> extends ComponentType<infer P> ? P : never;
/** Renders whatever features registered for a slot. */
export function Slot<K extends Slot>({ name, props }: { name: K; props: Props<K> }) {
  return (
    <>
      {features.map((f) => {
        const C = f[name] as ComponentType<any> | undefined;
        return C && <C key={f.name} {...(props as object)} />;
      })}
    </>
  );
}
export { features };
