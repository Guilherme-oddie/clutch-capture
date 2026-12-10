import test from 'node:test';
import assert from 'node:assert/strict';
import { createUiStatePublisher, overlayState } from '../src/main/ui-state.js';

function windowFixture() {
  const messages = [];
  const window = {
    visible: true,
    minimized: false,
    destroyed: false,
    isVisible() {
      return this.visible;
    },
    isMinimized() {
      return this.minimized;
    },
    isDestroyed() {
      return this.destroyed;
    },
    webContents: {
      send(channel, value) {
        messages.push({ channel, value: structuredClone(value) });
      },
    },
  };
  return { window, messages };
}

const initialState = () => ({
  recording: true,
  game: 'cs2',
  bufferSeconds: 4.25,
  pendingCount: 0,
  clips: [{ id: 'old-clip', label: 'Ace' }],
  recordings: [{ id: 'old-recording', label: 'Counter-Strike 2 gameplay' }],
  events: [{ id: 'old-event', type: 'double-kill' }],
  captureDiagnostics: { video: { gameFrames: 60 } },
});

test('dashboard deltas preserve the library while capture diagnostics advance', () => {
  const { window: dashboard, messages } = windowFixture();
  const publisher = createUiStatePublisher();
  const state = initialState();
  publisher.publish({ dashboard }, state);
  const consumer = { ...messages[0].value };
  const next = { ...state, captureDiagnostics: { video: { gameFrames: 120 } } };
  publisher.publish({ dashboard }, next);
  assert.equal('clips' in messages[1].value, false);
  assert.equal('recordings' in messages[1].value, false);
  assert.equal('events' in messages[1].value, false);
  Object.assign(consumer, messages[1].value);
  assert.deepEqual(consumer, next);

  const saved = {
    ...next,
    clips: [{ id: 'new-clip' }, ...next.clips],
    recordings: [{ id: 'new-recording' }, ...next.recordings],
  };
  publisher.publish({ dashboard }, saved);
  Object.assign(consumer, messages[2].value);
  assert.deepEqual(consumer, saved);
  const deleted = { ...saved, clips: [], recordings: [], events: [] };
  publisher.publish({ dashboard }, deleted);
  Object.assign(consumer, messages[3].value);
  assert.deepEqual(consumer, deleted);
});

test('hidden and minimized dashboards receive no states and catch up on restore', () => {
  const { window: dashboard, messages } = windowFixture();
  const publisher = createUiStatePublisher();
  const state = initialState();
  publisher.publish({ dashboard }, state);
  dashboard.minimized = true;
  const saved = { ...state, clips: [{ id: 'saved-while-playing' }], pendingCount: 1 };
  publisher.publish({ dashboard }, saved);
  assert.equal(messages.length, 1);
  dashboard.minimized = false;
  dashboard.visible = false;
  publisher.publish({ dashboard }, saved);
  assert.equal(messages.length, 1);
  dashboard.visible = true;
  publisher.publish({ dashboard }, saved);
  const consumer = { ...messages[0].value, ...messages[1].value };
  assert.deepEqual(consumer, saved);
});

test('reloaded and replaced dashboards receive complete collections', () => {
  const first = windowFixture();
  const second = windowFixture();
  const publisher = createUiStatePublisher();
  const state = initialState();
  publisher.publish({ dashboard: first.window }, state);
  publisher.resetDashboard();
  publisher.publish({ dashboard: first.window }, state);
  assert.deepEqual(first.messages[1].value, state);
  publisher.publish({ dashboard: second.window }, state);
  assert.deepEqual(second.messages[0].value, state);
  second.window.destroyed = true;
  publisher.publish({ dashboard: second.window }, state);
  assert.equal(second.messages.length, 1);
});

test('overlay receives only meaningful progress changes even while dashboard sleeps', () => {
  const { window: dashboard, messages: mainMessages } = windowFixture();
  const { window: overlay, messages } = windowFixture();
  const publisher = createUiStatePublisher();
  dashboard.minimized = true;
  const state = initialState();
  publisher.publish({ dashboard, overlay }, state);
  assert.deepEqual(messages[0].value, {
    recording: true,
    game: 'cs2',
    bufferSeconds: 4,
    pendingCount: 0,
  });
  publisher.publish(
    { dashboard, overlay },
    {
      ...state,
      bufferSeconds: 4.75,
      clips: [],
      recordings: [],
      captureDiagnostics: null,
    },
  );
  assert.equal(messages.length, 1);
  publisher.publish({ dashboard, overlay }, { ...state, bufferSeconds: 5.1 });
  publisher.publish({ dashboard, overlay }, { ...state, pendingCount: 1 });
  publisher.publish({ dashboard, overlay }, { ...state, recording: false });
  assert.equal(messages.length, 4);
  assert.equal(mainMessages.length, 0);
  assert.equal('clips' in overlayState(state), false);
  assert.equal('recordings' in overlayState(state), false);
});

test('steady-state payload stays small with a thousand saved highlights', () => {
  const { window: dashboard, messages } = windowFixture();
  const publisher = createUiStatePublisher();
  const state = {
    ...initialState(),
    clips: Array.from({ length: 1000 }, (_, id) => ({
      id: `clip-${id}`,
      label: `Highlight ${id}`,
      path: `C:/Videos/highlight-${id}.mp4`,
    })),
  };
  publisher.publish({ dashboard }, state);
  publisher.publish({ dashboard }, { ...state, bufferSeconds: 5 });
  const initialBytes = Buffer.byteLength(JSON.stringify(messages[0].value));
  const updateBytes = Buffer.byteLength(JSON.stringify(messages[1].value));
  assert.ok(updateBytes < initialBytes / 100);
  assert.equal(messages[0].value.clips.length, 1000);
});
