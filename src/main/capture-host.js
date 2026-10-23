const CONTROL_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 100;

function cancelled() {
  const error = new Error('A preparação da captura foi cancelada.');
  error.name = 'AbortError';
  return error;
}

function observe(promise) {
  // Lifecycle events can reject an operation before its caller attaches a handler.
  void promise.catch(() => {});
  return promise;
}

function waitFor(promise, signal, timeoutMs, timeoutMessage) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve(value);
    };
    const aborted = () => finish(signal.reason || cancelled());
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve(promise).then(
      (value) => finish(null, value),
      (error) => finish(error || new Error('O processo da captura falhou.')),
    );
    if (signal.aborted) aborted();
    else if (timeoutMs) {
      timer = setTimeout(
        () =>
          finish(
            new Error(timeoutMessage || 'O processo da captura não respondeu em 10 segundos.'),
          ),
        timeoutMs,
      );
    }
  });
}

/** Own one disposable capture renderer independently of the visible application UI. */
export function createCaptureHost({ createWindow, url, onUnexpectedClose = () => {} }) {
  if (typeof createWindow !== 'function' || typeof url !== 'string' || !url)
    throw new TypeError('A janela e o endereço do processo de captura são obrigatórios.');

  let worker = null;
  let destroyRequested = false;
  let destroyPromise;
  let previewEnabled = false;

  const alive = (entry) =>
    !entry.closed && !entry.window.isDestroyed() && !entry.contents.isDestroyed?.();

  const release = (entry) => {
    if (!entry.cleanupSettled || !entry.closed) return;
    clearTimeout(entry.readyTimer);
    entry.window.removeListener('closed', entry.onClosed);
    entry.contents.removeListener('render-process-gone', entry.onGone);
    if (worker === entry) worker = null;
  };

  function cleanup(entry, skipHostStop = false) {
    if (entry.cleanupPromise) return entry.cleanupPromise;
    entry.stopping = true;
    entry.expectedClose = true;
    entry.phase = 'stopping';
    clearTimeout(entry.readyTimer);
    entry.startAbort.abort(cancelled());
    entry.cleanupPromise = observe(
      (async () => {
        let result;
        try {
          if (!skipHostStop && entry.ready && alive(entry)) {
            // Do not wait for start(): stop() cancels its pending device requests.
            result = await waitFor(
              entry.contents.executeJavaScript('window.clutchCaptureHost?.stop()'),
              entry.endAbort.signal,
              STOP_TIMEOUT_MS,
              'A finalização da captura não respondeu em 180 segundos.',
            );
          }
        } finally {
          try {
            if (!entry.window.isDestroyed()) entry.window.destroy();
            if (entry.window.isDestroyed() && !entry.closed) entry.onClosed();
            await entry.whenClosed;
          } finally {
            entry.cleanupSettled = true;
            release(entry);
          }
        }
        return result;
      })(),
    );
    return entry.cleanupPromise;
  }

  function unexpected(entry, error) {
    if (entry.expectedClose || entry.notified) return;
    entry.notified = true;
    entry.startAbort.abort(error);
    entry.endAbort.abort(error);
    void cleanup(entry, true).catch(() => {});
    try {
      observe(Promise.resolve(onUnexpectedClose(error)));
    } catch {
      // A notification callback must not prevent releasing a crashed worker.
    }
  }

  function applyPreview(entry) {
    const operation = entry.previewTail.then(async () => {
      if (!entry.ready || entry.stopping || !alive(entry)) return false;
      const desired = previewEnabled;
      if (entry.previewApplied === desired) return true;
      await waitFor(
        entry.contents.executeJavaScript(
          `window.clutchCaptureHost.setPreviewEnabled(${JSON.stringify(desired)})`,
        ),
        entry.endAbort.signal,
        CONTROL_TIMEOUT_MS,
      );
      entry.previewApplied = desired;
      return true;
    });
    entry.previewTail = operation.catch(() => {});
    return observe(operation);
  }

  function start(config = {}) {
    if (destroyRequested)
      return observe(Promise.reject(new Error('O processo de captura foi encerrado.')));
    if (worker)
      return observe(Promise.reject(new Error('Uma captura já está ativa ou sendo finalizada.')));

    let serialized;
    let window;
    try {
      serialized = JSON.stringify(config);
      if (serialized === undefined) throw new TypeError('Configuração de captura inválida.');
      window = createWindow();
    } catch (error) {
      return observe(Promise.reject(error));
    }

    const entry = {
      window,
      contents: window.webContents,
      phase: 'loading',
      ready: false,
      closed: false,
      stopping: false,
      expectedClose: false,
      notified: false,
      cleanupSettled: false,
      startAbort: new AbortController(),
      endAbort: new AbortController(),
      previewTail: Promise.resolve(),
    };
    entry.whenClosed = new Promise((resolve) => {
      entry.resolveClosed = resolve;
    });
    entry.onClosed = () => {
      if (entry.closed) return;
      entry.closed = true;
      entry.resolveClosed();
      const error = new Error('A janela do processo de captura foi fechada.');
      entry.startAbort.abort(error);
      entry.endAbort.abort(error);
      unexpected(entry, error);
      release(entry);
    };
    entry.onGone = (_event, details) => {
      const reason = details?.reason ? ` (${details.reason})` : '';
      const error = new Error(`O processo da captura foi interrompido${reason}.`);
      entry.startAbort.abort(error);
      entry.endAbort.abort(error);
      unexpected(entry, error);
    };
    worker = entry;
    window.on('closed', entry.onClosed);
    entry.contents.on('render-process-gone', entry.onGone);
    entry.readyTimer = setTimeout(
      () => entry.startAbort.abort(new Error('A captura não ficou pronta em 10 segundos.')),
      CONTROL_TIMEOUT_MS,
    );

    entry.startPromise = observe(
      (async () => {
        try {
          if (window.isDestroyed()) {
            entry.onClosed();
            throw entry.startAbort.signal.reason;
          }
          await waitFor(window.loadURL(url), entry.startAbort.signal);
          while (true) {
            const ready = await waitFor(
              entry.contents.executeJavaScript('Boolean(window.clutchCaptureHost?.ready)'),
              entry.startAbort.signal,
            );
            if (ready === true) break;
            let timer;
            try {
              await waitFor(
                new Promise((resolve) => {
                  timer = setTimeout(resolve, READY_POLL_MS);
                }),
                entry.startAbort.signal,
              );
            } finally {
              clearTimeout(timer);
            }
          }
          if (entry.stopping || entry.startAbort.signal.aborted)
            throw entry.startAbort.signal.reason || cancelled();
          clearTimeout(entry.readyTimer);
          entry.ready = true;
          entry.phase = 'starting';
          await waitFor(applyPreview(entry), entry.startAbort.signal);
          if (entry.stopping || entry.startAbort.signal.aborted)
            throw entry.startAbort.signal.reason || cancelled();
          const result = await waitFor(
            entry.contents.executeJavaScript(`window.clutchCaptureHost.start(${serialized})`),
            entry.startAbort.signal,
          );
          if (entry.stopping || !alive(entry)) throw cancelled();
          entry.phase = 'running';
          return result;
        } catch (error) {
          await cleanup(entry).catch(() => {});
          throw error;
        }
      })(),
    );
    return entry.startPromise;
  }

  function stop() {
    return worker ? cleanup(worker) : Promise.resolve();
  }

  function destroy() {
    if (destroyPromise) return destroyPromise;
    destroyRequested = true;
    destroyPromise = stop();
    return destroyPromise;
  }

  return {
    getWindow: () => (worker && alive(worker) ? worker.window : null),
    getPhase: () => worker?.phase || (destroyRequested ? 'destroyed' : 'idle'),
    isSender: (event) =>
      Boolean(
        worker &&
        alive(worker) &&
        event?.senderFrame &&
        event.sender === worker.contents &&
        event.senderFrame === worker.contents.mainFrame,
      ),
    start,
    stop,
    destroy,
    setPreviewEnabled(enabled) {
      previewEnabled = Boolean(enabled);
      return worker ? applyPreview(worker) : Promise.resolve(false);
    },
  };
}
