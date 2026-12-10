import { randomUUID } from 'node:crypto';

const durationSeconds = 10;

/** Own a single temporary capture and keep its lifecycle separate from normal highlights. */
export function createQuickCapture({
  startCapture,
  stopCapture,
  cancelSample,
  discard,
  inspect,
  onChange = () => {},
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let active = null;
  let result = null;
  let error = null;
  let disposed = false;

  function getState() {
    return {
      phase: active?.phase ?? (result ? 'ready' : error ? 'error' : 'idle'),
      elapsedSeconds:
        active?.startedAt === undefined
          ? 0
          : Math.max(0, Math.min(durationSeconds, Math.floor((now() - active.startedAt) / 1000))),
      durationSeconds,
      clipId: result?.clip.id ?? null,
      metrics: result?.metrics ?? null,
      error,
    };
  }

  async function discardResult(clip) {
    if (!clip) return;
    await discard(clip).catch(() => {});
  }

  function finish(job, mode, failure) {
    if (job !== active) return Promise.resolve();
    if (mode !== 'complete') {
      if (failure) job.failure ??= failure;
      if (mode === 'cancel') job.cancelled = true;
      cancelSample();
    }
    if (job.finish) return job.finish;

    clearTimer(job.timer);
    job.phase = 'finishing';
    job.finish = Promise.resolve().then(async () => {
      try {
        await stopCapture();
        if (job.cancelled) return;
        if (job.failure) throw job.failure;
        if (!job.clip)
          throw new Error('No test video was saved. Keep the game window open and retry.');
        const metrics = await inspect(job.clip);
        if (job.failure) throw job.failure;
        if (!job.cancelled && !disposed) result = { clip: job.clip, metrics };
      } catch (failure) {
        if (!job.cancelled) error = failure?.message || 'The capture test failed.';
      } finally {
        if (!result) await discardResult(job.clip);
        active = null;
        onChange();
      }
    });
    onChange();
    return job.finish;
  }

  return {
    getState,
    isActive: () => active !== null,
    testSpec: () => (active && !active.finish ? active.spec : undefined),
    getClip: (id) => (result && result.clip.id === id ? result.clip : null),
    noteRecordingStart(id, startedAt) {
      if (active?.spec.id === id && Number.isFinite(startedAt)) active.startedAt = startedAt;
    },
    acceptClip(clip) {
      if (!clip.quickTest) return false;
      if (active?.spec.id === clip.id && !active.cancelled && !active.failure) active.clip = clip;
      else void discardResult(clip);
      return true;
    },
    async start(sourceId) {
      if (disposed || active) throw new Error('A capture test is already running or unavailable.');
      const previous = result;
      result = null;
      error = null;
      const job = {
        phase: 'starting',
        spec: { id: randomUUID(), seconds: durationSeconds },
      };
      active = job;
      onChange();
      void discardResult(previous?.clip);
      try {
        await startCapture(sourceId, job.spec);
        if (job !== active || job.finish) return;
        job.phase = 'recording';
        job.startedAt ??= now();
        job.timer = setTimer(
          () => void finish(job, 'complete'),
          Math.max(0, durationSeconds * 1000 - (now() - job.startedAt)),
        );
        onChange();
      } catch (failure) {
        if (job === active && !job.finish) await finish(job, 'error', failure);
      }
    },
    fail(failure) {
      if (!active) return false;
      void finish(active, 'error', failure);
      return true;
    },
    cancel() {
      return active ? finish(active, 'cancel') : Promise.resolve();
    },
    async dispose() {
      disposed = true;
      if (active) await finish(active, 'cancel');
      const previous = result;
      result = null;
      await discardResult(previous?.clip);
    },
  };
}
