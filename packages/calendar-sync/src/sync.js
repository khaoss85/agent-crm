// @ts-check

import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError, ConflictError, NotFoundError, ValidationError, usesWriteOutcomes } from '../../core/index.js';

/**
 * Two-way calendar sync (backlog:bf0351325a8c): the hybrid Appointments /
 * Google Calendar story — the user works in Accordo, in Google Calendar,
 * or in both, and each side sees the other's changes.
 *
 * What it reuses, never duplicates:
 * - appointment rows and their invariants (overlap, idempotency, lifecycle)
 *   stay in `packages/appointments`, written and read only through its
 *   `appointment-book@1` capability, opened here per call with this
 *   package as the consumer — so `source.package` on imported rows is
 *   `calendar-sync`, the identity the registry proved, never caller text.
 *   The capability's module-name remap is forwarded, so a composition
 *   that renamed the appointment module still resolves.
 * - no customer master table: the customer of an imported event is the
 *   deployment-owned mapping (`mapping.subjectForEvent`), the same opaque
 *   envelope appointments already store. No roster, no catalog, no pricing:
 *   the team member, service and price are deployment mappings too.
 *
 * What it owns: the link rows joining one Google event to one appointment
 * row, the per-calendar sync token, the push-channel registry (token hashes
 * only), and the written conflict rule — Accordo owns lifecycle, Google
 * owns schedule — applied in `applyRemoteChange` and proven by the tests.
 *
 * Provider contract (fake-backed until credentials exist — owner decision
 * MEM_ACC_DECISIONS): every call is awaited, so a real adapter may return
 * promises; the fake answers synchronously and the engine cannot tell.
 * Required: `listEvents`, `insertEvent`, `cancelEvent`,
 * `findByAccordoSourceKey` (export reconciliation — a retry after a lost
 * link finds the already-inserted event instead of inserting a second).
 * `patchEvent` is optional at composition and required only to push a
 * local slot move onto the linked event: a move pushed without it fails
 * closed (CALENDAR_SYNC_CONTEXT_INVALID) while every other path keeps
 * syncing.
 * The reschedule push needs no provider read: it decides against the
 * link's stored fingerprint and patches through the stored event identity.
 * Every provider call takes one object param (`{ calendarId, … }`) plus
 * the call-time `secret` the engine resolved from the vault; a real
 * adapter must keep that shape.
 *
 * No remote change is ever silently dropped: a move the sync cannot apply
 * yet keeps its valid local row and is kept as a `pendingRemote` snapshot
 * on the link (an orphan link when no row exists yet) and retried on every
 * pull until it applies — the token moves on, the retry does not depend
 * on it. The cancel commits only with its rebook, never before it.
 */

export const CALENDAR_SYNC_PACKAGE = 'calendar-sync';
export const CALENDAR_SYNC_CONSUMER = 'calendar-sync';

export const CALENDAR_LINK_MODULE = 'calendar-link';
export const CALENDAR_SYNC_STATE_MODULE = 'calendar-sync-state';

const TERMINAL_STATUSES = Object.freeze(['done', 'no-show', 'cancelled']);

function syncError(code, status, message, details) {
  return new AppError(message, { code, status, ...(details === undefined ? {} : { details }) });
}

/** @param {Record<string, string>} [moduleNames] */
function resolvedNames(moduleNames = {}) {
  return {
    link: moduleNames[CALENDAR_LINK_MODULE] ?? CALENDAR_LINK_MODULE,
    state: moduleNames[CALENDAR_SYNC_STATE_MODULE] ?? CALENDAR_SYNC_STATE_MODULE,
    appointment: moduleNames.appointment ?? 'appointment',
  };
}

/** @param {any} modules @param {string} name */
function resolveModule(modules, name) {
  try {
    return modules?.get?.(name) ?? null;
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

// The space-grant binding (backlog:43b62d4bcaa3): one calendar syncs under
// the space's Google grant, kept in the platform vault under the secretRef
// `vault://<space>/google-calendar`. The row stores the reference, never
// the grant — the same discipline the channel connections follow. The
// shape is re-stated here instead of imported: domain packages reach each
// other only through declared capabilities (docs/PACKAGE_AUTHORING.md),
// and the core secret pattern deliberately also matches a bare value, so
// a pasted grant would pass validation and land in the row.
const SECRET_REF_PATTERN = /^(?:vault|secret):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/;
const SECRET_REF_MAX = 256;
/** Custody purposes, so the deployment audit tells reads from writes. */
const GRANT_PURPOSE_READ = 'calendar-sync:read';
const GRANT_PURPOSE_WRITE = 'calendar-sync:write';
const HOSTILE_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** A grant locator, never the grant: a pasted value is refused before storage. */
function assertSecretReference(value) {
  if (typeof value !== 'string' || value === '' || value.length > SECRET_REF_MAX
    || !SECRET_REF_PATTERN.test(value) || HOSTILE_KEYS.includes(value)) {
    throw new ValidationError('secretRef must be a bounded reference locator ("vault://<space>/<name>"), never a secret value', { field: 'secretRef' });
  }
  return value;
}

/** Bounded single-line text for grant identifiers the provider never sees. */
function assertGrantText(value, label, max) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max || CONTROL_RE.test(value)) {
    throw new ValidationError(`${label} must be bounded single-line text (at most ${max} characters)`, { field: label });
  }
  return value.trim();
}

/**
 * One canonical spelling for every calendar and space on the sync path:
 * bind and revoke already trim through `assertGrantText`, so every other
 * entry trims the same way before any state read, state write, or provider
 * call — a padded variant never forks a shadow state row past the revoke.
 * Absent space stays absent (unbound calendars sync unwired, as on main).
 */
function canonicalCalendarId(value) {
  return assertGrantText(value, 'calendarId', 128);
}

/** @param {unknown} value */
function canonicalSpaceIdOrAbsent(value) {
  if (value === undefined || value === null) return value;
  return assertGrantText(value, 'spaceId', 128);
}

/** Binding a grant and revoking one are human decisions, like connecting a channel. */
function requireUserActor(actor, action) {
  if (!actor || typeof actor !== 'object' || actor.type !== 'user') {
    throw syncError('HUMAN_APPROVAL_REQUIRED', 403, `${action} requires a human user actor`);
  }
  return actor;
}

/**
 * Provider errors never travel with provider text: a Google failure may
 * echo the grant, a token, or personal data from the request, so the code
 * (kept for control signals like the expired sync token) rides with a
 * fixed message instead. Rows, callers and audit see codes, never secrets.
 */
/** @param {any} error */
function providerErrorCode(error) {
  const code = error?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)
    ? code
    : 'CALENDAR_PROVIDER_UNAVAILABLE';
}

/** @param {any} error */
function providerErrorStatus(error) {
  const status = error?.status;
  return Number.isSafeInteger(status) && status >= 400 && status < 600 ? status : 502;
}

function linkService(context) {
  const service = resolveModule(context.modules, context.names.link)?.service;
  if (!service?.createManaged || !service?.applyManaged || typeof service?.listWhere !== 'function') {
    throw syncError('CALENDAR_SYNC_STORAGE_INVALID', 500,
      'The calendar-sync package is installed without its "calendar-link" records. '
      + 'Apply the manifest with `crm module create` before syncing.');
  }
  return service;
}

function stateService(context) {
  const service = resolveModule(context.modules, context.names.state)?.service;
  if (!service?.createManaged || !service?.applyManaged || typeof service?.listWhere !== 'function') {
    throw syncError('CALENDAR_SYNC_STORAGE_INVALID', 500,
      'The calendar-sync package is installed without its "calendar-sync-state" records. '
      + 'Apply the manifest with `crm module create` before syncing.');
  }
  return service;
}

/**
 * The deployment-owned identity mapping, validated fail-closed: without it
 * the sync cannot name a customer, a team member or a service, and it
 * refuses to invent one rather than booking against a fabricated identity.
 */
function requireMapping(mapping) {
  for (const key of ['subjectForEvent', 'teamMemberForCalendar', 'serviceForEvent', 'summaryForAppointment']) {
    if (typeof mapping?.[key] !== 'function') {
      throw new ValidationError(`calendar-sync mapping.${key} must be a function`, { field: `mapping.${key}` });
    }
  }
  return mapping;
}

/** The local half of a linked row, as one comparable string. */
export function appointmentFingerprint(row) {
  return JSON.stringify([row?.startsAt ?? null, row?.endsAt ?? null, row?.notes ?? null, row?.status ?? null]);
}

// A confirmed series rides one Google event carrying its RRULE lines
// (backlog:bb13ef1823ad). Bounded like the read path (each line an RRULE
// string up to 256 chars), at most 8 lines: a refused value never reaches
// the provider, so a malformed series is a 422/ValidationError, never a
// half-written event or a silent single occurrence.
const SERIES_RECURRENCE_MAX_LINES = 8;
const SERIES_RECURRENCE_MAX_LINE = 256;
export function assertSeriesRecurrence(recurrence) {
  if (!Array.isArray(recurrence) || recurrence.length === 0 || recurrence.length > SERIES_RECURRENCE_MAX_LINES) {
    throw new ValidationError('pushSeries needs recurrence as 1-8 RRULE lines', { field: 'recurrence' });
  }
  for (const line of recurrence) {
    if (typeof line !== 'string' || !line.startsWith('RRULE:') || line.length > SERIES_RECURRENCE_MAX_LINE) {
      throw new ValidationError('pushSeries recurrence lines must each be an RRULE string up to 256 chars', {
        field: 'recurrence',
      });
    }
  }
  return Object.freeze([...recurrence]);
}

// Two recurrence line sets match only in full (backlog:bb13ef1823ad): a
// changed RRULE after the export is never a silent second series — the
// existing-link path fails closed on drift and the reconcile path
// refuses a foreign shape instead of linking it as healed.
function seriesRecurrenceEqual(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((line, index) => line === right[index]);
}

// Google event ids are calendar-scoped, but the appointment source key is
// global: the calendar joins the key, so the same event id on two synced
// calendars books two rows instead of colliding on the unique guard.
const sourceKeyFor = (calendarId, eventId, revision) => (revision > 0
  ? `gcal:${calendarId}:${eventId}:r${revision}`
  : `gcal:${calendarId}:${eventId}`);
const linkKeyFor = (calendarId, eventId) => `${calendarId}:${eventId}`;
const stateKeyFor = (calendarId) => `calendar:${calendarId}`;

/**
 * The deployment's own addresses (backlog:13c09f03): the bound mailbox
 * plus its aliases. Trimmed and lowercased, deduped, frozen — fail-closed
 * on anything that is not a bounded address, because a misconfigured
 * exclusion must refuse, never silently stop excluding.
 */
function normalizeOwnerEmails(value) {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value)) {
    throw new ValidationError('calendar-sync ownerEmails must be an array of addresses', { field: 'ownerEmails' });
  }
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new ValidationError('calendar-sync ownerEmails must be an array of addresses', { field: 'ownerEmails' });
    }
    const address = entry.trim().toLowerCase();
    if (address === '' || address.length > 320 || !address.includes('@')) {
      throw new ValidationError('calendar-sync ownerEmails holds bounded email addresses', { field: 'ownerEmails' });
    }
    seen.add(address);
  }
  return Object.freeze([...seen]);
}

/**
 * Newest-wins comparison for the pending-snapshot rule: an in-hand Google
 * event supersedes a pending snapshot only when its `updated` stamp is
 * strictly newer. Missing or unparseable stamps never supersede —
 * retrying the snapshot is the fail-closed choice.
 */
function isNewerThan(candidateUpdated, baselineUpdated) {
  if (typeof candidateUpdated !== 'string' || typeof baselineUpdated !== 'string') return false;
  const candidateMs = Date.parse(candidateUpdated);
  const baselineMs = Date.parse(baselineUpdated);
  if (!Number.isNaN(candidateMs) && !Number.isNaN(baselineMs)) return candidateMs > baselineMs;
  return candidateUpdated > baselineUpdated;
}

/**
 * The Google event a pending snapshot holds. Every snapshot this code
 * writes is an envelope `{ event, preStatus, cancelCommitted }`; a pending
 * without a boolean `cancelCommitted` predates the atomic-move protocol
 * (calendar-sync never synced a real calendar before it existed) and is
 * rejected by `isLegacyPending` before this ever reads it. Null when the
 * snapshot is unreadable (the retry path drops those by operator decision).
 */
function pendingEnvelope(link) {
  if (!link?.pendingRemote) return null;
  try {
    const snapshot = JSON.parse(link.pendingRemote);
    return snapshot && typeof snapshot === 'object' ? snapshot : null;
  } catch {
    return null;
  }
}

/** The Google event a pending envelope snapshot holds. */
function pendingSnapshotEvent(link) {
  const envelope = pendingEnvelope(link);
  return envelope?.event ?? null;
}

/**
 * A pending snapshot without a boolean `cancelCommitted` predates the
 * atomic-move protocol: calendar-sync never synced a real calendar before
 * the envelope existed, so such a row can only come from older code. It is
 * rejected with an explicit code and kept as a visible operator conflict —
 * never replayed, never superseded, and never converted into a Google
 * cancellation (the old row it raced may already read as locally
 * cancelled against a booked fingerprint, which a naive re-decision
 * would push to Google as a cancellation the user never made).
 */
function isLegacyPending(link) {
  const envelope = pendingEnvelope(link);
  return !!envelope && typeof envelope.cancelCommitted !== 'boolean';
}

/** A storage unique-guard refusal is the loser of a link race, never driver text. */
function isLinkConflict(error) {
  return error instanceof ConflictError && error.details?.transient !== true;
}

/**
 * @param {{
 *   modules: any, moduleNames?: Record<string, string>,
 *   appointmentBook: any, provider: any, mapping: any,
 *   actor?: unknown, now?: () => string, database?: any, resolveSender?: any,
 *   ownerEmails?: string[],
 * }} options `appointmentBook` is the created `appointment-book@1`
 * capability definition (it carries `.create`); the deployment hands the
 * created object over, the way appointments receives work's `follow-up@1`.
 * `database` is the deployment's database handle (the channels per-runtime
 * pattern): it must carry `transactionAsync`, because a reschedule commits
 * its cancel with its rebook in one storage transaction. Without it the
 * link records' own handle is tried; without either, creation refuses
 * with CALENDAR_SYNC_TRANSACTIONS_REQUIRED instead of running — there is
 * no transaction-less fallback. The package factory forwards its explicit
 * `database` option here, winning over the runtime's.
 */
export function createCalendarSyncOperations(options = {}) {
  const modules = options.modules;
  if (!modules || typeof modules.get !== 'function') {
    throw syncError('CALENDAR_SYNC_CONTEXT_INVALID', 500, 'calendar-sync needs the caller\'s modules view', undefined);
  }
  const names = resolvedNames(options.moduleNames);
  const appointmentBook = options.appointmentBook;
  if (!appointmentBook || typeof appointmentBook.create !== 'function') {
    throw syncError('CALENDAR_SYNC_CONTEXT_INVALID', 500,
      'calendar-sync is composed without an opened appointment-book@1 capability, so it cannot write appointment rows');
  }
  const provider = options.provider;
  // patchEvent is deliberately NOT composed here: it is needed only when a
  // linked event is actually moved, and requiring it at startup would take
  // down every pull, push and export on deployments whose provider never
  // reschedules. The reschedule branch below fails closed when it is
  // missing, and everything else composes and runs without it.
  for (const key of ['listEvents', 'insertEvent', 'cancelEvent', 'findByAccordoSourceKey']) {
    if (typeof provider?.[key] !== 'function') {
      throw syncError('CALENDAR_SYNC_CONTEXT_INVALID', 500, `calendar-sync provider needs "${key}"`);
    }
  }
  const mapping = requireMapping(options.mapping);
  // The deployment custody edge, same shape the channel connections resolve
  // through: optional at composition so validation and conformance compose
  // empty, fail-closed at call time — a bound calendar refuses until the
  // deployment wires it, never with an invented grant.
  const resolveSecret = options.resolveSecret ?? null;
  if (resolveSecret !== null && typeof resolveSecret !== 'function') {
    throw new ValidationError('calendar-sync resolveSecret must be a function', { field: 'resolveSecret' });
  }
  // The opened `channel-sender@1` resolve function the composition hands
  // over (backlog:13c09f03, the same hand-over shape the channels package
  // takes): unknown external invitees become leads through it. Optional
  // at composition so validation and conformance compose empty — an
  // unwired composition keeps skipping unmapped events, exactly as
  // before, never inventing a contact.
  const resolveSender = options.resolveSender ?? null;
  if (resolveSender !== null && typeof resolveSender !== 'function') {
    throw new ValidationError('calendar-sync resolveSender must be a function opening the composed channel-sender@1 capability', {
      field: 'resolveSender',
    });
  }
  // The deployment's own addresses on this calendar (backlog:13c09f03):
  // the bound mailbox plus its aliases, lowercased. Wire signals (`self`,
  // the organizer address) miss an owner alias, so the deployment names
  // its addresses here instead of letting an alias become its own lead.
  // Absent means no alias is known — only the wire signals exclude.
  const ownerEmails = normalizeOwnerEmails(options.ownerEmails);
  // The traced-execution edge (ADR-017/ADR-032, backlog:f7a380e7): the
  // ADR-032 bounded operation context injects `runExternal`, and every
  // Google-touching call runs as an external operation through it — a
  // frozen intent descriptor without secrets, the provider call outside
  // every transaction, and a minimal receipt as finalization, never the
  // provider payload. The trace runs are the per-write evidence. Optional
  // at composition so validation and conformance compose empty; without
  // it the engine calls the provider directly, exactly as before.
  const runExternal = typeof options.runExternal === 'function' ? options.runExternal : null;
  const defaultActor = options.actor ?? { type: 'system', id: 'calendar-sync' };
  const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString();
  // Process-local run ledger behind readSyncStatus (backlog:d1da1ed51e9c):
  // one entry per calendar — the last run's instant, counts and coded
  // error. Surfaced by the worker; persisting it is follow-up work.
  const lastRuns = new Map();

  /** The counts one run result carries, without interpreting new statuses. */
  function tallyRun(result) {
    const entries = [];
    if (Array.isArray(result?.entries)) entries.push(...result.entries);
    if (result?.pull && Array.isArray(result.pull.entries)) entries.push(...result.pull.entries);
    if (result?.push && Array.isArray(result.push.entries)) entries.push(...result.push.entries);
    if (result && typeof result === 'object' && typeof result.status === 'string') entries.push(result);
    let applied = 0;
    let conflicts = 0;
    let pushed = 0;
    let created = 0;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.status === 'conflict' || entry.pending === true) conflicts += 1;
      else if (entry.status === 'applied' || entry.status === 'imported') applied += 1;
      else if (entry.status === 'exported' || entry.status === 'linked' || entry.status === 'pushed') pushed += 1;
      // Every automatic lead lands in the ledger (backlog:13c09f03): the
      // count rides beside the run, never an address.
      if (entry.leadCreated === true) created += 1;
    }
    return { decided: entries.length, applied, conflicts, pushed, created, error: null };
  }

  /**
   * The `google-sync` log line (backlog:13c09f03): counts only, never an
   * address — the same shape the channels import logs, with the calendar
   * source. Emitted when a run created leads, so a quiet run stays quiet.
   */
  function logCreatedLeads(entries) {
    const created = Array.isArray(entries) ? entries.filter((entry) => entry?.leadCreated === true).length : 0;
    if (created > 0) console.info(`[accordo] google-sync created=${created} source=calendar`);
  }

  function recordRun(calendarId, patch) {
    const prev = lastRuns.get(calendarId) ?? { runs: 0 };
    lastRuns.set(calendarId, Object.freeze({
      at: now(),
      runs: prev.runs + 1,
      decided: patch.decided ?? 0,
      applied: patch.applied ?? 0,
      conflicts: patch.conflicts ?? 0,
      pushed: patch.pushed ?? 0,
      created: patch.created ?? 0,
      error: patch.error ?? null,
    }));
  }

  function canonicalIdOrNull(value) {
    try {
      return canonicalCalendarId(value);
    } catch {
      return null;
    }
  }
  const context = { modules, names };
  const database = options.database ?? null;
  if (database !== null && typeof database !== 'object') {
    throw new ValidationError('calendar-sync database must be an object when provided', { field: 'database' });
  }

  /**
   * The storage transaction every reschedule commits in: the deployment's
   * explicit handle first, else the link records' own handle (the same
   * `?.database?.transactionAsync` idiom the appointments booking path
   * uses). Resolved once, at creation: a storage without transactions
   * refuses to start the sync at all (CALENDAR_SYNC_TRANSACTIONS_REQUIRED)
   * instead of degrading — the old prove-before-cancel fallback is gone,
   * because its crash window orphaned the rebooked row and the retry then
   * cancelled Google on a false cancellation-wins.
   */
  const links = linkService(context);
  const transactionSource = typeof database?.transactionAsync === 'function'
    ? database
    : (typeof links?.database?.transactionAsync === 'function' ? links.database : null);
  if (!transactionSource) {
    throw syncError('CALENDAR_SYNC_TRANSACTIONS_REQUIRED', 500,
      'calendar-sync needs a storage transaction (transactionAsync on the explicit database handle or the link records\' handle): a reschedule commits its cancel with its rebook, atomically, and never runs without that.');
  }
  const transact = (critical) => transactionSource.transactionAsync(critical);
  // The EventBus the record services emit on: the atomic move buffers its
  // domain events until after the storage commit (ADR-012, the same
  // events.buffered idiom catalog-sync and external-operation use), so a
  // rolled-back move emits nothing. Null when the services carry no bus —
  // then the transaction still rolls back the rows, only the ghost-event
  // suppression is absent.
  const serviceEvents = links?.events ?? null;
  const eventBuffer = serviceEvents && typeof serviceEvents.buffered === 'function' ? serviceEvents : null;

  const bookHandle = (actor) => appointmentBook.create({
    modules,
    moduleNames: { appointment: names.appointment },
    actor: actor ?? defaultActor,
    now,
    consumer: CALENDAR_SYNC_CONSUMER,
  });

  async function findLinkByEvent(calendarId, eventId) {
    const rows = await linkService(context).listWhere({ googleEventId: linkKeyFor(calendarId, eventId) });
    return rows[0] ?? null;
  }

  async function findLinkBySource(sourceKey) {
    const rows = await linkService(context).listWhere({ appointmentSourceKey: sourceKey });
    return rows[0] ?? null;
  }

  /**
   * One of our own exports, read back from Google
   * (backlog:bb13ef1823ad, review rev-agent-crm-1136): listEvents expands
   * an exported recurring master into per-occurrence items with different
   * ids, so the link-id lookup misses them — without this guard the next
   * pull would book its own occurrences as new appointments. An event
   * carrying our source key whose series already has a link, or an
   * occurrence whose master is linked, reads as already-tracked, never
   * as a new booking.
   */
  async function ownSeriesEntry(calendarId, event) {
    if (!event || typeof event !== 'object' || event.status === 'cancelled') return null;
    const ownKey = event?.extendedProperties?.accordoSourceKey;
    if (typeof ownKey === 'string' && ownKey !== '') {
      const ownLink = await findLinkBySource(ownKey);
      if (ownLink) return { status: 'already-tracked', eventId: event.id };
    }
    const masterId = event?.recurringEventId;
    if (typeof masterId === 'string' && masterId !== '') {
      const masterLink = await findLinkByEvent(calendarId, masterId);
      if (masterLink) return { status: 'already-tracked', eventId: event.id };
    }
    return null;
  }

  /** Read through the capability, never around it — the module name in force is the capability's own. */
  async function readLocal(handle, link) {
    if (!link || link.appointmentId === '') return null;
    return handle.appointmentBySourceKey(link.appointmentSourceKey);
  }

  async function storeLink(link, actor) {
    try {
      return await linkService(context).createManaged({ ...link }, { actor });
    } catch (error) {
      if (!isLinkConflict(error)) throw error;
      return (await linkService(context).listWhere({ linkKey: link.linkKey }))[0] ?? null;
    }
  }

  async function readState(calendarId) {
    const cal = canonicalCalendarId(calendarId);
    const rows = await stateService(context).listWhere({ stateKey: stateKeyFor(cal) });
    return rows[0] ?? null;
  }

  async function writeState(calendarId, patch, actor) {
    const cal = canonicalCalendarId(calendarId);
    const existing = await readState(cal);
    if (existing) {
      return stateService(context).applyManaged(existing.id, { ...patch }, { actor });
    }
    return stateService(context).createManaged({
      stateKey: stateKeyFor(cal),
      calendarId: cal,
      syncToken: null,
      channelId: '',
      channelTokenHash: null,
      resourceId: null,
      spaceId: null,
      secretRef: null,
      grantStatus: null,
      ...patch,
    }, { actor });
  }

  /**
   * A revoked grant stops the sync the way a revoked channel binding does:
   * every Google-touching operation refuses before reading anything, so a
   * revocation the deployment records takes effect on the very next call —
   * including a pull already scheduled, which refuses instead of listing
   * with a dead grant. The caller's space is enforced first: a bound
   * calendar syncs only for its owning space, and a foreign or missing
   * space reads as unknown — never as a cross-space oracle. Unbound
   * calendars (synced before grants existed) stay unwired, as on main.
   */
  async function requireLiveGrant(calendarId, callerSpaceId) {
    const cal = canonicalCalendarId(calendarId);
    const space = canonicalSpaceIdOrAbsent(callerSpaceId);
    const state = await readState(cal);
    if (state?.spaceId !== null && state?.spaceId !== undefined && state.spaceId !== space) {
      throw syncError('CALENDAR_GRANT_UNKNOWN', 404,
        `calendar "${cal}" has no grant for this space: bind it before syncing`);
    }
    if (state && state.grantStatus === 'revoked') {
      throw syncError('CALENDAR_GRANT_REVOKED', 409,
        `calendar "${cal}" grant is revoked: re-bind it before syncing`);
    }
    return state;
  }

  /**
   * Resolve the calendar's space grant for one call, through the same
   * custody edge the channel connections use. Resolved per call into a
   * local only — never cached, never stored — so revoking the binding
   * discards every live grant by simply refusing the next resolution.
   * Unbound calendars (bound before grants existed) sync unwired, exactly
   * as on main today: the binding is additive, never a new requirement.
   */
  async function resolveGrant(state, purpose) {
    const ref = state?.secretRef ?? null;
    if (ref === null || ref === undefined || ref === '') return null;
    if (resolveSecret === null) {
      throw syncError('CALENDAR_SECRET_UNWIRED', 500,
        'calendar-sync is composed without resolveSecret: compose it with the deployment custody edge before syncing a bound calendar');
    }
    let value;
    try {
      value = await resolveSecret(ref, { spaceId: state.spaceId ?? '', purpose });
    } catch {
      throw syncError('CALENDAR_SECRET_UNAVAILABLE', 500,
        'the space grant is unavailable: retry the sync');
    }
    if (typeof value !== 'string' || value === '') {
      throw syncError('CALENDAR_SECRET_UNAVAILABLE', 500,
        'the space grant is unavailable: retry the sync');
    }
    return value;
  }

  /**
   * One provider call under the calendar's live grant: the resolved grant
   * travels as the call-time `secret` the Google binding authenticates
   * with, and a provider throw is normalized to its code with a fixed
   * message — the expired sync token still reconciles, everything else
   * retries without provider text.
   */
  async function requireUsableGrant(calendarId) {
    // The per-call gate behind every provider call: a revoked grant refuses
    // before any Google read or write. Space scope is enforced once at each
    // public operation entry (requireLiveGrant) — every chain below runs on
    // the same calendarId under the entry that already proved the caller's
    // space owns this calendar.
    const cal = canonicalCalendarId(calendarId);
    const state = await readState(cal);
    if (state && state.grantStatus === 'revoked') {
      throw syncError('CALENDAR_GRANT_REVOKED', 409,
        `calendar "${cal}" grant is revoked: re-bind it before syncing`);
    }
    return state;
  }

  async function providerCall(calendarId, op, params, purpose, actor) {
    const cal = canonicalCalendarId(calendarId);
    const state = await requireUsableGrant(cal);
    const grant = await resolveGrant(state, purpose);
    // The provider never sees a padded variant: the canonical id wins over
    // whatever spelling the caller passed in `params`.
    const canonicalParams = { ...params, calendarId: cal };
    const invoke = async () => {
      try {
        return await provider[op]({ ...canonicalParams, ...(grant === null ? {} : { secret: grant }) });
      } catch (error) {
        if (providerErrorCode(error) === 'GOOGLE_SYNC_TOKEN_INVALID') {
          // The expired-token signal survives, but never with provider text:
          // a real Google error may echo the grant, a token, or personal
          // data, so the code rides with a fixed message instead.
          throw syncError('GOOGLE_SYNC_TOKEN_INVALID', providerErrorStatus(error),
            'google sync token expired or unknown: running a full reconcile without provider detail');
        }
        throw syncError(providerErrorCode(error), providerErrorStatus(error),
          `google calendar ${op} failed without provider detail: retry the sync`);
      }
    };
    if (runExternal === null) return invoke();
    // Fail closed when tracing was requested but the evidence path is
    // absent: an untraced invoke() would silently break the
    // every-write-leaves-a-trace guarantee, and a failed write would leave
    // no failed-trace evidence either.
    if (eventBuffer === null || serviceEvents === null) {
      throw syncError('CALENDAR_SYNC_CONTEXT_INVALID', 500,
        'calendar-sync traced execution needs a buffered event bus: refusing an untraced Google call');
    }
    // Write-outcome storages (PostgreSQL) run external operations as V2,
    // which requires a provider with call/reconcile — none is supplied
    // here — so the traced path stays off there until a real V2 provider
    // exists. The provider call still runs, exactly as the untraced engine.
    if (usesWriteOutcomes(transactionSource)) return invoke();
    // Traced execution (backlog:f7a380e7): the grant travels only in this
    // closure into the external phase — never in the frozen intent, never
    // in a trace row — and finalization keeps a minimal receipt (operation,
    // calendar, event id), never the provider payload that may carry
    // personal data. Callers still receive the full provider result; the
    // trace carries only the evidence that the write happened.
    const traceName = `calendar-sync.google.${op}`;
    const who = actor ?? defaultActor;
    /** @type {any} */
    let provided;
    await runExternal({
      database: transactionSource,
      events: serviceEvents,
      name: traceName,
      input: { calendarId: cal, op },
      actor: who,
      async intent() {
        return { calendarId: cal, op };
      },
      async external() {
        provided = await invoke();
        return { ok: true };
      },
      async finalize() {
        const eventId = provided !== null && typeof provided === 'object' && typeof provided.id === 'string'
          ? provided.id
          : null;
        return { op, calendarId: cal, eventId };
      },
    });
    return provided;
  }

  /**
   * Map one Google event to the booking request the appointments package
   * validates. Identity (customer, member, service, price) comes only from
   * the deployment mapping: a null subject is an explicit skip, never a
   * fabricated contact.
   */
  function mapEventToBooking(event, calendarId, sourceKey) {
    const subject = mapping.subjectForEvent(event, calendarId);
    if (subject === null || subject === undefined) return null;
    return buildBookingRequest(subject, event, calendarId, sourceKey);
  }

  /**
   * The linked row's customer as a booking subject (backlog:13c09f03): the
   * rebook of a tracked reschedule carries the same envelope the import
   * booked, rebuilt from the row's stored columns — never re-resolved
   * from the new guest list. Conditional spreads keep the envelope the
   * appointments validator accepts (no ownerPackage on a host subject,
   * no label when the row stores none).
   */
  function linkedSubjectFromRow(row) {
    return {
      resource: row.subjectResource,
      id: row.subjectId,
      owner: row.subjectOwner,
      ...(row.subjectOwnerPackage === null || row.subjectOwnerPackage === undefined
        ? {} : { ownerPackage: row.subjectOwnerPackage }),
      ...(row.subjectLabel === null || row.subjectLabel === undefined ? {} : { label: row.subjectLabel }),
    };
  }

  function buildBookingRequest(subject, event, calendarId, sourceKey) {
    const service = mapping.serviceForEvent(event, calendarId) ?? {};
    return {
      sourceKey,
      subject,
      teamMemberId: mapping.teamMemberForCalendar(calendarId),
      serviceKey: service.serviceKey,
      priceCents: service.priceCents,
      currency: service.currency,
      startsAt: event?.start?.dateTime,
      endsAt: event?.end?.dateTime,
      notes: typeof event?.description === 'string' && event.description !== '' ? event.description : null,
      remindAt: null,
      source: { package: CALENDAR_SYNC_CONSUMER, action: 'calendar-import' },
    };
  }

  /**
   * Split an attendee display name into first/last (backlog:13c09f03): the
   * first token names, the rest describes. Local to this package on
   * purpose — domain packages reach each other only through declared
   * capabilities, so the channels splitter is not imported; the rule is
   * restated here in six lines.
   */
  function splitAttendeeName(name) {
    const tokens = String(name ?? '').trim().replace(/^"|"$/g, '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { firstName: null, lastName: null };
    const clip = (text) => text.slice(0, 128) === '' ? null : text.slice(0, 128);
    if (tokens.length === 1) return { firstName: clip(tokens[0]), lastName: null };
    return { firstName: clip(tokens[0]), lastName: clip(tokens.slice(1).join(' ')) };
  }

  /** An attendee email is evidence only when bounded and shaped like an address; anything else is not a person. */
  function attendeeEmail(value) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    if (text === '' || text.length > 320 || !text.includes('@')) return null;
    return text;
  }

  /**
   * Resolve an unmapped event's external invitees to a lead
   * (backlog:13c09f03): the attendees — never the calendar owner —
   * resolve in order through the composed `channel-sender@1` capability
   * with the email channel, so the same person Gmail named stays one
   * profile. The owner's own entries are excluded before any resolution:
   * an attendee Google flags `self`, or whose address is the organizer's,
   * is the owner reading their own calendar — resolving it would book
   * the owner as their own customer, or link a real guest's appointment
   * to the owner when the owner is listed first. The first matched or
   * created contact wins; an ambiguous or malformed candidate yields to
   * the next, and when none resolves the event stays skipped. An event
   * with no external invitees never reaches the capability: it stays
   * skipped, exactly as on main. Idempotent across runs — the resolution
   * replays its winner instead of doubling — and the contact carries
   * the `calendar` origin, so the operator can find and delete it. Meeting
   * rooms (`resource`) never resolve, and neither do the deployment's
   * configured owner addresses — an owner alias the wire cannot tell from
   * a guest stays skipped unless the deployment names it in `ownerEmails`.
   * @returns {Promise<{subject: any, created: boolean} | null>}
   */
  async function resolveAttendeeSubject(event, actor) {
    if (resolveSender === null) return null;
    const organizerEmail = typeof event?.organizer?.email === 'string'
      ? event.organizer.email.trim().toLowerCase()
      : null;
    const attendees = Array.isArray(event?.attendees) ? event.attendees : [];
    for (const attendee of attendees) {
      if (!attendee || typeof attendee !== 'object' || Array.isArray(attendee)) continue;
      // A meeting room is a place, never a person: resolving it would book
      // the room as its own customer.
      if (attendee.resource === true) continue;
      if (attendee.self === true) continue;
      const email = attendeeEmail(attendee.email);
      if (email === null) continue;
      if (organizerEmail !== null && email.toLowerCase() === organizerEmail) continue;
      // An owner alias carries no `self` flag and differs from the
      // organizer address: only the deployment's configured addresses
      // tell it apart from a guest, so it never resolves to a lead.
      if (ownerEmails.includes(email.toLowerCase())) continue;
      const names = splitAttendeeName(attendee.displayName);
      let answer;
      try {
        answer = await resolveSender({
          channel: 'email',
          handle: email,
          ...(names.firstName === null ? {} : { firstName: names.firstName }),
          ...(names.lastName === null ? {} : { lastName: names.lastName }),
          origin: 'calendar',
          actor,
        });
      } catch (error) {
        if (error instanceof ValidationError) continue;
        throw error;
      }
      if (!answer || typeof answer !== 'object') continue;
      if (answer.outcome !== 'created' && answer.outcome !== 'matched') continue;
      const id = answer.contact?.id;
      if (typeof id !== 'string' || id === '') continue;
      return {
        subject: {
          resource: 'contact', id, owner: 'host', ownerPackage: null, label: email,
        },
        created: answer.outcome === 'created',
      };
    }
    return null;
  }

  /**
   * Map one Google event to its booking request, creating the lead when
   * the deployment mapping names nobody and external invitees resolve
   * (backlog:13c09f03). Returns the request plus whether its subject is
   * a fresh lead, or null when the event stays skipped.
   */
  async function mapEventToBookingWithLead(event, calendarId, sourceKey, actor) {
    const subject = mapping.subjectForEvent(event, calendarId);
    if (subject !== null && subject !== undefined) {
      return { request: buildBookingRequest(subject, event, calendarId, sourceKey), leadCreated: false };
    }
    const lead = await resolveAttendeeSubject(event, actor);
    if (lead === null) return null;
    return { request: buildBookingRequest(lead.subject, event, calendarId, sourceKey), leadCreated: lead.created };
  }

  /**
   * Book one imported event, folding every expected refusal into a result
   * entry: an overlap or a divergent replay is the operator's conflict to
   * resolve in Accordo, never a row booked over a held slot and never a
   * half-written link. A transient storage conflict (busy, serialization)
   * is rethrown as a retryable error instead — contention is not an
   * operator conflict. Anything else (a 500, a mapping bug) throws.
   * A success clears any pending remote the link carried: it applied.
   */
  async function importSingle(handle, actor, calendarId, event, revision, priorLink, prebuilt = null) {
    const eventId = event?.id;
    const sourceKey = sourceKeyFor(calendarId, eventId, revision);
    const mapped = prebuilt === null
      ? await mapEventToBookingWithLead(event, calendarId, sourceKey, actor)
      : { request: prebuilt, leadCreated: false };
    if (mapped === null) {
      return { status: 'skipped', eventId, reason: 'no customer mapping for this event (mapping.subjectForEvent returned null)' };
    }
    const request = mapped.request;
    let booked;
    try {
      booked = await handle.bookAppointment(request);
    } catch (error) {
      if (error instanceof AppError && (error.status === 409 || error.status === 422) && error.details?.transient !== true) {
        return { status: 'conflict', eventId, reason: `${error.code}: ${error.message}` };
      }
      throw error;
    }
    const row = booked.appointment;
    const link = {
      linkKey: linkKeyFor(calendarId, eventId),
      calendarId,
      googleEventId: linkKeyFor(calendarId, eventId),
      appointmentSourceKey: row.sourceKey,
      appointmentId: row.id,
      googleUpdated: event.updated,
      localFingerprint: appointmentFingerprint(row),
      revision,
      conflictNote: null,
      pendingRemote: null,
    };
    if (priorLink) {
      await linkService(context).applyManaged(priorLink.id, { ...link, linkKey: priorLink.linkKey }, { actor });
    } else {
      await storeLink(link, actor);
    }
    return {
      status: 'imported', eventId, appointmentId: row.id, replayed: booked.replayed ?? false,
      ...(mapped.leadCreated === true ? { leadCreated: true } : {}),
    };
  }

  /**
   * Keep a remote change that did not apply as a pending snapshot on the
   * link (an orphan link when no row exists yet), so the next pull retries
   * it instead of losing it with the consumed token. `cancelCommitted`
   * records whether the failed attempt already cancelled the old row: a
   * refused move never cancels, so its retry proves the booking first
   * instead of replaying only the booking half.
   */
  async function keepPending(actor, calendarId, event, priorLink, reason, preStatus = null, opts = {}) {
    const patch = {
      conflictNote: String(reason).slice(0, 300),
      pendingRemote: JSON.stringify({ event, preStatus, cancelCommitted: opts.cancelCommitted ?? true }),
    };
    if (priorLink) {
      await linkService(context).applyManaged(priorLink.id, patch, { actor });
      return { status: 'conflict', eventId: event?.id, reason: patch.conflictNote, pending: true };
    }
    await storeLink({
      linkKey: linkKeyFor(calendarId, event?.id),
      calendarId,
      googleEventId: linkKeyFor(calendarId, event?.id),
      appointmentSourceKey: `pending:${linkKeyFor(calendarId, event?.id)}`,
      appointmentId: '',
      googleUpdated: '',
      localFingerprint: appointmentFingerprint(null),
      revision: 0,
      ...patch,
    }, actor);
    return { status: 'conflict', eventId: event?.id, reason: patch.conflictNote, pending: true };
  }

  /**
   * Refuse a pre-protocol pending with an explicit code and keep it as a
   * visible operator conflict: the snapshot stays on the link, nothing is
   * replayed, nothing is superseded, and no provider write happens — so a
   * legacy row can never turn into a Google cancellation. The operator
   * resolves it in Accordo; the token moves on, the conflict does not hide.
   */
  async function rejectLegacyPending(actor, calendarId, link) {
    const reason = 'CALENDAR_SYNC_PENDING_UPGRADE_REQUIRED: this pending predates the atomic reschedule protocol (no cancelCommitted flag): resolve it in Accordo — the sync will not replay it or cancel Google for it';
    await linkService(context).applyManaged(link.id, { conflictNote: reason.slice(0, 300) }, { actor });
    return { status: 'conflict', eventId: rowLinkEventId(link, calendarId), reason, pending: true };
  }

  /**
   * Finish a reschedule after its rebook committed: carry a `confirmed`
   * forward (the only lifecycle a moved booking keeps) and point the link
   * at the new row. Shared by the fresh path and the pending retry, so a
   * retried move keeps exactly what the first attempt would have kept.
   */
  async function finishReschedule(handle, actor, calendarId, event, link, revision, preStatus, entry) {
    if (preStatus === 'confirmed') {
      const fresh = await readLocal(handle, { appointmentSourceKey: sourceKeyFor(calendarId, event.id, revision), appointmentId: entry.appointmentId });
      // A retried move replays its booking by key: the row may already
      // carry the forward, so only a still-open row advances — never a
      // confirmed-to-confirmed throw on the retry.
      if (fresh && fresh.status === 'booked') {
        await handle.advanceAppointment(fresh, 'confirmed');
      }
    }
    const final = await readLocal(handle, { appointmentSourceKey: sourceKeyFor(calendarId, event.id, revision), appointmentId: entry.appointmentId });
    await linkService(context).applyManaged(link.id, {
      appointmentSourceKey: final.sourceKey,
      appointmentId: final.id,
      googleUpdated: event.updated,
      localFingerprint: appointmentFingerprint(final),
      revision,
      conflictNote: null,
      pendingRemote: null,
    }, { actor });
  }

  /**
   * Retry one pending snapshot: a pre-protocol envelope is rejected
   * visibly (never replayed, never a Google write); an orphan replays the
   * import; a snapshot whose cancel already committed replays only the
   * booking half and finishes like the fresh path, confirmed-forward
   * included; a refused move whose cancel never committed re-decides on
   * current state through the tracked path — terminal immunity and
   * cancellation-wins included — so a locally cancelled or completed row
   * is never rebooked over.
   */
  async function retryPending(handle, actor, calendarId, link) {
    let envelope;
    try {
      envelope = JSON.parse(link.pendingRemote);
    } catch {
      await linkService(context).applyManaged(link.id, { pendingRemote: null, conflictNote: 'pending snapshot unreadable: dropped by operator decision' }, { actor });
      return { status: 'conflict', eventId: link.googleEventId, reason: 'pending snapshot unreadable' };
    }
    if (isLegacyPending(link)) {
      return rejectLegacyPending(actor, calendarId, link);
    }
    const orphan = link.appointmentId === '';
    const snapshotEvent = (envelope && typeof envelope === 'object' ? (envelope.event ?? envelope) : null);
    if (snapshotEvent && isNewerThan(link.googleUpdated, snapshotEvent?.updated)) {
      // The link already decided a newer Google version than this snapshot
      // while the snapshot stood: retrying the older envelope would move
      // the link backward past consumed state, so it is left pending for
      // the operator instead of retried — never silently dropped.
      return { status: 'conflict', eventId: link.googleEventId, reason: `stale snapshot: the link knows a newer version (${link.conflictNote ?? 'no earlier note'})`, pending: true };
    }
    if (!orphan && envelope && typeof envelope === 'object' && envelope.cancelCommitted === false) {
      const out = await applyTrackedChange(handle, actor, calendarId, envelope.event ?? envelope, link);
      if (out.status === 'applied' || out.status === 'imported') return { ...out, retried: true };
      return out;
    }
    let event = envelope;
    // The envelope carries the pre-cancel status the failed attempt saw:
    // the cancel moved the row, so the link alone no longer knows it.
    // Older pendings predate the envelope — those fall back to the
    // fingerprint, which still holds the pre-cancel row for the same
    // reason (the cancel moved the row, never the link).
    const preStatus = orphan
      ? null
      : (typeof event?.preStatus === 'string' ? event.preStatus : JSON.parse(link.localFingerprint)[3]);
    event = event?.event ?? event;
    const entry = await importSingle(handle, actor, calendarId, event, orphan ? (link.revision ?? 0) : (link.revision ?? 0) + 1, link);
    if (entry.status !== 'imported') {
      await linkService(context).applyManaged(link.id, { conflictNote: String(entry.reason ?? entry.status).slice(0, 300) }, { actor });
      return { ...entry, pending: true };
    }
    if (!orphan) {
      await finishReschedule(handle, actor, calendarId, event, link, (link.revision ?? 0) + 1, preStatus, entry);
    }
    return { ...entry, retried: true };
  }

  /**
   * **The written conflict rule** (acceptance, also in README.md §Conflict
   * rule and in the package metadata): Accordo owns lifecycle, Google owns
   * schedule. A Google schedule change on an open local row moves the
   * booking atomically — the old row is cancelled (reason naming Google)
   * only with its rebook under a revisioned key, preserving a `confirmed`
   * forward, so a refused rebook keeps the valid local row; on a terminal
   * row the change is ignored — a happened visit is evidence, never
   * rewritten. A local cancellation always wins over a concurrent Google
   * change: the sync pushes the cancellation to Google so both sides
   * converge on the freed slot. A move that cannot apply yet is kept
   * pending and retried — the active event is never silently unrepresented
   * and the valid row is never sacrificed to the retry.
   */
  async function applyRemoteChange(handle, actor, calendarId, event) {
    const eventId = event?.id;
    const link = await findLinkByEvent(calendarId, eventId);
    const cancelled = event?.status === 'cancelled';

    if (!link) {
      if (cancelled) return { status: 'ignored', eventId, reason: 'tombstone for an event never imported' };
      // Our own exported series on the incremental path
      // (backlog:bb13ef1823ad): an expanded occurrence carries a
      // different id from its linked master, so it lands here — read it
      // as already-tracked instead of booking it as a new appointment.
      const own = await ownSeriesEntry(calendarId, event);
      if (own) return own;
      const entry = await importSingle(handle, actor, calendarId, event, 0, null);
      if (entry.status !== 'imported') return keepPending(actor, calendarId, event, null, entry.reason);
      return entry;
    }
    if (link.pendingRemote) {
      if (isLegacyPending(link)) {
        // A pre-protocol snapshot is never re-decided — not even by a
        // tombstone or a newer event: the envelope predates the protocol
        // this decision would run under.
        return rejectLegacyPending(actor, calendarId, link);
      }
      if (cancelled) {
        // A tombstone supersedes the outstanding snapshot: the event is
        // gone, so retrying its move would book a dead slot and swallow
        // the cancellation with the advancing token. The tracked path
        // cancels the local row and clears the snapshot with it.
        return applyTrackedChange(handle, actor, calendarId, event, link);
      }
      const snapshotEvent = pendingSnapshotEvent(link);
      if (snapshotEvent && isNewerThan(event?.updated, snapshotEvent?.updated)) {
        // Newest Google version wins over the older pending snapshot: the
        // stale envelope is replaced by the event in hand, which is
        // decided through the tracked path. The old envelope is never
        // retried, and a refusal on the new event re-stages the NEW
        // snapshot — the token never advances past an event this branch
        // did not decide. (The tracked path never reads the cleared
        // snapshot; only the link id and its revisioned keys travel on.)
        await linkService(context).applyManaged(link.id, { pendingRemote: null, conflictNote: null }, { actor });
        return applyTrackedChange(handle, actor, calendarId, event, link);
      }
      const retried = await retryPending(handle, actor, calendarId, link);
      if (retried.status !== 'imported' && retried.status !== 'applied') return retried;
      // The retry settled the snapshot; the event in hand may be newer
      // than it (the token moved on), so it still goes through the normal
      // path — now pending-free, so this recurses exactly once.
      return applyRemoteChange(handle, actor, calendarId, event);
    }
    return applyTrackedChange(handle, actor, calendarId, event, link);
  }

  /**
   * The tracked half of the conflict rule: the link names a local row and
   * no snapshot is outstanding. Also the retry target for a refused move
   * whose cancel never committed — the link still names the valid old row,
   * so deciding on current state (terminal immunity, cancellation-wins,
   * atomic move) is exactly the fresh decision.
   */
  async function applyTrackedChange(handle, actor, calendarId, event, link) {
    const eventId = event?.id;
    const cancelled = event?.status === 'cancelled';
    const row = await readLocal(handle, link);
    if (!row) {
      if (cancelled) {
        // A tombstone for a row that is already gone (an orphan pending
        // import included): nothing to heal, so the snapshot clears
        // instead of booking a dead event's slot.
        await linkService(context).applyManaged(link.id, {
          googleUpdated: event.updated, conflictNote: null, pendingRemote: null,
        }, { actor });
        return { status: 'ignored', eventId, reason: 'tombstone for a lost row: nothing to heal' };
      }
      const entry = await importSingle(handle, actor, calendarId, event, link.revision ?? 0, link);
      if (entry.status !== 'imported') {
        return keepPending(actor, calendarId, event, link, entry.reason ?? 'linked row gone and re-import refused');
      }
      return { ...entry, healed: true };
    }
    const localStatus = JSON.parse(link.localFingerprint)[3];
    const locallyCancelled = row.status === 'cancelled' && localStatus !== 'cancelled';

    if (cancelled) {
      // A tombstone supersedes any outstanding move snapshot: the event is
      // gone, so the retry vehicle goes with it — never a perpetual pending
      // for a move nobody can apply anymore.
      if (row.status === 'cancelled') {
        await linkService(context).applyManaged(link.id, {
          googleUpdated: event.updated, localFingerprint: appointmentFingerprint(row),
          conflictNote: null, pendingRemote: null,
        }, { actor });
        return { status: 'replayed', eventId, reason: 'already cancelled on both sides' };
      }
      if (TERMINAL_STATUSES.includes(row.status)) {
        await linkService(context).applyManaged(link.id, {
          googleUpdated: event.updated, conflictNote: null, pendingRemote: null,
        }, { actor });
        return { status: 'ignored', eventId, reason: `local row is terminal ("${row.status}"): a happened visit is never rewritten` };
      }
      await handle.advanceAppointment(row, 'cancelled', 'Cancelled in Google Calendar');
      const updated = await readLocal(handle, link);
      await linkService(context).applyManaged(link.id, {
        googleUpdated: event.updated, localFingerprint: appointmentFingerprint(updated),
        conflictNote: null, pendingRemote: null,
      }, { actor });
      return { status: 'applied', eventId, direction: 'google-to-local', change: 'cancelled' };
    }

    // An active remote event.
    if (event.updated === link.googleUpdated && row.status === localStatus) {
      return { status: 'replayed', eventId, reason: 'same sync token delivered twice: stored once' };
    }
    if (locallyCancelled) {
      // Cancellation wins: converge Google onto the freed slot. A pending
      // move snapshot is moot — the local cancel it raced has won — so it
      // clears instead of retrying a move onto a freed booking forever.
      const pushed = await providerCall(calendarId, 'cancelEvent', { calendarId, eventId }, GRANT_PURPOSE_WRITE, actor);
      await linkService(context).applyManaged(link.id, {
        googleUpdated: pushed.updated, localFingerprint: appointmentFingerprint(row),
        conflictNote: null, pendingRemote: null,
      }, { actor });
      return { status: 'applied', eventId, direction: 'local-to-google', change: 'cancelled' };
    }
    const slotMoved = row.startsAt !== event?.start?.dateTime || row.endsAt !== event?.end?.dateTime;
    if (!slotMoved) {
      // Notes/summary only: appointment rows are evidence-immutable outside
      // lifecycle, so there is no local write path — acknowledged, applied
      // to nothing, and said so in the entry.
      await linkService(context).applyManaged(link.id, {
        googleUpdated: event.updated, localFingerprint: appointmentFingerprint(row),
      }, { actor });
      return { status: 'acknowledged', eventId, reason: 'notes/summary only: appointment rows change lifecycle, never prose' };
    }
    if (TERMINAL_STATUSES.includes(row.status)) {
      await linkService(context).applyManaged(link.id, {
        googleUpdated: event.updated, conflictNote: null, pendingRemote: null,
      }, { actor });
      return { status: 'ignored', eventId, reason: `local row is terminal ("${row.status}"): a happened visit is never rewritten` };
    }
    return moveBooking(handle, actor, calendarId, event, link, row);
  }

  /**
   * Move one booking to Google's new slot without ever sacrificing the
   * valid local row: the cancel commits only with its rebook, in one
   * storage transaction — rollback on refusal, which also covers
   * self-overlapping moves (a cancelled row holds no slot, so the rebook
   * reads the freed slot inside the same commit). The domain events the
   * move emits stay buffered until after the storage commit (ADR-012):
   * a refused move rolls back the rows AND drops the ghost emissions, so
   * no in-process listener ever observes a cancel that never committed.
   * A refused move keeps the row and the pending snapshot retries it; a
   * transient storage conflict (busy, serialization) is rethrown as a
   * retryable error, never staged as a pending conflict.
   */
  async function moveBooking(handle, actor, calendarId, event, link, row) {
    const eventId = event?.id;
    const revision = (link.revision ?? 0) + 1;
    const sourceKey = sourceKeyFor(calendarId, eventId, revision);
    // A tracked reschedule moves the linked appointment, never re-resolves
    // its customer (backlog:13c09f03): re-resolving the new guest list
    // would silently transfer a live appointment to a different contact.
    // The deployment mapping still wins when it names someone; otherwise
    // the rebook carries the linked row's subject, unchanged. Only a row
    // without a stored subject resolves fresh — a healed import with a
    // lost row has no linked subject left to reuse.
    const mappedSubject = mapping.subjectForEvent(event, calendarId);
    let request;
    let leadCreated = false;
    if (mappedSubject !== null && mappedSubject !== undefined) {
      request = buildBookingRequest(mappedSubject, event, calendarId, sourceKey);
    } else if (row && typeof row.subjectResource === 'string' && typeof row.subjectId === 'string') {
      request = buildBookingRequest(linkedSubjectFromRow(row), event, calendarId, sourceKey);
    } else {
      const mapped = await mapEventToBookingWithLead(event, calendarId, sourceKey, actor);
      if (mapped === null) {
        return { status: 'skipped', eventId, reason: 'no customer mapping for this event (mapping.subjectForEvent returned null)' };
      }
      request = mapped.request;
      leadCreated = mapped.leadCreated;
    }
    const live = await readLocal(handle, link);
    if (!live || live.status !== row.status) {
      // The row moved under us (a local cancel, a terminal advance, or a
      // retry on changed state): re-dispatch so the lifecycle, terminal and
      // cancellation-wins branches — never the move — decide. Terminates:
      // the re-dispatch reads fresh state and takes another branch.
      return applyTrackedChange(handle, actor, calendarId, event, link);
    }
    const critical = async () => {
      await handle.advanceAppointment(live, 'cancelled', 'Rescheduled in Google Calendar');
      const booked = await handle.bookAppointment(request);
      await finishReschedule(handle, actor, calendarId, event, link, revision, row.status, { appointmentId: booked.appointment.id });
    };
    try {
      if (eventBuffer) {
        await eventBuffer.buffered(async (outbox) => {
          await transact(critical);
          await outbox.commit();
        });
      } else {
        await transact(critical);
      }
    } catch (error) {
      if (error instanceof AppError && (error.status === 409 || error.status === 422) && error.details?.transient !== true) {
        return keepPending(actor, calendarId, event, link, `${error.code}: ${error.message}`, row.status, { cancelCommitted: false });
      }
      throw error;
    }
    return {
      status: 'applied', eventId, direction: 'google-to-local', change: 'rescheduled', revision,
      ...(leadCreated === true ? { leadCreated: true } : {}),
    };
  }

  async function reconcileFull(handle, actor, calendarId, timeMin) {
    const page = await providerCall(calendarId, 'listEvents',
      { calendarId, timeMin: timeMin ?? now(), showDeleted: true }, GRANT_PURPOSE_READ, actor);
    const entries = [];
    for (const event of page.items) {
      entries.push(await applyRemoteChange(handle, actor, calendarId, event));
    }
    await writeState(calendarId, { syncToken: page.nextSyncToken }, actor);
    return { recovered: true, entries, nextSyncToken: page.nextSyncToken };
  }

  async function pendingConflicts(calendarId) {
    const rows = await linkService(context).listWhere({ calendarId });
    return rows
      .filter((row) => row.conflictNote)
      .map((row) => ({ eventId: row.googleEventId, reason: row.conflictNote }));
  }

  async function retryPendings(handle, actor, calendarId) {
    const rows = await linkService(context).listWhere({ calendarId });
    const entries = [];
    for (const link of rows.filter((row) => row.pendingRemote)) {
      entries.push(await retryPending(handle, actor, calendarId, link));
    }
    return entries;
  }

  const api = {
    /**
     * Full import of future events (the first sync ever on a calendar —
     * and the operator's re-run instead of an incremental pull). Deleted
     * events list as tombstones and converge through the tracked path
     * like any other remote change: the token never moves past a
     * cancellation it did not read, so a disdetta between two imports
     * applies instead of being skipped past. A tombstone for an event
     * never imported is ignored, never booked, never kept pending.
     */
    async importFuture(calendarId, { spaceId, timeMin, actor } = {}) {
      const who = actor ?? defaultActor;
      calendarId = canonicalCalendarId(calendarId);
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      await requireLiveGrant(calendarId, spaceId);
      const handle = bookHandle(who);
      const page = await providerCall(calendarId, 'listEvents',
        { calendarId, timeMin: timeMin ?? now(), showDeleted: true }, GRANT_PURPOSE_READ, who);
      const entries = [];
      for (const event of page.items) {
        if (event?.status === 'cancelled') {
          // Tombstones converge through the tracked path whether or not
          // the event was imported: unknown ones ignore, known ones
          // cancel — including past an outstanding move snapshot, which
          // the tombstone supersedes.
          entries.push(await applyRemoteChange(handle, who, calendarId, event));
          continue;
        }
        const known = await findLinkByEvent(calendarId, event.id);
        if (known) {
          if (known.pendingRemote) {
            if (isLegacyPending(known)) {
              entries.push(await rejectLegacyPending(who, calendarId, known));
              continue;
            }
            const snapshotEvent = pendingSnapshotEvent(known);
            if (snapshotEvent && isNewerThan(event?.updated, snapshotEvent?.updated)) {
              // Same newest-wins rule as the incremental path: the newer
              // event in hand is decided instead of retrying the stale
              // snapshot first (the retry could converge the link onto the
              // older slot before the newer event is even examined).
              entries.push(await applyRemoteChange(handle, who, calendarId, event));
              continue;
            }
            const retried = await retryPending(handle, who, calendarId, known);
            // A settled retry is either state: 'imported' (orphan replay)
            // or 'applied' (a converged move via the tracked path, e.g. a
            // cancelCommitted:false retry that just booked). Like the
            // incremental path's guard, both fall through so the event in
            // hand — possibly newer than the snapshot — still decides.
            if (retried.status !== 'imported' && retried.status !== 'applied') {
              entries.push(retried);
              continue;
            }
          }
          const fresh = await findLinkByEvent(calendarId, event.id);
          if (fresh && event.updated === fresh.googleUpdated && !fresh.pendingRemote) {
            entries.push({ status: 'already-tracked', eventId: event.id });
          } else {
            entries.push(await applyRemoteChange(handle, who, calendarId, event));
          }
          continue;
        }
        // Our own exported series reads back as expanded occurrences
        // (backlog:bb13ef1823ad): skip them before the import books its
        // own occurrences as new appointments.
        const own = await ownSeriesEntry(calendarId, event);
        if (own) {
          entries.push(own);
          continue;
        }
        const entry = await importSingle(handle, who, calendarId, event, 0, null);
        // A refusal (overlap) is kept pending and retried; a skip
        // (unmapped customer) is reported as-is — retrying it would heal
        // nothing, the mapping is still absent.
        entries.push(entry.status === 'conflict'
          ? await keepPending(who, calendarId, event, null, entry.reason)
          : entry);
      }
      await writeState(calendarId, { syncToken: page.nextSyncToken }, who);
      logCreatedLeads(entries);
      return { calendarId, entries, nextSyncToken: page.nextSyncToken };
    },

    /** Incremental pull on the stored sync token (expired token → full reconcile). */
    async pullIncremental(calendarId, { spaceId, actor } = {}) {
      const who = actor ?? defaultActor;
      calendarId = canonicalCalendarId(calendarId);
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      await requireLiveGrant(calendarId, spaceId);
      const handle = bookHandle(who);
      const state = await readState(calendarId);
      if (!state?.syncToken) {
        throw syncError('CALENDAR_SYNC_NEVER_IMPORTED', 500,
          `calendar "${calendarId}" was never imported: run importFuture before the first incremental pull`);
      }
      const retried = await retryPendings(handle, who, calendarId);
      let page;
      try {
        page = await providerCall(calendarId, 'listEvents',
          { calendarId, syncToken: state.syncToken }, GRANT_PURPOSE_READ, who);
      } catch (error) {
        if (error?.code === 'GOOGLE_SYNC_TOKEN_INVALID') {
          const recovered = await reconcileFull(handle, who, calendarId);
          logCreatedLeads(recovered.entries);
          return { calendarId, retried, ...recovered, pendingConflicts: await pendingConflicts(calendarId) };
        }
        throw error;
      }
      const entries = [...retried];
      for (const event of page.items) {
        entries.push(await applyRemoteChange(handle, who, calendarId, event));
      }
      await writeState(calendarId, { syncToken: page.nextSyncToken }, who);
      logCreatedLeads(entries);
      return { calendarId, entries, nextSyncToken: page.nextSyncToken, pendingConflicts: await pendingConflicts(calendarId) };
    },

    /**
     * Push one local appointment to Google by source key: first reconcile
     * with the provider (an event the export already inserted but never
     * linked is linked, not inserted twice), then insert, then converge
     * local cancellations and local slot moves (a rescheduled row patches
     * the linked event's times). Any other lifecycle advance is
     * Accordo-owned and acknowledged without a provider write. A repeated
     * push with nothing changed is a no-op — the second of two syncs in a
     * row writes nothing anywhere.
     */
    async pushAppointment(calendarId, sourceKey, { spaceId, actor } = {}) {
      const who = actor ?? defaultActor;
      calendarId = canonicalCalendarId(calendarId);
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      await requireLiveGrant(calendarId, spaceId);
      const handle = bookHandle(who);
      const row = await handle.appointmentBySourceKey(sourceKey);
      if (!row) {
        throw syncError('CALENDAR_SYNC_UNKNOWN_APPOINTMENT', 404, `no appointment with sourceKey "${sourceKey}"`);
      }
      const link = await findLinkBySource(sourceKey);
      if (!link) {
        const reconciled = await providerCall(calendarId, 'findByAccordoSourceKey',
          { calendarId, sourceKey: row.sourceKey }, GRANT_PURPOSE_READ, who);
        if (row.status === 'cancelled') {
          // backlog:5346ab531538 (review #781): a cancelled row is never
          // exported as an active event. An event an earlier export left
          // without its link is cancelled first, then linked with the
          // cancelled fingerprint; with nothing on Google there is nothing
          // to converge and nothing is written anywhere.
          if (!reconciled) {
            return { status: 'noop', sourceKey: row.sourceKey, reason: 'cancelled before any export: nothing to create on Google' };
          }
          const pushed = reconciled.status === 'cancelled'
            ? reconciled
            : await providerCall(calendarId, 'cancelEvent', { calendarId, eventId: reconciled.id }, GRANT_PURPOSE_WRITE, who);
          await storeLink({
            linkKey: linkKeyFor(calendarId, reconciled.id),
            calendarId,
            googleEventId: linkKeyFor(calendarId, reconciled.id),
            appointmentSourceKey: row.sourceKey,
            appointmentId: row.id,
            googleUpdated: pushed?.updated ?? reconciled.updated,
            localFingerprint: appointmentFingerprint(row),
            revision: 0,
            conflictNote: null,
            pendingRemote: null,
          }, who);
          return { status: 'pushed', eventId: reconciled.id, sourceKey: row.sourceKey, change: 'cancelled', healed: true };
        }
        if (reconciled) {
          await storeLink({
            linkKey: linkKeyFor(calendarId, reconciled.id),
            calendarId,
            googleEventId: linkKeyFor(calendarId, reconciled.id),
            appointmentSourceKey: row.sourceKey,
            appointmentId: row.id,
            googleUpdated: reconciled.updated,
            localFingerprint: appointmentFingerprint(row),
            revision: 0,
            conflictNote: null,
            pendingRemote: null,
          }, who);
          return { status: 'linked', eventId: reconciled.id, sourceKey: row.sourceKey, healed: true };
        }
        const summary = mapping.summaryForAppointment(row, calendarId);
        if (typeof summary !== 'string' || summary.trim() === '') {
          throw new ValidationError('calendar-sync mapping.summaryForAppointment must return non-empty text', {
            field: 'mapping.summaryForAppointment',
          });
        }
        // A private booking (backlog:9aa5c073) exports with Google
        // visibility private; any other value exports with the calendar
        // default, never a guessed one.
        const created = await providerCall(calendarId, 'insertEvent', {
          calendarId,
          summary: summary.slice(0, 200),
          description: row.notes ?? '',
          start: { dateTime: row.startsAt },
          end: { dateTime: row.endsAt },
          ...((row?.visibility ?? 'default') === 'private' ? { visibility: 'private' } : {}),
          extendedProperties: { accordoSourceKey: row.sourceKey, accordoSubject: `${row.subjectResource}:${row.subjectId}` },
        }, GRANT_PURPOSE_WRITE, who);
        await storeLink({
          linkKey: linkKeyFor(calendarId, created.id),
          calendarId,
          googleEventId: linkKeyFor(calendarId, created.id),
          appointmentSourceKey: row.sourceKey,
          appointmentId: row.id,
          googleUpdated: created.updated,
          localFingerprint: appointmentFingerprint(row),
          revision: 0,
          conflictNote: null,
          pendingRemote: null,
        }, who);
        return { status: 'exported', eventId: created.id, sourceKey: row.sourceKey };
      }
      const fingerprint = appointmentFingerprint(row);
      if (fingerprint === link.localFingerprint && !link.conflictNote) {
        return { status: 'noop', sourceKey, reason: 'nothing changed since the last push' };
      }
      if (row.status === 'cancelled' && JSON.parse(link.localFingerprint)[3] !== 'cancelled') {
        const pushed = await providerCall(calendarId, 'cancelEvent',
          { calendarId, eventId: rowLinkEventId(link, calendarId) }, GRANT_PURPOSE_WRITE, who);
        await linkService(context).applyManaged(link.id, {
          googleUpdated: pushed.updated, localFingerprint: fingerprint, conflictNote: null,
        }, { actor: who });
        return { status: 'pushed', sourceKey, change: 'cancelled' };
      }
      // A local slot move (backlog:bdca2010d471) converges onto the linked
      // Google event: the row moved away from its stored fingerprint through
      // the governed reschedule, so the provider's times follow it — resolved
      // through the link's stored event identity, which also covers events
      // imported from Google (they carry no export-only metadata). Anything
      // else that changed the fingerprint without moving the slot (a remote
      // move the pull has not applied yet plus a local confirm, notes,
      // summary) stays local: the push writes nothing, so a remote schedule
      // is never overwritten with stale local times — appointment rows are
      // evidence-immutable outside lifecycle and slot, exactly like before.
      const stored = JSON.parse(link.localFingerprint);
      const localSlotMoved = row.startsAt !== stored[0] || row.endsAt !== stored[1];
      if (localSlotMoved) {
        if (link.pendingRemote) {
          // An outstanding remote snapshot stands over this link: the local
          // move must not silently overwrite Google, and it must not clear
          // conflictNote either — pendingConflicts filters on that note, so
          // clearing it alone would make the still-stored snapshot
          // invisible while the next pull retries its stale slot onto the
          // moved booking. The push stays pending with both fields
          // preserved and nothing written; the operator resolves the remote
          // change first, then the move converges.
          return {
            status: 'conflict',
            sourceKey,
            eventId: rowLinkEventId(link, calendarId),
            reason: 'spostamento trattenuto: c’è ancora una modifica remota da risolvere su questo evento, e Google non è stato toccato',
            pending: true,
          };
        }
        if (typeof provider?.patchEvent !== 'function') {
          // Fail closed only where the move actually needs it: every other
          // push path composes and runs without patchEvent.
          throw syncError('CALENDAR_SYNC_CONTEXT_INVALID', 500,
            `il calendario "${calendarId}" è collegato ma il provider non sa spostare gli eventi (manca patchEvent): aggiorna il provider prima di spostare un evento collegato`);
        }
        const patched = await providerCall(calendarId, 'patchEvent', {
          calendarId,
          eventId: rowLinkEventId(link, calendarId),
          patch: { start: { dateTime: row.startsAt }, end: { dateTime: row.endsAt } },
        }, GRANT_PURPOSE_WRITE, who);
        await linkService(context).applyManaged(link.id, {
          googleUpdated: patched.updated, localFingerprint: fingerprint, conflictNote: null,
        }, { actor: who });
        return { status: 'pushed', sourceKey, change: 'rescheduled' };
      }
      await linkService(context).applyManaged(link.id, { localFingerprint: fingerprint }, { actor: who });
      return { status: 'acknowledged', sourceKey, reason: 'lifecycle is Accordo-owned: confirmed/done/no-show stay local' };
    },

    /**
     * Push one local series head to Google as a single recurring event
     * (backlog:bb13ef1823ad): a confirmed series in a connected space
     * arrives whole on Google — one event carrying the series RRULE, so
     * Google owns every occurrence and the retry converges on it. The
     * export is write-once per link: when the link already exists the
     * call rides the single-appointment path (noop when nothing moved,
     * cancel/reschedule convergence otherwise), so a changed recurrence
     * after the export never writes a silent second series — recurrence
     * edits ride the scope-edit follow-up (backlog:6acf0a73bfc3).
     */
    async pushSeries(calendarId, sourceKey, { spaceId, actor, recurrence } = {}) {
      const who = actor ?? defaultActor;
      calendarId = canonicalCalendarId(calendarId);
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      const lines = assertSeriesRecurrence(recurrence);
      await requireLiveGrant(calendarId, spaceId);
      const existing = await findLinkBySource(sourceKey);
      if (existing) {
        // A changed RRULE after the export never rides the single path
        // silently (backlog:bb13ef1823ad, review rev-agent-crm-1136): the
        // fingerprint pushAppointment compares carries no recurrence, so
        // it would answer noop while Google keeps the old COUNT — with
        // no error, no change flag, no mention that recurrence was
        // ignored. Compare the requested lines with the linked series on
        // the provider and fail closed on drift: recurrence edits ride
        // the scope-edit follow-up. A cancelled head still delegates —
        // the cancel converges the linked event whatever its RRULE.
        const head = await bookHandle(who).appointmentBySourceKey(sourceKey);
        if (head && head.status !== 'cancelled') {
          const linked = await providerCall(calendarId, 'findByAccordoSourceKey',
            { calendarId, sourceKey }, GRANT_PURPOSE_READ, who);
          const live = Array.isArray(linked?.recurrence) ? linked.recurrence : null;
          if (live !== null && !seriesRecurrenceEqual(live, lines)) {
            return {
              status: 'conflict',
              sourceKey,
              eventId: linked.id,
              recurrenceChanged: true,
              reason: 'la ricorrenza è cambiata dopo l’export: Google tiene ancora la vecchia serie e questa push non ha scritto niente — le modifiche alla ricorrenza arrivano con la modifica del perimetro',
            };
          }
        }
        return api.pushAppointment(calendarId, sourceKey, { spaceId, actor: who });
      }
      const handle = bookHandle(who);
      const row = await handle.appointmentBySourceKey(sourceKey);
      if (!row) {
        throw syncError('CALENDAR_SYNC_UNKNOWN_APPOINTMENT', 404, `no appointment with sourceKey "${sourceKey}"`);
      }
      const reconciled = await providerCall(calendarId, 'findByAccordoSourceKey',
        { calendarId, sourceKey: row.sourceKey }, GRANT_PURPOSE_READ, who);
      if (row.status === 'cancelled') {
        // A cancelled head is never exported as an active series. An
        // event an earlier export left without its link is cancelled
        // first, then linked with the cancelled fingerprint; with nothing
        // on Google there is nothing to converge and nothing is written
        // anywhere — the same rule as the single-appointment path.
        if (!reconciled) {
          return { status: 'noop', sourceKey: row.sourceKey, reason: 'cancelled before any export: nothing to create on Google' };
        }
        const pushed = reconciled.status === 'cancelled'
          ? reconciled
          : await providerCall(calendarId, 'cancelEvent', { calendarId, eventId: reconciled.id }, GRANT_PURPOSE_WRITE, who);
        await storeLink({
          linkKey: linkKeyFor(calendarId, reconciled.id),
          calendarId,
          googleEventId: linkKeyFor(calendarId, reconciled.id),
          appointmentSourceKey: row.sourceKey,
          appointmentId: row.id,
          googleUpdated: pushed?.updated ?? reconciled.updated,
          localFingerprint: appointmentFingerprint(row),
          revision: 0,
          conflictNote: null,
          pendingRemote: null,
        }, who);
        return { status: 'pushed', eventId: reconciled.id, sourceKey: row.sourceKey, change: 'cancelled', healed: true };
      }
      if (reconciled) {
        // The reconciled event must carry the requested series
        // (backlog:bb13ef1823ad, review rev-agent-crm-1136): a single
        // non-recurring event that happens to carry the same sourceKey is
        // never linked as an exported series — Google would hold one
        // occurrence while the caller believes the whole series landed,
        // and the link would hide the mismatch from every later pull.
        if (!seriesRecurrenceEqual(reconciled.recurrence, lines)) {
          throw syncError('CALENDAR_SYNC_SERIES_SHAPE_MISMATCH', 409,
            'su Google c’è un evento singolo con questa chiave, non la serie richiesta: non lo collego come serie esportata — togli o rinomina l’evento singolo su Google e ripeti la push');
        }
        await storeLink({
          linkKey: linkKeyFor(calendarId, reconciled.id),
          calendarId,
          googleEventId: linkKeyFor(calendarId, reconciled.id),
          appointmentSourceKey: row.sourceKey,
          appointmentId: row.id,
          googleUpdated: reconciled.updated,
          localFingerprint: appointmentFingerprint(row),
          revision: 0,
          conflictNote: null,
          pendingRemote: null,
        }, who);
        return { status: 'linked', eventId: reconciled.id, sourceKey: row.sourceKey, healed: true };
      }
      const summary = mapping.summaryForAppointment(row, calendarId);
      if (typeof summary !== 'string' || summary.trim() === '') {
        throw new ValidationError('calendar-sync mapping.summaryForAppointment must return non-empty text', {
          field: 'mapping.summaryForAppointment',
        });
      }
      // A private booking (backlog:9aa5c073) exports with Google
      // visibility private; any other value exports with the calendar
      // default, never a guessed one.
      const created = await providerCall(calendarId, 'insertEvent', {
        calendarId,
        summary: summary.slice(0, 200),
        description: row.notes ?? '',
        start: { dateTime: row.startsAt },
        end: { dateTime: row.endsAt },
        ...((row?.visibility ?? 'default') === 'private' ? { visibility: 'private' } : {}),
        recurrence: lines,
        extendedProperties: { accordoSourceKey: row.sourceKey, accordoSubject: `${row.subjectResource}:${row.subjectId}` },
      }, GRANT_PURPOSE_WRITE, who);
      await storeLink({
        linkKey: linkKeyFor(calendarId, created.id),
        calendarId,
        googleEventId: linkKeyFor(calendarId, created.id),
        appointmentSourceKey: row.sourceKey,
        appointmentId: row.id,
        googleUpdated: created.updated,
        localFingerprint: appointmentFingerprint(row),
        revision: 0,
        conflictNote: null,
        pendingRemote: null,
      }, who);
      return { status: 'exported', eventId: created.id, sourceKey: row.sourceKey };
    },

    /**
     * Internal composition seam for the appointments series guard. The caller
     * supplies source keys from rows it already resolved in this runtime.
     * @param {string[]} sourceKeys
     */
    async readScopedAppointmentLinks(sourceKeys) {
      if (!Array.isArray(sourceKeys) || sourceKeys.length === 0 || sourceKeys.length > 365
        || sourceKeys.some((key) => typeof key !== 'string' || key.trim() === '' || key.length > 200)) {
        throw new ValidationError('Expected source keys for one appointment series', { field: 'sourceKeys' });
      }
      const rows = await links.listWhere({ appointmentSourceKey: [...new Set(sourceKeys)] });
      return Object.freeze(rows.map((link) => Object.freeze({
        appointmentSourceKey: link.appointmentSourceKey,
        calendarId: link.calendarId,
        googleEventId: link.googleEventId,
        pending: link.pendingRemote !== null && link.pendingRemote !== undefined,
      })));
    },

    /**
     * The BO-F3-01 event detail ("07 Calendario"): one appointment row with
     * its origin and its sync state. Origin is the stored source package —
     * `calendar-sync` rows were imported from Google, every other source
     * package booked locally — never caller text, never a re-derived guess
     * from the key shape. Sync state is the link row joined on the
     * appointment's own source key: the calendar and Google event it tracks,
     * whether a remote change is still pending, and the operator-facing
     * conflict note, if any. A row with no link was never synced
     * (`sync: null`): local-only, not unsynced. A purely local read: no
     * provider call, no grant needed, so the detail renders while the grant
     * is revoked. Exactly one of `id` / `sourceKey` names the row; an
     * orphan link (a conflict kept pending before any row existed) has no
     * appointment to detail — it already surfaces through the pull entries
     * and `pendingConflicts`, never here.
     */
    async readAppointmentDetail({ id, sourceKey, actor } = {}) {
      const named = [id, sourceKey].filter((value) => value !== undefined && value !== null);
      if (named.length !== 1) {
        throw new ValidationError('readAppointmentDetail needs exactly one of id or sourceKey', { field: named.length === 0 ? 'id' : 'id/sourceKey' });
      }
      const handle = bookHandle(actor ?? defaultActor);
      const row = id !== undefined && id !== null
        ? await handle.appointment(id)
        : await handle.appointmentBySourceKey(sourceKey);
      if (!row) {
        const missing = id !== undefined && id !== null ? `id "${id}"` : `sourceKey "${sourceKey}"`;
        throw syncError('CALENDAR_SYNC_UNKNOWN_APPOINTMENT', 404, `no appointment with ${missing}`);
      }
      const link = await findLinkBySource(row.sourceKey);
      return Object.freeze({
        appointment: Object.freeze({
          id: row.id,
          status: row.status,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          serviceKey: row.serviceKey,
          teamMemberId: row.teamMemberId,
          priceCents: row.priceCents,
          currency: row.currency,
          notes: row.notes ?? null,
          sourceKey: row.sourceKey,
          subject: Object.freeze({
            resource: row.subjectResource,
            id: row.subjectId,
            owner: row.subjectOwner,
            ownerPackage: row.subjectOwnerPackage ?? null,
          }),
        }),
        origin: row.sourcePackage === CALENDAR_SYNC_CONSUMER ? 'google-calendar' : 'locale',
        sync: link ? Object.freeze({
          calendarId: link.calendarId,
          googleEventId: link.googleEventId,
          googleUpdated: link.googleUpdated,
          pending: link.pendingRemote !== null && link.pendingRemote !== undefined,
          conflict: link.conflictNote ?? null,
        }) : null,
      });
    },

    /** Push every linked row of a calendar whose local half moved. */
    async pushLocalChanges(calendarId, { spaceId, actor } = {}) {
      calendarId = canonicalCalendarId(calendarId);
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      await requireLiveGrant(calendarId, spaceId);
      const links = await linkService(context).listWhere({ calendarId });
      const entries = [];
      for (const link of links.filter((row) => row.appointmentId !== '')) {
        entries.push(await api.pushAppointment(calendarId, link.appointmentSourceKey, { spaceId, actor }));
      }
      return { calendarId, entries };
    },

    /** One pull plus one push: the second consecutive run changes nothing. */
    async syncOnce(calendarId, options = {}) {
      calendarId = canonicalCalendarId(calendarId);
      if (options && typeof options === 'object' && 'spaceId' in options) {
        options = { ...options, spaceId: canonicalSpaceIdOrAbsent(options.spaceId) };
      }
      const pull = await api.pullIncremental(calendarId, options);
      const push = await api.pushLocalChanges(calendarId, options);
      return { calendarId, pull, push };
    },

    /**
     * Handle one Google push delivery: unknown channel or wrong token is
     * refused before anything is read — the token is verified before the
     * grant state is even looked at, so an unauthenticated probe can never
     * tell a revoked channel from a live one; the handshake state (`sync`)
     * only acknowledges the watch; anything else pulls incrementally.
     */
    async handlePush({ channelId, channelToken, resourceState, spaceId } = {}) {
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      const states = await stateService(context).listWhere({});
      const state = states.find((row) => row.channelId === channelId && channelId);
      if (!state) {
        throw syncError('CALENDAR_PUSH_UNKNOWN_CHANNEL', 404, 'push for an unknown channel: never pull on an unverified signal');
      }
      const candidate = typeof channelToken === 'string' ? channelToken : '';
      const digest = (value) => createHash('sha256').update(value).digest();
      const expected = Buffer.from(String(state.channelTokenHash ?? ''), 'hex');
      const actual = digest(candidate);
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        throw syncError('CALENDAR_PUSH_FORBIDDEN', 403, 'push channel token mismatch: the signal is not Google\'s');
      }
      if (state.spaceId !== null && state.spaceId !== undefined && state.spaceId !== spaceId) {
        // Same unknown-channel refusal: a forged delivery for another
        // space reads as unknown, never as a cross-space oracle.
        throw syncError('CALENDAR_PUSH_UNKNOWN_CHANNEL', 404, 'push for an unknown channel: never pull on an unverified signal');
      }
      if (state.grantStatus === 'revoked') {
        throw syncError('CALENDAR_GRANT_REVOKED', 409,
          `calendar "${state.calendarId}" grant is revoked: re-bind it before syncing`);
      }
      if (resourceState === 'sync') return { effect: 'ack', calendarId: state.calendarId };
      const pull = await api.pullIncremental(state.calendarId, { spaceId });
      return { effect: 'pulled', calendarId: state.calendarId, pull };
    },

    /**
     * Register a push channel: stores the channel id and the token hash —
     * the bearer token itself never lands in a row — and stamps the sync
     * token baseline when the watch answers `sync`.
     */
    async watchCalendar(calendarId, { spaceId, channelId, resourceId, channelToken, actor } = {}) {
      const who = actor ?? defaultActor;
      calendarId = canonicalCalendarId(calendarId);
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      if (typeof channelId !== 'string' || channelId === '' || typeof channelToken !== 'string' || channelToken === '') {
        throw new ValidationError('watchCalendar needs the provider channel id and Bearer [REDACTED]', { field: 'watch' });
      }
      await requireLiveGrant(calendarId, spaceId);
      const channelTokenHash = createHash('sha256').update(channelToken).digest('hex');
      await writeState(calendarId, { channelId, channelTokenHash, resourceId: resourceId ?? null }, who);
      return { channelId, calendarId };
    },

    /**
     * Bind one calendar to the space's Google grant: the human decision of
     * connecting. Stores the vault secretRef on the calendar's state row
     * and marks the grant active — the grant value itself is resolved per
     * call and never lands in a row. Re-binding a revoked calendar
     * reconnects it under the new reference; the push channel stays
     * forgotten until the deployment watches again.
     */
    async bindCalendarGrant({ spaceId, calendarId, secretRef, actor } = {}) {
      const who = requireUserActor(actor, 'Bind calendar grant');
      const space = assertGrantText(spaceId, 'spaceId', 128);
      const cal = assertGrantText(calendarId, 'calendarId', 128);
      const ref = assertSecretReference(secretRef);
      const existing = await readState(cal);
      if (existing && existing.grantStatus === 'active'
        && existing.spaceId !== null && existing.spaceId !== undefined && existing.spaceId !== space) {
        // One space never hijacks another's live binding: the owning space
        // revokes first. A conflict without naming the owning space.
        throw syncError('CALENDAR_GRANT_ALREADY_BOUND', 409,
          `calendar "${cal}" is already bound: revoke it from its owning space before re-binding`);
      }
      await writeState(cal, { spaceId: space, secretRef: ref, grantStatus: 'active' }, who);
      return { calendarId: cal, spaceId: space, secretRef: ref, grantStatus: 'active' };
    },

    /**
     * Revoke one calendar's space grant: the human decision of
     * disconnecting. The sync stops on the next call — pulls, pushes,
     * imports and push deliveries all refuse — and the push channel
     * registration is forgotten, so a stale Google push afterwards
     * refuses as an unknown channel. The resolved grant lives only in
     * per-call locals, so nothing in memory survives this return; the
     * row keeps the reference (a locator, never the grant) for audit.
     */
    async revokeCalendarGrant({ spaceId, calendarId, actor } = {}) {
      const who = requireUserActor(actor, 'Revoke calendar grant');
      const space = assertGrantText(spaceId, 'spaceId', 128);
      const cal = assertGrantText(calendarId, 'calendarId', 128);
      const state = await readState(cal);
      if (!state || state.grantStatus !== 'active' || !state.secretRef) {
        throw syncError('CALENDAR_GRANT_UNKNOWN', 404,
          `calendar "${cal}" has no active grant to revoke`);
      }
      if (state.spaceId !== null && state.spaceId !== undefined && state.spaceId !== space) {
        // The shared process syncs many spaces: one space never revokes
        // another's grant. Unknown either way — no cross-space oracle.
        throw syncError('CALENDAR_GRANT_UNKNOWN', 404,
          `calendar "${cal}" has no active grant to revoke`);
      }
      await writeState(cal, {
        grantStatus: 'revoked', channelId: null, channelTokenHash: null, resourceId: null,
      }, who);
      return { calendarId: cal, grantStatus: 'revoked' };
    },

    /**
     * The sync status one space watches (backlog:d1da1ed51e9c): the last
     * run per calendar — when it ran, how many changes it decided, how
     * many applied, how many still conflict, and the coded error when the
     * last run failed — plus the binding facts from the state row. A
     * purely local read: no provider call, no grant needed, so the status
     * renders while the grant is revoked — exactly when the operator
     * needs the error. The run record is process-local (the worker
     * surfaces it; persisting it across restarts is follow-up work).
     */
    async readSyncStatus({ calendarId, spaceId } = {}) {
      const cal = canonicalCalendarId(calendarId);
      spaceId = canonicalSpaceIdOrAbsent(spaceId);
      // A missing row reads null (never bound, never run); a storage
      // failure throws instead of reporting a healthy-looking unbound.
      const state = await readState(cal);
      // The owning space inspects its status even with a revoked grant
      // (the read is local, no provider call) — a foreign or missing
      // space reads as unknown, the same oracle rule as requireLiveGrant.
      if (state && state.spaceId !== null && state.spaceId !== undefined && state.spaceId !== spaceId) {
        throw syncError('CALENDAR_GRANT_UNKNOWN', 404,
          `calendar "${cal}" has no grant for this space: bind it before syncing`);
      }
      const conflicts = await pendingConflicts(cal);
      const run = lastRuns.get(cal) ?? null;
      return Object.freeze({
        calendarId: cal,
        bound: !!(state && state.secretRef),
        grantStatus: (state && state.grantStatus) || 'unbound',
        spaceId: (state && state.spaceId) ?? null,
        hasSyncToken: !!(state && state.syncToken),
        lastRun: run ? { ...run } : null,
        pendingConflicts: conflicts,
      });
    },
  };

  // Every mutating run records its outcome for readSyncStatus: when it
  // ran, how many changes it decided, and the coded error when it threw.
  // The error code is already normalized by providerCall (a fixed code,
  // never provider text), so the status can expose it safely.
  for (const key of ['importFuture', 'pullIncremental', 'syncOnce', 'pushAppointment', 'pushSeries', 'pushLocalChanges']) {
    const run = api[key].bind(api);
    api[key] = async (...args) => {
      const calendarId = canonicalIdOrNull(args[0]);
      try {
        const result = await run(...args);
        if (calendarId !== null) recordRun(calendarId, tallyRun(result));
        return result;
      } catch (error) {
        if (calendarId !== null) {
          recordRun(calendarId, {
            error: typeof error?.code === 'string' && error.code !== '' ? error.code : 'CALENDAR_PROVIDER_UNAVAILABLE',
          });
        }
        throw error;
      }
    };
  }

  return api;

  function rowLinkEventId(link, calendarId) {
    // The stored Google id is scoped as `<calendarId>:<eventId>`: strip the
    // known prefix rather than splitting, so a scoped id stays exact.
    const scoped = String(link.googleEventId ?? '');
    const prefix = `${calendarId}:`;
    return scoped.startsWith(prefix) ? scoped.slice(prefix.length) : scoped;
  }
}
