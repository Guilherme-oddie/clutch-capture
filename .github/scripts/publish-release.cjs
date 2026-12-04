const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function stableVersion(value) {
  assert.ok(
    typeof value === 'string' &&
      value.length <= 64 &&
      !/\s/.test(value) &&
      /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(value),
    'A stable semantic version X.Y.Z is required.',
  );
  return value;
}

module.exports = async ({ github, context, core }) => {
  assert.equal(context.eventName, 'push');
  assert.equal(context.ref, 'refs/heads/main');
  assert.equal(`${context.repo.owner}/${context.repo.repo}`, 'Guilherme-oddie/clutch-capture');
  assert.match(context.sha, /^[a-f0-9]{40}$/);
  const version = stableVersion(JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
  const directory = path.resolve('release/assets');
  const hash = (name) =>
    createHash('sha256')
      .update(fs.readFileSync(path.join(directory, name)))
      .digest('hex');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'SOURCE.json'), 'utf8'));
  assert.equal(
    stableVersion(manifest.version),
    version,
    'Manifest version must match the source package.',
  );
  assert.equal(manifest.source, context.sha);
  assert.equal(manifest.repository, `${context.repo.owner}/${context.repo.repo}`);
  const names = [
    `ClutchCapture-Setup-${version}-x64.exe`,
    `ClutchCapture-${version}-win-x64.zip`,
    'SOURCE.json',
    'RELEASE_NOTES.md',
    'SHA256SUMS.txt',
  ];
  assert.deepEqual(fs.readdirSync(directory).sort(), [...names].sort());
  const checksumLines = fs
    .readFileSync(path.join(directory, 'SHA256SUMS.txt'), 'utf8')
    .trim()
    .split('\n');
  assert.equal(checksumLines.length, names.length - 1);
  const checksummed = new Set();
  for (const line of checksumLines) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9._-]+)$/.exec(line);
    assert.ok(match, 'Invalid checksum line.');
    assert.ok(names.includes(match[2]) && match[2] !== 'SHA256SUMS.txt');
    assert.ok(!checksummed.has(match[2]), 'Duplicate checksum entry.');
    checksummed.add(match[2]);
    assert.equal(hash(match[2]), match[1], `Checksum mismatch: ${match[2]}`);
  }
  assert.deepEqual(manifest.assets.map(({ name }) => name).sort(), [...names.slice(0, 2)].sort());
  for (const asset of manifest.assets) {
    assert.equal(hash(asset.name), asset.sha256);
    assert.equal(fs.statSync(path.join(directory, asset.name)).size, asset.size);
  }
  const notes = fs.readFileSync(path.join(directory, 'RELEASE_NOTES.md'), 'utf8');
  assert.ok(notes.includes(`Source commit: ${context.sha}`));
  const params = context.repo;
  const tag = `v${version}`;
  const { data: main } = await github.rest.repos.getBranch({ ...params, branch: 'main' });
  assert.equal(main.commit.sha, context.sha, 'Refuse to publish a stale main checkout.');

  const readTag = async () => {
    try {
      const { data } = await github.rest.git.getRef({ ...params, ref: `tags/${tag}` });
      let object = data.object;
      for (let depth = 0; object.type === 'tag' && depth < 8; depth++) {
        const { data: annotated } = await github.rest.git.getTag({
          ...params,
          tag_sha: object.sha,
        });
        object = annotated.object;
      }
      assert.equal(object.type, 'commit');
      assert.equal(object.sha, context.sha, `${tag} must point to the validated source commit.`);
      return true;
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  };
  if (!(await readTag())) {
    await github.rest.git.createRef({ ...params, ref: `refs/tags/${tag}`, sha: context.sha });
  }

  let release;
  try {
    ({ data: release } = await github.rest.repos.getReleaseByTag({ ...params, tag }));
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  if (!release) {
    ({ data: release } = await github.rest.repos.createRelease({
      ...params,
      tag_name: tag,
      target_commitish: context.sha,
      name: `Clutch Capture ${tag}`,
      body: notes,
      draft: true,
      prerelease: false,
    }));
  }
  assert.ok(
    release.body?.includes(`Source commit: ${context.sha}`),
    'Release source marker does not match.',
  );
  const assets = await github.paginate(github.rest.repos.listReleaseAssets, {
    ...params,
    release_id: release.id,
  });
  assert.ok(
    assets.every(({ name }) => names.includes(name)),
    'Unexpected assets in this release.',
  );
  for (const name of names) {
    const file = path.join(directory, name);
    const size = fs.statSync(file).size;
    const digest = `sha256:${hash(name)}`;
    const existing = assets.find((asset) => asset.name === name);
    if (existing?.size === size && existing?.digest === digest) continue;
    assert.ok(release.draft, `Refuse to change an already published asset: ${name}`);
    if (existing) {
      await github.rest.repos.deleteReleaseAsset({ ...params, asset_id: existing.id });
    }
    const { data: uploaded } = await github.rest.repos.uploadReleaseAsset({
      ...params,
      release_id: release.id,
      name,
      data: fs.readFileSync(file),
      headers: { 'content-type': 'application/octet-stream', 'content-length': size },
    });
    assert.equal(uploaded.size, size);
    if (uploaded.digest) assert.equal(uploaded.digest, digest);
  }
  assert.ok(await readTag(), 'The release tag disappeared.');
  if (release.draft) {
    ({ data: release } = await github.rest.repos.updateRelease({
      ...params,
      release_id: release.id,
      draft: false,
      prerelease: false,
      make_latest: 'true',
    }));
  }
  core.notice(`Published ${tag} from ${context.sha}: ${release.html_url}`);
};
