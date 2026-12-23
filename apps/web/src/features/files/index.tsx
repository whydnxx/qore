import { useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { Feature } from '../../registry.tsx';
import { Attachments, FileList } from '../../ui/files.tsx';
import type { FileInfo } from '@qore/shared/files';
import { BellButton, BellLink, NotificationChoices } from './notifications.tsx';

export const files: Feature = {
  name: 'files',
  settings: [{ path: 'notifications', label: 'Your notifications', component: NotificationChoices }],
  CasePanel({ item }) {
    return <Attachments type="case" number={item.number} edit={useProject().can('cases:write')} />;
  },
  DefectPanel({ item }) {
    return <Attachments type="defect" number={item.number} edit={useProject().can('defects:write')} />;
  },
  /** What the case comes with, such as test data. Files a tester adds go with the result instead. */
  RunCasePanel({ item }) {
    const { api } = useProject(),
      { data = [] } = useGet<FileInfo[]>(item.caseId ? `${api}/attachments?type=case&ref=${item.number}` : null);
    return data.length ? (
      <div className="col">
        <h3>Files for this case</h3>
        <FileList files={data} label="Files for this case" />
      </div>
    ) : null;
  },
  SideItem: BellLink,
  TopItem: BellButton,
};
