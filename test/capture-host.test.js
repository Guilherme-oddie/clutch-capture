import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCaptureHost } from '../src/main/capture-host.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function until(predicate) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.fail('Expected lifecycle operation was not reached.');
}

function fixture(options = {}) {
  const windows = [];
  const notifications = [];
  class FakeWindow extends EventEmitter {
    destroyed = false;
    destroyCalls = 0;
    loadedURL = '';
    calls = [];
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        isDestroyed: () => this.destroyed,
        executeJavaScript: (code) => {
          this.calls.push(code);
          if (code.startsWith('Boolean(')) return Promise.resolve(options.ready?.() ?? true);
          if (code.includes('.setPreviewEnabled('))
            return options.preview?.(code) || Promise.resolve();
          if (code.includes('.start('))
            return options.start?.(code) || Promise.resolve({ recording: true });
          if (code.includes('?.stop()')) return options.stop?.() || Promise.resolve();
          throw new Error('Unexpected script: ' + code);
        },
      });
    }
    isDestroyed() {
      return this.destroyed;
    }
    loadURL(url) {
      this.loadedURL = url;
      return options.load?.() || Promise.resolve();
    }
    destroy() {
      this.destroyCalls++;
      if (options.destroy) return options.destroy(this);
      this.destroyed = true;
      this.emit('closed');
    }
    closeUnexpectedly() {
      this.destroyed = true;
      this.emit('closed');
    }
  }
  const host = createCaptureHost({
    url: 'file:///capture-host.html',
    createWindow: () => {
      const window = new FakeWindow();
      windows.push(window);
      return window;
    },
    onUnexpectedClose: (error) => notifications.push(error),
  });
  return { host, windows, notifications };
}

test('host lazily starts one worker and stops it before allowing a fresh worker', async () => {
  const { host, windows, notifications } = fixture();
  assert.equal(host.getWindow(), null);
  assert.equal(host.getPhase(), 'idle');
  const config = { sourceId: 'window:123:0', label: '"quote"\nnext', fps: 60 };
  assert.deepEqual(await host.start(config), { recording: true });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].loadedURL, 'file:///capture-host.html');
  assert.ok(windows[0].calls.includes(`window.clutchCaptureHost.start(${JSON.stringify(config)})`));
  assert.ok(windows[0].calls.includes('window.clutchCaptureHost.setPreviewEnabled(false)'));
  assert.equal(host.getPhase(), 'running');
  await assert.rejects(host.start({}), /already active/);
  await host.stop();
  assert.equal(windows[0].destroyCalls, 1);
  assert.equal(host.getWindow(), null);
  assert.equal(host.getPhase(), 'idle');
  assert.deepEqual(notifications, []);
  await host.start({});
  assert.equal(windows.length, 2);
  await host.destroy();
});

test('IPC trust requires the current worker webContents and its main frame', async () => {
  const { host, windows } = fixture();
  const starting = host.start({});
  const first = windows[0];
  const event = { sender: first.webContents, senderFrame: first.webContents.mainFrame };
  assert.equal(host.isSender(event), true);
  assert.equal(host.isSender({ ...event, senderFrame: {} }), false);
  assert.equal(host.isSender({ ...event, sender: {} }), false);
  assert.equal(host.isSender({ sender: first.webContents }), false);
  assert.equal(host.isSender(null), false);
  await starting;
  await host.stop();
  assert.equal(host.isSender(event), false);
  await host.start({});
  assert.equal(host.isSender(event), false);
  await host.destroy();
});

test('concurrent starts cannot create a second loading worker', async () => {
  const load = deferred();
  const { host, windows } = fixture({ load: () => load.promise });
  const first = host.start({});
  const rejected = assert.rejects(first, { name: 'AbortError' });
  await assert.rejects(host.start({}), /already active/);
  assert.equal(windows.length, 1);
  await host.stop();
  await rejected;
  assert.equal(
    windows[0].calls.some((code) => code.includes('.start(')),
    false,
  );
  load.resolve();
});

test('stop is sent while start is pending, waits for finalization, and blocks restart', async () => {
  const pendingStart = deferred();
  const pendingStop = deferred();
  let starts = 0;
  const { host, windows, notifications } = fixture({
    start: () => (++starts === 1 ? pendingStart.promise : Promise.resolve({ recording: true })),
    stop: () => pendingStop.promise,
  });
  const starting = host.start({});
  const rejected = assert.rejects(starting, { name: 'AbortError' });
  await until(() => windows[0].calls.some((code) => code.includes('.start(')));
  const stopping = host.stop();
  assert.ok(windows[0].calls.includes('window.clutchCaptureHost?.stop()'));
  assert.equal(host.getPhase(), 'stopping');
  assert.equal(windows[0].destroyCalls, 0);
  assert.equal(host.stop(), stopping);
  await assert.rejects(host.start({}), /already active/);
  pendingStop.resolve();
  await stopping;
  await rejected;
  assert.equal(windows[0].destroyCalls, 1);
  assert.equal(host.getPhase(), 'idle');
  await host.start({ sourceId: 'new-window' });
  pendingStart.resolve({ recording: true });
  await Promise.resolve();
  assert.equal(host.getPhase(), 'running');
  assert.equal(host.getWindow(), windows[1]);
  await host.destroy();
  assert.deepEqual(notifications, []);
});

test('cleanup keeps ownership until the old window has actually closed', async () => {
  let finishDestroy;
  const { host, windows, notifications } = fixture({
    destroy(window) {
      finishDestroy = () => {
        window.destroyed = true;
        window.emit('closed');
      };
    },
  });
  await host.start({});
  const stopping = host.stop();
  await until(() => windows[0].destroyCalls === 1);
  assert.equal(host.getPhase(), 'stopping');
  await assert.rejects(host.start({}), /already active/);
  assert.equal(windows.length, 1);
  finishDestroy();
  await stopping;
  assert.equal(host.getPhase(), 'idle');
  assert.deepEqual(notifications, []);
});

test('a failed native destroy cannot release ownership of a still-live worker', async () => {
  const { host, windows, notifications } = fixture({
    destroy() {
      throw new Error('native close failed');
    },
  });
  await host.start({});
  await assert.rejects(host.stop(), /native close failed/);
  assert.equal(host.getWindow(), windows[0]);
  assert.equal(host.getPhase(), 'stopping');
  await assert.rejects(host.start({}), /already active/);
  windows[0].closeUnexpectedly();
  assert.equal(host.getWindow(), null);
  assert.equal(host.getPhase(), 'idle');
  assert.deepEqual(notifications, []);
});

test('preview intent is retained before readiness and applied without creating a window', async () => {
  const { host, windows } = fixture();
  assert.equal(await host.setPreviewEnabled(true), false);
  assert.equal(windows.length, 0);
  await host.start({});
  assert.ok(windows[0].calls.includes('window.clutchCaptureHost.setPreviewEnabled(true)'));
  await host.setPreviewEnabled(false);
  assert.ok(windows[0].calls.includes('window.clutchCaptureHost.setPreviewEnabled(false)'));
  await host.stop();
  await host.start({});
  assert.ok(windows[1].calls.includes('window.clutchCaptureHost.setPreviewEnabled(false)'));
  await host.destroy();
});

test('destroy is idempotent, cancels loading, and permanently prevents new starts', async () => {
  const load = deferred();
  const { host, windows, notifications } = fixture({ load: () => load.promise });
  const starting = host.start({});
  const rejected = assert.rejects(starting, { name: 'AbortError' });
  const destroying = host.destroy();
  assert.equal(host.destroy(), destroying);
  await destroying;
  await rejected;
  assert.equal(windows[0].destroyCalls, 1);
  assert.equal(host.getPhase(), 'destroyed');
  await assert.rejects(host.start({}), /was shut down/);
  assert.deepEqual(notifications, []);
  load.resolve();
});

test('unexpected close while loading rejects start and reports exactly once', async () => {
  const load = deferred();
  const { host, windows, notifications } = fixture({ load: () => load.promise });
  const starting = host.start({});
  const rejected = assert.rejects(starting, /was closed/);
  windows[0].closeUnexpectedly();
  windows[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await rejected;
  assert.equal(notifications.length, 1);
  assert.equal(host.getWindow(), null);
  assert.equal(host.getPhase(), 'idle');
  load.resolve();
});

test('renderer crash releases a running worker and reports one notification', async () => {
  const { host, windows, notifications } = fixture();
  await host.start({});
  windows[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await host.stop();
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /crashed/);
  assert.equal(windows[0].destroyCalls, 1);
  await host.start({});
  await host.destroy();
  assert.equal(notifications.length, 1);
});

test('failed startup and stop release their worker before surfacing the original error', async () => {
  const startError = new Error('encoder failed');
  const stopError = new Error('export failed');
  const { host, windows, notifications } = fixture({
    start: () => Promise.reject(startError),
    stop: () => Promise.reject(stopError),
  });
  await assert.rejects(host.start({}), (error) => error === startError);
  assert.equal(windows[0].destroyCalls, 1);
  assert.equal(host.getWindow(), null);
  assert.deepEqual(notifications, []);
  const running = fixture({ stop: () => Promise.reject(stopError) });
  await running.host.start({});
  await assert.rejects(running.host.stop(), (error) => error === stopError);
  assert.equal(running.windows[0].destroyCalls, 1);
  assert.equal(running.host.getPhase(), 'idle');
});

test('a stuck load is bounded by readiness timeout without opening a second worker', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, windows, notifications } = fixture({ load: () => new Promise(() => {}) });
  const starting = host.start({});
  const rejected = assert.rejects(starting, /did not become ready within 10 seconds/);
  t.mock.timers.tick(10_000);
  await rejected;
  assert.equal(windows[0].destroyCalls, 1);
  assert.equal(host.getPhase(), 'idle');
  assert.deepEqual(notifications, []);
});

test('readiness polls wait 100 milliseconds and pick up a later ready flag', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let ready = false;
  const { host, windows } = fixture({ ready: () => ready });
  const starting = host.start({});
  await until(() => windows[0].calls.filter((code) => code.startsWith('Boolean(')).length === 1);
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(99);
  assert.equal(windows[0].calls.length, 1);
  ready = true;
  t.mock.timers.tick(1);
  await starting;
  assert.equal(host.getPhase(), 'running');
  await host.destroy();
});

test('stop allows long exports and bounds a hung worker at 180 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, windows } = fixture({ stop: () => new Promise(() => {}) });
  await host.start({});
  const stopping = host.stop();
  const rejected = assert.rejects(stopping, /180 seconds/);
  t.mock.timers.tick(120_000);
  await Promise.resolve();
  assert.equal(windows[0].destroyCalls, 0);
  assert.equal(host.getPhase(), 'stopping');
  t.mock.timers.tick(60_000);
  await rejected;
  assert.equal(windows[0].destroyCalls, 1);
  assert.equal(host.getPhase(), 'idle');
});
