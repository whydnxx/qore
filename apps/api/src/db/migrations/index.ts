import core from './0001_core.ts';
import connections from './0002_connections.ts';
import ai from './0010_ai.ts';
import integrations from './0020_integrations.ts';
import automation from './0030_automation.ts';
import library from './0040_library.ts';
import files from './0050_files.ts';
import reports from './0060_reports.ts';
import passwordResets from './0061_password_resets.ts';
import tokenOwners from './0070_token_owners.ts';
import messagesSignups from './0080_messages_signups.ts';

/** Statements run one at a time, so a migration is a list. Never edit one that has shipped: add another. */
export interface Migration {
  id: string;
  sql: string[];
}
export const migrations: Migration[] = [
  core,
  connections,
  ai,
  integrations,
  automation,
  library,
  files,
  reports,
  passwordResets,
  tokenOwners,
  messagesSignups,
].filter((m) => m.sql.length);
