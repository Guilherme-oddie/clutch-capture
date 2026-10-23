import { createCaptureSession } from './capture-session.js';

export function initializeCaptureWorker(api = window.clutch) {
  const session = createCaptureSession(api);
  const host = { ready: true, ...session };
  window.clutchCaptureHost = host;
  window.addEventListener(
    'beforeunload',
    () => {
      void session.stop();
    },
    { once: true },
  );
  return host;
}

if (typeof window !== 'undefined') initializeCaptureWorker();
