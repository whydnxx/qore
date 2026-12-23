import { invalid } from '../../../kernel.ts';
import { decode, parseCsv } from '../csv.ts';
import { IMPORT_TARGETS } from '@qore/shared/library';
import { type Parsed, plain } from './draft.ts';
import { testrailPriority, testrailXml } from './testrail.ts';
import { qoreJson } from './qore.ts';
import { qaseCsv, qaseJson } from './qase.ts';
import { guess, mapped } from './columns.ts';

/** Works out what a file is and reads it. `mapping` is one target for each CSV column. */
export function parseCases(
  bytes: Uint8Array,
  fields: { id: string; name: string }[],
  mapping: string[] | null,
): Parsed {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b)
    throw invalid('That is an Excel file. Save it as CSV first, then import the CSV.', { file: 'Choose a CSV file.' });
  const text = decode(bytes),
    start = text.trimStart()[0];
  if (!start) throw invalid('That file is empty.', { file: 'Choose a file with test cases in it.' });
  if (start === '<') return { format: 'testrail-xml', columns: null, ...testrailXml(text) };
  if (start === '{' || start === '[') {
    let doc: any;
    try {
      doc = JSON.parse(text);
    } catch {
      throw invalid('That file is not valid JSON.');
    }
    if (doc.format === 'qore-cases') return { format: 'qore-json', columns: null, ...qoreJson(doc) };
    if (Array.isArray(doc.suites) || Array.isArray(doc.cases))
      return { format: 'qase-json', columns: null, ...qaseJson(doc) };
    throw invalid('That JSON file is not an export of test cases from QORE or Qase.');
  }
  const rows = parseCsv(text),
    header = rows[0].map((h) => h.trim().toLowerCase());
  if (rows.length < 2) throw invalid('That file has a heading row at most. Add a row for each test case.');
  if (header.length > 1000) throw invalid('A file can have up to 1,000 columns. Remove the ones you do not need.');
  if (header.includes('suite_without_cases') || (header.includes('steps_actions') && header.includes('title')))
    return { format: 'qase-csv', columns: null, ...qaseCsv(rows) };
  const testrail =
    header.includes('section hierarchy') || header.includes('is_converted') || header.includes('steps (step)');
  const examples = new Map<number, string>();
  for (const r of rows.slice(1))
    for (const [i, v] of r.entries()) if (!examples.has(i) && v.trim()) examples.set(i, v.trim().slice(0, 120));
  const columns = guess(rows[0], fields, testrail).map((c, i) => ({ ...c, example: examples.get(i) ?? '' }));
  if (mapping) {
    if (mapping.length !== columns.length)
      throw invalid('Choose something for every column, or leave the mapping out.');
    for (const [i, t] of mapping.entries()) {
      if (t && !(t in IMPORT_TARGETS) && !fields.some((f) => t === `field:${f.id}`))
        throw invalid(`"${t}" is not something a column can become.`);
      if (t && t !== 'note' && mapping.indexOf(t) !== i)
        throw invalid(
          `Two columns are both set to ${IMPORT_TARGETS[t] ?? 'the same custom field'}. Choose one of them.`,
        );
      columns[i].target = t;
    }
  }
  const targets = columns.map((c) => c.target);
  // Not an error while the columns are still being chosen.
  if (!targets.includes('title'))
    return {
      format: testrail ? 'testrail-csv' : 'csv',
      columns,
      drafts: [],
      suites: [],
      warnings: ['Choose which column holds the title.'],
    };
  const { drafts, lost } = mapped(
    rows.slice(1),
    targets,
    columns.map((c) => c.name),
    plain,
  );
  if (testrail) for (const d of drafts) d.priority = testrailPriority(d.priority);
  return {
    format: testrail ? 'testrail-csv' : 'csv',
    columns,
    drafts,
    suites: [],
    warnings: lost.length
      ? [
          `${lost.length === 1 ? 'Row' : 'Rows'} ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ` and ${lost.length - 5} more` : ''} left out: no title.`,
        ]
      : [],
  };
}
