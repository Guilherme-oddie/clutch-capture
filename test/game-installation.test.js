import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildGsiConfig } from '../src/core/settings.js';
import {
  inspectGameInstallation,
  installGameIntegration,
  parseSteamKeyValues,
} from '../src/main/game-installation.js';

const TOKEN = 'a'.repeat(64);
const OTHER_TOKEN = 'b'.repeat(64);
const quote = (value) => JSON.stringify(value);

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'clutch-installation-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const steam = path.join(root, 'Steam');
  const extra = path.join(root, 'Other Steam Library');
  await fs.mkdir(path.join(steam, 'steamapps'), { recursive: true });
  return { root, steam, extra };
}

async function gameAt(root, game) {
  const executable = game === 'dota2' ? 'dota2.exe' : 'cs2.exe';
  const file = path.join(root, 'game', 'bin', 'win64', executable);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, 'synthetic executable fixture; never run');
  return file;
}

async function manifest(library, game, directory) {
  const appid = game === 'dota2' ? '570' : '730';
  await fs.mkdir(path.join(library, 'steamapps'), { recursive: true });
  await fs.writeFile(
    path.join(library, 'steamapps', `appmanifest_${appid}.acf`),
    `"AppState" { "appid" "${appid}" "installdir" ${quote(directory)} }`,
  );
}

async function localConfig(steam, account, launchOptions) {
  const file = path.join(steam, 'userdata', account, 'config', 'localconfig.vdf');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(
    file,
    `"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "570" { "LaunchOptions" ${quote(launchOptions)} } } } } } }`,
  );
}

test('Steam KeyValues handles modern nested paths, comments, escapes and safe object keys', () => {
  const result = parseSteamKeyValues(
    '\uFEFF// path discovery\n"libraryfolders" { "0" { "path" "D:\\\\Steam" "apps" { "730" "123" } } "__proto__" "value" }',
  );
  assert.equal(result.libraryfolders['0'].path, 'D:\\Steam');
  assert.equal(result.libraryfolders['0'].apps['730'], '123');
  assert.equal(result.libraryfolders.__proto__, 'value');
  assert.equal(Object.getPrototypeOf(result.libraryfolders), null);
  for (const source of ['"key" {', '"key" "unfinished', '{ "key" "value" }', '"key" }'])
    assert.throws(() => parseSteamKeyValues(source), TypeError);
  assert.throws(() => parseSteamKeyValues('x'.repeat(1024 * 1024 + 1)), TypeError);
});

test('CS2 is found from a secondary modern Steam library and the actual win64 exe', async (t) => {
  const { steam, extra } = await fixture(t);
  await fs.writeFile(
    path.join(steam, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders" { "0" { "path" ${quote(steam)} } "1" { "path" ${quote(extra)} "apps" { "730" "1" } } }`,
  );
  await manifest(extra, 'cs2', 'Counter-Strike Global Offensive');
  const expected = await gameAt(
    path.join(extra, 'steamapps', 'common', 'Counter-Strike Global Offensive'),
    'cs2',
  );
  const result = await inspectGameInstallation('cs2', { steamRoots: [steam], token: TOKEN });
  assert.equal(result.found, true);
  assert.equal(result.source, 'steam');
  assert.equal(result.executablePath, expected);
  assert.equal(result.configStatus, 'missing');
  assert.equal(
    result.configPath,
    path.join(path.dirname(path.dirname(path.dirname(expected))), 'csgo', 'cfg'),
  );
  assert.equal(result.launchOptionConfigured, true);
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
});

test('legacy Steam libraries and renamed appmanifest installation folders are supported', async (t) => {
  const { steam, extra } = await fixture(t);
  await fs.writeFile(
    path.join(steam, 'steamapps', 'libraryfolders.vdf'),
    `"LibraryFolders" { "1" ${quote(extra)} }`,
  );
  await manifest(extra, 'dota2', 'Dota Custom Folder');
  const expected = await gameAt(
    path.join(extra, 'steamapps', 'common', 'Dota Custom Folder'),
    'dota2',
  );
  const result = await inspectGameInstallation('dota2', { steamRoots: [steam] });
  assert.equal(result.found, true);
  assert.equal(result.executablePath, expected);
  assert.equal(result.launchOptionConfigured, null);
});

test('default Steam discovery uses registry and conventional folders without requiring a fixed drive', async (t) => {
  const { steam } = await fixture(t);
  const executablePath = await gameAt(
    path.join(steam, 'steamapps', 'common', 'Counter-Strike Global Offensive'),
    'cs2',
  );
  let reads = 0;
  const result = await inspectGameInstallation('cs2', {
    platform: 'win32',
    environment: {},
    readSteamPath: async () => {
      reads++;
      return steam;
    },
  });
  assert.equal(result.executablePath, executablePath);
  assert.equal(reads, 1);
});

test('manually selecting an exe or game folder works without any Steam installation', async (t) => {
  const { root } = await fixture(t);
  const gameRoot = path.join(root, 'Games', 'CS2');
  const executablePath = await gameAt(gameRoot, 'cs2');
  for (const selectedPath of [gameRoot, executablePath, path.dirname(executablePath)]) {
    const result = await inspectGameInstallation('cs2', { selectedPath, steamRoots: [] });
    assert.equal(result.found, true);
    assert.equal(result.source, 'manual');
    assert.equal(result.installationPath, gameRoot);
    assert.equal(result.executablePath, executablePath);
  }
  const other = await inspectGameInstallation('dota2', {
    selectedPath: executablePath,
    steamRoots: [],
  });
  assert.equal(other.found, false);
});

test('unrelated exe selections and manifest traversal never become a writable game path', async (t) => {
  const { root, steam } = await fixture(t);
  const externalGame = path.join(root, 'escaped');
  await gameAt(externalGame, 'cs2');
  await manifest(steam, 'cs2', '../../../escaped');
  assert.equal((await inspectGameInstallation('cs2', { steamRoots: [steam] })).found, false);
  const unrelated = path.join(externalGame, 'unrelated.exe');
  await fs.writeFile(unrelated, 'fixture');
  assert.equal(
    (await inspectGameInstallation('cs2', { selectedPath: unrelated, steamRoots: [] })).found,
    false,
  );
  await assert.rejects(
    installGameIntegration('cs2', TOKEN, { selectedPath: unrelated, steamRoots: [] }),
    { code: 'GAME_NOT_FOUND' },
  );
  await assert.rejects(inspectGameInstallation('other', { steamRoots: [] }), RangeError);
});

test('installation writes only Clutch config, preserves other cfgs and verifies the current credential privately', async (t) => {
  const { root } = await fixture(t);
  const gameRoot = path.join(root, 'Dota');
  await gameAt(gameRoot, 'dota2');
  const configFolder = path.join(gameRoot, 'game', 'dota', 'cfg', 'gamestate_integration');
  await fs.mkdir(configFolder, { recursive: true });
  const otherConfig = path.join(configFolder, 'gamestate_integration_other.cfg');
  await fs.writeFile(otherConfig, 'untouched configuration');
  const options = { selectedPath: gameRoot, steamRoots: [], token: TOKEN };
  const installed = await installGameIntegration('dota2', TOKEN, options);
  assert.equal(installed.installed, true);
  assert.equal(installed.requiresRestart, true);
  assert.equal(installed.configured, true);
  assert.equal(installed.configStatus, 'ready');
  assert.equal(await fs.readFile(installed.configFile, 'utf8'), buildGsiConfig('dota2', TOKEN));
  assert.equal(await fs.readFile(otherConfig, 'utf8'), 'untouched configuration');
  assert.equal(JSON.stringify(installed).includes(TOKEN), false);
  assert.equal(
    (await inspectGameInstallation('dota2', { ...options, token: OTHER_TOKEN })).configStatus,
    'outdated',
  );
  const replaced = await installGameIntegration('dota2', OTHER_TOKEN, options);
  assert.equal(replaced.configStatus, 'ready');
  assert.equal((await fs.readdir(configFolder)).length, 2);
});

test('wrong endpoint/fields, malformed files and unchecked tokens are distinct from a current config', async (t) => {
  const { root } = await fixture(t);
  const gameRoot = path.join(root, 'CS');
  await gameAt(gameRoot, 'cs2');
  const result = await installGameIntegration('cs2', TOKEN, {
    selectedPath: gameRoot,
    steamRoots: [],
  });
  assert.equal(
    (await inspectGameInstallation('cs2', { selectedPath: gameRoot, steamRoots: [] })).configStatus,
    'not-checked',
  );
  for (const text of [
    buildGsiConfig('cs2', TOKEN).replace('27655', '12345'),
    buildGsiConfig('cs2', TOKEN).replace('"player_state" "1"', '"player_state" "0"'),
    '"Clutch Capture" {',
  ]) {
    await fs.writeFile(result.configFile, text);
    assert.equal(
      (
        await inspectGameInstallation('cs2', {
          selectedPath: gameRoot,
          steamRoots: [],
          token: TOKEN,
        })
      ).configStatus,
      'outdated',
    );
  }
});

test('invalid credentials are rejected before a game/config directory is modified', async (t) => {
  const { root } = await fixture(t);
  const gameRoot = path.join(root, 'CS');
  await gameAt(gameRoot, 'cs2');
  await assert.rejects(
    installGameIntegration('cs2', 'invalid', { selectedPath: gameRoot, steamRoots: [] }),
    /Invalid token/,
  );
  await assert.rejects(fs.stat(path.join(gameRoot, 'game', 'csgo')), { code: 'ENOENT' });
});

test('a pre-knife CS2 integration needs repair before weapon candidates can be detected', async (t) => {
  const { root } = await fixture(t);
  const gameRoot = path.join(root, 'CS');
  await gameAt(gameRoot, 'cs2');
  const options = { selectedPath: gameRoot, steamRoots: [], token: TOKEN };
  const installed = await installGameIntegration('cs2', TOKEN, options);
  const oldConfig = buildGsiConfig('cs2', TOKEN).replace(/\s*"player_weapons" "1"\n/, '\n');
  assert.doesNotMatch(oldConfig, /player_weapons/);
  await fs.writeFile(installed.configFile, oldConfig);
  const outdated = await inspectGameInstallation('cs2', options);
  assert.equal(outdated.configStatus, 'outdated');
  assert.equal(outdated.configured, false);
  assert.equal(outdated.missingWeaponData, true);
  const repaired = await installGameIntegration('cs2', TOKEN, options);
  assert.equal(repaired.configStatus, 'ready');
  assert.equal(repaired.missingWeaponData, false);
  assert.equal(repaired.requiresRestart, true);
  assert.match(await fs.readFile(repaired.configFile, 'utf8'), /"player_weapons" "1"/);
  assert.equal(JSON.stringify(repaired).includes(TOKEN), false);
});

test('a configuration directory junction outside the verified game cannot receive a write', async (t) => {
  const { root } = await fixture(t);
  const gameRoot = path.join(root, 'CS');
  await gameAt(gameRoot, 'cs2');
  const external = path.join(root, 'outside');
  await fs.mkdir(external);
  const configFolder = path.join(gameRoot, 'game', 'csgo', 'cfg');
  await fs.mkdir(path.dirname(configFolder), { recursive: true });
  await fs.symlink(external, configFolder, 'junction');
  const options = { selectedPath: gameRoot, steamRoots: [], token: TOKEN };
  assert.equal((await inspectGameInstallation('cs2', options)).configStatus, 'unreadable');
  await assert.rejects(installGameIntegration('cs2', TOKEN, options), { code: 'UNSAFE_GAME_PATH' });
  assert.deepEqual(await fs.readdir(external), []);
});

test('Dota launch flag comes from the most recent Steam account, not another profile', async (t) => {
  const { steam } = await fixture(t);
  await gameAt(path.join(steam, 'steamapps', 'common', 'dota 2 beta'), 'dota2');
  await localConfig(steam, '1', '-gamestateintegration');
  await localConfig(steam, '2', '-novid');
  await fs.mkdir(path.join(steam, 'config'));
  await fs.writeFile(
    path.join(steam, 'config', 'loginusers.vdf'),
    '"users" { "76561197960265729" { "MostRecent" "0" } "76561197960265730" { "MostRecent" "1" } }',
  );
  const options = { steamRoots: [steam], token: TOKEN };
  assert.equal((await inspectGameInstallation('dota2', options)).launchOptionConfigured, false);
  await localConfig(steam, '2', '-novid "-gamestateintegration" -high');
  assert.equal((await inspectGameInstallation('dota2', options)).launchOptionConfigured, true);
  await fs.rm(path.join(steam, 'config', 'loginusers.vdf'));
  assert.equal((await inspectGameInstallation('dota2', options)).launchOptionConfigured, null);
});

test('a unique Steam profile can establish the Dota launch option without loginusers metadata', async (t) => {
  const { steam } = await fixture(t);
  await gameAt(path.join(steam, 'steamapps', 'common', 'dota 2 beta'), 'dota2');
  await localConfig(steam, '1', '-gamestateintegration-disabled');
  assert.equal(
    (await inspectGameInstallation('dota2', { steamRoots: [steam] })).launchOptionConfigured,
    false,
  );
  await localConfig(steam, '1', '-gamestateintegration');
  assert.equal(
    (await inspectGameInstallation('dota2', { steamRoots: [steam] })).launchOptionConfigured,
    true,
  );
});

test('one registered Steam account remains unambiguous without MostRecent and with old userdata', async (t) => {
  const { steam } = await fixture(t);
  await gameAt(path.join(steam, 'steamapps', 'common', 'dota 2 beta'), 'dota2');
  await localConfig(steam, '1', '-gamestateintegration');
  await localConfig(steam, '2', '-novid');
  await fs.mkdir(path.join(steam, 'config'));
  await fs.writeFile(
    path.join(steam, 'config', 'loginusers.vdf'),
    '"users" { "76561197960265729" { "RememberPassword" "1" } }',
  );
  assert.equal(
    (await inspectGameInstallation('dota2', { steamRoots: [steam] })).launchOptionConfigured,
    true,
  );
});
