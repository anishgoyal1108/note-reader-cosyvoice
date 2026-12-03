'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const { cases, viewport } = require('../scripts/pdf-acceptance-fixtures.cjs');
const { cachedAudioCheckpoint, createReadingAnchor, slicePdfReadingPosition } = require('./reading-position');
const bundle = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t, page = 2) {
  const dom = new JSDOM('<main></main>'), doc = dom.window.document;
  t.after(() => dom.window.close());
  const file = { path: 'Public/layout.pdf', extension: 'pdf', stat: { size: 1024, mtime: 30 } };
  const viewer = { currentPageNumber: page, getPageView() {} };
  const view = { file, containerEl: doc.querySelector('main'), viewer: { child: { pdfViewer: viewer } } };
  const pages = [], cleaned = [];
  const pdf = { numPages: 6, async getPage(n) {
    pages.push(n);
    return { getTextContent: async () => ({ items: cases[4].items }), getViewport: () => viewport, cleanup: () => cleaned.push(n) };
  } };
  let destroyed = 0;
  const lib = { getDocument: () => ({ promise: Promise.resolve(pdf), destroy: async () => { destroyed++; } }) };
  class Modal {
    constructor() { this.modalEl = doc.createElement('div'); this.contentEl = doc.createElement('div'); this.modalEl.append(this.contentEl); }
    open() { this.onOpen(); }
    close() { this.onClose(); }
  }
  const module = { exports: {} };
  new Function('require', 'module', 'exports', bundle)(name => name === 'obsidian'
    ? { Plugin: class {}, ItemView: class {}, Modal, PluginSettingTab: class {}, Notice: class {}, loadPdfJs: async () => lib }
    : require(name), module, module.exports);
  const plugin = Object.create(module.exports.default.prototype);
  plugin.readerState = module.exports.__test.createReaderState();
  plugin.settings = { ...module.exports.__test.createDefaultSettings(), pdfSkipHeaders: false,
    academicMathMode: 'smart', mathReadingLanguage: 'english', academicSkipNotice: true };
  plugin.app = { vault: { readBinary: async () => new ArrayBuffer(1) } };
  plugin.activeSession = { phase: 'playing', filePath: 'Other.md' };
  plugin.getSpeechConfiguration = plugin.stopReading = plugin.updateStatus = () => assert.fail('Preview must not access speech playback');
  return { plugin, doc, view, viewer, lib, pages, cleaned, destroyed: () => destroyed };
}

test('the PDF preview extracts only the chosen page and reuses the formula and text preparation used by playback', async t => {
  const { plugin, view, viewer, pages, cleaned, destroyed } = setup(t);
  const session = plugin.activeSession;
  plugin.openPdfPagePreview(view);
  viewer.currentPageNumber = 5;
  const modal = plugin.pdfPagePreviewModal;
  await tick();
  assert.deepEqual(pages, [2]); assert.deepEqual(cleaned, [2]); assert.equal(destroyed(), 1);
  assert.equal(plugin.activeSession, session);
  const text = modal.contentEl.querySelector('textarea');
  assert.equal(text.readOnly, true);
  assert.match(text.value, /A generic equation follows\./);
  assert.match(text.value, /Formula\./);
  assert.match(text.value, /Ordinary ending\./);
  modal.close(); assert.equal(plugin.pdfPagePreviewModal, null);
});

test('a high page number never scans preceding pages except the configured header samples', async t => {
  const { plugin, view, pages, destroyed } = setup(t, 5);
  plugin.settings.pdfSkipHeaders = true;
  plugin.openPdfPagePreview(view); await tick();
  assert.deepEqual(pages, [1, 2, 3, 5]); assert.equal(destroyed(), 1);
});

test('closing a loading preview cancels only its own task and never shows a stale result', async t => {
  const { plugin, view, lib, pages } = setup(t);
  let reject, destroyed = 0;
  lib.getDocument = () => ({ promise: new Promise((_resolve, fail) => { reject = fail; }),
    destroy: async () => { destroyed++; reject(new Error('Cancelled')); } });
  plugin.openPdfPagePreview(view); const modal = plugin.pdfPagePreviewModal; await tick();
  assert.ok(reject);
  modal.close(); await tick();
  assert.equal(destroyed, 1); assert.deepEqual(pages, []);
  assert.equal(modal.contentEl.children.length, 0); assert.equal(plugin.activeSession.filePath, 'Other.md');
});

test('an invalid displayed page does not preview a different page', async t => {
  const { plugin, view, pages, destroyed } = setup(t, 9);
  plugin.openPdfPagePreview(view); await tick();
  assert.deepEqual(pages, []); assert.equal(destroyed(), 1);
  assert.ok(!plugin.pdfPagePreviewModal.contentEl.querySelector('textarea'));
});

test('a PDF resume anchor resolves against prepared text, including the spoken formula placeholder', async t => {
  const { plugin, view, pages } = setup(t);
  plugin.openPdfPagePreview(view);
  await tick();
  const segment = plugin.pdfPagePreviewModal.contentEl.querySelector('textarea').value.replace(/\s+/g, ' ').trim();
  plugin.pdfPagePreviewModal.close();
  assert.match(segment, /Formula\./);
  plugin.updateStatus = plugin.setReaderState = () => {};
  plugin.sequence = 1;
  const session = plugin.activeSession = { id: 1, kind: 'pdf-progressive', resumingPosition: true, chunks: [],
    chunkPageNumbers: [], chunkWaiters: new Set(), resumePosition: { cachedAudio: cachedAudioCheckpoint(segment, '1'.repeat(32), 0, false) } };
  await plugin.producePdfSpeechChunks(view.file, session, { pageNumber: 6, selectedText: createReadingAnchor(segment) }, [20, 300]);
  assert.deepEqual(pages, [2, 6]);
  assert.deepEqual(session.chunks, [segment]);
  assert.deepEqual(session.chunkPageNumbers, [6]);
  assert.equal(session.pdfResumeAnchorMatched, true);
});

test('cross-page resume accepts a unique page-ending anchor, not a partial phrase elsewhere or a repeat', () => {
  const position = { anchor: 'The example crosses the page break and finishes on the next page.' };
  assert.equal(slicePdfReadingPosition('Intro. The example crosses the page', position).text, 'The example crosses the page');
  assert.equal(slicePdfReadingPosition('The example crosses the page. Unrelated end.', position).matched, false);
  assert.equal(slicePdfReadingPosition('The example crosses the page\nThe example crosses the page', position).matched, false);
});
