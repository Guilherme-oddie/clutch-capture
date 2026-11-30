export const HIGHLIGHT_QUEUE_FULL = 'HIGHLIGHT_QUEUE_FULL';

/** Backpressure rejects a new mark without stopping the continuous capture. */
export function createHighlightErrorReporter({ onNotice, onError, now = Date.now }) {
  let lastNoticeAt = null;
  return (error) => {
    if (error?.code !== HIGHLIGHT_QUEUE_FULL) {
      onError(error);
      return false;
    }
    const timestamp = now();
    if (lastNoticeAt === null || timestamp - lastNoticeAt >= 5000 || timestamp < lastNoticeAt) {
      lastNoticeAt = timestamp;
      onNotice(
        'The highlight queue is full. New marks will be ignored until space becomes available; capture continues.',
      );
    }
    return true;
  };
}
