import { z } from 'zod';
import { READ_MS, readBody } from '../../body.ts';
import { ApiError, endpoint, findProject, invalid, projectParams, writableProject } from '../../kernel.ts';
import { caseQuery } from '../cases.ts';
import { exportCases } from './export.ts';
import { importCases } from './import.ts';

const MAX_FILE = 20 * 1024 * 1024;

/** Import from a file, and export to one. */
export const transfer = [
  endpoint({
    method: 'post',
    path: '/projects/{project}/import/cases',
    tag: 'Import and export',
    summary:
      'Import test cases from a file: CSV, TestRail (XML or CSV), Qase (JSON or CSV) or QORE JSON. Send preview=true to check a file without adding anything',
    perm: 'cases:write',
    params: projectParams,
    rawBody: 'multipart/form-data',
    async handle(c) {
      await writableProject(c, c.params.project);
      const big = new ApiError(413, 'too_large', 'The file is over 20 MB. Split it into several.');
      return async () => {
        const f = await readBody(c.request, (b) => b.formData(), {
            max: MAX_FILE + 100_000,
            ms: READ_MS,
            tooLarge: big,
            unreadable: invalid('Send the file as multipart form data.'),
          }),
          file = f.get('file');
        if (!(file instanceof Blob)) throw invalid('Attach the file as "file".', { file: 'Choose a file.' });
        if (file.size > MAX_FILE) throw big;
        let mapping: string[] | null = null;
        if (f.get('mapping')) {
          const r = z.array(z.string()).safeParse(
            (() => {
              try {
                return JSON.parse(String(f.get('mapping')));
              } catch {
                return null;
              }
            })(),
          );
          if (!r.success) throw invalid('"mapping" must be a JSON list with one entry for each column.');
          mapping = r.data;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        return c.again(async (d) =>
          importCases(d, await writableProject(d, c.params.project), bytes, {
            mapping,
            suiteId: String(f.get('suiteId') ?? '') || null,
            skipExisting: f.get('skipExisting') !== 'false',
            preview: f.get('preview') === 'true',
          }),
        );
      };
    },
  }),
  endpoint({
    method: 'get',
    path: '/projects/{project}/export/cases',
    tag: 'Import and export',
    summary: 'Download test cases as CSV or JSON. Takes the same filters as the list',
    perm: 'view',
    params: projectParams,
    query: caseQuery.extend({ format: z.enum(['csv', 'json']).default('csv') }),
    async handle(c) {
      const { format, ...q } = c.query;
      return exportCases(c, await findProject(c, c.params.project), format, q);
    },
  }),
];
