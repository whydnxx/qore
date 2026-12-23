import { registry, type Module } from '../kernel.ts';
import workspace from './workspace.ts';
import projects from './projects.ts';
import cases from './cases.ts';
import plans from './plans.ts';
import runs from './runs.ts';
import defects from './defects.ts';
import discussion from './discussion.ts';
import reports from './reports/index.ts';
import connections from './connections.ts';
import ai from './ai/index.ts';
import integrations from './integrations/index.ts';
import automation from './automation/index.ts';
import library from './library/index.ts';
import files from './files/index.ts';

/** Every server feature. To add one, write a module and list it here. */
export const modules: Module[] = [
  workspace,
  projects,
  cases,
  plans,
  runs,
  defects,
  discussion,
  reports,
  connections,
  ai,
  integrations,
  automation,
  library,
  files,
];
registry.push(...modules);
