import { Upload, Workflow } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { Feature } from '../../registry.tsx';
import type { AutomationOverview } from '@qore/shared/automation';
import { Pipelines, PlanPipeline } from './pipelines.tsx';
import { Setup } from './setup.tsx';
import { Unmatched } from './unmatched.tsx';
import './automation.css';
import { Button, Empty, Page } from '../../ui/index.tsx';
import { Coverage } from './coverage.tsx';
import { UploadReport } from './upload-report.tsx';
import { CaseTests, RunAutomation, RunCaseTests } from './case-tests.tsx';

const TABS = [
  { path: '', label: 'Coverage', component: Coverage },
  { path: 'match', label: 'Tests to match', component: Unmatched },
  { path: 'pipelines', label: 'Pipelines', component: Pipelines },
  { path: 'setup', label: 'Set up', component: Setup },
];
function AutomationPage() {
  const { base, api, can } = useProject(),
    [loc] = useLocation(),
    at = loc.slice(`${base}/automation`.length).replace(/^\//, ''),
    tab = TABS.find((t) => t.path === at),
    unmatched = useGet<AutomationOverview>(`${api}/automation`).data?.unmatched ?? 0,
    [upload, setUpload] = useState(false);
  return (
    <Page
      flush
      title="Automation"
      sub="Results from your automated tests, and the pipelines that run them"
      actions={
        can('execute') && (
          <Button kind="primary" icon={Upload} onClick={() => setUpload(true)}>
            Upload report
          </Button>
        )
      }
    >
      <nav className="tabs" aria-label="Automation">
        {TABS.map((t) => (
          <Link
            key={t.path}
            href={`${base}/automation${t.path && `/${t.path}`}`}
            className={t === tab ? 'active' : ''}
            aria-current={t === tab ? 'page' : undefined}
          >
            {t.label}
            {t.path === 'match' && unmatched > 0 && ` (${unmatched})`}
          </Link>
        ))}
      </nav>
      <div className="page" style={{ paddingTop: 24 }}>
        {tab ? <tab.component /> : <Empty title="This page does not exist">Pick one of the tabs above.</Empty>}
      </div>
      {upload && <UploadReport onClose={() => setUpload(false)} />}
    </Page>
  );
}

export const automation: Feature = {
  name: 'automation',
  projectPages: [{ path: 'automation', label: 'Automation', icon: Workflow, component: AutomationPage }],
  CasePanel: CaseTests,
  RunCasePanel: RunCaseTests,
  RunPanel: RunAutomation,
  PlanActions: PlanPipeline,
};
