import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import './app.css';

try {
  const t = localStorage.getItem('qore-theme');
  if (t) document.documentElement.dataset.theme = t;
} catch {
  /* private window */
}
createRoot(document.getElementById('root')!).render(<App />);
