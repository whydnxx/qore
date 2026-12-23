import type { Workflow, WorkflowEntity } from './types.ts';

export const DEFAULT_WORKFLOWS: Record<WorkflowEntity, Workflow> = {
  case: {
    statuses: [
      { key: 'draft', label: 'Draft', category: 'open' },
      { key: 'in_review', label: 'In review', category: 'open' },
      { key: 'ready', label: 'Ready', category: 'active' },
      { key: 'retired', label: 'Retired', category: 'done' },
    ],
    transitions: {
      draft: ['in_review', 'ready'],
      in_review: ['draft', 'ready'],
      ready: ['draft', 'in_review', 'retired'],
      retired: ['draft'],
    },
  },
  defect: {
    statuses: [
      { key: 'new', label: 'New', category: 'open' },
      { key: 'confirmed', label: 'Confirmed', category: 'open' },
      { key: 'in_progress', label: 'In progress', category: 'active' },
      { key: 'fixed', label: 'Fixed', category: 'active' },
      { key: 'closed', label: 'Closed', category: 'done' },
      { key: 'rejected', label: 'Rejected', category: 'done' },
    ],
    transitions: {
      new: ['confirmed', 'in_progress', 'rejected'],
      confirmed: ['in_progress', 'rejected'],
      in_progress: ['fixed', 'confirmed'],
      fixed: ['closed', 'in_progress'],
      closed: ['new'],
      rejected: ['new'],
    },
  },
};

export const labelOf = (w: Workflow | undefined, key: string) => w?.statuses.find((s) => s.key === key)?.label ?? key;
export const nextStatuses = (w: Workflow | undefined, key: string) =>
  (w?.transitions[key] ?? []).flatMap((k) => w!.statuses.find((s) => s.key === k) ?? []);
