'use strict';

const { extractPdfTextLayout } = require('./pdf-layout');
const { compact, markdownReadingHighlight: readingTarget } = require('./markdown-source');
const { inside } = require('./pdf-ancillary');
const { following, watchFollowing } = require('./reading-follow');
const { visibleReadingArea, scrollDecision } = require('./follow-viewport');
const { applyPdfMathChanges } = require('./pdf-math');
const { normalizePdfSpeechText } = require('./pdf-selection');

function pdfPageLines(page, clean, source = null, footnote = false) {
  const bounds = page.getBoundingClientRect();
  if (!(bounds.width > 0 && bounds.height > 0)) return null;
  let spans = [...page.querySelectorAll('.textLayer span')].filter(span => !span.querySelector('span') && span.textContent.trim());
  const selected = new Map();
  if (source?.selectedOnly) {
    const subset = [];
    for (const item of source.items) {
      const span = spans[item.spanIndex];
      if (!span || span.textContent.slice(item.selectionStart, item.selectionEnd) !== item.str) return null;
      selected.set(span, item); subset.push(span);
    }
    spans = subset;
  }
  const positioned = spans.map((span, sourceIndex) => ({ span, sourceIndex, rect: span.getBoundingClientRect() }))
    .filter(item => item.rect.width > 0 && item.rect.height > 0);
  if (!positioned.length) return null;
  let items = positioned.map(({ span, rect }) => ({ str: span.textContent, width: rect.width, height: rect.height,
    transform: [rect.height, 0, 0, rect.height, rect.left - bounds.left, bounds.top - rect.top] }));
  const original = source?.items?.filter(item => item.str?.trim());
  // Zero-width combining marks still belong to the source text, even though
  // they cannot produce a rectangle. Verify before filtering by visible area.
  const exact = original?.length === spans.length && original.every((item, index) => item.str === (selected.get(spans[index])?.str ?? spans[index].textContent));
  if (exact) items = original;
  const layout = extractPdfTextLayout(items, { singleColumn:exact && source.singleColumn, viewport: exact ? source.viewport : { width: bounds.width, height: bounds.height } });
  const heights = items.map(item => Math.max(1, Math.abs(item.height || 0), Math.abs(item.transform?.[1] || 0), Math.abs(item.transform?.[3] || 0))).sort((a, b) => a - b);
  const middle = Math.floor(heights.length / 2);
  const medianHeight = heights.length % 2 ? heights[middle] : (heights[middle - 1] + heights[middle]) / 2;
  // Match the layout's baseline tolerance; paired columns can shift its mean baseline.
  const tolerance = Math.max(2, medianHeight * 0.5);
  const lineNodes = layout.lines.map(() => []);
  const omitted = source?.mathChanges?.flatMap(change => change.omitted) || [];
  positioned.forEach(({ span, rect, sourceIndex }, i) => {
    const item = items[exact ? sourceIndex : i], x = exact ? item.transform[4] : rect.left - bounds.left;
    const y = exact ? item.transform[5] : bounds.top - rect.top;
    if (exact && omitted.some(token => token.str === item.str && token.x === x && token.y === y)) return;
    const width = exact ? Math.abs(item.width) : rect.width;
    let nearest = -1, distance = Infinity;
    layout.lines.forEach((line, index) => {
      const delta = Math.abs(y - line.y);
      if (delta <= tolerance && delta < distance && x >= line.xMin - 2 && x + width <= line.xMax + 2) {
        nearest = index; distance = delta;
      }
    });
    if (nearest >= 0) lineNodes[nearest].push(span);
  });
  return finishPageLines(layout, lineNodes, clean, source, footnote, exact, selected);
}

function pdfSourceLines(source, clean, footnote = false) {
  if (!source?.items?.length || !source.viewport) return null;
  const layout = extractPdfTextLayout(source.items, { viewport: source.viewport, singleColumn:source.singleColumn });
  return finishPageLines(layout, layout.lines.map(() => []), clean, source, footnote, true);
}

function finishPageLines(layout, lineNodes, clean, source, footnote, exact, selected = new Map()) {
  const sanitize = clean;
  clean = text => sanitize(normalizePdfSpeechText(text));
  const ancillaryFilter = source?.omittedRegions?.length || source?.contentScope === 'glossary';
  if (exact && (ancillaryFilter || (source.footnoteMode && source.footnoteMode !== 'inline' && source.footnoteRegions?.length))) {
    const indices = layout.lines.map((line, index) => ({ line, index })).filter(({ line }) => {
      if (source.omittedRegions?.some(region => inside(line, region))) return false;
      if (source.contentScope === 'glossary') return source.glossaryRegions?.some(region => inside(line, region));
      if (!source.footnoteMode || source.footnoteMode === 'inline') return true;
      const isNote = source.footnoteRegions?.some(region => line.y >= region.yMin && line.y <= region.yMax
        && line.xMin >= region.xMin && line.xMax <= region.xMax);
      return Boolean(isNote) === footnote;
    });
    layout.lines = indices.map(({ line }) => line);
    const keptNodes = indices.map(({ index }) => lineNodes[index]);
    lineNodes.splice(0, lineNodes.length, ...keptNodes);
    layout.text = layout.lines.map(line => line.text).join('\n').replace(/([A-Za-z])-\n(?=[a-z])/g, '$1').trim();
  } else if (!exact && (source?.mathChanges?.length || ancillaryFilter || (source?.footnoteRegions?.length && source.footnoteMode !== 'inline'))) return null;
  if (source?.mathChanges?.length) {
    layout.lines = layout.lines.map(line => ({ ...line, text: applyPdfMathChanges(line.text, source.mathChanges) }));
    layout.text = layout.lines.map(line => line.text).join('\n').replace(/([A-Za-z])-\n(?=[a-z])/g, '$1').trim();
  }
  const text = compact(clean(layout.text));
  let offset = 0;
  const lines = layout.lines.map((line, index) => {
    const nextText = layout.lines[index + 1]?.text || '';
    const joined = /[A-Za-z]-$/.test(line.text) && /^[a-z]/.test(nextText)
      ? line.text.slice(0, -1) : line.text;
    const value = compact(clean(joined));
    // Only resume after a context-sensitive transformation at a unique exact line.
    let start = value && text.startsWith(value, offset) ? offset : -1;
    if (start < 0 && value) {
      const found = text.indexOf(value);
      if (found >= offset && text.indexOf(value, found + 1) < 0) start = found;
    }
    const end = start < 0 ? -1 : start + value.length;
    if (end >= 0) offset = end;
    const nodes = lineNodes[index];
    let cursor = 0;
    const runs = nodes.map(node => {
      const selection = selected.get(node);
      const raw = selection?.str ?? node.textContent;
      const literal = compact(raw), speech = compact(clean(raw));
      // A line-end hyphen can disappear when the next PDF line joins the word.
      const token = speech.endsWith('-') && !joined.endsWith('-') ? speech.slice(0, -1) : speech;
      const found = token ? value.indexOf(token, cursor) : -1;
      if (found < 0) return null;
      cursor = found + token.length;
      return { node, start: start + found, end: start + cursor, selection,
        literal: token === literal || token + '-' === literal };
    });
    return { start, end, text: value, nodes, selected, runs: runs.every(Boolean) ? runs : null };
  }).filter(line => line.start >= 0);
  if (!text || !lines.length) return null;
  return { text, lines };
}

function pdfChunkRange(pages, chunk, range) {
  const needle = compact(chunk), text = pages.map(page => page.text).join('');
  if (!needle) return null;
  const start = text.indexOf(needle);
  if (start < 0 || text.indexOf(needle, start + 1) >= 0) return null;
  const valid = range && Number.isInteger(range.start) && Number.isInteger(range.end)
    && range.start >= 0 && range.end > range.start && range.end <= needle.length;
  return { start: start + (valid ? range.start : 0), end: start + (valid ? range.end : needle.length) };
}

function matchPdfChunk(pages, chunk, range, selections = null) {
  const match = pdfChunkRange(pages, chunk, range);
  if (!match) return [];
  const { start, end } = match, result = [];
  let offset = 0;
  for (const page of pages) {
    for (const line of page.lines) if (offset + line.start < end && offset + line.end > start) {
      if (!line.runs) {
        result.push(...line.nodes);
        for (const node of line.nodes) {
          const item = line.selected?.get(node);
          if (item && selections) selections.set(node, { start: item.selectionStart, end: item.selectionEnd });
        }
        continue;
      }
      for (const run of line.runs) {
        const from = Math.max(start, offset + run.start), to = Math.min(end, offset + run.end);
        if (from >= to) continue;
        result.push(run.node);
        if (run.literal && selections) {
          const chars = [];
          for (let i = run.selection?.selectionStart ?? 0; i < (run.selection?.selectionEnd ?? run.node.textContent.length); i++) if (!/\s/.test(run.node.textContent[i])) chars.push(i);
          selections.set(run.node, { start: chars[from - offset - run.start], end: chars[to - offset - run.start - 1] + 1 });
        } else if (run.selection && selections) {
          selections.set(run.node, { start: run.selection.selectionStart, end: run.selection.selectionEnd });
        }
      }
    }
    offset += page.text.length;
  }
  return [...new Set(result)];
}

function pdfReadingPage(session, highlight, settings, clean) {
  const number = session.chunkPageNumbers?.[highlight.index];
  if (!Number.isInteger(number)) return number;
  const footnote = Boolean(session.chunkFootnotes?.[highlight.index]);
  const first = pdfSourceLines(session.pdfHighlightPages?.get(number), clean, footnote);
  const next = pdfSourceLines(session.pdfHighlightPages?.get(number + 1), clean, footnote);
  if (!first || !next) return number;
  const target = readingTarget(session, highlight, settings);
  const range = pdfChunkRange([first, next], session.chunks[highlight.index], target.speechRange);
  return range && range.start >= first.text.length ? number + 1 : number;
}

function mergeHighlightRects(rects) {
  const rows = [];
  for (const rect of [...rects].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const center = rect[1] + rect[3] / 2;
    const row = rows.find(row => Math.abs(center - row.center) <= Math.min(rect[3], row.height) * 0.4);
    if (row) row.rects.push(rect);
    else rows.push({ center, height: rect[3], rects: [rect] });
  }
  return rows.flatMap(row => {
    const merged = [];
    for (const rect of row.rects.sort((a, b) => a[0] - b[0])) {
      const last = merged[merged.length - 1];
      // Fill word spaces, but leave column gutters and large table gaps clear.
      if (last && rect[0] - last[0] - last[2] <= row.height * 0.9) {
        const right = Math.max(last[0] + last[2], rect[0] + rect[2]);
        const bottom = Math.max(last[1] + last[3], rect[1] + rect[3]);
        last[1] = Math.min(last[1], rect[1]);
        last[2] = right - last[0]; last[3] = bottom - last[1];
      } else merged.push([...rect]);
    }
    return merged;
  });
}

function highlightRects(node, selections) {
  const selection = selections?.get(node), text = node.firstChild;
  let rects = [node.getBoundingClientRect()];
  if (selection && text?.nodeType === 3 && node.childNodes.length === 1) {
    const range = node.ownerDocument.createRange();
    range.setStart(text, selection.start); range.setEnd(text, selection.end);
    if (typeof range.getClientRects === 'function') rects = [...range.getClientRects()];
  }
  return rects.filter(rect => rect.width > 0 && rect.height > 0);
}

function rectBounds(rects) {
  return { top: Math.min(...rects.map(rect => rect.top)), bottom: Math.max(...rects.map(rect => rect.bottom)),
    left: Math.min(...rects.map(rect => rect.left)), right: Math.max(...rects.map(rect => rect.right)) };
}

function followRangeBounds(cache, visible, viewport) {
  const lines = new Map();
  // Keep verified source reading order. Sorting by screen Y would put the next column first.
  for (const node of cache.nodes) if (node.isConnected) {
    const rects = highlightRects(node, cache.selections);
    if (!rects.length) continue;
    const key = cache.groups?.get(node) || node;
    if (!lines.has(key)) lines.set(key, { page: node.closest('[data-page-number]'), rects: [] });
    lines.get(key).rects.push(...rects);
  }
  const ordered = [...lines.values()].map(line => ({ page: line.page, ...rectBounds(line.rects) }));
  if (!ordered.length) return null;
  const all = rectBounds(ordered);
  if (all.bottom - all.top <= visible.bottom - visible.top && all.right - all.left <= viewport.width) return all;
  let previous = ordered[0], bounds = rectBounds([previous]);
  for (const line of ordered.slice(1)) {
    const tolerance = Math.max(2, Math.min(line.bottom - line.top, previous.bottom - previous.top) / 2);
    const separateColumn = (line.left > bounds.right + tolerance || line.right < bounds.left - tolerance)
      && line.top < previous.bottom + tolerance;
    if (line.page !== previous.page || line.top < previous.top - tolerance || separateColumn) break;
    bounds = rectBounds([bounds, line]); previous = line;
  }
  return bounds;
}

class PdfReadingHighlights {
  constructor(plugin) { this.plugin = plugin; this.marked = new Set(); this.cached = new Map(); this.overlays = new Map(); this.followViews = new Map(); }
  clearFollowing() { for (const item of this.followViews.values()) item.cleanup(); this.followViews.clear(); }
  follow(view, root, session, highlight, target, cache, clean) {
    let state = this.followViews.get(view);
    if (state?.root !== root || state.session !== session) {
      state?.cleanup();
      const file = view.file;
      state = { root, session, cleanup: watchFollowing(this.plugin, root, 'pdf', () => view.file === file) };
      this.followViews.set(view, state);
    }
    if (!following(this.plugin, 'pdf')) return;
    const scroller = root.querySelector('.pdf-viewer-container') || root.querySelector('.pdf-container') || root;
    const viewport = scroller.getBoundingClientRect();
    if (!(viewport.width > 0 && viewport.height > 0)) return;
    const visible = visibleReadingArea(scroller, root.ownerDocument.querySelectorAll('.status-bar'));
    if (!visible || visible.bottom <= visible.top) return;
    const key = `${session.id}:${highlight.index}:${session.currentPartIndex || 0}:${this.plugin.followRevision || 0}`
      + `:${target.speechRange?.start}:${target.speechRange?.end}:${visible.top}:${visible.bottom}:${viewport.left}:${viewport.right}`;
    if (state.done === key && state.cache === cache && state.scroller === scroller) return;
    const bounds = followRangeBounds(cache, visible, viewport);
    if (bounds) {
      const vertical = scrollDecision(bounds, visible);
      if (vertical) scroller.scrollTop += vertical.delta;
      const sideways = scrollDecision({ top: bounds.left, bottom: bounds.right },
        { top: viewport.left, bottom: viewport.right });
      if (sideways) scroller.scrollLeft += sideways.delta;
      state.done = key; state.cache = cache; state.scroller = scroller; return;
    }
    // Only bring an unloaded page into view after an exact unique source match.
    const number = session.chunkPageNumbers?.[highlight.index];
    const footnote = Boolean(session.chunkFootnotes?.[highlight.index]);
    const pages = [number, number + 1].map(n => pdfSourceLines(session.pdfHighlightPages?.get(n), clean, footnote) || { text: '', lines: [] });
    const range = pdfChunkRange(pages, session.chunks[highlight.index], target.speechRange);
    if (!range || state.page === key) return;
    const destination = number + (range.start >= pages[0].text.length ? 1 : 0);
    const page = root.querySelector(`[data-page-number="${destination}"]`);
    if (!page) return;
    const pageBounds = page.getBoundingClientRect();
    if (pageBounds.bottom <= visible.top || pageBounds.top >= visible.bottom) page.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' });
    state.page = key;
  }
  discardCache(view) {
    for (const observer of this.cached.get(view)?.observers || []) observer.disconnect();
    this.cached.delete(view);
  }
  clearCache() { for (const view of this.cached.keys()) this.discardCache(view); }
  clear() {
    for (const node of this.marked) node.classList.remove('note-reader-pdf-current');
    this.marked.clear();
    for (const { element } of this.overlays.values()) element.remove();
    this.overlays.clear();
  }
  renderOverlays(nodes, groups = new Map(), selections = new Map()) {
    const pages = new Map();
    for (const node of nodes) {
      const page = node.closest('[data-page-number]');
      if (!page) continue;
      if (!pages.has(page)) pages.set(page, { bounds: page.getBoundingClientRect(), groups: new Map() });
      const data = pages.get(page), bounds = data.bounds;
      if (!(bounds.width > 0 && bounds.height > 0)) continue;
      const rects = highlightRects(node, selections);
      const group = groups.get(node) || page;
      if (!data.groups.has(group)) data.groups.set(group, []);
      for (const rect of rects) if (rect.width > 0 && rect.height > 0)
        data.groups.get(group).push([rect.left - bounds.left, rect.top - bounds.top, rect.width, rect.height]);
    }
    for (const [page, overlay] of this.overlays) if (!pages.has(page)) {
      overlay.element.remove(); this.overlays.delete(page);
    }
    for (const [page, data] of pages) {
      const bounds = data.bounds;
      // Keep separate layout lines separate, even when column gutters are narrow.
      const rects = [...data.groups.values()].flatMap(mergeHighlightRects).map(([x, y, w, h]) =>
        [x / bounds.width * 100, y / bounds.height * 100, w / bounds.width * 100, h / bounds.height * 100]);
      const signature = JSON.stringify(rects);
      let overlay = this.overlays.get(page);
      if (!overlay || !overlay.element.isConnected) {
        const element = page.ownerDocument.createElement('div');
        element.className = 'note-reader-pdf-overlay';
        element.setAttribute('aria-hidden', 'true');
        // Obsidian dims the entire text layer. Keep marks outside it.
        page.appendChild(element);
        overlay = { element, signature: null }; this.overlays.set(page, overlay);
      }
      if (overlay.signature === signature && overlay.element.children.length === rects.length) continue;
      overlay.element.replaceChildren(...rects.map(([left, top, width, height]) => {
        const mark = page.ownerDocument.createElement('div');
        mark.className = 'note-reader-pdf-rectangle';
        Object.assign(mark.style, { left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` });
        return mark;
      }));
      overlay.signature = signature;
      overlay.count = rects.length;
    }
  }
  update() {
    const plugin = this.plugin, session = plugin.activeSession, highlight = plugin.getCurrentReadingHighlight();
    if (session?.sourceKind !== 'pdf' || !highlight || plugin.settings.readingHighlight === 'off') {
      this.clear(); this.clearCache(); this.clearFollowing(); return;
    }
    const pageNumber = session.chunkPageNumbers?.[highlight.index];
    if (!Number.isInteger(pageNumber)) { this.clear(); this.clearCache(); this.clearFollowing(); return; }
    const target = readingTarget(session, highlight, plugin.settings);
    const settings = session.synthesisSettings || plugin.settings;
    const clean = text => plugin.sanitizeAudioExportText(text, settings);
    const next = new Set(), live = new Set(), groups = new Map(), selections = new Map();
    let geometryChanged = false;
    for (const leaf of plugin.app.workspace.getLeavesOfType('pdf')) {
      const view = leaf.view;
      if (view.file?.path !== session.filePath || (session.fileMtime && view.file?.stat?.mtime !== session.fileMtime)) continue;
      const root = view.contentEl || view.containerEl;
      if (!root) continue;
      const page = root?.querySelector(`[data-page-number="${pageNumber}"]`);
      const following = root?.querySelector(`[data-page-number="${pageNumber + 1}"]`);
      if (!page && !following) continue;
      live.add(view);
      const pageBounds = page?.getBoundingClientRect(), nextBounds = following?.getBoundingClientRect();
      const footnote = Boolean(session.chunkFootnotes?.[highlight.index]);
      const sources = [session.pdfHighlightPages?.get(pageNumber), session.pdfHighlightPages?.get(pageNumber + 1)];
      const signature = `${session.id}:${pageNumber}:${footnote}:${pageBounds?.width}:${pageBounds?.height}:${nextBounds?.width}:${nextBounds?.height}`;
      const first = page?.querySelector('.textLayer span'), last = page?.querySelector('.textLayer')?.lastElementChild;
      const nextFirst = following?.querySelector('.textLayer span');
      const layers = [page?.querySelector('.textLayer'), following?.querySelector('.textLayer')].filter(Boolean);
      let cache = this.cached.get(view);
      if (!cache || cache.signature !== signature || cache.settings !== settings || cache.sources.some((source, i) => source !== sources[i])
        || cache.first !== first || cache.last !== last || cache.nextFirst !== nextFirst
        || cache.dirty || cache.layers.length !== layers.length || cache.layers.some((layer, i) => layer !== layers[i])
        || cache.observers.some(observer => observer.takeRecords().length > 0)
        || cache.nodes.some(node => !node.isConnected)
        || (!cache.nodes.length && Date.now() - cache.created > 1000)) {
        this.discardCache(view);
        const pages = [page, following].map((element, i) => {
          const rendered = element ? pdfPageLines(element, clean, sources[i], footnote) : null;
          const original = pdfSourceLines(sources[i], clean, footnote);
          // Anchor in parsed source even if the next page has not mounted yet.
          return original ? { text: original.text, lines: rendered?.text === original.text ? rendered.lines : [] }
            : rendered || { text: '', lines: [] };
        });
        cache = { signature, settings, sources, first, last, nextFirst, layers, pages,
          groups: new Map(), observers: [], dirty: false, created: Date.now(), nodes: [], targetKey: null };
        for (const layout of pages) for (const line of layout.lines) for (const node of line.nodes) cache.groups.set(node, line);
        geometryChanged = true;
        // Text-layer updates can replace middle spans without changing either endpoint.
        for (const layer of layers) {
          const Observer = layer.ownerDocument.defaultView?.MutationObserver;
          if (!Observer) continue;
          const observer = new Observer(() => { cache.dirty = true; });
          observer.observe(layer, { subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ['style'] });
          cache.observers.push(observer);
        }
        this.cached.set(view, cache);
      }
      const targetKey = `${highlight.index}:${target.speechRange?.start}:${target.speechRange?.end}`;
      if (cache.targetKey !== targetKey) {
        cache.selections = new Map();
        cache.nodes = matchPdfChunk(cache.pages, session.chunks[highlight.index], target.speechRange, cache.selections);
        cache.targetKey = targetKey;
        geometryChanged = true;
      }
      for (const node of cache.nodes) if (node.isConnected) {
        next.add(node); groups.set(node, cache.groups.get(node));
        if (cache.selections.has(node)) selections.set(node, cache.selections.get(node));
      }
      this.follow(view, root, session, highlight, target, cache, clean);
    }
    for (const view of this.cached.keys()) if (!live.has(view)) this.discardCache(view);
    for (const [view, state] of this.followViews) if (!live.has(view)) { state.cleanup(); this.followViews.delete(view); }
    for (const node of this.marked) if (!next.has(node)) node.classList.remove('note-reader-pdf-current');
    for (const node of next) node.classList.add('note-reader-pdf-current');
    const changed = next.size !== this.marked.size || [...next].some(node => !this.marked.has(node));
    this.marked = next;
    if (geometryChanged || changed || [...this.overlays.values()].some(overlay => !overlay.element.isConnected
      || overlay.element.children.length !== overlay.count)) this.renderOverlays(next, groups, selections);
  }
  destroy() { this.clear(); this.clearCache(); this.clearFollowing(); }
}

module.exports = { PdfReadingHighlights, pdfPageLines, pdfSourceLines, pdfReadingPage, matchPdfChunk, mergeHighlightRects };
