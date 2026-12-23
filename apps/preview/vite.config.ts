import { readFile } from 'node:fs/promises';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// Some static hosts refuse to serve a binary file they don't know, so the database's files travel as base64 text.
const databaseFiles: Plugin = {
  name: 'database-files',
  resolveId: (id) => (id === 'virtual:database-files' ? id : null),
  async load(id) {
    if (id !== 'virtual:database-files') return null;
    const source = await readFile(
      new URL('node_modules/@electric-sql/pglite/dist/pglite.data', import.meta.url),
      'base64',
    );
    return `export default import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: 'asset', name: 'database.txt', source })}`;
  },
};

/** Builds the app as a static page that needs no server. See src/main.tsx. */
export default defineConfig({
  base: './',
  plugins: [react(), databaseFiles],
  build: { assetsInlineLimit: 0 },
});
