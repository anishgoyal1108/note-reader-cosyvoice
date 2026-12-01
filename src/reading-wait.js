'use strict';

const SHOW_MS = 8000, RETRY_MS = 15000, LONG_REQUEST_MS = 60000;
const MANUAL_RETRY = Symbol('retry-current-audio-part');
const supportedEngine = engine => ['mimo-tts','openrouter-tts','azure-speech'].includes(engine);

// Per-session state. A prefetch can become foreground without starting another request.
class ReadingWait {
  constructor(plugin, session, timings, clock = {}) {
    this.plugin = plugin; this.session = session; this.timings = timings;
    this.now = () => timings.now();
    this.schedule = clock.schedule || ((fn, delay) => setTimeout(fn,delay));
    this.cancel = clock.cancel || (id => clearTimeout(id));
    this.requests = new Map();
    this.gates = new Set();
  }
  currentKey(key) {
    return !!this.target && this.target.key === key && this.plugin.isActive(this.session)
      && !Number.isInteger(this.session.requestedChunkIndex) && !this.session.seekTarget;
  }
  stage() {
    const rec = this.requests.get(this.target?.key);
    if ((!rec || rec.stage === 'backoff') && this.session.preparationPool?.cooldownUntil > this.now()) return 'limited';
    return rec?.stage || 'preparing';
  }
  account() {
    const t = this.target;
    if (!t) return;
    const now = this.now(), delta = Math.max(0, now - t.last);
    if (!t.paused) { t.ms += delta; t.times[this.stage()] += delta; }
    t.last = now;
  }
  begin(key) {
    this.end(this.target, false);
    this.target = { key, last:this.now(), ms:0, paused:!!this.plugin.pauseRequested,
      times:{preparing:0,response:0,receiving:0,finishing:0,backoff:0,limited:0,cancelling:0},
      attempts:this.requests.get(key)?.attempt || 0, attemptStartMs:0, manual:0 };
    this.arm();
    return this.target;
  }
  arm() {
    this.cancel(this.timer); this.timer = null;
    if (!this.target || this.target.paused) return;
    const target = this.target;
    this.timer = this.schedule(() => {
      if (this.target !== target) return;
      this.account();
      if (this.currentKey(target.key)) this.plugin.refreshWaitControls?.();
      this.arm();
    }, this.target.ms < SHOW_MS ? Math.max(1, SHOW_MS - this.target.ms) : 1000);
    this.timer?.unref?.();
  }
  pause(paused) {
    this.wake();
    if (!this.target || this.target.paused === paused) return;
    this.account(); this.target.paused = paused;
    this.arm(); this.plugin.refreshWaitControls?.();
  }
  end(target, completed) {
    if (!target || target !== this.target) return;
    this.account(); this.cancel(this.timer); this.timer = null; this.target = null;
    this.wake();
    if (target.ms >= SHOW_MS) {
      const d = target.times;
      const rec = this.requests.get(target.key);
      this.timings.recordLongWait?.({ms:Math.round(target.ms),responseMs:Math.round(d.response),
        receiveMs:Math.round(d.receiving),retryWaitMs:Math.round(d.backoff+d.limited),
        otherMs:Math.round(d.preparing+d.cancelling+d.finishing),attempts:target.attempts,
        manualRetries:target.manual,completed:completed ? 1 : 0,
        transfer: rec ? this.transferSummary(rec) : target.transfer,
        engine:this.session.speechEngine, mode:this.session.bufferMode});
      this.plugin.refreshWaitControls?.();
    }
  }
  attempt(key, attempt, manualUsed) {
    if (typeof key !== 'string' || !this.plugin.isActive(this.session)) return null;
    this.account();
    const now = this.now();
    const rec = {key,attempt,manualUsed,stage:'response',activity:now,hasData:false,cancel:null,
      startedAt:now,firstDataMs:null,receivedBytes:0,previousDataAt:null,maxBetweenDataMs:null};
    this.requests.set(key,rec);
    if (this.target?.key === key) {
      this.target.attempts = attempt;
      // Foreground wait for this attempt excludes prefetch, prior attempts and pauses.
      this.target.attemptStartMs = this.target.ms;
      this.target.ticket = null;
    }
    return rec;
  }
  mark(rec, stage) {
    if (!rec || this.requests.get(rec.key) !== rec) return;
    this.account(); rec.stage = stage; rec.activity = this.now();
    if (stage !== 'response' && stage !== 'receiving') rec.cancel = null;
  }
  noteData(rec, bytes) {
    if (!rec || this.requests.get(rec.key) !== rec || !Number.isSafeInteger(bytes) || bytes <= 0) return;
    const now = this.now();
    if (rec.previousDataAt === null) rec.firstDataMs = Math.max(0, now - rec.startedAt);
    else rec.maxBetweenDataMs = Math.max(rec.maxBetweenDataMs ?? 0, now - rec.previousDataAt);
    rec.previousDataAt = rec.activity = now;
    rec.receivedBytes += bytes;
    rec.hasData = true;
  }
  transferSummary(rec) {
    const {attempt, firstDataMs, receivedBytes, maxBetweenDataMs} = rec;
    return {attempt, firstDataMs, receivedBytes, maxBetweenDataMs};
  }
  forget(rec) {
    if (!rec || this.requests.get(rec.key) !== rec) return;
    this.account();
    if (this.target?.key === rec.key) this.target.transfer = this.transferSummary(rec);
    this.requests.delete(rec.key); rec.cancel = null;
  }
  view() {
    const t = this.target;
    if (!t || t.paused || this.plugin.pauseRequested || !this.currentKey(t.key)) return null;
    this.account();
    if (t.ms < SHOW_MS) return null;
    const rec = this.requests.get(t.key), stage = this.stage(), now = this.now();
    const idleMs = rec ? Math.max(0, now - rec.activity) : 0;
    const idleRemaining = Math.max(0, RETRY_MS - t.ms, RETRY_MS - idleMs);
    const longRemaining = Math.max(0, LONG_REQUEST_MS - (t.ms - t.attemptStartMs));
    let retryState = stage;
    if (stage === 'limited' || this.session.preparationPool?.cooldownUntil > now) retryState = 'limited';
    else if (stage !== 'cancelling' && rec?.manualUsed) retryState = 'used';
    else if (stage === 'response' || stage === 'receiving') {
      if (typeof rec?.cancel !== 'function') retryState = 'unavailable';
      else if (!idleRemaining) retryState = 'stalled';
      else if (!longRemaining) retryState = 'slow';
      else retryState = longRemaining <= idleRemaining ? 'waiting-long' : 'waiting';
    }
    if (retryState !== 'stalled' && retryState !== 'slow') t.ticket = null;
    else if (t.ticket?.request !== rec || (longRemaining > 0 && t.ticket.activity !== rec.activity)) {
      t.ticket = {request:rec,activity:rec.activity};
    }
    return {stage,seconds:Math.floor(t.ms/1000),attempt:rec?.attempt || 0,hasData:!!rec?.hasData,
      idleSeconds:Math.floor(idleMs/1000),retryState,retryIn:Math.ceil(Math.min(idleRemaining,longRemaining)/1000),
      ticket:t.ticket || null};
  }
  retry(ticket) {
    if (!ticket || this.view()?.ticket !== ticket) return false;
    const target = this.target, rec = ticket.request, cancel = rec.cancel;
    if (!cancel()) return false;
    target.manual++; rec.manualTarget = target;
    rec.manualUsed = true; this.mark(rec,'cancelling');
    this.plugin.refreshWaitControls?.();
    return true;
  }
  wake() { for (const done of [...this.gates]) done(); }
  waitForChange(delay) {
    return new Promise(resolve => {
      let timer;
      const done = () => { this.cancel(timer); this.gates.delete(done); resolve(); };
      this.gates.add(done);
      if (delay > 0) { timer = this.schedule(done,Math.min(delay,60000)); timer?.unref?.(); }
    });
  }
  dispose() {
    this.end(this.target,false);
    this.wake();
    for (const rec of this.requests.values()) rec.cancel = null;
    this.requests.clear();
  }
}

module.exports = { ReadingWait, MANUAL_RETRY, supportedEngine, SHOW_MS, RETRY_MS };
