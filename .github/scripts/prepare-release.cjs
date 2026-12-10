const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

const root = path.resolve(__dirname, '../..');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const pkg = readJson(path.join(root, 'package.json'));
const version = pkg.version;
assert.ok(
  typeof version === 'string' &&
    version.length <= 64 &&
    !/\s/.test(version) &&
    /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(version),
  'A stable semantic version X.Y.Z is required.',
);
const notes = fs.readFileSync(path.join(root, `docs/releases/v${version}.md`), 'utf8');
assert.ok(notes.trim(), 'Release notes must not be empty.');
const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
assert.match(process.env.GITHUB_SHA || '', /^[a-f0-9]{40}$/);
assert.equal(source, process.env.GITHUB_SHA, 'The checkout must match the workflow source commit.');
const lock = readJson(path.join(root, 'package-lock.json'));
assert.equal(lock.version, version);
assert.equal(lock.packages[''].version, version);
execFileSync('git', ['diff', '--exit-code', 'HEAD', '--'], { cwd: root, stdio: 'inherit' });

const unpacked = path.join(root, 'release/win-unpacked');
const resources = path.join(unpacked, 'resources');
const bundled = path.join(resources, 'app.asar.unpacked/node_modules');
const packedPackage = JSON.parse(
  asar.extractFile(path.join(resources, 'app.asar'), 'package.json'),
);
assert.equal(packedPackage.version, pkg.version);
assert.equal(packedPackage.name, pkg.name);
assert.ok(fs.statSync(path.join(unpacked, 'ClutchCapture.exe')).size > 0);
assert.equal(hash(path.join(resources, 'tray.png')), hash(path.join(root, 'build/tray.png')));

// Verify the native binaries are bundled unchanged.
const binaries = [
  'audify/build/Release/audify.node',
  'audify/build/Release/opus.dll',
  'audify/build/Release/rtaudio.dll',
  'ffmpeg-static/ffmpeg.exe',
  '@koromix/koffi-win32-x64/win32_x64/koffi.node',
];
for (const file of binaries) {
  assert.equal(hash(path.join(bundled, file)), hash(path.join(root, 'node_modules', file)), file);
}

const names = [
  `ClutchCapture-Setup-${pkg.version}-x64.exe`,
  `ClutchCapture-${pkg.version}-win-x64.zip`,
];
const destination = path.join(root, 'release/assets');
fs.mkdirSync(destination, { recursive: true });
assert.deepEqual(fs.readdirSync(destination), [], 'Release staging must start empty.');
const assets = names.map((name) => {
  const file = path.join(root, 'release', name);
  const size = fs.statSync(file).size;
  assert.ok(size > 0, `${name} is empty.`);
  fs.copyFileSync(file, path.join(destination, name));
  return { name, size, sha256: hash(file) };
});
const manifest = {
  version: pkg.version,
  source,
  repository: process.env.GITHUB_REPOSITORY,
  workflowRun: process.env.GITHUB_RUN_ID,
  platform: 'win32',
  architecture: 'x64',
  dependencies: pkg.dependencies,
  electron: pkg.devDependencies.electron,
  assets,
};
fs.writeFileSync(path.join(destination, 'SOURCE.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(
  path.join(destination, 'RELEASE_NOTES.md'),
  `${notes.trim()}\n\nSource commit: ${source}\n`,
);
const checksums = [...names, 'SOURCE.json', 'RELEASE_NOTES.md']
  .map((name) => `${hash(path.join(destination, name))}  ${name}`)
  .join('\n');
fs.writeFileSync(path.join(destination, 'SHA256SUMS.txt'), checksums + '\n');
console.log(JSON.stringify({ version: pkg.version, source, assets }, null, 2));
