import React, { useEffect, useState } from 'react';
import './overlay.css';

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
            ? `Salvando ${state.pendingCount} highlight${state.pendingCount > 1 ? 's' : ''}…`
            : `${Math.floor(state.bufferSeconds || 0)}s de contexto · ${state.game === 'cs2' ? 'CS2' : 'DOTA 2'}`}
        </span>
        <small>
          CTRL + SHIFT + F8 <b>Salvar jogada</b>
        </small>
      </div>
    </div>
  );
}
