import { ChartSpline } from 'lucide-react';
import type { Feature } from '../../registry.tsx';
import { ReportsPage } from './page.tsx';
import { RunTools } from './run.tsx';

export const reports: Feature = {
  name: 'reports',
  projectPages: [{ path: 'reports', label: 'Reports', icon: ChartSpline, component: ReportsPage }],
  RunPanel: RunTools,
};
