import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apiFailure } from '../apps/admin/public/admin-core.js';
import { NotFoundError } from '../packages/core/index.js';
import { createCustomerCardView } from '../apps/admin/public/admin-customer-card.js';
import { runChromium, runnableChromium } from '../scripts/bo-shots.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';
import { enforceAdminWriteGate } from './helpers/admin-strict-client.js';

/**
 * backlog:06457e5c9717 — scheda cliente: rifinitura stato vuoto, errori,
 * focus, card e campi vuoti. Verifica Mac 13/11, verifier back 17/11
 * (returns: 1): lo stato vuoto cita «qui sotto», l'id inesistente non legge
 * mai «cliente non trovato».
 */

const CARD = {
  customerCardContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  name: 'Guido Presti',
  company: { id: 'co1', name: 'Palestra Esempio' },
  phone: { available: false, value: null },
  email: 'guido@palestra-esempio.it',
  socials: [],
  status: { value: 'contatto' },
};

const emptyTimeline = () => ({
  customerTimelineContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  conversations: { available: true, count: 0, truncated: false, items: [] },
  entries: { available: true, count: 0, truncated: false, items: [] },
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

function fakeClient({ card = CARD, cardError = null, timeline = emptyTimeline(), profile = PROFILE } = {}) {
  const writes = [];
  return {
    writes,
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if ((options?.method ?? 'GET') !== 'GET') {
        writes.push({ path });
        return { id: 'n1', body: 'x', actorId: 'google|118', occurredAt: '2026-11-11T10:00:00.000Z' };
      }
      if (path.startsWith('/api/customer-hub/card/')) {
        if (cardError) throw cardError;
        return card;
      }
      if (path.startsWith('/api/customer-hub/timeline/')) return timeline;
      if (path.startsWith('/api/customer-data/profile/')) return profile;
      if (path === '/api/spine/memberships') return { items: [] };
      if (path.startsWith('/api/audit')) return { items: [] };
      if (path === '/api/schema') return { pipelines: [] };
      throw Object.assign(new Error('Not Found'), { status: 404 });
    },
  };
}

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function open(client, { id = CARD.subject.id, ...extra } = {}) {
  const doc = createFakeDocument();
  const mount = createMount();
  const navigated = [];
  const view = createCustomerCardView({
    doc, mount, client, spaceId: 'presti', toast: () => {},
    navigate: (hash) => { navigated.push(hash); }, ...extra,
  });
  await view.renderCard('contact', id);
  await flush();
  return { mount, view, navigated };
}

const noteField = (mount) => mount.findAll('textarea').find((node) => node.getAttribute('name') === 'noteBody');
const byAction = (mount, action) => mount.findAll('button').find((node) => node.getAttribute('data-action') === action);
const key = (name, extra = {}) => ({ key: name, preventDefault() { this.prevented = true; }, ...extra });

const missingId = '00000000-0000-4000-8000-000000000000';
const notFoundResponse = (entity, id) => {
  const { status, code, message, details } = new NotFoundError(entity, id);
  return apiFailure(status, { error: { code, message, details } });
};

test('06457e5c9717: id inesistente legge «Cliente non trovato» con ritorno a Clienti', async () => {
  const gone = notFoundResponse('contact', missingId);
  const profile = { ...PROFILE, subject: { resource: 'contact', id: missingId }, identity: {} };
  const { mount, navigated } = await open(fakeClient({ cardError: gone, profile }), { id: missingId });
  const text = mount.textContent;
  assert.ok(text.includes('Cliente non trovato'), 'the record 404 names the missing customer');
  assert.ok(text.includes('Questo cliente non esiste più'), 'the missing record is explained');
  assert.ok(!text.includes('Riprova'), 'the record 404 does not invite a retry');
  assert.equal(byAction(mount, 'scheda-retry'), undefined);
  const back = byAction(mount, 'back-to-clienti');
  assert.ok(back, 'the panel offers the way back to Clienti');
  back.dispatch('click');
  assert.deepEqual(navigated, ['#/customer-data']);
});

test('06457e5c9717: hub non composto o 404 generico offre Riprova', async () => {
  const errors = [
    notFoundResponse('Operation', 'customer card'),
    apiFailure(404, { error: { code: 'NOT_FOUND', message: 'Route not found' } }),
    notFoundResponse('contact', missingId),
  ];
  for (const cardError of errors) {
    const { mount } = await open(fakeClient({ cardError }));
    assert.ok(mount.textContent.includes('Scheda non disponibile'), cardError.message);
    assert.ok(!mount.textContent.includes('Cliente non trovato'), cardError.message);
    assert.ok(byAction(mount, 'scheda-retry'), cardError.message);
  }
});

test('06457e5c9717: cliente già cancellato mostra il ritorno a Clienti', async () => {
  const erased = apiFailure(404, { error: { code: 'CUSTOMER_ERASED', message: 'cliente non trovato' } });
  const { mount } = await open(fakeClient({ cardError: erased }), { id: missingId });
  assert.ok(mount.textContent.includes('Cliente non trovato'));
  assert.ok(byAction(mount, 'back-to-clienti'));
  assert.equal(byAction(mount, 'scheda-retry'), undefined);
});

test('06457e5c9717: errore vero resta «Scheda non disponibile» con Riprova', async () => {
  const down = Object.assign(new Error('boom'), { status: 503 });
  const { mount } = await open(fakeClient({ cardError: down }));
  assert.ok(mount.textContent.includes('Scheda non disponibile'), 'a transient failure keeps the retry panel');
  assert.ok(byAction(mount, 'scheda-retry'), 'the retry button stays for a transient failure');
});

test('06457e5c9717: stato vuoto senza «qui sotto» né bottoni fantasma', async () => {
  const { mount } = await open(fakeClient());
  const text = mount.textContent;
  assert.ok(!text.includes('qui sotto'), 'the empty state never says «qui sotto»');
  assert.ok(!text.includes('«Scrivi»'), 'no phantom «Scrivi» button is named');
  assert.ok(!text.includes('«WhatsApp»'), 'no channel button is named when it may not exist');
  assert.ok(text.includes('Ancora nessun contatto'), 'the empty title stays');
});

test('06457e5c9717: vista note senza «qui sotto»', async () => {
  const note = {
    entry: 'note', id: 'n0', body: 'Richiamare lunedì', teamAuthorId: null,
    occurredAt: '2026-11-10T10:00:00.000Z',
  };
  const timeline = {
    ...emptyTimeline(),
    entries: { available: true, count: 1, truncated: false, items: [note] },
  };
  const { mount } = await open(fakeClient({ timeline }));
  const chip = mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'note');
  assert.ok(chip, 'the note filter chip exists');
  chip.dispatch('click');
  await flush();
  const text = mount.textContent;
  assert.ok(text.includes('Richiamare lunedì'), 'the note shows under its filter');
  assert.ok(!text.includes('qui sotto'), 'the note view never says «qui sotto»');
});

test('06457e5c9717: contatore vicino al limite, errore via quando il testo torna valido', async () => {
  const { mount } = await open(fakeClient());
  const field = noteField(mount);
  assert.ok(field, 'the note field exists');
  field.value = 'a'.repeat(950);
  field.dispatch('input');
  const count = mount.findAll('small').find((node) => (node.getAttribute('class') ?? '').includes('bo-scheda-note-count'));
  assert.ok(count, 'the counter shows near the limit');
  assert.ok(count.textContent.includes('950/1000'), 'the counter names what is written and the limit');
  field.value = 'a'.repeat(1001);
  field.dispatch('input');
  byAction(mount, 'add-note').dispatch('click');
  await flush();
  assert.ok(mount.textContent.includes('La nota è troppo lunga: al massimo 1000 caratteri.'));
  field.value = 'a'.repeat(100);
  field.dispatch('input');
  await flush();
  assert.ok(!mount.textContent.includes('La nota è troppo lunga'), 'the error is gone when the text is valid again');
});

test('06457e5c9717: Modifica mette il cursore nel primo campo', async () => {
  const { mount } = await open(fakeClient());
  byAction(mount, 'edit-details').dispatch('click');
  const first = mount.findAll('input').find((node) => node.getAttribute('name') === 'firstName');
  assert.ok(first, 'the Dettagli form opens');
  assert.equal(first.__focused, true, 'the cursor is in the first field');
});

test('06457e5c9717: badge Offerta sempre nello stesso posto, «—» se lo stato è ignoto', async () => {
  const profile = {
    ...PROFILE,
    opportunities: {
      available: true, count: 1, countIsComplete: true, truncated: false,
      items: [{ id: 'o1', status: 'mystery', stage: 'mystery', name: 'Offerta ignota' }],
    },
  };
  const { mount } = await open(fakeClient({ profile }));
  const line = mount.findAll('p').find((node) => (node.getAttribute('class') ?? '') === 'bo-scheda-offer');
  assert.ok(line, 'the offer line exists');
  const kids = line.childNodes.filter((node) => node.tagName === 'SPAN');
  assert.equal(kids[kids.length - 1].getAttribute('class'), 'bo-scheda-offer-state', 'the badge is the last thing on the line');
  assert.equal(kids[kids.length - 1].textContent, '—', 'an unknown state reads as a dash, never missing');
});

test('06457e5c9717: il badge Offerta resta a destra del nome anche con uno stato lungo', async (t) => {
  const browser = runnableChromium();
  if (!browser) return t.skip('no runnable Chromium');
  const stylesheet = new URL('../apps/admin/public/styles.css', import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), 'scheda-offerta-'));
  const page = join(dir, 'offer.html');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(page, `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="${stylesheet.href}">
    <div class="bo-scheda-card-offer" style="width: 174px">
      ${['—', 'Qualificazione', 'UnoStatoPersonalizzatoMoltoLungo'].map((status) => `
        <p class="bo-scheda-offer">
          <span class="bo-scheda-offer-name">Pacchetto di prova</span>
          <span class="bo-scheda-sep"> · </span>
          <span class="bo-scheda-offer-state">${status}</span>
        </p>`).join('')}
    </div>
    <script>
      addEventListener('load', () => {
        const pinned = Array.from(document.querySelectorAll('.bo-scheda-offer')).every((row) => {
          const line = row.getBoundingClientRect();
          const badge = row.querySelector('.bo-scheda-offer-state').getBoundingClientRect();
          return Math.abs(line.right - badge.right) < 1 && Math.abs(line.top - badge.top) < 1
            && row.scrollWidth <= row.clientWidth + 1;
        });
        document.title = 'offer-badge-' + pinned;
      });
    </script>`);
  const result = await runChromium(browser.binary, [
    '--headless', ...browser.flags, '--allow-file-access-from-files', '--disable-background-networking',
    '--dump-dom', '--window-size=390,900', '--virtual-time-budget=5000', pathToFileURL(page).href,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /<title>offer-badge-true<\/title>/,
    'short and long statuses align to the top right in the same row without horizontal overflow');
});

test('06457e5c9717: Email vuota invita ad aggiungerla e Telefono vuoto resta nascosto', async () => {
  const card = { ...CARD, email: null };
  const profile = {
    ...PROFILE,
    identity: {
      company: { id: 'co1', name: 'Palestra Esempio' },
      contact: { id: 'c1', firstName: 'Guido', lastName: 'Presti', companyId: 'co1' },
    },
  };
  const { mount } = await open(fakeClient({ card, profile }));
  assert.ok(!mount.textContent.includes('non disponibile'), 'no bare «non disponibile» on screen');
  assert.ok(!mount.findAll('p').some((node) => node.getAttribute('class') === 'bo-scheda-fact'
    && node.textContent.startsWith('Telefono')), 'an empty phone does not render a Details row');
  const add = mount.findAll('button').find((node) => node.getAttribute('aria-label') === 'Aggiungi Email');
  assert.ok(add, 'the empty email invites to add it');
  add.dispatch('click');
  const email = mount.findAll('input').find((node) => node.getAttribute('name') === 'email');
  assert.ok(email, 'the invite opens the Dettagli form');
  assert.equal(email.__focused, true, 'the cursor is in the email field');
});
