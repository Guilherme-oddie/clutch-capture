import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createGsiServer } from '../src/main/gsi-server.js';

const TOKEN = 'test-secret-with-enough-entropy';
const payload = (overrides = {}) => ({
  auth: { token: TOKEN },
  provider: { appid: 570 },
  player: { kills: 0 },
  ...overrides,
});

async function fixture(t, options = {}) {
  const received = [];
  const statuses = [];
  const server = createGsiServer({
    game: 'dota2',
    port: 0,
    token: TOKEN,
    onPayload: (data) => received.push(data),
    onStatus: (data) => statuses.push(data),
    ...options,
  });
  t.after(() => server.stop());
  const info = await server.start();
  const url = `http://${info.host}:${info.port}/gsi`;
  const post = (data = payload(), overrides = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof data === 'string' ? data : JSON.stringify(data),
      ...overrides,
    });
  return { server, url, post, received, statuses, info };
}

test('binds only loopback, accepts authenticated game data and strips credentials', async (t) => {
  const { post, received, info, statuses } = await fixture(t);
  assert.equal(info.host, '127.0.0.1');
  const result = await post();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true, message: 'Accepted.' });
  assert.deepEqual(received, [{ provider: { appid: 570 }, player: { kills: 0 } }]);
  assert.equal(result.headers.get('access-control-allow-origin'), null);
  assert.equal(statuses[0].listening, true);
});

test('rejects missing, incorrect and malformed tokens without invoking consumers', async (t) => {
  const { post, received, statuses } = await fixture(t);
  for (const auth of [null, {}, { token: 'bad' }, { token: 123 }]) {
    const response = await post(payload({ auth }));
    assert.equal(response.status, 401);
    assert.equal((await response.text()).includes(TOKEN), false);
  }
  assert.equal(received.length, 0);
  assert.equal(statuses.at(-1).rejectionReason, 'authentication');
  assert.equal(statuses.at(-1).lastAcceptedAt, null);
  assert.equal(JSON.stringify(statuses).includes(TOKEN), false);
});

test('request diagnostics are bounded, throttled and recover immediately when the outcome changes', async (t) => {
  let clock = 1000;
  const { post, statuses } = await fixture(t, { now: () => clock });
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].lastRequestAt, null);
  assert.equal(statuses[0].lastAcceptedAt, null);
  assert.equal(statuses[0].rejectionReason, null);
  const reject = () => post(payload({ auth: { token: 'incorrect-secret' } }));
  assert.equal((await reject()).status, 401);
  assert.equal(statuses.length, 2);
  assert.equal(statuses.at(-1).lastRequestAt, 1000);
  assert.equal(statuses.at(-1).rejectionReason, 'authentication');
  clock = 1200;
  await reject();
  clock = 1499;
  await reject();
  assert.equal(
    statuses.length,
    2,
    'identical failures cannot update the UI faster than twice a second',
  );
  clock = 1500;
  await reject();
  assert.equal(statuses.length, 3);
  assert.equal(statuses.at(-1).lastRequestAt, 1500);
  clock = 1501;
  assert.equal((await post(payload({ provider: { appid: 730 } }))).status, 400);
  assert.equal(statuses.length, 4, 'a changed reason is reported immediately');
  assert.equal(statuses.at(-1).rejectionReason, 'provider');
  clock = 1502;
  assert.equal(
    (await post(payload({ player: { name: 'private-player-name', kills: 5 } }))).status,
    200,
  );
  assert.equal(statuses.length, 5);
  assert.equal(statuses.at(-1).rejectionReason, null);
  assert.equal(statuses.at(-1).lastAcceptedAt, 1502);
  clock = 1750;
  await post();
  clock = 2001;
  await post();
  assert.equal(statuses.length, 5, 'accepted snapshots have the same status rate limit');
  clock = 2002;
  await post();
  assert.equal(statuses.length, 6);
  assert.equal(statuses.at(-1).lastRequestAt, 2002);
  assert.equal(statuses.at(-1).lastAcceptedAt, 2002);
  const diagnostics = JSON.stringify(statuses);
  assert.ok(!diagnostics.includes(TOKEN));
  assert.ok(!diagnostics.includes('incorrect-secret'));
  assert.ok(!diagnostics.includes('private-player-name'));
  assert.ok(
    statuses.every((value) => !('player' in value || 'provider' in value || 'auth' in value)),
  );
});

test('rejects browser origins, preflight requests and unexpected routes or methods', async (t) => {
  const { post, url, received } = await fixture(t);
  assert.equal(
    (
      await post(payload(), {
        headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.invalid' },
      })
    ).status,
    403,
  );
  assert.equal((await fetch(url, { method: 'OPTIONS', headers: { Origin: 'null' } })).status, 403);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await fetch(url.replace('/gsi', '/elsewhere'))).status, 404);
  assert.equal(received.length, 0);
});

test('validates JSON, object shape, provider and content type', async (t) => {
  const { post, received, statuses } = await fixture(t);
  assert.equal((await post('{broken')).status, 400);
  assert.equal(statuses.at(-1).rejectionReason, 'invalid-data');
  assert.equal((await post('null')).status, 400);
  assert.equal((await post('[]')).status, 400);
  assert.equal((await post(payload({ provider: { appid: 730 } }))).status, 400);
  assert.equal(statuses.at(-1).rejectionReason, 'provider');
  assert.equal((await post(payload(), { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal(statuses.at(-1).rejectionReason, 'content-type');
  assert.equal(received.length, 0);
});

test('enforces body limit using Content-Length and streamed byte counts', async (t) => {
  const { post, url, received } = await fixture(t);
  assert.equal((await post(payload({ padding: 'x'.repeat(256 * 1024) }))).status, 413);
  const status = await new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      },
    );
    outgoing.on('error', reject);
    outgoing.write(' '.repeat(200 * 1024));
    outgoing.end(' '.repeat(100 * 1024));
  });
  assert.equal(status, 413);
  assert.equal(received.length, 0);
});

test('reports handler errors without revealing payload data and stays usable', async (t) => {
  let shouldFail = true;
  const { post, statuses } = await fixture(t, {
    onPayload: async () => {
      if (shouldFail) throw new Error(TOKEN);
    },
  });
  const failed = await post();
  assert.equal(failed.status, 500);
  assert.equal(statuses.at(-1).rejectionReason, 'processing');
  assert.equal((await failed.text()).includes(TOKEN), false);
  shouldFail = false;
  assert.equal((await post()).status, 200);
  assert.equal(statuses.at(-1).rejectionReason, null);
  assert.equal(typeof statuses.at(-1).lastAcceptedAt, 'number');
  assert.equal(JSON.stringify(statuses).includes(TOKEN), false);
});

test('start/stop are idempotent and listener can restart', async (t) => {
  const { server, info } = await fixture(t);
  assert.equal((await server.start()).port, info.port);
  await Promise.all([server.stop(), server.stop()]);
  await server.stop();
  const restarted = await server.start();
  assert.equal(restarted.listening, true);
  assert.equal((await fetch(`http://127.0.0.1:${restarted.port}/gsi`)).status, 405);
});

test('rejects invalid listener configuration', () => {
  for (const changes of [{ game: 'other' }, { game: 'toString' }, { port: -1 }, { token: '' }]) {
    assert.throws(() => createGsiServer({ game: 'cs2', port: 0, token: TOKEN, ...changes }));
  }
});
