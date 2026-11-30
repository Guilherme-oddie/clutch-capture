/** Share one enumeration across activation events and revisit a newly selected game afterwards. */
export function createSourceRefresh({ getGame, canRefresh, refresh }) {
  let pending = null;
  let revisit = false;
  let disposed = false;
  const request = () => {
    if (disposed || !canRefresh()) return Promise.resolve();
    const game = getGame();
    if (pending) {
      if (pending.game !== game) revisit = true;
      return pending.promise;
    }
    const operation = { game, promise: null };
    pending = operation;
    operation.promise = (async () => refresh(game))().finally(() => {
      pending = null;
      const changedGame = revisit && getGame() !== operation.game;
      revisit = false;
      if (changedGame && !disposed) return request();
    });
    return operation.promise;
  };
  return {
    request,
    dispose() {
      disposed = true;
      revisit = false;
    },
  };
}

/** Returning from a game may restore its window; no polling or background enumeration. */
export function observeSourceActivation({ windowTarget, documentTarget, refresh }) {
  const activated = () => {
    if (documentTarget.visibilityState !== 'hidden') void refresh();
  };
  windowTarget.addEventListener('focus', activated);
  documentTarget.addEventListener('visibilitychange', activated);
  return () => {
    windowTarget.removeEventListener('focus', activated);
    documentTarget.removeEventListener('visibilitychange', activated);
  };
}
