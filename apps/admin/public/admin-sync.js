// @ts-check

// Stato sync (BO-F1-03, backlog:63af493dea0a): the backoffice screen behind
// reference "03 Stato sync" — the always-visible honest indicator (ok / da
// sistemare), the "da sistemare" section and the channel table with the last
// outcome per channel. A broken channel says what to do, never just that it
// is broken: every fix item names a real destination (the guided connect
// flow, the connector detail, the quality queue, or the Sincronizza ora
// button on this same screen).
//
// The screen reuses what is already live instead of duplicating it: the
// per-connection activity `packages/channels` publishes on
// GET /api/connectors/activity (counters read from the real inbox and
// dead-letter rows, never invented, never provider text), the pull behind
// "Sincronizza ora" on POST /api/connectors/sync-now, and the Italian channel
// labels of CONNECTOR_CATALOG in admin-connectors.js. This file owns no
// storage and no write of its own.
//
// Conventions follow apps/admin/public/admin-core.js: the indicator, the fix
// items, the rows and the labels are pure and DOM-free (unit-tested under
// node:test without a browser) and the renderer uses DOM APIs only —
// createElement + textContent/setAttribute — never innerHTML with data, so a
// hostile channel, account or adapter label is inert text, never markup.

import { humanReadError, isNotComposedFailure, isUnsupportedContractFailure } from './admin-core.js';
import { CLIENTI_IMPORT_ROUTE } from './admin-clienti.js';
import { ACTIVE_SPACE_KEY, settingsTabs } from './admin-shell.js';
import { CONNECTOR_CATALOG, matchAdapters } from './admin-connectors.js';
import { buildTeamRows, duplicateTeamHints } from './admin-labels.js';
import {
  CHANNEL_STATE_LABELS,
  channelConnectRoute,
  channelDirectionLine,
  channelMark,
  channelState,
  channelSynced as sharedChannelSynced,
  countedChannel,
  inboxArrived,
  NINE_CHANNELS,
  mergeProfileConnections,
} from './admin-channels-count.js';
import { bindAdminMutations } from './admin-submission.js';

/** Canonical route of this screen. */
export const SYNC_ROUTE = '#/stato-sync';

/**
 * Health verdicts the activity payload carries, in display order of worry.
 * @param {unknown} health
 */
/**
 * The tile mark of a table row: the one mark of admin-channels-count.js
 * (`channelMark`, backlog:6d0df351) — the same mark Connettori paints.
 * Stored spellings the count does not alias (`phone`, `web`, `form`)
 * read as their channel, as before.
 */
function syncMark(value) {
  const id = countedChannel(value) || value;
  if (id === 'phone') return channelMark('voice');
  if (id === 'web' || id === 'form') return channelMark('site-form');
  return channelMark(id);
}

export function healthTone(health) {
  if (health === 'down') return 'down';
  if (health === 'attention') return 'fix';
  if (health === 'idle') return 'wait';
  return 'ok';
}

/**
 * Italian label for one activity health verdict. Unknown values read as ok
 * only when the entry says so — anything else names the raw value, never a
 * calmer word.
 * @param {unknown} health
 */
export function healthLabel(health) {
  if (health === 'ok') return 'A posto';
  if (health === 'idle') return 'In attesa';
  if (health === 'attention') return 'Da sistemare';
  if (health === 'down') return 'Bloccato';
  return typeof health === 'string' && health !== '' ? health : '—';
}

/**
 * Authority badge for one health verdict. Colours name who must act, never a
 * severity (BO-F0-01): accord while everything agrees, policy while a binding
 * waits, human as soon as a person must decide, fault when a binding broke.
 * Every variant reuses the `.badge[data-authority]` pairs styles.css already
 * renders — no new colour, no literal value.
 * @param {unknown} health
 */
export function healthAuthority(health) {
  if (health === 'down') return 'fault';
  if (health === 'attention') return 'human';
  if (health === 'idle') return 'policy';
  return 'accord';
}

/**
 * Italian label for one observed direction, with the legend arrows of the
 * reference (← entra · → esce · ↔ entrambi).
 * @param {unknown} direction
 */
export function directionLabel(direction) {
  if (direction === 'in') return '← entra';
  if (direction === 'out') return '→ esce';
  if (direction === 'both') return '↔ entrambi';
  return '—';
}

/**
 * Italian label for one channel: the catalog entry when the channel is one
 * of the eight connectable ones, the raw id otherwise — never blank.
 * @param {unknown} channel
 * @param {ReadonlyArray<{ channel?: unknown, label?: unknown }>} [catalog]
 */
export function channelLabel(channel, catalog = CONNECTOR_CATALOG) {
  if (typeof channel === 'string' && channel !== '') {
    const entry = Array.isArray(catalog)
      ? catalog.find((row) => row != null && row.channel === channel)
      : undefined;
    if (entry != null && typeof entry.label === 'string' && entry.label !== '') return entry.label;
    return channel;
  }
  return 'Canale';
}

/**
 * Whether one channel id belongs to the connectable catalog: only those
 * channels have a `#/connettori/<canale>` detail with a connection flow.
 * Every other id (Google Calendar and Stripe on the fixed nine) must never
 * render a `Collega` link to the honest "Connettore sconosciuto" dead end
 * (P2 Codex su #415).
 * @param {unknown} channel
 * @param {ReadonlyArray<{ channel?: unknown }>} [catalog]
 */
export function cataloguedChannel(channel, catalog = CONNECTOR_CATALOG) {
  return typeof channel === 'string' && channel !== '' && Array.isArray(catalog)
    && catalog.some((row) => row != null && row.channel === channel);
}

/**
 * Italian relative time for one ISO instant. Unparseable instants read '—',
 * never "now": an unknown time must not pose as fresh.
 * @param {unknown} iso
 * @param {number} [nowMs]
 */
export function timeAgo(iso, nowMs = Date.now()) {
  if (typeof iso !== 'string' || iso === '') return '—';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '—';
  const deltaSec = Math.floor((nowMs - at) / 1000);
  if (deltaSec < 60) return 'adesso';
  if (deltaSec < 3600) {
    const minutes = Math.floor(deltaSec / 60);
    return minutes === 1 ? '1 minuto fa' : `${minutes} minuti fa`;
  }
  if (deltaSec < 86400) {
    const hours = Math.floor(deltaSec / 3600);
    return hours === 1 ? '1 ora fa' : `${hours} ore fa`;
  }
  const days = Math.floor(deltaSec / 86400);
  if (days === 1) return 'ieri';
  if (days < 7) return `${days} giorni fa`;
  const date = new Date(at);
  return `il ${date.getDate()} ${['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'][date.getMonth()]}`;
}

/**
 * «1 evento ricevuto», «<n> eventi ricevuti»: the count in Italian, never
 * «1 eventi» (production 08/11, the Email row and the hero subtitle).
 * @param {number} count
 */
export function eventsReceived(count) {
  return count === 1 ? '1 evento ricevuto' : `${count} eventi ricevuti`;
}

/**
 * @param {any} activity the GET /api/connectors/activity payload, possibly null.
 */
function entriesOf(activity) {
  if (activity === null || typeof activity !== 'object') return [];
  return Array.isArray(activity.connections) ? activity.connections : [];
}

/**
 * Short relative time for the hero subtitle: seconds while under a minute
 * (`22 s fa`, `adesso` just now), minutes while under an hour, then the
 * longer `timeAgo` wording.
 * @param {unknown} iso
 * @param {number} [nowMs]
 */
export function syncAgo(iso, nowMs = Date.now()) {
  if (typeof iso !== 'string' || iso === '') return '—';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '—';
  const deltaSec = Math.floor((nowMs - at) / 1000);
  if (deltaSec < 5) return 'adesso';
  if (deltaSec < 60) return `${deltaSec} s fa`;
  if (deltaSec < 3600) {
    const minutes = Math.floor(deltaSec / 60);
    return minutes === 1 ? '1 min fa' : `${minutes} min fa`;
  }
  return timeAgo(iso, nowMs);
}

/**
 * The always-visible honest indicator (BO-F6-16): the prototype hero titles
 * (`Quasi tutto sincronizzato` / `Tutto sincronizzato`, `Sincronizzazione
 * in corso` while a pull runs), with the subtitle
 * `Ultimo aggiornamento <tempo> · <n> eventi ricevuti in tutto.`
 * `<n>` sums the `received` counters the activity payload carries, which
 * are all-time tallies — the payload has no daily counter, so the label
 * stays cumulative instead of posing as "oggi" (P2 Codex su #415; a real
 * daily counter is a follow-up). Entries with no traffic keep an honest
 * fallback, never a zero posing as measured.
 * @param {any} activity
 * @param {number} [nowMs]
 * @param {{ syncing?: boolean, extraCount?: number }} [options]
 */
export function syncIndicator(activity, nowMs = Date.now(), { syncing = false, extraCount = 0 } = {}) {
  // A null payload is an unread state, never an ok one: unknown must not
  // pose as fresh. The view only calls this with a loaded payload; the
  // empty-space case below (a real object with no connections) stays ok.
  if (activity === null || typeof activity !== 'object') {
    return { tone: 'wait', title: 'Stato non letto', detail: 'Ricarica la pagina per leggere lo stato.', count: 0 };
  }
  const items = syncFixItems(activity);
  const grantCards = syncGrantCards(activity, nowMs);
  // Unresolved identity candidates need a human on this same screen, so
  // they count like the channel fix items (the purple cards below).
  const extra = Number.isSafeInteger(extraCount) && extraCount > 0 ? extraCount : 0;
  const total = items.length + grantCards.length + extra;
  const entries = entriesOf(activity);
  let lastAt = null;
  if (activity !== null && typeof activity === 'object'
    && typeof activity.lastActivityAt === 'string' && activity.lastActivityAt !== '') {
    lastAt = activity.lastActivityAt;
  }
  const received = entries.reduce((total, entry) => total
    + (entry !== null && typeof entry === 'object' ? inboxArrived(entry.inbox).received : 0), 0);
  const rows = syncChannelTable(activity, nowMs);
  // The freshest update the table itself shows when the payload carries no
  // top-level instant (the pilot omits it before the first round).
  if (lastAt === null) {
    for (const row of rows) {
      if (row.connected && typeof row.lastAt === 'string' && row.lastAt !== '' && (lastAt === null || row.lastAt > lastAt)) lastAt = row.lastAt;
    }
  }
  const tempo = syncing ? 'in corso…' : (lastAt === null ? null : syncAgo(lastAt, nowMs));
  // Voce 3a3e6eaf: with no channel linked nothing can be "all synced" —
  // the headline says so and the hero offers Collega instead of a pull.
  // Linked means an active binding, the shared count's predicate (review
  // #680 P2-2): a space whose only binding is suspended reads «0 di 9», so
  // the hero never calls it synced. It still has something to fix, so it is
  // not the empty «Collega il primo canale» either.
  const linked = rows.some((row) => row.connected);
  // The hero reads the table's own pills (production 08/11, 3a3e6eaf C9/
  // C20; C18 1a3a0ba236c0): a linked row that is not `Attivo`
  // (Importazione, `in attesa del primo evento`, Da sistemare…) means
  // not everything is synced, even with nothing to fix.
  const waiting = rows.some((row) => row.connected && row.pill !== null && row.pill.tone !== 'attivo');
  const bound = linked || rows.some((row) => row.present === true);
  const detail = !bound
    ? 'Collega il primo canale: messaggi ed eventi arriveranno qui.'
    : !linked && !syncing
      ? 'Nessun collegamento è attivo: sistemali qui sotto, finché restano fermi non arriva niente.'
      // C10: always the prototype's «<aggiornamento> · <n> eventi» line.
      : tempo === null
        ? `Nessun aggiornamento ancora · ${eventsReceived(received)} in tutto.`
        : `Ultimo aggiornamento ${tempo} · ${eventsReceived(received)} in tutto.`;
  if (syncing) {
    return { tone: 'syncing', title: 'Sincronizzazione in corso', detail, count: total };
  }
  if (!bound) {
    return { tone: 'empty', title: 'Nessun canale collegato', detail, count: total };
  }
  if (!linked) {
    return { tone: 'fix', title: 'Nessun canale attivo', detail, count: total };
  }
  // backlog:e381c48581fa: «Quasi tutto sincronizzato» (yellow) means
  // something needs a hand — a fix card or a linked row reading Da
  // sistemare. A linked row that only waits (its first event, an import
  // under way) has nothing to fix: the hero names the wait in grey, so it
  // never sits on «Niente da sistemare».
  const broken = rows.some((row) => row.connected && row.pill !== null && row.pill.tone === 'altro');
  if (total > 0 || broken) {
    return { tone: 'fix', title: 'Quasi tutto sincronizzato', detail, count: total };
  }
  if (waiting) {
    const importing = rows.some((row) => row.connected && row.pill !== null && row.pill.tone === 'importazione');
    // Voce a5fb0770: the wait names who waits, so the title never reads
    // against the counts («In attesa del primo evento» beside «1 evento
    // ricevuto» and an «Attivo» row meant another channel's wait). One
    // waiting channel reads by name, several read as a count.
    const waitingNames = rows
      .filter((row) => row.connected && row.pill !== null && row.pill.tone === 'attesa')
      .map((row) => row.label);
    const waitingTitle = waitingNames.length === 1
      ? `${waitingNames[0]} in attesa del primo evento`
      : waitingNames.length > 1
        ? `${waitingNames.length} canali in attesa del primo evento`
        : 'In attesa del primo evento';
    return { tone: 'wait', title: importing ? 'Importazione in corso' : waitingTitle, detail, count: 0 };
  }
  return { tone: 'ok', title: 'Tutto sincronizzato', detail, count: 0 };
}

/**
 * @param {any} entry one activity connection entry.
 */
function accountOf(entry) {
  const account = entry !== null && typeof entry === 'object' ? entry.account : null;
  return typeof account === 'string' && account !== '' ? account : null;
}

/**
 * @param {any} entry one activity connection entry.
 */
function lastErrorOf(entry) {
  const sync = entry !== null && typeof entry === 'object' && entry.sync !== null && typeof entry.sync === 'object'
    ? entry.sync : null;
  const code = sync !== null && typeof sync.lastErrorCode === 'string' && sync.lastErrorCode !== ''
    ? sync.lastErrorCode : null;
  const outbox = entry !== null && typeof entry === 'object' && entry.outbox !== null && typeof entry.outbox === 'object'
    ? entry.outbox : null;
  const dead = outbox !== null && Number.isSafeInteger(outbox.openDeadLetters) && outbox.openDeadLetters > 0
    ? outbox.openDeadLetters : 0;
  return { code, dead };
}

/**
 * The "da sistemare" section: one item per connection that needs a human,
 * each with a title, a detail and an action that names a real destination —
 * the guided flow, the connector detail, the quality queue or the pull button
 * on this screen. Entries that are merely waiting (idle) are not broken and
 * stay out; duplicates proposals keep living in the quality queue (BO-F1-04
 * owns that UI), linked from here, never duplicated.
 * @param {any} activity the GET /api/connectors/activity payload, possibly null.
 */
export function syncFixItems(activity) {
  const items = [];
  for (const entry of entriesOf(activity)) {
    if (entry === null || typeof entry !== 'object') continue;
    const key = typeof entry.connectionKey === 'string' && entry.connectionKey !== '' ? entry.connectionKey : null;
    if (key === null) continue;
    const label = channelLabel(entry.channel);
    const account = accountOf(entry);
    const who = account === null ? label : `${label} (${account})`;
    const status = typeof entry.status === 'string' ? entry.status : '';
    if (status === 'suspended') {
      items.push({
        key, channel: entry.channel,
        title: `${who} è sospeso`,
        detail: 'I messaggi restano fermi finché non lo riattivi.',
        action: { kind: 'route', label: 'Riattiva da Connettori', route: '#/connettori' },
      });
      continue;
    }
    if (status === 'revoked') {
      items.push({
        key, channel: entry.channel,
        title: `${who} è scollegato`,
        detail: 'Ricollega l\u2019account per far ripartire gli arrivi.',
        action: { kind: 'route', label: 'Ricollega da Connettori', route: '#/connettori' },
      });
      continue;
    }
    if (status === 'pending') {
      items.push({
        key, channel: entry.channel,
        title: `${who} aspetta di essere completato`,
        detail: 'Finisci il collegamento in tre passi: senza, niente entra.',
        action: { kind: 'route', label: 'Completa da Connettori', route: '#/connettori' },
      });
      continue;
    }
    if (status !== 'active') {
      items.push({
        key, channel: entry.channel,
        title: `${who} è in uno stato da guardare (${status === '' ? 'sconosciuto' : status})`,
        detail: 'Apri il dettaglio per capire cosa è successo.',
        action: {
          kind: 'route',
          label: `Vedi il dettaglio di ${label}`,
          route: typeof entry.channel === 'string' && entry.channel !== '' ? `#/connettori/${entry.channel}` : '#/connettori',
        },
      });
      continue;
    }
    const { code, dead } = lastErrorOf(entry);
    const inbox = entry.inbox !== null && typeof entry.inbox === 'object' ? entry.inbox : null;
    const quarantined = inbox !== null && Number.isSafeInteger(inbox.quarantined) && inbox.quarantined > 0
      ? inbox.quarantined : 0;
    if (code !== null) {
      // Sincronizza ora only where the pull exists (supervisor 08/11,
      // backlog:cf365ada15b9): an importable active binding, the same
      // predicate the table's pull keys use. Elsewhere (the pilot serves no
      // sync-now route and marks nothing importable) the card says what the
      // provider round said and leads to the detail — never a dead button.
      const reason = entry.sync !== null && typeof entry.sync === 'object'
        && typeof entry.sync.lastErrorReason === 'string' && entry.sync.lastErrorReason.trim() !== ''
        ? entry.sync.lastErrorReason.trim() : null;
      const pullable = entry.importable === true;
      items.push({
        key, channel: entry.channel,
        title: `L\u2019importazione di ${who} si è fermata.`,
        detail: pullable
          ? 'Riprova con Sincronizza ora qui sotto: riprende da dove si è fermata.'
          : reason ?? 'Apri il dettaglio per capire cosa è successo.',
        action: pullable
          ? { kind: 'sync-now', label: 'Sincronizza ora', connectionKey: key }
          : {
            kind: 'route',
            label: `Vedi il dettaglio di ${label}`,
            route: cataloguedChannel(entry.channel) ? `#/connettori/${entry.channel}` : '#/connettori',
          },
      });
    }
    if (quarantined > 0) {
      items.push({
        key: `${key}:quarantena`, channel: entry.channel,
        title: quarantined === 1
          ? `1 messaggio di ${who} aspetta una decisione`
          : `${quarantined} messaggi di ${who} aspettano una decisione`,
        detail: 'Decidili nella coda qualità: nessuno viene unito da solo.',
        action: { kind: 'route', label: 'Apri la coda qualità', route: CLIENTI_IMPORT_ROUTE },
      });
    }
    if (dead > 0) {
      items.push({
        key: `${key}:invii`, channel: entry.channel,
        title: dead === 1
          ? `1 invio di ${who} non è partito`
          : `${dead} invii di ${who} non sono partiti`,
        detail: 'Apri il dettaglio per leggere l\u2019ultimo errore e riprovare.',
        action: {
          kind: 'route',
          label: `Vedi il dettaglio di ${label}`,
          route: typeof entry.channel === 'string' && entry.channel !== '' ? `#/connettori/${entry.channel}` : '#/connettori',
        },
      });
    }
  }
  return items;
}

/**
 * One table row per connection, in the payload order (sorted by connection
 * key server-side, so two reads agree). "Ultimo esito" is the freshest
 * movement the payload saw for that channel — the latest arrival wins over
 * an older failed send, an older failure over silence — with its instant;
 * '—' before any traffic, never a guess.
 * @param {any} activity the GET /api/connectors/activity payload, possibly null.
 */
export function syncChannelRows(activity) {
  const rows = [];
  for (const entry of entriesOf(activity)) {
    if (entry === null || typeof entry !== 'object') continue;
    const key = typeof entry.connectionKey === 'string' && entry.connectionKey !== '' ? entry.connectionKey : null;
    if (key === null) continue;
    const inbox = entry.inbox !== null && typeof entry.inbox === 'object' ? entry.inbox : null;
    const outbox = entry.outbox !== null && typeof entry.outbox === 'object' ? entry.outbox : null;
    // Backlog 8d976add: the arrived tally folds the deployment's
    // poll-pulled events in (a pulled arrival is an arrival, like a
    // received one, for the freshest-movement precedence below).
    const arrived = inboxArrived(inbox);
    const receivedAt = arrived.lastAt;
    const failedAt = outbox !== null && typeof outbox.lastFailedAt === 'string' && outbox.lastFailedAt !== ''
      ? outbox.lastFailedAt : null;
    const received = arrived.received;
    const quarantined = inbox !== null && Number.isSafeInteger(inbox.quarantined) ? inbox.quarantined : 0;
    const dead = outbox !== null && Number.isSafeInteger(outbox.openDeadLetters) ? outbox.openDeadLetters : 0;
    const health = typeof entry.health === 'string' ? entry.health : 'idle';
    rows.push({
      key,
      channel: typeof entry.channel === 'string' ? entry.channel : '',
      label: channelLabel(entry.channel),
      account: accountOf(entry) ?? '—',
      direction: directionLabel(entry.direction),
      last:
        receivedAt !== null && (failedAt === null || receivedAt >= failedAt)
          ? { kind: 'arrivo', at: receivedAt }
          : failedAt !== null
            ? { kind: 'invio fallito', at: failedAt }
            : null,
      received,
      quarantined,
      deadLetters: dead,
      health,
      canSyncNow: entry.importable === true && entry.status === 'active',
    });
  }
  return rows;
}

/**
 * The prototype's nine fixed channels (BO-F6-16, fetta 2): the rows the
 * `Canali` card always lists, whatever the space connected. `sms` is
 * connectable in the catalog but outside the prototype's nine: a connected
 * sms binding still renders, appended after the nine, never in their place.
 * Directions are the prototype's fixed row lines: `← in entrata` only where
 * the adapter matrix refuses outbound (TikTok) or the channel only ever
 * delivers (site forms); `↔ pagamenti e link` for Stripe; `↔ bidirezionale`
 * everywhere else (DECISION to be confirmed: the mapping is presentation,
 * the binding state stays in the activity payload).
 */
export const SYNC_CHANNELS = NINE_CHANNELS;

/**
 * The activity payload with the profile links merged in as connections
 * (backlog:cf365ada15b9): the shared count reads Gmail and Calendar from
 * GET /api/profile on Oggi, so Stato sync must see them too, or the two
 * screens print two numbers for one space. The pilot already merges them
 * server-side; a channel that has an active row keeps that row alone.
 * @param {any} activity the GET /api/connectors/activity payload, possibly null.
 * @param {unknown} [profile] the /api/profile payload, null when unreadable
 */
export function withProfileConnections(activity, profile = null) {
  if (activity === null || typeof activity !== 'object') return activity;
  const entries = entriesOf(activity);
  const merged = mergeProfileConnections(entries, profile);
  return merged.length === entries.length ? activity : { ...activity, connections: merged };
}

/**
 * Where an unlinked fixed row connects, or null when nothing here can
 * connect it (backlog:cf365ada15b9). A catalogued channel opens its guided
 * flow; Google Calendar opens Profilo when the profile offers the Google
 * connector (that is where its Collega lives); Stripe has no connect
 * screen, so it reads `Non ancora disponibile` with no Collega to nowhere.
 * @param {string} channel
 * @param {unknown} [profile]
 * @param {unknown} [adapters] the schema's composed channel adapters, null when unread
 */
export function syncConnectRoute(channel, profile = null, adapters = null) {
  const guided = CONNECTOR_CATALOG.map((entry) => entry.channel);
  if (!Array.isArray(adapters)) return channelConnectRoute(channel, { guided, profile });
  // backlog:e381c48581fa: with the schema's adapters read, the route is the
  // shared `channelState` answer, the one Connettori shows: a channel no
  // adapter serves and Profilo cannot connect offers no Collega here
  // either (TikTok, Telefono, Form read «Non ancora disponibile» there).
  const shared = channelState(channel, {
    rows: [],
    profile,
    adapters: matchAdapters(channel, adapters),
    guided,
  });
  return shared.state === 'da-collegare' ? shared.connectRoute : null;
}

/** Days before expiry that light the `Permesso in scadenza` pill and card. */
export const SYNC_GRANT_EXPIRING_DAYS = 7;

/**
 * Whole days from now until one ISO instant. Past instants read 0 or less,
 * never a negative countdown.
 * @param {unknown} iso
 * @param {number} [nowMs]
 */
export function grantDaysLeft(iso, nowMs = Date.now()) {
  if (typeof iso !== 'string' || iso === '') return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.floor((at - nowMs) / 86400000);
}

/**
 * Whether one stated grant expiry counts as expiring: known, and within
 * the pill window (past expiries count — an expired grant needs the same
 * renewal, louder).
 * @param {unknown} iso
 * @param {number} [nowMs]
 */
export function grantExpiring(iso, nowMs = Date.now()) {
  const days = grantDaysLeft(iso, nowMs);
  return days !== null && days <= SYNC_GRANT_EXPIRING_DAYS;
}

/**
 * The pill of one table row, in the spec's words (C20: `Attivo`,
 * `Permesso in scadenza`, `Importazione`). A calm active row that never
 * moved anything yet — no update instant and zero events (C18, backlog
 * 1a3a0ba236c0) — reads `in attesa del primo evento`, never `Attivo`:
 * production 08/11 read `Attivo` there and the hero called it synced. A
 * binding that really broke (`attention`, `down`) is a state the spec
 * does not list: the closest honest word is `Da sistemare`, the name of
 * the section that says what to do about it. `Attivo` (and
 * `Importazione`) need an active binding (review #692): a suspended,
 * pending or revoked binding reads `Da sistemare` whatever its health
 * says.
/**
 * The one synced rule both views share (backlog:9790f4df7a93): a channel
 * counts as synchronized only with an active binding behind it AND a first
 * event already received. Recency alone lies — a quiet poll, a failed send
 * or a reset counter stamps a fresh update instant with zero events (Mac
 * 18/11: «0 eventi ricevuti · Attivo» beside «aggiornato 1 min fa»), so
 * only a counted event syncs: `lastAt` stays accepted in the input so
 * callers keep passing what they have, but it is intentionally not
 * consulted. A linked binding with zero events (the Stato sync «0 eventi»
 * case) is «in attesa del primo evento», never «sincronizzato». The
 * scheda's «Identità collegate» claims «↔ sincronizzato» only on observed
 * two-way traffic through a linked channel with a first event received
 * (`identitySyncText` in admin-channels-count.js), never on recency; the
 * Stato sync pill and hero below read this rule through `channelPill`.
 * @param {{ linked?: unknown, received?: unknown, lastAt?: unknown }} [input]
 */
export function channelSynced(input = {}) {
  // The single source lives in admin-channels-count.js so the scheda reads
  // the same rule; this export stays for the existing import path.
  return sharedChannelSynced(input);
}

/**
 * @param {{ expiringAt: string | null, importing: boolean, worst: string, lastAt: string | null, received: number }} agg
 * @param {number} nowMs
 * @param {boolean} hasActive whether one binding of the row is active
 */
function channelPill(agg, nowMs, hasActive) {
  if (!hasActive) return { text: 'Da sistemare', tone: 'altro' };
  if (agg.expiringAt !== null && grantExpiring(agg.expiringAt, nowMs)) return { text: 'Permesso in scadenza', tone: 'permesso' };
  const calm = agg.worst === 'ok' || agg.worst === 'idle';
  if (agg.importing && calm) return { text: 'Importazione', tone: 'importazione' };
  // backlog:9790f4df7a93: the shared synced rule — a calm linked row with
  // no first event yet waits, never `Attivo`.
  if (calm && !channelSynced({ linked: true, received: agg.received, lastAt: agg.lastAt })) {
    return { text: 'in attesa del primo evento', tone: 'attesa' };
  }
  if (calm) return { text: 'Attivo', tone: 'attivo' };
  return { text: 'Da sistemare', tone: 'altro' };
}

/**
 * One aggregated channel row for the fixed nine-row card. Several bindings
 * of one channel aggregate honestly: events sum, the update is the latest
 * instant seen, the health is the worst verdict, expiry is the soonest
 * stated one, and every syncable binding stays pullable. Channels outside
 * the nine render after them with the catalog label, never in their place.
 * @param {any} activity the GET /api/connectors/activity payload, possibly null.
 * @param {number} [nowMs]
 * @param {{ profile?: unknown, adapters?: unknown }} [options] profile and composed adapters for the Collega routes
 */
export function syncChannelTable(activity, nowMs = Date.now(), { profile = null, adapters = null } = {}) {
  const entries = entriesOf(activity);
  const byChannel = new Map();
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    // Grouped under the counted id, like the shared count (a stored
    // `google-calendar` row is the Google Calendar row).
    const channel = countedChannel(entry.channel);
    if (channel === '') continue;
    if (!byChannel.has(channel)) byChannel.set(channel, []);
    byChannel.get(channel).push(entry);
  }
  const rank = { down: 0, attention: 1, idle: 2, ok: 3 };
  const aggregate = (channel, list) => {
    let received = 0;
    let lastAt = null;
    let worst = 'ok';
    let expiringAt = null;
    let importing = false;
    const keys = [];
    for (const entry of list) {
      // Backlog 8d976add: one arrived tally per entry (inbox plus the
      // deployment's poll-pulled events), like `syncChannelRows` above.
      const arrived = inboxArrived(entry !== null && typeof entry === 'object' ? entry.inbox : null);
      received += arrived.received;
      for (const at of [arrived.lastAt,
        entry.outbox !== null && typeof entry.outbox === 'object' ? entry.outbox.lastFailedAt : null]) {
        if (typeof at === 'string' && at !== '' && (lastAt === null || at > lastAt)) lastAt = at;
      }
      const health = typeof entry.health === 'string' ? entry.health : 'idle';
      if ((rank[health] ?? 2) < (rank[worst] ?? 3)) worst = health;
      if (entry.status === 'active' && typeof entry.grantExpiresAt === 'string' && entry.grantExpiresAt !== ''
        && (expiringAt === null || entry.grantExpiresAt < expiringAt)) expiringAt = entry.grantExpiresAt;
      const sync = entry.sync !== null && typeof entry.sync === 'object' ? entry.sync : null;
      if (sync !== null && sync.status === 'running') importing = true;
      if (entry.importable === true && entry.status === 'active'
        && typeof entry.connectionKey === 'string' && entry.connectionKey !== '') keys.push(entry.connectionKey);
    }
    return { channel, list, received, lastAt, worst, expiringAt, importing, keys };
  };
  const rows = SYNC_CHANNELS.map((fixed) => {
    const agg = aggregate(fixed.id, byChannel.get(fixed.id) ?? []);
    // Connected means an active binding, the shared count's predicate
    // (review #680 P2-2): a suspended or pending row keeps its pill so the
    // problem stays visible, but it is not «collegato» and lights no hero.
    const present = agg.list.length > 0;
    const connected = agg.list.some((entry) => entry.status === 'active');
    // A blocked binding never poses as importing: the expiry and the
    // running import read only on bindings that are otherwise calm.
    const pill = present ? channelPill(agg, nowMs, connected) : null;
    // Google Calendar and Stripe have no catalog entry and no detail flow:
    // their rows never route to the "Connettore sconosciuto" dead end
    // (P2 Codex su #415).
    const catalogued = cataloguedChannel(fixed.id);
    return {
      channel: fixed.id,
      label: fixed.name,
      mark: fixed.mark,
      direction: fixed.direction,
      present,
      connected,
      received: agg.received,
      lastAt: agg.lastAt,
      pill,
      keys: agg.keys,
      catalogued,
      detailRoute: catalogued ? `#/connettori/${fixed.id}` : '#/connettori',
      connectRoute: syncConnectRoute(fixed.id, profile, adapters),
    };
  });
  for (const [channel, list] of byChannel) {
    if (SYNC_CHANNELS.some((fixed) => fixed.id === channel)) continue;
    const agg = aggregate(channel, list);
    const pill = channelPill(agg, nowMs, list.some((entry) => entry.status === 'active'));
    const extraCatalogued = cataloguedChannel(channel);
    rows.push({
      channel,
      label: channelLabel(channel),
      mark: syncMark(channel),
      // The fixed line of admin-channels-count.js (backlog:6d0df351),
      // the same line Connettori paints — never the payload's wording.
      direction: channelDirectionLine(channel),
      present: true,
      connected: list.some((entry) => entry.status === 'active'),
      received: agg.received,
      lastAt: agg.lastAt,
      pill,
      keys: agg.keys,
      catalogued: extraCatalogued,
      detailRoute: extraCatalogued ? `#/connettori/${channel}` : '#/connettori',
      connectRoute: syncConnectRoute(channel, profile, adapters),
    });
  }
  // The catalog channels outside the fixed nine (Telegram, SMS) read here
  // too, with the same state Connettori shows: an unlinked Telegram no
  // longer hides while Connettori invites it. Like the Stripe row, a
  // channel nothing here can connect reads `Non ancora disponibile` with
  // no Collega; its Collega appears through the same shared state as
  // every other row. These rows never widen the shared count's universe
  // (review #680 P2-3): only a linked outsider does — but the card headline
  // counts the rows it shows (backlog:6d0df351).
  for (const entry of CONNECTOR_CATALOG) {
    const channel = entry != null ? entry.channel : '';
    if (typeof channel !== 'string' || channel === '') continue;
    if (SYNC_CHANNELS.some((fixed) => fixed.id === channel)) continue;
    if (byChannel.has(channel)) continue;
    rows.push({
      channel,
      label: channelLabel(channel),
      mark: syncMark(channel),
      direction: channelDirectionLine(channel),
      present: false,
      connected: false,
      received: 0,
      lastAt: null,
      pill: null,
      keys: [],
      catalogued: true,
      detailRoute: `#/connettori/${channel}`,
      connectRoute: syncConnectRoute(channel, profile, adapters),
    });
  }
  return rows;
}

/** @param {Array<{ connected: boolean }>} rows the rows of the Canali table */
export function syncChannelCount(rows) {
  return { connected: rows.filter((row) => row.connected).length, total: rows.length };
}

/**
 * The yellow permission cards (BO-F6-16, fetta 3): one per active binding
 * whose provider-stated grant expires within the pill window, soonest first.
 * The renewal itself happens where the guided flow lives (the connector
 * detail the action names): the flow records `renew-connection-grant` with
 * the provider-stated expiry, which this card can never invent. Prototype
 * wording: Instagram keeps its DM line, every other channel renews "i nuovi
 * arrivi" (DECISION to be confirmed).
 * @param {any} activity the GET /api/connectors/activity payload, possibly null.
 * @param {number} [nowMs]
 */
/**
 * The human words for one stated grant expiry (`è scaduto`, `scade oggi`,
 * `scade domani`, `scade tra <n> giorni`), shared by the Stato sync yellow
 * card and the connector detail renewal section so both name the same
 * deadline. Unparseable instants read `con scadenza sconosciuta`, never a
 * guess.
 * @param {unknown} iso
 * @param {number} [nowMs]
 */
export function grantExpiryWording(iso, nowMs = Date.now()) {
  if (typeof iso !== 'string' || iso === '') return 'con scadenza sconosciuta';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return 'con scadenza sconosciuta';
  const diffMs = at - nowMs;
  if (diffMs <= 0) return 'è scaduto';
  if (diffMs < 86400000) return 'scade oggi';
  const days = grantDaysLeft(iso, nowMs);
  if (days === 1) return 'scade domani';
  return `scade tra ${days} giorni`;
}

export function syncGrantCards(activity, nowMs = Date.now()) {
  const cards = [];
  for (const entry of entriesOf(activity)) {
    if (entry === null || typeof entry !== 'object') continue;
    if (entry.status !== 'active') continue;
    if (typeof entry.grantExpiresAt !== 'string' || entry.grantExpiresAt === '') continue;
    if (!grantExpiring(entry.grantExpiresAt, nowMs)) continue;
    const channel = typeof entry.channel === 'string' && entry.channel !== '' ? entry.channel : null;
    const fixed = channel !== null ? SYNC_CHANNELS.find((row) => row.id === channel) : undefined;
    const label = fixed !== undefined ? fixed.name : channelLabel(channel);
    const when = grantExpiryWording(entry.grantExpiresAt, nowMs);
    cards.push({
      key: typeof entry.connectionKey === 'string' && entry.connectionKey !== '' ? entry.connectionKey : label,
      channel,
      label,
      title: when === 'è scaduto' ? `Il permesso di ${label} è scaduto` : `Il permesso di ${label} ${when}`,
      detail: channel === 'instagram'
        ? 'Rinnovalo ora per continuare a ricevere i DM nelle schede clienti.'
        : 'Rinnovalo ora per non perdere i nuovi arrivi nelle schede clienti.',
      // Only catalogued channels have a detail with a renewal flow: any
      // other binding routes to the list, never to the honest
      // "Connettore sconosciuto" dead end (P2 Codex su #415). The card
      // names its own binding (backlog:3a3e6eaf), so the detail renews
      // this row even when several active bindings share the channel.
      route: channel !== null && cataloguedChannel(channel)
        ? (typeof entry.connectionKey === 'string' && entry.connectionKey !== ''
          ? `#/connettori/${channel}?binding=${encodeURIComponent(entry.connectionKey)}`
          : `#/connettori/${channel}`)
        : '#/connettori',
      expiresAt: entry.grantExpiresAt,
    });
  }
  cards.sort((left, right) => (left.expiresAt < right.expiresAt ? -1 : left.expiresAt > right.expiresAt ? 1 : 0));
  return cards;
}

/**
 * The purple identity cards (BO-F6-16, fetta 4): one per unresolved
 * duplicate candidate, oldest detection first. Titles name the people
 * involved — record labels, never rule ids or evidence codes. Nothing
 * merges here: `Sì, tienili entrambi` dismisses through the existing
 * `dismiss-duplicate-candidate` record action (the click is recorded as the
 * reason, with the operator's identity), `Decido io` opens the quality
 * queue where the link happens.
 * @param {unknown} candidates rows of GET /api/modules/duplicate-candidate/records, possibly null.
 */
export function syncIdentityCards(candidates) {
  const rows = Array.isArray(candidates) ? candidates : [];
  const cards = [];
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue;
    if (row.status !== 'unresolved') continue;
    const id = typeof row.id === 'string' && row.id !== '' ? row.id : null;
    if (id === null) continue;
    const left = typeof row.leftLabel === 'string' && row.leftLabel.trim() !== ''
      ? row.leftLabel.trim() : (typeof row.leftId === 'string' && row.leftId !== '' ? row.leftId : null);
    const right = typeof row.rightLabel === 'string' && row.rightLabel.trim() !== ''
      ? row.rightLabel.trim() : (typeof row.rightId === 'string' && row.rightId !== '' ? row.rightId : null);
    const title = left !== null && right !== null
      ? (left.toLowerCase() === right.toLowerCase()
        ? `${left} potrebbe avere due schede`
        : `${left} e ${right} potrebbero essere la stessa persona`)
      : left !== null || right !== null
        ? `${left ?? right} potrebbe avere una seconda scheda`
        : 'Due schede potrebbero essere la stessa persona';
    cards.push({ id, title });
  }
  return cards;
}

/**
 * backlog:6563edf41aab — the team duplicates the Impostazioni badge counts
 * as cards the Stato sync list can show: one card per colliding painted
 * name, from the same roster rows through the same hints Spazi e accessi
 * paints. The card names the duplicate («Doppione nel team») and routes to
 * Spazi e accessi, where the honest warning lives — it never merges or
 * removes anything itself. A shapeless roster reads as no cards.
 * @param {unknown} members the `GET /api/spine/memberships` items
 */
export function syncTeamCards(members) {
  const rows = buildTeamRows(Array.isArray(members) ? members : []);
  return duplicateTeamHints(rows).map((hint) => ({
    title: `Doppione nel team: «${hint.name}»`,
    detail: hint.text,
    route: '#/spazi-accessi',
  }));
}

/**
 * Rome clock for the live feed (`hh:mm:ss`, never UTC, never ISO).
 * Unparseable instants read '—', never "now".
 * @param {unknown} iso
 */
const SYNC_FEED_CLOCK = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
export function feedClockTime(iso) {
  if (typeof iso !== 'string' || iso === '') return '—';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '—';
  return SYNC_FEED_CLOCK.format(new Date(at));
}

/**
 * Italian text for one feed event. The feed carries no subject, no payload,
 * no provider wording and no error code — only the effect the inbox
 * recorded. `code` stays in the signature because callers pass the row
 * through, but it never renders (backlog:9da124e5).
 * @param {unknown} kind
 * @param {unknown} code
 */
export function feedKindLabel(kind, code) {
  void code;
  if (kind === 'dead-letter') {
    return 'invio fermo';
  }
  if (kind === 'applied') return 'registrato';
  if (kind === 'quarantined') return 'in attesa di decisione';
  if (kind === 'ignored') return 'ignorato';
  if (kind === 'duplicate') return 'doppione';
  if (kind === 'pending') return 'in attesa';
  return typeof kind === 'string' && kind !== '' ? kind : 'evento';
}

/**
 * The "in tempo reale" feed, newest first as the payload delivers it.
 * @param {any} activity the GET /api/connectors/activity payload, possibly null.
 */
export function syncFeedItems(activity) {
  if (activity === null || typeof activity !== 'object') return [];
  if (!Array.isArray(activity.feed)) return [];
  const items = [];
  for (const row of activity.feed) {
    if (row === null || typeof row !== 'object') continue;
    const at = typeof row.at === 'string' && row.at !== '' ? row.at : null;
    if (at === null) continue;
    // The prototype's `↔ entrambi` and `✦` markers have no source in the
    // channels-only feed (only arrivals and failed sends exist here): they
    // arrive with the multi-package union (interactions, appointments,
    // work), which is a follow-up, not invented arrows.
    const arrow = row.direction === 'out' ? '→' : row.direction === 'in' ? '←' : '·';
    items.push({
      at,
      clock: feedClockTime(at),
      arrow,
      channel: channelLabel(row.channel),
      text: feedKindLabel(row.kind, row.code),
    });
  }
  return items;
}

/**
 * The note under «In tempo reale» when the feed has no row. It reads the
 * same channel rows as the Canali table (backlog:f0063dc7b75f): with a
 * channel updated, it never denies activity the page shows («agg. 4 min fa»
 * beside «Nessuna attività sincronizzata oggi», Mac 18/11).
 * @param {Array<{ lastAt?: string | null, label?: string }>} rows the syncChannelTable rows
 */
export function syncFeedEmptyNote(rows, nowMs = Date.now()) {
  let best = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row === null || typeof row !== 'object') continue;
    if (typeof row.lastAt !== 'string' || row.lastAt === '') continue;
    if (best === null || row.lastAt > best.lastAt) best = row;
  }
  if (best === null) return 'Nessuna attività sincronizzata oggi.';
  const ago = syncAgo(best.lastAt, nowMs);
  if (ago === null || ago === '—') return 'Nessuna attività sincronizzata oggi.';
  return `Nessun evento nel feed. Ultimo aggiornamento: ${best.label} ${ago === 'adesso' ? 'ora' : ago}.`;
}

import { el, uiBusy, uiChannelState, uiConnect } from './admin-ui.js'; // BO-F6-02: the single component library.

/** Stato sync readings → the shared channel-state tones (backlog:8618ad3f72db). */
const SYNC_PILL_TONES = Object.freeze({ attivo: 'ok', permesso: 'warn', importazione: 'data', attesa: 'data', altro: 'human' });

function errorOf(error) {
  return humanReadError(error, { failed: 'La richiesta non è riuscita. Riprova più tardi.' });

}

/**
 * A view controller for the Stato sync screen. Injecting `doc`, `mount`,
 * `client`, `storage` and `navigate` keeps it testable without a browser.
 * `spaceId` names the live space (the session's space under a mount, the
 * same input every other space-scoped view takes); it wins over the stored
 * pick, and the stored pick still applies without it, so local development
 * reads exactly as today.
 * @param {{ doc: any, mount: any, client: { request: (path: string, options?: object) => Promise<any> }, navigate?: (hash: string) => void, storage?: any, spaceId?: () => string | null, role?: () => string | null, toast?: (message: string, isError?: boolean) => void, submissions?: any }} deps
 */
export function createSyncView(deps) {
  const { doc, mount, navigate } = deps;
  // POSTs go through the submission controller with idempotency, like every
  // other admin view: the shared module client refuses a raw mutation without
  // an Idempotency-Key, so pulling through it directly would throw on the
  // real code path. GETs stay on the raw client.
  const { client } = bindAdminMutations(deps.client, deps);
  const toast = deps.toast ?? (() => {});
  const storage = deps.storage ?? null;
  const go = typeof navigate === 'function' ? navigate : () => {};

  const readSpace = () => {
    // The live session space wins (the badge counts it the same way in
    // admin-shell resolveBadgeSpaceId): under a space mount the stored
    // local pick is empty — or another identity's — and reading only it
    // leaves the current space's screen asking to choose one.
    try {
      const live = typeof deps.spaceId === 'function' ? deps.spaceId() : null;
      if (typeof live === 'string' && live !== '') return live;
    } catch {
      // A broken live reader never breaks the resolution: storage still
      // applies below, like a caller that passed nothing.
    }
    try {
      const stored = storage !== null ? storage.getItem(ACTIVE_SPACE_KEY) : null;
      return typeof stored === 'string' ? stored : '';
    } catch {
      return '';
    }
  };

  const state = {
    spaceId: readSpace(),
    channelsReady: false,
    /** @type {Array<any> | null} the schema's composed channel adapters */ adapters: null,
    /** @type {any} */ activity: null,
    /** @type {any} */ profile: null,
    /** @type {Array<any>} */ candidates: [],
    candidatesError: /** @type {string | null} */ (null),
    /** @type {Array<any>} */ teamMembers: [],
    teamError: /** @type {string | null} */ (null),
    loaded: false,
    loadError: null,
    /** @type {Set<string>} */ syncing: new Set(),
    syncingAll: false,
  };

  // The observer role watches without touching: every write control on
  // this screen (global and per-channel pulls, grant renewal, keep-both)
  // hides for observers, with one honest line saying so. Unknown or absent
  // roles keep the writer behavior local development always had.
  function readOnly() {
    try {
      return typeof deps.role === 'function' && deps.role() === 'observer';
    } catch {
      return false;
    }
  }

  // Only the latest load writes the state: a slower, older one never
  // repaints over a newer answer.
  let loadGeneration = 0;

  /**
   * Every read starts at once (production 08/11: the space sat on «Carico
   * Stato sync…» about 12 s while schema, activity, profile and candidates
   * went one after the other). Each read is fail-soft on its own; the
   * screen paints (`onMinimum`) as soon as schema and activity are in, and
   * the profile and the identity candidates complete it when they land.
   * @param {() => void} [onMinimum]
   */
  async function load(onMinimum) {
    const generation = ++loadGeneration;
    const current = () => generation === loadGeneration;
    try {
      state.spaceId = readSpace();
    } catch {
      state.spaceId = '';
    }
    state.loaded = false;
    state.loadError = null;
    state.activity = null;
    state.profile = null;
    state.candidates = [];
    state.candidatesError = null;
    state.teamMembers = [];
    state.teamError = null;
    const space = state.spaceId.trim();
    /** @param {Promise<any>} promise */
    const settle = (promise) => promise.then((value) => ({ ok: true, value, error: null }), (error) => ({ ok: false, value: null, error }));
    const ask = (path) => settle(Promise.resolve().then(() => client.request(path)));
    const schemaRead = ask('/api/schema');
    const activityRead = space === '' ? null : ask(`/api/connectors/activity?spaceId=${encodeURIComponent(space)}`);
    // The profile links (Gmail, Calendar, Meta) through the same
    // GET /api/profile read Oggi and Profilo use (backlog:cf365ada15b9):
    // the shared count needs them on both screens, and Google Calendar's
    // Collega exists only where the profile offers it. Fail-soft: an
    // unreadable profile adds nothing and offers nothing.
    const profileRead = space === '' ? null : ask('/api/profile');
    // Unresolved identity candidates for the purple cards: the same
    // records endpoint the shell badge counts (MEM_ACC_REUSE), narrowed to
    // the unresolved rows on the server — a resolved history beyond the
    // page bound must never hide an outstanding decision. The cards still
    // ignore anything but unresolved, so an unfiltered answer stays safe.
    const candidatesRead = space === '' ? null : ask('/api/modules/duplicate-candidate/records?filter.status=unresolved&limit=100');
    // backlog:6563edf41aab: the same team roster the Impostazioni badge
    // counts — the team is one per organization, so it reads from its own
    // endpoint, fail-soft like the candidates above.
    const teamRead = space === '' ? null : ask('/api/spine/memberships');
    const schema = await schemaRead;
    if (!current()) return;
    if (!schema.ok) {
      state.loadError = errorOf(schema.error);
      return;
    }
    const meta = schema.value?.domains?.channels?.metadata ?? schema.value?.domains?.channels;
    // Any composed channels domain reads the activity: the shared hosting
    // composes the read-only «Reader Channels» domain, which carries no
    // channelsContract, and the screen used to answer «non composti» there
    // with Gmail and Calendar connected (production, 04/11).
    state.channelsReady = Boolean(meta);
    // The composed adapters, read like Connettori reads them: the Collega
    // of a row follows the same shared state (backlog:e381c48581fa).
    state.adapters = Array.isArray(meta?.adapters) ? meta.adapters : [];
    if (!state.channelsReady || activityRead === null) return;
    const activity = await activityRead;
    if (!current()) return;
    if (!activity.ok) {
      state.loadError = errorOf(activity.error);
      return;
    }
    state.activity = activity.value;
    state.loaded = true;
    if (typeof onMinimum === 'function') onMinimum();
    const [profile, candidates, team] = await Promise.all([profileRead, candidatesRead, teamRead]);
    if (!current()) return;
    state.profile = profile !== null && profile.ok && profile.value !== null && typeof profile.value === 'object'
      ? profile.value : null;
    if (candidates !== null && candidates.ok) {
      state.candidates = Array.isArray(candidates.value?.items) ? candidates.value.items : [];
      state.candidatesError = null;
    } else if (candidates !== null) {
      const error = candidates.error;
      state.candidates = [];
      // An uncomposed module (or an older Admin) is an expected absence,
      // not a fault: zero cards, silent. A failed read is a distinct state:
      // the screen must not claim everything is fixed while the identity
      // decisions were never read. The technical cause goes only to the
      // log (AGENTS.md): error name or code with the workspace id, never
      // the message or personal data.
      if (isNotComposedFailure(error) || isUnsupportedContractFailure(error)) {
        state.candidatesError = null;
      } else {
        state.candidatesError = 'Le decisioni sulle doppie schede non si sono potute leggere. Riprova più tardi.';
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(
            'bo-sync candidates unreadable:',
            error instanceof Error ? error.name : (error?.code ?? 'unknown'),
            `spaceId=${state.spaceId}`,
          );
        }
      }
    }
    if (team !== null && team.ok) {
      state.teamMembers = Array.isArray(team.value?.items) ? team.value.items : [];
      state.teamError = null;
    } else if (team !== null) {
      const error = team.error;
      state.teamMembers = [];
      // Like the candidates: an uncomposed spine is an expected absence,
      // not a fault — zero cards, silent. A failed read is a distinct
      // state: the screen must not claim everything is fixed while the
      // team roster was never read. Only the error name or code plus the
      // workspace id reach the log, never the message or personal data.
      if (isNotComposedFailure(error) || isUnsupportedContractFailure(error)) {
        state.teamError = null;
      } else {
        state.teamError = 'Il team non si è potuto leggere. Riprova più tardi.';
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(
            'bo-sync team unreadable:',
            error instanceof Error ? error.name : (error?.code ?? 'unknown'),
            `spaceId=${state.spaceId}`,
          );
        }
      }
    }
  }

  function renderNote(text, cls = 'bo-sync-note', { retry = false } = {}) {
    // BO-F6-16: the Impostazioni tabs are chrome, not data — they stay on
    // screen in every state, with no badge while nothing is counted.
    mount.appendChild(settingsTabs(doc, { activeId: 'stato-sync', fixCount: null, navigate: go }));
    mount.appendChild(el(doc, 'p', 'bo-kicker', 'Backoffice'));
    mount.appendChild(el(doc, 'h2', undefined, 'Stato sync'));
    mount.appendChild(el(doc, 'p', cls, text));
    if (retry) {
      const button = el(doc, 'button', 'bo-sync-fix-action', 'Riprova');
      button.setAttribute('type', 'button');
      button.setAttribute('data-action', 'retry');
      button.addEventListener('click', () => {
        render();
        void renderView();
      });
      mount.appendChild(button);
    }
  }

  async function renderView() {
    // Paint as soon as the minimum is in, then once more with the rest.
    await load(() => render());
    if (state.loadError !== null) toast(state.loadError, true);
    render();
  }

  // The prototype hero (BO-F6-16): eyebrow, pulsing dot, big title, fresh
  // subtitle and the global pull on the right (full-width on a phone).
  // While a pull runs the dot turns blue, the button reads `Sincronizzo…`
  // with a spinner and ignores clicks, and the subtitle reads `in corso…`;
  // afterwards the previous title returns.
  function renderHero(box, activity) {
    const syncing = state.syncingAll || state.syncing.size > 0;
    const extraCount = syncIdentityCards(state.candidates).length + syncTeamCards(state.teamMembers).length;
    const indicator = syncIndicator(activity, Date.now(), { syncing, extraCount });
    box.appendChild(settingsTabs(doc, { activeId: 'stato-sync', fixCount: indicator.count, navigate: go }));
    box.appendChild(el(doc, 'p', 'bo-kicker', 'Stato sync'));
    const hero = el(doc, 'div', 'bo-sync-hero');
    const main = el(doc, 'div', 'bo-sync-hero-main');
    const head = el(doc, 'div', 'bo-sync-hero-head');
    const dot = el(doc, 'span', `bo-sync-hero-dot bo-sync-hero-dot-${indicator.tone}`);
    dot.setAttribute('aria-hidden', 'true');
    head.appendChild(dot);
    head.appendChild(el(doc, 'h1', 'bo-sync-hero-title', indicator.title));
    main.appendChild(head);
    main.appendChild(el(doc, 'p', 'bo-sync-hero-sub', indicator.detail));
    hero.appendChild(main);
    const action = indicator.tone === 'empty' ? renderHeroConnect() : renderHeroPull(activity, syncing);
    if (action !== null) hero.appendChild(action);
    box.appendChild(hero);
    if (readOnly()) {
      box.appendChild(el(doc, 'p', 'bo-sync-note', 'Sola lettura (Osservatore): i pulsanti di azione sono nascosti.'));
    }
  }

  // The global pull: every syncable connection through the same
  // `sync-now-channel` path as the per-row buttons (no new backend), one
  // toast at the end, a second click ignored while it runs.
  function renderHeroPull(activity, syncing) {
    const keys = syncChannelTable(activity).flatMap((row) => row.keys);
    // Nothing importable, nothing to pull (production 08/11, 3a3e6eaf C11:
    // in Presti the button stayed disabled with no reason): no action
    // possible, so no button — never a dead control.
    if (keys.length === 0 && !syncing) return null;
    const button = el(
      doc,
      'button',
      'bo-sync-hero-pull',
      syncing ? 'Sincronizzo…' : 'Sincronizza ora',
    );
    button.setAttribute('type', 'button');
    button.setAttribute('data-action', 'sync-all');
    if (syncing) {
      const spin = el(doc, 'span', 'bo-sync-spin');
      spin.setAttribute('aria-hidden', 'true');
      button.appendChild(spin);
    }
    // Observers never pull: the control hides for them instead of showing
    // disabled, so the read-only screen carries no dead button.
    if (readOnly()) {
      button.setAttribute('hidden', '');
      button.setAttribute('aria-hidden', 'true');
      return button;
    }
    if (syncing) button.setAttribute('disabled', '');
    button.addEventListener('click', () => {
      void syncAll(keys);
    });
    return button;
  }

  // Nothing linked: the hero's action is the first connection, never a
  // pull with nothing to pull. Observers get no action at all.
  // Observers get no anchor at all (review #647 P1): the link's own
  // `display` would beat a `hidden` attribute and paint it anyway.
  function renderHeroConnect() {
    if (readOnly()) return null;
    const link = el(doc, 'a', 'ui-btn ui-btn-cta bo-sync-hero-pull bo-sync-hero-connect', 'Collega un canale');
    link.setAttribute('href', '#/connettori');
    link.setAttribute('data-action', 'collega');
    link.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      go('#/connettori');
    });
    return link;
  }

  function renderRouteLink(card, label, route) {
    const link = el(doc, 'a', 'bo-sync-fix-action', label);
    link.setAttribute('href', route);
    link.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      go(route);
    });
    card.appendChild(link);
  }

  // "Sì, tienili entrambi": the click itself is the human decision, recorded
  // with the operator's identity through the existing record action — the
  // backend stamps decidedBy/decidedAt, nothing merges, nothing deletes.
  async function dismissCandidate(id, button) {
    if (typeof button?.setAttribute === 'function') button.setAttribute('disabled', '');
    try {
      await client.request(
        `/api/modules/duplicate-candidate/records/${encodeURIComponent(id)}/actions/dismiss-duplicate-candidate`,
        { method: 'POST', body: { reason: 'Scelta dalla schermata Stato sync: tenuti entrambi.' } },
      );
      toast('Registrato: restano due schede separate.');
      await load();
    } catch (error) {
      toast(errorOf(error), true);
    } finally {
      render();
    }
  }

  function renderFixes(box, activity) {
    const items = syncFixItems(activity);
    const grants = syncGrantCards(activity, Date.now());
    const identities = syncIdentityCards(state.candidates);
    // backlog:6563edf41aab: the same team duplicates the Impostazioni
    // badge counts — count and list share the source, so the screens can
    // never contradict each other again.
    const team = syncTeamCards(state.teamMembers);
    const total = items.length + grants.length + identities.length + team.length;
    const locked = readOnly();
    // BO-F6-16: the section names its count like the prototype
    // (`Da sistemare <n>`); the quiet banner is the prototype wording.
    if (total === 0 && state.candidatesError === null && state.teamError === null) {
      // Prototype: with nothing open the section hides and the quiet
      // banner stands alone (C15). A linked row reading Da sistemare with
      // no card of its own still needs a look (backlog:e381c48581fa): the
      // banner points to it instead of calling everything fine.
      const broken = syncChannelTable(activity).some((row) => row.connected && row.pill !== null && row.pill.tone === 'altro');
      box.appendChild(broken
        ? el(doc, 'p', 'bo-sync-note', 'Un canale va controllato: guarda la tabella Canali qui sotto.')
        : el(doc, 'p', 'bo-sync-note bo-sync-allclear', '✓ Niente da sistemare. Se qualcosa si blocca, ti avviso io.'));
      return;
    }
    box.appendChild(el(doc, 'h3', undefined, total === 0 ? 'Da sistemare' : `Da sistemare ${total}`));
    const list = el(doc, 'div', 'bo-sync-fixes');
    for (const card of grants) {
      const node = el(doc, 'div', 'bo-sync-fix bo-sync-fix-grant');
      node.appendChild(el(doc, 'p', 'bo-sync-fix-title', card.title));
      node.appendChild(el(doc, 'p', 'bo-sync-fix-detail', card.detail));
      if (!locked) renderRouteLink(node, 'Rinnova in un clic', card.route);
      list.appendChild(node);
    }
    for (const card of identities) {
      const node = el(doc, 'div', 'bo-sync-fix bo-sync-fix-identity');
      node.appendChild(el(doc, 'p', 'bo-sync-fix-title', card.title));
      if (!locked) {
        const keep = el(doc, 'button', 'bo-sync-fix-action', 'Sì, tienili entrambi');
        keep.setAttribute('type', 'button');
        keep.setAttribute('data-action', 'dismiss-duplicate-candidate');
        keep.setAttribute('data-candidate-id', card.id);
        keep.addEventListener('click', () => {
          void uiBusy(keep, 'Salvo…', () => dismissCandidate(card.id, keep));
        });
        node.appendChild(keep);
      }
      renderRouteLink(node, 'Decido io', CLIENTI_IMPORT_ROUTE);
      list.appendChild(node);
    }
    for (const card of team) {
      const node = el(doc, 'div', 'bo-sync-fix bo-sync-fix-team');
      node.appendChild(el(doc, 'p', 'bo-sync-fix-title', card.title));
      node.appendChild(el(doc, 'p', 'bo-sync-fix-detail', card.detail));
      renderRouteLink(node, 'Vedi in Spazi e accessi', card.route);
      list.appendChild(node);
    }
    for (const item of items) {
      const card = el(doc, 'div', 'bo-sync-fix');
      card.appendChild(el(doc, 'p', 'bo-sync-fix-title', item.title));
      card.appendChild(el(doc, 'p', 'bo-sync-fix-detail', item.detail));
      if (item.action.kind === 'route') {
        renderRouteLink(card, item.action.label, item.action.route);
      } else if (!locked) {
        const button = el(doc, 'button', 'bo-sync-fix-action', item.action.label);
        button.setAttribute('type', 'button');
        button.setAttribute('data-action', 'sync-now');
        button.setAttribute('data-connection-key', item.action.connectionKey);
        if (state.syncing.has(item.action.connectionKey)) button.setAttribute('disabled', '');
        button.addEventListener('click', () => {
          void uiBusy(button, 'Sincronizzo…', () => syncNow(item.action.connectionKey, button));
        });
        card.appendChild(button);
      }
      list.appendChild(card);
    }
    box.appendChild(list);
    // A failed candidates read never hides behind the fixes: the section
    // names what it could not read, without counting it as a fix.
    if (state.candidatesError !== null) {
      box.appendChild(el(doc, 'p', 'bo-sync-note', state.candidatesError));
    }
    // Same for the team roster: no all-clear while it was never read.
    if (state.teamError !== null) {
      box.appendChild(el(doc, 'p', 'bo-sync-note', state.teamError));
    }
  }

  // The prototype's `Canali` card (BO-F6-16, fetta 2): nine fixed rows plus
  // the catalog outsiders (Telegram, SMS) with the mark, the name plus the
  // fixed direction line, `agg. …`, `<n> eventi ricevuti` (cumulative — the
  // payload has no daily counter, P2 Codex su #415) and the pill — `Collega`
  // where the row can be connected, an honest `Non ancora disponibile`
  // with no button for a row nothing here connects (Stripe, Google
  // Calendar without the profile's Google connector, backlog:6d0df351).
  // No per-row pull: the prototype pulls globally from the hero, and the
  // per-row buttons would be a structural difference. No account column:
  // the prototype names the channel, never the binding handle.
  function renderTable(box, activity) {
    const rows = syncChannelTable(activity, Date.now(), { profile: state.profile, adapters: state.adapters });
    // The headline counts the rows the table shows (backlog:6d0df351):
    // the nine fixed rows plus the catalog outsiders (Telegram, SMS) the
    // table lists below them. A linked outsider counts and so does its
    // place — «1 di 10» (review #647 P2); a row that is not active
    // (suspended, pending) keeps its pill but is not «collegato».
    const { connected, total } = syncChannelCount(rows);
    const cardHead = el(doc, 'div', 'bo-sync-cardhead');
    cardHead.appendChild(el(doc, 'h3', undefined, 'Canali'));
    cardHead.appendChild(el(doc, 'p', 'bo-sync-count', `${connected} di ${total} collegati`));
    box.appendChild(cardHead);
    const wrap = el(doc, 'div', 'bo-sync-tablewrap');
    const table = doc.createElement('table');
    table.setAttribute('class', 'bo-sync-table');
    const head = doc.createElement('tr');
    for (const label of ['Canale', 'Aggiornamento', 'Eventi', 'Stato']) {
      const cell = el(doc, 'th', undefined, label);
      cell.setAttribute('scope', 'col');
      head.appendChild(cell);
    }
    table.appendChild(head);
    for (const row of rows) {
      const ago = row.lastAt === null ? null : syncAgo(row.lastAt);
      const line = doc.createElement('tr');
      // An unlinked row reads dimmed, its Collega stays at full strength.
      if (!row.connected) line.setAttribute('class', 'bo-sync-row-off');
      // A row with a binding (active or not) shows its update, its events
      // and its pill; only a row with no binding at all offers Collega.
      const present = row.present === true || row.connected === true;
      const name = doc.createElement('td');
      name.setAttribute('class', 'bo-sync-name');
      const nameWrap = el(doc, 'div', 'bo-sync-namewrap');
      nameWrap.appendChild(el(doc, 'span', `bo-sync-tile bo-tile-${String(row.channel ?? '').toLowerCase()}`, row.mark));
      const nameText = el(doc, 'div', 'bo-sync-nametext');
      nameText.appendChild(el(doc, 'strong', undefined, row.label));
      nameText.appendChild(el(doc, 'span', 'bo-sync-dir', row.direction));
      nameWrap.appendChild(nameText);
      name.appendChild(nameWrap);
      line.appendChild(name);
      line.appendChild(el(
        doc,
        'td',
        undefined,
        // backlog:8618ad3f72db: «non collegato» was said twice on one row
        // (here and in Stato); the state lives in Stato only.
        !present ? '—' : ago === null ? '—' : `agg. ${ago === 'adesso' ? 'ora' : ago}`,
      ));
      line.appendChild(el(doc, 'td', undefined, !present ? '—' : eventsReceived(row.received)));
      const stateCell = doc.createElement('td');
      if (!present) {
        // A row connects where the product connects it (backlog:cf365ada15b9):
        // the guided flow for a catalogued channel, Profilo for Google
        // Calendar when the profile offers it. Only a row nothing here can
        // connect (Stripe) reads the shared `Non ancora disponibile` —
        // never a `Collega` to "Connettore sconosciuto" (P2 Codex su #415).
        const route = typeof row.connectRoute === 'string' ? row.connectRoute : null;
        if (!readOnly() && route !== null) {
          // The green Collega of every other screen (backlog:e381c48581fa),
          // never a dark grey that reads disabled.
          const link = uiConnect(doc, { href: route, action: 'collega', extra: 'bo-sync-collega' });
          link.setAttribute('data-channel', row.channel);
          link.addEventListener('click', (event) => {
            if (event && typeof event.preventDefault === 'function') event.preventDefault();
            go(route);
          });
          stateCell.appendChild(link);
        } else if (route !== null) {
          // Review #1010 P2: a channel the product can connect (a route
          // exists) but this reader may not touch (observer) keeps the
          // shared `Da collegare`, the same words Connettori paints —
          // the missing Collega is a permission, never an unavailable
          // channel.
          stateCell.appendChild(uiChannelState(doc, { text: CHANNEL_STATE_LABELS['da-collegare'].text, tone: CHANNEL_STATE_LABELS['da-collegare'].tone, extra: 'bo-sync-muted' }));
        } else {
          // Backlog 6d0df351 (supervisore 17/11): a row nothing here can
          // connect (Stripe) says the shared `Non ancora disponibile`,
          // the same words Connettori paints — with no Collega it could
          // not keep.
          stateCell.appendChild(uiChannelState(doc, { text: CHANNEL_STATE_LABELS['non-disponibile'].text, tone: CHANNEL_STATE_LABELS['non-disponibile'].tone, extra: 'bo-sync-muted' }));
        }
      } else {
        // backlog:8618ad3f72db: the shared channel state, its tone mapped
        // from the sync reading (data-pill keeps the sync's own word).
        const pill = uiChannelState(doc, { text: row.pill.text, tone: SYNC_PILL_TONES[row.pill.tone] ?? 'muted', extra: 'bo-sync-pill' });
        pill.setAttribute('data-pill', row.pill.tone);
        stateCell.appendChild(pill);
      }
      line.appendChild(stateCell);
      table.appendChild(line);
    }
    wrap.appendChild(table);
    box.appendChild(wrap);
  }

  function renderFeed(box, activity) {
    const head = el(doc, 'div', 'bo-sync-cardhead');
    head.appendChild(el(doc, 'h3', undefined, 'In tempo reale'));
    head.appendChild(el(doc, 'p', 'bo-sync-legend', '← entra · → esce · ↔ entrambi'));
    box.appendChild(head);
    const items = syncFeedItems(activity);
    if (items.length === 0) {
      const rows = syncChannelTable(activity, Date.now(), { profile: state.profile, adapters: state.adapters });
      box.appendChild(el(doc, 'p', 'bo-sync-note', syncFeedEmptyNote(rows)));
      return;
    }
    const list = el(doc, 'div', 'bo-sync-feed');
    for (const item of items) {
      const line = el(doc, 'p', 'bo-sync-feed-line');
      line.appendChild(el(doc, 'span', 'bo-sync-feed-time', item.clock));
      line.appendChild(el(doc, 'span', 'bo-sync-feed-arrow', item.arrow));
      line.appendChild(el(doc, 'span', 'bo-sync-feed-text', `${item.channel}: ${item.text}`));
      list.appendChild(line);
    }
    box.appendChild(list);
  }

  async function syncNow(connectionKey, button) {
    if (state.syncing.has(connectionKey)) return;
    state.syncing.add(connectionKey);
    if (button && typeof button.setAttribute === 'function') button.setAttribute('disabled', '');
    try {
      await client.request('/api/connectors/sync-now', {
        method: 'POST',
        body: { spaceId: state.spaceId.trim(), connectionKey },
      });
      toast('Sincronizzazione aggiornata.');
      await load();
    } catch (error) {
      toast(errorOf(error), true);
    } finally {
      // The guard releases on both outcomes before the rebuild: a
      // successful pull must not leave its own controls disabled for the
      // session, and a failed one stays retryable. The next render rebuilds
      // every button enabled (no removeAttribute needed), in the fake DOM
      // or the real one.
      state.syncing.delete(connectionKey);
    }
    render();
  }

  // The hero pull (BO-F6-16): one pass over every syncable connection
  // through the same mutation path as the per-row buttons, a single toast
  // at the end, and a second click ignored while it runs. A failed row
  // stays retryable — the next render rebuilds every button enabled.
  async function syncAll(keys) {
    if (state.syncingAll || keys.length === 0) return;
    state.syncingAll = true;
    // Il lotto resta nello spazio di partenza: un cambio spazio a lotto in
    // corso ri-legge lo stato solo nel load finale, mai nelle pull restanti.
    const space = state.spaceId.trim();
    for (const key of keys) state.syncing.add(key);
    render();
    let failed = 0;
    for (const key of keys) {
      try {
        await client.request('/api/connectors/sync-now', {
          method: 'POST',
          body: { spaceId: space, connectionKey: key },
        });
      } catch {
        failed += 1;
      }
    }
    try {
      await load();
    } catch {
      // load() records its own error; render() below shows it honestly.
    }
    state.syncingAll = false;
    state.syncing.clear();
    // Il lotto ha tirato nello spazio di partenza ma il load finale segue
    // lo spazio cambiato a metà: un successo senza qualifica dipingerebbe
    // come appena sincronizzati dati mai tirati — il toast lo dice.
    const endSpace = state.spaceId.trim();
    if (failed === 0 && endSpace === space) toast('Sincronizzazione aggiornata.');
    else if (failed === 0) toast('Lotto finito nello spazio di partenza: lo schermo mostra il nuovo spazio.');
    else toast('Alcuni canali non si sono aggiornati: riprova con Sincronizza ora.', true);
    render();
  }

  function render() {
    while (mount.firstChild) mount.removeChild(mount.firstChild);
    if (state.spaceId.trim() === '') {
      renderNote('Scegli uno spazio per vedere lo stato della sincronizzazione.');
      return;
    }
    if (state.loadError !== null) {
      // A failed read keeps its honest message and offers the retry on the
      // same screen — never a code, never English, never a dead end.
      renderNote(state.loadError, 'bo-sync-error', { retry: true });
      return;
    }
    if (!state.channelsReady) {
      renderNote('La sincronizzazione dei canali non è attiva in questo spazio.');
      return;
    }
    if (!state.loaded || state.activity === null) {
      renderNote('Lettura dello stato in corso…');
      return;
    }
    const box = el(doc, 'div', 'bo-sync');
    mount.appendChild(box);
    // Profile links merged once, so the hero, the fixes, the table and its
    // count all read the same connections (backlog:cf365ada15b9).
    const activity = withProfileConnections(state.activity, state.profile);
    renderHero(box, activity);
    renderFixes(box, activity);
    // Supervisor design pass: channels and the live feed as the prototype's
    // two cards side by side (2:1).
    const cols = el(doc, 'div', 'bo-sync-cols');
    const channels = el(doc, 'section', 'bo-sync-card bo-sync-channels');
    const live = el(doc, 'section', 'bo-sync-card bo-sync-live');
    cols.appendChild(channels);
    cols.appendChild(live);
    box.appendChild(cols);
    renderTable(channels, activity);
    renderFeed(live, activity);
  }

  return { render: renderView };
}
