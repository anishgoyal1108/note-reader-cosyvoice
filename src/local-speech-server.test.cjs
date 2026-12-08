'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { LOCAL_SPEECH_PROVIDER, isLoopbackAddress, isLoopbackHostname, loopbackLookup } = require('./local-speech-server');
const { createByokProfile, validateByokEndpoint, byokConsentFingerprint, hasByokConsent, needsByokCredential,
  getByokConfigurationError, updateByokProfile, buildByokRequest, safeByokRequestError } = require('./byok-tts');
const { previewError } = require('./engine-setup');

function configured(patch = {}) {
  const profile = { ...createByokProfile(LOCAL_SPEECH_PROVIDER), ...patch };
  profile.consent = byokConsentFingerprint(profile); return profile;
}
function settings(profile) { return { byokProfiles: [profile], byokActiveProfileId: profile.id }; }
function mp3() { const bytes = Buffer.alloc(417, 0x11); Buffer.from([0xff, 0xfb, 0x90, 0xc0]).copy(bytes); return bytes; }
function listen(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('loopback checks accept only this computer', () => {
  for (const address of ['127.0.0.1', '127.8.9.10', '127.255.255.254', '::1']) assert.equal(isLoopbackAddress(address), true, address);
  for (const address of ['0.0.0.0', '10.0.0.5', '192.168.1.20', '169.254.1.1', '128.0.0.1', '1.127.0.1', '::', '::ffff:127.0.0.1', 'fe80::1', 'localhost', '127.1', '']) {
    assert.equal(isLoopbackAddress(address), false, address);
  }
  for (const hostname of ['localhost', '127.0.0.1', '[::1]']) assert.equal(isLoopbackHostname(hostname), true, hostname);
  for (const hostname of ['localhost.', 'localhost.example.org', 'my.localhost', '127.0.0.1.example.org', '[::ffff:7f00:1]', 'example.org']) {
    assert.equal(isLoopbackHostname(hostname), false, hostname);
  }
});

test('local profiles accept plain HTTP on loopback and nothing else', () => {
  const profile = createByokProfile(LOCAL_SPEECH_PROVIDER);
  assert.equal(profile.endpoint, 'http://127.0.0.1:8880/v1/audio/speech');
  for (const [endpoint, href] of [
    ['http://127.0.0.1:8880/v1/audio/speech', 'http://127.0.0.1:8880/v1/audio/speech'],
    ['http://localhost:8880/v1/audio/speech', 'http://localhost:8880/v1/audio/speech'],
    ['http://LOCALHOST/v1/audio/speech', 'http://localhost/v1/audio/speech'],
    ['http://[::1]:8880/v1/audio/speech', 'http://[::1]:8880/v1/audio/speech'],
    ['http://[0:0:0:0:0:0:0:1]:8880/v1/audio/speech', 'http://[::1]:8880/v1/audio/speech'],
    ['http://127.8.9.10/speech', 'http://127.8.9.10/speech'],
    ['http://127.1:8880/speech', 'http://127.0.0.1:8880/speech'],
    ['http://2130706433/speech', 'http://127.0.0.1/speech'],
  ]) assert.equal(validateByokEndpoint({ ...profile, endpoint }), href);
  for (const endpoint of ['http://192.168.1.20:8880/v1/audio/speech', 'http://10.0.0.5/v1/audio/speech', 'http://example.org/v1/audio/speech',
    'http://0.0.0.0:8880/v1/audio/speech', 'http://localhost.example.org/v1/audio/speech', 'http://127.0.0.1.example.org/v1/audio/speech',
    'http://localhost./v1/audio/speech', 'http://[::ffff:127.0.0.1]/v1/audio/speech', 'http://[fe80::1]/v1/audio/speech',
    'https://127.0.0.1:8880/v1/audio/speech', 'https://api.openai.com/v1/audio/speech', 'file:///test', 'not a URL',
    'http://key:secret@127.0.0.1/speech', 'http://127.0.0.1/speech?api_key=secret', 'http://127.0.0.1/speech#secret', 'http://127.0.0.1/ speech']) {
    assert.throws(() => validateByokEndpoint({ ...profile, endpoint }), /BYOK: A local server address/, endpoint);
  }
});

test('other API types still refuse HTTP, including loopback', () => {
  for (const provider of ['openai-compatible', 'elevenlabs', 'minimax', 'openai-realtime']) {
    const profile = createByokProfile(provider);
    for (const endpoint of ['http://127.0.0.1:8880/v1/audio/speech', 'http://localhost/v1/audio/speech', 'http://[::1]/v1/audio/speech', 'http://example.org/v1/audio/speech']) {
      assert.throws(() => validateByokEndpoint({ ...profile, endpoint }), /Only HTTPS/, `${provider} ${endpoint}`);
    }
  }
  const remote = { ...createByokProfile(), voice: 'coral', secretName: 'test-key' };
  remote.consent = byokConsentFingerprint(remote);
  assert.equal(buildByokRequest(remote, 'Text.', 'fake-key').loopback, false);
  assert.equal(needsByokCredential(remote), true);
  assert.equal(needsByokCredential({ ...remote, secretName: '' }), true);
  assert.match(safeByokRequestError(new Error('x'), remote).message, /HTTPS endpoint/);
});

test('local profiles start unauthorized, bind consent to the address and make the key optional', () => {
  const fresh = createByokProfile(LOCAL_SPEECH_PROVIDER);
  assert.equal(hasByokConsent(fresh), false);
  assert.match(getByokConfigurationError(fresh), /confirm/);
  const profile = configured();
  assert.equal(getByokConfigurationError(profile), null);
  assert.equal(needsByokCredential(profile), false);
  for (const patch of [{ endpoint: 'http://127.0.0.1:9000/v1/audio/speech' }, { endpoint: 'http://192.168.1.20:8880/v1/audio/speech' }, { voice: 'other' }, { secretName: 'local-key' }]) {
    assert.equal(hasByokConsent(updateByokProfile(profile, patch)), false);
  }
  assert.match(getByokConfigurationError(updateByokProfile(profile, { endpoint: 'http://192.168.1.20:8880/v1/audio/speech' })), /local server address/);
  assert.equal(updateByokProfile(profile, { provider: 'openai-compatible' }).consent, '');
  assert.throws(() => validateByokEndpoint({ ...profile, provider: 'openai-compatible' }), /Only HTTPS/);

  const keyless = buildByokRequest(profile, 'Read all of this.', '');
  assert.equal(keyless.endpoint, profile.endpoint); assert.equal(keyless.loopback, true);
  assert.equal(keyless.headers.Authorization, undefined); assert.equal(keyless.retryTemporaryFailures, false);
  assert.deepEqual(JSON.parse(keyless.body), { model: 'kokoro', input: 'Read all of this.', voice: 'af_bella', response_format: 'mp3', speed: 1 });
  assert.throws(() => buildByokRequest(profile, 'Text.', 'unexpected-key'), /credential/);

  const keyed = configured({ secretName: 'local-key' });
  assert.equal(needsByokCredential(keyed), true);
  assert.equal(buildByokRequest(keyed, 'Text.', 'fake-key').headers.Authorization, 'Bearer fake-key');
  assert.throws(() => buildByokRequest(keyed, 'Text.', ''), /credential/);
  assert.throws(() => buildByokRequest(keyed, 'Text.', 'key\nheader'), /credential/);
  assert.equal(needsByokCredential(configured({ credentialSource: 'key-file', keyPath: '/outside/key.txt' })), true);
});

test('the socket lookup refuses a localhost that resolves elsewhere', () => {
  const run = (addresses, options = {}, failure = null) => {
    let result;
    loopbackLookup('localhost', options, (...args) => { result = args; }, (hostname, lookupOptions, done) => {
      assert.equal(hostname, 'localhost'); assert.equal(lookupOptions.all, true);
      done(failure, addresses);
    });
    return result;
  };
  assert.deepEqual(run([{ address: '127.0.0.1', family: 4 }]), [null, '127.0.0.1', 4]);
  const both = [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }];
  assert.deepEqual(run(both, { all: true }), [null, both]);
  for (const addresses of [[{ address: '192.168.1.20', family: 4 }], [{ address: '127.0.0.1', family: 4 }, { address: '203.0.113.7', family: 4 }], []]) {
    const [error, address] = run(addresses);
    assert.equal(error.code, 'ENOTLOOPBACK'); assert.equal(address, undefined);
  }
  const failure = Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  assert.deepEqual(run(undefined, {}, failure), [failure]);
});

test('errors name the local server without echoing its response', () => {
  const profile = configured();
  for (const statusCode of [undefined, 400, 404, 500]) {
    const error = safeByokRequestError(Object.assign(new Error('PRIVATE-NOTE-AND-KEY'), { statusCode }), profile);
    assert.match(error.message, /local speech server is running/); assert.match(error.message, /No automatic retry/);
    assert.ok(!error.message.includes('PRIVATE-NOTE-AND-KEY'));
    assert.match(previewError(error, false), /local speech server is running/);
    assert.match(previewError(error, true), /本机语音服务/);
  }
  assert.match(safeByokRequestError(Object.assign(new Error('x'), { statusCode: 401 }), profile).message, /HTTP 401\. Check the API key/);
  assert.match(safeByokRequestError(Object.assign(new Error('x'), { statusCode: 302 }), profile).message, /Redirects are not followed/);
});

test('a local profile reaches a loopback HTTP server, with or without a key, and never follows redirects', async () => {
  const { settingsFixture } = require('./test-helpers/settings-fixture.cjs');
  const seen = [];
  let reply = response => { response.writeHead(200, { 'Content-Type': 'audio/mpeg' }); response.end(mp3()); };
  const elsewhere = await listen((request, response) => { seen.push('redirect target'); response.end(); });
  const server = await listen((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, authorization: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      reply(response);
    });
  });
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/audio/speech`;
  const profile = configured({ endpoint });
  const { dom, plugin, pluginClass } = settingsFixture('english', 'byok-tts', settings(profile));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'local-speech-test-'));
  const input = path.join(folder, 'sample.txt'), output = path.join(folder, 'audio.mp3');
  fs.writeFileSync(input, 'A fixed public test sentence.');
  try {
    plugin.isActive = () => true;
    plugin.readObsidianSecret = async () => { throw new Error('No secret is configured, so none may be read.'); };
    plugin.requestRemoteAudio = pluginClass.prototype.requestRemoteAudio;
    plugin.requestRemoteAudioOnce = pluginClass.prototype.requestRemoteAudioOnce;
    const run = (active = profile) => {
      plugin.settings.byokProfiles = [{ ...active }];
      return pluginClass.prototype.runByokTts.call(plugin, input, output, { synthesisSettings: settings({ ...active }) });
    };

    await run();
    assert.deepEqual(fs.readFileSync(output), mp3());
    assert.deepEqual(seen, [{ method: 'POST', url: '/v1/audio/speech', authorization: undefined,
      body: { model: 'kokoro', input: 'A fixed public test sentence.', voice: 'af_bella', response_format: 'mp3', speed: 1 } }]);
    fs.rmSync(output);

    const keyed = configured({ id: profile.id, endpoint, secretName: 'local-key' });
    plugin.readObsidianSecret = async () => 'fake-key';
    await run(keyed);
    assert.equal(seen.at(-1).authorization, 'Bearer fake-key');
    fs.rmSync(output);

    const failures = [
      [response => { response.writeHead(302, { Location: `http://127.0.0.1:${elsewhere.address().port}/v1/audio/speech` }); response.end(); }, /HTTP 302\. Redirects are not followed/],
      [response => { response.writeHead(401, { 'Content-Type': 'application/json' }); response.end('{"error":"PRIVATE-NOTE-AND-KEY"}'); }, /HTTP 401\. Check the API key/],
      [response => { response.writeHead(500); response.end('PRIVATE-NOTE-AND-KEY'); }, /HTTP 500\. Check that the local speech server is running/],
      [response => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<html>PRIVATE-NOTE-AND-KEY</html>'); }, /valid MP3/],
    ];
    for (const [next, expected] of failures) {
      reply = next;
      const before = seen.length;
      await assert.rejects(run(keyed), error => expected.test(error.message) && !error.message.includes('PRIVATE-NOTE-AND-KEY'));
      assert.equal(seen.length, before + 1); assert.equal(fs.existsSync(output), false);
    }
    assert.ok(!seen.includes('redirect target'));

    await new Promise(resolve => server.close(resolve));
    await assert.rejects(run(), /Check that the local speech server is running/);
    assert.equal(fs.existsSync(output), false);

    const remote = { ...createByokProfile(), secretName: 'test-key' };
    remote.consent = byokConsentFingerprint(remote);
    const request = buildByokRequest(remote, 'A fixed public test sentence.', 'fake-key');
    await assert.rejects(plugin.requestRemoteAudioOnce({ ...request, endpoint, outputPath: output, session: {} }), /Protocol "http:" not supported/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    server.close(); elsewhere.close();
    fs.rmSync(folder, { recursive: true, force: true }); dom.window.close();
  }
});
