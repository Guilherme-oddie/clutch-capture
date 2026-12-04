const assert = require('node:assert/strict');

// This script changes a disposable runner's installation and current-user registry.
// Fail before any mutation on developer machines or self-hosted runners.
assert.ok(
  process.env.GITHUB_ACTIONS === 'true' &&
    process.env.RUNNER_OS === 'Windows' &&
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.platform === 'win32',
  'Installer verification is restricted to a GitHub-hosted Windows Actions runner.',
);

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const root = path.resolve(__dirname, '../..');
assert.equal(path.resolve(process.env.GITHUB_WORKSPACE || ''), root);
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
assert.ok(
  typeof version === 'string' &&
    version.length <= 64 &&
    !/\s/.test(version) &&
    /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(version),
  'A stable semantic version X.Y.Z is required.',
);
assert.ok(path.isAbsolute(process.env.LOCALAPPDATA || ''));
assert.ok(path.isAbsolute(process.env.APPDATA || ''));
const localRoot = fs.realpathSync.native(process.env.LOCALAPPDATA);
const roamingRoot = fs.realpathSync.native(process.env.APPDATA);
const installDirectory = path.join(localRoot, 'Programs/ClutchCapture');
const dataDirectory = path.join(roamingRoot, 'Clutch Capture');
const executable = path.join(installDirectory, 'ClutchCapture.exe');
const sentinel = path.join(dataDirectory, 'installer-ci-sentinel.txt');
const marker = `Clutch Capture installer CI ${randomUUID()}`;
const installer = path.join(root, `release/ClutchCapture-Setup-${version}-x64.exe`);
const unpacked = path.join(root, 'release/win-unpacked');
const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const startupValue = `"${executable}" --background`;
const powershell = path.join(
  process.env.SystemRoot,
  'System32/WindowsPowerShell/v1.0/powershell.exe',
);
const reg = path.join(process.env.SystemRoot, 'System32/reg.exe');
const taskkill = path.join(process.env.SystemRoot, 'System32/taskkill.exe');
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let ownsData = false;
let ownsInstallation = false;
let ownsRunValue = false;
let failure;
const results = [];

function command(file, args) {
  return execFileSync(file, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function state() {
  return JSON.parse(
    command(powershell, [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'
       $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run')
       $value = $null
       try { if ($key) { $value = $key.GetValue('com.clutchcapture.desktop', $null) } } finally { if ($key) { $key.Dispose() } }
       $apps = @(Get-Process -Name ClutchCapture -ErrorAction SilentlyContinue | ForEach-Object { @{ pid = $_.Id; path = $_.Path } })
       @{ runValue = $value; processes = $apps } | ConvertTo-Json -Compress -Depth 4`,
    ]),
  );
}

function noApp() {
  assert.equal(state().processes.length, 0, 'The installer must not launch ClutchCapture.exe.');
}

function inside(parent, target) {
  const relative = path.relative(parent, target);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function ownedPath(parent, target) {
  const resolved = fs.realpathSync.native(target);
  assert.equal(
    resolved.toLowerCase(),
    path.resolve(target).toLowerCase(),
    'Refuse a redirected cleanup path.',
  );
  assert.ok(inside(parent, resolved), 'Cleanup path is outside its permitted parent.');
  return resolved;
}

function checkSentinel() {
  ownedPath(roamingRoot, dataDirectory);
  assert.equal(
    fs.readFileSync(sentinel, 'utf8'),
    marker,
    'Installer lifecycle removed or changed user data.',
  );
}

function verifyInstalled() {
  ownedPath(localRoot, installDirectory);
  const files = [
    'ClutchCapture.exe',
    'resources/app.asar',
    'resources/tray.png',
    'resources/app.asar.unpacked/node_modules/audify/build/Release/audify.node',
    'resources/app.asar.unpacked/node_modules/audify/build/Release/opus.dll',
    'resources/app.asar.unpacked/node_modules/audify/build/Release/rtaudio.dll',
    'resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg.exe',
  ];
  for (const file of files) {
    const installed = path.join(installDirectory, file);
    ownedPath(installDirectory, installed);
    assert.equal(
      hash(installed),
      hash(path.join(unpacked, file)),
      `Installed file differs: ${file}`,
    );
  }
  checkSentinel();
  return files.length;
}

async function silent(file) {
  const child = spawn(file, ['/S'], { windowsHide: true, stdio: 'ignore', shell: false });
  const completion = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const deadline = Date.now() + 60000;
  let result;
  try {
    while (!result) {
      noApp();
      assert.ok(Date.now() < deadline, 'Silent installer/uninstaller timed out.');
      result = await Promise.race([completion, sleep(500).then(() => null)]);
    }
    assert.ifError(result.error);
    assert.equal(result.code, 0, 'Silent installer/uninstaller returned a failure.');
    for (let index = 0; index < 4; index++) {
      await sleep(500);
      noApp();
    }
  } finally {
    if (!result && child.pid) {
      // Stop only the installer process tree created by this invocation.
      try {
        command(taskkill, ['/PID', String(child.pid), '/T', '/F']);
      } catch {}
    }
  }
}

function uninstaller() {
  const names = fs
    .readdirSync(installDirectory)
    .filter((name) => /^Uninstall .*\.exe$/i.test(name));
  assert.equal(names.length, 1, 'Expected exactly one generated NSIS uninstaller.');
  const file = path.join(installDirectory, names[0]);
  ownedPath(installDirectory, file);
  return file;
}

async function waitForUninstall() {
  const deadline = Date.now() + 60000;
  while (fs.existsSync(executable) || state().runValue !== null) {
    assert.ok(Date.now() < deadline, 'Uninstall did not remove the executable and startup entry.');
    noApp();
    await sleep(500);
  }
  checkSentinel();
}

function rejectLinks(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    assert.ok(!fs.lstatSync(target).isSymbolicLink(), 'Refuse recursive cleanup through a link.');
    ownedPath(installDirectory, target);
    if (entry.isDirectory()) rejectLinks(target);
  }
}

(async () => {
  try {
    assert.ok(fs.existsSync(installer), 'The freshly built installer is missing.');
    assert.ok(!fs.existsSync(installDirectory), 'Refuse to replace an existing installation.');
    assert.ok(!fs.existsSync(dataDirectory), 'Refuse to change existing user data.');
    const initial = state();
    assert.equal(initial.runValue, null, 'Refuse to overwrite an existing Windows startup value.');
    assert.equal(initial.processes.length, 0, 'Clutch Capture must not already be running.');
    fs.mkdirSync(dataDirectory);
    ownsData = true;
    fs.writeFileSync(sentinel, marker, { flag: 'wx' });

    ownsInstallation = true;
    await silent(installer);
    const fileCount = verifyInstalled();
    assert.equal(state().runValue, null, 'Installation must leave Windows startup off.');
    results.push({
      stage: 'install',
      matchingFiles: fileCount,
      userDataPreserved: true,
      appLaunched: false,
    });

    ownsRunValue = true;
    command(reg, [
      'add',
      runKey,
      '/v',
      'com.clutchcapture.desktop',
      '/t',
      'REG_SZ',
      '/d',
      startupValue,
      '/f',
      '/reg:64',
    ]);
    assert.equal(state().runValue, startupValue);
    await silent(installer);
    verifyInstalled();
    assert.equal(state().runValue, startupValue, 'An update must preserve the startup preference.');
    results.push({
      stage: 'reinstall',
      matchingFiles: fileCount,
      userDataPreserved: true,
      startupPreserved: true,
      appLaunched: false,
    });

    await silent(uninstaller());
    await waitForUninstall();
    results.push({
      stage: 'uninstall',
      executableRemoved: true,
      startupRemoved: true,
      userDataPreserved: true,
      appLaunched: false,
    });
  } catch (error) {
    failure = error;
  } finally {
    const cleanupErrors = [];
    const cleanup = (action) => {
      try {
        action();
      } catch (error) {
        cleanupErrors.push(error.message);
      }
    };
    // A defective installer may have started our own executable; never kill another path.
    if (ownsInstallation)
      cleanup(() => {
        for (const app of state().processes) {
          assert.equal(path.resolve(app.path || '').toLowerCase(), executable.toLowerCase());
          command(taskkill, ['/PID', String(app.pid), '/T', '/F']);
        }
      });
    if (ownsRunValue)
      cleanup(() => {
        const current = state().runValue;
        if (current === null) return;
        assert.equal(current, startupValue, 'Refuse to remove an unowned startup value.');
        command(reg, ['delete', runKey, '/v', 'com.clutchcapture.desktop', '/f', '/reg:64']);
      });
    if (ownsInstallation && fs.existsSync(installDirectory))
      cleanup(() => {
        const target = ownedPath(localRoot, installDirectory);
        assert.equal(target.toLowerCase(), installDirectory.toLowerCase());
        rejectLinks(target);
        fs.rmSync(target, { recursive: true, force: true });
      });
    if (ownsData && fs.existsSync(dataDirectory))
      cleanup(() => {
        ownedPath(roamingRoot, dataDirectory);
        if (fs.existsSync(sentinel)) {
          assert.equal(fs.readFileSync(sentinel, 'utf8'), marker);
          fs.unlinkSync(sentinel);
        }
        // Remove only our empty directory, never files created by an unexpected process.
        fs.rmdirSync(dataDirectory);
      });
    if (cleanupErrors.length)
      failure ||= new Error(`Installer cleanup failed: ${cleanupErrors.join('; ')}`);
    console.log(
      JSON.stringify(
        { installerLifecycle: !failure, ciOnly: true, results, cleanupErrors },
        null,
        2,
      ),
    );
  }
  if (failure) throw failure;
})().catch((error) => {
  console.error(`Installer lifecycle failed: ${error.message}`);
  process.exitCode = 1;
});
