import type { ZudokuConfig } from 'zudoku';

const config: ZudokuConfig = {
  // GitHub Pages serves a project under /<repository>, and the workflow passes that in.
  // Without the ZUDOKU_PUBLIC_ prefix, the values would not reach the pages.
  basePath: process.env.ZUDOKU_PUBLIC_BASE_PATH || undefined,
  canonicalUrlOrigin: process.env.ZUDOKU_PUBLIC_ORIGIN || undefined,
  site: {
    title: 'QORE',
    logo: { src: { light: '/icon.svg', dark: '/icon.svg' }, alt: 'QORE', width: 32, height: 32 },
    footer: { copyright: 'Powered by WYCA' },
  },
  metadata: {
    title: '%s | QORE',
    defaultTitle: 'QORE',
    description: 'How to install and use QORE, a self-hosted test management platform.',
    favicon: '/icon.svg',
  },
  theme: {
    light: { primary: '#0b5d66', primaryForeground: '#ffffff', ring: '#a86e00' },
    dark: { primary: '#7fced6', primaryForeground: '#0d1d20', ring: '#d79b1f' },
  },
  navigation: [
    {
      type: 'category',
      label: 'Documentation',
      items: [
        'introduction',
        {
          type: 'category',
          label: 'Run QORE',
          collapsible: false,
          items: ['install', 'configuration', 'maintenance'],
        },
        {
          type: 'category',
          label: 'Use QORE',
          collapsible: false,
          items: ['first-run', 'import-export', 'roles', 'ai'],
        },
        {
          type: 'category',
          label: 'Connect QORE',
          collapsible: false,
          items: ['automation', 'reporter', 'integrations', 'using-the-api'],
        },
      ],
    },
    { type: 'link', to: '/api', label: 'API reference' },
  ],
  redirects: [{ from: '/', to: '/introduction' }],
  search: { type: 'pagefind' },
  docs: { files: '/pages/**/*.md' },
  apis: {
    type: 'file',
    input: './openapi.json',
    path: '/api',
    // Every team runs its own server, so there is no address the playground could call.
    options: { disablePlayground: true },
  },
};

export default config;
