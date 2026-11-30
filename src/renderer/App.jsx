import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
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
import { CAPTURE_PREVIEW_FPS } from '../core/capture-preview.js';
import { describeGameDetection } from './gsi-status.js';
import { IntegrationStatus } from './IntegrationStatus.jsx';
import { INTEGRATION_TIMEOUT_MS } from '../core/integration-status.js';

const gameNames = { dota2: 'Dota 2', cs2: 'Counter-Strike 2' };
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
      ) : (
        <span>
          CS<span className="cs-number">2</span>
        </span>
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
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function dateLabel(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return 'Agora';
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function ClipCard({
  clip,
  onOpen,
  onDelete,
  deleting = false,
  disabled = false,
  selected = false,
  onSelect,
}) {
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
            aria-label={`Selecionar highlight ${clip.label || 'Highlight'} de ${dateLabel(clip.createdAt)}`}
          />
          <span>{selected ? 'Selecionado' : 'Selecionar'}</span>
        </label>
      )}
      <button className="clip-open" disabled={disabled || deleting} onClick={() => onOpen(clip.id)}>
        <div className={`clip-cover ${clip.game}`}>
          <GameMark game={clip.game} />
          <span className="clip-play">
            <Play size={18} fill="currentColor" />
          </span>
          <span className="clip-duration">{formatTime(clip.durationSeconds)}</span>
        </div>
        <div className="clip-details">
          <strong>{clip.label || 'Highlight'}</strong>
          <ArrowUpRight size={16} />
          <span>
            {gameNames[clip.game] || 'Jogo'} · {dateLabel(clip.createdAt)}
          </span>
        </div>
      </button>
      <button
        className="clip-delete"
        disabled={disabled || deleting || !onDelete}
        onClick={() => onDelete?.(clip.id)}
        aria-label={`Excluir highlight ${clip.label || 'Highlight'}`}
      >
        {deleting ? <LoaderCircle size={13} className="spin" /> : <Trash2 size={13} />}
        {deleting ? 'Excluindo…' : 'Excluir'}
      </button>
    </article>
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
          aria-label={`Nível de ${label.toLowerCase()}`}
        />
      )}
    </div>
  );
  return (
    <div className="settings-group audio-group">
      <label className="field-label">ÁUDIO DO CLIPE</label>
      <div className="setting-row">
        <span className="setting-row-icon">
          <Volume2 size={17} />
        </span>
        <div>
          <strong>Áudio do computador</strong>
          <span>Jogo, Discord e outros sons</span>
        </div>
        <Switch
          checked={systemAudioEnabled}
          onChange={actions.setSystemAudioEnabled}
          label="Capturar todo o áudio do computador"
          disabled={locked}
        />
      </div>
      {systemAudioEnabled && (
        <div className="microphone-controls">
          <div className="field-label-row">
            <label className="field-label" htmlFor="system-audio-device">
              SAÍDA DE ÁUDIO DO PC
            </label>
            <button
              className="text-button"
              disabled={locked || systemAudioDevicesBusy}
              onClick={actions.refreshSystemAudioDevices}
              aria-label="Atualizar saídas de áudio"
            >
              <RefreshCw size={13} className={systemAudioDevicesBusy ? 'spin' : ''} />
              Atualizar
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
              <option value="">Saída padrão do Windows · automático</option>
              {systemAudioDeviceKey &&
                !systemAudioDevices.some((device) => device.key === systemAudioDeviceKey) && (
                  <option value={systemAudioDeviceKey}>
                    {systemAudioDeviceName || 'Saída escolhida'} · indisponível
                  </option>
                )}
              {systemAudioDevices.map((device, index) => (
                <option
                  key={`${device.key}:${index}`}
                  value={device.key}
                  disabled={device.available === false}
                >
                  {device.name}
                  {device.available === false ? ' · nome duplicado' : ''}
                  {device.isDefault ? ' · padrão' : ''}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </div>
          <p className="field-help">
            Grava os sons enviados à saída escolhida. Seu microfone continua separado.
          </p>
          {captureDiagnostics?.systemAudioDeviceName && (
            <p className="field-help">Em uso: {captureDiagnostics.systemAudioDeviceName}</p>
          )}
        </div>
      )}
      {systemAudioEnabled &&
        volumeControl(
          'system-volume',
          'VOLUME DO PC',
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
          <strong>Seu microfone</strong>
          <span>Sua reação também conta</span>
        </div>
        <Switch
          checked={micEnabled}
          onChange={actions.setMicEnabled}
          label="Capturar microfone"
          disabled={locked}
        />
      </div>
      {micEnabled && (
        <div className="microphone-controls">
          <div className="field-label-row">
            <label className="field-label" htmlFor="microphone-device">
              MICROFONE
            </label>
            <button
              className="text-button"
              disabled={locked}
              onClick={actions.refreshMicrophones}
              aria-label="Atualizar microfones"
            >
              <RefreshCw size={13} />
              Atualizar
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
              <option value="">Microfone padrão do Windows</option>
              {micDeviceId && !microphones.some((mic) => mic.deviceId === micDeviceId) && (
                <option value={micDeviceId}>Microfone escolhido indisponível</option>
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
            <p className="field-help">Em uso: {captureDiagnostics.microphoneName}</p>
          )}
          {volumeControl(
            'microphone-volume',
            'VOLUME DO MICROFONE',
            micVolume,
            actions.setMicVolume,
            micEnabled,
            'microphone',
          )}
          <div className="setting-row">
            <div>
              <strong>Reduzir eco</strong>
              <span>Processa apenas o microfone</span>
            </div>
            <Switch
              checked={micEchoCancellation}
              onChange={actions.setMicEchoCancellation}
              label="Reduzir eco do microfone"
              disabled={locked}
            />
          </div>
          <div className="setting-row">
            <div>
              <strong>Reduzir ruído</strong>
              <span>Teclado e sons do ambiente</span>
            </div>
            <Switch
              checked={micNoiseSuppression}
              onChange={actions.setMicNoiseSuppression}
              label="Reduzir ruído do microfone"
              disabled={locked}
            />
          </div>
          <p className="field-help">
            Use fones e escolha o microfone do headset. Se o jogo tiver eco, teste um clipe com o
            microfone desligado para isolar a origem.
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
    { value: 'top-left', label: 'Superior esquerdo' },
    { value: 'top-right', label: 'Superior direito' },
    { value: 'bottom-left', label: 'Inferior esquerdo' },
    { value: 'bottom-right', label: 'Inferior direito' },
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
      <label className="field-label">SUA REAÇÃO NO HIGHLIGHT</label>
      <div className="setting-row">
        <span className="setting-row-icon">
          <Camera size={17} />
        </span>
        <div>
          <strong>Câmera no vídeo</strong>
          <span>Opcional, do seu jeito</span>
        </div>
        <Switch
          checked={webcamEnabled}
          onChange={(enabled) => actions.setWebcamEnabled?.(enabled)}
          label="Incluir câmera no vídeo"
          disabled={locked || !actions.setWebcamEnabled}
        />
      </div>
      <p className="field-help camera-privacy">
        Sua câmera entra no arquivo MP4. Ela só liga ao testar ou iniciar a captura.
      </p>
      {(webcamEnabled || previewOpen) && (
        <div className="camera-controls">
          <div className="field-label-row">
            <label className="field-label" htmlFor="camera-device">
              CÂMERA
            </label>
            <button
              className="icon-button"
              disabled={locked || !webcamEnabled || !actions.refreshCameras}
              onClick={() => actions.refreshCameras?.()}
              aria-label="Atualizar câmeras"
              title="Atualizar câmeras"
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
              <option value="">Câmera padrão do Windows</option>
              {webcamDeviceId && !cameras.some((camera) => camera.deviceId === webcamDeviceId) && (
                <option value={webcamDeviceId}>Câmera selecionada indisponível</option>
              )}
              {cameras.map((camera, index) => (
                <option key={camera.deviceId} value={camera.deviceId}>
                  {camera.label || `Câmera ${index + 1}`}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </div>
          <div className="camera-size-control">
            <label className="field-label" htmlFor="camera-quality">
              MODO DA CÂMERA
            </label>
            <div className="select-wrap">
              <Camera size={16} />
              <select
                id="camera-quality"
                value={webcamQuality}
                disabled={locked}
                onChange={(event) => actions.setWebcamQuality?.(event.target.value)}
              >
                <option value="smooth">Fluidez · até 640 × 480 / 30 FPS</option>
                <option value="hd">HD · até 1280 × 720 / 30 FPS</option>
              </select>
              <ChevronDown size={14} />
            </div>
            <p className="field-help">
              Fluidez reduz o trabalho da câmera e mantém o enquadramento no vídeo.
            </p>
            {cameraInfo && (
              <p className="field-help">
                Câmera: {cameraInfo.width} × {cameraInfo.height} ·{' '}
                {Math.round(cameraInfo.frameRate || 0)} FPS informados
              </p>
            )}
            {captureDiagnostics?.video && (
              <p className="field-help">
                Capturados: câmera {Math.round(captureDiagnostics.video.cameraFPS || 0)} FPS ·
                janela {Math.round(captureDiagnostics.video.gameFPS || 0)} FPS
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
            {previewOpen
              ? 'Fechar prévia'
              : cameraPreviewBusy
                ? 'Abrindo câmera…'
                : 'Testar câmera'}
          </button>
          {cameraPreviewStream && !recording && (
            <div className="camera-preview-frame">
              <video
                ref={cameraVideoRef}
                autoPlay
                muted
                playsInline
                className={webcamMirror ? 'mirrored' : ''}
                aria-label="Prévia de teste da câmera"
              />
              <span className="camera-preview-label">
                <span className="status-dot" /> Prévia da câmera
              </span>
            </div>
          )}
          {recording && (
            <p className="field-help camera-recording-note">
              Durante a captura, confira o enquadramento na prévia principal.
            </p>
          )}
          <fieldset className="camera-position-field">
            <legend className="field-label">POSIÇÃO NO VÍDEO</legend>
            <div className="camera-position-grid">
              {positions.map((position) => (
                <button
                  key={position.value}
                  className={`camera-position-option ${webcamPosition === position.value ? 'selected' : ''}`}
                  disabled={locked || !webcamEnabled || !actions.setWebcamPosition}
                  onClick={() => actions.setWebcamPosition?.(position.value)}
                  aria-pressed={webcamPosition === position.value}
                  aria-label={`Posição da câmera: ${position.label.toLowerCase()}`}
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
                TAMANHO DA CÂMERA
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
              aria-valuetext={`${webcamSize}% da largura do vídeo`}
              style={{ '--range-progress': `${((webcamSize - 10) / 25) * 100}%` }}
            />
            <div className="camera-size-labels">
              <span>10%</span>
              <span>da largura do vídeo</span>
              <span>35%</span>
            </div>
          </div>
          <div className="setting-row camera-mirror-row">
            <div>
              <strong>Espelhar a câmera</strong>
              <span>Igual à sua prévia</span>
            </div>
            <Switch
              checked={webcamMirror}
              onChange={(enabled) => actions.setWebcamMirror?.(enabled)}
              label="Espelhar câmera no vídeo"
              disabled={locked || !webcamEnabled || !actions.setWebcamMirror}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default function App({ controller }) {
  const { state, actions } = controller;
  const {
    game = 'dota2',
    recording = false,
    busy = false,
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
    encoding = null,
    bufferSeconds = 0,
    clips = [],
    clipsRefreshing = false,
    deletingClipIds = [],
    deletingClipId = '',
    events = [],
    error = '',
    notice = '',
    gsi = {},
    setupInfo = null,
  } = state;
  const [page, setPage] = useState('capture');
  const [showSetup, setShowSetup] = useState(false);
  const [selectedClipIds, setSelectedClipIds] = useState([]);
  const clipIds = new Set(clips.map((clip) => clip.id));
  const selectedIds = selectedClipIds.filter((id) => clipIds.has(id));
  const selectedIdSet = new Set(selectedIds);
  const pendingDeleteIds = new Set(deletingClipIds);
  if (deletingClipId) pendingDeleteIds.add(deletingClipId);
  const libraryBusy = clipsRefreshing || pendingDeleteIds.size > 0;
  const selectedSource = sources.find((source) => source.id === sourceId);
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

  useEffect(() => {
    void actions.setPreviewEnabled?.(page === 'capture');
    return () => {
      void actions.setPreviewEnabled?.(false);
    };
  }, [page]);

  useEffect(() => {
    const availableIds = new Set(clips.map((clip) => clip.id));
    setSelectedClipIds((selected) => {
      const remaining = selected.filter((id) => availableIds.has(id));
      return remaining.length === selected.length ? selected : remaining;
    });
  }, [clips]);

  function toggleClipSelection(id) {
    if (libraryBusy || !clipIds.has(id)) return;
    setSelectedClipIds((selected) =>
      selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id],
    );
  }

  function openSetup() {
    setPage('capture');
    setShowSetup((value) => !value);
  }

  const setupPanel = (
    <section className="setup-panel">
      <div className="setup-title">
        <span className="icon-box">
          <Gamepad2 size={20} />
        </span>
        <div>
          <h3>Conecte os eventos do {gameNames[game]}</h3>
          <p>Uma configuração rápida para reconhecer suas jogadas.</p>
        </div>
      </div>
      <ol className="setup-steps">
        <li>
          <span>1</span>
          <div>
            <strong>Instale a integração pelo aplicativo</strong>
            <p>
              No painel Integração, clique em Conectar jogo ou Reparar configuração. O app procura
              as bibliotecas do Steam e instala o arquivo na pasta correta. Se o jogo não aparecer,
              use Localizar executável. Você também pode exportar e copiar o arquivo manualmente.
            </p>
            <code>{gameFolders[game]}</code>
          </div>
        </li>
        {game === 'dota2' && (
          <li>
            <span>2</span>
            <div>
              <strong>Ative a integração no Steam</strong>
              <p>
                Em Dota 2 → Propriedades → Opções de inicialização, adicione{' '}
                <code>-gamestateintegration</code>.
              </p>
            </div>
          </li>
        )}
        <li>
          <span>{game === 'dota2' ? '3' : '2'}</span>
          <div>
            <strong>Abra o jogo e entre em uma partida</strong>
            <p>
              Depois de instalar, reabra o jogo. O painel só confirma a integração quando recebe
              dados autenticados e os abates do jogador. Inicie a captura para salvar os multikills.
            </p>
          </div>
        </li>
      </ol>
      <div className="setup-footer">
        <span>
          <ShieldCheck size={14} /> Integração local com o jogo
        </span>
        <button className="button secondary small-button" onClick={actions.exportGsiConfig}>
          <Download size={15} /> Exportar configuração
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
          aria-label="Clutch Capture início"
        >
          <span className="brand-icon">
            <Video size={24} strokeWidth={2.6} />
          </span>
          <span>
            clutch<span className="brand-subtitle">CAPTURE</span>
          </span>
        </a>
        <div className="workspace-label">SEU ESTÚDIO</div>
        <nav className="primary-nav" aria-label="Navegação principal">
          <button className={page === 'capture' ? 'active' : ''} onClick={() => setPage('capture')}>
            <LayoutDashboard size={19} /> Visão geral <span className="nav-active-dot" />
          </button>
          <button className={page === 'library' ? 'active' : ''} onClick={() => setPage('library')}>
            <Film size={19} /> Meus highlights <span className="nav-count">{clips.length}</span>
          </button>
          <button
            className={page === 'settings' ? 'active' : ''}
            onClick={() => setPage('settings')}
          >
            <Settings2 size={19} /> Configurações
          </button>
        </nav>
        <div className="sidebar-shortcut">
          <span className="shortcut-icon">
            <Keyboard size={19} />
          </span>
          <strong>
            A jogada foi sua.
            <br />O replay também.
          </strong>
          <p>Salve um momento a qualquer hora.</p>
          <div className="key-combination">
            <kbd>Ctrl</kbd>
            <span>+</span>
            <kbd>Shift</kbd>
            <span>+</span>
            <kbd>F8</kbd>
          </div>
        </div>
        <div className="sidebar-bottom">
          <button className="help-button" onClick={openSetup}>
            <CircleHelp size={18} /> Conectar meu jogo <ArrowUpRight size={15} />
          </button>
          <div className="local-status">
            <span className="status-dot" />
            <span>Feito para o seu PC</span>
            <span className="beta-tag">BETA</span>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">
            Seu estúdio <ChevronRight size={14} />
            <span>
              {page === 'library'
                ? 'Meus highlights'
                : page === 'settings'
                  ? 'Configurações'
                  : 'Visão geral'}
            </span>
          </div>
          <span className="privacy-badge">
            <ShieldCheck size={14} /> Seus clipes ficam no seu PC
          </span>
        </header>
        <div className="page-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                {page === 'capture'
                  ? 'MENOS DISTRAÇÕES. MAIS JOGADAS.'
                  : page === 'library'
                    ? 'SEUS MELHORES MOMENTOS'
                    : 'DO SEU JEITO'}
              </div>
              <h1>
                {page === 'capture' ? (
                  <>
                    Você joga. A gente captura<span>.</span>
                  </>
                ) : page === 'library' ? (
                  <>
                    Meus highlights<span>.</span>
                  </>
                ) : (
                  <>
                    Seu setup, seu ritmo<span>.</span>
                  </>
                )}
              </h1>
              <p>
                {page === 'capture'
                  ? 'Transforme suas melhores jogadas em momentos para guardar.'
                  : page === 'library'
                    ? 'Cada jogada tem uma história. Reviva as suas aqui.'
                    : 'Ajuste a captura antes de entrar na próxima partida.'}
              </p>
            </div>
            <button className="button folder-button" onClick={actions.openClipsFolder}>
              <FolderOpen size={16} />
              <span>Abrir pasta</span>
              <ArrowUpRight size={14} />
            </button>
          </div>

          {page !== 'library' && (
            <IntegrationStatus state={state} actions={actions} onOpenSetup={openSetup} />
          )}

          {error && (
            <div role="alert" className="message error-message">
              <CircleHelp size={17} />
              <span>{error}</span>
              <button aria-label="Fechar erro" onClick={actions.dismissError}>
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

          {page === 'library' ? (
            <section className="library-panel panel" aria-busy={libraryBusy}>
              <div className="section-heading">
                <div>
                  <h2>Biblioteca</h2>
                  <p>
                    {clips.length} {clips.length === 1 ? 'momento salvo' : 'momentos salvos'} no seu
                    computador
                  </p>
                </div>
                <div className="library-heading-actions">
                  <span className="section-badge">Todos os jogos</span>
                  <button
                    className="button library-refresh-button"
                    disabled={libraryBusy || !actions.refreshClips}
                    onClick={actions.refreshClips}
                    aria-label="Atualizar biblioteca"
                    title="Conferir os vídeos salvos na pasta"
                  >
                    <RefreshCw size={14} className={clipsRefreshing ? 'spin' : ''} />
                    {clipsRefreshing ? 'Atualizando…' : 'Atualizar biblioteca'}
                  </button>
                </div>
              </div>
              {clips.length ? (
                <>
                  <div
                    className="library-selection-bar"
                    role="group"
                    aria-label="Seleção de highlights"
                  >
                    <div className="library-selection-actions">
                      <button
                        className="text-button"
                        disabled={libraryBusy || selectedIds.length === clips.length}
                        onClick={() => setSelectedClipIds(clips.map((clip) => clip.id))}
                      >
                        Selecionar todos
                      </button>
                      <button
                        className="text-button"
                        disabled={libraryBusy || !selectedIds.length}
                        onClick={() => setSelectedClipIds([])}
                      >
                        Limpar seleção
                      </button>
                    </div>
                    <span className="library-selection-count" role="status">
                      {selectedIds.length}{' '}
                      {selectedIds.length === 1 ? 'selecionado' : 'selecionados'}
                    </span>
                    <button
                      className="button library-delete-selected"
                      disabled={libraryBusy || !selectedIds.length || !actions.deleteClips}
                      onClick={() => actions.deleteClips(selectedIds)}
                    >
                      {pendingDeleteIds.size ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <Trash2 size={14} />
                      )}
                      Excluir selecionados ({selectedIds.length})
                    </button>
                  </div>
                  <div className="clips-grid">
                    {clips.map((clip) => (
                      <ClipCard
                        key={clip.id}
                        clip={clip}
                        onOpen={actions.openClip}
                        onDelete={actions.deleteClip}
                        deleting={pendingDeleteIds.has(clip.id)}
                        disabled={libraryBusy}
                        selected={selectedIdSet.has(clip.id)}
                        onSelect={toggleClipSelection}
                      />
                    ))}
                  </div>
                </>
              ) : (
                <div className="library-empty">
                  <span className="empty-icon">
                    <Film size={32} />
                  </span>
                  <h3>Sua coleção começa com uma jogada</h3>
                  <p>
                    Inicie a captura e salve seu primeiro highlight.
                    <br />
                    Seus vídeos aparecerão aqui, prontos para assistir.
                  </p>
                  <button className="button primary" onClick={() => setPage('capture')}>
                    <Video size={17} /> Ir para captura
                  </button>
                </div>
              )}
            </section>
          ) : (
            <div className={`dashboard-grid ${page === 'settings' ? 'settings-layout' : ''}`}>
              <div className="main-column">
                {page === 'capture' && (
                  <>
                    <section className="preview-panel panel">
                      <div className="preview-heading">
                        <div className="section-title">
                          <Monitor size={17} />
                          <h2>Prévia da captura</h2>
                        </div>
                        <span className={`capture-status ${recording ? 'is-live' : ''}`}>
                          <span className="status-dot" />
                          {recording ? 'Captura ativa' : 'Em espera'}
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
                            <h3>{recording ? 'Captura ativa' : 'O próximo highlight é seu.'}</h3>
                            <p>
                              {recording
                                ? 'O jogo continua sendo gravado. A prévia é reduzida para poupar recursos.'
                                : 'Selecione a janela do jogo e inicie a captura.'}
                            </p>
                          </div>
                        }
                      >
                        <div className="preview-top-label">
                          <GameMark game={game} small />
                          <span>{gameNames[game]}</span>
                        </div>
                        <div className="preview-bottom-label">
                          <span className={`preview-indicator ${recording ? 'active' : ''}`} />
                          {recording
                            ? selectedSource?.name || 'Capturando janela do jogo'
                            : 'Aguardando o início da captura'}
                          <span className="preview-audio">
                            <AudioLines size={15} />
                            {systemAudioEnabled && micEnabled
                              ? 'PC + Mic'
                              : systemAudioEnabled
                                ? 'Áudio do PC'
                                : micEnabled
                                  ? 'Microfone'
                                  : 'Sem áudio'}
                          </span>
                        </div>
                      </CapturePreview>
                      <div className="capture-controls">
                        <div className="buffer-indicator">
                          <span className="buffer-icon">
                            <Clock3 size={19} />
                          </span>
                          <div>
                            <div>
                              <strong>{formatTime(bufferSeconds)}</strong>
                              <span> / {formatTime(preSeconds)}</span>
                            </div>
                            <p>
                              {recording
                                ? bufferSeconds >= preSeconds
                                  ? 'Buffer pronto para salvar'
                                  : 'Preparando seu replay'
                                : 'Buffer disponível'}
                            </p>
                          </div>
                        </div>
                        <div className="control-actions">
                          <button
                            className="button save-button"
                            onClick={actions.saveHighlight}
                            disabled={!recording || busy}
                          >
                            <ArrowDownToLine size={17} />
                            <span>Salvar highlight</span>
                          </button>
                          <button
                            className={`button ${recording ? 'stop-button' : 'primary'}`}
                            disabled={
                              busy ||
                              (!recording && (!sourceId || sourcesBusy || state.integrationBusy))
                            }
                            onClick={recording ? actions.stop : actions.start}
                          >
                            {busy ? (
                              <LoaderCircle className="spin" size={17} />
                            ) : recording ? (
                              <Square size={14} fill="currentColor" />
                            ) : (
                              <span className="record-dot" />
                            )}
                            <span>
                              {busy
                                ? 'Preparando…'
                                : recording
                                  ? 'Parar captura'
                                  : 'Iniciar captura'}
                            </span>
                          </button>
                        </div>
                      </div>
                      <div
                        className="buffer-progress"
                        role="progressbar"
                        aria-label="Buffer de replay"
                        aria-valuenow={Math.round(bufferPercent)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <span style={{ width: `${bufferPercent}%` }} />
                      </div>
                    </section>

                    <div className="stats-row">
                      <div className="stat-item">
                        <span className="stat-icon mint">
                          <Film size={18} />
                        </span>
                        <div>
                          <span>Highlights salvos</span>
                          <strong>
                            {String(currentClips.length).padStart(2, '0')}
                            <small>neste jogo</small>
                          </strong>
                        </div>
                      </div>
                      <div className="stat-item">
                        <span className="stat-icon lilac">
                          <Clock3 size={18} />
                        </span>
                        <div>
                          <span>Duração do clipe</span>
                          <strong>
                            {Number(preSeconds) + Number(postSeconds)}
                            <small>segundos</small>
                          </strong>
                        </div>
                      </div>
                      <div className="stat-item">
                        <span className="stat-icon amber">
                          <Activity size={18} />
                        </span>
                        <div>
                          <span>Eventos do jogo</span>
                          <strong className="connection-value">
                            {gameDetection.label}
                            <span className={`tiny-dot ${detectionReady ? 'connected' : ''}`} />
                          </strong>
                        </div>
                      </div>
                    </div>

                    <section className="recent-section">
                      <div className="section-heading">
                        <div className="section-title">
                          <h2>Últimos highlights</h2>
                          <span className="count-pill">{clips.length}</span>
                        </div>
                        <div className="recent-library-actions">
                          <button
                            className="text-button"
                            disabled={libraryBusy || !actions.refreshClips}
                            onClick={actions.refreshClips}
                            aria-label="Atualizar biblioteca"
                            title="Conferir os vídeos salvos na pasta"
                          >
                            <RefreshCw size={13} className={clipsRefreshing ? 'spin' : ''} />
                            {clipsRefreshing ? 'Atualizando…' : 'Atualizar'}
                          </button>
                          <button className="text-button" onClick={() => setPage('library')}>
                            Ver biblioteca <ArrowUpRight size={15} />
                          </button>
                        </div>
                      </div>
                      {clips.length ? (
                        <div className="clips-grid recent-clips">
                          {clips.slice(0, 3).map((clip) => (
                            <ClipCard
                              key={clip.id}
                              clip={clip}
                              onOpen={actions.openClip}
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
                            <h3>Grandes jogadas merecem replay</h3>
                            <p>Seu primeiro highlight vai aparecer aqui. Bora pra partida?</p>
                          </div>
                          <span className="empty-decoration">
                            <ChevronRight size={19} />
                          </span>
                        </div>
                      )}
                    </section>

                    <section className="events-section panel">
                      <div className="section-heading">
                        <div className="section-title">
                          <Activity size={16} />
                          <h2>Atividade do jogo</h2>
                        </div>
                        <span className="section-meta">Em tempo real</span>
                      </div>
                      {currentEvents.length ? (
                        <div className="events-list">
                          {currentEvents.slice(0, 5).map((event) => (
                            <div className="event-row" key={event.id}>
                              <span className="event-icon">
                                <Sparkles size={14} />
                              </span>
                              <strong>{event.label}</strong>
                              <span className="event-game">{gameNames[event.game] || 'Jogo'}</span>
                              <time>{dateLabel(event.timestamp)}</time>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="empty-events">
                          <span className="event-wait-dot" />
                          <p>
                            {detectionReady
                              ? 'Aguardando novos abates. A atividade começa na próxima eliminação.'
                              : gameDetection.detail}
                          </p>
                          <button onClick={openSetup}>
                            Conectar jogo <ArrowUpRight size={13} />
                          </button>
                        </div>
                      )}
                    </section>
                  </>
                )}
                {(showSetup || page === 'settings') && setupPanel}
                {page === 'settings' && (
                  <section className="panel shortcuts-panel">
                    <div className="section-title">
                      <Keyboard size={18} />
                      <h2>Atalhos para continuar no jogo</h2>
                    </div>
                    <div>
                      <span>Salvar highlight manualmente</span>
                      <span className="key-combination">
                        <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F8</kbd>
                      </span>
                    </div>
                    <div>
                      <span>Mostrar ou ocultar sobreposição</span>
                      <span className="key-combination">
                        <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F9</kbd>
                      </span>
                    </div>
                    <p>O atalho de highlight funciona enquanto a captura estiver ativa.</p>
                  </section>
                )}
              </div>

              <aside className="capture-settings" aria-label="Configurações de captura">
                <section className="settings-panel panel">
                  <div className="settings-heading">
                    <h2>Prepare sua captura</h2>
                    <Settings2 size={17} />
                  </div>
                  <div className="settings-group game-group">
                    <label className="field-label">SEU JOGO</label>
                    <div className="game-picker">
                      {['dota2', 'cs2'].map((item) => (
                        <button
                          key={item}
                          disabled={recording || busy || state.integrationBusy}
                          onClick={() => actions.setGame(item)}
                          className={`game-option ${game === item ? 'selected' : ''}`}
                        >
                          <GameMark game={item} />
                          <span>{item === 'dota2' ? 'Dota 2' : 'CS2'}</span>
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
                    <div className="field-label-row">
                      <label className="field-label" htmlFor="game-source">
                        JANELA DO JOGO
                      </label>
                      <button
                        className="text-button source-refresh-button"
                        disabled={recording || busy || sourcesBusy}
                        onClick={actions.refreshSources}
                        aria-label="Atualizar janelas"
                        title="Atualizar janelas"
                      >
                        <RefreshCw size={13} className={sourcesBusy ? 'spin' : ''} />
                        {sourcesBusy ? 'Buscando…' : 'Atualizar'}
                      </button>
                    </div>
                    <div className="select-wrap">
                      <Monitor size={16} />
                      <select
                        id="game-source"
                        disabled={recording || busy || sourcesBusy}
                        value={sourceId}
                        onChange={(event) => actions.selectSource(event.target.value)}
                      >
                        <option value="">
                          {sourcesBusy
                            ? 'Buscando janela do jogo…'
                            : sourceStatus === 'empty'
                              ? 'Nenhuma janela encontrada'
                              : 'Selecione uma janela'}
                        </option>
                        {sources.map((source) => (
                          <option key={source.id} value={source.id}>
                            {source.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <p className="field-help">
                      {sourceStatus === 'empty'
                        ? `${state.gameInstallation?.found ? 'Executável localizado. ' : ''}Abra o jogo em janela sem bordas e clique em Atualizar. Esta lista mostra janelas abertas; janelas minimizadas podem ficar fora dela.`
                        : 'Somente a janela escolhida entra no vídeo.'}
                    </p>
                    {connectedWithoutWindow && (
                      <div className="message error-message" role="status">
                        <span>
                          <strong>CS2 conectado, mas sem janela capturável.</strong>
                          <br />
                          No CS2: Configurações → Vídeo → Modo de exibição → Tela cheia em janela.
                          Volte ao Clutch sem minimizar o jogo. A lista se atualiza ao retornar;
                          você também pode clicar em Atualizar.
                        </span>
                      </div>
                    )}
                  </div>
                  <AudioSettings state={state} actions={actions} />
                  <CameraSettings state={state} actions={actions} />
                  <div className="settings-group quality-group">
                    <div className="field-label-row">
                      <label className="field-label">QUALIDADE DO VÍDEO</label>
                      <span className="timing-total">Até {videoResolution}</span>
                    </div>
                    <label className="field-label" htmlFor="video-resolution">
                      RESOLUÇÃO
                    </label>
                    <div className="select-wrap">
                      <select
                        id="video-resolution"
                        value={videoResolution}
                        disabled={recording || busy}
                        onChange={(event) => actions.setVideoResolution(event.target.value)}
                      >
                        <option value="1080p">1080p · mais detalhes</option>
                        <option value="720p">720p · menor carga</option>
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <div className="quality-row">
                      <span>Quadros por segundo</span>
                      <div className="fps-picker" role="group" aria-label="Quadros por segundo">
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
                      PROCESSAMENTO
                    </label>
                    <div className="select-wrap">
                      <select
                        id="video-encoder"
                        value={videoEncoder}
                        disabled={recording || busy}
                        onChange={(event) => actions.setVideoEncoder(event.target.value)}
                      >
                        <option value="auto">Automático · aceleração disponível</option>
                        <option value="software">Compatibilidade · CPU</option>
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <p className="field-help">
                      {encoding
                        ? `${encoding.captureMode === 'copy' ? 'Buffer H.264 direto' : 'Buffer convertido'} · exportação ${encoding.exportEncoder === 'h264_nvenc' ? 'NVIDIA' : 'CPU'}. `
                        : ''}
                      {recording
                        ? state.captureDiagnostics?.previewEnabled
                          ? `Prévia ativa · até ${CAPTURE_PREVIEW_FPS} FPS. `
                          : 'Prévia pausada. '
                        : 'A prévia pausa quando você volta ao jogo. '}
                      Vídeo até {videoResolution} e {fps} FPS, conforme a carga do PC. Para
                      priorizar o FPS do jogo, use 720p e 30 FPS.
                    </p>
                  </div>
                  <div className="settings-group timing-group">
                    <div className="field-label-row">
                      <label className="field-label">JANELA DO HIGHLIGHT</label>
                      <span className="timing-total">
                        {Number(preSeconds) + Number(postSeconds)}s no total
                      </span>
                    </div>
                    <div className="timing-inputs">
                      <label>
                        <span>Antes da jogada</span>
                        <div>
                          <input
                            aria-label="Segundos antes da jogada"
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
                          <span>seg</span>
                        </div>
                      </label>
                      <span className="timing-plus">+</span>
                      <label>
                        <span>Depois da jogada</span>
                        <div>
                          <input
                            aria-label="Segundos depois da jogada"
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
                          <span>seg</span>
                        </div>
                      </label>
                    </div>
                    <div className="timeline">
                      <div style={{ flex: preSeconds }} />
                      <span />
                      <div style={{ flex: postSeconds }} />
                    </div>
                    <div className="timeline-label">
                      <span>O contexto</span>
                      <span>
                        <Sparkles size={10} /> A jogada
                      </span>
                      <span>A reação</span>
                    </div>
                  </div>
                  <div className="settings-group overlay-group">
                    <div className="setting-row">
                      <span className="setting-row-icon">
                        <LayoutDashboard size={17} />
                      </span>
                      <div>
                        <strong>Sobreposição no jogo</strong>
                        <span>Status sempre à vista</span>
                      </div>
                      <Switch
                        checked={overlayEnabled}
                        onChange={actions.setOverlayEnabled}
                        label="Mostrar sobreposição no jogo"
                      />
                    </div>
                    <p className="overlay-help">
                      O overlay fica separado da gravação.<span>Ctrl + Shift + F9</span>
                      <span className="exclusive-note">
                        Em tela cheia exclusiva, o overlay pode não aparecer.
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
                      ? `${gsi.playerName || 'Jogo'} conectado`
                      : 'A jogada acontece. O clipe vem.'}
                  </h3>
                  <p>{gameDetection.detail}</p>
                  <button onClick={openSetup}>
                    {detectionReady ? 'Ver configuração' : 'Conectar meu jogo'}
                    <ArrowUpRight size={15} />
                  </button>
                </section>
              </aside>
            </div>
          )}
          <footer className="page-footer">
            <span>
              <ShieldCheck size={12} /> Seus momentos. No seu computador.
            </span>
            <span>
              CLUTCH CAPTURE <span className="footer-dot">•</span> DESKTOP BETA{' '}
              {state.appVersion ? `v${state.appVersion}` : ''}
            </span>
          </footer>
        </div>
      </main>
    </div>
  );
}
