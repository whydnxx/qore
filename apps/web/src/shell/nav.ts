import { BarChart3, Bug, CirclePlay, ClipboardList, FileCheck2 } from 'lucide-react';
import { features } from '../registry.tsx';

export const core = [
  { path: 'overview', label: 'Overview', icon: BarChart3 },
  { path: 'cases', label: 'Test cases', icon: FileCheck2 },
  { path: 'plans', label: 'Test plans', icon: ClipboardList },
  { path: 'runs', label: 'Test runs', icon: CirclePlay },
  { path: 'defects', label: 'Defects', icon: Bug },
];

export const extra = features.flatMap((f) => f.projectPages ?? []);
