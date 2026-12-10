const controllerCount = 4;
const connectedPollMs = 30;
const disconnectedPollMs = 2000;
const pressThreshold = 96;
const releaseThreshold = 64;

/** Watch one shortcut while the recorder is accepting highlights. */
export function createControllerShortcut({
  createReader,
  onTrigger,
  onError = () => {},
  now = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let reader;
  let enabled = false;
  let timer = null;
  let slots = [];

  function schedule(delay) {
    timer = setTimer(poll, delay);
    timer?.unref?.();
  }

  function poll() {
    timer = null;
    if (!enabled) return;
    const time = now();
    let next = Infinity;
    let triggered = false;
    try {
      reader ??= createReader();
      for (const [index, slot] of slots.entries()) {
        if (slot.next <= time) {
          const state = reader(index);
          if (state === null) {
            slot.connected = false;
            slot.triggerPressed = false;
            slot.combination = false;
            slot.next = time + disconnectedPollMs;
          } else {
            const threshold = slot.triggerPressed ? releaseThreshold : pressThreshold;
            slot.triggerPressed = state.rightTrigger >= threshold;
            const combination = state.backPressed && slot.triggerPressed;
            // Seed newly observed controllers so a held shortcut cannot mark by itself.
            if (slot.connected && combination && !slot.combination) triggered = true;
            slot.connected = true;
            slot.combination = combination;
            slot.next = time + connectedPollMs;
          }
        }
        next = Math.min(next, slot.next);
      }
    } catch (error) {
      // Retry next capture if Windows or the native reader stops responding.
      reader = undefined;
      onError(error);
      return;
    }
    if (enabled) schedule(Math.max(0, next - now()));
    if (triggered) onTrigger();
  }

  return {
    setEnabled(active) {
      if (active === enabled) return;
      enabled = active;
      if (enabled) {
        slots = Array.from({ length: controllerCount }, () => ({
          connected: false,
          triggerPressed: false,
          combination: false,
          next: -Infinity,
        }));
        schedule(0);
      } else {
        if (timer !== null) clearTimer(timer);
        timer = null;
        slots = [];
      }
    },
  };
}
