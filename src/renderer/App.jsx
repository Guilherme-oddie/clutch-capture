import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AppWindow,
  ArrowDownToLine,
  ArrowUpRight,
  AudioLines,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Download,
  ExternalLink,
  Film,
  FlaskConical,
  FolderOpen,
  Gamepad2,
  Keyboard,
  LayoutDashboard,
  LoaderCircle,
  Mic,
  Monitor,
  Play,
  Radio,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Video,
  Volume2,
  X,
} from 'lucide-react';
import './styles.css';
import { CapturePreview } from './CapturePreview.jsx';
import { ClipPlayer } from './ClipPlayer.jsx';
import { CAPTURE_PREVIEW_FPS } from '../core/capture-preview.js';
import { describeGameDetection } from './gsi-status.js';
import { IntegrationStatus } from './IntegrationStatus.jsx';
import { INTEGRATION_TIMEOUT_MS } from '../core/integration-status.js';
import { isIntegratedGame } from '../core/settings.js';
import { INITIAL_QUICK_CAPTURE, isQuickCaptureActive, isScreenSource } from './use-controller.js';

const gameNames = { dota2: 'Dota 2', cs2: 'Counter-Strike 2', other: 'Other games' };
const pageNames = {
  capture: 'Overview',
  recordings: 'Gameplays',
  library: 'My highlights',
  settings: 'Settings',
};
const gameFolders = {
  dota2: 'Steam\\steamapps\\common\\dota 2 beta\\game\\dota\\cfg\\gamestate_integration',
  cs2: 'Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg',
};

function GameMark({ game, small = false }) {
  return (
    <span className={`game-mark ${game} ${small ? 'small' : ''}`} aria-hidden="true">
      {game === 'dota2' ? (
        <svg viewBox="0 0 36 36" fill="currentColor">
          <path d="m4 3 27 2 2 28L3 31Zm5 5 16 20 5 1L15 9Zm-1 6 1 12 9 2Zm13-4 7 9-1-10Z" />
        </svg>
      ) : game === 'cs2' ? (
        <span>
          CS<span className="cs-number">2</span>
        </span>
      ) : (
        <Gamepad2 />
      )}
    </span>
  );
}

function Switch({ checked, onChange, label, disabled = false }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`toggle ${checked ? 'on' : ''}`}
    >
      <span />
    </button>
  );
}

function formatTime(value = 0) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
  const remainder = String(seconds % 60).padStart(2, '0');
  return hours ? `${hours}:${minutes}:${remainder}` : `${minutes}:${remainder}`;
}

function GameplayTimer({ startedAt, finishing }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!startedAt || finishing) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt, finishing]);
  const elapsed = startedAt ? (now - startedAt) / 1000 : 0;
  return (
    <>
      <strong>{formatTime(elapsed)}</strong>
      <p>Gameplay duration</p>
    </>
  );
}

function dateLabel(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return 'Now';
  return date.toLocaleString('en-US', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function adjacentClipIds(selection, clips) {
  if (!selection?.orderedIds?.length) return {};
  const availableIds = new Set(clips.map((clip) => clip.id));
  const playbackOrder = selection.orderedIds.filter((id) => availableIds.has(id));
  const index = playbackOrder.indexOf(selection.id);
  if (index < 0) return {};
  return { previousClipId: playbackOrder[index - 1], nextClipId: playbackOrder[index + 1] };
}

function ClipCard({
  clip,
  kind = 'highlight',
  onOpen,
  onDelete,
  deleting = false,
  disabled = false,
  selected = false,
  onSelect,
}) {
  const windowTitle =
    clip.game === 'other' && typeof clip.gameTitle === 'string'
      ? clip.gameTitle.trim().slice(0, 200)
      : '';
  const gameLabel = windowTitle || gameNames[clip.game] || 'Game';
  const itemName = kind === 'recording' ? 'gameplay recording' : 'highlight';
  const itemLabel = clip.label ? `${itemName} ${clip.label}` : itemName;
  return (
    <article
      className={`clip-card ${selected ? 'is-selected' : ''}`}
      data-clip-id={clip.id}
      aria-busy={deleting}
    >
      {onSelect && (
        <label className={`clip-select ${disabled ? 'is-disabled' : ''}`}>
          <input
            type="checkbox"
            checked={selected}
            disabled={disabled}
            onChange={() => onSelect(clip.id)}
            aria-label={`Select ${itemLabel} from ${dateLabel(clip.createdAt)}`}
          />
          <span>{selected ? 'Selected' : 'Select'}</span>
        </label>
      )}
      <button
        className="clip-open"
        disabled={disabled || deleting}
        onClick={() => onOpen(clip.id)}
        aria-haspopup="dialog"
      >
        <div className={`clip-cover ${clip.game}`}>
          <GameMark game={clip.game} />
          <span className="clip-play">
            <Play size={18} fill="currentColor" />
          </span>
          <span className="clip-duration">{formatTime(clip.durationSeconds)}</span>
        </div>
        <div className="clip-details">
          <strong>
            {clip.label || (kind === 'recording' ? 'Gameplay recording' : 'Highlight')}
          </strong>
          <ChevronRight size={16} />
          <span title={gameLabel}>
            {gameLabel} · {dateLabel(clip.createdAt)}
          </span>
          {clip.interrupted && <span className="clip-recovered">Recovered recording</span>}
        </div>
      </button>
      {onDelete && (
        <button
          className="clip-delete"
          disabled={disabled || deleting}
          onClick={() => onDelete(clip.id)}
          aria-label={`Delete ${itemLabel}`}
        >
          {deleting ? <LoaderCircle size={13} className="spin" /> : <Trash2 size={13} />}
          {deleting ? 'Deleting…' : 'Delete'}
        </button>
      )}
    </article>
  );
}

function useLibrarySelection(clips) {
  const [selection, setSelection] = useState([]);
  useEffect(() => {
    const available = new Set(clips.map((clip) => clip.id));
    setSelection((previous) => {
      const remaining = previous.filter((id) => available.has(id));
      return remaining.length === previous.length ? previous : remaining;
    });
  }, [clips]);
  return [selection, setSelection];
}

function MediaLibrary({
  kind,
  clips,
  refreshing,
  pendingDeleteIds,
  selection,
  setSelection,
  onRefresh,
  onDelete,
  onDeleteMany,
  onOpen,
  onGoToCapture,
}) {
  const gameplay = kind === 'recording';
  const busy = refreshing || pendingDeleteIds.size > 0;
  const availableIds = new Set(clips.map((clip) => clip.id));
  const selectedIds = selection.filter((id) => availableIds.has(id));
  const selectedIdSet = new Set(selectedIds);
  const refreshLabel = gameplay ? 'Refresh recordings' : 'Refresh library';
  const savedItem = gameplay ? 'recording' : 'moment';
  const EmptyIcon = gameplay ? Video : Film;

  function toggleSelection(id) {
    if (busy || !availableIds.has(id)) return;
    setSelection((previous) =>
      previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id],
    );
  }

  return (
    <section
      className="library-panel panel"
      aria-label={gameplay ? 'Saved gameplay recordings' : 'Saved highlights'}
      aria-busy={busy}
    >
      <div className="section-heading">
        <div>
          {!gameplay && <h2>Library</h2>}
          <p>
            {clips.length} saved {savedItem}
            {clips.length === 1 ? '' : 's'}
            {gameplay ? '' : ' on your computer'}
          </p>
        </div>
        <div className="library-heading-actions">
          {!gameplay && <span className="section-badge">All games</span>}
          <button
            className="button library-refresh-button"
            disabled={busy || !onRefresh}
            onClick={onRefresh}
            aria-label={refreshLabel}
            title="Check the videos saved in the folder"
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
            {refreshing ? 'Refreshing…' : refreshLabel}
          </button>
        </div>
      </div>
      {clips.length ? (
        <>
          <div
            className="library-selection-bar"
            role="group"
            aria-label={gameplay ? 'Gameplay recording selection' : 'Highlight selection'}
          >
            <div className="library-selection-actions">
              <button
                className="text-button"
                disabled={busy || selectedIds.length === clips.length}
                onClick={() => setSelection(clips.map((clip) => clip.id))}
              >
                Select all
              </button>
              <button
                className="text-button"
                disabled={busy || !selectedIds.length}
                onClick={() => setSelection([])}
              >
                Clear selection
              </button>
            </div>
            <span className="library-selection-count" role="status">
              {selectedIds.length} selected
            </span>
            <button
              className="button library-delete-selected"
              disabled={busy || !selectedIds.length || !onDeleteMany}
              onClick={() => onDeleteMany(selectedIds)}
            >
              {pendingDeleteIds.size ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <Trash2 size={14} />
              )}
              Delete selected ({selectedIds.length})
            </button>
          </div>
          <div className="clips-grid">
            {clips.map((clip) => (
              <ClipCard
                key={clip.id}
                clip={clip}
                kind={kind}
                onOpen={onOpen}
                onDelete={onDelete}
                deleting={pendingDeleteIds.has(clip.id)}
                disabled={busy}
                selected={selectedIdSet.has(clip.id)}
                onSelect={toggleSelection}
              />
            ))}
          </div>
        </>
      ) : (
        <div className="library-empty">
          <span className="empty-icon">
            <EmptyIcon size={32} />
          </span>
          <h3>{gameplay ? 'No gameplay recordings yet' : 'Your collection starts with a play'}</h3>
          {gameplay ? (
            <p>Choose Record gameplay in Overview to save a full session.</p>
          ) : (
            <p>
              Start capture and save your first highlight.
              <br />
              Your videos will appear here, ready to watch.
            </p>
          )}
          <button className="button primary" onClick={onGoToCapture}>
            <Video size={17} /> Go to capture
          </button>
        </div>
      )}
    </section>
  );
}

function QuickCaptureControls({
  test,
  disabled,
  hasSource,
  sourceLabel,
  recording,
  cancelling,
  onStart,
  onCancel,
  onReview,
}) {
  const { phase, durationSeconds, elapsedSeconds, error } = test;
  const canCancel = phase === 'starting' || phase === 'recording';
  const status = {
    idle: recording
      ? 'Stop capture before running a quick test.'
      : hasSource
        ? `Record a ${durationSeconds}-second sample with your current capture settings.`
        : `Select a ${sourceLabel} to run a quick capture test.`,
    starting: `Preparing the selected ${sourceLabel}…`,
    recording: 'Recording the test clip…',
    finishing: 'Preparing the test video…',
    ready: 'Preview the test clip here. Test clips stay outside your highlights.',
    error: error || `The test could not finish. Select the ${sourceLabel} and try again.`,
  };

  return (
    <div className="quick-capture">
      <div className="quick-capture-copy">
        <p role={phase === 'error' && !cancelling ? 'alert' : 'status'}>
          {cancelling ? 'Cancelling the test…' : status[phase]}
        </p>
        {(phase === 'recording' || phase === 'finishing') && (
          <div className="quick-capture-progress">
            <progress
              value={elapsedSeconds}
              max={durationSeconds}
              aria-label="Test recording progress"
            />
            <span aria-hidden="true">
              {Math.floor(elapsedSeconds)} / {durationSeconds}s
            </span>
          </div>
        )}
      </div>
      <div className="quick-capture-actions">
        {phase === 'ready' && test.clipId && (
          <button className="button" onClick={onReview} aria-haspopup="dialog">
            <Play size={15} /> Watch test clip
          </button>
        )}
        {canCancel ? (
          <button className="button" onClick={onCancel} disabled={cancelling}>
            <X size={15} /> Cancel test
          </button>
        ) : (
          <button className="button" onClick={onStart} disabled={disabled}>
            <FlaskConical size={15} /> Quick capture test
          </button>
        )}
      </div>
    </div>
  );
}

function AudioSettings({ state, actions }) {
  const {
    recording,
    busy,
    settingsBusy,
    micEnabled = true,
    systemAudioEnabled = true,
    micDeviceId = '',
    microphones = [],
    micEchoCancellation = true,
    micNoiseSuppression = true,
    micVolume = 80,
    systemAudioVolume = 80,
    systemAudioDeviceKey = '',
    systemAudioDeviceName = '',
    systemAudioDevices = [],
    systemAudioDevicesBusy = false,
    captureDiagnostics,
  } = state;
  const locked = recording || busy || settingsBusy;
  const volumeControl = (id, label, value, onChange, enabled, source) => (
    <div className="camera-size-control audio-volume-control">
      <div className="field-label-row">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        <output htmlFor={id}>{value}%</output>
      </div>
      <input
        id={id}
        type="range"
        min="0"
        max="100"
        step="5"
        value={value}
        disabled={locked || !enabled}
        onChange={(event) => onChange?.(Number(event.target.value))}
        style={{ '--range-progress': `${value}%` }}
      />
      {recording && enabled && (
        <meter
          className="audio-source-meter"
          min="0"
          max="1"
          high="0.9"
          optimum="0.5"
          value={captureDiagnostics?.audio?.[source] || 0}
          aria-label={`Level of ${label.toLowerCase()}`}
        />
      )}
    </div>
  );
  return (
    <div className="settings-group audio-group">
      <label className="field-label">CLIP AUDIO</label>
      <div className="setting-row">
        <span className="setting-row-icon">
          <Volume2 size={17} />
        </span>
        <div>
          <strong>Computer audio</strong>
          <span>Game, Discord, and other sounds</span>
        </div>
        <Switch
          checked={systemAudioEnabled}
          onChange={actions.setSystemAudioEnabled}
          label="Capture all computer audio"
          disabled={locked}
        />
      </div>
      {systemAudioEnabled && (
        <div className="microphone-controls">
          <div className="field-label-row">
            <label className="field-label" htmlFor="system-audio-device">
              PC AUDIO OUTPUT
            </label>
            <button
              className="text-button"
              disabled={locked || systemAudioDevicesBusy}
              onClick={actions.refreshSystemAudioDevices}
              aria-label="Refresh audio outputs"
            >
              <RefreshCw size={13} className={systemAudioDevicesBusy ? 'spin' : ''} />
              Refresh
            </button>
          </div>
          <div className="select-wrap">
            <Volume2 size={16} />
            <select
              id="system-audio-device"
              value={systemAudioDeviceKey}
              disabled={locked || systemAudioDevicesBusy}
              onChange={(event) => actions.setSystemAudioDeviceKey?.(event.target.value)}
            >
              <option value="">Default Windows output · automatic</option>
              {systemAudioDeviceKey &&
                !systemAudioDevices.some((device) => device.key === systemAudioDeviceKey) && (
                  <option value={systemAudioDeviceKey}>
                    {systemAudioDeviceName || 'Selected output'} · unavailable
                  </option>
                )}
              {systemAudioDevices.map((device, index) => (
                <option
                  key={`${device.key}:${index}`}
                  value={device.key}
                  disabled={device.available === false}
                >
                  {device.name}
                  {device.available === false ? ' · duplicate name' : ''}
                  {device.isDefault ? ' · default' : ''}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </div>
          <p className="field-help">
            Records sounds sent to the selected output. Your microphone remains separate.
          </p>
          {captureDiagnostics?.systemAudioDeviceName && (
            <p className="field-help">In use: {captureDiagnostics.systemAudioDeviceName}</p>
          )}
        </div>
      )}
      {systemAudioEnabled &&
        volumeControl(
          'system-volume',
          'PC VOLUME',
          systemAudioVolume,
          actions.setSystemAudioVolume,
          systemAudioEnabled,
          'system',
        )}
      <div className="setting-row audio-microphone-row">
        <span className="setting-row-icon">
          <Mic size={17} />
        </span>
        <div>
          <strong>Your microphone</strong>
          <span>Your reaction matters too</span>
        </div>
        <Switch
          checked={micEnabled}
          onChange={actions.setMicEnabled}
          label="Capture microphone"
          disabled={locked}
        />
      </div>
      {micEnabled && (
        <div className="microphone-controls">
          <div className="field-label-row">
            <label className="field-label" htmlFor="microphone-device">
              MICROPHONE
            </label>
            <button
              className="text-button"
              disabled={locked}
              onClick={actions.refreshMicrophones}
              aria-label="Refresh microphones"
            >
              <RefreshCw size={13} />
              Refresh
            </button>
          </div>
          <div className="select-wrap">
            <Mic size={16} />
            <select
              id="microphone-device"
              value={micDeviceId}
              disabled={locked}
              onChange={(event) => actions.setMicDeviceId?.(event.target.value)}
            >
              <option value="">Default Windows microphone</option>
              {micDeviceId && !microphones.some((mic) => mic.deviceId === micDeviceId) && (
                <option value={micDeviceId}>Selected microphone unavailable</option>
              )}
              {microphones.map((mic) => (
                <option key={mic.deviceId} value={mic.deviceId}>
                  {mic.label}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </div>
          {captureDiagnostics?.microphoneName && (
            <p className="field-help">In use: {captureDiagnostics.microphoneName}</p>
          )}
          {volumeControl(
            'microphone-volume',
            'MICROPHONE VOLUME',
            micVolume,
            actions.setMicVolume,
            micEnabled,
            'microphone',
          )}
          <div className="setting-row">
            <div>
              <strong>Reduce echo</strong>
              <span>Processes the microphone only</span>
            </div>
            <Switch
              checked={micEchoCancellation}
              onChange={actions.setMicEchoCancellation}
              label="Reduce microphone echo"
              disabled={locked}
            />
          </div>
          <div className="setting-row">
            <div>
              <strong>Reduce noise</strong>
              <span>Keyboard and background sounds</span>
            </div>
            <Switch
              checked={micNoiseSuppression}
              onChange={actions.setMicNoiseSuppression}
              label="Reduce microphone noise"
              disabled={locked}
            />
          </div>
          <p className="field-help">
            Use headphones and select your headset microphone. If the game audio echoes, test a clip
            with the microphone off to identify the source.
          </p>
        </div>
      )}
    </div>
  );
}

function CameraSettings({ state, actions }) {
  const {
    recording = false,
    busy = false,
    webcamEnabled = false,
    webcamDeviceId = '',
    webcamQuality = 'smooth',
    cameraInfo = null,
    captureDiagnostics = null,
    webcamPosition = 'bottom-right',
    webcamSize = 22,
    webcamMirror = true,
    cameras = [],
    cameraPreviewStream = null,
    cameraPreviewBusy = false,
    cameraPreviewActive = false,
    settingsBusy = false,
  } = state;
  const cameraVideoRef = useRef(null);
  const locked = recording || busy || cameraPreviewBusy || settingsBusy;
  const previewOpen = Boolean(cameraPreviewActive || cameraPreviewStream);
  const positions = [
    { value: 'top-left', label: 'Top left' },
    { value: 'top-right', label: 'Top right' },
    { value: 'bottom-left', label: 'Bottom left' },
    { value: 'bottom-right', label: 'Bottom right' },
  ];

  useEffect(() => () => actions.stopCameraPreview?.(), []);

  useEffect(() => {
    const video = cameraVideoRef.current;
    if (!video) return;
    video.srcObject = cameraPreviewStream;
    if (cameraPreviewStream) video.play().catch(() => {});
    return () => {
      video.srcObject = null;
    };
  }, [cameraPreviewStream, recording, webcamEnabled]);

  return (
    <div className="settings-group camera-group">
      <label className="field-label">YOUR REACTION IN THE HIGHLIGHT</label>
      <div className="setting-row">
        <span className="setting-row-icon">
          <Camera size={17} />
        </span>
        <div>
          <strong>Camera in video</strong>
          <span>Optional, your way</span>
        </div>
        <Switch
          checked={webcamEnabled}
          onChange={(enabled) => actions.setWebcamEnabled?.(enabled)}
          label="Include camera in video"
          disabled={locked || !actions.setWebcamEnabled}
        />
      </div>
      <p className="field-help camera-privacy">
        Your camera appears in the MP4 file. It only turns on when you test it or start capture.
      </p>
      {(webcamEnabled || previewOpen) && (
        <div className="camera-controls">
          <div className="field-label-row">
            <label className="field-label" htmlFor="camera-device">
              CAMERA
            </label>
            <button
              className="icon-button"
              disabled={locked || !webcamEnabled || !actions.refreshCameras}
              onClick={() => actions.refreshCameras?.()}
              aria-label="Refresh cameras"
              title="Refresh cameras"
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="select-wrap">
            <Camera size={16} />
            <select
              id="camera-device"
              value={webcamDeviceId}
              disabled={locked || !webcamEnabled || !actions.setWebcamDeviceId}
              onChange={(event) => actions.setWebcamDeviceId?.(event.target.value)}
            >
              <option value="">Default Windows camera</option>
              {webcamDeviceId && !cameras.some((camera) => camera.deviceId === webcamDeviceId) && (
                <option value={webcamDeviceId}>Selected camera unavailable</option>
              )}
              {cameras.map((camera, index) => (
                <option key={camera.deviceId} value={camera.deviceId}>
                  {camera.label || `Camera ${index + 1}`}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </div>
          <div className="camera-size-control">
            <label className="field-label" htmlFor="camera-quality">
              CAMERA MODE
            </label>
            <div className="select-wrap">
              <Camera size={16} />
              <select
                id="camera-quality"
                value={webcamQuality}
                disabled={locked}
                onChange={(event) => actions.setWebcamQuality?.(event.target.value)}
              >
                <option value="smooth">Smooth · up to 640 × 480 / 30 FPS</option>
                <option value="hd">HD · up to 1280 × 720 / 30 FPS</option>
              </select>
              <ChevronDown size={14} />
            </div>
            <p className="field-help">
              Smooth mode reduces camera processing while keeping the same framing in your video.
            </p>
            {cameraInfo && (
              <p className="field-help">
                Camera: {cameraInfo.width} × {cameraInfo.height} ·{' '}
                {Math.round(cameraInfo.frameRate || 0)} reported FPS
              </p>
            )}
            {captureDiagnostics?.video && (
              <p className="field-help">
                Captured: camera {Math.round(captureDiagnostics.video.cameraFPS || 0)} FPS · window{' '}
                {Math.round(captureDiagnostics.video.gameFPS || 0)} FPS
              </p>
            )}
          </div>
          <button
            className={`button camera-preview-button ${previewOpen ? 'preview-open' : ''}`}
            disabled={
              previewOpen
                ? !actions.stopCameraPreview
                : locked || !webcamEnabled || !actions.startCameraPreview
            }
            onClick={() =>
              previewOpen ? actions.stopCameraPreview?.() : actions.startCameraPreview?.()
            }
          >
            {cameraPreviewBusy && !previewOpen ? (
              <LoaderCircle size={14} className="spin" />
            ) : previewOpen ? (
              <X size={14} />
            ) : (
              <Camera size={14} />
            )}
            {previewOpen ? 'Close preview' : cameraPreviewBusy ? 'Opening camera…' : 'Test camera'}
          </button>
          {cameraPreviewStream && !recording && (
            <div className="camera-preview-frame">
              <video
                ref={cameraVideoRef}
                autoPlay
                muted
                playsInline
                className={webcamMirror ? 'mirrored' : ''}
                aria-label="Camera test preview"
              />
              <span className="camera-preview-label">
                <span className="status-dot" /> Camera preview
              </span>
            </div>
          )}
          {recording && (
            <p className="field-help camera-recording-note">
              During capture, check your framing in the main preview.
            </p>
          )}
          <fieldset className="camera-position-field">
            <legend className="field-label">POSITION IN VIDEO</legend>
            <div className="camera-position-grid">
              {positions.map((position) => (
                <button
                  key={position.value}
                  className={`camera-position-option ${webcamPosition === position.value ? 'selected' : ''}`}
                  disabled={locked || !webcamEnabled || !actions.setWebcamPosition}
                  onClick={() => actions.setWebcamPosition?.(position.value)}
                  aria-pressed={webcamPosition === position.value}
                  aria-label={`Camera position: ${position.label.toLowerCase()}`}
                >
                  <span className={`camera-position-map ${position.value}`} aria-hidden="true">
                    <span />
                  </span>
                  <span>{position.label}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <div className="camera-size-control">
            <div className="field-label-row">
              <label className="field-label" htmlFor="camera-size">
                CAMERA SIZE
              </label>
              <output htmlFor="camera-size">{webcamSize}%</output>
            </div>
            <input
              id="camera-size"
              type="range"
              min="10"
              max="35"
              step="1"
              value={webcamSize}
              disabled={locked || !webcamEnabled || !actions.setWebcamSize}
              onChange={(event) => actions.setWebcamSize?.(Number(event.target.value))}
              aria-valuetext={`${webcamSize}% of the video width`}
              style={{ '--range-progress': `${((webcamSize - 10) / 25) * 100}%` }}
            />
            <div className="camera-size-labels">
              <span>10%</span>
              <span>of the video width</span>
              <span>35%</span>
            </div>
          </div>
          <div className="setting-row camera-mirror-row">
            <div>
              <strong>Mirror camera</strong>
              <span>Match your preview</span>
            </div>
            <Switch
              checked={webcamMirror}
              onChange={(enabled) => actions.setWebcamMirror?.(enabled)}
              label="Mirror camera in video"
              disabled={locked || !webcamEnabled || !actions.setWebcamMirror}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function AutomationStatus({ state, actions, onOpenSettings }) {
  const { autoCaptureEnabled = false, autoCapture = {}, recording = false } = state;
  const phase = autoCapture.phase || 'disabled';
  const paused = autoCapture.paused || phase === 'paused';
  const game = gameNames[autoCapture.game];
  const labels = {
    disabled: 'Automatic starts are off',
    waiting: 'Watching for Dota 2 or Counter-Strike 2',
    starting: `Starting capture${game ? ` for ${game}` : ''}`,
    recording: `Recording${game ? ` ${game}` : ''}`,
    paused: 'Automatic capture is paused',
    ambiguous: 'More than one game window is open',
    retrying: 'Retrying automatic capture',
    error: 'Automatic capture needs attention',
    stopping: 'Finishing capture',
  };
  const details = {
    disabled: recording
      ? 'Your current capture continues. Stop capture when you are done.'
      : 'Enable automatic capture in Settings to start when either game opens.',
    waiting: 'Capture starts with your saved video, audio and camera preferences.',
    starting: 'Preparing your saved capture settings.',
    recording: 'Pause to stop capture and prevent another automatic start.',
    paused: 'Resume now, or reopen the game to allow another automatic start.',
    ambiguous: 'Close the other game window or select a window and start capture manually.',
    retrying: 'The app will try again while the game window is available.',
    error: 'Check the message below and your capture settings before resuming.',
    stopping: 'Saving pending highlights before capture ends.',
  };
  return (
    <section className={`automation-status panel phase-${phase}`} aria-label="Automatic capture">
      <Radio size={20} aria-hidden="true" />
      <div className="automation-copy">
        <h2>Automatic capture</h2>
        <div role="status" aria-live="polite">
          <strong>{labels[phase] || 'Waiting for automatic capture'}</strong>
          <p>
            {state.gameplayRecording
              ? 'Automatic starts wait while you record gameplay.'
              : details[phase] || 'Check your capture settings for more information.'}
          </p>
        </div>
        {autoCapture.error && (
          <p role="alert" className="automation-error">
            {autoCapture.error}
          </p>
        )}
      </div>
      {autoCaptureEnabled ? (
        <button
          className="button"
          disabled={
            state.automationBusy ||
            state.settingsBusy ||
            state.gameplayRecording ||
            isQuickCaptureActive(state.quickCapture || INITIAL_QUICK_CAPTURE) ||
            state.quickCaptureCancelling ||
            !(paused ? actions.resumeAutomation : actions.pauseAutomation)
          }
          onClick={paused ? actions.resumeAutomation : actions.pauseAutomation}
        >
          {state.automationBusy ? (
            <LoaderCircle size={15} className="spin" />
          ) : paused ? (
            <Play size={15} />
          ) : (
            <Square size={15} />
          )}
          {paused ? 'Resume automatic capture' : 'Pause and stop capture'}
        </button>
      ) : onOpenSettings ? (
        <button className="button" onClick={onOpenSettings}>
          <Settings2 size={15} /> Automation settings
        </button>
      ) : null}
    </section>
  );
}

function BackgroundSettings({ state, actions }) {
  const { startWithWindows = false, autoCaptureEnabled = false, startup = {} } = state;
  const integratedGame = isIntegratedGame(state.game);
  const locked = Boolean(state.settingsBusy || state.automationBusy);
  return (
    <section className="panel background-settings" aria-labelledby="background-capture-title">
      <div className="section-title">
        <Radio size={18} />
        <h2 id="background-capture-title">Background capture</h2>
      </div>
      <p className="background-help">
        Startup and automatic capture are separate options. Both are off until you enable them.
      </p>
      <div className="setting-row">
        <div>
          <strong>Start with Windows</strong>
          <span>Open Clutch Capture in the tray when you sign in.</span>
        </div>
        <Switch
          checked={startWithWindows}
          onChange={(enabled) => actions.setStartWithWindows?.(enabled)}
          label="Start with Windows"
          disabled={locked || !startup.supported || !actions.setStartWithWindows}
        />
      </div>
      <p className="startup-state">
        {startup.supported
          ? `Windows startup is ${startup.enabled ? 'enabled' : 'disabled'}.`
          : 'Windows startup is available in the packaged Windows app.'}
      </p>
      {startup.error && (
        <p className="automation-error" role="alert">
          {startup.error}
        </p>
      )}
      <div className="setting-row">
        <div>
          <strong>Start capture automatically</strong>
          <span>
            {integratedGame
              ? 'Detect Dota 2 or Counter-Strike 2 and capture the game window.'
              : 'Select Dota 2 or CS2 to use automatic capture.'}
          </span>
        </div>
        <Switch
          checked={autoCaptureEnabled}
          onChange={(enabled) => actions.setAutoCaptureEnabled?.(enabled)}
          label="Start capture automatically"
          disabled={locked || !integratedGame || !actions.setAutoCaptureEnabled}
        />
      </div>
      {integratedGame && (
        <>
          <p className="background-help">
            Automatic capture uses your saved video settings. Computer audio, microphone and webcam
            start only when enabled in your saved preferences.
          </p>
          <p className="background-help">
            Turning this off prevents new automatic starts. An active recording continues until you
            pause or stop capture.
          </p>
        </>
      )}
      <p className="background-tray-help">
        Closing the window with X keeps Clutch Capture in the tray. Choose Exit from the tray menu
        to stop capture and quit.
      </p>
    </section>
  );
}

export default function App({ controller }) {
  const { state, actions } = controller;
  const {
    game = 'dota2',
    recording: captureRecording = false,
    busy: captureBusy = false,
    gameplayRecording = false,
    gameplayStartedAt = null,
    recordings = [],
    recordingsRefreshing = false,
    recordingsFolder = '',
    deletingRecordingIds = [],
    quickCapture = INITIAL_QUICK_CAPTURE,
    quickCaptureCancelling = false,
    sourceType = 'window',
    sourceId = '',
    sources = [],
    sourcesBusy = false,
    sourceStatus = 'idle',
    micEnabled = true,
    systemAudioEnabled = true,
    overlayEnabled = false,
    preSeconds = 20,
    postSeconds = 10,
    fps = 60,
    videoResolution = '1080p',
    videoEncoder = 'auto',
    exportTiming = 'live',
    encoding = null,
    bufferSeconds = 0,
    pendingCount = 0,
    clips = [],
    clipsRefreshing = false,
    deletingClipIds = [],
    deletingClipId = '',
    events = [],
    error = '',
    notice = '',
    gsi = {},
  } = state;
  const [page, setPage] = useState('capture');
  const [showSetup, setShowSetup] = useState(false);
  const [selectedClipIds, setSelectedClipIds] = useLibrarySelection(clips);
  const [selectedRecordingIds, setSelectedRecordingIds] = useLibrarySelection(recordings);
  const [playerSelection, setPlayerSelection] = useState(null);
  const recentClipsGrid = useRef(null);
  const quickCaptureActive = isQuickCaptureActive(quickCapture);
  const recording = captureRecording && !quickCaptureActive;
  const hasCapture = recording || gameplayRecording;
  const recordingTest = quickCapture.phase === 'recording';
  const busy = captureBusy || quickCaptureActive || quickCaptureCancelling;
  const gameplayFinishing = gameplayRecording && gameplayStartedAt !== null && busy;
  const screenMode = game === 'other' && sourceType === 'screen';
  const sourceLabel = screenMode ? 'monitor' : 'game window';
  const selectedSource = sources.find((source) => source.id === sourceId);
  const hasSelectedSource = Boolean(
    sourceId && isScreenSource(sourceId) === screenMode && (!screenMode || selectedSource),
  );
  const canStartCapture = Boolean(
    hasSelectedSource && !sourcesBusy && !state.settingsBusy && !state.integrationBusy,
  );
  const sourceSettingsLocked = hasCapture || busy || state.settingsBusy || state.integrationBusy;
  const refreshSourceLabel = screenMode ? 'Refresh monitors' : 'Refresh windows';
  const showCaptureSettings = page === 'capture' || page === 'settings';
  const recordingsPage = page === 'recordings';
  const captureSettingsState =
    quickCaptureActive || quickCaptureCancelling ? { ...state, recording, busy } : state;
  const testClipId = quickCapture.phase === 'ready' ? quickCapture.clipId : null;
  const playerKind = playerSelection?.kind;
  const playableLibrary = playerKind === 'recording' ? recordings : clips;
  const playerClip =
    playerKind === 'test'
      ? playerSelection.id === testClipId && { id: testClipId, label: 'Test capture' }
      : playableLibrary.find((clip) => clip.id === playerSelection?.id);
  const { previousClipId, nextClipId } = adjacentClipIds(playerSelection, playableLibrary);
  const pendingDeleteIds = new Set(deletingClipIds);
  if (deletingClipId) pendingDeleteIds.add(deletingClipId);
  const libraryBusy = clipsRefreshing || pendingDeleteIds.size > 0;
  const integratedGame = isIntegratedGame(game);
  const currentClips = clips.filter((clip) => clip.game === game);
  const currentEvents = events.filter((event) => event.game === game);
  const gameDetection = describeGameDetection(gsi, recording);
  const detectionReady =
    gsi.connected && !gsi.rejectionReason && ['ready', 'baseline'].includes(gsi.detectionStatus);
  const signalAge = Number.isFinite(gsi.lastAcceptedAt) ? Date.now() - gsi.lastAcceptedAt : null;
  const connectedWithoutWindow =
    game === 'cs2' &&
    sourceStatus === 'empty' &&
    state.gameInstallation?.found &&
    gsi.listening &&
    !gsi.rejectionReason &&
    signalAge !== null &&
    signalAge >= 0 &&
    signalAge <= INTEGRATION_TIMEOUT_MS;
  const bufferPercent = Math.min(100, (bufferSeconds / Math.max(1, preSeconds)) * 100);
  const captureButtonLabel = gameplayRecording
    ? gameplayFinishing
      ? 'Saving gameplay…'
      : gameplayStartedAt === null
        ? 'Starting recording…'
        : 'Stop and save'
    : captureBusy && !quickCaptureActive && !quickCaptureCancelling
      ? pendingCount > 0
        ? 'Saving highlights…'
        : 'Preparing…'
      : recording
        ? 'Stop capture'
        : 'Start capture';

  useEffect(() => {
    if (playerSelection && !playerClip) setPlayerSelection(null);
  }, [playerSelection, playerClip]);

  useEffect(() => {
    void actions.setPreviewEnabled?.(page === 'capture');
    return () => {
      void actions.setPreviewEnabled?.(false);
    };
  }, [page]);

  function openClip(id, kind, orderedIds) {
    setPlayerSelection({ id, kind, orderedIds });
  }

  function openRecentClip(id) {
    const cards = recentClipsGrid.current?.querySelectorAll('[data-clip-id]') ?? [];
    const visibleIds = Array.from(cards)
      .filter((card) => card.getClientRects().length > 0)
      .map((card) => card.dataset.clipId);
    openClip(id, 'highlight', visibleIds);
  }

  function openLibraryClip(id) {
    const kind = recordingsPage ? 'recording' : 'highlight';
    const items = recordingsPage ? recordings : clips;
    openClip(
      id,
      kind,
      items.map((clip) => clip.id),
    );
  }

  function navigateToClip(id) {
    setPlayerSelection((selection) =>
      selection === playerSelection ? { ...selection, id } : selection,
    );
  }

  function openSetup() {
    setPage('capture');
    setShowSetup((value) => !value);
  }

  const setupPanel = integratedGame && (
    <section className="setup-panel">
      <div className="setup-title">
        <span className="icon-box">
          <Gamepad2 size={20} />
        </span>
        <div>
          <h3>Connect game events for {gameNames[game]}</h3>
          <p>A quick setup to recognize your plays.</p>
        </div>
      </div>
      <ol className="setup-steps">
        <li>
          <span>1</span>
          <div>
            <strong>Install the integration from the app</strong>
            <p>
              In the Integration panel, click Connect game or Repair configuration. The app searches
              your Steam libraries and installs the file in the correct folder. If your game is not
              found, locate its executable. You can also export and copy the file manually.
            </p>
            <code>{gameFolders[game]}</code>
          </div>
        </li>
        {game === 'dota2' && (
          <li>
            <span>2</span>
            <div>
              <strong>Enable the integration in Steam</strong>
              <p>
                In Dota 2 → Properties → Launch Options, add <code>-gamestateintegration</code>.
              </p>
            </div>
          </li>
        )}
        <li>
          <span>{game === 'dota2' ? '3' : '2'}</span>
          <div>
            <strong>Open the game and join a match</strong>
            <p>
              After installation, restart the game. The panel confirms the integration when it
              receives authenticated data and the player's kills. Start capture to save multikills.
            </p>
          </div>
        </li>
      </ol>
      <div className="setup-footer">
        <span>
          <ShieldCheck size={14} /> Local game integration
        </span>
        <button className="button secondary small-button" onClick={actions.exportGsiConfig}>
          <Download size={15} /> Export configuration
        </button>
      </div>
      {gsi.error && <p className="setup-result">{gsi.error}</p>}
    </section>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            setPage('capture');
          }}
          aria-label="Clutch Capture home"
        >
          <span className="brand-icon">
            <Video size={24} strokeWidth={2.6} />
          </span>
          <span>
            clutch<span className="brand-subtitle">CAPTURE</span>
          </span>
        </a>
        <div className="workspace-label">YOUR STUDIO</div>
        <nav className="primary-nav" aria-label="Main navigation">
          <button className={page === 'capture' ? 'active' : ''} onClick={() => setPage('capture')}>
            <LayoutDashboard size={19} /> Overview <span className="nav-active-dot" />
          </button>
          <button
            className={page === 'recordings' ? 'active' : ''}
            onClick={() => setPage('recordings')}
            aria-current={page === 'recordings' ? 'page' : undefined}
            title="Gameplays"
          >
            <Video size={19} /> Gameplays <span className="nav-count">{recordings.length}</span>
          </button>
          <button className={page === 'library' ? 'active' : ''} onClick={() => setPage('library')}>
            <Film size={19} /> My highlights <span className="nav-count">{clips.length}</span>
          </button>
          <button
            className={page === 'settings' ? 'active' : ''}
            onClick={() => setPage('settings')}
          >
            <Settings2 size={19} /> Settings
          </button>
        </nav>
        <div className="sidebar-shortcut">
          <span className="shortcut-icon">
            <Keyboard size={19} />
          </span>
          <strong>
            Your play.
            <br />
            Your replay.
          </strong>
          <p>Save a moment anytime.</p>
          <div className="key-combination">
            <kbd>Ctrl</kbd>
            <span>+</span>
            <kbd>Shift</kbd>
            <span>+</span>
            <kbd>F8</kbd>
          </div>
        </div>
        <div className="sidebar-bottom">
          {integratedGame && (
            <button className="help-button" onClick={openSetup}>
              <CircleHelp size={18} /> Connect my game <ArrowUpRight size={15} />
            </button>
          )}
          <div className="local-status">
            <span className="status-dot" />
            <span>Made for your PC</span>
            <span className="release-tag">
              {state.appVersion ? `v${state.appVersion}` : 'DESKTOP'}
            </span>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">
            Your studio <ChevronRight size={14} />
            <span>{pageNames[page]}</span>
          </div>
          <span className="privacy-badge">
            <ShieldCheck size={14} /> Your clips stay on your PC
          </span>
        </header>
        <div className="page-content">
          <div className="page-heading">
            <div>
              {page !== 'recordings' && (
                <div className="eyebrow">
                  {page === 'capture'
                    ? 'FEWER DISTRACTIONS. MORE PLAYS.'
                    : page === 'library'
                      ? 'YOUR BEST MOMENTS'
                      : 'YOUR WAY'}
                </div>
              )}
              <h1 id="dashboard-view-title" tabIndex={-1}>
                {page === 'capture' ? (
                  <>
                    You play. We capture<span>.</span>
                  </>
                ) : page === 'library' ? (
                  <>
                    My highlights<span>.</span>
                  </>
                ) : page === 'recordings' ? (
                  <>
                    Gameplays<span>.</span>
                  </>
                ) : (
                  <>
                    Your setup, your pace<span>.</span>
                  </>
                )}
              </h1>
              <p>
                {page === 'capture'
                  ? 'Turn your best plays into moments worth keeping.'
                  : page === 'library'
                    ? 'Every play has a story. Relive yours here.'
                    : page === 'recordings'
                      ? 'Watch full gameplay sessions saved on your PC.'
                      : 'Set up your capture before the next match.'}
              </p>
            </div>
            <button
              className="button folder-button"
              onClick={
                page === 'recordings' ? actions.openRecordingsFolder : actions.openClipsFolder
              }
              disabled={page === 'recordings' && !actions.openRecordingsFolder}
              title={page === 'recordings' && recordingsFolder ? recordingsFolder : undefined}
            >
              <FolderOpen size={16} />
              <span>{page === 'recordings' ? 'Open recordings folder' : 'Open folder'}</span>
              <ArrowUpRight size={14} />
            </button>
          </div>

          {showCaptureSettings && integratedGame && (
            <IntegrationStatus
              state={captureSettingsState}
              actions={actions}
              onOpenSetup={openSetup}
            />
          )}
          {showCaptureSettings && integratedGame && (
            <AutomationStatus
              state={captureSettingsState}
              actions={actions}
              onOpenSettings={page === 'capture' ? () => setPage('settings') : null}
            />
          )}

          {error && (
            <div role="alert" className="message error-message">
              <CircleHelp size={17} />
              <span>{error}</span>
              <button aria-label="Dismiss error" onClick={actions.dismissError}>
                <X size={16} />
              </button>
            </div>
          )}
          {notice && (
            <div role="status" className="message notice-message">
              <Check size={17} />
              <span>{notice}</span>
            </div>
          )}

          {recordingsPage || page === 'library' ? (
            <MediaLibrary
              kind={recordingsPage ? 'recording' : 'highlight'}
              clips={recordingsPage ? recordings : clips}
              refreshing={recordingsPage ? recordingsRefreshing : clipsRefreshing}
              pendingDeleteIds={recordingsPage ? new Set(deletingRecordingIds) : pendingDeleteIds}
              selection={recordingsPage ? selectedRecordingIds : selectedClipIds}
              setSelection={recordingsPage ? setSelectedRecordingIds : setSelectedClipIds}
              onRefresh={recordingsPage ? actions.refreshRecordings : actions.refreshClips}
              onDelete={recordingsPage ? actions.deleteRecording : actions.deleteClip}
              onDeleteMany={recordingsPage ? actions.deleteRecordings : actions.deleteClips}
              onOpen={openLibraryClip}
              onGoToCapture={() => setPage('capture')}
            />
          ) : (
            <div className={`dashboard-grid ${page === 'settings' ? 'settings-layout' : ''}`}>
              <div className="main-column">
                {page === 'capture' && (
                  <>
                    <section className="preview-panel panel">
                      <div className="preview-heading">
                        <div className="section-title">
                          <Monitor size={17} />
                          <h2>Capture preview</h2>
                        </div>
                        <span
                          className={`capture-status ${recording || recordingTest ? 'is-live' : ''}`}
                        >
                          <span className="status-dot" />
                          {quickCaptureActive
                            ? 'Quick test'
                            : gameplayRecording
                              ? gameplayFinishing
                                ? 'Saving gameplay'
                                : recording
                                  ? 'Recording gameplay'
                                  : 'Preparing gameplay'
                              : recording
                                ? 'Capture active'
                                : 'Standby'}
                        </span>
                      </div>
                      <CapturePreview
                        recording={recording}
                        placeholder={
                          <div className="preview-idle">
                            <div className="preview-art">
                              <span className="orbit orbit-one" />
                              <span className="orbit orbit-two" />
                              <span className="focus-corner top-left" />
                              <span className="focus-corner top-right" />
                              <span className="focus-corner bottom-left" />
                              <span className="focus-corner bottom-right" />
                              <Video size={35} strokeWidth={1.5} />
                              <span className="art-spark">
                                <Sparkles size={15} />
                              </span>
                            </div>
                            <h3>
                              {quickCaptureActive
                                ? 'Testing capture'
                                : recording
                                  ? 'Capture active'
                                  : 'The next highlight is yours.'}
                            </h3>
                            <p>
                              {quickCaptureActive
                                ? 'Watch the test clip here when it is ready.'
                                : recording
                                  ? 'Capture continues while the preview is reduced to save resources.'
                                  : `Select a ${sourceLabel} and start capture.`}
                            </p>
                          </div>
                        }
                      >
                        <div className="preview-top-label">
                          <GameMark game={game} small />
                          <span>{gameNames[game]}</span>
                        </div>
                        <div className="preview-bottom-label">
                          <span
                            className={`preview-indicator ${recording || recordingTest ? 'active' : ''}`}
                          />
                          <span className="preview-source-name" title={selectedSource?.name}>
                            {recording || quickCaptureActive
                              ? selectedSource?.name ||
                                `Capturing ${isScreenSource(sourceId) ? 'monitor' : sourceLabel}`
                              : screenMode && selectedSource
                                ? selectedSource.name
                                : 'Waiting for capture to start'}
                          </span>
                          <span className="preview-audio">
                            <AudioLines size={15} />
                            {systemAudioEnabled && micEnabled
                              ? 'PC + Mic'
                              : systemAudioEnabled
                                ? 'PC audio'
                                : micEnabled
                                  ? 'Microphone'
                                  : 'No audio'}
                          </span>
                        </div>
                      </CapturePreview>
                      <div className="capture-controls">
                        <div className="buffer-indicator">
                          <span className="buffer-icon">
                            <Clock3 size={19} />
                          </span>
                          <div>
                            {gameplayRecording ? (
                              <GameplayTimer
                                startedAt={gameplayStartedAt}
                                finishing={gameplayFinishing}
                              />
                            ) : (
                              <>
                                <div>
                                  <strong>{formatTime(bufferSeconds)}</strong>
                                  <span> / {formatTime(preSeconds)}</span>
                                </div>
                                <p>
                                  {recording
                                    ? bufferSeconds >= preSeconds
                                      ? 'Buffer ready to save'
                                      : 'Preparing your replay'
                                    : 'Buffer available'}
                                </p>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="control-actions">
                          <button
                            className="button save-button"
                            onClick={actions.saveHighlight}
                            disabled={!recording || busy}
                            aria-label="Save highlight"
                            title="Save highlight (Ctrl+Shift+F8)"
                          >
                            <ArrowDownToLine size={17} />
                            <span>Save highlight</span>
                          </button>
                          {!gameplayRecording && (
                            <button
                              className="button"
                              disabled={
                                !actions.startGameplay ||
                                !canStartCapture ||
                                busy ||
                                recording ||
                                state.automationBusy ||
                                state.cameraPreviewBusy
                              }
                              onClick={actions.startGameplay}
                              title={
                                recording
                                  ? 'Stop capture before recording gameplay'
                                  : 'Save the full gameplay session'
                              }
                            >
                              <Video size={16} />
                              <span>Record gameplay</span>
                            </button>
                          )}
                          <button
                            className={`button ${hasCapture ? 'stop-button' : 'primary'}`}
                            disabled={busy || (!hasCapture && !canStartCapture)}
                            onClick={hasCapture ? actions.stop : actions.start}
                          >
                            {captureBusy && !quickCaptureActive && !quickCaptureCancelling ? (
                              <LoaderCircle className="spin" size={17} />
                            ) : hasCapture ? (
                              <Square size={14} fill="currentColor" />
                            ) : (
                              <span className="record-dot" />
                            )}
                            <span>{captureButtonLabel}</span>
                          </button>
                        </div>
                      </div>
                      {gameplayRecording ? (
                        <p className="gameplay-capture-status" role="status">
                          {gameplayFinishing
                            ? 'Saving gameplay and queued highlights. Keep Clutch Capture open.'
                            : pendingCount > 0
                              ? `${pendingCount} ${pendingCount === 1 ? 'highlight' : 'highlights'} queued. Stop and save to export.`
                              : 'Mark highlights with Ctrl+Shift+F8 or Save highlight. They export when you stop.'}
                        </p>
                      ) : (
                        exportTiming === 'after-capture' &&
                        pendingCount > 0 && (
                          <p className="field-help" role="status">
                            {busy
                              ? `Saving ${pendingCount} queued highlight${pendingCount === 1 ? '' : 's'}. Keep Clutch Capture open until saving finishes.`
                              : `${pendingCount} of 12 highlights queued. Stop capture to save them as videos.`}
                          </p>
                        )
                      )}
                      <div
                        className="buffer-progress"
                        role="progressbar"
                        aria-label="Replay buffer"
                        aria-valuenow={Math.round(bufferPercent)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <span style={{ width: `${bufferPercent}%` }} />
                      </div>
                      <QuickCaptureControls
                        test={quickCapture}
                        hasSource={hasSelectedSource}
                        sourceLabel={sourceLabel}
                        recording={recording}
                        cancelling={quickCaptureCancelling}
                        disabled={
                          !state.desktopReady ||
                          !actions.startQuickCapture ||
                          !hasSelectedSource ||
                          sourcesBusy ||
                          state.settingsBusy ||
                          state.integrationBusy ||
                          state.automationBusy ||
                          state.cameraPreviewBusy ||
                          recording ||
                          busy
                        }
                        onStart={actions.startQuickCapture}
                        onCancel={actions.cancelQuickCapture}
                        onReview={() => setPlayerSelection({ id: testClipId, kind: 'test' })}
                      />
                    </section>

                    <div className="stats-row">
                      <div className="stat-item">
                        <span className="stat-icon mint">
                          <Film size={18} />
                        </span>
                        <div>
                          <span>Saved highlights</span>
                          <strong>
                            {String(currentClips.length).padStart(2, '0')}
                            <small>{integratedGame ? 'in this game' : 'from other games'}</small>
                          </strong>
                        </div>
                      </div>
                      <div className="stat-item">
                        <span className="stat-icon lilac">
                          <Clock3 size={18} />
                        </span>
                        <div>
                          <span>Clip duration</span>
                          <strong>
                            {Number(preSeconds) + Number(postSeconds)}
                            <small>seconds</small>
                          </strong>
                        </div>
                      </div>
                      <div className="stat-item">
                        <span className="stat-icon amber">
                          {integratedGame ? <Activity size={18} /> : <Keyboard size={18} />}
                        </span>
                        <div>
                          <span>{integratedGame ? 'Game events' : 'Save a highlight'}</span>
                          <strong className="connection-value">
                            {integratedGame ? gameDetection.label : 'Ctrl+Shift+F8'}
                            {integratedGame && (
                              <span className={`tiny-dot ${detectionReady ? 'connected' : ''}`} />
                            )}
                          </strong>
                        </div>
                      </div>
                    </div>

                    <section className="recent-section">
                      <div className="section-heading">
                        <div className="section-title">
                          <h2>Recent highlights</h2>
                          <span className="count-pill">{clips.length}</span>
                        </div>
                        <div className="recent-library-actions">
                          <button
                            className="text-button"
                            disabled={libraryBusy || !actions.refreshClips}
                            onClick={actions.refreshClips}
                            aria-label="Refresh library"
                            title="Check the videos saved in the folder"
                          >
                            <RefreshCw size={13} className={clipsRefreshing ? 'spin' : ''} />
                            {clipsRefreshing ? 'Refreshing…' : 'Refresh'}
                          </button>
                          <button className="text-button" onClick={() => setPage('library')}>
                            View library <ArrowUpRight size={15} />
                          </button>
                        </div>
                      </div>
                      {clips.length ? (
                        <div className="clips-grid recent-clips" ref={recentClipsGrid}>
                          {clips.slice(0, 3).map((clip) => (
                            <ClipCard
                              key={clip.id}
                              clip={clip}
                              onOpen={openRecentClip}
                              onDelete={actions.deleteClip}
                              deleting={pendingDeleteIds.has(clip.id)}
                              disabled={libraryBusy}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="empty-clips">
                          <span className="empty-clips-icon">
                            <Film size={23} />
                            <span className="mini-plus">+</span>
                          </span>
                          <div>
                            <h3>Great plays deserve a replay</h3>
                            <p>Your first highlight will appear here. Ready to play?</p>
                          </div>
                          <span className="empty-decoration">
                            <ChevronRight size={19} />
                          </span>
                        </div>
                      )}
                    </section>

                    {integratedGame && (
                      <section className="events-section panel">
                        <div className="section-heading">
                          <div className="section-title">
                            <Activity size={16} />
                            <h2>Game activity</h2>
                          </div>
                          <span className="section-meta">Live</span>
                        </div>
                        {currentEvents.length ? (
                          <div className="events-list">
                            {currentEvents.slice(0, 5).map((event) => (
                              <div className="event-row" key={event.id}>
                                <span className="event-icon">
                                  <Sparkles size={14} />
                                </span>
                                <strong>{event.label}</strong>
                                <span className="event-game">
                                  {gameNames[event.game] || 'Game'}
                                </span>
                                <time>{dateLabel(event.timestamp)}</time>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="empty-events">
                            <span className="event-wait-dot" />
                            <p>
                              {detectionReady
                                ? 'Waiting for new kills. Activity starts with your next kill.'
                                : gameDetection.detail}
                            </p>
                            <button onClick={openSetup}>
                              Connect game <ArrowUpRight size={13} />
                            </button>
                          </div>
                        )}
                      </section>
                    )}
                  </>
                )}
                {page === 'settings' && <BackgroundSettings state={state} actions={actions} />}
                {(showSetup || page === 'settings') && setupPanel}
                {page === 'settings' && (
                  <section className="panel shortcuts-panel">
                    <div className="section-title">
                      <Keyboard size={18} />
                      <h2>Shortcuts to stay in the game</h2>
                    </div>
                    <div>
                      <span>Save a highlight manually</span>
                      <span className="highlight-shortcut-keys">
                        <span className="key-combination">
                          <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F8</kbd>
                        </span>
                        {state.platform === 'win32' && (
                          <span
                            className="key-combination"
                            role="group"
                            aria-label="Controller shortcut"
                          >
                            <kbd>View / Select</kbd> + <kbd>RT</kbd>
                          </span>
                        )}
                      </span>
                    </div>
                    <div>
                      <span>Show or hide overlay</span>
                      <span className="key-combination">
                        <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F9</kbd>
                      </span>
                    </div>
                    <p>
                      Save highlights with these shortcuts during capture or gameplay recording.
                    </p>
                  </section>
                )}
              </div>

              <aside className="capture-settings" aria-label="Capture settings">
                <section className="settings-panel panel">
                  <div className="settings-heading">
                    <h2>Set up your capture</h2>
                    <Settings2 size={17} />
                  </div>
                  <div className="settings-group game-group">
                    <label className="field-label">YOUR GAME</label>
                    <div className="game-picker" role="group" aria-label="Your game">
                      {Object.keys(gameNames).map((item) => (
                        <button
                          key={item}
                          aria-pressed={game === item}
                          disabled={
                            recording || busy || state.integrationBusy || state.settingsBusy
                          }
                          onClick={() => actions.setGame(item)}
                          className={`game-option ${item === 'other' ? 'other-game-option' : ''} ${game === item ? 'selected' : ''}`}
                        >
                          <GameMark game={item} />
                          <span>{item === 'cs2' ? 'CS2' : gameNames[item]}</span>
                          {game === item && (
                            <span className="game-selected-check">
                              <Check size={10} strokeWidth={3} />
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="settings-group source-group">
                    {game === 'other' && (
                      <>
                        <span id="capture-source-type" className="field-label">
                          CAPTURE SOURCE
                        </span>
                        <div
                          className="fps-picker source-type-picker"
                          role="group"
                          aria-labelledby="capture-source-type"
                        >
                          <button
                            className={screenMode ? '' : 'selected'}
                            aria-pressed={!screenMode}
                            disabled={
                              sourceSettingsLocked ||
                              state.cameraPreviewActive ||
                              state.cameraPreviewBusy ||
                              !actions.selectSourceType
                            }
                            onClick={() => actions.selectSourceType('window')}
                          >
                            <AppWindow size={15} /> Window
                          </button>
                          <button
                            className={screenMode ? 'selected' : ''}
                            aria-pressed={screenMode}
                            disabled={
                              sourceSettingsLocked ||
                              state.cameraPreviewActive ||
                              state.cameraPreviewBusy ||
                              !actions.selectSourceType
                            }
                            onClick={() => actions.selectSourceType('screen')}
                          >
                            <Monitor size={15} /> Screen
                          </button>
                        </div>
                      </>
                    )}
                    <div className="field-label-row">
                      <label className="field-label" htmlFor="game-source">
                        {screenMode ? 'MONITOR' : 'GAME WINDOW'}
                      </label>
                      <button
                        className="text-button source-refresh-button"
                        disabled={sourceSettingsLocked || sourcesBusy}
                        onClick={actions.refreshSources}
                        aria-label={refreshSourceLabel}
                        title={refreshSourceLabel}
                      >
                        <RefreshCw size={13} className={sourcesBusy ? 'spin' : ''} />
                        {sourcesBusy ? 'Searching…' : 'Refresh'}
                      </button>
                    </div>
                    <div className="select-wrap">
                      <Monitor size={16} />
                      <select
                        id="game-source"
                        disabled={sourceSettingsLocked || sourcesBusy}
                        value={hasSelectedSource ? sourceId : ''}
                        aria-describedby={screenMode ? 'capture-source-note' : undefined}
                        onChange={(event) => actions.selectSource(event.target.value)}
                      >
                        <option value="">
                          {sourcesBusy
                            ? screenMode
                              ? 'Searching for monitors…'
                              : 'Searching for game window…'
                            : sourceStatus === 'empty'
                              ? screenMode
                                ? 'No monitors found'
                                : 'No windows found'
                              : screenMode
                                ? 'Select a monitor'
                                : 'Select a window'}
                        </option>
                        {sources.map((source) => (
                          <option key={source.id} value={source.id}>
                            {source.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <p className="field-help" id="capture-source-note">
                      {screenMode
                        ? 'Screen capture records everything visible on the selected monitor, including other apps and notifications.'
                        : !integratedGame
                          ? sourceStatus === 'empty'
                            ? 'Open your game in windowed or borderless mode and click Refresh.'
                            : 'Choose a game window and click Start capture. Mark plays with Save highlight or Ctrl+Shift+F8.'
                          : sourceStatus === 'empty'
                            ? `${state.gameInstallation?.found ? 'Executable found. ' : ''}Open the game in borderless windowed mode and click Refresh. This list shows open windows; minimized windows may not appear.`
                            : 'Only the selected window appears in your video.'}
                    </p>
                    {connectedWithoutWindow && (
                      <div className="message error-message" role="status">
                        <span>
                          <strong>CS2 is connected, but no window is available to capture.</strong>
                          <br />
                          In CS2: Settings → Video → Display Mode → Fullscreen Windowed. Return to
                          Clutch without minimizing the game. The list refreshes when you return;
                          you can also click Refresh.
                        </span>
                      </div>
                    )}
                  </div>
                  <AudioSettings state={captureSettingsState} actions={actions} />
                  <CameraSettings state={captureSettingsState} actions={actions} />
                  <div className="settings-group quality-group">
                    <div className="field-label-row">
                      <label className="field-label">VIDEO QUALITY</label>
                      <span className="timing-total">Up to {videoResolution}</span>
                    </div>
                    <label className="field-label" htmlFor="video-resolution">
                      RESOLUTION
                    </label>
                    <div className="select-wrap">
                      <select
                        id="video-resolution"
                        value={videoResolution}
                        disabled={recording || busy}
                        onChange={(event) => actions.setVideoResolution(event.target.value)}
                      >
                        <option value="1080p">1080p · more detail</option>
                        <option value="720p">720p · lower load</option>
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <div className="quality-row">
                      <span>Frames per second</span>
                      <div className="fps-picker" role="group" aria-label="Frames per second">
                        {[30, 60].map((value) => (
                          <button
                            key={value}
                            className={fps === value ? 'selected' : ''}
                            disabled={recording || busy}
                            onClick={() => actions.setFps(value)}
                            aria-pressed={fps === value}
                          >
                            {value} FPS
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="field-label" htmlFor="video-encoder">
                      PROCESSING
                    </label>
                    <div className="select-wrap">
                      <select
                        id="video-encoder"
                        value={videoEncoder}
                        disabled={recording || busy}
                        onChange={(event) => actions.setVideoEncoder(event.target.value)}
                      >
                        <option value="auto">Automatic · available acceleration</option>
                        <option value="software">Compatibility · CPU</option>
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <p className="field-help">
                      {encoding
                        ? `${encoding.captureMode === 'copy' ? 'Direct H.264 buffer' : 'Transcoded buffer'} · export ${encoding.exportEncoder === 'h264_nvenc' ? 'NVIDIA' : 'CPU'}. `
                        : ''}
                      {recording
                        ? state.captureDiagnostics?.previewEnabled
                          ? `Preview active · up to ${CAPTURE_PREVIEW_FPS} FPS. `
                          : 'Preview paused. '
                        : 'The preview pauses when you return to the game. '}
                      Video up to {videoResolution} and {fps} FPS, depending on PC load. To
                      prioritize game FPS, use 720p at 30 FPS.
                    </p>
                    <label className="field-label" htmlFor="export-timing">
                      SAVE HIGHLIGHTS
                    </label>
                    <div className="select-wrap">
                      <select
                        id="export-timing"
                        value={exportTiming}
                        disabled={recording || busy}
                        onChange={(event) => actions.setExportTiming(event.target.value)}
                      >
                        <option value="live">During capture</option>
                        <option value="after-capture">After capture stops</option>
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <p className="field-help">
                      {gameplayRecording
                        ? 'Gameplay recordings export queued highlights when you stop.'
                        : exportTiming === 'after-capture'
                          ? 'Queue up to 12 highlights without converting them during play. Stop capture to save the videos; temporary files use more disk space. New marks are not queued while the queue is full.'
                          : 'Save videos while recording continues, with one export at a time.'}
                    </p>
                  </div>
                  <div className="settings-group timing-group">
                    <div className="field-label-row">
                      <label className="field-label">HIGHLIGHT DURATION</label>
                      <span className="timing-total">
                        {Number(preSeconds) + Number(postSeconds)}s total
                      </span>
                    </div>
                    <div className="timing-inputs">
                      <label>
                        <span>Before the play</span>
                        <div>
                          <input
                            aria-label="Seconds before the play"
                            type="number"
                            min="5"
                            max="60"
                            step="5"
                            value={preSeconds}
                            disabled={recording || busy}
                            onChange={(event) => {
                              const value = Number(event.target.value);
                              if (value >= 5 && value <= 60)
                                actions.setTiming({ preSeconds: value, postSeconds });
                            }}
                          />
                          <span>sec</span>
                        </div>
                      </label>
                      <span className="timing-plus">+</span>
                      <label>
                        <span>After the play</span>
                        <div>
                          <input
                            aria-label="Seconds after the play"
                            type="number"
                            min="5"
                            max="30"
                            step="5"
                            value={postSeconds}
                            disabled={recording || busy}
                            onChange={(event) => {
                              const value = Number(event.target.value);
                              if (value >= 5 && value <= 30)
                                actions.setTiming({ preSeconds, postSeconds: value });
                            }}
                          />
                          <span>sec</span>
                        </div>
                      </label>
                    </div>
                    <div className="timeline">
                      <div style={{ flex: preSeconds }} />
                      <span />
                      <div style={{ flex: postSeconds }} />
                    </div>
                    <div className="timeline-label">
                      <span>The context</span>
                      <span>
                        <Sparkles size={10} /> The play
                      </span>
                      <span>The reaction</span>
                    </div>
                  </div>
                  <div className="settings-group overlay-group">
                    <div className="setting-row">
                      <span className="setting-row-icon">
                        <LayoutDashboard size={17} />
                      </span>
                      <div>
                        <strong>In-game overlay</strong>
                        <span>Status always in view</span>
                      </div>
                      <Switch
                        checked={overlayEnabled}
                        onChange={actions.setOverlayEnabled}
                        label="Show in-game overlay"
                      />
                    </div>
                    <p className="overlay-help">
                      The overlay stays separate from the recording.<span>Ctrl + Shift + F9</span>
                      <span className="exclusive-note">
                        The overlay may not appear in exclusive fullscreen mode.
                      </span>
                    </p>
                  </div>
                </section>
                <section className={`integration-card ${detectionReady ? 'is-connected' : ''}`}>
                  <div className="integration-top">
                    <span className="integration-icon">
                      <Radio size={18} />
                    </span>
                    <span className={`integration-status ${detectionReady ? 'connected' : ''}`}>
                      <span className="status-dot" />
                      {gameDetection.label}
                    </span>
                  </div>
                  <h3>
                    {detectionReady
                      ? `${gsi.playerName || 'Game'} connected`
                      : 'Make the play. Keep the clip.'}
                  </h3>
                  <p>{gameDetection.detail}</p>
                  <button onClick={openSetup}>
                    {detectionReady ? 'View configuration' : 'Connect my game'}
                    <ArrowUpRight size={15} />
                  </button>
                </section>
              </aside>
            </div>
          )}
          <footer className="page-footer">
            <span>
              <ShieldCheck size={12} /> Your moments. On your computer.
            </span>
            <span>
              CLUTCH CAPTURE <span className="footer-dot">•</span> DESKTOP{' '}
              {state.appVersion ? `v${state.appVersion}` : ''}
            </span>
          </footer>
        </div>
      </main>
      {playerClip && (
        <ClipPlayer
          clip={playerClip}
          test={playerKind === 'test' ? quickCapture : null}
          recording={playerKind === 'recording'}
          getPlaybackUrl={actions.getClipPlaybackUrl}
          openExternally={playerKind === 'test' ? null : actions.openClipExternally}
          revealClip={playerKind === 'test' ? null : actions.revealClip}
          onPrevious={previousClipId ? () => navigateToClip(previousClipId) : null}
          onNext={nextClipId ? () => navigateToClip(nextClipId) : null}
          onClose={() => setPlayerSelection(null)}
        />
      )}
    </div>
  );
}
