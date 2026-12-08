import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

// A file dropped next to a drop zone must not be opened in place of the app.
for (const type of ['dragover', 'drop'] as const)
  document.addEventListener(type, (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(<App />);
