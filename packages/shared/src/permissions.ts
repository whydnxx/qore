/** Single source of truth for roles. The API enforces it; the UI reads it to hide what a person can't do. */
export const ROLES = ['owner', 'admin', 'lead', 'tester', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = {
  view: { label: 'View cases, runs and reports', roles: ['owner', 'admin', 'lead', 'tester', 'viewer'] },
  comment: { label: 'Comment', roles: ['owner', 'admin', 'lead', 'tester'] },
  execute: { label: 'Record results', roles: ['owner', 'admin', 'lead', 'tester'] },
  'defects:write': { label: 'Log and update defects', roles: ['owner', 'admin', 'lead', 'tester'] },
  'cases:write': { label: 'Create and edit cases, suites and plans', roles: ['owner', 'admin', 'lead'] },
  'runs:write': { label: 'Start, edit and finish runs', roles: ['owner', 'admin', 'lead'] },
  delete: { label: 'Delete cases, plans, runs and defects', roles: ['owner', 'admin', 'lead'] },
  'projects:write': { label: 'Create and edit projects', roles: ['owner', 'admin'] },
  'workflows:write': { label: 'Change workflows and custom fields', roles: ['owner', 'admin'] },
  'integrations:write': { label: 'Manage integrations and API tokens', roles: ['owner', 'admin'] },
  'members:write': { label: 'Invite people and change roles', roles: ['owner', 'admin'] },
  'workspace:delete': { label: 'Delete the workspace', roles: ['owner'] },
} as const satisfies Record<string, { label: string; roles: readonly Role[] }>;

export type Permission = keyof typeof PERMISSIONS;
export const can = (role: Role | undefined, p: Permission) =>
  !!role && (PERMISSIONS[p].roles as readonly Role[]).includes(role);
/** Lower index = more powerful. Nobody may grant or manage a role above their own. */
export const outranks = (a: Role, b: Role) => ROLES.indexOf(a) <= ROLES.indexOf(b);
