// @ts-check

// Home under a space mount (BO-F3-04 — backlog:8e07adfee555).
//
// When the shell is served at the domain root the home is the framework demo
// dashboard (apps/admin/public/admin-demo.js). When the same shell is mounted
// for a space (createAdminShellMount with a basePath such as `/bo`), a space
// user must never see that demo: the home is the Oggi screen from the
// approved prototype — a greeting with a one-sentence recap, the Advisor with
// its actions, the progress bar, today's agenda, the pre-call brief with
// clickable sources, and the invite for the missing channels — with no
// invented data anywhere.
//
// Conventions follow apps/admin/public/admin-shell.js: the model builders are
// pure and DOM-free (unit-tested under node:test without a browser) and the
// renderer uses DOM APIs only — createElement + textContent/setAttribute —
// never innerHTML with data, so hostile record strings are inert text,
// never markup.
//
// What it reuses, never duplicates (MEM_ACC_REUSE):
// - reads: the generic /api/modules/:module/records surface over the native
//   record modules of packages/work (work-task), packages/appointments
//   (appointment), packages/channels (channel-connection),
//   packages/interactions (interaction-message, interaction-call) and
//   packages/site-forms (site-form-submission);
// - writes: the work-task `complete` module action, the same server path the
//   Work section uses — executing from Oggi re-reads the cited record first
//   and refuses on drift, so no action ever runs on stale data;
// - labels: CONNECTOR_CATALOG from admin-connectors.js for the channel
//   invite — one Italian label list, not two;
// - the backoffice tokens and rows of styles.css (bo-*), single column under
//   700px like every other backoffice screen.

import { CONNECTOR_CATALOG, matchAdapters } from './admin-connectors.js';
import { customerInitials, isStaleRead } from './admin-core.js';
import { NINE_CHANNEL_IDS, channelConnectRoute, channelConnectionCount, channelState, countedChannel, mergeProfileConnections } from './admin-channels-count.js';
import { syncChannelCount, syncChannelTable, withProfileConnections } from './admin-sync.js';
import { bindAdminMutations } from './admin-submission.js';
import { isNotificationMessage, memberText, nameFromProfile, plural, readableName } from './admin-labels.js';
import { labelFromEmail, reviveCorrespondents, senderAddress, teamCorrespondents, teamWroteTo } from './admin-sender-kind.js';
import { MESSAGE_NO_TEXT, messagePreview } from './admin-message-preview.js';
import { clientiViewHash, writePendingCalendarEvent, writePendingClientiView } from './admin-prefill.js';

/**
 * Framework demo strings. None of them may reach a space user: the mount
 * serves no demo markup (see admin-demo.js) and the Oggi screen below renders
 * none of them. Tests assert both.
 */
export const DEMO_STRINGS = Object.freeze([
  'Commercial logic',
  'Run demo',
  'Opportunities',
  'Approvals',
  'Workflow traces',
]);

/**
 * Whether the shell runs mounted for a space. The mount injects
 * `<meta name="admin-base" content="/bo">` (or the fuller public path);
 * the standalone server owns the domain root, so the prefix is empty there.
 * @param {unknown} adminBase
 */
export function isSpaceMount(adminBase) {
  return typeof adminBase === 'string' && adminBase !== '';
}

/**
 * Time-aware Italian greeting for the given hour of day (0-23).
 * backlog:acd136b3cd5d: the night reads «Buonanotte» (22–5), never
 * «Buonasera» at 4 in the morning.
 * @param {unknown} hour
 */
export function greetingForHour(hour) {
  if (typeof hour !== 'number' || !Number.isFinite(hour)) return 'Buongiorno';
  if (hour >= 5 && hour < 12) return 'Buongiorno';
  if (hour >= 12 && hour < 18) return 'Buon pomeriggio';
  if (hour >= 18 && hour < 22) return 'Buonasera';
  return 'Buonanotte';
}

/**
 * The date line above the greeting, in Italian ("Lunedì 19 ottobre").
 * Always the real current date — never a fixed showcase date.
 * @param {Date} [now]
 */
export function oggiDateLine(now = new Date()) {
  const text = new Intl.DateTimeFormat('it-IT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Links to the screens that are already delivered: the shell's available
 * voices, minus Oggi itself (the open screen). Disabled voices stay out —
 * they name the story that delivers them in the sidebar already, and the
 * home must never link a screen that is not there.
 * @param {Array<{ id?: unknown, label?: unknown, route?: unknown, available?: unknown }>} shellItems
 */
export function buildOggiLinks(shellItems) {
  if (!Array.isArray(shellItems)) return [];
  const links = [];
  for (const item of shellItems) {
    if (item == null || item.id === 'oggi') continue;
    if (item.available !== true) continue;
    if (typeof item.route !== 'string' || item.route === '') continue;
    if (typeof item.label !== 'string' || item.label === '') continue;
    links.push({ id: item.id, label: item.label, route: item.route });
  }
  return links;
}

// ---------------------------------------------------------------------------
// Rome clock. Whoever uses the app always sees Rome time: instants are
// formatted with timeZone 'Europe/Rome', never as UTC or ISO.
// ---------------------------------------------------------------------------

/** IANA zone for every time shown in Oggi. */
export const OGGI_TIME_ZONE = 'Europe/Rome';

/**
 * Parse a Date or ISO string, null when it is not a real instant.
 * @param {unknown} value
 */
function toInstant(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' && value !== '') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

/**
 * Rome calendar day of an instant, 'YYYY-MM-DD', null when unparsable.
 * @param {unknown} value
 */
export function romeDayKey(value) {
  const instant = toInstant(value);
  if (!instant) return null;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: OGGI_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(instant);
  } catch {
    return null;
  }
}

/**
 * Rome hour of day of an instant (0-23), null when unparsable.
 * backlog:acd136b3cd5d: the greeting reads Rome, never the device clock —
 * a laptop abroad at 20:00 local still greets a Roman midnight correctly.
 * @param {unknown} value
 */
export function romeHour(value) {
  const instant = toInstant(value);
  if (!instant) return null;
  try {
    const parts = new Intl.DateTimeFormat('it-IT', {
      timeZone: OGGI_TIME_ZONE, hour: 'numeric', hourCycle: 'h23',
    }).formatToParts(instant);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? NaN);
    return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
  } catch {
    return null;
  }
}

/**
 * Rome clock time of an instant, 'HH:MM', null when unparsable.
 * @param {unknown} value
 */
export function romeTime(value) {
  const instant = toInstant(value);
  if (!instant) return null;
  try {
    return new Intl.DateTimeFormat('it-IT', {
      timeZone: OGGI_TIME_ZONE, hour: '2-digit', minute: '2-digit',
    }).format(instant);
  } catch {
    return null;
  }
}

/**
 * Short Italian day for motives and agenda meta ("19 ott"), null when
 * unparsable. Never the year: motives talk about this season's records.
 * @param {unknown} value
 */
export function romeShortDay(value) {
  const instant = toInstant(value);
  if (!instant) return null;
  try {
    return new Intl.DateTimeFormat('it-IT', {
      timeZone: OGGI_TIME_ZONE, day: 'numeric', month: 'short',
    }).format(instant).replace(/\./g, '');
  } catch {
    return null;
  }
}

/**
 * Day and full month on the Rome calendar («12 novembre»), null when
 * unparsable (backlog:7d30fb517785: Oggi writes dates the way a person
 * does, never «12 nov»). Never the year, like romeShortDay.
 * @param {unknown} value
 */
export function romeLongDay(value) {
  const instant = toInstant(value);
  if (!instant) return null;
  try {
    return new Intl.DateTimeFormat('it-IT', {
      timeZone: OGGI_TIME_ZONE, day: 'numeric', month: 'long',
    }).format(instant);
  } catch {
    return null;
  }
}

/**
 * The Rome calendar day `shift` days from `now`'s Rome day, 'YYYY-MM-DD',
 * null when `now` is not a real instant. Calendar arithmetic on the Rome
 * date, never `now` ± 24 h: a 23 h or 25 h day (the DST change on the last
 * Sunday of March and October) would skip or repeat a day (review #746).
 * @param {unknown} now
 * @param {number} shift
 */
export function romeDayKeyShift(now, shift) {
  const key = romeDayKey(now);
  if (key === null) return null;
  const [year, month, day] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + shift)).toISOString().slice(0, 10);
}

/**
 * A day as Oggi writes it after a preposition (backlog:7d30fb517785,
 * production 10/11: «Appuntamento di 12 nov»): «oggi», «ieri», «domani» on
 * those Rome days, else the day with its article — `del` gives «del 12
 * novembre» / «dell'8 novembre», `il` gives «il 12 novembre» / «l'8
 * novembre». Null when unparsable.
 * @param {unknown} value
 * @param {Date} now
 * @param {'del' | 'il'} article
 */
export function romeDayPhrase(value, now, article) {
  const key = romeDayKey(value);
  if (key === null) return null;
  const near = [[0, 'oggi'], [-1, 'ieri'], [1, 'domani']].find(([shift]) => romeDayKeyShift(now, shift) === key);
  if (near) return article === 'del' ? `di ${near[1]}` : near[1];
  const long = romeLongDay(value);
  if (long === null) return null;
  // «l'8», «l'11», «l'1»: the number is read with a vowel.
  const elided = /^(1|8|11) /.test(long);
  if (article === 'del') return elided ? `dell\u2019${long}` : `del ${long}`;
  return elided ? `l\u2019${long}` : `il ${long}`;
}

/**
 * Whether an instant falls on the Rome-calendar day of `now`.
 * @param {unknown} value
 * @param {Date} [now]
 */
export function isTodayInRome(value, now = new Date()) {
  const day = romeDayKey(value);
  if (day === null) return false;
  return day === romeDayKey(now);
}

/**
 * Whether an appointment still lies ahead (backlog:5e703a7bb397): its end
 * is after `now` — a slot already over leaves «Ti resta» and never offers
 * «Prepara», while a call in progress still counts. Rows with no readable
 * `endsAt` keep the start rule, so a missing end never hides a call. Same
 * mark rule as nextAppointment: without a real `now` nothing is filtered.
 * @param {Record<string, any>} row
 * @param {Date} [now]
 */
function endsAfterNow(row, now) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return true;
  const end = toInstant(row?.endsAt);
  if (end !== null) return end.getTime() > now.getTime();
  const start = toInstant(row?.startsAt);
  if (start === null) return false;
  return start.getTime() >= now.getTime();
}

// ---------------------------------------------------------------------------
// Advisor actions. Every action cites the record that motivates it — the
// `record` triple (module, id, href) is mandatory, never optional, so an
// action can never render without something real to point at. Status-note
// style (admin-assistant.js) value objects: frozen, DOM-free.
// ---------------------------------------------------------------------------

/** Display bound per read and cap on the advisor list: both disclosed on screen. */
export const OGGI_READ_LIMIT = 100;
export const ADVISOR_ACTION_LIMIT = 10;
/**
 * The pilot's in-flight ceiling for Oggi's first load: never more reads
 * flying together than this, dependents included (backlog:57994a8c7287).
 */
export const OGGI_MAX_IN_FLIGHT = 6;

/**
 * One shared queue for every read of a load: the wrapped client runs at
 * most `max` requests at once, the rest wait their turn. Fail-soft like
 * before — a refused read still rejects to its own caller, and the queue
 * keeps flowing.
 * @param {{ request: (path: string, options?: any) => Promise<any> }} client
 * @param {number} [max]
 */
function createReadGate(client, max = OGGI_MAX_IN_FLIGHT) {
  let flying = 0;
  /** @type {Array<() => void>} */
  const waiting = [];
  const pump = () => {
    while (flying < max && waiting.length > 0) {
      const next = waiting.shift();
      flying += 1;
      next();
    }
  };
  return {
    ...client,
    request(path, options) {
      return new Promise((resolve, reject) => {
        waiting.push(() => {
          Promise.resolve()
            .then(() => client.request(path, options))
            .then(resolve, reject)
            .finally(() => {
              flying -= 1;
              pump();
            });
        });
        pump();
      });
    },
  };
}

/**
 * Voce 5fc6709109fa: a read discarded as stale (its screen moved on — a
 * space switch while the load was flying) proves nothing about the space,
 * so the load re-issues it instead of painting it as a refusal. Bounded:
 * after `attempts` stale answers the failure stands and the section
 * degrades honest like any other refusal, never in a loop.
 * @param {() => Promise<any>} work one read attempt
 * @param {{ attempts?: number }} [options]
 */
const OGGI_STALE_ATTEMPTS = 3;
async function readFresh(work, { attempts = OGGI_STALE_ATTEMPTS } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      lastError = error;
      if (!isStaleRead(error)) throw error;
    }
  }
  throw lastError;
}

/**
 * @param {unknown} value
 */
function nonEmptyText(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * @param {unknown} value
 */
function isCanonicalModule(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value);
}

/**
 * Encode one path segment for a hash route: a hostile id never becomes a
 * lookup outside its own segment.
 * @param {unknown} value
 */
function segment(value) {
  return encodeURIComponent(String(value ?? ''));
}

/**
 * Customer-card route for a host-owned subject, null when the subject cannot
 * open a scheda (package-owned or malformed). The appointment record detail
 * stays the fallback, so the agenda never holds a dead link.
 * @param {{ subjectOwner?: unknown, subjectResource?: unknown, subjectId?: unknown }} subject
 */
export function cardHrefForSubject(subject) {
  if (subject?.subjectOwner !== 'host') return null;
  if (!isCanonicalModule(subject.subjectResource)) return null;
  const id = nonEmptyText(subject.subjectId);
  if (!id) return null;
  return `#/customer-card/${subject.subjectResource}/${segment(id)}`;
}

/**
 * @param {string} module
 * @param {unknown} id
 */
export function recordDetailHref(module, id) {
  return `#/modules/${module}/${segment(id)}`;
}

/** The Calendario route an appointment opens on when no scheda resolves. */
export const CALENDAR_ROUTE = '#/calendario';

/**
 * The event the Calendario opens for one appointment (backlog:bd5e84545021,
 * production 11/11: «Fonti: Appuntamento delle 12:00» opened the technical
 * record page `#/modules/appointment/<id>`, in English, with a Save button
 * on a read-only module): its id and its Rome day, so the calendar shows
 * that week with the event selected. Null when the row has no id or no
 * readable start.
 * @param {Record<string, any> | null | undefined} appointment
 * @returns {{ id: string, day: string, member?: string } | null}
 */
export function calendarEventOf(appointment) {
  const id = nonEmptyText(appointment?.id);
  const day = romeDayKey(appointment?.startsAt);
  if (!id || !day) return null;
  // The member holding the slot rides along (review Muse #792): the
  // calendar loads and shows them even when its filters left them out.
  const member = nonEmptyText(appointment?.teamMemberId);
  return Object.freeze(member ? { id, day, member } : { id, day });
}

/**
 * Label shown for the cited record: the stored snapshot label when present,
 * otherwise the one fallback of Oggi — never a technical `resource · id`
 * (the screen must never print labels like "lead · lead-1").
 * @param {{ subjectLabel?: unknown, subjectResource?: unknown, subjectId?: unknown }} row
 */
function subjectDisplayLabel(row, names = {}) {
  // The customer's readable name first (backlog:5083e7a77c26, production
  // 08/11: the brief read «il cliente · 10 nov alle 11:00» for Fio Neri —
  // the channel syncs store no subject label on the appointment): the
  // profile name read for that subject, else the stored label, and the one
  // fallback (backlog:1f846205b9a3) only when no name exists at all.
  return subjectName(row, names) ?? APPOINTMENT_GUEST_LABEL;
}

/**
 * The one name rule of Oggi (backlog:8763c6f1a9b0): the profile name read
 * for the subject, else the stored label, null when neither is a name. The
 * agenda, the advisor card and «Prima della prossima call» all read it, so
 * the same appointment never says Fio Neri in one place and «un ospite da
 * confermare» in another.
 * @param {{ subjectLabel?: unknown, subjectResource?: unknown, subjectId?: unknown }} row
 * @param {Record<string, string|null>} [names] profile names by `resource:id`
 * @returns {string | null}
 */
function subjectName(row, names = {}) {
  const key = inboxSubjectKey(row);
  const fromProfile = key && names !== null && typeof names === 'object' && Object.hasOwn(names, key)
    ? readableName(nonEmptyText(names[key])) : null;
  return fromProfile ?? readableName(nonEmptyText(row?.subjectLabel));
}

/**
 * The one fallback of Oggi (backlog:1f846205b9a3): with no stored or
 * profile name the screen waits with this neutral placeholder — never a
 * presumed customer. The next-call card (verification 09/11, backlog
 * 1a3a0ba236c0) must not print «il cliente» before the name, and since
 * this item the agenda and the advisor read the same words.
 */
const APPOINTMENT_GUEST_LABEL = 'un ospite da confermare';

/**
 * @param {{ subjectLabel?: unknown, subjectResource?: unknown, subjectId?: unknown }} appointment
 * @param {Record<string, string|null>} [names] profile names by `resource:id`
 */
function appointmentGuestName(appointment, names = {}) {
  return subjectName(appointment, names);
}

/**
 * One advisor action from an open follow-up. The CTA completes the real
 * work-task (same server action the Work section uses); the motive names the
 * record that opened it.
 * @param {Record<string, any>} task an open work-task row
 */
/**
 * The prototype's row badge: a short human mark (initials of the person the
 * action is about), never a record id or a kind code.
 * @param {unknown} label
 */
const OGGI_CHANNEL_TILES = Object.freeze({ whatsapp: 'WA', instagram: 'IG', facebook: 'FB', tiktok: 'TT', email: '@', phone: 'TEL', voice: 'TEL', sms: 'SMS', web: 'WEB', stripe: 'S', calendar: 'CAL' });
/** The prototype's channel tile mark, or null when the channel is unknown. */
function channelTile(channel) {
  return OGGI_CHANNEL_TILES[String(channel ?? '').toLowerCase()] ?? null;
}

/**
 * The prototype's primary-action verb per channel: the card does what the
 * channel asks (reply, call, send), it never says the generic "Completa".
 * Channels the prototype shows no card for keep the generic verb — the run
 * behind the button is unchanged (the work-task `complete` action), only
 * the word on it follows the prototype.
 * @param {unknown} channel
 */
const OGGI_CHANNEL_CTA = Object.freeze({
  email: 'Invia follow-up',
  whatsapp: 'Rispondi',
  sms: 'Rispondi',
  tiktok: 'Rispondi',
  phone: 'Chiama',
  voice: 'Chiama',
  instagram: 'Riscrivi',
  stripe: 'Invia promemoria',
});
/** The prototype's CTA verb for the channel, or null when it has none. */
function channelCta(channel) {
  return OGGI_CHANNEL_CTA[String(channel ?? '').toLowerCase()] ?? null;
}

/**
 * The row badge's initials: the one rule every screen reads
 * (`customerInitials`, admin-core.js — first and last word, «UX Esplorativo
 * 1111 B» → «UB»), so a customer reads the same in Oggi, Clienti and the
 * scheda (backlog:bd5e84545021).
 * @param {unknown} label
 */
function badgeInitials(label) {
  return customerInitials(label);
}

/**
 * One advisor action from a written commitment (backlog:df9e199eb4ef
 * follow-up): a promise the team wrote, or a customer request left
 * unanswered. The CTA opens the customer record the commitment is about —
 * creating the reminder and the durable «Ignora» are the declared
 * follow-up (no store for either exists yet), so the card navigates
 * instead of inventing a write. The note says the extraction used no AI:
 * it is synchronous by construction, identical with the AI off.
 * Malformed commitments (no key, no quote) contribute nothing, never a
 * crash — same contract as the advisor signals.
 * @param {Record<string, any>} commitment an open commitment from the `/api/oggi/commitments` feed
 * @param {Record<string, string|null>} [names] profile names by `resource:id`
 */
/** Commitment kinds, mirrored from packages/agents (the feed carries them; the bundle cannot import the package). */
const COMMITMENT_CUSTOMER_REQUEST = 'customer-request';

function commitmentAction(commitment, names = {}, now = new Date()) {
  const key = nonEmptyText(commitment?.key);
  const quote = nonEmptyText(commitment?.quote);
  if (!key || !quote) return null;
  const customerRef = commitment?.customerRef ?? {};
  const subjectResource = nonEmptyText(customerRef?.subjectResource);
  const subjectId = nonEmptyText(customerRef?.subjectId);
  const label = subjectName({ subjectResource, subjectId }, names) ?? APPOINTMENT_GUEST_LABEL;
  const dueLabel = nonEmptyText(commitment?.dueLabel);
  const written = romeDayPhrase(commitment?.occurredAt, now, 'il');
  const when = dueLabel !== null ? `, scade ${dueLabel}` : '';
  const wrote = written !== '' ? ` scritto${written}` : ' scritto';
  const why = commitment?.kind === COMMITMENT_CUSTOMER_REQUEST
    ? `Richiesta senza risposta${wrote}${when} — ${label}: «${quote}».`
    : `Impegno scritto${wrote}${when} — ${label}: «${quote}».`;
  const card = subjectResource && subjectId
    ? cardHrefForSubject({ subjectOwner: 'host', subjectResource, subjectId })
    : null;
  const sourceKind = commitment?.source?.kind === 'note' ? 'work-activity' : 'interaction-message';
  const sourceId = nonEmptyText(commitment?.source?.id);
  const href = card ?? (sourceId !== null ? recordDetailHref(sourceKind, sourceId) : null);
  return Object.freeze({
    id: `bo04:commitment:${key}`,
    kind: commitment?.kind === COMMITMENT_CUSTOMER_REQUEST ? 'commitment-request' : 'commitment-promise',
    mono: '✦',
    channel: null,
    title: quote,
    why,
    note: 'Rilevato dagli scritti, senza AI.',
    cta: card !== null ? 'Apri scheda' : 'Vedi fonte',
    run: 'open',
    href,
    record: Object.freeze({
      module: sourceKind, id: sourceId, label: `Impegno di ${label}`, href,
    }),
    snapshot: Object.freeze({
      quote: commitment?.quote ?? null,
      occurredAt: commitment?.occurredAt ?? null,
      dueAt: commitment?.dueAt ?? null,
    }),
  });
}

function followupAction(task, now = new Date()) {
  const id = nonEmptyText(task?.id);
  if (!id) return null;
  const title = nonEmptyText(task?.title) ?? 'Follow-up';
  const label = subjectDisplayLabel(task);
  // «aperto l'8 novembre», «aperto ieri» (backlog:7d30fb517785).
  const opened = romeDayPhrase(task?.openedAt, now, 'il');
  const why = `Follow-up aperto${opened ? ` ${opened}` : ''}: ${label}.`;
  return Object.freeze({
    id: `bo04:followup:${id}`,
    kind: 'followup',
    mono: channelTile(task?.channel) ?? badgeInitials(label),
    channel: nonEmptyText(task?.channel) ?? null,
    note: nonEmptyText(task?.note) ?? null,
    title,
    why,
    cta: channelCta(task?.channel) ?? 'Completa',
    run: 'complete-task',
    href: `#/work/${segment(id)}`,
    record: Object.freeze({
      module: 'work-task', id, label, href: `#/work/${segment(id)}`,
    }),
    snapshot: Object.freeze({
      status: task?.status ?? null,
      dueAt: task?.dueAt ?? null,
      title: task?.title ?? null,
    }),
  });
}

/**
 * One advisor action preparing today's next appointment. The CTA opens the
 * customer scheda (or the appointment record when no scheda resolves): the
 * preparation itself happens on fresh reads there, so this run navigates
 * rather than duplicating a mutation the scheda already owns.
 * @param {Record<string, any>} appointment a booked/confirmed appointment row
 * @param {Record<string, string|null>} [names] profile names by `resource:id`
 */
function appointmentPrepAction(appointment, names = {}, pendingNames = false) {
  const id = nonEmptyText(appointment?.id);
  if (!id) return null;
  const time = romeTime(appointment?.startsAt);
  if (!time) return null;
  const label = appointmentGuestName(appointment, names) ?? APPOINTMENT_GUEST_LABEL;
  const card = cardHrefForSubject(appointment);
  const calendarEvent = card === null ? calendarEventOf(appointment) : null;
  const href = card ?? CALENDAR_ROUTE;
  return Object.freeze({
    id: `bo04:appointment:${id}`,
    kind: 'appointment-prep',
    mono: 'CAL',
    channel: 'calendar',
    title: `Prepara la call con ${label}`,
    why: `Appuntamento oggi alle ${time} con ${label}.`,
    cta: card !== null ? 'Apri scheda' : 'Apri evento',
    run: 'open',
    href,
    calendarEvent,
    // backlog:bd5e84545021: the customer name arrives with the profile
    // reads; until then the card shows a grey bar, never a stand-in.
    namePending: pendingNames && inboxSubjectKey(appointment) !== null,
    record: Object.freeze({
      module: 'appointment', id, label: `Appuntamento delle ${time} con ${label}`, href,
    }),
    snapshot: Object.freeze({
      status: appointment?.status ?? null,
      startsAt: appointment?.startsAt ?? null,
    }),
  });
}

// ---------------------------------------------------------------------------
// Signals (backlog:d08331558c50). A signal is never a page: an internal fact
// — a missed appointment, a thread waiting days for an answer, a website
// form with no answer yet — surfaces in Oggi as the motive of one proposed
// action, each row citing the record the signal was read from. Handled
// means resolved at the record: a recompute drops every signal whose record
// moved on (the appointment rebooked, the thread answered or closed, the
// form decided) — the same contract the follow-up rows keep. Triage only
// attenuates the paint; it never invents domain state.
// ---------------------------------------------------------------------------

/** Days of customer silence before Oggi proposes a follow-up. */
export const SIGNAL_SILENCE_DAYS = 3;

/**
 * Submission states still waiting for the team's answer. `accepted` is the
 * successfully-ingested request (inbound message logged, reply channels
 * known) — it waits like `pending`/`needs-review` until the team answers in
 * its conversation. Only `rejected` (spam) never signals.
 */
const OPEN_FORM_STATUSES = Object.freeze(['pending', 'needs-review', 'accepted']);

/**
 * Whether the team already answered an accepted website-form request: its
 * conversation is closed, or it holds a non-inbound message newer than the
 * request itself (same contract as silent threads: the latest word is ours).
 * Without a linked conversation, or without a readable request date, the
 * request still waits — the row stays rather than hiding work.
 * @param {Record<string, any>} submission an accepted site-form-submission row
 * @param {Array<Record<string, any>>} messages inbox message rows
 * @param {Array<Record<string, any>>} conversations inbox conversation rows
 */
function formConversationAnswered(submission, messages, conversations) {
  const conversationId = nonEmptyText(submission?.conversationId);
  if (!conversationId) return false;
  const conversation = (Array.isArray(conversations) ? conversations : [])
    .find((entry) => nonEmptyText(entry?.id) === conversationId) ?? null;
  if (conversation != null && conversation?.status === 'closed') return true;
  const since = Date.parse(String(submission?.occurredAt ?? ''));
  if (!Number.isFinite(since)) return false;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message == null) continue;
    if (nonEmptyText(message?.conversationId) !== conversationId) continue;
    if (message?.direction === 'inbound') continue;
    const at = Date.parse(String(message?.occurredAt ?? ''));
    if (Number.isFinite(at) && at > since) return true;
  }
  return false;
}

/**
 * One signal action for an appointment the customer missed: rebook it.
 * Anything but `no-show` (done, cancelled, rebooked) drops the row on the
 * next recompute — that is the handled state, no extra flag.
 * @param {Record<string, any>} appointment a no-show appointment row
 * @param {Date} [now]
 * @param {Record<string, string|null>} [names] profile names by `resource:id`
 */
export function missedAppointmentSignal(appointment, now = new Date(), names = {}) {
  const id = nonEmptyText(appointment?.id);
  if (!id) return null;
  if (appointment?.status !== 'no-show') return null;
  const time = romeTime(appointment?.startsAt);
  const day = romeDayPhrase(appointment?.startsAt, now, 'del');
  if (!time || !day) return null;
  const label = subjectDisplayLabel(appointment, names);
  const card = cardHrefForSubject(appointment);
  const calendarEvent = card === null ? calendarEventOf(appointment) : null;
  const href = card ?? CALENDAR_ROUTE;
  return Object.freeze({
    id: `bo04:signal:missed-appointment:${id}`,
    kind: 'signal',
    mono: 'CAL',
    channel: 'calendar',
    title: `Riprogramma con ${label}`,
    why: `Ha saltato l'appuntamento ${day} alle ${time}: richiamalo per fissarne un altro.`,
    cta: 'Riprogramma',
    run: 'open',
    href,
    calendarEvent,
    record: Object.freeze({
      module: 'appointment', id, label: `Appuntamento delle ${time} con ${label}`, href,
    }),
    snapshot: Object.freeze({
      status: 'no-show',
      startsAt: appointment?.startsAt ?? null,
    }),
  });
}

/**
 * One signal action for a thread whose latest message is the customer's and
 * is older than SIGNAL_SILENCE_DAYS: send a follow-up. Automated mail is
 * never a waiting person — the same notification rule as «Da rispondere»
 * (`isNotificationMessage` over the page base) filters it here too. An
 * answered or closed thread drops the row on the next recompute.
 * @param {Record<string, any>} message the thread's latest inbound message row
 * @param {{ conversation?: Record<string, any> | null, now?: Date, names?: Record<string, string|null>, ownAddresses?: Array<string>, correspondents?: { conversations: Set<string>, addresses: Set<string> } | null }} [options]
 */
export function silentThreadSignal(message, { conversation = null, now = new Date(), names = {}, ownAddresses = [], correspondents = null } = {}) {
  const id = nonEmptyText(message?.id);
  if (!id) return null;
  if (message?.direction !== 'inbound') return null;
  const at = Date.parse(String(message?.occurredAt ?? ''));
  if (!Number.isFinite(at)) return null;
  if (now.getTime() - at < SIGNAL_SILENCE_DAYS * 24 * 60 * 60 * 1000) return null;
  if (conversation != null && conversation?.status === 'closed') return null;
  const channel = String(message?.channel ?? conversation?.channel ?? '').toLowerCase();
  const subject = {
    subjectOwner: message?.subjectOwner ?? conversation?.subjectOwner,
    subjectResource: message?.subjectResource ?? conversation?.subjectResource,
    subjectId: message?.subjectId ?? conversation?.subjectId,
  };
  const handle = nonEmptyText(message?.remoteHandle) ?? nonEmptyText(conversation?.remoteHandle);
  const machine = isNotificationMessage(
    { ...message, channel, remoteHandle: handle },
    {
      ownAddresses,
      labels: [conversation?.subjectLabel],
      weWrote: correspondents != null
        ? teamWroteTo(correspondents, { ...message, remoteHandle: handle })
        : false,
    },
  );
  if (machine) return null;
  const key = inboxSubjectKey(subject);
  const label = (key && names != null && typeof names === 'object' && Object.hasOwn(names, key)
    ? readableName(nonEmptyText(names[key])) : null)
    ?? realLabel(conversation?.subjectLabel)
    ?? realLabel(message?.subjectLabel)
    ?? handle
    ?? 'Contatto senza nome';
  const waited = waitedFor(message?.occurredAt, now);
  const channelName = OGGI_CHANNEL_NAMES[channel] ?? null;
  const card = cardHrefForSubject(subject);
  const href = card ?? recordDetailHref('conversation', nonEmptyText(message?.conversationId) ?? id);
  return Object.freeze({
    id: `bo04:signal:silent-thread:${id}`,
    kind: 'signal',
    mono: channelTile(channel) ?? badgeInitials(label),
    channel: channel === '' ? null : channel,
    title: `Manda un follow-up a ${label}`,
    why: `Nessuna risposta ${waited}${channelName ? ` su ${channelName}` : ''}: l'ultimo messaggio è del cliente.`,
    cta: channelCta(channel) ?? 'Rispondi',
    run: 'open',
    href,
    record: Object.freeze({
      module: 'interaction-message', id, label: `Messaggio di ${label}`, href,
    }),
    snapshot: Object.freeze({
      direction: 'inbound',
      occurredAt: message?.occurredAt ?? null,
    }),
  });
}

/**
 * One signal action for a website-form request still waiting for the team's
 * answer: answer on the channel the visitor can read (MEM_ACC_GOAL: WhatsApp
 * when there is a phone number, email when there is only an email, both when
 * there are both). `rejected` (spam) never signals; an `accepted` request
 * drops the row on the next recompute only when its conversation shows the
 * team's answer (a newer non-inbound message) or is closed.
 * @param {Record<string, any>} submission a site-form-submission row
 * @param {{ messages?: Array<Record<string, any>>, conversations?: Array<Record<string, any>> }} [context] inbox rows to tell an answered form apart
 */
export function siteFormSignal(submission, { messages = [], conversations = [] } = {}) {
  const id = nonEmptyText(submission?.id);
  if (!id) return null;
  if (!OPEN_FORM_STATUSES.includes(submission?.status)) return null;
  if (submission?.status === 'accepted' && formConversationAnswered(submission, messages, conversations)) return null;
  const fullName = [nonEmptyText(submission?.firstName), nonEmptyText(submission?.lastName)]
    .filter((part) => part !== null).join(' ');
  const label = fullName !== '' ? fullName
    : readableName(nonEmptyText(submission?.subjectLabel)) ?? 'un nuovo contatto';
  const waited = waitedFor(submission?.occurredAt);
  const wantsWhatsapp = submission?.replyWhatsapp === true;
  const wantsEmail = submission?.replyEmail === true;
  const channels = wantsWhatsapp && wantsEmail ? 'su WhatsApp e via email'
    : wantsWhatsapp ? 'su WhatsApp'
    : wantsEmail ? 'via email'
    : 'ai recapiti lasciati';
  const subjectResource = nonEmptyText(submission?.subjectResource);
  const subjectId = nonEmptyText(submission?.subjectId);
  const card = subjectResource && subjectId
    ? cardHrefForSubject({ subjectOwner: 'host', subjectResource, subjectId })
    : null;
  const href = card ?? recordDetailHref('site-form-submission', id);
  return Object.freeze({
    id: `bo04:signal:site-form:${id}`,
    kind: 'signal',
    mono: channelTile('web'),
    channel: 'web',
    title: `Rispondi a ${label}`,
    why: `Richiesta dal sito di ${label}${waited !== '' ? `, ${waited}` : ''}: rispondi ${channels}.`,
    cta: 'Rispondi',
    run: 'open',
    href,
    record: Object.freeze({
      module: 'site-form-submission', id, label: `Richiesta dal sito di ${label}`, href,
    }),
    snapshot: Object.freeze({
      status: submission?.status ?? null,
      occurredAt: submission?.occurredAt ?? null,
    }),
  });
}

/**
 * The deterministic signal list: missed appointments, threads silent past
 * SIGNAL_SILENCE_DAYS, open website forms — in that order. Malformed rows
 * (no id, unreadable date, unknown status) contribute nothing, never a
 * crash. Threads group by conversation like «Da rispondere»: only the
 * latest message of a thread decides, and a thread the team answered last
 * is not silent.
 * @param {{ appointments?: Array<Record<string, any>>, messages?: Array<Record<string, any>>, conversations?: Array<Record<string, any>>, submissions?: Array<Record<string, any>>, now?: Date, names?: Record<string, string|null>, ownAddresses?: Array<string> }} input
 */
export function buildSignalActions({ appointments = [], messages = [], conversations = [], submissions = [], now = new Date(), names = {}, ownAddresses = [] } = {}) {
  const actions = [];
  for (const appointment of Array.isArray(appointments) ? appointments : []) {
    const signal = appointment == null ? null : missedAppointmentSignal(appointment, now, names);
    if (signal) actions.push(signal);
  }
  const byId = new Map();
  for (const conversation of Array.isArray(conversations) ? conversations : []) {
    if (nonEmptyText(conversation?.id)) byId.set(conversation.id, conversation);
  }
  const latest = new Map();
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message == null) continue;
    const key = nonEmptyText(message?.conversationId)
      ?? (nonEmptyText(message?.subjectId) ? `${message.subjectResource ?? ''}:${message.subjectId}:${message.channel ?? ''}` : null);
    const at = Date.parse(String(message?.occurredAt ?? ''));
    if (!key || !Number.isFinite(at)) continue;
    const seen = latest.get(key);
    if (!seen || at > seen.at) latest.set(key, { at, message });
  }
  const correspondents = teamCorrespondents(Array.isArray(messages) ? messages : []);
  for (const [key, { message }] of latest) {
    const conversation = byId.get(key) ?? null;
    const signal = silentThreadSignal(message, { conversation, now, names, ownAddresses, correspondents });
    if (signal) actions.push(signal);
  }
  for (const submission of Array.isArray(submissions) ? submissions : []) {
    const signal = submission == null ? null : siteFormSignal(submission, { messages, conversations });
    if (signal) actions.push(signal);
  }
  return Object.freeze(actions);
}

/**
 * Deterministic advisor list: open follow-ups due (overdue first), the
 * signals (missed appointments, silent threads, open forms), then the
 * preparation of today's next appointment. Capped — the screen says so when
 * the cap hides actions.
 * `pendingNames` (backlog:bd5e84545021): the profile names are still being
 * read — a card whose words depend on them says so (`namePending`).
 * @param {{ tasks?: Array<Record<string, any>>, appointments?: Array<Record<string, any>>, messages?: Array<Record<string, any>>, conversations?: Array<Record<string, any>>, submissions?: Array<Record<string, any>>, ownAddresses?: Array<string>, now?: Date, names?: Record<string, string|null>, pendingNames?: boolean }} input
 */
export function buildAdvisorActions({ tasks = [], appointments = [], messages = [], conversations = [], submissions = [], ownAddresses = [], now = new Date(), names = {}, pendingNames = false, commitments = [] } = {}) {
  const open = (Array.isArray(tasks) ? tasks : [])
    .filter((task) => task != null && task.status === 'open');
  open.sort((a, b) => {
    const left = a?.dueAt == null || a.dueAt === '' ? null : String(a.dueAt);
    const right = b?.dueAt == null || b.dueAt === '' ? null : String(b.dueAt);
    if (left === null && right === null) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const actions = [];
  for (const task of open) {
    const action = followupAction(task, now);
    if (action) actions.push(action);
  }
  // backlog:df9e199eb4ef follow-up: the written commitments the fixed-rule
  // signals cannot see — after the open follow-ups, before the signals.
  for (const commitment of Array.isArray(commitments) ? commitments : []) {
    if (commitment == null) continue;
    const action = commitmentAction(commitment, names, now);
    if (action) actions.push(action);
  }
  // backlog:d08331558c50: the signals read their own records — a missed
  // appointment, a thread silent past SIGNAL_SILENCE_DAYS, an open website
  // form — each as the motive of one proposed action.
  for (const signal of buildSignalActions({ appointments, messages, conversations, submissions, now, names, ownAddresses })) {
    actions.push(signal);
  }
  // backlog:5e703a7bb397: the prep reads the next call still ahead, never
  // an appointment already over — an ended slot must not offer «Prepara».
  const next = nextAppointment(appointments, now);
  if (next !== null) {
    const prep = appointmentPrepAction(next, names, pendingNames === true);
    if (prep) actions.push(prep);
  }
  const capped = actions.length > ADVISOR_ACTION_LIMIT;
  return Object.freeze({
    actions: Object.freeze(actions.slice(0, ADVISOR_ACTION_LIMIT)),
    capped,
  });
}

// ---------------------------------------------------------------------------
// Triage. "Fatto" and "Rimandato a domani" are decisions on the suggestion:
// the map holds only decided suggestions, so a reload recomputes every
// suggestion from its record and drops the ones whose record is gone or
// closed. "Domani" on a follow-up is durable — it runs the work-task
// `postpone` action, moving the due date and writing a timeline note — and
// the triage flag is only the attenuated paint. A durable deferral offers no
// session "Annulla": clearing the flag would display the suggestion as
// undecided while tomorrow's date stays stored. Session-only decisions (the
// pre-call prep, which navigates instead of mutating) keep "Annulla", which
// truly reverses them. Session-local on purpose (same precedent as the
// assistant panel history): the durable facts live in the cited records, and
// triage never invents domain state.
// ---------------------------------------------------------------------------

/**
 * @param {unknown} actionId
 */
function isTriageKey(actionId) {
  return typeof actionId === 'string' && actionId !== '' && actionId.length <= 200;
}

/**
 * Record a triage decision. Unknown decisions and unknown keys leave the map
 * untouched — the screen only ever sends keys it rendered.
 * @param {Record<string, string>} [triage]
 * @param {unknown} actionId
 * @param {unknown} decision 'done' | 'postpone'
 */
export function applyTriageDecision(triage, actionId, decision) {
  const base = triage != null && typeof triage === 'object' ? { ...triage } : {};
  if (!isTriageKey(actionId)) return base;
  if (decision !== 'done' && decision !== 'postpone') return base;
  base[actionId] = decision;
  return base;
}

/**
 * Undo a triage decision: the suggestion returns open.
 * @param {Record<string, string>} [triage]
 * @param {unknown} actionId
 */
export function undoTriage(triage, actionId) {
  if (triage == null || typeof triage !== 'object' || Array.isArray(triage)) return {};
  if (!isTriageKey(actionId) || !Object.hasOwn(triage, actionId)) return { ...triage };
  const next = { ...triage };
  delete next[actionId];
  return next;
}

/**
 * @param {Record<string, string>} [triage]
 * @param {unknown} actionId
 */
export function triageState(triage, actionId) {
  const decision = triage != null && typeof triage === 'object' ? triage[actionId] : undefined;
  if (decision === 'done') return 'done';
  if (decision === 'postpone') return 'postponed';
  return 'open';
}

/**
 * Progress over today's suggestions: done over total. A postponed card is
 * not «fatta» — the prototype's bar counts done cards only
 * (backlog:9c7d1477a8d4).
 * @param {Array<{ id?: unknown }>} [actions]
 * @param {Record<string, string>} [triage]
 */
export function advisorProgress(actions = [], triage = {}) {
  const list = Array.isArray(actions) ? actions : [];
  const handled = list.filter((action) => triageState(triage, action?.id) === 'done').length;
  return Object.freeze({ handled, total: list.length });
}

// ---------------------------------------------------------------------------
// Execute with a fresh read. Before any mutation the cited record is read
// again by id and the fields the suggestion depended on are compared: on any
// drift the run refuses with OGGI_STALE_RECORD and the domain action never
// fires — no action ever runs on stale data.
// ---------------------------------------------------------------------------

/**
 * Fields of the cited snapshot that no longer match the fresh row.
 * @param {Record<string, unknown>} [snapshot]
 * @param {Record<string, unknown>} [fresh]
 */
export function staleFields(snapshot = {}, fresh = {}) {
  const drift = [];
  const base = snapshot != null && typeof snapshot === 'object' ? snapshot : {};
  const current = fresh != null && typeof fresh === 'object' ? fresh : {};
  for (const key of Object.keys(base)) {
    const expected = base[key] ?? null;
    const actual = current[key] ?? null;
    if (expected !== actual) drift.push(key);
  }
  return drift;
}

/**
 * Re-read the cited record and run only when nothing it depended on moved.
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {{ record?: { module?: unknown, id?: unknown }, snapshot?: Record<string, unknown> }} action
 * @param {(action: any, fresh: any) => Promise<any>} run the domain dispatch
 */
export async function executeAdvisorAction(client, action, run) {
  const module = action?.record?.module;
  const id = action?.record?.id;
  if (!isCanonicalModule(module) || !nonEmptyText(id)) {
    const error = new Error('Questa azione non cita un record valido: non può essere eseguita.');
    error.code = 'OGGI_INVALID_RECORD';
    throw error;
  }
  if (typeof run !== 'function') {
    const error = new Error('Azione senza esecuzione: non può partire.');
    error.code = 'OGGI_INVALID_RUN';
    throw error;
  }
  const fresh = await client.request(`/api/modules/${module}/records/${segment(id)}`);
  const drift = staleFields(action?.snapshot ?? {}, fresh ?? {});
  if (drift.length > 0) {
    // The drifted field names stay in `details`: they are internal names,
    // never screen copy (C23, backlog:9c7d1477a8d4).
    const error = new Error('Il dato è cambiato mentre leggevi: ricarica e rileggi prima di agire.');
    error.code = 'OGGI_STALE_RECORD';
    error.details = { fields: drift };
    throw error;
  }
  return run(action, fresh);
}

// ---------------------------------------------------------------------------
// Recap, agenda, pre-call brief, channel invite. Every line comes from a
// record just read: counts from real rows, names from stored labels, sources
// as links to the records themselves. Nothing is invented to fill a gap —
// a gap renders as its own honest line.
// ---------------------------------------------------------------------------


/**
 * One-sentence recap of the day, verbatim from the prototype: open chores
 * and today's appointments with a minute estimate, or the no-pending line.
 * The closing promise names prepared messages only when a task actually
 * carries a draft note — a manual call with no draft must never read as
 * prepared work. AI stays out of it: without a configured key the llm
 * package is dry-run only, and a recap must never read as generated
 * insight — it is arithmetic over records.
 * The conversations waiting in «Da rispondere» count too (production
 * 11/11: «Niente in sospeso» over «Da rispondere: 32 in attesa»): the line
 * names them, and «Niente in sospeso» is said only when nothing waits.
 * «Da leggere» is its own wait (backlog:5cf918c2246e, production 13/11:
 * Clienti read «4 da leggere» while Oggi read «nothing waits»): «Niente in
 * sospeso» never covers messages still to be read, so the recap names them.
 * @param {{ appointments?: Array<Record<string, any>>, openTasks?: Array<Record<string, any>>, now?: Date, waiting?: number, waitingExact?: boolean, unread?: number, unreadMessages?: number | null, unreadMessagesExact?: boolean }} input
 */
export function buildTodayRecap({ appointments = [], openTasks = [], now = new Date(), waiting = 0, waitingExact = true, unread = 0, unreadMessages = null, unreadMessagesExact = true } = {}) {
  // backlog:5e703a7bb397: «Ti resta» counts what is still ahead today —
  // only appointments ending after now; an ended slot stays in the
  // agenda (grey) but leaves the count.
  const today = (Array.isArray(appointments) ? appointments : [])
    .filter((row) => row != null
      && (row.status === 'booked' || row.status === 'confirmed')
      && isTodayInRome(row.startsAt, now)
      && endsAfterNow(row, now));
  today.sort((a, b) => (String(a.startsAt) < String(b.startsAt) ? -1 : String(a.startsAt) > String(b.startsAt) ? 1 : 0));
  const tasks = Array.isArray(openTasks)
    ? openTasks.filter((row) => row != null && row.status === 'open')
    : [];
  // backlog:7d30fb517785 (production 10/11: «Ti restano 1 appuntamento.»):
  // the verb agrees with the count, and zero reads as a person says it.
  const unanswered = Number.isSafeInteger(waiting) && waiting > 0 ? waiting : 0;
  const unreadN = Number.isSafeInteger(unread) && unread > 0 ? unread : 0;
  // backlog:a03226f6a8c3 (production 17/11: «2 messaggi da leggere» for 2
  // customers with 5 new messages): the pill counts customers, so the recap
  // counts the messages apart (see buildUnreadSummary) and names both —
  // «5 messaggi nuovi da 2 clienti» — with singular and plural. With no
  // message count only the customers read, never a message number.
  const unreadMessagesN = Number.isSafeInteger(unreadMessages) && unreadMessages > 0 ? unreadMessages : null;
  // backlog:a03226f6a8c3: the recap reads the same «da leggere» words as
  // the done box and the Clienti links (see unreadWords).
  const unreadText = unreadWords({ customers: unreadN, messages: unreadMessagesN, exact: unreadMessagesExact });
  const unreadSingular = unreadMessagesN !== null ? unreadMessagesN === 1 && unreadMessagesExact !== false : unreadN === 1;
  // review Muse #795: a count from a truncated scan is a floor, never a
  // zero — «almeno N», or the honest «non riesco a contarli» at zero.
  const floor = waitingExact === false || waiting === null;
  // review Muse #795 giro 2: an inbox that could not be read is unknown,
  // never zero (`waiting: null`).
  const unreadable = waiting === null;
  const waitingLine = (also) => {
    if (unreadable) return 'Non riesco a leggere i messaggi da rispondere';
    if (floor && unanswered === 0) return 'Non riesco a contare tutti i messaggi da rispondere: guardali in Clienti';
    const least = floor ? 'almeno ' : '';
    return unanswered === 1 && !floor
      ? `Ti aspetta${also ? ' anche' : ''} 1 messaggio da rispondere`
      : `Ti aspettano${also ? ' anche' : ''} ${least}${unanswered} ${unanswered === 1 ? 'messaggio' : 'messaggi'} da rispondere`;
  };
  if (tasks.length === 0) {
    if (unanswered > 0 || floor) {
      if (today.length === 0) return `${waitingLine(false)} e nessun appuntamento per oggi.`;
      return `${waitingLine(false)}. ${today.length === 1 ? 'Ti resta' : 'Ti restano'} ${plural(today.length, 'appuntamento', 'appuntamenti')}.`;
    }
    if (today.length === 0) {
      return unreadText === null
        ? 'Niente in sospeso e nessun appuntamento per oggi.'
        : `Solo ${unreadText} e nessun appuntamento per oggi.`;
    }
    if (unreadText === null) {
      return `Niente in sospeso. ${today.length === 1 ? 'Ti resta' : 'Ti restano'} ${plural(today.length, 'appuntamento', 'appuntamenti')}.`;
    }
    return `${unreadSingular ? 'Ti resta' : 'Ti restano'} ${unreadText} e ${plural(today.length, 'appuntamento', 'appuntamenti')}.`;
  }
  const appointmentsPart = today.length === 0 ? 'nessun appuntamento' : plural(today.length, 'appuntamento', 'appuntamenti');
  const base = `Oggi hai ${plural(tasks.length, 'cosa da fare', 'cose da fare')} e ${appointmentsPart}. Ti servono circa ${tasks.length * 3} minuti`;
  const drafted = tasks.filter((row) => nonEmptyText(row?.note) !== null).length;
  const recap = drafted > 0 ? `${base}: ho già preparato i messaggi.` : `${base}.`;
  if (unanswered > 0 || floor) return `${recap} ${waitingLine(true)}.`;
  if (unreadText === null) return recap;
  return `${recap} ${unreadSingular ? 'Resta' : 'Restano'} ${unreadText}.`;
}

/**
 * Today's booked or confirmed appointments, in start order: the rows the
 * agenda renders.
 * @param {Array<Record<string, any>>} [appointments]
 * @param {Date} [now]
 */
function buildTodayAgendaRows(appointments = [], now = new Date()) {
  const today = (Array.isArray(appointments) ? appointments : [])
    .filter((row) => row != null
      && (row.status === 'booked' || row.status === 'confirmed')
      && romeTime(row.startsAt) !== null
      && isTodayInRome(row.startsAt, now));
  today.sort((a, b) => (String(a.startsAt) < String(b.startsAt) ? -1 : String(a.startsAt) > String(b.startsAt) ? 1 : 0));
  return today;
}

/**
 * Today's agenda: booked/confirmed appointments on the Rome day, oldest
 * first. Each row links the customer scheda when the subject resolves, else
 * the appointment record itself — never a dead link.
 * @param {Array<Record<string, any>>} [appointments]
 * @param {Date} [now]
 * @param {Record<string, string|null>} [names] profile names by `resource:id`
 * @param {Array<Record<string, any>>} [members] team roster
 * (`/api/spine/memberships` items): a roster address never reads as
 * customer data in the chi line
 */
export function buildTodayAgenda(appointments = [], now = new Date(), names = {}, members = [], { pendingNames = false } = {}) {
  const today = buildTodayAgendaRows(appointments, now);
  const teamMails = new Set(
    (Array.isArray(members) ? members : [])
      .map((member) => (typeof member?.email === 'string' ? member.email.trim().toLowerCase() : ''))
      .filter((mail) => mail.includes('@')),
  );
  const hasTeamMail = (text) => {
    if (typeof text !== 'string' || teamMails.size === 0) return false;
    const lowered = text.trim().toLowerCase();
    if (teamMails.has(lowered)) return true;
    // Keep a quoted local part and its domain together. Also keep a comma
    // (or similar punctuation) inside a pair of enclosing apostrophes.
    // Other tokens keep their braces and apostrophes until comparison.
    const parts = lowered.match(/"(?:\\.|[^"\\])*"@[^\s<>()\[\]",;:«»“”‘’]+|'[^\s<>()\[\]",;:«»“”‘’@]+@[^\s<>()\[\]",;:«»“”‘’@']+[,;:]+'(?=$|[\s<>()\[\]",;:.!?«»“”‘’])|[^\s<>()\[\]",;:«»“”‘’]+/gu) ?? [];
    return parts.some((part) => {
      if (teamMails.has(part)) return true;
      const token = part.replace(/[.!?]+$/, '');
      // The quoted-local matcher starts at the double quote, after any
      // opening wrapper. Strip the wrapper and any sentence punctuation it encloses.
      if (token.startsWith('"') && teamMails.has(token.replace(/[.!?'}]+$/, ''))) return true;
      const bare = token.replace(/^\{(.*)\}$|^'(.*)'$/, '$1$2');
      return teamMails.has(token) || teamMails.has(bare.replace(/[,.!?;:]+$/, ''));
    });
  };
  return today.map((row) => {
    const id = nonEmptyText(row?.id) ?? '';
    // The prototype's second line under each appointment ("chi"): the
    // contact's own channel or address, never the team person holding the
    // slot (OWNER_ANSWER 2026-11-19 15:3xZ on backlog:57e3d1685e58: under
    // the contact the screen read the coach name instead of the contact's
    // channel/email). The contact's own address from the stored label
    // reads first (a synced invitee keeps its email there); when the
    // label holds the contact name with no address in it, a short honest
    // cue from the notes reads instead — the roster name of the slot
    // holder never does. Never invented when nothing exists, and never a
    // technical id (production 10/11 read «broker+…@accordo.invalid» and
    // «google|…» here). A team mailbox is never customer data either
    // (backlog:57e3d1685e58: the operator's own address read under the
    // contact; backlog:1a8f1bff2086, production 13/11: the stored label
    // carried the space owner address while the title read the customer
    // profile name). The roster already rides along for the pending mark:
    // its addresses stay out of the line — the label address reads only
    // outside the roster, and a notes cue carrying one reads as nothing.
    // Comparisons trim and ignore case, like every team screen.
    const labelMail = memberText(row?.subjectLabel);
    const labelAddress = labelMail !== null && labelMail.includes('@') ? labelMail : null;
    const contactMail = labelAddress !== null && !hasTeamMail(labelAddress) ? labelAddress : null;
    const notes = nonEmptyText(row?.notes);
    const cue = contactMail ?? (notes !== null && !hasTeamMail(notes) ? briefSnippet(notes, 80) : null);
    // The prototype attenuates an appointment already behind us today.
    const start = toInstant(row.startsAt);
    const card = cardHrefForSubject(row);
    const calendarEvent = card === null ? calendarEventOf(row) : null;
    return Object.freeze({
      id,
      time: romeTime(row.startsAt),
      title: subjectDisplayLabel(row, names),
      who: cue,
      // backlog:bd5e84545021 (production 11/11): before the profile names
      // and the team roster land, the stored label and the notes cue stood
      // in for seconds and read as real data — grey bars instead.
      titlePending: pendingNames === true && inboxSubjectKey(row) !== null,
      whoPending: pendingNames === true && nonEmptyText(row?.teamMemberId) !== null,
      status: row.status,
      // backlog:5e703a7bb397: a slot reads as past only once it is over
      // (end at or before now); a call in progress stays lit. Rows with
      // no readable end keep the start rule.
      past: (() => {
        if (!(now instanceof Date) || Number.isNaN(now.getTime()) || start === null) return false;
        const end = toInstant(row.endsAt);
        return end !== null ? end.getTime() <= now.getTime() : start.getTime() < now.getTime();
      })(),
      href: card ?? (calendarEvent !== null ? CALENDAR_ROUTE : null),
      calendarEvent,
    });
  });
}

/**
 * The next upcoming appointment today (booked/confirmed, ending after
 * now — backlog:5e703a7bb397), null when the day holds nothing else.
 * @param {Array<Record<string, any>>} [appointments]
 * @param {Date} [now]
 */
export function nextAppointment(appointments = [], now = new Date()) {
  const upcoming = (Array.isArray(appointments) ? appointments : [])
    .filter((row) => row != null
      && (row.status === 'booked' || row.status === 'confirmed')
      && isTodayInRome(row.startsAt, now)
      && toInstant(row.startsAt) !== null
      && endsAfterNow(row, now));
  upcoming.sort((a, b) => (String(a.startsAt) < String(b.startsAt) ? -1 : String(a.startsAt) > String(b.startsAt) ? 1 : 0));
  return upcoming.length > 0 ? upcoming[0] : null;
}

/**
 * The appointment the «Prima della prossima call» card prepares
 * (backlog:5083e7a77c26): the next one today, else the soonest booked or
 * confirmed one still ahead — the prototype always shows the card, and a
 * day with no more calls must not hide tomorrow's. Null when nothing is
 * ahead at all.
 * @param {Array<Record<string, any>>} [appointments]
 * @param {Date} [now]
 */
export function upcomingAppointment(appointments = [], now = new Date()) {
  const today = nextAppointment(appointments, now);
  if (today !== null) return today;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return null;
  const ahead = (Array.isArray(appointments) ? appointments : [])
    .filter((row) => row != null
      && (row.status === 'booked' || row.status === 'confirmed')
      && toInstant(row.startsAt) !== null
      && endsAfterNow(row, now));
  ahead.sort((a, b) => toInstant(a.startsAt).getTime() - toInstant(b.startsAt).getTime());
  return ahead.length > 0 ? ahead[0] : null;
}

/**
 * When one appointment happens, in the words of the brief: «oggi alle
 * 10:00», «domani alle 10:00», «12 novembre alle 10:00» — the month in
 * full (backlog:7d30fb517785, production 10/11 read «12 nov»).
 * @param {unknown} startsAt
 * @param {Date} now
 */
function briefWhen(startsAt, now) {
  const time = romeTime(startsAt) ?? '—';
  if (isTodayInRome(startsAt, now)) return `oggi alle ${time}`;
  const tomorrow = romeDayKeyShift(now, 1);
  if (tomorrow !== null && romeDayKey(startsAt) === tomorrow) {
    return `domani alle ${time}`;
  }
  const day = romeLongDay(startsAt);
  return day !== null ? `${day} alle ${time}` : `alle ${time}`;
}

/**
 * Bound and clean a provider/customer string for a brief bullet: control
 * characters out, whitespace collapsed, capped — the brief quotes records,
 * it never pastes them whole.
 * @param {unknown} value
 * @param {number} [max]
 */
function briefSnippet(value, max = 140) {
  const str = value === null || value === undefined ? '' : String(value);
  const clean = str.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().replace(/\s+/g, ' ');
  if (clean === '') return '';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * A source cited by the brief: a label and the route of the record behind
 * it. Every source opens something real.
 * @param {string} label
 * @param {unknown} href
 */
function briefSource(label, href) {
  if (typeof href !== 'string' || href === '') return null;
  return Object.freeze({ label, href });
}

/**
 * Pre-call brief for one appointment: what the appointment itself says plus
 * the latest messages and calls with the same subject. Sources are the
 * records behind every line, each clickable.
 * @param {{ appointment?: Record<string, any>, messages?: Array<Record<string, any>>, calls?: Array<Record<string, any>>, now?: Date, names?: Record<string, string|null>, pendingNames?: boolean }} input
 */
export function buildPreCallBrief({ appointment = null, messages = [], calls = [], now = new Date(), names = {}, pendingNames = false } = {}) {
  if (appointment == null) return null;
  const id = nonEmptyText(appointment?.id) ?? '';
  const time = romeTime(appointment?.startsAt) ?? '—';
  const who = appointmentGuestName(appointment, names) ?? APPOINTMENT_GUEST_LABEL;
  const when = briefWhen(appointment?.startsAt, now);
  // Today's call keeps the short line; a later day names its day with the
  // right article: «di domani», «del 12 novembre», «dell'8 novembre»
  // (backlog:7d30fb517785, production 10/11 read «Appuntamento di 12 nov»).
  const day = romeDayPhrase(appointment?.startsAt, now, 'del');
  const opening = when.startsWith('oggi ')
    ? `Appuntamento delle ${time}`
    : day !== null ? `Appuntamento ${day} alle ${time}` : `Appuntamento delle ${time}`;
  const bullets = [];
  const notes = briefSnippet(appointment?.notes);
  bullets.push(notes !== ''
    ? `${opening} con ${who}: ${notes}`
    : `${opening} con ${who}.`);
  const sources = [];
  // backlog:bd5e84545021: the appointment source opens the event in the
  // Calendario (its week, the event selected), never the record page.
  const calendarEvent = calendarEventOf(appointment);
  if (calendarEvent !== null) {
    sources.push(Object.freeze({ label: `Appuntamento delle ${time}`, href: CALENDAR_ROUTE, calendarEvent }));
  }
  const inbound = (Array.isArray(messages) ? messages : [])
    .filter((row) => row != null && nonEmptyText(row?.id) !== null)
    .sort((a, b) => (String(a.occurredAt ?? '') < String(b.occurredAt ?? '') ? 1 : String(a.occurredAt ?? '') > String(b.occurredAt ?? '') ? -1 : 0))
    .slice(0, 3);
  for (const message of inbound) {
    // Read like a mail client: «Oggetto — estratto pulito» (Dan 10/11).
    const body = messagePreview(message?.body, { subject: message?.mailSubject, max: 140 });
    // «Messaggio WhatsApp di ieri», «del 12 novembre»; without a stored
    // date «senza data», never «del data non registrata».
    const when = romeDayPhrase(message?.occurredAt, now, 'del') ?? 'senza data';
    const channel = messageChannelName(message?.channel);
    const head = `${channel} ${when}`;
    bullets.push(body !== ''
      ? `${head}: “${body}”`
      : `${head} (senza testo registrato).`);
    const source = briefSource(
      head,
      recordDetailHref('interaction-message', message.id),
    );
    if (source) sources.push(source);
  }
  const recent = (Array.isArray(calls) ? calls : [])
    .filter((row) => row != null && nonEmptyText(row?.id) !== null)
    .sort((a, b) => (String(a.occurredAt ?? '') < String(b.occurredAt ?? '') ? 1 : String(a.occurredAt ?? '') > String(b.occurredAt ?? '') ? -1 : 0))
    .slice(0, 2);
  for (const call of recent) {
    const when = romeDayPhrase(call?.occurredAt, now, 'del') ?? 'senza data';
    const outcome = briefSnippet(call?.outcome, 80);
    bullets.push(outcome !== ''
      ? `Chiamata ${when}: ${outcome}`
      : `Chiamata ${when} (esito non registrato).`);
    const source = briefSource(
      `Chiamata ${when}`,
      recordDetailHref('interaction-call', call.id),
    );
    if (source) sources.push(source);
  }
  if (inbound.length === 0 && recent.length === 0) {
    bullets.push('Nessun messaggio o chiamata registrati per questo contatto.');
  }
  const card = cardHrefForSubject(appointment);
  if (card) {
    const source = briefSource('Apri la scheda', card);
    if (source) sources.push(source);
  }
  return Object.freeze({
    title: who,
    titlePending: pendingNames === true && inboxSubjectKey(appointment) !== null,
    when,
    bullets: Object.freeze(bullets),
    sources: Object.freeze(sources.slice(0, 6)),
    cardHref: card,
  });
}

/**
 * Channels the backoffice counts for the invite, per the prototype: 9.
 * The exact per-channel table lives in Stato sync; Oggi only needs the
 * headline count, so the total is a fixed constant, never metadata.
 */
/**
 * «Messaggio WhatsApp», «Email»: the brief names the channel as people
 * do (backlog:7d30fb517785), never the stored key («Messaggio whatsapp»).
 * @param {unknown} channel
 */
function messageChannelName(channel) {
  const key = String(channel ?? '').toLowerCase();
  if (key === 'email') return 'Email';
  const name = OGGI_CHANNEL_NAMES[key];
  return typeof name === 'string' ? `Messaggio ${name}` : 'Messaggio';
}

/** Italian channel names for the inbox rows. */
const OGGI_CHANNEL_NAMES = Object.freeze({ whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Messenger', tiktok: 'TikTok', email: 'Email', phone: 'Telefono', voice: 'Telefono', sms: 'SMS', 'website-form': 'Form del sito', web: 'Form del sito', telegram: 'Telegram' });
export const INBOX_LIMIT = 6;
/** The Clienti view Oggi's «Da rispondere» reads and «Vedi tutte» opens (backlog:c2bf6b206d96). */
export const REPLIES_VIEW = 'da-rispondere';
/** The Clienti view the «N da leggere» line opens. */
export const UNREAD_VIEW = 'da-leggere';

/**
 * «Da rispondere» from the server (backlog:c2bf6b206d96, production 11/11:
 * Oggi said «Nessun messaggio aspetta una risposta» while Clienti counted
 * unread customers, and read only the latest 100 messages): the Clienti
 * view `da-rispondere` — customers whose last conversation message is a
 * person's, never answered — with its total, its order and the names
 * already clean. One row per customer, the shown ones capped at the inbox
 * limit. The «Da leggere» count comes from the same answer's view pills.
 * @param {any} answer GET /api/customer-data/customers?vista=da-rispondere
 * @param {Date} [now]
 * @returns {{ available: true, source: 'server', total: number, totalIsExact: boolean, rows: Array<any>, unread: number | null, correspondents: { conversations: Set<string>, addresses: Set<string> } | null } | null}
 */
export function buildServerReplies(answer, now = new Date()) {
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.items)) return null;
  // La base «mai scritto» della scansione (seguito P2 review Muse #821 giro
  // 4, backlog:095fb37de6bb): gli stessi corrispondenti da cui la vista
  // decide — l’inbox locale li riusa per le notifiche. Assente sulle risposte
  // di prima della cura: allora vale la base della pagina, come prima.
  const correspondents = answer.teamCorrespondents == null
    ? null
    : reviveCorrespondents(answer.teamCorrespondents);
  const rows = [];
  for (const item of answer.items.slice(0, INBOX_LIMIT)) {
    const resource = nonEmptyText(item?.subject?.resource ?? item?.resource);
    const id = nonEmptyText(item?.subject?.id ?? item?.id);
    if (!resource || !id) continue;
    const channel = String(item?.awaitingChannel ?? item?.lastContactChannel ?? '').toLowerCase();
    const name = nonEmptyText(item?.name) ?? 'Contatto senza nome';
    const at = Date.parse(String(item?.lastAwaitingAt ?? ''));
    rows.push({
      id: `${resource}:${id}`,
      at: Number.isFinite(at) ? at : 0,
      channel,
      subjectKey: `${resource}:${id}`,
      namePending: false,
      // backlog:0f78353438c5: il badge è il cliente (iniziali come
      // Clienti e la scheda), mai la mattonella del canale. Il canale
      // resta in `channel` e nella riga «da … · Email».
      mono: badgeInitials(name),
      name,
      preview: nonEmptyText(item?.awaitingText) ?? MESSAGE_NO_TEXT,
      when: [waitedFor(item?.lastAwaitingAt, now), OGGI_CHANNEL_NAMES[channel] ?? null].filter(Boolean).join(' · '),
      href: cardHrefForSubject({ subjectOwner: 'host', subjectResource: resource, subjectId: id }),
    });
  }
  const total = Number.isSafeInteger(answer.total) ? answer.total : rows.length;
  const unreadPill = Array.isArray(answer.views) ? answer.views.find((view) => view?.id === UNREAD_VIEW) : null;
  return {
    available: true,
    source: 'server',
    total,
    totalIsExact: answer.totalIsExact !== false,
    rows,
    unread: Number.isSafeInteger(unreadPill?.count) ? unreadPill.count : null,
    correspondents,
  };
}

/**
 * backlog:dbc80d21175d: the «Da rispondere» count without the server view
 * comes from the latest messages only. A capped read (partial) is a floor:
 * it says «almeno N», never a lower number given as exact.
 * @param {any} local the buildInbox result with `available` and `partial`
 */
export function localInboxAsCount(local) {
  if (local != null && local.available === true && local.partial === true) return { ...local, totalIsExact: false };
  return local;
}

/**
 * The «da leggere» wait in words from the unread numbers
 * (backlog:a03226f6a8c3): the view pill counts customers, never messages,
 * so messages read apart — «5 messaggi nuovi da 2 clienti» when the row
 * counts are known, «N clienti con messaggi da leggere» when only the
 * customers are, null when nothing unread is known. The recap, the done
 * box and the «da leggere» lines all read this one wording: the customer
 * count never paints as a message count.
 * @param {{ customers?: number | null, messages?: number | null, exact?: boolean }} input
 * @returns {string | null}
 */
export function unreadWords({ customers = null, messages = null, exact = true } = {}) {
  const n = Number.isSafeInteger(customers) && customers > 0 ? customers : 0;
  const m = Number.isSafeInteger(messages) && messages > 0 ? messages : null;
  if (m !== null) {
    const least = exact === false ? 'almeno ' : '';
    const what = `${least}${m} ${m === 1 ? 'messaggio nuovo' : 'messaggi nuovi'}`;
    if (n <= 0) return `${what} da leggere`;
    return `${what} da ${n === 1 ? '1 cliente' : `${n} clienti`}`;
  }
  if (n <= 0) return null;
  return n === 1 ? '1 cliente con messaggi da leggere' : `${n} clienti con messaggi da leggere`;
}

/**
 * «Da leggere» as numbers for the recap (backlog:a03226f6a8c3): the view
 * pill counts customers, never messages, so the recap reads the message
 * count apart — the sum of each row's own `unreadCount`. Exact when the
 * scan ran whole and the page holds every row, a floor («almeno»)
 * otherwise, unknown when no row names a count. Null on a malformed
 * answer, never a measured zero.
 * @param {any} answer GET /api/customer-data/customers?vista=da-leggere
 * @returns {{ customers: number | null, messages: number | null, exact: boolean } | null}
 */
export function buildUnreadSummary(answer) {
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.items)) return null;
  const pill = Array.isArray(answer.views) ? answer.views.find((view) => view?.id === UNREAD_VIEW) : null;
  const customers = Number.isSafeInteger(pill?.count) && pill.count > 0 ? pill.count : null;
  let messages = 0;
  let seen = false;
  for (const item of answer.items) {
    const n = item?.unreadCount;
    if (Number.isSafeInteger(n) && n >= 0) { messages += n; seen = true; }
  }
  const total = Number.isSafeInteger(answer.total) && answer.total >= 0 ? answer.total : null;
  return {
    customers,
    messages: seen ? messages : null,
    exact: seen === true && answer.complete === true && total !== null && answer.items.length >= total,
  };
}

/**
 * How long a message has waited, in plain Italian.
 * @param {unknown} value
 * @param {Date} now
 */
export function waitedFor(value, now = new Date()) {
  const at = Date.parse(String(value ?? ''));
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.round((now.getTime() - at) / 60000));
  if (minutes < 1) return 'adesso';
  if (minutes < 60) return `da ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'da 1 ora' : `da ${hours} ore`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'da ieri' : `da ${days} giorni`;
}

/** `resource:id` of an inbox subject, the key profile names are read under; null without one. */
export function inboxSubjectKey(subject) {
  const resource = nonEmptyText(subject?.subjectResource);
  const id = nonEmptyText(subject?.subjectId);
  return resource && id ? `${resource}:${id}` : null;
}

/**
 * A stored subject label that names someone: the generic «Cliente»
 * placeholder does not, and a stored `Unknown` word is dropped
 * («PayPal Unknown» reads «PayPal», backlog:5083e7a77c26).
 */
function realLabel(value) {
  const text = readableName(nonEmptyText(value));
  return text && text.toLowerCase() !== 'cliente' ? text : null;
}

/**
 * The «Da rispondere» inbox (MVP Presti, Dan 04/11): the conversations whose
 * latest message is the customer's, newest first. One row per conversation,
 * never per message; a conversation the team answered last is not waiting.
 * The name is the customer's (production 07/11: every row read «Cliente»,
 * because the channel syncs store no subject label): the resolved profile
 * name, else the stored subject snapshot, else the sender handle the
 * message kept (e-mail, number, @handle) — never an id and never the
 * generic «Cliente».
 *
 * Machine mail is not a conversation waiting for the team
 * (backlog:bab63e32acdb, production 11/11: PayPal receipts, Google Docs
 * comments, PEC copies offered «Rispondi»): a message the general rule
 * calls a notification (`isNotificationMessage`: automated senders, PEC
 * mailboxes, the owner writing to themselves; a contact form never) goes to
 * `notifications`, apart, and never counts as waiting. `ownAddresses` are
 * the space's own mailboxes (`ownMailboxes`). `pendingNames` marks the rows
 * whose name a profile read still has to bring (backlog:bd5e84545021).
 * @param {{ messages?: Array<any>, conversations?: Array<any>, now?: Date, limit?: number, names?: Record<string, string|null>, pendingNames?: boolean, ownAddresses?: Array<string>, correspondents?: any }} input
 * `correspondents` is the server view's scan-wide base
 * (buildServerReplies, backlog:095fb37de6bb): the «mai scritto» the server
 * classified its threads from. A scanned thread (one with a customer
 * subject) decides from that base; a thread the scan never saw (no
 * subject) decides from the page, like before. Absent it reads the
 * page, like before.
 */
export function buildInbox({ messages = [], conversations = [], now = new Date(), limit = INBOX_LIMIT, names = {}, pendingNames = false, ownAddresses = [], correspondents: shared = null } = {}) {
  const byId = new Map();
  for (const conversation of conversations) {
    if (nonEmptyText(conversation?.id)) byId.set(conversation.id, conversation);
  }
  const latest = new Map();
  for (const message of messages) {
    // A message without a conversation still belongs to someone: grouped by
    // subject and channel, so a channel that does not thread is not lost.
    const key = nonEmptyText(message?.conversationId)
      ?? (nonEmptyText(message?.subjectId) ? `${message.subjectResource ?? ''}:${message.subjectId}:${message.channel ?? ''}` : null);
    const at = Date.parse(String(message?.occurredAt ?? ''));
    if (!key || !Number.isFinite(at)) continue;
    const seen = latest.get(key);
    if (!seen || at > seen.at) latest.set(key, { at, message });
  }
  const waiting = [];
  const automated = [];
  // Who the team ever wrote to (backlog:bab63e32acdb, backlog:095fb37de6bb):
  // mass-mail footers count only for a sender nobody answered — per sender,
  // the server view's rule (review Muse #821). With the server base a
  // scanned thread decides from the whole scan, not the latest 100; a
  // thread the scan never saw (no customer subject) decides from the
  // page. Never one union base for both (review Muse #847 P1 on #821: a
  // page-only outbound flipped a server-classified notification into
  // local waiting, which Oggi discards when the server answers — the
  // thread vanished from both groups). Without the server base the page
  // reads itself, like before.
  const pageBase = teamCorrespondents(messages);
  const serverBase = shared == null ? null : reviveCorrespondents(shared);
  for (const [conversationId, { at, message }] of latest) {
    if (message.direction !== 'inbound') continue;
    const conversation = byId.get(conversationId) ?? null;
    if (conversation?.status === 'closed') continue;
    const channel = String(message.channel ?? conversation?.channel ?? '').toLowerCase();
    const subject = {
      subjectOwner: message.subjectOwner ?? conversation?.subjectOwner,
      subjectResource: message.subjectResource ?? conversation?.subjectResource,
      subjectId: message.subjectId ?? conversation?.subjectId,
    };
    const subjectKey = inboxSubjectKey(subject);
    // The server scan covers customer subjects: a thread with one was
    // classified from the server base, so it decides from that base — a
    // page-only outbound must never flip it. A thread with no subject the
    // scan never saw decides from the page.
    const threadBase = serverBase !== null && subjectKey !== null ? serverBase : pageBase;
    const machine = isNotificationMessage({
      ...message,
      channel,
      remoteHandle: nonEmptyText(message.remoteHandle) ?? nonEmptyText(conversation?.remoteHandle),
    }, {
      ownAddresses,
      labels: [conversation?.subjectLabel],
      weWrote: teamWroteTo(threadBase, { ...message, remoteHandle: nonEmptyText(message.remoteHandle) ?? nonEmptyText(conversation?.remoteHandle) }),
    });
    const handle = nonEmptyText(message.remoteHandle) ?? nonEmptyText(conversation?.remoteHandle);
    const name = (subjectKey ? nonEmptyText(names?.[subjectKey]) : null)
      ?? realLabel(conversation?.subjectLabel)
      ?? realLabel(message.subjectLabel)
      // A notification without a customer subject names its sender like
      // Clienti does — the brand of its domain («Namecheap»), never the
      // bare address (backlog:bab63e32acdb, verification 12/11); with a
      // subject the profile name above already won (backlog:971b3e0e).
      ?? (machine ? labelFromEmail(senderAddress(handle)) : null)
      ?? handle
      ?? 'Contatto senza nome';
    (machine ? automated : waiting).push({
      id: conversationId,
      at,
      channel,
      subjectKey,
      // Waiting rows and notifications with a subject read profile names
      // (readInboxNames, readNotificationNames — backlog:971b3e0e); a
      // notification still never waits in grey for its name.
      namePending: !machine && pendingNames === true && subjectKey !== null
        && !(names !== null && typeof names === 'object' && Object.hasOwn(names, subjectKey)),
      // backlog:0f78353438c5: le righe Da rispondere mostrano le
      // iniziali del cliente come Clienti e la scheda; le Notifiche
      // automatiche (gruppo a parte) tengono la mattonella del canale.
      mono: machine ? (channelTile(channel) ?? badgeInitials(name)) : badgeInitials(name),
      name,
      // «Oggetto — estratto pulito», like Gmail (Dan 10/11): no URLs, HTML
      // residue or hidden preheaders; the subject alone when the body cleans away.
      preview: messagePreview(message.body, { subject: message.mailSubject, max: 110 }) || (message.attachmentKind ? 'Allegato' : MESSAGE_NO_TEXT),
      when: [waitedFor(message.occurredAt, now), OGGI_CHANNEL_NAMES[channel] ?? null].filter(Boolean).join(' · '),
      href: cardHrefForSubject(subject),
    });
  }
  waiting.sort((a, b) => b.at - a.at);
  automated.sort((a, b) => b.at - a.at);
  return {
    total: waiting.length,
    rows: waiting.slice(0, Math.max(0, limit)),
    notifications: { total: automated.length, rows: automated.slice(0, Math.max(0, limit)) },
  };
}

/**
 * The space's own mailboxes from a GET /api/profile answer: the accounts
 * of its linked connectors and the member's own e-mail (backlog:bab63e32acdb:
 * a message the owner sent themselves is a notification). Empty when the
 * profile is unreadable.
 * @param {unknown} profile
 * @returns {Array<string>}
 */
export function ownMailboxes(profile, connections = []) {
  const out = [];
  const add = (value) => {
    if (typeof value === 'string' && value.includes('@') && !out.includes(value.trim().toLowerCase())) out.push(value.trim().toLowerCase());
  };
  const items = /** @type {any} */ (profile)?.connections?.items;
  if (Array.isArray(items)) for (const item of items) add(item?.account);
  add(/** @type {any} */ (profile)?.member?.email);
  // The email connections' accounts too: the server view reads the same
  // (review Muse #821), so Oggi and Clienti agree on what is the team's own.
  for (const row of Array.isArray(connections) ? connections : []) {
    if (row?.channel === 'email') add(row?.account);
  }
  return out;
}

export const OGGI_TOTAL_CHANNELS = 9;

/**
 * The nine counted channel ids, in Stato sync order: re-exported from the
 * shared count (admin-channels-count.js), so Oggi and Stato sync count
 * from one list, never two kept in step by a test.
 */
export const OGGI_NINE_CHANNELS = NINE_CHANNEL_IDS;

/**
 * Google connectors of GET /api/profile mapped onto the nine counted
 * channels: Gmail carries the Email vote, Calendar its own. Reuses the
 * Profilo screen's connector ids (admin-profilo.js), never a new list.
 */
export const GOOGLE_CONNECTOR_TO_NINE = Object.freeze({
  gmail: 'email',
  calendar: 'calendar',
});

/**
 * Nine-channel ids contributed by a GET /api/profile answer. Only status
 * `connected` counts — revoked, error or missing read as not connected, and
 * an unreadable answer contributes nothing (fail-soft, like the Calendario
 * week panel). Own keys only: a prototype name reads as unknown.
 * @param {unknown} profile the /api/profile payload, null when unreadable
 */
export function googleNineChannels(profile) {
  const connections = profile !== null && typeof profile === 'object'
    ? /** @type {any} */ (profile).connections
    : null;
  const rawItems = connections !== null && typeof connections === 'object'
    && /** @type {any} */ (connections).available === true
    && Array.isArray(/** @type {any} */ (connections).items)
    ? /** @type {any} */ (connections).items
    : null;
  if (!Array.isArray(rawItems)) return [];
  const items = rawItems;
  const votes = [];
  for (const item of items) {
    if (item == null || item.status !== 'connected') continue;
    if (typeof item.connector !== 'string' || item.connector === '') continue;
    if (!Object.hasOwn(GOOGLE_CONNECTOR_TO_NINE, item.connector)) continue;
    const channel = GOOGLE_CONNECTOR_TO_NINE[item.connector];
    if (!votes.includes(channel)) votes.push(channel);
  }
  return Object.freeze(votes);
}

/**
 * Distinct connected channels among the nine: active rows only, one vote
 * per channel, capped at the nine. A channel outside the nine never moves
 * this count. The profile links from GET /api/profile vote too (Gmail for
 * Email, Calendar for Calendar, the Meta links for their channels): without
 * them Oggi reads «0 di 9 collegati» while Gmail and Calendar are connected.
 * The screen strip prints the shared `channelConnectionCount` instead, which
 * also counts a linked channel outside the nine.
 * @param {Array<Record<string, any>>} [connections]
 * @param {unknown} [profile] the /api/profile payload, null when unreadable
 */
export function countConnectedNine(connections = [], profile = null) {
  const { connectedChannels } = channelConnectionCount(mergeProfileConnections(connections, profile));
  return connectedChannels.filter((channel) => OGGI_NINE_CHANNELS.includes(channel)).length;
}

/**
 * Lead channels with no active connection, in catalog order with catalog
 * labels. `calendar` and `stripe` are not lead channels and stay out of the
 * invite: connecting them loses no lead. A connected Gmail removes Email
 * from the invite, like an active Email row does. With the schema adapters
 * known the invite offers only what the shared channel state can connect
 * (a channel no adapter serves is not a lead, like on Stato sync); without
 * them the screen cannot know and keeps the previous answer.
 * @param {Array<Record<string, any>>} [connections]
 * @param {unknown} [profile] the /api/profile payload, null when unreadable
 * @param {unknown} [adapters] the schema's composed channel adapters, null when unread
 */
export function missingLeadChannels(connections = [], profile = null, adapters = null) {
  const rows = Array.isArray(connections) ? connections : [];
  // The shared counted id (admin-channels-count.js), like the strip count
  // and Stato sync: a row stored under an adapter spelling (gmail,
  // google-calendar, messenger) votes for its channel, never as missing.
  const active = new Set(
    mergeProfileConnections(rows, profile)
      .filter((row) => row != null && row.status === 'active')
      .map((row) => countedChannel(row.channel))
      .filter((channel) => channel !== ''),
  );
  const guided = CONNECTOR_CATALOG.map((entry) => entry?.channel);
  return CONNECTOR_CATALOG
    .filter((entry) => entry != null && !active.has(entry.channel))
    .filter((entry) => {
      if (!Array.isArray(adapters)) return true;
      const shared = channelState(entry.channel, {
        rows, profile, adapters: matchAdapters(entry.channel, adapters), guided,
      });
      return shared.state === 'da-collegare' || shared.state === 'da-completare';
    })
    .map((entry) => Object.freeze({ channel: entry.channel, label: entry.label }));
}

/**
 * The Oggi channel strip (9c7d1477a8d4): «x di 9» over the spec's nine, the
 * connectable lead channels missing (the names after «Collega»), and an
 * aside for the missing channels that are not leads to connect here —
 * Google Calendar «dal Profilo» when the profile offers it, else «non
 * ancora disponibile» like Stripe. With the schema adapters known the
 * leads are the shared channel state answer, the same one Connettori and
 * Stato sync show: a channel no adapter serves reads «non ancora
 * disponibile» instead of «Collega», and a connectable channel outside
 * the nine (Telegram) joins the leads while the count stays on the nine.
 * Without the adapters the screen cannot know and keeps the previous
 * answer.
 * @param {{ connections?: Array<any>, profile?: unknown, adapters?: unknown }} input
 * @returns {{ connected: number, total: number, leads: Array<string>, aside: string | null }}
 */
export function buildChannelInvite({ connections = [], profile = null, adapters = null } = {}) {
  const rows = Array.isArray(connections) ? connections : [];
  const count = channelConnectionCount(mergeProfileConnections(rows, profile));
  const guided = CONNECTOR_CATALOG.map((entry) => entry.channel);
  const leads = [];
  const fromProfile = [];
  const unavailable = [];
  for (const entry of count.missing) {
    if (!Array.isArray(adapters)) {
      if (guided.includes(entry.channel)) {
        leads.push(entry.label);
        continue;
      }
      // Outside the guided flow only Google Calendar has a destination
      // (CHANNEL_CONNECT_ROUTES: Profilo, when the profile offers Google).
      if (channelConnectRoute(entry.channel, { guided, profile }) !== null) {
        fromProfile.push(`${entry.label} dal Profilo`);
      } else {
        unavailable.push(entry.label);
      }
      continue;
    }
    const shared = channelState(entry.channel, {
      rows, profile, adapters: matchAdapters(entry.channel, adapters), guided,
    });
    // A channel Profilo connects (WhatsApp on a configured Meta app, Email
    // on Gmail, Calendar on Google) is named apart, like before: its
    // Collega lives there, not in the guided flow.
    if (shared.state === 'da-collegare' && shared.connectRoute === '#/profilo') {
      fromProfile.push(`${entry.label} dal Profilo`);
    } else if (shared.state === 'da-collegare' || shared.state === 'da-completare') {
      leads.push(entry.label);
    } else {
      unavailable.push(entry.label);
    }
  }
  // A connectable channel outside the nine (Telegram, SMS) loses leads
  // like a missing nine channel: the invite names it too, while the count
  // stays on the spec's nine (review #692). One with no adapter stays
  // silent here — Stato sync still lists its row — and a linked one needs
  // no invite. Without the adapters the screen cannot know, so this stays
  // off like the per-channel answer above.
  if (Array.isArray(adapters)) {
    for (const item of CONNECTOR_CATALOG) {
      if (item == null || typeof item.channel !== 'string' || item.channel === '') continue;
      if (NINE_CHANNEL_IDS.includes(item.channel)) continue;
      const extra = channelState(item.channel, {
        rows, profile, adapters: matchAdapters(item.channel, adapters), guided,
      });
      if (extra.state === 'da-collegare' || extra.state === 'da-completare') leads.push(item.label);
    }
  }
  const notes = [...fromProfile];
  if (unavailable.length === 1) notes.push(`${unavailable[0]} non ancora disponibile`);
  if (unavailable.length > 1) {
    notes.push(`${unavailable.slice(0, -1).join(', ')} e ${unavailable[unavailable.length - 1]} non ancora disponibili`);
  }
  // Oggi stays on the spec's nine (review #692): a linked channel outside
  // the nine (SMS, Telegram) never turns the strip into «1 di 10» — that
  // extra row lives on Stato sync only.
  return {
    connected: count.connectedChannels.filter((channel) => OGGI_NINE_CHANNELS.includes(channel)).length,
    total: OGGI_TOTAL_CHANNELS,
    leads,
    aside: notes.length > 0 ? notes.join('; ') : null,
  };
}

// ---------------------------------------------------------------------------
// Data load. One bounded page per module, narrowed on the server where the
// generic surface allows it (ADR-008 addendum 2); the day filter stays
// client-side on Rome time. A missing package is not an error: its section
// renders the honest "not composed" line instead of a blank screen.
// ---------------------------------------------------------------------------

/**
 * A failed section read must stay diagnosable: the section degrades to its
 * honest line, and the cause (name only, never record bodies) goes to the
 * console — same rule as the shell badge read in admin-shell.js.
 * @param {string} scope
 * @param {unknown} error
 */
/**
 * Voce 785aeb28bd18: the monotonic clock the step timings below read.
 * Falls back to the wall clock where `performance` is unavailable; never
 * throws, so measuring never breaks the load.
 */
function nowMs() {
  try {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  } catch {
    // Fall through to the wall clock.
  }
  return Date.now();
}

function noteReadFailure(scope, error) {
  try {
    console.warn(`bo-oggi ${scope} unreadable:`, error instanceof Error ? error.name : 'unknown');
  } catch {
    // Logging must never break the load.
  }
}

/**
 * One bounded page of a module, with the evidence when the page is not the
 * whole list (backlog:803d127c4458): one row past OGGI_READ_LIMIT, so
 * exactly the limit is a complete read, never a silent cut. Callers render
 * the `capped` note for every day list they show — Oggi never cuts a list
 * in silence.
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {string} module
 * @param {Record<string, string>} [filters]
 * @returns {Promise<{ rows: Array<any>, capped: boolean }>}
 */
async function readModulePage(client, module, filters = {}) {
  const query = new URLSearchParams({ limit: String(OGGI_READ_LIMIT + 1) });
  for (const [field, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null) query.set(`filter.${field}`, String(value));
  }
  const answer = await client.request(`/api/modules/${module}/records?${query.toString()}`);
  const items = Array.isArray(answer?.items) ? answer.items : [];
  return { rows: items.slice(0, OGGI_READ_LIMIT), capped: items.length > OGGI_READ_LIMIT };
}

/**
 * Connections of one space, for the channel invite (backlog:803d127c4458).
 * The read carries `filter.spaceId`, so an active connection in space A
 * never hides the invite to connect the channel in space B, and no row of
 * another space ever reaches the browser (review giro 10, P1 :1438: the
 * second unfiltered channel-connection page is gone, so there is no
 * client-side drop of other spaces' rows). One row past the page, like the
 * Agenti read (review #661 P3): `capped` carries the evidence that
 * something was left out, so exactly OGGI_READ_LIMIT rows is not capped.
 * Rows stored before spaces existed carry no spaceId and the server only
 * matches equality: they are NOT read here (no unfiltered page), they stay
 * a server-side follow-up; the scoped page alone decides `capped`.
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {string} space
 * @returns {Promise<{ rows: Array<any>, capped: boolean }>}
 */
async function readSpaceConnections(client, space) {
  const scopedQuery = new URLSearchParams({ limit: String(OGGI_READ_LIMIT + 1) });
  scopedQuery.set('filter.spaceId', space);
  const scopedAnswer = await client.request(`/api/modules/channel-connection/records?${scopedQuery.toString()}`);
  const scopedItems = Array.isArray(scopedAnswer?.items) ? scopedAnswer.items : [];
  return {
    rows: scopedItems.slice(0, OGGI_READ_LIMIT),
    capped: scopedItems.length > OGGI_READ_LIMIT,
  };
}

/**
 * One read-only profile per subject — settled together; a refused or
 * unknown profile leaves the row on its stored label, brand or sender
 * handle, never an error on Oggi. The one name rule every screen reads
 * (`nameFromProfile`, the same function Clienti reads).
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {Array<string>} keys `resource:id` subjects to name
 * @returns {Promise<Record<string, string>>}
 */
async function readProfileNames(client, keys) {
  /** @type {Record<string, string>} */
  const names = {};
  const settled = await Promise.allSettled(keys.map(async (key) => {
    const cut = key.indexOf(':');
    const resource = key.slice(0, cut);
    const id = key.slice(cut + 1);
    const profile = await client.request(`/api/customer-data/profile/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`);
    return { key, name: nameFromProfile(profile) };
  }));
  for (const result of settled) {
    if (result.status === 'fulfilled' && result.value.name) names[result.value.key] = result.value.name;
  }
  return names;
}

/**
 * The customer name of every shown inbox row — «Da rispondere» and
 * «Notifiche automatiche» (production 07/11: the channel syncs store no
 * subject label, so every row read «Cliente»; backlog:971b3e0e: a
 * notification with a customer subject read the brand of their domain
 * while Clienti showed their profile name). One read-only profile per
 * shown subject — at most twice the inbox limit — settled together; a
 * refused or unknown profile leaves the row on its stored label, brand
 * or sender handle, never an error on Oggi.
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {Array<any>} messages @param {Array<any>} conversations @param {Date} now
 * @returns {Promise<Record<string, string>>}
 */
export async function readInboxNames(client, messages, conversations, now, { ownAddresses = [] } = {}) {
  const built = buildInbox({ messages, conversations, now, ownAddresses });
  const keys = [...new Set([...built.rows, ...built.notifications.rows]
    .map((row) => row.subjectKey).filter((key) => typeof key === 'string'))];
  return readProfileNames(client, keys);
}

/**
 * The customer name of every shown «Notifiche automatiche» row with a
 * subject (backlog:971b3e0e): the branch the server «Da rispondere» view
 * names itself, so it reads only what the view cannot name. Same function,
 * same fail-soft rule as `readInboxNames`; a notification still never
 * waits in grey for its name.
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {Array<any>} messages @param {Array<any>} conversations @param {Date} now
 * @returns {Promise<Record<string, string>>}
 */
export async function readNotificationNames(client, messages, conversations, now, { ownAddresses = [], correspondents = null } = {}) {
  const built = buildInbox({ messages, conversations, now, ownAddresses, correspondents });
  const keys = [...new Set(built.notifications.rows
    .map((row) => row.subjectKey).filter((key) => typeof key === 'string'))];
  return readProfileNames(client, keys);
}

/** Profile reads for appointment names, at most: the agenda never has more on one screen. */
export const APPOINTMENT_NAME_LIMIT = 10;

/**
 * Customer names for the agenda of today and the next call
 * (backlog:5083e7a77c26): appointments synced from a calendar carry no
 * subject label, so the brief and the agenda read the one fallback. One
 * read-only profile per subject (the same read the inbox uses), the next
 * call first, bounded, settled together; a refused or unknown profile
 * leaves the row on its stored label, never an error on Oggi.
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {Array<any>} appointments @param {any} next @param {Date} now
 * @returns {Promise<Record<string, string>>}
 */
export async function readAppointmentNames(client, appointments, next, now) {
  const rows = [next, ...buildTodayAgendaRows(appointments, now)].filter((row) => row != null);
  const keys = [...new Set(rows.map((row) => inboxSubjectKey(row)).filter((key) => typeof key === 'string'))]
    .slice(0, APPOINTMENT_NAME_LIMIT);
  /** @type {Record<string, string>} */
  const names = {};
  const settled = await Promise.allSettled(keys.map(async (key) => {
    const cut = key.indexOf(':');
    const profile = await client.request(`/api/customer-data/profile/${encodeURIComponent(key.slice(0, cut))}/${encodeURIComponent(key.slice(cut + 1))}`);
    return { key, name: nameFromProfile(profile) };
  }));
  for (const result of settled) {
    if (result.status === 'fulfilled' && result.value.name) names[result.value.key] = result.value.name;
  }
  return names;
}

/**
 * Load everything Oggi renders. Never throws for a missing package: each
 * section carries its own availability.
 * @param {{ request: (path: string) => Promise<any> }} client
 * @param {Date} [now]
 */
export async function loadOggiData(client, now = new Date(), { onEssentials = null, onNames = null, spaceId = null } = {}) {
  // Backlog 803d127c4458: the channel invite belongs to one space. The id
  // arrives as an option so the read below can scope itself; an empty or
  // missing id is no space, never a default one.
  const space = typeof spaceId === 'string' && spaceId.trim() !== '' ? spaceId.trim() : null;
  const outcome = {
    workAvailable: false,
    appointmentsAvailable: false,
    channelsAvailable: false,
    // Voce 5fc6709109fa: the schema names the space's modules. Until it is
    // read Oggi knows nothing about them — an unreadable or shapeless
    // schema is «not yet», never «not active» and never «done for today».
    schemaUnknown: false,
    channelsPartial: false,
    channelActivity: undefined,
    channelActivityPending: false,
    // Backlog 0c0186a242af: without a readable space (no space id, or the
    // scoped read refused) Oggi does not know whether the channels are
    // active — unknown, never «not active». The render keeps the honest
    // line for the read case and a different one for this case.
    channelsUnknown: false,
    tasksPartial: false,
    appointmentsPartial: false,
    inboxPartial: false,
    submissionsPartial: false,
    interactionsAvailable: false,
    tasks: [],
    appointments: [],
    connections: [],
    submissions: [],
    profile: null,
    // The schema's composed channel adapters: the strip's Collega follows
    // the shared channel state, like Stato sync. Null while unread.
    channelAdapters: null,
    briefMessages: [],
    briefCalls: [],
    inboxComposed: false,
    inboxAvailable: false,
    inboxMessages: [],
    inboxConversations: [],
    /** Customer names of the shown inbox rows, by `resource:id` (profile reads). */
    inboxNames: {},
    /** Customer names of the agenda and next-call subjects, by `resource:id`. */
    appointmentNames: {},
    /** «Da rispondere» from the server view (buildServerReplies), null when unreadable. */
    replies: null,
    /** The server view is still reading: its section and the recap wait in grey. */
    repliesPending: false,
    /** The names of «Da rispondere» are still reading (server view or profiles). */
    inboxNamesPending: false,
    /** Organization team (`GET /api/spine/memberships` items, fail-soft). */
    members: [],
    next: null,
  };
  // Backlog 2a075e2d9250 (production fc3fa62: the day at 8–20 s cold,
  // every read once but one after the other): the independent reads start
  // together, each fail-soft as before.
  // Voce 57994a8c7287 (pin pilota #690 rosso: il picco di letture in volo
  // di Oggi supera il limite): lo schema apre da solo e l'unica ondata
  // larga è quella delle letture essenziali qui sotto. Il profilo, i
  // membri e le due viste cliente partono dopo che le essenziali si sono
  // posate — mai prima — così il picco resta dentro il limite del pilota
  // senza togliere la cura ca53e443db44: il primo disegno non li ha mai
  // aspettati e continua a non aspettarli. Fail-soft as before: a refused
  // or unreadable roster falls back to the notes cue. `stepMs` names where
  // the load time goes, step by step, on `outcome.timings`.
  const loadStartedAt = nowMs();
  const stepMs = {};
  const endStep = (scope, start) => { stepMs[scope] = Math.max(0, nowMs() - start); };
  const timed = (scope, work) => {
    const start = nowMs();
    return Promise.resolve(work).then(
      (value) => { endStep(scope, start); return value; },
      (error) => { endStep(scope, start); throw error; },
    );
  };
  // Voce 57994a8c7287: one queue for every read of this load — essentials,
  // second wave and dependents alike — so the in-flight peak stays within
  // OGGI_MAX_IN_FLIGHT even with real data (next-call customer, names).
  const gate = createReadGate(client);
  // Voce 5fc6709109fa: every read of this load goes through the stale
  // retry — a read discarded because the screen moved on is re-issued,
  // never painted as a refusal of this space.
  const reads = { ...gate, request: (path, options) => readFresh(() => gate.request(path, options)) };
  let domains = {};
  let schemaRead = true;
  try {
    const schema = await timed('schema', reads.request('/api/schema'));
    // A shapeless schema names nothing: unknown like a refused one, so a
    // space with active modules is never painted «not active» before its
    // schema is read. Only a read domains object counts as known — even
    // empty, so a space with genuinely no modules keeps its honest lines.
    if (schema == null || typeof schema !== 'object' || schema.domains == null || typeof schema.domains !== 'object') {
      schemaRead = false;
    } else {
      domains = schema.domains;
    }
    // The strip's Collega reads the shared channel state, like Stato sync
    // and #/connettori: without the composed adapters a channel nothing
    // serves would still be invited.
    const channelsMeta = domains?.channels?.metadata ?? domains?.channels;
    // No adapters metadata means unknown, not "nothing serves it": only a
    // read adapters list filters the invite (backlog:803d127c4458 keeps its
    // invite when the schema names no adapters).
    outcome.channelAdapters = Array.isArray(channelsMeta?.adapters) ? channelsMeta.adapters : null;
  } catch (error) {
    noteReadFailure('schema', error);
    schemaRead = false;
  }
  if (schemaRead !== true) {
    // Voce 5fc6709109fa: the schema did not read — the space's modules
    // are unknown, never absent. Nothing else started (voce 57994a8c7287:
    // no profile, no roster, no view), so a refused schema leaves no read
    // flying behind this return — and the render shows «not yet» with
    // Riprova, never «not active» or «done for today».
    outcome.schemaUnknown = true;
    outcome.timings = { ...stepMs, total: Math.max(0, nowMs() - loadStartedAt) };
    return outcome;
  }
  /** One fail-soft module read: the page ({ rows, capped }), or null after naming the failure. */
  const page = (scope, module, filters) => readModulePage(reads, module, filters).then(
    (paged) => paged,
    (error) => { noteReadFailure(scope, error); return null; },
  );
  const skip = Promise.resolve(undefined);
  const interactions = domains.interactions != null;
  // Backlog 803d127c4458: without a space id there is nothing to scope
  // the connections read to, so it is skipped and the section renders its
  // honest line — never another space's rows as this space's invite.
  const connectionsRead = domains.channels != null && space !== null
    ? readSpaceConnections(reads, space).then(
      (paged) => paged,
      (error) => { noteReadFailure('channel-connection', error); return null; },
    )
    : skip;
  // backlog:bab63e32acdb (verification 12/11: the names in «Da rispondere»
  // came 10-16 s late): the Clienti view is the slowest read — it never
  // holds the day back; its section waits in grey. Voce 57994a8c7287: it
  // starts in the second wave (see below), never beside the essentials.
  const repliesComposed = domains['customer-data'] != null;
  // backlog:a03226f6a8c3: the recap counts messages apart from customers,
  // so it reads the «Da leggere» view beside «Da rispondere» — one row
  // per unread customer with its own unreadCount. Fail-soft like the rest.
  // Voce 57994a8c7287: second wave (see below), never beside the essentials.
  // backlog:d08331558c50: the website forms feed the signal list — one
  // fail-soft read like the rest, gated on the composed domain.
  const submissionsRead = domains['site-forms'] != null
    ? page('site-form-submission', 'site-form-submission')
    : skip;
  // backlog:ca53e443db44 (verifier 17/11: first round, /api/profile at 5,9 s):
  // the profile never holds the essentials paint. Voce 57994a8c7287: since
  // the pin red it no longer even starts beside the essentials — it joins
  // the second wave and lands with the names below.
  const [tasksPage, appointmentsPage, connectionsPage, messagesPage, conversationsPage, submissionsPage, commitmentsPage] = await Promise.all([
    domains.work != null ? page('work-task', 'work-task', { status: 'open' }) : skip,
    domains.appointments != null ? page('appointment', 'appointment') : skip,
    connectionsRead,
    // The «Da rispondere» inbox: the latest messages and their conversations.
    // Messages are the inbox; conversations only lend the name and the closed
    // state, so a space without the conversation module still lists who is
    // waiting. A failed read keeps the section honest (unavailable).
    interactions ? page('inbox', 'interaction-message') : skip,
    interactions ? readModulePage(reads, 'conversation').catch(() => null) : skip,
    submissionsRead,
    // backlog:df9e199eb4ef follow-up: the written-commitment feed for the
    // advisor — fail-soft like every other read, never holding the paint.
    reads.request('/api/oggi/commitments').then(
      (answer) => answer,
      (error) => { noteReadFailure('commitments', error); return null; },
    ),
  ]);
  // Voce 57994a8c7287: the second wave starts only now that the essentials
  // are in — profile, roster and the two customer-data views, each
  // fail-soft as before. Nothing here holds the paint below: the
  // essentials already went out through onEssentials.
  const profileRead = timed('profile', reads.request('/api/profile')).then(
    (answer) => (answer && typeof answer === 'object' ? answer : null),
    (error) => { noteReadFailure('profile', error); return null; },
  );
  // Voce 785aeb28bd18 now rides the second wave: the member step still
  // never waits for the names or the brief — only for the essentials —
  // and a refused roster still falls back to the notes cue.
  const membersRead = timed('members', reads.request('/api/spine/memberships')).then(
    (answer) => (Array.isArray(answer?.items) ? answer.items : []),
    (error) => { noteReadFailure('memberships', error); return []; },
  );
  const repliesRead = repliesComposed
    ? reads.request(`/api/customer-data/customers?vista=${REPLIES_VIEW}&sort=recent&page=1&pageSize=10`).then(
      (answer) => buildServerReplies(answer, now),
      (error) => { noteReadFailure('da-rispondere', error); return null; },
    )
    : Promise.resolve(null);
  const unreadRead = repliesComposed
    ? reads.request(`/api/customer-data/customers?vista=${UNREAD_VIEW}&sort=recent&page=1&pageSize=50`).then(
      (answer) => buildUnreadSummary(answer),
      (error) => { noteReadFailure('da-leggere', error); return null; },
    )
    : Promise.resolve(null);
  // backlog:c2bf6b206d96: «Da rispondere» from the Clienti view, one source
  // for Oggi and Clienti; fail-soft to the messages read below.
  outcome.replies = null;
  outcome.repliesPending = repliesComposed;
  outcome.unreadSummary = null;
  if (tasksPage != null) {
    outcome.tasks = tasksPage.rows;
    outcome.tasksPartial = tasksPage.capped === true;
    outcome.workAvailable = true;
  }
  if (appointmentsPage != null) {
    outcome.appointments = appointmentsPage.rows;
    outcome.appointmentsPartial = appointmentsPage.capped === true;
    outcome.appointmentsAvailable = true;
  }
  if (submissionsPage != null) {
    outcome.submissions = submissionsPage.rows;
    outcome.submissionsPartial = submissionsPage.capped === true;
  }
  // backlog:df9e199eb4ef follow-up: the feed is optional — without it the
  // advisor simply shows no written-commitment proposal, never a failure.
  if (commitmentsPage != null) {
    outcome.commitments = Array.isArray(commitmentsPage.open) ? commitmentsPage.open : [];
    outcome.commitmentsPartial = commitmentsPage.partial === true;
  } else {
    outcome.commitments = [];
  }
  if (connectionsPage != null) {
    outcome.connections = connectionsPage.rows;
    outcome.channelsAvailable = true;
    outcome.channelsPartial = connectionsPage.capped === true;
  } else if (domains.channels != null) {
    // Backlog 0c0186a242af: the domain is composed but the connections did
    // not read — no space to scope to, or the scoped read was refused. The
    // section stays unknown instead of posing as «not active».
    outcome.channelsUnknown = true;
  }
  // Google Calendar and Gmail connect per person through the pilot's Google
  // consent, not through channel-connection rows: the same GET /api/profile
  // answer the Profilo screen reads. Unreadable stays null and contributes
  // no vote — an unknown state never poses as connected or missing.
  // backlog:ca53e443db44: the profile lands apart, in time for the names —
  // the essentials above already painted without it (null reads unknown).
  let essentialsPublished = false;
  const profileLanded = profileRead.then(
    (answer) => { outcome.profile = answer && typeof answer === 'object' ? answer : null; },
    (error) => { noteReadFailure('profile', error); outcome.profile = null; },
  );
  if (interactions) {
    outcome.inboxComposed = true;
    if (messagesPage != null) {
      outcome.inboxMessages = messagesPage.rows;
      outcome.inboxPartial = messagesPage.capped === true;
      outcome.inboxAvailable = true;
    }
    // A capped conversation page only drops some profile names (they read
    // fail-soft per subject, with the handle as fallback), never a waiting
    // row: only the messages page can hide a row, so only it sets the flag.
    if (conversationsPage != null) outcome.inboxConversations = conversationsPage.rows;
  }
  outcome.next = upcomingAppointment(outcome.appointments, now);
  // The essentials are in (agenda, Da rispondere, advisor, channels): the
  // day can paint now; the names and the call recap fill in after.
  outcome.channelActivityPending = domains.channels != null && space !== null;
  if (typeof onEssentials === 'function') {
    try {
      onEssentials({ ...outcome, pending: true });
    } catch (error) {
      noteReadFailure('paint', error);
    }
  }
  // backlog:ca53e443db44: the day is on screen — late rows may join in place.
  essentialsPublished = true;
  // Voce 785aeb28bd18: the essentials mark says where the first wave went.
  endStep('essentials', loadStartedAt);
  const subject = outcome.next != null && interactions
    ? { subjectResource: outcome.next.subjectResource, subjectId: outcome.next.subjectId }
    : null;
  // review Muse #792: the call recap reads apart, so a slow brief never
  // keeps the actions waiting once the names are in.
  const briefRead = (async () => {
    if (subject === null || !nonEmptyText(subject.subjectResource) || !nonEmptyText(subject.subjectId)) return;
    try {
      const [briefMessagesPage, briefCallsPage] = await Promise.all([
        readModulePage(reads, 'interaction-message', subject),
        readModulePage(reads, 'interaction-call', subject),
      ]);
      outcome.briefMessages = briefMessagesPage.rows;
      outcome.briefCalls = briefCallsPage.rows;
      outcome.interactionsAvailable = true;
    } catch (error) {
      noteReadFailure('interactions', error);
      outcome.briefMessages = [];
      outcome.briefCalls = [];
    }
  })();
  // The server view brings clean names; only without it are the names of the
  // messages read read from the profiles. Its own branch (review Muse #821):
  // a slow view never holds the agenda names or the actions back.
  outcome.inboxNamesPending = true;
  let repliesSettled = false;
  // backlog:971b3e0e (review Codex P2 on df720f0d): «Da rispondere» paints
  // as soon as its own data is in — the notification profile names repaint
  // after, without holding the ready rows or their count back.
  let namesPublished = false;
  // backlog:ca53e443db44: the rows publish as soon as their own read lands —
  // `false` keeps the grey name bars until the names wave publishes `true`.
  const named = (namesIn = true) => {
    if (typeof onNames !== 'function') return;
    try {
      onNames({ ...outcome, pending: namesIn !== true, briefPending: true });
    } catch (error) {
      noteReadFailure('paint', error);
    }
    if (namesIn === true) namesPublished = true;
  };
  // The activity endpoint sees the same channel projection as Stato sync.
  // Keep the scoped records read for inbox classification and let the
  // activity strip arrive independently of the first paint.
  const activityLanded = domains.channels == null || space === null ? skip
    : reads.request(`/api/connectors/activity?spaceId=${encodeURIComponent(space)}&feedLimit=1`)
      .then((activity) => {
        outcome.channelActivity = activity?.spaceId === space && Array.isArray(activity.connections) ? activity : null;
      }, (error) => {
        noteReadFailure(`connector activity spaceId=${space}`, error);
        outcome.channelActivity = null;
      }).then(() => {
        outcome.channelActivityPending = false;
        named(namesPublished);
      });
  const repliesBranch = repliesRead.then(async (replies) => {
    outcome.replies = replies;
    outcome.repliesPending = false;
    // The ready rows and their count paint now, even while a notification
    // profile read is still flying.
    if (namesPublished) named();
    // backlog:ca53e443db44: the essentials are already on screen while the
    // profile still flies — the rows join them now, the names after.
    else if (essentialsPublished) named(false);
    // The notification names read the profile's own mailboxes, so they wait
    // for it, like before — the rows above no longer do.
    await profileLanded;
    // backlog:971b3e0e: «Notifiche automatiche» always comes from the
    // local messages read, so its subjects need profile names on both
    // branches — the server view names «Da rispondere» itself, never the
    // notifications. The server branch reads notification subjects only,
    // with the same scan-wide base the render decides them from.
    outcome.inboxNames = !outcome.inboxAvailable
      ? {}
      : replies === null
        ? await readInboxNames(reads, outcome.inboxMessages, outcome.inboxConversations, now, { ownAddresses: ownMailboxes(outcome.profile, outcome.connections) })
        : await readNotificationNames(reads, outcome.inboxMessages, outcome.inboxConversations, now, {
          ownAddresses: ownMailboxes(outcome.profile, outcome.connections),
          correspondents: replies.correspondents ?? null,
        });
    outcome.inboxNamesPending = false;
    repliesSettled = true;
    // The notification names fill in after, in place.
    if (namesPublished) named();
  });
  // backlog:a03226f6a8c3: the «Da leggere» numbers land on their own
  // branch — a slow view never holds «Da rispondere» back, and the recap
  // repaints in place when they arrive.
  const unreadBranch = unreadRead.then((summary) => {
    outcome.unreadSummary = summary;
    if (namesPublished) named();
  });
  // Voce 57994a8c7287: the roster starts in the second wave (see above) —
  // joining it here only waits for what is still flying, never a new read.
  // The names mark says where the second wave went.
  const [appointmentNames, members] = await timed('names', Promise.all([
    readAppointmentNames(reads, outcome.appointments, outcome.next, now),
    membersRead,
  ]));
  outcome.appointmentNames = appointmentNames;
  outcome.members = members;
  // backlog:bd5e84545021: the names are in — the actions wake up now; only
  // the call recap and the notification names may still be reading (their
  // branches repaint in place through named, backlog:971b3e0e).
  named();
  const answeredLate = !repliesSettled;
  await repliesBranch;
  await unreadBranch;
  if (answeredLate) named();
  await briefRead;
  await activityLanded;
  // Voce 785aeb28bd18: where the load time went, step by step.
  outcome.timings = { ...stepMs, total: Math.max(0, nowMs() - loadStartedAt) };
  return outcome;
}

// ---------------------------------------------------------------------------
// Renderer: the greeting frame plus, once loaded, the recap, the advisor,
// the agenda, the brief and the channel invite. Sections with no data render
// their honest line, never a blank hole and never invented content.
// ---------------------------------------------------------------------------

/**
 * @param {object} doc DOM document (real or fake).
 * @param {string} tag
 * @param {string} [className]
 * @param {string} [text]
 */
import { el, uiButton, uiEmpty, uiLoading, uiMarkBusy, uiSkeleton } from './admin-ui.js'; // BO-F6-02: the single component library.

/**
 * Open a target Oggi links to: the Calendario with one event selected when
 * the target names one and the view can hand it over (backlog:bd5e84545021),
 * else the route.
 * @param {{ navigate?: (hash: string) => void, openCalendarEvent?: (event: any) => void }} events
 * @param {unknown} href
 * @param {unknown} calendarEvent
 */
function openTarget(events, href, calendarEvent) {
  if (calendarEvent != null && typeof events?.openCalendarEvent === 'function') {
    events.openCalendarEvent(calendarEvent);
    return;
  }
  if (typeof events?.navigate === 'function' && typeof href === 'string' && href !== '') events.navigate(href);
}

/**
 * A text slot that may still be arriving: a grey bar while `pending`, the
 * text after (backlog:bd5e84545021 — never a stand-in that reads as data).
 * @param {object} doc @param {string} tag @param {string | undefined} className
 * @param {unknown} text @param {boolean} pending @param {string} [width]
 */
function pendingText(doc, tag, className, text, pending, width = '55%') {
  if (!pending) return el(doc, tag, className, String(text ?? ''));
  const node = el(doc, tag, className);
  node.setAttribute('data-pending', 'true');
  node.appendChild(uiSkeleton(doc, { width }));
  return node;
}

/**
 * The day's skeleton while the first reads are pending (backlog:bd5e84545021,
 * production 11/11): grey bars where the recap, the advisor cards and the
 * agenda will be, no button to press and no word that could pass for data.
 * The wait is announced once, politely, for assistive tech.
 * @param {object} doc
 * @param {object} page
 */
function renderOggiSkeleton(doc, page) {
  const status = el(doc, 'p', 'sr-only', 'Carico la tua giornata…');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  page.appendChild(status);
  const box = el(doc, 'div', 'bo-oggi-skeleton');
  box.setAttribute('aria-busy', 'true');
  box.setAttribute('aria-hidden', 'true');
  box.setAttribute('data-oggi-skeleton', 'true');
  const recap = el(doc, 'p', 'bo-oggi-recap');
  recap.appendChild(uiSkeleton(doc, { width: '70%' }));
  box.appendChild(recap);
  const advisor = el(doc, 'section', 'bo-oggi-section');
  const list = el(doc, 'div', 'bo-oggi-actions');
  for (const width of ['45%', '60%', '38%']) {
    const row = el(doc, 'div', 'bo-oggi-row');
    row.appendChild(el(doc, 'span', 'bo-oggi-mono'));
    const body = el(doc, 'div', 'bo-oggi-body');
    const title = el(doc, 'p', 'bo-oggi-title');
    title.appendChild(uiSkeleton(doc, { width }));
    body.appendChild(title);
    const why = el(doc, 'p', 'bo-oggi-why');
    why.appendChild(uiSkeleton(doc, { width: '80%' }));
    body.appendChild(why);
    row.appendChild(body);
    list.appendChild(row);
  }
  advisor.appendChild(list);
  box.appendChild(advisor);
  const pair = el(doc, 'div', 'bo-oggi-pair');
  for (let card = 0; card < 2; card += 1) {
    const section = el(doc, 'section', 'bo-oggi-card');
    for (const width of ['40%', '85%', '70%', '78%']) section.appendChild(uiSkeleton(doc, { width, block: true }));
    pair.appendChild(section);
  }
  box.appendChild(pair);
  page.appendChild(box);
}

/**
 * One advisor row: record tag, title, motive, the Domani and CTA buttons
 * while open, the decided state after. A durable "Domani" (a follow-up,
 * whose `run` commits through the work-task action) attenuates with no
 * session undo; session-only decisions keep "Annulla".
 * @param {object} doc
 * @param {{ id?: unknown, kind?: unknown, mono?: unknown, title?: unknown, why?: unknown, cta?: unknown, href?: unknown, run?: unknown }} action
 * @param {'open' | 'done' | 'postponed'} state
 * @param {{ onExecute?: (action: any) => void, onPostpone?: (id: string) => void, onUndo?: (id: string) => void, navigate?: (hash: string) => void }} [events]
 * @param {boolean} [disabled]
 * @param {{ id: unknown, kind: string } | null} [pressed] cta-loading: the button whose write is in flight
 */
function renderAdvisorRow(doc, action, state, events = {}, disabled = false, pressed = null) {
  const row = el(doc, 'div', 'bo-oggi-row');
  row.setAttribute('data-action', String(action?.id ?? ''));
  if (state !== 'open') row.setAttribute('data-state', state);
  if (disabled) row.setAttribute('aria-busy', 'true');
  row.appendChild(el(doc, 'span', `bo-oggi-mono${action?.channel ? ` bo-tile-${String(action.channel).toLowerCase()}` : ''}`, String(action?.mono ?? '')));
  const body = el(doc, 'div', 'bo-oggi-body');
  // The prototype's title opens the record the suggestion is about, through
  // the shell router like every other in-app anchor.
  const href = typeof action?.href === 'string' && action.href !== '' ? action.href : null;
  // backlog:bd5e84545021: a card whose name is still being read shows grey
  // bars, not «un ospite da confermare» — and no link to follow yet.
  const namePending = action?.namePending === true;
  const title = pendingText(doc, href && !namePending ? 'a' : 'p', 'bo-oggi-title', action?.title, namePending, '50%');
  if (href && !namePending) {
    title.setAttribute('href', href);
    title.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      openTarget(events, href, action?.calendarEvent ?? null);
    });
  }
  body.appendChild(title);
  body.appendChild(pendingText(doc, 'p', 'bo-oggi-why', action?.why, namePending, '75%'));
  // The prototype's violet third line: the AI's prepared next step, only
  // when the action carries one — never an invented suggestion. The note
  // renders verbatim: prototype notes already carry their own ✦ when they
  // are AI suggestions, and prefixing one here would double it.
  if (typeof action?.note === 'string' && action.note !== '') body.appendChild(el(doc, 'p', 'bo-oggi-note', action.note));
  row.appendChild(body);
  if (state === 'open') {
    const controls = el(doc, 'div', 'bo-oggi-btns');
    const postpone = el(doc, 'button', 'small ghost', 'Domani');
    postpone.setAttribute('data-triage', 'postpone');
    postpone.disabled = disabled;
    if (disabled && pressed?.id === action?.id && pressed?.kind === 'postpone') uiMarkBusy(postpone, 'Sposto…');
    postpone.addEventListener('click', () => events.onPostpone?.(action.id));
    const execute = el(doc, 'button', 'small primary', String(action?.cta ?? 'Apri'));
    execute.setAttribute('data-triage', 'execute');
    execute.disabled = disabled;
    if (disabled && pressed?.id === action?.id && pressed?.kind === 'execute') uiMarkBusy(execute, 'Salvo…');
    execute.addEventListener('click', () => events.onExecute?.(action));
    controls.appendChild(postpone);
    controls.appendChild(execute);
    row.appendChild(controls);
  } else if (action?.run === 'complete-task') {
    // Durable decision: the work-task postpone action already moved the due
    // date, or complete already closed the task, with timeline evidence. No
    // session "Annulla" here — it would imply the decision was reversed
    // while the stored record says otherwise (the work package has no
    // reopen).
    const done = el(doc, 'div', 'bo-oggi-btns');
    done.appendChild(el(doc, 'span', 'bo-oggi-state', state === 'done' ? '✓ Fatto' : 'Rimandato a domani'));
    row.appendChild(done);
  } else {
    const done = el(doc, 'div', 'bo-oggi-btns');
    done.appendChild(el(
      doc, 'span', 'bo-oggi-state',
      state === 'done' ? '✓ Fatto' : 'Rimandato a domani',
    ));
    const undo = el(doc, 'button', 'small secondary', 'Annulla');
    undo.setAttribute('data-triage', 'undo');
    undo.disabled = disabled;
    undo.addEventListener('click', () => events.onUndo?.(action.id));
    done.appendChild(undo);
    row.appendChild(done);
  }
  return row;
}

/**
 * Render the Oggi home into the given mount. Without `home` this is the
 * greeting frame over the delivered-screen links (pre-BO-F3-04 behavior);
 * with `loading` the frame shows the loading state instead of the links,
 * while the home's reads are pending; with `home` it is the full screen.
 *
 * @param {{
 *   doc: object,
 *   mount: object,
 *   spaceName?: unknown,
 *   userName?: unknown,
 *   links?: Array<{ id: unknown, label: string, route: string }>,
 *   navigate?: (hash: string) => void,
 *   now?: Date,
 *   loading?: boolean,
 *   stalled?: { onRetry?: () => void } | null,
 *   home?: {
 *     recap?: string,
 *     actions?: Array<any>,
 *     triage?: Record<string, string>,
 *     capped?: boolean,
 *     agenda?: Array<{ id: unknown, time: unknown, title: unknown, who?: unknown, href: unknown }>,
 *     brief?: { title: unknown, when: unknown, bullets: Array<string>, sources: Array<{ label: string, href: string }> } | null,
 *     missing?: Array<{ channel: unknown, label: unknown }>,
 *     connections?: Array<{ channel?: unknown, status?: unknown }>,
 *     channelActivity?: any,
 *     channelActivityPending?: boolean,
 *     channelAdapters?: unknown,
 *     channelsPartial?: boolean,
 *     channelsUnknown?: boolean,
 *     tasksPartial?: boolean,
 *     appointmentsPartial?: boolean,
 *     profile?: unknown,
 *     schemaUnknown?: boolean,
 *     availability?: { work?: boolean, appointments?: boolean, channels?: boolean },
 *     error?: string,
 *     events?: { onExecute?: (action: any) => void, onPostpone?: (id: string) => void, onUndo?: (id: string) => void, navigate?: (hash: string) => void, openCalendarEvent?: (event: { id: string, day: string }) => void, onToggleNotifications?: (open: boolean) => void, onRetrySchema?: () => void },
 *     disabled?: boolean,
 *     namesPending?: boolean,
 *     notificationsOpen?: boolean,
 *     inbox?: { available?: boolean, partial?: boolean, total?: number, rows?: Array<any>, notifications?: { total: number, rows: Array<any> } } | null,
 *     pressed?: { id: unknown, kind: string } | null,
 *   },
 * }} options
 */
export function renderOggi({
  doc,
  mount,
  spaceName = '',
  userName = '',
  links = [],
  navigate = () => {},
  now = new Date(),
  loading = false,
  stalled = null,
  home = null,
} = {}) {
  while (mount.firstChild) mount.removeChild(mount.firstChild);
  // The prototype's Oggi is one centred 900 px column (data-screen-label "00 Oggi").
  const page = el(doc, 'div', 'bo-oggi');
  mount.appendChild(page);
  const person = nonEmptyText(userName) ?? (typeof spaceName === 'string' && spaceName !== '' ? spaceName : 'il tuo spazio');
  // backlog:acd136b3cd5d: Rome hour, never the device clock (an invalid
  // instant keeps the old neutral fallback through greetingForHour).
  const rome = now instanceof Date ? romeHour(now) : null;
  const hour = rome === null ? (now instanceof Date ? now.getHours() : NaN) : rome;

  page.appendChild(el(doc, 'p', 'bo-kicker', oggiDateLine(now)));
  // The prototype's only h1: same bo-oggi-hello token, so the supervisor's
  // scale is untouched — only the semantics change (C6).
  page.appendChild(el(doc, 'h1', 'bo-oggi-hello', `${greetingForHour(hour)}, ${person}`));

  if (home == null && stalled) {
    // Backlog 2a075e2d9250: the reads passed their ceiling — an honest note
    // with Riprova, never «Carico…» forever.
    const note = uiEmpty(doc, {
      title: 'La tua giornata ci mette più del solito.',
      text: 'Il server risponde piano: riprova tra poco.',
    });
    note.setAttribute('role', 'alert');
    const retry = uiButton(doc, { label: 'Riprova', attrs: { type: 'button', 'data-action': 'oggi-retry' } });
    retry.addEventListener('click', () => { if (typeof stalled.onRetry === 'function') stalled.onRetry(); });
    note.appendChild(retry);
    page.appendChild(note);
    return;
  }

  if (home == null && loading === true) {
    // Reads pending (production 07/11): never the shortcut list that looked
    // like the real home; since backlog:bd5e84545021 the day's skeleton.
    renderOggiSkeleton(doc, page);
    return;
  }

  if (home == null) {
    page.appendChild(el(
      doc,
      'p',
      'bo-muted',
      'Le schermate pronte del tuo spazio, in un posto solo.',
    ));
    appendLinkList(doc, page, links, navigate);
    return;
  }

  const events = { ...(home.events ?? {}), navigate };
  // Voce 5fc6709109fa: while the schema is unread the space's modules are
  // unknown — no section may paint them «not active», and the day may not
  // read «done». The sections below show «not yet» with Riprova instead.
  const schemaUnknown = home.schemaUnknown === true;
  // backlog:bd5e84545021: while the names are still being read every action
  // waits too — a click that does nothing is worse than a grey button.
  const namesPending = home.namesPending === true;
  const disabled = home.disabled === true || namesPending;
  const triage = home.triage ?? {};
  const actions = Array.isArray(home.actions) ? home.actions : [];

  // The recap counts «Da rispondere»: while that count reads, a grey bar —
  // never «Niente in sospeso» before the count is in (backlog:bab63e32acdb).
  if (home.recapPending === true) {
    const recap = el(doc, 'p', 'bo-oggi-recap');
    recap.setAttribute('data-oggi-recap', 'true');
    recap.setAttribute('data-pending', 'true');
    recap.appendChild(uiSkeleton(doc, { width: '70%' }));
    page.appendChild(recap);
  } else if (typeof home.recap === 'string' && home.recap !== '') {
    const recap = el(doc, 'p', 'bo-oggi-recap', home.recap);
    recap.setAttribute('data-oggi-recap', 'true');
    page.appendChild(recap);
  }

  // ---- Advisor ----
  const advisor = el(doc, 'section', 'bo-oggi-section');
  const head = el(doc, 'div', 'bo-oggi-head');
  head.appendChild(el(doc, 'h3', undefined, '✦ Il tuo advisor'));
  const progress = advisorProgress(actions, triage);
  if (progress.total > 0) {
    const bar = el(doc, 'div', 'bo-oggi-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(progress.total));
    bar.setAttribute('aria-valuenow', String(progress.handled));
    const fill = el(doc, 'div', 'bo-oggi-fill');
    const ratio = progress.handled / progress.total;
    fill.setAttribute('style', `width: ${Math.round(ratio * 100)}%`);
    bar.appendChild(fill);
    head.appendChild(bar);
  }
  head.appendChild(el(doc, 'p', 'bo-oggi-progress', `${progress.handled} di ${progress.total} ${progress.total === 1 ? 'fatta' : 'fatte'}`));
  advisor.appendChild(head);
  // The prototype's done line shows once no card is open (allDone): the
  // decided cards stay listed above it, attenuated (C14).
  const allDone = actions.every((action) => triageState(triage, action?.id) !== 'open');
  if (actions.length > 0) {
    const list = el(doc, 'div', 'bo-oggi-actions');
    for (const action of actions) {
      list.appendChild(renderAdvisorRow(doc, action, triageState(triage, action?.id), events, disabled, home.pressed ?? null));
    }
    advisor.appendChild(list);
    if (home.capped === true) {
      advisor.appendChild(el(doc, 'p', 'bo-muted', `Mostro le prime ${actions.length} azioni.`));
    }
  }
  // Backlog 803d127c4458: the follow-up source itself can pass the page —
  // the advisor cards are capped apart, so the source cut needs its own
  // note, never a silent cut of scadenze.
  if (home.tasksPartial === true) {
    advisor.appendChild(el(doc, 'p', 'bo-muted', `L'elenco delle cose da fare è parziale (oltre ${OGGI_READ_LIMIT} voci).`));
  }
  // Production 11/11: «Hai finito per oggi» over 32 messages waiting. The
  // day is done only when nothing waits in «Da rispondere» either.
  const waitingReplies = home.inbox != null && home.inbox.available !== false ? Number(home.inbox.total ?? 0) : 0;
  // backlog:5cf918c2246e: «da leggere» is not «da rispondere» — a customer
  // with unread messages nobody has to answer (a teammate already replied,
  // a notification, a closed thread) still waits to be read. The day is done
  // only when nothing waits to be read either.
  // backlog:a03226f6a8c3 (review Muse rev-agent-crm-988 testa fe04fb68):
  // the customers pill (home.inbox.unread) is not a message count — the
  // done box and the «da leggere» lines read the summary (customers +
  // messages + exact) with the recap's clienti/messaggi wording.
  const unreadSummary = home.inbox != null && home.inbox.unreadSummary != null && typeof home.inbox.unreadSummary === 'object'
    ? home.inbox.unreadSummary
    : null;
  const unreadCustomers = Number.isSafeInteger(unreadSummary?.customers) && unreadSummary.customers > 0
    ? unreadSummary.customers
    : (home.inbox != null && home.inbox.available !== false && Number.isSafeInteger(home.inbox.unread) && home.inbox.unread > 0
      ? home.inbox.unread
      : 0);
  const unreadSummaryMessages = Number.isSafeInteger(unreadSummary?.messages) && unreadSummary.messages > 0
    ? unreadSummary.messages
    : null;
  const unreadSummaryExact = unreadSummary?.exact === true;
  const unreadText = unreadWords({ customers: unreadCustomers, messages: unreadSummaryMessages, exact: unreadSummaryExact });
  const unreadSingular = unreadSummaryMessages !== null
    ? unreadSummaryMessages === 1 && unreadSummaryExact !== false
    : unreadCustomers === 1;
  // review Muse #795: a floor from a truncated scan never reads «finito».
  // An unreadable inbox is unknown too (review Muse #795 giro 2): never «finito».
  const waitingFloor = home.inbox != null && (home.inbox.available === false || home.inbox.totalIsExact === false);
  // The done line lives in its own box, so the late «Da rispondere» count
  // fills it in place (backlog:bab63e32acdb).
  const done = el(doc, 'div');
  done.setAttribute('data-oggi-done', 'true');
  if (schemaUnknown) {
    // Voce 5fc6709109fa: the space did not read — «not yet» with Riprova,
    // never «done for today» over an unread space.
    done.appendChild(el(doc, 'p', 'bo-muted', 'Non sono riuscito a leggere questo spazio. Riprovo da solo tra poco.'));
    const retry = uiButton(doc, { label: 'Riprova', attrs: { type: 'button', 'data-action': 'oggi-retry-schema' } });
    retry.addEventListener('click', () => {
      if (typeof events.onRetrySchema === 'function') events.onRetrySchema();
    });
    done.appendChild(retry);
  } else if (!allDone || home.inbox?.pending === true) {
    // Nothing to say yet: the count of the messages waiting is still reading.
  } else if (waitingReplies === 0 && !waitingFloor && unreadText === null) {
    done.appendChild(el(doc, 'p', 'bo-oggi-empty', '✓ Hai finito per oggi. Ti scrivo io se arriva qualcosa di urgente.'));
  } else if (waitingReplies === 0 && !waitingFloor) {
    done.appendChild(el(doc, 'p', 'bo-muted', `Hai risposto a tutto. ${unreadSingular ? 'Resta' : 'Restano'} ${unreadText}, qui sotto.`));
  } else if (waitingFloor) {
    done.appendChild(el(doc, 'p', 'bo-muted', 'Nessun suggerimento aperto. Controlla i messaggi da rispondere qui sotto.'));
  } else {
    done.appendChild(el(doc, 'p', 'bo-muted', waitingReplies === 1
      ? 'Nessun suggerimento aperto. Resta 1 messaggio da rispondere, qui sotto.'
      : `Nessun suggerimento aperto. Restano ${waitingReplies} messaggi da rispondere, qui sotto.`));
  }
  advisor.appendChild(done);
  if (home.availability?.work === false) {
    advisor.appendChild(el(doc, 'p', 'bo-muted', schemaUnknown
      ? 'I follow-up non si sono potuti leggere in questo spazio.'
      : 'I follow-up non sono attivi in questo spazio: niente azioni da proporre.'));
  }
  page.appendChild(advisor);

  // ---- Da rispondere: the conversations waiting for the team ----
  if (home.inbox == null && schemaUnknown) {
    // Voce 5fc6709109fa: the space did not read — the section stays, with
    // «not yet» instead of silence.
    const inbox = el(doc, 'section', 'bo-oggi-section bo-oggi-inbox');
    inbox.setAttribute('data-oggi-section', 'inbox');
    const inboxHead = el(doc, 'div', 'bo-oggi-head');
    inboxHead.appendChild(el(doc, 'h3', undefined, 'Da rispondere'));
    inbox.appendChild(inboxHead);
    inbox.appendChild(el(doc, 'p', 'bo-muted', 'Non ho potuto leggere i messaggi di questo spazio.'));
    page.appendChild(inbox);
  } else if (home.inbox != null) {
    const inbox = el(doc, 'section', 'bo-oggi-section bo-oggi-inbox');
    inbox.setAttribute('data-oggi-section', 'inbox');
    const inboxHead = el(doc, 'div', 'bo-oggi-head');
    inboxHead.appendChild(el(doc, 'h3', undefined, 'Da rispondere'));
    const waitingCount = Number(home.inbox.total ?? 0);
    const countFloor = home.inbox.totalIsExact === false;
    if (home.inbox.pending === true) {
      const count = el(doc, 'p', 'bo-oggi-progress');
      count.setAttribute('data-pending', 'true');
      count.appendChild(uiSkeleton(doc, { width: '5em' }));
      inboxHead.appendChild(count);
    } else if (home.inbox.available !== false) {
      // An unreadable inbox shows no count: «0 in attesa» would read as measured.
      inboxHead.appendChild(el(doc, 'p', 'bo-oggi-progress', `${countFloor ? 'almeno ' : ''}${waitingCount} in attesa`));
    }
    inbox.appendChild(inboxHead);
    const inboxRows = Array.isArray(home.inbox.rows) ? home.inbox.rows : [];
    /** One inbox row; `reply` adds the «Rispondi» button (people only). */
    const inboxRow = (entry, reply) => {
      const row = el(doc, 'div', 'bo-oggi-row bo-oggi-inbox-row');
      row.setAttribute('data-conversation', String(entry.id ?? ''));
      row.appendChild(el(doc, 'span', `bo-oggi-mono${entry.channel ? ` bo-tile-${entry.channel}` : ''}`, String(entry.mono ?? '')));
      const body = el(doc, 'div', 'bo-oggi-body');
      const href = typeof entry.href === 'string' && entry.href !== '' ? entry.href : null;
      const namePending = entry.namePending === true;
      const title = pendingText(doc, href && !namePending ? 'a' : 'p', 'bo-oggi-title', entry.name, namePending, '35%');
      if (href && !namePending) {
        title.setAttribute('href', href);
        title.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          navigate(href);
        });
      }
      body.appendChild(title);
      body.appendChild(el(doc, 'p', 'bo-oggi-why', String(entry.preview ?? '')));
      if (entry.when) body.appendChild(el(doc, 'p', 'bo-oggi-note', String(entry.when)));
      row.appendChild(body);
      if (href && reply) {
        const controls = el(doc, 'div', 'bo-oggi-btns');
        const button = el(doc, 'button', 'small primary', 'Rispondi');
        button.setAttribute('data-action', 'inbox-reply');
        button.disabled = disabled;
        button.addEventListener('click', () => navigate(href));
        controls.appendChild(button);
        row.appendChild(controls);
      }
      return row;
    };
    let unreadLinked = false;
    if (home.inbox.pending === true) {
      // backlog:bab63e32acdb: the server view is reading — no word that
      // could pass for «nobody waits». backlog:ee1244a145c9: the count is
      // still reading too, so the wait names itself instead of drawing
      // rows — a row-shaped skeleton promises conversations the count may
      // then deny.
      const wait = el(doc, 'p', 'bo-muted');
      wait.setAttribute('data-pending', 'true');
      wait.setAttribute('role', 'status');
      wait.setAttribute('aria-busy', 'true');
      wait.appendChild(el(doc, 'span', undefined, 'Leggo i messaggi da rispondere…'));
      wait.appendChild(uiSkeleton(doc, { width: '40%', block: true }));
      inbox.appendChild(wait);
    } else if (home.inbox.available === false) {
      inbox.appendChild(el(doc, 'p', 'bo-muted', 'I messaggi non si sono potuti leggere. Riprova più tardi.'));
    } else if (inboxRows.length === 0 && countFloor) {
      // review Muse #795: an empty page of a truncated scan proves nothing.
      const note = el(doc, 'p', 'bo-muted', 'Non riesco a contare tutti i messaggi da rispondere qui. ');
      if (home.inbox.source === 'server' && typeof events.openClientiView === 'function') {
        const all = el(doc, 'a', 'bo-oggi-more', 'Guardali in Clienti →');
        all.setAttribute('href', clientiViewHash(REPLIES_VIEW));
        all.setAttribute('data-action', 'inbox-all');
        all.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          events.openClientiView(REPLIES_VIEW);
        });
        note.appendChild(all);
      }
      inbox.appendChild(note);
    } else if (inboxRows.length === 0 && unreadText !== null) {
      // backlog:5cf918c2246e: an empty «Da rispondere» with unread messages
      // never reads «nobody waits» alone — the unread wait names itself here
      // (with its Clienti link when it can open it), and the trailing
      // «da leggere» line stays silent.
      const note = el(doc, 'p', 'bo-muted');
      note.appendChild(el(doc, 'span', null, 'Nessun messaggio aspetta una risposta, ma '));
      if (typeof events.openClientiView === 'function') {
        const unreadLink = el(doc, 'a', 'bo-oggi-more', `${unreadText} in Clienti →`);
        unreadLink.setAttribute('href', clientiViewHash(UNREAD_VIEW));
        unreadLink.setAttribute('data-action', 'inbox-unread');
        unreadLink.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          events.openClientiView(UNREAD_VIEW);
        });
        note.appendChild(unreadLink);
        unreadLinked = true;
      } else {
        note.appendChild(el(doc, 'span', null, `${unreadText}.`));
      }
      inbox.appendChild(note);
    } else if (inboxRows.length === 0) {
      inbox.appendChild(el(doc, 'p', 'bo-muted', 'Nessun messaggio aspetta una risposta.'));
    } else {
      const list = el(doc, 'div', 'bo-oggi-actions');
      for (const entry of inboxRows) list.appendChild(inboxRow(entry, true));
      inbox.appendChild(list);
      if (waitingCount > inboxRows.length) {
        // Production 11/11: the other conversations were out of reach — no
        // link, no inbox in the sidebar. «Vedi tutte» opens Clienti › Da
        // rispondere, the same list this section is cut from.
        const more = el(doc, 'p', 'bo-muted', `Mostro le ${inboxRows.length} più recenti su ${home.inbox.totalIsExact === false ? 'almeno ' : ''}${waitingCount}. `);
        if (home.inbox.source === 'server' && typeof events.openClientiView === 'function') {
          const all = el(doc, 'a', 'bo-oggi-more', 'Vedi tutte →');
          all.setAttribute('href', clientiViewHash(REPLIES_VIEW));
          all.setAttribute('data-action', 'inbox-all');
          all.addEventListener('click', (event) => {
            if (event && typeof event.preventDefault === 'function') event.preventDefault();
            events.openClientiView(REPLIES_VIEW);
          });
          more.appendChild(all);
        }
        inbox.appendChild(more);
      }
    }
    // backlog:c2bf6b206d96: «Da leggere» stays its own wait, named apart.
    // backlog:5cf918c2246e: folded into the empty note above when it fired.
    // backlog:a03226f6a8c3: the recap's clienti/messaggi words, never the
    // customers pill as a message count.
    if (!unreadLinked && unreadText !== null && typeof events.openClientiView === 'function') {
      const line = el(doc, 'a', 'bo-oggi-more', `${unreadText} in Clienti →`);
      line.setAttribute('href', clientiViewHash(UNREAD_VIEW));
      line.setAttribute('data-action', 'inbox-unread');
      line.addEventListener('click', (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        events.openClientiView(UNREAD_VIEW);
      });
      inbox.appendChild(line);
    }
    // Backlog 803d127c4458: past the messages page the count above
    // undercounts — the cut is disclosed, never silent, with the way to
    // see the rest (Clienti › Tutti, like the other inbox notes above).
    if (home.inbox.partial === true) {
      const note = el(doc, 'p', 'bo-muted', `L'elenco dei messaggi è parziale (oltre ${OGGI_READ_LIMIT} voci). `);
      if (typeof events.openClientiView === 'function') {
        const all = el(doc, 'a', 'bo-oggi-more', 'Vedi tutti in Clienti →');
        all.setAttribute('href', clientiViewHash('tutti'));
        all.setAttribute('data-action', 'inbox-all-messages');
        all.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          events.openClientiView('tutti');
        });
        note.appendChild(all);
      }
      inbox.appendChild(note);
    }
    // backlog:bab63e32acdb: receipts and no-reply notices sit apart, closed
    // by default, with no «Rispondi» — like Gmail's Aggiornamenti.
    const notifications = home.inbox.available === false ? null : home.inbox.notifications;
    const notificationRows = Array.isArray(notifications?.rows) ? notifications.rows : [];
    const notificationCount = Number(notifications?.total ?? 0);
    if (notificationCount > 0 && notificationRows.length > 0) {
      const group = el(doc, 'div', 'bo-oggi-notifications');
      group.setAttribute('data-oggi-notifications', 'true');
      const open = home.notificationsOpen === true;
      const toggle = el(doc, 'button', 'small ghost bo-oggi-notifications-toggle',
        `${open ? '▾' : '▸'} Notifiche automatiche (${notificationCount})`);
      toggle.setAttribute('type', 'button');
      toggle.setAttribute('data-action', 'inbox-notifications');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      const list = el(doc, 'div', `bo-oggi-actions${open ? '' : ' hidden'}`);
      list.setAttribute('data-oggi-notifications-list', 'true');
      for (const entry of notificationRows) list.appendChild(inboxRow(entry, false));
      if (notificationCount > notificationRows.length) {
        list.appendChild(el(doc, 'p', 'bo-muted', `Mostro le ${notificationRows.length} più recenti su ${notificationCount}.`));
      }
      toggle.addEventListener('click', () => {
        const opened = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', opened ? 'true' : 'false');
        toggle.textContent = `${opened ? '▾' : '▸'} Notifiche automatiche (${notificationCount})`;
        list.setAttribute('class', opened ? 'bo-oggi-actions' : 'bo-oggi-actions hidden');
        if (typeof events.onToggleNotifications === 'function') events.onToggleNotifications(opened);
      });
      group.appendChild(toggle);
      group.appendChild(list);
      inbox.appendChild(group);
    }
    page.appendChild(inbox);
  }

  // ---- Agenda and pre-call brief: two cards side by side ----
  const pair = el(doc, 'div', 'bo-oggi-pair');
  page.appendChild(pair);
  const agenda = el(doc, 'section', 'bo-oggi-card');
  agenda.setAttribute('data-oggi-section', 'agenda');
  agenda.appendChild(el(doc, 'h3', undefined, 'Agenda di oggi'));
  const rows = Array.isArray(home.agenda) ? home.agenda : [];
  if (home.availability?.appointments === false) {
    agenda.appendChild(el(doc, 'p', 'bo-muted', schemaUnknown
      ? 'Non ho potuto leggere il calendario di questo spazio.'
      : 'Il calendario non è attivo in questo spazio.'));
  } else if (rows.length === 0) {
    agenda.appendChild(el(doc, 'p', 'bo-muted', 'Niente appuntamenti oggi.'));
  } else {
    const list = el(doc, 'div', 'bo-oggi-agenda');
    for (const entry of rows) {
      const item = el(doc, 'div', 'bo-oggi-agenda-row');
      if (entry?.past === true) item.setAttribute('data-state', 'past');
      item.appendChild(el(doc, 'span', 'bo-oggi-time', String(entry?.time ?? '')));
      const cell = el(doc, 'div');
      if (entry?.titlePending === true) {
        // backlog:bd5e84545021: the name is still being read — a grey bar.
        cell.appendChild(pendingText(doc, 'span', 'bo-oggi-title', '', true, '60%'));
      } else if (typeof entry?.href === 'string' && entry.href !== '') {
        // The prototype's agenda title is dark ink, not a green underlined
        // link: the same `bo-oggi-title` hook the advisor titles use (ink,
        // underline on hover only). Navigation stays — a click still opens
        // the scheda — only the paint follows the prototype. No new class.
        const anchor = el(doc, 'a', 'bo-oggi-title', String(entry?.title ?? ''));
        anchor.setAttribute('href', entry.href);
        anchor.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          openTarget(events, entry.href, entry?.calendarEvent ?? null);
        });
        cell.appendChild(anchor);
      } else {
        cell.appendChild(el(doc, 'span', undefined, String(entry?.title ?? '')));
      }
      // The prototype's "chi" line under every appointment: the contact's
      // own channel/email or what the appointment is about, never the slot
      // holder. A shared muted token (no new stylesheet); the supervisor
      // dresses the exact spacing.
      if (entry?.whoPending === true) {
        cell.appendChild(pendingText(doc, 'div', 'bo-muted', '', true, '45%'));
      } else if (typeof entry?.who === 'string' && entry.who !== '') {
        cell.appendChild(el(doc, 'div', 'bo-muted', entry.who));
      }
      item.appendChild(cell);
      list.appendChild(item);
    }
    agenda.appendChild(list);
  }
  // Backlog 803d127c4458: past the page the agenda may miss scadenze —
  // the cut is disclosed, never silent.
  if (home.appointmentsPartial === true) {
    agenda.appendChild(el(doc, 'p', 'bo-muted', `L'elenco degli appuntamenti è parziale (oltre ${OGGI_READ_LIMIT} voci).`));
  }
  if (home.availability?.appointments !== false) {
    const toCalendar = el(doc, 'a', 'bo-oggi-more', 'Apri il calendario →');
    toCalendar.setAttribute('href', '#/calendario');
    toCalendar.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      navigate('#/calendario');
    });
    agenda.appendChild(toCalendar);
  }
  pair.appendChild(agenda);

  // ---- Pre-call brief ----
  // The prototype's grid always pairs the agenda with this card
  // (backlog:5083e7a77c26): with no call ahead it stays, with an honest
  // line instead of disappearing from the screen.
  const brief = el(doc, 'section', 'bo-oggi-card bo-oggi-ai');
  brief.setAttribute('data-oggi-section', 'brief');
  brief.appendChild(el(doc, 'h3', undefined, '✦ Prima della prossima call'));
  if (home.briefPending === true && home.brief != null) {
    // Backlog 2a075e2d9250: the day paints before the call's messages are
    // read; the card says it is still reading instead of an empty recap.
    const who = el(doc, 'p', 'bo-oggi-brief-who');
    if (home.brief.titlePending === true) {
      // backlog:bd5e84545021: the guest's name is still being read.
      who.appendChild(uiSkeleton(doc, { width: '40%' }));
      who.appendChild(el(doc, 'span', undefined, ` · ${String(home.brief.when ?? '')}`));
    } else {
      who.textContent = `${String(home.brief.title ?? '')} · ${String(home.brief.when ?? '')}`;
    }
    brief.appendChild(who);
    brief.appendChild(uiLoading(doc, { label: 'messaggi e chiamate da ripassare' }));
  } else if (home.availability?.appointments === false) {
    brief.appendChild(el(doc, 'p', 'bo-muted', schemaUnknown
      ? 'Non ho potuto leggere il calendario di questo spazio.'
      : 'Il calendario non è attivo in questo spazio: qui comparirà il ripasso prima di ogni call.'));
  } else if (home.brief == null) {
    brief.appendChild(el(doc, 'p', 'bo-muted', 'Nessuna call in programma. Quando ne fissi una, qui trovi messaggi e chiamate da ripassare prima.'));
  } else {
    brief.appendChild(el(
      doc, 'p', 'bo-oggi-brief-who',
      `${String(home.brief.title ?? '')} · ${String(home.brief.when ?? '')}`,
    ));
    const bullets = el(doc, 'ul', 'bo-oggi-brief');
    for (const bullet of home.brief.bullets ?? []) {
      bullets.appendChild(el(doc, 'li', undefined, String(bullet)));
    }
    brief.appendChild(bullets);
    if (Array.isArray(home.brief.sources) && home.brief.sources.length > 0) {
      const sources = el(doc, 'p', 'bo-oggi-sources');
      sources.appendChild(el(doc, 'span', undefined, 'Fonti: '));
      const cardSource = home.brief.sources.find((source) => source?.label === 'Apri la scheda') ?? null;
      home.brief.sources.filter((source) => source !== cardSource).forEach((source, index) => {
        if (index > 0) sources.appendChild(el(doc, 'span', undefined, ' · '));
        const anchor = el(doc, 'a', 'bo-setting-link', String(source?.label ?? ''));
        anchor.setAttribute('href', String(source?.href ?? ''));
        anchor.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          openTarget(events, String(source?.href ?? ''), source?.calendarEvent ?? null);
        });
        sources.appendChild(anchor);
      });
      brief.appendChild(sources);
      if (cardSource) {
        // The prototype's violet CTA under the sources: a real button that
        // navigates to the customer scheda, like the prototype. The explicit
        // `ui-btn` base (no `ui-btn-*` variant) keeps the `ui-*` contract
        // the raw-control test enforces without letting the later
        // `.ui-btn-secondary` rule override the violet `.bo-oggi-cta`
        // background in styles.css (which this screen must not touch).
        const open = el(doc, 'button', 'bo-oggi-cta ui-btn', 'Apri la scheda');
        open.setAttribute('type', 'button');
        open.addEventListener('click', () => {
          navigate(String(cardSource.href ?? ''));
        });
        brief.appendChild(open);
      }
    }
  }
  pair.appendChild(brief);

  // ---- Missing channels ----
  const missing = Array.isArray(home.missing) ? home.missing : [];
  if (home.availability?.channels === false && home.channelActivity == null && !home.channelActivityPending) {
    // Backlog 803d127c4458: even when the channels do not read (no space
    // yet, refused read, package not composed), the operator keeps the way
    // to connect one — the strip never strands them without a link.
    // Backlog 0c0186a242af: without a readable space the section is
    // unknown, never «not active» — Oggi did not read, so it cannot say.
    const note = el(doc, 'section', 'bo-oggi-section');
    note.setAttribute('data-oggi-section', 'channels');
    note.appendChild(el(doc, 'p', 'bo-muted', home.channelsUnknown === true || schemaUnknown
      ? 'I canali non si sono potuti leggere in questo spazio.'
      : 'I canali non sono attivi in questo spazio.'));
    const anchor = el(doc, 'a', 'bo-oggi-invite', 'Collega un canale →');
    anchor.setAttribute('href', '#/connettori');
    anchor.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      navigate('#/connettori');
    });
    note.appendChild(anchor);
    page.appendChild(note);
  } else {
    const profile = home.profile ?? null;
    const adapters = home.channelAdapters ?? null;
    const activity = withProfileConnections(home.channelActivity ?? null, profile);
    const activityUnavailable = home.channelActivity === null;
    const showCount = activity !== null || activityUnavailable;
    const connections = activity?.connections ?? home.connections;
    const invite = Array.isArray(connections)
      ? buildChannelInvite({ connections, profile, adapters })
      : {
        connected: OGGI_TOTAL_CHANNELS - Math.min(missing.length, OGGI_TOTAL_CHANNELS),
        total: OGGI_TOTAL_CHANNELS,
        leads: missing.map((entry) => String(entry?.label ?? '')).filter((label) => label !== ''),
        aside: null,
      };
    // Backlog 803d127c4458: past the page the strip says so — a silent cut
    // would undercount «x di 9» and could drop the very channel to invite.
    // The note renders even with no leads left, so a capped read never
    // passes for a complete one.
    const partialChannels = activity === null && home.channelsPartial === true && Array.isArray(home.connections);
    const count = activity === null ? invite : syncChannelCount(syncChannelTable(activity, Date.now(), { profile, adapters }));
    const countLabel = home.channelActivityPending
      ? 'Lettura dei canali in corso…'
      : `${count.connected} di ${count.total} collegati`;
    // With the adapters known the strip can name only «non ancora
    // disponibile» channels: the count still shows, without a Collega.
    if (invite.leads.length > 0 || invite.aside !== null || partialChannels || showCount || home.channelActivityPending) {
      const section = el(doc, 'section', 'bo-oggi-section');
      // backlog:ca53e443db44: keyed so the late refill swaps it in place
      // when the deferred profile lands — the strip is profile-dependent.
      section.setAttribute('data-oggi-section', 'channels');
      // The strip lands on #/connettori, whose head is the Collegamenti
      // Google card with the Collega links.
      if (home.channelActivityPending) {
        section.appendChild(el(doc, 'p', 'bo-muted', countLabel));
      } else if (invite.leads.length > 0) {
        const anchor = el(doc, 'a', 'bo-oggi-invite', '');
        anchor.appendChild(el(doc, 'strong', undefined, countLabel));
        const aside = invite.aside !== null ? ` (${invite.aside})` : '';
        anchor.appendChild(el(doc, 'span', undefined, ` Collega ${invite.leads.join(', ')} per non perdere nessun lead${aside} →`));
        anchor.setAttribute('href', '#/connettori');
        anchor.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          navigate('#/connettori');
        });
        section.appendChild(anchor);
      } else if (invite.aside !== null || showCount) {
        const note = el(doc, 'p', 'bo-oggi-invite-note');
        note.appendChild(el(doc, 'strong', undefined, countLabel));
        if (invite.aside !== null) note.appendChild(el(doc, 'span', undefined, ` (${invite.aside})`));
        section.appendChild(note);
      }
      if (activityUnavailable) {
        section.appendChild(el(doc, 'p', 'bo-muted', 'Stato sync non disponibile. Il conteggio usa i collegamenti letti da Oggi.'));
      }
      if (partialChannels) {
        section.appendChild(el(doc, 'p', 'bo-muted', `Mostro i primi ${home.connections.length} collegamenti (elenco parziale).`));
      }
      page.appendChild(section);
    }
  }

  if (typeof home.error === 'string' && home.error !== '') {
    page.appendChild(el(doc, 'p', 'field-error', home.error));
  }

}

/**
 * Put `fresh` where `stale` is under `parent`, the siblings untouched.
 * @param {any} parent @param {any} stale @param {any} fresh
 */
function swapChild(parent, stale, fresh) {
  if (typeof parent.replaceChild === 'function') {
    parent.replaceChild(fresh, stale);
    return;
  }
  const kids = Array.from(parent.childNodes);
  for (const kid of kids) parent.removeChild(kid);
  for (const kid of kids) parent.appendChild(kid === stale ? fresh : kid);
}

/**
 * Same rows as the Impostazioni screen: no new stylesheet needed for the
 * delivered-screen links, and the home automatically matches the backoffice
 * look.
 */
function appendLinkList(doc, mount, links, navigate) {
  const list = el(doc, 'div', 'bo-settings');
  for (const link of links) {
    if (link == null || typeof link.label !== 'string' || typeof link.route !== 'string') continue;
    const row = el(doc, 'div', 'bo-setting-row');
    row.appendChild(el(doc, 'span', 'bo-setting-label', link.label));
    const anchor = el(doc, 'a', 'bo-setting-link', 'Apri');
    anchor.setAttribute('href', link.route);
    anchor.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      navigate(link.route);
    });
    row.appendChild(anchor);
    list.appendChild(row);
  }
  if (list.childNodes.length === 0) {
    list.appendChild(el(
      doc,
      'p',
      'bo-muted',
      'Nessuna schermata pronta oltre a questa: le voci in arrivo sono nella barra laterale.',
    ));
  }
  mount.appendChild(list);
}

// ---------------------------------------------------------------------------
// View: loads the records, paints the home, and wires triage plus the one
// executing CTA. A stale async response is discarded, controls disable while
// a request is in flight, and a failed execute keeps the row open with the
// refusal on screen.
// ---------------------------------------------------------------------------

/**
 * @param {{ doc: any, mount: any, client: { request: Function }, navigate?: (hash: string) => void, submissions?: any, storage?: any }} deps
 */
/** Backlog 2a075e2d9250: how long Oggi shows «Carico…» before the Riprova note. */
export const OGGI_LOAD_CEILING_MS = 10_000;

export function createOggiView(deps) {
  const { doc, mount, navigate = () => {} } = deps;
  const ceilingMs = Number.isFinite(deps.loadCeilingMs) ? deps.loadCeilingMs : OGGI_LOAD_CEILING_MS;
  const setTimer = typeof deps.setTimer === 'function' ? deps.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof deps.clearTimer === 'function' ? deps.clearTimer : (id) => clearTimeout(id);
  const { client: bound } = bindAdminMutations(deps.client, deps);
  /**
   * The live space id for the space-scoped reads (backlog:803d127c4458):
   * the shell hands it over like it does to every other space-scoped
   * view, read late so the read follows the space switcher. A throwing
   * accessor is a missing space, never a crash.
   */
  const readSpace = () => {
    try {
      const live = typeof deps.spaceId === 'function' ? deps.spaceId() : null;
      if (typeof live === 'string' && live.trim() !== '') return live.trim();
    } catch {
      // A throwing accessor is a missing space, never a crash.
    }
    return null;
  };
  /**
   * Guard against a stale async response overwriting a newer view
   * (backlog:607f33ee): the home paints into the shell's shared mount, so
   * a late Oggi response must not repaint a screen the operator already
   * left. The shell calls invalidate() on every route that is not the
   * home; the token below covers overlapping home reads.
   */
  let renderToken = 0;
  /**
   * Backlog 2a075e2d9250 (production 2d2fe23): one loading round per
   * opening of Oggi. The ceiling starts at the round's FIRST render; a
   * redraw while the reads are still pending (the shell re-routes Oggi once
   * the schema and the Clienti count arrive) keeps the same deadline instead
   * of starting a new 10 s. The round ends when a render paints the home,
   * when the operator leaves (invalidate) or on Riprova. The round also
   * owns its reads: a redraw inside it awaits the same in-flight load
   * instead of reading everything again (a cold start used to pay Oggi
   * twice, and the first answer was thrown away).
   * The day paints as soon as the essentials are read (backlog
   * 2a075e2d9250, fc3fa62): `essentials` keeps that first answer, so a
   * redraw inside the round shows it again instead of «Carico…».
   * @type {{ timer: any, stalled: boolean, load: Promise<any> | null, essentials: any, spaceId: string | null } | null}
   */
  let round = null;
  /**
   * Voce 5fc6709109fa: the automatic re-read of an unread space, with
   * backoff. An unread schema is «not yet»: the view retries on its own a
   * few times at growing delays, then leaves the Riprova button to the
   * operator. The timer dies on every new render and on invalidate, so a
   * retry never paints over a screen already left — and never loops.
   */
  const SCHEMA_RETRY_DELAYS_MS = [2000, 5000, 10000];
  /** @type {{ timer: any } | null} */
  let schemaRetry = null;
  /** Fired automatic retries of the current cycle: a cycle ends at a read space, a new render or a manual Riprova. */
  let schemaRetryFires = 0;
  function clearSchemaRetry() {
    if (schemaRetry !== null) clearTimer(schemaRetry.timer);
    schemaRetry = null;
  }
  function armSchemaRetry() {
    clearSchemaRetry();
    if (last?.schemaUnknown !== true) {
      schemaRetryFires = 0;
      return;
    }
    if (schemaRetryFires >= SCHEMA_RETRY_DELAYS_MS.length) return;
    const mine = renderToken;
    const delay = SCHEMA_RETRY_DELAYS_MS[schemaRetryFires];
    try {
      schemaRetry = {
        timer: setTimer(() => {
          schemaRetry = null;
          if (mine !== renderToken) return;
          if (last?.schemaUnknown !== true) return;
          schemaRetryFires += 1;
          // The refresh below re-arms on its own when the space is still
          // unread, so this tick never arms twice.
          void refresh();
        }, delay),
      };
    } catch {
      schemaRetry = null;
    }
  }
  function endRound() {
    if (round !== null) clearTimer(round.timer);
    round = null;
  }
  function stalledNote() {
    const { spaceName, userName, links, now } = lastMeta;
    renderOggi({
      doc, mount, spaceName, userName, links, navigate, now,
      stalled: {
        onRetry: () => {
          endRound();
          void view.render({ spaceName, userName, links, now: new Date() });
        },
      },
    });
  }
  function invalidate() {
    renderToken += 1;
    clearSchemaRetry();
    endRound();
  }
  /** Session-local triage: decided suggestions only, records stay the truth. */
  let triage = {};
  /** Last loaded data, repainted on triage without re-reading. */
  let last = null;
  /** Last advisor list, so Domani finds the suggestion it defers. */
  let lastBuilt = null;
  /**
   * Follow-ups completed in this session, with the place they held: the
   * task leaves the open list on the next read, but like the prototype the
   * card stays, struck through, and the bar counts it (C12). Each entry
   * keeps the Rome day it was completed on: a paint on another day drops
   * it, so yesterday's completions never come back into today's list.
   * @type {Map<string, { action: any, index: number, day: string | null }>}
   */
  const completed = new Map();
  /** The cards last painted, completed ones included: their order is the place a completion keeps. */
  let lastActions = [];
  let lastMeta = { spaceName: '', userName: '', links: [], now: new Date() };
  let error = '';
  let busy = false;
  /** «Notifiche automatiche» open or closed (backlog:bab63e32acdb): closed by default, kept across repaints. */
  let notificationsOpen = false;
  /**
   * backlog:c2bf6b206d96: «Vedi tutte» and «N da leggere» open Clienti on
   * that view. backlog:7cf5c4931cfc: the view travels in the address
   * (`#/customer-data?vista=...`), so the link saves and reopens it; the
   * one-time handoff stays as the fallback when the query is lost.
   * @param {string} view
   */
  function openClientiView(view) {
    writePendingClientiView(deps.storage ?? null, view);
    navigate(clientiViewHash(view));
  }
  /**
   * backlog:bd5e84545021: an appointment with no scheda opens in the
   * Calendario — its week, the event selected — through the shared shell
   * storage, the same one-time handoff the scheda uses for its picks.
   * @param {{ id: string, day: string }} calendarEvent
   */
  function openCalendarEvent(calendarEvent) {
    writePendingCalendarEvent(deps.storage ?? null, calendarEvent);
    navigate(CALENDAR_ROUTE);
  }
  /** @type {{ id: unknown, kind: string } | null} */
  let pressed = null;

  /** @param {any} [target] where to paint: the live mount, or a detached box for fill() */
  function paint(target = mount) {
    if (!last) return;
    // backlog:bd5e84545021: the essentials are on screen, the names not yet.
    const pendingNames = last.pending === true;
    // backlog:d08331558c50: the signals read the inbox rows and the open
    // website forms beside the follow-ups — same fail-soft rows, no new page.
    const built = buildAdvisorActions({
      tasks: last.tasks,
      appointments: last.appointments,
      messages: last.inboxMessages ?? [],
      conversations: last.inboxConversations ?? [],
      submissions: last.submissions ?? [],
      ownAddresses: ownMailboxes(last.profile, last.connections),
      now: lastMeta.now,
      names: last.appointmentNames ?? {},
      pendingNames,
      // backlog:df9e199eb4ef follow-up: without this the written-commitment
      // feed loads but never paints — the verifier's 19/11 NON PASSA.
      commitments: last.commitments ?? [],
    });
    lastBuilt = built;
    const merged = [...built.actions];
    const today = romeDayKey(lastMeta.now);
    for (const [id, entry] of completed) {
      if (entry.day !== today) {
        completed.delete(id);
        continue;
      }
      if (merged.some((action) => action?.id === id)) continue;
      merged.splice(Math.min(entry.index, merged.length), 0, entry.action);
    }
    // The cap holds on what is painted, completed cards included, and the
    // disclosure follows the merged list rather than the open one.
    const actions = merged.slice(0, ADVISOR_ACTION_LIMIT);
    const capped = built.capped || merged.length > ADVISOR_ACTION_LIMIT;
    lastActions = actions;
    const agenda = buildTodayAgenda(last.appointments, lastMeta.now, last.appointmentNames ?? {}, last.members ?? [], { pendingNames });
    const brief = last.next
      ? buildPreCallBrief({ appointment: last.next, messages: last.briefMessages, calls: last.briefCalls, now: lastMeta.now, names: last.appointmentNames ?? {}, pendingNames })
      : null;
    const missing = missingLeadChannels(last.connections, last.profile ?? null, last.channelAdapters ?? null);
    // backlog:095fb37de6bb: the «Notifiche automatiche» group decides from
    // the server's scan-wide base when it answered — per thread: the server
    // base for the threads it scanned, the page base for the rest (review
    // Muse #847) — else from the page, like before.
    const { correspondents: serverCorrespondents, ...serverInbox } = last.replies ?? {};
    const local = !last.inboxComposed
      ? null
      : last.inboxAvailable
        ? {
          available: true,
          partial: last.inboxPartial === true,
          ...buildInbox({
            messages: last.inboxMessages,
            conversations: last.inboxConversations,
            names: last.inboxNames ?? {},
            now: lastMeta.now,
            pendingNames: pendingNames || last.inboxNamesPending === true,
            ownAddresses: ownMailboxes(last.profile, last.connections),
            correspondents: serverCorrespondents ?? null,
          }),
        }
        : { available: false, total: 0, rows: [] };
    // backlog:c2bf6b206d96: the server view is «Da rispondere» when it
    // answered — total, rows and names — and the messages read only lends
    // the «Notifiche automatiche» group; without it, the messages read alone.
    const notifications = local?.available ? local.notifications : { total: 0, rows: [] };
    // backlog:a03226f6a8c3: the «Da leggere» summary (customers +
    // messages + exact) rides the inbox into renderOggi, so the done box
    // and the «da leggere» lines read it with the recap's wording.
    const unreadSummary = last.unreadSummary ?? null;
    const inbox = last.repliesPending === true
      ? { available: true, pending: true, total: 0, rows: [], notifications, unreadSummary }
      : last.replies != null
        // Backlog 803d127c4458: the server view names «Da rispondere» but
        // never reads the messages page — its cut still hides rows (the
        // notifications group reads from that page), so the local capped
        // flag rides along instead of dropping in silence.
        ? { ...serverInbox, partial: serverInbox.partial === true || local?.partial === true, notifications, unreadSummary }
        : local == null
          ? null
          // backlog:dbc80d21175d: without the server view the count comes
          // from the latest messages only; a capped read is a floor
          // («almeno N»), never a lower number given as exact.
          : { ...localInboxAsCount(local), unreadSummary };
    renderOggi({
      doc,
      mount: target,
      spaceName: lastMeta.spaceName,
      userName: lastMeta.userName,
      links: lastMeta.links,
      navigate,
      now: lastMeta.now,
      home: {
        recapPending: inbox?.pending === true || last.schemaUnknown === true,
        recap: buildTodayRecap({ appointments: last.appointments, openTasks: last.tasks, now: lastMeta.now, waiting: inbox?.available === false ? null : inbox?.available ? inbox.total : 0, waitingExact: !(inbox?.available && inbox.totalIsExact === false), unread: last.unreadSummary?.customers ?? (inbox?.available === true && Number.isSafeInteger(inbox.unread) ? inbox.unread : 0), unreadMessages: last.unreadSummary?.messages ?? null, unreadMessagesExact: last.unreadSummary?.exact === true }),
        actions,
        triage,
        capped,
        agenda,
        brief,
        briefPending: last.pending === true || last.briefPending === true,
        inbox,
        missing,
        connections: last.connections,
        channelActivity: last.channelActivity,
        channelActivityPending: last.channelActivityPending === true,
        channelAdapters: last.channelAdapters ?? null,
        channelsPartial: last.channelsPartial === true,
        channelsUnknown: last.channelsUnknown === true,
        tasksPartial: last.tasksPartial === true,
        appointmentsPartial: last.appointmentsPartial === true,
        profile: last.profile ?? null,
        schemaUnknown: last.schemaUnknown === true,
        availability: {
          work: last.workAvailable,
          appointments: last.appointmentsAvailable,
          channels: last.channelsAvailable,
        },
        error,
        disabled: busy,
        namesPending: pendingNames,
        notificationsOpen,
        pressed: busy ? pressed : null,
        events: {
          onRetrySchema: () => {
            // Voce 5fc6709109fa: Riprova redoes the request for the live
            // space — the one the switcher names now, not a cached one —
            // and restarts the backoff cycle from its first delay.
            clearSchemaRetry();
            schemaRetryFires = 0;
            void refresh();
          },
          openCalendarEvent,
          onToggleNotifications: (open) => {
            notificationsOpen = open === true;
          },
          openClientiView,
          onPostpone: (actionId) => {
            void postpone(actionId);
          },
          onUndo: (actionId) => {
            triage = undoTriage(triage, actionId);
            error = '';
            paint();
          },
          onExecute: (action) => {
            void execute(action);
          },
        },
      },
    });
  }

  /**
   * "Domani" on a follow-up suggestion: the durable work-task `postpone`
   * action, with the same fresh re-read that guards every execution — the
   * row attenuates as "Rimandato a domani" only after the deferral commits,
   * and a refusal keeps the row open with the reason on screen. A suggestion
   * with no deferrable record (the pre-call prep only navigates) keeps the
   * previous session-only flag: there is nothing durable to write for it.
   * @param {unknown} actionId
   */
  async function postpone(actionId) {
    // backlog:bd5e84545021: no decision on a card still waiting for its data.
    if (last?.pending === true) return;
    const action = (lastBuilt?.actions ?? []).find((candidate) => candidate?.id === actionId);
    if (!action) return;
    if (action?.run !== 'complete-task') {
      triage = applyTriageDecision(triage, actionId, 'postpone');
      error = '';
      paint();
      return;
    }
    if (busy) return;
    busy = true;
    pressed = { id: action.id, kind: 'postpone' };
    error = '';
    paint();
    try {
      await executeAdvisorAction(bound, action, (checked) => bound.request(
        `/api/modules/work-task/records/${encodeURIComponent(checked.record.id)}/actions/postpone`,
        { method: 'POST', body: JSON.stringify({}) },
      ));
      triage = applyTriageDecision(triage, action.id, 'postpone');
    } catch (failure) {
      error = failure?.message ?? 'Azione non riuscita.';
    } finally {
      busy = false;
    }
    // The task stays open with its new due date: reload so the row re-sorts
    // instead of lingering on stale data.
    if (error === '') {
      await refresh();
    } else {
      paint();
    }
  }

  async function execute(action) {
    if (busy || last?.pending === true) return;
    busy = true;
    pressed = { id: action?.id, kind: 'execute' };
    error = '';
    paint();
    try {
      if (action?.run === 'complete-task') {
        await executeAdvisorAction(bound, action, (checked) => bound.request(
          `/api/modules/work-task/records/${encodeURIComponent(checked.record.id)}/actions/complete`,
          { method: 'POST', body: JSON.stringify({}) },
        ));
        triage = applyTriageDecision(triage, action.id, 'done');
        const index = lastActions.findIndex((candidate) => candidate?.id === action.id);
        completed.set(action.id, { action, index: index === -1 ? 0 : index, day: romeDayKey(lastMeta.now) });
      } else {
        if (action?.calendarEvent != null) openCalendarEvent(action.calendarEvent);
        else if (typeof action?.href === 'string' && action.href !== '') navigate(action.href);
        triage = applyTriageDecision(triage, action?.id, 'done');
      }
    } catch (failure) {
      error = failure?.message ?? 'Azione non riuscita.';
    } finally {
      busy = false;
    }
    // A completed task is gone from the open list: reload so consumed rows
    // disappear instead of lingering as done.
    if (error === '' && action?.run === 'complete-task') {
      await refresh();
    } else {
      paint();
    }
  }

  /**
   * Backlog 2a075e2d9250: the late answers (customer names, the call recap)
   * fill their own sections — Da rispondere, the agenda, the brief — in
   * place. The rest of the day (the advisor with its buttons, a focused
   * control) is never repainted. A structure that moved paints in full.
   */
  function fill() {
    const scratch = doc.createElement('div');
    paint(scratch);
    const section = (root, key) => root.querySelector(`section[data-oggi-section="${key}"]`);
    const pairs = [];
    // backlog:ca53e443db44: the channel strip is profile-dependent, so the
    // late refill swaps it too — a deferred profile no longer strands it.
    for (const key of ['inbox', 'agenda', 'brief', 'channels']) {
      const live = section(mount, key);
      const fresh = section(scratch, key);
      if ((live === null) !== (fresh === null)) {
        paint();
        return;
      }
      if (live !== null) pairs.push([live, fresh]);
    }
    for (const [live, fresh] of pairs) {
      while (live.firstChild) live.removeChild(live.firstChild);
      for (const child of Array.from(fresh.childNodes)) live.appendChild(child);
    }
    // backlog:bab63e32acdb: the recap and the advisor's done line count the
    // «Da rispondere» total, which may land after them — refill in place.
    for (const key of ['data-oggi-recap', 'data-oggi-done']) {
      const live = mount.querySelector(`[${key}="true"]`);
      const fresh = scratch.querySelector(`[${key}="true"]`);
      if (live === null || fresh === null) continue;
      // Read the fresh children first: moving them empties `fresh`, and a
      // real DOM holds the recap words as a text child (bo:shots on #821:
      // the recap vanished in Chromium while the fake DOM kept it).
      const kids = Array.from(fresh.childNodes);
      const words = fresh.textContent;
      while (live.firstChild) live.removeChild(live.firstChild);
      live.textContent = '';
      if (kids.length === 0) live.textContent = words;
      else for (const child of kids) live.appendChild(child);
      if (fresh.getAttribute('data-pending') === 'true') live.setAttribute('data-pending', 'true');
      else live.removeAttribute('data-pending');
    }
    // backlog:7d30fb517785 (production 10/11: the advisor read «con un
    // ospite da confermare» while the agenda, at the same hour, named Fio
    // Neri): the customer names land after the advisor painted. Its rows
    // stay (buttons, focus); only their words take the names the agenda
    // just took, from the same map.
    // backlog:bd5e84545021: a card painted with grey bars takes its words
    // (and its link) now, and every button waiting on the names wakes up —
    // the same buttons, so a focus stays where it was.
    for (const action of lastActions) {
      const id = String(action?.id ?? '');
      if (id === '' || id.includes('"')) continue;
      const liveRow = mount.querySelector(`div[data-action="${id}"]`);
      const freshRow = scratch.querySelector(`div[data-action="${id}"]`);
      if (liveRow === null || freshRow === null) continue;
      const liveBody = liveRow.querySelector('.bo-oggi-body');
      const freshBody = freshRow.querySelector('.bo-oggi-body');
      if (liveBody !== null && freshBody !== null) {
        const waited = liveBody.querySelector('[data-pending="true"]') !== null;
        if (waited) {
          swapChild(liveRow, liveBody, freshBody);
        } else {
          for (const cls of ['.bo-oggi-title', '.bo-oggi-why']) {
            const liveText = liveBody.querySelector(cls);
            const freshText = freshBody.querySelector(cls);
            if (liveText !== null && freshText !== null && liveText.textContent !== freshText.textContent) {
              liveText.textContent = freshText.textContent;
            }
          }
        }
      }
      for (const kind of ['postpone', 'execute', 'undo']) {
        const liveButton = liveRow.querySelector(`button[data-triage="${kind}"]`);
        const freshButton = freshRow.querySelector(`button[data-triage="${kind}"]`);
        if (liveButton !== null && freshButton !== null) liveButton.disabled = freshButton.disabled;
      }
      if (freshRow.getAttribute('aria-busy') === 'true') liveRow.setAttribute('aria-busy', 'true');
      else liveRow.removeAttribute('aria-busy');
    }
  }

  async function refresh() {
    const token = ++renderToken;
    let data;
    try {
      data = await loadOggiData(bound, lastMeta.now, { spaceId: readSpace() });
    } catch {
      data = null;
    }
    if (token !== renderToken) return;
    if (data) last = data;
    paint();
    // Voce 5fc6709109fa: Riprova redid the request — if the space is still
    // unread, the backoff keeps retrying on its own from here.
    armSchemaRetry();
  }

  const view = {
    /**
     * Render the home: the greeting frame with the loading state first,
     * the full screen once the records arrive. `userName` greets the person; without it the space
     * name stands in, as before.
     */
    async render({ spaceName = '', userName = '', links = [], now = new Date() } = {}) {
      const token = ++renderToken;
      clearSchemaRetry();
      schemaRetryFires = 0;
      lastMeta = { spaceName, userName, links, now };
      // Voce 5fc6709109fa: the round belongs to one space. A render for a
      // new space (Cambia spazio re-routes Oggi in place) drops the old
      // round — its late answers are for the space just left behind, so
      // the guards below discard them instead of painting stale data.
      if (round !== null && round.spaceId !== readSpace()) endRound();
      // Backlog 2a075e2d9250: past the ceiling the loading line gives way to
      // a note with Riprova. The reads keep going: if they land while this
      // render still owns the screen, the home replaces the note. A redraw
      // inside the same round keeps the first deadline (and a note already
      // shown), never a fresh 10 s.
      if (round === null) {
        const mine = { timer: null, stalled: false, load: null, essentials: null, spaceId: readSpace() };
        mine.timer = setTimer(() => {
          // The day already painted from its essentials: no note over it.
          if (round !== mine || mine.essentials !== null) return;
          mine.stalled = true;
          stalledNote();
        }, ceilingMs);
        round = mine;
      }
      if (round.essentials !== null) {
        last = round.essentials;
        paint();
      } else if (round.stalled) {
        stalledNote();
      } else {
        renderOggi({ doc, mount, spaceName, userName, links, navigate, now, loading: true });
      }
      const current = round;
      if (current.load === null) {
        current.load = Promise.resolve().then(() => loadOggiData(bound, now, {
          spaceId: readSpace(),
          // Backlog 2a075e2d9250: agenda and Da rispondere are in — paint
          // the day now, the names and the call recap fill in after.
          onEssentials: (partial) => {
            if (round !== current) return;
            current.essentials = partial;
            last = partial;
            paint();
          },
          // The names (and the team) are in: the grey bars take their
          // words and every action wakes up, in place.
          onNames: (named) => {
            if (round !== current || current.essentials === null) return;
            current.essentials = named;
            last = named;
            fill();
          },
        })).catch(() => null);
      }
      const data = await current.load;
      if (token !== renderToken) return;
      endRound();
      const partialShown = last?.pending === true || last?.briefPending === true;
      if (data && partialShown) {
        last = data;
        fill();
        return;
      }
      if (data) last = data;
      else if (partialShown) last = { ...last, pending: false };
      else if (!last) {
        // Voce 5fc6709109fa: the load itself threw — unknown, never an
        // empty day: no «done for today» over reads that never answered.
        last = {
          schemaUnknown: true,
          workAvailable: false, appointmentsAvailable: false, channelsAvailable: false,
          interactionsAvailable: false, tasks: [], appointments: [], connections: [],
          profile: null,
          briefMessages: [], briefCalls: [], next: null, appointmentNames: {},
          inboxAvailable: false, inboxMessages: [], inboxConversations: [], inboxNames: {},
          submissions: [],
        };
      }
      paint();
      // Voce 5fc6709109fa: an unread space retries on its own with backoff;
      // a read space clears any pending retry.
      armSchemaRetry();
    },
    invalidate,
  };
  return view;
}
