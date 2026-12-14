// @ts-check

import test, { beforeEach } from 'node:test';
import { enforceAdminWriteGate } from './helpers/admin-strict-client.js';
import assert from 'node:assert/strict';
import { forgetCachedProfile } from '../apps/admin/public/admin-profilo.js';

// backlog:30f7ce51c87a: /api/profile is kept once per app start, but each
// test paints with its own mocked answer, so the kept answer is dropped
// before every test — otherwise one test's profile leaks into the next.
beforeEach(() => { forgetCachedProfile(); });
import {
  assignMemberColors,
  CAL_MEMBER_TINTS,
  catalogBookingServices,
  readBookingServices,
  readBookingServicesDetailed,
  channelOf,
  createCalendarioView,
  calendarRefusalText,
  servicePresendError,
  dayHead,
  formatPriceCents,
  serviceOptionLabel,
  displayKeys,
  draftDayKey,
  draftDayOnly,
  draftMinutes,
  draftWhen,
  dropHeldOverlaps,
  filterPhraseProposals,
  GRID_START_MINUTES,
  gridRowsFor,
  lanesFor,
  memberColorIndex,
  memberInitials,
  memberLabelFor,
  openingWeekKeys,
  parseMemberFilter,
  personRows,
  resolveDraftMemberIds,
  personFreeSlots,
  rankPhraseProposals,
  resolveMemberName,
  romeMinutes,
  romeWeekKeys,
  serviceKeyFor,
  serviceLabel,
  wakeSearchText,
  slugifyServiceKey,
  slotInGrid,
  statusWord,
  teamRows,
  weekCovers,
  weekLabel,
  weekWindow,
} from '../apps/admin/public/admin-calendario.js';
import { parseModuleRoute, WAKE_WAIT_TEXT } from '../apps/admin/public/admin-core.js';
import { hasUnsavedWork, resetVersionWatchState } from '../apps/admin/public/admin-version.js';
import { parseCustomerListQuery } from '../packages/customer-data/src/customers.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';

/**
 * The team calendar (BO-F3 "07 Calendario") renders the week from the
 * appointments operations, drafts a phrase into the manual form, proposes
 * free slots and books only on explicit confirmation — all against a stub
 * client here. The full HTTP path is covered by tests/admin-calendario-routes.
 *
 * DOM tests pin `now` to Friday 2026-10-23 06:00Z: the painted week is the
 * Oct 19–25 fixture week, and 08:00 Rome stays outside the painted hours so
 * no now-line appears (backlog:c51dca86dc66: the opening week holds today
 * even on the weekend, so Sunday opens this same week).
 */

const WEEK = {
  from: '2026-10-19T00:00:00.000Z',
  to: '2026-10-26T00:00:00.000Z',
  members: [
    {
      teamMemberId: 'marco',
      appointments: [
        {
          id: 'a1',
          status: 'booked',
          startsAt: '2026-10-22T16:00:00.000Z',
          endsAt: '2026-10-22T16:30:00.000Z',
          serviceKey: 'taglio',
          teamMemberId: 'marco',
          priceCents: 4500,
          currency: 'EUR',
          notes: null,
          sourceKey: 'calendario:marco:1:c1',
          subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
        },
        {
          id: 'a2',
          // A closed booking that still paints (backlog:5346ab531538: a
          // cancelled one leaves the grid, a done one stays).
          status: 'done',
          startsAt: '2026-10-23T09:00:00.000Z',
          endsAt: '2026-10-23T09:30:00.000Z',
          serviceKey: 'barba',
          teamMemberId: 'marco',
          priceCents: 2000,
          currency: 'EUR',
          notes: '<img src=x onerror=alert(1)>',
          sourceKey: 'calendario:marco:2:c2',
          subject: { resource: 'contact', id: 'c2', owner: 'host', ownerPackage: null, label: null },
        },
      ],
    },
  ],
};

/** Bodies travel through the submissions wrapper as JSON text: parse back. */
function payload(call) {
  if (typeof call.body === 'string') {
    try { return JSON.parse(call.body); } catch { return call.body; }
  }
  return call.body;
}

function stubClient({ week = WEEK, slots = [], phrase = null, profiles = null, customers = null, failWith = null, failConfirmWith = null, memberships = undefined, membershipsError = null, profile = undefined, suggestGroups = undefined, catalog = null, failPhraseWith = null } = {}) {
  const calls = [];
  const notFound = () => {
    const error = new Error('not composed');
    error.code = 'NOT_FOUND';
    error.status = 404;
    return error;
  };
  return {
    calls,
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      calls.push({ path, method: options.method ?? 'GET', body: options.body });
      if (failWith) throw failWith;
      // The framework on its own serves no bookable services list: 404,
      // and the menu reads the catalog (review #805 giro 2).
      if (path === '/api/appointments/services') throw notFound();
      if (path.startsWith('/api/customer-data/profile/')) {
        if (profiles && Object.hasOwn(profiles, path)) return profiles[path];
        throw notFound();
      }
      if (path.startsWith('/api/catalog/products')) {
        if (catalog) return catalog;
        throw notFound();
      }
      if (path.startsWith('/api/customer-data/customers')) {
        if (customers) return customers(path);
        throw notFound();
      }
      if (path === '/api/appointments/confirm' && failConfirmWith) throw failConfirmWith;
      if (path === '/api/appointments/phrase' && failPhraseWith) throw failPhraseWith;
      if (path === '/api/appointments/propose' || path === '/api/appointments/confirm') {
        const body = payload({ body: options.body });
        if (path === '/api/appointments/propose') {
          return { decision: 'confirm-required', draft: body, spaceId: 'locale', permission: 'book-appointments' };
        }
        return { decision: 'booked', appointment: { ...body, id: 'b1', status: 'confirmed' }, replayed: false, spaceId: 'locale' };
      }
      if (path === '/api/spine/memberships') {
        if (membershipsError) throw membershipsError;
        if (memberships !== undefined) return { items: memberships };
      }
      if (path === '/api/profile') {
        // Unknown by default: the same silence a refused profile keeps, so
        // every older test reads the pre-connection behavior unchanged.
        if (profile !== undefined) return profile;
        return { member: null, connections: { available: false, reason: 'PROFILE_NOT_COMPOSED', items: [] } };
      }
      if (path.startsWith('/api/appointments/team-week')) return week;
      if (path.startsWith('/api/appointments/suggest-slots')) {
        if (suggestGroups !== undefined) return { from: '', to: '', slotMinutes: 30, members: suggestGroups };
        return { from: '', to: '', slotMinutes: 30, members: [{ teamMemberId: 'marco', slots }] };
      }
      // A queue of drafts answers one phrase per call, so a test can run two
      // phrases in a row (backlog:65ed7430: timed, then day-only).
      if (path === '/api/appointments/phrase') {
        const next = Array.isArray(phrase) ? (phrase.length > 0 ? phrase.shift() : null) : phrase;
        return { draft: next, dryRun: false, spaceId: 'locale' };
      }
      if (path === '/api/appointments/propose') {
        return { decision: 'confirm-required', draft: options.body, spaceId: 'locale', permission: 'book-appointments' };
      }
      if (path === '/api/appointments/confirm') {
        return { decision: 'booked', appointment: { ...options.body, id: 'b1', status: 'confirmed' }, replayed: false, spaceId: 'locale' };
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
}

function texts(mount, tag) {
  // backlog:667f1f1c: 15–30-min blocks paint one compact span
  // «Titolo, 12:00» instead of a separate time span plus strong title.
  // Map the compact line back to its title so title assertions keep
  // reading the block the way they did before the cure.
  if (tag === 'strong') {
    const compact = mount.findAll('span')
      .filter((node) => (node.getAttribute?.('class') ?? '').split(/\s+/).includes('cal-compact'))
      .map((node) => String(node.textContent ?? '').replace(/, \d{1,2}:\d{2}$/, ''));
    return mount.findAll(tag).map((node) => node.textContent).concat(compact);
  }
  return mount.findAll(tag).map((node) => node.textContent);
}

function clickButton(mount, label) {
  const button = mount.findAll('button').find((node) => node.textContent.includes(label));
  assert.ok(button, `button "${label}" exists`);
  button.dispatch('click');
  return button;
}

// The roster behind the manual customer search: name buttons only, the same
// read-only list the Clienti view pages.
function customersOf(items) {
  return (path) => {
    const query = new URL(path, 'http://stub.test').searchParams.get('q') ?? '';
    const needle = query.toLowerCase();
    return { items: items.filter((item) => String(item?.name ?? '').toLowerCase().includes(needle)) };
  };
}

// BO-F6-11 fetta 8 (owner 29/10): the manual customer rides a name search,
// never a typed id. Types the query, waits out the search, clicks the name.
async function pickCustomerByName(mount, name, rounds = 7) {
  const search = mount.querySelector('input[name="customerSearch"]');
  assert.ok(search, 'the manual form searches the customer by name');
  search.value = name;
  search.dispatch('input');
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const choice = mount.findAll('button').find((node) => node.textContent === name);
  assert.ok(choice, `the search lists ${name} by name`);
  choice.dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
}

// BO-F6-11 fetta 9: the manual person is a choice among the known team while
// the filter names someone — a design-system select, never a typed id. With
// nobody known the plain text field stays.
function personField(mount) {
  return mount.querySelector('select[name="teamMemberId"]')
    ?? mount.findAll('input').find((node) => node.getAttribute('name') === 'teamMemberId')
    ?? null;
}

function choosePerson(mount, id) {
  const field = personField(mount);
  assert.ok(field, 'the manual form names its person');
  field.value = id;
  field.dispatch('change');
}

test('week keys are Monday..Sunday in Rome and the window covers the week', () => {
  // Sunday 2026-10-25 belongs to the Oct 19–25 week.
  const keys = romeWeekKeys(new Date('2026-10-25T10:00:00Z'));
  assert.deepEqual(keys, [
    '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22',
    '2026-10-23', '2026-10-24', '2026-10-25',
  ]);
  const window = weekWindow(keys);
  assert.ok(Date.parse(window.from) < Date.parse('2026-10-19T00:00:00+02:00'));
  assert.ok(Date.parse(window.to) > Date.parse('2026-10-25T23:59:00+01:00'));
  assert.match(weekLabel(keys) ?? '', /ott/);
});

// backlog:c51dca86dc66 (was df55cf25) — on Sunday 2026-11-01 the calendar
// used to open the coming week (Nov 2–8). The opening week is the
// containing one every day, and the painted columns show the current day
// even on the weekend, so today never vanishes from its own week.
test('opening week is the containing one on Saturday and Sunday too', () => {
  // Sunday 2026-11-01 (Rome): Oct 26 – Nov 1 opens, holding today.
  assert.deepEqual(openingWeekKeys(new Date('2026-11-01T10:00:00Z')), [
    '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29',
    '2026-10-30', '2026-10-31', '2026-11-01',
  ]);
  // The painted days are the work days plus today (Sunday).
  assert.deepEqual(
    displayKeys(openingWeekKeys(new Date('2026-11-01T10:00:00Z')), new Date('2026-11-01T10:00:00Z')),
    ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-11-01'],
  );
  // Saturday 2026-10-31 (Rome): same — the week holds today, not the next one.
  assert.deepEqual(openingWeekKeys(new Date('2026-10-31T10:00:00Z'))[0], '2026-10-26');
  assert.deepEqual(
    displayKeys(openingWeekKeys(new Date('2026-10-31T10:00:00Z')), new Date('2026-10-31T10:00:00Z'))[5],
    '2026-10-31',
  );
});

test('backlog:c51dca86dc66: displayKeys paints Mon..Fri, plus today on the weekend only', () => {
  const week = ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01'];
  // A Wednesday paints the five work days, no weekend.
  assert.deepEqual(displayKeys(week, new Date('2026-10-28T10:00:00Z')), week.slice(0, 5));
  // Saturday paints Mon..Fri plus Saturday itself.
  assert.deepEqual(displayKeys(week, new Date('2026-10-31T10:00:00Z')), [...week.slice(0, 5), '2026-10-31']);
  // Sunday paints Mon..Fri plus Sunday itself.
  assert.deepEqual(displayKeys(week, new Date('2026-11-01T10:00:00Z')), [...week.slice(0, 5), '2026-11-01']);
  // Today outside the loaded week adds nothing.
  assert.deepEqual(displayKeys(week, new Date('2026-11-04T10:00:00Z')), week.slice(0, 5));
  assert.deepEqual(displayKeys(null, new Date('2026-11-01T10:00:00Z')), []);
});

test('opening week is the containing one on work days', () => {
  // Monday 2026-10-26 and Friday 2026-10-30 both open Oct 26 – Nov 1.
  for (const at of ['2026-10-26T10:00:00Z', '2026-10-30T10:00:00Z']) {
    assert.deepEqual(openingWeekKeys(new Date(at)), [
      '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29',
      '2026-10-30', '2026-10-31', '2026-11-01',
    ]);
  }
});

test('member filter splits, trims and dedups — never a whole-team read', () => {
  assert.deepEqual(parseMemberFilter('marco, sara ,marco,'), ['marco', 'sara']);
  assert.deepEqual(parseMemberFilter(''), []);
  assert.deepEqual(parseMemberFilter(null), []);
});

test('week label names both years when the Rome week spans New Year', () => {
  // Thursday 2026-01-01 belongs to the Dec 29 – Jan 4 week: the trailing
  // year alone would pin the wrong year on the January days.
  const keys = romeWeekKeys(new Date('2026-01-01T10:00:00Z'));
  assert.deepEqual(keys[0], '2025-12-29');
  assert.deepEqual(keys[6], '2026-01-04');
  assert.equal(weekLabel(keys), '29 dic 2025 – 4 gen 2026');
});

test('week label keeps a single year inside one year', () => {
  assert.equal(
    weekLabel(['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25']),
    '19 ott – 25 ott 2026',
  );
});

test('calendario route resolves, deeper paths stay invalid', () => {
  assert.deepEqual(parseModuleRoute('#/calendario'), { view: 'calendario' });
  assert.deepEqual(parseModuleRoute('#/calendario/marco'), { view: 'invalid' });
});

// BO-F6-11 fetta 4 (specs/calendario.md C13): the work week is five columns.
test('week renders five day columns with real Rome-time events', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  // No members named yet: the honest prompt, not a blank screen.
  assert.ok(texts(mount, 'p').some((text) => text.includes('Scegli le persone')));
  // No appointment read without named members (fetta 7 refines this pin:
  // the Team roster read is not a week read and may go out on its own).
  // P1 11/11: the bookable services list is a menu read, not a week read.
  assert.ok(client.calls.every((call) => !String(call.path).startsWith('/api/appointments/')
    || call.path === '/api/appointments/services'));

  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const days = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'));
  assert.equal(days.length, 5);
  const heads = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day-head'));
  assert.equal(heads.length, 5);
  assert.ok(heads[0].textContent.includes('lun 19'), 'C13: the first head reads <ddd> <n>');
  assert.ok(heads[4].textContent.includes('ven 23'), 'C13: five work days, Mon..Fri');
  // Thursday 22 Oct 18:00 Rome (16:00Z in summer).
  // backlog:667f1f1c: 30-min blocks read on one compact line «Titolo, 18:00».
  assert.ok(texts(mount, 'span').some((text) => /taglio/i.test(text) && text.includes('18:00')), `the 30-min block reads compact: ${JSON.stringify(texts(mount, 'span'))}`);
  // Closed rows stay listed with their status, in Italian (C14); a
  // cancelled booking leaves the grid (backlog:5346ab531538).
  assert.ok(texts(mount, 'span').includes('svolto'));
  assert.ok(!texts(mount, 'span').includes('done'), 'C14: never the raw English status');
  // No customer control paints before a selection: the card owns it (fetta 5).
  assert.equal(mount.findAll('a').length, 0);
  // Selecting the block opens the popover, and the customer links the scheda.
  const block = mount.findAll('button').find((node) => /taglio/i.test(node.textContent));
  assert.ok(block, 'the taglio block is a button');
  block.dispatch('click');
  const open = mount.findAll('a').find((node) => node.getAttribute('title') === 'Apri scheda cliente');
  assert.ok(open, 'the popover links the scheda, never a raw id');
});

// backlog:f9cf5e4616c2 — a Saturday appointment Oggi lists must read in the
// team week on the same day and time, never vanish with the weekend.
test('a Saturday booking paints its own column on the same day and time', async () => {
  const saturday = {
    ...WEEK,
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'a-sat',
        status: 'booked',
        // Saturday 2026-10-24, 10:00–10:30 Rome (CEST).
        startsAt: '2026-10-24T08:00:00.000Z',
        endsAt: '2026-10-24T08:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'marco',
        priceCents: 4500,
        currency: 'EUR',
        notes: null,
        sourceKey: 'calendario:marco:sat:c1',
        subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
      }],
    }],
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ week: saturday }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const heads = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day-head'));
  assert.equal(heads.length, 6, 'the Saturday booking opens its own column');
  assert.ok(heads[5].textContent.includes('sab 24'), `the sixth head is Saturday: ${heads[5].textContent}`);
  const days = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'));
  assert.equal(days.length, 6);
  assert.ok(texts(mount, 'span').some((text) => /taglio/i.test(text) && text.includes('10:00')), 'the Saturday block keeps its Rome time on its compact line');
});

// backlog:f9cf5e4616c2 — the event Oggi asks for («Prima della prossima
// call», ven 20 nov 17:00) must read in the team week 16-20 nov on the same
// day and hour even when the roster is refused and no member is named: the
// pending member scopes the entry load, like reloadAfterBooking does.
test('the event Oggi asks for loads its week even with no named member', async () => {
  const friday = {
    ...WEEK,
    from: '2026-11-15T00:00:00.000Z',
    to: '2026-11-24T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'a-oggi',
        status: 'booked',
        // Friday 2026-11-20, 17:00–17:30 Rome (CET).
        startsAt: '2026-11-20T16:00:00.000Z',
        endsAt: '2026-11-20T16:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'marco',
        priceCents: 4500,
        currency: 'EUR',
        notes: 'Prima della prossima call',
        sourceKey: 'calendario:marco:oggi:c1',
        subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
      }],
    }],
  };
  const store = {};
  const storage = {
    getItem: (key) => (Object.hasOwn(store, key) ? store[key] : null),
    setItem: (key, value) => { store[key] = String(value); },
    removeItem: (key) => { delete store[key]; },
  };
  storage.setItem('accordo.bo.calendar-event', JSON.stringify({ id: 'a-oggi', day: '2026-11-20', member: 'marco' }));
  const refused = Object.assign(new Error('forbidden'), { code: 'SPINE_MEMBERSHIP_FORBIDDEN', status: 403 });
  const client = stubClient({ week: friday, membershipsError: refused });
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, storage, now: () => new Date('2026-11-20T08:00:00Z') });
  await view.render();
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const weeks = () => client.calls.filter((call) => call.path.startsWith('/api/appointments/team-week'));
  assert.ok(weeks().some((call) => call.path.includes('teamMemberIds=marco')), 'the asked member scopes the entry load');
  const heads = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day-head'));
  const fridayHead = heads.findIndex((node) => node.textContent.includes('ven 20'));
  assert.notEqual(fridayHead, -1, 'the 16-20 nov week paints Friday');
  const days = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'));
  assert.ok(days[fridayHead].textContent.includes('17:00'), 'the asked appointment paints Friday at the same hour');
  assert.ok(!days.some((day, index) => index !== fridayHead && day.textContent.includes('17:00')), 'the asked appointment paints nowhere else');
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card && card.textContent.includes('17:00'), 'the asked event opens selected');
});

// backlog:f9cf5e4616c2 (seguito 19/11, famiglia persona-identificativi) —
// Oggi shows today's appointments assigned to «coach-…», who is not in the
// Team: the asked event still scopes the entry load and its blocks paint on
// the same day and hour, never an empty grid. Same entry path as the test
// above, with an assignee the roster does not know.
test('the event Oggi asks for paints even when its member is outside the Team', async () => {
  const friday = {
    ...WEEK,
    from: '2026-11-15T00:00:00.000Z',
    to: '2026-11-24T00:00:00.000Z',
    members: [{
      teamMemberId: 'coach-x',
      appointments: [{
        id: 'a-oggi',
        status: 'booked',
        // Friday 2026-11-20, 17:00–17:30 Rome (CET).
        startsAt: '2026-11-20T16:00:00.000Z',
        endsAt: '2026-11-20T16:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'coach-x',
        priceCents: 4500,
        currency: 'EUR',
        notes: 'Prima della prossima call',
        sourceKey: 'calendario:coach-x:oggi:c1',
        subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
      }],
    }],
  };
  const store = {};
  const storage = {
    getItem: (key) => (Object.hasOwn(store, key) ? store[key] : null),
    setItem: (key, value) => { store[key] = String(value); },
    removeItem: (key) => { delete store[key]; },
  };
  storage.setItem('accordo.bo.calendar-event', JSON.stringify({ id: 'a-oggi', day: '2026-11-20', member: 'coach-x' }));
  const refused = Object.assign(new Error('forbidden'), { code: 'SPINE_MEMBERSHIP_FORBIDDEN', status: 403 });
  const client = stubClient({ week: friday, membershipsError: refused });
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, storage, now: () => new Date('2026-11-20T08:00:00Z') });
  await view.render();
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const weeks = () => client.calls.filter((call) => call.path.startsWith('/api/appointments/team-week'));
  assert.ok(weeks().some((call) => call.path.includes('teamMemberIds=coach-x')), 'the asked outsider scopes the entry load');
  const heads = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day-head'));
  const fridayHead = heads.findIndex((node) => node.textContent.includes('ven 20'));
  assert.notEqual(fridayHead, -1, 'the 16-20 nov week paints Friday');
  const days = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'));
  assert.ok(days[fridayHead].textContent.includes('17:00'), 'the outsider appointment paints Friday at the same hour');
  assert.ok(!days.some((day, index) => index !== fridayHead && day.textContent.includes('17:00')), 'the outsider appointment paints nowhere else');
});

// backlog:f9cf5e4616c2 (il caso del Mac: tutti spuntati) — with the roster
// known and the whole team listed, the asked outsider still joins the week
// request beside the team, and its blocks paint on the same day and hour.
test('the asked outsider joins the named team week instead of vanishing', async () => {
  const friday = {
    ...WEEK,
    from: '2026-11-15T00:00:00.000Z',
    to: '2026-11-24T00:00:00.000Z',
    members: [{
      teamMemberId: 'coach-x',
      appointments: [{
        id: 'a-oggi',
        status: 'booked',
        // Friday 2026-11-20, 17:00–17:30 Rome (CET).
        startsAt: '2026-11-20T16:00:00.000Z',
        endsAt: '2026-11-20T16:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'coach-x',
        priceCents: 4500,
        currency: 'EUR',
        notes: 'Prima della prossima call',
        sourceKey: 'calendario:coach-x:oggi:c1',
        subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
      }],
    }],
  };
  const store = {};
  const storage = {
    getItem: (key) => (Object.hasOwn(store, key) ? store[key] : null),
    setItem: (key, value) => { store[key] = String(value); },
    removeItem: (key) => { delete store[key]; },
  };
  storage.setItem('accordo.bo.calendar-event', JSON.stringify({ id: 'a-oggi', day: '2026-11-20', member: 'coach-x' }));
  const client = stubClient({
    week: friday,
    memberships: [
      { subject: 'marco', role: 'operator', displayName: 'Marco' },
      { subject: 'sara', role: 'owner', displayName: 'Sara' },
    ],
  });
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, storage, now: () => new Date('2026-11-20T08:00:00Z') });
  await view.render();
  for (let round = 0; round < 10; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const weeks = () => client.calls.filter((call) => call.path.startsWith('/api/appointments/team-week'));
  assert.ok(weeks().some((call) => call.path.includes('marco')), 'the team still scopes the week');
  assert.ok(weeks().some((call) => call.path.includes('coach-x')), 'the asked outsider joins the named team load');
  const heads = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day-head'));
  const fridayHead = heads.findIndex((node) => node.textContent.includes('ven 20'));
  assert.notEqual(fridayHead, -1, 'the 16-20 nov week paints Friday');
  const days = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'));
  assert.ok(days[fridayHead].textContent.includes('17:00'), 'the outsider appointment paints Friday at the same hour');
});

test('the week pager reloads the named members instead of blanking the week', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  const flush = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  await flush();
  const weeks = () => client.calls.filter((call) => call.path.startsWith('/api/appointments/team-week'));
  assert.equal(weeks().length, 1);
  mount.findAll('button').find((node) => node.textContent === '›').dispatch('click');
  await flush();
  // The pager moves the window AND reloads it for the still-named members:
  // the operator never falls back to the "name someone" prompt mid-browse.
  assert.equal(weeks().length, 2);
  assert.ok(weeks()[1].path.includes('teamMemberIds=marco'));
  assert.ok(weeks()[1].path.includes('from=2026-10-25T00'), `second window starts after the first week: ${weeks()[1].path}`);
  // The stub week holds no events in the new window, so the reloaded panel
  // honestly shows five empty work days — never the "name someone" prompt.
  const days = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'));
  assert.equal(days.length, 5);
  assert.ok(texts(mount, 'p').some((text) => text.includes('26 ott')), 'the nav labels the moved week');
  assert.ok(!texts(mount, 'p').some((text) => text.includes('Scegli le persone')));
});

test('hostile notes and subjects are inert text, never markup', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  // The notes moved from the block title to the detail card (backlog:5fbebe8559e9).
  mount.findAll('button').find((node) => /barba/i.test(node.textContent)).dispatch('click');
  assert.ok(texts(mount, 'p').some((text) => text.includes('<img src=x')));
  assert.equal(mount.findAll('img').length, 0);
});

test('uncomposed package renders an honest placeholder, never a blank screen', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const failure = Object.assign(new Error('Not found'), { code: 'NOT_FOUND', status: 404 });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ failWith: failure }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(texts(mount, 'p').some((text) => text.includes('non è composto')));
});

// BO-F6-11 fetta 3 (specs/calendario.md C4): the AI card carries a
// textarea and «Trova slot liberi».
test('the AI card shows a textarea and Trova slot liberi', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const field = mount.querySelector('textarea[name="phrase"]');
  assert.ok(field, 'C4: the phrase is a textarea');
  assert.equal(field.getAttribute('rows'), '3', 'C4: three rows');
  const find = mount.findAll('button').find((node) => node.textContent === 'Trova slot liberi');
  assert.ok(find, 'C4: the search button');
});

test('Trova slot liberi interprets the phrase, then lists proposals with Conferma and ghosts', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    serviceKey: 'taglio',
    startsAt: '2026-10-22T14:00:00.000Z',
    endsAt: '2026-10-22T14:30:00.000Z',
    notes: 'taglio per Ada',
  };
  const slots = [{ startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' }];
  const client = stubClient({ phrase: draft, slots });
  // Pinned before the stub slots: proposals cut begun steps (backlog:d1e4d90e),
  // so the view clock must still see them as future — same Oct 19–25 week.
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  // The ghosts need the loaded week: name the member first.
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  byName().members.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  const flush = async (n = 7) => {
    for (let round = 0; round < n; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await flush();
  const field = mount.querySelector('textarea[name="phrase"]');
  field.value = 'trova 45 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flush();
  const interpreted = client.calls.find((call) => call.path === '/api/appointments/phrase');
  assert.equal(payload(interpreted).phrase, 'trova 45 minuti con marco');
  const suggest = client.calls.find((call) => call.path.startsWith('/api/appointments/suggest-slots'));
  assert.ok(suggest, 'the phrase feeds a slot search');
  assert.ok(suggest.path.includes('teamMemberIds=marco'), 'the drafted person is searched');
  assert.ok(suggest.path.includes('slotMinutes=30'), 'the drafted duration is searched');
  // Production 07/11: the drafted day bounds the search (Rome Thu 22 Oct).
  // backlog:913c61ec: a drafted time narrows it further — from 16:00 Rome to
  // the end of the painted hours (18:00 Rome), never the whole day.
  assert.ok(suggest.path.includes('from=2026-10-22T14%3A00'), 'the search starts at the drafted time');
  assert.ok(suggest.path.includes('to=2026-10-22T16%3A00'), 'and ends with the painted hours of that day');
  // C5: one row per slot, `<ddd> <n> · <hh:mm>–<hh:mm>` with Conferma.
  const list = mount.querySelector('.cal-slots');
  assert.ok(list, 'the proposal rows render');
  assert.ok(list.textContent.includes('gio 22 ott · 16:00–16:30'), 'C5: the row names the Rome slot');
  const confirms = list.findAll('button').filter((node) => node.textContent === 'Conferma');
  assert.equal(confirms.length, 1, 'C5: one Conferma per row');
  // C5: one dashed ghost per slot on its Rome day, clickable to confirm.
  const grid = mount.querySelector('.cal-grid');
  assert.ok(grid && grid.textContent.includes('✦ Proposta 16:00'), 'C5: the ghost names the Rome time');
  const ghost = mount.findAll('button').find((node) => node.textContent === '✦ Proposta 16:00');
  assert.ok((ghost.getAttribute('class') ?? '').split(/\s+/).includes('bo-add-button'), 'the ghost reuses the shared dashed control');
  // The draft still prefills the manual form (Rome wall time back into the inputs).
  // The filter names marco, so the person is the team choice, not a typed id.
  const form = byName();
  const person = mount.querySelector('select[name="teamMemberId"]');
  assert.ok(person, 'the known person is a choice, never a typed id');
  assert.equal(person.value, 'marco', 'the draft person is the chosen one');
  assert.equal(form.serviceKey.value, 'taglio');
  assert.equal(form.date.value, '2026-10-22');
  assert.equal(form.start.value, '16:00');
  assert.equal(form.end.value, '16:30');
});

test('a day-only phrase clears a stale hour and names the day on the card (backlog:65ed7430)', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const timed = {
    teamMemberId: 'marco',
    serviceKey: 'taglio',
    startsAt: '2026-10-22T16:00:00.000Z',
    endsAt: '2026-10-22T16:30:00.000Z',
  };
  const dayOnly = { teamMemberId: 'marco', day: '2026-10-22' };
  const client = stubClient({ phrase: [timed, dayOnly], slots: [] });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  byName().members.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  const flush = async (n = 7) => {
    for (let round = 0; round < n; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await flush();
  mount.querySelector('textarea[name="phrase"]').value = 'giovedì alle 18 con marco';
  clickButton(mount, 'Trova slot liberi');
  await flush();
  assert.equal(byName().start.value, '18:00', 'the timed phrase fills the hour');
  mount.querySelector('textarea[name="phrase"]').value = 'giovedì con marco';
  clickButton(mount, 'Trova slot liberi');
  await flush();
  const form = byName();
  assert.equal(form.date.value, '2026-10-22', 'the day-only draft keeps the day');
  assert.equal(form.start.value, '', 'a day-only draft never keeps a stale hour');
  assert.equal(form.end.value, '', 'a day-only draft never keeps a stale end');
  const card = mount.querySelector('.cal-draft');
  assert.ok(card, 'the draft card renders for a day-only draft');
  assert.ok(card.textContent.includes('gio 22 ott · orario da scegliere'), `the card names the day, never "?": ${card.textContent}`);
  assert.ok(!card.textContent.includes('?'), 'no unknown-date mark on a day-only card');
});

test('a proposal Conferma books through confirm with the manual claim', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    serviceKey: 'taglio',
    startsAt: '2026-10-22T14:00:00.000Z',
    endsAt: '2026-10-22T14:30:00.000Z',
  };
  // A free step beside the held taglio (16:00Z): review #646 P2 reads the
  // searched person's week even before one is painted.
  const slots = [{ startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' }];
  const client = stubClient({
    phrase: draft,
    slots,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  // Pinned before the stub slots: proposals cut begun steps (backlog:d1e4d90e).
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  const flush = async (n = 7) => {
    for (let round = 0; round < n; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await flush();
  // The operator picks the customer by name; the slot brings person and time.
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.serviceKey.value = 'taglio';
  form.price.value = '45.00';
  const confirm = mount.querySelector('.cal-slots').findAll('button')
    .find((node) => node.textContent === 'Conferma');
  confirm.dispatch('click');
  await flush();
  const confirms = client.calls.filter((call) => call.path === '/api/appointments/confirm');
  assert.equal(confirms.length, 1, 'Conferma calls confirmBooking');
  const body = payload(confirms[0]);
  assert.equal(body.confirmed, true);
  assert.equal(body.teamMemberId, 'marco');
  assert.equal(body.startsAt, '2026-10-22T14:00:00.000Z');
  assert.equal(body.endsAt, '2026-10-22T14:30:00.000Z');
  assert.equal(body.priceCents, 4500);
  assert.deepEqual(body.subject, { resource: 'contact', id: 'c1', owner: 'host' });
  assert.equal(body.sourceKey, 'calendario:marco:2026-10-22T14:00:00.000Z:c1');
  // backlog:134f3ed7 — the booked panel closes instead of reading «Prenotato».
  assert.ok(!mount.textContent.includes('Prenotato:'), 'no done line covers the day');
  assert.equal(mount.findAll('div').filter((node) => node.getAttribute('data-role') === 'manual-pop' && node.getAttribute('hidden') === null).length, 0, 'the form closes');
  assert.ok(!texts(mount, 'button').some((text) => text.includes('✦ Proposta')), 'booking clears the proposals');
});

test('zero slots say so in plain words', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    startsAt: '2026-10-22T16:00:00.000Z',
    endsAt: '2026-10-22T16:30:00.000Z',
  };
  const client = stubClient({ phrase: draft, slots: [] });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(
    texts(mount, 'p').includes('Nessuno slot libero quel giorno, prova con un altro giorno.'),
    'the spec sentence for the drafted day, no code',
  );
  assert.equal(mount.querySelector('.cal-slots'), null, 'no proposal rows, only the manual Conferma');
});

test('a failed search says so in plain words, never a code', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ failWith: new Error('backend down') }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const notes = texts(mount, 'p');
  assert.ok(notes.includes('Ricerca non riuscita. Riprova più tardi.'));
  assert.ok(!notes.some((text) => text.includes('backend down')), 'no raw error leaks to the operator');
});

// backlog:0ffb1dd0 — the same booking reads «Servizio · Cliente» in the
// week block and in the detail card: one titleOf behind both paints.
test('the same booking reads «Servizio · Cliente» in the block and in the detail card', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [
        {
          id: 'short-1', status: 'booked',
          startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z',
          serviceKey: 'taglio', teamMemberId: 'marco', priceCents: 4500, currency: 'EUR', notes: null,
          sourceKey: 'calendario:marco:short:c1',
          subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
        },
        {
          id: 'long-1', status: 'booked',
          startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T15:00:00.000Z',
          serviceKey: 'colore', teamMemberId: 'marco', priceCents: 6000, currency: 'EUR', notes: null,
          sourceKey: 'calendario:marco:long:c9',
          subject: { resource: 'contact', id: 'c9', owner: 'host', ownerPackage: null, label: 'Bea' },
        },
      ],
    }],
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ week }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const detailTitle = () => mount.findAll('div')
    .find((node) => node.getAttribute('data-role') === 'event-detail')
    ?.findAll('h2')
    .find((node) => (node.getAttribute('class') ?? '').includes('cal-detail-title'))
    ?.textContent;
  // The 30-min block reads one compact line «Titolo, ora»; the 60-min
  // block reads the title in its strong: same «Servizio · Cliente» both.
  assert.ok(texts(mount, 'span').includes('Taglio · Ada, 18:00'), 'the short block keeps the title before the time');
  assert.ok(texts(mount, 'strong').includes('Colore · Bea'), 'the long block titles «Servizio · Cliente»');
  mount.findAll('button').find((node) => /Taglio · Ada/.test(node.textContent)).dispatch('click');
  assert.ok(detailTitle()?.includes('Taglio · Ada'), 'the card titles the same booking the same way');
  mount.findAll('button').find((node) => node.getAttribute('aria-label') === 'Chiudi').dispatch('click');
  mount.findAll('button').find((node) => /Colore · Bea/.test(node.textContent)).dispatch('click');
  assert.ok(detailTitle()?.includes('Colore · Bea'), 'the card titles the long booking the same way too');
});

// backlog:0ffb1dd0 — only failures the shell retries as a POST name the
// wait (review khaoss85/agent-crm#956: the phrase answer is a POST, so a
// bare 503, a gateway 502/504 UNKNOWN or a network fault keeps the generic
// sentence, like the shell that neither retries nor toasts them).
test('wakeSearchText names the wait only for waking failures', () => {
  assert.equal(wakeSearchText(Object.assign(new Error('avvio'), { status: 503, code: 'WORKSPACE_STARTING' })), WAKE_WAIT_TEXT);
  assert.equal(wakeSearchText(Object.assign(new Error('down'), { status: 503, code: 'UNKNOWN' })), null, 'a bare 503 POST earns no retry');
  assert.equal(wakeSearchText(new TypeError('Failed to fetch')), null, 'a network fault on a POST earns no retry');
  assert.equal(wakeSearchText(Object.assign(new Error('gw'), { status: 502, code: 'UNKNOWN' })), null, 'a gateway 502 on a POST earns no retry');
  assert.equal(wakeSearchText(Object.assign(new Error('gw'), { status: 504, code: 'UNKNOWN' })), null, 'a gateway 504 on a POST earns no retry');
  assert.equal(wakeSearchText(Object.assign(new Error('app'), { status: 503, code: 'OPERATION_APP_UNAVAILABLE' })), null, 'a named 503 keeps its own sentence');
  assert.equal(wakeSearchText(Object.assign(new Error('bridge'), { status: 503, code: 'BO_BRIDGE_NOT_CONFIGURED' })), null, 'an unconfigured bridge is a state, not a wake');
  assert.equal(wakeSearchText(new Error('backend down')), null, 'a named failure keeps the generic sentence');
  assert.equal(wakeSearchText(Object.assign(new Error('bad'), { status: 400 })), null);
});

// backlog:0ffb1dd0 — during the server wake-up the search says the true
// reason (the service is starting, retry soon), never «Ricerca non riuscita».
test('a search during the server wake-up names the wait, never «Ricerca non riuscita»', async () => {
  for (const fail of [
    Object.assign(new Error('Service Unavailable'), { status: 503, code: 'WORKSPACE_STARTING' }),
    Object.assign(new Error('bridge down'), { status: 503, code: 'BRIDGE_UNREACHABLE' }),
  ]) {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ failPhraseWith: fail }), now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
    clickButton(mount, 'Trova slot liberi');
    for (let round = 0; round < 7; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const notes = texts(mount, 'p');
    assert.ok(notes.includes(WAKE_WAIT_TEXT), `the waking search names the wait (${fail?.code ?? fail?.name})`);
    assert.ok(!notes.some((text) => text.includes('Ricerca non riuscita')), 'never the generic failure while waking');
  }
});

// backlog:0ffb1dd0 — a bare 503 on the phrase POST is not a waking host
// (review khaoss85/agent-crm#956): the card keeps the honest generic
// failure, it never names the wait the shell did not announce.
test('a bare 503 search keeps the generic failure, never the wait', async () => {
  for (const fail of [
    Object.assign(new Error('Service Unavailable'), { status: 503, code: 'UNKNOWN' }),
    new TypeError('Failed to fetch'),
    Object.assign(new Error('app down'), { status: 503, code: 'OPERATION_APP_UNAVAILABLE' }),
  ]) {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ failPhraseWith: fail }), now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
    clickButton(mount, 'Trova slot liberi');
    for (let round = 0; round < 7; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const notes = texts(mount, 'p');
    assert.ok(notes.includes('Ricerca non riuscita. Riprova più tardi.'), `the non-waking search fails honestly (${fail?.code ?? fail?.name})`);
    assert.ok(!notes.some((text) => text.includes('sta avviando')), 'never the wait without a starting signal');
  }
});

// backlog:0ffb1dd0 (verifier 17/11: the phone week list is not provable at
// desktop width). The ≤700px stack shows these same .cal-event nodes — CSS
// only restacks them, no separate agenda list exists — so every painted
// block must carry the same «Servizio · Cliente» title the detail card
// shows, at every block height. Red when any block titles differently.
test('the phone stack shows every week booking with the card title', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [
        {
          id: 'phone-short', status: 'booked',
          startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:15:00.000Z',
          serviceKey: 'taglio', teamMemberId: 'marco', priceCents: 4500, currency: 'EUR', notes: null,
          sourceKey: 'calendario:marco:phone:short',
          subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
        },
        {
          id: 'phone-mid', status: 'booked',
          startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z',
          serviceKey: 'colore', teamMemberId: 'marco', priceCents: 6000, currency: 'EUR', notes: null,
          sourceKey: 'calendario:marco:phone:mid',
          subject: { resource: 'contact', id: 'c9', owner: 'host', ownerPackage: null, label: 'Bea' },
        },
        {
          id: 'phone-long', status: 'booked',
          startsAt: '2026-10-22T10:00:00.000Z', endsAt: '2026-10-22T11:00:00.000Z',
          serviceKey: 'piega', teamMemberId: 'marco', priceCents: 3000, currency: 'EUR', notes: null,
          sourceKey: 'calendario:marco:phone:long',
          subject: { resource: 'contact', id: 'c7', owner: 'host', ownerPackage: null, label: 'Cleo' },
        },
      ],
    }],
  };
  const expected = {
    'phone-short': 'Taglio · Ada',
    'phone-mid': 'Colore · Bea',
    'phone-long': 'Piega · Cleo',
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ week }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const blockTitleOf = (event) => {
    const compact = (event.findAll?.('span') ?? [])
      .find((node) => (node.getAttribute?.('class') ?? '').split(/\s+/).includes('cal-compact'));
    if (compact) return String(compact.textContent ?? '').replace(/, \d{1,2}:\d{2}$/, '');
    const strong = (event.findAll?.('strong') ?? [])[0];
    return String(strong?.textContent ?? '');
  };
  const detailTitle = () => mount.findAll('div')
    .find((node) => node.getAttribute('data-role') === 'event-detail')
    ?.findAll('h2')
    .find((node) => (node.getAttribute('class') ?? '').includes('cal-detail-title'))
    ?.textContent;
  // The whole week on the phone is these same buttons: one painted node per
  // booking, each carrying its card title — the stack restyles, never rewords.
  const events = mount.findAll('button')
    .filter((node) => (node.getAttribute?.('class') ?? '').split(/\s+/).includes('cal-event'));
  assert.deepEqual(
    events.map((node) => node.getAttribute('data-event-id')).sort(),
    ['phone-long', 'phone-mid', 'phone-short'],
    'every booking paints exactly one block, the node the phone stack shows',
  );
  for (const event of events) {
    const id = event.getAttribute('data-event-id');
    const title = expected[id];
    assert.ok(title, `the painted block ${id} is an expected booking`);
    assert.equal(blockTitleOf(event), title, `the block titles ${id} «Servizio · Cliente»`);
    event.dispatch('click');
    assert.ok(detailTitle()?.includes(title), `the card titles ${id} the same way as the block`);
    mount.findAll('button').find((node) => node.getAttribute('aria-label') === 'Chiudi').dispatch('click');
  }
});

test('a failed Conferma names the manual form, never a code', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    startsAt: '2026-10-22T14:00:00.000Z',
    endsAt: '2026-10-22T14:30:00.000Z',
  };
  // A free step beside the held taglio (16:00Z): review #646 P2 reads the
  // searched person's week even before one is painted.
  const slots = [{ startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' }];
  const client = stubClient({ phrase: draft, slots, failConfirmWith: new Error('serviceKey must be the listino product key') });
  // Pinned before the stub slots: proposals cut begun steps (backlog:d1e4d90e).
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  // No customer, service or price: the confirm fails closed on the server.
  const confirm = mount.querySelector('.cal-slots').findAll('button')
    .find((node) => node.textContent === 'Conferma');
  confirm.dispatch('click');
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const notes = texts(mount, 'p');
  assert.ok(notes.includes('Conferma non riuscita: controlla cliente, servizio e prezzo nel modulo «Nuovo appuntamento».'));
  assert.ok(!notes.some((text) => text.includes('serviceKey')), 'no validation jargon leaks to the operator');
});

// backlog:3771ac637027: a refused slot Conferma pointed at «il modulo qui
// sotto». A slot Conferma only follows a phrase draft, which opens and
// fills the manual form: the sentence names that form by its title and the
// card offers no «Compila a mano», the form being already open.
for (const { label, failure, sentence } of [
  {
    label: 'a generic refusal',
    failure: () => new Error('serviceKey must be the listino product key'),
    sentence: 'Conferma non riuscita: controlla cliente, servizio e prezzo nel modulo «Nuovo appuntamento».',
  },
  {
    label: 'a service refusal',
    failure: () => Object.assign(new Error('Calendar change refused'), { status: 422, code: 'BO_APPOINTMENT_SERVICE_REFUSED' }),
    sentence: 'Conferma non riuscita: scegli un servizio dal listino nel modulo «Nuovo appuntamento».',
  },
]) {
  test(`3771ac637027: ${label} on a slot Conferma names the open form, never «qui sotto»`, async () => {
    const doc = createFakeDocument();
    const mount = createMount();
    const draft = { teamMemberId: 'marco', startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' };
    const slots = [{ startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' }];
    const client = stubClient({ phrase: draft, slots, failConfirmWith: failure() });
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
    await view.render();
    mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
    clickButton(mount, 'Trova slot liberi');
    for (let round = 0; round < 7; round += 1) await new Promise((resolve) => setImmediate(resolve));
    const panel = mount.findAll('div').find((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-manual'));
    assert.ok((panel.getAttribute('class') ?? '').split(' ').includes('open'), 'the phrase draft opened the form');
    mount.querySelector('.cal-slots').findAll('button').find((node) => node.textContent === 'Conferma').dispatch('click');
    for (let round = 0; round < 4; round += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(texts(mount, 'p').includes(sentence), texts(mount, 'p').join(' | '));
    assert.ok(!mount.textContent.includes('qui sotto'), 'never a form «qui sotto»');
    assert.equal(mount.querySelector('.cal-ai').findAll('button').filter((node) => node.textContent === 'Compila a mano').length, 0,
      'no «Compila a mano» for a form already open');
    const form = mount.findAll('div').find((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-manual'));
    assert.equal(form.querySelector('h2').textContent, 'Nuovo appuntamento', 'the named form is the one on screen');
  });
}

test('the search button stays disabled while searching', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    startsAt: '2026-10-22T16:00:00.000Z',
    endsAt: '2026-10-22T16:30:00.000Z',
  };
  const client = stubClient({ phrase: draft, slots: [] });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  // backlog:07895caaa4be: the button itself says it is searching.
  const searching = mount.findAll('button').find((node) => node.textContent === 'Cerco…');
  assert.ok(searching, 'the button reads «Cerco…» in flight');
  assert.notEqual(searching.getAttribute('disabled'), null, 'the button is disabled in flight');
  assert.equal(searching.getAttribute('aria-busy'), 'true');
  assert.ok(texts(mount, 'p').some((text) => text.includes('Cerco gli slot liberi')), 'a short wait, no jargon');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const done = mount.findAll('button').find((node) => node.textContent === 'Trova slot liberi');
  assert.notEqual(done.getAttribute('disabled'), 'true', 'the button is usable again');
});

test('a phrase without a person says who is missing', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ phrase: { serviceKey: 'taglio' } });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(client.calls.every((call) => !call.path.startsWith('/api/appointments/suggest-slots')), 'no search for nobody');
  assert.ok(texts(mount, 'p').some((text) => text.includes('Dalla frase non capisco la persona')));
});

test('propose plans, confirm books: nothing is written before Conferma', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'taglio';
  form.price.value = '45.00';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'marco');
  assert.equal(payload(proposes[0]).priceCents, 4500);
  assert.equal(payload(proposes[0]).startsAt, '2026-10-22T16:00:00.000Z');
  assert.equal(client.calls.filter((call) => call.path === '/api/appointments/confirm').length, 0);
  assert.deepEqual(payload(proposes[0]).subject, { resource: 'contact', id: 'c1', owner: 'host' });
  assert.ok(texts(mount, 'p').some((text) => text.includes('Conferma')));
  clickButton(mount, 'Conferma');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const confirms = client.calls.filter((call) => call.path === '/api/appointments/confirm');
  assert.equal(confirms.length, 1);
  assert.equal(payload(confirms[0]).confirmed, true);
  // backlog:134f3ed7 — like Google Calendar the booked panel closes instead
  // of reading «Prenotato», and the proposals go with it.
  assert.ok(!texts(mount, 'p').some((text) => text.includes('Prenotato:')), 'no done line covers the day');
  assert.equal(mount.findAll('div').filter((node) => node.getAttribute('data-role') === 'manual-pop' && node.getAttribute('hidden') === null).length, 0, 'the panel closes');
  assert.ok(!texts(mount, 'button').some((text) => text.includes('✦ Proposta')), 'booking clears the proposals');
});

test('late-evening wall times book the same Rome day, never tomorrow', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'taglio';
  form.date.value = '2026-10-22';
  form.start.value = '23:00';
  form.end.value = '23:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  // 23:00 Rome on Oct 22 (summer, +2) is 21:00Z the same day — not Oct 23.
  assert.equal(payload(proposes[0]).startsAt, '2026-10-22T21:00:00.000Z');
  assert.equal(payload(proposes[0]).endsAt, '2026-10-22T21:30:00.000Z');
});

test('unsubmitted manual edits survive a week reload', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    customers: customersOf([
      { resource: 'contact', id: 'c1', name: 'Ada' },
      { resource: 'contact', id: 'c2', name: 'Bo' },
    ]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  byName().members.value = 'marco';
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'taglio';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).subject.id, 'c1');
  // The operator changes their mind about the customer before reloading.
  clickButton(mount, 'Cambia cliente');
  await pickCustomerByName(mount, 'Bo');
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(texts(mount, 'p').some((text) => text === 'Bo'), 'the pick survives the reload');
  assert.equal(client.calls.filter((call) => call.path === '/api/appointments/propose').length, 1);
});

test('conferma books directly: no propose call on the confirm path', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'taglio';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Conferma');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  // An explicit confirmation reaches the idempotent confirm operation
  // directly, so a retry after a committed-but-lost confirm replays instead
  // of dying on propose against the confirmed row.
  assert.equal(client.calls.filter((call) => call.path === '/api/appointments/propose').length, 0);
  const confirms = client.calls.filter((call) => call.path === '/api/appointments/confirm');
  assert.equal(confirms.length, 1);
  assert.equal(payload(confirms[0]).startsAt, '2026-10-22T16:00:00.000Z');
  // backlog:134f3ed7 — like Google Calendar the booked panel closes instead
  // of reading «Prenotato», and the proposals go with it.
  assert.ok(!texts(mount, 'p').some((text) => text.includes('Prenotato:')), 'no done line covers the day');
  assert.equal(mount.findAll('div').filter((node) => node.getAttribute('data-role') === 'manual-pop' && node.getAttribute('hidden') === null).length, 0, 'the panel closes');
  assert.ok(!texts(mount, 'button').some((text) => text.includes('✦ Proposta')), 'booking clears the proposals');
});

// BO-F6-11 fetta 8 (owner 29/10: the grid covers the proposal hours or says
// so): a slot starting outside 09:00–18:00 never lands on another hour's row.
test('slotInGrid keeps the painted 09:00–18:00 hours, nothing else', () => {
  assert.equal(slotInGrid('2026-10-22T07:00:00.000Z', '2026-10-22T07:30:00.000Z'), true, '09:00 Rome starts inside');
  assert.equal(slotInGrid('2026-10-22T15:30:00.000Z', '2026-10-22T16:00:00.000Z'), true, '17:30 Rome is the last row');
  // backlog:5fbebe8559e9: 18:00 is the bottom edge, not a row — painting it
  // clamped the «✦ Proposta 18:00» ghost onto the 17:30 row.
  assert.equal(slotInGrid('2026-10-22T16:00:00.000Z', '2026-10-22T16:30:00.000Z'), false, '18:00 Rome is the bottom edge');
  assert.equal(slotInGrid('2026-10-22T17:00:00.000Z', '2026-10-22T17:30:00.000Z'), false, '19:00 Rome stays outside');
  assert.equal(slotInGrid('2026-10-22T06:59:00.000Z', '2026-10-22T07:30:00.000Z'), false, '08:59 Rome stays outside');
  assert.equal(slotInGrid('2026-10-22T16:00:00.000Z', '2026-10-22T16:00:00.000Z'), false, 'an empty slot never paints');
  assert.equal(slotInGrid(null, '2026-10-22T16:30:00.000Z'), false, 'an unreadable start never paints');
  assert.equal(slotInGrid('not-a-time', '2026-10-22T16:30:00.000Z'), false, 'a corrupt start fails closed');
});

// backlog:0a57d7b520ef — a 19:00 step is never proposed: no ghost lands
// on a grid row for it, and no out-of-hours line names it below the grid.
test('a 19:00 step is never proposed, never ghosted, never named below the grid', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    serviceKey: 'taglio',
    startsAt: '2026-10-22T17:00:00.000Z',
    endsAt: '2026-10-22T17:30:00.000Z',
    notes: 'taglio serale per Ada',
  };
  const slots = [{ startsAt: '2026-10-22T17:00:00.000Z', endsAt: '2026-10-22T17:30:00.000Z' }];
  const client = stubClient({ phrase: draft, slots });
  // Pinned before the stub slots: proposals cut begun steps (backlog:d1e4d90e);
  // the 19:00 Rome step stays future, so the honest out-of-hours line proves.
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  byName().members.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  const flush = async (n = 7) => {
    for (let round = 0; round < n; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await flush();
  const field = mount.querySelector('textarea[name="phrase"]');
  field.value = 'trova un posto serale con marco';
  clickButton(mount, 'Trova slot liberi');
  await flush();
  const ghosts = mount.findAll('button').filter((node) => (node.textContent ?? '').startsWith('✦ Proposta'));
  assert.equal(ghosts.length, 0, 'no ghost lands on a grid row for the out-of-hours slot');
  assert.ok(
    !texts(mount, 'p').some((text) => text.includes('✦ Proposta') && text.includes("fuori dall'orario mostrato")),
    'no out-of-hours line below the grid',
  );
  assert.ok(
    !texts(mount, 'span').some((text) => text.includes('19:00')),
    'no 19:00 proposal row in the phrase card',
  );
});

// BO-F6-11 fetta 8 (owner 29/10: the manual customer rides a name search,
// never a typed id): the search paints name buttons only, a pick names the
// customer, and «Cambia cliente» searches again.
test('the manual customer search lists names, never ids or resources', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    customers: customersOf([
      { resource: 'contact', id: 'c1', name: 'Ada' },
      { resource: 'company', id: 'c2', name: 'Ada Ditta' },
    ]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const search = mount.querySelector('input[name="customerSearch"]');
  assert.ok(search, 'the manual form searches by name');
  // backlog:6e6750ff8163: the «Cliente» label names the field, so the hint
  // stays short enough for the popover.
  assert.equal(search.getAttribute('placeholder'), 'Cerca per nome…');
  search.value = 'Ad';
  search.dispatch('input');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const names = mount.querySelector('[data-role="customer-results"]').findAll('button').map((node) => node.textContent);
  assert.deepEqual(names, ['Ada', 'Ada Ditta']);
  assert.ok(!mount.querySelector('[data-role="customer-results"]').textContent.includes('c1'), 'no id reaches the screen');
  const fieldNames = mount.findAll('input').map((node) => node.getAttribute('name'));
  assert.ok(!fieldNames.includes('customerResource') && !fieldNames.includes('customerId'), 'no technical customer field');
});

test('a short customer query searches nothing', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const search = mount.querySelector('input[name="customerSearch"]');
  search.value = 'A';
  search.dispatch('input');
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(client.calls.filter((call) => call.path.startsWith('/api/customer-data/customers')).length, 0);
});

test('a customer search without a match says so in plain words', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const search = mount.querySelector('input[name="customerSearch"]');
  search.value = 'Zzz';
  search.dispatch('input');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(texts(mount, 'p').some((text) => text.includes('Nessun cliente corrisponde')), 'the empty match is honest');
});

test('a failed customer search says so in plain words, never a code', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    customers: () => {
      throw new Error('customer-data is not composed');
    },
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const search = mount.querySelector('input[name="customerSearch"]');
  search.value = 'Ada';
  search.dispatch('input');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(texts(mount, 'p').some((text) => text.includes('non si è potuto leggere')), 'the failure is honest');
});

// BO-F6-11 fetta 8 review (P1: pageSize=5 is refused by
// parseCustomerListQuery): the search asks for a supported server page and
// shows five rows at most.
test('the customer search asks for a supported page and shows five rows at most', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const rows = Array.from(
    { length: 8 },
    (_, index) => ({ resource: 'contact', id: `c${index}`, name: `Adalberto ${index}` }),
  );
  const client = stubClient({
    customers: (path) => {
      const params = new URL(path, 'http://stub.test').searchParams;
      // The real server parses every list query strictly: an unsupported
      // pageSize is a 400, never silent results.
      parseCustomerListQuery(Object.fromEntries(params));
      return customersOf(rows)(path);
    },
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const search = mount.querySelector('input[name="customerSearch"]');
  search.value = 'Adalberto';
  search.dispatch('input');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const asked = client.calls.find((call) => call.path.startsWith('/api/customer-data/customers'));
  assert.ok(asked, 'the search reads the customer list');
  const pageSize = new URL(asked.path, 'http://stub.test').searchParams.get('pageSize');
  assert.ok(['10', '25', '50'].includes(pageSize ?? ''), `pageSize ${pageSize} is a page the server accepts`);
  const names = mount.querySelector('[data-role="customer-results"]').findAll('button').map((node) => node.textContent);
  assert.equal(names.length, 5, 'the search shows five rows at most');
});

// BO-F6-11 fetta 8 review (P2 detached box): a search resolving after a
// re-render paints the live form, not the detached box it started from.
test('a customer search resolving after a re-render paints the live form', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve({ items: [{ resource: 'contact', id: 'c1', name: 'Ada' }] });
  });
  const client = stubClient({ customers: () => gate });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const search = mount.querySelector('input[name="customerSearch"]');
  search.value = 'Ad';
  search.dispatch('input');
  for (let round = 0; round < 3; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  // The week moves while the search is in flight: the captured results box
  // is detached by the re-render.
  await view.render();
  release();
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const live = mount.querySelector('[data-role="customer-results"]');
  assert.ok(live, 'the live form has a results box');
  assert.deepEqual(live.findAll('button').map((node) => node.textContent), ['Ada']);
});

test('picking a customer names them and «Cambia cliente» searches again', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    customers: customersOf([
      { resource: 'contact', id: 'c1', name: 'Ada' },
      { resource: 'contact', id: 'c2', name: 'Bo' },
    ]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await pickCustomerByName(mount, 'Ada');
  assert.ok(texts(mount, 'p').some((text) => text === 'Ada'), 'the pick names the customer');
  assert.equal(mount.querySelector('input[name="customerSearch"]'), null, 'no search field over a pick');
  clickButton(mount, 'Cambia cliente');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(mount.querySelector('input[name="customerSearch"]'), 'the search returns after «Cambia cliente»');
  await pickCustomerByName(mount, 'Bo');
  assert.ok(texts(mount, 'p').some((text) => text === 'Bo'), 'the second pick wins');
});

// BO-F6-11 fetta 2 (specs/calendario.md C1): fixed page chrome.
test('the header carries the prototype eyebrow and title', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const eyebrow = mount.findAll('p').find((node) => node.getAttribute('class') === 'eyebrow');
  assert.equal(eyebrow?.textContent, 'Calendario condiviso', 'C1: eyebrow');
  assert.equal(mount.findAll('h2')[0]?.textContent, 'Agenda del team', 'C1: title');
});

// BO-F6-11 fetta 2 (C2): ‹, interval, ›, Oggi, Nuovo appuntamento — in order.
test('the week bar shows pager, interval, today and booking menu in order', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const nav = mount.querySelector('.actions');
  assert.ok(nav, 'the header has an actions bar');
  const text = nav.textContent;
  const order = ['‹', '19 ott – 23 ott 2026', '›', 'Oggi', 'Nuovo appuntamento'];
  let from = -1;
  for (const part of order) {
    const at = text.indexOf(part, from + 1);
    assert.ok(at > from, `C2: "${part}" comes after the previous control`);
    from = at;
  }
  // The interval is its own element with the spec pattern, not a button label.
  const interval = nav.querySelector('span[data-role="week-interval"]');
  assert.equal(interval?.textContent, '19 ott – 23 ott 2026', 'C2: interval pattern');
});

// BO-F6-11 fetta 2 (C3): the booking menu opens with both voices.
test('Nuovo appuntamento opens the two voices with their subtitles', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const toggle = mount.findAll('button').find((node) => node.textContent.includes('Nuovo appuntamento'));
  assert.ok(toggle, 'the booking menu toggle exists');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'the menu starts closed');
  toggle.dispatch('click');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'the toggle opens the menu');
  const menu = mount.querySelector('.bo-clienti-menu');
  assert.ok(menu && !menu.classList.contains('hidden'), 'the menu is visible');
  assert.ok(menu.textContent.includes("Crea con l'AI"), 'voice 1 title');
  assert.ok(menu.textContent.includes("Trovo gli slot liberi e invio l'invito"), 'voice 1 subtitle');
  assert.ok(menu.textContent.includes('Compila manualmente'), 'voice 2 title');
  assert.ok(menu.textContent.includes('Giorno, ora, cliente e partecipanti'), 'voice 2 subtitle');
  toggle.dispatch('click');
  assert.ok(menu.classList.contains('hidden'), 'the toggle closes the menu');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
});

// BO-F6-11 fetta 2 (C3): Escape closes the menu and returns focus.
test('Escape closes the booking menu and returns focus to the toggle', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const toggle = mount.findAll('button').find((node) => node.textContent.includes('Nuovo appuntamento'));
  toggle.dispatch('click');
  const wrap = mount.querySelector('.bo-clienti-menuwrap');
  const menu = mount.querySelector('.bo-clienti-menu');
  assert.ok(!menu.classList.contains('hidden'), 'the menu is open');
  let focused = null;
  toggle.focus = () => { focused = 'toggle'; };
  wrap.dispatch('keydown', { key: 'Escape' });
  assert.ok(menu.classList.contains('hidden'), 'Escape closes the menu');
  assert.equal(focused, 'toggle', 'focus returns to the toggle');
});

// BO-F6-11 fetta 2 (C3): each voice closes the menu and focuses its target.
test('the voices focus the phrase field and the manual form', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const toggle = mount.findAll('button').find((node) => node.textContent.includes('Nuovo appuntamento'));
  toggle.dispatch('click');
  const menu = mount.querySelector('.bo-clienti-menu');
  const items = menu.findAll('button');
  const ai = items.find((node) => node.textContent.includes("Crea con l'AI"));
  const phrase = mount.querySelector('textarea[name="phrase"]');
  let focused = null;
  phrase.focus = () => { focused = 'phrase'; };
  ai.dispatch('click');
  assert.equal(focused, 'phrase', 'the AI voice focuses the phrase field');
  assert.ok(menu.classList.contains('hidden'), 'the menu closes after the choice');
  toggle.dispatch('click');
  const manual = menu.findAll('button').find((node) => node.textContent.includes('Compila manualmente'));
  manual.dispatch('click');
  // backlog:6e6750ff8163: the voice opens the form popover (a repaint) and
  // focuses its first field — the live node, never a scroll to the rail.
  const pop = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'manual-pop');
  assert.ok(pop && pop.getAttribute('hidden') === null, 'the manual voice opens the form');
  assert.equal(mount.querySelector('input[name="customerSearch"]').__focused, true, 'the manual voice focuses the booking form');
  assert.ok(menu.classList.contains('hidden'), 'the menu closes after the choice');
});

// BO-F6-11 fetta 2 (C3): a click outside the open menu closes it.
test('a click outside the booking menu closes it', async () => {
  const base = createFakeDocument();
  const handlers = Object.create(null);
  const doc = {
    createElement: (...args) => base.createElement(...args),
    createElementNS: (...args) => base.createElementNS(...args),
    addEventListener: (type, handler) => { (handlers[type] ??= []).push(handler); },
    fire: (type, event) => { for (const handler of handlers[type] ?? []) handler(event); },
  };
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const toggle = mount.findAll('button').find((node) => node.textContent.includes('Nuovo appuntamento'));
  const wrap = mount.querySelector('.bo-clienti-menuwrap');
  const menu = mount.querySelector('.bo-clienti-menu');
  toggle.dispatch('click');
  assert.ok(!menu.classList.contains('hidden'), 'the menu is open');
  doc.fire('click', { target: toggle });
  assert.ok(!menu.classList.contains('hidden'), 'a click inside the menu keeps it open');
  doc.fire('click', { target: mount });
  assert.ok(menu.classList.contains('hidden'), 'a click outside closes the menu');
  assert.ok(wrap, 'the wrap is the outside-click boundary');
});

test('the calendario view renders no raw control', async () => {
  // BO-F6-11 acceptance: nessun button/select/input senza le classi del
  // sistema visivo nella schermata. Every control reaches the DOM through
  // the shared `el` library (or the uiButton builder), which normalizes
  // legacy classes onto `ui-*`.
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  // Blocks paint too, so the week loads before the walk.
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  const raw = [];
  const walk = (node) => {
    const tag = String(node.tagName ?? '').toLowerCase();
    if (['button', 'select', 'input', 'textarea'].includes(tag)) {
      const classes = String(node.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
      if (!classes.some((cls) => cls === 'ui' || cls.startsWith('ui-'))) {
        raw.push(`${tag}[${classes.join('.')}]`);
      }
    }
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(mount);
  assert.deepEqual(raw, [], 'every calendario control carries a ui-* system class');
});

// BO-F6-11 fetta 4 (specs/calendario.md C13): the painted columns are the
// Mon..Fri work week against an 09:00–18:00 hour axis.
test('the time grid shows five work days against the 09:00–18:00 axis', async () => {
  assert.deepEqual(
    displayKeys(['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'],
      new Date('2026-10-21T10:00:00Z')),
    ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23'],
  );
  assert.equal(dayHead('2026-10-19'), 'lun 19');
  assert.equal(dayHead('2026-10-23'), 'ven 23');
  assert.equal(dayHead('nope'), null);

  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const hours = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-hour'));
  assert.equal(hours.length, 10, 'C13: ten hour labels');
  assert.equal(hours[0].textContent, '09:00');
  assert.equal(hours[9].textContent, '18:00');
  // Blocks sit on their Rome quarter-hour rows (backlog:7587307d5215):
  // taglio Thu 18:00–18:30 Rome clamps to the last row (36); barba Fri
  // 11:00–11:30 Rome covers rows 9 and 10.
  const blocks = mount.findAll('button').filter((node) => (node.getAttribute('class') ?? '').split(/\s+/).includes('cal-event'));
  assert.equal(blocks.length, 2, 'two held events paint two blocks');
  const taglio = blocks.find((node) => /taglio/i.test(node.textContent));
  assert.ok(taglio.getAttribute('style').includes('grid-row: 36 / span 1'), `taglio clamps to the last row: ${taglio.getAttribute('style')}`);
  // The barba row carries hostile notes, which become its title (inert text):
  // find it by its Rome time, Fri 11:00–11:30 (compact line shows the start).
  const barba = blocks.find((node) => node.textContent.includes('11:00'));
  assert.ok(barba, 'the barba block paints with its Rome time');
  assert.ok(barba.getAttribute('style').includes('grid-row: 9 / span 2'), `barba covers exactly its half hour: ${barba.getAttribute('style')}`);
  // Colour comes from the opaque member id, never a name; the initials dot
  // paints only where it fits whole (backlog:667f1f1c: 60+ min).
  assert.match(taglio.getAttribute('class'), /cal-m[0-4]/, 'the block carries its member tint');
  assert.equal(taglio.findAll('span').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-avatar')).length, 0, 'no half-cut initials dot on a 30-min block');
  assert.ok(!taglio.textContent.includes('marco'), 'the member id is not printed in full');
});

// Grid placement clamps out-of-hours bookings at the painted edge.
test('gridRowsFor clamps outside hours and never drops a booking', () => {
  assert.deepEqual(gridRowsFor('2026-10-22T16:00:00.000Z', '2026-10-22T16:30:00.000Z'), { row: 36, span: 1 });
  assert.deepEqual(gridRowsFor('2026-10-23T07:00:00.000Z', '2026-10-23T07:30:00.000Z'), { row: 1, span: 2 });
  // 08:00Z–09:00Z is 10:00–11:00 Rome in October: four quarter rows mid-grid.
  assert.deepEqual(gridRowsFor('2026-10-23T08:00:00.000Z', '2026-10-23T09:00:00.000Z'), { row: 5, span: 4 });
  // backlog:7587307d5215 (pilota 11/11): 11:00–13:00 Rome covers exactly
  // 11:00 to 13:00 — rows 9 to 16 — never drawn between 11:25 and 12:35.
  assert.deepEqual(gridRowsFor('2026-10-23T09:00:00.000Z', '2026-10-23T11:00:00.000Z'), { row: 9, span: 8 });
  // A quarter-hour booking covers its quarter: 10:15–10:45 Rome.
  assert.deepEqual(gridRowsFor('2026-10-23T08:15:00.000Z', '2026-10-23T08:45:00.000Z'), { row: 6, span: 2 });
  // 06:00Z–07:00Z is 08:00–09:00 Rome: clamps to the first row, never dropped.
  assert.deepEqual(gridRowsFor('2026-10-23T06:00:00.000Z', '2026-10-23T07:00:00.000Z'), { row: 1, span: 1 });
  assert.deepEqual(gridRowsFor('2026-10-23T06:00:00.000Z', '2026-10-23T06:30:00.000Z'), { row: 1, span: 1 });
  assert.deepEqual(gridRowsFor('nope', 'nope'), { row: 1, span: 1 });
  assert.equal(romeMinutes('2026-10-22T16:00:00.000Z'), 18 * 60);
  assert.equal(romeMinutes('nope'), null);
});

// Overlaps split the day width instead of painting over each other.
test('lanesFor splits overlapping events into side-by-side lanes', () => {
  const a = { id: 'a', startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T15:00:00.000Z' };
  const b = { id: 'b', startsAt: '2026-10-22T14:30:00.000Z', endsAt: '2026-10-22T15:30:00.000Z' };
  const c = { id: 'c', startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' };
  const lanes = lanesFor([a, b, c]);
  assert.equal(lanes.get(a).lane, 0);
  assert.equal(lanes.get(b).lane, 1);
  assert.equal(lanes.get(c).lane, 0, 'a later event reuses the freed lane');
  assert.equal(lanes.get(a).lanes, 2);
});

// BO-F6-11 fetta 4 (C6, C9): a block click opens the detail card; × closes it.
test('selecting a block opens the detail card and × deselects it', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  // Wednesday 21 Oct 2026 08:40Z is 10:40 in Rome: the now-line paints.
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-21T08:40:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const findCards = () => mount.findAll('div').filter((node) => node.getAttribute('data-role') === 'event-detail');
  assert.equal(findCards().length, 0, 'no card before a selection');
  const findBlock = () => mount.findAll('button').find((node) => /taglio/i.test(node.textContent));
  const block = findBlock();
  assert.ok(block, 'the taglio block is a button');
  block.dispatch('click');
  // A click rebuilds the DOM: re-query the painted block, never the detached one.
  const selected = findBlock();
  const card = findCards()[0];
  assert.ok(card, 'C6: the click opens the detail card');
  assert.ok(/taglio/i.test(card.textContent), 'C6: the card carries the title');
  assert.ok(card.textContent.includes('Giovedì 22 ottobre · 18:00–18:30'), 'C6: the popover carries the day · time row, full month');
  assert.ok(card.textContent.includes('Marco'), 'C6: the popover names the team person');
  assert.ok(card.textContent.includes('Ada'), 'C6: the popover names the customer');
  assert.ok(selected.getAttribute('class').includes('cal-selected'), 'C9: the selected block reads selected');
  assert.equal(selected.getAttribute('aria-pressed'), 'true');
  const close = card.findAll('button').find((node) => node.getAttribute('aria-label') === 'Chiudi');
  assert.ok(close, 'C9: the popover carries a close ×');
  close.dispatch('click');
  assert.equal(findCards().length, 0, 'C9: × hides the card');
  // A second click on the block toggles the selection off as well.
  const reopen = mount.findAll('button').find((node) => /taglio/i.test(node.textContent));
  reopen.dispatch('click');
  assert.equal(findCards().length, 1);
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  assert.equal(findCards().length, 0, 'clicking the selected block deselects it');
});

// BO-F6-11 fetta 4 (C15): the red now-line crosses the current day only.
test('the now-line paints on the current day inside painted hours', async () => {
  const load = async (now) => {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now });
    await view.render();
    const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
    filter.value = 'marco';
    clickButton(mount, 'Mostra settimana');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return mount;
  };
  // Wednesday 21 Oct 08:40Z is 10:40 Rome: (100/540) = 18.52% down the day.
  const midweek = await load(() => new Date('2026-10-21T08:40:00Z'));
  const lines = midweek.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-now'));
  assert.equal(lines.length, 1, 'C15: one now-line on the current day');
  assert.ok(lines[0].getAttribute('style').includes('top: 18.52%'), `the line sits at the Rome time: ${lines[0].getAttribute('style')}`);
  const sunday = await load(() => new Date('2026-10-25T10:00:00Z'));
  assert.equal(
    sunday.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-now')).length,
    1,
    'backlog:c51dca86dc66: Sunday paints its own column, so the now-line crosses today',
  );
  const night = await load(() => new Date('2026-10-21T03:00:00Z'));
  assert.equal(
    night.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-now')).length,
    0,
    'no now-line outside the painted hours',
  );
});

// BO-F6-11 fetta 4 (C14): the WA badge paints only from an explicit channel
// marker — live team-week rows carry none, so they never guess.
test('the WA badge is fail-closed on the row channel marker', async () => {
  assert.equal(channelOf({ channel: 'whatsapp' }), 'whatsapp');
  assert.equal(channelOf({}), null, 'no marker, no badge');
  assert.equal(channelOf({ channel: '<img src=x>' }), null, 'a hostile channel value never paints');
  assert.equal(channelOf(null), null);

  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'w1',
        status: 'booked',
        startsAt: '2026-10-22T16:00:00.000Z',
        endsAt: '2026-10-22T16:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'marco',
        channel: 'whatsapp',
        subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
      }],
    }],
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const calls = [];
  const view = createCalendarioView({ searchDelayMs: 0,
    doc,
    mount,
    client: {
      calls,
      async request(path, options = {}) {
        enforceAdminWriteGate(path, options);
        calls.push(path);
        if (path === '/api/spine/memberships' || path === '/api/profile') {
          // No roster on this double: the spine is uncomposed here, an
          // expected absence the view keeps silent; the profile is unread,
          // so no connect notice paints either.
          const missing = new Error('no spine here');
          missing.code = 'NOT_FOUND';
          missing.status = 404;
          throw missing;
        }
        return week;
      },
    },
    now: () => new Date('2026-10-23T06:00:00Z'),
  });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const marked = mount.findAll('span').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-wa'));
  assert.equal(marked.length, 1, 'C14: the marked block carries the WA badge');
  assert.equal(marked[0].textContent, 'WA');
});

// Member tint and initials are deterministic per identity.
test('memberColorIndex and memberInitials never print a name', () => {
  assert.ok(memberColorIndex('marco') >= 0 && memberColorIndex('marco') < 5);
  assert.equal(memberColorIndex('marco'), memberColorIndex('marco'), 'stable per identity');
  assert.equal(memberInitials('marco'), 'MA');
  assert.equal(memberInitials('sara'), 'SA');
  assert.equal(memberInitials(null), '··');
});

// backlog:bffe778332e6 — khaoss85 and daniele pelleri hash to the same tint,
// so the hash alone paints two people the same: the assignment keeps them
// distinct while the palette has room, and stays put across reloads.
test('assignMemberColors keeps one tint per person while the palette lasts', () => {
  assert.equal(memberColorIndex('khaoss85'), memberColorIndex('daniele pelleri'), 'repro: the hash collides');
  const colors = assignMemberColors(['khaoss85', 'daniele pelleri']);
  assert.notEqual(colors.get('khaoss85'), colors.get('daniele pelleri'), 'two people, two tints');
  const five = assignMemberColors(['khaoss85', 'daniele pelleri', 'marco', 'sara', 'luca']);
  assert.equal(new Set(five.values()).size, 5, 'five people fill the palette with no repeat');
  for (const color of five.values()) {
    assert.ok(color >= 0 && color < CAL_MEMBER_TINTS, 'every tint is a painted palette entry');
  }
});

// backlog:bffe778332e6 — the assignment is stable: reloads and roster order
// never repaint anyone, and a lone person keeps its hashed tint.
test('assignMemberColors is stable across reloads and roster order', () => {
  const first = assignMemberColors(['khaoss85', 'daniele pelleri', 'marco']);
  const again = assignMemberColors(['khaoss85', 'daniele pelleri', 'marco']);
  assert.deepEqual([...first], [...again], 'the same space paints the same tints');
  const shuffled = assignMemberColors(['marco', 'daniele pelleri', 'khaoss85']);
  for (const [id, color] of first) {
    assert.equal(shuffled.get(id), color, 'roster order never repaints anyone');
  }
  assert.equal(assignMemberColors(['marco']).get('marco'), memberColorIndex('marco'), 'a lone person keeps its tint');
});

// backlog:bffe778332e6 — past the palette size tints wrap, still
// deterministically: reloads never repaint anyone.
test('assignMemberColors wraps deterministically past the palette', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const first = assignMemberColors(ids);
  const again = assignMemberColors([...ids].reverse());
  for (const [id, color] of first) {
    assert.equal(again.get(id), color, 'wrapping stays put across reloads');
  }
  for (const color of first.values()) {
    assert.ok(color >= 0 && color < CAL_MEMBER_TINTS, 'wrapped tints stay on the palette');
  }
});

// backlog:bffe778332e6 — toggles and blocks read the same row colour, so
// two colliding people get two distinct toggles.
test('personRows and teamRows paint distinct toggles for colliding people', () => {
  const people = teamRows(['khaoss85', 'daniele pelleri'], []);
  assert.notEqual(people[0].color, people[1].color, 'the two toggles differ');
  const members = [
    { subject: 'github|khaoss85', role: 'member', displayName: 'khaoss85' },
    { subject: 'google|daniele', role: 'member', displayName: 'daniele pelleri' },
  ];
  const rows = personRows(['github|khaoss85', 'google|daniele'], [], members);
  assert.equal(rows.length, 2, 'two humans, two rows');
  assert.notEqual(rows[0].color, rows[1].color, 'the two rows differ');
  assert.deepEqual(
    personRows(['github|khaoss85', 'google|daniele'], [], members).map((row) => row.color),
    rows.map((row) => row.color),
    'the rows repaint the same on reload',
  );
});

// BO-F6-11 fetta 5 (specs/calendario.md C7), popover Dan 11/11: the linked
// customer is a link to the shared customer-card route; unlinked events
// carry no link.
test('the detail card opens the customer card for linked events only', async () => {
  const profilePath = '/api/customer-data/profile/contact/c1';
  const doc = createFakeDocument();
  const mount = createMount();
  const seen = [];
  const view = createCalendarioView({ searchDelayMs: 0,
    doc,
    mount,
    client: stubClient({
      profiles: {
        [profilePath]: { identity: { contact: { id: 'c1', firstName: 'Ada', lastName: 'Rossi' }, company: null } },
      },
    }),
    navigate: (hash) => { seen.push(hash); },
    now: () => new Date('2026-10-21T08:40:00Z'),
  });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  // The profile read fires once, read-only, on selection.
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card, 'C7: the card opens');
  const open = card.findAll('a').find((node) => node.getAttribute('title') === 'Apri scheda cliente');
  assert.ok(open, 'C7: the linked customer is a link to the scheda');
  assert.equal(open.textContent, 'Ada Rossi', 'C7: the link names the resolved customer');
  assert.equal(open.getAttribute('href'), '#/customer-card/contact/c1');
  open.dispatch('click', { preventDefault() {} });
  assert.deepEqual(seen, ['#/customer-card/contact/c1'], 'C7: the button opens the customer scheda route');
});

// A half envelope never builds a scheda route: no button without both parts.
test('the detail card hides the customer button without a linked customer', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'solo',
        status: 'booked',
        startsAt: '2026-10-22T16:00:00.000Z',
        endsAt: '2026-10-22T16:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'marco',
        sourceKey: 'calendario:marco:solo:senza-cliente',
        subject: null,
      }],
    }],
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0,
    doc, mount, client: stubClient({ week }), navigate: () => { throw new Error('must not navigate'); },
    now: () => new Date('2026-10-21T08:40:00Z'),
  });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card, 'the card opens for the team-only event');
  assert.equal(card.findAll('a').length, 0, 'C7: no customer link without a linked customer');
  assert.ok(!card.textContent.includes('Google Calendar'), 'no sync claim without sync state');
});

// BO-F6-11 fetta 5 (specs/calendario.md C8): the WA pill names the resolved
// customer with the shared channel chip; a non-WA event carries no pill and
// no sync row, because rows record no origin and no sync state.
test('the channel pill is fail-closed with the resolved customer name', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'w1',
        status: 'booked',
        startsAt: '2026-10-22T16:00:00.000Z',
        endsAt: '2026-10-22T16:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'marco',
        channel: 'whatsapp',
        sourceKey: 'calendario:marco:w1:c1',
        subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null },
      }],
    }],
  };
  const profilePath = '/api/customer-data/profile/contact/c1';
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0,
    doc,
    mount,
    client: stubClient({
      week,
      profiles: {
        [profilePath]: { identity: { contact: { id: 'c1', firstName: 'Ada', lastName: 'Rossi' }, company: null } },
      },
    }),
    now: () => new Date('2026-10-21T08:40:00Z'),
  });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card.textContent.includes('Prenotato da Ada Rossi su WhatsApp'), 'C8: the pill names the customer');
  const chips = card.findAll('span').filter((node) => (node.getAttribute('class') ?? '').includes('ui-chip-wa'));
  assert.equal(chips.length, 1, 'C8: the pill reuses the shared WA channel chip');
});

// A late profile answer stays valid data for its own key: selecting a
// second event while the first profile is in flight drops neither name.
test('overlapping profile reads cache under their own keys', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [
        {
          id: 'w1', status: 'booked', startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z',
          serviceKey: 'taglio', teamMemberId: 'marco', sourceKey: 'k1',
          subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null },
        },
        {
          id: 'w2', status: 'booked', startsAt: '2026-10-22T17:00:00.000Z', endsAt: '2026-10-22T17:30:00.000Z',
          serviceKey: 'barba', teamMemberId: 'marco', sourceKey: 'k2',
          subject: { resource: 'contact', id: 'c2', owner: 'host', ownerPackage: null },
        },
      ],
    }],
  };
  let releaseProfiles = () => {};
  const gate = new Promise((resolve) => { releaseProfiles = resolve; });
  const calls = [];
  const client = {
    calls,
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      calls.push(path);
      if (path.startsWith('/api/customer-data/profile/')) {
        await gate;
        const id = path.split('/').pop();
        return { identity: { contact: { id, firstName: `Nome-${id}`, lastName: '' }, company: null } };
      }
      if (path.startsWith('/api/appointments/team-week')) return week;
      if (path === '/api/spine/memberships') {
        // No roster on this double: the spine is uncomposed here, an
        // expected absence the view keeps silent (fetta 7).
        const missing = new Error('no spine here');
        missing.code = 'NOT_FOUND';
        missing.status = 404;
        throw missing;
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T08:40:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  mount.findAll('button').find((node) => /barba/i.test(node.textContent)).dispatch('click');
  releaseProfiles();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  // Back to the first event: its late answer cached under its own key.
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card.textContent.includes('Nome-c1'), 'the first name survives the second selection');
  assert.equal(
    calls.filter((path) => path.startsWith('/api/customer-data/profile/')).length,
    2,
    'one profile read per customer, never a refetch',
  );
});

// An unavailable profile never breaks the card: label, then id, never an
// error line — and a hostile profile name stays inert text.
test('the detail card falls back honestly when the profile is unavailable', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'w1',
        status: 'booked',
        startsAt: '2026-10-22T16:00:00.000Z',
        endsAt: '2026-10-22T16:30:00.000Z',
        serviceKey: 'taglio',
        teamMemberId: 'marco',
        channel: 'whatsapp',
        sourceKey: 'calendario:marco:w1:c9',
        subject: { resource: 'contact', id: 'c9<script>', owner: 'host', ownerPackage: null },
      }],
    }],
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const seen = [];
  const view = createCalendarioView({ searchDelayMs: 0,
    doc,
    mount,
    client: stubClient({ week }),
    navigate: (hash) => { seen.push(hash); },
    now: () => new Date('2026-10-21T08:40:00Z'),
  });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card, 'the card opens without a profile');
  assert.ok(!card.textContent.includes('c9<script>'), 'an id is not a name: the link says where it goes instead');
  const link = card.findAll('a').find((node) => node.getAttribute('title') === 'Apri scheda cliente');
  assert.equal(link?.textContent, 'Apri scheda cliente');
  assert.ok(card.textContent.includes('Prenotato su WhatsApp'), 'the WA pill degrades without inventing a name');
  assert.ok(!card.textContent.includes('NOT_FOUND') && !card.textContent.includes('404'), 'C22: no technical text');
  link.dispatch('click', { preventDefault() {} });
  assert.deepEqual(seen, ['#/customer-card/contact/c9%3Cscript%3E'], 'the hostile id travels encoded');
});

// A profile answer that lands after the operator left for the customer card
// must not repaint: the card owns the shared mount by then, and a calendar
// repaint would wipe it while the URL still names the card.
test('a late profile answer never repaints over the customer card', async () => {
  let releaseProfile = () => {};
  const gate = new Promise((resolve) => { releaseProfile = resolve; });
  const client = {
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if (path.startsWith('/api/customer-data/profile/')) {
        await gate;
        return { identity: { contact: { id: 'c1', firstName: 'Ada', lastName: 'Rossi' }, company: null } };
      }
      if (path.startsWith('/api/appointments/team-week')) return WEEK;
      if (path === '/api/spine/memberships') {
        // No roster on this double: the spine is uncomposed here, an
        // expected absence the view keeps silent (fetta 7).
        const missing = new Error('no spine here');
        missing.code = 'NOT_FOUND';
        missing.status = 404;
        throw missing;
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T08:40:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  // The customer card takes the shared mount, like renderCard does: it
  // clears the calendar wrap and paints its own node.
  while (mount.firstChild) mount.removeChild(mount.firstChild);
  const card = doc.createElement('div');
  card.setAttribute('data-role', 'customer-card');
  mount.appendChild(card);
  releaseProfile();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mount.querySelector('.cal-wrap'), null, 'no calendar repaint over the card');
  assert.equal(
    mount.findAll('div').filter((node) => node.getAttribute('data-role') === 'event-detail').length,
    0,
    'no detail card painted over the customer card',
  );
  assert.equal(mount.firstChild, card, 'the customer card stays mounted');
  // Back on the calendar the late answer is still valid data for its key.
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const reopened = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(reopened.textContent.includes('Ada Rossi'), 'the late name paints on return');
});

// An unexpected profile failure (HTTP 5xx, network fault) keeps the soft
// fallback but is logged with a sanitized cause and the active space —
// never the message, which may carry provider text or personal data.
test('an unexpected profile failure is logged with the space, never the message', async () => {
  const failure = { status: 500, code: 'UPSTREAM_BOOM', message: 'provider outage REF-123 involving Ada Rossi' };
  const client = {
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if (path.startsWith('/api/customer-data/profile/')) throw failure;
      if (path.startsWith('/api/catalog/products')) throw Object.assign(new Error('no catalog'), { code: 'NOT_FOUND', status: 404 });
      if (path === '/api/appointments/services') throw Object.assign(new Error('no list'), { code: 'NOT_FOUND', status: 404 });
      if (path.startsWith('/api/appointments/team-week')) return WEEK;
      if (path === '/api/spine/memberships') {
        // No roster on this double: the spine is uncomposed here, an
        // expected absence the view keeps silent (fetta 7).
        const missing = new Error('no spine here');
        missing.code = 'NOT_FOUND';
        missing.status = 404;
        throw missing;
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args); };
  try {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCalendarioView({ searchDelayMs: 0,
      doc,
      mount,
      client,
      storage: { getItem: () => 'space-9' },
      now: () => new Date('2026-10-21T08:40:00Z'),
    });
    await view.render();
    const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
    filter.value = 'marco';
    clickButton(mount, 'Mostra settimana');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
    assert.ok(card.textContent.includes('Ada'), 'the row label still falls back');
    // backlog:5fbebe8559e9: the week reads each linked customer once for
    // the block titles (c1, c2) — one diagnostic per failed read.
    assert.equal(warnings.length, 2, 'one diagnostic per failed read: neither silence nor a screen');
    const flat = warnings.map((entry) => entry.map(String).join(' ')).join(' ');
    assert.ok(flat.includes('bo-calendario'), 'the log is scoped to the calendar');
    assert.ok(flat.includes('UPSTREAM_BOOM'), 'the sanitized code travels');
    assert.ok(flat.includes('space-9'), 'the active space travels');
    assert.ok(!flat.includes('REF-123') && !flat.includes('Ada Rossi'), 'no message, no personal data');
  } finally {
    console.warn = originalWarn;
  }
});

// An unknown customer stays silent: no log, label fallback, never a screen.
test('a missing profile stays silent while the card falls back', async () => {
  const failure = { status: 404, code: 'NOT_FOUND', message: 'no such customer' };
  const client = {
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if (path.startsWith('/api/customer-data/profile/')) throw failure;
      if (path.startsWith('/api/catalog/products')) throw Object.assign(new Error('no catalog'), { code: 'NOT_FOUND', status: 404 });
      if (path === '/api/appointments/services') throw Object.assign(new Error('no list'), { code: 'NOT_FOUND', status: 404 });
      if (path.startsWith('/api/appointments/team-week')) return WEEK;
      if (path === '/api/spine/memberships') {
        // No roster on this double: the spine is uncomposed here, an
        // expected absence the view keeps silent (fetta 7).
        const missing = new Error('no spine here');
        missing.code = 'NOT_FOUND';
        missing.status = 404;
        throw missing;
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args); };
  try {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T08:40:00Z') });
    await view.render();
    const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
    filter.value = 'marco';
    clickButton(mount, 'Mostra settimana');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
    assert.ok(card.textContent.includes('Ada'), 'the row label still falls back');
    assert.equal(warnings.length, 0, 'an expected miss logs nothing');
  } finally {
    console.warn = originalWarn;
  }
});

// BO-F6-11 fetta 6 (specs/calendario.md C10): one toggle row per named
// member — opaque identities, never invented people, no role line.
test('teamRows names one toggle row per named member, never invented people', () => {
  const rows = teamRows(['marco', 'sara', 'marco'], ['sara']);
  assert.equal(rows.length, 2, 'named members dedup, no invented rows');
  assert.deepEqual(rows[0], {
    id: 'marco', active: true, color: memberColorIndex('marco'), initials: 'MA',
  });
  assert.deepEqual(rows[1], {
    id: 'sara', active: false, color: memberColorIndex('sara'), initials: 'SA',
  });
  assert.deepEqual(teamRows([], []), [], 'no names, no rows');
  assert.deepEqual(teamRows(null, undefined), [], 'non-lists stay empty');
  assert.deepEqual(teamRows(['marco', 42, ''], []), [
    { id: 'marco', active: true, color: memberColorIndex('marco'), initials: 'MA' },
  ], 'non-identities never become rows');
});

const WEEK_TWO = {
  from: '2026-10-19T00:00:00.000Z',
  to: '2026-10-26T00:00:00.000Z',
  members: [
    {
      teamMemberId: 'marco',
      appointments: [
        {
          id: 'a1',
          status: 'booked',
          startsAt: '2026-10-22T16:00:00.000Z',
          endsAt: '2026-10-22T16:30:00.000Z',
          serviceKey: 'taglio',
          teamMemberId: 'marco',
          priceCents: 4500,
          currency: 'EUR',
          notes: null,
          sourceKey: 'calendario:marco:1:c1',
          subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
        },
      ],
    },
    {
      teamMemberId: 'sara',
      appointments: [
        {
          id: 's1',
          status: 'booked',
          startsAt: '2026-10-22T14:00:00.000Z',
          endsAt: '2026-10-22T14:30:00.000Z',
          serviceKey: 'piega',
          teamMemberId: 'sara',
          priceCents: 3000,
          currency: 'EUR',
          notes: null,
          sourceKey: 'calendario:sara:1:c9',
          subject: { resource: 'contact', id: 'c9', owner: 'host', ownerPackage: null, label: 'Bea' },
        },
      ],
    },
  ],
};

// Team toggles carry a title naming the week filter; grid blocks do not,
// so the title scopes the helper to the card (both use aria-pressed).
const teamToggles = (mount) => mount.findAll('button')
  .filter((node) => String(node.getAttribute('title') ?? '').includes('settimana'));

// BO-F6-11 fetta 6 (specs/calendario.md C10, C11): the Team card lists one
// toggle per named member; a click hides that member's blocks with no
// reload, and reselecting brings them back.
test('the Team card toggles one row per named member and filters the grid', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ week: WEEK_TWO });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  assert.ok(texts(mount, 'h2').includes('Team'), 'C10: the Team card paints');
  assert.ok(texts(mount, 'p').some((text) => text.includes('Nomina le persone')), 'no names, honest prompt');
  assert.equal(teamToggles(mount).length, 0, 'no names, no toggles');

  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco, sara';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(teamToggles(mount).length, 2, 'C10: one toggle row per named member');
  assert.ok(teamToggles(mount).every((node) => node.getAttribute('aria-pressed') === 'true'));
  assert.ok(teamToggles(mount).some((node) => node.textContent.includes('MA') && node.textContent.includes('Marco')));
  assert.ok(teamToggles(mount).some((node) => node.textContent.includes('SA') && node.textContent.includes('Sara')));
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)));
  assert.ok(texts(mount, 'strong').some((text) => /^piega\b/i.test(text)));

  const callsBefore = client.calls.length;
  teamToggles(mount).find((node) => node.textContent.includes('Sara')).dispatch('click');
  assert.equal(client.calls.length, callsBefore, 'C11: filtering needs no reload');
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the active member stays');
  assert.ok(!texts(mount, 'strong').some((text) => /^piega\b/i.test(text)), 'C11: the deselected member disappears');
  assert.equal(teamToggles(mount).find((node) => node.textContent.includes('Sara')).getAttribute('aria-pressed'), 'false');

  teamToggles(mount).find((node) => node.textContent.includes('Sara')).dispatch('click');
  assert.ok(texts(mount, 'strong').some((text) => /^piega\b/i.test(text)), 'C11: reselecting brings them back');
  assert.equal(teamToggles(mount).find((node) => node.textContent.includes('Sara')).getAttribute('aria-pressed'), 'true');
});

// Hiding the selected block's member closes the detail card: its selection
// border is gone, so the card would point at nothing visible.
test('hiding the selected block member closes the detail card', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ week: WEEK_TWO });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco, sara';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  mount.findAll('button').find((node) => /piega/i.test(node.textContent)).dispatch('click');
  const detail = () => mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(detail(), 'the detail card opens');
  teamToggles(mount).find((node) => node.textContent.includes('Sara')).dispatch('click');
  assert.equal(detail(), undefined, 'hiding the member closes the card');
  assert.ok(!texts(mount, 'strong').some((text) => /^piega\b/i.test(text)));
});

// backlog:df55cf25 (E2E 01/11): one row per person with the real name, never
// a technical id, no role chip. Three subjects of the same human (OAuth,
// Google, mailbox) merge on the person key into a single Dan row.
test('personRows merges one human across subjects with the display name', () => {
  const members = [
    { subject: 'github|48571113', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
    { subject: 'google|1049abc', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
    { subject: 'dan@example.com', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
    { subject: 'sara', role: 'operator', displayName: 'Sara', email: 'sara@example.com' },
  ];
  const named = ['github|48571113', 'google|1049abc', 'dan@example.com'];
  const rows = personRows(named, [], members);
  assert.equal(rows.length, 2, 'three subjects of Dan are one row, plus Sara');
  assert.deepEqual(rows[0].ids, ['github|48571113', 'google|1049abc', 'dan@example.com']);
  assert.equal(rows[0].id, 'github|48571113', 'the named subject stays the booking identity');
  assert.equal(rows[0].name, 'Dan', 'the roster displayName wins over the mailbox');
  assert.equal(rows[0].label, 'Dan', 'the row paints the name, never a subject');
  assert.equal(rows[0].active, true);
  assert.equal(rows[0].listed, true);
  assert.equal(rows[0].color, memberColorIndex('github|48571113'), 'tint stays on the stable subject');
  assert.equal(rows[0].initials, 'DA', 'initials follow the painted name');
  assert.ok(!('role' in rows[0]), 'no role chip on the row: the E2E takes Proprietario out of the card');
  assert.equal(rows[1].label, 'Sara');
});

// A bare roster row (no displayName, no email) names nobody: the operator's
// own typed words paint, unless they look like a technical subject — a pipe
// id never reaches the screen.
test('personRows never paints a technical subject id', () => {
  const rows = personRows(['github|48571113', 'marco'], [], [{ subject: 'github|48571113', role: 'owner' }]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].label, 'Membro del team', 'an unnameable subject gets the generic label');
  assert.equal(rows[1].label, 'Marco', 'the typed nickname paints back: as a name, never the raw id');
  assert.equal(resolveMemberName('github|48571113', ['github|48571113', 'marco'], [{ subject: 'github|48571113', role: 'owner' }]), null);
  assert.equal(resolveMemberName('marco', ['github|48571113', 'marco'], [{ subject: 'github|48571113', role: 'owner' }]), 'Marco');
  assert.equal(memberLabelFor('github|48571113', ['github|48571113'], [{ subject: 'github|48571113', role: 'owner' }]), 'Membro del team');
  assert.equal(memberLabelFor(undefined, [], null), 'Membro del team');
});

// The mailbox alone still identifies the person when no displayName travels.
test('personRows falls back to the mailbox before typed words', () => {
  const rows = personRows([], [], [{ subject: 'x|1', role: 'member', email: 'Sara@Example.com' }]);
  assert.equal(rows.length, 1, 'roster-only subjects still list the person');
  assert.equal(rows[0].name, 'Sara@Example.com');
  assert.equal(rows[0].label, 'Sara@Example.com');
  assert.equal(rows[0].listed, false, 'never named: not listed, not active');
  assert.equal(rows[0].active, false);
  assert.equal(rows[0].initials, 'SA');
  assert.deepEqual(personRows(['marco'], [], null), [
    {
      ids: ['marco'], id: 'marco', name: null, label: 'Marco',
      email: null, sub: null,
      active: true, listed: true,
      color: memberColorIndex('marco'), initials: 'MA',
    },
  ], 'no member list: named rows keep the typed words, never invented');
  assert.deepEqual(personRows([], [], []), [], 'no names and no roster: no rows');
  assert.deepEqual(personRows(null, undefined, 'nope'), [], 'non-lists stay empty');
});

// backlog:c0b718741f0f — every Team row carries the small sub-line like Spazi
// e accessi: the mailbox when it adds to the painted name, else the access
// kind, else nothing.
test('personRows carries the small sub-line: mailbox or access kind', () => {
  const withMail = personRows(['github|1'], [], [
    { subject: 'github|1', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
  ]);
  assert.equal(withMail[0].sub, 'dan@example.com', 'the mailbox paints under the name');
  assert.equal(withMail[0].email, 'dan@example.com');
  const mailLabel = personRows([], [], [{ subject: 'x|1', role: 'member', email: 'sara@example.com' }]);
  assert.equal(mailLabel[0].label, 'sara@example.com');
  assert.equal(mailLabel[0].sub, null, 'no repeat when the label already is the mailbox');
  const access = personRows(['google|1049abc'], [], [{ subject: 'google|1049abc', role: 'owner' }]);
  assert.equal(access[0].label, 'Membro del team');
  assert.equal(access[0].sub, 'Accesso Google', 'the access kind stands in without a mailbox');
  const typed = personRows(['marco'], [], null);
  assert.equal(typed[0].sub, null, 'typed words alone paint no sub-line');
});

// backlog:df55cf25 (review P1 on #549, owner 04/11): a shared display name
// alone never merges — two email-less homonyms are two humans, two rows, two
// booking identities, with ordinal labels in member-creation order. Toggling
// one row must never hide the other's blocks, and a booking for the second
// human must never carry the first subject.
test('personRows keeps email-less homonyms as separate rows', () => {
  const members = [
    { subject: 'a1', role: 'member', displayName: 'Rossi' },
    { subject: 'a2', role: 'member', displayName: 'Rossi' },
  ];
  const rows = personRows(['a1', 'a2'], [], members);
  assert.equal(rows.length, 2, 'same name without a shared mailbox is two humans');
  assert.deepEqual(rows[0].ids, ['a1']);
  assert.deepEqual(rows[1].ids, ['a2']);
  assert.equal(rows[0].label, 'Rossi (1)');
  assert.equal(rows[1].label, 'Rossi (2)');
  assert.ok(rows[0].label !== rows[1].label, 'the two toggles read differently');
  assert.ok(rows[0].id !== rows[1].id, 'toggling and booking keep distinct identities');
});

// backlog:df55cf25 (owner 04/11, single source of truth): one grouping table
// holding every person-row case — the merged cures of #549 and this one. The
// ordinal follows member creation (member.createdAt when the roster carries
// it, else the roster's own order), never a technical id.
test('personRows grouping table: merge, homonyms, ordinals', () => {
  const cases = [
    {
      name: 'one human across subjects merges on the shared mailbox',
      named: ['github|1', 'google|2', 'dan@example.com'],
      members: [
        { subject: 'github|1', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
        { subject: 'google|2', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
        { subject: 'dan@example.com', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
      ],
      want: [{ ids: ['github|1', 'google|2', 'dan@example.com'], label: 'Dan' }],
    },
    {
      name: 'the mailbox merges case-insensitively',
      named: ['x|1', 'x|2'],
      members: [
        { subject: 'x|1', role: 'member', displayName: 'Dan', email: 'Dan@Example.com' },
        { subject: 'x|2', role: 'member', displayName: 'Dan', email: 'dan@example.com' },
      ],
      want: [{ ids: ['x|1', 'x|2'], label: 'Dan' }],
    },
    {
      name: 'different mailboxes are different humans',
      named: ['a1', 'a2'],
      members: [
        { subject: 'a1', role: 'member', displayName: 'Rossi', email: 'a@example.com' },
        { subject: 'a2', role: 'member', displayName: 'Rossi', email: 'b@example.com' },
      ],
      want: [{ ids: ['a1'], label: 'Rossi (1)' }, { ids: ['a2'], label: 'Rossi (2)' }],
    },
    {
      // backlog:f4a1f25048c8: two distinct people on one shared mailbox
      // (info@) stay two calendar rows — a mailbox alone never merges.
      name: 'a shared mailbox with different names stays two rows',
      named: ['a1', 'a2'],
      members: [
        { subject: 'a1', role: 'member', displayName: 'Sara Neri', email: 'info@example.com' },
        { subject: 'a2', role: 'member', displayName: 'Luca Blu', email: 'INFO@example.com' },
      ],
      want: [{ ids: ['a1'], label: 'Sara Neri' }, { ids: ['a2'], label: 'Luca Blu' }],
    },
    {
      name: 'email-less homonyms stay separate with ordinals',
      named: ['a1', 'a2'],
      members: [
        { subject: 'a1', role: 'member', displayName: 'Rossi' },
        { subject: 'a2', role: 'member', displayName: 'Rossi' },
      ],
      want: [{ ids: ['a1'], label: 'Rossi (1)' }, { ids: ['a2'], label: 'Rossi (2)' }],
    },
    {
      name: 'three homonyms count up in roster order even when named reversed',
      named: ['a3', 'a1', 'a2'],
      members: [
        { subject: 'a1', role: 'member', displayName: 'Rossi' },
        { subject: 'a2', role: 'member', displayName: 'Rossi' },
        { subject: 'a3', role: 'member', displayName: 'Rossi' },
      ],
      want: [{ ids: ['a3'], label: 'Rossi (3)' }, { ids: ['a1'], label: 'Rossi (1)' }, { ids: ['a2'], label: 'Rossi (2)' }],
    },
    {
      name: 'the ordinal follows member.createdAt when the roster carries it',
      named: ['a1', 'a2'],
      members: [
        { subject: 'a1', role: 'member', displayName: 'Rossi', createdAt: '2026-10-20T10:00:00.000Z' },
        { subject: 'a2', role: 'member', displayName: 'Rossi', createdAt: '2026-10-18T10:00:00.000Z' },
      ],
      want: [{ ids: ['a1'], label: 'Rossi (2)' }, { ids: ['a2'], label: 'Rossi (1)' }],
    },
    {
      name: 'a unique name keeps no ordinal',
      named: ['github|1'],
      members: [
        { subject: 'github|1', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
        { subject: 'sara', role: 'operator', displayName: 'Sara', email: 'sara@example.com' },
      ],
      want: [{ ids: ['github|1'], label: 'Dan' }],
    },
  ];
  for (const { name, named, members, want } of cases) {
    const rows = personRows(named, [], members);
    assert.deepEqual(
      rows.filter((row) => row.listed).map((row) => ({ ids: row.ids, label: row.label })),
      want,
      name,
    );
  }
});

// backlog:df55cf25 (review P3 on #549): initials are unicode letters, so an
// accented Italian name keeps its initial instead of losing it.
test('memberInitials keeps accented initials', () => {
  assert.equal(memberInitials('Èlena'), 'ÈL');
  assert.equal(memberInitials('marco'), 'MA');
  assert.equal(memberInitials('github|48571113'), 'GI');
  assert.equal(memberInitials(''), '··');
});

// The Team card lists the roster with person names and loads the whole
// roster week on mount, without typing any name first
// (backlog:0533362e8efe). The toggles stay for filtering. No role chips:
// backlog:df55cf25 takes «Proprietario» out of the card.
test('the Team card shows the roster names and loads its week with no typing', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    week: WEEK_TWO,
    memberships: [
      { subject: 'marco', role: 'operator', displayName: 'Marco' },
      { subject: 'sara', role: 'owner', displayName: 'Sara' },
    ],
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(texts(mount, 'h2').includes('Team'), 'the Team card paints');
  assert.equal(teamToggles(mount).length, 2, 'one toggle per roster member, no typing needed');
  assert.ok(teamToggles(mount).some((node) => node.textContent.includes('Marco')), 'the person name paints');
  assert.ok(teamToggles(mount).some((node) => node.textContent.includes('Sara')), 'the person name paints');
  assert.ok(!texts(mount, 'span').some((text) => text === 'Operatore' || text === 'Proprietario'), 'no role chip in the card');
  const teamWeek = client.calls.find((call) => String(call.path).startsWith('/api/appointments/team-week'));
  assert.ok(teamWeek, 'the roster week loads on mount');
  assert.ok(String(teamWeek.path).includes('marco') && String(teamWeek.path).includes('sara'), 'the whole roster is listed, never typed');
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the roster blocks paint');
  assert.equal(
    mount.findAll('input').filter((node) => node.getAttribute('name') === 'members').length,
    0,
    'no text field while the roster is known: the team comes from the space',
  );
});

// backlog:df55cf25 (E2E 01/11): the roster knows Dan under three subjects —
// one toggle called Dan, and the detail card names Dan, never the pipe ids.
test('the Team card merges one human across roster subjects', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [
      {
        teamMemberId: 'github|48571113',
        appointments: [{
          id: 'd1', status: 'booked',
          startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z',
          serviceKey: 'taglio', teamMemberId: 'github|48571113',
          subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
        }],
      },
      {
        teamMemberId: 'google|1049abc',
        appointments: [{
          id: 'd2', status: 'booked',
          startsAt: '2026-10-22T17:00:00.000Z', endsAt: '2026-10-22T17:30:00.000Z',
          serviceKey: 'barba', teamMemberId: 'google|1049abc',
          subject: { resource: 'contact', id: 'c9', owner: 'host', ownerPackage: null, label: 'Bea' },
        }],
      },
    ],
  };
  const members = [
    { subject: 'github|48571113', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
    { subject: 'google|1049abc', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
    { subject: 'dan@example.com', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
  ];
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ week, memberships: members });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(teamToggles(mount).length, 1, 'three subjects of Dan are one toggle row');
  assert.ok(teamToggles(mount).some((node) => node.textContent.includes('Dan')), 'the toggle names the person');
  const painted = texts(mount, 'button').join('\n') + texts(mount, 'span').join('\n') + texts(mount, 'p').join('\n');
  assert.ok(!painted.includes('github|48571113'), 'no technical subject id on screen');
  assert.ok(!painted.includes('google|1049abc'), 'no technical subject id on screen');
  // backlog:c0b718741f0f — the mailbox paints once, as the small sub-line of
  // the single row: one person, not a second row.
  assert.ok(teamToggles(mount)[0].textContent.includes('dan@example.com'), 'the mailbox is the sub-line of the one row');
  mount.findAll('button').find((node) => /taglio/i.test(node.textContent)).dispatch('click');
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card, 'the detail card opens');
  assert.ok(card.textContent.includes('Dan') && card.textContent.includes('Ada'), 'the popover names the person and the customer');
  assert.ok(!card.textContent.includes('|'), 'no pipe id in the card');
});

// Shared fixtures for the #549 review cures: Dan holds two opaque subjects
// under one mailbox, with one booking on each identity.
const DAN_MEMBERS = [
  { subject: 'github|1', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
  { subject: 'google|2', role: 'owner', displayName: 'Dan', email: 'dan@example.com' },
];

const DAN_WEEK = {
  from: '2026-10-19T00:00:00.000Z',
  to: '2026-10-26T00:00:00.000Z',
  members: [
    {
      teamMemberId: 'github|1',
      appointments: [{
        id: 'd1', status: 'booked',
        startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z',
        serviceKey: 'taglio', teamMemberId: 'github|1',
        subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
      }],
    },
    {
      teamMemberId: 'google|2',
      appointments: [{
        id: 'd2', status: 'booked',
        startsAt: '2026-10-22T17:00:00.000Z', endsAt: '2026-10-22T17:30:00.000Z',
        serviceKey: 'barba', teamMemberId: 'google|2',
        subject: { resource: 'contact', id: 'c9', owner: 'host', ownerPackage: null, label: 'Bea' },
      }],
    },
  ],
};

// backlog:df55cf25 (review P2 on #549): a listed person click hides (and
// shows) the whole person with no reload — even a partially-listed row,
// where the roster gained subjects after the filter was set.
test('a partially-listed person hides with no reload', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  // The roster resolves late: the operator types a subset first, then the
  // roster arrives naming a second subject of the same person.
  let releaseMembers = () => {};
  const membersGate = new Promise((resolve) => { releaseMembers = resolve; });
  const base = stubClient({ week: DAN_WEEK, memberships: DAN_MEMBERS });
  const client = {
    ...base,
    async request(path, options) {
      enforceAdminWriteGate(path, options);
      if (path === '/api/spine/memberships') {
        await membersGate;
        return { items: DAN_MEMBERS };
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  assert.ok(filter, 'the typed filter stays while the roster is unread');
  filter.value = 'github|1';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the named identity paints');
  releaseMembers();
  for (let round = 0; round < 6; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(teamToggles(mount).length, 1, 'Dan is one row');
  const weekCalls = () => client.calls.filter((call) => String(call.path).startsWith('/api/appointments/team-week')).length;
  const callsBefore = weekCalls();
  teamToggles(mount).find((node) => node.textContent.includes('Dan')).dispatch('click');
  assert.equal(weekCalls(), callsBefore, 'a listed person hides with no reload');
  assert.ok(!texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the person blocks disappear');
  assert.equal(teamToggles(mount).find((node) => node.textContent.includes('Dan')).getAttribute('aria-pressed'), 'false');
  teamToggles(mount).find((node) => node.textContent.includes('Dan')).dispatch('click');
  assert.equal(weekCalls(), callsBefore, 'showing again needs no reload either');
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the person blocks come back');
});

// backlog:df55cf25 (review P2 on #549): a block and its toggle always match
// — both tint from the person's stable primary subject, even when the
// booking sits on the person's second identity.
test('blocks and toggle share the tint on a two-subject person', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ week: DAN_WEEK, memberships: DAN_MEMBERS });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const toggle = teamToggles(mount).find((node) => node.textContent.includes('Dan'));
  assert.ok(toggle, 'the Dan toggle paints');
  const tints = toggle.findAll('span')
    .map((node) => String(node.getAttribute('class') ?? ''))
    .filter((name) => name.startsWith('cal-m'));
  assert.ok(tints.length > 0, 'the toggle carries a tint');
  const blocks = mount.findAll('button')
    .filter((node) => String(node.getAttribute('class') ?? '').includes('cal-event'));
  assert.equal(blocks.length, 2, 'both identities paint their blocks');
  for (const block of blocks) {
    assert.ok(tints.some((tint) => String(block.getAttribute('class')).includes(tint)),
      'every block matches the toggle tint');
  }
});

// backlog:df55cf25 (owner 04/11): two email-less homonyms paint two distinct
// toggles; hiding one hides only its blocks, and the manual choice offers
// two distinct labels booking the right human.
test('email-less homonyms toggle and book the right human', async () => {
  const week = {
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-26T00:00:00.000Z',
    members: [
      {
        teamMemberId: 'a1',
        appointments: [{
          id: 'r1', status: 'booked',
          startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z',
          serviceKey: 'taglio', teamMemberId: 'a1',
          subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
        }],
      },
      {
        teamMemberId: 'a2',
        appointments: [{
          id: 'r2', status: 'booked',
          startsAt: '2026-10-22T17:00:00.000Z', endsAt: '2026-10-22T17:30:00.000Z',
          serviceKey: 'barba', teamMemberId: 'a2',
          subject: { resource: 'contact', id: 'c9', owner: 'host', ownerPackage: null, label: 'Bea' },
        }],
      },
    ],
  };
  const members = [
    { subject: 'a1', role: 'member', displayName: 'Rossi' },
    { subject: 'a2', role: 'member', displayName: 'Rossi' },
  ];
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    week,
    memberships: members,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const toggles = teamToggles(mount);
  assert.equal(toggles.length, 2, 'two humans are two toggles');
  assert.ok(toggles.some((node) => node.textContent.includes('Rossi (1)')), 'the first human paints');
  assert.ok(toggles.some((node) => node.textContent.includes('Rossi (2)')), 'the second human paints');
  // One separator between the groups too: «+ Prenota» glued to the next
  // span would read «Prenota19» and fake an «a1».
  const painted = [...texts(mount, 'button'), ...texts(mount, 'span')].join('\n');
  assert.ok(!painted.includes('a1') && !painted.includes('a2'), 'no technical subject id on screen');
  toggles.find((node) => node.textContent.includes('Rossi (1)')).dispatch('click');
  assert.ok(!texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'hiding the first hides only its blocks');
  assert.ok(texts(mount, 'strong').some((text) => /^barba\b/i.test(text)), 'the second human stays');
  const options = mount.querySelector('select[name="teamMemberId"]').findAll('option')
    .map((node) => node.textContent);
  assert.ok(options.includes('Rossi (1)') && options.includes('Rossi (2)'), 'the choice names both humans distinctly');
  choosePerson(mount, 'a2');
  await pickCustomerByName(mount, 'Ada');
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  const form = byName();
  form.serviceKey.value = 'taglio';
  form.price.value = '45.00';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'a2', 'the claim books the chosen human, not the first');
});

// backlog:df55cf25 (review P2 on #549): a partially-listed hide survives the
// next reload, and the week is requested for every subject of each listed
// person — never the filter subset only.
test('a hidden partially-listed person stays hidden after a reload', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  let releaseMembers = () => {};
  const membersGate = new Promise((resolve) => { releaseMembers = resolve; });
  const base = stubClient({ week: DAN_WEEK, memberships: DAN_MEMBERS });
  const client = {
    ...base,
    async request(path, options) {
      if (path === '/api/spine/memberships') {
        await membersGate;
        return { items: DAN_MEMBERS };
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  assert.ok(filter, 'the typed filter stays while the roster is unread');
  filter.value = 'github|1';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  releaseMembers();
  for (let round = 0; round < 6; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(teamToggles(mount).length, 1, 'Dan is one row');
  teamToggles(mount).find((node) => node.textContent.includes('Dan')).dispatch('click');
  assert.ok(!texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the person blocks disappear');
  clickButton(mount, 'Oggi');
  for (let round = 0; round < 6; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const weekCalls = client.calls.filter((call) => String(call.path).startsWith('/api/appointments/team-week'));
  const last = decodeURIComponent(String(weekCalls[weekCalls.length - 1]?.path ?? ''));
  assert.ok(last.includes('github|1') && last.includes('google|2'), 'the reload asks for every subject of the listed person');
  assert.ok(!texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the named identity stays hidden');
  assert.ok(!texts(mount, 'strong').some((text) => /^barba\b/i.test(text)), 'the sibling identity stays hidden too');
  assert.equal(teamToggles(mount).find((node) => node.textContent.includes('Dan')).getAttribute('aria-pressed'), 'false');
});

// backlog:810ed0bf (narrowing backlog:df55cf25 review P2 on #549): the
// manual person menu shows one row per PERSON — Dan's github|1 and google|2
// merge into a single «Dan» row, so the two subjects cannot stay separate
// options (owner P1 acceptance, verifier-failed AC-2). Booking a person
// books the row's primary identity — the named subject when the filter
// names it, else the first subject — and the claim carries that single
// subject. Nothing offered is remapped: the menu offers the person, the
// claim books the person's primary.
test('one row per person books the row primary identity', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    week: DAN_WEEK,
    memberships: DAN_MEMBERS,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const person = mount.querySelector('select[name="teamMemberId"]');
  assert.ok(person, 'the known team paints a choice');
  const options = person.findAll('option');
  const values = options.map((node) => node.getAttribute('value'));
  assert.equal(values.length, 2, 'placeholder plus exactly one row per person');
  assert.ok(values.includes('github|1'), 'the row rides the primary identity');
  assert.ok(!values.includes('google|2'), 'the secondary identity is not a separate option');
  const labels = options.map((node) => node.textContent);
  assert.ok(!labels.some((label) => label.includes('|')), 'no technical id paints in the menu');
  assert.ok(labels.some((label) => label.includes('Dan')), 'the row reads the profile name');
  choosePerson(mount, 'github|1');
  assert.equal(mount.querySelector('select[name="teamMemberId"]').value, 'github|1', 'the kept choice is the person row');
  await pickCustomerByName(mount, 'Ada');
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  const form = byName();
  form.serviceKey.value = 'taglio';
  form.price.value = '45.00';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'github|1', 'the claim books the person primary');
});

// backlog:df55cf25 (review P2 on #549): the manual fallback field never
// paints a raw pipe id — a draft outsider keeps the visible field empty
// while its identity rides in state for the claim only.
test('a pipe outsider draft keeps an empty visible field and books exact', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'github|48571113',
    serviceKey: 'taglio',
    startsAt: '2026-10-22T16:00:00.000Z',
    endsAt: '2026-10-22T16:30:00.000Z',
  };
  const client = stubClient({
    phrase: draft,
    slots: [],
    memberships: [{ subject: 'sara', role: 'member' }],
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  mount.querySelector('textarea[name="phrase"]').value = 'fissa con github|48571113';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(mount.querySelector('select[name="teamMemberId"]'), null, 'an outsider is not forced into the choice');
  const field = mount.findAll('input').find((node) => node.getAttribute('name') === 'teamMemberId');
  assert.ok(field, 'the typed field keeps the drafted person');
  assert.equal(field.value, '', 'no technical subject id paints on screen');
  const painted = texts(mount, 'button').join('\n') + texts(mount, 'span').join('\n') + texts(mount, 'p').join('\n');
  assert.ok(!painted.includes('github|48571113'), 'no technical subject id on screen');
  await pickCustomerByName(mount, 'Ada');
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  const form = byName();
  form.serviceKey.value = 'taglio';
  form.price.value = '45.00';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'github|48571113', 'the claim still books the exact drafted identity');
});

// A roster nobody has to type still filters: hiding a roster member hides
// their blocks with no reload, like the named path does.
test('the roster week filters on toggle with no reload', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    week: WEEK_TWO,
    memberships: [
      { subject: 'marco', role: 'operator' },
      { subject: 'sara', role: 'owner' },
    ],
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(texts(mount, 'strong').some((text) => /^piega\b/i.test(text)), 'both roster weeks paint');
  const callsBefore = client.calls.length;
  teamToggles(mount).find((node) => node.textContent.includes('Sara')).dispatch('click');
  assert.equal(client.calls.length, callsBefore, 'filtering needs no reload');
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the active member stays');
  assert.ok(!texts(mount, 'strong').some((text) => /^piega\b/i.test(text)), 'the deselected roster member disappears');
});

// Without a connected calendar the week panel says how to connect it, with
// a way into Profilo — never a silent empty week (backlog:0533362e8efe).
test('a disconnected calendar shows the Profilo way in the week panel', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const seen = [];
  const client = stubClient({
    week: WEEK_TWO,
    memberships: [{ subject: 'marco', role: 'operator' }],
    profile: {
      member: { name: 'Guido', email: 'guido', role: null },
      connections: {
        available: true,
        reason: null,
        items: [
          { connector: 'calendar', status: 'disconnected', account: null },
          { connector: 'gmail', status: 'disconnected', account: null },
        ],
      },
    },
  });
  const view = createCalendarioView({ searchDelayMs: 0,
    doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z'),
    navigate: (hash) => { seen.push(hash); },
  });
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const body = texts(mount, 'p').join('\n');
  assert.ok(body.includes('non è collegato'), 'the panel names the missing connection');
  assert.ok(body.includes('Profilo'), 'the panel points at Profilo');
  const go = mount.findAll('button').find((node) => node.textContent.includes('Vai al Profilo'));
  assert.ok(go, 'a way into Profilo paints');
  go.dispatch('click');
  assert.deepEqual(seen, ['#/profilo'], 'the way lands on Profilo');
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the local week still paints under the notice');
});

// A connected calendar shows no connect notice: the week is the whole story.
test('a connected calendar shows no connect notice', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    week: WEEK_TWO,
    memberships: [{ subject: 'marco', role: 'operator' }],
    profile: {
      member: { name: 'Guido', email: 'guido', role: null },
      connections: {
        available: true,
        reason: null,
        items: [{ connector: 'calendar', status: 'connected', account: 'guido@palestra.example' }],
      },
    },
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const body = texts(mount, 'p').join('\n');
  assert.ok(!body.includes('non è collegato'), 'no connect notice when connected');
  assert.ok(!mount.findAll('button').some((node) => node.textContent.includes('Vai al Profilo')), 'no Profilo detour when connected');
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the week paints');
});

// An unreadable profile stays silent: unknown is not "not connected", so no
// notice cries wolf about a link the operator may already have.
test('an unreadable profile keeps the old week with no notice', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ week: WEEK_TWO });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const body = texts(mount, 'p').join('\n');
  assert.ok(!body.includes('non è collegato'), 'no notice on an unknown connection');
  assert.ok(texts(mount, 'strong').some((text) => /^taglio\b/i.test(text)), 'the typed week still paints');
});

// A refused member list keeps the opaque named toggles: no error where the
// week should be, no invented roster, no technical codes.
test('a refused member list keeps the opaque toggles with no error', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const refused = new Error('forbidden');
  refused.code = 'SPINE_MEMBERSHIP_FORBIDDEN';
  refused.status = 403;
  const client = stubClient({ week: WEEK_TWO, membershipsError: refused });
  const warned = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warned.push(args.map(String).join(' ')); };
  try {
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warned.length, 0, 'an expected refusal stays silent');
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco, sara';
  clickButton(mount, 'Mostra settimana');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(teamToggles(mount).length, 2, 'opaque toggles stay');
  assert.ok(!teamToggles(mount).some((node) => node.textContent.includes('Operatore')), 'no role without a list');
  const body = texts(mount, 'p').join('\n') + texts(mount, 'strong').join('\n');
  for (const banned of ['NOT_FOUND', 'non composto', 'SPINE_', '403', 'undefined']) {
    assert.ok(!body.includes(banned), `no technical residue in the Team card: ${banned}`);
  }
});

// A member list that resolves and then fails must not leave a stale
// roster on screen. With nobody named no week reload repaints, so a
// refused second read would keep showing the previous rows and their
// Italian roles unless the failure path repaints the fallback itself.
test('a failed member-list reload repaints the fallback, never a stale roster', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  let refused = false;
  const client = {
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if (path === '/api/spine/memberships') {
        if (refused) {
          const forbidden = new Error('forbidden');
          forbidden.code = 'SPINE_MEMBERSHIP_FORBIDDEN';
          forbidden.status = 403;
          throw forbidden;
        }
        return { items: [{ subject: 'marco', role: 'operator' }, { subject: 'sara', role: 'owner' }] };
      }
      if (path.startsWith('/api/appointments/team-week')) return WEEK_TWO;
      throw new Error(`unexpected path ${path}`);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(teamToggles(mount).length, 2, 'two roster toggles while the list resolves');
  assert.ok(teamToggles(mount).some((node) => node.textContent.includes('Marco')), 'the person paints while the list resolves');
  refused = true;
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(teamToggles(mount).length, 0, 'no toggles without names or a list');
  assert.ok(!teamToggles(mount).some((node) => node.textContent.includes('marco')), 'no stale person without a list');
  assert.ok(
    texts(mount, 'p').some((text) => text.includes('Nomina le persone')),
    'the honest prompt is back instead of the stale roster',
  );
  const body = texts(mount, 'p').join('\n') + texts(mount, 'strong').join('\n');
  for (const banned of ['NOT_FOUND', 'non composto', 'SPINE_', '403', 'undefined']) {
    assert.ok(!body.includes(banned), `no technical residue in the Team card: ${banned}`);
  }
});

// An unexpected member-list failure is logged with the space, never the
// message or personal data — the same rule as the profile read.
test('an unexpected member-list failure is logged with the space, never the message', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const fault = new Error('boom token=secret-payload');
  fault.status = 500;
  const client = stubClient({ week: WEEK_TWO, membershipsError: fault });
  const warned = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warned.push(args.map(String).join(' ')); };
  try {
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warned.length, 1, 'one diagnostic line for the unexpected fault');
  assert.ok(warned[0].startsWith('bo-calendario members unreadable:'), 'sanitized cause, not the message');
  assert.ok(!warned[0].includes('secret-payload'), 'no personal data in the log');
  assert.ok(warned[0].includes('spaceId='), 'the space rides along for diagnosis');
  assert.equal(teamToggles(mount).length, 0, 'the card still falls back to the honest prompt');
});

// BO-F6-11 fetta 7 (specs/calendario.md C12): the «Prenotazione online»
// card carries the prototype title and fixed line. No link source exists in
// the package or the server (bookFromLink books from a token but nothing
// issues or publishes accordo.dev/p/<slug> to /bo, and the space id is
// opaque), so no URL is guessed and no Copia paints with nothing to copy.
test('the booking card paints the prototype texts with no invented link', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(texts(mount, 'h2').includes('Prenotazione online'), 'C12: the booking card paints');
  const paragraphs = texts(mount, 'p').join('\n');
  assert.ok(
    paragraphs.includes('I clienti vedono solo gli slot liberi del team. Ogni prenotazione finisce nella loro scheda.'),
    'C12: the fixed line is the prototype sentence',
  );
  assert.ok(paragraphs.includes('Il link pubblico non è configurato per questo spazio.'), 'honest empty state, no codes');
  assert.ok(!mount.findAll('button').some((node) => node.textContent === 'Copia'), 'no Copia with nothing to copy');
  assert.ok(!paragraphs.includes('accordo.dev'), 'no invented booking URL');
  for (const banned of ['NOT_FOUND', 'non composto', '404', 'undefined']) {
    assert.ok(!paragraphs.includes(banned), `no technical residue in the booking card: ${banned}`);
  }
});

// BO-F6-11 fetta 9 (backlog:5fbebe8559e9): the manual person is a choice
// among the known team while the filter names someone — a design-system
// select, never a typed opaque id.
test('the manual person is a choice from the known team', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    memberships: [
      { subject: 'marco', role: 'owner' },
      { subject: 'sara', role: 'member' },
    ],
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  // The roster auto-fills the week: marco and sara are the known team with
  // no typing (backlog:0533362e).
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  const person = mount.querySelector('select[name="teamMemberId"]');
  assert.ok(person, 'the known team paints a choice, not a text field');
  assert.ok(!byName().teamMemberId, 'no opaque id to type while the team is known');
  const labels = person.findAll('option').map((node) => node.textContent);
  assert.ok(labels.some((label) => label.includes('Marco')), 'marco is offered');
  assert.ok(labels.some((label) => label.includes('Sara')), 'sara is offered as Sara');
  assert.equal(person.value, '', 'nobody is preselected: an empty choice books nothing');
  await pickCustomerByName(mount, 'Ada');
  choosePerson(mount, 'sara');
  const form = byName();
  form.serviceKey.value = 'taglio';
  form.price.value = '45.00';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'sara', 'the claim carries the chosen person');
});

// Fetta 9: with nobody known the plain person field stays, so the operator
// can still book while the roster is unread.
test('no known team keeps the plain person field', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mount.querySelector('select[name="teamMemberId"]'), null, 'no choice from nobody');
  const field = mount.findAll('input').find((node) => node.getAttribute('name') === 'teamMemberId');
  assert.ok(field, 'the plain field stays as the honest fallback');
  assert.equal(field.getAttribute('placeholder'), 'Persona del team');
  await pickCustomerByName(mount, 'Ada');
  choosePerson(mount, 'marco');
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  const form = byName();
  form.serviceKey.value = 'taglio';
  form.price.value = '45.00';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'marco');
});

// Fetta 9, superseded after #735 (production 10/11, supervisor): a phrase
// draft naming someone outside the read team roster never prefills
// «Persona del team» — the choice stays among the team, empty, and the card
// says the person is unknown (backlog:a16726b5ea76 follow-up: never
// «non è nel team» for a name the team does not hold).
test('a draft outsider leaves the team choice empty', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    serviceKey: 'taglio',
    startsAt: '2026-10-22T16:00:00.000Z',
    endsAt: '2026-10-22T16:30:00.000Z',
  };
  const client = stubClient({ phrase: draft, slots: [], memberships: [{ subject: 'sara', role: 'member' }] });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  // The roster auto-fills the known team, so the person starts as a choice.
  assert.ok(mount.querySelector('select[name="teamMemberId"]'), 'the known team starts as a choice');
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const choice = mount.querySelector('select[name="teamMemberId"]');
  assert.ok(choice, 'the person stays a choice among the team');
  assert.equal(choice.value, '', 'the outsider name never fills it');
  assert.ok(mount.textContent.includes('Dalla frase non capisco la persona'), 'the card says the person is unknown');
});

// Fetta 10 (P2 di #481) protected the drafted outsider from a select that
// cleared it. Superseded after #735 (production 10/11, supervisor): with the
// team roster read, a name outside it never replaces the person the operator
// already chose — the choice stays and the claim books it.
test('a previous known choice stays over a draft outsider', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = {
    teamMemberId: 'marco',
    serviceKey: 'taglio',
    startsAt: '2026-10-22T16:00:00.000Z',
    endsAt: '2026-10-22T16:30:00.000Z',
  };
  const client = stubClient({
    phrase: draft,
    slots: [],
    memberships: [{ subject: 'sara', role: 'member' }],
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(mount.querySelector('select[name="teamMemberId"]'), 'the known team starts as a choice');
  choosePerson(mount, 'sara');
  await pickCustomerByName(mount, 'Ada');
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const choice = mount.querySelector('select[name="teamMemberId"]');
  assert.ok(choice, 'the person stays a choice among the team');
  assert.equal(choice.value, 'sara', 'the operator choice stays');
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  const form = byName();
  form.serviceKey.value = 'taglio';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'sara', 'the claim books the chosen person, never the outsider name');
});

// Fetta 9 (C22): the service label names no technical concept.
test('the service field carries no listino jargon', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const service = mount.findAll('input').find((node) => node.getAttribute('name') === 'serviceKey');
  assert.ok(service, 'the service field paints');
  assert.equal(service.getAttribute('placeholder'), 'Servizio');
  const screen = mount.textContent;
  assert.ok(!screen.includes('chiave listino'), 'no technical concept reaches the operator');
});

// Voce 714433c2: «Nuovo appuntamento» from the scheda cliente takes the
// one-time pick on render — the manual form opens with the customer chosen,
// and the pick is consumed so a later visit starts unpicked.
test('a stashed appointment pick opens the manual form with the customer', async () => {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
  storage.setItem('accordo.bo.customer-pick.appointment', JSON.stringify({
    resource: 'contact', id: 'c1', name: 'Guido Presti',
  }));
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), storage, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const picked = mount.findAll('p').find((node) => node.getAttribute('data-role') === 'customer-pick');
  assert.equal(picked?.textContent, 'Guido Presti', 'the manual form starts with the picked customer named');
  assert.equal(storage.getItem('accordo.bo.customer-pick.appointment'), null,
    'the pick is read once, never kept');
  // Without a pick the form stays closed with the name search, never a ghost.
  const plain = createMount();
  const plainView = createCalendarioView({ searchDelayMs: 0,
    doc: createFakeDocument(), mount: plain, client: stubClient(), storage,
    now: () => new Date('2026-10-23T06:00:00Z'),
  });
  await plainView.render();
  assert.ok(!plain.findAll('p').some((node) => node.getAttribute('data-role') === 'customer-pick'), 'no pick, no named customer');
  assert.ok(!plain.textContent.includes('Guido Presti'), 'no pick, no named customer');
});

// Supervisor design pass (Dan 03/11): press-and-drag on an empty part of a
// day chooses the slot in half hours and opens Nuovo appuntamento beside it,
// already filled with day, start and end; × closes it.
test('dragging on a day column chooses the slot and opens the filled form beside it', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  for (let round = 0; round < 3; round += 1) await new Promise((resolve) => setImmediate(resolve));
  const days = () => mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'));
  const col = days()[2];
  // 36 quarter-hour rows over 360 px: 10 px each, from 09:00.
  col.getBoundingClientRect = () => ({ top: 0, left: 0, right: 200, bottom: 360, height: 360, width: 200 });
  col.dispatch('pointerdown', { button: 0, clientY: 85, target: col, preventDefault() {} }); // 11:00
  col.dispatch('pointermove', { clientY: 135, target: col }); // 12:15 → 11:00–12:30
  col.dispatch('pointerup', { target: col });
  const pick = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'slot-pick');
  assert.ok(pick, 'the chosen slot stays painted on the grid');
  assert.equal(pick.textContent, '11:00–12:30');
  const visiblePop = () => mount.findAll('div').find((node) => node.getAttribute('data-role') === 'manual-pop' && node.getAttribute('hidden') === null);
  const pop = visiblePop();
  assert.ok(pop, 'the form opens beside the slot');
  assert.equal(pop.getAttribute('data-anchor'), 'slot');
  const value = (name) => mount.findAll('input').find((node) => node.getAttribute('name') === name)?.value;
  assert.equal(value('date'), '2026-10-21');
  assert.equal(value('start'), '11:00');
  assert.equal(value('end'), '12:30');
  pop.findAll('button').find((node) => node.getAttribute('aria-label') === 'Chiudi').dispatch('click');
  assert.equal(visiblePop(), undefined, '× closes the form');
});

test('a plain click on an empty slot is half an hour', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  for (let round = 0; round < 3; round += 1) await new Promise((resolve) => setImmediate(resolve));
  const col = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'))[0];
  col.getBoundingClientRect = () => ({ top: 0, left: 0, right: 200, bottom: 360, height: 360, width: 200 });
  col.dispatch('pointerdown', { button: 0, clientY: 305, target: col, preventDefault() {} }); // 16:30
  col.dispatch('pointerup', { target: col });
  const pick = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'slot-pick');
  assert.equal(pick?.textContent, '16:30–17:00');
});

// backlog:d7c78e9cdf53 (B5, real phone): on the stacked phone week the
// grid lets the browser pan (styles.css lifts touch-action there), so a
// finger has two outcomes. A tap — touch pointerdown then pointerup on an
// empty slot, no move — opens the filled 30-minute form; a swipe makes the
// browser take the gesture (pointercancel) and nothing opens.
async function phoneWeek() {
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc: createFakeDocument(), mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  mount.findAll('input').find((node) => node.getAttribute('name') === 'members').value = 'marco';
  clickButton(mount, 'Mostra settimana');
  for (let round = 0; round < 3; round += 1) await new Promise((resolve) => setImmediate(resolve));
  const col = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(' ').includes('cal-day'))[1];
  col.getBoundingClientRect = () => ({ top: 0, left: 0, right: 366, bottom: 360, height: 360, width: 366 });
  const hasPop = () => mount.findAll('div').some((node) => node.getAttribute('data-role') === 'manual-pop' && node.getAttribute('hidden') === null);
  const pick = () => mount.findAll('div').find((node) => node.getAttribute('data-role') === 'slot-pick');
  return { mount, col, hasPop, pick };
}

test('phone: a tap on an empty slot opens the 30-minute form, no drag needed', async () => {
  const { mount, col, hasPop, pick } = await phoneWeek();
  col.dispatch('pointerdown', { button: 0, pointerType: 'touch', pointerId: 7, clientY: 45, target: col, preventDefault() {} }); // 10:00
  col.dispatch('pointerup', { pointerType: 'touch', pointerId: 7, target: col });
  assert.equal(pick()?.textContent, '10:00–10:30', 'the tapped half hour is chosen');
  assert.ok(hasPop(), 'the Nuovo appuntamento form opens');
  const value = (name) => mount.findAll('input').find((node) => node.getAttribute('name') === name)?.value;
  assert.equal(value('date'), '2026-10-20');
  assert.equal(value('start'), '10:00');
  assert.equal(value('end'), '10:30');
});

test('phone: a swipe over the grid (pointercancel) opens nothing and leaves no pick', async () => {
  const { col, hasPop, pick } = await phoneWeek();
  col.dispatch('pointerdown', { button: 0, pointerType: 'touch', pointerId: 8, clientY: 45, target: col, preventDefault() {} });
  col.dispatch('pointercancel', { pointerType: 'touch', pointerId: 8, target: col });
  col.dispatch('pointerup', { pointerType: 'touch', pointerId: 8, target: col });
  assert.equal(pick(), undefined, 'no slot stays chosen');
  assert.ok(!hasPop(), 'no form opens');
  // (The live drag block leaves via Element.remove(), which the fake DOM
  // lacks; the cancel itself is what this test pins: no pick, no form.)
});

// backlog:49bd3657b0f8: the view keeps the typed phrase in module state
// across re-renders, so after the shell routes away the DOM check would
// read a clean page while the draft survives. Leaving mirrors it into the
// bundle watch: the reload waits behind the notice instead of losing it.
test('leaving Calendario with a typed phrase keeps a draft mark, so the bundle watch waits', async () => {
  resetVersionWatchState();
  try {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    const field = mount.querySelector('textarea[name="phrase"]');
    assert.ok(field, 'the phrase field renders');
    field.value = 'trova 45 minuti con marco';
    field.dispatch('input');
    view.invalidate();
    assert.equal(hasUnsavedWork(createFakeDocument()), true, 'the retained phrase defers the reload on a clean screen');
  } finally {
    resetVersionWatchState();
  }
});

test('clearing the phrase clears the draft mark, so the bundle reloads', async () => {
  resetVersionWatchState();
  try {
    const doc = createFakeDocument();
    const mount = createMount();
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    const field = mount.querySelector('textarea[name="phrase"]');
    assert.ok(field, 'the phrase field renders');
    field.value = 'trova 45 minuti con marco';
    field.dispatch('input');
    field.value = '';
    field.dispatch('input');
    view.invalidate();
    assert.equal(hasUnsavedWork(createFakeDocument()), false, 'no draft, no wait');
  } finally {
    resetVersionWatchState();
  }
});

test('the auto-filled roster is not operator text: leaving with it alone sets no mark', async () => {
  resetVersionWatchState();
  try {
    const doc = createFakeDocument();
    const mount = createMount();
    const client = stubClient({ memberships: [{ subject: 'marco' }] });
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    for (let round = 0; round < 4; round += 1) await new Promise((resolve) => setImmediate(resolve));
    view.invalidate();
    assert.equal(hasUnsavedWork(createFakeDocument()), false, 'an auto-filled roster never pins the notice');
  } finally {
    resetVersionWatchState();
  }
});

test('draftMinutes prefers the pair, then the stated duration, then 30 (backlog:d1e4d90e)', () => {
  assert.equal(
    draftMinutes({ startsAt: '2026-10-22T08:00:00.000Z', endsAt: '2026-10-22T08:45:00.000Z' }),
    45,
  );
  assert.equal(draftMinutes({ durationMinutes: 45 }), 45, 'a 45 minuti sentence without a time searches 45');
  assert.equal(draftMinutes({ durationMinutes: 7 }), 30, 'an unacceptable duration falls back');
  assert.equal(draftMinutes({}), 30);
  assert.equal(draftMinutes(null), 30);
});

test('resolveDraftMemberIds maps a drafted name to booking identities (backlog:d1e4d90e)', () => {
  const members = [
    { subject: 'coach-guido', displayName: 'Marco', email: 'guido@example.com' },
    { subject: 'google|g1', displayName: 'Marco', email: 'guido@example.com' },
    { subject: 'coach-sara', displayName: 'Sara', email: 'sara@example.com' },
  ];
  assert.deepEqual(resolveDraftMemberIds('coach-sara', [], members), ['coach-sara'], 'exact identity wins');
  assert.deepEqual(
    resolveDraftMemberIds('marco', [], members),
    ['coach-guido', 'google|g1'],
    'one human across subjects resolves to every identity',
  );
  assert.deepEqual(resolveDraftMemberIds('MARCO ', [], members), ['coach-guido', 'google|g1'], 'case and spaces ignored');
  const homonyms = [
    { subject: 'a1', displayName: 'Marco' },
    { subject: 'a2', displayName: 'Marco' },
  ];
  assert.deepEqual(
    resolveDraftMemberIds('Marco', [], homonyms),
    ['a1', 'a2'],
    'rows sharing the visible name are searched together (backlog:a16726b5ea76 follow-up)',
  );
  assert.deepEqual(resolveDraftMemberIds('sconosciuto', [], members), [], 'strangers keep the outsider path');
  assert.deepEqual(resolveDraftMemberIds('', [], members), [], 'empty drafts nothing');
});

test('resolveDraftMemberIds strips the painted ordinal and reads the label (backlog:a16726b5ea76)', () => {
  const solo = [{ subject: 'coach-rossi', displayName: 'Marco Rossi' }];
  assert.deepEqual(
    resolveDraftMemberIds('Marco Rossi (2)', [], solo),
    ['coach-rossi'],
    'painted ordinal is not the name',
  );
  const labelOnly = [{ subject: 'marco-rossi' }];
  assert.deepEqual(
    resolveDraftMemberIds('MARCO ROSSI', [], labelOnly),
    ['marco-rossi'],
    'label base matches across cases',
  );
  const homonyms = [
    { subject: 'a1', displayName: 'Marco' },
    { subject: 'a2', displayName: 'Marco' },
  ];
  assert.deepEqual(
    resolveDraftMemberIds('Marco (1)', [], homonyms),
    ['a1', 'a2'],
    'the painted ordinal is not the name: both rows sharing it are searched (backlog:a16726b5ea76 follow-up)',
  );
  assert.deepEqual(resolveDraftMemberIds(' (2)', [], solo), [], 'an ordinal alone drafts nothing');
});

test('resolveDraftMemberIds review #1017 giro 1: literal (N), strict strip, no fallback (backlog:a16726b5ea76)', () => {
  const literal = [
    { subject: 'a', displayName: 'Marco Rossi' },
    { subject: 'b', displayName: 'Marco Rossi (2)' },
  ];
  assert.deepEqual(
    resolveDraftMemberIds('Marco Rossi', [], literal),
    ['a'],
    'a real name wins before stripping',
  );
  assert.deepEqual(
    resolveDraftMemberIds('Marco Rossi (2)', [], literal),
    ['b'],
    'a literal (N) name still finds its own row',
  );
  const solo = [{ subject: 'coach-marco', displayName: 'Marco' }];
  assert.deepEqual(resolveDraftMemberIds('Marco(2)', [], solo), [], 'no space is not the painted ordinal');
  assert.deepEqual(resolveDraftMemberIds('Marco  (2)', [], solo), [], 'two spaces are not the painted ordinal');
  const technical = [{ subject: 'google|x1' }];
  assert.deepEqual(
    resolveDraftMemberIds('Membro del team', [], technical),
    [],
    'the generic fallback names nobody',
  );
  assert.deepEqual(
    resolveDraftMemberIds('membro del team (1)', [], [...technical, { subject: 'google|x2' }]),
    [],
    'a numbered fallback names nobody either',
  );
});

// backlog:d1e4d90e — the server answers per booking identity, so one human
// with two identities needs the intersection: a step held under coach-guido
// must not be offered as free under google|g1.
test('personFreeSlots offers a step only when every identity reports it free', () => {
  const step = { startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' };
  const other = { startsAt: '2026-10-22T17:00:00.000Z', endsAt: '2026-10-22T17:30:00.000Z' };
  const held = [
    { teamMemberId: 'coach-guido', slots: [other] },
    { teamMemberId: 'google|g1', slots: [step, other] },
  ];
  assert.deepEqual(
    personFreeSlots(held, ['coach-guido', 'google|g1'], 'coach-guido'),
    [{ ...other, teamMemberId: 'coach-guido' }],
    'the step held under one identity is not offered under the other',
  );
  const free = [
    { teamMemberId: 'coach-guido', slots: [step, other] },
    { teamMemberId: 'google|g1', slots: [step, other] },
  ];
  assert.deepEqual(
    personFreeSlots(free, ['coach-guido', 'google|g1'], 'coach-guido'),
    [
      { ...step, teamMemberId: 'coach-guido' },
      { ...other, teamMemberId: 'coach-guido' },
    ],
    'free under both means offered once, booked on the drafted identity',
  );
  assert.deepEqual(
    personFreeSlots(free, ['coach-guido', 'google|g1'], 'Marco'),
    [
      { ...step, teamMemberId: 'coach-guido' },
      { ...other, teamMemberId: 'coach-guido' },
    ],
    'a name match books the first searched identity, deterministically',
  );
  assert.deepEqual(
    personFreeSlots([{ teamMemberId: 'coach-guido', slots: [step] }], ['coach-guido', 'google|g1'], 'coach-guido'),
    [],
    'a searched identity with no answer group proves nothing: fail closed',
  );
  assert.deepEqual(
    personFreeSlots([{ teamMemberId: 'marco', slots: [step, { startsAt: '', endsAt: '' }] }], ['marco'], 'marco'),
    [{ ...step, teamMemberId: 'marco' }],
    'a single identity keeps the plain union, corrupt rows dropped',
  );
  assert.deepEqual(personFreeSlots('nope', ['marco'], 'marco'), [], 'non-lists stay empty');
});

test('a phrase step held under one identity is never proposed under the other', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const step = { startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' };
  const client = stubClient({
    phrase: {
      teamMemberId: 'coach-guido',
      serviceKey: 'taglio',
      startsAt: step.startsAt,
      endsAt: step.endsAt,
    },
    memberships: [
      { subject: 'coach-guido', displayName: 'Marco', email: 'guido@example.com' },
      { subject: 'google|g1', displayName: 'Marco', email: 'guido@example.com' },
    ],
    suggestGroups: [
      { teamMemberId: 'coach-guido', slots: [] },
      { teamMemberId: 'google|g1', slots: [step] },
    ],
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con coach-guido';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const suggest = client.calls.find((call) => call.path.startsWith('/api/appointments/suggest-slots'));
  assert.ok(suggest, 'the phrase feeds a slot search');
  assert.ok(suggest.path.includes('google%7Cg1'), 'every identity the human holds is searched');
  assert.ok(
    texts(mount, 'p').includes('Nessuno slot libero quel giorno, prova con un altro giorno.'),
    'the step held under coach-guido is not offered as free under google|g1',
  );
  assert.equal(mount.querySelector('.cal-slots'), null, 'no proposal rows, only the manual Conferma');
});

test('a phrase step free under every identity is proposed once on the drafted one', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  // backlog:0a57d7b520ef: the identity fixture stays inside the grid (16:00
  // Rome) — out-of-grid steps are never proposed.
  const step = { startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' };
  const client = stubClient({
    phrase: {
      teamMemberId: 'coach-guido',
      serviceKey: 'taglio',
      startsAt: step.startsAt,
      endsAt: step.endsAt,
    },
    memberships: [
      { subject: 'coach-guido', displayName: 'Marco', email: 'guido@example.com' },
      { subject: 'google|g1', displayName: 'Marco', email: 'guido@example.com' },
    ],
    suggestGroups: [
      { teamMemberId: 'coach-guido', slots: [step] },
      { teamMemberId: 'google|g1', slots: [step] },
    ],
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con coach-guido';
  clickButton(mount, 'Trova slot liberi');
  for (let round = 0; round < 7; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const confirms = mount.querySelector('.cal-slots').findAll('button')
    .filter((node) => node.textContent === 'Conferma');
  assert.equal(confirms.length, 1, 'one row for the step free under both identities, never two');
  await pickCustomerByName(mount, 'Ada');
  confirms[0].dispatch('click');
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const booked = client.calls.filter((call) => call.path === '/api/appointments/confirm');
  assert.equal(booked.length, 1, 'Conferma calls confirmBooking');
  assert.equal(payload(booked[0]).teamMemberId, 'coach-guido', 'the booking stays on the drafted identity');
});

test('filterPhraseProposals cuts begun steps and out-of-grid steps (backlog:d1e4d90e, backlog:0a57d7b520ef)', () => {
  const nowMs = Date.parse('2026-11-04T08:00:00.000Z');
  const slots = [
    { startsAt: '2026-11-02T08:00:00.000Z', endsAt: '2026-11-02T08:30:00.000Z' },
    { startsAt: '2026-11-04T05:00:00.000Z', endsAt: '2026-11-04T05:30:00.000Z' },
    { startsAt: '2026-11-04T22:00:00.000Z', endsAt: '2026-11-04T22:30:00.000Z' },
    { startsAt: '2026-11-04T08:00:00.000Z', endsAt: '2026-11-04T08:30:00.000Z' },
    { startsAt: '2026-11-04T09:00:00.000Z', endsAt: '2026-11-04T09:30:00.000Z' },
    { startsAt: 'not-a-time', endsAt: '2026-11-04T09:30:00.000Z' },
  ];
  assert.deepEqual(
    filterPhraseProposals(slots, nowMs).map((slot) => slot.startsAt),
    ['2026-11-04T08:00:00.000Z', '2026-11-04T09:00:00.000Z'],
    'past Monday, corrupt rows and night steps go: only future 09:00–18:00 Rome steps stay',
  );
  assert.deepEqual(filterPhraseProposals('nope', nowMs), [], 'non-lists stay empty');
});

test('rankPhraseProposals puts the painted hours first, night stays behind (backlog:d1e4d90e)', () => {
  // 2026-11-04: Rome is UTC+1, so 02:00Z is night and 08:00Z is 09:00 in Rome.
  const night = { startsAt: '2026-11-04T02:00:00.000Z', endsAt: '2026-11-04T02:30:00.000Z' };
  const morning = { startsAt: '2026-11-04T08:00:00.000Z', endsAt: '2026-11-04T08:30:00.000Z' };
  const evening = { startsAt: '2026-11-04T17:30:00.000Z', endsAt: '2026-11-04T18:00:00.000Z' };
  assert.deepEqual(
    rankPhraseProposals([night, evening, morning]).map((slot) => slot.startsAt),
    [morning.startsAt, night.startsAt, evening.startsAt],
    'day steps first in time order, out-of-hours behind (dropped upstream by filterPhraseProposals), never dropped here',
  );
  assert.deepEqual(rankPhraseProposals([night]), [night], 'a night-only week still proposes honestly');
  assert.deepEqual(rankPhraseProposals('nope'), [], 'non-lists stay empty');
});

// backlog:5fbebe8559e9 — completion like the prototype, plus the production
// defects the Mac session saw on 07/11.

const flushAll = async (n = 8) => {
  for (let round = 0; round < n; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

async function showWeek(mount, members = 'marco') {
  const filter = mount.findAll('input').find((node) => node.getAttribute('name') === 'members');
  filter.value = members;
  clickButton(mount, 'Mostra settimana');
  await flushAll();
}

function eventBlocks(mount) {
  return mount.findAll('button').filter((node) => (node.getAttribute('class') ?? '').split(/\s+/).includes('cal-event'));
}

test('serviceLabel names the catalog product, else the readable key, never the raw slug', () => {
  const names = new Map([['lezione-prova', 'Lezione di prova']]);
  assert.equal(serviceLabel('lezione-prova', names), 'Lezione di prova');
  assert.equal(serviceLabel('LEZIONE-PROVA', names), 'Lezione di prova', 'the listino key compares case-blind');
  assert.equal(serviceLabel('lezione-prova', null), 'Lezione prova', 'no catalog: the key made readable');
  assert.equal(serviceLabel('taglio_donna', new Map()), 'Taglio donna');
  assert.equal(serviceLabel('', names), 'Appuntamento');
  assert.equal(serviceLabel(undefined, names), 'Appuntamento');
});

test('statusWord says a dead booking in Italian, never the raw English status (C14)', () => {
  assert.equal(statusWord('cancelled'), 'annullato');
  assert.equal(statusWord('done'), 'svolto');
  assert.equal(statusWord('no-show'), 'non presentato');
  assert.equal(statusWord('weird'), 'non attivo');
  assert.equal(statusWord('toString'), 'non attivo');
});

test('a block names service and customer like the prototype, never the raw key (defect 07/11)', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const week = {
    ...WEEK,
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        ...WEEK.members[0].appointments[0],
        serviceKey: 'lezione-prova',
        subject: { resource: 'contact', id: 'c7', owner: 'host', ownerPackage: null },
      }],
    }],
  };
  const client = stubClient({
    week,
    catalog: { products: [{ sku: 'lezione-prova', name: 'Lezione di prova' }] },
    profiles: { '/api/customer-data/profile/contact/c7': { identity: { contact: { firstName: 'Mario', lastName: 'Rossi' } } } },
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  const titles = texts(mount, 'strong');
  assert.ok(titles.includes('Lezione di prova · Mario Rossi'), `the block reads service · customer: ${JSON.stringify(titles)}`);
  assert.ok(!mount.textContent.includes('lezione-prova'), 'the raw listino key never paints');
  // One catalog read and one profile read per customer serve every repaint.
  const reads = (prefix) => client.calls.filter((call) => call.path.startsWith(prefix)).length;
  assert.equal(reads('/api/catalog/products'), 1);
  assert.equal(reads('/api/customer-data/profile/contact/c7'), 1);
  eventBlocks(mount)[0].dispatch('click');
  await flushAll();
  assert.equal(reads('/api/customer-data/profile/contact/c7'), 1, 'the detail card reuses the cached name');
  const card = mount.findAll('div').find((node) => node.getAttribute('data-role') === 'event-detail');
  assert.ok(card.textContent.includes('Lezione di prova · Mario Rossi'), 'C6: the card title matches the block');
});

test('without a catalog or a name the block keeps the readable service alone', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const week = {
    ...WEEK,
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        ...WEEK.members[0].appointments[0],
        serviceKey: 'lezione-prova',
        subject: { resource: 'contact', id: 'c8', owner: 'host', ownerPackage: null },
      }],
    }],
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ week }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  assert.ok(texts(mount, 'strong').includes('Lezione prova'), JSON.stringify(texts(mount, 'strong')));
  assert.ok(!texts(mount, 'strong').some((text) => text.includes('c8')), 'a customer id is never a name');
});

test('a draft without a time names the duration, never «? –» (defect 07/11)', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = { teamMemberId: 'Daniele', durationMinutes: 45 };
  const client = stubClient({ phrase: draft, slots: [], suggestGroups: [{ teamMemberId: 'Daniele', slots: [] }] });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con Daniele';
  clickButton(mount, 'Trova slot liberi');
  await flushAll();
  const lines = texts(mount, 'p');
  assert.ok(lines.includes('Bozza: Daniele · 45 minuti'), JSON.stringify(lines));
  assert.ok(!lines.some((text) => text.startsWith('Bozza') && text.includes('?')), 'no question mark stands in for a time');
});

test('dropHeldOverlaps keeps only slots clear of the person own held bookings', () => {
  const week = {
    members: [
      { teamMemberId: 'marco', appointments: [
        { status: 'booked', startsAt: '2026-10-22T08:00:00.000Z', endsAt: '2026-10-22T09:00:00.000Z' },
        { status: 'cancelled', startsAt: '2026-10-22T10:00:00.000Z', endsAt: '2026-10-22T11:00:00.000Z' },
      ] },
      { teamMemberId: 'sara', appointments: [
        { status: 'confirmed', startsAt: '2026-10-22T12:00:00.000Z', endsAt: '2026-10-22T13:00:00.000Z' },
      ] },
    ],
  };
  const slots = [
    { startsAt: '2026-10-22T08:30:00.000Z', endsAt: '2026-10-22T09:15:00.000Z' },
    { startsAt: '2026-10-22T09:00:00.000Z', endsAt: '2026-10-22T09:45:00.000Z' },
    { startsAt: '2026-10-22T10:00:00.000Z', endsAt: '2026-10-22T10:45:00.000Z' },
    { startsAt: '2026-10-22T12:00:00.000Z', endsAt: '2026-10-22T12:45:00.000Z' },
    { startsAt: 'nope', endsAt: '2026-10-22T12:45:00.000Z' },
  ];
  assert.deepEqual(dropHeldOverlaps(slots, week, ['marco']).map((slot) => slot.startsAt), [
    '2026-10-22T09:00:00.000Z', '2026-10-22T10:00:00.000Z', '2026-10-22T12:00:00.000Z',
  ], 'touching is free, a cancelled row frees its time, another person never blocks');
  assert.deepEqual(dropHeldOverlaps(null, week, ['marco']), []);
});

test('a proposal on top of a held booking is never offered (defect 07/11)', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = { teamMemberId: 'marco', durationMinutes: 30 };
  // 16:00Z is the held taglio (18:00 Rome); 14:00Z is free.
  const slots = [
    { startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' },
    { startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' },
  ];
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ phrase: draft, slots }), now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushAll();
  const list = mount.querySelector('.cal-slots');
  assert.ok(list.textContent.includes('gio 22 ott · 16:00–16:30'));
  assert.ok(!list.textContent.includes('18:00'), 'the held 18:00 step is not proposed');
  assert.equal(list.findAll('button').length, 1);
});

test('lanes follow the painted rows: blocks that share a row sit side by side', () => {
  // backlog:7587307d5215: rows are quarter hours, so 10:00–10:45 and
  // 10:45–11:30 Rome touch without sharing a row and stack in one lane;
  // 10:00–10:45 and 10:30–11:00 share the 10:30 row and sit side by side.
  const held = { startsAt: '2026-10-22T08:00:00.000Z', endsAt: '2026-10-22T08:45:00.000Z' };
  const touching = { startsAt: '2026-10-22T08:45:00.000Z', endsAt: '2026-10-22T09:30:00.000Z' };
  const overlapping = { startsAt: '2026-10-22T08:30:00.000Z', endsAt: '2026-10-22T09:00:00.000Z' };
  const later = { startsAt: '2026-10-22T10:00:00.000Z', endsAt: '2026-10-22T10:30:00.000Z' };
  const touch = lanesFor([held, touching]);
  assert.equal(touch.get(held).lane, touch.get(touching).lane, 'touching blocks stack in one lane');
  const overlap = lanesFor([held, overlapping, later]);
  assert.notEqual(overlap.get(held).lane, overlap.get(overlapping).lane, 'blocks sharing a row sit side by side');
  assert.equal(overlap.get(later).lane, 0, 'a block on free rows takes the first lane');
});

test('ghosts never paint over a booking or over each other (defect 07/11)', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = { teamMemberId: 'marco', durationMinutes: 45 };
  // Thursday 22 Oct, Rome = UTC+2: two contiguous 45-minute steps whose
  // painted rows overlap (16:00–16:45 and 16:45–17:30), beside sara's piega
  // at 16:00–16:30 on the same day.
  const slots = [
    { startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:45:00.000Z' },
    { startsAt: '2026-10-22T14:45:00.000Z', endsAt: '2026-10-22T15:30:00.000Z' },
  ];
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ week: WEEK_TWO, phrase: draft, slots }), now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await showWeek(mount, 'marco, sara');
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushAll();
  const ghosts = mount.findAll('button').filter((node) => (node.textContent ?? '').startsWith('✦ Proposta'));
  assert.equal(ghosts.length, 2);
  const piega = eventBlocks(mount).find((node) => /piega/i.test(node.textContent));
  const column = (node) => /grid-column: (\d+)/.exec(node.getAttribute('style') ?? '')?.[1];
  const first = ghosts.find((node) => node.textContent === '✦ Proposta 16:00');
  const second = ghosts.find((node) => node.textContent === '✦ Proposta 16:45');
  // The 16:00 ghost shares its rows with piega (16:00–16:30): it sits
  // beside it. With quarter rows (backlog:7587307d5215) the two contiguous
  // ghosts no longer share a row (16:00–16:45, 16:45–17:30), so the second
  // takes the free first lane under the first, never on top of it.
  assert.notEqual(column(first), column(piega), 'the ghost sits beside the booking');
  const rowsOfNode = (node) => /grid-row: (\d+) \/ span (\d+)/.exec(node.getAttribute('style') ?? '').slice(1).map(Number);
  const [firstRow, firstSpan] = rowsOfNode(first);
  const [secondRow] = rowsOfNode(second);
  assert.ok(column(first) !== column(second) || secondRow >= firstRow + firstSpan, 'the ghosts never paint over each other');
  assert.ok(ghosts.every((node) => !(node.getAttribute('style') ?? '').includes('1 / -1')), 'no ghost spans the whole day');
});

test('C16: a week with zero events keeps days and hours, no technical message', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const empty = { ...WEEK, members: [{ teamMemberId: 'marco', appointments: [] }] };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ week: empty }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  const byClass = (name) => mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(/\s+/).includes(name));
  assert.equal(byClass('cal-day').length, 5);
  assert.equal(byClass('cal-hour').length, 10);
  assert.equal(eventBlocks(mount).length, 0);
  const grid = mount.querySelector('.cal-week');
  assert.doesNotMatch(grid.textContent, /NOT_FOUND|non composto|error|undefined|null/i);
});

test('an empty day carries a compact row with «+ Prenota» for the phone stack', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  const classesOf = (node) => (node.getAttribute('class') ?? '').split(/\s+/);
  const byClass = (name) => mount.findAll('div').filter((node) => classesOf(node).includes(name));
  // WEEK holds Thu (taglio) and Fri (barba): Mon–Wed are empty.
  const compact = byClass('cal-day-compact');
  assert.deepEqual(compact.map((node) => node.getAttribute('data-day')), ['2026-10-19', '2026-10-20', '2026-10-21']);
  assert.ok(compact[0].textContent.includes('lun 19'));
  assert.ok(compact[0].textContent.includes('Nessun appuntamento'));
  // Desktop still paints five timelines; the empty ones carry the marker the
  // phone CSS collapses, the days with blocks never do.
  const days = byClass('cal-day');
  assert.equal(days.length, 5);
  assert.deepEqual(days.map((node) => classesOf(node).includes('is-empty')), [true, true, true, false, false]);
  const book = compact[1].findAll('button').find((node) => node.textContent === '+ Prenota');
  assert.ok(book, 'the compact row books that day');
  book.dispatch('click');
  await flushAll();
  const field = (name) => mount.findAll('input').find((node) => node.getAttribute('name') === name);
  assert.equal(field('date').value, '2026-10-20', '«+ Prenota» opens the form on that day');
  assert.equal(field('start').value, '', 'no hour is invented');
});

// Review #646 (Muse, head 60594fa5).

test('review #646 P2: GRID_START_MINUTES stays exported beside the grid geometry', () => {
  assert.equal(GRID_START_MINUTES, 9 * 60);
});

test('review #646 P1: «+ Prenota» drops the times of an earlier slot', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient(), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  // An earlier pick set Thursday 16:00–16:30 in the form.
  const field = (name) => mount.findAll('input').find((node) => node.getAttribute('name') === name);
  field('date').value = '2026-10-22';
  field('date').dispatch('input');
  field('start').value = '16:00';
  field('start').dispatch('input');
  field('end').value = '16:30';
  field('end').dispatch('input');
  const compact = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(/\s+/).includes('cal-day-compact'));
  compact[1].findAll('button').find((node) => node.textContent === '+ Prenota').dispatch('click');
  await flushAll();
  assert.equal(field('date').value, '2026-10-20', 'the tapped day');
  assert.equal(field('start').value, '', 'never the earlier start');
  assert.equal(field('end').value, '', 'never the earlier end');
});

test('review #646 P1: after a phrase draft filled the form, «+ Prenota» keeps person and service, never its day and hour', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const draft = { teamMemberId: 'marco', serviceKey: 'taglio', startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' };
  const view = createCalendarioView({ searchDelayMs: 0,
    doc, mount, client: stubClient({ phrase: draft, slots: [] }), now: () => new Date('2026-10-21T06:00:00Z'),
  });
  await view.render();
  await showWeek(mount);
  mount.querySelector('textarea[name="phrase"]').value = 'taglio con marco giovedì alle 16';
  clickButton(mount, 'Trova slot liberi');
  await flushAll();
  const field = (name) => mount.findAll('input').find((node) => node.getAttribute('name') === name);
  assert.equal(field('start').value, '16:00', 'the draft filled the form');
  const compact = mount.findAll('div').filter((node) => (node.getAttribute('class') ?? '').split(/\s+/).includes('cal-day-compact'));
  compact[0].findAll('button').find((node) => node.textContent === '+ Prenota').dispatch('click');
  await flushAll();
  assert.equal(field('date').value, '2026-10-19', 'the tapped day wins over the draft day');
  assert.equal(field('start').value, '', 'the draft hour is not carried to another day');
  assert.equal(field('end').value, '');
  assert.equal(field('serviceKey').value, 'taglio', 'the draft service is kept');
});

test('review #646 P2: the held guard reads the searched person, not only the painted week', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const sara = {
    ...WEEK,
    members: [{
      teamMemberId: 'sara',
      appointments: [{ ...WEEK_TWO.members[1].appointments[0] }],
    }],
  };
  const base = stubClient({
    phrase: { teamMemberId: 'sara', durationMinutes: 30 },
    suggestGroups: [{ teamMemberId: 'sara', slots: [
      // 14:00Z is sara's held piega; 13:00Z is free.
      { startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' },
      { startsAt: '2026-10-22T13:00:00.000Z', endsAt: '2026-10-22T13:30:00.000Z' },
    ] }],
  });
  const weeks = [];
  const client = {
    ...base,
    calls: base.calls,
    async request(path, options = {}) {
      if (path.startsWith('/api/appointments/team-week')) {
        weeks.push(path);
        if (path.includes('teamMemberIds=sara')) return sara;
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await showWeek(mount, 'marco');
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con sara';
  clickButton(mount, 'Trova slot liberi');
  await flushAll();
  assert.ok(weeks.some((path) => path.includes('teamMemberIds=sara')), 'the searched person week is read');
  const list = mount.querySelector('.cal-slots');
  assert.ok(list.textContent.includes('gio 22 ott · 15:00–15:30'), list.textContent);
  assert.ok(!list.textContent.includes('16:00–16:30'), 'the step on sara\'s held piega is never offered');
});

// Review #646 round 3 (Muse, head f20a1081).

test('review #646 r3: a day whose only bookings are hidden never reads «Nessun appuntamento»', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  // marco holds Thursday, sara only Wednesday 21 Oct (16:00 Rome).
  const week = {
    ...WEEK_TWO,
    members: [
      WEEK_TWO.members[0],
      { teamMemberId: 'sara', appointments: [{ ...WEEK_TWO.members[1].appointments[0], startsAt: '2026-10-21T14:00:00.000Z', endsAt: '2026-10-21T14:30:00.000Z' }] },
    ],
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ week }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await showWeek(mount, 'marco, sara');
  const compactDays = () => mount.findAll('div')
    .filter((node) => (node.getAttribute('class') ?? '').split(/\s+/).includes('cal-day-compact'))
    .map((node) => node.getAttribute('data-day'));
  assert.ok(!compactDays().includes('2026-10-21'), 'Wednesday holds sara');
  teamToggles(mount).find((node) => node.textContent.includes('Sara')).dispatch('click');
  assert.ok(!texts(mount, 'strong').some((text) => /^piega\b/i.test(text)), 'sara is hidden');
  assert.ok(!compactDays().includes('2026-10-21'), 'a hidden booking still holds its day: no compact «Nessun appuntamento»');
  assert.deepEqual(compactDays(), ['2026-10-19', '2026-10-20', '2026-10-23'], 'truly empty days stay compact');
});

test('review #646 r3: a pager move during the search leaves its answer unpublished', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const base = stubClient({
    phrase: { teamMemberId: 'marco', durationMinutes: 30 },
    slots: [{ startsAt: '2026-10-22T13:00:00.000Z', endsAt: '2026-10-22T13:30:00.000Z' }],
  });
  const client = {
    ...base,
    calls: base.calls,
    async request(path, options = {}) {
      if (path.startsWith('/api/appointments/suggest-slots')) await gate;
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushAll();
  mount.findAll('button').find((node) => node.textContent === '›').dispatch('click');
  await flushAll();
  release();
  await flushAll();
  assert.equal(mount.querySelector('.cal-slots'), null, 'no proposal of the old week lands on the new one');
  assert.ok(!mount.findAll('button').some((node) => (node.textContent ?? '').startsWith('✦ Proposta')), 'no ghost either');
});

// ---- Production verification 07/11 (supervisor/difetti-agenda) ----

const flushMany = async (n = 9) => {
  for (let round = 0; round < n; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};
const manualButton = (mount, label) => mount.querySelector('.cal-manual').findAll('button')
  .find((node) => node.textContent === label);

// e) After «booked» the form read «Bozza pronta: premi Conferma…» and the
// phrase card kept its draft: a booking is a done state.
test('a booked Conferma clears every draft, closes the panel and reloads the week', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    phrase: { teamMemberId: 'marco', serviceKey: 'taglio', startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' },
    slots: [{ startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' }],
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  byName().members.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await flushMany();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco giovedì alle 18';
  clickButton(mount, 'Trova slot liberi');
  await flushMany();
  await pickCustomerByName(mount, 'Ada');
  byName().price.value = '45.00';
  manualButton(mount, 'Proponi').dispatch('click');
  await flushMany();
  assert.ok(mount.textContent.includes('Bozza pronta: premi «Conferma»'), 'propose answers a draft first');
  const weekReads = client.calls.filter((call) => call.path.startsWith('/api/appointments/team-week')).length;
  manualButton(mount, 'Conferma').dispatch('click');
  await flushMany();
  assert.equal(client.calls.filter((call) => call.path === '/api/appointments/confirm').length, 1);
  assert.ok(!mount.textContent.includes('Bozza'), 'no draft line survives the booking');
  // backlog:134f3ed7 — the booked panel closes instead of painting
  // «Prenotato: …»: no done line covers the day column.
  assert.ok(!mount.textContent.includes('Prenotato:'), 'no done line survives the booking');
  assert.equal(mount.findAll('div').filter((node) => node.getAttribute('data-role') === 'manual-pop' && node.getAttribute('hidden') === null).length, 0, 'the panel closes');
  assert.equal(mount.querySelector('.cal-slots'), null, 'the proposals are gone');
  assert.ok(
    client.calls.filter((call) => call.path.startsWith('/api/appointments/team-week')).length > weekReads,
    'the week reloads so the new event paints',
  );
});

// f) A typed service the listino does not know: the pilot answers 400
// BO_APPOINTMENT_SERVICE_REFUSED; the operator read «Riprova più tardi».
test('a service outside the listino is named under the field, never «Riprova più tardi»', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const refused = Object.assign(new Error('Calendar change refused'), { status: 400, code: 'BO_APPOINTMENT_SERVICE_REFUSED' });
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]), failConfirmWith: refused });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'massaggio speciale';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  manualButton(mount, 'Conferma').dispatch('click');
  await flushMany();
  const hint = mount.findAll('small').find((node) => node.getAttribute('data-role') === 'service-error');
  assert.ok(hint, 'the refusal sits under the service field');
  assert.ok(hint.textContent.startsWith('Scegli un servizio dal listino'), hint.textContent);
  assert.equal(byName().serviceKey.getAttribute('aria-invalid'), 'true');
  assert.ok(!mount.textContent.includes('Riprova più tardi'), 'no generic retry for a refusal with a cause');
  assert.ok(!mount.textContent.includes('Calendar change refused'), 'no English server message');
  assert.equal(byName().serviceKey.value, 'massaggio speciale', 'the typed value stays to correct');
});

test('serviceKeyFor sends the listino key for a typed catalog name, the text otherwise', () => {
  const names = new Map([['lezione-prova', 'Lezione prova'], ['taglio', 'Taglio']]);
  assert.equal(serviceKeyFor('Lezione prova', names), 'lezione-prova');
  assert.equal(serviceKeyFor('  taglio ', names), 'taglio');
  assert.equal(serviceKeyFor('Massaggio', names), 'Massaggio', 'an unknown name goes as typed, the server refuses it');
  assert.equal(serviceKeyFor('Taglio', null), 'Taglio', 'no catalog read: unchanged');
  assert.ok(calendarRefusalText({ code: 'VALIDATION_ERROR', details: { field: 'serviceKey' } }).startsWith('Scegli un servizio dal listino'),
    'the framework validation on the field reads the same');
  assert.equal(calendarRefusalText({ code: 'BO_APPOINTMENT_CONFIRM_REFUSED' }), null, 'other refusals keep their generic sentence');
});

// backlog:810ed0bf — the service menu lists the bookable catalog singles:
// the same singles rule the booking worker applies (one active one_time
// component fixing one hour price). Packs, subscriptions, inactive rows
// and bad currencies stay out; the key is the sku, slugified from the
// name when the sku is no key.
test('catalogBookingServices keeps only active one_time singles with key, name and price', () => {
  const single = (overrides = {}) => ({
    active: true, currency: 'EUR',
    components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }],
    ...overrides,
  });
  const out = catalogBookingServices({ products: [
    { active: true, sku: 'taglio', name: 'Taglio', offers: [single()] },
    { active: true, sku: '', name: 'Lezione prova', offers: [single({ components: [{ chargeType: 'one_time', pricingModel: 'flat_fee', flatAmountCents: 1500 }] })] },
    { active: true, sku: 'pack', name: 'Pacchetto 10', offers: [single({ components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 100 }, { chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 200 }] })] },
    { active: false, sku: 'vecchio', name: 'Vecchio', offers: [single()] },
    { active: true, sku: 'novaluta', name: 'No valuta', offers: [single({ currency: 'euro' })] },
    { active: true, sku: 'spento', name: 'Spento', offers: [single({ active: false })] },
    { active: true, sku: 'taglio', name: 'Taglio due', offers: [single()] },
    { active: true, sku: '!!!', name: '!!!', offers: [single()] },
  ] });
  assert.deepEqual(out.map((entry) => entry.key), ['taglio', 'lezione-prova']);
  assert.equal(out[0].name, 'Taglio');
  assert.equal(out[0].priceCents, 4500);
  assert.equal(out[0].currency, 'EUR');
  assert.equal(out[1].priceCents, 1500, 'slugified name carries the flat fee');
  assert.ok(Object.isFrozen(out), 'the menu list is frozen');
});

test('slugifyServiceKey and formatPriceCents shape the menu and the price field', () => {
  assert.equal(slugifyServiceKey('Lezione prova'), 'lezione-prova');
  assert.equal(slugifyServiceKey('  TAGLIO_barba  '), 'taglio-barba');
  assert.equal(slugifyServiceKey('!!!'), '', 'no slug character: no guessed key');
  assert.equal(slugifyServiceKey(null), '');
  assert.equal(formatPriceCents(4500), '45.00');
  assert.equal(formatPriceCents(5), '0.05');
  assert.equal(formatPriceCents(0), '0.00');
  assert.equal(formatPriceCents(-1), null);
  assert.equal(formatPriceCents(1.5), null);
  assert.equal(formatPriceCents('45'), null);
});

// backlog:810ed0bf — three identities of Dan (broker, github, google) with
// different mailboxes are one «Dan» row once the roster carries the
// control-plane person key; without it they group exactly like before.
test('personRows merges one human on the roster person key across mailboxes', () => {
  const members = [
    { subject: 'broker|dan', displayName: 'Dan', email: 'dan-broker@example.com', operatorAccountId: 'op-9' },
    { subject: 'github|48571113', displayName: 'Dan', email: 'dan@example.com', operatorAccountId: 'op-9' },
    { subject: 'google|1049abc', displayName: 'Daniele Pelleri', email: 'dan@gmail.com', operatorAccountId: 'op-9' },
    { subject: 'sara', displayName: 'Sara', email: 'sara@example.com' },
  ];
  const rows = personRows(['broker|dan', 'github|48571113', 'google|1049abc', 'sara'], [], members);
  assert.equal(rows.length, 2, 'three subjects of Dan are one row, plus Sara');
  assert.deepEqual(rows[0].ids, ['broker|dan', 'github|48571113', 'google|1049abc']);
  // The profile name of the person: the full name beats a short one
  // (teamPeople, backlog:3ce220e60c33).
  assert.equal(rows[0].label, 'Daniele Pelleri');
  assert.equal(rows[1].label, 'Sara');
  const noKey = personRows(['broker|dan', 'github|48571113'], [], [
    { subject: 'broker|dan', displayName: 'Dan', email: 'dan-broker@example.com' },
    { subject: 'github|48571113', displayName: 'Dan', email: 'dan@example.com' },
  ]);
  assert.equal(noKey.length, 2, 'without the person key different mailboxes stay two rows');
});

// backlog:810ed0bf — the manual form paints the service as a catalog menu
// (never free text) with the first entry preselected and its price
// prefilled; the team menu holds one row per person.
test('the manual form offers the catalog menu with the default and price prefilled', async () => {
  const catalog = { products: [
    { active: true, sku: 'taglio', name: 'Taglio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }] }] },
    { active: true, sku: '', name: 'Lezione prova', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'flat_fee', flatAmountCents: 1500 }] }] },
  ] };
  const members = [
    { subject: 'broker|dan', displayName: 'Dan', email: 'dan-broker@example.com', operatorAccountId: 'op-9' },
    { subject: 'github|48571113', displayName: 'Dan', email: 'dan@example.com', operatorAccountId: 'op-9' },
    { subject: 'google|1049abc', displayName: 'Daniele Pelleri', email: 'dan@gmail.com', operatorAccountId: 'op-9' },
    { subject: 'sara', displayName: 'Sara', email: 'sara@example.com' },
  ];
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    memberships: members,
    catalog,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany(9);
  const service = mount.querySelector('select[name="serviceKey"]');
  assert.ok(service, 'the service is a menu, never free text');
  const labels = service.findAll('option').map((node) => node.textContent);
  assert.ok(labels.some((text) => text.includes('Taglio')), 'the catalog names paint');
  assert.ok(labels.some((text) => text.includes('Lezione prova')), 'every single paints');
  // backlog:c2f21b5debdd: the prices read as Italian money, never «45.00 €».
  assert.ok(labels.includes('Taglio · 45 €'), labels.join(' | '));
  assert.ok(labels.includes('Lezione prova · 15 €'), labels.join(' | '));
  assert.ok(!labels.some((text) => /\d\.\d{2} €/.test(text)), 'no dotted decimals in the menu');
  // backlog:6e6750ff8163: with two services nothing is preselected — the
  // first catalog entry was a test product on a real listino.
  assert.equal(service.value, '', 'no service preselected');
  assert.equal(service.findAll('option')[0].textContent, 'Scegli il servizio');
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  assert.equal(byName().price.value, '', 'no price before a service is chosen');
  service.value = 'taglio';
  service.dispatch('change');
  assert.equal(byName().price.value, '45.00', 'the price follows the chosen service');
  assert.equal(
    mount.findAll('input').filter((node) => node.getAttribute('name') === 'serviceKey').length,
    0,
    'no free-text service field beside the menu',
  );
  const people = mount.querySelector('select[name="teamMemberId"]').findAll('option')
    .map((node) => node.textContent);
  assert.equal(people.filter((text) => text === 'Daniele Pelleri').length, 1, 'three identities of Dan are one menu row');
  assert.ok(!people.includes('Dan'), 'no second row for another identity of Dan');
  assert.ok(people.includes('Sara'), 'Sara keeps her row');
  // Switching the service follows the price; the claim books menu keys.
  service.value = 'lezione-prova';
  service.dispatch('change');
  assert.equal(byName().price.value, '15.00', 'the price follows the chosen service');
  choosePerson(mount, 'broker|dan');
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await flushMany(4);
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).serviceKey, 'lezione-prova', 'the claim sends the menu key');
  assert.equal(payload(proposes[0]).priceCents, 1500);
  assert.equal(payload(proposes[0]).teamMemberId, 'broker|dan');
});

// P1 11/11 (release 6b886ee, test space 2f07eeb9): the menu keyed services
// by product SKU (pv-0711-b, prova, pt, and the pack price for PT) and the
// pilot worker refused every key. When the server serves its bookable list
// (GET /api/appointments/services, the list its worker books from), the
// menu is exactly that list: its keys, its names, its prices.
const TEST_SPACE_CATALOG = { products: [
  { active: true, sku: 'PV-0711-B', name: 'Prova verifica 07/11 B prodotto', offers: [{ active: true, name: 'Prova verifica 07/11 B prodotto', currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'flat_fee', flatAmountCents: 100 }] }] },
  { active: true, sku: 'PROVA', name: 'Lezione di prova', offers: [{ active: true, name: 'Lezione di prova', currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'flat_fee', flatAmountCents: 1500 }] }] },
  { active: true, sku: 'PT', name: 'Personal Training', offers: [
    { active: true, name: 'Pacchetto 10 PT', currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'flat_fee', flatAmountCents: 35000 }] },
    { active: true, name: 'PT singola', currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4000 }] },
  ] },
] };
const PILOT_SERVICES = { services: [
  { serviceKey: 'prova-verifica-0711-b-prodotto', name: 'Prova verifica 07/11 B prodotto', priceCents: 100, currency: 'EUR' },
  { serviceKey: 'lezione-prova', name: 'Lezione di prova', priceCents: 1500, currency: 'EUR' },
  { serviceKey: 'personal-training', name: 'PT singola', priceCents: 4000, currency: 'EUR' },
] };

test('P1 11/11: the old catalog rule keyed the test space by SKU and priced PT as the pack', () => {
  assert.deepEqual(catalogBookingServices(TEST_SPACE_CATALOG).map((entry) => [entry.key, entry.priceCents]),
    [['pv-0711-b', 100], ['prova', 1500], ['pt', 35000]], 'the keys the worker refused');
});

test('P1 11/11: with a served bookable list the menu and the claim use the worker keys and prices', async () => {
  const base = stubClient({
    memberships: [{ subject: 'sara', displayName: 'Sara', email: 'sara@example.com' }],
    catalog: TEST_SPACE_CATALOG,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path === '/api/appointments/services') {
        base.calls.push({ path, method: 'GET' });
        return PILOT_SERVICES;
      }
      return base.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany(9);
  const service = mount.querySelector('select[name="serviceKey"]');
  assert.deepEqual(service.findAll('option').map((node) => node.getAttribute('value')).filter(Boolean),
    ['prova-verifica-0711-b-prodotto', 'lezione-prova', 'personal-training'], 'the menu is the served list');
  assert.ok(service.findAll('option').some((node) => node.textContent.includes('PT singola')), 'the single, never the pack');
  service.value = 'personal-training';
  service.dispatch('change');
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  assert.equal(byName().price.value, '40.00', 'the price of the single session');
  choosePerson(mount, 'sara');
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await flushMany(4);
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).serviceKey, 'personal-training', 'the key the worker books');
  assert.equal(payload(proposes[0]).priceCents, 4000);
});

test('P1 11/11: a served list that fails never falls back to keys the worker would refuse', async () => {
  const failing = { request: async () => { throw Object.assign(new Error('boom'), { status: 503 }); } };
  await assert.rejects(() => readBookingServices(failing), (error) => error.status === 503);
  const notServed = {
    request: async (path) => {
      if (path === '/api/appointments/services') throw Object.assign(new Error('nf'), { status: 404 });
      return TEST_SPACE_CATALOG;
    },
  };
  assert.deepEqual((await readBookingServices(notServed)).map((entry) => entry.key), ['pv-0711-b', 'prova', 'pt'],
    'without a served list (the framework alone) the catalog rule stays');
});

// Review Muse giro 1 su #805: a served list is the whole truth.
async function servedCalendar(servicesAnswer) {
  const base = stubClient({
    memberships: [{ subject: 'sara', displayName: 'Sara', email: 'sara@example.com' }],
    catalog: TEST_SPACE_CATALOG,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path === '/api/appointments/services') {
        base.calls.push({ path, method: 'GET' });
        if (servicesAnswer instanceof Error) throw servicesAnswer;
        return servicesAnswer;
      }
      return base.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany(9);
  return { mount, client };
}

async function tryPropose(mount, client) {
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  choosePerson(mount, 'sara');
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  clickButton(mount, 'Proponi');
  await flushMany(4);
  return client.calls.filter((call) => call.path === '/api/appointments/propose' || call.path === '/api/appointments/confirm');
}

test('review #805: a served list that fails blocks the service field and books nothing, never SKU free text', async () => {
  const { mount, client } = await servedCalendar(Object.assign(new Error('boom'), { status: 503 }));
  assert.equal(mount.findAll('input').filter((node) => node.getAttribute('name') === 'serviceKey').length, 0, 'no free-text service');
  const service = mount.querySelector('select[name="serviceKey"]');
  assert.equal(service.getAttribute('disabled'), 'disabled', 'the field is blocked');
  assert.ok(mount.textContent.includes('I servizi prenotabili non si sono potuti leggere'), 'and says why');
  assert.deepEqual(await tryPropose(mount, client), [], 'nothing is sent');
});

test('review #805: a served empty list blocks the field with what to do', async () => {
  const { mount, client } = await servedCalendar({ services: [] });
  assert.equal(mount.findAll('input').filter((node) => node.getAttribute('name') === 'serviceKey').length, 0);
  assert.ok(mount.textContent.includes('Nessun servizio prenotabile nel listino'));
  assert.deepEqual(await tryPropose(mount, client), [], 'nothing is sent');
});

test('review #805: with a served list the week titles and the typed-name mapping know only its keys', async () => {
  const { mount } = await servedCalendar(PILOT_SERVICES);
  const service = mount.querySelector('select[name="serviceKey"]');
  const values = service.findAll('option').map((node) => node.getAttribute('value'));
  assert.ok(!values.includes('pt') && !values.includes('prova') && !values.includes('pv-0711-b'), 'no SKU key anywhere in the menu');
  assert.equal(serviceKeyFor('Personal Training', new Map(PILOT_SERVICES.services.map((entry) => [entry.serviceKey, entry.name]))),
    'Personal Training', 'a catalog product name maps to no served key (the presend check stops it)');
  assert.equal(serviceKeyFor('PT singola', new Map(PILOT_SERVICES.services.map((entry) => [entry.serviceKey, entry.name]))),
    'personal-training', 'the served name maps to the served key');
});

// Review Muse giro 2 su #805.
test('review #805 giro 2: a served list that gets no HTTP answer blocks like a 5xx, never SKU keys', async () => {
  const { mount, client } = await servedCalendar(new TypeError('Failed to fetch'));
  assert.equal(mount.querySelector('select[name="serviceKey"]').getAttribute('disabled'), 'disabled');
  assert.ok(mount.textContent.includes('I servizi prenotabili non si sono potuti leggere'));
  assert.ok(!client.calls.some((call) => call.path.startsWith('/api/catalog/products')), 'no catalog guess');
  assert.deepEqual(await tryPropose(mount, client), [], 'nothing is sent');
  const read = await readBookingServicesDetailed({ request: async () => { throw new TypeError('Failed to fetch'); } });
  assert.equal(read.failed, true, 'no HTTP answer is a failure, not «no list here»');
});

test('review #805 giro 2: a space switch reads the new space list and books its keys', async () => {
  const box = { space: 'space-a' };
  const kept = new Map();
  const storage = {
    getItem: (key) => (key === 'accordo.activeSpace' ? box.space : kept.get(key) ?? null),
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: (key) => { kept.delete(key); },
  };
  const lists = {
    'space-a': { services: [{ serviceKey: 'personal-training', name: 'PT singola', priceCents: 4000, currency: 'EUR' }] },
    'space-b': { services: [{ serviceKey: 'taglio', name: 'Taglio', priceCents: 2500, currency: 'EUR' }] },
  };
  const base = stubClient({
    memberships: [{ subject: 'sara', displayName: 'Sara', email: 'sara@example.com' }],
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path === '/api/appointments/services') {
        base.calls.push({ path, method: 'GET', space: box.space });
        return lists[box.space];
      }
      return base.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, storage, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany(9);
  const keysOf = () => mount.querySelector('select[name="serviceKey"]').findAll('option').map((node) => node.getAttribute('value')).filter(Boolean);
  assert.deepEqual(keysOf(), ['personal-training']);
  box.space = 'space-b';
  await view.render();
  await flushMany(9);
  assert.deepEqual(keysOf(), ['taglio'], 'space B lists its own services');
  assert.ok(client.calls.some((call) => call.path === '/api/appointments/services' && call.space === 'space-b'), 'read again for B');
  const sent = await tryPropose(mount, client);
  assert.equal(sent.length, 1, 'a booking in B is not blocked by A\'s list');
  assert.equal(payload(sent[0]).serviceKey, 'taglio');
});

// Review #805 giro 4 P1: a transient served-list failure (503, timeout) is
// never cached — the next submit re-reads the list, so the promised
// «riprova tra poco» can succeed instead of blocking until reload.
test('review #805 giro 4 P1: a transient served-list failure retries on the next submit, never cached', async () => {
  const box = { fail: true };
  const base = stubClient({
    memberships: [{ subject: 'sara', displayName: 'Sara', email: 'sara@example.com' }],
    catalog: TEST_SPACE_CATALOG,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path === '/api/appointments/services') {
        base.calls.push({ path, method: 'GET' });
        if (box.fail) throw Object.assign(new Error('boom'), { status: 503 });
        return PILOT_SERVICES;
      }
      return base.request(path, options);
    },
  };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany(9);
  assert.equal(mount.querySelector('select[name="serviceKey"]').getAttribute('disabled'), 'disabled', 'a failed list blocks the field');
  const servicesReads = () => client.calls.filter((call) => call.path === '/api/appointments/services').length;
  assert.ok(servicesReads() >= 1, 'the list was read');
  const readsBefore = servicesReads();
  box.fail = false;
  choosePerson(mount, 'sara');
  await pickCustomerByName(mount, 'Ada');
  const form = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  form().date.value = '2026-10-22';
  form().start.value = '18:00';
  form().end.value = '18:30';
  clickButton(mount, 'Proponi');
  await flushMany(9);
  assert.ok(servicesReads() > readsBefore, 'the next submit re-reads the list instead of replaying the cached failure');
  const service = mount.querySelector('select[name="serviceKey"]');
  assert.notEqual(service.getAttribute('disabled'), 'disabled', 'the menu unblocks once the list reads');
  // backlog:6e6750ff8163: with several services nothing is preselected (the
  // first was a test product): the operator chooses, then submits again.
  assert.equal(service.value, '', 'no served service preselected');
  service.value = 'prova-verifica-0711-b-prodotto';
  service.dispatch('change');
  clickButton(mount, 'Proponi');
  await flushMany(9);
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1, 'the booking goes through after the retry');
  assert.equal(payload(proposes[0]).serviceKey, 'prova-verifica-0711-b-prodotto', 'with the worker key');
});

// backlog:810ed0bf review (P1 currency): the claim only speaks EUR, so a
// non-EUR single stays out of the menu instead of being mislabeled in euro.
test('catalogBookingServices drops non-EUR singles the claim could never book', () => {
  const single = (overrides = {}) => ({
    active: true, currency: 'EUR',
    components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }],
    ...overrides,
  });
  const out = catalogBookingServices({ products: [
    { active: true, sku: 'taglio', name: 'Taglio', offers: [single()] },
    { active: true, sku: 'shave', name: 'Rasatura', offers: [single({ currency: 'USD' })] },
  ] });
  assert.deepEqual(out.map((entry) => entry.key), ['taglio'], 'the USD single never reaches the euro menu');
});

// backlog:810ed0bf review (P2 person key): generic userId/personId fields
// have no producer contract, so two humans sharing one stay two rows.
test('personRows never merges two humans on a shared generic userId', () => {
  const rows = personRows(['a|1', 'b|2'], [], [
    { subject: 'a|1', displayName: 'Ada', email: 'ada@example.com', userId: 'u-1' },
    { subject: 'b|2', displayName: 'Bea', email: 'bea@example.com', userId: 'u-1' },
  ]);
  assert.equal(rows.length, 2, 'one shared userId is not one human');
});

// backlog:810ed0bf review (P1 identity): a draft naming a secondary
// identity books exactly that subject, never the row primary.
test('a draft naming a secondary identity books that exact subject', async () => {
  const catalog = { products: [
    { active: true, sku: 'massaggio', name: 'Massaggio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 6000 }] }] },
    { active: true, sku: 'taglio', name: 'Taglio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }] }] },
  ] };
  const members = [
    { subject: 'broker|dan', displayName: 'Dan', email: 'dan-broker@example.com', operatorAccountId: 'op-9' },
    { subject: 'github|48571113', displayName: 'Dan', email: 'dan@example.com', operatorAccountId: 'op-9' },
    { subject: 'google|1049abc', displayName: 'Daniele Pelleri', email: 'dan@gmail.com', operatorAccountId: 'op-9' },
  ];
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    memberships: members,
    catalog,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
    phrase: { teamMemberId: 'google|1049abc', serviceKey: 'taglio', startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' },
    slots: [{ startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' }],
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await flushMany();
  mount.querySelector('textarea[name="phrase"]').value = 'fissa un taglio con dan giovedì alle 18';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(12);
  const person = personField(mount);
  assert.ok(person, 'the manual form names its person');
  assert.equal(person.value, 'google|1049abc', 'the drafted secondary identity survives, not the row primary');
  await pickCustomerByName(mount, 'Ada');
  manualButton(mount, 'Proponi').dispatch('click');
  await flushMany(4);
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).teamMemberId, 'google|1049abc', 'the claim books the drafted identity');
});

// backlog:810ed0bf review (P1 service): a differently-cased kept service
// matches its entry instead of falling back to the default.
test('a differently-cased drafted service lands on its entry, never the default', async () => {
  const catalog = { products: [
    { active: true, sku: 'massaggio', name: 'Massaggio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 6000 }] }] },
    { active: true, sku: 'taglio', name: 'Taglio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }] }] },
  ] };
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    catalog,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
    phrase: { teamMemberId: 'marco', serviceKey: 'Taglio', startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' },
    slots: [{ startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' }],
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await flushMany();
  mount.querySelector('textarea[name="phrase"]').value = 'fissa un taglio con marco giovedì alle 18';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(12);
  const service = mount.querySelector('select[name="serviceKey"]');
  assert.ok(service, 'the known service stays a menu');
  assert.equal(service.value, 'taglio', 'the cased draft matches its entry, not the first one');
  await pickCustomerByName(mount, 'Ada');
  manualButton(mount, 'Proponi').dispatch('click');
  await flushMany(4);
  const proposes = client.calls.filter((call) => call.path === '/api/appointments/propose');
  assert.equal(proposes.length, 1);
  assert.equal(payload(proposes[0]).serviceKey, 'taglio', 'the claim sends the matched entry');
});

// backlog:810ed0bf review (P1 service): an unknown drafted service keeps
// its typed value instead of silently becoming the default.
test('an unknown drafted service keeps its typed value, never the default', async () => {
  const catalog = { products: [
    { active: true, sku: 'taglio', name: 'Taglio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }] }] },
  ] };
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    catalog,
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
    phrase: { teamMemberId: 'marco', serviceKey: 'massaggio speciale', startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' },
    slots: [{ startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' }],
  });
  const view = createCalendarioView({ doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  await flushMany();
  mount.querySelector('textarea[name="phrase"]').value = 'fissa un massaggio con marco giovedì alle 18';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(12);
  assert.equal(mount.querySelector('select[name="serviceKey"]'), null, 'no menu claims the unknown service');
  const typed = mount.findAll('input').find((node) => node.getAttribute('name') === 'serviceKey');
  assert.ok(typed, 'the unknown service paints as typed text');
  assert.equal(typed.value, 'massaggio speciale', 'the drafted words survive the catalog read');
});

// backlog:810ed0bf review (P2 hint): the service refusal clears on a menu
// switch too, which fires change without input.
test('the service-error hint clears on a change-event service switch', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const refused = Object.assign(new Error('Calendar change refused'), { status: 400, code: 'BO_APPOINTMENT_SERVICE_REFUSED' });
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]), failConfirmWith: refused });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'massaggio speciale';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  manualButton(mount, 'Conferma').dispatch('click');
  await flushMany();
  const field = byName().serviceKey;
  assert.equal(field.getAttribute('aria-invalid'), 'true', 'the refusal paints first');
  field.value = 'taglio';
  field.dispatch('change');
  assert.equal(field.getAttribute('aria-invalid'), 'false', 'a change-only switch clears the stale refusal');
  const hint = mount.findAll('small').find((node) => node.getAttribute('data-role') === 'service-error');
  assert.ok(hint, 'the hint node stays for the next refusal');
  assert.ok(String(hint.getAttribute('class')).includes('hidden'), 'the stale hint hides on a change switch');
});

// i) «Fissa con una frase» with the AI off read «Ricerca non riuscita».
for (const code of ['LLM_SPACE_DISABLED', 'LLM_SECRET_UNAVAILABLE']) {
  test(`AI off (${code}) points at the manual form and disables the phrase box`, async () => {
    const doc = createFakeDocument();
    const mount = createMount();
    const client = stubClient({ failPhraseWith: Object.assign(new Error('Calendar phrase refused'), { status: 502, code }) });
    const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
    await view.render();
    mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco';
    clickButton(mount, 'Trova slot liberi');
    await flushMany();
    assert.ok(texts(mount, 'p').includes('AI spenta per questo spazio: puoi compilare l’appuntamento a mano.'));
    assert.ok(!mount.textContent.includes('Ricerca non riuscita'));
    assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), 'true', 'the phrase box is off');
    const find = mount.findAll('button').find((node) => node.textContent === 'Trova slot liberi');
    assert.equal(find.getAttribute('disabled'), 'true', 'the search button is off');
  });
}

// j) «trova 45 minuti con Daniele giovedì» drafted «12 nov 00:00–00:30»
// and the slots started on Monday. backlog:134f3ed7: a day-only draft with
// free steps proposes the first one (never «--:--», never 00:00).
test('a day-only phrase proposes the first free step and never paints 00:00', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    // Rome midnight of Thursday 22 Oct (CEST): the model's answer for «giovedì».
    phrase: { teamMemberId: 'marco', startsAt: '2026-10-21T22:00:00.000Z', endsAt: '2026-10-21T22:30:00.000Z', durationMinutes: 45 },
    slots: [
      { startsAt: '2026-10-21T07:00:00.000Z', endsAt: '2026-10-21T07:45:00.000Z' },
      { startsAt: '2026-10-22T08:00:00.000Z', endsAt: '2026-10-22T08:45:00.000Z' },
    ],
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-20T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco giovedì';
  clickButton(mount, 'Trova slot liberi');
  await flushMany();
  const suggest = client.calls.find((call) => call.path.startsWith('/api/appointments/suggest-slots'));
  assert.ok(suggest.path.includes('slotMinutes=45'), 'the stated minutes, not the padded 30');
  assert.ok(suggest.path.includes('from=2026-10-21T22'), 'the search starts on the named day');
  assert.ok(suggest.path.includes('to=2026-10-23T02'), 'and ends with it');
  const draftLine = mount.querySelector('.cal-draft').textContent;
  assert.ok(draftLine.includes('22 ott 10:00–10:45'), `the card proposes the first free step: ${draftLine}`);
  assert.ok(!mount.querySelector('.cal-rail').textContent.includes('00:00'), 'no midnight hour anywhere in the rail');
  const rows = mount.querySelector('.cal-slots').findAll('span').map((node) => node.textContent);
  assert.deepEqual(rows, ['gio 22 ott · 10:00–10:45'], 'only the named day is proposed');
  const field = (name) => mount.findAll('input').find((node) => node.getAttribute('name') === name);
  assert.equal(field('date').value, '2026-10-22', 'the day prefills');
  assert.equal(field('start').value, '10:00', 'the first free step fills Inizio, never --:--');
  assert.equal(field('end').value, '10:45', 'the first free step fills Fine');
});

test('draft helpers: a midnight start is a day, not a time', () => {
  const dayOnly = { startsAt: '2026-11-11T23:00:00.000Z', endsAt: '2026-11-11T23:30:00.000Z', durationMinutes: 45 };
  assert.equal(draftDayOnly(dayOnly), true);
  assert.equal(draftDayKey(dayOnly), '2026-11-12');
  assert.equal(draftMinutes(dayOnly), 45, 'the stated minutes win over the padded end');
  assert.equal(draftWhen(dayOnly), 'gio 12 nov · orario da scegliere · 45 minuti');
  const timed = { startsAt: '2026-11-12T09:00:00.000Z', endsAt: '2026-11-12T09:45:00.000Z' };
  assert.equal(draftDayOnly(timed), false);
  assert.equal(draftWhen(timed), '12 nov 10:00–10:45');
  assert.equal(draftWhen({ durationMinutes: 45 }), '45 minuti', 'no day: the minutes only');
  assert.equal(draftDayKey({ durationMinutes: 45 }), null);
  // backlog:65ed7430 — the server names a stated day as `day` with no
  // startsAt: same day-only contract, same words, search bound to the day.
  const statedDay = { teamMemberId: 'marco', day: '2026-10-22' };
  assert.equal(draftDayOnly(statedDay), true, 'a stated day with no startsAt is a day, not a time');
  assert.equal(draftDayKey(statedDay), '2026-10-22', 'the search stays bound to the stated day');
  assert.equal(draftWhen(statedDay), 'gio 22 ott · orario da scegliere · 30 minuti');
});

// e) The pilot confirm can poll for ~50 s: the form never keeps «Bozza
// pronta: premi «Conferma»» on screen while Conferma is in flight.
test('Conferma in flight replaces the draft note with «Prenotazione in corso…»', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const base = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const client = {
    calls: base.calls,
    request(path, options = {}) {
      if (path === '/api/appointments/confirm') {
        base.calls.push({ path, method: options.method ?? 'GET', body: options.body });
        return new Promise(() => {}); // the queue never answers
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'taglio';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  manualButton(mount, 'Proponi').dispatch('click');
  await flushMany();
  assert.ok(mount.querySelector('.cal-manual').textContent.includes('Bozza pronta'), 'propose answers a draft first');
  manualButton(mount, 'Conferma').dispatch('click');
  await flushMany();
  const panel = mount.querySelector('.cal-manual').textContent;
  assert.ok(panel.includes('Prenotazione in corso…'), panel);
  assert.ok(!panel.includes('Bozza'), 'the stale draft note is gone while Conferma runs');
});

// cta-loading (Dan 11/11): the pressed Conferma itself reads «Prenoto…»
// while the booking is in flight, and pressing it again books nothing more.
test('cta-loading: Conferma reads «Prenoto…» while booking and a second press books once', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const base = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  let release = () => {};
  const client = {
    calls: base.calls,
    request(path, options = {}) {
      if (path === '/api/appointments/confirm') {
        base.calls.push({ path, method: options.method ?? 'GET', body: options.body });
        return new Promise((_, reject) => { release = () => reject(Object.assign(new Error('boom'), { status: 500 })); });
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'taglio';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  const proponiBefore = manualButton(mount, 'Proponi');
  manualButton(mount, 'Conferma').dispatch('click');
  // Review Muse #775 giro 2: off at once, before the first await.
  assert.equal(proponiBefore.disabled, true, 'Proponi goes off synchronously with the Conferma press');
  await flushMany();
  const busy = manualButton(mount, 'Prenoto…');
  assert.ok(busy, 'the pressed Conferma says it is booking');
  assert.equal(busy.getAttribute('aria-busy'), 'true');
  assert.equal(busy.disabled, true);
  busy.dispatch('click');
  await flushMany();
  const confirms = () => base.calls.filter((call) => call.path === '/api/appointments/confirm').length;
  assert.equal(confirms(), 1, 'one booking for two presses');
  // Review Muse #775: the other booking buttons are off meanwhile, never
  // pressable and silently dropped.
  const propose = manualButton(mount, 'Proponi');
  assert.equal(propose.disabled, true, 'Proponi is off while Conferma books');
  assert.equal(propose.getAttribute('aria-busy'), null, 'only the pressed button reads busy');
  release();
  await flushMany();
  const back = manualButton(mount, 'Conferma');
  assert.ok(back, 'after the refusal the button reads Conferma again');
  assert.equal(back.getAttribute('aria-busy'), null);
  assert.equal(back.disabled, false);
});

test('AI off is remembered for its own space only', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  let space = 'space-a';
  const kept = new Map();
  const storage = {
    getItem: (key) => (key === 'accordo.activeSpace' ? space : kept.get(key) ?? null),
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: (key) => { kept.delete(key); },
  };
  const client = stubClient({ failPhraseWith: Object.assign(new Error('Calendar phrase refused'), { status: 502, code: 'LLM_SPACE_DISABLED' }) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, storage, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushMany();
  assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), 'true', 'off in space A');
  space = 'space-b';
  await view.render();
  assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), null, 'space B keeps its phrase box');
});

// e98e7a346b37: a refusal that lands after the operator already switched
// space belongs to the space just left — the new space keeps its phrase box
// and never paints the other space's «AI spenta» note.
test('a late AI-off refusal from the previous space never locks or labels the new space', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  let space = 'space-a';
  const kept = new Map();
  const storage = {
    getItem: (key) => (key === 'accordo.activeSpace' ? space : kept.get(key) ?? null),
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: (key) => { kept.delete(key); },
  };
  let releasePhrase = null;
  const refusal = Object.assign(new Error('Calendar phrase refused'), { status: 503, code: 'LLM_SPACE_DISABLED' });
  const base = stubClient({});
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path === '/api/appointments/phrase') {
        await new Promise((resolve) => { releasePhrase = resolve; });
        throw refusal;
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, storage, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(3);
  assert.ok(releasePhrase, 'the space A phrase is still in flight');
  // The operator switches before the answer lands.
  space = 'space-b';
  await view.render();
  await flushMany();
  releasePhrase();
  await flushMany();
  // Any later repaint still shows the new space's own card.
  await view.render();
  await flushMany();
  assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), null, 'space B stays enabled');
  assert.ok(!mount.textContent.includes('AI spenta'), 'the space A note never paints in space B');
  // Back in the refusing space a fresh phrase still says it, only there.
  space = 'space-a';
  releasePhrase = null;
  await view.render();
  await flushMany();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(3);
  assert.ok(releasePhrase, 'the space A retry is in flight');
  releasePhrase();
  await flushMany();
  assert.ok(mount.textContent.includes('AI spenta'), 'space A names its own off state');
  assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), 'true', 'space A locks its own box');
  space = 'space-b';
  await view.render();
  await flushMany();
  assert.ok(!mount.textContent.includes('AI spenta'), 'back in space B the note is gone');
  assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), null, 'space B keeps its phrase box');
});

// Review #657 P1: a phrase naming a day outside the shown week moved the
// grid and nulled the week before the held-overlap guard ran, so a booked
// step in that week was proposed on top of its booking.
test('a cross-week phrase never proposes a step held in the named week', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const nextWeek = {
    from: '2026-10-26T00:00:00.000Z',
    to: '2026-11-02T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'n1', status: 'booked', teamMemberId: 'marco', serviceKey: 'taglio',
        startsAt: '2026-10-29T09:00:00.000Z', endsAt: '2026-10-29T09:45:00.000Z',
        subject: { resource: 'contact', id: 'c1', owner: 'host', label: 'Ada' },
      }],
    }],
  };
  const base = stubClient({
    phrase: { teamMemberId: 'marco', startsAt: '2026-10-29T10:00:00.000Z', endsAt: '2026-10-29T10:45:00.000Z' },
    slots: [
      { startsAt: '2026-10-29T09:00:00.000Z', endsAt: '2026-10-29T09:45:00.000Z' },
      { startsAt: '2026-10-29T13:00:00.000Z', endsAt: '2026-10-29T13:45:00.000Z' },
    ],
  });
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path.startsWith('/api/appointments/team-week') && path.includes('from=2026-10-2') && !path.includes('from=2026-10-18')) {
        base.calls.push({ path, method: 'GET' });
        await new Promise((resolve) => setImmediate(resolve)); // the week answers after a beat
        return nextWeek;
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  byName().members.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await flushMany();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco giovedì prossimo';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(14);
  const rows = mount.querySelector('.cal-slots').findAll('span').map((node) => node.textContent);
  assert.deepEqual(rows, ['gio 29 ott · 14:00–14:45'], 'the step booked at 10:00 Rome is not proposed');
});

// Review #657 P2: the slot/ghost Conferma kept «Bozza pronta» on screen
// while the pilot queue held the write.
test('a proposal Conferma in flight says «Prenotazione in corso…», never the stale draft note', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const base = stubClient({
    phrase: { teamMemberId: 'marco', serviceKey: 'taglio', startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' },
    slots: [{ startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' }],
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
  });
  const client = {
    calls: base.calls,
    request(path, options = {}) {
      if (path === '/api/appointments/confirm') return new Promise(() => {}); // the queue never answers
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushMany();
  await pickCustomerByName(mount, 'Ada');
  assert.ok(mount.querySelector('.cal-ai').textContent.includes('Bozza pronta'), 'the draft note shows first');
  mount.querySelector('.cal-slots').findAll('button').find((node) => node.textContent === 'Conferma').dispatch('click');
  await flushMany();
  const card = mount.querySelector('.cal-ai').textContent;
  assert.ok(card.includes('Prenotazione in corso…'), card);
  assert.ok(!card.includes('Bozza pronta'), 'the stale draft note is gone while Conferma runs');
});

// Review #657 (second round) P1: with nobody named the moved week was never
// loaded and the held-overlap guard ran against nothing.
const NEXT_WEEK_HELD = {
  from: '2026-10-26T00:00:00.000Z',
  to: '2026-11-02T00:00:00.000Z',
  members: [{
    teamMemberId: 'marco',
    appointments: [{
      id: 'n1', status: 'booked', teamMemberId: 'marco', serviceKey: 'taglio',
      startsAt: '2026-10-29T09:00:00.000Z', endsAt: '2026-10-29T09:45:00.000Z',
      subject: { resource: 'contact', id: 'c1', owner: 'host', label: 'Ada' },
    }],
  }],
};
const crossWeekClient = (weekAnswer) => {
  const base = stubClient({
    phrase: { teamMemberId: 'marco', startsAt: '2026-10-29T10:00:00.000Z', endsAt: '2026-10-29T10:45:00.000Z' },
    slots: [
      { startsAt: '2026-10-29T09:00:00.000Z', endsAt: '2026-10-29T09:45:00.000Z' },
      { startsAt: '2026-10-29T13:00:00.000Z', endsAt: '2026-10-29T13:45:00.000Z' },
    ],
  });
  return {
    calls: base.calls,
    async request(path, options = {}) {
      if (path.startsWith('/api/appointments/team-week')) {
        base.calls.push({ path, method: 'GET' });
        return weekAnswer();
      }
      return base.request(path, options);
    },
  };
};

test('a cross-week phrase with nobody named still guards the held bookings', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = crossWeekClient(() => NEXT_WEEK_HELD);
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco giovedì prossimo';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(14);
  const read = client.calls.find((call) => call.path.startsWith('/api/appointments/team-week'));
  assert.ok(read && read.path.includes('teamMemberIds=marco'), 'the searched person week is read for the guard');
  const rows = mount.querySelector('.cal-slots').findAll('span').map((node) => node.textContent);
  assert.deepEqual(rows, ['gio 29 ott · 14:00–14:45'], 'the step booked at 10:00 Rome is not proposed');
});

test('a cross-week phrase whose week cannot be read proposes nothing', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = crossWeekClient(() => { throw Object.assign(new Error('down'), { status: 502, code: 'UNKNOWN' }); });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco giovedì prossimo';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(14);
  assert.equal(mount.querySelector('.cal-slots'), null, 'fail closed: no proposal against unknown bookings');
  assert.ok(texts(mount, 'p').includes('Non riesco a leggere gli appuntamenti di quella settimana: riprova tra poco.'));
});

// Review #657 (second round) P2: an unavailable AI backend is not «AI off in
// this space» — the phrase box stays usable for a retry.
test('APPOINTMENTS_AI_UNAVAILABLE keeps the phrase box and never says the AI is off', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ failPhraseWith: Object.assign(new Error('unavailable'), { status: 503, code: 'APPOINTMENTS_AI_UNAVAILABLE' }) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco';
  clickButton(mount, 'Trova slot liberi');
  await flushMany();
  assert.ok(!mount.textContent.includes('AI spenta'), 'a transient outage is not a space switch');
  assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), null, 'the phrase box stays usable');
  assert.equal(calendarRefusalText({ code: 'APPOINTMENTS_AI_UNAVAILABLE' }), null);
});

// Review #657 gap: with nobody named, a phrase day inside the shown week
// had no loaded week either, and the guard ran against nothing.
test('a same-week phrase with nobody named still guards the held bookings', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    phrase: { teamMemberId: 'marco', startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' },
    // WEEK holds marco 16:00–16:30Z on 22 Oct: that step is never proposed.
    slots: [
      { startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z' },
      { startsAt: '2026-10-22T13:00:00.000Z', endsAt: '2026-10-22T13:30:00.000Z' },
    ],
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco giovedì';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(14);
  const read = client.calls.find((call) => call.path.startsWith('/api/appointments/team-week'));
  assert.ok(read && read.path.includes('teamMemberIds=marco'), 'the searched person week is read for the guard');
  const rows = mount.querySelector('.cal-slots').findAll('span').map((node) => node.textContent);
  assert.deepEqual(rows, ['gio 22 ott · 15:00–15:30'], 'the held 18:00 Rome step is not proposed');
});

test('a same-week phrase whose week cannot be read proposes nothing', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const base = stubClient({
    phrase: { teamMemberId: 'marco', startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' },
    slots: [{ startsAt: '2026-10-22T13:00:00.000Z', endsAt: '2026-10-22T13:30:00.000Z' }],
  });
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path.startsWith('/api/appointments/team-week')) throw Object.assign(new Error('down'), { status: 502, code: 'UNKNOWN' });
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  mount.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco giovedì';
  clickButton(mount, 'Trova slot liberi');
  await flushMany(14);
  assert.equal(mount.querySelector('.cal-slots'), null, 'fail closed: no proposal against unknown bookings');
  assert.ok(texts(mount, 'p').includes('Non riesco a leggere gli appuntamenti di quella settimana: riprova tra poco.'));
});

test('weekCovers trusts a loaded week only when it lists every searched identity', () => {
  const week = { members: [{ teamMemberId: 'marco', appointments: [] }] };
  assert.equal(weekCovers(week, ['marco']), true);
  assert.equal(weekCovers(week, ['marco', 'google|g1']), false, 'a missing sibling identity is not covered');
  assert.equal(weekCovers(null, ['marco']), false);
  assert.equal(weekCovers(week, []), false);
});

// Review #657 round 4 P2: a Conferma racing the first catalog read sent the
// raw product name and was refused.
test('a typed catalog name books its listino key even before the catalog was read', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({
    customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]),
    catalog: { products: [{ sku: 'lezione-prova', name: 'Lezione prova' }] },
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'Lezione prova';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  manualButton(mount, 'Conferma').dispatch('click');
  await flushMany();
  const confirm = client.calls.find((call) => call.path === '/api/appointments/confirm');
  assert.ok(confirm, 'the booking is sent');
  assert.equal(payload(confirm).serviceKey, 'lezione-prova', 'the catalog name resolves to its key');
});

// Review #657 round 4 P2: AI off is remembered for every space that said so.
test('AI off stays remembered for each space, not only the last one', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  let space = 'space-a';
  const kept = new Map();
  const storage = {
    getItem: (key) => (key === 'accordo.activeSpace' ? space : kept.get(key) ?? null),
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: (key) => { kept.delete(key); },
  };
  const client = stubClient({ failPhraseWith: Object.assign(new Error('Calendar phrase refused'), { status: 502, code: 'LLM_SPACE_DISABLED' }) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, storage, now: () => new Date('2026-10-23T06:00:00Z') });
  const refuse = async () => {
    mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco';
    clickButton(mount, 'Trova slot liberi');
    await flushMany();
  };
  await view.render();
  await refuse();
  space = 'space-b';
  await view.render();
  await refuse();
  space = 'space-a';
  await view.render();
  assert.equal(mount.querySelector('textarea[name="phrase"]').getAttribute('disabled'), 'true', 'space A is still off');
});

// Review #657 round 5 P1: a pager move while the named week preloads made
// the held guard read the paged week and propose a held step.
test('a pager move during the cross-week preload never proposes against the wrong week', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const namedWeek = {
    from: '2026-10-26T00:00:00.000Z',
    to: '2026-11-02T00:00:00.000Z',
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        id: 'n1', status: 'booked', teamMemberId: 'marco', serviceKey: 'taglio',
        startsAt: '2026-10-29T09:00:00.000Z', endsAt: '2026-10-29T09:45:00.000Z',
        subject: { resource: 'contact', id: 'c1', owner: 'host', label: 'Ada' },
      }],
    }],
  };
  const pagedWeek = { from: '2026-11-02T00:00:00.000Z', to: '2026-11-09T00:00:00.000Z', members: [{ teamMemberId: 'marco', appointments: [] }] };
  const base = stubClient({
    phrase: { teamMemberId: 'marco', startsAt: '2026-10-29T10:00:00.000Z', endsAt: '2026-10-29T10:45:00.000Z' },
    slots: [
      { startsAt: '2026-10-29T09:00:00.000Z', endsAt: '2026-10-29T09:45:00.000Z' },
      { startsAt: '2026-10-29T13:00:00.000Z', endsAt: '2026-10-29T13:45:00.000Z' },
    ],
  });
  let holdNamed = false;
  let releaseNamed = () => {};
  const client = {
    calls: base.calls,
    async request(path, options = {}) {
      if (path.startsWith('/api/appointments/team-week') && holdNamed) {
        holdNamed = false;
        base.calls.push({ path, method: 'GET' });
        await new Promise((resolve) => { releaseNamed = resolve; });
        return namedWeek;
      }
      if (path.startsWith('/api/appointments/team-week') && path.includes('2026-11-0')) {
        base.calls.push({ path, method: 'GET' });
        return pagedWeek;
      }
      return base.request(path, options);
    },
  };
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-21T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  byName().members.value = 'marco';
  clickButton(mount, 'Mostra settimana');
  await flushMany();
  holdNamed = true;
  mount.querySelector('textarea[name="phrase"]').value = 'trova 45 minuti con marco giovedì prossimo';
  clickButton(mount, 'Trova slot liberi');
  await flushMany();
  // The operator pages forward while the named week is still loading.
  mount.findAll('button').find((node) => node.getAttribute('aria-label') === 'Settimana dopo').dispatch('click');
  await flushMany();
  releaseNamed();
  await flushMany(14);
  const rows = (mount.querySelector('.cal-slots')?.findAll('span') ?? []).map((node) => node.textContent);
  assert.ok(!rows.includes('gio 29 ott · 10:00–10:45'), `the held 10:00 Rome step is never proposed (${rows.join(' | ')})`);
});

// ---- backlog:9a853f44 — hand-written service, production 07/11 ----
// AC-1: a typed service either books (sendable listino-key shape) or the
// form stops it before any request with a clear sentence — never a 400
// BO_APPOINTMENT_SERVICE_REFUSED with «Riprova più tardi».
test('servicePresendError lets a listino key travel and stops the rest before any request', () => {
  assert.equal(servicePresendError('taglio'), null, 'a listino key travels');
  assert.equal(servicePresendError('lezione-prova'), null, 'hyphens travel');
  assert.equal(servicePresendError(''), null, 'a missing service is the required-fields check');
  assert.equal(servicePresendError(undefined), null);
  assert.equal(servicePresendError('massaggio speciale'), 'Scegli un servizio dal listino: questo servizio non c’è.');
  assert.equal(servicePresendError('Massaggio'), 'Scegli un servizio dal listino: questo servizio non c’è.', 'uppercase never books');
  assert.equal(servicePresendError('a'.repeat(49)), 'Scegli un servizio dal listino: questo servizio non c’è.', 'over 48 characters never books');
});

test('Conferma with a hand-written unbookable service sends nothing and names the field', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const client = stubClient({ customers: customersOf([{ resource: 'contact', id: 'c1', name: 'Ada' }]) });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  const byName = () => Object.fromEntries(mount.findAll('input').map((node) => [node.getAttribute('name'), node]));
  await pickCustomerByName(mount, 'Ada');
  const form = byName();
  form.teamMemberId.value = 'marco';
  form.serviceKey.value = 'massaggio speciale';
  form.date.value = '2026-10-22';
  form.start.value = '18:00';
  form.end.value = '18:30';
  const sentBefore = client.calls.filter((call) => call.path.startsWith('/api/appointments/')).length;
  manualButton(mount, 'Conferma').dispatch('click');
  await flushMany();
  assert.equal(client.calls.filter((call) => call.path === '/api/appointments/confirm').length, 0, 'nothing leaves the form');
  assert.equal(client.calls.filter((call) => call.path.startsWith('/api/appointments/')).length, sentBefore, 'no booking request at all');
  const hint = mount.findAll('small').find((node) => node.getAttribute('data-role') === 'service-error');
  assert.ok(hint, 'the stop sits under the service field');
  assert.ok(hint.textContent.startsWith('Scegli un servizio dal listino'), hint.textContent);
  assert.ok(!mount.textContent.includes('Riprova più tardi'), 'never the generic retry for a hand-written service');
  assert.equal(byName().serviceKey.value, 'massaggio speciale', 'the typed value stays to correct');
});

// AC-3: the grid event reads «service · customer», never the raw listino
// key — here through the server-attached label path (no profile read).
test('a block with a server-attached customer label reads service · customer with no profile read', async () => {
  const doc = createFakeDocument();
  const mount = createMount();
  const week = {
    ...WEEK,
    members: [{
      teamMemberId: 'marco',
      appointments: [{
        ...WEEK.members[0].appointments[0],
        serviceKey: 'lezione-prova',
        subject: { resource: 'contact', id: 'c9', label: 'Mario Rossi', owner: 'host', ownerPackage: null },
      }],
    }],
  };
  const client = stubClient({
    week,
    catalog: { products: [{ sku: 'lezione-prova', name: 'Lezione di prova' }] },
  });
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client, now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await showWeek(mount);
  const titles = texts(mount, 'strong');
  assert.ok(titles.includes('Lezione di prova · Mario Rossi'), `the block reads service · customer: ${JSON.stringify(titles)}`);
  assert.ok(!mount.textContent.includes('lezione-prova'), 'the raw listino key never paints');
  // The label paints at once; a background profile read may warm the cache
  // for the detail card — the block never waits for it.
  assert.ok(!mount.textContent.includes('c9'), 'a customer id is never a name');
});

test('c2f21b5d: a service option reads its price as Italian money (single shape, backlog:93e26f3d2cdc)', () => {
  assert.equal(serviceOptionLabel({ name: 'Prova', priceCents: 100 }), 'Prova · 1 €');
  assert.equal(serviceOptionLabel({ name: 'PT', priceCents: 108000, currency: 'EUR' }), 'PT · 1.080 €');
  assert.equal(serviceOptionLabel({ name: 'Pacchetto', priceCents: 123456789 }), 'Pacchetto · 1.234.567,89 €');
  assert.equal(serviceOptionLabel({ name: 'Dollari', priceCents: 100, currency: 'USD' }), 'Dollari', 'never a currency the menu does not book');
  assert.equal(serviceOptionLabel({ name: 'Strano', priceCents: 100, currency: 'XYZ!' }), 'Strano', 'an unknown code never throws');
  assert.equal(serviceOptionLabel({ name: 'Gratis', priceCents: 0 }), 'Gratis · 0 €');
  assert.equal(serviceOptionLabel({ name: 'Senza prezzo', priceCents: 1.5 }), 'Senza prezzo');
});

test('c2f21b5d (review #813): the menu reads a four-digit price with the Italian thousands dot', async () => {
  const catalog = { products: [
    { active: true, sku: 'pacchetto', name: 'Pacchetto annuale', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'flat_fee', flatAmountCents: 108000 }] }] },
    { active: true, sku: 'taglio', name: 'Taglio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }] }] },
  ] };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ catalog }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  for (let round = 0; round < 9; round += 1) await new Promise((resolve) => setImmediate(resolve));
  const labels = mount.querySelector('select[name="serviceKey"]').findAll('option').map((node) => node.textContent);
  assert.ok(labels.includes('Pacchetto annuale · 1.080 €'), labels.join(' | '));
  assert.ok(labels.includes('Taglio · 45 €'), labels.join(' | '));
});

// Verifica 12/11: «È disponibile una nuova versione · Ricarica» answered
// «Hai del testo non salvato» with nothing typed — the Calendario form
// prefills the default service and its price on its own, and that counted
// as the operator's text after leaving the screen.
test('verifica 12/11: prefilled form values are nobody\'s unsaved text, typed ones are', async () => {
  const { hasUnsavedWork, resetVersionWatchState } = await import('../apps/admin/public/admin-version.js');
  resetVersionWatchState();
  const emptyPage = { querySelectorAll: () => [] };
  const catalog = { products: [
    { active: true, sku: 'taglio', name: 'Taglio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }] }] },
  ] };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ catalog }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany(9);
  const price = mount.findAll('input').find((node) => node.getAttribute('name') === 'price');
  assert.equal(price.value, '45.00', 'the price prefilled on its own');
  await view.render();
  assert.equal(hasUnsavedWork(emptyPage), false, 'a prefilled form is not unsaved text');
  const notes = mount.findAll('input').find((node) => node.getAttribute('name') === 'notes')
    ?? mount.findAll('textarea').find((node) => node.getAttribute('name') === 'notes');
  notes.value = 'Porta le scarpe';
  notes.dispatch('input');
  await view.render();
  assert.equal(hasUnsavedWork(emptyPage), true, 'what the operator typed is');
  resetVersionWatchState();
});

// Review #818 (P2): a choice made with a menu is the operator's work too.
test('review #818: a service or a person chosen in the menus counts as unsaved work', async () => {
  const { hasUnsavedWork, resetVersionWatchState } = await import('../apps/admin/public/admin-version.js');
  resetVersionWatchState();
  const emptyPage = { querySelectorAll: () => [] };
  const catalog = { products: [
    { active: true, sku: 'taglio', name: 'Taglio', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 4500 }] }] },
    { active: true, sku: 'piega', name: 'Piega', offers: [{ active: true, currency: 'EUR', components: [{ chargeType: 'one_time', pricingModel: 'per_unit', unitAmountCents: 2000 }] }] },
  ] };
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCalendarioView({ searchDelayMs: 0, doc, mount, client: stubClient({ catalog, memberships: [{ subject: 'sara', displayName: 'Sara', email: 'sara@example.com' }] }), now: () => new Date('2026-10-23T06:00:00Z') });
  await view.render();
  await flushMany(9);
  await view.render();
  assert.equal(hasUnsavedWork(emptyPage), false, 'the defaults are not unsaved work');
  const service = mount.querySelector('select[name="serviceKey"]');
  service.value = 'piega';
  service.dispatch('change');
  await view.render();
  assert.equal(hasUnsavedWork(emptyPage), true, 'a chosen service is');
  resetVersionWatchState();
});
