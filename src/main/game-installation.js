import * as nodeFs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { buildGsiConfig, GAME_INFO } from '../core/settings.js';

const run = promisify(execFile);
const CONFIG_NAME = 'gamestate_integration_clutch_capture.cfg';
const MAX_TEXT_BYTES = 1024 * 1024;
const INSTALLATIONS = {
  dota2: { appId: '570', folder: 'dota 2 beta', executable: 'dota2.exe' },
  cs2: { appId: '730', folder: 'Counter-Strike Global Offensive', executable: 'cs2.exe' },
};

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

function gameInfo(game) {
  if (!Object.hasOwn(INSTALLATIONS, game)) throw new RangeError('Invalid game.');
  return INSTALLATIONS[game];
}

/** Small bounded parser for Steam KeyValues: quoted strings, objects and // comments. */
export function parseSteamKeyValues(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES)
    throw new TypeError('Invalid configuration file.');
  let cursor = 0;
  let tokens = 0;
  const next = () => {
    while (cursor < text.length) {
      if (/\s/.test(text[cursor]) || (cursor === 0 && text[cursor] === '\uFEFF')) cursor++;
      else if (text.startsWith('//', cursor)) {
        while (cursor < text.length && !['\r', '\n'].includes(text[cursor])) cursor++;
      } else break;
    }
    if (cursor === text.length) return null;
    if (++tokens > 100000) throw new TypeError('The configuration is too large.');
    const character = text[cursor++];
    if (character === '{' || character === '}') return { punctuation: character };
    if (character === '"') {
      let value = '';
      while (cursor < text.length) {
        const current = text[cursor++];
        if (current === '"') return { value };
        if (current !== '\\') value += current;
        else {
          if (cursor === text.length) break;
          const escaped = text[cursor++];
          const escapes = { '\\': '\\', '"': '"', n: '\n', r: '\r', t: '\t' };
          value += Object.hasOwn(escapes, escaped) ? escapes[escaped] : `\\${escaped}`;
        }
      }
      throw new TypeError('Unterminated string in configuration.');
    }
    let value = character;
    while (cursor < text.length && !/[\s{}]/.test(text[cursor])) value += text[cursor++];
    return { value };
  };
  const object = (nested, depth = 0) => {
    if (depth > 20) throw new TypeError('The configuration is nested too deeply.');
    const result = Object.create(null);
    while (true) {
      const key = next();
      if (!key) {
        if (nested) throw new TypeError('Incomplete object in configuration.');
        return result;
      }
      if (key.punctuation === '}') {
        if (!nested) throw new TypeError('Unexpected object in configuration.');
        return result;
      }
      if (key.punctuation) throw new TypeError('Invalid key in configuration.');
      const value = next();
      if (!value || value.punctuation === '}') throw new TypeError('Incomplete value.');
      result[key.value] = value.punctuation === '{' ? object(true, depth + 1) : value.value;
    }
  };
  return object(false);
}

function caseField(object, key) {
  if (!object || typeof object !== 'object') return undefined;
  const found = Object.keys(object).find(
    (candidate) => candidate.toLowerCase() === key.toLowerCase(),
  );
  return found === undefined ? undefined : object[found];
}

function within(root, target) {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

async function readText(fs, file) {
  const details = await fs.stat(file);
  if (!details.isFile() || details.size > MAX_TEXT_BYTES) throw new TypeError('Invalid file.');
  const text = await fs.readFile(file, 'utf8');
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES)
    throw new TypeError('The file is too large.');
  return text;
}

async function registrySteamPath() {
  const { stdout } = await run(
    'reg.exe',
    ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
    {
      windowsHide: true,
      timeout: 2000,
      maxBuffer: 8192,
      encoding: 'utf8',
    },
  );
  return /^\s*SteamPath\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/im.exec(stdout)?.[1] || '';
}

function uniquePaths(paths) {
  const result = new Map();
  for (const candidate of paths) {
    if (typeof candidate !== 'string' || !candidate.trim() || candidate.includes('\0')) continue;
    const resolved = path.resolve(candidate);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!result.has(key)) result.set(key, resolved);
  }
  return [...result.values()];
}

async function libraryPaths({ fs, steamRoots, environment, platform, readSteamPath }) {
  let roots = steamRoots;
  if (roots === undefined) {
    roots = [];
    if (platform === 'win32') roots.push(await readSteamPath().catch(() => ''));
    for (const key of ['ProgramFiles(x86)', 'ProgramFiles'])
      if (environment[key]) roots.push(path.join(environment[key], 'Steam'));
  }
  if (!Array.isArray(roots)) throw new TypeError('Invalid Steam libraries.');
  const libraries = uniquePaths(roots);
  for (const root of [...libraries]) {
    try {
      const parsed = parseSteamKeyValues(
        await readText(fs, path.join(root, 'steamapps', 'libraryfolders.vdf')),
      );
      const folders = caseField(parsed, 'libraryfolders');
      for (const [index, entry] of Object.entries(folders || {})) {
        if (!/^\d+$/.test(index)) continue;
        const folder = typeof entry === 'string' ? entry : caseField(entry, 'path');
        if (typeof folder === 'string' && path.isAbsolute(folder)) libraries.push(folder);
      }
    } catch {
      // A missing or malformed Steam metadata file does not hide other libraries.
    }
  }
  return uniquePaths(libraries);
}

async function validateRoot(game, candidate, fs) {
  const info = gameInfo(game);
  try {
    const root = await fs.realpath(candidate);
    if (!(await fs.stat(root)).isDirectory()) return null;
    const executablePath = path.join(root, 'game', 'bin', 'win64', info.executable);
    if (!(await fs.stat(executablePath)).isFile()) return null;
    if (!within(root, await fs.realpath(executablePath))) return null;
    const configPath = path.resolve(root, GAME_INFO[game].configPath);
    return {
      installationPath: root,
      executablePath,
      configPath,
      configFile: path.join(configPath, CONFIG_NAME),
    };
  } catch {
    return null;
  }
}

async function selectedRoot(game, selectedPath, fs) {
  const info = gameInfo(game);
  if (
    typeof selectedPath !== 'string' ||
    !path.isAbsolute(selectedPath) ||
    selectedPath.includes('\0')
  )
    return null;
  let candidate = path.resolve(selectedPath);
  try {
    const details = await fs.stat(candidate);
    if (details.isFile()) {
      if (path.basename(candidate).toLowerCase() !== info.executable) return null;
      candidate = path.dirname(candidate);
    } else if (!details.isDirectory()) return null;
  } catch {
    return null;
  }
  for (let level = 0; level < 6; level++) {
    const found = await validateRoot(game, candidate, fs);
    if (found) return found;
    const parent = path.dirname(candidate);
    if (parent === candidate) break;
    candidate = parent;
  }
  return null;
}

async function findInstallation(game, options) {
  const { fs, selectedPath } = options;
  const info = gameInfo(game);
  if (selectedPath) {
    const found = await selectedRoot(game, selectedPath, fs);
    return found ? { ...found, source: 'manual' } : null;
  }
  for (const library of await libraryPaths(options)) {
    const common = path.join(library, 'steamapps', 'common');
    const candidates = [];
    try {
      const parsed = parseSteamKeyValues(
        await readText(fs, path.join(library, 'steamapps', `appmanifest_${info.appId}.acf`)),
      );
      const state = caseField(parsed, 'AppState');
      const installedName = caseField(state, 'installdir');
      if (
        String(caseField(state, 'appid')) === info.appId &&
        typeof installedName === 'string' &&
        installedName &&
        !/[\\/\0]/.test(installedName) &&
        !['.', '..'].includes(installedName)
      ) {
        const candidate = path.join(common, installedName);
        if (within(common, candidate)) candidates.push(candidate);
      }
    } catch {
      // A verified executable at Steam's conventional path is also acceptable.
    }
    candidates.push(path.join(common, info.folder));
    for (const candidate of uniquePaths(candidates)) {
      const found = await validateRoot(game, candidate, fs);
      if (found) return { ...found, source: 'steam' };
    }
  }
  return null;
}

async function safeConfigDirectory(fs, root, directory, create = false) {
  if (!within(root, directory))
    throw fail('UNSAFE_GAME_PATH', 'The configuration folder does not belong to the game.');
  let existing = directory;
  while (true) {
    try {
      const resolved = await fs.realpath(existing);
      if (!within(root, resolved) || !(await fs.stat(resolved)).isDirectory())
        throw fail(
          'UNSAFE_GAME_PATH',
          'The configuration folder points outside the game installation.',
        );
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
  if (create) {
    await fs.mkdir(directory, { recursive: true });
    if (!within(root, await fs.realpath(directory)))
      throw fail(
        'UNSAFE_GAME_PATH',
        'The configuration folder points outside the game installation.',
      );
  }
}

async function configStatus(game, found, token, fs) {
  try {
    await safeConfigDirectory(fs, found.installationPath, found.configPath);
    const details = await fs.lstat(found.configFile);
    if (details.isSymbolicLink()) return 'unreadable';
    const text = await readText(fs, found.configFile);
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return 'not-checked';
    const expected = parseSteamKeyValues(buildGsiConfig(game, token))['Clutch Capture'];
    const parsed = parseSteamKeyValues(text);
    const actual = Object.values(parsed).find((entry) => entry && typeof entry === 'object');
    const suppliedToken = actual?.auth?.token;
    if (typeof suppliedToken !== 'string') return 'outdated';
    const hash = (value) => createHash('sha256').update(value).digest();
    if (!timingSafeEqual(hash(token), hash(suppliedToken)) || actual.uri !== expected.uri)
      return 'outdated';
    const missingFields = Object.keys(expected.data).filter((key) => actual.data?.[key] !== '1');
    if (game === 'cs2' && missingFields.length === 1 && missingFields[0] === 'player_weapons')
      return 'missing-weapon-data';
    return missingFields.length ? 'outdated' : 'ready';
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    if (error instanceof TypeError) return 'outdated';
    return 'unreadable';
  }
}

async function launchOptionConfigured(game, options) {
  if (game !== 'dota2') return true;
  for (const library of await libraryPaths(options)) {
    let account = null;
    try {
      const parsed = parseSteamKeyValues(
        await readText(options.fs, path.join(library, 'config', 'loginusers.vdf')),
      );
      const users = Object.entries(caseField(parsed, 'users') || {}).filter(([id]) =>
        /^\d{17}$/.test(id),
      );
      const recent = users.filter(([, user]) => caseField(user, 'MostRecent') === '1');
      const selected = recent.length === 1 ? recent[0] : users.length === 1 ? users[0] : null;
      if (selected) {
        const accountId = BigInt(selected[0]) - 76561197960265728n;
        if (accountId >= 0n && accountId <= 4294967295n) account = String(accountId);
      }
    } catch {
      // Read only a single unambiguous local Steam profile below.
    }
    if (account === null) {
      try {
        const users = (
          await options.fs.readdir(path.join(library, 'userdata'), { withFileTypes: true })
        ).filter((entry) => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name));
        if (users.length === 1) account = users[0].name;
      } catch {
        continue;
      }
    }
    if (account === null) continue;
    try {
      const parsed = parseSteamKeyValues(
        await readText(
          options.fs,
          path.join(library, 'userdata', account, 'config', 'localconfig.vdf'),
        ),
      );
      const app = ['UserLocalConfigStore', 'Software', 'Valve', 'Steam', 'apps', '570'].reduce(
        (current, key) => caseField(current, key),
        parsed,
      );
      const launch = caseField(app, 'LaunchOptions');
      return (
        typeof launch === 'string' && /(?:^|[\s"])-gamestateintegration(?=$|[\s"])/i.test(launch)
      );
    } catch {
      // Missing or invalid profile files cannot establish the launch option.
    }
  }
  return null;
}

function dependencies(options) {
  return {
    fs: nodeFs,
    environment: process.env,
    platform: process.platform,
    readSteamPath: registrySteamPath,
    ...options,
  };
}

/** Inspect installation/configuration only; a current config does not prove live GSI reception. */
export async function inspectGameInstallation(game, options = {}) {
  gameInfo(game);
  const deps = dependencies(options);
  const found = await findInstallation(game, deps);
  const base = {
    game,
    found: Boolean(found),
    launchOption: GAME_INFO[game].launchOption,
    launchOptionConfigured: found ? await launchOptionConfigured(game, deps) : null,
  };
  if (!found) return { ...base, source: null, configStatus: 'not-found', configured: false };
  const status = await configStatus(game, found, deps.token, deps.fs);
  const missingWeaponData = status === 'missing-weapon-data';
  return {
    ...base,
    ...found,
    configStatus: missingWeaponData ? 'outdated' : status,
    configured: status === 'ready',
    missingWeaponData,
  };
}

/** Install only Clutch's local GSI config inside a verified selected game installation. */
export async function installGameIntegration(game, token, options = {}) {
  // Validate before any filesystem mutation, and keep the secret out of results/errors.
  const config = buildGsiConfig(game, token);
  const deps = dependencies(options);
  const found = await findInstallation(game, deps);
  if (!found)
    throw fail(
      'GAME_NOT_FOUND',
      'The game was not found. Choose the correct folder or executable.',
    );
  await safeConfigDirectory(deps.fs, found.installationPath, found.configPath, true);
  try {
    if ((await deps.fs.lstat(found.configFile)).isSymbolicLink())
      throw fail(
        'UNSAFE_GAME_PATH',
        'The configuration file is a symbolic link and will not be changed.',
      );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = path.join(found.configPath, `${CONFIG_NAME}.${randomUUID()}.tmp`);
  try {
    await deps.fs.writeFile(temporary, config, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await deps.fs.rename(temporary, found.configFile);
  } finally {
    await deps.fs.rm(temporary, { force: true }).catch(() => {});
  }
  const inspection = await inspectGameInstallation(game, {
    ...deps,
    selectedPath: found.installationPath,
    token,
  });
  return { ...inspection, source: found.source, installed: true, requiresRestart: true };
}
