import { Link } from 'wouter';
import { useGet } from '../api.ts';
import { Mark, useTitle } from '../ui/index.tsx';

export function AboutPage() {
  useTitle('About');
  const source = useGet<{ sourceUrl: string | null }>('/about').data?.sourceUrl;
  return (
    <main className="about-page">
      <Mark size={44} />
      <h1>About QORE</h1>
      <p>
        <strong>Powered by WYCA</strong>
        <br />
        Copyright © 2026 WYCA and QORE contributors
      </p>
      <p>
        QORE is free software. You may use, change and share it under the{' '}
        <a href="https://www.gnu.org/licenses/agpl-3.0.html" target="_blank" rel="noreferrer">
          GNU Affero General Public License, version 3
        </a>
        , as long as the line "Powered by WYCA" stays visible. It comes without any warranty.
      </p>
      <p>
        {source ? (
          <a href={source} target="_blank" rel="noreferrer">
            Get the source code of this version
          </a>
        ) : (
          'For the source code of this version, ask the person who runs this server.'
        )}
      </p>
      <p>
        <a href="https://whydnxx.github.io/qore/" target="_blank" rel="noreferrer">
          Read the documentation
        </a>
      </p>
      <p>
        <Link href="/">Back to QORE</Link>
      </p>
    </main>
  );
}
