'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makePublicPdf } = require('../scripts/public-pdf-samples.cjs');
const { extractPdfTextLayout } = require('./pdf-layout');
const { applyPdfMathChanges, pdfMathChanges } = require('./pdf-math');
const { normalizePdfSpeechText, preparePdfSelection } = require('./pdf-selection');
const { scanPdfOutline } = require('./pdf-outline');
const { createPdfSpeechChunker } = require('./pdf-chunker');

async function open(t, kind) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: await makePublicPdf(kind), useSystemFonts: false,
    standardFontDataUrl: path.dirname(require.resolve('pdfjs-dist/package.json')) + '/standard_fonts/' });
  t.after(() => task.destroy());
  return task.promise;
}
async function read(pdf, n) {
  const page = await pdf.getPage(n);
  const { items } = await page.getTextContent();
  const viewport = page.getViewport({ scale: 1 });
  return { items, viewport, layout: extractPdfTextLayout(items, { viewport }), pageNumber: n };
}

test('public PDF file: highlighted lines and spoken chunks retain column and page order', async t => {
  const pdf = await open(t, 'columns'), chunker = createPdfSpeechChunker([120]), chunks = [], expected = [];
  for (const [i, marker] of ['Garden', 'Market'].entries()) {
    const { layout } = await read(pdf, i + 1);
    assert.equal(layout.twoColumn, true);
    const rows = ['west','east'].flatMap(side => [1,2,3,4].map(n => marker + ' ' + side + ' walk, stop ' + n + '.'));
    assert.deepEqual(layout.lines.map(l => l.text), rows);
    assert.deepEqual(layout.lines.map(l => Math.round(l.xMin)), [45,45,45,45,326,326,326,326]);
    expected.push(...rows); chunks.push(...chunker.push(layout.text, { page: i + 1 }));
  }
  chunks.push(...chunker.finish());
  assert.equal(chunks.map(c => c.text).join(' '), expected.join(' '));
  assert.deepEqual([...new Set(chunks.map(c => c.metadata.page))], [1,2]);
});

test('public PDF file: smart math skips one display in full and selection reading, preserving both sides', async t => {
  const source = await read(await open(t, 'math'), 1), { layout, items } = source;
  const settings = { academicMathMode: 'smart', academicSkipNotice: true, mathReadingLanguage: 'english' };
  const compact = s => normalizePdfSpeechText(s).replace(/\s+/g, ' ').trim();
  const full = compact(applyPdfMathChanges(layout.text, pdfMathChanges(layout, items, settings)));
  assert.equal(full, 'The short label x is kept in the text. The following display defines the map: Formula. The walking tour resumes here.');
  assert.equal(compact(preparePdfSelection({ selectedText: layout.text, selectionLayout: [source] }, settings)), full);
  const explicit = compact(applyPdfMathChanges(layout.text, pdfMathChanges(layout, items, { ...settings, academicMathMode: 'all' })));
  assert.match(explicit, /max/i);
  assert.match(explicit, /min/i);
  assert.doesNotMatch(explicit, /Formula\./);
  // Look-alike numbers do not belong to a formula if they are in the
  // other column or one of the bounding lines is ordinary prose.
  for (const [candidate, input] of [
    [{ ...layout, twoColumn: true, pageWidth: 600 }, items],
    [null, items.map(item => item.str.startsWith('b =') ? { ...item, str: 'Visitors arrive early.' } : item)],
  ]) {
    const changes = pdfMathChanges(candidate || extractPdfTextLayout(input, { viewport: source.viewport }), input, settings);
    assert.ok(!changes.flatMap(c => c.omitted).some(item => item.str === '(1)'));
  }
});

test('public PDF file: without bookmarks, inferred headings retain page, hierarchy and text destination', async t => {
  const pdf = await open(t, 'headings');
  assert.equal(await pdf.getOutline(), null);
  const { pages, entries } = await scanPdfOutline(pdf);
  assert.deepEqual(entries.map(e => [e.page, e.level, e.title]), [
    [1,1,'1 Walking routes'], [1,2,'1.1 Meeting points'], [2,1,'2 Visiting hours'], [2,2,'2.1 Meeting points'],
  ]);
  for (const e of entries) assert.ok(pages[e.page - 1].text.slice(e.offset).startsWith(e.title));
});

test('public PDF file: an image without a text layer has neither spoken text nor inferred headings', async t => {
  const pdf = await open(t, 'scan');
  const { layout } = await read(pdf, 1);
  assert.equal(layout.text.trim(), '');
  assert.deepEqual(layout.lines, []);
  assert.deepEqual((await scanPdfOutline(pdf)).entries, []);
});
