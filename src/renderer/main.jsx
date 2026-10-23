import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { useController } from './use-controller.js';
import { Overlay } from './overlay.jsx';
import './styles.css';

function Dashboard() {
  return <App controller={useController()} />;
}
const overlay = new URLSearchParams(window.location.search).has('overlay');
createRoot(document.getElementById('root')).render(overlay ? <Overlay /> : <Dashboard />);
const webcamSmokeSource = new URLSearchParams(window.location.search).get('webcamSmoke');
if (webcamSmokeSource) {
  window.clutchWebcamSmoke = import('./webcam-smoke.js').then(({ runWebcamSmoke }) =>
    runWebcamSmoke(webcamSmokeSource),
  );
}
