import type { Feature } from '../registry.tsx';
import { ai } from './ai/index.tsx';
import { automation } from './automation/index.tsx';
import { files } from './files/index.tsx';
import { integrations } from './integrations/index.tsx';
import { library } from './library/index.tsx';
import { reference } from './reference/index.tsx';
import { reports } from './reports/index.tsx';

/** Every optional web feature. To add one, make a folder beside this file and list it here. */
export const features: Feature[] = [reports, library, automation, integrations, ai, files, reference];
