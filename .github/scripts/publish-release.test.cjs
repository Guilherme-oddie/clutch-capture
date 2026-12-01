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
  const packages = ['ClutchCapture-Setup-1.0.0-x64.exe', 'ClutchCapture-1.0.0-win-x64.zip'];
  for (const name of packages)
    fs.writeFileSync(path.join(directory, name), `synthetic test fixture: ${name}`);
  const assets = packages.map((name) => {
    const bytes = fs.readFileSync(path.join(directory, name));
    return { name, size: bytes.length, sha256: digest(bytes).slice(7) };
  });
  fs.writeFileSync(
    path.join(directory, 'SOURCE.json'),
    JSON.stringify({
      version: '1.0.0',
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
  process.chdir(temporary);
});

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

test('publishes only after all expected assets are uploaded to a draft at the validated SHA', async () => {
  const model = fakeGitHub();
  await run(model);
  assert.equal(model.writes[0].operation, 'createRef');
  assert.equal(model.writes[0].request.sha, sha);
  assert.equal(model.writes[1].request.draft, true);
  assert.equal(
    model.writes.filter(({ operation }) => operation === 'uploadReleaseAsset').length,
    names.length,
  );
  assert.equal(model.writes.at(-1).operation, 'updateRelease');
  assert.equal(model.writes.at(-1).request.draft, false);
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
