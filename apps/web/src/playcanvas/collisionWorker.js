// Builds the height columns of a big environment off the main thread, so
// the editor doesn't freeze for a second while a city loads. See
// heightColumns.js; AppManager posts { id, input, detail } and gets back
// { id, cols } with its arrays transferred, not copied.
import { rasterize } from './heightColumns.js';

self.onmessage = (e) => {
  const { id, input, detail } = e.data;
  try {
    const cols = rasterize(input, detail);
    self.postMessage({ id, cols }, [cols.offsets.buffer, cols.spans.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
