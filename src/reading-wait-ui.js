'use strict';

const {translate} = require('./i18n');

function waitLabel(model, lang) {
  const t = (en,zh) => translate(lang,en,zh);
  const stages = {
    preparing:['Preparing audio','正在准备音频'],response:['Waiting for the speech service','正在等待语音接口返回'],
    receiving:model.hasData === false ? ['Waiting for the first response data','正在等待首批数据'] : ['Receiving response data','正在接收响应数据'],
    finishing:['Processing response','正在处理返回结果'],
    backoff:['Waiting to retry','正在等待自动重试'],limited:['Waiting for the rate limit to clear','正在等待接口解除限流'],
    cancelling:['Cancelling the current request','正在取消当前请求'],
  };
  const [en,zh] = stages[model.stage] || stages.preparing;
  let label = t(en,zh);
  if (model.attempt > 1 && ['response','receiving'].includes(model.stage))
    label += t(' (attempt {n})','（第 {n} 次请求）').replace('{n}',model.attempt);
  return label + t(' · {s}s elapsed',' · 已等 {s} 秒').replace('{s}',model.seconds);
}

const RETRY_HINTS = {
    waiting:['If no more data arrives, retry in {n}s','若无新数据，{n} 秒后可重试'],
    'waiting-long':['Retry available in {n}s even if data keeps arriving','即使仍有数据传入，{n} 秒后也可重试'],
    stalled:['No request progress for {idle}s','已连续 {idle} 秒无新进展'],
    slow:['This request has waited a minute; retrying discards received data','本次请求已等满 60 秒；重试会放弃已收数据'],
    used:['Already retried this part manually','本段已手动重试一次'],
    limited:['Retry is unavailable during a rate limit','限流期间不能重试'],
    backoff:['An automatic retry is pending','即将自动重试'],
    finishing:['Processing the response; retry is unavailable','正在处理响应，暂不能重试'],
    cancelling:['Waiting for the original connection to close','正在等待原连接关闭'],
    preparing:['No active network request to retry yet','暂无可重试的网络请求'],
};

function retryHint(model, lang) {
  const words = RETRY_HINTS[model.retryState] || ['No request can be retried right now','当前没有可重试的请求'];
  return translate(lang,...words).replace('{n}',model.retryIn).replace('{idle}',model.idleSeconds);
}

function renderReadingWait(plugin, parent, root, model, setIcon, compact = false) {
  if (!model || !parent?.ownerDocument) { root?.remove(); return null; }
  if (!root || root.parentNode !== parent) {
    root?.remove();
    const doc = parent.ownerDocument;
    root = doc.createElement('span'); root.className = 'note-reader-long-wait';
    const label = doc.createElement('span'); label.setAttribute('role','timer');
    const button = doc.createElement('button'); button.type = 'button';
    const icon = doc.createElement('span'); icon.setAttribute('aria-hidden','true'); setIcon(icon,'rotate-cw');
    const caption = doc.createElement('span'); button.append(icon,caption);
    const hint = doc.createElement('span'); hint.className = 'note-reader-retry-hint'; hint.hidden = compact;
    if (compact) caption.hidden = true;
    button.addEventListener('click',()=>{ if (!button.disabled) plugin.confirmReadingRetry?.(root.retryTicket); });
    root.append(label,button,hint); parent.append(root);
  }
  const lang = plugin.settings.settingsLanguage, [label,button,hint] = root.children;
  const name = translate(lang,'Retry current part','重试当前段');
  const text = waitLabel(model,lang);
  if (label.textContent !== text) label.textContent = text;
  root.retryTicket = model.ticket;
  button.disabled = !model.ticket;
  if (button.lastElementChild.textContent !== name) button.lastElementChild.textContent = name;
  const detail = retryHint(model,lang);
  if (hint.textContent !== detail) hint.textContent = detail;
  button.setAttribute('aria-label',name); button.setAttribute('aria-description',detail);
  if (compact) label.title = detail;
  return root;
}
module.exports = { renderReadingWait, waitLabel };
