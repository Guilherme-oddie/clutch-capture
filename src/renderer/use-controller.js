import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, GAME_INFO, isIntegratedGame } from '../core/settings.js';
import { getCameraConstraints } from './camera-source.js';
import { createSourceRefresh, observeSourceActivation } from './source-refresh.js';

export const INITIAL_QUICK_CAPTURE = {
  phase: 'idle',
  elapsedSeconds: 0,
  durationSeconds: 10,
  clipId: null,
  error: null,
};

export function isQuickCaptureActive(test) {
  return ['starting', 'recording', 'finishing'].includes(test?.phase);
}

export function isScreenSource(id) {
  return typeof id === 'string' && id.startsWith('screen:');
}

const initialState = {
  ...DEFAULT_SETTINGS,
  platform: 'browser',
  desktopReady: false,
  recording: false,
  busy: false,
  gameplayRecording: false,
  gameplayStartedAt: null,
  recordings: [],
  recordingsFolder: '',
  recordingsRefreshing: false,
  deletingRecordingIds: [],
  quickCapture: INITIAL_QUICK_CAPTURE,
  quickCaptureCancelling: false,
  sourceType: 'window',
  sourceId: '',
  sources: [],
  sourcesBusy: false,
  sourceStatus: 'idle',
  bufferSeconds: 0,
  pendingCount: 0,
  clips: [],
  deletingClipId: '',
  deletingClipIds: [],
  clipsRefreshing: false,
  events: [],
  error: '',
  notice: '',
  gsi: { connected: false },
  gameInstallation: null,
  integrationConfiguration: null,
  integrationBusy: false,
  automaticHighlights: {},
  cameras: [],
  microphones: [],
  systemAudioDevices: [],
  systemAudioDevicesBusy: false,
  captureDiagnostics: null,
  cameraInfo: null,
  cameraPreviewStream: null,
  cameraPreviewBusy: false,
  cameraPreviewActive: false,
  settingsBusy: false,
  startup: { supported: false, enabled: false, error: '' },
  autoCapture: { phase: 'disabled', paused: false, error: '', game: null },
  automationBusy: false,
  setupInfo: GAME_INFO.dota2,
};

function mergeState(previous, update) {
  if (update.game && update.game !== previous.game) {
    return {
      ...previous,
      sources: [],
      sourceType: 'window',
      sourceId: '',
      sourceStatus: 'idle',
      ...update,
    };
  }
  return { ...previous, ...update };
}

function batchDeleteFeedback({ deletedIds, failed, warnings }, itemName) {
  const countLabel = (count) => `${count} ${itemName}${count === 1 ? '' : 's'}`;
  return {
    notice: [
      deletedIds.length > 0 && `${countLabel(deletedIds.length)} moved to the Recycle Bin.`,
      ...warnings,
    ]
      .filter(Boolean)
      .join(' '),
    error: failed.length
      ? `${countLabel(failed.length)} could not be deleted. ${failed[0].message}`
      : '',
  };
}

export function useController() {
  const [state, setState] = useState(initialState);
  const current = useRef(state);
  current.current = state;
  const capture = useRef(null);
  const quickRequests = useRef({ revision: 0, starting: null, cancelling: false });
  const cameraPreview = useRef(null);
  const cameraPreviewLeases = useRef(new Set());
  const stopCameraPreviewRef = useRef(null);
  const pendingSettings = useRef(0);
  const integrationPending = useRef(false);
  const libraryPending = useRef(false);
  const recordingsPending = useRef(false);
  const recordingsRevision = useRef(0);
  const automationPending = useRef(false);
  const sourceContext = useRef(null);
  const sourceRequest = useRef(0);
  const sourceRefresh = useRef(null);
  const stopRef = useRef(null);
  const bridge = window.clutch;
  const patch = (value, revision) => {
    if (Object.hasOwn(value, 'recordings') && revision !== recordingsRevision.current) {
      // Other IPC responses can carry a library snapshot older than the latest publication.
      value = { ...value };
      delete value.recordings;
    }
    if (value.game || value.sourceType) {
      current.current = mergeState(current.current, value);
      getSourceContext();
    }
    setState((previous) => mergeState(previous, value));
  };
  const fail = (error) => patch({ error: error?.message || String(error) });
  const quickCaptureBusy = () =>
    isQuickCaptureActive(current.current.quickCapture) ||
    Boolean(quickRequests.current.starting) ||
    quickRequests.current.cancelling;
  const getClipPlaybackUrl = useCallback((id) => bridge.getClipPlaybackUrl(id), [bridge]);
  const openClipExternally = (id) => bridge.openClip(id);

  function patchQuickCapture(quickCapture) {
    current.current = mergeState(current.current, { quickCapture });
    patch({ quickCapture });
  }

  const needDesktop = () => {
    if (bridge) return true;
    patch({
      notice:
        'This is an interface preview. Open the desktop app with npm run dev to capture your game.',
    });
    return false;
  };
  useEffect(() => {
    if (!bridge) return;
    const revision = recordingsRevision.current;
    bridge
      .getInitialState()
      .then((value) => patch({ ...value, desktopReady: true }, revision))
      .catch(fail);
    const unsubscribers = [
      bridge.onState((value) => {
        if (value.quickCapture) {
          quickRequests.current.revision++;
          current.current = mergeState(current.current, { quickCapture: value.quickCapture });
        }
        if ((value.recording || value.busy || quickCaptureBusy()) && cameraPreview.current)
          stopCameraPreviewRef.current?.();
        if (Array.isArray(value.recordings)) recordingsRevision.current++;
        patch(value, recordingsRevision.current);
        if (
          !value.recording &&
          !value.busy &&
          !value.gameplayRecording &&
          !capture.current?.startPromise
        ) {
          capture.current = null;
        }
      }),
      bridge.onError((message) => fail(new Error(message))),
      bridge.onNotice((notice) => patch({ notice })),
      bridge.onCloseRequest(async () => {
        await stopRef.current?.();
        await bridge.finishClose();
      }),
    ];
    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      stopCameraPreviewRef.current?.();
      void stopRef.current?.();
    };
  }, []);

  useEffect(() => {
    const hidden = () => {
      if (document.hidden && cameraPreview.current) stopCameraPreviewRef.current?.();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, []);

  const canRefreshSources = () =>
    Boolean(
      bridge &&
      !capture.current &&
      !current.current.recording &&
      !current.current.busy &&
      !quickCaptureBusy() &&
      !cameraPreview.current &&
      !current.current.cameraPreviewBusy &&
      !current.current.cameraPreviewActive &&
      !pendingSettings.current &&
      !current.current.settingsBusy &&
      !integrationPending.current &&
      !current.current.integrationBusy,
    );

  function getSourceContext() {
    const { game, sourceType } = current.current;
    if (sourceContext.current?.game !== game || sourceContext.current?.sourceType !== sourceType) {
      sourceContext.current = { game, sourceType };
    }
    return sourceContext.current;
  }

  async function performSourceRefresh(context) {
    const { game, sourceType } = context;
    const request = ++sourceRequest.current;
    const isCurrent = () =>
      request === sourceRequest.current && context === getSourceContext() && canRefreshSources();
    patch({ sourcesBusy: true, sourceStatus: 'loading' });
    try {
      const available = await bridge.getSources(sourceType);
      if (!isCurrent()) return;
      const sources = available.filter(
        (source) => isScreenSource(source.id) === (sourceType === 'screen'),
      );
      const previous = current.current.sourceId;
      patch({
        sources,
        sourceStatus: sources.length ? 'ready' : 'empty',
        sourceId: sources.some((source) => source.id === previous)
          ? previous
          : sourceType === 'window' && isIntegratedGame(game)
            ? sources[0]?.id || ''
            : '',
      });
    } catch (error) {
      if (!isCurrent()) return;
      patch({ sourceStatus: 'error' });
      fail(error);
    } finally {
      if (request === sourceRequest.current) patch({ sourcesBusy: false });
    }
  }
  function refreshSources() {
    if (!bridge) return needDesktop();
    if (!sourceRefresh.current) {
      sourceRefresh.current = createSourceRefresh({
        getGame: getSourceContext,
        canRefresh: canRefreshSources,
        refresh: performSourceRefresh,
      });
    }
    return sourceRefresh.current.request();
  }
  useEffect(() => {
    void refreshSources();
  }, [state.game, state.settingsBusy, state.integrationBusy]);

  useEffect(() => {
    if (!bridge) return;
    const unobserve = observeSourceActivation({
      windowTarget: window,
      documentTarget: document,
      refresh: refreshSources,
    });
    return () => {
      unobserve();
      sourceRefresh.current?.dispose();
      sourceRefresh.current = null;
      sourceRequest.current++;
    };
  }, []);

  function selectSourceType(sourceType) {
    if (
      current.current.game !== 'other' ||
      !['window', 'screen'].includes(sourceType) ||
      sourceType === current.current.sourceType ||
      !canRefreshSources()
    )
      return;
    patch({ sourceType, sourceId: '', sources: [], sourceStatus: 'idle', error: '' });
    void refreshSources();
  }

  function selectedCaptureSource() {
    const { game, sourceType, sourceId, sources } = current.current;
    if (sourceType === 'screen') {
      return game === 'other' &&
        isScreenSource(sourceId) &&
        sources.some((source) => source.id === sourceId)
        ? sourceId
        : '';
    }
    return isScreenSource(sourceId) ? '' : sourceId;
  }

  async function integrationTask(method) {
    const game = current.current.game;
    if (!isIntegratedGame(game) || !needDesktop() || integrationPending.current) return;
    integrationPending.current = true;
    patch({ integrationBusy: true, error: '' });
    try {
      const result = await bridge[method]();
      if (current.current.game !== game || (result.game && result.game !== game)) return;
      current.current = mergeState(current.current, result);
      patch(result);
    } catch (error) {
      if (current.current.game === game) fail(error);
    } finally {
      integrationPending.current = false;
      patch({ integrationBusy: false });
    }
  }

  useEffect(() => {
    if (state.desktopReady && isIntegratedGame(state.game) && bridge?.refreshIntegration)
      void integrationTask('refreshIntegration');
  }, [state.desktopReady, state.game]);

  async function refreshCameras() {
    if (!bridge) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      patch({
        cameras: devices
          .filter((device) => device.kind === 'videoinput' && device.deviceId)
          .map((device, index) => ({
            deviceId: device.deviceId,
            label: device.label || `Camera ${index + 1}`,
          })),
        microphones: devices
          .filter(
            (device) =>
              device.kind === 'audioinput' &&
              device.deviceId &&
              !['default', 'communications'].includes(device.deviceId),
          )
          .map((device, index) => ({
            deviceId: device.deviceId,
            label: device.label || `Microphone ${index + 1}`,
          })),
      });
    } catch (error) {
      fail(error);
    }
  }
  useEffect(() => {
    if (!bridge) return;
    void refreshCameras();
    const changed = () => void refreshCameras();
    navigator.mediaDevices.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices.removeEventListener('devicechange', changed);
  }, []);

  async function refreshSystemAudioDevices() {
    if (!bridge || current.current.recording || current.current.busy || quickCaptureBusy()) return;
    patch({ systemAudioDevicesBusy: true });
    try {
      const devices = await bridge.getSystemAudioDevices();
      patch({ systemAudioDevices: devices });
    } catch (error) {
      fail(error);
    } finally {
      patch({ systemAudioDevicesBusy: false });
    }
  }
  useEffect(() => {
    if (!bridge) return;
    void refreshSystemAudioDevices();
    const changed = () => void refreshSystemAudioDevices();
    navigator.mediaDevices.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices.removeEventListener('devicechange', changed);
  }, []);

  function reportCameraPreviewActivity() {
    return Promise.resolve(
      bridge?.reportCameraPreviewActive?.(cameraPreviewLeases.current.size > 0),
    );
  }

  function stopCameraPreview() {
    const active = cameraPreview.current;
    cameraPreview.current = null;
    if (active) {
      active.cancelled = true;
      active.stream?.getTracks().forEach((track) => track.stop());
      // A canceled request can still open a device when its permission prompt resolves.
      if (!active.acquiring) cameraPreviewLeases.current.delete(active);
      void reportCameraPreviewActivity().catch(() => {});
    }
    patch({
      cameraPreviewStream: null,
      cameraPreviewBusy: false,
      cameraPreviewActive: false,
      cameraInfo: null,
    });
  }
  stopCameraPreviewRef.current = stopCameraPreview;

  async function requestCamera(config) {
    try {
      return await navigator.mediaDevices.getUserMedia(getCameraConstraints(config));
    } catch (error) {
      const detail = ['NotAllowedError', 'SecurityError'].includes(error.name)
        ? 'Allow Clutch Capture to access the camera in Windows.'
        : ['NotFoundError', 'OverconstrainedError'].includes(error.name)
          ? 'Refresh the list and select a connected camera, or use the default camera.'
          : 'Check whether another app is using the camera and try again.';
      throw new Error(`Could not open the camera. ${detail}`);
    }
  }

  async function startCameraPreview() {
    if (
      !needDesktop() ||
      !current.current.webcamEnabled ||
      capture.current ||
      current.current.recording ||
      current.current.busy ||
      quickCaptureBusy() ||
      document.hidden ||
      current.current.integrationBusy ||
      pendingSettings.current ||
      cameraPreview.current
    )
      return;
    const active = {
      cancelled: false,
      acquiring: true,
      stream: null,
      requestedDeviceId: current.current.webcamDeviceId,
      requestedQuality: current.current.webcamQuality,
    };
    cameraPreview.current = active;
    cameraPreviewLeases.current.add(active);
    patch({ cameraPreviewBusy: true, error: '' });
    try {
      await reportCameraPreviewActivity();
      if (active.cancelled || cameraPreview.current !== active) return;
      active.stream = await requestCamera(current.current);
      if (
        active.cancelled ||
        cameraPreview.current !== active ||
        active.requestedDeviceId !== current.current.webcamDeviceId ||
        active.requestedQuality !== current.current.webcamQuality ||
        !current.current.webcamEnabled
      ) {
        active.stream.getTracks().forEach((track) => track.stop());
        if (cameraPreview.current === active) stopCameraPreview();
        return;
      }
      active.stream.getVideoTracks()[0].addEventListener(
        'ended',
        () => {
          if (cameraPreview.current === active) {
            stopCameraPreview();
            fail(new Error('The camera was disconnected or interrupted.'));
          }
        },
        { once: true },
      );
      patch({
        cameraPreviewStream: active.stream,
        cameraPreviewBusy: false,
        cameraPreviewActive: true,
        cameraInfo: active.stream.getVideoTracks()[0].getSettings(),
      });
      void refreshCameras();
    } catch (error) {
      if (cameraPreview.current === active) {
        stopCameraPreview();
        fail(error);
      }
    } finally {
      active.acquiring = false;
      if (active.cancelled || cameraPreview.current !== active || !active.stream)
        cameraPreviewLeases.current.delete(active);
      void reportCameraPreviewActivity().catch(() => {});
    }
  }

  async function saveSettings(value) {
    if (
      (current.current.recording || current.current.busy || quickCaptureBusy()) &&
      Object.keys(value).some(
        (key) => !['overlayEnabled', 'startWithWindows', 'autoCaptureEnabled'].includes(key),
      )
    )
      return;
    pendingSettings.current++;
    patch({ settingsBusy: true });
    try {
      const updated = bridge
        ? await bridge.saveSettings(value)
        : {
            ...value,
            ...(value.game ? { setupInfo: GAME_INFO[value.game] || null } : {}),
          };
      current.current = mergeState(current.current, updated);
      patch(updated);
    } catch (error) {
      fail(error);
    } finally {
      pendingSettings.current--;
      patch({ settingsBusy: pendingSettings.current > 0 });
    }
  }

  async function stop() {
    if (!bridge || quickCaptureBusy()) return;
    const active = capture.current;
    if (active?.stopPromise) return active.stopPromise;
    if (
      !active &&
      !current.current.recording &&
      !current.current.busy &&
      !current.current.gameplayRecording
    )
      return;
    const operation = active || { stopping: false };
    const revision = recordingsRevision.current;
    capture.current = operation;
    operation.stopping = true;
    patch({ busy: true });
    operation.stopPromise = (async () => {
      try {
        const result = await bridge.endCapture();
        if (result && capture.current === operation) patch(result, revision);
      } catch (error) {
        fail(error);
      } finally {
        if (!capture.current || capture.current === operation) {
          capture.current = null;
          patch({
            busy: false,
            recording: false,
            gameplayRecording: false,
            gameplayStartedAt: null,
            bufferSeconds: 0,
            captureDiagnostics: null,
            cameraInfo: null,
          });
        }
      }
    })();
    return operation.stopPromise;
  }
  stopRef.current = stop;

  async function automationTask(method) {
    if (
      !isIntegratedGame(current.current.game) ||
      !needDesktop() ||
      automationPending.current ||
      quickCaptureBusy() ||
      current.current.gameplayRecording ||
      !bridge[method]
    )
      return;
    automationPending.current = true;
    if (method === 'resumeAutomation') stopCameraPreview();
    patch({ automationBusy: true, error: '' });
    try {
      const updated = await bridge[method]();
      current.current = mergeState(current.current, updated);
      if (updated.recording === false && !updated.busy) capture.current = null;
      patch(updated);
    } catch (error) {
      fail(error);
    } finally {
      automationPending.current = false;
      patch({ automationBusy: false });
    }
  }

  async function refreshClips() {
    if (!needDesktop() || libraryPending.current) return;
    libraryPending.current = true;
    patch({ clipsRefreshing: true, error: '', notice: '' });
    try {
      const result = await bridge.refreshClips();
      const count = result.clips.length;
      const removed = result.removedCount || 0;
      patch({
        clips: result.clips,
        notice:
          `Library refreshed. ${count} ${count === 1 ? 'highlight available' : 'highlights available'}.` +
          (removed
            ? ` ${removed} ${removed === 1 ? 'missing file removed' : 'missing files removed'} from the list.`
            : ''),
      });
      return result;
    } catch (error) {
      fail(error);
    } finally {
      libraryPending.current = false;
      patch({ clipsRefreshing: false });
    }
  }

  async function refreshRecordings() {
    if (!needDesktop() || recordingsPending.current) return;
    recordingsPending.current = true;
    const revision = recordingsRevision.current;
    patch({ recordingsRefreshing: true, error: '', notice: '' });
    try {
      const { recordings, recordingsFolder } = await bridge.refreshRecordings();
      patch({ recordings, recordingsFolder, notice: 'Gameplays refreshed.' }, revision);
    } catch (error) {
      fail(error);
    } finally {
      recordingsPending.current = false;
      patch({ recordingsRefreshing: false });
    }
  }

  async function removeRecordings(ids, multiple) {
    if (!needDesktop() || recordingsPending.current || !ids?.length) return;
    recordingsPending.current = true;
    const revision = recordingsRevision.current;
    patch({ deletingRecordingIds: [...ids], error: '', notice: '' });
    try {
      if (!multiple) {
        const result = await bridge.deleteRecording(ids[0]);
        if (result.deleted)
          patch({ notice: result.warning || 'Gameplay recording moved to the Recycle Bin.' });
        return result;
      }

      const result = await bridge.deleteRecordings(ids);
      if (Array.isArray(result.recordings)) patch({ recordings: result.recordings }, revision);
      if (!result.cancelled) patch(batchDeleteFeedback(result, 'gameplay recording'));
      return result;
    } catch (error) {
      fail(error);
    } finally {
      recordingsPending.current = false;
      patch({ deletingRecordingIds: [] });
    }
  }

  async function deleteClips(ids) {
    if (!needDesktop() || libraryPending.current || !ids?.length) return;
    libraryPending.current = true;
    patch({ deletingClipIds: [...ids], error: '', notice: '' });
    try {
      const result = await bridge.deleteClips(ids);
      if (Array.isArray(result.clips)) patch({ clips: result.clips });
      if (!result.cancelled) patch(batchDeleteFeedback(result, 'highlight'));
      return result;
    } catch (error) {
      fail(error);
    } finally {
      libraryPending.current = false;
      patch({ deletingClipIds: [] });
    }
  }

  async function deleteClip(id) {
    if (!needDesktop() || libraryPending.current) return;
    libraryPending.current = true;
    patch({ deletingClipId: id, deletingClipIds: [id], error: '', notice: '' });
    try {
      const result = await bridge.deleteClip(id);
      if (result.deleted)
        patch({ notice: result.warning || 'Highlight moved to the Recycle Bin.' });
      return result;
    } catch (error) {
      fail(error);
    } finally {
      libraryPending.current = false;
      patch({ deletingClipId: '', deletingClipIds: [] });
    }
  }

  function captureStartBlocked() {
    return (
      capture.current ||
      current.current.recording ||
      current.current.busy ||
      current.current.gameplayRecording ||
      current.current.sourcesBusy ||
      integrationPending.current ||
      current.current.cameraPreviewBusy ||
      quickCaptureBusy() ||
      pendingSettings.current
    );
  }

  async function startCapture(method) {
    const gameplay = method === 'beginGameplayCapture';
    if (!needDesktop() || captureStartBlocked() || (gameplay && automationPending.current)) return;
    const sourceId = selectedCaptureSource();
    if (!sourceId)
      return fail(
        new Error(
          current.current.sourceType === 'screen'
            ? 'Refresh the monitor list and select a monitor.'
            : 'Open the game, refresh the windows, and select your game window.',
        ),
      );
    const active = { stopping: false, startPromise: null, stopPromise: null };
    capture.current = active;
    stopCameraPreview();
    patch({
      busy: true,
      error: '',
      notice: '',
      ...(gameplay ? { gameplayRecording: true, gameplayStartedAt: null } : {}),
    });
    try {
      active.startPromise = bridge[method]({ sourceId });
      const result = await active.startPromise;
      if (capture.current === active && !active.stopping) patch({ ...result, busy: false });
    } catch (error) {
      if (!active.stopping && error.name !== 'AbortError') fail(error);
      if (capture.current === active && !active.stopping) {
        capture.current = null;
        patch({ busy: false, recording: false, gameplayRecording: false, gameplayStartedAt: null });
      }
    } finally {
      active.startPromise = null;
    }
  }

  async function startQuickCapture() {
    if (!needDesktop() || captureStartBlocked() || automationPending.current) return;
    const sourceId = selectedCaptureSource();
    if (!sourceId) return;
    const requests = quickRequests.current;
    const revision = ++requests.revision;
    const operation = { cancelled: false };
    requests.starting = operation;
    stopCameraPreview();
    patch({ error: '', notice: '' });
    patchQuickCapture({ ...INITIAL_QUICK_CAPTURE, phase: 'starting' });
    try {
      const result = await bridge.startQuickCapture({ sourceId });
      if (revision === requests.revision) patchQuickCapture(result.quickCapture);
    } catch (error) {
      if (operation.cancelled) return;
      if (revision === requests.revision) {
        patchQuickCapture({
          ...INITIAL_QUICK_CAPTURE,
          phase: 'error',
          error: error.message || String(error),
        });
      } else if (current.current.quickCapture.phase !== 'error') {
        fail(error);
      }
    } finally {
      requests.starting = null;
    }
  }

  async function cancelQuickCapture() {
    if (!needDesktop() || !isQuickCaptureActive(current.current.quickCapture)) return;
    const requests = quickRequests.current;
    if (requests.cancelling) return;
    const revision = ++requests.revision;
    requests.cancelling = true;
    if (requests.starting) requests.starting.cancelled = true;
    patch({ quickCaptureCancelling: true });
    try {
      const result = await bridge.cancelQuickCapture();
      if (revision === requests.revision) patchQuickCapture(result.quickCapture);
    } catch (error) {
      fail(error);
    } finally {
      requests.cancelling = false;
      patch({ quickCaptureCancelling: false });
    }
  }

  return {
    state,
    actions: {
      setGame: (game) => saveSettings({ game }),
      refreshIntegration: () => integrationTask('refreshIntegration'),
      installIntegration: () => integrationTask('installIntegration'),
      selectGameExecutable: () => integrationTask('selectGameExecutable'),
      refreshSources,
      selectSourceType,
      selectSource: (sourceId) => {
        const { recording, busy, settingsBusy, sources } = current.current;
        if (
          !recording &&
          !busy &&
          !quickCaptureBusy() &&
          !settingsBusy &&
          (!sourceId || sources.some((source) => source.id === sourceId))
        )
          patch({ sourceId });
      },
      setMicEnabled: (micEnabled) => saveSettings({ micEnabled }),
      setMicDeviceId: (micDeviceId) => saveSettings({ micDeviceId }),
      setMicEchoCancellation: (micEchoCancellation) => saveSettings({ micEchoCancellation }),
      setMicNoiseSuppression: (micNoiseSuppression) => saveSettings({ micNoiseSuppression }),
      setMicVolume: (micVolume) => saveSettings({ micVolume }),
      setSystemAudioVolume: (systemAudioVolume) => saveSettings({ systemAudioVolume }),
      refreshMicrophones: refreshCameras,
      setSystemAudioEnabled: (systemAudioEnabled) => saveSettings({ systemAudioEnabled }),
      setOverlayEnabled: (overlayEnabled) => saveSettings({ overlayEnabled }),
      setStartWithWindows: (startWithWindows) => saveSettings({ startWithWindows }),
      setAutoCaptureEnabled: async (autoCaptureEnabled) => {
        if (autoCaptureEnabled) stopCameraPreview();
        await saveSettings({ autoCaptureEnabled });
      },
      resumeAutomation: () => automationTask('resumeAutomation'),
      pauseAutomation: () => automationTask('pauseAutomation'),
      setTiming: (timing) => saveSettings(timing),
      start: () => startCapture('beginCapture'),
      startGameplay: bridge?.beginGameplayCapture
        ? () => startCapture('beginGameplayCapture')
        : null,
      stop,
      startQuickCapture,
      cancelQuickCapture,
      setFps: (fps) => saveSettings({ fps }),
      setVideoResolution: (videoResolution) => saveSettings({ videoResolution }),
      setVideoEncoder: (videoEncoder) => saveSettings({ videoEncoder }),
      setExportTiming: (exportTiming) => saveSettings({ exportTiming }),
      setPreviewEnabled: (enabled) => bridge?.setCapturePreviewEnabled(Boolean(enabled)),
      setWebcamEnabled: async (webcamEnabled) => {
        if (!webcamEnabled) stopCameraPreview();
        await saveSettings({ webcamEnabled });
      },
      setWebcamDeviceId: async (webcamDeviceId) => {
        stopCameraPreview();
        await saveSettings({ webcamDeviceId });
      },
      setWebcamQuality: async (webcamQuality) => {
        stopCameraPreview();
        await saveSettings({ webcamQuality });
      },
      setWebcamPosition: (webcamPosition) => saveSettings({ webcamPosition }),
      setWebcamSize: (webcamSize) => saveSettings({ webcamSize }),
      setWebcamMirror: (webcamMirror) => saveSettings({ webcamMirror }),
      refreshCameras,
      refreshSystemAudioDevices,
      setSystemAudioDeviceKey: (systemAudioDeviceKey) => {
        const device = current.current.systemAudioDevices.find(
          (item) => item.key === systemAudioDeviceKey,
        );
        return saveSettings({
          systemAudioDeviceKey,
          systemAudioDeviceName: device?.name || '',
        });
      },
      startCameraPreview,
      stopCameraPreview,
      saveHighlight: async () => {
        if (!needDesktop() || quickCaptureBusy()) return;
        const deferred =
          current.current.gameplayRecording || current.current.exportTiming === 'after-capture';
        try {
          await bridge.triggerHighlight();
          patch({
            notice: deferred
              ? 'Play marked. Stop capture to export your highlights.'
              : 'Play marked. The clip will be saved after the post-play recording period.',
          });
        } catch (error) {
          fail(error);
        }
      },
      deleteClip,
      deleteClips,
      refreshClips,
      refreshRecordings: bridge?.refreshRecordings ? refreshRecordings : null,
      deleteRecording: bridge?.deleteRecording ? (id) => removeRecordings([id], false) : null,
      deleteRecordings: bridge?.deleteRecordings ? (ids) => removeRecordings(ids, true) : null,
      openClipsFolder: async () => {
        if (needDesktop())
          try {
            await bridge.openClipsFolder();
          } catch (error) {
            fail(error);
          }
      },
      openRecordingsFolder: bridge?.openRecordingsFolder
        ? async () => {
            try {
              await bridge.openRecordingsFolder();
            } catch (error) {
              fail(error);
            }
          }
        : null,
      getClipPlaybackUrl: bridge?.getClipPlaybackUrl ? getClipPlaybackUrl : null,
      openClipExternally: bridge?.openClip ? openClipExternally : null,
      revealClip: bridge?.revealClip ? (id) => bridge.revealClip(id) : null,
      exportGsiConfig: async () => {
        const game = current.current.game;
        if (!isIntegratedGame(game) || !needDesktop()) return;
        try {
          const result = await bridge.exportGsiConfig();
          if (!result.canceled && current.current.game === game)
            patch({
              notice: `Configuration exported. Place the file in ${result.configPath} inside the game folder and restart the game.${result.launchOption ? ` In Steam, add ${result.launchOption} to the launch options.` : ''}`,
            });
        } catch (error) {
          if (current.current.game === game) fail(error);
        }
      },
      dismissError: () => patch({ error: '', notice: '' }),
    },
  };
}
