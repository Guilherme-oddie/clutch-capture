import { useEffect, useRef, useState } from 'react';
import { CAPTURE_PREVIEW_MAX_BYTES } from '../core/capture-preview.js';

/** Keep image updates local so preview FPS never becomes the dashboard's render rate. */
export function CapturePreview({ recording, placeholder, children }) {
  const [image, setImage] = useState('');
  const imageURL = useRef('');
  const recordingNow = useRef(recording);
  recordingNow.current = recording;

  useEffect(() => {
    const clear = () => {
      if (imageURL.current) URL.revokeObjectURL(imageURL.current);
      imageURL.current = '';
      setImage('');
    };
    if (!recording) {
      clear();
      return;
    }
    const unsubscribe = window.clutch?.onCapturePreview((bytes) => {
      if (
        !recordingNow.current ||
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength > CAPTURE_PREVIEW_MAX_BYTES
      )
        return;
      const previous = imageURL.current;
      const next = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      imageURL.current = next;
      setImage(next);
      if (previous) URL.revokeObjectURL(previous);
    });
    return () => {
      unsubscribe?.();
      clear();
    };
  }, [recording]);

  return (
    <div className={`video-stage ${image ? 'has-stream' : ''}`}>
      {image ? (
        <img src={image} className="capture-preview" alt="Prévia da janela capturada" />
      ) : (
        placeholder
      )}
      {children}
    </div>
  );
}
