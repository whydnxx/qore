import { writeFileSync } from 'node:fs';
import { openapi } from '@qore/api/openapi';

// The same description a running server gives, so the published reference can't drift from the code.
writeFileSync(new URL('openapi.json', import.meta.url), JSON.stringify(openapi('https://qore.example.com'), null, 2));
