'use strict';

const { setIcon, Notice } = require('obsidian');
const { translate } = require('./i18n');
const { outlineSections } = require('./reader-selection');
const { currentSourceRanges } = require('./markdown-source');
const { estimatePlayback, formatDuration } = require('./playback-estimate');
const { isElevenLabsModel } = require('./openrouter-elevenlabs');
const { getHtmlReaderDocument } = require('./html-text');
const { captureHtmlOutline, htmlSectionText } = require('./html-outline');
const { playbackStatusText } = require('./preparation-status');
const { bindOverallSeek } = require('./overall-seek');
const { bindPdfPlaybackKeys, plainPlaybackKey } = require('./playback-keyboard');
const { renderBufferingHint } = require('./buffering-hint');
const { renderReadingWait } = require('./reading-wait-ui');
const { kindFor, toggleFollowing, updateFollowButton } = require('./reading-follow');

function node(parent, tag, className = '') {
  const element = parent.ownerDocument.createElement(tag);
  element.className = className; parent.appendChild(element); return element;
}

class NativeReaderToolbar {
  constructor(plugin, view, close) {
    this.plugin = plugin; this.view = view; this.close = close; this.labels = [];
    this.isPdf = view.getViewType?.() === 'pdf' || view.file?.extension === 'pdf';
    this.isHtml = view.getViewType?.() === 'html-view';
    this.isWeb = view.getViewType?.() === 'webviewer';
    this.root = view.contentEl.ownerDocument.createElement('div');
    this.root.className = 'note-reader-native-toolbar'; this.root.setAttribute('role', 'region');
    this.root.tabIndex = 0;
    this.root.addEventListener('keydown', event => this.handleKeydown(event));
    this.documentKeydown = event => {
      if (this.view.getMode?.() !== 'preview' || this.plugin.activeSession?.sourceKind === 'pdf' || this.root.contains(event.target)) return;
      const doc = this.root.ownerDocument;
      const inReadingPane = this.view.contentEl.contains(event.target)
        || (event.target === doc.body && this.plugin.app.workspace.activeLeaf?.view === this.view);
      if (inReadingPane) this.handleKeydown(event, true);
    };
    this.root.ownerDocument.addEventListener('keydown', this.documentKeydown);
    this.clearAnchor = event => {
      if (event.type === 'keydown' ? event.key !== 'Escape' : event.button !== 0) return;
      this.selection = null;
      if (this.isPdf && plugin.lastPdfSelection?.filePath === view.file?.path) plugin.lastPdfSelection = null;
    };
    view.contentEl.addEventListener('pointerdown', this.clearAnchor, true);
    view.contentEl.addEventListener('keydown', this.clearAnchor, true);
    this.root.addEventListener('pointerdown', event => {
      this.captureSelection();
      if (event.button === 0 && !event.target.closest('button, input, select, textarea, a, [contenteditable]')) {
        this.root.focus({ preventScroll: true });
      }
    }, true);
    view.contentEl.parentElement.insertBefore(this.root, view.contentEl);
    const controls = node(this.root, 'div', 'note-reader-native-controls');
    this.play = this.button(controls, 'play', ['Read file', '朗读全文'], () =>
      plugin.activeSession ? plugin.pauseOrResume() : this.read(this.scope.value), true);
    this.play.classList.add('note-reader-native-primary');
    this.scopeHome = node(controls, 'div', 'note-reader-native-scope');
    this.stop = this.button(controls, 'square', ['Stop', '停止'], () => plugin.stopReading(), true);
    this.previous = this.button(controls, 'skip-back', ['Previous segment', '上一段'], () => plugin.jumpToAdjacentChunk(-1), true);
    this.seekHome = node(controls, 'div', 'note-reader-native-seek');
    this.seekGroup = node(this.seekHome, 'div', 'note-reader-native-seek');
    this.back = this.button(this.seekGroup, 'rotate-ccw', ['Back 5 seconds (Left Arrow)', '后退 5 秒（左方向键）'], () => plugin.seekCurrentAudioBySeconds(-5), true);
    this.forward = this.button(this.seekGroup, 'rotate-cw', ['Forward 5 seconds (Right Arrow)', '前进 5 秒（右方向键）'], () => plugin.seekCurrentAudioBySeconds(5), true);
    this.next = this.button(controls, 'skip-forward', ['Next segment', '下一段'], () => plugin.jumpToAdjacentChunk(1), true);
    this.back.setAttribute('aria-keyshortcuts', 'ArrowLeft'); this.forward.setAttribute('aria-keyshortcuts', 'ArrowRight');
    const progress = this.timeline = node(controls, 'div', 'note-reader-native-progress');
    this.progress = node(progress, 'input'); this.progress.type = 'range'; this.progress.min = '0'; this.progress.max = '1000'; this.progress.step = '1';
    this.isScrubbing = bindOverallSeek(this.progress, plugin, () => this.render());
    this.time = node(progress, 'span', 'note-reader-native-time');
    this.speed = node(controls, 'select', 'note-reader-native-speed');
    for (const value of [0.5, 0.75, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2, 2.5, 3]) {
      const option = node(this.speed, 'option'); option.value = String(value); option.textContent = `${value}x`;
    }
    this.speed.addEventListener('change', () => this.action(() => plugin.setPlaybackSpeed(Number(this.speed.value))));
    this.locate = this.button(controls, 'locate-fixed', ['Locate current reading', '定位正在朗读的位置'], () => plugin.locateCurrentReading());
    this.follow = this.button(controls, 'move-vertical', ['Auto-follow', '自动跟随'], () => toggleFollowing(plugin, kindFor(plugin, view)));
    this.outlineButton = this.button(controls, 'list-tree', ['Outline', '大纲'], () => {
      if (plugin.miniOutline && !this.isWeb) return plugin.miniOutline.toggle(view);
      if (this.isPdf) { plugin.openPdfOutline(view.file); return; }
      this.outline.hidden = !this.outline.hidden; this.outlineButton.setAttribute('aria-expanded', String(!this.outline.hidden));
      if (!this.outline.hidden) this.refreshOutline();
    });
    this.chatButton = this.button(controls, 'messages-square', ['Read Copilot chat (click: choose; right-click: latest reply)', 'Copilot 聊天朗读（左键选择；右键朗读最近回答）'], () => plugin.openCopilotChat(view.file));
    this.chatButton.addEventListener('contextmenu', event => {
      event.preventDefault(); event.stopPropagation();
      if (!this.chatButton.disabled && !this.chatButton.hidden) void this.action(() => plugin.readLatestCopilotReply());
    });
    this.moreButton = this.button(controls, 'ellipsis', ['More controls', '更多控制'], () => {
      this.more.hidden = !this.more.hidden; this.moreButton.setAttribute('aria-expanded', String(!this.more.hidden));
    });
    this.moreButton.setAttribute('aria-expanded', 'false');
    this.button(controls, 'x', ['Hide reading toolbar', '隐藏朗读工具栏'], close);
    this.outline = node(this.root, 'div', 'note-reader-native-options'); this.outline.hidden = true;
    this.outlineButton.hidden = this.isWeb;
    this.outlineButton.setAttribute('data-cozy-mini-toggle', '');
    this.heading = node(this.outline, 'select', 'note-reader-native-heading');
    this.heading.addEventListener('change', () => this.locateHeading());
    this.section = this.button(this.outline, 'audio-lines', ['Read this section', '只朗读这一节'], () => this.readHeading(false));
    this.fromSection = this.button(this.outline, 'list-start', ['Read from this section', '从这一节继续朗读'], () => this.readHeading(true));
    this.more = node(this.root, 'div', 'note-reader-native-options'); this.more.hidden = true;
    this.activeScopeHome = node(this.more, 'div', 'note-reader-native-scope');
    this.scope = node(this.scopeHome, 'select');
    this.scope.addEventListener('change', () => this.render());
    for (const [value, en, zh] of [['entire', this.isWeb || this.isHtml ? 'Entire page' : this.isPdf ? 'Entire PDF' : 'Entire note', this.isWeb || this.isHtml ? '整个页面' : this.isPdf ? '整篇 PDF' : '整篇笔记'], ['selection', 'Selection only', '仅选中文字'], ['from-selection', 'From selection', '从选中位置']]) {
      const option = node(this.scope, 'option'); option.value = value; this.labels.push([option, en, zh, 'text']);
    }
    if (this.isPdf) for (const [value, en, zh] of [['glossary', 'Glossary only (whole PDF)', '仅朗读术语表（整篇 PDF）'], ['footnotes', 'Footnotes only (whole PDF)', '仅朗读脚注（整篇 PDF）']]) {
      const option = node(this.scope, 'option'); option.value = value; this.labels.push([option, en, zh, 'text']);
    }
    this.readScope = this.button(this.more, 'play', ['Read selected scope', '朗读所选范围'], () => this.read(this.scope.value));
    this.overflowSeek = node(this.more, 'div', 'note-reader-native-seek');
    this.more.appendChild(this.chatButton);
    this.volume = node(this.more, 'input'); this.volume.type = 'range'; this.volume.min = '0'; this.volume.max = '100'; this.volume.step = '1';
    this.volume.className = 'note-reader-native-volume';
    this.volume.addEventListener('input', () => plugin.setPlaybackVolume(Number(this.volume.value) / 100));
    this.volume.addEventListener('change', () => this.action(async () => { await plugin.saveSettings(); plugin.renderReaderViews(); }));
    this.button(this.more, 'book-open', ['Focus reading', '专注朗读'], async () => {
      await plugin.app.workspace.revealLeaf(view.leaf); await plugin.toggleDocumentView();
    });
    this.button(this.more, 'panel-right', ['Reader controls', '朗读控制面板'], () => plugin.activateControlView());
    if (this.isPdf) this.button(this.more, 'scan-text', ['Preview the current PDF page for reading', '预览 PDF 本页朗读文本'], () => plugin.openPdfPagePreview(view));
    this.exportButton = this.button(this.more, 'download', ['Export audio', '导出音频'], async () => {
      await plugin.app.workspace.revealLeaf(view.leaf); await plugin.exportCurrentFileAudio({ insertAfterExport: false });
    });
    this.status = node(this.root, 'div', 'note-reader-native-status');
    const Observer = this.root.ownerDocument.defaultView?.ResizeObserver;
    if (Observer) {
      this.sizeObserver = new Observer(([entry]) => this.fitWidth(entry.contentRect.width));
      this.sizeObserver.observe(this.root);
    }
    this.refreshOutline(); this.render();
  }
  fitWidth(width) {
    if (!(width > 0)) return;
    const dest = width < 640 ? this.overflowSeek : this.seekHome;
    if (this.seekGroup.parentElement === dest) return;
    const focus = this.root.ownerDocument.activeElement;
    dest.appendChild(this.seekGroup);
    if (this.seekGroup.contains(focus)) (dest === this.overflowSeek && this.more.hidden ? this.moreButton : focus).focus({ preventScroll: true });
  }
  t(en, zh) { return translate(this.plugin.settings.settingsLanguage, en, zh); }
  action(action) { return this.plugin.runUserAction('Reading toolbar', action); }
  handleKeydown(event, readOnlyBody = false) {
    if ((!readOnlyBody && !this.root.contains(this.root.ownerDocument.activeElement))
      || this.plugin.activeSession?.kind === 'audio-export'
      || !plainPlaybackKey(event)
      || (readOnlyBody && event.target.closest('button, [role="button"]'))
      || event.target.closest('input, select, textarea, a, [contenteditable], [role="textbox"]')) return;
    this.plugin.handleReaderKeydown(event, { allowPause: true, focusPanel: readOnlyBody ? null : this.root });
  }
  button(parent, icon, labels, action, focusToolbar = false) {
    const button = node(parent, 'button', 'clickable-icon'); button.type = 'button'; setIcon(button, icon);
    this.labels.push([button, ...labels]);
    button.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      (focusToolbar ? this.root : button).focus({ preventScroll: true });
    });
    button.addEventListener('click', () => {
      if (button.disabled) return;
      if (focusToolbar) this.root.focus({ preventScroll: true });
      void this.action(action);
    });
    return button;
  }
  focusForPlayback() {
    this.captureSelection();
    this.root.focus({ preventScroll: true });
  }
  captureSelection() {
    if (this.isWeb) { this.plugin.captureWebReaderRange(); return; }
    if (this.isHtml) { this.plugin.getHtmlSelectionForFile(this.view.file); return; }
    const current = this.isPdf ? this.plugin.getPdfSelectionForFile(this.view.file) : this.plugin.captureMarkdownReadingSelection(this.view);
    this.selection = current || (this.root.contains(this.root.ownerDocument.activeElement) ? this.selection : null);
  }
  read(scope) {
    if (this.isWeb) return this.plugin.readCurrentWebPage(this.view, scope);
    if (this.isHtml) return this.plugin.readCurrentHtml(this.view.file, scope);
    if (!this.isPdf) return this.plugin.readMarkdownView(this.view, scope, this.selection);
    const file = this.view.file;
    if (scope === 'entire') return this.plugin.readCurrentPdf(file, { keepControls: true });
    if (scope === 'glossary' || scope === 'footnotes') return this.plugin.readCurrentPdf(file, { contentScope: scope, keepControls: true });
    return this.plugin.readPdfRange(file, this.plugin.getPdfSelectionForFile(file) || this.selection, scope, { keepLayout: true });
  }
  refreshOutline() {
    if (this.isPdf || this.isWeb) {
      this.outlinePath = this.view.file?.path; this.entries = []; this.selection = null;
      this.outline.hidden = true; this.render(); return;
    }
    const text = this.view.editor?.getValue() || '', file = this.view.file;
    const old = this.heading.value === '' ? null : this.entries?.[Number(this.heading.value)];
    this.outlineText = text; this.outlinePath = file?.path;
    this.outlineDoc = this.isHtml ? getHtmlReaderDocument(this.view) : null;
    this.outlineMtime = file?.stat?.mtime;
    this.entries = this.isHtml ? captureHtmlOutline(this.outlineDoc)
      : outlineSections(text, this.plugin.app.metadataCache?.getFileCache(file)?.headings);
    this.heading.replaceChildren();
    const empty = node(this.heading, 'option'); empty.value = ''; empty.textContent = this.t('Choose a heading', '选择章节');
    this.entries.forEach((entry, index) => {
      const option = node(this.heading, 'option'); option.value = String(index);
      option.textContent = `${'\u00a0\u00a0'.repeat(entry.level - 1)}${entry.title}${entry.inferred ? this.t(' (detected)', '（自动识别）') : ''}`;
    });
    const previous = old ? this.entries.findIndex(entry => entry.from === old.from && entry.title === old.title) : -1;
    this.heading.value = previous < 0 ? '' : String(previous);
    this.selection = null; this.render();
  }
  chosenHeading() {
    if (this.heading.value === '') return null;
    if (this.isHtml) {
      const entry = this.entries[Number(this.heading.value)], doc = getHtmlReaderDocument(this.view);
      if (doc !== this.outlineDoc || this.view.file?.path !== this.outlinePath || this.view.file?.stat?.mtime !== this.outlineMtime
        || !entry?.element?.isConnected || entry.element.textContent.replace(/\s+/g, ' ').trim() !== entry.title) {
        this.refreshOutline(); new Notice(this.t('HTML changed. Choose the section again.', 'HTML 已变化，请重新选择章节。')); return null;
      }
      return entry;
    }
    if (this.view.file?.path !== this.outlinePath || this.view.editor.getValue() !== this.outlineText) {
      this.refreshOutline(); new Notice(this.t('The note changed. Choose the section again.', '笔记已变化，请重新选择章节。')); return null;
    }
    return this.entries[Number(this.heading.value)] || null;
  }
  locateHeading() {
    const heading = this.chosenHeading(); if (!heading) return;
    if (this.isHtml) { heading.element.scrollIntoView({ block: 'start' }); this.render(); return; }
    if (this.view.getMode?.() === 'preview') this.view.previewMode?.applyScroll(heading.line);
    else {
      const from = this.view.editor.offsetToPos(heading.from);
      this.view.editor.scrollIntoView({ from, to: from }, true);
    }
    this.render();
  }
  readHeading(continueReading) {
    const heading = this.chosenHeading(); if (!heading) return;
    if (this.isHtml) {
      const text = htmlSectionText(this.outlineDoc, heading, captureHtmlOutline(this.outlineDoc), continueReading);
      return this.plugin.startReading(text, heading.title, { file: this.view.file, sourceKind: 'html', plainText: true });
    }
    const sourceText = this.outlineText, file = this.view.file;
    return this.plugin.startReading(sourceText.slice(heading.from, continueReading ? undefined : heading.to), heading.title, {
      file, sourceKind: 'markdown', sourceText, sourceOffset: heading.from,
    });
  }
  seek(progress) {
    return this.plugin.seekToProgress(progress);
  }
  render() {
    const state = this.plugin.readerState || {}, session = this.plugin.activeSession;
    const exporting = session?.kind === 'audio-export';
    for (const [element, en, zh, type] of this.labels) {
      const label = this.t(en, zh);
      if (type === 'text') element.textContent = label;
      else { element.removeAttribute('title'); element.setAttribute('aria-label', label); }
    }
    this.root.setAttribute('aria-label', this.t('Reading toolbar', '朗读工具栏'));
    const playIcon = state.isPaused ? 'play' : session ? 'pause' : 'play';
    if (this.play.dataset.icon !== playIcon) { setIcon(this.play, playIcon); this.play.dataset.icon = playIcon; }
    this.root.classList.toggle('is-idle', !session);
    for (const element of [this.stop, this.previous, this.seekGroup, this.next, this.timeline, this.locate]) element.hidden = !session;
    if (session && !exporting) this.play.setAttribute('aria-keyshortcuts', 'Space');
    else this.play.removeAttribute('aria-keyshortcuts');
    this.play.disabled = Boolean(exporting || (session && !state.canPause));
    this.stop.disabled = !state.canStop || exporting;
    this.locate.disabled = !session || exporting;
    updateFollowButton(this.follow, this.plugin, kindFor(this.plugin, this.view));
    this.previous.disabled = !state.canPreviousChunk || exporting;
    this.next.disabled = !state.canNextChunk || exporting;
    this.back.disabled = this.forward.disabled = (!state.canSeek && !session?.seekTarget) || exporting;
    this.progress.disabled = !(state.canSeek || state.canNextChunk || state.canPreviousChunk) || exporting;
    if (!this.isScrubbing()) this.progress.value = String(Math.round((state.progress || 0) * 1000));
    const progressHint = this.t('Within the current segment: seek to the selected position. Across segments: jump to the target segment start. Unprepared audio requires synthesis.',
      '当前段内：跳到所选位置；跨段：跳到目标段开头。未合成的音频需要等待合成。');
    this.progress.setAttribute('aria-description', progressHint);
    this.progress.removeAttribute('title');
    this.progress.setAttribute('aria-label', `${this.t('Overall progress', '整体进度')} - ${progressHint}`);
    this.speed.setAttribute('aria-label', this.t('Playback speed', '播放倍速'));
    if (this.root.ownerDocument.activeElement !== this.speed) {
      const value = String(this.plugin.settings.playbackSpeed || 1);
      if (![...this.speed.options].some(option => option.value === value)) { const option = node(this.speed, 'option'); option.value = value; option.textContent = `${value}x`; }
      this.speed.value = value;
    }
    this.volume.setAttribute('aria-label', this.t('Volume', '音量'));
    if (this.root.ownerDocument.activeElement !== this.volume) this.volume.value = String(Math.round((this.plugin.settings.playbackVolume ?? 1) * 100));
    this.heading.setAttribute('aria-label', this.t('Outline section', '大纲章节'));
    if (this.heading.options[0]) this.heading.options[0].textContent = this.t('Choose a heading', '选择章节');
    this.scope.setAttribute('aria-label', this.t('Reading scope', '朗读范围'));
    const scopeLabel = this.scope.value === 'selection' ? this.t('Read selected text', '朗读选中文字')
      : this.scope.value === 'from-selection' ? this.t('Read from selection', '从选中位置开始朗读')
      : this.scope.value === 'glossary' ? this.t('Read glossary only (whole PDF)', '仅朗读术语表（整篇 PDF）')
      : this.scope.value === 'footnotes' ? this.t('Read footnotes only (whole PDF)', '仅朗读脚注（整篇 PDF）')
      : this.t('Read entire document', '朗读全文');
    this.readScope.setAttribute('aria-label', scopeLabel);
    this.play.setAttribute('aria-label', session
      ? state.isPaused ? this.t('Resume (Space)', '继续（空格）') : this.t('Pause (Space)', '暂停（空格）')
      : scopeLabel);
    const scopeParent = session ? this.activeScopeHome : this.scopeHome;
    if (this.scope.parentElement !== scopeParent) scopeParent.appendChild(this.scope);
    this.scopeHome.hidden = !!session;
    this.activeScopeHome.hidden = this.readScope.hidden = !session;
    this.scope.disabled = Boolean(exporting);
    this.section.disabled = this.fromSection.disabled = this.heading.value === '' || exporting;
    this.readScope.disabled = this.exportButton.disabled = Boolean(exporting);
    this.chatButton.hidden = this.plugin.settings.copilotChatEnabled === false;
    this.chatButton.disabled = Boolean(exporting);
    const timing = this.plugin.getSegmentTiming?.() || { current: 0 };
    const estimate = estimatePlayback(session, Math.max(0, (state.currentChunk || 1) - 1), timing.current,
      (['system-tts', 'byok-tts'].includes(session?.speechEngine)
        || (session?.speechEngine === 'openrouter-tts' && isElevenLabsModel((session.synthesisSettings || this.plugin.settings).openRouterModel)))
        ? 1 : this.plugin.settings.speed, this.plugin.settings.playbackSpeed);
    this.time.textContent = estimate ? `${this.t('Remaining ~', '剩余约 ')}${formatDuration(estimate.remaining)}` : session ? `${state.currentChunk || 0} / ${state.totalChunks || 0}` : '';
    const source = session?.markdownSource, ranges = source && source.filePath === this.view.file?.path
      ? currentSourceRanges(source, { index: session.currentChunkIndex }) : [];
    const current = ranges.length ? [...(this.entries || [])].reverse().find(heading => heading.from <= ranges[0].from) : null;
    this.status.textContent = state.error || (session ? [playbackStatusText(state, this.plugin.settings.settingsLanguage, exporting), session.sourceLabel, current?.title].filter(Boolean).join(' · ') : '');
    this.status.hidden = !this.status.textContent;
    this.bufferingHintEl = renderBufferingHint(this.plugin, this.root, this.bufferingHintEl, setIcon);
    this.updateReadingWait(session?.readingWait?.view());
  }
  updateReadingWait(model) {
    this.waitEl = renderReadingWait(this.plugin,this.root,this.waitEl,model,setIcon);
    if (this.bufferingHintEl) this.bufferingHintEl.hidden = !!model;
  }
  destroy() {
    this.sizeObserver?.disconnect();
    this.view.contentEl.removeEventListener('pointerdown', this.clearAnchor, true);
    this.view.contentEl.removeEventListener('keydown', this.clearAnchor, true);
    this.root.ownerDocument.removeEventListener('keydown', this.documentKeydown);
    this.root.remove(); this.selection = null; this.outlineText = ''; this.entries = [];
  }
}

class NativeToolbarManager {
  constructor(plugin) { this.plugin = plugin; this.toolbars = new Map(); this.actions = new Map(); this.pdfKeys = new Map(); }
  sync() {
    const views = new Set(['markdown', 'pdf', 'html-view', 'webviewer'].flatMap(type => this.plugin.app.workspace.getLeavesOfType(type).map(leaf => leaf.view)));
    const pdfDocs = new Set([...views].filter(v => v?.getViewType?.() === 'pdf').map(v => v.contentEl?.ownerDocument).filter(d => d?.defaultView));
    for (const [doc, remove] of this.pdfKeys) if (!pdfDocs.has(doc)) { remove(); this.pdfKeys.delete(doc); }
    for (const doc of pdfDocs) if (!this.pdfKeys.has(doc)) this.pdfKeys.set(doc, bindPdfPlaybackKeys(this.plugin, doc));
    for (const [view, toolbar] of this.toolbars) if (!views.has(view)) { toolbar.destroy(); this.toolbars.delete(view); }
    for (const [view, action] of this.actions) if (!views.has(view)) { action.remove(); this.actions.delete(view); }
    for (const view of views) if (!this.actions.has(view) && typeof view.addAction === 'function') {
      const action = view.addAction('audio-lines', 'Reading toolbar', () => this.toggle(view, true));
      this.actions.set(view, action);
    }
    for (const [view, toolbar] of this.toolbars) if (toolbar.outlinePath !== view.file?.path) toolbar.refreshOutline();
    this.render();
  }
  toggle(view, focus = false) {
    if ((!view?.editor && !['pdf', 'html-view', 'webviewer'].includes(view?.getViewType?.()) && view?.file?.extension !== 'pdf') || !view.contentEl?.parentElement) return;
    const old = this.toolbars.get(view);
    if (old) { old.destroy(); this.toolbars.delete(view); }
    else {
      const toolbar = new NativeReaderToolbar(this.plugin, view, () => this.toggle(view));
      this.toolbars.set(view, toolbar);
      if (focus) toolbar.focusForPlayback();
    }
    this.render();
    this.plugin.miniOutline?.schedule();
  }
  render() {
    for (const toolbar of this.toolbars.values()) toolbar.render();
    for (const [view, action] of this.actions) {
      const title = this.plugin.settings.settingsLanguage === 'chinese' ? '朗读工具栏' : 'Reading toolbar';
      action.setAttribute('aria-label', title); action.removeAttribute('title');
      action.setAttribute('aria-pressed', String(this.toolbars.has(view)));
    }
  }
  changed(file) { for (const [view, toolbar] of this.toolbars) if (!file || view.file?.path === file.path) toolbar.refreshOutline(); }
  invalidate(editor) {
    for (const [view, toolbar] of this.toolbars) if (view.editor === editor) {
      toolbar.outlineText = null; toolbar.entries = []; toolbar.heading.value = '';
      toolbar.selection = null; toolbar.render();
    }
  }
  destroy() {
    for (const remove of this.pdfKeys.values()) remove();
    this.pdfKeys.clear();
    for (const toolbar of this.toolbars.values()) toolbar.destroy();
    for (const action of this.actions.values()) action.remove();
    this.toolbars.clear(); this.actions.clear();
  }
}

module.exports = { NativeReaderToolbar, NativeToolbarManager };
