const { contextBridge, ipcRenderer } = require('electron');
const invoke =
  (channel) =>
  (...args) =>
    ipcRenderer.invoke(channel, ...args);
const subscribe = (channel) => (callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
contextBridge.exposeInMainWorld(
  'clutch',
  Object.freeze({
    getInitialState: invoke('app:initial'),
    saveSettings: invoke('app:settings'),
    getSources: invoke('capture:sources'),
    prepareSource: invoke('capture:prepare'),
    startCapture: invoke('capture:start'),
    writeChunk: invoke('capture:chunk'),
    stopCapture: invoke('capture:stop'),
    triggerHighlight: invoke('capture:trigger'),
    openClipsFolder: invoke('clips:folder'),
    openClip: invoke('clips:open'),
    deleteClip: invoke('clips:delete'),
    exportGsiConfig: invoke('gsi:export'),
    finishClose: invoke('app:close-ready'),
    onState: subscribe('app:state'),
    onEvent: subscribe('game:event'),
    onError: subscribe('app:error'),
    onCloseRequest: subscribe('app:close-request'),
  }),
);
