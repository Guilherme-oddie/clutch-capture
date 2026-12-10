/** Main owns final exports after the renderer has released its inputs and flushed IPC. */
export function createCaptureFinalizer({
  stopAudio,
  stopEngine,
  waitForInputClosed = () => Promise.resolve(),
  onSettled,
  onError = () => {},
}) {
  for (const callback of [stopAudio, stopEngine, waitForInputClosed, onSettled, onError]) {
    if (typeof callback !== 'function') throw new TypeError('Invalid capture finalizer callback.');
  }
  let current = null;
  return {
    stop({ releaseWorker = false } = {}) {
      if (!current) {
        const operation = { detached: false };
        operation.inputClosed = new Promise((resolve, reject) => {
          operation.resolveInput = resolve;
          operation.rejectInput = reject;
        });
        void operation.inputClosed.catch(() => {});
        operation.promise = (async () => {
          try {
            try {
              await stopAudio();
            } finally {
              const finalization = Promise.resolve(stopEngine());
              try {
                Promise.resolve(waitForInputClosed()).then(
                  operation.resolveInput,
                  operation.rejectInput,
                );
              } catch (error) {
                operation.rejectInput(error);
              }
              await finalization;
            }
          } finally {
            onSettled();
          }
        })();
        current = operation;
        operation.promise.then(
          () => {
            operation.resolveInput();
            if (current === operation) current = null;
          },
          (error) => {
            operation.rejectInput(error);
            if (current === operation) current = null;
            if (operation.detached) {
              try {
                onError(error);
              } catch {
                /* Reporting cannot prevent cleanup. */
              }
            }
          },
        );
      }
      if (releaseWorker) {
        current.detached = true;
        return current.inputClosed;
      }
      return current.promise;
    },
  };
}
