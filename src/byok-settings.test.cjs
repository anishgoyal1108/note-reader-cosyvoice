'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { settingsFixture } = require('./test-helpers/settings-fixture.cjs');
const { createByokProfile, byokConsentFingerprint, hasByokConsent } = require('./byok-tts');

function setup(authorized = false) {
  const profile = createByokProfile(); profile.secretName = 'test-key';
  if (authorized) profile.consent = byokConsentFingerprint(profile);
  const fixture = settingsFixture('english', 'byok-tts', { byokProfiles: [profile], byokActiveProfileId: profile.id });
  fixture.row = name => fixture.rows.findLast(row => row.nameEl.textContent === name && row.settingEl.isConnected);
  fixture.plugin.runUserAction = async (_label, action) => action();
  fixture.plugin.stopReading = async () => { fixture.plugin.stops = (fixture.plugin.stops || 0) + 1; fixture.plugin.activeSession = null; };
  return fixture;
}

test('OpenAI warning updates only for official legacy profiles; Realtime selection requires fresh credentials and consent', async () => {
  const { dom, plugin, row } = setup(true);
  try {
    const notice = row('OpenAI API notice');
    assert.equal(notice.settingEl.hidden, false);
    assert.match(notice.descEl.textContent, /2027-01-06/);
    await row('Speech endpoint').change('https://custom.example.org/v1/audio/speech');
    assert.equal(notice.settingEl.hidden, true);
    await row('API type').change('openai-realtime');
    const p = plugin.settings.byokProfiles[0];
    assert.equal(p.provider, 'openai-realtime');
    assert.equal(p.chunkLimit, 200); assert.equal(p.secretName, ''); assert.equal(p.consent, '');
    assert.equal(row('Model ID').controlEl.querySelector('input').disabled, true);
    assert.equal(row('Voice ID').controlEl.querySelector('select').value, 'coral');
    assert.match(row('Experimental Realtime reading').descEl.textContent, /no microphone/);
    assert.equal(row('OpenAI API notice').settingEl.hidden, true);
    assert.equal(hasByokConsent(p), false);
  } finally { dom.window.close(); }
});

test('BYOK consent is explicit, cancellable and bound to the exact configuration shown in its dialog', async () => {
  const { dom, plugin, row, modals, rows } = setup();
  try {
    const consent = row('Allow this configuration to process text');
    assert.equal(consent.controlEl.querySelector('input').checked, false);
    assert.equal(hasByokConsent(plugin.settings.byokProfiles[0]), false);
    consent.change(true);
    assert.match(modals.at(-1).contentEl.textContent, /api.openai.com\/v1\/audio\/speech/);
    assert.match(modals.at(-1).contentEl.textContent, /NOT verified or enforced/);
    assert.equal(plugin.settings.byokProfiles[0].consent, '');
    modals.at(-1).close(); assert.equal(plugin.settings.byokProfiles[0].consent, '');
    consent.change(true); await rows.at(-1).click();
    assert.ok(hasByokConsent(plugin.settings.byokProfiles[0]));
    assert.equal(hasByokConsent(plugin.settings.byokProfiles[0]), true);
    plugin.activeSession = { speechEngine: 'byok-tts' }; await consent.change(false);
    assert.equal(plugin.stops, 1); assert.equal(plugin.settings.byokProfiles[0].consent, '');
    consent.change(true);
    const stale = modals.at(-1);
    await row('Model ID').change('another-model');
    await assert.rejects(stale.action(), /Configuration changed/);
    assert.equal(plugin.settings.byokProfiles[0].consent, '');
  } finally { dom.window.close(); }
});

test('editing an endpoint immediately clears visible and stored secret references and cancels BYOK work', async () => {
  const { dom, plugin, row } = setup(true);
  try {
    plugin.activeSession = { speechEngine: 'byok-tts' };
    await row('Speech endpoint').change('https://different.example.org/v1/audio/speech');
    assert.equal(plugin.settings.byokProfiles[0].secretName, '');
    assert.equal(row('API secret').controlEl.querySelector('input').value, '');
    assert.equal(plugin.settings.byokProfiles[0].consent, '');
    assert.equal(plugin.stops, 1);
    assert.equal(hasByokConsent(plugin.settings.byokProfiles[0]), false);
    await row('API secret').change('new-test-key');
    assert.equal(plugin.settings.byokProfiles[0].secretName, 'new-test-key');
    assert.equal(hasByokConsent(plugin.settings.byokProfiles[0]), false);
  } finally { dom.window.close(); }
});

test('preview sends a fixed non-vault sentence and profile selection/add/delete do not synthesize', async () => {
  const { dom, doc, plugin, row, modals, rows } = setup(true);
  try {
    const calls = []; plugin.startReading = async (...args) => calls.push(args);
    doc.querySelector('.reader-setup-actions button').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'Hello, this is a short voice test.');
    assert.equal(calls[0][2].skipReadingPosition, true);
    const firstId = plugin.settings.byokActiveProfileId;
    await row('API profile').click();
    assert.equal(plugin.settings.byokProfiles.length, 2);
    assert.equal(hasByokConsent(plugin.settings.byokProfiles[1]), false);
    await row('API profile').change(firstId);
    row('Profile name').click(); modals.at(-1).close();
    assert.equal(plugin.settings.byokProfiles.length, 2);
    row('Profile name').click(); await rows.at(-1).click();
    assert.equal(plugin.settings.byokProfiles.length, 1);
    assert.equal(plugin.settings.byokActiveProfileId, ''); assert.equal(calls.length, 1);
  } finally { dom.window.close(); }
});

test('default profile labels follow provider changes while custom names update immediately and persist', async () => {
  const { dom, plugin, row } = setup();
  const selectedLabel = () => row('API profile').controlEl.querySelector('select').selectedOptions[0].textContent;
  try {
    await row('API type').change('minimax');
    assert.equal(plugin.settings.byokProfiles[0].name, 'MiniMax');
    assert.equal(row('Profile name').controlEl.querySelector('input').value, 'MiniMax');
    assert.equal(selectedLabel(), 'MiniMax');
    await row('Profile name').change('My voice service');
    assert.equal(selectedLabel(), 'My voice service (MiniMax)');
    await row('API type').change('elevenlabs');
    assert.equal(plugin.settings.byokProfiles[0].name, 'My voice service');
    assert.equal(selectedLabel(), 'My voice service (ElevenLabs)');
  } finally { dom.window.close(); }
});

test('consent remains prominent with mode-specific risks, without duplicating the common disclosure', async () => {
  const { dom, plugin, row, doc, modals, rows } = setup();
  try {
    const consent = row('Allow this configuration to process text');
    const host = consent.settingEl.parentElement;
    assert.equal(host.nextElementSibling.className, 'reader-setup-preview');
    assert.equal(host.closest('details'), null);
    assert.match(consent.descEl.textContent, /Not authorized/);
    const details = host.querySelector('details');
    assert.equal(details.open, false);
    assert.match(details.textContent, /BYOK processing and billing risks/);
    assert.match(details.textContent, /NOT verified or enforced by this plugin for BYOK/);
    assert.doesNotMatch(details.textContent, /telemetry|developer-operated|diagnostic logs/);
    assert.match(details.textContent, /cannot recall data already sent/);
    assert.equal(doc.querySelectorAll('.note-reader-byok-consent').length, 1);
    consent.change(true);
    assert.match(modals.at(-1).contentEl.textContent, /Review the destination/);
    assert.doesNotMatch(modals.at(-1).contentEl.textContent, /telemetry|developer-operated/);
    await rows.at(-1).click();
    assert.match(consent.descEl.textContent, /Authorized for this configuration/);
    await row('Voice ID').change('another-voice');
    assert.match(consent.descEl.textContent, /Not authorized/);
    assert.equal(plugin.settings.byokProfiles[0].consent, '');
  } finally { dom.window.close(); }
});

test('BYOK general privacy link switches and focuses the existing tab without changing settings or synthesizing', () => {
  const { dom, doc, plugin, tab } = setup(true);
  try {
    const before = JSON.stringify(plugin.settings), saves = plugin.saves;
    plugin.startReading = () => { throw new Error('Privacy navigation must not synthesize'); };
    const link = doc.querySelector('.note-reader-byok-privacy-link');
    assert.equal(link.textContent, 'View general privacy information');
    link.click();
    const visible = doc.querySelector('[role=tabpanel]:not([hidden])');
    assert.equal(visible.dataset.settingsPage, 'privacy');
    assert.equal(tab.settingsPage, 'privacy');
    assert.equal(doc.activeElement.id, visible.getAttribute('aria-labelledby'));
    assert.equal(visible.firstElementChild.querySelector('.setting-item-name').textContent, 'General privacy (all speech engines)');
    assert.match(visible.textContent, /no built-in usage telemetry/);
    assert.match(visible.textContent, /temporary text and audio/);
    assert.equal(JSON.stringify(plugin.settings), before); assert.equal(plugin.saves, saves);
    tab.display();
    assert.equal(doc.querySelector('[role=tabpanel]:not([hidden])').dataset.settingsPage, 'privacy');
  } finally { dom.window.close(); }
});

test('consent is kept when the toggle reports programmatic changes, as Obsidian\'s toggle does', async () => {
  const fixture = setup();
  const { dom, plugin, tab, modals, rows, Setting } = fixture;
  const addToggle = Setting.prototype.addToggle;
  Setting.prototype.addToggle = function(build) {
    return addToggle.call(this, toggle => {
      const { setValue, onChange } = toggle; let on = false, notify = () => {};
      toggle.setValue = value => { if (on !== value) { on = value; setValue(value); notify(value); } return toggle; };
      toggle.onChange = action => { notify = action; onChange(toggle.setValue); return toggle; };
      build(toggle);
    });
  };
  try {
    tab.display();
    const consent = fixture.row('Allow this configuration to process text'), dialogs = modals.length;
    consent.change(true);
    assert.equal(modals.length, dialogs + 1);
    await rows.at(-1).click();
    assert.ok(hasByokConsent(plugin.settings.byokProfiles[0]));
    assert.equal(modals.length, dialogs + 1);
    assert.equal(consent.controlEl.querySelector('input').checked, true);
    await consent.change(false);
    assert.equal(plugin.settings.byokProfiles[0].consent, '');
  } finally { Setting.prototype.addToggle = addToggle; dom.window.close(); }
});

test('a local server profile says where text goes, needs no key and still requires consent', async () => {
  const { dom, plugin, row, modals, rows } = setup();
  const profile = () => plugin.settings.byokProfiles[0];
  try {
    await row('API type').change('openai-local');
    assert.equal(profile().endpoint, 'http://127.0.0.1:8880/v1/audio/speech');
    assert.equal(profile().secretName, ''); assert.equal(profile().consent, '');
    assert.match(row('Speech server on this computer').descEl.textContent, /nowhere else/);
    assert.equal(row('Speech endpoint').controlEl.querySelector('input').placeholder, 'http://127.0.0.1:8880/v1/audio/speech');
    const consent = row('Allow this configuration to process text');
    const details = consent.settingEl.parentElement.querySelector('details');
    assert.match(consent.descEl.textContent, /Text is sent only to this computer/);
    assert.match(details.textContent, /What a local server receives/);
    assert.doesNotMatch(details.textContent, /billing|may cost money/);
    assert.equal(plugin.getSpeechConfiguration(), null);

    await row('Speech endpoint').change('http://192.168.1.20:8880/v1/audio/speech');
    const dialogs = modals.length;
    consent.change(true);
    assert.equal(modals.length, dialogs); assert.equal(profile().consent, '');

    await row('Speech endpoint').change('http://localhost:8880/v1/audio/speech');
    consent.change(true);
    assert.match(modals.at(-1).contentEl.textContent, /Confirm the local speech server/);
    assert.match(modals.at(-1).contentEl.textContent, /http:\/\/localhost:8880\/v1\/audio\/speech/);
    assert.match(modals.at(-1).contentEl.textContent, /the plugin sends them nowhere else/);
    await rows.at(-1).click();
    assert.ok(hasByokConsent(profile()));
    assert.equal(plugin.getSpeechConfiguration().byokProfile.provider, 'openai-local');

    await row('API type').change('openai-compatible');
    assert.equal(profile().endpoint, 'https://api.openai.com/v1/audio/speech'); assert.equal(profile().consent, '');
    assert.match(row('Allow this configuration to process text').descEl.textContent, /Online processing may incur charges/);
  } finally { dom.window.close(); }
});
