import { render } from 'preact';
import '@fontsource-variable/atkinson-hyperlegible-next';
import '@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css';
import '@fontsource-variable/atkinson-hyperlegible-mono';
import './styles.css';
import './lib/appearance';
import { App } from './components/App';
import { toast } from './lib/state';

render(<App />, document.getElementById('app')!);

// The installed app opens without a connection; updates are offered, never forced mid-sentence.
let reloadOnSwitch = false;
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        reg.addEventListener('updatefound', () => {
          const next = reg.installing;
          next?.addEventListener('statechange', () => {
            if (next.state === 'installed' && navigator.serviceWorker.controller) {
              toast('A new version of DogEar is ready.', {
                action: {
                  label: 'Reload',
                  run: () => {
                    reloadOnSwitch = true;
                    next.postMessage({ type: 'skip-waiting' });
                  },
                },
                ms: 30_000,
              });
            }
          });
        });
        setInterval(() => void reg.update().catch(() => undefined), 60 * 60_000);
      })
      .catch(() => undefined);
    // Only an update the person asked for reloads the page; the first install never does.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!reloadOnSwitch) return;
      reloadOnSwitch = false;
      location.reload();
    });
  });
}
