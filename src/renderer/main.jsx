import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { useController } from './use-controller.js';
import { Overlay } from './overlay.jsx';
import './styles.css';

function Dashboard() {
  return <App controller={useController()} />;
}
const query = new URLSearchParams(window.location.search);
if (query.has('capture-worker')) {
  (async () => {
    if (query.has('synthetic-capture')) {
      const { installSyntheticCapture } = await import('./synthetic-capture.js');
      await installSyntheticCapture();
    }
    await import('./capture-worker.js');
  })().catch(console.error);
} else {
  createRoot(document.getElementById('root')).render(
    query.has('overlay') ? <Overlay /> : <Dashboard />,
  );
  const webcamSmokeSource = query.get('webcamSmoke');
  if (webcamSmokeSource) {
    window.clutchWebcamSmoke = import('./webcam-smoke.js').then(({ runWebcamSmoke }) =>
      runWebcamSmoke(webcamSmokeSource),
    );
  }
}
