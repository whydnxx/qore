import type { Feature } from '../../registry.tsx';
import { DefectIssuePanel } from './defect-issue.tsx';
import { IntegrationSettings } from './settings.tsx';
import './integrations.css';

export const integrations: Feature = {
  name: 'integrations',
  settings: [
    { path: 'integrations', label: 'Integrations', perm: 'integrations:write', component: IntegrationSettings },
  ],
  DefectPanel: DefectIssuePanel,
};
