const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const publish = require('./publish-release.cjs');

const sha = 'a'.repeat(40);
const context = {
  eventName: 'push',
  ref: 'refs/heads/main',
  sha,
  repo: { owner: 'Guilherme-oddie', repo: 'clutch-capture' },
};
const digest = (data) => `sha256:${createHash('sha256').update(data).digest('hex')}`;
const originalDirectory = process.cwd();
let temporary;
let directory;
let names;

beforeEach(() => {
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'clutch-release-test-'));
  directory = path.join(temporary, 'release/assets');
  fs.mkdirSync(directory, { recursive: true });
  process.chdir(temporary);
  stageVersion('1.0.1');
});

function stageVersion(version) {
  for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name));
  fs.writeFileSync(path.join(temporary, 'package.json'), JSON.stringify({ version }));
  const packages = [
    `ClutchCapture-Setup-${version}-x64.exe`,
    `ClutchCapture-${version}-win-x64.zip`,
  ];
  for (const name of packages)
    fs.writeFileSync(path.join(directory, name), `synthetic test fixture: ${name}`);
  const assets = packages.map((name) => {
    const bytes = fs.readFileSync(path.join(directory, name));
    return { name, size: bytes.length, sha256: digest(bytes).slice(7) };
  });
  fs.writeFileSync(
    path.join(directory, 'SOURCE.json'),
    JSON.stringify({
      version,
      source: sha,
      repository: 'Guilherme-oddie/clutch-capture',
      assets,
    }),
  );
  fs.writeFileSync(
    path.join(directory, 'RELEASE_NOTES.md'),
    `Synthetic release test\nSource commit: ${sha}\n`,
  );
  names = [...packages, 'SOURCE.json', 'RELEASE_NOTES.md'];
  fs.writeFileSync(
    path.join(directory, 'SHA256SUMS.txt'),
    names
      .map((name) => `${digest(fs.readFileSync(path.join(directory, name))).slice(7)}  ${name}`)
      .join('\n') + '\n',
  );
  names.push('SHA256SUMS.txt');
}

afterEach(() => {
  process.chdir(originalDirectory);
  fs.rmSync(temporary, { recursive: true, force: true });
});

function fakeGitHub({ tagSha = null, mainSha = sha, published = false, failUpload = '' } = {}) {
  const writes = [];
  let tag = tagSha;
  let release = published
    ? {
        id: 1,
        draft: false,
        body: `Source commit: ${sha}`,
        html_url: 'https://example.invalid/release',
      }
    : null;
  const assets = published
    ? names.map((name, index) => {
        const bytes = fs.readFileSync(path.join(directory, name));
        return { id: index + 1, name, size: bytes.length, digest: digest(bytes) };
      })
    : [];
  const notFound = () => {
    throw Object.assign(new Error('Not found'), { status: 404 });
  };
  const repos = {
    getBranch: async () => ({ data: { commit: { sha: mainSha } } }),
    getReleaseByTag: async () => (release ? { data: release } : notFound()),
    createRelease: async (request) => {
      writes.push({ operation: 'createRelease', request });
      release = { id: 1, ...request, html_url: 'https://example.invalid/release' };
      return { data: release };
    },
    listReleaseAssets: async () => ({ data: assets }),
    deleteReleaseAsset: async () => {
      throw new Error('Unexpected asset deletion.');
    },
    uploadReleaseAsset: async (request) => {
      writes.push({ operation: 'uploadReleaseAsset', request });
      assert.equal(release.draft, true, 'Uploads must finish before publication.');
      if (request.name === failUpload) throw new Error('Synthetic upload failure.');
      const asset = { name: request.name, size: request.data.length, digest: digest(request.data) };
      assets.push(asset);
      return { data: asset };
    },
    updateRelease: async (request) => {
      writes.push({ operation: 'updateRelease', request });
      assert.deepEqual(assets.map(({ name }) => name).sort(), [...names].sort());
      release = { ...release, ...request };
      return { data: release };
    },
  };
  const git = {
    getRef: async () => (tag ? { data: { object: { type: 'commit', sha: tag } } } : notFound()),
    getTag: async () => {
      throw new Error('Unexpected annotated tag.');
    },
    createRef: async (request) => {
      writes.push({ operation: 'createRef', request });
      assert.equal(tag, null);
      tag = request.sha;
      return { data: {} };
    },
  };
  return {
    github: {
      rest: { repos, git },
      paginate: async (method, params) => (await method(params)).data,
    },
    writes,
  };
}

const run = (model, override = {}) =>
  publish({ github: model.github, context: { ...context, ...override }, core: { notice() {} } });

test('publishes stable 1.0.1 only after every draft asset is uploaded at the validated SHA', async () => {
  const model = fakeGitHub();
  await run(model);
  assert.equal(model.writes[0].operation, 'createRef');
  assert.equal(model.writes[0].request.sha, sha);
  assert.equal(model.writes[0].request.ref, 'refs/tags/v1.0.1');
  assert.equal(model.writes[1].request.draft, true);
  assert.equal(model.writes[1].request.tag_name, 'v1.0.1');
  assert.equal(
    model.writes.filter(({ operation }) => operation === 'uploadReleaseAsset').length,
    names.length,
  );
  assert.equal(model.writes.at(-1).operation, 'updateRelease');
  assert.equal(model.writes.at(-1).request.draft, false);
});

test('another stable version derives its own tag and package names without touching earlier releases', async () => {
  stageVersion('2.4.6');
  const model = fakeGitHub();
  await run(model);
  assert.equal(model.writes[0].request.ref, 'refs/tags/v2.4.6');
  assert.equal(model.writes[1].request.tag_name, 'v2.4.6');
  assert.deepEqual(
    model.writes
      .filter(({ operation }) => operation === 'uploadReleaseAsset')
      .map(({ request }) => request.name),
    names,
  );
  assert.ok(names.includes('ClutchCapture-Setup-2.4.6-x64.exe'));
  assert.ok(names.includes('ClutchCapture-2.4.6-win-x64.zip'));
});

test('malformed or path-traversing source/manifest versions fail before GitHub writes', async () => {
  for (const version of [
    null,
    1,
    '',
    '1.0',
    'v1.0.1',
    '01.0.1',
    '1.0.1-beta.1',
    '1.0.1+build',
    ' 1.0.1',
    '1.0.1\n',
    '../1.0.1',
    '1.0.1/../../outside',
    'C:\\outside\\notes',
    `${'9'.repeat(64)}.0.1`,
  ]) {
    for (const file of ['package.json', 'release/assets/SOURCE.json']) {
      stageVersion('1.0.1');
      const target = path.join(temporary, file);
      const value = JSON.parse(fs.readFileSync(target, 'utf8'));
      value.version = version;
      fs.writeFileSync(target, JSON.stringify(value));
      const model = fakeGitHub();
      await assert.rejects(run(model), /stable semantic version/);
      assert.deepEqual(model.writes, []);
    }
  }
});

test('a manifest for a different stable version cannot override the checked-out package version', async () => {
  const file = path.join(directory, 'SOURCE.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.version = '1.0.2';
  fs.writeFileSync(file, JSON.stringify(manifest));
  const model = fakeGitHub();
  await assert.rejects(run(model), /Manifest version must match/);
  assert.deepEqual(model.writes, []);
});

test('a pull request or unexpected repository cannot change GitHub state', async () => {
  for (const override of [
    { eventName: 'pull_request' },
    { repo: { owner: 'someone', repo: 'clutch-capture' } },
  ]) {
    const model = fakeGitHub();
    await assert.rejects(run(model, override));
    assert.deepEqual(model.writes, []);
  }
});

test('a changed package fails checksums before any GitHub mutation', async () => {
  fs.appendFileSync(path.join(directory, names[0]), 'corruption');
  const model = fakeGitHub();
  await assert.rejects(run(model), /Checksum mismatch/);
  assert.deepEqual(model.writes, []);
});

test('a stale main commit cannot create a tag or release', async () => {
  const model = fakeGitHub({ mainSha: 'b'.repeat(40) });
  await assert.rejects(run(model), /stale main/);
  assert.deepEqual(model.writes, []);
});

test('an existing version tag at another source commit is never moved', async () => {
  const model = fakeGitHub({ tagSha: 'b'.repeat(40) });
  await assert.rejects(run(model), /validated source/);
  assert.deepEqual(model.writes, []);
});

test('an upload failure leaves the release unpublished', async () => {
  const model = fakeGitHub({ failUpload: names[1] });
  await assert.rejects(run(model), /Synthetic upload failure/);
  assert.equal(
    model.writes.some(({ operation }) => operation === 'updateRelease'),
    false,
  );
});

test('rerunning a matching published release performs no mutations', async () => {
  const model = fakeGitHub({ tagSha: sha, published: true });
  await run(model);
  assert.deepEqual(model.writes, []);
});
