import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerCardView, defaultDeviceDictate } from '../apps/admin/public/admin-customer-card.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';
import { enforceAdminWriteGate } from './helpers/admin-strict-client.js';

/**
 * Voce 5036bc435465 (telefonate: nota vocale dopo la chiamata): «Detta
 * nota vocale» nella scheda cliente.
 *
 * What it must prove: the scheda offers «Detta nota vocale» beside the
 * note form; where the browser cannot dictate the Detta button stays
 * disabled and the field is typed; with a dictate seam the said words land
 * in the transcript; «Ordina con l'AI» fills the three editable fields
 * (riassunto, decisioni, prossimi passi) from POST
 * /api/call-intelligence/voice-note; «Salva in cronologia» writes the
 * composed note through the existing subject-note write, signed like every
 * note; with the AI off the option says why and the dictated text still
 * saves as-is; an empty dictation sends nothing.
 */

const CARD = {
  customerCardContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  name: 'Guido Presti',
  company: { id: 'co1', name: 'Palestra Esempio' },
  phone: { available: true, value: '+393331234567', system: 'phone', reason: null },
  email: 'guido@palestra-esempio.it',
  socials: [],
  status: { value: 'contatto' },
};

const timeline = (items = []) => ({
  customerTimelineContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  conversations: { available: true, count: 0, truncated: false, items: [] },
  entries: { available: true, count: items.length, truncated: false, items },
  appointments: { available: true, count: 0, truncated: false, items: [] },
});

const PROFILE = {
  customerProfileContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  canonicalIdentity: { linked: false, members: [] },
  identity: {
    company: { id: 'co1', name: 'Palestra Esempio' },
    contact: { id: 'c1', firstName: 'Guido', lastName: 'Presti', email: 'guido@palestra-esempio.it', companyId: 'co1' },
  },
  externalIdentities: [],
  opportunities: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
  quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
};

const ROSTER = { items: [{ subject: 'google|118', displayName: 'Elena Rinaldi', email: 'elena@studio.it' }] };

const DRAFT = {
  riassunto: 'Chiamata andata bene: vuole provare prima di Natale.',
  decisioni: 'Prova gratuita di una settimana.',
  prossimiPassi: 'Elena richiama lunedì.',
};

function fakeClient({ voiceDraft = DRAFT, voiceRefusal = null } = {}) {
  const writes = [];
  return {
    writes,
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      const method = String(options.method ?? 'GET').toUpperCase();
      if (method !== 'GET') {
        const body = options.body ? JSON.parse(String(options.body)) : null;
        writes.push({ path, method, body });
        if (path === '/api/call-intelligence/voice-note') {
          const refusal = typeof voiceRefusal === 'function' ? voiceRefusal({ path, method, body }) : voiceRefusal;
          if (refusal !== null && refusal !== undefined) throw refusal;
          return { ...voiceDraft };
        }
        if (path === '/api/customer-hub/notes') {
          return { id: `n${writes.length}`, body: body.body, actorId: 'google|118', occurredAt: '2026-11-15T09:00:00.000Z' };
        }
        return { ok: true };
      }
      if (path.startsWith('/api/customer-hub/card/')) return CARD;
      if (path.startsWith('/api/customer-hub/timeline/')) return timeline();
      if (path.startsWith('/api/customer-data/profile/')) return PROFILE;
      if (path === '/api/spine/memberships') return ROSTER;
      if (path.startsWith('/api/audit')) return { items: [] };
      if (path === '/api/schema') return { pipelines: [] };
      throw Object.assign(new Error('Not Found'), { status: 404 });
    },
  };
}

// The dictate seam: probe answers availability, start records its hooks so
// the test speaks without a microphone.
const stubDictate = (hooksLog) => (doc, hooks = {}) => {
  if (hooks.probe === true) return { stop() {} };
  hooksLog.push(hooks);
  return { stop() { hooksLog.push({ stopped: true }); } };
};

const flush = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function open(options = {}) {
  const { dictate, recognition, ...clientOptions } = options;
  const client = fakeClient(clientOptions);
  const doc = createFakeDocument();
  if (recognition) doc.defaultView = { SpeechRecognition: recognition };
  const mount = createMount();
  const toasts = [];
  const view = createCustomerCardView({
    doc, mount, client, spaceId: 'presti',
    toast: (text) => toasts.push(text),
    ...(dictate === undefined ? {} : { dictate }),
  });
  await view.renderCard('contact', 'c1');
  await flush();
  return { mount, client, toasts, view };
}

const byAction = (mount, action) => mount.findAll('button')
  .find((node) => node.getAttribute('data-action') === action) ?? null;
const field = (mount, name) => mount.findAll('textarea')
  .find((node) => node.getAttribute('name') === name) ?? null;

const openPanel = async (mount) => {
  byAction(mount, 'dictate-note').listeners.click[0]();
  await flush();
};

test('5036bc435465: the scheda offers Detta nota vocale beside the note form', async () => {
  const { mount } = await open();
  assert.ok(byAction(mount, 'dictate-note'), 'the voice toggle is beside Aggiungi nota');
  assert.equal(byAction(mount, 'dictate-start'), null, 'the dictation panel stays closed until asked');
  await openPanel(mount);
  assert.ok(byAction(mount, 'dictate-start'), 'opening shows the dictation panel');
  assert.ok(field(mount, 'voiceNoteText'), 'the dictated text has its own field');
  assert.ok(field(mount, 'voiceRiassunto'), 'riassunto stays editable before saving');
  assert.ok(field(mount, 'voiceDecisioni'), 'decisioni stays editable before saving');
  assert.ok(field(mount, 'voiceProssimiPassi'), 'prossimi passi stays editable before saving');
});

test('5036bc435465: without device dictation the Detta button stays disabled and the field is typed', async () => {
  const { mount } = await open();
  await openPanel(mount);
  const detta = byAction(mount, 'dictate-start');
  assert.equal(detta.getAttribute('disabled'), '', 'no microphone promise where the browser cannot dictate');
  assert.ok(mount.textContent.includes('Questo browser non detta: scrivi qui sotto.'));
});

test('5036bc435465: said words land in the transcript, then the AI orders them and the note saves signed', async () => {
  const hooksLog = [];
  const { mount, client, toasts } = await open({ dictate: stubDictate(hooksLog) });
  await openPanel(mount);
  byAction(mount, 'dictate-start').listeners.click[0]();
  await flush();
  const hooks = hooksLog.find((entry) => typeof entry.onText === 'function');
  assert.ok(hooks, 'dictation starts with text and end hooks');
  hooks.onText('il cliente vuole provare prima di Natale');
  hooks.onText('richiamare lunedì');
  hooks.onEnd();
  await flush();
  assert.ok(
    field(mount, 'voiceNoteText').value.includes('il cliente vuole provare prima di Natale'),
    'the said words stay in the editable transcript',
  );

  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.equal(field(mount, 'voiceRiassunto').value, DRAFT.riassunto, 'the AI draft fills riassunto');
  assert.equal(field(mount, 'voiceDecisioni').value, DRAFT.decisioni);
  assert.equal(field(mount, 'voiceProssimiPassi').value, DRAFT.prossimiPassi);
  const voiceCall = client.writes.find((write) => write.path === '/api/call-intelligence/voice-note');
  assert.ok(voiceCall, 'the draft comes from the voice-note endpoint');
  assert.equal(voiceCall.body.spaceId, 'presti', 'the space stays explicit, never inferred');

  field(mount, 'voiceProssimiPassi').value = 'Elena richiama martedì.';
  byAction(mount, 'save-voice-note').listeners.click[0]();
  await flush();
  const saved = client.writes.find((write) => write.path === '/api/customer-hub/notes');
  assert.ok(saved, 'the note saves through the existing subject-note write');
  assert.equal(
    saved.body.body,
    `Riassunto: ${DRAFT.riassunto}\nDecisioni: ${DRAFT.decisioni}\nProssimi passi: Elena richiama martedì.`,
    'the edited draft is what lands in the cronologia',
  );
  assert.deepEqual(toasts, ['Nota aggiunta in cima alla cronologia'], 'the saved note reads back signed');
});

test('5036bc435465: with the AI off the option says why and the dictated text still saves as-is', async () => {
  const hooksLog = [];
  const { mount, client } = await open({
    dictate: stubDictate(hooksLog),
    voiceRefusal: Object.assign(new Error('no model'), { status: 409, code: 'VOICE_NOTE_UNAVAILABLE' }),
  });
  await openPanel(mount);
  field(mount, 'voiceNoteText').value = 'chiamata breve, tutto ok';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.ok(
    mount.textContent.includes('L’AI non è attiva in questo spazio'),
    'the option names the switched-off AI, never a fake draft',
  );
  byAction(mount, 'save-voice-note').listeners.click[0]();
  await flush();
  const saved = client.writes.find((write) => write.path === '/api/customer-hub/notes');
  assert.equal(saved.body.body, 'chiamata breve, tutto ok', 'the AI-off path still saves the dictated text');
});

test('5036bc435465: an empty dictation orders and saves nothing', async () => {
  const { mount, client } = await open({ dictate: stubDictate([]) });
  await openPanel(mount);
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  byAction(mount, 'save-voice-note').listeners.click[0]();
  await flush();
  assert.equal(client.writes.length, 0, 'nothing leaves the phone without said words');
  assert.ok(mount.textContent.includes('Detta o scrivi prima com’è andata la chiamata.'));
});

test('5036bc435465: a draft structured from older words never saves as the new dictation', async () => {
  let voiceCalls = 0;
  const { mount, client } = await open({
    dictate: stubDictate([]),
    voiceRefusal: () => {
      voiceCalls += 1;
      return voiceCalls > 1 ? Object.assign(new Error('ai down'), { status: 502 }) : null;
    },
  });
  await openPanel(mount);
  field(mount, 'voiceNoteText').value = 'il cliente vuole provare prima di Natale';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.equal(field(mount, 'voiceRiassunto').value, DRAFT.riassunto, 'the first reorder fills the draft');
  field(mount, 'voiceNoteText').value = 'il cliente vuole provare prima di Natale e chiede lo sconto';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.ok(
    mount.textContent.includes('L’AI non ha risposto'),
    'the failed reorder says the AI did not answer, keeping the old draft on screen',
  );
  byAction(mount, 'save-voice-note').listeners.click[0]();
  await flush();
  assert.equal(
    client.writes.filter((write) => write.path === '/api/customer-hub/notes').length,
    0,
    'no stale draft lands in the cronologia as the new dictation',
  );
  assert.ok(
    mount.textContent.includes('La bozza è di un dettato diverso'),
    'the refused save names the stale draft and the reorder that fixes it',
  );
});

test('5036bc435465: an open dictation panel survives a repaint with the same words', async () => {
  const { mount, view } = await open({ dictate: stubDictate([]) });
  await openPanel(mount);
  field(mount, 'voiceNoteText').value = 'il cliente vuole provare prima di Natale';
  field(mount, 'voiceRiassunto').value = 'bozza di riassunto';
  field(mount, 'voiceDecisioni').value = 'bozza di decisioni';
  // A section landing while the panel is open repaints the whole scheda.
  await view.renderCard('contact', 'c1');
  await flush();
  assert.ok(field(mount, 'voiceNoteText'), 'the panel stays open through a repaint');
  assert.equal(
    field(mount, 'voiceNoteText').value,
    'il cliente vuole provare prima di Natale',
    'the dictated text survives the repaint',
  );
  assert.equal(field(mount, 'voiceRiassunto').value, 'bozza di riassunto', 'the draft survives the repaint');
  assert.equal(field(mount, 'voiceDecisioni').value, 'bozza di decisioni');
  assert.equal(
    byAction(mount, 'dictate-note').textContent,
    'Chiudi dettato',
    'the toggle still reads as open after the repaint',
  );
});

test('5036bc435465: a structured draft still refuses a changed dictation after a repaint', async () => {
  const { mount, client, view } = await open({ dictate: stubDictate([]) });
  await openPanel(mount);
  field(mount, 'voiceNoteText').value = 'il cliente vuole provare prima di Natale';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.equal(field(mount, 'voiceRiassunto').value, DRAFT.riassunto, 'the reorder fills the draft');
  await view.renderCard('contact', 'c1');
  await flush();
  field(mount, 'voiceNoteText').value = 'il cliente vuole provare prima di Natale e chiede lo sconto';
  byAction(mount, 'save-voice-note').listeners.click[0]();
  await flush();
  assert.equal(
    client.writes.filter((write) => write.path === '/api/customer-hub/notes').length,
    0,
    'no stale draft lands in the cronologia after a repaint',
  );
  assert.ok(mount.textContent.includes('La bozza è di un dettato diverso'));
});

test('5036bc435465: device dictation reads array-like results without Symbol.iterator', () => {
  const said = [];
  const ended = [];
  let captured = null;
  class FakeRecognition {
    constructor() { captured = this; }
    start() {}
    stop() {}
  }
  const docNode = { defaultView: { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: null } };
  const handle = defaultDeviceDictate(docNode, {
    onText: (text) => said.push(text),
    onEnd: () => ended.push(true),
  });
  assert.ok(handle && typeof handle.stop === 'function', 'recognition starts where the browser offers it');
  const interim = { isFinal: false, 0: { transcript: 'parziale' }, length: 1 };
  const fin = { isFinal: true, 0: { transcript: 'il cliente richiama lunedì' }, length: 1 };
  // Array-like on purpose: indexed with length, no Symbol.iterator — the
  // shape for...of cannot walk on some implementations (webkit).
  const results = { 0: interim, 1: fin, length: 2 };
  assert.equal(typeof results[Symbol.iterator], 'undefined', 'the fixture really is not iterable');
  captured.onresult({ results });
  assert.deepEqual(said, ['il cliente richiama lunedì'], 'only the final transcript reaches the field');
  captured.onend();
  handle.stop();
  assert.deepEqual(ended, [true], 'the end still closes the dictation');
});

// Restyle 19/11 (Dan, foto Presti): the three draft fields stay in the DOM
// but out of sight until there is a draft, the AI is off, or the operator
// asks to write them; the toggle says whether the panel is open.
const draftWrapOf = (mount) => mount.findAll('div')
  .find((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-voice-draft')) ?? null;

test('restyle 19/11: the draft is hidden until «Ordina con l’AI» fills it', async () => {
  const hooksLog = [];
  const { mount } = await open({ dictate: stubDictate(hooksLog) });
  assert.equal(byAction(mount, 'dictate-note').getAttribute('aria-expanded'), 'false');
  await openPanel(mount);
  assert.equal(byAction(mount, 'dictate-note').getAttribute('aria-expanded'), 'true', 'the toggle says the panel is open');
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), '', 'no empty draft fields before a draft exists');
  field(mount, 'voiceNoteText').value = 'il cliente richiama lunedì';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), null, 'the ordered draft is shown');
  assert.equal(byAction(mount, 'voice-draft-manual').getAttribute('hidden'), '', 'the hand-writing offer steps aside');
});

test('restyle 19/11: «Scrivi tu» shows the draft fields without the AI', async () => {
  const { mount } = await open();
  await openPanel(mount);
  byAction(mount, 'voice-draft-manual').listeners.click[0]();
  await flush();
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), null);
});

test('restyle 19/11: with the AI off the draft opens for hand editing', async () => {
  const { mount } = await open({
    voiceRefusal: Object.assign(new Error('no model'), { status: 409, code: 'VOICE_NOTE_UNAVAILABLE' }),
  });
  await openPanel(mount);
  field(mount, 'voiceNoteText').value = 'appunti della chiamata';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.ok(mount.textContent.includes('L’AI non è attiva in questo spazio'));
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), null, 'the sentence says the draft is below: it is');
});

test('review #1065 P2: the draft opened by «Scrivi tu» stays open through a repaint, empty fields included', async () => {
  const { mount, view } = await open();
  await openPanel(mount);
  byAction(mount, 'voice-draft-manual').listeners.click[0]();
  await flush();
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), null);
  // A section landing repaints the scheda while the fields are still empty.
  await view.renderCard('contact', 'c1');
  await flush();
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), null, 'the open draft does not vanish');
  assert.equal(byAction(mount, 'voice-draft-manual').getAttribute('hidden'), '', '«Scrivi tu» stays aside');
});

test('review #1065 P2: with the AI off the opened draft stays open through a repaint', async () => {
  const { mount, view } = await open({
    voiceRefusal: Object.assign(new Error('no model'), { status: 409, code: 'VOICE_NOTE_UNAVAILABLE' }),
  });
  await openPanel(mount);
  field(mount, 'voiceNoteText').value = 'appunti della chiamata';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  await view.renderCard('contact', 'c1');
  await flush();
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), null);
});

test('verifica Mac 19/11: a refused dictation (400) says what to do and opens the draft, never «L’AI non ha risposto»', async () => {
  const { mount } = await open({
    voiceRefusal: Object.assign(new Error('il dettato non è valido'), { status: 400, code: 'VALIDATION_ERROR' }),
  });
  await openPanel(mount);
  field(mount, 'voiceNoteText').value = 'Prova Accordo: il cliente richiama lunedì';
  byAction(mount, 'structure-voice-note').listeners.click[0]();
  await flush();
  assert.ok(mount.textContent.includes('L’AI non è riuscita a ordinare questo testo'));
  assert.ok(!mount.textContent.includes('L’AI non ha risposto'));
  assert.equal(draftWrapOf(mount).getAttribute('hidden'), null, 'the draft opens to split it by hand');
});

test('verifica Mac 19/11: only the written parts of the draft land in the note', async () => {
  const { mount, client } = await open();
  await openPanel(mount);
  byAction(mount, 'voice-draft-manual').listeners.click[0]();
  await flush();
  field(mount, 'voiceRiassunto').value = 'Vuole provare prima di Natale.';
  byAction(mount, 'save-voice-note').listeners.click[0]();
  await flush();
  const saved = client.writes.find((write) => write.path === '/api/customer-hub/notes');
  assert.ok(saved, 'the note is written');
  assert.equal(saved.body.body, 'Riassunto: Vuole provare prima di Natale.', 'no empty «Decisioni:» or «Prossimi passi:»');
});

// Voce 8f1dbd7a3c5e (pannello «Detta nota vocale»): con il permesso del
// microfono non concesso il pannello non dice solo «Dettato fermo» — dice
// che il microfono è bloccato e come andare avanti (abilitarlo o scrivere
// il testo). Il testo sulla privacy dell'audio è vero per il motore usato
// (Web Speech API: il browser sceglie dove elaborare l'audio).
test('8f1dbd7a3c5e: a denied microphone says it is blocked and how to go on, never just «Dettato fermo»', async () => {
  const hooksLog = [];
  const { mount } = await open({ dictate: stubDictate(hooksLog) });
  await openPanel(mount);
  byAction(mount, 'dictate-start').listeners.click[0]();
  await flush();
  const hooks = hooksLog.find((entry) => typeof entry.onText === 'function');
  assert.ok(hooks, 'dictation starts with text and end hooks');
  hooks.onError('denied');
  hooks.onEnd();
  await flush();
  assert.ok(mount.textContent.includes('Il microfono è bloccato'), 'the panel names the blocked microphone');
  assert.ok(
    mount.textContent.includes('oppure scrivi qui sotto'),
    'the panel says how to go on: enable it or type',
  );
  assert.ok(!mount.textContent.includes('Dettato fermo'), 'no bare stopped message on a denied microphone');
});

test('8f1dbd7a3c5e: no microphone hardware says to type instead', async () => {
  const hooksLog = [];
  const { mount } = await open({ dictate: stubDictate(hooksLog) });
  await openPanel(mount);
  byAction(mount, 'dictate-start').listeners.click[0]();
  await flush();
  const hooks = hooksLog.find((entry) => typeof entry.onText === 'function');
  assert.ok(hooks, 'dictation starts with text and end hooks');
  hooks.onError('unavailable');
  hooks.onEnd();
  await flush();
  assert.ok(
    mount.textContent.includes('Nessun microfono disponibile: scrivi qui sotto.'),
    'the panel names the missing microphone and the typed fallback',
  );
});

test('8f1dbd7a3c5e: the privacy notice explains local and remote browser transcription', async () => {
  const { mount } = await open({ dictate: stubDictate([]) });
  await openPanel(mount);
  assert.equal(
    mount.querySelector('.bo-voice-privacy')?.textContent,
    'Il browser trascrive l’audio sul dispositivo oppure può inviarlo a un servizio di trascrizione online.',
  );
});

test('8f1dbd7a3c5e: a blocked recognition service offers typing without blaming the microphone', async () => {
  let captured;
  class FakeRecognition {
    constructor() { captured = this; }
    start() {}
  }
  const { mount } = await open({ recognition: FakeRecognition });
  await openPanel(mount);
  byAction(mount, 'dictate-start').listeners.click[0]();
  captured.onerror({ error: 'service-not-allowed' });
  captured.onend();
  assert.equal(
    mount.querySelector('.bo-voice-state')?.textContent,
    'Il browser ha bloccato il servizio di dettatura: scrivi qui sotto.',
  );
  assert.equal(byAction(mount, 'dictate-start').textContent, 'Detta');
});

test('8f1dbd7a3c5e: device dictation maps recognition errors to denied and unavailable', () => {
  const errors = [];
  const ended = [];
  let captured = null;
  class FakeRecognition {
    constructor() { captured = this; }
    start() {}
    stop() {}
  }
  const docNode = { defaultView: { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: null } };
  const handle = defaultDeviceDictate(docNode, {
    onError: (kind) => errors.push(kind),
    onEnd: () => ended.push(true),
  });
  assert.ok(handle && typeof handle.stop === 'function', 'recognition starts where the browser offers it');
  captured.onerror({ error: 'not-allowed' });
  captured.onerror({ error: 'audio-capture' });
  captured.onerror({ error: 'no-speech' });
  assert.deepEqual(errors, ['denied', 'unavailable'], 'only a refused or missing microphone reports a kind');
  assert.deepEqual(ended, [true, true, true], 'every recognition error still ends the dictation');
  handle.stop();
});
