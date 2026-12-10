import React, { useEffect, useState } from 'react';
import './overlay.css';

const gameLabels = { dota2: 'DOTA 2', cs2: 'CS2', other: 'OTHER GAMES' };

export function Overlay() {
  const [state, setState] = useState({
    recording: false,
    bufferSeconds: 0,
    preSeconds: 20,
    pendingCount: 0,
  });
  useEffect(() => {
    document.documentElement.classList.add('overlay-page');
    window.clutch?.getInitialState().then(setState);
    return window.clutch?.onState(setState);
  }, []);
  return (
    <div className="capture-overlay">
      <div className="overlay-symbol">
        C<span>↗</span>
      </div>
      <div className="overlay-copy">
        <strong>
          <i />
          CLUTCH CAPTURE
        </strong>
        <span>
          {state.pendingCount
            ? `Saving ${state.pendingCount} highlight${state.pendingCount > 1 ? 's' : ''}…`
            : `${Math.floor(state.bufferSeconds || 0)}s of context · ${gameLabels[state.game] || 'MANUAL'}`}
        </span>
        <small>
          CTRL + SHIFT + F8 <b>Save play</b>
        </small>
      </div>
    </div>
  );
}
