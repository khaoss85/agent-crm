import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { forgetCachedProfile } from '../apps/admin/public/admin-profilo.js';

// backlog:30f7ce51c87a: /api/profile is kept once per app start, but each
// test paints with its own mocked answer, so the kept answer is dropped
// before every test — otherwise one test's profile leaks into the next.
beforeEach(() => { forgetCachedProfile(); });
import {
  createCustomerCardView,
  detailsRefusalText,
  failedSendReason,
  mergeLinkedIdentities,
  observedDirections,
  offerStageTargets,
  passageExpandedText,
  OPPORTUNITY_ALLOWED_TRANSITIONS as CARD_TRANSITIONS,
  NO_COMPANY_NAME,
  shownCompanyName,
  offerStageMenu,
  shownOfferState,
  teamName,
} from '../apps/admin/public/admin-customer-card.js';
import { offerStageLabel } from '../apps/admin/public/admin-labels.js';
import { ASSISTANT_SPACE_DISABLED_NOTICE, FREE_QUESTION_DISABLED_NOTICE, assistantDisabledNotice } from '../apps/admin/public/admin-assistant.js';
import { accordoSalesPipeline } from '../packages/pipelines/accordo-sales.js';
import { OPPORTUNITY_ALLOWED_TRANSITIONS as SERVICE_TRANSITIONS } from '../packages/modules/opportunity/src/opportunity-service.js';
import { OPPORTUNITY_STAGES } from '../packages/core/src/schema.js';
import { enforceAdminWriteGate } from './helpers/admin-strict-client.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';

/**
 * The customer scheda (BO-F1-06): three columns over the hub projection.
 *
 * What it must prove: the view reads the card, the timeline and the profile
 * and renders quick actions, linked identities WITH the human motivation
 * from read-customer-profile, details, an honest AI-enriched section, the
 * channel timeline with direction and sync state per passage, and the right
 * column (AI summary, next steps, offer, next appointment). A hub the
 * server does not compose renders an honest error, never a blank page.
 * Hostile server text stays text.
 */

const CARD = {
  customerCardContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  name: 'Guido Presti',
  company: { id: 'co1', name: 'Palestra Esempio' },
  phone: { available: true, value: '+39 333 1234567', system: 'whatsapp', reason: null },
  email: 'guido@palestra-esempio.it',
  socials: [{ system: 'instagram', handle: 'guido.presti' }],
  status: { value: 'contatto', reason: 'no signed business in the composed packages' },
  activePackage: {
    available: true, count: 1, countIsComplete: true, countNote: null, truncated: false,
    active: [{ id: 'sub1', name: '10 ingressi', status: 'active' }],
    items: [{ id: 'sub1', name: '10 ingressi', status: 'active' }],
    reason: null,
  },
  notes: { available: false, items: null, reason: 'this application composes no notes record' },
  history: { available: false, items: [], count: 0, truncated: false, completeTimeline: false, reason: 'no history' },
  headline: {
    city: { available: false, value: null, reason: 'no city on record' },
    origin: { available: true, system: 'whatsapp', firstObservedAt: '2026-10-19T10:00:00.000Z', reason: null },
    assignee: { available: false, value: null, reason: 'no referente on record' },
  },
};

const TIMELINE = {
  customerTimelineContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  conversations: { available: true, count: 2, truncated: false, items: [], unthreadedMessages: 0, unthreadedCalls: 0 },
  entries: {
    available: true,
    count: 4,
    truncated: false,
    items: [
      {
        entry: 'message', id: 'm1', conversationId: 't1', channel: 'whatsapp', direction: 'inbound',
        sync: 'received', body: 'Ciao, vorrei prenotare una prova', teamAuthorId: null,
        remoteHandle: '+39 333 1234567', errorCode: null, occurredAt: '2026-10-20T09:00:00.000Z',
      },
      {
        entry: 'message', id: 'm2', conversationId: 't1', channel: 'whatsapp', direction: 'outbound',
        sync: 'delivered', body: 'Certo, ti propongo giovedi alle 18', teamAuthorId: 'elena',
        remoteHandle: '+39 333 1234567', errorCode: null, occurredAt: '2026-10-20T09:05:00.000Z',
      },
      {
        entry: 'message', id: 'm3', conversationId: 't2', channel: 'instagram', direction: 'inbound',
        sync: 'received', body: 'Quanto costa il pacchetto?', teamAuthorId: null,
        remoteHandle: 'guido.presti', errorCode: null, occurredAt: '2026-10-20T11:00:00.000Z',
      },
      {
        entry: 'call', id: 'c9', conversationId: null, channel: 'phone', direction: 'outbound',
        sync: 'completed', durationSec: 372, teamAuthorId: 'marco',
        remoteHandle: '+39 333 1234567', errorCode: null, occurredAt: '2026-10-20T12:00:00.000Z',
      },
    ],
  },
  appointments: {
    available: true,
    count: 1,
    truncated: false,
    items: [{
      // Far-future on purpose: the view shows the next *upcoming* booking, so
      // the fixture booking must stay upcoming whatever day the test runs.
      id: 'b1', status: 'booked', startsAt: '2099-10-23T16:00:00.000Z', endsAt: '2099-10-23T17:00:00.000Z',
      serviceKey: 'pt-single', teamMemberId: 'coach-guido', priceCents: 4000, currency: 'EUR', notes: null,
    }],
  },
  contactPoints: { available: true, count: 3, items: [] },
  timelineNote: 'Accordo-managed threads and bookings only.',
};

const PROFILE = {
  customerProfileContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  canonicalIdentity: {
    linked: true,
    clusterKey: 'k1',
    canonical: { resource: 'contact', id: 'c1', role: 'canonical' },
    members: [
      {
        resource: 'contact', id: 'c1', role: 'canonical',
        decisionId: 'd1', decidedAt: '2026-10-19T10:00:00.000Z',
        reason: 'stesso numero su WhatsApp e Instagram', decidedBy: { type: 'user', id: 'elena' },
      },
      {
        resource: 'contact', id: 'c2', role: 'alias',
        decisionId: 'd1', decidedAt: '2026-10-19T10:00:00.000Z',
        reason: 'stesso numero su WhatsApp e Instagram', decidedBy: { type: 'user', id: 'elena' },
      },
    ],
    note: 'every record below still exists and was never rewritten',
  },
  identity: { company: { id: 'co1', name: 'Palestra Esempio' }, contact: { id: 'c1', email: 'guido@palestra-esempio.it' } },
  externalIdentities: [
    {
      system: 'whatsapp', externalId: '+39 333 1234567',
      subject: { resource: 'contact', id: 'c1' },
      firstObservedAt: '2026-10-19T08:00:00.000Z', lastObservedAt: '2026-10-20T09:00:00.000Z',
    },
    {
      system: 'instagram', externalId: 'guido.presti',
      subject: { resource: 'contact', id: 'c2' },
      firstObservedAt: '2026-10-19T10:00:00.000Z', lastObservedAt: '2026-10-20T11:00:00.000Z',
    },
  ],
  opportunities: { available: true, count: 1, countIsComplete: true, items: [{ id: 'o1', status: 'open', name: 'Pacchetto 10 ingressi' }], truncated: false },
  quotes: { available: true, count: 1, countIsComplete: true, items: [{ id: 'q1', status: 'sent', name: 'Preventivo 10 ingressi' }], truncated: false },
  orders: { available: false, reason: 'not composed', items: null, count: null },
  contracts: { available: false, reason: 'not composed', items: null, count: null },
  subscriptions: { available: false, reason: 'not composed', items: null, count: null },
  deliveryProjects: { available: false, reason: 'not composed', items: null, count: null },
  serviceCoverages: { available: false, reason: 'not composed', items: null, count: null },
  supportCases: { available: false, reason: 'not composed', items: null, count: null },
  workTasks: {
    available: true, count: 2, countIsComplete: true,
    items: [
      { id: 'w1', status: 'open', name: 'Richiamare per la prova' },
      { id: 'w2', status: 'done', name: 'Inviare il listino' },
    ],
    truncated: false,
  },
  successions: { available: false, reason: 'not composed', items: null, count: null },
  dataQualityIssues: [],
  duplicateCandidates: [],
  completeTimeline: false,
  timelineNote: 'This profile spans Accordo-managed records only.',
  limitations: [],
};

const ENRICHED = {
  customerEnrichmentContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  linked: false,
  optedOut: null,
  items: [],
};

const CALLS = {
  calls: [
    {
      callRef: 'call-1', channel: 'phone', noticedAt: '2026-10-20T11:55:00.000Z',
      recordedAt: '2026-10-20T12:00:00.000Z', expiresAt: '2027-10-20T12:00:00.000Z',
      summary: 'Cliente con budget 800 euro, inizio a gennaio.',
      summarized: true, purgedAt: null,
      signals: [
        { type: 'budget', excerpt: 'il budget massimo è 800 euro', transcriptRef: 'call-transcript:call-a:call-1' },
        { type: 'timing', excerpt: 'vorrei iniziare a gennaio', transcriptRef: 'call-transcript:call-a:call-1' },
      ],
      transcript: { available: true, text: 'Operatrice: buongiorno.\nCliente: il budget massimo è 800 euro.' },
    },
  ],
};

function stubClient({ card = CARD, timeline = TIMELINE, profile = PROFILE, enriched = ENRICHED, failHub = false, cardError = null, timelineError = null, profileError = null, calls = null, failCalls = false, callsError = null, enrichedError = null, fieldDefs = [], fieldValues = [], onRequest = null, onExtract = null, schema = null, audit = [], auditError = null, team = [], teamError = null, services = null, servicesError = null, companyProfile = null } = {}) {
  const requested = [];
  const writes = [];
  const client = {
    calls: requested,
    writes,
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      let body = options?.body ?? {};
      if (typeof body === 'string') {
        try { body = body === '' ? {} : JSON.parse(body); } catch { /* keep raw */ }
      }
      requested.push(path);
      if ((options?.method ?? 'GET') !== 'GET') writes.push({ path, method: options.method, body });
      if (onRequest) return onRequest(path, body, options);
      if (path === '/api/schema' && schema) return schema;
      if (path === '/api/customer-data/fields') return { definitions: fieldDefs };
      if (path.startsWith('/api/customer-data/fields/values')) return { values: fieldValues };
      if (path.startsWith('/api/customer-hub/')) {
        if (failHub) throw Object.assign(new Error('Not Found'), { status: 404 });
        if (path.includes('/card/')) {
          if (cardError) throw cardError;
          return card;
        }
        if (timelineError) throw timelineError;
        return timeline;
      }
      if (path.startsWith('/api/customer-data/profile/company/')) {
        if (!companyProfile) throw Object.assign(new Error('Not Found'), { status: 404 });
        return companyProfile;
      }
      if (path.startsWith('/api/customer-data/profile/')) {
        if (profileError) throw profileError;
        if (!profile) throw Object.assign(new Error('no profile'), { status: 404 });
        return profile;
      }
      if (path.startsWith('/api/customer-data/enriched/')) {
        // Backlog e5e3e886: «Aggiorna» starts an extraction run with a POST
        // on .../enriched/:resource/:id/extract — a write, never another
        // GET. The run answer defaults to no proposals.
        if ((options?.method ?? 'GET') !== 'GET') {
          if (onExtract) return onExtract(path, body, options);
          return { status: 'done', proposals: [] };
        }
        if (enrichedError) throw enrichedError;
        if (!enriched) throw Object.assign(new Error('Not Found'), { status: 404 });
        return enriched;
      }
      if (path.startsWith('/api/call-intelligence/calls/')) {
        if (failCalls) throw Object.assign(new Error('Not Found'), { status: 404 });
        if (callsError) throw callsError;
        return calls;
      }
      if (path.startsWith('/api/audit')) {
        if (auditError) throw auditError;
        return { items: audit };
      }
      if (path === '/api/spine/memberships') {
        if (teamError) throw teamError;
        return { items: team };
      }
      // backlog:0d68c387: the bookable list naming the services. Unstubbed
      // it reads as not composed, like an older server without the route.
      if (path === '/api/appointments/services') {
        if (servicesError) throw servicesError;
        if (services === null) throw Object.assign(new Error('Not Found'), { status: 404 });
        return { services };
      }
      if (path.startsWith('/api/catalog/products')) return { products: [] };
      throw new Error(`unexpected request ${path}`);
    },
  };
  return client;
}

const renderCard = async (client, spaceId = undefined, toast = undefined) => {
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, spaceId, toast }).renderCard('contact', 'c1');
  return mount;
};

test('the scheda renders three columns: actions, identities with motivation, timeline and next steps', async () => {
  const mount = await renderCard(stubClient());
  const text = mount.textContent;

  // Left: quick actions are the prototype six (voce 2f2d22f2) — Chiama stays
  // voice-aware (the tel: fallback appears only after the voice check names
  // no connector, voce 105563eea902); WhatsApp and Email open the same
  // composer with their channel preselected — no mailto: anywhere
  // (backlog:e9b4fc2f). Identities carry their motivation.
  const links = mount.findAll('a');
  const call = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'call-customer');
  assert.ok(call, 'a Chiama action exists');
  assert.equal(call.textContent, 'Chiama');
  assert.ok(!links.some((node) => String(node.getAttribute('href') ?? '').startsWith('tel:')),
    'no device-dial link before the voice check');
  assert.ok(links.every((node) => !String(node.getAttribute('href') ?? '').startsWith('mailto:')),
    'no mailto: link in the quick actions');
  for (const [action, label] of [
    ['call-customer', 'Chiama'], ['compose-whatsapp', 'WhatsApp'], ['compose-email', 'Email'],
    ['new-appointment', 'Appuntamento'], ['new-offer', 'Offerta'], ['quick-ask-ai', "✦ Chiedi all'AI"],
  ]) {
    const tile = mount.findAll('button').find((node) => node.getAttribute('data-action') === action);
    assert.ok(tile, `the ${label} quick action exists`);
    assert.equal(tile.textContent, label, `${label} reads its prototype label`);
  }
  assert.ok(!mount.findAll('button').some((node) => node.textContent === 'Scrivi'),
    'no generic Scrivi tile: the prototype names its channels');

  assert.ok(text.includes('stesso numero su WhatsApp e Instagram'), 'the link motivation is shown');
  assert.ok(text.includes('elena'), 'the decider is shown');
  assert.ok(text.includes("Arricchito dall'AI"), 'the enriched section exists');
  assert.ok(text.includes('Nessun dato arricchito ancora'), 'the empty enriched section stays honest');

  // The grid holds exactly three columns.
  const grid = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-grid');
  assert.ok(grid, 'the three-column grid exists');
  const cols = grid.findAll('div').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-col'));
  assert.equal(cols.length, 3);
  assert.deepEqual(cols.map((node) => node.getAttribute('class')),
    ['bo-scheda-col bo-scheda-col-side', 'bo-scheda-col bo-scheda-col-main', 'bo-scheda-col bo-scheda-col-side'],
    'the side columns stay put while the conversation scrolls (Dan 06/11)');

  // Center: every passage with channel, direction and sync state.
  assert.ok(text.includes('WhatsApp'), 'channel label');
  assert.ok(text.includes('WhatsApp · Elena'), 'outbound passage names its writer');
  assert.ok(text.includes('WhatsApp · +39 333 1234567'), 'inbound passage names its peer');
  assert.ok(text.includes('consegnato'), 'message delivery state');
  assert.ok(text.includes('completata'), 'call outcome');

  // Right: next steps skip done tasks, offer and appointment come from real rows.
  assert.ok(text.includes('Richiamare per la prova'), 'the open task is a next step');
  assert.ok(!text.includes('Inviare il listino'), 'a done task is not a next step');
  assert.ok(text.includes('Preventivo 10 ingressi'), 'the offer is shown');
  assert.ok(text.includes('23 ott'), 'the next appointment reads as a plain Italian date');
  assert.ok(text.includes('18:00–19:00'), 'the slot shows its readable time range, no ISO instant');
});

test('BO-F6-09 fetta 2a: the header shows back, avatar initials, H1 name and the stato pill', async () => {
  let navigated = null;
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc,
    mount,
    client: stubClient(),
    navigate: (hash) => { navigated = hash; },
  }).renderCard('contact', 'c1');

  const back = mount.findAll('button').find((node) => node.textContent === '← Clienti');
  assert.ok(back, 'the back button keeps its exact text');
  assert.ok(
    String(back.getAttribute('class') ?? '').split(/\s+/).some((cls) => cls === 'ui' || cls.startsWith('ui-')),
    'the back button carries the visual system',
  );
  back.dispatch('click');
  assert.equal(navigated, '#/customer-data', 'back returns to the clienti list');

  const avatar = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-avatar');
  assert.ok(avatar, 'the avatar circle exists');
  assert.equal(avatar.textContent, 'GP', 'the initials come from the card name');

  const title = mount.findAll('h1').find((node) => node.getAttribute('class') === 'bo-scheda-name');
  assert.ok(title, 'the customer name is an H1');
  assert.equal(title.textContent, 'Guido Presti', 'the H1 names the customer');

  const badge = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-badge');
  assert.ok(badge, 'the stato pill exists');
  assert.equal(badge.textContent, 'Contatto', 'the pill shows the card stato in Italian, not a lowercase code');
});

test('a581a9af2df4: the scheda renders «UB» like Oggi and Clienti (first+last)', async () => {
  const mount = await renderCard(stubClient({ card: { ...CARD, name: 'UX Esplorativo 1111 B' } }));
  const avatar = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-avatar');
  assert.ok(avatar, 'the avatar circle exists');
  assert.equal(avatar.textContent, 'UB', 'same initials as the Oggi badge and the Clienti row');
});

test('BO-F6-09 fetta 2a: a hostile name stays text in the H1 and the avatar', async () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const mount = await renderCard(stubClient({ card: { ...CARD, name: nasty } }));
  assert.ok(mount.textContent.includes(nasty), 'the hostile name is shown as text');
  assert.deepEqual(mount.findAll('img'), [], 'and no element was created from it');
  const avatar = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-avatar');
  assert.ok(avatar, 'the avatar still renders');
  assert.ok(!String(avatar.textContent).includes('<'), 'the initials carry no markup');
});

test('BO-F6-09 fetta C3 (backlog:f84626a0): the header shows only the segments a record holds', async () => {
  const mount = await renderCard(stubClient());
  const sub = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-sub');
  assert.ok(sub, 'the meta line exists under the H1 next to the stato pill');
  assert.equal(sub.textContent, 'via WhatsApp',
    'the origin reads as the prototype (via <canale>); the missing city and referente are left out');
  assert.ok(!sub.textContent.includes('Da raccogliere'), 'no placeholder in the header');
});

test('BO-F6-09 fetta C3: with city, origin and referente the line reads as the prototype', async () => {
  const mount = await renderCard(stubClient({
    card: {
      ...CARD,
      headline: {
        city: { available: true, value: 'Milano', reason: null },
        origin: { available: true, system: 'instagram', firstObservedAt: '2026-10-19T10:00:00.000Z', reason: null },
        assignee: { available: true, value: 'Marco', reason: null },
      },
    },
  }));
  const sub = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-sub');
  assert.equal(sub.textContent, 'Milano · via Instagram · la segue Marco');
});

test('BO-F6-09 fetta C3: an unknown origin channel is left out, never the raw key', async () => {
  const mount = await renderCard(stubClient({
    card: {
      ...CARD,
      headline: {
        city: { available: false, value: null, reason: 'no city on record' },
        origin: { available: true, system: 'pigeon-post', firstObservedAt: '2026-10-19T10:00:00.000Z', reason: null },
        assignee: { available: false, value: null, reason: 'no referente on record' },
      },
    },
  }));
  const sub = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-sub');
  assert.ok(sub, 'the meta line exists');
  assert.ok(!sub.textContent.includes('pigeon-post'), 'no raw channel key on screen');
  assert.equal(sub.textContent, 'Palestra Esempio', 'nothing known: the line keeps the company');
});

test('BO-F6-09 fetta C3: a prototype-named origin is left out, never Object source', async () => {
  for (const system of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const mount = await renderCard(stubClient({
      card: {
        ...CARD,
        headline: {
          city: { available: false, value: null, reason: 'no city on record' },
          origin: { available: true, system, firstObservedAt: '2026-10-19T10:00:00.000Z', reason: null },
          assignee: { available: false, value: null, reason: 'no referente on record' },
        },
      },
    }));
    const sub = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-sub');
    assert.ok(sub, `the meta line exists for system ${system}`);
    assert.equal(sub.textContent, 'Palestra Esempio',
      `a prototype-named origin (${system}) falls back to the company, never Object.prototype`);
    assert.ok(!sub.textContent.includes('function'), 'no function source on screen');
  }
});

test('BO-F6-09: every control on the scheda carries the visual system', async () => {
  const mount = await renderCard(stubClient());
  const raw = [];
  const walk = (node) => {
    const tag = String(node.tagName ?? '').toLowerCase();
    if (tag === 'button' || tag === 'select' || tag === 'input' || tag === 'textarea') {
      const classes = String(node.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
      if (!classes.some((cls) => cls === 'ui' || cls.startsWith('ui-'))) {
        raw.push(`${tag}[${classes.join('.')}]`);
      }
    }
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(mount);
  assert.deepEqual(raw, [], 'no button/select/input/textarea on the scheda renders without a ui-* class');
});

test('the next appointment skips cancelled, past and done bookings', async () => {
  const row = (overrides) => ({
    serviceKey: 'pt-single', priceCents: 4000, currency: 'EUR', notes: null, endsAt: null,
    ...overrides,
  });
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 4,
        truncated: false,
        // Soonest-first, like readSchedule: a cancelled past slot, a done
        // past slot and a past booked slot all sort before the real booking.
        items: [
          row({ id: 'b0', status: 'cancelled', startsAt: '2000-01-01T10:00:00.000Z', teamMemberId: 'coach-old' }),
          row({ id: 'b1', status: 'done', startsAt: '2000-02-01T10:00:00.000Z', teamMemberId: 'coach-old' }),
          row({ id: 'b2', status: 'booked', startsAt: '2000-03-01T10:00:00.000Z', teamMemberId: 'coach-old' }),
          row({ id: 'b3', status: 'booked', startsAt: '2099-10-23T16:00:00.000Z', endsAt: '2099-10-23T17:00:00.000Z', teamMemberId: 'coach-guido' }),
        ],
      },
    },
  }));
  const text = mount.textContent;
  assert.ok(text.includes('23 ott'), 'the future booked slot is the next appointment, as a readable date');
  assert.ok(text.includes('18:00–19:00'), 'the readable slot shows its time range');
  assert.ok(!text.includes('coach-old'), 'no cancelled, done or past slot is ever labelled next');
  assert.ok(!text.includes('coach-guido'), 'the slot never prints the internal member id');
});

test('2c1c0e149cf9: with no upcoming booking the appointment card hides, the recap vista still says so', async () => {
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 1,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'cancelled', startsAt: '2000-01-01T10:00:00.000Z', endsAt: '2000-01-01T11:00:00.000Z',
            serviceKey: 'pt-single', teamMemberId: 'coach-old', priceCents: 4000, currency: 'EUR', notes: null,
          },
        ],
      },
    },
  }));
  // Voce 2c1c0e149cf9: the prototype shows no empty «Prossimo appuntamento».
  const heads = mount.findAll('h4').map((node) => node.textContent);
  assert.ok(!heads.includes('Prossimo appuntamento'), 'a terminal-only schedule hides the empty card');
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  assert.ok(mount.textContent.includes('Nessun appuntamento prenotato'), 'the vista still reads as none booked');
});

// Voce 2c1c0e149cf9, review Codex #854 (P2): the timeline arrives
// oldest-first, but the Messaggi preview keeps the five newest — never the
// five oldest labelled as if the newer ones were «precedenti».
test('2c1c0e149cf9: the recap Messaggi vista previews the five newest messages, not the five oldest', async () => {
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      entries: {
        available: true,
        count: 7,
        truncated: false,
        items: [1, 2, 3, 4, 5, 6, 7].map((index) => ({
          entry: 'message', id: `mx-${index}`, conversationId: 't1', channel: 'whatsapp', direction: 'inbound',
          sync: 'received', body: `Messaggio numero ${index}`, teamAuthorId: null,
          remoteHandle: '+39 333 1234567', errorCode: null,
          occurredAt: `2026-10-20T0${index}:00:00.000Z`,
        })),
      },
    },
  }));
  const messaggi = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'messaggi');
  assert.ok(messaggi, 'the recap keeps its Messaggi vista');
  messaggi.dispatch('click');
  // The cronologia lists every message; the preview scope is the recap body.
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recap, 'the recap body paints the vista');
  const text = recap.textContent;
  for (const index of [7, 6, 5, 4, 3]) {
    assert.ok(text.includes(`Messaggio numero ${index}`), `the newest message ${index} is previewed`);
  }
  assert.ok(!text.includes('Messaggio numero 1'), 'the oldest message falls outside the preview');
  assert.ok(!text.includes('Messaggio numero 2'), 'the second oldest message falls outside the preview');
  assert.ok(text.includes('+ 2 messaggi precedenti'), 'the hidden two read as precedenti');
});

// backlog:5346ab531538: a cancelled appointment leaves the calendar grid but
// stays in the scheda's cronologia as one readable row, with its reason.
test('a cancelled appointment reads in the cronologia as «Appuntamento annullato», with the reason', async () => {
  const mount = await renderCard(stubClient({
    services: [
      { serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' },
    ],
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 2,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'cancelled', startsAt: '2026-11-10T09:00:00.000Z', endsAt: '2026-11-10T09:45:00.000Z',
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
            cancelReason: 'Il cliente ha disdetto', decidedAt: '2026-11-09T15:00:00.000Z',
          },
          {
            id: 'b1', status: 'cancelled', startsAt: '2026-11-12T09:00:00.000Z', endsAt: '2026-11-12T09:30:00.000Z',
            serviceKey: 'pt-single', teamMemberId: 'coach-guido', priceCents: 4000, currency: 'EUR', notes: null,
            cancelReason: null, decidedAt: null,
          },
        ],
      },
    },
  }));
  const rows = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-cancelled'));
  assert.equal(rows.length, 2, 'one cronologia row per cancelled appointment');
  const first = rows.find((node) => node.textContent.includes('Lezione di prova'));
  assert.ok(first, 'the service reads as the listino names it');
  assert.ok(first.textContent.includes('Appuntamento annullato · Lezione di prova · 10 nov 10:00'), first.textContent);
  assert.ok(first.textContent.includes('Motivo: Il cliente ha disdetto'), 'the reason reads under it');
  const second = rows.find((node) => node.textContent.includes('PT single'));
  assert.ok(second && !second.textContent.includes('Motivo'), 'no reason line without a reason');
  const text = mount.textContent;
  assert.ok(!text.includes('coach-guido'), 'never the member id');
  assert.ok(!text.includes('cancelled'), 'never the raw status');
  assert.ok(!text.includes('appointment-cancelled'), 'never the row key');
  // A channel filter shows that channel only: the cancellation has none.
  mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'instagram').dispatch('click');
  assert.equal(
    mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-cancelled')).length,
    0,
    'a channel filter hides the cancellation row',
  );
});

// backlog:0d68c387: a confirmed booking reads in the cronologia as its own
// row («Appuntamento fissato · servizio · data»), with the listino name,
// and the cancellation follows it.
test('verifica Mac 20/11: la riga «Appuntamento fissato» dice anche il luogo (ece111d80305)', async () => {
  const mount = await renderCard(stubClient({
    services: [
      { serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' },
    ],
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 2,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'booked', startsAt: '2099-11-12T10:00:00.000Z', endsAt: '2099-11-12T10:45:00.000Z',
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
            location: 'Online', locationUrl: 'https://meet.esempio.invalid/prova',
          },
          {
            id: 'b1', status: 'booked', startsAt: '2099-11-13T10:00:00.000Z', endsAt: '2099-11-13T10:45:00.000Z',
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
          },
        ],
      },
    },
  }));
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.ok(booked.some((node) => node.textContent.includes('Appuntamento fissato · Lezione di prova · 12 nov') && node.textContent.includes('· Online')),
    'the row with a place names it');
  assert.ok(booked.some((node) => node.textContent.includes('13 nov') && !node.textContent.includes('Online')),
    'a row without a place adds nothing');
});

test('a confirmed booking reads in the cronologia as «Appuntamento fissato», before its cancellation', async () => {
  const mount = await renderCard(stubClient({
    services: [
      { serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' },
    ],
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 2,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'booked', startsAt: '2099-11-12T10:00:00.000Z', endsAt: '2099-11-12T10:45:00.000Z',
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
          },
          {
            id: 'b1', status: 'cancelled', startsAt: '2026-11-10T09:00:00.000Z', endsAt: '2026-11-10T09:45:00.000Z',
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
            cancelReason: 'Il cliente ha disdetto', decidedAt: '2026-11-11T15:00:00.000Z',
          },
        ],
      },
    },
  }));
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(booked.length, 2, 'the confirmed booking and the cancelled one each keep a fissato row');
  assert.ok(booked[0].textContent.includes('Appuntamento fissato · Lezione di prova · 12 nov'), booked[0].textContent);
  assert.ok(booked.some((node) => node.textContent.includes('Appuntamento fissato · Lezione di prova · 10 nov 10:00')),
    'the cancelled booking keeps its fissato row at its slot');
  const text = mount.textContent;
  assert.ok(!text.includes('appointment-booked'), 'never the row key');
  assert.ok(!text.includes('Lezione prova ·'), 'never the slug words when the listino names the service');
  const fixedAt = text.indexOf('Appuntamento fissato');
  const cancelledAt = text.indexOf('Appuntamento annullato');
  assert.ok(fixedAt !== -1 && cancelledAt !== -1 && fixedAt < cancelledAt, 'the cancellation follows the booking');
  // A channel filter shows that channel only: the booking has no channel.
  mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'instagram').dispatch('click');
  assert.equal(
    mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked')).length,
    0,
    'a channel filter hides the booking row',
  );
});

// backlog:0d68c387 (repro del NON PASSA 17/11, verifica Mac: due annullamenti
// senza la riga «Appuntamento fissato» prima, e «Pt singola» invece di
// «PT singola»). Una prenotazione annullata tiene la sua riga di fissato
// (allo slot) oltre a quella di annullamento, e la sigla del fallback legge
// maiuscola come nel listino — mai «Pt singola».
test('0d68c387: a cancelled «pt-singola» booking keeps its «Appuntamento fissato · PT singola» row', async () => {
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 1,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'cancelled', startsAt: '2026-11-13T10:00:00.000Z', endsAt: '2026-11-13T10:45:00.000Z',
            serviceKey: 'pt-singola', teamMemberId: 'coach-guido', priceCents: 4000, currency: 'EUR', notes: null,
            cancelReason: 'Il cliente ha disdetto', decidedAt: '2026-11-14T15:00:00.000Z',
          },
        ],
      },
    },
  }));
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(booked.length, 1, 'the cancelled booking keeps its fissato row');
  assert.ok(booked[0].textContent.includes('Appuntamento fissato · PT singola ·'), booked[0].textContent);
  assert.ok(!booked[0].textContent.includes('Pt singola'), 'never the lowercase sigla');
  const cancelled = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-cancelled'));
  assert.equal(cancelled.length, 1, 'the cancellation row stays');
  assert.ok(cancelled[0].textContent.includes('Appuntamento annullato · PT singola ·'), cancelled[0].textContent);
});

// backlog:0d68c387: the menu and the stored booking may spell the key apart
// («PT-singola» vs «pt_singola»): the listino name still wins, never the
// slug words.
test('0d68c387: the listino name wins when the stored key spells it apart', async () => {
  const mount = await renderCard(stubClient({
    services: [
      { serviceKey: 'PT-singola', name: 'PT singola', priceCents: 4000, currency: 'EUR' },
    ],
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 1,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'confirmed', startsAt: '2099-11-12T10:00:00.000Z', endsAt: '2099-11-12T10:45:00.000Z',
            serviceKey: 'pt_singola', teamMemberId: 'coach-guido', priceCents: 4000, currency: 'EUR', notes: null,
          },
        ],
      },
    },
  }));
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(booked.length, 1, 'the booking still has its row');
  assert.ok(booked[0].textContent.includes('Appuntamento fissato · PT singola ·'), booked[0].textContent);
});

// backlog:0d68c387: without the bookable list (an older server, a failed
// read) the service still reads as slug words, like before — never blank.
test('without the listino the booked service still reads as slug words', async () => {
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 1,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'confirmed', startsAt: '2099-11-12T10:00:00.000Z', endsAt: '2099-11-12T10:45:00.000Z',
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
          },
        ],
      },
    },
  }));
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(booked.length, 1, 'the booking still has its row');
  assert.ok(booked[0].textContent.includes('Appuntamento fissato · Lezione prova ·'), booked[0].textContent);
});

// backlog:0d68c387, review rev-agent-crm-889-4db30273 (P2): a failed
// listino read (500/timeout) still reads as slug words, but leaves one
// diagnosable warn line with the cause — never a silent fallback.
test('a failed listino read still reads slug words and warns with the cause', async () => {
  const warned = [];
  const realWarn = console.warn;
  console.warn = (...args) => { warned.push(args); };
  let mount;
  try {
    mount = await renderCard(stubClient({
      servicesError: Object.assign(new Error('Service Unavailable'), { status: 503 }),
      timeline: {
        ...TIMELINE,
        appointments: {
          available: true,
          count: 1,
          truncated: false,
          items: [
            {
              id: 'b0', status: 'confirmed', startsAt: '2099-11-12T10:00:00.000Z', endsAt: '2099-11-12T10:45:00.000Z',
              serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
            },
          ],
        },
      },
    }));
  } finally {
    console.warn = realWarn;
  }
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(booked.length, 1, 'the booking still has its row');
  assert.ok(booked[0].textContent.includes('Appuntamento fissato · Lezione prova ·'), booked[0].textContent);
  const lines = warned.filter((args) => args[0] === 'bo-scheda services unreadable:');
  assert.equal(lines.length, 1, 'one warn line names the failed listino read');
  assert.ok(String(lines[0].join(' ')).includes('503'), 'the warn carries the status');
});

// backlog:26afd13657c5: the Appuntamenti vista names the booked service like
// the listino does — the same name as the cronologia «Appuntamento fissato»
// row, never the slug words once the listino has landed.
test('26afd13657c5: the Appuntamenti vista shows the listino name, not slug words', async () => {
  const mount = await renderCard(stubClient({
    services: [
      { serviceKey: 'pt-single', name: 'Scheda singola', priceCents: 4000, currency: 'EUR' },
    ],
  }));
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recap, 'the recap body paints the vista');
  assert.ok(recap.textContent.includes('Scheda singola'), `the vista names the listino service: ${recap.textContent}`);
  assert.ok(!recap.textContent.includes('Pt single'), 'no slug words when the listino names the service');
});

// backlog:26afd13657c5: without the listino the Appuntamenti vista still
// reads — as slug words, like the cronologia row — never blank.
test('26afd13657c5: without the listino the Appuntamenti vista still reads slug words', async () => {
  const mount = await renderCard(stubClient());
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recap, 'the recap body paints the vista');
  assert.ok(recap.textContent.includes('PT single'), `the vista falls back to slug words: ${recap.textContent}`);
});

// backlog:26afd13657c5 (repro del NON PASSA 14/11, verifica Mac 06:5xZ: la
// riga «Appuntamento fissato» mostrava ~0,8 s il nome breve del servizio e
// poi il listino). Finché il listino è in volo la cronologia dipinge senza
// la riga e «Prossimo appuntamento» resta scheletro; all'arrivo del listino
// la riga nasce già col nome giusto. Mai le parole slug prima del listino.
test('26afd13657c5: the appointment row waits for the listino, never slug words first', async () => {
  const gates = new Map();
  const hold = (name) => {
    if (!gates.has(name)) {
      let release;
      const promise = new Promise((resolve, reject) => { release = { resolve, reject }; });
      gates.set(name, { promise, release });
    }
    return gates.get(name);
  };
  const booked = {
    ...TIMELINE,
    appointments: {
      available: true,
      count: 1,
      truncated: false,
      items: [{
        id: 'b9', status: 'booked', startsAt: '2099-10-23T16:00:00.000Z', endsAt: '2099-10-23T17:00:00.000Z',
        serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
      }],
    },
  };
  const noOffers = {
    ...PROFILE,
    opportunities: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
    quotes: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
  };
  const client = {
    requested: [],
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if ((options?.method ?? 'GET') !== 'GET') return {};
      this.requested.push(path);
      if (path.startsWith('/api/customer-hub/card/')) return CARD;
      if (path.startsWith('/api/customer-hub/timeline/')) return hold('timeline').promise;
      if (path.startsWith('/api/customer-data/profile/')) return noOffers;
      if (path.startsWith('/api/customer-data/enriched/')) return ENRICHED;
      if (path.startsWith('/api/call-intelligence/calls/')) return null;
      if (path.startsWith('/api/customer-data/fields')) return path.includes('/values') ? { values: [] } : { definitions: [] };
      if (path === '/api/schema') return { pipelines: [] };
      if (path.startsWith('/api/audit')) return { items: [] };
      if (path === '/api/spine/memberships') return { items: [] };
      if (path === '/api/spine/context') return { actor: { id: 'u-me' } };
      if (path === '/api/appointments/services') return hold('services').promise;
      if (path.startsWith('/api/catalog/products')) return { products: [] };
      throw new Error(`unexpected request ${path}`);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const shown = createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');
  await flush();
  gates.get('timeline').release.resolve(booked);
  await flush();
  // The cronologia paints from the timeline alone — but without the
  // appointment row while the listino is still in flight.
  assert.ok(mount.textContent.includes('vorrei prenotare una prova'), 'the timeline paints without the listino');
  const bookedRows = () => mount.findAll('div')
    .filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(bookedRows().length, 0, 'no appointment row before the listino lands');
  assert.ok(!mount.textContent.includes('Lezione prova'), 'never the slug words before the listino');
  assert.ok(!mount.textContent.includes('Appuntamento fissato'), 'the fixed row waits for the listino too');
  assert.equal(mount.findAll('p').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-appt-title')).length, 0,
    'no next-appointment title before the listino lands');
  // The Appuntamenti vista holds grey bars while the listino loads.
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  await flush();
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recap, 'the recap body paints the vista');
  assert.ok(!recap.textContent.includes('Lezione prova'), 'the vista never flashes slug words either');
  // The listino lands: the row is born with the right name, nothing flashes.
  gates.get('services').release.resolve({ services: [{ serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' }] });
  await shown;
  await flush();
  assert.equal(bookedRows().length, 1, 'one cronologia row per confirmed booking');
  assert.ok(bookedRows()[0].textContent.includes('Appuntamento fissato · Lezione di prova ·'),
    `the row reads the listino name: ${bookedRows()[0].textContent}`);
  assert.ok(!mount.textContent.includes('Lezione prova'), 'no slug words once the listino has landed');
  const titles = mount.findAll('p').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-appt-title'));
  assert.ok(titles.some((node) => node.textContent.includes('Lezione di prova')), 'the next appointment names the listino too');
});

// backlog:d77f434ba40c: with past bookings only the Appuntamenti vista must
// not claim «Nessun appuntamento prenotato» — the section shows the upcoming
// ones only, so it says «Nessun appuntamento in programma» and the past stays
// one link away, in the cronologia.
test('d77f434ba40c: with past bookings only the vista names the program, with a link down', async () => {
  const pastOnly = {
    ...TIMELINE,
    appointments: {
      available: true,
      count: 3,
      truncated: false,
      items: [10, 11, 12].map((day) => ({
        id: `past-${day}`, status: 'booked',
        startsAt: `2020-11-${day}T10:00:00.000Z`, endsAt: `2020-11-${day}T10:45:00.000Z`,
        serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
      })),
    },
  };
  const mount = await renderCard(stubClient({ timeline: pastOnly }));
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recap, 'the recap body paints the vista');
  assert.ok(!recap.textContent.includes('Nessun appuntamento prenotato'),
    `never the false empty state with past bookings: ${recap.textContent}`);
  assert.ok(recap.textContent.includes('Nessun appuntamento in programma'),
    `the vista says it shows upcoming ones only: ${recap.textContent}`);
  const more = recap.findAll('button').find((node) => node.getAttribute('data-action') === 'vista-past-appointments');
  assert.ok(more, 'the past stays one link away');
  more.dispatch('click');
  await Promise.resolve();
});

// backlog:f2e52f14: the recap counts right — «+ 1 appuntamento successivo»,
// not «+ 1 appuntamenti successivi».
test('f2e52f14: the recap vista counts the remaining appointments with the right singular', async () => {
  const upcoming = (count) => ({
    ...TIMELINE,
    appointments: {
      available: true,
      count,
      truncated: false,
      items: Array.from({ length: count }, (_, index) => ({
        id: `next-${index}`, status: 'booked',
        startsAt: `2099-11-${12 + index}T10:00:00.000Z`, endsAt: `2099-11-${12 + index}T10:45:00.000Z`,
        serviceKey: 'pt-single', teamMemberId: 'coach-guido', priceCents: 4000, currency: 'EUR', notes: null,
      })),
    },
  });
  const openVista = async (count) => {
    const mount = await renderCard(stubClient({ timeline: upcoming(count) }));
    const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
    assert.ok(vista, 'the recap keeps its Appuntamenti vista');
    vista.dispatch('click');
    const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
    assert.ok(recap, 'the recap body paints the vista');
    return recap.textContent;
  };
  const two = await openVista(2);
  assert.ok(two.includes('+ 1 appuntamento successivo'), `one left reads singular: ${two}`);
  assert.ok(!two.includes('successivi'), `no plural with one left: ${two}`);
  const three = await openVista(3);
  assert.ok(three.includes('+ 2 appuntamenti successivi'), `two left read plural: ${three}`);
});

// backlog:d77f434ba40c, review Codex #1057 (P2): with a channel filter
// active the «Vedi in cronologia» link resets to Tutti first — otherwise
// the destination still hides the past bookings the vista advertises.
test('d77f434ba40c: the past link resets an active channel filter', async () => {
  const pastOnly = {
    ...TIMELINE,
    appointments: {
      available: true,
      count: 1,
      truncated: false,
      items: [{
        id: 'past-1', status: 'confirmed',
        startsAt: '2020-11-11T10:00:00.000Z', endsAt: '2020-11-11T10:45:00.000Z',
        serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
      }],
    },
  };
  const mount = await renderCard(stubClient({ timeline: pastOnly }));
  const whatsapp = mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'whatsapp');
  assert.ok(whatsapp, 'a WhatsApp chip filters the cronologia');
  whatsapp.dispatch('click');
  assert.ok(!mount.textContent.includes('Appuntamento fissato'),
    'the active filter hides the past booking rows');
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  const more = recap.findAll('button').find((node) => node.getAttribute('data-action') === 'vista-past-appointments');
  assert.ok(more, 'the past stays one link away');
  more.dispatch('click');
  assert.ok(mount.textContent.includes('Appuntamento fissato'),
    'back to Tutti the past booking rows read again');
});

// backlog:d77f434ba40c, review #1057 (P2): with past bookings only but the
// listino still in flight the vista holds grey bars — the timeline hides
// booked rows until the listino lands, so the vista must not advertise
// cronologia rows that are not on screen yet.
test('d77f434ba40c: the past-only vista waits for the listino, never a bare link', async () => {
  const pastOnly = {
    ...TIMELINE,
    appointments: {
      available: true,
      count: 1,
      truncated: false,
      items: [{
        id: 'past-1', status: 'booked',
        startsAt: '2020-11-11T10:00:00.000Z', endsAt: '2020-11-11T10:45:00.000Z',
        serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
      }],
    },
  };
  const gates = new Map();
  const hold = (name) => {
    if (!gates.has(name)) {
      let release;
      const promise = new Promise((resolve, reject) => { release = { resolve, reject }; });
      gates.set(name, { promise, release });
    }
    return gates.get(name);
  };
  const client = stubClient({ timeline: pastOnly });
  const waiting = { ...client };
  waiting.request = async (path, options = {}) => {
    if (path === '/api/appointments/services') return hold('services').promise;
    return client.request(path, options);
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const shown = createCustomerCardView({ doc, mount, client: waiting }).renderCard('contact', 'c1');
  await flush();
  await flush();
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  await flush();
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recap, 'the recap body paints the vista');
  assert.ok(!recap.textContent.includes('in cronologia'),
    `no advertised past rows before the listino lands: ${recap.textContent}`);
  assert.ok(!recap.findAll('button').some((node) => node.getAttribute('data-action') === 'vista-past-appointments'),
    'no past link before the listino lands');
  assert.ok(recap.findAll('span').some((node) => node.getAttribute('data-skeleton') === 'true'),
    'grey bars while the listino loads');
  gates.get('services').release.resolve({ services: [{ serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' }] });
  await shown;
  await flush();
  const vistaAfter = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vistaAfter, 'the recap keeps its Appuntamenti vista after the listino');
  vistaAfter.dispatch('click');
  await flush();
  const recapAfter = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recapAfter.textContent.includes('Nessun appuntamento in programma'),
    `the honest past-only state once the listino lands: ${recapAfter.textContent}`);
  assert.ok(recapAfter.findAll('button').some((node) => node.getAttribute('data-action') === 'vista-past-appointments'),
    'the past link returns with the listino');
});

// backlog:d77f434ba40c: with no booking at all the honest empty state stays.
test('d77f434ba40c: with no booking the vista still reads «Nessun appuntamento prenotato»', async () => {
  const empty = {
    ...TIMELINE,
    appointments: { available: true, count: 0, truncated: false, items: [] },
  };
  const mount = await renderCard(stubClient({ timeline: empty }));
  const vista = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'appuntamenti');
  assert.ok(vista, 'the recap keeps its Appuntamenti vista');
  vista.dispatch('click');
  const recap = mount.findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-recap-body');
  assert.ok(recap, 'the recap body paints the vista');
  assert.ok(recap.textContent.includes('Nessun appuntamento prenotato'),
    `the empty state stays without bookings: ${recap.textContent}`);
});

test('the channel filter narrows the timeline to one channel', async () => {
  const client = stubClient();
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');

  const chips = mount.findAll('button');
  assert.ok(chips.some((node) => node.textContent === 'Tutti'), 'a Tutti chip exists');
  assert.ok(chips.some((node) => node.textContent === 'Instagram'), 'one chip per channel');
  const instagram = chips.find((node) => node.getAttribute('data-channel') === 'instagram');
  instagram.dispatch('click');

  const text = mount.textContent;
  assert.ok(text.includes('Quanto costa il pacchetto?'), 'the Instagram passage stays');
  assert.ok(!text.includes('vorrei prenotare una prova'), 'the WhatsApp passage is filtered out');
});

test('a hub the server does not compose renders an honest error, never blank', async () => {
  const mount = await renderCard(stubClient({ failHub: true }));
  assert.ok(mount.textContent.includes('Scheda non disponibile'));
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-action') === 'scheda-retry'));
});

test('voce 908f2eb9bbfb: with the profile in error the scheda keeps name, timeline and other sections, with the error on every profile section', async () => {
  const failure = Object.assign(new Error('PostgreSQL storage is unavailable'), { status: 503 });
  const mount = await renderCard(stubClient({ profileError: failure }));
  const text = mount.textContent;
  // No whole-card failure: the name, the timeline and the other sections stay.
  assert.ok(!text.includes('Scheda non disponibile'), 'the card does not fail as a whole');
  assert.ok(text.includes('Guido Presti'), 'the name still shows');
  assert.ok(text.includes('vorrei prenotare una prova'), 'the cronologia still shows');
  assert.ok(text.includes('Tutti i contatti'), 'the timeline section stays');
  // Every profile-fed section names the failure in plain Italian, never a raw
  // status: a failed read must never hide as "no offer / no next steps".
  assert.ok(text.includes('Dettagli'), 'the Dettagli section stays');
  assert.ok(text.includes('I dettagli non si sono potuti leggere. Riprova più tardi.'), 'Dettagli names the failure');
  assert.ok(text.includes('Identità collegate'), 'the identities section stays');
  assert.ok(text.includes('Le identità non si sono potute leggere. Riprova più tardi.'), 'the identities name the failure');
  assert.ok(text.includes('Offerta'), 'the offer section stays');
  assert.ok(text.includes("L'offerta non si è potuta leggere. Riprova più tardi."), 'the offer names the failure instead of hiding as none');
  assert.ok(text.includes('Prossime azioni'), 'the recap azioni block stays');
  assert.ok(text.includes('Le prossime azioni non si sono potute leggere. Riprova più tardi.'), 'the next actions name the failure instead of hiding as none');
  assert.ok(!text.includes('503'), 'no raw status on screen');
});

test('voce 908f2eb9bbfb, review round 2: with the timeline in error the next appointment names the failure too', async () => {
  const failure = Object.assign(new Error('PostgreSQL storage is unavailable'), { status: 503 });
  const mount = await renderCard(stubClient({ timelineError: failure }));
  const text = mount.textContent;
  assert.ok(!text.includes('Scheda non disponibile'), 'the card does not fail as a whole');
  assert.ok(text.includes('La cronologia non si è potuta leggere. Riprova più tardi.'), 'the cronologia names the failure');
  assert.ok(text.includes('Prossimo appuntamento'), 'the next-appointment section stays');
  assert.ok(text.includes('Il prossimo appuntamento non si è potuto leggere. Riprova più tardi.'), 'the next appointment names the failure instead of hiding as none');
  assert.ok(!text.includes('503'), 'no raw status on screen');
});

test('voce 908f2eb9bbfb, review round 2: with the calls in error the Chiamate card names the failure too', async () => {
  const failure = Object.assign(new Error('boom'), { status: 500 });
  const mount = await renderCard(stubClient({ callsError: failure }), 'call-x');
  const text = mount.textContent;
  assert.ok(!text.includes('Scheda non disponibile'), 'the card does not fail as a whole');
  // Voce 2c1c0e149cf9: the standalone «✦ Riepilogo AI» and «Chiamate» cards
  // are the recap's default Chiamate vista — the failure names itself there.
  assert.ok(text.includes('✦ Recap per'), 'the recap panel stays');
  const chiamate = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'chiamate');
  assert.ok(chiamate, 'the Chiamate vista stays');
  assert.equal(chiamate.getAttribute('data-active'), 'true', 'the failure shows on the default vista');
  assert.ok(text.includes('Il riepilogo non si è potuto leggere. Riprova più tardi.'), 'the vista names the failure instead of dropping the panel');
  const heads = mount.findAll('h4').map((node) => node.textContent);
  assert.ok(!heads.includes('Chiamate'), 'no standalone Chiamate card: the prototype has none');
  assert.ok(!heads.includes('✦ Riepilogo AI'), 'no standalone summary card: the recap replaces it');
});

test('voce 908f2eb9bbfb, review round 2: a 404 timeline or profile is not-composed, never a retry error', async () => {
  const notFound = Object.assign(new Error('Not Found'), { status: 404 });
  const mount = await renderCard(stubClient({ timelineError: notFound, profileError: notFound }));
  const text = mount.textContent;
  assert.ok(!text.includes('Scheda non disponibile'), 'the card does not fail as a whole');
  assert.ok(!text.includes('Riprova più tardi'), 'a 404 never invites a retry that cannot succeed');
  assert.ok(text.includes('Guido Presti'), 'the name still shows');
});

test('voce 908f2eb9bbfb, review round 2: a synchronously-throwing read fails the card, never blanks it', async () => {
  const syncThrow = {
    request(path = '', options = {}) {
      enforceAdminWriteGate(path, options);
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    },
  };
  const mount = await renderCard(syncThrow);
  const text = mount.textContent;
  assert.ok(text.includes('Scheda non disponibile'), 'the whole-card error panel shows');
  assert.ok(text.includes('La scheda non si è potuta leggere. Riprova più tardi.'), 'the panel names the failure in Italian');
});

test('voce 908f2eb9bbfb: with the timeline in error the scheda keeps the card and names the failure on the cronologia', async () => {
  const failure = Object.assign(new Error('PostgreSQL storage is unavailable'), { status: 503 });
  const mount = await renderCard(stubClient({ timelineError: failure }));
  const text = mount.textContent;
  assert.ok(!text.includes('Scheda non disponibile'), 'the card does not fail as a whole');
  assert.ok(text.includes('Guido Presti'), 'the name still shows');
  assert.ok(text.includes('Tutti i contatti'), 'the timeline section stays');
  assert.ok(text.includes('La cronologia non si è potuta leggere. Riprova più tardi.'), 'the cronologia names the failure');
});

test('826e377c review giro-6: with the timeline in error the identities name the failure, never zero channels', async () => {
  // The review on head f1ed030c (P1): linkedIdentities merged null on a
  // timeline failure (zero rows), so the zero-row branch printed
  // 'nessun canale osservato' beside the failure notice — a failed read
  // claiming knowledge of zero channels. The section now names the failure
  // and stops: no count, no empty claim, no rows.
  const failure = Object.assign(new Error('PostgreSQL storage is unavailable'), { status: 503 });
  const mount = await renderCard(stubClient({ timelineError: failure }));
  const text = mount.textContent;
  assert.ok(text.includes('Identità collegate'), 'the identities section stays');
  assert.ok(
    text.includes('I canali osservati non si sono potuti leggere. Riprova più tardi.'),
    'the observed read names the failure instead of merging in silence',
  );
  // The number still reads in Contatti (the card's own phone field), so the
  // absence checks scope to the Identità collegate section.
  const sectionHead = mount.findByText('h4', 'Identità collegate');
  assert.ok(sectionHead, 'the identities section stays');
  const sectionText = sectionHead.parentNode?.textContent ?? '';
  assert.ok(!sectionText.includes('nessun canale osservato'), 'a failed observed read claims no zero channels');
  assert.ok(!sectionText.includes('+39 333 1234567'), 'no observed row renders on a failed read');
  assert.ok(!sectionText.includes('guido.presti'), 'no observed handle renders on a failed read');
  assert.ok(!text.includes('503'), 'no raw status on screen');
});

test('826e377c review giro-7: a truncated timeline names a partial list, never an exact count', async () => {
  // The review on head 3c77ca1 (P2): mergeLinkedIdentities ignored the
  // timeline truncation flags, so a customer with a channel beyond the page
  // read an exact «N canali». The section now renders the page it read and
  // names it partial.
  const mount = await renderCard(stubClient({
    timeline: { ...TIMELINE, entries: { ...TIMELINE.entries, truncated: true, count: 9 } },
  }));
  const sectionHead = mount.findByText('h4', 'Identità collegate');
  assert.ok(sectionHead, 'the identities section stays');
  const sectionText = sectionHead.parentNode?.textContent ?? '';
  assert.ok(sectionText.includes('3 canali (elenco parziale)'), 'the partial page names itself partial, not exact');
  assert.ok(sectionText.includes('+39 333 1234567'), 'the read rows still render');
  assert.ok(!sectionText.includes('nessun canale osservato'), 'a partial read never claims zero channels');
});

test('826e377c review giro-7: a null timeline names unavailability, never zero channels', async () => {
  // A 404 timeline (the package is not composed for this reader) loads as
  // null with no error: the section used to merge null to zero rows and
  // print «nessun canale osservato» — a false zero for a read that never
  // happened. It now names its state and stops.
  const mount = await renderCard(stubClient({ timeline: null }));
  const sectionHead = mount.findByText('h4', 'Identità collegate');
  assert.ok(sectionHead, 'the identities section stays');
  const sectionText = sectionHead.parentNode?.textContent ?? '';
  assert.ok(
    sectionText.includes('I canali osservati non sono disponibili.'),
    'an unavailable observed read names its state',
  );
  assert.ok(!sectionText.includes('nessun canale osservato'), 'an unavailable read claims no zero channels');
  assert.ok(!sectionText.includes('+39 333 1234567'), 'no observed row renders without a timeline');
});

test('voce 908f2eb9bbfb: with enrichment or calls in error only that section names the failure', async () => {
  const failure = Object.assign(new Error('boom'), { status: 500 });
  const mount = await renderCard(stubClient({ enrichedError: failure, callsError: failure }), 'call-x');
  const text = mount.textContent;
  assert.ok(!text.includes('Scheda non disponibile'), 'the card does not fail as a whole');
  assert.ok(text.includes('Guido Presti'), 'the name still shows');
  assert.ok(text.includes("I dati arricchiti non si sono potuti leggere. Riprova più tardi."), 'the enriched section names the failure');
  assert.ok(text.includes('Il riepilogo non si è potuto leggere. Riprova più tardi.'), 'the AI summary names the failure');
});

test('hostile server text renders as text, never as markup', async () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const mount = await renderCard(stubClient({
    card: { ...CARD, name: nasty },
    timeline: {
      ...TIMELINE,
      entries: {
        ...TIMELINE.entries,
        items: [{ ...TIMELINE.entries.items[0], body: nasty }],
      },
    },
  }));
  assert.ok(mount.textContent.includes(nasty), 'the value is shown as text');
  assert.deepEqual(mount.findAll('img'), [], 'and no element was created from it');
  assert.deepEqual(mount.findAll('script'), []);
});

test('BO-F1-08: the scheda shows the AI summary, the signals and the openable transcript', async () => {
  const client = stubClient({ calls: CALLS });
  const mount = await renderCard(client, 'call-a');
  const text = mount.textContent;

  const callsPath = client.calls.find((path) => path.startsWith('/api/call-intelligence/calls/'));
  assert.ok(callsPath, 'the card reads the calls for this customer');
  assert.ok(callsPath.includes('spaceId=call-a'), 'the space stays explicit in the read');

  // Voce 2c1c0e149cf9: the summary lives in the recap's default Chiamate vista.
  assert.ok(text.includes('✦ Recap per'), 'the recap panel holds the summary');
  assert.ok(text.includes('Cliente con budget 800 euro'), 'the AI summary is shown');
  const chiamate = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'chiamate');
  assert.ok(chiamate, 'the Chiamate vista exists');
  assert.equal(chiamate.getAttribute('data-active'), 'true', 'the summary vista is the default');
  assert.ok(text.includes('Budget'), 'the budget signal label is shown');
  assert.ok(text.includes('Tempi'), 'the timing signal label is shown');
  assert.ok(text.includes('il budget massimo è 800 euro'), 'the signal excerpt quotes the transcript');

  assert.ok(text.includes('Aggiornato 20 ott, 14:00'), 'the summary carries its <quando aggiornato> row');

  // Voce 59def6cb805d (C20): the prototype toggle with its exact texts.
  const toggles = mount.findAll('button').filter((node) => node.textContent === 'Mostra trascrizione');
  assert.equal(toggles.length, 1, 'the transcript toggle reads Mostra trascrizione while closed');
  assert.ok(!text.includes('Operatrice: buongiorno'), 'a closed transcript shows none of its content');
  toggles[0].dispatch('click');
  assert.equal(toggles[0].textContent, 'Nascondi trascrizione', 'the open toggle reads Nascondi trascrizione');
  const rows = mount.findAll('p').filter((node) => node.getAttribute('class') === 'bo-scheda-transcript-row');
  assert.equal(rows.length, 2, 'one speaker row per transcript line');
  assert.ok(rows[0].textContent.includes('Operatrice: buongiorno'), 'the speaker rows carry the transcript text');
  toggles[0].dispatch('click');
  assert.equal(toggles[0].textContent, 'Mostra trascrizione', 'closing restores the exact text');
  assert.deepEqual(
    mount.findAll('p').filter((node) => node.getAttribute('class') === 'bo-scheda-transcript-row'),
    [],
    'a closed transcript mounts no speaker row',
  );
});

test('BO-F1-08: a purged transcript reads as erased, never as missing, and wiped excerpts read as erased', async () => {
  const purged = {
    calls: [{
      ...CALLS.calls[0],
      summary: null,
      summarized: false,
      signals: [{ type: 'doubt', excerpt: null, transcriptRef: 'call-transcript:call-a:call-1' }],
      transcript: { available: false, reason: 'cancellata il 2027-10-01 (retention scaduta)' },
    }],
  };
  const mount = await renderCard(stubClient({ calls: purged }), 'call-a');
  const text = mount.textContent;
  assert.ok(text.includes('Nessun riepilogo registrato'), 'no summary is invented after erasure');
  assert.ok(text.includes('Dubbi'), 'the surviving signal label is shown');
  assert.ok(text.includes('citazione cancellata: retention scaduta'), 'the wiped excerpt reads as erased, never as an empty quote');
  assert.deepEqual(
    mount.findAll('button').filter((node) => (node.textContent ?? '').includes('trascrizione')),
    [],
    'an erased transcript has no toggle',
  );
  assert.ok(text.includes('cancellata il 2027-10-01 (retention scaduta)'), 'the erasure reads as erased with its date');
});

test('BO-F1-08: a hostile excerpt on an available transcript stays text', async () => {
  const nasty = '<script>alert(1)</script>';
  const hostile = {
    calls: [{
      ...CALLS.calls[0],
      signals: [{ type: 'doubt', excerpt: nasty, transcriptRef: 'call-transcript:call-a:call-1' }],
    }],
  };
  const mount = await renderCard(stubClient({ calls: hostile }), 'call-a');
  assert.ok(mount.textContent.includes(nasty), 'the excerpt is shown as text');
  assert.deepEqual(mount.findAll('script'), [], 'and no element was created from it');
});

test('BO-F1-08: without a space or without intelligence composed the card stays honest', async () => {
  // Without a space or with a timeline that holds no call, the calls
  // section stays unavailable. backlog:619b477c0464: a call the cronologia
  // does show is named there too (see admin-customer-card-calls-source).
  const nospace = stubClient({ calls: CALLS, timeline: { ...TIMELINE, entries: { ...TIMELINE.entries, items: TIMELINE.entries.items.filter((item) => item.entry !== 'call') } } });
  const mount = await renderCard(nospace);
  assert.ok(mount.textContent.includes('Nessun dato di chiamata registrato'),
    'without a space the calls section stays unavailable');
  assert.ok(!nospace.calls.some((path) => path.startsWith('/api/call-intelligence/')),
    'without a space no calls read is attempted');

  const uncomposed = await renderCard(stubClient({ failCalls: true }), 'call-a');
  // Voce 2c1c0e149cf9: the recap renders with the calls half unavailable.
  // backlog:619b477c0464: the cronologia call is still named there, even
  // with the intelligence uncomposed — one source for the calls.
  assert.ok(uncomposed.textContent.includes('✦ Recap per'), 'the recap still renders');
  assert.ok(uncomposed.textContent.includes('ultima chiamata'),
    'without intelligence composed the cronologia call is still named');
  assert.ok(uncomposed.textContent.includes('Nessuna registrazione per questa chiamata'),
    'with its missing transcript said');
});

test('BO-F1-08: a failing calls read is an error, never a quiet "no calls"', async () => {
  // Voce 908f2eb9bbfb narrows this promise: the failure names itself on its
  // own section instead of failing the whole scheda — still never a quiet
  // "no calls".
  const mount = await renderCard(
    stubClient({ callsError: Object.assign(new Error('boom'), { status: 500 }) }), 'call-a',
  );
  assert.ok(!mount.textContent.includes('Scheda non disponibile'), 'the card stays');
  assert.ok(mount.textContent.includes('Il riepilogo non si è potuto leggere. Riprova più tardi.'),
    'the AI summary names the failure');
  assert.ok(!mount.textContent.includes('Nessuna chiamata registrata'),
    'a 500 never reads as no calls');
});

test('BO-F4-03: every enriched datum cites its free source and date', async () => {
  const client = stubClient({
    enriched: {
      customerEnrichmentContract: 1,
      subject: { resource: 'contact', id: 'c1' },
      linked: false,
      optedOut: null,
      items: [
        { subject: { resource: 'contact', id: 'c1' }, field: 'role', value: 'Istruttore', source: 'email-signature', sourceDetail: 'msg-1', observedAt: '2026-10-20T09:05:00.000Z' },
        { subject: { resource: 'contact', id: 'c1' }, field: 'firstName', value: 'Guido', source: 'google-contacts', sourceDetail: 'people/c1', observedAt: '2026-10-21T10:00:00.000Z' },
      ],
    },
  });
  const mount = await renderCard(client, 'call-a');
  const text = mount.textContent;

  const enrichedPath = client.calls.find((path) => path.startsWith('/api/customer-data/enriched/'));
  assert.ok(enrichedPath, 'the card reads the enrichment for this customer');
  assert.ok(enrichedPath.includes('/contact/c1'), 'the read names the scheda subject');

  assert.ok(text.includes("Arricchito dall'AI"), 'the enriched section exists');
  assert.ok(text.includes('Ruolo: Istruttore (fonte: firma email · 20 ott 2026)'), 'each datum cites its own source and date');
  assert.ok(text.includes('Nome: Guido (fonte: Contatti Google · 21 ott 2026)'), 'the second source is cited beside its datum');
});

test('BO-F4-03: an opted-out customer reads as opted out, never as empty', async () => {
  const mount = await renderCard(stubClient({
    enriched: {
      customerEnrichmentContract: 1,
      subject: { resource: 'contact', id: 'c1' },
      linked: false,
      optedOut: { reason: 'asked at the desk', optedOutAt: '2026-10-21T10:00:00.000Z' },
      items: [],
    },
  }));
  const text = mount.textContent;
  assert.ok(text.includes('arricchimento disattivato il 21 ott 2026 (opt-out)'), 'the opt-out is shown with its date');
  assert.ok(text.includes('nessun nuovo dato verrà salvato'), 'no further save is promised');
});

test('BO-F4-03: an unreadable enrichment read stays unavailable, never blank', async () => {
  const mount = await renderCard(stubClient({ enriched: null }));
  assert.ok(mount.textContent.includes('I dati arricchiti non si sono potuti leggere'),
    'an older server without the route leaves an honest section, not a failed card');
  assert.ok(mount.textContent.includes('Richiamare per la prova'), 'the rest of the scheda still renders');
});

test('BO-F4-03: a hostile enriched value renders as text, never as markup', async () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const mount = await renderCard(stubClient({
    enriched: {
      customerEnrichmentContract: 1,
      subject: { resource: 'contact', id: 'c1' },
      linked: false,
      optedOut: null,
      items: [
        { subject: { resource: 'contact', id: 'c1' }, field: 'role', value: nasty, source: 'email-signature', sourceDetail: 'msg-1', observedAt: '2026-10-20T09:05:00.000Z' },
      ],
    },
  }));
  assert.ok(mount.textContent.includes(nasty), 'the value is shown as text');
  assert.deepEqual(mount.findAll('img'), [], 'and no element was created from it');
});

test('BO-F4-03: a failing enrichment read is an error, never a quiet "no data"', async () => {
  // Voce 908f2eb9bbfb narrows this promise: the failure names itself on its
  // own section instead of failing the whole scheda — still never a quiet
  // "no data".
  const mount = await renderCard(
    stubClient({ enrichedError: Object.assign(new Error('boom'), { status: 500 }) }),
  );
  assert.ok(!mount.textContent.includes('Scheda non disponibile'), 'the card stays');
  assert.ok(mount.textContent.includes("I dati arricchiti non si sono potuti leggere. Riprova più tardi."),
    'the enriched section names the failure');
  assert.ok(!mount.textContent.includes('Nessun dato arricchito ancora'),
    'a 500 never reads as no enriched data');
});

// Voce 1a066ddfe42a: la scheda mostra solo italiano semplice — mai parole di
// sistema inglesi, mai UUID, mai date ISO. Vale con dati e senza dati.
const UUID_A = 'd394d386-4a1b-4c2d-8e3f-267581100b32';
const UUID_B = '8d8f1d4d-25c1-4641-8836-267581100b32';

const CARD_BARE = {
  customerCardContract: 1,
  subject: { resource: 'contact', id: UUID_A },
  name: 'Ada Rossi',
  company: null,
  phone: {
    available: false, value: null, system: null,
    reason: 'no phone-bearing channel identity (WhatsApp, SMS, voice) is held beside this record — this is not a claim the customer has no phone',
  },
  email: null,
  socials: [],
  status: {
    value: 'contatto',
    reason: 'no signed business found in the composed packages (orders: not readable here; contracts: not readable here; subscriptions: not readable here) — the evidence packages are not all readable here, so this is not a claim none exist',
  },
  activePackage: {
    available: false, count: null, countIsComplete: true, countNote: null, truncated: false,
    active: [], items: [],
    reason: 'subscriptions are not composed in this application — this is not a claim the customer holds no package',
  },
  notes: { available: false, items: null, reason: 'this application composes no notes record for customers' },
  history: { available: false, items: [], count: 0, truncated: false, completeTimeline: false, reason: 'no history' },
};

const PROFILE_BARE = {
  customerProfileContract: 1,
  subject: { resource: 'contact', id: UUID_A },
  canonicalIdentity: {
    linked: false,
    clusterKey: null,
    canonical: { resource: 'contact', id: UUID_A, role: 'canonical' },
    members: [Object.freeze({
      resource: 'contact', id: UUID_A, role: 'canonical',
      decisionId: null, decidedAt: '2026-10-18T15:33:11.774Z', reason: null,
      decidedBy: { type: 'user', id: UUID_B },
    })],
    note: 'no canonical identity decision has been recorded for this record; it stands for itself',
  },
  identity: { company: null, contact: { id: UUID_A, email: null, firstName: 'Ada', lastName: 'Rossi' } },
  externalIdentities: [],
  opportunities: { available: false, reason: 'not composed', items: null, count: null },
  quotes: {
    available: false,
    reason: 'the contracts package is not composed in this application, so subscriptions are not available — this is not a claim that there are none',
    items: null, count: null,
  },
  orders: { available: false, reason: 'not composed', items: null, count: null },
  contracts: { available: false, reason: 'not composed', items: null, count: null },
  subscriptions: { available: false, reason: 'not composed', items: null, count: null },
  deliveryProjects: { available: false, reason: 'not composed', items: null, count: null },
  serviceCoverages: { available: false, reason: 'not composed', items: null, count: null },
  supportCases: { available: false, reason: 'not composed', items: null, count: null },
  workTasks: { available: false, reason: 'not composed', items: null, count: null },
  successions: { available: false, reason: 'not composed', items: null, count: null },
  dataQualityIssues: [],
  duplicateCandidates: [],
  completeTimeline: false,
  timelineNote: 'This profile spans Accordo-managed records only.',
  limitations: [],
};

const TIMELINE_BARE = {
  customerTimelineContract: 1,
  subject: { resource: 'contact', id: UUID_A },
  conversations: { available: true, count: 0, truncated: false, items: [], unthreadedMessages: 0, unthreadedCalls: 0 },
  entries: {
    available: true, count: 1, truncated: false,
    items: [{
      entry: 'message', id: UUID_B, conversationId: 't1', channel: 'whatsapp', direction: 'inbound',
      sync: 'received', body: 'Buongiorno, vorrei informazioni', teamAuthorId: null,
      remoteHandle: '+39 333 0000000', errorCode: null, occurredAt: '2026-10-18T15:33:11.774Z',
    }],
  },
  appointments: {
    available: true, count: 1, truncated: false,
    items: [{
      id: UUID_B, status: 'booked', startsAt: '2099-10-23T16:00:00.000Z', endsAt: '2099-10-23T17:00:00.000Z',
      serviceKey: 'pt-single', teamMemberId: UUID_A, priceCents: 4000, currency: 'EUR', notes: null,
    }],
  },
  contactPoints: { available: true, count: 0, items: [] },
  timelineNote: 'Accordo-managed threads and bookings only.',
};

const SYSTEM_ENGLISH = /\b(claim|record|composed|canonical|readable)\b/i;
const UUID_SHAPE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const ISO_DATETIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function assertCustomerItalian(text, label) {
  assert.ok(!SYSTEM_ENGLISH.test(text), `${label}: no English system words on screen`);
  assert.ok(!UUID_SHAPE.test(text), `${label}: no UUID on screen`);
  assert.ok(!ISO_DATETIME.test(text), `${label}: no ISO datetime on screen`);
}

test('1a066ddfe42a: la scheda senza dati e con inglese/API grezza resta tutta italiana', async () => {
  const mount = await renderCard(stubClient({
    card: CARD_BARE, timeline: TIMELINE_BARE, profile: PROFILE_BARE, enriched: ENRICHED,
  }));
  const text = mount.textContent;
  assertCustomerItalian(text, 'bare card');
  assert.ok(!mount.findAll('p').some((node) => node.getAttribute('class') === 'bo-scheda-fact'
    && node.textContent.startsWith('Telefono')), 'the empty phone row is hidden');
  // Voce 2f2d22f2: «Offerta» also names a quick-action tile now — the block
  // is the offer section (its h4), not the whole text.
  assert.equal(mount.findAll('h4').filter((node) => node.textContent === 'Offerta').length, 0,
    'an uncomposed offer package shows no offer block at all');
  assert.ok(text.includes('Contatto'), 'the stato badge reads Contatto, not lowercase technical contatto');
  // Voce ebde30a307f2: moduli order/commercial-contract/subscription non
  // composti → nessuna riga (né hedge né «nessuna attività»).
  assert.ok(!text.includes('Ordini e contratti non leggibili adesso'), 'uncomposed evidence shows no false hedge');
  assert.ok(!text.includes('Nessuna attività firmata collegata'), 'uncomposed evidence never reads as a definitive none');
});

test('1a066ddfe42a: la scheda con dati non mostra UUID, date ISO né inglese di sistema', async () => {
  const mount = await renderCard(stubClient({
    card: {
      ...CARD,
      status: { value: 'cliente', reason: 'signed business on record: orders' },
      activePackage: {
        available: true, count: 1, countIsComplete: true, countNote: null, truncated: false,
        active: [{ id: UUID_B, name: null, status: 'active' }],
        items: [{ id: UUID_B, name: null, status: 'active' }],
        reason: null,
      },
    },
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true,
        items: [{ id: UUID_B, status: 'approved', name: null }], truncated: false,
      },
    },
  }));
  const text = mount.textContent;
  assertCustomerItalian(text, 'full card');
  assert.ok(!text.includes(UUID_B), 'an offer without a name never falls back to its id');
  assert.ok(text.includes('Approvata'), 'the offer status reads in Italian');
  assert.ok(text.includes('attivo'), 'the package status reads in Italian');
});

test('1a066ddfe42a: complete zero evidence reads as a definitive Italian none', async () => {
  const mount = await renderCard(stubClient({
    card: { ...CARD_BARE, activePackage: { available: true, count: 0, countIsComplete: true, active: [], items: [] } },
    timeline: TIMELINE_BARE,
    profile: {
      ...PROFILE_BARE,
      orders: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
      contracts: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
      subscriptions: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
      workTasks: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
      quotes: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
      opportunities: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
    },
    enriched: ENRICHED,
  }));
  const text = mount.textContent;
  assertCustomerItalian(text, 'proven-empty card');
  assert.ok(text.includes('Nessuna attività firmata collegata'), 'proven absence reads as a definitive none');
  assert.ok(!text.includes('Ordini e contratti non leggibili adesso'), 'proven absence carries no hedge');
  assert.ok(!text.includes('Nessuna offerta firmata'), '2f2d22f2: the old confirmed-none line is gone');
  assert.equal(mount.findAll('h4').filter((node) => node.textContent === 'Offerta').length, 0,
    '2f2d22f2: a readable-but-empty commercial page hides the offer card');
  assert.ok(text.includes('Nessun pacchetto attivo'), 'a complete empty package page reads its empty state');
});

test('ebde30a307f2: moduli non composti, nessuna riga ordini/contratti', async () => {
  const mount = await renderCard(stubClient({
    card: CARD_BARE, timeline: TIMELINE_BARE, profile: PROFILE_BARE, enriched: ENRICHED,
  }));
  const text = mount.textContent;
  assertCustomerItalian(text, 'uncomposed evidence card');
  assert.ok(!text.includes('Ordini e contratti non leggibili adesso'), 'no false hedge when nothing is composed');
  assert.ok(!text.includes('Nessuna attività firmata collegata'), 'no definitive none when nothing is composed');
});

test('ebde30a307f2: profilo non composto (404), nessuna riga ordini/contratti', async () => {
  const mount = await renderCard(stubClient({
    card: CARD_BARE, timeline: TIMELINE_BARE, profile: null, enriched: ENRICHED,
  }));
  const text = mount.textContent;
  assertCustomerItalian(text, 'missing profile card');
  assert.ok(!text.includes('Ordini e contratti non leggibili adesso'), 'a 404 profile hides the line instead of a false hedge');
  assert.ok(!text.includes('Nessuna attività firmata collegata'), 'a 404 profile never claims a definitive none');
});

test('ebde30a307f2: moduli composti ma illeggibili, resta il messaggio temporaneo', async () => {
  const mount = await renderCard(stubClient({
    card: CARD_BARE,
    timeline: TIMELINE_BARE,
    profile: {
      ...PROFILE_BARE,
      orders: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
      contracts: {
        available: false,
        reason: 'commercial contracts could not be read from this application',
        items: null, count: null,
      },
      subscriptions: { available: true, count: 0, countIsComplete: true, items: [], truncated: false },
    },
    enriched: ENRICHED,
  }));
  const text = mount.textContent;
  assertCustomerItalian(text, 'failed-evidence card');
  assert.ok(text.includes('Ordini e contratti non leggibili adesso'), 'a failed read on composed modules keeps the temporary message');
  assert.ok(!text.includes('Nessuna attività firmata collegata'), 'a failed read never reads as a definitive none');
});

// Voce 59def6cb805d: la colonna centrale parla come il prototipo — titolo,
// giorni in maiuscolo, righe sync con freccia, durate `<m:ss>`, empty state.
test('59def6cb805d: the timeline reads like the prototype (C14, C16, C17, C19)', async () => {
  const mount = await renderCard(stubClient());
  const text = mount.textContent;

  // C14: the section title is the prototype's, and Tutti starts selected.
  const titles = mount.findAll('h4').map((node) => node.textContent);
  assert.ok(titles.includes('Tutti i contatti'), 'the center title reads Tutti i contatti');
  assert.ok(!titles.includes('Cronologia'), 'the record-kind title is gone');
  const tutti = mount.findAll('button').find((node) => node.textContent === 'Tutti');
  assert.ok(tutti, 'a Tutti chip exists');
  assert.equal(tutti.getAttribute('data-active'), 'true', 'Tutti starts selected');

  // C16: day groups read uppercase, like `<GIORNO> <DATA>`.
  const days = mount.findAll('h5').map((node) => node.textContent);
  assert.ok(days.length > 0, 'the timeline groups by day');
  assert.ok(days.includes('MARTEDÌ 20 OTTOBRE 2026'), 'the day reads uppercase');
  assert.ok(!days.some((day) => day !== day.toUpperCase()), 'no lowercase day header');

  // C17, rivisto da Dan 07/11 (chat): every bubble names channel, person
  // and `<hh:mm>` once; the side says the direction, the state reads only
  // where it says something.
  assert.ok(text.includes('WhatsApp · +39 333 1234567 · 11:00'), 'inbound bubble with its hour');
  assert.ok(text.includes('WhatsApp · Elena · 11:05'), 'outbound bubble with its hour');
  assert.ok(!text.includes('ricevuto'), 'a plain received passage carries no state line');
  assert.ok(text.includes('consegnato'), 'the outbound bubble reads its delivery state');
  assert.ok(text.includes('· completata'), 'the call reads its outcome on its own line');
  assert.ok(!/[←→] (WhatsApp|Telefono) ·/.test(text), 'the old arrow rows that repeated the channel are gone');

  // C19: the call duration reads `<m:ss>`, never raw seconds.
  assert.ok(text.includes('chiamata in uscita · 6:12'), '372 seconds read as 6:12');
  assert.ok(!text.includes('372s'), 'no raw second count on the card');
});

test('59def6cb805d: passages of today carry the OGGI prefix (C16)', async () => {
  const now = new Date();
  const romeToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const [year, month, day] = romeToday.split('-').map(Number);
  const occurredAt = new Date(Date.UTC(year, month - 1, day, 10, 0, 0)).toISOString();
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      entries: {
        available: true, count: 1, truncated: false,
        items: [{
          entry: 'message', id: 'm-today', conversationId: 't1', channel: 'whatsapp',
          direction: 'inbound', sync: 'received', body: 'Ciao di oggi',
          teamAuthorId: null, remoteHandle: '+39 333 1234567', errorCode: null, occurredAt,
        }],
      },
      // backlog:0d68c387: the day under test is the passage's, not a booking's.
      appointments: { available: true, count: 0, truncated: false, items: [] },
    },
  }));
  const days = mount.findAll('h5').map((node) => node.textContent);
  assert.equal(days.length, 1, 'one day group');
  assert.ok(days[0].startsWith('OGGI · '), `today reads with the OGGI prefix, got ${days[0]}`);
  assert.equal(days[0], days[0].toUpperCase(), 'the OGGI header stays uppercase');
});

test('59def6cb805d: an empty timeline reads the exact prototype empty state (C27)', async () => {
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      entries: { available: true, count: 0, truncated: false, items: [] },
      // backlog:0d68c387: empty means no passages and no bookings either.
      appointments: { available: true, count: 0, truncated: false, items: [] },
    },
  }));
  const text = mount.textContent;
  // backlog:06457e5c9717: the field below writes a note, not a message —
  // the empty state names no button and no «qui sotto».
  assert.ok(text.includes('Ancora nessun contatto'), 'the empty title is exact');
  assert.ok(text.includes('Le conversazioni e le note del cliente compariranno qui.'),
    'the empty hint is exact');
  assert.ok(!text.includes('qui sotto'), 'never «qui sotto» and never a named button');
  assert.ok(!text.includes('nessun passaggio'), 'no technical empty sentence remains');
});

// Voce 59def6cb805d (C15/C17) + voce 19c2e22a64a1 (6): every channel badge the
// scheda can paint has an Italian label — no raw channel key on screen.
test('59def6cb805d: every channel badge reads its Italian label (C15, C17)', async () => {
  const channels = ['whatsapp', 'instagram', 'facebook', 'tiktok', 'email', 'gmail',
    'outlook', 'phone', 'tel', 'mobile', 'voice', 'sms', 'messenger', 'web', 'form', 'calendar'];
  const mount = await renderCard(stubClient({
    timeline: {
      ...TIMELINE,
      entries: {
        available: true, count: channels.length, truncated: false,
        items: channels.map((channel, index) => ({
          entry: 'message', id: `mx-${index}`, conversationId: 't1', channel,
          direction: 'inbound', sync: 'received', body: `corpo ${channel}`,
          teamAuthorId: null, remoteHandle: '+39 333 0000000', errorCode: null,
          occurredAt: '2026-10-20T15:33:11.774Z',
        })),
      },
    },
  }));
  const text = mount.textContent;
  for (const label of ['WhatsApp', 'Instagram', 'Messenger', 'TikTok', 'Email', 'Gmail',
    'Outlook', 'Telefono', 'SMS', 'Sito', 'Form sito', 'Google Calendar']) {
    assert.ok(text.includes(label), `the Italian label ${label} is on screen`);
  }
  for (const raw of ['outlook', 'messenger', 'calendar']) {
    assert.ok(!text.includes(`· ${raw} ·`), `no raw ${raw} key in a sync row`);
    assert.ok(!text.includes(`da ${raw} ·`) && !text.includes(`${raw} · da `),
      `no raw ${raw} key in a card head`);
  }
});

// Voce 59def6cb805d (C13), superseded by backlog e5e3e886: `Arricchito
// dall'AI` carries the ghost `Aggiorna` button; the click starts one
// extraction run — a POST on .../enriched/:resource/:id/extract — and
// reports through the toast. «Nessun dato nuovo» now means the run happened
// and found nothing, never a re-read.
test('59def6cb805d: Aggiorna starts one extraction run and toasts the outcome (C13)', async () => {
  const seen = [];
  const toast = (message, error) => { seen.push({ message, error: error ?? false }); };
  const client = stubClient();
  const mount = await renderCard(client, undefined, toast);
  const refresh = mount.findAll('button').find((node) => node.textContent === 'Aggiorna');
  assert.ok(refresh, 'the Aggiorna button is in the enriched section');
  assert.ok(
    String(refresh.getAttribute('class') ?? '').split(/\s+/).some((cls) => cls === 'ui' || cls.startsWith('ui-')),
    'Aggiorna carries the visual system',
  );
  refresh.dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(client.writes.map((write) => write.path),
    ['/api/customer-data/enriched/contact/c1/extract'],
    'one POST leaves: the extraction run, not another GET');
  assert.deepEqual(seen, [{ message: 'Nessun dato nuovo', error: false }],
    'a run that found nothing toasts Nessun dato nuovo');
});

test('59def6cb805d: Aggiorna lists the proposed fields with their source (C13)', async () => {
  const seen = [];
  const toast = (message, error) => { seen.push({ message, error: error ?? false }); };
  const client = stubClient({
    onExtract: () => ({
      status: 'done',
      proposals: [{
        id: 'p1', field: 'firstName', value: 'Guido', source: 'google-contacts',
        sourceDetail: 'people/c1', observedAt: '2026-10-20T10:00:00.000Z',
      }],
    }),
  });
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, toast }).renderCard('contact', 'c1');
  assert.ok(mount.textContent.includes('Nessun dato arricchito ancora'), 'the section starts empty');
  mount.findAll('button').find((node) => node.textContent === 'Aggiorna').dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(mount.textContent.includes('L\u2019AI propone: Nome: Guido (fonte: Contatti Google'),
    'the proposed field renders with its source');
  assert.deepEqual(seen, [{ message: 'L\u2019AI propone 1 campo da decidere qui sotto.', error: false }],
    'a run that proposes toasts the count');
});

test('59def6cb805d: a failed Aggiorna keeps its rows and toasts the retry (C13)', async () => {
  const seen = [];
  const toast = (message, error) => { seen.push({ message, error: error ?? false }); };
  let fail = false;
  const enriched = {
    customerEnrichmentContract: 1, subject: { resource: 'contact', id: 'c1' },
    linked: false, optedOut: null,
    items: [{ field: 'firstName', value: 'Guido', source: 'google-contacts', observedAt: '2026-10-20T10:00:00.000Z' }],
  };
  const client = stubClient({
    enriched,
    onExtract: (path) => {
      if (fail) throw Object.assign(new Error('boom'), { status: 500 });
      return { status: 'done', proposals: [] };
    },
  });
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, toast }).renderCard('contact', 'c1');
  fail = true;
  mount.findAll('button').find((node) => node.textContent === 'Aggiorna').dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(mount.textContent.includes('Nome: Guido'), 'the previous rows stay on screen');
  assert.equal(seen.length, 1, 'one toast for the failed run');
  assert.equal(seen[0].error, true, 'the failure toasts as an error');
  assert.ok(seen[0].message.includes('Riprova'), 'the failure toasts the Italian retry');
});
test('the offer panel names the quote after its opportunity, with the opportunity stage in Italian', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'proposal', name: 'Pacchetto 10 ingressi' }],
      },
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: '8d8f1d4d-25c1-4641-8836-267581100b32', status: 'approved', name: null,
          opportunityId: 'o1', opportunityName: 'Pacchetto 10 ingressi',
        }],
      },
    },
  }));
  const text = mount.textContent;
  // Backlog a551982c06eb: the line reads the sale's stage, never the quote's
  // approval («approvata») as if it were the offer's state.
  assert.ok(text.includes('Pacchetto 10 ingressi · Proposta'),
    'the offer reads with its opportunity name and the Italian stage');
  assert.ok(!text.includes('approvata'), 'the quote approval is not the offer state');
  assert.ok(!text.includes('8d8f1d4d-25c1-4641-8836-267581100b32'),
    'a bare record id is never the offer name');
  assert.ok(!text.includes('approved'), 'the raw English state is never shown');
});

test('a2ea75f705fd: the quote offer line opens the offer page, not the quote', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'proposal', name: 'Pacchetto 10 ingressi' }],
      },
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q9', status: 'approved', name: null,
          opportunityId: 'o1', opportunityName: 'Pacchetto 10 ingressi',
        }],
      },
    },
  }));
  const link = mount.findAll('a').find((node) => (node.getAttribute('class') ?? '') === 'bo-scheda-offer-link');
  assert.ok(link, 'the quote offer line is a link');
  assert.equal(link.getAttribute('href'), '#/offerte/o1/cliente/contact/c1', 'the line opens its offer page (backlog:a2ea75f705fd), naming the scheda to go back to (backlog:96c7b56001ba)');
  assert.ok(link.textContent.includes('Pacchetto 10 ingressi · Proposta'),
    'the link keeps the opportunity name and the Italian stage');
});

test('a551982c06eb: an approved quote on an offer in Proposta reads «Proposta», the Pipeline board label', async () => {
  const schema = { pipelineContract: 1, pipelines: [accordoSalesPipeline] };
  const mount = await renderCard(stubClient({
    schema,
    profile: {
      ...PROFILE,
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'o1', status: 'qualification', stage: 'qualification', name: 'Pacchetto 10 ingressi',
          pipelineKey: 'accordo-sales', pipelineStage: 'proposta',
        }],
      },
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q9', status: 'approved', name: null, opportunityId: 'o1', opportunityName: 'Pacchetto 10 ingressi',
          opportunityStage: 'qualification', opportunityPipelineKey: 'accordo-sales', opportunityPipelineStage: 'proposta',
        }],
      },
    },
  }));
  const state = mount.findAll('span').find((node) => (node.getAttribute('class') ?? '') === 'bo-scheda-offer-state');
  assert.ok(state, 'the offer line shows a state');
  assert.equal(state.textContent, 'Proposta', 'the scheda says the stage the Pipeline board shows');
  // The same shared function names the stage on the board and the offer detail.
  assert.equal(offerStageLabel(schema.pipelines, { pipelineKey: 'accordo-sales', pipelineStage: 'proposta', stage: 'qualification' }), 'Proposta');
  assert.ok(!mount.textContent.includes('approvata'), 'the quote approval is not the offer state');
});

test('a551982c06eb: a quote without a readable opportunity still reads its own state', () => {
  assert.equal(shownOfferState({ id: 'q1', status: 'approved' }, true, [], []), 'approvata');
  assert.equal(shownOfferState({ id: 'q1', status: 'approved', opportunityId: 'gone' }, true, [{ id: 'o1', stage: 'proposal' }], []), 'approvata');
  assert.equal(shownOfferState({ id: 'o1', status: 'proposal', stage: 'proposal' }, false, null, []), 'proposta');
  assert.equal(shownOfferState({ id: 'o1', stage: 'proposal', pipelineKey: 'accordo-sales', pipelineStage: 'prova' }, false, null, [accordoSalesPipeline]), 'Prova');
});

test('cf340b571e98: a quote without an offer keeps its own detail; a hostile id stays inside the href', async () => {
  const hostile = 'q1" onmouseover="alert(1)';
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: hostile, status: 'sent', name: 'Preventivo 10 ingressi' }],
      },
    },
  }));
  const link = mount.findAll('a').find((node) => (node.getAttribute('class') ?? '') === 'bo-scheda-offer-link');
  assert.ok(link, 'the quote offer line is a link');
  assert.equal(link.getAttribute('href'), `#/quotes/${encodeURIComponent(hostile)}`,
    'the id is encoded, never breaking out of the href');
});

test('a2ea75f705fd: the opportunity-fallback offer line opens the offer page', async () => {
  // No quote, one staged opportunity: the offer page is its detail screen.
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'proposal', name: 'Pacchetto sede' }],
      },
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    },
  }));
  assert.ok(mount.textContent.includes('Pacchetto sede · Proposta'), 'the fallback offer line still reads');
  const links = mount.findAll('a').filter((node) => (node.getAttribute('class') ?? '') === 'bo-scheda-offer-link');
  assert.deepEqual(links.map((node) => node.getAttribute('href')), ['#/offerte/o1/cliente/contact/c1'], 'the offer opens its page');
});

test('the opportunity-fallback offer line reads the name with its Italian stage, never the bare name', async () => {
  // Voce cc525cd6a3c5 (review head 02e64495, P2): no quotes, one staged
  // opportunity. The item shape below is exactly what profile.js emits for a
  // stage-only opportunity row (status carried over from stage).
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'proposal', name: 'Pacchetto sede' }],
      },
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    },
  }));
  const text = mount.textContent;
  assert.ok(text.includes('Pacchetto sede · Proposta'),
    'the fallback offer line reads with its Italian stage');
  assert.ok(!text.includes('proposal'), 'the raw English stage is never shown');
});

test('an unreadable quotes section reads unavailable in Italian, never a confirmed no-offer', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
      quotes: { available: false, items: null, reason: 'the commercial package is not composed in this application, so quotes are not available — this is not a claim that there are none' },
    },
  }));
  const text = mount.textContent;
  assertCustomerItalian(text, 'unavailable quotes section');
  assert.ok(text.includes('offerte non disponibili'), 'the unavailable commercial section reads a fixed Italian line');
  assert.ok(!text.includes('Nessuna offerta firmata'),
    'an empty opportunities read never proves there are no quotes');
});

// Voce 59def6cb805d (C10), unita a 826e377c: Identità collegate conta i
// canali osservati e mostra una riga per canale con sigla e recapito, mai
// chiavi grezze o UUID. Le righe detenute e quelle osservate sui messaggi si
// fondono: lo stesso recapito in due forme non fa due righe.
test('59def6cb805d: the identities section counts channels with one row each (C10)', async () => {
  const mount = await renderCard(stubClient());
  const text = mount.textContent;
  // Observed WhatsApp +39 333 1234567 and Instagram guido.presti read one
  // row each, while the phone call on the same number is its own system.
  // Held identities are not listed here (owner split: read-only section).
  assert.ok(text.includes('3 canali'), 'the header counts the merged channels');
  const rows = mount.findAll('p').filter((node) => (node.getAttribute('data-channel') ?? '') !== ''
    && node.getAttribute('class') === 'bo-scheda-identity');
  assert.equal(rows.length, 3, 'one row per merged identity');
  assert.ok(text.includes('+39 333 1234567'), 'the WhatsApp handle reads as value');
  assert.ok(text.includes('guido.presti'), 'the Instagram handle reads as value');
});

// Voce 59def6cb805d (C10): i sistemi senza etichetta italiana e gli UUID non
// vanno mai su schermo — gli osservati sui messaggi; i detenuti non si
// leggono in questa sezione (owner split: solo osservate).
test('59def6cb805d: unlabelled systems and UUID handles never reach the screen (C10)', async () => {
  const emptyTimeline = {
    ...TIMELINE,
    conversations: { available: true, count: 0, truncated: false, items: [], unthreadedMessages: 0, unthreadedCalls: 0 },
    entries: { available: true, count: 0, truncated: false, items: [] },
  };
  const mount = await renderCard(stubClient({
    timeline: emptyTimeline,
    profile: {
      ...PROFILE,
      externalIdentities: [
        { system: 'google-contacts', externalId: 'people/c123', subject: { resource: 'contact', id: 'c1' } },
        {
          system: 'whatsapp', externalId: 'd394d386-4a1b-4c2d-8e3f-267581100b32',
          subject: { resource: 'contact', id: 'c1' },
        },
      ],
    },
  }));
  const text = mount.textContent;
  assert.ok(!text.includes('google-contacts'), 'no raw system key on screen');
  assert.ok(!text.includes('people/c123'), 'no enrichment-only handle on screen');
  assert.ok(!text.includes('d394d386-4a1b-4c2d-8e3f-267581100b32'), 'no UUID on screen');
  assert.ok(text.includes('Nessun canale osservato'), 'the empty channel list stays honest');
});

// Voce 59def6cb805d (C11): la nota viola ✦ riporta la motivazione registrata;
// senza unione o senza motivazione non si inventa nulla.
test('59def6cb805d: the union note carries the recorded motivation (C11)', async () => {
  const mount = await renderCard(stubClient());
  const notes = mount.findAll('p').filter((node) => node.getAttribute('class') === 'bo-scheda-union-note');
  assert.equal(notes.length, 1, 'one note for the distinct recorded reason');
  assert.equal(notes[0].textContent, '✦ stesso numero su WhatsApp e Instagram');
});

// Voce 59def6cb805d (C11): scheda non unita o senza motivazione, nessuna nota.
test('59def6cb805d: no union note is invented without a linked union (C11)', async () => {
  const silentTimeline = {
    ...TIMELINE_BARE,
    entries: { available: true, count: 0, truncated: false, items: [] },
  };
  const mount = await renderCard(stubClient({ profile: PROFILE_BARE, timeline: silentTimeline }));
  assert.deepEqual(
    mount.findAll('p').filter((node) => node.getAttribute('class') === 'bo-scheda-union-note'),
    [],
    'an unlinked record shows no union note',
  );
  assert.ok(mount.textContent.includes('Nessun canale osservato'), 'and no channel is claimed');
});

// Voce 826e377c: Ada Rossi ha messaggi WhatsApp (+39 000 000 001) e
// Instagram (@ada-rossi.esempio) nella cronologia ma nessuna identità
// detenuta: Identità collegate elenca il numero e l'handle osservati, con il
// canale, invece di «nessun canale osservato».
test('826e377c: observed WhatsApp number and Instagram handle list with no held identities', async () => {
  const adaTimeline = {
    ...TIMELINE,
    conversations: {
      available: true, count: 2, truncated: false, unthreadedMessages: 0, unthreadedCalls: 0,
      items: [
        { channel: 'whatsapp', peer: '+39 000 000 001' },
        { channel: 'instagram', peer: '@ada-rossi.esempio' },
      ],
    },
    entries: {
      available: true, count: 2, truncated: false,
      items: [
        {
          entry: 'message', id: 'm-wa', conversationId: 't-wa', channel: 'whatsapp', direction: 'inbound',
          sync: 'received', body: 'Buongiorno, vorrei una prova', teamAuthorId: null,
          remoteHandle: '+39 000 000 001', errorCode: null, occurredAt: '2026-10-20T09:00:00.000Z',
        },
        {
          entry: 'message', id: 'm-ig', conversationId: 't-ig', channel: 'instagram', direction: 'inbound',
          sync: 'received', body: 'Quanto costa il pacchetto?', teamAuthorId: null,
          remoteHandle: '@ada-rossi.esempio', errorCode: null, occurredAt: '2026-10-20T11:00:00.000Z',
        },
      ],
    },
  };
  const mount = await renderCard(stubClient({
    profile: { ...PROFILE_BARE, externalIdentities: [] },
    timeline: adaTimeline,
  }));
  const text = mount.textContent;
  assert.ok(!text.includes('nessun canale osservato'), 'messages name their channels, never an empty claim');
  assert.ok(text.includes('2 canali'), 'the header counts the two observed channels');
  const rows = mount.findAll('p').filter((node) => (node.getAttribute('data-channel') ?? '') !== ''
    && node.getAttribute('class') === 'bo-scheda-identity');
  assert.equal(rows.length, 2, 'one row per observed identity');
  assert.equal(rows[0].getAttribute('data-channel'), 'whatsapp');
  assert.equal(rows[0].getAttribute('data-source'), 'observed');
  assert.equal(rows[1].getAttribute('data-channel'), 'instagram');
  assert.equal(rows[1].getAttribute('data-source'), 'observed');
  assert.ok(text.includes('+39 000 000 001'), 'the WhatsApp number reads as value');
  assert.ok(text.includes('@ada-rossi.esempio'), 'the Instagram handle reads as value');
  const held = rows.filter((node) => node.getAttribute('data-source') === 'held');
  assert.deepEqual(held, [], 'no held row is invented from messages alone');
});

test('826e377c review giro-5: a call with no handle still names its channel', () => {
  // Review on head 23aac0b6 (P2 card.js:305): the list CANALI column counts
  // calls, but the merge only kept timeline evidence with a handle — a
  // calls-only customer read phone in the list and «nessun canale osservato»
  // on the scheda. The union is authoritative: a handle-less channel lists
  // as a display-only observed row, never an invented handle.
  const merged = mergeLinkedIdentities({
    conversations: { items: [{ channel: 'phone', peer: null }] },
    entries: {
      items: [
        { entry: 'call', channel: 'phone', remoteHandle: null, occurredAt: '2026-10-21T10:00:00.000Z' },
      ],
    },
  });
  assert.equal(merged.rows.length, 1, 'one row for the handle-less phone channel');
  assert.equal(merged.rows[0].system, 'phone');
  assert.equal(merged.rows[0].externalId, null, 'no handle is invented');
  assert.equal(merged.rows[0].source, 'observed');
  assert.equal(merged.channelCount, 1);
});

test('826e377c review giro-5: the handle-less channel renders without Collega', async () => {
  const timeline = {
    ...TIMELINE,
    conversations: { available: true, count: 1, truncated: false, items: [], unthreadedMessages: 0, unthreadedCalls: 1 },
    entries: {
      available: true, count: 1, truncated: false,
      items: [
        {
          entry: 'call', id: 'k-1', conversationId: null, channel: 'phone', direction: 'inbound',
          sync: 'completed', durationSec: 120, teamAuthorId: null,
          remoteHandle: null, errorCode: null, occurredAt: '2026-10-21T10:00:00.000Z',
        },
      ],
    },
  };
  const mount = await renderCard(stubClient({
    profile: { ...PROFILE_BARE, externalIdentities: [] },
    timeline,
  }));
  const text = mount.textContent;
  assert.ok(!text.includes('nessun canale osservato'), 'a calls-only customer names its channel');
  assert.ok(text.includes('senza identificativo'), 'the handle-less channel reads honestly');
  const rows = mount.findAll('p').filter((node) => (node.getAttribute('data-channel') ?? '') !== ''
    && node.getAttribute('class') === 'bo-scheda-identity');
  assert.equal(rows.length, 1, 'one row for the handle-less phone channel');
  assert.equal(rows[0].getAttribute('data-channel'), 'phone');
  const buttons = mount.findAll('button').filter((node) => node.textContent === 'Collega');
  assert.deepEqual(buttons, [], 'no Collega without a handle to link');
});

test('826e377c: every labeled observed channel lists read-only, with no buttons', () => {
  // Owner split: manual Collega/Scollega is a follow-up voce, so the section
  // lists every labeled channel from the messages and offers no action.
  const merged = mergeLinkedIdentities({
    conversations: { items: [] },
    entries: {
      items: [
        { channel: 'whatsapp', remoteHandle: '+39 000 000 001' },
        { channel: 'sms', remoteHandle: '+39 000 000 002' },
        { channel: 'gmail', remoteHandle: 'ada.rossi@example.it' },
      ],
    },
  });
  assert.equal(merged.rows.length, 3, 'one row per observed channel');
  const byChannel = Object.fromEntries(merged.rows.map((row) => [row.system, row]));
  for (const system of ['whatsapp', 'sms', 'gmail']) {
    assert.equal(byChannel[system].source, 'observed');
    assert.ok(!('linked' in byChannel[system]), `${system} carries no linked flag`);
    assert.ok(!('linkable' in byChannel[system]), `${system} carries no linkable flag`);
  }
});

test('826e377c: held identities are not listed in the read-only section', async () => {
  // Owner split: the section reads only observed identities. Held rows stay
  // in the profile and in the Clienti CANALI column, never here.
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE_BARE,
      externalIdentities: [
        { system: 'whatsapp', externalId: '+39 000 000 001' },
        { system: 'sms', externalId: '+39000000002' },
      ],
    },
    timeline: {
      ...TIMELINE,
      conversations: { available: true, count: 0, truncated: false, items: [], unthreadedMessages: 0, unthreadedCalls: 0 },
      entries: { available: true, count: 0, truncated: false, items: [] },
    },
  }));
  const text = mount.textContent;
  assert.ok(text.includes('Nessun canale osservato'), 'held rows alone name no observed channel');
  assert.ok(!text.includes('+39 000 000 001'), 'no held handle leaks into the section');
  const buttons = mount.findAll('button')
    .filter((node) => ['Collega', 'Scollega', 'Conferma'].includes(node.textContent));
  assert.deepEqual(buttons, [], 'no link buttons without the follow-up voce');
});

test('826e377c: observed rows on any labeled channel render with no buttons', async () => {
  const timeline = {
    ...TIMELINE,
    conversations: { available: true, count: 1, truncated: false, items: [], unthreadedMessages: 0, unthreadedCalls: 0 },
    entries: {
      available: true, count: 2, truncated: false,
      items: [
        {
          entry: 'message', id: 'm-wa', conversationId: 't-wa', channel: 'whatsapp', direction: 'inbound',
          sync: 'received', body: 'Buongiorno', teamAuthorId: null,
          remoteHandle: '+39 000 000 001', errorCode: null, occurredAt: '2026-10-20T09:00:00.000Z',
        },
        {
          entry: 'message', id: 'm-sms', conversationId: 't-sms', channel: 'sms', direction: 'inbound',
          sync: 'received', body: 'Ci vediamo domani', teamAuthorId: null,
          remoteHandle: '+39 000 000 002', errorCode: null, occurredAt: '2026-10-20T10:00:00.000Z',
        },
      ],
    },
  };
  const mount = await renderCard(stubClient({
    profile: { ...PROFILE_BARE, externalIdentities: [] },
    timeline,
  }));
  const text = mount.textContent;
  assert.ok(text.includes('+39 000 000 002'), 'the sms channel still lists, display-only');
  const rows = mount.findAll('p').filter((node) => (node.getAttribute('data-channel') ?? '') !== ''
    && node.getAttribute('class') === 'bo-scheda-identity');
  assert.equal(rows.length, 2, 'one row per observed identity');
  const buttons = mount.findAll('button')
    .filter((node) => ['Collega', 'Scollega', 'Conferma'].includes(node.textContent));
  assert.deepEqual(buttons, [], 'the read-only section offers no link buttons');
});

test('2f2d22f2: a customer with no linked offer links the company card, never another customer offer', async () => {
  // Voce 4ec1fe6d (supervisore 17/11, supersedes the hidden card): c1 has no
  // own offer but is linked to co1, so the offer card links the company card
  // instead of hiding. The anti-leak half of this test stays: no offer row
  // from anywhere is ever shown here.
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    },
    companyProfile: {
      customerProfileContract: 1,
      subject: { resource: 'company', id: 'co1' },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'proposal', stage: 'proposal', name: 'Pacchetto sede' }],
      },
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    },
  }));
  const text = mount.textContent;
  const titles = mount.findAll('h4').map((node) => node.textContent);
  assert.ok(titles.includes('Offerta'), 'the offer card links the company offers');
  assert.ok(text.includes('Palestra Esempio'), 'the card names the linked company');
  const offerSection = mount.findAll('section').find((node) => (
    String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-card-offer')
  ));
  const link = offerSection?.findAll('a')[0] ?? null;
  assert.equal(link?.getAttribute('href'), '#/customer-card/company/co1', 'the link opens the company card');
  assert.ok(!text.includes('Nessuna offerta firmata'), 'no confirmed-none line without an offer');
  assert.ok(!text.includes('Preventivo 10 ingressi'), 'no offer from anywhere is shown');
});

test('2f2d22f2: a half-readable commercial page keeps the offer card with its unavailable line', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: { available: false, items: null, reason: 'the commercial package is not composed' },
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    },
  }));
  const text = mount.textContent;
  const titles = mount.findAll('h4').map((node) => node.textContent);
  assert.ok(titles.includes('Offerta'), 'the half-readable offer card stays');
  assert.ok(text.includes('offerte non disponibili'), 'the unavailable side reads a fixed Italian line');
  assert.ok(!text.includes('Nessuna offerta firmata'), 'a half read never claims a confirmed none');
});

test('2f2d22f2: the card names its customer to the shell breadcrumb, once per name', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const titles = [];
  const view = createCustomerCardView({
    doc, mount, client: stubClient(), onCustomerTitle: (title) => { titles.push(title); },
  });
  await view.renderCard('contact', 'c1');
  await view.renderCard('contact', 'c1');
  assert.deepEqual(titles, ['Guido Presti'], 'the name fires once, not on every re-read');
});

test('2f2d22f2 review #722 P2-1: another customer with the same name re-narrows the breadcrumb', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const titles = [];
  const view = createCustomerCardView({
    doc, mount, client: stubClient(), onCustomerTitle: (title) => { titles.push(title); },
  });
  await view.renderCard('contact', 'c1');
  // Same name on another customer (the router repainted plain «Clienti» on
  // entry): the dedup must not swallow the second narrowing.
  await view.renderCard('contact', 'c2');
  assert.deepEqual(titles, ['Guido Presti', 'Guido Presti'], 'same name, other customer: the crumb narrows again');
});

test('2f2d22f2 review #722 P2-1: re-entering the same card after navigation restores the name', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const titles = [];
  const view = createCustomerCardView({
    doc, mount, client: stubClient(), onCustomerTitle: (title) => { titles.push(title); },
  });
  await view.renderCard('contact', 'c1');
  // The operator leaves the card (the router repaints plain «Clienti»)
  // and comes back on the same scheda with the same hash.
  view.invalidate();
  await view.renderCard('contact', 'c1');
  assert.deepEqual(titles, ['Guido Presti', 'Guido Presti'], 're-entry restores «Clienti / <nome>»');
});

test('2f2d22f2 review #722 P2-2: a card read resolving after navigation never titles the new screen', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const titles = [];
  let releaseCard;
  const cardGate = new Promise((resolve) => { releaseCard = resolve; });
  const inner = stubClient();
  const slowClient = {
    ...inner,
    async request(path, options = {}) {
      if (path.includes('/card/')) await cardGate;
      return inner.request(path, options);
    },
  };
  const view = createCustomerCardView({
    doc, mount, client: slowClient, onCustomerTitle: (title) => { titles.push(title); },
  });
  const pending = view.renderCard('contact', 'c1');
  // The operator navigates on (Calendario) while the card read is in flight.
  view.invalidate();
  releaseCard();
  await pending;
  assert.deepEqual(titles, [], 'the stale read stays silent on the new screen');
});

test('2f2d22f2: a failed card read clears the shell breadcrumb', async () => {
  const failure = Object.assign(new Error('PostgreSQL storage is unavailable'), { status: 503 });
  const doc = createFakeDocument();
  const mount = createMount();
  const titles = [];
  const view = createCustomerCardView({
    doc, mount, client: stubClient({ cardError: failure }), onCustomerTitle: (title) => { titles.push(title); },
  });
  await view.renderCard('contact', 'c1');
  assert.deepEqual(titles, [null], 'the shell falls back to plain Clienti');
});

test('backlog:32820692: attachments render on the card: thumbnail, player, icon with name', async () => {
  const photo = {
    entry: 'message', id: 'm-photo', conversationId: 't1', channel: 'whatsapp', direction: 'inbound',
    sync: 'received', body: null, teamAuthorId: null, remoteHandle: '+39 333 1234567', errorCode: null,
    occurredAt: '2026-10-20T09:00:00.000Z',
    attachment: { kind: 'photo', name: null, size: 1234, ref: 'media-photo-1', preview: null },
  };
  const voice = {
    entry: 'message', id: 'm-voice', conversationId: 't1', channel: 'whatsapp', direction: 'inbound',
    sync: 'received', body: null, teamAuthorId: null, remoteHandle: '+39 333 1234567', errorCode: null,
    occurredAt: '2026-10-20T09:01:00.000Z',
    attachment: { kind: 'audio', name: null, size: null, ref: 'media-voice-1', preview: null },
  };
  const hostile = {
    entry: 'message', id: 'm-doc', conversationId: 't1', channel: 'instagram', direction: 'inbound',
    sync: 'received', body: null, teamAuthorId: null, remoteHandle: 'guido.presti', errorCode: null,
    occurredAt: '2026-10-20T09:02:00.000Z',
    attachment: { kind: 'document', name: '<script>alert(1)</script>.pdf', size: 42, ref: 'media-doc-1', preview: null },
  };
  const timeline = {
    ...TIMELINE,
    entries: { available: true, count: 3, truncated: false, items: [photo, voice, hostile] },
  };
  const mount = await renderCard(stubClient({ timeline }));
  const imgs = mount.findAll('img');
  assert.equal(imgs.length, 1, 'the photo shows one thumbnail');
  assert.equal(imgs[0].getAttribute('src'), 'media-photo-1');
  const players = mount.findAll('audio');
  assert.equal(players.length, 1, 'the voice note shows one player');
  assert.equal(players[0].getAttribute('src'), 'media-voice-1');
  assert.equal(players[0].getAttribute('controls'), '');
  assert.ok(mount.textContent.includes('<script>alert(1)</script>.pdf'), 'the document name reads as text');
  assert.deepEqual(mount.findAll('script'), [], 'a hostile filename never becomes markup');
});

// Voce 714433c2: Dettagli has Modifica with Salva and Annulla. Salva PATCHes
// the contact and re-reads the card; Annulla re-reads without writing.
const OPPORTUNITY_ONLY_PROFILE = {
  ...PROFILE,
  opportunities: {
    available: true, count: 1, countIsComplete: true, truncated: false,
    items: [{ id: 'o1', status: 'qualification', name: 'Pacchetto 10 ingressi' }],
  },
  quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
};

/** A client stub that records writes (method + parsed body) and serves reads from the base stub. */
const recordingClient = (base, onWrite = null) => {
  const writes = [];
  return {
    writes,
    async request(path, opts = {}) {
      enforceAdminWriteGate(path, opts);
      const method = opts?.method ?? 'GET';
      if (method === 'GET') return base.request(path);
      const body = opts?.body === undefined ? undefined : JSON.parse(String(opts.body));
      writes.push({ path, method, body });
      if (typeof onWrite === 'function') return onWrite({ path, method, body });
      return { ok: true };
    },
  };
};

const flushClicks = async (times = 3) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('714433c2: Modifica opens the edit form and Salva PATCHes the contact, then re-reads', async () => {
  const seen = [];
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');

  const edit = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details');
  assert.ok(edit, 'the Dettagli Modifica button exists');
  edit.dispatch('click');
  const save = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-details');
  const cancel = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'cancel-details');
  assert.ok(save, 'Salva is in the form');
  assert.ok(cancel, 'Annulla is in the form');

  const byName = (name) => [...mount.findAll('input'), ...mount.findAll('textarea')].find((node) => node.getAttribute('name') === name);
  byName('firstName').value = 'Guido';
  byName('lastName').value = 'Presti';
  byName('email').value = 'guido@palestra-esempio.it';
  save.dispatch('click');
  await flushClicks();

  assert.equal(client.writes.length, 1, 'one write for the save');
  assert.equal(client.writes[0].path, '/api/contacts/c1', 'Salva PATCHes the contact');
  assert.equal(client.writes[0].method, 'PATCH', 'the save is a PATCH');
  assert.deepEqual(client.writes[0].body,
    { firstName: 'Guido', lastName: 'Presti', email: 'guido@palestra-esempio.it' },
    'only the editable keys travel, exactly as typed');
  assert.deepEqual(seen, [{ message: 'Dati salvati', error: false }], 'the save toasts in Italian');
  assert.ok(mount.textContent.includes('Dettagli'), 'the re-read card shows Dettagli again');
});

test('Dettagli › Modifica › Salva sends ONE PATCH, however many times it fires (production 07/11)', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base, () => pending.then(() => ({ ok: true })));
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  const save = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-details');
  save.dispatch('click');
  save.dispatch('click');
  await flushClicks();
  save.dispatch('click');
  assert.equal(save.disabled, true, 'Salva is off while the PATCH is in flight');
  release();
  await flushClicks(8);
  const patches = client.writes.filter((write) => write.method === 'PATCH');
  assert.equal(patches.length, 1, 'one PATCH /contacts/<id> for one Salva');
  assert.equal(patches[0].path, '/api/contacts/c1');
});

// Dan 11/11 (cta-loading): saving the name showed no sign of work on the
// button. While the PATCH is in flight Salva reads «Salvo…», is busy for
// assistive tech and refuses a second press; a refusal gives it back as
// «Salva» with the error next to it.
test('cta-loading: Dettagli Salva reads «Salvo…» while saving and «Salva» again after a refusal', async () => {
  let fail;
  const pending = new Promise((_, reject) => { fail = reject; });
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base, () => pending);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, toast: () => {} }).renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  const save = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-details');
  mount.findAll('input').find((node) => node.getAttribute('name') === 'firstName').value = 'Guido';
  save.dispatch('click');
  save.dispatch('click');
  await flushClicks();
  assert.equal(save.textContent, 'Salvo…', 'the button says it is saving');
  assert.equal(save.getAttribute('aria-busy'), 'true', 'busy for assistive tech');
  assert.equal(save.disabled, true, 'off while saving');
  assert.equal(client.writes.filter((write) => write.method === 'PATCH').length, 1, 'a double tap is one PATCH');
  fail(Object.assign(new Error('boom'), { code: 'BOOM', status: 500 }));
  await flushClicks(8);
  assert.equal(save.textContent, 'Salva', 'the label comes back after the refusal');
  assert.equal(save.getAttribute('aria-busy'), null, 'no longer busy');
  assert.equal(save.disabled, false, 'pressable again to retry');
  const fieldError = mount.findAll('small').find((node) => (node.getAttribute('class') ?? '') === 'field-error');
  assert.ok(fieldError && fieldError.textContent !== '', 'the refusal reads next to Salva');
});

test('a contact typed without Azienda shows no Azienda on the scheda (production 07/11)', async () => {
  assert.equal(NO_COMPANY_NAME, 'Senza azienda', 'the same reserved name customer-data writes');
  assert.equal(shownCompanyName({ company: { id: 'k0', name: 'Senza azienda', placeholder: true } }), null);
  assert.equal(shownCompanyName({ company: { id: 'k1', name: 'Palestra Esempio' } }), 'Palestra Esempio');
  // A real company shows whatever its name is — never hidden by name.
  assert.equal(shownCompanyName({ company: { id: 'k2', name: 'Senza azienda', placeholder: false } }), 'Senza azienda');
  assert.equal(shownCompanyName({ company: null }), null);
  const card = { ...CARD, company: { id: 'k0', name: NO_COMPANY_NAME, placeholder: true } };
  const mount = await renderCard(stubClient({ card, profile: OPPORTUNITY_ONLY_PROFILE }));
  assert.ok(!mount.textContent.includes(NO_COMPANY_NAME), 'the reserved company never reads as an Azienda');
  const facts = mount.findAll('span').filter((node) => node.getAttribute('class') === 'bo-scheda-fact-label');
  assert.ok(!facts.some((node) => node.textContent === 'Azienda'), 'no Azienda row for it');
});

// Voce 5e13c9ef: saving Dettagli with an email another customer holds is
// refused 409 CONFLICT by the server (contact-service EMAIL_TAKEN_MESSAGE).
// The scheda must show that message, not the generic retry line.
test('5e13c9ef: Dettagli Salva on a taken email shows the 409 message', async () => {
  const seen = [];
  const taken = () => {
    throw Object.assign(new Error('Questa email è già di un altro cliente'), { code: 'CONFLICT', status: 409 });
  };
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base, taken);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  const save = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-details');
  assert.ok(save, 'Salva is in the form');
  mount.findAll('input').find((node) => node.getAttribute('name') === 'email').value = 'altrui@palestra-esempio.it';
  save.dispatch('click');
  await flushClicks();

  const fieldError = mount.findAll('small').find((node) => (node.getAttribute('class') ?? '') === 'field-error'
    && node.textContent !== '');
  assert.equal(fieldError?.textContent, 'Questa email è già di un altro cliente',
    'the field names the 409 reason, not the generic retry line');
  assert.deepEqual(seen, [{ message: 'Questa email è già di un altro cliente', error: true }],
    'the toast names the 409 reason too');
});

// Voce 5e13c9ef: detailsRefusalText names the 409 and keeps everything else.
test('5e13c9ef: detailsRefusalText maps the 409, keeps other failures generic', async () => {
  const taken = Object.assign(new Error('Questa email è già di un altro cliente'), { code: 'CONFLICT', status: 409 });
  assert.equal(detailsRefusalText(taken), 'Questa email è già di un altro cliente',
    'the server Italian sentence reaches the screen');
  const bare409 = Object.assign(new Error('Request failed (409)'), { code: 'CONFLICT', status: 409 });
  assert.equal(detailsRefusalText(bare409), 'Questa email è già di un altro cliente',
    'a 409 without a readable message reads our own words');
  const codeOnly = Object.assign(new Error('Questa email è già di un altro cliente'), { code: 'CONFLICT' });
  assert.equal(detailsRefusalText(codeOnly), 'Questa email è già di un altro cliente',
    'the CONFLICT code alone is enough, like PHONE_ALREADY_HELD');
  const technical = Object.assign(new Error('duplicate key value violates unique constraint'), { status: 409 });
  assert.equal(detailsRefusalText(technical), 'Questa email è già di un altro cliente',
    'a technical message never reaches the screen');
  const gone = Object.assign(new Error('Not Found'), { code: 'NOT_FOUND', status: 404 });
  assert.equal(detailsRefusalText(gone), 'Salvataggio non riuscito. Riprova più tardi.',
    'a 404 keeps the generic retry line');
  const network = Object.assign(new TypeError('fetch failed'), { status: 0 });
  assert.equal(detailsRefusalText(network), 'Salvataggio non riuscito. Riprova più tardi.',
    'a network fault keeps the generic retry line');
});

// Voce 5e13c9ef: any other save failure keeps the generic retry line.
test('5e13c9ef: Dettagli Salva on a 500 keeps the generic retry line', async () => {
  const seen = [];
  const failing = () => {
    throw Object.assign(new Error('boom'), { code: 'UNKNOWN', status: 500 });
  };
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base, failing);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-details').dispatch('click');
  await flushClicks();

  const fieldError = mount.findAll('small').find((node) => (node.getAttribute('class') ?? '') === 'field-error'
    && node.textContent !== '');
  assert.equal(fieldError?.textContent, 'Salvataggio non riuscito. Riprova più tardi.',
    'a 500 keeps the generic retry line');
  assert.deepEqual(seen, [{ message: 'Salvataggio non riuscito. Riprova più tardi.', error: true }],
    'the toast keeps the generic retry line too');
});

test('two renders racing paint one scheda, so there is one Dettagli Salva', async () => {
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCustomerCardView({ doc, mount, client: base });
  await Promise.all([view.renderCard('contact', 'c1'), view.renderCard('contact', 'c1')]);
  const panels = mount.childNodes.filter((node) => node.getAttribute?.('class') === 'bo-scheda');
  assert.equal(panels.length, 1, 'only the newest render lands');
  const edits = mount.findAll('button').filter((node) => node.getAttribute('data-action') === 'edit-details');
  assert.equal(edits.length, 1, 'one Modifica, so one form and one Salva');
});

test('714433c2: Annulla drops the edits with no write and re-reads the card', async () => {
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  const byName = (name) => [...mount.findAll('input'), ...mount.findAll('textarea')].find((node) => node.getAttribute('name') === name);
  byName('firstName').value = 'Inventato';
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'cancel-details').dispatch('click');
  await flushClicks();

  assert.deepEqual(client.writes, [], 'Annulla writes nothing');
  assert.ok(!mount.textContent.includes('Inventato'), 'the dropped edit is not on screen');
  assert.ok(mount.textContent.includes('Dettagli'), 'the card re-read after Annulla');
});

test('714433c2: Aggiungi nota POSTs the operator note and re-reads the timeline', async () => {
  const seen = [];
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');

  const noteInput = mount.findAll('textarea').find((node) => node.getAttribute('name') === 'noteBody');
  assert.ok(noteInput, 'the note field names its purpose for assistive tech');
  noteInput.value = 'Richiamare giovedì';
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'add-note').dispatch('click');
  await flushClicks();

  assert.equal(client.writes.length, 1, 'one write for the note');
  assert.equal(client.writes[0].path, '/api/customer-hub/notes', 'the note goes to the hub notes route');
  assert.equal(client.writes[0].method, 'POST', 'the note is a POST');
  assert.deepEqual(client.writes[0].body,
    { resource: 'contact', id: 'c1', body: 'Richiamare giovedì' },
    'the note carries its subject and plain-text body');
  assert.deepEqual(seen, [{ message: 'Nota aggiunta in cima alla cronologia', error: false }], 'the note toasts in Italian');
});

// Voce 714433c2: lo stato si cambia da un menu. The menu moves the shown
// opportunity through the governed stage workflow, offering only the legal
// moves: the transitions the workflow allows from the shown stage, never the
// current stage again, never the governed system state approval_pending (it
// is entered only through the approval gate). Every voice reads Italian.
test('714433c2: Cambia stato lists the legal moves in Italian and moves the opportunity', async () => {
  const seen = [];
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base, () => ({ output: { outcome: 'stage_changed' } }));
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');

  assert.ok(mount.textContent.includes('Pacchetto 10 ingressi · Qualificazione'),
    'the offer line shows the opportunity with its Italian stage');
  const change = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'change-offer-stage');
  assert.ok(change, 'the Cambia stato menu button exists');
  assert.equal(change.getAttribute('aria-haspopup'), 'menu', 'the button announces its menu');
  change.dispatch('click');
  const voices = mount.findAll('button').filter((node) => node.getAttribute('data-stage') !== null);
  const labels = voices.map((node) => node.textContent);
  // qualification allows proposal/approval_pending/lost; approval_pending is
  // a system state, so only proposta and persa are offered — with the
  // board's labels (26afd13657c5), like the state pill and the offer page.
  assert.deepEqual(labels, ['Proposta', 'Persa'], 'from qualificazione only Proposta and Persa are offered');
  assert.ok(!voices.some((node) => node.getAttribute('data-stage') === 'qualification'),
    'the current stage key is not a voice');
  assert.ok(!voices.some((node) => node.getAttribute('data-stage') === 'approval_pending'),
    'the governed system state is never a voice');
  assert.ok(!labels.some((label) => label === 'discovery' || label === 'proposal' || label === 'negotiation'),
    'no raw stage key reaches the screen');

  voices.find((node) => node.getAttribute('data-stage') === 'proposal').dispatch('click');
  await flushClicks();

  assert.equal(client.writes.length, 1, 'one write for the stage move');
  assert.equal(client.writes[0].path, '/api/opportunities/o1/stage', 'the move goes through the governed stage route');
  assert.equal(client.writes[0].method, 'POST', 'the move is a POST');
  assert.deepEqual(client.writes[0].body, { targetStage: 'proposal' }, 'the move names its target stage');
  assert.deepEqual(seen, [{ message: 'Stato aggiornato', error: false }], 'the move toasts in Italian');
});

// Voce 714433c2: the menu mirror is pinned to the governed transition table
// of the opportunity service — not to a stubbed client. Every stage offers
// exactly its legal moves minus the governed system state, and nothing else.
test('714433c2: the menu targets match the real transition table on every stage', () => {
  assert.deepEqual(CARD_TRANSITIONS, SERVICE_TRANSITIONS,
    'the card mirror is the governed table, not a copy that can drift');
  for (const stage of OPPORTUNITY_STAGES) {
    const targets = offerStageTargets(stage);
    const legal = (SERVICE_TRANSITIONS[stage] ?? []).filter((key) => key !== 'approval_pending');
    assert.deepEqual(targets, legal, `from ${stage} the menu offers exactly the legal non-system moves`);
    assert.ok(!targets.includes('approval_pending'), `from ${stage} the system state is never offered`);
    assert.ok(!targets.includes(stage), `from ${stage} the current stage is never offered`);
  }
});

test('714433c2: an approval-gated move toasts the approval, and a quote line carries no menu', async () => {
  const seen = [];
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const client = recordingClient(base, () => ({ output: { outcome: 'approval_required' } }));
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'change-offer-stage').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-stage') === 'proposal').dispatch('click');
  await flushClicks();
  assert.deepEqual(seen, [{ message: 'Stato aggiornato: serve un\u2019approvazione', error: false }],
    'an approval-gated move says so honestly');

  // The default fixture reads a quote line with no opportunity behind it:
  // there is no offer stage to move, so no menu (backlog 1e939a362c7c: a
  // quote WITH an opportunity moves that opportunity).
  const quoteMount = await renderCard(stubClient());
  assert.ok(quoteMount.textContent.includes('Preventivo 10 ingressi'), 'the fixture reads a quote line');
  assert.equal(
    quoteMount.findAll('button').filter((node) => node.getAttribute('data-action') === 'change-offer-stage').length,
    0,
    'a quote line without an opportunity carries no stage menu',
  );
});

// Voce 714433c2: «Nuova offerta» and «Nuovo appuntamento» start with the
// shown customer already chosen. Since Dan 06/11 (offer) and 11/11
// (appointment) both open a window over the scheda instead of navigating.
test('714433c2: quick actions open their windows over the scheda with the customer already chosen', async () => {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
  const navs = [];
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client: stubClient({ profile: OPPORTUNITY_ONLY_PROFILE }), storage,
    navigate: (hash) => navs.push(hash),
  }).renderCard('contact', 'c1');

  const byAction = (action) => mount.findAll('button').find((node) => node.getAttribute('data-action') === action);
  // Voce 2c1c0e149cf9: Offerta opens the «Crea con l'AI / Compila
  // manualmente» menu like the other creation points, never a direct window.
  byAction('new-offer').dispatch('click');
  assert.equal(byAction('new-offer').getAttribute('aria-expanded'), 'true', 'Offerta opens its menu');
  const byVoice = (voice) => mount.findAll('button').find((node) => node.getAttribute('data-voice') === voice);
  assert.ok(byVoice('ai'), 'the Crea con l\u2019AI voice exists');
  assert.ok(byVoice('ai').textContent.includes("Crea con l'AI"), 'the AI voice reads as in the other menus');
  const manual = byVoice('manual');
  assert.ok(manual, 'the Compila manualmente voice exists');
  // Dan 06/11: Compila manualmente opens its window over the scheda (see
  // tests/admin-offer-panel.test.js) — no navigation, no stash.
  manual.dispatch('click');
  assert.deepEqual(navs, [], 'Nuova offerta stays on the scheda');
  assert.ok(mount.findAll('div').some((node) => node.getAttribute('data-offer-panel') === 'open'), 'the offer window opens');
  assert.equal(storage.getItem('accordo.bo.customer-pick.offer'), null, 'no page handoff is needed');
  assert.equal(storage.getItem('accordo.bo.customer-pick.appointment'), null,
    'no appointment pick leaks from the offer voice');

  // Dan 11/11: Nuovo appuntamento opens its window over the scheda too (see
  // tests/admin-appointment-panel.test.js) — no navigation, no stash, and
  // only one window at a time.
  byAction('new-appointment').dispatch('click');
  assert.deepEqual(navs, [], 'Nuovo appuntamento stays on the scheda');
  assert.ok(mount.findAll('div').some((node) => node.getAttribute('data-appointment-panel') === 'open'),
    'the appointment window opens');
  assert.ok(!mount.findAll('div').some((node) => node.getAttribute('data-offer-panel') === 'open'),
    'the offer window steps aside');
  assert.equal(storage.getItem('accordo.bo.customer-pick.appointment'), null, 'no page handoff is needed');
});

test('2c1c0e149cf9: the scheda matches the prototype — action order, violet AI, offer menu, recap, suggeriti', async () => {
  const profile = {
    ...PROFILE,
    workTasks: {
      available: true, count: 2, countIsComplete: true, truncated: false,
      items: [
        { id: 'w1', status: 'open', name: 'Richiamare per la prova', openedByType: 'agent' },
        { id: 'w2', status: 'done', name: 'Inviare il listino' },
      ],
    },
  };
  const mount = await renderCard(stubClient({ profile, calls: CALLS }));
  // Prototype order: Chiama, WhatsApp, Email, Appuntamento, Offerta, ✦ Chiedi all'AI.
  const actions = mount.findAll('button')
    .filter((node) => ['call-customer', 'compose-whatsapp', 'compose-email', 'new-appointment', 'new-offer', 'quick-ask-ai']
      .includes(node.getAttribute('data-action')))
    .map((node) => node.getAttribute('data-action'));
  assert.deepEqual(actions,
    ['call-customer', 'compose-whatsapp', 'compose-email', 'new-appointment', 'new-offer', 'quick-ask-ai'],
    'Appuntamento before Offerta, the AI tile last');
  // The AI tile wears the assistant violet, never the plain tile style.
  const ask = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'quick-ask-ai');
  assert.ok(String(ask.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-tile-ai'),
    'the AI tile carries the violet class');
  // Offerta is a menu like the other creation points, never a direct window.
  const offer = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'new-offer');
  offer.dispatch('click');
  assert.equal(offer.getAttribute('aria-expanded'), 'true', 'Offerta opens its menu');
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-voice') === 'ai'),
    'the Crea con l\u2019AI voice exists');
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-voice') === 'manual'),
    'the Compila manualmente voice exists');
  assert.ok(!mount.findAll('div').some((node) => node.getAttribute('data-offer-panel') === 'open'),
    'no offer window before a voice is chosen');
  // The violet recap panel replaces the standalone summary and calls cards.
  assert.ok(mount.textContent.includes('✦ Recap per Guido Presti'), 'the recap names the customer');
  assert.ok(mount.textContent.includes('Vista per'), 'the Vista per tabs exist');
  assert.deepEqual(
    mount.findAll('button').filter((node) => node.getAttribute('data-vista') !== null)
      .map((node) => node.getAttribute('data-vista')),
    ['chiamate', 'messaggi', 'appuntamenti'], 'the three viste in prototype order');
  const chiamate = mount.findAll('button').find((node) => node.getAttribute('data-vista') === 'chiamate');
  assert.equal(chiamate.getAttribute('data-active'), 'true', 'Chiamate is the default vista');
  const heads = mount.findAll('h4').map((node) => node.textContent);
  assert.ok(!heads.includes('✦ Riepilogo AI'), 'no standalone summary card');
  assert.ok(!heads.includes('Chiamate'), 'no standalone calls card');
  // Voce 2c1c0e149cf9 (design check 14/11): the recap's PROSSIME AZIONI
  // is the only copy of the open tasks — no «Prossimi passi» card repeats
  // it below. The agent-opened step carries the prototype «✦ suggeriti» mark.
  assert.ok(mount.textContent.includes('Prossime azioni'), 'the recap lists the next actions');
  assert.ok(!mount.textContent.includes('Prossimi passi'), 'no duplicate Prossimi passi card under the recap');
  assert.ok(mount.textContent.includes('✦ suggeriti'), 'the AI-suggested step is marked');
});

test('voce 2c1c0e149cf9 (design check 14/11): the «Vista per» tabs are history-chip pills on their own row, never big stacked buttons', async () => {
  // bo:shots at 1440: the ui-btn base painted the vista tabs big and
  // stacked in the 300px right column. The guard reads the override rule in
  // styles.css, the same metrics as the cronologia pills.
  const css = readFileSync(new URL('../apps/admin/public/styles.css', import.meta.url), 'utf8');
  const labelRules = [...css.matchAll(/\.bo-scheda-viste-label\s*\{([^}]*)\}/g)].map((match) => match[1]);
  assert.ok(labelRules.length > 0, 'the viste label rule exists in styles.css');
  assert.ok(labelRules.some((body) => /flex\s*:\s*1\s+1\s+100%/.test(body)),
    'the label takes its own row above the pills');
  const tabRules = [...css.matchAll(/\.bo-scheda-viste\s+\.bo-scheda-vista\.ui-btn\s*\{([^}]*)\}/g)]
    .map((match) => match[1]);
  assert.ok(tabRules.length > 0, 'the vista pill override exists in styles.css');
  const tabs = tabRules[tabRules.length - 1];
  assert.ok(/height\s*:\s*30px/.test(tabs), 'the tabs are chip-high (30px)');
  assert.ok(/border-radius\s*:\s*99px/.test(tabs), 'the tabs are pills');
  assert.ok(/font-size\s*:\s*12\.5px/.test(tabs), 'the tabs read at chip size');
});

test('review #654: a contact without Azienda picks its own placeholder id under the person name, never «Senza azienda»', async () => {
  // #616: «Nuova offerta» opens its window over the scheda; the pick it
  // files under is the companyId the window's Crea offerta posts.
  const pickFor = async (card, profile) => {
    const base = stubClient({ card, profile });
    const posts = [];
    const client = {
      async request(path, options = {}) {
        if (path === '/api/opportunities' && options.method === 'POST') {
          posts.push(JSON.parse(String(options.body)));
          return { id: 'o-new' };
        }
        return base.request(path, options);
      },
    };
    const doc = createFakeDocument();
    const mount = createMount();
    await createCustomerCardView({ doc, mount, client, navigate: () => {}, spaceId: 'presti', toast: () => {} })
      .renderCard('contact', 'c1');
    mount.findAll('button').find((node) => node.getAttribute('data-action') === 'new-offer').dispatch('click');
    // Voce 2c1c0e149cf9: Offerta is a menu — the manual voice opens the window.
    mount.findAll('button').find((node) => node.getAttribute('data-voice') === 'manual').dispatch('click');
    const panel = mount.findAll('div').find((node) => node.getAttribute('data-offer-panel') === 'open');
    assert.ok(panel, 'the offer window opens');
    assert.ok(!panel.textContent.includes('deve avere un’azienda'), 'the placeholder company is a company: no block');
    const input = (name) => panel.findAll('input').find((node) => node.getAttribute('name') === name);
    input('offer-title').value = 'Pacchetto 10 PT';
    input('offer-value').value = '350';
    input('offer-owner').value = 'Elena';
    await panel.__submit();
    assert.equal(posts.length, 1, 'one offer is filed');
    assert.ok(!mount.textContent.includes(NO_COMPANY_NAME), 'the placeholder name never reads on screen');
    return posts[0].companyId;
  };
  const ownProfile = {
    ...OPPORTUNITY_ONLY_PROFILE,
    identity: {
      ...OPPORTUNITY_ONLY_PROFILE.identity,
      company: null,
      contact: { ...OPPORTUNITY_ONLY_PROFILE.identity.contact, companyId: 'k-own' },
    },
  };
  // The card API names no company for the placeholder (customer-data profile).
  const viaApi = await pickFor({ ...CARD, company: null }, ownProfile);
  assert.equal(viaApi, 'k-own', 'the offer files under the contact own placeholder');
  // A server still naming the flagged placeholder: same pick, never its name.
  const viaOld = await pickFor({ ...CARD, company: { id: 'k-own', name: NO_COMPANY_NAME, placeholder: true } }, ownProfile);
  assert.equal(viaOld, 'k-own');
  // The flag (backlog:ac65e448fcb4) hides the placeholder; a real company
  // with that name still shows.
  assert.equal(shownCompanyName({ company: { name: 'Senza azienda', placeholder: true } }), null);
  assert.equal(shownCompanyName({ company: { name: '  Senza azienda ', placeholder: false } }), 'Senza azienda');
});

// Backlog e9b4fc2f: «Scrivi» opens the composer inside the scheda with the
// customer's own channels. Email is linked (Gmail), WhatsApp has the number
// but no linked connection — it reads switched off with its Connettori link.
// A channel without any address (Messenger) names that instead. Invia posts
// the preselected recipient, never a caller-supplied address.
const COMPOSER_CONNECTORS = {
  connectors: [
    // A real connection row always names its account (readSyncState):
    // review #648 — a linked Email with no valid sender is not sendable.
    { channel: 'email', status: 'active', connectionKey: 'gmail-1', account: 'studio@palestra-esempio.it' },
    { channel: 'instagram', status: 'active', connectionKey: 'ig-1' },
  ],
};

function composerClient({ connectors = COMPOSER_CONNECTORS, profile = null, onPost = null, onResume = null } = {}) {
  const base = stubClient();
  const posts = [];
  const resumes = [];
  return {
    posts,
    resumes,
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if (path.startsWith('/api/connectors')) return connectors;
      if (path === '/api/profile') {
        if (profile instanceof Error) throw profile;
        if (!profile) throw Object.assign(new Error('no profile'), { status: 404 });
        return profile;
      }
      if (path === '/api/customer-hub/messages' && (options.method ?? 'GET') === 'POST') {
        posts.push(JSON.parse(options.body));
        if (onPost) return onPost(posts.length);
        return { channel: 'email', to: 'guido@palestra-esempio.it', jobId: 'job-1' };
      }
      if (path.startsWith('/api/customer-hub/messages?')) {
        resumes.push(path);
        if (onResume) return onResume(resumes.length);
        return { channel: 'email', to: 'guido@palestra-esempio.it', jobId: 'job-1' };
      }
      return base.request(path, options);
    },
  };
}

// Voce a935af6a6d19: the space profile links the operator's Gmail mailbox
// while no email channel connection exists — the owner's 03/11 case.
const COMPOSER_GMAIL_PROFILE = {
  member: { name: 'Daniele Pelleri', email: 'daniele.pelleri@gmail.com', role: 'owner' },
  connections: {
    available: true,
    reason: null,
    items: [
      { connector: 'calendar', status: 'connected', account: 'daniele.pelleri@gmail.com' },
      { connector: 'gmail', status: 'connected', account: 'daniele.pelleri@gmail.com' },
    ],
  },
};

const flushComposer = async (rounds = 6) => {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolve) => { setImmediate(resolve); });
  }
};

async function openComposerMount({ client = composerClient(), spaceId = 'presti', toast = undefined, role = undefined } = {}) {
  const toasts = [];
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, spaceId, toast: toast ?? ((message) => toasts.push(message)),
    wait: () => Promise.resolve(),
    ...(role !== undefined ? { role: () => role } : {}),
  }).renderCard('contact', 'c1');
  const write = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email');
  assert.ok(write, 'an Email action exists');
  write.dispatch('click');
  await flushComposer();
  const panel = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  assert.ok(panel, 'the composer panel opens inside the scheda');
  return { mount, panel, toasts, client };
}

test('e9b4fc2f: Email opens the composer with the customer channels', async () => {
  const { panel } = await openComposerMount();
  const text = panel.textContent;
  assert.ok(text.includes('Scrivi al cliente'), 'the panel names its purpose');
  for (const label of ['Email', 'WhatsApp', 'Instagram']) {
    assert.ok(text.includes(label), `the ${label} channel is offered`);
  }
  assert.ok(text.includes('guido@palestra-esempio.it'), 'the email recipient is preselected');
  const radios = panel.findAll('input').filter((node) => node.getAttribute('name') === 'composer-channel');
  const byValue = (value) => radios.find((node) => node.getAttribute('value') === value);
  assert.ok(byValue('email'), 'the email channel row exists');
  assert.equal(byValue('email').getAttribute('disabled'), null, 'the linked email channel is selectable');
  assert.equal(byValue('whatsapp').getAttribute('disabled'), 'disabled', 'WhatsApp without a connection is switched off');
  assert.ok(text.includes('non collegato'), 'the off channel says it is not linked');
  const connectors = panel.findAll('a').find((node) => node.getAttribute('data-action') === 'composer-connectors');
  assert.ok(connectors, 'the off channel links to Connettori');
  assert.equal(connectors.getAttribute('href'), '#/connettori');
  assert.ok(!panel.textContent.includes('mailto:'), 'no mailto: in the composer either');
});

test('e9b4fc2f: Invia posts the preselected recipient through the outbox route', async () => {
  const { panel, toasts, client } = await openComposerMount();
  const area = panel.findAll('textarea')[0];
  assert.ok(area, 'the composer has its text field');
  area.value = 'Certo, domani alle 18.';
  const subject = panel.findAll('input').find((node) => String(node.getAttribute('class') ?? '').includes('composer-subject'));
  if (subject) subject.value = 'Re: Preventivo';
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send').dispatch('click');
  await flushComposer();
  assert.equal(client.posts.length, 1, 'exactly one send is queued');
  const [post] = client.posts;
  assert.equal(post.channel, 'email');
  assert.equal(post.text, 'Certo, domani alle 18.');
  assert.equal(post.resource, 'contact');
  assert.equal(post.id, 'c1');
  assert.ok(!('to' in post), 'the recipient stays server-derived: the panel never sends one');
  assert.deepEqual(toasts, ['Messaggio in consegna'], 'the operator reads the queued confirmation');
});

// Production 06/11: the web answered 504 BO_SEND_PENDING after 51 s, the
// worker mailed at +2.5 min, and the panel said «non inviato» — a re-tap
// minted a new key and would have mailed twice.
const pendingSend = () => Object.assign(new Error('Invio in attesa'), {
  status: 504, code: 'BO_SEND_PENDING', requestId: 'req-1', claimId: 'claim-1',
});
const composerSendButton = (panel) => panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send');
const typeAndSend = async (panel, value = 'Certo, domani alle 18.') => {
  panel.findAll('textarea')[0].value = value;
  composerSendButton(panel).dispatch('click');
  await flushComposer(12);
};

// backlog:d998cf15f011 (giro UX 11/11): the composer draft is kept per
// customer like Gmail — through ✕ and Esc, through any re-read of the
// scheda (a save elsewhere, the way back from another screen) — and goes
// only after a send the server accepted. The state lived inside the quick
// actions, so every re-read made it new and the draft was lost.
async function draftView(client = composerClient()) {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCustomerCardView({ doc, mount, client, spaceId: 'presti', toast: () => {}, wait: () => Promise.resolve() });
  await view.renderCard('contact', 'c1');
  const open = async () => {
    mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
    await flushComposer();
    return mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  };
  const type = (panel, value) => {
    const text = panel.findAll('textarea')[0];
    text.value = value;
    text.dispatch('input');
  };
  const leaveAndComeBack = async (other = null) => {
    view.invalidate();
    while (mount.firstChild) mount.removeChild(mount.firstChild);
    if (other !== null) await view.renderCard('contact', other);
    await view.renderCard('contact', 'c1');
  };
  return { mount, view, open, type, leaveAndComeBack };
}

test('d998cf15f011: the draft survives ✕, Esc and a re-read of the same scheda', async () => {
  const { mount, view, open, type } = await draftView();
  let panel = await open();
  type(panel, 'Ciao Guido, ti confermo');
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  assert.equal(mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open'), undefined, '✕ closes');
  await view.renderCard('contact', 'c1');
  panel = await open();
  assert.equal(panel.findAll('textarea')[0].value, 'Ciao Guido, ti confermo', 'back after ✕ and a re-read');
  type(panel, 'Ciao Guido, ti confermo domani');
  panel.dispatch('keydown', { key: 'Escape' });
  await view.renderCard('contact', 'c1');
  panel = await open();
  assert.equal(panel.findAll('textarea')[0].value, 'Ciao Guido, ti confermo domani', 'back after Esc and a re-read');
});

test('d998cf15f011: the draft survives leaving the scheda and coming back, and stays with its customer', async () => {
  const { open, type, leaveAndComeBack } = await draftView();
  const panel = await open();
  type(panel, 'Bozza per Guido');
  panel.dispatch('keydown', { key: 'Escape' });
  await leaveAndComeBack();
  assert.equal((await open()).findAll('textarea')[0].value, 'Bozza per Guido', 'back from another screen');
});

test('d998cf15f011: another customer opens an empty composer, the first one keeps its draft', async () => {
  const client = composerClient();
  const base = client.request.bind(client);
  client.request = async (path, options = {}) => {
    if (path === '/api/customer-hub/card/contact/c2') return { ...CARD, subject: { resource: 'contact', id: 'c2' }, name: 'Altra Persona' };
    return base(path, options);
  };
  const { open, type, view, leaveAndComeBack } = await draftView(client);
  const panel = await open();
  type(panel, 'Solo per Guido');
  panel.dispatch('keydown', { key: 'Escape' });
  view.invalidate();
  await view.renderCard('contact', 'c2');
  assert.equal((await open()).findAll('textarea')[0].value, '', 'the other customer starts empty');
  await leaveAndComeBack();
  assert.equal((await open()).findAll('textarea')[0].value, 'Solo per Guido');
});

test('d998cf15f011: a sent message empties the draft, also after a re-read', async () => {
  const { open, type, view } = await draftView();
  const panel = await open();
  type(panel, 'Certo, domani alle 18.');
  composerSendButton(panel).dispatch('click');
  await flushComposer(12);
  await view.renderCard('contact', 'c1');
  assert.equal((await open()).findAll('textarea')[0].value, '', 'nothing comes back after the send');
});

test('d998cf15f011: a send retried after a re-read keeps its message key', async () => {
  const keys = [];
  const client = composerClient({
    onPost: () => { throw Object.assign(new Error('gateway'), { status: 504, code: 'UNKNOWN' }); },
  });
  const base = client.request.bind(client);
  client.request = async (path, options = {}) => {
    if (path === '/api/customer-hub/messages' && options.method === 'POST') keys.push(JSON.parse(options.body).messageKey);
    return base(path, options);
  };
  const { open, type, view } = await draftView(client);
  let panel = await open();
  type(panel, 'Certo, domani alle 18.');
  composerSendButton(panel).dispatch('click');
  await flushComposer(12);
  panel.dispatch('keydown', { key: 'Escape' });
  await view.renderCard('contact', 'c1');
  panel = await open();
  assert.equal(panel.findAll('textarea')[0].value, 'Certo, domani alle 18.', 'the unsent text is still there');
  composerSendButton(panel).dispatch('click');
  await flushComposer(12);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1], 'the same message keeps the same key: the server finds its own request');
});

test('composer window hangs off the view, outside the sticky side columns', async () => {
  const { mount, panel } = await openComposerMount();
  assert.equal(panel.parentNode, mount, 'a fixed window inside a sticky column would sit under the next column');
});

test('send pending: a 504 BO_SEND_PENDING reads the same request back, never a second POST', async () => {
  const client = composerClient({
    onPost: () => { throw pendingSend(); },
    onResume: (round) => {
      if (round < 3) throw pendingSend();
      return { channel: 'email', to: 'guido@palestra-esempio.it', jobId: 'job-1' };
    },
  });
  const { panel, toasts } = await openComposerMount({ client });
  await typeAndSend(panel);
  await flushComposer(24);
  assert.equal(client.posts.length, 1, 'exactly one POST');
  assert.equal(client.resumes.length, 3, 'the queued request is read back until it settles');
  assert.ok(client.resumes.every((path) => path.includes('requestId=req-1') && path.includes('claimId=claim-1')),
    'the read-back names the 504 request and its claim');
  assert.ok(client.resumes.every((path) => path.includes('spaceId=presti')),
    'the read-back names the space, like every other customer-hub read');
  assert.deepEqual(toasts, ['Messaggio in consegna'], 'the settled send reads as delivered');
});

test('send pending: while queued the panel says so and Invia is busy, not «non inviato»', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = composerClient({
    onPost: () => { throw pendingSend(); },
    onResume: async () => { await gate; throw pendingSend(); },
  });
  const { panel } = await openComposerMount({ client });
  await typeAndSend(panel);
  const send = composerSendButton(panel);
  assert.equal(send.getAttribute('disabled'), 'disabled', 'Invia is off while the message is queued');
  assert.equal(send.textContent, 'Invio…');
  assert.ok(panel.textContent.includes('In consegna'), 'the panel says the message is on its way');
  assert.ok(!panel.textContent.includes('non inviato'), 'a queued message never reads as not sent');
  release();
});

test('send pending: still queued after the wait, a re-tap reuses the same key', async () => {
  const client = composerClient({
    onPost: () => { throw pendingSend(); },
    onResume: () => { throw pendingSend(); },
  });
  const { panel } = await openComposerMount({ client });
  await typeAndSend(panel);
  await flushComposer(200);
  assert.ok(panel.textContent.includes('Ancora in coda'), 'the panel says the message is still queued');
  assert.equal(composerSendButton(panel).getAttribute('disabled'), null, 'Invia comes back after the wait');
  composerSendButton(panel).dispatch('click');
  await flushComposer(12);
  assert.equal(client.posts.length, 2);
  assert.equal(client.posts[1].messageKey, client.posts[0].messageKey,
    'the same message re-tapped carries the same key: the server finds its own request');
});

test('send pending: an edited message or a definitive failure gets a fresh key', async () => {
  const client = composerClient({
    onPost: (n) => {
      if (n === 1) throw Object.assign(new Error('gateway'), { status: 504, code: 'UNKNOWN' });
      if (n === 3) throw Object.assign(new Error('rifiutato'), { status: 400, code: 'BO_SEND_BODY_REFUSED' });
      throw Object.assign(new Error('gateway'), { status: 504, code: 'UNKNOWN' });
    },
  });
  const { panel } = await openComposerMount({ client });
  await typeAndSend(panel, 'Primo testo');
  await typeAndSend(panel, 'Primo testo');
  assert.equal(client.posts[1].messageKey, client.posts[0].messageKey, 'an unknown outcome keeps the key');
  await typeAndSend(panel, 'Primo testo');
  await typeAndSend(panel, 'Primo testo');
  assert.notEqual(client.posts[3].messageKey, client.posts[2].messageKey, 'a refused send drops the key');
  await typeAndSend(panel, 'Testo cambiato');
  assert.notEqual(client.posts[4].messageKey, client.posts[3].messageKey, 'an edited message is a new message');
});

test('send pending: reopening the composer stops the old read-back, which never touches the new form', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = composerClient({
    onPost: () => { throw pendingSend(); },
    onResume: async () => { await gate; return { channel: 'email', to: 'guido@palestra-esempio.it', jobId: 'job-1' }; },
  });
  const { mount, panel, toasts } = await openComposerMount({ client });
  await typeAndSend(panel);
  assert.equal(client.resumes.length, 1, 'the first read-back is in flight');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  release();
  await flushComposer(24);
  assert.equal(client.resumes.length, 1, 'the stale send reads back no more');
  assert.deepEqual(toasts, [], 'the stale send neither toasts nor re-renders');
  const send = composerSendButton(panel);
  assert.equal(send.getAttribute('disabled'), null, 'the new form Invia is not held busy by the old send');
  assert.ok(!panel.textContent.includes('In consegna'), 'the new form shows no status of the old send');
});

test('send pending: the log names code, status and request, never the claim or the text', async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => { logged.push(args); };
  try {
    const client = composerClient({
      onPost: () => { throw pendingSend(); },
      onResume: () => ({ channel: 'email', to: 'guido@palestra-esempio.it', jobId: 'job-1' }),
    });
    const { panel } = await openComposerMount({ client });
    await typeAndSend(panel, 'Testo riservato');
    await flushComposer(12);
  } finally {
    console.error = original;
  }
  const pending = logged.filter(([label]) => label === '[bo] invio in attesa');
  assert.equal(pending.length, 1, 'the pending send is logged once');
  assert.deepEqual(pending[0][1], { code: 'BO_SEND_PENDING', status: 504, requestId: 'req-1' });
  assert.ok(!JSON.stringify(logged).includes('claim-1'), 'the claim id never reaches the log');
  assert.ok(!JSON.stringify(logged).includes('Testo riservato'), 'the message text never reaches the log');
});

test('send pending: a trailing space or newline keeps the same key', async () => {
  const client = composerClient({
    onPost: () => { throw Object.assign(new Error('gateway'), { status: 504, code: 'UNKNOWN' }); },
  });
  const { panel } = await openComposerMount({ client });
  await typeAndSend(panel, 'Primo testo');
  await typeAndSend(panel, 'Primo testo  \n');
  assert.equal(client.posts[1].messageKey, client.posts[0].messageKey, 'whitespace around the text is the same message');
});

test('send pending: a transient miss of the read-back keeps waiting, never «non inviato»', async () => {
  const client = composerClient({
    onPost: () => { throw pendingSend(); },
    onResume: (round) => {
      if (round === 1) throw Object.assign(new Error('status'), { status: 502, code: 'BO_SEND_STATUS_FAILED' });
      if (round === 2) throw new TypeError('Failed to fetch');
      if (round === 3) throw Object.assign(new Error('slow'), { status: 429, code: 'UNKNOWN' });
      return { channel: 'email', to: 'guido@palestra-esempio.it', jobId: 'job-1' };
    },
  });
  const { panel, toasts } = await openComposerMount({ client });
  await typeAndSend(panel);
  await flushComposer(40);
  assert.equal(client.resumes.length, 4, 'gateway, network and rate limit do not stop the read-back');
  assert.deepEqual(toasts, ['Messaggio in consegna']);
  assert.equal(client.posts.length, 1);
});

test('send pending: the worker verdict failed ends the wait with an error and a fresh key', async () => {
  const client = composerClient({
    onPost: (n) => { if (n === 1) throw pendingSend(); return { channel: 'email', jobId: 'job-2' }; },
    onResume: () => { throw Object.assign(new Error('failed'), { status: 502, code: 'BO_SEND_FAILED' }); },
  });
  const { panel } = await openComposerMount({ client });
  await typeAndSend(panel, 'Stesso testo');
  await flushComposer(12);
  assert.equal(client.resumes.length, 1);
  assert.ok(panel.textContent.includes('non inviato') || panel.textContent.includes('non è partito') || panel.textContent.includes('Riprova'),
    'a failed send says so');
  await typeAndSend(panel, 'Stesso testo');
  assert.notEqual(client.posts[1].messageKey, client.posts[0].messageKey, 'a failed send is retried as a new request');
});

test('send: 408, 425, 429 and 503 keep the key and read as uncertain, not «non inviato»', async () => {
  for (const status of [408, 425, 429, 503]) {
    const client = composerClient({ onPost: () => { throw Object.assign(new Error('later'), { status, code: 'UNKNOWN' }); } });
    const { panel } = await openComposerMount({ client });
    await typeAndSend(panel, 'Testo');
    assert.ok(panel.textContent.includes('Non sappiamo ancora se è partito'), `${status} reads as uncertain`);
    assert.ok(!panel.textContent.includes('non inviato'), `${status} never reads as not sent`);
    await typeAndSend(panel, 'Testo');
    assert.equal(client.posts[1].messageKey, client.posts[0].messageKey, `${status} keeps the key`);
  }
});

test('send: a second message while the first is pending keeps the first key', async () => {
  const client = composerClient({ onPost: () => { throw Object.assign(new Error('gateway'), { status: 504, code: 'UNKNOWN' }); } });
  const { panel } = await openComposerMount({ client });
  await typeAndSend(panel, 'Primo messaggio');
  await typeAndSend(panel, 'Secondo messaggio');
  await typeAndSend(panel, 'Primo messaggio');
  assert.notEqual(client.posts[1].messageKey, client.posts[0].messageKey);
  assert.equal(client.posts[2].messageKey, client.posts[0].messageKey, 'the first message still finds its own request');
});

test('e9b4fc2f: with no linked channel every row is off and Invia stays disabled', async () => {
  const { panel } = await openComposerMount({
    client: composerClient({ connectors: { connectors: [] } }),
  });
  const send = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send');
  assert.ok(send, 'the Invia button exists');
  assert.equal(send.getAttribute('disabled'), 'disabled', 'with nothing linked there is nothing to send on');
});

test('backlog:88ab568cdcba: with no channel the reason sits beside the switched-off Invia, one Collega only', async () => {
  const { panel } = await openComposerMount({
    client: composerClient({ connectors: { connectors: [] } }),
  });
  const send = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send');
  assert.ok(send, 'the Invia button exists');
  assert.equal(send.getAttribute('disabled'), 'disabled', 'with nothing linked there is nothing to send on');
  const hint = panel.findAll('span').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-hint'));
  assert.ok(hint && hint.textContent !== '', 'the reason reads beside the switched-off Invia');
  const links = panel.findAll('a').filter((node) => node.getAttribute('data-action') === 'composer-connectors');
  assert.equal(links.length, 1, 'one way to Connettori, never one per channel');
});

// Voce a935af6a6d19 (acceptance 1): Gmail linked in the space profile, no
// email channel connection — Email reads connected and names its sender.
test('a935af6a6d19: with Gmail linked in the profile Email is connected and shows its sender', async () => {
  const { panel } = await openComposerMount({
    client: composerClient({ connectors: { connectors: [] }, profile: COMPOSER_GMAIL_PROFILE }),
  });
  const text = panel.textContent;
  assert.ok(text.includes('daniele.pelleri@gmail.com'), 'the linked mailbox reads as the sender');
  assert.ok(text.includes('guido@palestra-esempio.it'), 'the customer email still reads as the recipient');
  const radios = panel.findAll('input').filter((node) => node.getAttribute('name') === 'composer-channel');
  const byValue = (value) => radios.find((node) => node.getAttribute('value') === value);
  assert.equal(byValue('email').getAttribute('disabled'), null, 'Email is selectable on the profile Gmail link');
  assert.equal(byValue('whatsapp').getAttribute('disabled'), 'disabled', 'WhatsApp without a connection stays off');
  const links = panel.findAll('a').filter((node) => node.getAttribute('data-action') === 'composer-connectors');
  assert.ok(links.length > 0, 'the truly unlinked channels still link to Connettori');
  const send = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send');
  assert.equal(send.getAttribute('disabled'), null, 'Invia is available on the Gmail-linked Email');
});

// Voce eaa84ccafc53: the pilot merges the profile mailbox into the
// connections as an active email row. The «Da» row names that mailbox and
// the `profile:` connection key never reads as text.
const fromValueOf = (panel) => {
  const row = panel.findAll('div').find((node) => (node.getAttribute('class') ?? '') === 'bo-composer-row'
    && node.childNodes[0]?.textContent === 'Da');
  return row ? row.childNodes[1].textContent : null;
};

test('eaa84ccafc53: a profile-sourced email row fills «Da» with its mailbox', async () => {
  const { panel } = await openComposerMount({
    client: composerClient({
      connectors: { connectors: [{ connectionKey: 'profile:gmail', channel: 'email', account: ' studio@palestra.it ', status: 'active', source: 'profile' }] },
      profile: null,
    }),
  });
  assert.equal(fromValueOf(panel), 'studio@palestra.it', 'Da names the linked mailbox');
  assert.ok(!panel.textContent.toLowerCase().includes('profile:'), 'the connection key never reads as text');
  const radios = panel.findAll('input').filter((node) => node.getAttribute('name') === 'composer-channel');
  assert.equal(radios.find((node) => node.getAttribute('value') === 'email').getAttribute('disabled'), null);
});

test('eaa84ccafc53: without the email row the profile Gmail still fills «Da»; a key never does', async () => {
  const old = await openComposerMount({
    client: composerClient({ connectors: { connectors: [] }, profile: COMPOSER_GMAIL_PROFILE }),
  });
  assert.equal(fromValueOf(old.panel), 'daniele.pelleri@gmail.com', 'the old shape is unchanged');
  const keyOnly = await openComposerMount({
    client: composerClient({
      connectors: { connectors: [{ connectionKey: 'profile:gmail', channel: 'email', account: 'profile:gmail', status: 'active' }] },
      profile: null,
    }),
  });
  assert.equal(fromValueOf(keyOnly.panel), '', 'a key posing as an account is never a sender');
  assert.ok(!keyOnly.panel.textContent.toLowerCase().includes('profile:'));
});

// Review #648 P1: the synthetic profile row is no channel connection — its
// `profile:` key never travels in the send payload; the server derives the
// route from the space mailbox.
test('review #648: a profile-sourced email row sends no connectionKey', async () => {
  for (const row of [
    { connectionKey: 'profile:gmail', channel: 'email', account: 'studio@palestra.it', status: 'active', source: 'profile' },
    { connectionKey: 'PROFILE:gmail', channel: 'email', account: 'studio@palestra.it', status: 'active' },
  ]) {
    const client = composerClient({ connectors: { connectors: [row] } });
    const { panel } = await openComposerMount({ client });
    assert.equal(fromValueOf(panel), 'studio@palestra.it');
    await typeAndSend(panel, 'Ciao Guido');
    assert.equal(client.posts.length, 1, `${row.connectionKey}: the send goes out`);
    assert.equal(client.posts[0].channel, 'email');
    assert.equal('connectionKey' in client.posts[0], false, `${row.connectionKey}: the synthetic key is never sent`);
  }
  // A real connection still sends its own key.
  const real = composerClient();
  const { panel } = await openComposerMount({ client: real });
  await typeAndSend(panel, 'Ciao Guido');
  assert.equal(real.posts[0].connectionKey, 'gmail-1', 'a real connection keeps its route');
});

// Review #648 giro 2 P1: with the synthetic profile row listed first and a
// real email connection after it, the real row routes the send and names
// «Da» — never the synthetic key, never a «Da» the route does not send from.
test('review #648 giro 2: a real email connection wins over the synthetic profile row, whatever the order', async () => {
  for (const syntheticKey of ['profile:gmail', 'PROFILE:Gmail']) {
    const client = composerClient({
      connectors: { connectors: [
        { connectionKey: syntheticKey, channel: 'email', account: 'studio@palestra.it', status: 'active', source: 'profile' },
        { connectionKey: 'real-123', channel: 'email', account: 'reale@studio.it', status: 'active' },
      ] },
    });
    const { panel } = await openComposerMount({ client });
    assert.equal(fromValueOf(panel), 'reale@studio.it', `${syntheticKey}: «Da» names the mailbox the route sends from`);
    await typeAndSend(panel, 'Ciao Guido');
    assert.equal(client.posts.length, 1);
    assert.equal(client.posts[0].connectionKey, 'real-123', `${syntheticKey}: the send queues on the real route`);
    assert.ok(!panel.textContent.toLowerCase().includes('profile:'));
  }
});

// Review #648 P1/P2: «connected» implies a valid sender. A linked Email row
// with no mailbox, or a key (any case) posing as one, reads off with the
// Connettori link — never an enabled channel with an empty «Da».
test('review #648: a linked Email without a valid sender is not sendable', async () => {
  for (const account of ['', '   ', 'PROFILE:gmail', 'Profile:Gmail', 'gmail-1']) {
    const client = composerClient({
      connectors: { connectors: [{ connectionKey: 'gmail-1', channel: 'email', account, status: 'active' }] },
    });
    const { panel } = await openComposerMount({ client });
    const email = panel.findAll('input').find((node) => node.getAttribute('name') === 'composer-channel' && node.getAttribute('value') === 'email');
    assert.equal(email.getAttribute('disabled'), 'disabled', `account «${account}»: Email is off`);
    const off = panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-off'));
    assert.ok(off && off.textContent.includes('Email (guido@palestra-esempio.it)'), `account «${account}»: the off line names Email`);
    assert.ok(off.findAll('a').some((node) => node.getAttribute('data-action') === 'composer-connectors'), 'with its Collega in Connettori link');
    assert.equal(composerSendButton(panel).getAttribute('disabled'), 'disabled', 'nothing to send on');
    assert.ok(!panel.textContent.toLowerCase().includes('profile:'), 'the key never reads as text');
  }
});

// Voce a935af6a6d19 (acceptance 2): a channel with no link anywhere — no
// channel connection and no profile Gmail — reads off with its Collega link.
test('a935af6a6d19: a truly unlinked channel shows Collega to Connettori', async () => {
  const { panel } = await openComposerMount({
    client: composerClient({
      connectors: { connectors: [] },
      profile: {
        member: { name: 'Daniele Pelleri', email: 'daniele.pelleri@gmail.com', role: 'owner' },
        connections: {
          available: true,
          reason: null,
          items: [{ connector: 'gmail', status: 'disconnected', account: '' }],
        },
      },
    }),
  });
  const radios = panel.findAll('input').filter((node) => node.getAttribute('name') === 'composer-channel');
  const byValue = (value) => radios.find((node) => node.getAttribute('value') === value);
  assert.equal(byValue('email').getAttribute('disabled'), 'disabled', 'Email without any link stays off');
  // backlog:bd9ae1482194: nothing linked in the space — one line, no
  // per-channel list.
  assert.ok(panel.textContent.includes('Collega un canale per scrivere a questo cliente'), 'the composer says what to do');
  const link = panel.findAll('a').find((node) => node.getAttribute('data-action') === 'composer-connectors');
  assert.ok(link, 'the off channel links to Connettori');
  assert.equal(link.getAttribute('href'), '#/connettori');
});

// Voce 8ce25b0f445f (P3 review su #588): unlinked channels name the address
// to link in the visible «canale non collegato» line — a phone has no hover.
test('8ce25b0f445f: unlinked channels name their address in the off line', async () => {
  const { panel } = await openComposerMount();
  const off = panel.findAll('p')
    .find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-off'));
  assert.ok(off, 'the off line exists');
  assert.ok(off.textContent.includes('non collegato'), 'the off line says the channel is not linked');
  assert.ok(off.textContent.includes('+39 333 1234567'),
    'the off line names the number to link, readable without hover');
});

// Voce 8ce25b0f445f (P3 review su #588): Email pressed twice while channels
// load paints the newest opening only — no crash, no doubled form.
test('8ce25b0f445f: Email twice while loading paints one panel', async () => {
  const profileReleases = [];
  const connectorReleases = [];
  const slow = composerClient();
  const client = {
    posts: slow.posts,
    async request(path, options = {}) {
      if (path === '/api/profile') {
        return new Promise((_, reject) => profileReleases.push(
          () => reject(Object.assign(new Error('no profile'), { status: 404 }))));
      }
      if (path.startsWith('/api/connectors')) {
        return new Promise((resolve) => connectorReleases.push(() => resolve(COMPOSER_CONNECTORS)));
      }
      return slow.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, spaceId: 'presti' }).renderCard('contact', 'c1');
  // The identities read the space's channel state once on paint
  // (backlog:e381c48581fa): release it first, so only the composer's
  // own reads are counted below.
  for (const release of profileReleases.splice(0)) release();
  await flushComposer();
  for (const release of connectorReleases.splice(0)) release();
  await flushComposer();
  const write = mount.findAll('button')
    .find((node) => node.getAttribute('data-action') === 'compose-email');
  assert.ok(write, 'an Email action exists');
  write.dispatch('click');
  write.dispatch('click');
  assert.equal(profileReleases.length, 2, 'both openings are loading');
  for (const release of profileReleases.splice(0)) release();
  await flushComposer();
  assert.equal(connectorReleases.length, 1, 'only the newest opening keeps loading');
  for (const release of connectorReleases.splice(0)) release();
  await flushComposer();
  const panel = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  assert.ok(panel, 'the composer panel is open');
  const bodies = panel.findAll('div')
    .filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-composer-body'));
  assert.equal(bodies.length, 1, 'the newest opening paints exactly one form');
  assert.ok(!panel.textContent.includes('Leggo i canali collegati'),
    'no stale loading line survives the newest opening');
});

// Voce a935af6a6d19: a revoked Gmail link connects nothing — revocation
// reads like no link, never like a sender.
test('a935af6a6d19: a revoked Gmail link leaves Email off', async () => {
  const { panel } = await openComposerMount({
    client: composerClient({
      connectors: { connectors: [] },
      profile: {
        member: { name: 'Daniele Pelleri', email: null, role: 'owner' },
        connections: {
          available: true,
          reason: null,
          items: [{ connector: 'gmail', status: 'revoked', account: 'daniele.pelleri@gmail.com' }],
        },
      },
    }),
  });
  const radios = panel.findAll('input').filter((node) => node.getAttribute('name') === 'composer-channel');
  const email = radios.find((node) => node.getAttribute('value') === 'email');
  assert.equal(email.getAttribute('disabled'), 'disabled', 'a revoked mailbox connects nothing');
  assert.ok(!panel.textContent.includes('daniele.pelleri@gmail.com'), 'no sender reads from a revoked link');
});

test('e9b4fc2f: the composer names its honest limit and shows the text refusal', async () => {
  const refusal = {
    status: 400,
    code: 'VALIDATION_ERROR',
    message: 'Il messaggio non entra nella cronologia (limite: 2000 caratteri): il testo è lungo',
    details: { field: 'text' },
  };
  const base = composerClient();
  const client = {
    ...base,
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if (path === '/api/customer-hub/messages' && (options.method ?? 'GET') === 'POST') throw refusal;
      return base.request(path, options);
    },
  };
  const { panel } = await openComposerMount({ client });
  assert.ok(panel.textContent.includes('Massimo 2000 caratteri'), 'the composer names its honest limit');
  const area = panel.findAll('textarea')[0];
  assert.ok(area, 'the composer has its text field');
  area.value = `Salve, ${'x'.repeat(1994)}`;
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send').dispatch('click');
  await flushComposer();
  const err = panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('field-error'));
  assert.ok(err, 'the composer has its error line');
  assert.ok(
    String(err.textContent ?? '').includes('limite: 2000 caratteri'),
    'the text refusal names the limit instead of a generic failure',
  );
});

// Voce c2793930850a: the quick actions are equal tiles — Chiama, WhatsApp,
// Email, Appuntamento, Offerta and Chiedi all'AI all carry the tile class,
// so the grid never shows a bare overflowing button. The note field, its
// button and the help sentence live in the note form block inside the card,
// and the ✦ union note keeps its class (its card-text size is CSS).
test('c2793930850a: quick actions are equal tiles, the note form holds field, button and help', async () => {
  const mount = await renderCard(stubClient());
  const byAction = (action) => mount.findAll('button')
    .find((node) => node.getAttribute('data-action') === action);
  for (const action of ['call-customer', 'compose-email', 'new-offer', 'new-appointment']) {
    const tile = byAction(action);
    assert.ok(tile, `the ${action} quick action exists`);
    assert.ok(String(tile.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-tile'),
      `${action} is a tile like the others`);
  }
  const form = mount.findAll('div')
    .find((node) => node.getAttribute('class') === 'bo-scheda-note-form');
  assert.ok(form, 'the note field lives in the note form block');
  assert.ok(form.findAll('textarea').some((node) => node.getAttribute('name') === 'noteBody'),
    'the note field is inside the form');
  assert.ok(form.findAll('button').some((node) => node.getAttribute('data-action') === 'add-note'),
    'the note button is inside the form');
  assert.ok(form.textContent.includes('Non viene inviata a nessuno'),
    'the help sentence stays inside the card form');
  // bo:shots at 1440 cut «Nuovo appuntamento» mid-word (appuntam/ento):
  // overflow-wrap:anywhere shrinks the tile below its longest word, so the
  // tile rule must wrap at spaces (break-word), never inside a word.
  const css = readFileSync(new URL('../apps/admin/public/styles.css', import.meta.url), 'utf8');
  const tileRules = [...css.matchAll(/\.bo-scheda-tile\s*\{([^}]*)\}/g)].map((match) => match[1]);
  assert.ok(tileRules.length > 0, 'the tile rule exists in styles.css');
  // Voce 2c1c0e149cf9: narrower tile rules (the Offerta menu wrap) share the
  // selector — the guard reads the base rule that sets word-break, not the
  // last match.
  const tileRule = tileRules.find((body) => /word-break/.test(body)) ?? tileRules[tileRules.length - 1];
  // 31/10 (bo:shots su 79efbf01): break-word spezza ancora una parola più
  // larga della tessera; la regola giusta non spezza mai dentro una parola.
  assert.ok(/word-break\s*:\s*keep-all/.test(tileRule) && !/overflow-wrap\s*:\s*break-word/.test(tileRule),
    'the tile never breaks inside a word (keep-all, no break-word)');
  assert.ok(!/overflow-wrap\s*:\s*anywhere/.test(tileRule),
    'the tile rule no longer shrinks below its longest word');
});

// Voce d525f4aa48b2: «✦ Chiedi all'AI» in Dettagli apre la barra AI con il
// cliente nel contesto; senza pannello, il bottone indica la barra ⌘K.
test("d525f4aa48b2: Dettagli shows «✦ Chiedi all'AI» beside Modifica and opens the AI bar with the customer in context", async () => {
  const seen = [];
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc,
    mount,
    client: stubClient(),
    onAskAi: (screenId, draft, customer) => seen.push({ screenId, draft, customer }),
  }).renderCard('contact', 'c1');
  const details = mount.findAll('section')
    .find((node) => node.findAll('h4').some((head) => head.textContent === 'Dettagli'));
  assert.ok(details, 'the Dettagli section renders');
  const edit = details.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details');
  const ask = details.findAll('button').find((node) => node.getAttribute('data-action') === 'ask-ai');
  assert.ok(edit, 'Modifica is shown');
  assert.ok(ask, 'the AI voice is shown in Dettagli');
  assert.equal(ask.textContent, "✦ Chiedi all'AI");
  ask.dispatch('click', {});
  assert.deepEqual(seen, [{
    screenId: 'scheda-cliente',
    draft: 'Cliente Guido Presti (contact/c1)',
    customer: { resource: 'contact', id: 'c1' },
  }]);
});

// Voce 2f2d22f2: the prototype's sixth quick action opens the same AI bar
// as the Dettagli voice, with the customer already in the context; without
// a panel it points at the ⌘K bar like the Dettagli voice does.
test("2f2d22f2: the «✦ Chiedi all'AI» quick action opens the AI bar with the customer in context", async () => {
  const seen = [];
  const mount = await renderCard(stubClient());
  const quick = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'quick-ask-ai');
  assert.ok(quick, 'the sixth quick action exists');
  assert.equal(quick.textContent, "✦ Chiedi all'AI");
  const doc = createFakeDocument();
  const mount2 = createMount();
  await createCustomerCardView({
    doc,
    mount: mount2,
    client: stubClient(),
    onAskAi: (screenId, draft, customer) => seen.push({ screenId, draft, customer }),
  }).renderCard('contact', 'c1');
  mount2.findAll('button').find((node) => node.getAttribute('data-action') === 'quick-ask-ai').dispatch('click', {});
  assert.deepEqual(seen, [{
    screenId: 'scheda-cliente',
    draft: 'Cliente Guido Presti (contact/c1)',
    customer: { resource: 'contact', id: 'c1' },
  }], 'the quick tile carries the same context as the Dettagli voice');
});

test("d525f4aa48b2: company schede get «✦ Chiedi all'AI» even without Modifica, and the fallback toasts the ⌘K hint", async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const toasts = [];
  await createCustomerCardView({
    doc,
    mount,
    client: stubClient({
      card: { ...CARD, subject: { resource: 'company', id: 'co1' } },
      profile: { ...PROFILE, identity: {} },
    }),
    toast: (message) => toasts.push(message),
  }).renderCard('company', 'co1');
  const buttons = mount.findAll('button');
  assert.equal(buttons.filter((node) => node.getAttribute('data-action') === 'edit-details').length, 0,
    'a company scheda shows no Modifica');
  const ask = buttons.find((node) => node.getAttribute('data-action') === 'ask-ai');
  assert.ok(ask, 'the AI voice is shown on a company scheda too');
  ask.dispatch('click', {});
  assert.ok(toasts.some((message) => message.includes('⌘K')), 'without a panel the button points at the ⌘K bar');
});

// Voce d525f4aa48b2: nessun «non disponibile:» né «verifiche non complete»
// nella scheda, in ogni combinazione che li stampava (stato, arricchiti,
// riepilogo, chiamate).
test('d525f4aa48b2: the scheda never prints «non disponibile:» or «verifiche non complete»', async () => {
  const variants = {
    'bare card': stubClient(),
    'unreadable enrichment': stubClient({ enriched: null }),
    'recorded calls': stubClient({ calls: CALLS }),
  };
  for (const [label, client] of Object.entries(variants)) {
    const mount = await renderCard(client);
    const text = mount.textContent;
    assert.ok(!text.includes('non disponibile:'), `${label}: no «non disponibile:» on screen`);
    assert.ok(!text.includes('verifiche non complete'), `${label}: no «verifiche non complete» on screen`);
  }
});

// Voce d525f4aa48b2: la frase ✦ delle identità compare una volta sola, anche
// con motivi diversi per ogni scheda unita.
test('d525f4aa48b2: distinct union reasons join into a single ✦ note', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      canonicalIdentity: {
        ...PROFILE.canonicalIdentity,
        members: [
          { ...PROFILE.canonicalIdentity.members[0], reason: 'stesso numero su WhatsApp' },
          { ...PROFILE.canonicalIdentity.members[1], reason: 'stessa email sul form' },
        ],
      },
    },
  }));
  const notes = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-union-note');
  assert.equal(notes.length, 1, 'exactly one union note');
  assert.equal(notes[0].textContent, '✦ stesso numero su WhatsApp · stessa email sul form');
});

// Voce d525f4aa48b2: le quattro tessere condividono un'unica altezza di riga
// (bo:shots del supervisore a 1440 e 390); a 390px la colonna è una sola e
// l'ordine torna quello del DOM — Azioni rapide sopra Tutti i contatti.
test('d525f4aa48b2: tiles share one row height and the phone column stacks actions first', async () => {
  const css = readFileSync(new URL('../apps/admin/public/styles.css', import.meta.url), 'utf8');
  const actionsRules = [...css.matchAll(/\.bo-scheda-actions\s*\{([^}]*)\}/g)].map((match) => match[1]);
  assert.ok(actionsRules.length > 0, 'the actions grid rule exists in styles.css');
  const actionsRule = actionsRules[actionsRules.length - 1];
  assert.ok(/grid-auto-rows\s*:\s*1fr/.test(actionsRule),
    'every grid row — both rows of the 2x2 — shares the same height');
  const phone = css.slice(css.indexOf('@media (max-width: 700px)'));
  assert.ok(/\.bo-scheda-grid\s*>\s*\.bo-scheda-col:nth-child\(2\)\s*\{[^}]*order:\s*0[^}]*\}/.test(phone),
    'at phone width the timeline-first rule stops: Azioni rapide read above Tutti i contatti');
});

/**
 * Campi personalizzati sulla scheda (backlog:434cc39a), contro un server finto.
 *
 * What it must prove: the space-wide fields read on the scheda with this
 * customer's values, an edit rewrites the value through the governed route
 * and re-reads, + Aggiungi campo defines a field for every scheda, and a
 * failed defs read hides the section without failing the scheda.
 */

const FIELD_DEFS = [
  { key: 'amico', label: 'Amico', type: 'si-no', options: [] },
  { key: 'hobby', label: 'Hobby', type: 'testo', options: [] },
];

const FIELD_VALUES = [
  { key: 'amico', label: 'Amico', type: 'si-no', options: [], value: 'sì', updatedAt: '2026-11-03', updatedBy: 'u1' },
  { key: 'hobby', label: 'Hobby', type: 'testo', options: [], value: null, updatedAt: null, updatedBy: null },
];

const flush = async (times = 24) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
};

test('434cc39a: the scheda reads the space fields with this customer values', async () => {
  const mount = await renderCard(stubClient({ fieldDefs: FIELD_DEFS, fieldValues: FIELD_VALUES }));
  const text = mount.textContent;
  assert.ok(text.includes('Campi personalizzati'), 'the section reads');
  assert.ok(text.includes('Amico'), 'the space field reads on the scheda');
  assert.ok(text.includes('sì'), 'the stored value reads');
});

test('the scheda shows a saved Sì/No value from the bare array the server answers (production 07/11)', async () => {
  // Space 2f07eeb9: GET fields/values answered 200 with this exact bare
  // array, and the scheda still showed «Amico verifica L1 —».
  const defs = [{ key: 'amico-verifica-l1', label: 'Amico verifica L1', type: 'si-no', options: [], createdBy: 'u1' }];
  const values = [{
    key: 'amico-verifica-l1', label: 'Amico verifica L1', type: 'si-no', options: [],
    createdBy: 'u1', value: 'sì', updatedAt: '2026-11-07T16:23:09.466Z', updatedBy: 'u1',
  }];
  const client = stubClient({
    onRequest: (path) => {
      if (path === '/api/customer-data/fields') return defs;
      if (path.startsWith('/api/customer-data/fields/values')) return values;
      if (path.startsWith('/api/customer-hub/')) return path.includes('/card/') ? CARD : TIMELINE;
      if (path.startsWith('/api/customer-data/profile/')) return PROFILE;
      if (path.startsWith('/api/customer-data/enriched/')) return ENRICHED;
      if (path.startsWith('/api/call-intelligence/calls/')) return null;
      throw new Error(`unexpected request ${path}`);
    },
  });
  const mount = await renderCard(client);
  const row = mount.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-fact'
    && node.textContent.startsWith('Amico verifica L1'));
  assert.ok(row, 'the field row reads');
  assert.equal(row.childNodes[1].textContent, 'sì', 'the saved value reads, never «—»');
});

test('434cc39a: an edit rewrites the single row and re-reads', async () => {
  let saved = null;
  const client = stubClient({
    fieldDefs: FIELD_DEFS,
    fieldValues: FIELD_VALUES,
    onRequest: (path, body) => {
      if (path === '/api/customer-data/fields') return { definitions: FIELD_DEFS };
      if (path.startsWith('/api/customer-data/fields/values')) return { values: FIELD_VALUES };
      if (path === '/api/customer-data/fields/value') {
        saved = body;
        return { value: { key: body.key, label: 'Amico', type: 'si-no', options: [], value: body.value } };
      }
      if (path.startsWith('/api/customer-hub/')) return path.includes('/card/') ? CARD : TIMELINE;
      if (path.startsWith('/api/customer-data/profile/')) return PROFILE;
      if (path.startsWith('/api/customer-data/enriched/')) return ENRICHED;
      if (path.startsWith('/api/call-intelligence/calls/')) return null;
      throw new Error(`unexpected request ${path}`);
    },
  });
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');
  const edit = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-field:amico');
  assert.ok(edit, 'every field carries its Modifica');
  edit.dispatch('click');
  await flush();
  const save = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-field-value');
  assert.ok(save, 'the edit form carries Salva');
  save.dispatch('click');
  await flush();
  assert.deepEqual(saved, { resource: 'contact', id: 'c1', key: 'amico', value: 'sì' }, 'one governed value write');
  // Verifica Mac 20/11 07:29Z: after Salva the editor closes — the repaint
  // must not bring it back as a draft.
  assert.equal(mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-field-value'), undefined,
    'the edit form is gone after Salva');
  assert.ok(mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-field:amico'),
    'the field reads as a value again');
});

test('434cc39a: + Aggiungi campo defines a space field from the scheda', async () => {
  let defined = null;
  const client = stubClient({
    onRequest: (path, body) => {
      if (path === '/api/customer-data/fields') return { definitions: [] };
      if (path.startsWith('/api/customer-data/fields/values')) return { values: [] };
      if (path === '/api/customer-data/fields/define') {
        defined = body;
        return { definition: { key: 'amico', label: 'Amico', type: 'si-no', options: [] }, replayed: false };
      }
      if (path.startsWith('/api/customer-hub/')) return path.includes('/card/') ? CARD : TIMELINE;
      if (path.startsWith('/api/customer-data/profile/')) return PROFILE;
      if (path.startsWith('/api/customer-data/enriched/')) return ENRICHED;
      if (path.startsWith('/api/call-intelligence/calls/')) return null;
      throw new Error(`unexpected request ${path}`);
    },
  });
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');
  assert.ok(mount.textContent.includes('+ Aggiungi campo'), 'the adder reads even with no fields yet');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'add-field').dispatch('click');
  await flush();
  mount.findAll('input').find((node) => node.getAttribute('name') === 'nuovo-campo-label').value = 'Amico';
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'create-field').dispatch('click');
  await flush();
  assert.equal(defined?.label, 'Amico', 'the define reaches the governed route');
});

test('434cc39a: a failed fields read hides the section, never the scheda', async () => {
  const failure = Object.assign(new Error('PostgreSQL storage is unavailable'), { status: 503 });
  const client = stubClient({
    onRequest: (path) => {
      if (path === '/api/customer-data/fields') throw failure;
      if (path.startsWith('/api/customer-data/fields/values')) throw failure;
      if (path.startsWith('/api/customer-hub/')) return path.includes('/card/') ? CARD : TIMELINE;
      if (path.startsWith('/api/customer-data/profile/')) return PROFILE;
      if (path.startsWith('/api/customer-data/enriched/')) return ENRICHED;
      if (path.startsWith('/api/call-intelligence/calls/')) return null;
      throw new Error(`unexpected request ${path}`);
    },
  });
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');
  const text = mount.textContent;
  assert.ok(!text.includes('Campi personalizzati'), 'no section on a failed read');
  assert.ok(text.includes('Guido Presti'), 'the name still shows');
});

test('every card write carries a submission-owned Idempotency-Key, as the real client demands (production 04/11)', async () => {
  // The real /bo client refuses a mutation without an idempotency key before
  // any request leaves (requireSubmissionContext): «Aggiungi nota» answered
  // «Nota non salvata» in production with no request at all.
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  const writes = [];
  const strict = {
    async request(path, opts = {}) {
      const method = String(opts?.method ?? 'GET').toUpperCase();
      if (method === 'GET') return base.request(path);
      enforceAdminWriteGate(path, opts);
      writes.push({ path, method });
      return { ok: true };
    },
  };
  const seen = [];
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client: strict, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');
  mount.findAll('textarea').find((node) => node.getAttribute('name') === 'noteBody').value = 'Richiamare giovedì';
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'add-note').dispatch('click');
  await flushClicks();
  assert.deepEqual(writes, [{ path: '/api/customer-hub/notes', method: 'POST' }], 'the note leaves with its key');
  // backlog:92829060f8ff: the notice says where the note went (top of the cronologia).
  assert.deepEqual(seen, [{ message: 'Nota aggiunta in cima alla cronologia', error: false }]);
});

// Composer stile Gmail (Dan 04/11): ✕ and Esc close the window but never
// lose the typed text — the draft comes back when Scrivi reopens it.
test('composer gmail: closing keeps the draft and Scrivi brings it back', async () => {
  const { mount, panel } = await openComposerMount();
  const area = panel.findAll('textarea')[0];
  area.value = 'Bozza da non perdere';
  area.dispatch('input');
  const close = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close');
  assert.ok(close, 'the window has a close button');
  close.dispatch('click');
  await flushComposer();
  assert.equal(mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open'), undefined,
    'the composer window is closed');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const reopened = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  assert.ok(reopened, 'Scrivi reopens the window');
  assert.equal(reopened.findAll('textarea')[0].value, 'Bozza da non perdere', 'the draft is restored');
});

// Muse P1 on #588: Scrivi pressed again while open rebuilds the same panel;
// Cmd/Ctrl+Invio must still queue exactly one message.
test('composer gmail: reopen then Cmd+Invio sends exactly once', async () => {
  const { mount, client } = await openComposerMount();
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const panel = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  panel.findAll('textarea')[0].value = 'Una volta sola';
  panel.dispatch('keydown', { key: 'Enter', metaKey: true });
  await flushComposer();
  assert.equal(client.posts.length, 1, 'one keydown, one send');
});

// Muse P2 on #588: arrow keys move the radio with `change`; the shown
// recipient and the sent channel follow it.
test('composer gmail: a keyboard change of channel moves the recipient too', async () => {
  const { panel } = await openComposerMount({
    client: composerClient({ profile: COMPOSER_GMAIL_PROFILE }),
  });
  const radios = panel.findAll('input').filter((node) => node.getAttribute('name') === 'composer-channel');
  const usable = radios.filter((node) => node.getAttribute('disabled') === null);
  assert.ok(usable.length >= 1, 'at least one usable channel');
  for (const radio of usable) {
    radio.dispatch('change');
    const chip = radio.parentNode;
    assert.equal(chip.getAttribute('data-selected'), 'true', 'the pill follows the keyboard choice');
  }
});


// Dan 06/11: a long conversation reads newest first, a page at a time, with
// readable text, and Annulla on Dettagli puts the card back without a reload.
test('the timeline shows the newest 20 first and opens older ones on demand', async () => {
  const items = Array.from({ length: 45 }, (_, index) => ({
    entry: 'message', id: `m${index}`, channel: 'email', direction: 'inbound', sync: 'received',
    body: `Messaggio ${index}`, remoteHandle: 'a@b.it',
    occurredAt: new Date(Date.UTC(2026, 10, 5, 8, index)).toISOString(),
  }));
  // backlog:0d68c387: the page under test is the passages' — no booking rows.
  const mount = await renderCard(stubClient({ timeline: { ...TIMELINE, entries: { available: true, count: 45, truncated: false, items }, appointments: { available: true, count: 0, truncated: false, items: [] } } }));
  const shown = () => mount.findAll('div').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-entry')).map((node) => node.getAttribute('data-entry'));
  assert.equal(shown().length, 20, 'one page');
  assert.equal(shown()[0], 'm44', 'newest first');
  const older = () => mount.findAll('button').find((node) => node.getAttribute('data-action') === 'timeline-older');
  assert.equal(older().textContent, 'Mostra precedenti (25)');
  older().dispatch('click');
  assert.equal(shown().length, 40);
  assert.equal(older().textContent, 'Mostra precedenti (5)');
  older().dispatch('click');
  assert.equal(shown().length, 45);
  assert.equal(older(), undefined, 'no button when everything shows');
});

test('message text reads cleanly and a long one folds behind «Mostra tutto»', async () => {
  const long = `We&#39;ve got news &amp; more \u034f \u034f \u034f ${'parola '.repeat(80)}`;
  const items = [{ entry: 'message', id: 'x1', channel: 'email', direction: 'inbound', sync: 'received', body: long, remoteHandle: 'a@b.it', occurredAt: '2026-11-05T10:00:00.000Z' }];
  const mount = await renderCard(stubClient({ timeline: { ...TIMELINE, entries: { available: true, count: 1, truncated: false, items } } }));
  const body = mount.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-entry-body');
  assert.ok(body.textContent.startsWith("We've got news & more parola"), body.textContent.slice(0, 40));
  assert.ok(!/&#39;|&amp;|\u034f/.test(body.textContent), 'no entity or padding left');
  assert.equal(body.getAttribute('data-folded'), 'true');
  const more = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'entry-expand');
  more.dispatch('click');
  assert.equal(body.getAttribute('data-folded'), 'false');
  assert.equal(more.textContent, 'Mostra meno');
});

// Voce 0c24dc5b88b2: an expanded mail kept only the body and lost its
// subject (live 18/11, Lia Marroni, mail del 14/11 «Certificato medico per
// la prova (Prova E2E)»). The open mail reads subject and body.
test('an expanded mail keeps its subject above the full body', async () => {
  const subject = 'Certificato medico per la prova (Prova E2E)';
  const bodyText = `Buongiorno, in allegato il certificato medico per la prova. ${'Resto del referto. '.repeat(20)}`;
  const items = [{ entry: 'message', id: 'mail1', channel: 'email', direction: 'inbound', sync: 'received', subject, body: bodyText, remoteHandle: 'lia.marroni@esempio.it', occurredAt: '2026-11-14T10:00:00.000Z' }];
  const mount = await renderCard(stubClient({ timeline: { ...TIMELINE, entries: { available: true, count: 1, truncated: false, items } } }));
  const body = mount.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-entry-body');
  assert.ok(body.textContent.includes(subject), 'the closed line names the subject');
  const more = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'entry-expand');
  assert.ok(more, 'a long mail folds behind «Mostra tutto»');
  assert.equal(more.textContent, 'Mostra tutto');
  more.dispatch('click');
  assert.equal(body.getAttribute('data-folded'), 'false');
  assert.ok(body.textContent.includes(subject), 'the open mail keeps the subject');
  assert.ok(body.textContent.includes('Resto del referto.'), 'the open mail reads the full body');
  assert.equal(body.textContent, passageExpandedText(items[0]), 'the open mail reads the expanded passage');
  more.dispatch('click');
  assert.equal(body.getAttribute('data-folded'), 'true');
  assert.equal(more.textContent, 'Mostra tutto');
  assert.ok(body.textContent.includes(subject), 'folding back keeps the subject line');
});

test('Annulla on Dettagli restores the card in place, without re-reading the scheda', async () => {
  const client = stubClient();
  const mount = await renderCard(client);
  const before = client.calls ? client.calls.length : null;
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-action') === 'cancel-details'));
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'cancel-details').dispatch('click');
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-action') === 'edit-details'), 'Modifica is back');
  assert.ok(mount.textContent.includes('Tutti i contatti'), 'the scheda never blanks');
  if (before !== null) assert.equal(client.calls.length, before, 'no re-read of the card');
});

// «Da leggere» (Dan 06/11): the unread inbound messages read «Nuovo» and
// opening the scheda marks them read, up to the newest one.
async function unreadCard({ items, spaceId = 'presti', onMark = null }) {
  const doc = createFakeDocument();
  const mount = createMount();
  const marks = [];
  const base = stubClient();
  const client = {
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if (path.startsWith('/api/customer-hub/timeline/')) {
        return { entries: { available: true, count: items.length, truncated: false, items }, appointments: { available: true, items: [] } };
      }
      if (path === '/api/customer-hub/mark-read') {
        marks.push(JSON.parse(options.body));
        if (onMark) return onMark();
        return { ok: true };
      }
      return base.request(path, options);
    },
  };
  await createCustomerCardView({ doc, mount, client, spaceId }).renderCard('contact', 'c1');
  await flushComposer(6);
  return { mount, marks };
}
const inbound = (id, at, read) => ({ entry: 'message', id, conversationId: 't1', channel: 'email', direction: 'inbound', sync: 'received', body: `testo ${id}`, remoteHandle: 'guido@palestra-esempio.it', occurredAt: at, read });

test('da leggere: unread inbound messages read «Nuovo» and the scheda marks them read up to the newest', async () => {
  const { mount, marks } = await unreadCard({ items: [
    inbound('m1', '2026-11-06T08:00:00.000Z', true),
    inbound('m2', '2026-11-06T09:00:00.000Z', false),
    inbound('m3', '2026-11-06T10:00:00.000Z', false),
    { ...inbound('o1', '2026-11-06T11:00:00.000Z', false), direction: 'outbound', remoteHandle: null },
  ] });
  const unread = mount.findAll('div').filter((node) => node.getAttribute('data-unread') === 'true').map((node) => node.getAttribute('data-entry'));
  assert.deepEqual(unread.sort(), ['m2', 'm3'], 'only unread inbound messages light up, never an outbound one');
  assert.equal(mount.findAll('span').filter((node) => node.textContent === 'Nuovo').length, 2);
  assert.deepEqual(marks, [{ spaceId: 'presti', resource: 'contact', id: 'c1', upTo: '2026-11-06T10:00:00.000Z' }]);
});

test('da leggere: nothing unread or no read state sends no mark, and a refused mark stays silent', async () => {
  const none = await unreadCard({ items: [inbound('m1', '2026-11-06T08:00:00.000Z', true)] });
  assert.deepEqual(none.marks, []);
  const legacy = await unreadCard({ items: [inbound('m1', '2026-11-06T08:00:00.000Z', undefined)] });
  assert.deepEqual(legacy.marks, [], 'an older server without read state is never asked');
  assert.equal(legacy.mount.findAll('div').filter((node) => node.getAttribute('data-unread') !== null).length, 0);
  const refused = await unreadCard({
    items: [inbound('m1', '2026-11-06T08:00:00.000Z', false)],
    onMark: () => { throw Object.assign(new Error('nope'), { status: 404 }); },
  });
  assert.equal(refused.marks.length, 1);
  assert.ok(refused.mount.textContent.includes('testo m1'), 'the scheda stays whole');
});

test('da leggere: badge and mark-read share one rule — no direction or no date never lights up', async () => {
  const { mount, marks } = await unreadCard({ items: [
    { ...inbound('nodir', '2026-11-06T12:00:00.000Z', false), direction: undefined },
    inbound('nodate', null, false),
    inbound('bad', 'ieri', false),
    inbound('ok', '2026-11-06T09:00:00.000Z', false),
  ] });
  const lit = mount.findAll('div').filter((node) => node.getAttribute('data-unread') === 'true').map((node) => node.getAttribute('data-entry'));
  assert.deepEqual(lit, ['ok'], 'only what mark-read can reach lights up');
  assert.deepEqual(marks.map((mark) => mark.upTo), ['2026-11-06T09:00:00.000Z']);
});

// Composer agentico (Dan 05/11): «Chiedi all'AI» writes the text from a
// prompt through POST /api/customer-hub/messages/draft; it never sends.
function draftClient(answer) {
  const inner = composerClient();
  const drafts = [];
  return {
    posts: inner.posts,
    drafts,
    async request(path, options = {}) {
      if (path === '/api/customer-hub/messages/draft') {
        enforceAdminWriteGate(path, options);
        drafts.push(JSON.parse(options.body));
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return inner.request(path, options);
    },
  };
}
const aiParts = (panel) => ({
  input: panel.findAll('input').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-input')),
  go: panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-generate'),
  area: panel.findAll('textarea')[0],
  subject: panel.findAll('input').find((node) => String(node.getAttribute('class') ?? '').includes('composer-subject')),
});

test('composer AI: a prompt fills message and empty subject, editable, and nothing is sent', async () => {
  const client = draftClient({ subject: 'Prova di giovedì', body: 'Ciao Guido, ti aspettiamo giovedì alle 18 per la prova.' });
  const { panel, toasts } = await openComposerMount({ client });
  const { input, go, area, subject } = aiParts(panel);
  assert.ok(input && go, 'the AI row sits in the composer');
  assert.equal(go.textContent, 'Genera');
  input.value = 'ricordagli la prova di giovedì';
  go.dispatch('click');
  await flushComposer();
  assert.deepEqual(client.drafts, [{ spaceId: 'presti', contactId: 'c1', channel: 'email', prompt: 'ricordagli la prova di giovedì' }]);
  assert.equal(area.value, 'Ciao Guido, ti aspettiamo giovedì alle 18 per la prova.');
  assert.equal(subject.value, 'Prova di giovedì');
  assert.equal(go.textContent, 'Rigenera');
  assert.match(panel.textContent, /rileggila e modificala prima di inviare/);
  assert.equal(client.posts.length, 0, 'the draft never sends');
  assert.deepEqual(toasts, []);
});

test('composer AI (backlog:1ca42058): Genera fills the first version at once, previews read before the pick', async () => {
  const versions = {
    corta: 'Ciao Guido!',
    lunga: 'Ciao Guido, ti aspettiamo giovedì alle 18 per la prova in palestra con tutto il team: porta il tappetino e una bottiglia d’acqua, cominciamo puntuali.',
    diretta: 'Guido, ci vediamo giovedì alle 18 per la prova.',
  };
  const client = draftClient({ ...versions, subject: 'Prova di giovedì' });
  const { panel, toasts } = await openComposerMount({ client });
  const { input, go, area, subject } = aiParts(panel);
  area.value = 'Il mio testo';
  input.value = 'ricordagli la prova di giovedì';
  go.dispatch('click');
  await flushComposer();
  assert.equal(area.value, versions.corta, 'Genera fills the field right away with the first version');
  assert.equal(subject.value, 'Prova di giovedì');
  assert.match(panel.textContent, /rileggila e modificala prima di inviare/);
  const picks = panel.findAll('button').filter((node) => node.getAttribute('data-action') === 'composer-ai-pick');
  assert.deepEqual(picks.map((node) => node.getAttribute('data-version')), ['corta', 'lunga', 'diretta']);
  assert.deepEqual(picks.map((node) => node.getAttribute('aria-pressed')), ['true', 'false', 'false'], 'the filled version reads as selected');
  assert.match(panel.textContent, /Scegli la versione da usare/);
  for (const [index, kind] of ['corta', 'lunga', 'diretta'].entries()) {
    assert.equal(picks[index].getAttribute('title'), versions[kind], `${kind} previews its full wording on hover`);
    const preview = picks[index].findAll('span').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-preview'));
    assert.ok(preview, `${kind} shows a visible excerpt`);
    const excerpt = preview.textContent;
    assert.ok(versions[kind].startsWith(excerpt.replace(/…$/, '')), `${kind} excerpt previews its wording`);
  }
  assert.ok(picks[1].findAll('span').pop().textContent.endsWith('…'), 'a long wording truncates the visible excerpt');
  picks[1].dispatch('click');
  await flushComposer();
  assert.equal(area.value, versions.lunga, 'the picked wording fills the message, editable');
  assert.deepEqual(aiPicks(panel).map((node) => node.getAttribute('aria-pressed')), ['false', 'true', 'false']);
  assert.equal(subject.value, 'Prova di giovedì');
  assert.equal(go.textContent, 'Rigenera');
  assert.equal(client.drafts.length, 1, 'a switch never asks the draft route again');
  assert.equal(client.posts.length, 0, 'the draft never sends');
  assert.deepEqual(toasts, []);
  const undo = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo');
  assert.ok(undo, 'Annulla is offered after the pick');
  undo.dispatch('click');
  assert.equal(area.value, 'Il mio testo');
});

// Muse #718 P2: a channel switch between the answer and the pick replaces
// the subject input; the pick fills the live one, never a detached field.
test('composer AI (backlog:01289e73): a pick after a channel switch fills the live subject', async () => {
  const client = draftClient({ corta: 'Ciao!', lunga: 'Ciao Guido, ci vediamo giovedì.', diretta: 'Giovedì alle 18.', subject: 'Prova di giovedì' });
  const { panel } = await openComposerMount({ client });
  const { input, go, area, subject: before } = aiParts(panel);
  input.value = 'ricordagli la prova';
  go.dispatch('click');
  await flushComposer();
  const radios = panel.findAll('input').filter((node) => node.getAttribute('name') === 'composer-channel');
  const byValue = (value) => radios.find((node) => node.getAttribute('value') === value);
  byValue('instagram').dispatch('change');
  byValue('email').dispatch('change');
  const live = aiParts(panel).subject;
  assert.ok(live && live !== before, 'the switch back to Email mounts a new subject field');
  const picks = panel.findAll('button').filter((node) => node.getAttribute('data-action') === 'composer-ai-pick');
  picks[0].dispatch('click');
  await flushComposer();
  assert.equal(area.value, 'Ciao!');
  assert.equal(live.value, 'Prova di giovedì', 'the title lands in the subject the member sees');
});

// Production 10/11 12:41Z (seguito di #718): after a pick the three
// versions stay on screen; switching version refills the field with no new
// draft call, and a hand-edited text is never replaced in silence.
const aiPicks = (panel) => panel.findAll('button').filter((node) => node.getAttribute('data-action') === 'composer-ai-pick');
const threeVersions = {
  corta: 'Ciao Guido!',
  lunga: 'Ciao Guido, ti aspettiamo giovedì alle 18 per la prova con piacere.',
  diretta: 'Guido, ci vediamo giovedì alle 18 per la prova.',
};
async function pickedComposer() {
  const client = draftClient({ ...threeVersions, subject: 'Prova di giovedì' });
  const { panel, toasts } = await openComposerMount({ client });
  const parts = aiParts(panel);
  parts.area.value = 'Il mio testo';
  parts.input.value = 'ricordagli la prova di giovedì';
  parts.go.dispatch('click');
  await flushComposer();
  aiPicks(panel)[2].dispatch('click');
  await flushComposer();
  return { client, panel, toasts, ...parts };
}

test('composer AI: after a pick the three versions stay, the picked one is marked, a switch calls nothing', async () => {
  const { client, panel, area, subject, toasts } = await pickedComposer();
  assert.equal(area.value, threeVersions.diretta);
  assert.equal(subject.value, 'Prova di giovedì');
  const picks = aiPicks(panel);
  assert.deepEqual(picks.map((node) => node.getAttribute('data-version')), ['corta', 'lunga', 'diretta'], 'the three versions stay after the pick');
  assert.deepEqual(picks.map((node) => node.getAttribute('aria-pressed')), ['false', 'false', 'true'], 'the picked version reads as selected');
  picks[0].dispatch('click');
  await flushComposer();
  assert.equal(area.value, threeVersions.corta, 'switching refills the field with the other version');
  assert.deepEqual(aiPicks(panel).map((node) => node.getAttribute('aria-pressed')), ['true', 'false', 'false']);
  assert.equal(subject.value, 'Prova di giovedì');
  assert.equal(client.drafts.length, 1, 'a switch never asks the draft route again');
  assert.equal(client.posts.length, 0, 'the draft never sends');
  assert.deepEqual(toasts, []);
  const undo = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo');
  assert.ok(undo, 'Annulla stays offered');
  undo.dispatch('click');
  assert.equal(area.value, 'Il mio testo');
  assert.deepEqual(aiPicks(panel).map((node) => node.getAttribute('aria-pressed')), ['false', 'false', 'false'], 'Annulla keeps the versions, none selected');
  aiPicks(panel)[1].dispatch('click');
  await flushComposer();
  assert.equal(area.value, threeVersions.lunga, 'after Annulla a pick fills again, no confirmation over the person’s own text');
  assert.equal(client.drafts.length, 1);
});

test('composer AI: a hand-edited text asks inline before a version replaces it, and Tieni il mio keeps it', async () => {
  const { client, panel, area } = await pickedComposer();
  area.value = `${threeVersions.diretta} A presto, Laura`;
  aiPicks(panel)[1].dispatch('click');
  await flushComposer();
  assert.equal(area.value, `${threeVersions.diretta} A presto, Laura`, 'the edits are never replaced in silence');
  assert.match(panel.textContent, /Sostituire il testo modificato/);
  const keep = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-keep');
  assert.ok(keep, 'the member can keep the edited text');
  keep.dispatch('click');
  assert.equal(area.value, `${threeVersions.diretta} A presto, Laura`);
  assert.doesNotMatch(panel.textContent, /Sostituire il testo modificato/);
  assert.deepEqual(aiPicks(panel).map((node) => node.getAttribute('aria-pressed')), ['false', 'false', 'true'], 'the selection stays on the kept version');
  // Replace when confirmed.
  aiPicks(panel)[1].dispatch('click');
  await flushComposer();
  const replace = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-replace');
  assert.ok(replace, 'Sostituisci confirms inline');
  replace.dispatch('click');
  await flushComposer();
  assert.equal(area.value, threeVersions.lunga);
  assert.deepEqual(aiPicks(panel).map((node) => node.getAttribute('aria-pressed')), ['false', 'true', 'false']);
  assert.equal(client.drafts.length, 1, 'no new draft call');
});

// Muse P2 on #737: a second pick while a confirmation is open updates it in
// place; «Tieni il mio» brings back the draft line with Annulla, never the
// first confirmation.
test('composer AI: a second pick over an open confirmation keeps Annulla and Tieni il mio restores the draft line', async () => {
  const { panel, area } = await pickedComposer();
  const edited = `${threeVersions.diretta} A presto, Laura`;
  area.value = edited;
  aiPicks(panel)[1].dispatch('click');
  await flushComposer();
  aiPicks(panel)[0].dispatch('click');
  await flushComposer();
  assert.match(panel.textContent, /versione Corta\?/, 'the open confirmation now names the last pick');
  assert.doesNotMatch(panel.textContent, /versione Lunga\?/);
  assert.equal(panel.findAll('button').filter((node) => node.getAttribute('data-action') === 'composer-ai-keep').length, 1, 'one confirmation, never two');
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-keep').dispatch('click');
  assert.equal(area.value, edited);
  assert.doesNotMatch(panel.textContent, /Sostituire il testo modificato/);
  assert.match(panel.textContent, /rileggila e modificala prima di inviare/, 'the draft line is back');
  const undo = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo');
  assert.ok(undo, 'Annulla stays');
  undo.dispatch('click');
  assert.equal(area.value, 'Il mio testo');
});

test('composer AI: Rigenera asks three new versions that replace the old choice', async () => {
  const { client, panel, go } = await pickedComposer();
  assert.equal(go.textContent, 'Rigenera');
  go.dispatch('click');
  await flushComposer();
  assert.equal(client.drafts.length, 2, 'Rigenera is the one way to ask again');
  const picks = aiPicks(panel);
  assert.equal(picks.length, 3, 'one set of versions, never two');
  assert.deepEqual(picks.map((node) => node.getAttribute('aria-pressed')), ['false', 'false', 'false'], 'new versions start unpicked');
});

// P1 on #859 (Muse review of 9b9df964): `filled` lives in one composer row
// while the person's original (`aiBefore`) survives ✕/Esc in the shared
// draft — a Rigenera after close and reopen filled versions[0] over hand
// edits with no «Sostituire il testo modificato?» confirm, and Annulla could
// no longer bring the edits back.
test('composer AI (backlog:1ca42058): Rigenera after close and reopen keeps hand edits, no silent replace', async () => {
  const client = draftClient({ ...threeVersions, subject: 'Prova di giovedì' });
  const { mount, panel } = await openComposerMount({ client });
  const first = aiParts(panel);
  first.area.value = 'Il mio testo';
  first.input.value = 'ricordagli la prova di giovedì';
  first.go.dispatch('click');
  await flushComposer();
  assert.equal(first.area.value, threeVersions.corta, 'the first Genera fills at once');
  const edited = `${threeVersions.corta} A presto, Laura`;
  first.area.value = edited;
  first.area.dispatch('input');
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  await flushComposer();
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const reopened = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  assert.ok(reopened, 'Scrivi reopens the window');
  const again = aiParts(reopened);
  assert.equal(again.area.value, edited, 'the hand-edited draft survives the reopen');
  assert.equal(again.go.textContent, 'Rigenera');
  again.input.value = 'ricordagli la prova di giovedì';
  again.go.dispatch('click');
  await flushComposer();
  assert.equal(client.drafts.length, 2, 'Rigenera asks the AI again');
  assert.equal(again.area.value, edited, 'the new answer never overwrites hand edits in silence');
  assert.doesNotMatch(reopened.textContent, /Sostituire il testo modificato/, 'no confirm steals the line either: the text simply stays');
  assert.match(reopened.textContent, /rileggila e modificala prima di inviare/, 'the draft line is shown');
  assert.equal(aiPicks(reopened).length, 3, 'the new three versions are still choosable');
  // NOTE (scope of this cure, disclosed in the PR): an explicit pick after
  // the reopen fills at once — the ephemeral `filled` cannot tell an
  // untouched AI draft from hand edits in a rebuilt row. The silent
  // overwrite this test pins is the automatic one (Genera/Rigenera).
  const undo = reopened.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo');
  assert.ok(undo, 'Annulla stays offered');
  undo.dispatch('click');
  assert.equal(again.area.value, 'Il mio testo', 'Annulla still leads back to the person’s own text');
});

// P3 on #859: the 120-char excerpt used a UTF-16 slice and could split a
// surrogate pair (emoji on the cut), painting U+FFFD in the preview.
test('composer AI (backlog:1ca42058): a version excerpt never splits a surrogate pair', async () => {
  const wording = `${'a'.repeat(119)}😀${'b'.repeat(50)}`;
  const client = draftClient({ corta: 'Ciao!', lunga: wording, diretta: 'Guido, ci vediamo.', subject: '' });
  const { panel } = await openComposerMount({ client });
  const { input, go } = aiParts(panel);
  input.value = 'scrivi qualcosa';
  go.dispatch('click');
  await flushComposer();
  const preview = aiPicks(panel)[1].findAll('span')
    .find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-preview'));
  assert.ok(preview, 'the long version shows an excerpt');
  assert.ok(preview.textContent.includes('😀'), 'the emoji survives the truncation');
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(preview.textContent), 'no lone surrogate in the excerpt');
});

test('composer AI (backlog:01289e73): a single-text answer from an older pilot still fills at once', async () => {
  const client = draftClient({ subject: 'Prova di giovedì', body: 'Ciao Guido, ti aspettiamo giovedì alle 18 per la prova.' });
  const { panel } = await openComposerMount({ client });
  const { input, go, area } = aiParts(panel);
  input.value = 'ricordagli la prova di giovedì';
  go.dispatch('click');
  await flushComposer();
  assert.deepEqual(
    panel.findAll('button').filter((node) => node.getAttribute('data-action') === 'composer-ai-pick'),
    [],
    'no choice buttons on a legacy single-text answer',
  );
  assert.equal(area.value, 'Ciao Guido, ti aspettiamo giovedì alle 18 per la prova.');
});

test('composer AI: existing text is replaced with an Annulla that restores it once', async () => {
  const client = draftClient({ body: 'Testo dell’AI' });
  const { panel } = await openComposerMount({ client });
  const { input, go, area, subject } = aiParts(panel);
  area.value = 'Il mio testo';
  subject.value = 'Oggetto mio';
  input.value = 'più cortese';
  go.dispatch('click');
  await flushComposer();
  assert.equal(area.value, 'Testo dell’AI');
  assert.equal(subject.value, 'Oggetto mio', 'a subject the person wrote is never overwritten');
  const undo = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo');
  assert.ok(undo, 'Annulla is offered');
  undo.dispatch('click');
  assert.equal(area.value, 'Il mio testo');
});

test('composer AI: an empty prompt asks for words and sends no request', async () => {
  const client = draftClient({ body: 'x' });
  const { panel } = await openComposerMount({ client });
  const { go } = aiParts(panel);
  go.dispatch('click');
  await flushComposer();
  assert.equal(client.drafts.length, 0);
  assert.match(panel.textContent, /Scrivi cosa vuoi dire al cliente/);
});

// backlog:f48593bb06d4 (verifica produzione 13/11): a refused Genera
// wiped the row with the typed request, and logged a handled state as
// console.error. The request stays, Genera stays switched off with the
// reason beside it, and the operator line is a warn.
test('backlog:f48593bb06d4: AI off or route missing keeps the request, switches Genera off with the reason, warns once', async () => {
  const cases = [
    [Object.assign(new Error('off'), { status: 503, code: 'LLM_SPACE_DISABLED' }), /non è attiva in questo spazio/],
    [Object.assign(new Error('no key'), { status: 503, code: 'LLM_SECRET_UNAVAILABLE' }), /non è ancora configurata/],
    [Object.assign(new Error('nope'), { status: 405 }), /non è ancora disponibile qui/],
  ];
  for (const [error, sentence] of cases) {
    const client = draftClient(error);
    const { panel } = await openComposerMount({ client });
    const { input, go } = aiParts(panel);
    input.value = 'scrivi tu';
    const warned = [];
    const errored = [];
    const realWarn = console.warn;
    const realError = console.error;
    console.warn = (...args) => { warned.push(args); };
    console.error = (...args) => { errored.push(args); };
    try {
      go.dispatch('click');
      await flushComposer();
    } finally {
      console.warn = realWarn;
      console.error = realError;
    }
    assert.deepEqual(errored, [], 'a handled AI-off state is never a console.error');
    const lines = warned.filter((args) => args[0] === '[bo] AI spenta nel composer');
    assert.equal(lines.length, 1, 'AI off leaves one warn line for the operator');
    assert.deepEqual(Object.keys(lines[0][1]).sort(), ['code', 'spaceId', 'status']);
    assert.equal(lines[0][1].code, error.code ?? null);
    assert.equal(lines[0][1].status, error.status);
    assert.ok(!JSON.stringify(warned).includes('scrivi tu'), 'the prompt never reaches the log');
    assert.match(panel.textContent, sentence);
    const after = aiParts(panel);
    assert.equal(after.input, input, 'the request field stays');
    assert.equal(after.input.value, 'scrivi tu', 'the typed request is never lost after a refusal');
    assert.ok(after.go, 'Genera stays in place');
    assert.equal(after.go.getAttribute('disabled'), 'disabled', 'Genera is switched off');
    assert.equal(after.go.getAttribute('aria-disabled'), 'true');
    assert.equal(after.go.textContent, 'Genera', 'never stuck on «Scrivo…»');
    assert.ok(after.area, 'the message field stays for writing by hand');
    assert.ok(!panel.textContent.includes(error.code ?? 'LLM_'), 'no code on screen');
    // Invio in the request asks nothing more.
    input.dispatch('keydown', { key: 'Enter' });
    await flushComposer();
    assert.equal(client.drafts.length, 1, 'no second draft request once the AI is known off');
  }
});

// backlog:f48593bb06d4: the composer knows the space AI state at opening,
// from the read the Assistente panel already probes (/api/assistant/status,
// 200 { enabled, reason } on the pilot). Off: Genera is switched off with
// the reason and who turns it on, before anyone types or waits.
function aiStateClient(status, answer = { body: 'x' }) {
  const inner = draftClient(answer);
  const statusReads = [];
  return {
    posts: inner.posts,
    drafts: inner.drafts,
    statusReads,
    async request(path, options = {}) {
      if (path === '/api/assistant/status') {
        statusReads.push(path);
        if (status instanceof Error) throw status;
        return status;
      }
      return inner.request(path, options);
    },
  };
}
const aiLine = (panel) => panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-line'));

// Review Muse #870 P1/P2: the «off» shapes are the producers' own, never
// a shape made up for the composer. GET /api/assistant/status is served
// by the pilot bridge — accordo-arvo-pilot src/shared/bo-assistant.js,
// mapGateObserved: 200 { spaceId, enabled: false, reason: <gate code>,
// model, purposes, custody } — and read by the Assistente panel under the
// contract of docs/ADMIN.md and tests/admin-assistant.test.js
// ({ freeQuestions: 'disabled', code | reason }, or a refusal carrying the
// code). Every shape is checked against the panel's own reader first: the
// composer and the panel say «AI spenta» on the same answers, and a change
// of reader breaks both here.
const assistantOffShapes = (code) => [
  ['pilot bridge 200', { spaceId: 'presti', enabled: false, reason: code, model: 'gpt-4o-mini', purposes: ['assistant'], custody: 'worker' }],
  ['panel contract, code', { freeQuestions: 'disabled', code }],
  ['panel contract, reason', { freeQuestions: 'disabled', reason: code }],
  ['gate refusal', Object.assign(new Error('refused'), { status: 403, code })],
];

test('backlog:f48593bb06d4: every producer shape of «AI off» is the one the Assistente panel reads as off', () => {
  for (const [name, shape] of assistantOffShapes('LLM_SPACE_DISABLED')) {
    assert.equal(assistantDisabledNotice(shape), ASSISTANT_SPACE_DISABLED_NOTICE, name);
  }
  for (const [name, shape] of assistantOffShapes('LLM_SECRET_UNAVAILABLE')) {
    assert.equal(assistantDisabledNotice(shape), FREE_QUESTION_DISABLED_NOTICE, name);
  }
});

test('backlog:f48593bb06d4: AI off in the space switches Genera off at opening, with Spazi e accessi for the titolare', async () => {
  for (const [name, shape] of assistantOffShapes('LLM_SPACE_DISABLED')) {
    const client = aiStateClient(shape);
    const { panel } = await openComposerMount({ client, role: 'owner' });
    assert.equal(client.statusReads.length, 1, `${name}: one state read at opening`);
    const { input, go } = aiParts(panel);
    assert.ok(input && go, `${name}: the AI row stays in the composer`);
    assert.equal(go.getAttribute('disabled'), 'disabled', `${name}: Genera is off before any click`);
    assert.equal(go.getAttribute('aria-disabled'), 'true');
    // backlog:d30d17880f63 (review #880): read-only so the words stay
    // copyable, out of the Tab order, described by the reason line.
    assert.equal(input.getAttribute('readonly'), 'readonly', 'nothing to type for an AI that is off');
    assert.equal(input.getAttribute('disabled'), null, 'never disabled: the words stay selectable');
    assert.equal(input.getAttribute('aria-disabled'), 'true');
    assert.equal(input.getAttribute('tabindex'), '-1');
    assert.equal(input.getAttribute('aria-describedby'), aiLine(panel).getAttribute('id'));
    const line = aiLine(panel);
    assert.match(line.textContent, /L’AI non è attiva in questo spazio/, name);
    const settings = line.findAll('a').find((node) => node.getAttribute('data-action') === 'composer-ai-settings');
    assert.ok(settings, `${name}: the titolare gets the way to turn it on`);
    assert.equal(settings.getAttribute('href'), '#/spazi-accessi');
    assert.equal(settings.textContent, 'accendila da Spazi e accessi');
    go.dispatch('click');
    input.dispatch('keydown', { key: 'Enter' });
    await flushComposer();
    assert.equal(client.drafts.length, 0, `${name}: no draft request, no «Scrivo…» wait, with the AI known off`);
    assert.ok(aiParts(panel).area, 'the message field stays for writing by hand');
    assert.ok(!panel.textContent.includes('LLM_'), 'no code on screen');
  }
});

// backlog:d30d17880f63 (verifica pilota 940312d): a customer with no
// channel in a space with the AI off read only «Genera si accende con un
// canale collegato» under a writable request — false, Genera stays off
// with a channel too. The AI reason leads, the channel follows.
test('backlog:d30d17880f63: no channel and AI off — the AI reason leads, the channel follows, the request is off', async () => {
  for (const [role, aiSentence, aiLink] of [
    ['owner', /L’AI non è attiva in questo spazio: accendila da Spazi e accessi/, true],
    ['member', /L’AI non è attiva in questo spazio\. Per accenderla chiedi al titolare\./, false],
  ]) {
    const inner = aiStateClient({ freeQuestions: 'disabled', code: 'LLM_SPACE_DISABLED' });
    const client = {
      ...inner,
      async request(path, options = {}) {
        if (path.startsWith('/api/connectors')) return { connectors: [] };
        if (path === '/api/profile') return { member: {}, connections: { available: true, reason: null, items: [] } };
        return inner.request(path, options);
      },
    };
    const { panel } = await openComposerMount({ client, role });
    const line = aiLine(panel);
    assert.match(line.textContent, aiSentence, role);
    assert.match(line.textContent, /Manca anche un canale collegato\./, role);
    assert.ok(!line.textContent.includes('Genera si accende con un canale collegato'), `${role}: never the channel alone`);
    assert.ok(!line.textContent.includes('scrivi il messaggio qui sotto'), `${role}: nothing to send on, so no «scrivi qui sotto»`);
    const actions = line.findAll('a').map((node) => node.getAttribute('data-action'));
    assert.deepEqual(actions, aiLink ? ['composer-ai-settings'] : [], role);
    // backlog:88ab568cdcba: one Collega per composer — the off line above
    // already links Connettori, the AI line names it in words.
    const connectors = panel.findAll('a').filter((node) => node.getAttribute('data-action') === 'composer-connectors');
    assert.equal(connectors.length, 1, `${role}: a single Collega per composer`);
    const { input, go } = aiParts(panel);
    assert.equal(input.getAttribute('readonly'), 'readonly', `${role}: the request is off like with a channel`);
    assert.equal(input.getAttribute('aria-disabled'), 'true');
    assert.equal(input.getAttribute('tabindex'), '-1');
    assert.equal(input.getAttribute('placeholder'), 'Scrittura con l’AI non disponibile');
    assert.equal(go.getAttribute('disabled'), 'disabled');
  }
});

test('backlog:d30d17880f63: with the AI off a press on the request row lands in the message field', async () => {
  const client = aiStateClient({ freeQuestions: 'disabled', code: 'LLM_SPACE_DISABLED' });
  const { panel } = await openComposerMount({ client, role: 'owner' });
  const { area } = aiParts(panel);
  area.__focused = false;
  const field = panel.findAll('div').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-field'));
  let prevented = false;
  field.dispatch('mousedown', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, 'the press never focuses the off field');
  assert.equal(area.__focused, true, 'the message field takes the typing');
});

test('backlog:d30d17880f63: with the AI on a press on the request row is left alone', async () => {
  const client = aiStateClient({ spaceId: 'presti', enabled: true, model: 'gpt-4o-mini', purposes: ['assistant'], custody: 'worker' });
  const { panel } = await openComposerMount({ client });
  const field = panel.findAll('div').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-field'));
  let prevented = false;
  field.dispatch('mousedown', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(aiParts(panel).input.getAttribute('readonly'), null);
  assert.equal(aiParts(panel).input.getAttribute('tabindex'), null);
});

test('backlog:d30d17880f63 (review #880): the off request keeps its words copyable and swallows only the keys that write', async () => {
  const client = draftClient(Object.assign(new Error('off'), { status: 503, code: 'LLM_SPACE_DISABLED' }));
  const { panel } = await openComposerMount({ client, role: 'owner' });
  const { input, go } = aiParts(panel);
  input.value = 'conferma la prova di giovedì';
  go.dispatch('click');
  await flushComposer();
  assert.equal(input.getAttribute('readonly'), 'readonly');
  assert.equal(input.value, 'conferma la prova di giovedì');
  const press = (event) => {
    let prevented = false;
    input.dispatch('keydown', { ...event, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  for (const key of ['a', ' ', 'PageDown', 'Backspace', 'Enter']) {
    assert.equal(press({ key }), true, `«${key}» does nothing in the off field`);
  }
  for (const event of [{ key: 'Tab' }, { key: 'ArrowLeft' }, { key: 'End' }, { key: 'c', metaKey: true }, { key: 'a', ctrlKey: true }]) {
    assert.equal(press(event), false, `${JSON.stringify(event)} keeps selecting and copying`);
  }
  // With words in it, a press on the row is left alone so they can be selected.
  const field = panel.findAll('div').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-field'));
  let prevented = false;
  field.dispatch('mousedown', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false, 'the words can be selected with the mouse');
});

test('backlog:88ab568cdcba (was d30d17880f63 review #880): the AI-off state landing while the person is in the request keeps the focus, never jumps', async () => {
  let release;
  const status = new Promise((resolve) => { release = resolve; });
  const inner = draftClient({ body: 'x' });
  const client = {
    posts: inner.posts,
    drafts: inner.drafts,
    async request(path, options = {}) {
      if (path === '/api/assistant/status') return status;
      return inner.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, spaceId: 'presti', wait: () => Promise.resolve(), role: () => 'owner' }).renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const panel = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  const { input, area } = aiParts(panel);
  assert.equal(input.getAttribute('readonly'), null, 'the state is not known yet');
  doc.activeElement = input;
  area.__focused = false;
  release({ freeQuestions: 'disabled', code: 'LLM_SPACE_DISABLED' });
  await flushComposer();
  assert.equal(input.getAttribute('readonly'), 'readonly');
  assert.equal(area.__focused, false, 'no unexplained jump: the focus stays where the person put it');
  assert.equal(doc.activeElement, input, 'the words stay selectable under the focus');
  assert.match(aiLine(panel).textContent, /L’AI non è attiva in questo spazio/, 'the reason line says where to write instead');
});

// backlog:88ab568cdcba (verifier 17/11, live 2026-11-17.md:87): the landing
// keeps the focus, but a press on the off row («Scrittura con l'AI non
// disponibile») still moves the cursor to the message field without saying
// so. The move stays, the silence goes: the press announces where the
// cursor went.
test('backlog:88ab568cdcba: with the AI off a press on the empty request row says the cursor moved to the message field', async () => {
  const client = aiStateClient({ freeQuestions: 'disabled', code: 'LLM_SPACE_DISABLED' });
  const { panel } = await openComposerMount({ client, role: 'owner' });
  const { area } = aiParts(panel);
  area.__focused = false;
  const line = aiLine(panel);
  assert.ok(!line.textContent.includes('cursore'), 'the move is not announced before the press');
  const field = panel.findAll('div').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-field'));
  field.dispatch('mousedown', { preventDefault: () => {} });
  assert.equal(area.__focused, true, 'the message field still takes the typing');
  assert.match(line.textContent, /cursore .* nel messaggio/i, 'the press says where the cursor went');
});

test('backlog:f48593bb06d4: AI off for a member who is not the titolare names whom to ask, no settings link', async () => {
  for (const [name, shape] of assistantOffShapes('LLM_SPACE_DISABLED')) {
    const client = aiStateClient(shape);
    const { panel } = await openComposerMount({ client, role: 'member' });
    const line = aiLine(panel);
    assert.match(line.textContent, /Per accenderla chiedi al titolare\./, name);
    assert.equal(line.findAll('a').length, 0, `${name}: no link to a screen the member cannot change`);
    assert.equal(aiParts(panel).go.getAttribute('disabled'), 'disabled', name);
  }
});

test('backlog:f48593bb06d4: a missing key reads off at opening too', async () => {
  for (const [name, shape] of assistantOffShapes('LLM_SECRET_UNAVAILABLE')) {
    const client = aiStateClient(shape);
    const { panel } = await openComposerMount({ client, role: 'owner' });
    assert.match(aiLine(panel).textContent, /L’AI non è ancora configurata/, name);
    assert.equal(aiParts(panel).go.getAttribute('disabled'), 'disabled', name);
  }
});

test('backlog:f48593bb06d4: an unknown AI state keeps Genera on, with no reason on screen and no console.error', async () => {
  const states = [
    // The pilot bridge with the AI on (mapGateObserved, 200 enabled: true).
    { spaceId: 'presti', enabled: true, model: 'gpt-4o-mini', purposes: ['assistant'], custody: 'worker' },
    // The panel contract without a gate code: suggest-only, not «off».
    { freeQuestions: 'disabled' },
    Object.assign(new Error('pending'), { status: 504, code: 'BO_ASSISTANT_PENDING' }),
    Object.assign(new Error('down'), { status: 502, code: 'BO_ASSISTANT_STATUS_FAILED' }),
    { enabled: false }, // a gate answer without an LLM reason is not «off»
    null,
  ];
  for (const state of states) {
    const client = aiStateClient(state, { body: 'Ciao, ti aspettiamo giovedì.' });
    const errored = [];
    const realError = console.error;
    const realInfo = console.info;
    console.error = (...args) => { errored.push(args); };
    console.info = () => {};
    let panel;
    try {
      ({ panel } = await openComposerMount({ client }));
    } finally {
      console.error = realError;
      console.info = realInfo;
    }
    // The stub card leaves its own unrelated note-author line; none about the AI.
    assert.ok(!errored.some((args) => /\bAI\b|ai state|assistant/i.test(String(args[0]))), 'an unreadable state is never a console.error');
    const { input, go, area } = aiParts(panel);
    assert.equal(go.getAttribute('disabled'), null, 'Genera stays on while the state is not known off');
    assert.equal(aiLine(panel).textContent, '', 'no reason without a known «off»');
    input.value = 'ricordagli la prova';
    go.dispatch('click');
    await flushComposer();
    assert.equal(client.drafts.length, 1, 'the draft still asks the gate');
    assert.equal(area.value, 'Ciao, ti aspettiamo giovedì.');
  }
});

test('backlog:f48593bb06d4: a draft the gate refused keeps the space off for the next opening', async () => {
  const client = aiStateClient(Object.assign(new Error('pending'), { status: 504, code: 'BO_ASSISTANT_PENDING' }),
    Object.assign(new Error('off'), { status: 503, code: 'LLM_SPACE_DISABLED' }));
  const doc = createFakeDocument();
  const mount = createMount();
  const realInfo = console.info;
  const realWarn = console.warn;
  console.info = () => {};
  console.warn = () => {};
  try {
    await createCustomerCardView({ doc, mount, client, spaceId: 'presti', wait: () => Promise.resolve() }).renderCard('contact', 'c1');
    const write = () => mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email');
    const panelOf = () => mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
    write().dispatch('click');
    await flushComposer();
    const first = aiParts(panelOf());
    assert.equal(first.go.getAttribute('disabled'), null, 'unknown at first: Genera on');
    first.input.value = 'scrivi tu';
    first.go.dispatch('click');
    await flushComposer();
    assert.equal(client.drafts.length, 1);
    panelOf().findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
    write().dispatch('click');
    await flushComposer();
    const second = aiParts(panelOf());
    assert.equal(second.go.getAttribute('disabled'), 'disabled', 'the reopened composer already knows the AI is off');
    assert.match(aiLine(panelOf()).textContent, /non è attiva in questo spazio/);
    assert.equal(client.statusReads.length, 1, 'no new state read inside the minute');
  } finally {
    console.info = realInfo;
    console.warn = realWarn;
  }
});

test('backlog:f48593bb06d4: a pending state read is not kept — the next opening asks again', async () => {
  const answers = [
    Object.assign(new Error('pending'), { status: 504, code: 'BO_ASSISTANT_PENDING' }),
    assistantOffShapes('LLM_SPACE_DISABLED')[0][1],
  ];
  const inner = draftClient({ body: 'x' });
  let reads = 0;
  const client = {
    posts: inner.posts,
    drafts: inner.drafts,
    async request(path, options = {}) {
      if (path === '/api/assistant/status') {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return inner.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const realInfo = console.info;
  console.info = () => {};
  try {
    await createCustomerCardView({ doc, mount, client, spaceId: 'presti', wait: () => Promise.resolve() }).renderCard('contact', 'c1');
    const write = () => mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email');
    const panelOf = () => mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
    write().dispatch('click');
    await flushComposer();
    assert.equal(aiParts(panelOf()).go.getAttribute('disabled'), null, 'pending: unknown, Genera on');
    panelOf().findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
    write().dispatch('click');
    await flushComposer();
    assert.equal(reads, 2, 'the reopening reads the state again');
    assert.equal(aiParts(panelOf()).go.getAttribute('disabled'), 'disabled', 'the settled «off» lands');
  } finally {
    console.info = realInfo;
  }
});

test('backlog:f48593bb06d4: AI off after an AI draft keeps Annulla beside the reason', async () => {
  const answers = [
    { spaceId: 'presti', enabled: true, model: 'gpt-4o-mini', purposes: ['assistant'], custody: 'worker' },
    assistantOffShapes('LLM_SPACE_DISABLED')[1][1],
  ];
  const inner = draftClient({ body: 'Testo dell’AI' });
  let reads = 0;
  const client = {
    posts: inner.posts,
    drafts: inner.drafts,
    async request(path, options = {}) {
      if (path === '/api/assistant/status') {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        return answer;
      }
      return inner.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCustomerCardView({ doc, mount, client, spaceId: 'presti', wait: () => Promise.resolve() });
  await view.renderCard('contact', 'c1');
  const write = () => mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email');
  const panelOf = () => mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  write().dispatch('click');
  await flushComposer();
  const first = aiParts(panelOf());
  first.area.value = 'Il mio testo';
  first.input.value = 'più cortese';
  first.go.dispatch('click');
  await flushComposer();
  assert.equal(first.area.value, 'Testo dell’AI');
  panelOf().findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  // A minute later the space AI reads off (the cache keeps a settled answer
  // for a minute, so the test drops it by moving the clock).
  const realNow = Date.now;
  Date.now = () => realNow() + 61000;
  try {
    write().dispatch('click');
    await flushComposer();
  } finally {
    Date.now = realNow;
  }
  const panel = panelOf();
  assert.equal(aiParts(panel).go.getAttribute('disabled'), 'disabled');
  const line = aiLine(panel);
  assert.match(line.textContent, /non è attiva in questo spazio/);
  const undo = line.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo');
  assert.ok(undo, 'the way back to the person’s text stays with the AI off');
  undo.dispatch('click');
  assert.equal(aiParts(panel).area.value, 'Il mio testo');
  assert.match(aiLine(panel).textContent, /non è attiva in questo spazio/, 'the reason stays after Annulla');
});

test('backlog:f48593bb06d4: with no usable channel Genera is off at opening with Connettori beside it, and off chips stay inert', async () => {
  const client = composerClient({ connectors: { connectors: [] }, profile: { member: {}, connections: { available: true, reason: null, items: [] } } });
  const { panel } = await openComposerMount({ client });
  const { go } = aiParts(panel);
  assert.equal(go.getAttribute('disabled'), 'disabled', 'Genera is off before any click');
  assert.equal(go.getAttribute('aria-disabled'), 'true');
  const line = aiLine(panel);
  assert.equal(line.textContent, COMPOSER_NO_CHANNEL_LINE, 'the reason sits beside Genera from the opening');
  // backlog:88ab568cdcba: the single Collega lives in the off line above,
  // never a second one in the AI line.
  assert.equal(line.findAll('a').filter((node) => node.getAttribute('data-action') === 'composer-connectors').length, 0);
  const single = panel.findAll('a').filter((node) => node.getAttribute('data-action') === 'composer-connectors');
  assert.equal(single.length, 1, 'one Collega per composer');
  assert.equal(single[0].getAttribute('href'), '#/connettori');
  const chips = panel.findAll('label').filter((node) => String(node.getAttribute('class') ?? '').includes('bo-scheda-composer-channel'));
  assert.ok(chips.length > 0);
  for (const chip of chips) {
    assert.equal(chip.getAttribute('data-off'), 'true');
    assert.equal(chip.getAttribute('aria-disabled'), 'true', `${chip.textContent} reads switched off`);
  }
});

test('backlog:f48593bb06d4: off channel chips never take the live hover', () => {
  const css = readFileSync(new URL('../apps/admin/public/styles.css', import.meta.url), 'utf8');
  assert.ok(!/\n\.bo-scheda-composer-channel:hover\s*\{/.test(css), 'no hover rule that also darkens an off chip');
  assert.match(css, /\.bo-scheda-composer-channel:not\(\[data-off="true"\]\):hover/);
});

test('review #599 P2: an AI draft that lands after close and reopen never overwrites the new typing', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const inner = composerClient();
  const client = {
    posts: inner.posts,
    async request(path, options = {}) {
      if (path === '/api/customer-hub/messages/draft') {
        enforceAdminWriteGate(path, options);
        await pending;
        return { body: 'Testo vecchio dell’AI' };
      }
      return inner.request(path, options);
    },
  };
  const { mount, panel } = await openComposerMount({ client });
  const first = aiParts(panel);
  first.input.value = 'scrivi tu';
  first.go.dispatch('click');
  await flushComposer(2);
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const reopened = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  const area = reopened.findAll('textarea')[0];
  area.value = 'IBAN per il bonifico';
  area.dispatch?.('input');
  release();
  await flushComposer();
  assert.equal(area.value, 'IBAN per il bonifico', 'the visible text keeps the new typing');
  reopened.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const third = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  assert.equal(third.findAll('textarea')[0].value, 'IBAN per il bonifico', 'the shared draft kept the new typing, not the stale AI text');
});

test('review #599 P2: Annulla restores the subject the AI filled, and the shared draft drops it', async () => {
  const client = draftClient({ subject: 'S-AI', body: 'B' });
  const { mount, panel } = await openComposerMount({ client });
  const { input, go, area, subject } = aiParts(panel);
  area.value = 'A';
  area.dispatch?.('input');
  input.value = 'più cortese';
  go.dispatch('click');
  await flushComposer();
  assert.equal(subject.value, 'S-AI');
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo').dispatch('click');
  assert.equal(area.value, 'A');
  assert.equal(subject.value, '', 'the AI subject is undone too');
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const again = aiParts(mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open'));
  assert.equal(again.area.value, 'A');
  assert.equal(again.subject.value, '', 'the shared draft kept the undo');
});

test('review #599 P2: closing after Genera keeps the way back to the person’s text across reopen', async () => {
  const client = draftClient({ body: 'Testo AI' });
  const { mount, panel } = await openComposerMount({ client });
  const first = aiParts(panel);
  first.area.value = 'Il mio testo';
  first.area.dispatch?.('input');
  first.input.value = 'riscrivi';
  first.go.dispatch('click');
  await flushComposer();
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const reopened = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  const parts = aiParts(reopened);
  assert.equal(parts.area.value, 'Testo AI', 'the AI draft comes back');
  const undo = reopened.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo');
  assert.ok(undo, 'Annulla is still offered after reopen');
  undo.dispatch('click');
  assert.equal(parts.area.value, 'Il mio testo', 'the original text is never lost');
});

test('review #599 P3: the prompt is cut to 500 characters before it leaves', async () => {
  const client = draftClient({ body: 'ok' });
  const { panel } = await openComposerMount({ client });
  const { input, go } = aiParts(panel);
  input.value = 'x'.repeat(800);
  go.dispatch('click');
  await flushComposer();
  assert.equal(client.drafts[0].prompt.length, 500);
});

const chooseChannel = (panel, channel) => {
  const radio = panel.findAll('input').find((node) => node.getAttribute('name') === 'composer-channel'
    && (node.getAttribute('value') ?? node.value) === channel);
  assert.ok(radio, `the ${channel} chip exists`);
  assert.equal(radio.getAttribute('disabled'), null, `${channel} is usable`);
  radio.checked = true;
  radio.dispatch('change');
};

test('review #599 P2 (round 3): Annulla on another channel still drops the AI subject for Email', async () => {
  const client = draftClient({ subject: 'S-AI', body: 'B' });
  const { panel } = await openComposerMount({ client });
  const { input, go, area } = aiParts(panel);
  area.value = 'A';
  input.value = 'più cortese';
  go.dispatch('click');
  await flushComposer();
  assert.equal(aiParts(panel).subject.value, 'S-AI');
  chooseChannel(panel, 'instagram');
  assert.equal(aiParts(panel).subject, undefined, 'Instagram has no subject field');
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-ai-undo').dispatch('click');
  assert.equal(aiParts(panel).area.value, 'A');
  chooseChannel(panel, 'email');
  assert.equal(aiParts(panel).subject.value, '', 'the undone AI subject never comes back');
});

test('review #599 P3: a 400 says to write the prompt shorter and Genera stays', async () => {
  const client = draftClient(Object.assign(new Error('bad'), { status: 400, code: 'BO_DRAFT_REFUSED' }));
  const { panel } = await openComposerMount({ client });
  const { input, go } = aiParts(panel);
  input.value = 'scrivi tu';
  go.dispatch('click');
  await flushComposer();
  assert.match(panel.textContent, /scrivila più breve e con parole tue/);
  assert.ok(aiParts(panel).go, 'Genera stays for another try');
  assert.ok(!panel.textContent.includes('BO_DRAFT_REFUSED'), 'no code on screen');
});

/** backlog:f48593bb06d4: Genera's reason when no channel can be picked. backlog:88ab568cdcba: the off line above already links Connettori, so the AI line names it in words — one Collega per composer. */
const COMPOSER_NO_CHANNEL_LINE = 'Genera si accende con un canale collegato.';

test('review #599 P3: with no connected channel Genera asks no draft and says why', async () => {
  const inner = draftClient({ body: 'x' });
  const client = {
    posts: inner.posts,
    drafts: inner.drafts,
    async request(path, options = {}) {
      if (path.startsWith('/api/connectors')) return { connectors: [] };
      if (path === '/api/profile') return { member: {}, connections: { available: true, reason: null, items: [] } };
      return inner.request(path, options);
    },
  };
  const { panel } = await openComposerMount({ client });
  const { input, go } = aiParts(panel);
  assert.ok(go, 'Genera is in the composer');
  input.value = 'scrivi tu';
  go.dispatch('click');
  await flushComposer();
  assert.equal(inner.drafts.length, 0, 'no draft request without a channel');
  // backlog:bd9ae1482194 (verifica 11/11): the line says what to do, with
  // the way to Connettori — never «l’AI scrive per il canale scelto» when
  // there is no channel to choose.
  const line = panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-line'));
  assert.ok(line, 'the AI row has its line');
  assert.equal(line.textContent, COMPOSER_NO_CHANNEL_LINE);
  assert.ok(!line.findAll('a').some((node) => node.getAttribute('data-action') === 'composer-connectors'), 'no second Collega in the AI line');
  const go2 = panel.findAll('a').find((node) => node.getAttribute('data-action') === 'composer-connectors');
  assert.ok(go2, 'the single Collega links Connettori');
  assert.equal(go2.getAttribute('href'), '#/connettori', 'the link opens the Connettori screen of the /bo');
  assert.ok(!panel.textContent.includes('canale scelto'), 'no sentence about a channel nobody can pick');
});

// backlog:bd9ae1482194, seguito (verifica produzione pilota 6b886ee, spazio
// 2f07eeb9 con 0 canali collegati): the composer opened on «Email (…),
// WhatsApp (…): canale non collegato · Collega in Connettori» — the
// customer has addresses, so the per-channel line won. The raw production
// shape: readSyncState rows (pending, never active, no profile row merged)
// and /api/profile on its own, with no Gmail linked.
const RAW_UNLINKED_SPACE = {
  spaceId: 'presti',
  connectors: [
    { connectionKey: 'wa-pending', channel: 'whatsapp', account: '', adapter: 'whatsapp-cloud', adapterVersion: '1', status: 'pending', importable: false, sync: null },
    { connectionKey: 'gm-pending', channel: 'email', account: '', adapter: 'gmail', adapterVersion: '1', status: 'pending', importable: true, sync: null },
  ],
  connected: 0,
  completed: 0,
};
const RAW_PROFILE_NO_GMAIL = {
  member: { name: 'Daniele Pelleri', email: 'daniele.pelleri@gmail.com', role: 'owner' },
  connections: { available: true, reason: null, items: [{ connector: 'calendar', status: 'connected', account: 'daniele.pelleri@gmail.com' }] },
};

test('backlog:bd9ae1482194: a space with 0 linked channels opens on «Collega un canale per scrivere a questo cliente» (raw production shape)', async () => {
  for (const connectors of [RAW_UNLINKED_SPACE, { spaceId: 'presti', connectors: [], connected: 0, completed: 0 }]) {
    const { panel } = await openComposerMount({ client: composerClient({ connectors, profile: RAW_PROFILE_NO_GMAIL }) });
    const off = panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-off'));
    assert.ok(off, 'the composer says what to do before any click');
    assert.equal(off.textContent, 'Collega un canale per scrivere a questo cliente');
    const go = off.findAll('a').find((node) => node.getAttribute('data-action') === 'composer-connectors');
    assert.equal(go?.getAttribute('href'), '#/connettori', 'the sentence links the Connettori screen');
    assert.ok(!panel.textContent.includes('canale non collegato'), 'no per-channel line when the space has no channel at all');
    assert.equal(composerSendButton(panel).getAttribute('disabled'), 'disabled', 'nothing to send on');
    const { input, go: generate } = aiParts(panel);
    input.value = 'scrivi tu';
    generate.dispatch('click');
    await flushComposer();
    const line = panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-line'));
    assert.equal(line.textContent, COMPOSER_NO_CHANNEL_LINE, 'Genera says why it is off');
  }
});

test('backlog:bd9ae1482194: a space with a channel the customer is not on keeps the per-channel line, and Genera links Connettori', async () => {
  const inner = draftClient({ body: 'x' });
  const client = {
    posts: inner.posts,
    drafts: inner.drafts,
    async request(path, options = {}) {
      if (path.startsWith('/api/connectors')) return { connectors: [{ channel: 'facebook', status: 'active', connectionKey: 'fb-1' }] }; // Messenger linked, no Messenger address on the card
      if (path === '/api/profile') return { member: {}, connections: { available: true, reason: null, items: [] } };
      return inner.request(path, options);
    },
  };
  const { panel } = await openComposerMount({ client });
  const off = panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-off'));
  assert.ok(off.textContent.includes('canale non collegato'), 'the space has a channel: the line names the customer channels to link');
  const { input, go } = aiParts(panel);
  input.value = 'scrivi tu';
  go.dispatch('click');
  await flushComposer();
  assert.equal(inner.drafts.length, 0, 'no draft request without a usable channel');
  const line = panel.findAll('p').find((node) => String(node.getAttribute('class') ?? '').includes('bo-composer-ai-line'));
  assert.equal(line.textContent, COMPOSER_NO_CHANNEL_LINE);
  assert.ok(!line.textContent.includes('canale scelto'));
});

// Dan 06/11: «ho aggiunto una nota ma non si vede e non si capisce dove;
// servirebbe un filtro per vedere tutte le note (da chi sono lasciate)».
test('Dan 06/11: notes read as notes, with a Note chip and one chip per writer', async () => {
  const note = (id, author, at, body) => ({
    entry: 'note', id, conversationId: null, channel: null, direction: null, sync: null,
    body, teamAuthorId: author, remoteHandle: null, errorCode: null, occurredAt: at,
  });
  const timeline = {
    ...TIMELINE,
    entries: {
      ...TIMELINE.entries,
      count: TIMELINE.entries.items.length + 3,
      items: [
        ...TIMELINE.entries.items,
        note('n1', 'dan', '2026-10-21T09:00:00.000Z', 'Richiamare lunedì'),
        note('n2', 'elena', '2026-10-21T10:00:00.000Z', 'Preferisce la sera'),
        note('n3', null, '2026-10-21T11:00:00.000Z', 'Nota di sistema'),
      ],
    },
  };
  const mount = createMount();
  await createCustomerCardView({ doc: createFakeDocument(), mount, client: stubClient({ timeline }) }).renderCard('contact', 'c1');
  const chipOf = (key) => mount.findAll('button').find((node) => node.getAttribute('data-channel') === key);

  const noteRow = mount.findAll('div').find((node) => node.getAttribute('data-entry') === 'n1');
  assert.ok(String(noteRow.getAttribute('class')).includes('bo-scheda-entry-note'), 'a note has its own look');
  assert.ok(noteRow.textContent.includes('✎'), 'and its own mark');
  assert.ok(noteRow.textContent.includes('Nota · da Dan'), 'the writer reads');

  assert.equal(chipOf('note').textContent, 'Note · 3', 'the Note chip counts the notes');
  assert.equal(chipOf('note:dan'), undefined, 'writer chips show only under Note');
  chipOf('note').dispatch('click');
  let text = mount.textContent;
  assert.ok(text.includes('Richiamare lunedì') && text.includes('Preferisce la sera') && text.includes('Nota di sistema'));
  assert.ok(!text.includes('vorrei prenotare una prova'), 'messages are filtered out');
  assert.ok(chipOf('note:dan') && chipOf('note:elena'), 'one chip per named writer');
  assert.equal(chipOf('note:'), undefined, 'no chip for the unnamed writer');

  chipOf('note:elena').dispatch('click');
  text = mount.textContent;
  assert.ok(text.includes('Preferisce la sera'));
  assert.ok(!text.includes('Richiamare lunedì'), 'only elena’s notes');
  chipOf('note:elena').dispatch('click');
  assert.ok(mount.textContent.includes('Richiamare lunedì'), 'a second tap shows every writer again');

  chipOf('all').dispatch('click');
  assert.ok(mount.textContent.includes('vorrei prenotare una prova'), 'Tutti brings the messages back');
});

test('Dan 06/11: without notes there is no Note chip', async () => {
  const mount = createMount();
  await createCustomerCardView({ doc: createFakeDocument(), mount, client: stubClient() }).renderCard('contact', 'c1');
  assert.equal(mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'note'), undefined);
});

test('review #617: a cut cronologia counts the notes as a floor, and a note body reads like text', async () => {
  const timeline = {
    ...TIMELINE,
    entries: {
      ...TIMELINE.entries,
      count: 120,
      truncated: true,
      items: [
        ...TIMELINE.entries.items,
        {
          entry: 'note', id: 'n1', conversationId: null, channel: null, direction: null, sync: null,
          body: 'Prezzo &quot;speciale&quot; &amp; prova​ gratuita', teamAuthorId: 'dan',
          remoteHandle: null, errorCode: null, occurredAt: '2026-10-21T09:00:00.000Z',
        },
      ],
    },
  };
  const mount = createMount();
  await createCustomerCardView({ doc: createFakeDocument(), mount, client: stubClient({ timeline }) }).renderCard('contact', 'c1');
  const noteChip = mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'note');
  assert.equal(noteChip.textContent, 'Note · 1+', 'older notes may sit past the page');
  const body = mount.findAll('p').find((node) => String(node.getAttribute('class')).includes('bo-scheda-note-body'));
  assert.equal(body.textContent, 'Prezzo "speciale" & prova gratuita', 'entities decoded, invisible marks dropped');
});


// Dan 07/11: «inviato e ricevuto sarebbe più chiaro a destra / sinistra,
// come una conversazione».
test('Dan 07/11: the conversation reads like a chat — received left, sent right', async () => {
  const items = [
    { entry: 'message', id: 'in1', channel: 'whatsapp', direction: 'inbound', sync: 'received', body: 'Vorrei una lezione di prova', remoteHandle: '+39 000 000 004', occurredAt: '2026-11-07T10:51:00.000Z' },
    { entry: 'message', id: 'out1', channel: 'whatsapp', direction: 'outbound', sync: 'delivered', body: 'Certo, ti preparo una proposta', teamAuthorId: 'coach-guido', occurredAt: '2026-11-07T10:52:00.000Z' },
    { entry: 'message', id: 'out2', channel: 'email', direction: 'outbound', sync: 'failed', body: 'Ecco la proposta', teamAuthorId: null, occurredAt: '2026-11-07T10:53:00.000Z' },
  ];
  const mount = await renderCard(stubClient({ timeline: { ...TIMELINE, entries: { available: true, count: 3, truncated: false, items } } }));
  const row = (id) => mount.findAll('div').find((node) => node.getAttribute('data-entry') === id);
  assert.equal(row('in1').getAttribute('data-direction'), 'in');
  assert.ok(String(row('in1').getAttribute('class')).includes('bo-scheda-entry-in'), 'received sits on the left');
  assert.equal(row('out1').getAttribute('data-direction'), 'out');
  assert.ok(String(row('out1').getAttribute('class')).includes('bo-scheda-entry-out'), 'sent sits on the right');
  const bubble = (id) => row(id).findAll('div').find((node) => node.getAttribute('class') === 'bo-scheda-bubble');
  assert.ok(bubble('in1') && bubble('out1'), 'each passage has its own bubble');
  assert.ok(bubble('out1').textContent.includes('WhatsApp · Coach Guido · '), 'the writer reads as a name, never as a slug');
  assert.ok(!mount.textContent.includes('coach-guido'), 'no raw handle on the page');
  assert.ok(bubble('out2').textContent.includes('Email · il team · '), 'an unnamed writer reads «il team»');
  const state = bubble('out2').findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-sync');
  assert.equal(state.textContent, 'non consegnato');
  assert.equal(state.getAttribute('data-sync'), 'failed', 'a failed send is marked for its warning colour');
  assert.ok(!bubble('in1').textContent.includes('ricevuto'), 'a plain received passage has no state line');
  assert.equal((bubble('in1').textContent.match(/WhatsApp/g) ?? []).length, 1, 'the channel reads once per bubble');
});

test('teamName turns handles into names and refuses ids', () => {
  assert.equal(teamName('coach-guido'), 'Coach Guido');
  assert.equal(teamName('elena'), 'Elena');
  assert.equal(teamName('mario.rossi@esempio.it'), 'Mario Rossi');
  assert.equal(teamName('Daniele Pelleri'), 'Daniele Pelleri');
  assert.equal(teamName('8d8f1d4d-25c1-4641-8836-267581100b32'), null);
  assert.equal(teamName('user-12345'), null);
  assert.equal(teamName(''), null);
  // Review #626 giro 2: an e-mail never leaks its domain.
  assert.equal(teamName('elena2@example.it'), 'elena2');
  assert.equal(teamName('mario.rossi+promo@esempio.it'), 'Mario Rossi');
});

test('review #626 giro 2: a received passage without a handle still names its direction', async () => {
  const items = [{ entry: 'message', id: 'in0', channel: 'whatsapp', direction: 'inbound', sync: 'received', body: 'Ciao', occurredAt: '2026-11-07T10:51:00.000Z' }];
  const mount = await renderCard(stubClient({ timeline: { ...TIMELINE, entries: { available: true, count: 1, truncated: false, items } } }));
  const row = mount.findAll('div').find((node) => node.getAttribute('data-entry') === 'in0');
  assert.ok(row.textContent.includes('WhatsApp · ricevuto · '), 'the head reads the direction when no handle is known');
});

test('review #626: direction reads aloud, no direction stays neutral, writer chips use names, state case is normalized', async () => {
  const items = [
    { entry: 'message', id: 'in1', channel: 'whatsapp', direction: 'inbound', sync: 'received', body: 'Ciao', remoteHandle: '+39 000 000 004', occurredAt: '2026-11-07T10:51:00.000Z' },
    { entry: 'message', id: 'out1', channel: 'email', direction: 'outbound', sync: 'FAILED', body: 'Ecco la proposta', teamAuthorId: 'coach-guido', occurredAt: '2026-11-07T10:52:00.000Z' },
    { entry: 'message', id: 'x1', channel: 'whatsapp', direction: null, sync: 'received', body: 'Senza direzione', occurredAt: '2026-11-07T10:53:00.000Z' },
    { entry: 'call', id: 'x2', channel: 'phone', direction: 'sideways', sync: 'completed', durationSec: 30, occurredAt: '2026-11-07T10:54:00.000Z' },
    { entry: 'note', id: 'n1', body: 'Nota di Guido', teamAuthorId: 'coach-guido', occurredAt: '2026-11-07T10:55:00.000Z' },
    { entry: 'note', id: 'n2', body: 'Nota di Elena', teamAuthorId: 'elena', occurredAt: '2026-11-07T10:56:00.000Z' },
  ];
  const mount = await renderCard(stubClient({ timeline: { ...TIMELINE, entries: { available: true, count: items.length, truncated: false, items } } }));
  const row = (id) => mount.findAll('div').find((node) => node.getAttribute('data-entry') === id);
  const srText = (id) => row(id).findAll('span').filter((node) => node.getAttribute('class') === 'sr-only').map((node) => node.textContent).join('');
  // 1) the side is visual only: a screen reader hears the direction.
  assert.equal(srText('in1'), 'Ricevuto. ');
  assert.equal(srText('out1'), 'Inviato. ');
  assert.equal(row('in1').getAttribute('aria-label'), null, 'no aria-label on a role-less div');
  // 2) no recorded direction is never guessed.
  for (const id of ['x1', 'x2']) {
    assert.equal(row(id).getAttribute('data-direction'), 'none', `${id} sits in the middle`);
    assert.ok(String(row(id).getAttribute('class')).includes('bo-scheda-entry-none'));
    assert.equal(srText(id), '', `${id} names no direction`);
  }
  assert.ok(row('x2').textContent.includes('chiamata · 0:30'), 'a call without direction says neither in uscita nor in entrata');
  assert.ok(!row('x2').textContent.includes('in entrata') && !row('x2').textContent.includes('in uscita'));
  // 4) the state key is normalized before it drives the warning colour.
  const state = row('out1').findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-sync');
  assert.equal(state.getAttribute('data-sync'), 'failed');
  assert.equal(state.textContent, 'non consegnato');
  // 3) the writer chips under Note read names, like the notes.
  mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'note').dispatch('click');
  const chip = mount.findAll('button').find((node) => node.getAttribute('data-author') === 'coach-guido');
  assert.ok(chip, 'a chip per writer');
  assert.ok(chip.textContent.includes('da Coach Guido'), 'the chip reads the name, never the handle');
});

// Voce 785428ec3de0: a customer with no union reads no technical line under
// Identità collegate — no «nessuna unione registrata», no lone
// «scheda principale» row; a real union still reads its schede.
test('785428ec3de0: Identità collegate says nothing technical for a single scheda', async () => {
  const single = await renderCard(stubClient({ profile: PROFILE_BARE }));
  const text = single.textContent;
  assert.ok(!text.includes('nessuna unione'), 'no «nessuna unione registrata»');
  assert.ok(!text.includes('una sola scheda'), 'no technical single-scheda line');
  assert.ok(!text.includes('scheda principale'), 'no lone principal row without a union');
  const linked = await renderCard(stubClient());
  assert.ok(linked.textContent.includes('della stessa persona'), 'a real union still reads its schede');
});

// #627 followed up: the quick-action icons are real SVG elements, never a CSS
// data: mask — the host CSP (default-src 'self') blocks data: images, so the
// masked icons never painted in production.
test('Azioni rapide: every tile carries its stroke icon as an SVG element, and the label stays the text', async () => {
  const mount = await renderCard(stubClient());
  const tiles = mount.findAll('button').filter((node) => String(node.getAttribute('class') ?? node.className ?? '').split(/\s+/).includes('bo-scheda-tile'));
  assert.ok(tiles.length >= 3, 'the quick actions render');
  for (const node of tiles) {
    const icon = node.findAll('svg')[0];
    assert.ok(icon, `${node.textContent} has an icon`);
    assert.match(String(icon.getAttribute('class')), /ui-icon ui-icon-(telefono|telefono-piu|messaggio|offerta|appuntamento|ai)/);
    assert.equal(icon.getAttribute('aria-hidden'), 'true', 'decorative: the label names the action');
  }
  // Voce 2f2d22f2: the six prototype labels, each tile carrying its whole text.
  for (const label of ['Chiama', 'WhatsApp', 'Email', 'Appuntamento', 'Offerta', "✦ Chiedi all'AI"]) {
    assert.ok(tiles.some((node) => node.textContent === label), `the ${label} tile keeps its whole text`);
  }
  const css = readFileSync(new URL('../apps/admin/public/styles.css', import.meta.url), 'utf8');
  assert.ok(!/url\(["']?data:/.test(css), 'no data: url in the stylesheet — the host CSP would block it');
});

// backlog:59def6cb805d — completion like the prototype: the missing details.

test('59def6cb805d: each identity reads its sync line from the observed passages (C10)', async () => {
  const mount = await renderCard(stubClient());
  const rows = mount.findAll('p').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-identity')
    && node.getAttribute('data-channel'));
  const byChannel = Object.fromEntries(rows.map((node) => [node.getAttribute('data-channel'), node.textContent]));
  // No space channel state here: both directions read as traffic, never a sync claim.
  assert.ok(byChannel.whatsapp.includes('↔ in entrata e in uscita'), `received and sent on WhatsApp: ${byChannel.whatsapp}`);
  assert.ok(!byChannel.whatsapp.includes('sincronizzato'), 'no sync claim without the channel state');
  assert.ok(byChannel.instagram.includes('← in entrata'), `only received on Instagram: ${byChannel.instagram}`);
  assert.ok(byChannel.phone.includes('→ in uscita'), `only an outgoing call: ${byChannel.phone}`);
});

test('59def6cb805d review: on a truncated page a one-way sync line names itself partial (C10)', async () => {
  // The first page holds only inbound Instagram passages; the outbound one
  // may sit on a later page. «← in entrata» alone would claim the channel
  // never sent anything: on a partial read it says so, like the count line.
  const truncated = { ...TIMELINE, entries: { ...TIMELINE.entries, truncated: true } };
  const mount = await renderCard(stubClient({ timeline: truncated }));
  const rows = mount.findAll('p').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-identity')
    && node.getAttribute('data-channel'));
  const syncOf = (channel) => rows.find((node) => node.getAttribute('data-channel') === channel)
    ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
  assert.equal(syncOf('instagram'), '← in entrata (elenco parziale)', 'one direction on a partial page is not exhaustive');
  assert.equal(syncOf('phone'), '→ in uscita (elenco parziale)');
  assert.equal(syncOf('whatsapp'), '↔ in entrata e in uscita', 'both directions seen are proven even on a partial page');
  assert.ok(mount.textContent.includes('(elenco parziale)'), 'the count line and the sync lines share one honesty standard');
  const complete = await renderCard(stubClient());
  assert.ok(!complete.textContent.includes('in entrata (elenco parziale)'), 'a complete read keeps the exact line');
});

// backlog:a5fb0770 — TikTok receives only (matrix capability in-only), so
// even with an outbound passage recorded it never reads outbound: at most
// «← in entrata», never «↔ in entrata e in uscita».
test('a5fb0770: TikTok never reads outbound, even with both directions observed', async () => {
  const items = [
    ...TIMELINE.entries.items,
    { entry: 'message', id: 't-in', conversationId: 't3', channel: 'tiktok', direction: 'inbound',
      sync: 'received', body: 'Ciao dal TikTok', teamAuthorId: null,
      remoteHandle: '@guido.presti', errorCode: null, occurredAt: '2026-10-20T13:00:00.000Z' },
    { entry: 'message', id: 't-out', conversationId: 't3', channel: 'tiktok', direction: 'outbound',
      sync: 'delivered', body: 'Risposta', teamAuthorId: 'elena',
      remoteHandle: '@guido.presti', errorCode: null, occurredAt: '2026-10-20T13:05:00.000Z' },
  ];
  const timeline = { ...TIMELINE, entries: { ...TIMELINE.entries, count: items.length, items } };
  const mount = await renderCard(stubClient({ timeline }));
  const rows = mount.findAll('p').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-identity')
    && node.getAttribute('data-channel'));
  const syncOf = (channel) => rows.find((node) => node.getAttribute('data-channel') === channel)
    ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
  assert.equal(syncOf('tiktok'), '← in entrata', 'TikTok caps at inbound');
  assert.equal(syncOf('phone'), '→ in uscita', 'voice keeps its real outbound call');
});

// backlog:a5fb0770 review #966 — the direction union is keyed by counted
// channel plus handle: inbound on one mailbox plus outbound on another must
// not read ↔ on both rows.
test('a5fb0770 review: two mailboxes keep their own direction, no shared ↔', async () => {
  const items = [
    ...TIMELINE.entries.items,
    { entry: 'message', id: 'g-in', conversationId: 't4', channel: 'gmail', direction: 'inbound',
      sync: 'received', body: 'Ciao', teamAuthorId: null,
      remoteHandle: 'a@prestigroup.it', errorCode: null, occurredAt: '2026-10-20T13:00:00.000Z' },
    { entry: 'message', id: 'o-out', conversationId: 't5', channel: 'outlook', direction: 'outbound',
      sync: 'delivered', body: 'Risposta', teamAuthorId: 'elena',
      remoteHandle: 'b@prestigroup.it', errorCode: null, occurredAt: '2026-10-20T13:05:00.000Z' },
  ];
  const timeline = { ...TIMELINE, entries: { ...TIMELINE.entries, count: items.length, items } };
  const mount = await renderCard(stubClient({ timeline }));
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
  const rows = mount.findAll('p').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-identity')
    && node.getAttribute('data-channel'));
  const syncOf = (channel) => rows.find((node) => node.getAttribute('data-channel') === channel)
    ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
  assert.equal(syncOf('gmail'), '← in entrata', 'inbound-only mailbox reads inbound');
  assert.equal(syncOf('outlook'), '→ in uscita', 'outbound-only mailbox reads outbound');
});

// backlog:a5fb0770 review #966 — the same mailbox under two spellings still
// unions (case-insensitive): arrivals under Gmail plus replies under Email
// read ↔ on both rows.
test('a5fb0770 review: one mailbox under two spellings still unions', async () => {
  const items = [
    ...TIMELINE.entries.items,
    { entry: 'message', id: 'g-in', conversationId: 't4', channel: 'gmail', direction: 'inbound',
      sync: 'received', body: 'Ciao', teamAuthorId: null,
      remoteHandle: 'guido@prestigroup.it', errorCode: null, occurredAt: '2026-10-20T13:00:00.000Z' },
    { entry: 'message', id: 'e-out', conversationId: 't5', channel: 'email', direction: 'outbound',
      sync: 'delivered', body: 'Risposta', teamAuthorId: 'elena',
      remoteHandle: 'Guido@PrestiGroup.it', errorCode: null, occurredAt: '2026-10-20T13:05:00.000Z' },
  ];
  const timeline = { ...TIMELINE, entries: { ...TIMELINE.entries, count: items.length, items } };
  const mount = await renderCard(stubClient({ timeline }));
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
  const rows = mount.findAll('p').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-identity')
    && node.getAttribute('data-channel'));
  const syncOf = (channel) => rows.find((node) => node.getAttribute('data-channel') === channel)
    ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
  assert.equal(syncOf('gmail'), '↔ in entrata e in uscita', 'same mailbox unions across spellings');
  assert.equal(syncOf('email'), '↔ in entrata e in uscita', 'same mailbox unions across spellings');
});

// backlog:a5fb0770 review #966 — the outbound cap comes from the shared
// matrix: site-form (in-only) never reads outbound, while voice keeps the
// outbound of operator-placed calls even though the matrix calls it in-only.
test('a5fb0770 review: site-form caps outbound from the matrix, voice is exempt', async () => {
  const items = [
    ...TIMELINE.entries.items,
    { entry: 'message', id: 'w-out', conversationId: 't6', channel: 'web', direction: 'outbound',
      sync: 'delivered', body: 'strano', teamAuthorId: 'elena',
      remoteHandle: 'modulo-contatti', errorCode: null, occurredAt: '2026-10-20T13:00:00.000Z' },
    { entry: 'call', id: 'c-in', conversationId: null, channel: 'phone', direction: 'inbound',
      sync: 'received', durationSec: 60, teamAuthorId: null,
      remoteHandle: '+39 333 1234567', errorCode: null, occurredAt: '2026-10-20T13:05:00.000Z' },
  ];
  const timeline = { ...TIMELINE, entries: { ...TIMELINE.entries, count: items.length, items } };
  const mount = await renderCard(stubClient({ timeline }));
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
  const rows = mount.findAll('p').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-identity')
    && node.getAttribute('data-channel'));
  const syncOf = (channel) => rows.find((node) => node.getAttribute('data-channel') === channel)
    ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
  assert.equal(syncOf('web'), null, 'in-only site-form never claims outbound');
  assert.ok(rows.some((node) => node.getAttribute('data-channel') === 'web'), 'the site-form identity still reads');
  assert.equal(syncOf('phone'), '↔ in entrata e in uscita', 'voice keeps operator-call outbound');
});

// backlog:e381c48581fa (verifica pilota 51ab9ca): on Ada Rossi's scheda
// Instagram read «↔ sincronizzato» with Instagram not linked in the space.
// The production shape: raw GET /api/connectors rows plus GET /api/profile.
// «sincronizzato» only for a channel the shared channelState calls
// collegato; an unlinked one says so.
test('e381c48581fa: the scheda claims «sincronizzato» only for a linked channel', async () => {
  const both = { ...TIMELINE, entries: { ...TIMELINE.entries, items: [
    ...TIMELINE.entries.items,
    { ...TIMELINE.entries.items[0], channel: 'instagram', direction: 'inbound' },
    { ...TIMELINE.entries.items[0], channel: 'instagram', direction: 'outbound' },
  ] } };
  const base = stubClient({ timeline: both });
  const requests = [];
  const client = {
    ...base,
    async request(path, options = {}) {
      requests.push(path);
      if (path.startsWith('/api/connectors/activity')) {
        return { connections: [
          { connectionKey: 'profile:whatsapp', channel: 'whatsapp', status: 'active', health: 'ok',
            inbox: { received: 3, lastReceivedAt: '2026-11-17T10:00:00.000Z' }, outbox: { openDeadLetters: 0, lastFailedAt: null } },
        ] };
      }
      if (path.startsWith('/api/connectors')) return { connectors: [] };
      if (path === '/api/profile') {
        return { member: {}, connections: { available: true, reason: null, meta: { configured: true },
          items: [{ connector: 'whatsapp', status: 'connected', account: '+390200000001' }] } };
      }
      return base.request(path, options);
    },
  };
  const mount = await renderCard(client, 'presti');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const syncOf = (channel) => mount.findAll('p')
    .find((node) => node.getAttribute('data-channel') === channel)
    ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
  assert.equal(syncOf('whatsapp'), '↔ sincronizzato', 'WhatsApp is linked (Profilo): the sync is real');
  // Review #966: the direction union is per counted channel plus handle —
  // the guido.presti handle saw inbound only, the +39 handle both. Neither
  // may claim a sync: Instagram is not linked.
  const instagramSyncs = mount.findAll('p')
    .filter((node) => node.getAttribute('data-channel') === 'instagram')
    .map((node) => node.findAll('span').find((inner) => inner.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null);
  assert.deepEqual(instagramSyncs,
    ['← in entrata · canale non collegato', '↔ in entrata e in uscita · canale non collegato'],
    'each Instagram handle reads its own direction, never a sync claim');
  assert.equal(requests.filter((path) => path === '/api/profile').length, 1, 'one channel-state read per space');
  // The same answer as the shared state the other screens read.
  const { channelState } = await import('../apps/admin/public/admin-channels-count.js');
  assert.equal(channelState('instagram', { rows: [], profile: null }).state === 'collegato', false);
});

// Review #819 P2: an unread profile is unknown, never «non collegato» — a
// Profilo link cannot be ruled out — and a failed channel-state read leaves
// a diagnosable warning (name/code, status, space; never a message) and
// claims nothing.
test('e381c48581fa review: an unread profile never says «non collegato», failures are logged', async () => {
  const both = { ...TIMELINE, entries: { ...TIMELINE.entries, items: [
    ...TIMELINE.entries.items,
    { ...TIMELINE.entries.items[0], channel: 'instagram', direction: 'inbound' },
    { ...TIMELINE.entries.items[0], channel: 'instagram', direction: 'outbound' },
  ] } };
  const base = stubClient({ timeline: both });
  const requests = [];
  let connectorsDown = false;
  const client = {
    ...base,
    async request(path, options = {}) {
      requests.push(path);
      if (path === '/api/profile') throw Object.assign(new Error('unavailable'), { status: 503 });
      if (path.startsWith('/api/connectors')) {
        if (connectorsDown) throw Object.assign(new Error('boom'), { code: 'CHANNELS_DOWN', status: 500 });
        return { connectors: [] };
      }
      return base.request(path, options);
    },
  };
  const warned = [];
  const original = console.warn;
  console.warn = (...args) => { warned.push(args.map(String).join(' ')); };
  try {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCustomerCardView({ doc, mount, client, spaceId: 'presti' });
    await view.renderCard('contact', 'c1');
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
    const syncOf = (channel) => mount.findAll('p')
      .find((node) => node.getAttribute('data-channel') === channel)
      ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
    assert.equal(syncOf('whatsapp'), '↔ in entrata e in uscita', 'profile unread: no sync claim, no «non collegato»');
    // Review #966: the direction union is per counted channel plus handle —
    // the first Instagram row (guido.presti, inbound only) reads ←, the
    // +39 row reads ↔. No «non collegato» while the profile is unread.
    assert.equal(syncOf('instagram'), '← in entrata');
    assert.ok(warned.some((line) => line.includes('bo-scheda profile unreadable') && line.includes('spaceId=presti')),
      'the failed profile read is diagnosable');
    // A channels outage is logged with its code and the space, and the
    // lines stay on the traffic they saw.
    connectorsDown = true;
    const other = createMount();
    await createCustomerCardView({ doc, mount: other, client, spaceId: 'presti' }).renderCard('contact', 'c1');
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(!other.textContent.includes('canale non collegato'), 'an outage claims nothing');
    assert.ok(!other.textContent.includes('sincronizzato'), 'an outage claims nothing');
    const channelWarn = warned.find((line) => line.includes('bo-scheda channels unreadable'));
    assert.ok(channelWarn, 'the failed connectors read is logged');
    assert.ok(channelWarn.includes('CHANNELS_DOWN') && channelWarn.includes('500'), 'with its code and status');
    assert.ok(channelWarn.includes('spaceId=presti'));
    assert.ok(!warned.some((line) => line.includes('boom')), 'never the message');
  } finally {
    console.warn = original;
  }
});

test('59def6cb805d: observedDirections never assumes a direction nobody recorded (C10)', () => {
  const seen = observedDirections({ entries: { items: [
    { channel: 'WhatsApp', direction: 'inbound' },
    { channel: 'whatsapp', direction: 'outbound' },
    { channel: 'email', direction: null },
    { channel: '', direction: 'inbound' },
  ] } });
  assert.deepEqual(seen.get('whatsapp'), { in: true, out: true });
  assert.equal(seen.has('email'), false, 'a passage with no direction proves nothing');
  assert.equal(observedDirections(null).size, 0);
});

test('59def6cb805d: a next step completes its work task from the circular check (C24)', async () => {
  const toasts = [];
  let completed = false;
  const base = stubClient();
  const client = {
    ...base,
    async request(path, options = {}) {
      if (path === '/api/modules/work-task/records/w1/actions/complete') {
        enforceAdminWriteGate(path, options);
        assert.equal(options.method, 'POST');
        completed = true;
        return { id: 'w1', status: 'done' };
      }
      if (completed && path.startsWith('/api/customer-data/profile/')) {
        return { ...PROFILE, workTasks: { ...PROFILE.workTasks, items: [{ id: 'w1', status: 'done', name: 'Richiamare per la prova' }] } };
      }
      return base.request(path, options);
    },
  };
  const mount = await renderCard(client, undefined, (message) => toasts.push(message));
  const check = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'complete-step');
  assert.ok(check, 'the open step carries the circular check');
  assert.equal(check.getAttribute('aria-label'), 'Segna come fatto: Richiamare per la prova');
  // Voce 2c1c0e149cf9 (design check 14/11): the recap PROSSIME AZIONI is
  // the only copy — the open step carries its check once.
  assert.equal(mount.findAll('button').filter((node) => node.getAttribute('data-action') === 'complete-step').length, 1,
    'a done task carries no check, the open one once in the recap');
  check.dispatch('click');
  await flushComposer(10);
  assert.ok(completed, 'the work-task complete action ran');
  assert.deepEqual(toasts, ['Fatto: Richiamare per la prova']);
  // Voce 2c1c0e149cf9 (seguito 17/11, verifier back AC-3): the card
  // re-reads the server list, never an optimistic copy — with no open step
  // left the azioni block stays with its honest empty state.
  assert.ok(mount.textContent.includes('Prossime azioni'), 'with no open step left the azioni block stays');
  assert.ok(mount.textContent.includes('Nessuna azione aperta.'), 'the empty azioni block says so');
  assert.deepEqual(mount.findAll('button').filter((node) => node.getAttribute('data-action') === 'complete-step'), [],
    'no check without an open step');
});

test('59def6cb805d: a refused step completion keeps the step and says so in Italian (C24)', async () => {
  const toasts = [];
  const base = stubClient();
  const client = {
    ...base,
    async request(path, options = {}) {
      if (path.includes('/actions/complete')) throw Object.assign(new Error('boom'), { status: 500, code: 'INTERNAL' });
      return base.request(path, options);
    },
  };
  const mount = await renderCard(client, undefined, (message) => toasts.push(message));
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'complete-step').dispatch('click');
  await flushComposer(10);
  assert.ok(mount.textContent.includes('Richiamare per la prova'), 'the step stays');
  assert.equal(toasts.length, 1);
  assert.doesNotMatch(toasts[0], /INTERNAL|boom|500/);
});

test('59def6cb805d: the offer card shows the server amount, none without one (C25)', async () => {
  const withAmount = await renderCard(stubClient({
    profile: { ...PROFILE, quotes: { ...PROFILE.quotes, items: [{ id: 'q1', status: 'sent', name: 'Preventivo 10 ingressi', amountCents: 2750000, currency: 'EUR' }] } },
  }));
  const amount = withAmount.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-offer-amount');
  assert.ok(amount, 'the amount paints');
  assert.equal(amount.textContent, '27.500 €');
  const without = await renderCard(stubClient());
  assert.equal(without.findAll('p').filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount').length, 0,
    'no server amount, no figure');
  const recurring = await renderCard(stubClient({
    profile: { ...PROFILE, quotes: { ...PROFILE.quotes, items: [{ id: 'q1', status: 'sent', name: 'Abbonamento', amountCents: null, currency: 'EUR' }] } },
  }));
  assert.equal(recurring.findAll('p').filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount').length, 0);
});

test('59def6cb805d review: an opportunity without quotes paints its server amount on the scheda (C25)', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'open', name: 'Pacchetto 10 ingressi', amountCents: 120000, currency: 'EUR' }],
      },
    },
  }));
  const amount = mount.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-offer-amount');
  assert.ok(amount, 'the opportunity fallback paints its amount');
  assert.equal(amount.textContent, '1.200 €');
  const link = mount.findAll('a').find((node) => node.getAttribute('class') === 'bo-scheda-offer-link');
  assert.equal(link?.getAttribute('href'), '#/offerte/o1/cliente/contact/c1', 'the offer opens its page (backlog:a2ea75f705fd)');
  assert.ok(link.findAll('p').some((node) => node.getAttribute('class') === 'bo-scheda-offer-amount'), 'the amount rides inside the link');
});

test('backlog:1e07362849db: the scheda labels whose figure it shows when quote total and offer value differ', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q1', status: 'draft', name: 'Preventivo 10 ingressi',
          opportunityId: 'o1', opportunityName: 'Pacchetto 10 ingressi',
          amountCents: 1500, currency: 'EUR',
        }],
      },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'open', name: 'Pacchetto 10 ingressi', amountCents: 100, currency: 'EUR' }],
      },
    },
  }));
  const amount = mount.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-offer-amount');
  assert.ok(amount, 'the quote total paints');
  assert.equal(amount.textContent, '15 €');
  const note = mount.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-offer-amount-note');
  assert.ok(note, 'the figure carries its label');
  assert.equal(note.textContent, 'preventivo in bozza');
  const offer = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', stage: 'proposta', status: 'open', name: 'Pacchetto 10 ingressi', amountCents: 100, currency: 'EUR' }],
      },
    },
  }));
  const offerNote = offer.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-offer-amount-note');
  assert.ok(offerNote, 'the offer value paints labelled too');
  assert.equal(offerNote.textContent, 'valore dell’offerta');
});

test('backlog:d4270d5efebe: a quote line also paints the linked offer value the Clienti list shows', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q1', status: 'draft', name: 'Preventivo prova',
          opportunityId: 'o1', opportunityName: 'Offerta prova',
          amountCents: 1500, currency: 'EUR',
        }],
      },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', stage: 'proposal', status: 'open', name: 'Offerta prova', amountCents: 100, currency: 'EUR' }],
      },
    },
  }));
  const amounts = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount')
    .map((node) => node.textContent);
  assert.deepEqual(amounts, ['15 €', '1 €'], 'quote total first, then the linked offer value the list shows');
  const notes = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount-note')
    .map((node) => node.textContent);
  assert.deepEqual(notes, ['preventivo in bozza', 'valore dell’offerta'], 'each figure carries its own label');
});

test('backlog:d4270d5efebe: an equal quote paints its figure once, never duplicated', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q1', status: 'sent', name: 'Preventivo prova',
          opportunityId: 'o1', opportunityName: 'Offerta prova',
          amountCents: 100, currency: 'EUR',
        }],
      },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', stage: 'proposal', status: 'proposal', name: 'Offerta prova', amountCents: 100, currency: 'EUR' }],
      },
    },
  }));
  const amounts = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount')
    .map((node) => node.textContent);
  assert.deepEqual(amounts, ['1 €'], 'one figure when quote and offer agree');
});

test('backlog:d4270d5efebe review #1142 P1: a won linked offer paints once, never as the list figure', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q1', status: 'sent', name: 'Preventivo prova',
          opportunityId: 'o1', opportunityName: 'Offerta prova',
          amountCents: 1500, currency: 'EUR',
        }],
      },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', stage: 'won', status: 'won', name: 'Offerta prova', amountCents: 100, currency: 'EUR' }],
      },
    },
  }));
  const amounts = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount')
    .map((node) => node.textContent);
  assert.deepEqual(amounts, ['15 €'], 'the won figure is out of the list total, so the scheda paints only the quote');
});

test('backlog:d4270d5efebe review #1142 P1: a lost linked offer paints once, never as the list figure', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q1', status: 'sent', name: 'Preventivo prova',
          opportunityId: 'o1', opportunityName: 'Offerta prova',
          amountCents: 1500, currency: 'EUR',
        }],
      },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', stage: 'lost', status: 'lost', name: 'Offerta prova', amountCents: 100, currency: 'EUR' }],
      },
    },
  }));
  const amounts = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount')
    .map((node) => node.textContent);
  assert.deepEqual(amounts, ['15 €'], 'the lost figure is out of the list total, so the scheda paints only the quote');
});

test('backlog:d4270d5efebe review #1142 P1: a pipeline-closed linked offer paints once', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q1', status: 'sent', name: 'Preventivo prova',
          opportunityId: 'o1', opportunityName: 'Offerta prova',
          amountCents: 1500, currency: 'EUR',
        }],
      },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'o1', stage: 'won', status: 'won', name: 'Offerta prova',
          pipelineKey: 'accordo-sales', pipelineStage: 'pagato', amountCents: 100, currency: 'EUR',
        }],
      },
    },
    schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] },
  }));
  const amounts = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount')
    .map((node) => node.textContent);
  assert.deepEqual(amounts, ['15 €'], 'a pagato linked offer is won, so the scheda paints only the quote');
});

test('backlog:d4270d5efebe review #1142 P1: a pipeline-open linked offer still paints beside the quote', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      quotes: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'q1', status: 'draft', name: 'Preventivo prova',
          opportunityId: 'o1', opportunityName: 'Offerta prova',
          amountCents: 1500, currency: 'EUR',
        }],
      },
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{
          id: 'o1', stage: 'proposal', status: 'proposal', name: 'Offerta prova',
          pipelineKey: 'accordo-sales', pipelineStage: 'proposta', amountCents: 100, currency: 'EUR',
        }],
      },
    },
    schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] },
  }));
  const amounts = mount.findAll('p')
    .filter((node) => node.getAttribute('class') === 'bo-scheda-offer-amount')
    .map((node) => node.textContent);
  assert.deepEqual(amounts, ['15 €', '1 €'], 'an open pipeline row keeps the linked figure');
});

test('backlog:c51dca86dc66: the next appointment reads the contact name like Oggi, then day and hours (C26)', async () => {
  const mount = await renderCard(stubClient());
  const card = mount.findAll('section').find((node) => String(node.getAttribute('class') ?? '').includes('bo-scheda-card-appt'));
  assert.ok(card, 'the appointment card paints');
  const title = card.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-appt-title');
  assert.equal(title.textContent, 'PT single · con Coach Guido · per Guido Presti', 'the service with the member Oggi hides and the contact name Oggi shows');
  assert.ok(card.textContent.includes('Venerdì 23 ottobre 2099 · 18:00–19:00'), card.textContent);
  assert.ok(!card.textContent.includes('pt-single') && !card.textContent.includes('coach-guido'), 'no raw keys');
  assert.ok(!card.textContent.includes('Google Calendar'), 'no sync line the booking does not record');
});

test('backlog:c51dca86dc66 review P2: the appointment title keeps the member when the contact has no name (C26)', async () => {
  const mount = await renderCard(stubClient({ card: { ...CARD, name: '' } }));
  const card = mount.findAll('section').find((node) => String(node.getAttribute('class') ?? '').includes('bo-scheda-card-appt'));
  assert.ok(card, 'the appointment card paints');
  const title = card.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-appt-title');
  assert.equal(title.textContent, 'PT single · con Coach Guido', 'the member suffix survives without a readable contact name');
});

// backlog:c51dca86dc66 verifier-back (ritorno 1, 18/11): the report read the
// team member's name where the contact's belongs — the title named the user
// holding the slot instead of the customer. Repro: red on the code before
// the cure (member-only title), green after (contact named like Oggi).
test('repro:c51dca86dc66: the next appointment title names the contact, not the member', async () => {
  const mount = await renderCard(stubClient({ card: { ...CARD, name: 'Lia Marroni' } }));
  const card = mount.findAll('section').find((node) => String(node.getAttribute('class') ?? '').includes('bo-scheda-card-appt'));
  assert.ok(card, 'the appointment card paints');
  const title = card.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-appt-title');
  assert.ok(title.textContent.includes('per Lia Marroni'), `the contact reads in the title, got: ${title.textContent}`);
  assert.ok(!title.textContent.endsWith('con Coach Guido'), 'the member name never stands where the contact belongs');
});

test('backlog:c51dca86dc66 review giro 3: the appointment title reads «per» the contact when the member id is unreadable (C26)', async () => {
  const unreadableMember = {
    ...TIMELINE,
    appointments: {
      ...TIMELINE.appointments,
      items: [{ ...TIMELINE.appointments.items[0], teamMemberId: null }],
    },
  };
  const mount = await renderCard(stubClient({ timeline: unreadableMember }));
  const card = mount.findAll('section').find((node) => String(node.getAttribute('class') ?? '').includes('bo-scheda-card-appt'));
  assert.ok(card, 'the appointment card paints');
  const title = card.findAll('p').find((node) => node.getAttribute('class') === 'bo-scheda-appt-title');
  assert.equal(title.textContent, 'PT single · per Guido Presti', 'the booking reads as held for the client, never by the client');
});

test('59def6cb805d: the composer reads «Rispondi su», the named placeholder, «Invia su» and the channel note (C21, C22)', async () => {
  const { panel } = await openComposerMount();
  assert.ok(panel.textContent.includes('Rispondi su'), 'the channel row is labelled');
  const area = panel.findAll('textarea').find((node) => node.getAttribute('aria-label') === 'Messaggio');
  assert.equal(area.getAttribute('placeholder'), 'Scrivi a Guido su Email…');
  const send = panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send');
  assert.equal(send.textContent, 'Invia su Email');
  assert.ok(panel.textContent.includes('parte da Email · resta anche lì'), 'the channel note sits beside Invia');
});

test('97cba17cbb8c: un invio fallito resta in cronologia con il motivo italiano e Riprova', async () => {
  assert.equal(
    failedSendReason('CHANNEL_TEMPLATE_REQUIRED'),
    'Fuori dalla finestra di 24 ore: serve un modello approvato.',
  );
  const failed = {
    entry: 'message', id: 'm9', conversationId: 't1', channel: 'whatsapp', direction: 'outbound',
    sync: 'failed', body: 'Ciao, ti mando il listino', teamAuthorId: 'elena',
    remoteHandle: '+39 333 1234567', errorCode: 'CHANNEL_TEMPLATE_REQUIRED',
    occurredAt: '2026-10-20T09:10:00.000Z',
  };
  const timeline = {
    ...TIMELINE,
    entries: { ...TIMELINE.entries, count: 5, items: [...TIMELINE.entries.items, failed] },
  };
  const client = stubClient({ timeline });
  const mount = await renderCard(client);
  assert.ok(mount.textContent.includes('Non consegnato'), 'the failed row names the delivery state');
  assert.ok(
    mount.textContent.includes('Fuori dalla finestra di 24 ore: serve un modello approvato.'),
    'the failed row names the Italian reason, never the raw code alone',
  );
  const retry = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'message-retry');
  assert.ok(retry, 'the failed row offers Riprova');
  assert.equal(retry.textContent, 'Riprova');
  retry.dispatch('click');
  await flushComposer(10);
  const post = client.writes.find((write) => write.path === '/api/customer-hub/messages');
  assert.ok(post, 'Riprova resends through the composer route');
  assert.equal(post.body.channel, 'whatsapp');
  assert.equal(post.body.text, 'Ciao, ti mando il listino');
  assert.ok(typeof post.body.messageKey === 'string' && post.body.messageKey !== '', 'a fresh key per retry');
});

// Supervisor 06/11 sera: after Invia the scheda went blank for about a
// second while it re-read itself. A re-read of the scheda already on screen
// keeps it up and swaps in place: no blank, same scroll, same filter.
function gatedClient(options = {}) {
  const base = stubClient(options);
  const gated = {
    gate: null,
    calls: base.calls,
    writes: base.writes,
    async request(path, opts) {
      if (gated.gate) await gated.gate;
      return base.request(path, opts);
    },
  };
  return gated;
}

const hold = (client) => {
  let open;
  client.gate = new Promise((resolve) => { open = resolve; });
  return () => { client.gate = null; open(); };
};

test('re-reading the same scheda keeps it on screen while it loads, never blank', async () => {
  const client = gatedClient();
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  const before = mount.firstChild;
  assert.ok(mount.textContent.includes('Guido Presti'));

  const release = hold(client);
  const again = view.renderCard('contact', 'c1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mount.firstChild, before, 'the old scheda stays up during the re-read');
  assert.ok(mount.textContent.includes('Guido Presti'), 'never blank while loading');

  release();
  await again;
  assert.notEqual(mount.firstChild, before, 'the fresh scheda replaced it');
  assert.equal(mount.childNodes.length, 1, 'one scheda, swapped in one step');
});

test('re-reading the same scheda keeps the channel filter, the open pages and the side columns scroll', async () => {
  const items = Array.from({ length: 45 }, (_, i) => ({
    entry: 'message', id: `e${i}`, conversationId: 't1', channel: i % 2 ? 'whatsapp' : 'instagram',
    direction: 'inbound', sync: 'received', body: `messaggio ${i}`, teamAuthorId: null,
    remoteHandle: 'x', errorCode: null, occurredAt: new Date(Date.UTC(2026, 10, 1, 8, i)).toISOString(),
  }));
  const timeline = { ...TIMELINE, entries: { available: true, count: items.length, truncated: false, items } };
  const client = gatedClient({ timeline });
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');

  mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'whatsapp').dispatch('click');
  mount.querySelector('button[data-action="timeline-older"]').dispatch('click');
  const shownBefore = mount.textContent.match(/messaggio \d+/g).length;
  assert.ok(shownBefore > 20, 'a second page is open');
  mount.querySelector('.bo-scheda-col-side').scrollTop = 140;

  await view.renderCard('contact', 'c1');

  const active = mount.findAll('button').find((node) => node.getAttribute('data-active') === 'true');
  assert.equal(active.getAttribute('data-channel'), 'whatsapp', 'the filter stays');
  assert.equal(mount.textContent.match(/messaggio \d+/g).length, shownBefore, 'the open pages stay');
  assert.ok(!mount.textContent.includes('messaggio 44 ') && !/messaggio (0|2|4)\b/.test(mount.textContent), 'still WhatsApp only');
  assert.equal(mount.querySelector('.bo-scheda-col-side').scrollTop, 140, 'the side column keeps its scroll');
});

test('another customer clears at once and starts from Tutti', async () => {
  const client = gatedClient();
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'instagram').dispatch('click');

  const release = hold(client);
  const other = view.renderCard('contact', 'c2');
  await new Promise((resolve) => setImmediate(resolve));
  // Backlog 608aa14d554c: only the new scheda's loading state is left, never
  // the old scheda — backlog:1a96094db71d: its skeleton, not a line.
  assert.equal(mount.childNodes.length, 1, 'the previous customer never stays up under another id');
  assert.equal(mount.childNodes[0].getAttribute('aria-busy'), 'true', 'the new scheda shows its loading state');
  assert.ok(!mount.textContent.includes('Guido Presti'), 'no name of the previous customer');
  release();
  await other;
  const active = mount.findAll('button').find((node) => node.getAttribute('data-active') === 'true');
  assert.equal(active.getAttribute('data-channel'), 'all', 'a new scheda starts from Tutti');
});

test('backlog:5a40c73e54aa: another customer keeps the router loading line, never blank', async () => {
  const client = gatedClient();
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCustomerCardView({ doc, mount, client });
  await view.renderCard('contact', 'c1');
  assert.ok(mount.textContent.includes('Guido Presti'));
  // The router painted this screen's loading line before the view read.
  const loading = doc.createElement('div');
  loading.setAttribute('class', 'ui-loading');
  loading.setAttribute('role', 'status');
  loading.textContent = 'Carico Scheda…';
  mount.appendChild(loading);

  const release = hold(client);
  const other = view.renderCard('contact', 'c2');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!mount.textContent.includes('Guido Presti'), 'the previous customer never stays up under another id');
  assert.equal(mount.childNodes.length, 1, 'only the loading state stays, never a blank page');
  // backlog:1a96094db71d: the scheda's skeleton replaces the router line.
  assert.equal(mount.childNodes[0].getAttribute('aria-busy'), 'true', 'the page shows loading while the read runs');
  assert.ok(mount.findAll('span').some((node) => node.getAttribute('data-skeleton') === 'true'), 'grey bars, never blank');
  release();
  await other;
  assert.ok(!mount.textContent.includes('Carico Scheda…'), 'the card replaces the loading line');
  assert.ok(!mount.findAll('span').some((node) => node.getAttribute('data-skeleton') === 'true'), 'no skeleton left');
});

test('a slower older re-read never overwrites a newer one', async () => {
  const client = gatedClient();
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');

  // The older read is held until the newer one is on screen, then lands.
  let releaseOlder;
  client.gate = new Promise((resolve) => { releaseOlder = resolve; });
  const older = view.renderCard('contact', 'c1');
  await new Promise((resolve) => setImmediate(resolve));
  client.gate = null;
  const newer = view.renderCard('contact', 'c1');
  await newer;
  const shown = mount.firstChild;
  assert.ok(shown, 'the newer scheda is on screen');
  releaseOlder();
  await older;
  assert.equal(mount.firstChild, shown, 'the older read landing late never replaces the newer scheda');
  assert.equal(mount.childNodes.length, 1);
});

test('review #612 round 2: the Scrivi window stays open with its text through a re-read', async () => {
  const { mount, panel } = await openComposerMount();
  const area = panel.findAll('textarea')[0];
  area.value = 'Ciao, ti scrivo per';
  // Same customer re-read (as after a note or an Invia elsewhere).
  const card = mount.findAll('div').find((node) => String(node.getAttribute('class')).split(' ').includes('bo-scheda'));
  assert.ok(card);
  await reRead();
  const still = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  assert.equal(still, panel, 'the same window stays');
  assert.equal(still.findAll('textarea')[0].value, 'Ciao, ti scrivo per', 'with the text being written');
  assert.notEqual(mount.findAll('div').find((node) => String(node.getAttribute('class')).split(' ').includes('bo-scheda')), card, 'the scheda itself was swapped');

  async function reRead() {
    mount.findAll('textarea').find((node) => node.getAttribute('name') === 'noteBody').value = 'nota';
    mount.findAll('button').find((node) => node.getAttribute('data-action') === 'add-note').dispatch('click');
    await flushComposer();
  }
});

// Review #612: the in-place swap must never throw away what the person is
// typing in the scheda when a re-read comes from elsewhere (an Invia).
test('review #612: a note being typed survives a re-read of the same scheda', async () => {
  const client = recordingClient(stubClient({ profile: OPPORTUNITY_ONLY_PROFILE }));
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  const noteField = () => mount.findAll('textarea').find((node) => node.getAttribute('name') === 'noteBody');
  noteField().value = 'Richiamare giovedì';

  await view.renderCard('contact', 'c1');
  assert.equal(noteField().value, 'Richiamare giovedì', 'the half-written note is still there');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'add-note').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 1);
  assert.equal(noteField().value, '', 'a saved note leaves the field empty, never copied back');
});

test('review #612: an open Dettagli form keeps its edits through a re-read, and closes on Salva', async () => {
  const client = recordingClient(stubClient({ profile: OPPORTUNITY_ONLY_PROFILE }));
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  const byName = (name) => [...mount.findAll('input'), ...mount.findAll('textarea')].find((node) => node.getAttribute('name') === name);
  byName('firstName').value = 'Guidino';
  byName('email').value = 'nuova@esempio.invalid';

  await view.renderCard('contact', 'c1');
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-action') === 'save-details'), 'the form is still open');
  assert.equal(byName('firstName').value, 'Guidino', 'the typed name stays');
  assert.equal(byName('email').value, 'nuova@esempio.invalid', 'the typed email stays');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-details').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 1);
  assert.equal(client.writes[0].body.firstName, 'Guidino');
  assert.ok(!mount.findAll('button').some((node) => node.getAttribute('data-action') === 'save-details'), 'Salva closes the form');
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-action') === 'edit-details'), 'Modifica is back');
});

test('review #612: a phone number being typed survives a re-read, Annulla closes the panel', async () => {
  const client = recordingClient(stubClient({ card: { ...CARD, phone: CARD_BARE.phone } }));
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'call-customer').dispatch('click');
  const phoneField = () => mount.findAll('input').find((node) => node.getAttribute('type') === 'tel');
  phoneField().value = '+39333000111';

  await view.renderCard('contact', 'c1');
  assert.equal(phoneField()?.value, '+39333000111', 'the half-typed number is still there');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'cancel-phone').dispatch('click');
  await flushClicks();
  assert.equal(phoneField(), undefined, 'Annulla closes the panel for good');
});

test('review #612: another customer never inherits the previous one\'s typing', async () => {
  const client = recordingClient(stubClient({ profile: OPPORTUNITY_ONLY_PROFILE }));
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  mount.findAll('textarea').find((node) => node.getAttribute('name') === 'noteBody').value = 'solo per c1';
  await view.renderCard('contact', 'c2');
  assert.equal(mount.findAll('textarea').find((node) => node.getAttribute('name') === 'noteBody').value ?? '', '');
});

// Review #612 round 3 (P1): an open Dettagli form carries through a re-read
// only the fields the person changed. An untouched field takes the fresh
// server value, so Salva never writes back a stale name over a newer one.
test('review #612 round 3: an untouched Dettagli field takes the fresh value after a re-read', async () => {
  const profile = structuredClone({
    ...OPPORTUNITY_ONLY_PROFILE,
    identity: {
      ...OPPORTUNITY_ONLY_PROFILE.identity,
      contact: { ...OPPORTUNITY_ONLY_PROFILE.identity.contact, firstName: 'Guido', lastName: 'Presti' },
    },
  });
  const client = recordingClient(stubClient({ profile }));
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  const byName = (name) => [...mount.findAll('input'), ...mount.findAll('textarea')].find((node) => node.getAttribute('name') === name);
  byName('email').value = 'nuova@esempio.invalid';

  // Another operator renames the contact; an Invia elsewhere re-reads.
  profile.identity.contact.firstName = 'Guidone';
  await view.renderCard('contact', 'c1');
  assert.equal(byName('email').value, 'nuova@esempio.invalid', 'the typed email stays');
  assert.equal(byName('firstName').value, 'Guidone', 'the untouched name is the fresh one');

  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'save-details').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 1);
  assert.equal(client.writes[0].body.firstName, 'Guidone', 'Salva never writes the stale name back');
  assert.equal(client.writes[0].body.email, 'nuova@esempio.invalid');
});

// Review #612 round 3 (P2): a failed re-read of the scheda already shown
// keeps the Scrivi window and its half-written text.
test('review #612 round 3: a failed re-read of the same scheda keeps the Scrivi window', async () => {
  const inner = composerClient();
  let failCard = false;
  const client = {
    posts: inner.posts,
    async request(path, options = {}) {
      if (failCard && path.includes('/card/')) throw Object.assign(new Error('boom'), { status: 500, code: 'INTERNAL' });
      return inner.request(path, options);
    },
  };
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client, spaceId: 'presti', toast: () => {}, wait: () => Promise.resolve() });
  await view.renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const panel = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  panel.findAll('textarea')[0].value = 'Ciao, ti scrivo per';

  failCard = true;
  await view.renderCard('contact', 'c1');
  assert.ok(mount.textContent.includes('Scheda non disponibile'), 'the failure is said');
  const still = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  assert.equal(still, panel, 'the Scrivi window stays');
  assert.equal(still.findAll('textarea')[0].value, 'Ciao, ti scrivo per', 'with its text');
});

// Review #612 round 3 (P2): a kept filter whose channel the fresh cronologia
// no longer has falls back to «Tutti», never a chip-less false empty state.
test('review #612 round 3: a kept filter on a channel gone from the re-read falls back to Tutti', async () => {
  const message = (i, channel) => ({
    entry: 'message', id: `e${i}`, conversationId: 't1', channel,
    direction: 'inbound', sync: 'received', body: `messaggio ${i}`, teamAuthorId: null,
    remoteHandle: 'x', errorCode: null, occurredAt: new Date(Date.UTC(2026, 10, 1, 8, i)).toISOString(),
  });
  const timeline = structuredClone({ ...TIMELINE, entries: { available: true, count: 2, truncated: false, items: [message(1, 'whatsapp'), message(2, 'instagram')] } });
  const client = stubClient({ timeline });
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-channel') === 'whatsapp').dispatch('click');

  timeline.entries.items = [message(2, 'instagram')];
  timeline.entries.count = 1;
  await view.renderCard('contact', 'c1');
  const active = mount.findAll('button').find((node) => node.getAttribute('data-active') === 'true');
  assert.equal(active?.getAttribute('data-channel'), 'all', 'the filter falls back to Tutti');
  assert.ok(mount.textContent.includes('messaggio 2'), 'the remaining messages show');
});

// The in-place swap keeps open windows; the window that just sent closes as
// on main, so the sent text never stays under a live Invia.
test('review #612 round 3: Invia closes its own Scrivi window before the re-read', async () => {
  const { mount, panel, client } = await openComposerMount();
  panel.findAll('textarea')[0].value = 'Certo, domani alle 18.';
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-send').dispatch('click');
  await flushComposer();
  assert.equal(client.posts.length, 1);
  assert.equal(mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open'), undefined, 'the sent window is closed');
  assert.ok(mount.textContent.includes('Guido Presti'), 'the scheda is on screen');
});

// Review #612 round 5 (P1): a failed re-read of the scheda already shown
// replaces it with the error panel; what was being typed in it (a note, a
// Dettagli edit) comes back with the next scheda that loads.
test('review #612 round 5: typing in the scheda survives a failed re-read and returns on the next one', async () => {
  const base = stubClient({ profile: OPPORTUNITY_ONLY_PROFILE });
  let failCard = false;
  const client = {
    async request(path, options = {}) {
      if (failCard && path.includes('/card/')) throw Object.assign(new Error('boom'), { status: 500, code: 'INTERNAL' });
      return base.request(path, options);
    },
  };
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client, toast: () => {} });
  await view.renderCard('contact', 'c1');
  const byName = (name) => [...mount.findAll('input'), ...mount.findAll('textarea')].find((node) => node.getAttribute('name') === name);
  byName('noteBody').value = 'Richiamare giovedì';
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-details').dispatch('click');
  byName('email').value = 'nuova@esempio.invalid';

  failCard = true;
  await view.renderCard('contact', 'c1');
  assert.ok(mount.textContent.includes('Scheda non disponibile'), 'the failure is said');
  // A second failure in a row keeps what the first one saved.
  await view.renderCard('contact', 'c1');

  failCard = false;
  await view.renderCard('contact', 'c1');
  assert.equal(byName('noteBody').value, 'Richiamare giovedì', 'the half-written note is back');
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-action') === 'save-details'), 'Dettagli is open again');
  assert.equal(byName('email').value, 'nuova@esempio.invalid', 'with the edit');

  // Another customer never inherits it.
  failCard = true;
  await view.renderCard('contact', 'c1');
  failCard = false;
  await view.renderCard('contact', 'c2');
  assert.equal(byName('noteBody').value ?? '', '', 'another customer starts empty');
});

// Production 07/11 (same shape as the calendar phrase): a queued AI draft
// answers 504 BO_DRAFT_PENDING with a requestId and is read back on the same
// path, never asked again; the server's English message never shows.
function pendingDraftClient({ readyAfter = 1 } = {}) {
  const inner = composerClient();
  const drafts = [];
  const reads = [];
  return {
    posts: inner.posts,
    drafts,
    reads,
    async request(path, options = {}) {
      if (path === '/api/customer-hub/messages/draft') {
        enforceAdminWriteGate(path, options);
        drafts.push(JSON.parse(options.body));
        throw Object.assign(new Error('Composer draft pending: poll ?requestId, do not resubmit'), {
          status: 504, code: 'BO_DRAFT_PENDING', requestId: 'draft-req-1',
        });
      }
      if (path.startsWith('/api/customer-hub/messages/draft?requestId=')) {
        reads.push(path);
        if (reads.length < readyAfter) {
          throw Object.assign(new Error('Composer draft pending: poll ?requestId, do not resubmit'), {
            status: 504, code: 'BO_DRAFT_PENDING', requestId: 'draft-req-1',
          });
        }
        return { body: 'Ciao Guido, ti aspettiamo giovedì.' };
      }
      return inner.request(path, options);
    },
  };
}

test('composer AI: a queued draft is read back with its requestId and fills the message', async () => {
  const client = pendingDraftClient({ readyAfter: 3 });
  const { panel } = await openComposerMount({ client });
  const { input, go, area } = aiParts(panel);
  input.value = 'ricordagli la prova';
  go.dispatch('click');
  await flushComposer(20);
  assert.equal(client.drafts.length, 1, 'one POST only');
  assert.equal(client.reads.length, 3, 'read back until ready');
  assert.ok(client.reads.every((path) => path.endsWith('requestId=draft-req-1')));
  assert.equal(area.value, 'Ciao Guido, ti aspettiamo giovedì.');
  assert.ok(!panel.textContent.includes('poll ?requestId'), 'never the English server message');
});

test('composer AI: a draft still queued after a minute says so in Italian and Genera resumes the same request', async () => {
  const client = pendingDraftClient({ readyAfter: 21 });
  const { panel } = await openComposerMount({ client });
  const { input, go, area } = aiParts(panel);
  input.value = 'ricordagli la prova';
  go.dispatch('click');
  await flushComposer(80);
  assert.equal(client.reads.length, 20, 'about a minute of reads');
  assert.match(panel.textContent, /L’AI sta impiegando più del previsto/);
  assert.ok(!panel.textContent.includes('poll ?requestId'), 'never the English server message');
  go.dispatch('click');
  await flushComposer(20);
  assert.equal(client.drafts.length, 1, 'Genera resumes, never a second POST');
  assert.equal(client.reads.length, 21);
  assert.equal(area.value, 'Ciao Guido, ti aspettiamo giovedì.');
});

// Review #664 P1: a transient read failure kept the draft request, never a new POST.
test('composer AI: a transient read-back failure keeps reading the same queued draft', async () => {
  const inner = pendingDraftClient({ readyAfter: 2 });
  let failed = false;
  const client = {
    posts: inner.posts,
    drafts: inner.drafts,
    reads: inner.reads,
    async request(path, options = {}) {
      if (path.startsWith('/api/customer-hub/messages/draft?requestId=') && !failed) {
        failed = true;
        inner.reads.push(path);
        throw Object.assign(new Error('Bad Gateway'), { status: 502, code: 'UNKNOWN' });
      }
      return inner.request(path, options);
    },
  };
  const { panel } = await openComposerMount({ client });
  const { input, go, area } = aiParts(panel);
  input.value = 'ricordagli la prova';
  go.dispatch('click');
  await flushComposer(30);
  assert.equal(client.drafts.length, 1, 'one POST only');
  assert.equal(area.value, 'Ciao Guido, ti aspettiamo giovedì.', 'the ready draft lands after the hiccup');
  assert.ok(!panel.textContent.includes('Bad Gateway'));
});

// Review #664 round 2 P2: the queued draft request survives closing and
// reopening the composer — never a second POST for the same words.
test('composer AI: a queued draft is resumed after ✕ and Scrivi, never asked again', async () => {
  const client = pendingDraftClient({ readyAfter: 21 });
  const { mount, panel } = await openComposerMount({ client });
  const first = aiParts(panel);
  first.input.value = 'ricordagli la prova';
  first.go.dispatch('click');
  await flushComposer(80);
  assert.match(panel.textContent, /L’AI sta impiegando più del previsto/);
  panel.findAll('button').find((node) => node.getAttribute('data-action') === 'composer-close').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'compose-email').dispatch('click');
  await flushComposer();
  const reopened = mount.findAll('div').find((node) => node.getAttribute('data-composer') === 'open');
  const again = aiParts(reopened);
  again.input.value = 'ricordagli la prova';
  again.go.dispatch('click');
  await flushComposer(20);
  assert.equal(client.drafts.length, 1, 'the reopened composer reads the same request back');
  assert.equal(client.reads.length, 21);
  assert.ok(client.reads.at(-1).endsWith('requestId=draft-req-1'));
  assert.equal(again.area.value, 'Ciao Guido, ti aspettiamo giovedì.');
});

// Review #664 round 3 P2: a Genera with other words during the minute of
// read-back was silently dropped.
test('composer AI: other words during the read-back supersede it, the same words keep it', async () => {
  const drafts = [];
  const reads = [];
  const inner = composerClient();
  let releaseRead = () => {};
  const client = {
    posts: inner.posts,
    async request(path, options = {}) {
      if (path === '/api/customer-hub/messages/draft') {
        enforceAdminWriteGate(path, options);
        const body = JSON.parse(options.body);
        drafts.push(body);
        if (body.prompt === 'ricordagli la prova') {
          throw Object.assign(new Error('Composer draft pending: poll ?requestId, do not resubmit'), {
            status: 504, code: 'BO_DRAFT_PENDING', requestId: 'draft-req-1',
          });
        }
        return { body: 'Ciao Guido, il listino è in allegato.' };
      }
      if (path.startsWith('/api/customer-hub/messages/draft?requestId=')) {
        reads.push(path);
        await new Promise((resolve) => { releaseRead = resolve; });
        return { body: 'Testo della prima richiesta' };
      }
      return inner.request(path, options);
    },
  };
  const { panel } = await openComposerMount({ client });
  const { input, go, area } = aiParts(panel);
  input.value = 'ricordagli la prova';
  go.dispatch('click');
  await flushComposer(10);
  assert.equal(reads.length, 1, 'the queued draft is being read back');
  go.dispatch('click');
  await flushComposer(10);
  assert.equal(drafts.length, 1, 'the same words keep the read going, no second POST');
  input.value = 'mandagli il listino';
  go.dispatch('click');
  await flushComposer(10);
  assert.equal(drafts.length, 2, 'other words are a new request');
  assert.equal(drafts[1].prompt, 'mandagli il listino');
  assert.equal(area.value, 'Ciao Guido, il listino è in allegato.');
  releaseRead();
  await flushComposer(10);
  assert.equal(area.value, 'Ciao Guido, il listino è in allegato.', 'the superseded read never overwrites the newer draft');
});

/**
 * backlog:1a96094db71d: a client whose reads each wait for their own
 * release, by path — the test lands them one at a time, like production
 * (12/11: profile 2.4 s, card 5.4 s, timeline 7 s).
 */
function heldByPath(options = {}) {
  const base = stubClient(options);
  /** @type {Array<{ path: string, release: () => void }>} */
  const held = [];
  const client = {
    ...base,
    request(path, opts) {
      return new Promise((resolve, reject) => {
        held.push({ path, release: () => base.request(path, opts).then(resolve, reject) });
      });
    },
  };
  const land = async (prefix) => {
    for (const entry of held.filter((row) => row.path.startsWith(prefix))) {
      held.splice(held.indexOf(entry), 1);
      entry.release();
    }
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  /**
   * Voce 4cd1bbb646d0: the scheda reads in two waves (card and timeline
   * first, the rest after). Draining releases whatever is held, flushes,
   * and repeats — the second wave is only held after the first lands, so a
   * single splice can never free it.
   */
  const drain = async () => {
    for (let round = 0; round < 25 && held.length > 0; round += 1) {
      for (const entry of held.splice(0)) entry.release();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { client, held, land, drain };
}

/** A section card by its title, or undefined. @param {any} mount @param {string} title */
const sectionTitled = (mount, title) => mount.findAll('h4')
  .find((node) => node.textContent === title)?.parentNode;
const isSkeleton = (box) => box?.getAttribute('data-loading') === 'true';

test('608aa14d554c + backlog:1a96094db71d: a scheda opened from a direct link shows its structure at once, never a blank mount', async () => {
  const { client, held, drain } = heldByPath();
  const mount = createMount();
  const rendering = createCustomerCardView({ doc: createFakeDocument(), mount, client }).renderCard('contact', 'c1');
  // Before any read answers: the scheda's skeleton, not a «Carico…» line.
  const panel = mount.firstChild;
  assert.ok(panel, 'the structure is painted at once, not a blank mount');
  assert.equal(panel.getAttribute('aria-busy'), 'true');
  assert.ok(mount.querySelector('.bo-scheda-grid'), 'the three columns are there from the start');
  for (const title of ['Azioni rapide', 'Dettagli', 'Tutti i contatti', '✦ Recap']) {
    assert.ok(isSkeleton(sectionTitled(mount, title)), `«${title}» waits as a skeleton`);
  }
  // Backlog 4cfa30c164ca (supervisore 18/11, NON PASSA con #1014 su Ada
  // Rossi): a prima visita «Offerta» e «Prossimo appuntamento» non si
  // disegnano finché le letture non dicono se esistono — niente scheletri
  // fantasma che poi spariscono.
  assert.equal(sectionTitled(mount, 'Offerta') ?? null, null, 'nessun fantasma Offerta a letture ignote');
  assert.equal(sectionTitled(mount, 'Prossimo appuntamento') ?? null, null, 'nessun fantasma Appuntamento a letture ignote');
  // Backlog 4cfa30c164ca + 9b28b3bc6003 (main, #992): the «Offerta»
  // skeleton paints only when the previous read of this customer had one —
  // never on a first visit, and never held by the slow schema read after
  // the profile was already known empty (see
  // tests/admin-customer-card-scheletro-fantasma-4cfa30c164ca.test.js).
  assert.ok(mount.findAll('span').some((node) => node.getAttribute('data-skeleton') === 'true'), 'grey bars');
  assert.ok(!mount.textContent.includes('Carico la scheda'), 'no lone loading line');
  await new Promise((resolve) => setImmediate(resolve));
  // Voce 4cd1bbb646d0: the first wave is card and timeline alone — no
  // secondary read jumps the queue behind the server's single reader.
  const paths = held.map((entry) => entry.path);
  assert.ok(paths.some((path) => path.startsWith('/api/customer-hub/card/')), 'the card read starts at once');
  assert.ok(paths.some((path) => path.startsWith('/api/customer-hub/timeline/')), 'the timeline read starts at once');
  assert.ok(!paths.some((path) => path.startsWith('/api/customer-data/')), 'no secondary read starts before card and timeline settle');
  assert.ok(!paths.includes('/api/schema'), 'the schema read waits for the first wave');
  await drain();
  await rendering;
  assert.equal(mount.firstChild.getAttribute('aria-busy'), null, 'the scheda is no longer busy');
  assert.ok(!mount.findAll('span').some((node) => node.getAttribute('data-skeleton') === 'true'), 'no skeleton left');
  assert.ok(mount.textContent.includes(CARD.name), 'the scheda painted');
});

test('backlog:1a96094db71d: each section fills as its own read lands, the slow ones keep their skeleton', async () => {
  const { client, held, land, drain } = heldByPath();
  void held;
  const mount = createMount();
  const rendering = createCustomerCardView({ doc: createFakeDocument(), mount, client }).renderCard('contact', 'c1');
  await new Promise((resolve) => setImmediate(resolve));

  // Voce 4cd1bbb646d0: card and timeline land first — the header and the
  // cronologia paint while the profile sections keep their skeleton. A
  // secondary read can no longer land before them (it does not even start
  // until they settle).
  await land('/api/customer-hub/card/');
  await land('/api/customer-hub/timeline/');
  assert.ok(mount.textContent.includes(CARD.name), 'the header shows the customer');
  assert.ok(!isSkeleton(sectionTitled(mount, 'Tutti i contatti')), 'the cronologia paints with the name, without the profile');
  assert.ok(isSkeleton(sectionTitled(mount, '✦ Recap')), 'the recap keeps its skeleton while calls and profile are out');
  assert.ok(isSkeleton(sectionTitled(mount, 'Dettagli')), 'Dettagli waits for the profile');
  assert.equal(mount.firstChild.getAttribute('aria-busy'), 'true', 'still busy while reads are out');

  // The profile and the calls land: their sections fill.
  await land('/api/customer-data/profile/');
  await land('/api/call-intelligence/calls/');
  assert.ok(!isSkeleton(sectionTitled(mount, '✦ Recap')), 'the recap fills once calls, timeline and profile land');
  assert.ok(!isSkeleton(sectionTitled(mount, 'Dettagli')), 'Dettagli fills from card and profile');

  await drain();
  await rendering;
  assert.ok(!isSkeleton(sectionTitled(mount, 'Tutti i contatti')), 'the cronologia painted');
  assert.equal(mount.findAll('h4').filter((node) => node.textContent === 'Dettagli').length, 1, 'one Dettagli, never a skeleton beside it');
});

test('backlog:1a96094db71d: a card read that fails after other sections landed shows the error panel, never a half scheda', async () => {
  const { client, land, drain } = heldByPath({ cardError: Object.assign(new Error('down'), { status: 500, code: 'UNKNOWN' }) });
  const mount = createMount();
  const rendering = createCustomerCardView({ doc: createFakeDocument(), mount, client }).renderCard('contact', 'c1');
  await new Promise((resolve) => setImmediate(resolve));
  // Voce 4cd1bbb646d0: the first wave settles first — the card fails, the
  // timeline lands — and only then do the secondary reads start.
  await land('/api/customer-hub/card/');
  await land('/api/customer-hub/timeline/');
  await drain();
  await rendering;
  assert.ok(mount.textContent.includes('Scheda non disponibile'), 'the error panel takes the screen');
  assert.ok(!mount.textContent.includes('Prossimi passi'), 'no section of a scheda that cannot be read');
});

test('review Muse #835 (P2): a custom field being edited keeps its typing while the other sections land', async () => {
  const defs = [{ key: 'amico', label: 'Amico', type: 'testo' }];
  const { client, land, drain } = heldByPath({ fieldDefs: defs, fieldValues: [] });
  const mount = createMount();
  const rendering = createCustomerCardView({ doc: createFakeDocument(), mount, client }).renderCard('contact', 'c1');
  await new Promise((resolve) => setImmediate(resolve));
  // Voce 4cd1bbb646d0: the field reads belong to the second wave — they
  // start only after card and timeline settle.
  await land('/api/customer-hub/card/');
  await land('/api/customer-hub/timeline/');
  await land('/api/customer-data/fields');
  const edit = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'edit-field:amico');
  assert.ok(edit, 'the custom fields are there before the rest');
  edit.dispatch('click');
  const typed = () => mount.findAll('input').find((node) => node.getAttribute('name') === 'campo:amico');
  typed().value = 'Mario Rossi';
  await land('/api/customer-data/profile/');
  assert.equal(typed()?.value, 'Mario Rossi', 'a section landing keeps the open editor and its typing');
  await drain();
  await rendering;
  assert.equal(typed()?.value, 'Mario Rossi', 'the full answer keeps it too');
  assert.ok(mount.findAll('button').some((node) => node.getAttribute('data-action') === 'save-field-value'), 'Salva is still there');
});

test('review Muse #835 (P2): a field being added keeps its typing while the other sections land', async () => {
  const { client, land, drain } = heldByPath({ fieldDefs: [], fieldValues: [] });
  const mount = createMount();
  const rendering = createCustomerCardView({ doc: createFakeDocument(), mount, client }).renderCard('contact', 'c1');
  await new Promise((resolve) => setImmediate(resolve));
  // Voce 4cd1bbb646d0: the field reads belong to the second wave — they
  // start only after card and timeline settle.
  await land('/api/customer-hub/card/');
  await land('/api/customer-hub/timeline/');
  await land('/api/customer-data/fields');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'add-field').dispatch('click');
  const label = () => mount.findAll('input').find((node) => node.getAttribute('name') === 'nuovo-campo-label');
  label().value = 'Amico';
  await land('/api/customer-data/profile/');
  await drain();
  await rendering;
  assert.equal(label()?.value, 'Amico', 'the new field form survives the repaints with its text');
});

test('review Muse #835 (P2): a partial paint that throws is logged with its cause, and the scheda still paints', async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => { logged.push(args); };
  try {
    const { client, land, drain } = heldByPath();
    const doc = createFakeDocument();
    const make = doc.createElement;
    let boom = false;
    doc.createElement = (tag) => {
      if (boom) throw Object.assign(new Error('fault with Guido Presti inside'), { code: 'BOOM' });
      return make(tag);
    };
    const mount = createMount();
    const rendering = createCustomerCardView({ doc, mount, client }).renderCard('contact', 'c1');
    await new Promise((resolve) => setImmediate(resolve));
    // Voce 4cd1bbb646d0: the throwing paint is a first-wave partial paint
    // (card and timeline), like the profile landing was before.
    boom = true;
    await land('/api/customer-hub/card/');
    await land('/api/customer-hub/timeline/');
    boom = false;
    await drain();
    await rendering;
    assert.ok(mount.textContent.includes(CARD.name), 'the full answer still paints');
  } finally {
    console.error = original;
  }
  const lines = logged.filter(([label]) => label === '[bo] scheda parziale non disegnata');
  assert.equal(lines.length, 1, 'logged once');
  assert.deepEqual(lines[0][1], { area: 'scheda-parziale', code: 'BOOM', name: 'Error', spaceId: null }, 'cause only, never the message or data');
});

test('backlog:1a96094db71d: re-reading the customer on screen never falls back to the skeleton', async () => {
  const client = gatedClient();
  const mount = createMount();
  const view = createCustomerCardView({ doc: createFakeDocument(), mount, client });
  await view.renderCard('contact', 'c1');
  const release = hold(client);
  const again = view.renderCard('contact', 'c1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(mount.textContent.includes(CARD.name), 'the scheda stays up');
  assert.ok(!mount.findAll('span').some((node) => node.getAttribute('data-skeleton') === 'true'), 'no skeleton over what is known');
  release();
  await again;
});

const PLACED_QUOTE_PROFILE = {
  ...PROFILE,
  opportunities: {
    available: true, count: 1, countIsComplete: true, truncated: false,
    items: [{
      id: 'o1', status: 'qualification', stage: 'qualification', name: 'Proposta esempio — Pacchetto 10 PT',
      pipelineKey: 'accordo-sales', pipelineStage: 'proposta',
    }],
  },
  quotes: {
    available: true, count: 1, countIsComplete: true, truncated: false,
    items: [{
      id: 'q9', status: 'approved', name: null, opportunityId: 'o1', opportunityName: 'Proposta esempio — Pacchetto 10 PT',
      opportunityStage: 'qualification', opportunityPipelineKey: 'accordo-sales', opportunityPipelineStage: 'proposta',
    }],
  },
};

test('1e939a362c7c: an offer on a Pipeline has Cambia stato, moving through the same move-stage as the board', async () => {
  const seen = [];
  const base = stubClient({ profile: PLACED_QUOTE_PROFILE, schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] } });
  const client = recordingClient(base);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');

  const change = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'change-offer-stage');
  assert.ok(change, 'the placed offer has the Cambia stato menu');
  change.dispatch('click');
  const voices = mount.findAll('button').filter((node) => node.getAttribute('data-stage') !== null);
  assert.deepEqual(voices.map((node) => node.textContent), ['Richiesta info', 'Prova', 'Pagato', 'Perso'],
    'the voices are the pipeline stages with the board words, never the current one');

  // Pagato is a won stage: like the board it asks Conferma first, with the
  // board's own panel (never a native confirm()).
  voices.find((node) => node.getAttribute('data-stage') === 'pagato').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 0, 'Pagato never posts straight from the menu');
  const question = mount.findAll('p').find((node) => node.getAttribute('class') === 'confirm-question');
  assert.equal(question?.textContent, 'Segnare «Proposta esempio — Pacchetto 10 PT» come Pagato?', 'the board question names the offer');
  const box = question.parentNode;
  assert.equal(box.getAttribute('class'), 'card-confirm', 'the board Conferma panel is shown');
  box.findAll('button').find((node) => node.textContent === 'Conferma').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 1, 'only Conferma posts');
  assert.equal(client.writes[0].path, '/api/modules/opportunity/records/o1/actions/move-stage',
    'the move rides the Pipeline board action, on the opportunity behind the quote');
  assert.deepEqual(client.writes[0].body, { toStage: 'pagato', fromStage: 'proposta' });
  assert.deepEqual(seen, [{ message: 'Spostata in Pagato.', error: false }]);
});

test('1e939a362c7c: an open pipeline stage moves at once, Annulla drops a pending Conferma', async () => {
  const base = stubClient({ profile: PLACED_QUOTE_PROFILE, schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] } });
  const client = recordingClient(base);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, toast: () => {} }).renderCard('contact', 'c1');
  const open = () => mount.findAll('button').find((node) => node.getAttribute('data-action') === 'change-offer-stage').dispatch('click');
  open();
  mount.findAll('button').find((node) => node.getAttribute('data-stage') === 'pagato').dispatch('click');
  const box = mount.findAll('div').find((node) => (node.getAttribute('class') ?? '').startsWith('card-confirm'));
  box.findAll('button').find((node) => node.textContent === 'Annulla').dispatch('click');
  await flushClicks();
  assert.equal(box.getAttribute('class'), 'card-confirm hidden', 'Annulla hides the panel');
  assert.equal(client.writes.length, 0, 'Annulla never posts');
  open();
  mount.findAll('button').find((node) => node.getAttribute('data-stage') === 'prova').dispatch('click');
  await flushClicks();
  assert.deepEqual(client.writes[0].body, { toStage: 'prova', fromStage: 'proposta' }, 'an open stage needs no Conferma, like the board');
});

test('1e939a362c7c: Perso on a Pipeline asks the reason before moving', async () => {
  const base = stubClient({ profile: PLACED_QUOTE_PROFILE, schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] } });
  const client = recordingClient(base);
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client, toast: () => {} }).renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'change-offer-stage').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-stage') === 'perso').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 0, 'Perso never posts without a reason');
  const question = mount.findAll('p').find((node) => node.getAttribute('class') === 'confirm-question');
  assert.ok(question.textContent.includes('Scrivi il motivo della perdita'), 'the board question asks the reason');
  const confirm = question.parentNode.findAll('button').find((node) => node.textContent === 'Conferma');
  confirm.dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 0);
  assert.ok(mount.textContent.includes('Scrivi il motivo della perdita, poi premi Conferma.'));
  const input = mount.findAll('input').find((node) => node.getAttribute('aria-label') === 'Motivo di chiusura');
  input.value = 'Budget finito';
  confirm.dispatch('click');
  await flushClicks();
  assert.deepEqual(client.writes[0].body, { toStage: 'perso', fromStage: 'proposta', reason: 'Budget finito' });
});

test('1e939a362c7c: the menu model covers every offer: quote → its opportunity, placed → pipeline, unplaced → core', () => {
  const pipelines = [accordoSalesPipeline];
  const placed = offerStageMenu(PLACED_QUOTE_PROFILE.quotes.items[0], true, PLACED_QUOTE_PROFILE.opportunities.items, pipelines);
  assert.equal(placed.kind, 'pipeline');
  assert.equal(placed.id, 'o1');
  const unplacedQuote = offerStageMenu({ id: 'q1', status: 'approved', opportunityId: 'o2' }, true, [{ id: 'o2', stage: 'proposal' }], pipelines);
  assert.equal(unplacedQuote.kind, 'core', 'a quote on an offer outside any pipeline moves the core stage');
  assert.equal(unplacedQuote.id, 'o2');
  assert.deepEqual(unplacedQuote.voices.map((voice) => voice.key), ['negotiation', 'won', 'lost']);
  assert.equal(offerStageMenu({ id: 'q1', status: 'approved' }, true, [], pipelines), null, 'no opportunity, no menu');
  assert.equal(offerStageMenu({ id: 'o3', stage: 'proposal', pipelineKey: 'ghost', pipelineStage: 'x' }, false, null, pipelines), null,
    'a pipeline this reader does not compose never falls back to a core move');
});

test('review #683: an offer on a stage its pipeline no longer defines has no Cambia stato', async () => {
  const drift = {
    ...PLACED_QUOTE_PROFILE,
    opportunities: {
      ...PLACED_QUOTE_PROFILE.opportunities,
      items: [{ ...PLACED_QUOTE_PROFILE.opportunities.items[0], pipelineStage: 'vecchia' }],
    },
    quotes: {
      ...PLACED_QUOTE_PROFILE.quotes,
      items: [{ ...PLACED_QUOTE_PROFILE.quotes.items[0], opportunityPipelineStage: 'vecchia' }],
    },
  };
  assert.equal(offerStageMenu(drift.quotes.items[0], true, drift.opportunities.items, [accordoSalesPipeline]), null,
    'no move from a stage outside the definition, and no core fallback');
  const mount = await renderCard(stubClient({ profile: drift, schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] } }));
  assert.equal(mount.findAll('button').filter((node) => node.getAttribute('data-action') === 'change-offer-stage').length, 0,
    'the scheda shows no Cambia stato button');
});

test('review #683: a move still queued on the server reads neutral, never as an error', async () => {
  const seen = [];
  const base = stubClient({ profile: PLACED_QUOTE_PROFILE, schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] } });
  const client = recordingClient(base, () => { throw Object.assign(new Error('queued'), { code: 'BO_CRM_PENDING', status: 202 }); });
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');
  mount.findAll('button').find((node) => node.getAttribute('data-action') === 'change-offer-stage').dispatch('click');
  mount.findAll('button').find((node) => node.getAttribute('data-stage') === 'prova').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 1, 'the move was sent');
  assert.deepEqual(seen, [{ message: 'Non ancora confermato: ricarica la scheda tra poco.', error: false }],
    'the toast is neutral');
  const fieldError = mount.findAll('small').find((node) => (node.getAttribute('class') ?? '') === 'field-error'
    && node.textContent !== '');
  assert.equal(fieldError, undefined, 'no error line');
  const status = mount.findAll('small').find((node) => node.getAttribute('role') === 'status');
  assert.equal(status?.textContent, 'Non ancora confermato: ricarica la scheda tra poco.');
});

test('c1649d1d: the scheda Storia stati names who moved the offer from which stage to which', async () => {
  const profile = {
    ...PLACED_QUOTE_PROFILE,
    opportunities: {
      ...PLACED_QUOTE_PROFILE.opportunities,
      items: [{ ...PLACED_QUOTE_PROFILE.opportunities.items[0], owner: 'elena' }],
    },
  };
  const audit = [
    {
      action: 'opportunity.updated', actorId: 'elena', actorType: 'user', createdAt: '2026-11-08T10:00:00.000Z',
      data: { pipelineKey: 'accordo-sales', pipelineStage: 'prova', fromPipelineStage: 'richiesta-info' },
    },
    {
      action: 'opportunity.updated', actorId: 'elena', actorType: 'user', createdAt: '2026-11-08T11:00:00.000Z',
      data: { pipelineKey: 'accordo-sales', pipelineStage: 'spettro', fromPipelineStage: 'fantasma' },
    },
    {
      action: 'opportunity.updated', actorId: 'elena', actorType: 'user', createdAt: '2026-11-08T12:00:00.000Z',
      data: { owner: 'marco' },
    },
  ];
  const mount = await renderCard(stubClient({
    profile, schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] }, audit,
  }));
  await flushClicks(5);
  const text = mount.textContent;
  assert.ok(text.includes('Storia stati'), 'the history block is titled');
  assert.ok(text.includes('da Richiesta info a Prova · da elena'),
    'a pipeline move reads who, from which stage to which, with the actor the record corroborates');
  assert.ok(!text.includes('fantasma') && !text.includes('spettro'),
    'a move whose side has no label never paints a raw key');
  assert.ok(text.includes('Cambio di stato · da elena'),
    'an unlabelled move still reads the generic Italian line, like the detail');
});

test('review Muse #750 giro 2 (backlog:e52c5e0dd49f): Storia stati names a team actor from the roster, never «utente»', async () => {
  const mount = await renderCard(stubClient({
    profile: PLACED_QUOTE_PROFILE,
    schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] },
    audit: [
      {
        action: 'opportunity.updated', actorId: 'github|48571113', actorType: 'user', createdAt: '2026-11-08T10:00:00.000Z',
        data: { pipelineKey: 'accordo-sales', pipelineStage: 'prova', fromPipelineStage: 'richiesta-info' },
      },
    ],
    team: [{ subject: 'github|48571113', displayName: 'Daniele Pelleri', email: 'dan@example.com' }],
  }));
  await flushClicks(5);
  const text = mount.textContent;
  assert.ok(text.includes('da Daniele Pelleri'), 'the team actor reads the profile name from the roster');
  assert.ok(!text.includes('da utente'), 'no team actor hides behind «utente»');
  assert.ok(!text.includes('github|'), 'no provider id leaks on screen');
});

test('c1649d1d: an unreadable audit trail reads one honest line', async () => {
  const mount = await renderCard(stubClient({
    profile: PLACED_QUOTE_PROFILE,
    schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] },
    auditError: new Error('boom'),
  }));
  await flushClicks(5);
  assert.ok(mount.textContent.includes('Storia stati non leggibile.'),
    'the trail failure is honest, and the card stands');
});

test('review giro 1: a rejected audit read logs its cause, never its payload', async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => { logged.push(args); };
  try {
    const mount = await renderCard(stubClient({
      profile: PLACED_QUOTE_PROFILE,
      schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] },
      auditError: Object.assign(new Error('down'), { code: 'UNKNOWN', status: 500 }),
    }));
    await flushClicks(5);
    assert.ok(mount.textContent.includes('Storia stati non leggibile.'),
      'the operator still reads one honest line');
  } finally {
    console.error = original;
  }
  const reads = logged.filter(([label]) => label === '[bo] offerta non leggibile');
  assert.equal(reads.length, 1, 'the trail failure is logged once');
  assert.deepEqual(reads[0][1], { area: 'scheda-stati', code: 'UNKNOWN', name: 'Error', spaceId: null, status: 500 },
    'on-call sees area, code, name, space and status — never payload or PII');
});

test('review Muse #750 giro 2, P1 on this PR (backlog:e52c5e0dd49f): a rejected roster read is logged and the Storia stati still paints record names', async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => { logged.push(args); };
  try {
    const profile = {
      ...PLACED_QUOTE_PROFILE,
      opportunities: {
        ...PLACED_QUOTE_PROFILE.opportunities,
        items: [{ ...PLACED_QUOTE_PROFILE.opportunities.items[0], owner: 'elena' }],
      },
    };
    const mount = await renderCard(stubClient({
      profile,
      schema: { pipelineContract: 1, pipelines: [accordoSalesPipeline] },
      audit: [
        {
          action: 'opportunity.updated', actorId: 'elena', actorType: 'user', createdAt: '2026-11-08T10:00:00.000Z',
          data: { pipelineKey: 'accordo-sales', pipelineStage: 'prova', fromPipelineStage: 'richiesta-info' },
        },
      ],
      teamError: Object.assign(new Error('down'), { code: 'UNKNOWN', status: 500 }),
    }));
    await flushClicks(5);
    assert.ok(mount.textContent.includes('da elena'),
      'the move still names its record actor when the roster is unavailable');
  } finally {
    console.error = original;
  }
  const reads = logged.filter(([label]) => label === '[bo] offerta non leggibile');
  assert.equal(reads.length, 1, 'the roster failure is logged once, like the trail failure');
  assert.deepEqual(reads[0][1], { area: 'scheda-stati-roster', code: 'UNKNOWN', name: 'Error', spaceId: null, status: 500 },
    'on-call can tell an unavailable roster from an empty one — with no roster data');
});

test('review giro 1: moves without pipelines read generic lines, never a false empty', async () => {
  const profile = {
    ...PLACED_QUOTE_PROFILE,
    opportunities: {
      ...PLACED_QUOTE_PROFILE.opportunities,
      items: [{ ...PLACED_QUOTE_PROFILE.opportunities.items[0], owner: 'elena' }],
    },
  };
  const audit = [
    {
      action: 'opportunity.updated', actorId: 'elena', actorType: 'user', createdAt: '2026-11-08T10:00:00.000Z',
      data: { pipelineKey: 'accordo-sales', pipelineStage: 'prova', fromPipelineStage: 'richiesta-info' },
    },
  ];
  const mount = await renderCard(stubClient({
    profile, schema: { pipelineContract: 1, pipelines: [] }, audit,
  }));
  await flushClicks(5);
  const text = mount.textContent;
  assert.ok(!text.includes('Ancora nessun cambio di stato.'),
    'real moves never read as no moves when the pipelines are unavailable');
  assert.ok(text.includes('Cambio di stato · da elena'),
    'the move reads the generic Italian line, like the detail');
});

test('backlog:af43dffdff83: «Solo SpazioB 0711» reads «SS» in the scheda avatar, never «S?»', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({ doc, mount, client: stubClient({ card: { ...CARD, name: 'Solo SpazioB 0711' } }) }).renderCard('contact', 'c1');
  const avatar = mount.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-avatar');
  assert.equal(avatar.textContent, 'SS');
  assert.ok(!avatar.textContent.includes('?'));
});

// backlog:a060a4aa65b6 (verifica 14/11 01:52Z, «Prova verifica 07/11 B1
// modificato»): the offer is outside any board, so its state is the core
// stage — read with a capital, as the Pipeline lists it («Qualificazione»).
test('a060a4aa65b6: an offer outside any board reads its core stage like the Pipeline, with a capital', async () => {
  const mount = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      opportunities: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'o1', status: 'qualification', stage: 'qualification', name: 'Prova offerta', pipelineKey: null, pipelineStage: null }],
      },
      quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    },
  }));
  const state = mount.findAll('span').find((node) => (node.getAttribute('class') ?? '') === 'bo-scheda-offer-state');
  assert.equal(state?.textContent, 'Qualificazione');
  const { upperFirst, offerStageLabel } = await import('../apps/admin/public/admin-labels.js');
  assert.equal(state.textContent, upperFirst(offerStageLabel([], { stage: 'qualification' })), 'the same words as the Pipeline off-board list');
});

// Voce 714433c2af86, VERIFIER_BACK (returns: 1):
// evidence/supervisor-browser/2026-11-07.md:73 — «AC-3 no: nessun menu per
// lo stato, il badge "Contatto" in testata è uno span senza azione e il
// modulo Modifica non ha lo Stato». Repro del NON PASSA: su un contatto
// senza offerta e senza attività firmata (prove complete a zero) il pill
// resta l'indicatore derivato condiviso con l'elenco (customer-status.js,
// mai un menu che scrive a mano), ma ora porta il motivo italiano come
// tooltip osservabile; lo stato che si cambia da un menu è quello
// dell'offerta mostrata, attraverso il workflow governato. Rosso sul codice
// prima della cura (il badge non aveva alcun title), verde dopo.
test('714433c2af86ac3: il pill derivato spiega il motivo e lo stato offerta si cambia dal menu', async () => {
  const zeroEvidence = {
    orders: { available: true, count: 0, countIsComplete: true, truncated: false, items: [], reason: null },
    contracts: { available: true, count: 0, countIsComplete: true, truncated: false, items: [], reason: null },
    subscriptions: { available: true, count: 0, countIsComplete: true, truncated: false, items: [], reason: null },
  };
  const emptyCommercial = {
    opportunities: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
  };
  // Il contatto della verifica (nessuna offerta, nessuna attività firmata).
  const bare = await renderCard(stubClient({
    profile: { ...PROFILE, ...zeroEvidence, ...emptyCommercial },
  }));
  const badge = bare.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-badge');
  assert.ok(badge, 'the stato pill exists');
  assert.equal(badge.textContent, 'Contatto', 'the pill reads the derived stato in Italian');
  assert.equal(badge.getAttribute('title'), 'Nessuna attività firmata collegata',
    'the pill carries its Italian reason where the verifier looked for the menu');
  assert.ok(bare.textContent.includes('Nessuna attività firmata collegata'),
    'Dettagli states the same reason under Stato');
  assert.equal(
    bare.findAll('button').filter((node) => node.getAttribute('data-action') === 'change-offer-stage').length,
    0,
    'with no offer there is no offer stage to move, so no menu',
  );

  // Con un'offerta in qualificazione lo stato si cambia dal menu.
  const seen = [];
  const base = stubClient({ profile: { ...OPPORTUNITY_ONLY_PROFILE, ...zeroEvidence } });
  const client = recordingClient(base, () => ({ output: { outcome: 'stage_changed' } }));
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, toast: (message, error) => { seen.push({ message, error: error ?? false }); },
  }).renderCard('contact', 'c1');
  const change = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'change-offer-stage');
  assert.ok(change, 'the Cambia stato menu button exists on the shown offer');
  change.dispatch('click');
  const voices = mount.findAll('button').filter((node) => node.getAttribute('data-stage') !== null);
  assert.deepEqual(
    voices.map((node) => node.textContent),
    ['Proposta', 'Persa'],
    'the menu offers the legal Italian moves from qualificazione',
  );
  voices.find((node) => node.getAttribute('data-stage') === 'proposal').dispatch('click');
  await flushClicks();
  assert.equal(client.writes.length, 1, 'one write for the stage move');
  assert.equal(client.writes[0].path, '/api/opportunities/o1/stage', 'the move goes through the governed stage route');
  assert.deepEqual(client.writes[0].body, { targetStage: 'proposal' }, 'the move names its target stage');
  assert.deepEqual(seen, [{ message: 'Stato aggiornato', error: false }], 'the move toasts in Italian');
});
// Voce 2c1c0e149cf9 (seguito 17/11, verifier back su 84ebe9e5: AC-2 il menu
// Offerta si apre a sinistra sotto la sidebar — voci x=156 con sidebar a
// x=264; AC-3 mancano «Prossime azioni» e «✦ suggeriti» nel Recap).
// Repro: rosso sul codice prima della cura, verde dopo.
test('2c1c0e149cf9 seguito 17/11: Offerta resta visibile con la sidebar aperta, il Recap mostra Prossime azioni e suggeriti', async () => {
  // AC-2: il menu condiviso (right:0, largo 290px) usciva dal riquadro
  // stretto e finiva sotto la barra laterale (voci x=156, sidebar a x=264).
  // Il vero difetto non è il lato dell'ancora ma l'antenato che ritaglia:
  // .bo-scheda-col-side ha overflow-y:auto al desktop, e per le regole CSS
  // overflow-x diventa auto e ritaglia il menu anche con left:0/right:auto
  // (review P2 su 0429edd6). La cura toglie il contenitore di scorrimento
  // al desktop: nessuna regola .bo-scheda-col-side può ritagliare a 1280px
  // o più, o una regola min-width la riporta a visible.
  const css = readFileSync(new URL('../apps/admin/public/styles.css', import.meta.url), 'utf8');
  const sideClipsAtDesktop = (cssText) => {
    const baseClips = /\.bo-scheda-col-side\s*\{[^}]*overflow(?:-[xy])?\s*:\s*(auto|scroll|hidden)/.test(cssText);
    if (!baseClips) return false;
    const desktopResets = [...cssText.matchAll(/@media\s*\(([^)]*)\)\s*\{[^]*?\.bo-scheda-col-side\s*\{([^}]*)\}/g)];
    return !desktopResets.some((match) => {
      const minWidth = match[1].match(/min-width\s*:\s*(\d+)px/);
      return minWidth && Number(minWidth[1]) >= 1280 && /overflow\s*:\s*visible/.test(match[2]);
    });
  };
  assert.equal(sideClipsAtDesktop(css), false,
    'no .bo-scheda-col-side clipping ancestor at desktop widths (the Offerta menu would be cut at 1280px+)');
  // L'ancora resta a destra del bottone, dentro l'area visibile.
  const offerRules = [...css.matchAll(/\.bo-scheda-offerwrap[^{]*\{([^}]*)\}/g)].map((match) => match[1]);
  assert.ok(offerRules.some((body) => /left\s*:\s*0/.test(body) && /right\s*:\s*auto/.test(body)),
    'the scheda Offerta menu opens right (left:0, right:auto), never under the sidebar');
  // Il menu si apre davvero dentro il suo wrap, non come finestra diretta.
  const mount = await renderCard(stubClient());
  const offer = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'new-offer');
  assert.ok(offer, 'the Offerta tile exists');
  offer.dispatch('click');
  assert.equal(offer.getAttribute('aria-expanded'), 'true', 'Offerta opens its menu');
  const wrap = offer.parentNode;
  assert.ok(wrap && (wrap.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-offerwrap'),
    'the Offerta tile lives in its menu wrap');
  const menu = (wrap?.childNodes ?? []).find((node) => (node.getAttribute('class') ?? '').split(/\s+/).includes('ui-add-menu'));
  assert.ok(menu, 'the wrap holds the menu');
  assert.ok(!(menu.getAttribute('class') ?? '').split(/\s+/).includes('hidden'), 'the menu is visible after the click');
  assert.ok(menu.textContent.includes("Crea con l'AI"), 'the menu voices creating with the AI');
  assert.ok(menu.textContent.includes('Compila manualmente'), 'the menu voices filling in by hand');
  // AC-3a: con zero passi aperti il titolo resta, con uno stato onesto.
  const empty = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      workTasks: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
    },
  }));
  assert.ok(empty.textContent.includes('Prossime azioni'), 'the recap keeps its Prossime azioni block with no open step');
  // Un passo annullato non è una prossima azione.
  const cancelled = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      workTasks: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'w8', status: 'cancelled', name: 'Richiamare per la prova' }],
      },
    },
  }));
  assert.ok(cancelled.textContent.includes('Prossime azioni'), 'the recap keeps its block with only a cancelled step');
  assert.ok(!cancelled.findAll('button').some((node) => node.getAttribute('data-action') === 'complete-step'),
    'a cancelled step carries no check');
  // AC-3b: il passo aperto dall'AI porta il marchio del prototipo.
  const suggested = await renderCard(stubClient({
    profile: {
      ...PROFILE,
      workTasks: {
        available: true, count: 1, countIsComplete: true, truncated: false,
        items: [{ id: 'w9', status: 'open', name: 'Richiamare per la prova', openedByType: 'agent' }],
      },
    },
  }));
  assert.ok(suggested.textContent.includes('Prossime azioni'), 'the recap lists the next actions');
  assert.ok(suggested.textContent.includes('✦ suggeriti'), 'the AI-suggested step is marked');
});

// backlog:0d68c387 verifier-back (ritorno 2, 18/11): fissato oggi per domani e
// annullato oggi devono stare insieme sotto il giorno dell'evento, non
// divisi tra giorno dell'appuntamento e giorno dell'annullamento. Repro:
// rosso sul codice prima della cura (fissato a startsAt), verde dopo
// (fissato a bookedAt).
test('0d68c387 verifier-back: fissato oggi per domani e annullato oggi restano insieme sotto oggi', async () => {
  const base = new Date();
  base.setUTCHours(12, 0, 0, 0);
  const bookedAt = new Date(base.getTime() - 2 * 3600e3).toISOString();
  const decidedAt = new Date(base.getTime() - 3600e3).toISOString();
  const startsAt = new Date(base.getTime() + 24 * 3600e3).toISOString();
  const endsAt = new Date(base.getTime() + 25 * 3600e3).toISOString();
  const mount = await renderCard(stubClient({
    services: [
      { serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' },
    ],
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 1,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'cancelled', startsAt, endsAt,
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
            cancelReason: 'Il cliente ha disdetto', decidedAt, bookedAt,
          },
        ],
      },
    },
  }));
  const timelineEl = mount.findAll('div').find((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-timeline'));
  assert.ok(timelineEl, 'the cronologia paints');
  const kids = timelineEl.childNodes;
  let day = null;
  let bookedDay = null;
  let cancelledDay = null;
  let bookedIdx = -1;
  let cancelledIdx = -1;
  kids.forEach((node, idx) => {
    if (node.tagName === 'H5') day = node.textContent;
    const cls = String(node.getAttribute?.('class') ?? '');
    const entry = node.getAttribute?.('data-entry') ?? '';
    if (entry === 'appointment-booked:b0') { bookedDay = day; bookedIdx = idx; }
    if (entry === 'appointment-cancelled:b0') { cancelledDay = day; cancelledIdx = idx; }
    void cls;
  });
  assert.ok(bookedIdx !== -1 && cancelledIdx !== -1, 'both rows paint');
  assert.equal(bookedDay, cancelledDay, 'fissato and annullato share the event day');
  assert.equal(Math.abs(bookedIdx - cancelledIdx), 1, 'the pair stays adjacent');
});

// backlog:0d68c387 review Codex P2 su c4f2faa: il fallback maiuscolo vale solo
// per le sigle vere («PT»), mai per le parole senza vocali («my», «by»).
test('0d68c387: ordinary vowel-less words stay sentence-case in the fallback', async () => {
  const mount = await renderCard(stubClient({
    services: [],
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 1,
        truncated: false,
        items: [
          {
            id: 'b0', status: 'booked', startsAt: '2099-11-12T10:00:00.000Z', endsAt: '2099-11-12T10:45:00.000Z',
            serviceKey: 'my-lesson', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
          },
        ],
      },
    },
  }));
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(booked.length, 1, 'the booking still has its row');
  assert.ok(booked[0].textContent.includes('Appuntamento fissato · My lesson ·'), booked[0].textContent);
  assert.ok(!booked[0].textContent.includes('MY lesson'), 'never the uppercased word');
});

// backlog:a5fb07706bff verifier-back su 59c2c14 (EVIDENCE_LINE_NOT_PASS 2026-11-17):
// la riga Email di Fio Neri leggeva «→ in uscita» con Gmail collegato anche
// quando la stessa casella aveva messaggi in entrata. Repro: rosso sul codice
// prima della cura (nome visualizzato «Fio Neri <fio@...>» non unisce con
// «fio@...»), verde dopo.
test('a5fb07706bff verifier-back: la stessa casella con nome visualizzato unisce entrata e uscita', async () => {
  const items = [
    ...TIMELINE.entries.items,
    { entry: 'message', id: 'g-in', conversationId: 't4', channel: 'gmail', direction: 'inbound',
      sync: 'received', body: 'Ciao', teamAuthorId: null,
      remoteHandle: 'Fio Neri <Fio@PrestiGroup.it>', errorCode: null, occurredAt: '2026-10-20T13:00:00.000Z' },
    { entry: 'message', id: 'e-out', conversationId: 't5', channel: 'email', direction: 'outbound',
      sync: 'delivered', body: 'Risposta', teamAuthorId: 'elena',
      remoteHandle: 'fio@prestigroup.it', errorCode: null, occurredAt: '2026-10-20T13:05:00.000Z' },
  ];
  const timeline = { ...TIMELINE, entries: { ...TIMELINE.entries, count: items.length, items } };
  const mount = await renderCard(stubClient({ timeline }));
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
  const rows = mount.findAll('p').filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-identity')
    && node.getAttribute('data-channel'));
  const syncOf = (channel) => rows.find((node) => node.getAttribute('data-channel') === channel)
    ?.findAll('span').find((node) => node.getAttribute('class') === 'bo-scheda-identity-sync')?.textContent ?? null;
  assert.equal(syncOf('gmail'), '↔ in entrata e in uscita', 'same mailbox with display name unions on gmail row');
  assert.equal(syncOf('email'), '↔ in entrata e in uscita', 'same mailbox with display name unions on email row');
});

// backlog:df364d3027e5: a future booking that was cancelled never reads as
// fixed — no green «Appuntamento fissato» check for a slot that will not
// happen; the cronologia keeps the «Appuntamento annullato» row instead.
test('df364d3027e5: a future cancelled booking shows no fissato check, only the annullato row', async () => {
  const mount = await renderCard(stubClient({
    services: [
      { serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' },
    ],
    timeline: {
      ...TIMELINE,
      appointments: {
        available: true,
        count: 1,
        truncated: false,
        items: [
          {
            id: 'b9', status: 'cancelled', startsAt: '2099-11-20T10:00:00.000Z', endsAt: '2099-11-20T10:45:00.000Z',
            serviceKey: 'lezione-prova', teamMemberId: 'coach-guido', priceCents: 1500, currency: 'EUR', notes: null,
            cancelReason: 'Il cliente ha disdetto', decidedAt: '2026-11-18T15:00:00.000Z',
          },
        ],
      },
    },
  }));
  const booked = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-booked'));
  assert.equal(booked.length, 0, 'no green fissato check for a future slot that was cancelled');
  const cancelled = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('bo-scheda-entry-cancelled'));
  assert.equal(cancelled.length, 1, 'the cancellation row stays');
  assert.ok(cancelled[0].textContent.includes('Appuntamento annullato · Lezione di prova ·'), cancelled[0].textContent);
  assert.ok(!mount.textContent.includes('Appuntamento fissato'), 'no fixed row at all for the cancelled future');
});

// backlog:d29bc93caf92: the booking made from the scheda is cancelled from
// the scheda — «Annulla» under «Prossimo appuntamento» asks the question
// with the optional reason and posts the Calendario's own cancel route.
test('d29bc93caf92: «Prossimo appuntamento» cancels the booking from the scheda', async () => {
  const base = stubClient({
    services: [
      { serviceKey: 'pt-single', name: 'PT singola', priceCents: 4000, currency: 'EUR' },
    ],
  });
  const writes = [];
  const client = {
    ...base,
    async request(path, options = {}) {
      if (path === '/api/appointments/cancel' && (options?.method ?? 'GET') !== 'GET') {
        enforceAdminWriteGate(path, options);
        let body = options?.body ?? {};
        if (typeof body === 'string') body = JSON.parse(body);
        writes.push({ path, method: options.method, body });
        return { status: 'cancelled', id: 'b1' };
      }
      return base.request(path, options);
    },
  };
  const toasts = [];
  const doc = createFakeDocument();
  const mount = createMount();
  await createCustomerCardView({
    doc, mount, client, spaceId: 'spazio-1',
    toast: (text, error) => { toasts.push({ text, error: error ?? false }); },
  }).renderCard('contact', 'c1');
  const ask = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'cancel-appointment');
  assert.ok(ask, '«Annulla» reads under «Prossimo appuntamento»');
  assert.equal(ask.textContent, 'Annulla');
  ask.dispatch('click');
  await flush();
  assert.ok(mount.textContent.includes('Annullare l\u2019appuntamento?'), 'the question asks');
  const reason = mount.findAll('input').find((node) => node.getAttribute('name') === 'appointment-cancel-reason');
  assert.ok(reason, 'the optional reason rides along');
  reason.value = 'Il cliente ha disdetto';
  const yes = mount.findAll('button').find((node) => node.getAttribute('data-action') === 'cancel-appointment-yes');
  assert.ok(yes, '«Sì, annulla» confirms');
  yes.dispatch('click');
  await flush();
  await flush();
  assert.equal(writes.length, 1, 'one cancel leaves');
  assert.equal(writes[0].path, '/api/appointments/cancel');
  assert.deepEqual(writes[0].body, { id: 'b1', reason: 'Il cliente ha disdetto', spaceId: 'spazio-1' },
    'the cancel names the booking, the reason and the space');
  assert.ok(toasts.some((toast) => toast.text === 'Appuntamento annullato.' && toast.error === false),
    `the success toasts as information: ${JSON.stringify(toasts)}`);
  assert.ok(base.calls.filter((path) => path.startsWith('/api/customer-hub/timeline/')).length >= 2,
    'the timeline is re-read after the cancellation, like after a booking');
});
