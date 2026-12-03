const test = require('node:test');
const assert = require('node:assert/strict');
const { createPdfSpeechChunker, splitPdfSpeechChunks } = require('./pdf-chunker');

test('PDF line wraps do not outrank complete sentences, including short sentences', () => {
  const chunker = createPdfSpeechChunker([65]);
  const chunks = [...chunker.push('Short. The next sentence continues\non another line and finishes here. Final sentence.'), ...chunker.finish()];
  assert.equal(chunks[0].text, 'Short.');
  assert.equal(chunks[1].text, 'The next sentence continues on another line and finishes here.');
});

test('PDF page crossings preserve all content and the first page locator', () => {
  const chunker = createPdfSpeechChunker([60]);
  const chunks = [...chunker.push('The sentence continues', { pageNumber: 1 }),
    ...chunker.push('on the next page. Another sentence follows. Last.', { pageNumber: 2 }), ...chunker.finish()];
  assert.equal(chunks[0].text, 'The sentence continues on the next page.');
  assert.equal(chunks[0].metadata.pageNumber, 1);
  assert.equal(chunks[1].metadata.pageNumber, 2);
  assert.equal(chunks.map(chunk => chunk.text).join(' '), 'The sentence continues on the next page. Another sentence follows. Last.');
});

test('a verified resume prefix preserves a later longer segment across a PDF page break', () => {
  const start = 'The old segment crosses the page. It ends here.';
  const rest = 'The next sentence.';
  const chunker = createPdfSpeechChunker([15, 100], { length: start.length, matches: text => text === start });
  const chunks = [...chunker.push('The old segment crosses', { pageNumber: 2 }),
    ...chunker.push(`the page. It ends here. ${rest}`, { pageNumber: 3 }), ...chunker.finish()];
  assert.deepEqual(chunks, [{ text: start, metadata: { pageNumber: 2 } }, { text: rest, metadata: { pageNumber: 3 } }]);
  const changed = createPdfSpeechChunker([15, 100], { length: start.length, matches: () => false });
  const fallback = [...changed.push(`${start} ${rest}`), ...changed.finish()];
  assert.ok(fallback[0].text.length <= 15);
  assert.equal(fallback.map(c => c.text).join(' '), `${start} ${rest}`);
});

test('overlong PDF sentences still respect synthesis limits without dropping text', () => {
  const text = '很长的中文句子没有中间标点'.repeat(30) + '。';
  const chunker = createPdfSpeechChunker([40, 80, 200]);
  const chunks = [...chunker.push(text, { pageNumber: 3 }), ...chunker.finish()];
  assert.equal(chunks.map(chunk => chunk.text).join(''), text);
  chunks.forEach((chunk, index) => assert.ok(chunk.text.length <= [40, 80, 200][Math.min(index, 2)]));
});

test('PDF selection and export chunking remove visual wraps before choosing sentence boundaries', () => {
  const source='The first sentence is wrapped\nacross several lines and ends here. Another sentence\ncontinues to its full stop. Last.';
  const chunks=splitPdfSpeechChunks(source,[75]);
  assert.deepEqual(chunks,['The first sentence is wrapped across several lines and ends here.', 'Another sentence continues to its full stop. Last.']);
  assert.equal(chunks.join(' '),source.replace(/\s+/g,' '));
  assert.ok(chunks.every(text=>!text.includes('\n')));
});
