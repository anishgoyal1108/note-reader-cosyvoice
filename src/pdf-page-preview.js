'use strict';

const { Modal } = require('obsidian');
const { pdfViewer } = require('./mini-outline-position');
const { translate } = require('./i18n');
const { applyTerms } = require('./speech-options');

const MAX_PREVIEW_CHARS = 12000;
const MAX_INPUT_CHARS = 64000;

function pdfPagePreviewRequest(view) {
  const file = view?.file;
  if (String(file?.extension || '').toLowerCase() !== 'pdf') return null;
  const pageNumber = pdfViewer(view)?.currentPageNumber;
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 1) return null;
  return { view, file, pageNumber, mtime: file.stat?.mtime, size: file.stat?.size, path: file.path };
}

async function readPdfPagePreview(plugin, request, extraction, isCurrent) {
  const { pageNumber, file } = request, { synthesisSettings: settings } = extraction;
  let body = '', notes = '', truncated = false;
  await plugin.extractPdfText(file, extraction, {
    onlyPageNumber: pageNumber, collectText: false, reportProgress: false, isCurrent,
    onPageText: (text, page) => {
      if (!isCurrent() || page.pageNumber !== pageNumber || !text) return;
      const speech = applyTerms(plugin.preparePdfPageSpeechText(text.slice(0, MAX_INPUT_CHARS), settings), settings);
      const remaining = Math.max(0, MAX_PREVIEW_CHARS - body.length - notes.length);
      const preview = speech.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, '');
      truncated ||= text.length > MAX_INPUT_CHARS || preview.length < speech.length;
      if (page.footnote) notes += preview;
      else body += preview;
    },
  });
  return isCurrent() ? { body, notes, truncated } : null;
}

class PdfPagePreviewModal extends Modal {
  constructor(plugin, request) {
    super(plugin.app); this.plugin = plugin; this.request = request; this.closed = false;
  }
  t(en, zh) { return translate(this.plugin.settings.settingsLanguage, en, zh); }
  sourceIsCurrent() {
    const { view, file, path, mtime, size } = this.request;
    return view.file === file && view.containerEl?.isConnected !== false && file.path === path
      && file.stat?.mtime === mtime && file.stat?.size === size;
  }
  element(tag, text = '', parent = this.contentEl) {
    const el = parent.ownerDocument.createElement(tag); el.textContent = text; parent.append(el); return el;
  }
  onOpen() {
    this.modalEl.classList.add('note-reader-pdf-page-preview');
    this.element('h2', this.t('PDF reading preview', 'PDF 本页朗读预览'));
    this.element('p', this.t(`Page ${this.request.pageNumber} · Local preview`, `第 ${this.request.pageNumber} 页 · 本机预览`));
    this.status = this.element('p', this.t('Extracting page text…', '正在提取本页文字…'));
    this.status.setAttribute('role', 'status');
    const settings = this.plugin.settings;
    this.extraction = { synthesisSettings: { ...settings, readingPositions: {} }, pdfLoadingTask: null };
    void this.load();
  }
  async load() {
    const isCurrent = () => !this.closed && this.sourceIsCurrent();
    const changed = () => this.t('The PDF changed or closed. Open the preview again.', 'PDF 已变化或关闭，请重新打开预览。');
    try {
      const result = await readPdfPagePreview(this.plugin, this.request, this.extraction, isCurrent);
      if (this.closed) return;
      if (!result) { this.status.textContent = changed(); return; }
      if (!result.body && !result.notes) {
        this.status.textContent = this.t('No readable text on this page with the current settings.', '按当前设置，本页没有可读文字。');
        return;
      }
      this.status.textContent = result.truncated ? this.t('Preview truncated.', '预览已截断。') : '';
      const fields = this.element('div'); fields.className = 'note-reader-pdf-page-preview-fields';
      for (const [text, label] of [[result.body, this.t('Page text', '本页正文')], [result.notes, this.t('Footnotes', '脚注')]]) {
        if (!text) continue;
        const field = this.element('label', label, fields), value = this.element('textarea', '', field);
        value.value = text; value.readOnly = true; value.rows = result.body && result.notes ? 6 : 12;
      }
    } catch {
      if (!this.closed) this.status.textContent = isCurrent()
        ? this.t('Could not extract text from this page.', '无法提取本页文字。') : changed();
    }
  }
  onClose() {
    this.closed = true;
    const task = this.extraction?.pdfLoadingTask;
    if (task) {
      this.extraction.pdfLoadingTask = null;
      void Promise.resolve().then(() => task.destroy?.()).catch(() => {});
    }
    this.contentEl.replaceChildren();
    if (this.plugin.pdfPagePreviewModal === this) this.plugin.pdfPagePreviewModal = null;
  }
}

module.exports = { pdfPagePreviewRequest, readPdfPagePreview, PdfPagePreviewModal };
