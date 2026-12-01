import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoginStartup } from '../src/main/login-startup.js';

function fixture(overrides = {}) {
  let settings = { openAtLogin: false, executableWillLaunchAtLogin: false };
  const writes = [];
  const reads = [];
  const app = {
    isPackaged: true,
    getLoginItemSettings(options) {
      reads.push(options);
      return settings;
    },
    setLoginItemSettings(options) {
      writes.push(options);
      settings = {
        openAtLogin: options.openAtLogin,
        executableWillLaunchAtLogin: options.openAtLogin,
      };
    },
  };
  const startup = createLoginStartup({
    app,
    platform: 'win32',
    execPath: 'C:\\Users\\Test User\\Apps\\Clutch Capture.exe',
    portableExecutable: '',
    ...overrides,
  });
  return { startup, writes, reads, app, setValue: (value) => (settings = value) };
}

test('startup is opt-in, uses an exact path and background argument, and can be removed', () => {
  const { startup, writes, reads } = fixture();
  assert.deepEqual(startup.getStatus(), { supported: true, enabled: false, error: '' });
  assert.equal(writes.length, 0);
  assert.equal(startup.setEnabled(true).enabled, true);
  assert.deepEqual(writes[0], {
    path: 'C:\\Users\\Test User\\Apps\\Clutch Capture.exe',
    args: ['--background'],
    openAtLogin: true,
  });
  assert.deepEqual(reads.at(-1), { path: writes[0].path, args: writes[0].args });
  assert.equal(startup.setEnabled(false).enabled, false);
});

test('uses the original portable executable instead of its extracted temporary executable', () => {
  const { startup, writes } = fixture({
    execPath: 'C:\\Temp\\unpacked\\Clutch Capture.exe',
    portableExecutable: 'D:\\Apps\\Clutch Capture Portable.exe',
  });
  startup.setEnabled(true);
  assert.equal(writes[0].path, 'D:\\Apps\\Clutch Capture Portable.exe');
});

test('registration uses the AppUserModelID entry read by Electron rather than a custom name', () => {
  const appId = 'com.clutchcapture.desktop';
  const entries = new Map();
  const app = {
    isPackaged: true,
    setLoginItemSettings(options) {
      const key = options.name || appId;
      if (options.openAtLogin) entries.set(key, options);
      else entries.delete(key);
    },
    getLoginItemSettings(options) {
      const entry = entries.get(appId);
      return {
        openAtLogin: Boolean(
          entry && entry.path === options.path && entry.args.join(' ') === options.args.join(' '),
        ),
        executableWillLaunchAtLogin: [...entries.values()].some(
          (value) => value.path === options.path,
        ),
      };
    },
  };
  const { startup } = fixture({ app });
  assert.equal(startup.setEnabled(true).enabled, true);
  assert.deepEqual([...entries.keys()], [appId]);
  assert.equal(startup.setEnabled(false).enabled, false);
  assert.equal(entries.size, 0);
});

test('reading respects Windows-disabled startup without registering it again', () => {
  const { startup, writes, setValue } = fixture();
  setValue({ openAtLogin: true, executableWillLaunchAtLogin: false });
  assert.equal(startup.getStatus().enabled, false);
  assert.equal(writes.length, 0);
});

test('development, tests and unsupported platforms cannot modify login settings', () => {
  for (const options of [
    { platform: 'linux' },
    { disabled: true },
    { app: { isPackaged: false } },
  ]) {
    const { startup, writes } = fixture(options);
    assert.equal(startup.getStatus().supported, false);
    assert.throws(() => startup.setEnabled(true), /packaged Windows app/);
    assert.equal(writes.length, 0);
  }
});

test('reports rejected and failed Windows registrations instead of claiming startup is enabled', () => {
  const { app } = fixture();
  app.setLoginItemSettings = () => {};
  const { startup } = fixture({ app });
  assert.throws(() => startup.setEnabled(true), /did not apply/);
  assert.match(startup.getStatus().error, /did not apply/);
  app.setLoginItemSettings = () => {
    throw new Error('Registry unavailable');
  };
  assert.throws(() => startup.setEnabled(true), /Registry unavailable/);
  assert.equal(startup.getStatus().enabled, false);
});
