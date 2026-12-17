import { createRoot } from 'react-dom/client';
import { createApi } from '../core/app';
import { browserProblem } from './browser';
import './i18n';
import { Blocked } from './screens/Start';
import './styles.css';
import './theme';

// A file dropped next to a drop zone must not be opened in place of the app.
for (const type of ['dragover', 'drop'] as const)
  document.addEventListener(type, (e) => e.preventDefault());

const root = createRoot(document.getElementById('root')!);

async function run(): Promise<void> {
  try {
    window.api = await createApi();
  } catch {
    return root.render(<Blocked why="storage" />);
  }
  // It uses window.api from the start.
  const { App } = await import('./App');
  root.render(<App />);
}

const problem = browserProblem(navigator.userAgent);
if (problem) root.render(<Blocked why={problem} />);
else
  // Two tabs would overwrite each other's history.
  void navigator.locks.request('meetcue', { ifAvailable: true }, async (lock) => {
    if (!lock) return root.render(<Blocked why="other-tab" />);
    await run();
    // Held for as long as the tab is open.
    return new Promise<void>(() => undefined);
  });
