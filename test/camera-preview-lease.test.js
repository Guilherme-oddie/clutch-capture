import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { normalizeSettings } from '../src/core/settings.js';
import { useController } from '../src/renderer/use-controller.js';

function fixture(t, { acquire, report = async () => {} }) {
  const originals = new Map(
    ['window', 'document', 'navigator'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  let settings = normalizeSettings();
  const signals = [];
  Object.defineProperties(globalThis, {
    window: {
      configurable: true,
      value: {
        clutch: {
          saveSettings: async (patch) => (settings = normalizeSettings({ ...settings, ...patch })),
          reportCameraPreviewActive: async (active) => {
            signals.push(active);
            await report(active);
          },
        },
      },
    },
    document: { configurable: true, value: { hidden: false } },
    navigator: {
      configurable: true,
      value: { mediaDevices: { getUserMedia: acquire, enumerateDevices: async () => [] } },
    },
  });
  let controller;
  // Effects are intentionally absent: only mocked device and bridge APIs can run.
  renderToString(
    createElement(function Harness() {
      controller = useController();
      return null;
    }),
  );
  t.after(() => {
    controller.actions.stopCameraPreview();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { actions: controller.actions, signals };
}

function videoStream() {
  const track = {
    readyState: 'live',
    stop() {
      this.readyState = 'ended';
    },
    addEventListener() {},
    getSettings: () => ({ width: 640, height: 480 }),
  };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } };
}

test('a canceled pending camera request keeps automation blocked until its tracks are released', async (t) => {
  let resolveRequest, entered;
  const requested = new Promise((resolve) => {
    entered = resolve;
  });
  const pending = new Promise((resolve) => {
    resolveRequest = resolve;
  });
  const video = videoStream();
  const { actions, signals } = fixture(t, {
    acquire: () => {
      entered();
      return pending;
    },
    report: async (active) => {
      if (!active) assert.equal(video.track.readyState, 'ended');
    },
  });
  await actions.setWebcamEnabled(true);
  const preview = actions.startCameraPreview();
  await requested;
  assert.equal(signals[0], true, 'the main-process guard is set before requesting a device');
  actions.stopCameraPreview();
  assert(
    signals.every(Boolean),
    'canceling an unresolved permission request must retain its lease',
  );
  resolveRequest(video.stream);
  await preview;
  assert.equal(video.track.readyState, 'ended');
  assert.equal(signals.at(-1), false, 'settling the canceled request releases its lease');
});

test('an active camera preview releases tracks before unblocking automation', async (t) => {
  const video = videoStream();
  const { actions, signals } = fixture(t, {
    acquire: async () => video.stream,
    report: async (active) => {
      if (!active) assert.equal(video.track.readyState, 'ended');
    },
  });
  await actions.setWebcamEnabled(true);
  await actions.startCameraPreview();
  assert.equal(video.track.readyState, 'live');
  assert.equal(signals.at(-1), true, 'the lease remains while a preview owns a stream');
  actions.stopCameraPreview();
  assert.equal(video.track.readyState, 'ended');
  assert.equal(signals.at(-1), false);
});

test('an older canceled request cannot clear the lease of a replacement preview', async (t) => {
  const first = videoStream();
  const second = videoStream();
  let resolveFirst,
    entered,
    requests = 0;
  const requested = new Promise((resolve) => {
    entered = resolve;
  });
  const pending = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  const { actions, signals } = fixture(t, {
    acquire: () => {
      if (requests++ === 0) {
        entered();
        return pending;
      }
      return Promise.resolve(second.stream);
    },
    report: async (active) => {
      if (!active)
        assert(first.track.readyState === 'ended' && second.track.readyState === 'ended');
    },
  });
  await actions.setWebcamEnabled(true);
  const oldPreview = actions.startCameraPreview();
  await requested;
  actions.stopCameraPreview();
  await actions.startCameraPreview();
  resolveFirst(first.stream);
  await oldPreview;
  assert.equal(first.track.readyState, 'ended');
  assert.equal(second.track.readyState, 'live');
  assert(signals.every(Boolean), 'a replacement stream must keep automation blocked');
  actions.stopCameraPreview();
  assert.equal(signals.at(-1), false);
});

test('a failed main-process preview guard prevents opening a device and clears its lease', async (t) => {
  let requests = 0;
  const { actions, signals } = fixture(t, {
    acquire: async () => {
      requests++;
      throw new Error('A device must not be opened.');
    },
    report: async (active) => {
      if (active) throw new Error('The main-process guard is unavailable.');
    },
  });
  await actions.setWebcamEnabled(true);
  await actions.startCameraPreview();
  assert.equal(requests, 0);
  assert.equal(signals.at(-1), false);
});
