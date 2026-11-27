// Folia loads each lyric style's code the first time it is shown, which makes switching to a
// style for the first time stall. Once the page has settled, load all of them in the background,
// one after another, so later switches find the code already there.
const loaders = import.meta.glob('../components/visualizer/*/Visualizer*.tsx');

const idle = (fn: () => void) => {
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(fn, { timeout: 3000 }); else setTimeout(fn, 300);
};

let started = false;

export const prefetchLyricStyles = (delayMs = 4000) => {
  if (started) return;
  started = true;
  const queue = Object.values(loaders);
  const next = () => {
    const load = queue.shift();
    if (!load) return;
    load().catch(() => {}).finally(() => setTimeout(next, 250));
  };
  setTimeout(() => idle(next), delayMs);
};
