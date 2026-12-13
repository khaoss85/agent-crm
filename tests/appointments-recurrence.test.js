// @ts-check
/**
 * backlog:0f2ae629e09b — appuntamento ricorrente come Google Calendar,
 * ambito piccolo: «Non si ripete / Ogni giorno / Ogni settimana di
 * <giorno> / Ogni mese il <n>», solo senza calendario collegato.
 *
 * La regola descrive la serie, l'espansione la apre in occorrenze una per
 * data), la griglia mostra ogni occorrenza. Con il calendario collegato la
 * serie non si conferma (400 prima di ogni scrittura); il link pubblico
 * prenota solo appuntamenti singoli. Yearly, feriali e «Personalizza…»
 * sono seguiti: il validatore li rifiuta nominando `recurrence`. Modifica
 * e annullo con scope (backlog:573a1e85942f: «solo questo / questo e i
 * successivi / tutti»): su una serie locale tutti e tre gli scope spostano
 * o annullano le righe giuste; su una serie collegata a Google solo
 * «tutti» passa, gli altri sono 409 prima di ogni scrittura (le eccezioni
 * EXDATE/UNTIL sono la voce 6acf0a73bfc3, non questa). A decidere se la
 * serie è collegata è il suo link di sync letto dal server, mai la sola
 * presenza del bordo calendario: con il bordo composto una serie locale
 * tiene tutti gli scope, e «tutti» su una serie collegata spinge la testa
 * su Google anche quando la richiesta non nomina nessun calendario.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RECURRENCE_KINDS,
  expandRecurrence,
  recurrenceOptions,
  validateRecurrence,
} from '../packages/appointments/src/recurrence.js';
import {
  bookAppointment,
  bookFromLink,
  cancelAppointment,
  confirmBooking,
  proposeBooking,
  readTeamWeek,
  rescheduleAppointment,
  validateAppointmentRequest,
} from '../packages/appointments/src/appointments.js';
import { AppError, NotFoundError, ValidationError } from '../packages/core/index.js';

// Martedì 17 novembre 2026, 17:00 ora di Roma.
const TUE = '2026-11-17T17:00:00+01:00';
const TUE_MS = Date.parse(TUE);
const HOUR_MS = 60 * 60 * 1000;

const ACTOR = { type: 'user', id: 'e2e' };
const SUBJECT = { resource: 'contact', id: 'c-presti', owner: 'host' };
const SOURCE = { package: 'host', action: 'book' };
const SPACE = 'spazio-1';
// L'agente passa dal gate dei permessi (l'umano che preme Conferma è
// l'approvazione e lo salta): solo così la proposta esiste davvero.
const AGENT = { type: 'agent', id: 'agente-agenda' };

const booking = (overrides = {}) => ({
  sourceKey: 'gym:series:1',
  subject: SUBJECT,
  teamMemberId: 'coach-guido',
  serviceKey: 'pt-single',
  priceCents: 4000,
  currency: 'EUR',
  startsAt: '2026-11-17T16:00:00.000Z',
  endsAt: '2026-11-17T17:00:00.000Z',
  source: SOURCE,
  ...overrides,
});

function fakeAppointments(seed = []) {
  const rows = seed.map((row, index) => ({ id: `a-${index + 1}`, ...row }));
  return {
    rows,
    async listWhere(where) {
      return rows.filter((row) => Object.entries(where).every(([key, value]) => row[key] === value));
    },
    async createManaged(row) {
      const stored = { id: `a-${rows.length + 1}`, ...row };
      rows.push(stored);
      return stored;
    },
    async applyManaged(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw new NotFoundError(`appointment ${id} not found`);
      Object.assign(row, patch);
      return row;
    },
    async get(id) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw new NotFoundError(`appointment ${id} not found`);
      return row;
    },
  };
}

const contextFor = (service) => ({
  modules: {
    get: (name) => {
      if (name === 'appointment') return { service };
      throw new NotFoundError(`module ${name} not found`);
    },
  },
  actor: ACTOR,
  now: () => '2026-11-10T09:00:00.000Z',
  consumer: 'host',
  followUps: null,
});

// The real detail edge only finds a link on the row it reads.
function seriesDetail(service) {
  return async ({ id }) => ({
    sync: id === service.rows[0].id
      ? { calendarId: 'cal-1', googleEventId: 'cal-1:event-series-1' }
      : null,
  });
}

/** Il gate dei permessi per i percorsi di proposta e conferma. */
const allowGate = () => ({
  async gate() { return { decision: 'allow' }; },
  async propose(input) {
    return { proposalId: `p-${String(input?.actionKey ?? 'x').slice(0, 8)}`, replayed: false };
  },
});

test('null, undefined e «none» sono «Non si ripete»; un kind ignoto viene rifiutato', () => {
  assert.equal(validateRecurrence(null), null);
  assert.equal(validateRecurrence(undefined), null);
  assert.equal(validateRecurrence({ kind: 'none' }), null);
  for (const kind of ['bogus', 'hourly']) {
    assert.throws(() => validateRecurrence({ kind, count: 3 }), (error) => (
      error instanceof ValidationError && error.details?.field === 'recurrence'
    ), `kind ${kind} rifiutato con 400`);
  }
  assert.deepEqual([...RECURRENCE_KINDS], ['none', 'daily', 'weekly', 'monthly', 'yearly', 'weekdays', 'custom']);
});

test('count e until insieme vengono rifiutati: o un numero di volte o una data di fine', () => {
  assert.throws(() => validateRecurrence({ kind: 'weekly', count: 3, until: '2026-12-31' }), (error) => (
    error instanceof ValidationError && error.details?.field === 'recurrence'
  ));
});

test('una serie senza fine (né count né until) viene rifiutata 400 su ogni percorso, senza scrivere', async () => {
  for (const kind of ['daily', 'weekly', 'monthly']) {
    assert.throws(() => validateRecurrence({ kind }), (error) => (
      error instanceof ValidationError && error.details?.field === 'recurrence'
    ), `kind ${kind} senza fine rifiutato con 400`);
  }
  const open = { recurrence: { kind: 'weekly' } };
  const bookService = fakeAppointments();
  await assert.rejects(bookAppointment(contextFor(bookService), booking(open)), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.details?.field, 'recurrence');
    return true;
  });
  assert.equal(bookService.rows.length, 0, 'nessuna riga scritta dalla serie senza fine');
  const proposeService = fakeAppointments();
  await assert.rejects(
    proposeBooking({ ...contextFor(proposeService), permissionGate: allowGate() }, { ...booking(open), spaceId: SPACE }),
    (error) => error instanceof ValidationError && error.details?.field === 'recurrence',
  );
  assert.equal(proposeService.rows.length, 0, 'la proposta non scrive niente');
  const confirmService = fakeAppointments();
  await assert.rejects(
    confirmBooking(
      { ...contextFor(confirmService), permissionGate: allowGate() },
      { ...booking(open), spaceId: SPACE, confirmed: true },
    ),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.details?.field, 'recurrence');
      return true;
    },
  );
  assert.equal(confirmService.rows.length, 0, 'la conferma non scrive niente');
});

test('le etichette si calcolano dalla data scelta', () => {
  const labels = Object.fromEntries(recurrenceOptions(TUE).map((entry) => [entry.value, entry.label]));
  assert.equal(labels.none, 'Non si ripete');
  assert.equal(labels.daily, 'Ogni giorno');
  assert.equal(labels.weekly, 'Ogni settimana di martedì');
  assert.equal(labels.monthly, 'Ogni mese il 3° martedì');
});

test('la serie settimanale tiene la stessa ora di Roma', () => {
  const slots = expandRecurrence({
    startsAtMs: TUE_MS, endsAtMs: TUE_MS + HOUR_MS, recurrence: { kind: 'weekly', count: 3 },
  });
  assert.equal(slots.length, 3);
  assert.deepEqual(slots.map((slot) => slot.startsAt), [
    '2026-11-17T16:00:00.000Z',
    '2026-11-24T16:00:00.000Z',
    '2026-12-01T16:00:00.000Z',
  ]);
  for (const slot of slots) assert.equal(slot.endsAt, new Date(Date.parse(slot.startsAt) + HOUR_MS).toISOString());
});

test('la serie giornaliera avanza di un giorno alla stessa ora', () => {
  const slots = expandRecurrence({
    startsAtMs: TUE_MS, endsAtMs: TUE_MS + HOUR_MS, recurrence: { kind: 'daily', count: 3 },
  });
  assert.deepEqual(slots.map((slot) => slot.startsAt), [
    '2026-11-17T16:00:00.000Z',
    '2026-11-18T16:00:00.000Z',
    '2026-11-19T16:00:00.000Z',
  ]);
});

test('i mesi senza il giorno nominato si saltano, mai trascinati', () => {
  // Venerdì 30 gennaio 2026 è il 5° venerdì: i mesi con quattro venerdì
  // (febbraio, marzo, aprile) non ne hanno, maggio sì (29 maggio).
  const jan30 = Date.parse('2026-01-30T17:00:00+01:00');
  const slots = expandRecurrence({
    startsAtMs: jan30, endsAtMs: jan30 + HOUR_MS, recurrence: { kind: 'monthly', count: 2 },
  });
  assert.deepEqual(slots.map((slot) => slot.startsAt.slice(0, 10)), ['2026-01-30', '2026-05-29']);
});

test('la richiesta di prenotazione porta la ricorrenza normalizzata', () => {
  const input = validateAppointmentRequest(booking({ recurrence: { kind: 'weekly', count: 2 } }));
  assert.deepEqual(input.recurrence, { kind: 'weekly', interval: 1, days: null, unit: 'week', count: 2, until: null });
  assert.equal(validateAppointmentRequest(booking()).recurrence, null);
});

test('una serie vuota (regola e finestra che non si incontrano) viene rifiutata 400, mai 500', async () => {
  const service = fakeAppointments();
  const request = booking({ recurrence: { kind: 'monthly', until: '2026-11-10' } });
  await assert.rejects(bookAppointment(contextFor(service), request), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.details?.field, 'recurrence');
    return true;
  });
  assert.equal(service.rows.length, 0, 'nessuna riga scritta con la regola rifiutata');
  const context = { ...contextFor(service), permissionGate: allowGate() };
  await assert.rejects(
    proposeBooking(context, { ...request, spaceId: SPACE }),
    (error) => error instanceof ValidationError && error.details?.field === 'recurrence',
  );
});

test('una serie settimanale crea le occorrenze, ognuna con la sua chiave di serie', async () => {
  const service = fakeAppointments();
  const result = await bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 3 } }));
  assert.equal(result.occurrenceCount, 3);
  assert.equal(result.seriesKey, 'gym:series:1');
  assert.equal(service.rows.length, 3);
  assert.deepEqual(result.occurrences.map((row) => row.occurrenceIndex), [0, 1, 2]);
  for (const row of result.occurrences) {
    assert.equal(row.seriesKey, 'gym:series:1');
    assert.ok(typeof row.recurrenceRule === 'string' && row.recurrenceRule.includes('"weekly"'));
  }
  assert.deepEqual(service.rows.map((row) => row.startsAt), [
    '2026-11-17T16:00:00.000Z',
    '2026-11-24T16:00:00.000Z',
    '2026-12-01T16:00:00.000Z',
  ]);
});

test('le occorrenze della serie si vedono in griglia, ognuna con serie e indice', async () => {
  const service = fakeAppointments();
  await bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 2 } }));
  const week = await readTeamWeek({ appointments: service }, {
    teamMemberIds: ['coach-guido'],
    from: '2026-11-16T00:00:00.000Z',
    to: '2026-11-23T00:00:00.000Z',
  });
  assert.equal(week.members.length, 1);
  assert.equal(week.members[0].appointments.length, 1, 'solo la prima occorrenza cade nella settimana');
  const painted = week.members[0].appointments[0];
  assert.equal(painted.seriesKey, 'gym:series:1');
  assert.equal(painted.occurrenceIndex, 0);
  assert.ok(String(painted.recurrenceRule).includes('"weekly"'));
  const wide = await readTeamWeek({ appointments: service }, {
    teamMemberIds: ['coach-guido'],
    from: '2026-11-16T00:00:00.000Z',
    to: '2026-12-06T00:00:00.000Z',
  });
  assert.equal(wide.members[0].appointments.length, 2, 'tutte le occorrenze si vedono in griglia');
  assert.deepEqual(wide.members[0].appointments.map((row) => row.occurrenceIndex), [0, 1]);
});

test('se una occorrenza è occupata il 409 nomina quale, e niente viene scritto', async () => {
  const busy = {
    teamMemberId: 'coach-guido',
    startsAt: '2026-11-24T16:00:00.000Z',
    endsAt: '2026-11-24T17:00:00.000Z',
    status: 'booked',
  };
  const service = fakeAppointments([busy]);
  await assert.rejects(
    bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 3 } })),
    (error) => {
      assert.equal(error.code, 'APPOINTMENTS_OVERLAP');
      assert.equal(error.status, 409);
      assert.equal(error.details?.occurrenceIndex, 1);
      assert.equal(error.details?.occurrenceCount, 3);
      assert.match(String(error.message), /ccorrenza 2 di 3/);
      return true;
    },
  );
  assert.equal(service.rows.length, 1, 'nessuna occorrenza scritta quando una è occupata');
});

test('un impegno del titolare su una occorrenza ferma tutta la serie', async () => {
  const service = fakeAppointments();
  const context = {
    ...contextFor(service),
    calendarSync: {
      async listOwnerBlocks() {
        return [{
          teamMemberId: 'coach-guido',
          startsAt: '2026-11-24T16:00:00.000Z',
          endsAt: '2026-11-24T17:00:00.000Z',
          title: 'Palestra chiusa',
        }];
      },
    },
  };
  await assert.rejects(
    bookAppointment(context, booking({ recurrence: { kind: 'weekly', count: 3 } })),
    (error) => {
      assert.equal(error.code, 'APPOINTMENTS_OVERLAP');
      assert.equal(error.details?.occurrenceIndex, 1);
      assert.match(String(error.message), /titolare/);
      return true;
    },
  );
  assert.equal(service.rows.length, 0, 'nessuna riga scritta quando un impegno ferma la serie');
});

test('la proposta controlla ogni occorrenza: un conflitto dopo la testa ferma tutto prima di scrivere', async () => {
  const busy = {
    teamMemberId: 'coach-guido',
    startsAt: '2026-11-24T16:00:00.000Z',
    endsAt: '2026-11-24T17:00:00.000Z',
    status: 'booked',
  };
  const service = fakeAppointments([busy]);
  const context = { ...contextFor(service), permissionGate: allowGate() };
  await assert.rejects(
    proposeBooking(context, { ...booking({ recurrence: { kind: 'weekly', count: 3 } }), spaceId: SPACE }),
    (error) => {
      assert.equal(error.code, 'APPOINTMENTS_OVERLAP');
      assert.equal(error.details?.occurrenceIndex, 1);
      return true;
    },
  );
  assert.equal(service.rows.length, 1, 'la proposta non scrive niente');
});

test('Conferma di una serie conferma tutte le occorrenze, non solo la testa', async () => {
  const service = fakeAppointments();
  const context = { ...contextFor(service), permissionGate: allowGate() };
  const result = await confirmBooking(context, {
    ...booking({ recurrence: { kind: 'weekly', count: 3 } }),
    spaceId: SPACE,
    confirmed: true,
  });
  assert.equal(result.decision, 'booked');
  assert.equal(result.occurrences.length, 3);
  assert.ok(result.occurrences.every((row) => row.status === 'confirmed'), 'ogni occorrenza è confermata');
  assert.deepEqual(service.rows.map((row) => row.status), ['confirmed', 'confirmed', 'confirmed']);
});

test('con il calendario collegato la serie non si conferma: 400 prima di ogni scrittura', async () => {
  const service = fakeAppointments();
  const pushes = [];
  const context = {
    ...contextFor(service),
    permissionGate: allowGate(),
    calendarSync: {
      async pushAppointment(calendarId, sourceKey, options) {
        pushes.push({ calendarId, sourceKey, options });
        return { id: 'g1' };
      },
    },
  };
  await assert.rejects(
    confirmBooking(context, {
      ...booking({ recurrence: { kind: 'weekly', count: 3 } }),
      spaceId: SPACE,
      confirmed: true,
      spaceId: 'space-1', calendar: { calendarId: 'cal-1' },
    }),
    (error) => {
      assert.equal(error.code, 'APPOINTMENTS_SERIES_CALENDAR_PENDING');
      assert.equal(error.status, 400);
      assert.match(String(error.message), /ricorrenze arrivano presto/);
      return true;
    },
  );
  assert.equal(service.rows.length, 0, 'nessuna riga scritta quando la serie è collegata');
  assert.equal(pushes.length, 0, 'nessuna spinta parziale su Google');
  // Senza calendario la stessa serie si conferma come prima.
  const plain = await confirmBooking(
    { ...contextFor(service), permissionGate: allowGate() },
    { ...booking({ recurrence: { kind: 'weekly', count: 2 } }), spaceId: SPACE, confirmed: true },
  );
  assert.equal(plain.decision, 'booked');
  assert.equal(plain.occurrences.length, 2);
});

test('repro 0f2ae629 P2-2726: conferma con coda occupata e AI spenta, 409 prima di ogni proposta', async () => {
  const busy = {
    teamMemberId: 'coach-guido',
    startsAt: '2026-11-24T16:00:00.000Z',
    endsAt: '2026-11-24T17:00:00.000Z',
    status: 'booked',
  };
  const service = fakeAppointments([busy]);
  let proposals = 0;
  const denyGate = {
    async gate() { return { decision: 'deny' }; },
    async propose() { proposals += 1; return { proposalId: 'p-junk', replayed: false }; },
  };
  const context = { ...contextFor(service), actor: AGENT, permissionGate: denyGate };
  await assert.rejects(
    confirmBooking(context, {
      ...booking({ recurrence: { kind: 'weekly', count: 3 } }),
      spaceId: SPACE,
      confirmed: true,
    }),
    (error) => {
      assert.equal(error.code, 'APPOINTMENTS_OVERLAP');
      assert.equal(error.status, 409);
      assert.equal(error.details?.occurrenceIndex, 1);
      assert.equal(error.details?.occurrenceCount, 3);
      return true;
    },
  );
  assert.equal(proposals, 0, 'nessuna proposta per una serie che non si può prenotare');
  assert.equal(service.rows.length, 1, 'nessuna riga scritta');
});

test('la conferma pre-gate non vede le righe della serie: il retry rigioca, mai 409', async () => {
  const service = fakeAppointments();
  const context = { ...contextFor(service), actor: AGENT, permissionGate: allowGate() };
  const request = { ...booking({ recurrence: { kind: 'weekly', count: 3 } }), spaceId: SPACE, confirmed: true };
  const first = await confirmBooking(context, request);
  assert.equal(first.decision, 'booked');
  assert.equal(service.rows.length, 3);
  const second = await confirmBooking(context, request);
  assert.equal(second.decision, 'booked');
  assert.equal(second.replayed, true, 'lo stesso tasto due volte rigioca, non raddoppia');
  assert.equal(service.rows.length, 3, 'nessuna riga in più al retry');
});

test('repro 0f2ae629 P2-2726: conferma di serie vuota con AI spenta, 400 prima di ogni proposta', async () => {
  const service = fakeAppointments();
  let proposals = 0;
  const denyGate = {
    async gate() { return { decision: 'deny' }; },
    async propose() { proposals += 1; return { proposalId: 'p-junk', replayed: false }; },
  };
  const context = { ...contextFor(service), actor: AGENT, permissionGate: denyGate };
  await assert.rejects(
    confirmBooking(context, {
      ...booking({ recurrence: { kind: 'monthly', until: '2026-11-10' } }),
      spaceId: SPACE,
      confirmed: true,
    }),
    (error) => error instanceof ValidationError && error.details?.field === 'recurrence',
  );
  assert.equal(proposals, 0, 'nessuna proposta per una serie vuota');
  assert.equal(service.rows.length, 0, 'nessuna riga scritta');
});

test('il link pubblico prenota un solo appuntamento: una serie dal link viene rifiutata', async () => {
  const service = fakeAppointments();
  const context = { ...contextFor(service), permissionGate: allowGate() };
  const link = {
    spaceId: SPACE,
    linkToken: 'link-token-probe-0001',
    subject: SUBJECT,
    teamMemberId: 'coach-guido',
    serviceKey: 'pt-single',
    priceCents: 4000,
    currency: 'EUR',
    startsAt: '2026-11-17T16:00:00.000Z',
    endsAt: '2026-11-17T17:00:00.000Z',
    source: SOURCE,
  };
  const single = await bookFromLink(context, { ...link, recurrence: { kind: 'none' } });
  assert.equal(single.decision, 'booked');
  assert.equal(service.rows.length, 1);
  await assert.rejects(
    bookFromLink(context, { ...link, linkToken: 'link-token-probe-0002', recurrence: { kind: 'weekly', count: 3 } }),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.details?.field, 'recurrence');
      return true;
    },
  );
  assert.equal(service.rows.length, 1, 'la serie dal link non scrive niente');
});







test('spostare «solo questo» muove una sola occorrenza (backlog:573a1e85942f)', async () => {
  const service = fakeAppointments();
  const context = contextFor(service);
  const booked = await bookAppointment(context, booking({ recurrence: { kind: 'weekly', count: 3 } }));
  const moved = await rescheduleAppointment(context, {
    id: booked.occurrences[1].id,
    startsAt: '2026-11-25T16:00:00.000Z',
    endsAt: '2026-11-25T17:00:00.000Z',
    scope: 'single',
  });
  assert.equal(moved.scope, 'single');
  assert.deepEqual(moved.occurrences, []);
  assert.deepEqual(service.rows.map((row) => row.startsAt), [
    '2026-11-17T16:00:00.000Z',
    '2026-11-25T16:00:00.000Z',
    '2026-12-01T16:00:00.000Z',
  ]);
});


test('uno scope ignoto viene rifiutato nominando scope (backlog:573a1e85942f)', async () => {
  const service = fakeAppointments();
  const context = contextFor(service);
  const booked = await bookAppointment(context, booking({ recurrence: { kind: 'weekly', count: 2 } }));
  await assert.rejects(
    cancelAppointment(context, { id: booked.occurrences[0].id, scope: 'head', reason: 'x' }),
    (error) => error.details?.field === 'scope',
  );
});



test('la proposta di serie con la testa occupata nomina l’occorrenza come la prenotazione (backlog:573a1e85942f)', async () => {
  const busy = {
    teamMemberId: 'coach-guido',
    startsAt: '2026-11-17T16:00:00.000Z',
    endsAt: '2026-11-17T17:00:00.000Z',
    status: 'booked',
  };
  const service = fakeAppointments([busy]);
  await assert.rejects(
    proposeBooking(
      { ...contextFor(service), permissionGate: allowGate() },
      { ...booking({ sourceKey: 'gym:series:prop:1', recurrence: { kind: 'weekly', count: 3 } }), spaceId: 'spazio-1' },
    ),
    (error) => {
      assert.equal(error.code, 'APPOINTMENTS_OVERLAP');
      assert.match(String(error.message), /ccorrenza 1 di 3/);
      assert.equal(error.details?.occurrenceIndex, 0);
      assert.equal(error.details?.occurrenceCount, 3);
      return true;
    },
  );
});



test('senza bordo calendario single e following funzionano come ora (backlog:573a1e85942f)', async () => {
  const service = fakeAppointments();
  const context = contextFor(service);
  const booked = await bookAppointment(context, booking({ recurrence: { kind: 'weekly', count: 3 } }));
  // Senza calendarSync nel contesto il bordo non esiste: gli scope parziali
  // restano permessi su una serie locale.
  await cancelAppointment(context, { id: booked.occurrences[1].id, scope: 'single', reason: 'spostato' });
  assert.deepEqual(service.rows.map((row) => row.status), ['booked', 'cancelled', 'booked']);
  await rescheduleAppointment(context, {
    id: booked.occurrences[2].id,
    startsAt: '2026-12-03T16:00:00.000Z',
    endsAt: '2026-12-03T17:00:00.000Z',
    scope: 'single',
  });
  assert.equal(service.rows[2].startsAt, '2026-12-03T16:00:00.000Z');
});










test('i days vengono rifiutati su ogni regola, mai ignorati (backlog:573a1e85942f)', () => {
  // La main ha stretto lo scope (solo daily/weekly/monthly) e rifiuta i
  // days su tutte le regole modellate: niente viene validato e poi
  // ignorato dall'espansione.
  for (const rule of [
    { kind: 'daily', interval: 1, count: 3, days: [1] },
    { kind: 'weekly', interval: 1, count: 3, days: [2] },
    { kind: 'monthly', interval: 1, count: 3, days: [2] },
  ]) {
    assert.throws(
      () => validateRecurrence(rule),
      (error) => error.details?.field === 'recurrence',
      `days su ${rule.kind} rifiutato`,
    );
  }
});






// backlog:6acf0a73bfc3 — «solo questo» agisce sulla sola riga bersaglio.
function countingAppointments(service) {
  const seriesReads = [];
  return {
    seriesReads,
    async get(id) { return service.get(id); },
    async applyManaged(id, patch) { return service.applyManaged(id, patch); },
    async createManaged(row) { return service.createManaged(row); },
    async listWhere(where) {
      if ('seriesKey' in where) seriesReads.push(where);
      return service.listWhere(where);
    },
  };
}

test('solo questo: annulla e sposta la sola riga bersaglio, senza leggere i fratelli della serie (backlog:6acf0a73bfc3)', async () => {
  const service = fakeAppointments();
  const booked = await bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 3 } }));
  const counting = countingAppointments(service);
  const context = contextFor(counting);
  await rescheduleAppointment(context, {
    id: booked.occurrences[1].id,
    startsAt: '2026-11-25T16:00:00.000Z',
    endsAt: '2026-11-25T17:00:00.000Z',
    scope: 'single',
  });
  await cancelAppointment(context, { id: booked.occurrences[2].id, scope: 'single', reason: 'prova' });
  assert.deepEqual(counting.seriesReads, []);
  assert.deepEqual(service.rows.map((row) => row.status), ['booked', 'booked', 'cancelled']);
});

test('solo questo: una riga che lo spazio del chiamante non vede è 404, mai una scrittura (backlog:6acf0a73bfc3)', async () => {
  const service = fakeAppointments();
  await bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 3 } }));
  const foreign = contextFor(fakeAppointments());
  await assert.rejects(
    cancelAppointment(foreign, { id: 'a-2', scope: 'single', reason: 'prova' }),
    (error) => error instanceof NotFoundError || error.status === 404,
  );
  await assert.rejects(
    rescheduleAppointment(foreign, {
      id: 'a-2', scope: 'single', startsAt: '2026-11-25T16:00:00.000Z', endsAt: '2026-11-25T17:00:00.000Z',
    }),
    (error) => error instanceof NotFoundError || error.status === 404,
  );
  assert.ok(service.rows.every((row) => row.status === 'booked'));
});

test('ambito largo: following e all sono 409 prima di ogni lettura, anche con id sconosciuto (backlog:6acf0a73bfc3)', async () => {
  const service = fakeAppointments();
  const booked = await bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 3 } }));
  const counting = countingAppointments(service);
  let gets = 0;
  const probe = { ...counting, async get(id) { gets += 1; return service.get(id); } };
  const context = contextFor(probe);
  for (const scope of ['following', 'all']) {
    for (const id of [booked.occurrences[1].id, 'a-sconosciuto']) {
      await assert.rejects(
        cancelAppointment(context, { id, scope, reason: 'prova' }),
        (error) => error.status === 409 && error.code === 'APPOINTMENTS_SERIES_SCOPE_WIDE',
      );
      await assert.rejects(
        rescheduleAppointment(context, {
          id, scope, startsAt: '2026-11-25T16:00:00.000Z', endsAt: '2026-11-25T17:00:00.000Z',
        }),
        (error) => error.status === 409 && error.code === 'APPOINTMENTS_SERIES_SCOPE_WIDE',
      );
    }
  }
  assert.equal(gets, 0);
  assert.deepEqual(counting.seriesReads, []);
  assert.ok(service.rows.every((row) => row.status === 'booked'));
});

test('solo questo su riga di serie con legame Google: 409 APPOINTMENTS_SERIES_SCOPE_GOOGLE, griglia invariata (backlog:6acf0a73bfc3)', async () => {
  const service = fakeAppointments();
  const booked = await bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 3 } }));
  const pushes = [];
  const context = {
    ...contextFor(service),
    calendarSync: {
      readAppointmentDetail: seriesDetail(service),
      async pushAppointment(...args) { pushes.push(args); return {}; },
    },
  };
  await assert.rejects(
    cancelAppointment(context, { id: booked.occurrences[0].id, scope: 'single', reason: 'prova' }),
    (error) => error.status === 409 && error.code === 'APPOINTMENTS_SERIES_SCOPE_GOOGLE',
  );
  await assert.rejects(
    rescheduleAppointment(context, {
      id: booked.occurrences[0].id, scope: 'single',
      startsAt: '2026-11-18T16:00:00.000Z', endsAt: '2026-11-18T17:00:00.000Z',
    }),
    (error) => error.status === 409 && error.code === 'APPOINTMENTS_SERIES_SCOPE_GOOGLE',
  );
  assert.ok(service.rows.every((row) => row.status === 'booked'));
  assert.equal(service.rows[0].startsAt, '2026-11-17T16:00:00.000Z');
  assert.deepEqual(pushes, []);
  // A row without a link stays a local-only change, as on main.
  await cancelAppointment(context, { id: booked.occurrences[1].id, scope: 'single', reason: 'prova' });
  assert.deepEqual(service.rows.map((row) => row.status), ['booked', 'cancelled', 'booked']);
});

test('riga di serie senza legame + calendar nella richiesta: 409 e nessuna spinta (backlog:6acf0a73bfc3)', async () => {
  const service = fakeAppointments();
  const booked = await bookAppointment(contextFor(service), booking({ recurrence: { kind: 'weekly', count: 3 } }));
  const pushes = [];
  const context = {
    ...contextFor(service),
    calendarSync: {
      async readAppointmentDetail() { return { sync: null }; },
      async pushAppointment(...args) { pushes.push(args); return {}; },
    },
  };
  await assert.rejects(
    cancelAppointment(context, { id: booked.occurrences[1].id, scope: 'single', reason: 'prova', spaceId: 'space-1', calendar: { calendarId: 'cal-1' } }),
    (error) => error.status === 409 && error.code === 'APPOINTMENTS_SERIES_CALENDAR_UNAVAILABLE',
  );
  await assert.rejects(
    rescheduleAppointment(context, {
      id: booked.occurrences[1].id, scope: 'single', spaceId: 'space-1', calendar: { calendarId: 'cal-1' },
      startsAt: '2026-11-25T16:00:00.000Z', endsAt: '2026-11-25T17:00:00.000Z',
    }),
    (error) => error.status === 409 && error.code === 'APPOINTMENTS_SERIES_CALENDAR_UNAVAILABLE',
  );
  assert.deepEqual(pushes, []);
  assert.ok(service.rows.every((row) => row.status === 'booked'));
});

test('backlog:0f2ae629e09b — annuale, feriali e personalizza si espandono dalla data scelta', () => {
  const TUE_MS = Date.parse('2026-12-01T16:00:00.000Z'); // martedì 17:00 Roma
  const day = (slot) => slot.startsAt.slice(0, 10);
  const yearly = expandRecurrence({ startsAtMs: TUE_MS, endsAtMs: TUE_MS + 3600000, recurrence: { kind: 'yearly', count: 3 } });
  assert.deepEqual(yearly.map(day), ['2026-12-01', '2027-12-01', '2028-12-01']);
  const leapMs = Date.parse('2028-02-29T10:00:00.000Z');
  const leap = expandRecurrence({ startsAtMs: leapMs, endsAtMs: leapMs + 3600000, recurrence: { kind: 'yearly', count: 2 } });
  assert.deepEqual(leap.map(day), ['2028-02-29', '2032-02-29'], '29 febbraio salta gli anni comuni');
  const weekdays = expandRecurrence({ startsAtMs: TUE_MS, endsAtMs: TUE_MS + 3600000, recurrence: { kind: 'weekdays', count: 5 } });
  assert.deepEqual(weekdays.map(day), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']);
  const custom = expandRecurrence({
    startsAtMs: TUE_MS, endsAtMs: TUE_MS + 3600000,
    recurrence: { kind: 'custom', unit: 'week', interval: 2, days: [2, 4], count: 4 },
  });
  assert.deepEqual(custom.map(day), ['2026-12-01', '2026-12-03', '2026-12-15', '2026-12-17']);
  const every3 = expandRecurrence({ startsAtMs: TUE_MS, endsAtMs: TUE_MS + 3600000, recurrence: { kind: 'custom', unit: 'day', interval: 3, until: '2026-12-10' } });
  assert.deepEqual(every3.map(day), ['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-10']);
  assert.throws(() => validateRecurrence({ kind: 'custom', unit: 'week', days: [8], count: 2 }), ValidationError);
  assert.throws(() => validateRecurrence({ kind: 'custom', unit: 'month', days: [2], count: 2 }), ValidationError);
  assert.throws(() => validateRecurrence({ kind: 'weekdays', interval: 2, count: 2 }), ValidationError);
  assert.throws(() => validateRecurrence({ kind: 'custom', unit: 'week' }), ValidationError, 'senza fine non si prenota');
});
