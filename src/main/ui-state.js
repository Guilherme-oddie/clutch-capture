/** The overlay only renders capture progress; it never needs the clip library. */
export function overlayState(state) {
  return {
    recording: state.recording,
    game: state.game,
    bufferSeconds: Math.floor(state.bufferSeconds || 0),
    pendingCount: state.pendingCount || 0,
  };
}

/** Collections must be replaced when changed, so unchanged ones need no IPC copy. */
export function createUiStatePublisher() {
  let dashboardContents;
  let previousClips;
  let previousRecordings;
  let previousEvents;
  let overlayContents;
  let previousOverlay;
  return {
    resetDashboard() {
      dashboardContents = undefined;
      previousClips = undefined;
      previousRecordings = undefined;
      previousEvents = undefined;
    },
    publish({ dashboard, overlay }, state) {
      if (
        dashboard &&
        !dashboard.isDestroyed() &&
        dashboard.isVisible() &&
        !dashboard.isMinimized()
      ) {
        const contents = dashboard.webContents;
        const update = { ...state };
        if (contents === dashboardContents) {
          if (state.clips === previousClips) delete update.clips;
          if (state.recordings === previousRecordings) delete update.recordings;
          if (state.events === previousEvents) delete update.events;
        }
        contents.send('app:state', update);
        dashboardContents = contents;
        previousClips = state.clips;
        previousRecordings = state.recordings;
        previousEvents = state.events;
      }
      if (overlay && !overlay.isDestroyed()) {
        const update = overlayState(state);
        const signature = JSON.stringify(update);
        if (overlay.webContents !== overlayContents || signature !== previousOverlay) {
          overlay.webContents.send('app:state', update);
          overlayContents = overlay.webContents;
          previousOverlay = signature;
        }
      }
    },
  };
}
