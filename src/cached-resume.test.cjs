'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DeviceAudioCache } = require('./device-audio-cache');
const { planSpeechParts } = require('./speech-parts');
const { cachedAudioCheckpoint, normalizeReadingPosition, splitResumedChunks } = require('./reading-position');
const bundled = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');

const chapter = 'The first sentence is long enough to stand on its own. The second sentence marks the part that was playing before the break. The final sentence keeps the reading going.';
const before = 'A short introduction.';
const file = { path: 'Public/resume.md', basename: 'Public example', extension: 'md', stat: { mtime: 1 } };

async function fixture(t, { duration = 30 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cozy-resume-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const starts = [], notices = [], rows = new Map(), synth = [];
  class Audio {
    constructor() { this.duration = duration; this.currentTime = 0; this.paused = true; }
    pause() { this.paused = true; }
    load() { this.onloadedmetadata?.(); }
    async play() {
      this.paused = false;
      starts.push({ time: this.currentTime, part: this.noteReaderPartIndex, audioId: this.noteReaderAudioId });
      this.onplaying?.();
      queueMicrotask(() => this.onended?.());
    }
  }
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'Audio', bundled)(name => name === 'obsidian'
    ? { Plugin: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {}, Notice: class { constructor(text) { notices.push(text); } } }
    : require(name), module, module.exports, Audio);
  const p = Object.create(module.exports.default.prototype);
  p.sequence = 0;
  p.settings = { ...module.exports.__test.createDefaultSettings(), speechEngine: 'mimo-tts', mimoConsent: true,
    cleanupCache: false, persistentAudioCache: true, smartQuickStart: true, readingHistoryMode: 'persistent' };
  p.readerState = module.exports.__test.createReaderState();
  p.cacheDir = p.vaultBasePath = dir;
  p.app = { vault: { adapter: { getResourcePath: value => 'app://test/' + value } } };
  p.deviceAudioCache = new DeviceAudioCache({ get: async key => rows.get(key), put: async (key, row) => rows.set(key, row),
    clear: async () => rows.clear() }, () => p.settings.persistentAudioCache);
  p.renderReaderViews = () => {};
  p.activateControlView = async () => {};
  p.saveSettings = async () => {};
  p.getCurrentReadableFile = () => file;
  p.getActiveMarkdownView = () => ({ file, editor: { getValue: () => `${before}\n\n${chapter}` } });
  const config = { engineLabel: 'Test engine', speechEngine: 'mimo-tts', prefetchChunks: 0, chunkLimits: [45, 380] };
  p.getSpeechConfiguration = () => config;
  p.createPlayableAudioSource = async prepared => ({ url: prepared.url, release: () => {} });
  p.synthesizeChunk = async (text, index, session, part) => {
    synth.push({ text, index, part });
    const outputPath = path.join(dir, `audio-${synth.length}.wav`);
    session.files.push(outputPath);
    await fs.promises.writeFile(outputPath, Buffer.from('synthetic bytes for test audio'));
    return { outputPath, url: 'app://test/audio-' + synth.length, sentenceCues: [] };
  };
  const old = p.activeSession = p.createSpeechSession([before, chapter], 'Public example', config, { file, sourceKind: 'markdown' });
  const parts = planSpeechParts(old, 1, true);
  assert.equal(parts.length, 3);
  const original = await p.prepareChunk(parts[1], 1, old, 1);
  for (let i = 0; i < 100 && !rows.size; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(rows.size, 1);
  old.currentChunkIndex = 1; old.currentPartIndex = 1;
  p.currentAudio = { currentTime: 4, duration: 30, noteReaderSessionId: old.id, noteReaderChunkIndex: 1,
    noteReaderPartIndex: 1, noteReaderAudioId: original.audioId };
  await p.saveSessionReadingPosition(old);
  const position = p.getSavedReadingPosition(file);
  assert.equal(position.cachedAudio.audioId, original.audioId);
  assert.equal(position.partIndex, 1); assert.equal(position.audioTime, 4);
  p.activeSession = p.currentAudio = null; synth.length = 0;
  return { p, rows, starts, original, synth, position, notices };
}

test('a later chapter segment resumes the original cached subpart at its old time, without resynthesizing it', async t => {
  const { p, starts, original, synth, notices } = await fixture(t);
  await p.resumeCurrentFile();
  assert.deepEqual(starts[0], { time: 4, part: 1, audioId: original.audioId });
  assert.deepEqual(starts.slice(1).map(audio => [audio.time, audio.part]), [[0, 2]]);
  assert.deepEqual(synth.map(request => request.part), [2]);
  assert.ok(!notices.some(text => /failed/i.test(text)));
});

for (const reason of ['replacement', 'clear', 'different voice', 'invalid duration']) {
  test(`starts at the saved segment beginning when exact cache resume is unsafe: ${reason}`, async t => {
    const { p, rows, starts, synth } = await fixture(t, reason === 'invalid duration' ? { duration: 2 } : {});
    if (reason === 'replacement') for (const [key, value] of rows) rows.set(key, { ...value, audioId: '1'.repeat(32) });
    else if (reason === 'clear') await p.deviceAudioCache.clear();
    else if (reason === 'different voice') p.settings.mimoVoice = 'Public test alternative';
    await p.resumeCurrentFile();
    assert.equal(starts[0]?.part, 0);
    assert.equal(starts[0]?.time, 0);
    assert.equal(starts.some(audio => audio.time > 0), false);
    assert.equal(synth[0]?.part, 0);
  });
}

test('checkpoint stores only bounded metadata and does not reshape a changed prefix', () => {
  const checkpoint = cachedAudioCheckpoint(chapter, '1'.repeat(32), 0, false);
  const legacy = { filePath: file.path, anchor: chapter, kind: 'markdown', audioTime: 4 };
  assert.equal(normalizeReadingPosition(legacy).cachedAudio, undefined);
  assert.deepEqual(Object.keys(checkpoint).sort(), ['audioId', 'digest', 'length', 'offset', 'opening']);
  assert.equal(normalizeReadingPosition({ ...legacy, cachedAudio: { ...checkpoint, length: 1e7 } }).cachedAudio, undefined);
  assert.equal(normalizeReadingPosition({ ...legacy, cachedAudio: { ...checkpoint, offset: -1 } }).cachedAudio, undefined);
  assert.equal(splitResumedChunks(chapter, [45, 380], checkpoint)[0], chapter);
  assert.notEqual(splitResumedChunks(chapter.replace('final', 'third'), [45, 380], checkpoint)[0].length, chapter.length);
});

test('Replay current sentence is available only for current audio with a reliable cue', async t => {
  const { p } = await fixture(t);
  const session = p.activeSession = p.createSpeechSession([chapter], 'Public example', p.getSpeechConfiguration());
  session.currentChunkIndex = 0; session.currentPartIndex = 0;
  p.readerState.phase = 'paused'; p.readerState.canSeek = true;
  p.currentAudio = { currentTime: 5, duration: 10, noteReaderSessionId: session.id, noteReaderChunkIndex: 0,
    noteReaderPartIndex: 0, noteReaderSentenceCues: [{ time: 2, until: 8 }] };
  assert.equal(p.getCurrentSentenceStart(), 2);
  assert.equal(p.seekCurrentAudioToTime(p.getCurrentSentenceStart()), true);
  assert.equal(p.currentAudio.currentTime, 2); assert.equal(p.readerState.phase, 'paused');
  session.seekTarget = { index: 0, part: 1, time: 0 };
  assert.equal(p.getCurrentSentenceStart(), null);
  session.seekTarget = null; p.currentAudio.noteReaderSentenceCues = [];
  assert.equal(p.getCurrentSentenceStart(), null);
});
