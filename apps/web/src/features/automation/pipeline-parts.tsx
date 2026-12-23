import { Ban, CircleCheck, CircleDashed, CircleX, Loader, TriangleAlert } from 'lucide-react';
import { useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { type Pipeline, type PipelineStatus } from '@qore/shared/automation';
import { Tag } from '../../ui/index.tsx';

export const PROVIDER = { github: 'GitHub Actions', gitlab: 'GitLab' } as const;

const STATE: Record<PipelineStatus, { label: string; tone?: string; icon: typeof Ban }> = {
  starting: { label: 'Starting', tone: 'tint', icon: CircleDashed },
  queued: { label: 'Waiting', tone: 'tint', icon: CircleDashed },
  running: { label: 'Running', tone: 'tint', icon: Loader },
  passed: { label: 'Passed', tone: 'good', icon: CircleCheck },
  failed: { label: 'Failed', tone: 'bad', icon: CircleX },
  cancelled: { label: 'Stopped', icon: Ban },
  error: { label: 'Did not run', tone: 'warn', icon: TriangleAlert },
};

export function PipelineTag({ status }: { status: PipelineStatus }) {
  const s = STATE[status];
  return (
    <Tag tone={s.tone}>
      <s.icon size={14} aria-hidden /> {s.label}
    </Tag>
  );
}

export const usePipelines = () => useGet<Pipeline[]>(`${useProject().api}/pipelines`);
