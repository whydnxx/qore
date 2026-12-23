import { createContext, useContext } from 'react';
import { can, type Permission, type Role } from '@qore/shared/permissions';
import type { Me, Member, Project, Workflow, WorkflowEntity } from '@qore/shared/types';
import { useGet } from './api.ts';

export interface WorkspaceValue {
  user: Me['user'];
  slug: string;
  name: string;
  role: Role;
  base: string;
}
export const WorkspaceContext = createContext<WorkspaceValue>(null!);
export const useWorkspace = () => {
  const w = useContext(WorkspaceContext);
  return { ...w, can: (p: Permission) => can(w.role, p) };
};

export interface ProjectValue {
  project: Project;
  key: string;
  /** Page address prefix */ base: string;
  /** API path prefix */ api: string;
  archived: boolean;
}
export const ProjectContext = createContext<ProjectValue>(null!);
/** Inside a project, `can` is also false for changes while the project is archived. */
export function useProject() {
  const p = useContext(ProjectContext),
    w = useWorkspace();
  return { ...p, can: (x: Permission) => w.can(x) && !(p.archived && x !== 'view') };
}

export const useWorkflows = () => useGet<Record<WorkflowEntity, Workflow>>('/workflows', { staleTime: 60_000 }).data;
export const useMembers = () => useGet<Member[]>('/members', { staleTime: 60_000 }).data ?? [];
