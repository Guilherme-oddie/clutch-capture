import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, FolderOpen, LoaderCircle, X } from 'lucide-react';

function describeTestOutput(metrics) {
  if (!metrics) return '';
  const { width, height, fps, hasAudio } = metrics;
  return [
    width > 0 && height > 0 && `${width} × ${height}`,
    fps > 0 && `${Number(fps.toFixed(1))} FPS in video`,
    typeof hasAudio === 'boolean' && (hasAudio ? 'Audio track present' : 'No audio track'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function ClipMedia({ id, title, isTest, recording, getPlaybackUrl, openExternally }) {
  const videoRef = useRef(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [externalError, setExternalError] = useState('');
  const [openingExternally, setOpeningExternally] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadClip() {
      try {
        const source = await getPlaybackUrl?.(id);
        if (!source) throw new Error('Missing playback URL');
        if (!cancelled) setUrl(source);
      } catch {
        if (!cancelled)
          setError(
            isTest
              ? 'The test clip is unavailable. Run another quick capture test.'
              : recording
                ? 'This video is unavailable. Refresh recordings to check for moved or deleted files.'
                : 'This clip is unavailable. Refresh the library to check for moved or deleted files.',
          );
      }
    }
    void loadClip();
    return () => {
      cancelled = true;
    };
  }, [id, isTest, recording, getPlaybackUrl]);

  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const pauseWhenHidden = () => {
      if (document.hidden) video.pause();
    };
    document.addEventListener('visibilitychange', pauseWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', pauseWhenHidden);
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [url]);

  async function openInDefaultPlayer() {
    setOpeningExternally(true);
    setExternalError('');
    try {
      await openExternally(id);
    } catch {
      setExternalError('The default video player could not open this clip.');
    } finally {
      setOpeningExternally(false);
    }
  }

  function mediaFailed() {
    setError('This video could not be played in Clutch Capture.');
    setUrl('');
  }

  return (
    <div className="clip-player-stage">
      {url ? (
        <video
          aria-label={title}
          ref={videoRef}
          src={url}
          controls
          playsInline
          preload="metadata"
          onError={mediaFailed}
        />
      ) : error ? (
        <div className="clip-player-message">
          <p role="alert">{error}</p>
          {openExternally && (
            <button className="button" disabled={openingExternally} onClick={openInDefaultPlayer}>
              <ExternalLink size={15} /> Open in default player
            </button>
          )}
          {externalError && <p role="alert">{externalError}</p>}
        </div>
      ) : (
        <div className="clip-player-message" role="status">
          <LoaderCircle size={20} className="spin" aria-hidden="true" />
          <p>Loading video…</p>
        </div>
      )}
    </div>
  );
}

export function ClipPlayer({
  clip,
  test,
  recording = false,
  getPlaybackUrl,
  openExternally,
  revealClip,
  onPrevious,
  onNext,
  onClose,
}) {
  const dialogRef = useRef(null);
  const backdropPressed = useRef(false);
  const revealRequest = useRef(null);
  const [revealStatus, setRevealStatus] = useState(null);
  const feedback = revealStatus?.id === clip.id ? revealStatus : null;
  const metrics = describeTestOutput(test?.metrics);
  const title = clip.label || (recording ? 'Gameplay recording' : 'Highlight');

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const origin = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      const next =
        origin?.isConnected && !origin.matches(':disabled')
          ? origin
          : document.getElementById('dashboard-view-title');
      next?.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    setRevealStatus(null);
    return () => {
      revealRequest.current = null;
    };
  }, [clip.id]);

  async function showInFolder() {
    if (!revealClip || revealRequest.current) return;
    const request = { id: clip.id };
    revealRequest.current = request;
    setRevealStatus({ ...request, pending: true, message: 'Opening file location…' });
    let message = 'Showing the file in its folder.';
    let failed = false;
    try {
      await revealClip(request.id);
    } catch {
      failed = true;
      message = recording
        ? 'Could not show this file. Refresh recordings to check for moved or deleted files.'
        : 'Could not show this file. Refresh the library to check for moved or deleted files.';
    }
    if (revealRequest.current === request) {
      revealRequest.current = null;
      setRevealStatus({ ...request, message, failed });
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="clip-player"
      aria-labelledby="clip-player-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        backdropPressed.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPressed.current && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="clip-player-content">
        <header className="clip-player-header">
          <div>
            <h2 id="clip-player-title" aria-live="polite">
              {title}
            </h2>
            {metrics && <p>{metrics}</p>}
          </div>
          <button className="button" autoFocus onClick={onClose} aria-label="Close clip player">
            <X size={18} />
          </button>
        </header>
        <ClipMedia
          key={clip.id}
          id={clip.id}
          title={title}
          isTest={Boolean(test)}
          recording={recording}
          getPlaybackUrl={getPlaybackUrl}
          openExternally={openExternally}
        />
        {test ? (
          <footer className="clip-player-help">
            If the picture is blank, try borderless or windowed mode. If sound is missing, check
            your PC audio and microphone settings.
          </footer>
        ) : (
          <footer className="clip-player-actions">
            <p role={feedback?.failed ? 'alert' : 'status'}>{feedback?.message}</p>
            <div className="clip-player-buttons">
              <button
                className="button"
                aria-disabled={!revealClip || Boolean(feedback?.pending)}
                onClick={showInFolder}
              >
                <FolderOpen size={16} /> Show in folder
              </button>
              <div className="clip-player-navigation" role="group" aria-label="Clip navigation">
                <button
                  className="button"
                  aria-disabled={!onPrevious}
                  onClick={onPrevious ?? undefined}
                >
                  <ChevronLeft size={16} /> Previous clip
                </button>
                <button className="button" aria-disabled={!onNext} onClick={onNext ?? undefined}>
                  Next clip <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </footer>
        )}
      </div>
    </dialog>
  );
}
