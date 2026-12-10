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
    resumeAutomation: invoke('automation:resume'),
    pauseAutomation: invoke('automation:pause'),
    reportCameraPreviewActive: invoke('camera:preview-active'),
    getSources: invoke('capture:sources'),
    getSystemAudioDevices: invoke('audio:devices'),
    startSystemAudio: invoke('audio:start'),
    stopSystemAudio: invoke('audio:stop'),
    ackSystemAudio: invoke('audio:ack'),
    onSystemAudioPCM: subscribe('audio:pcm'),
    onSystemAudioError: subscribe('audio:error'),
    beginCapture: invoke('capture:begin'),
    beginGameplayCapture: invoke('capture:gameplay-start'),
    endCapture: invoke('capture:end'),
    startQuickCapture: invoke('capture:quick-start'),
    cancelQuickCapture: invoke('capture:quick-cancel'),
    setCapturePreviewEnabled: invoke('capture:preview-enabled'),
    onCapturePreview: subscribe('capture:preview'),
    reportCaptureDiagnostics: invoke('capture:diagnostics'),
    sendCapturePreview: invoke('capture:preview'),
    prepareSource: invoke('capture:prepare'),
    startCapture: invoke('capture:start'),
    writeChunk: invoke('capture:chunk'),
    stopCapture: invoke('capture:stop'),
    triggerHighlight: invoke('capture:trigger'),
    openClipsFolder: invoke('clips:folder'),
    openClip: invoke('clips:open'),
    revealClip: invoke('clips:reveal'),
    getClipPlaybackUrl: invoke('clips:playback-url'),
    deleteClip: invoke('clips:delete'),
    deleteClips: invoke('clips:delete-many'),
    refreshClips: invoke('clips:refresh'),
    deleteRecording: invoke('recordings:delete'),
    deleteRecordings: invoke('recordings:delete-many'),
    refreshRecordings: invoke('recordings:refresh'),
    openRecordingsFolder: invoke('recordings:folder'),
    exportGsiConfig: invoke('gsi:export'),
    refreshIntegration: invoke('game:inspect'),
    installIntegration: invoke('game:install'),
    selectGameExecutable: invoke('game:select-executable'),
    finishClose: invoke('app:close-ready'),
    onState: subscribe('app:state'),
    onEvent: subscribe('game:event'),
    onError: subscribe('app:error'),
    onNotice: subscribe('app:notice'),
    onCloseRequest: subscribe('app:close-request'),
  }),
);
