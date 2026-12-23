import { Layers } from 'lucide-react';
import type { Feature } from '../../registry.tsx';
import { CaseFields, FieldSettings } from './fields.tsx';
import { SharedStepTools, SharedStepsPage } from './shared-steps.tsx';
import { TransferActions } from './transfer.tsx';
import './library.css';

export const library: Feature = {
  name: 'library',
  projectPages: [{ path: 'shared-steps', label: 'Shared steps', icon: Layers, component: SharedStepsPage }],
  settings: [{ path: 'fields', label: 'Custom fields', component: FieldSettings }],
  CasesActions: TransferActions,
  CaseFields,
  CaseTools: SharedStepTools,
};
