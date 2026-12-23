import type { Feature } from '../../registry.tsx';
import { CaseTools, CasesActions } from './cases.tsx';
import { RunCasePanel, RunPanel } from './runs.tsx';
import { AiSettingsPage } from './settings.tsx';
import './ai.css';

export const ai: Feature = {
  name: 'ai',
  settings: [{ path: 'ai', label: 'AI', perm: 'integrations:write', component: AiSettingsPage }],
  CasesActions,
  CaseTools,
  RunCasePanel,
  RunPanel,
};
