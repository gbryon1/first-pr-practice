// Web version: runs the same tracker as the desktop app, off the main thread.
import { createTracker } from '../../../electron/tracker.js';

let tracker = null;
self.onmessage = (ev) => {
  const { type, frame, box, tag, W, H } = ev.data;
  try {
    const img = { data: frame, width: W, height: H };
    if (type === 'init') { tracker = createTracker(img, box); self.postMessage({ tag, r: true }); }
    else self.postMessage({ tag, r: tracker.step(img) });
  } catch (e) {
    self.postMessage({ tag, error: String(e && e.message ? e.message : e) });
  }
};
