// @ts-check

// Spazi e accessi (BO-F0-06 — backoffice "08 Spazi e accessi").
//
// The backoffice screen for one space's world: the operator's spaces with
// their role, the organization team with invite and removal, and the five AI
// switches of the space. Nothing here invents: spaces come from the shell's
// own space list (the same source the sidebar switcher reads), the team from
// the spine membership store, and the switches from the space-permissions
// package — keys, defaults and the flip path it owns.
//
// The team is the ORGANIZATION's team, shared by every space of the
// postazione: membership lives in the spine per organization, and the
// framework stores no per-space membership (space-permissions says so in its
// own contract). The screen therefore never labels the team "di <spazio>" —
// removal suspends the person in the whole organization, and the confirm step
// says exactly that.
//
// What it reuses, never duplicates (MEM_ACC_REUSE):
// - reads: the shell spaces (injected, like every other view injects its
//   space), GET /api/spine/context (my membership role), GET
//   /api/spine/memberships (the organization team), GET
//   /api/space-permissions/effective (the flipped switches, scoped
//   server-side: the generic records surface cannot filter the override
//   module by space, so the screen never pages it), GET /api/connectors
//   (active connections per space, for the card statistic) and GET
//   /api/customer-data/customers (exact total only, for the same row);
// - writes: POST /api/spine/memberships (grant) and
//   POST /api/spine/memberships/:subject/suspend (removal), the same store
//   the Identity screen uses — grant names a reason, removal is two-step;
//   a 200 paints at once (backlog:71a6574a), the refresh after it reconciles;
// - flips: POST /api/space-permissions/set-permission, the operation that
//   runs the package's own `set-permission` action (human-only, same codes),
//   never a direct row write — every override row field is managed;
// - gate: GET /api/assistant/status, the same verdict the Assistente panel
//   and the composer read (backlog:b139d83617f3) — the master switch and the
//   status say the same thing, so a ceiling-kept space never reads flippable;
// - the backoffice tokens and rows of styles.css (bo-*): team and AI panels
//   in a two-column row like prototype screen 08, single column under 700px.
//
// Conventions follow apps/admin/public/admin-shell.js: the model builders are
// pure and DOM-free (unit-tested under node:test without a browser) and the
// renderer uses DOM APIs only — createElement + textContent/setAttribute —
// never innerHTML with data, so hostile space, member or role strings are
// inert text, never markup.

import { channelConnectionCount, mergeProfileConnections } from './admin-channels-count.js';
import { readCachedProfile } from './admin-profilo.js';
import { humanReadError, humanWriteError } from './admin-core.js';
import { bindAdminMutations } from './admin-submission.js';
import { CONNECTOR_BADGES, CONNECTOR_CATALOG } from './admin-connectors.js';
import { ASSISTANT_STATUS_PATH, ASSISTANT_SPACE_DISABLED_NOTICE, ASSISTANT_SPACE_DISABLED_OWNER_NOTICE, assistantGateOf } from './admin-assistant-gate.js';
import { countFixes, loadFixCount, settingsTabs, spaceMenuItems } from './admin-shell.js';
import { AGENTI_READ_LIMIT, loadAgentCatalog, loadSpaceAgents, renderTeamAgentRows } from './admin-agenti.js';
import {
  SPACE_ROLE_LABELS,
  accessLabel,
  buildTeamRows,
  duplicateTeamHints,
  memberInitials,
  nameInitials,
  profileMemberOf,
  spaceRoleLabel,
} from './admin-labels.js';
// backlog:6563edf41aab (punto (d)): the painted team rows and the duplicate
// hints live in admin-labels.js with teamPeople, so the Impostazioni fix
// count reads the same rows — re-exported here for the existing importers
// (admin-calendario.js, the team tests), never a second definition.
export {
  SPACE_ROLE_LABELS,
  accessLabel,
  buildTeamRows,
  duplicateTeamHints,
  memberInitials,
  nameInitials,
  profileMemberOf,
  spaceRoleLabel,
};

/**
 * The five AI switches, in the package's own order, with the Italian label
 * and the one line that says what the switch means. The keys and the
 * defaults live in `packages/space-permissions` — this list mirrors them,
 * and `tests/admin-spazi-accessi.test.js` fails the moment the two drift
 * apart. The one-liners describe the OFF side, because the screen subtitle
 * already states the rule once: what is off becomes a proposal to approve.
 */
export const SPAZI_AI_SWITCHES = Object.freeze([
  {
    key: 'merge-duplicates',
    label: 'Unire i contatti duplicati',
    line: 'Solo quando nome, recapiti e richiesta coincidono. Negli altri casi ti chiedo.',
  },
  {
    key: 'drafts',
    label: 'Scrivere bozze di risposta',
    line: 'Le trovi gi\u00E0 pronte nel campo di risposta del cliente.',
  },
  {
    key: 'send-without-approval',
    label: 'Inviare risposte senza approvazione',
    line: 'Se \u00E8 spento, ogni messaggio aspetta il tuo ok.',
  },
  {
    key: 'book-appointments',
    label: 'Fissare appuntamenti negli slot liberi',
    line: 'Solo con chi l\u2019ha chiesto, nel calendario condiviso.',
  },
  {
    key: 'move-offers',
    label: 'Spostare offerte nella pipeline',
    line: 'Se \u00E8 spento, ti propongo lo spostamento.',
  },
]);

/** Switch defaults, mirrored from the package — pinned by the drift test. */
export const SPAZI_AI_DEFAULTS = Object.freeze({
  'merge-duplicates': true,
  drafts: true,
  'send-without-approval': false,
  'book-appointments': true,
  'move-offers': true,
});

/**
 * The master AI switch of one space (backlog:2c3156a47f8e): one on/off for
 * the whole AI, above the five single switches. Key and default mirror
 * `packages/space-permissions` — the drift test pins the pair. With the
 * master off every AI action becomes a proposal to approve, no matter what
 * the five say; with it on, the five decide one by one.
 */
export const SPAZI_AI_MASTER = Object.freeze({
  key: 'ai-enabled',
  label: 'AI dello spazio',
  // backlog:cb1a32dc46b2: the switches govern what the AI does on its own;
  // what a person does (a Conferma, a save) is never held behind them.
  line: 'Accende e spegne tutta l\u2019AI di questo spazio. Da spenta, le azioni dell\u2019AI diventano proposte da approvare; quello che fai tu resta com\u2019è.',
});

/** Master default, mirrored from the package — a space with no master row runs with the AI on. */
export const SPAZI_AI_MASTER_DEFAULT = true;

/**
 * The statistic of one space card, in the prototype's own pattern
 * `<n> canali · <m> persone · <k> clienti` with Italian singulars. Every
 * count is real: active connections of the space (`GET /api/connectors`),
 * memberships of the organization (`GET /api/spine/memberships`) and the
 * exact customer total (`GET /api/customer-data/customers`, only when
 * `totalIsExact`). Any unknown count yields null and the card simply shows
 * no statistic — a package that is not composed, or an inexact total, must
 * never invent a row. People and customers are organization-wide (the team
 * is one per postazione, like the roster this screen already shows), so the
 * same two numbers honestly repeat on every card until customer records are
 * scoped per space server-side.
 * @param {{channels?: unknown, members?: unknown, customers?: unknown}} input
 */
export function formatSpaceStat({ channels = null, members = null, customers = null } = {}) {
  for (const count of [channels, members, customers]) {
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0 || !Number.isInteger(count)) return null;
  }
  const word = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  return `${word(channels, 'canale', 'canali')} · ${word(members, 'persona', 'persone')} · ${word(customers, 'cliente', 'clienti')}`;
}

/**
 * Active connections of one space from `GET /api/connectors`: a revoked or
 * suspended connection is not "collegato". No `connectors` array means the
 * package is not composed here, never zero.
 * @param {unknown} answer
 * @param {unknown} [profile] the /api/profile answer: only for the space it describes
 */
export function countSpaceChannels(answer, profile = null) {
  const entries = answer !== null && typeof answer === 'object'
    ? /** @type {{connectors?: unknown}} */ (answer).connectors
    : null;
  if (!Array.isArray(entries)) return null;
  // The shared count (backlog:e381c48581fa): linked channels, not active
  // rows — two accounts on one channel are one channel — with the profile
  // links merged, like «2 di 9» on Oggi and Stato sync (review #782 P1).
  return channelConnectionCount(mergeProfileConnections(entries, profile)).connected;
}

/**
 * Exact customer total from `GET /api/customer-data/customers`. An inexact
 * total (`totalIsExact: false`) reads as unknown: showing it would pass a
 * floor off as the count.
 * @param {unknown} answer
 */
export function countSpaceCustomers(answer) {
  if (answer === null || typeof answer !== 'object') return null;
  const shaped = /** @type {{total?: unknown, totalIsExact?: unknown}} */ (answer);
  if (shaped.totalIsExact !== true) return null;
  return typeof shaped.total === 'number' && Number.isInteger(shaped.total) && shaped.total >= 0
    ? shaped.total
    : null;
}

/**
 * backlog:67e14a50efb6 (specs/account.md C13): the shared calendar state of
 * one space, read from the same `GET /api/connectors` answer the cards
 * already count — never a new request and never a per-person invention (the
 * framework stores no per-member connection). Only an `active` calendar
 * entry reads as collegato; a suspended or revoked one reads scollegato; a
 * pending entry, or no calendar entry at all, reads da collegare. Anything
 * but an array (unreadable connectors) yields null, and the row says so
 * instead of inventing a line.
 * @param {unknown} connectors
 */
export function teamCalendarState(connectors) {
  if (!Array.isArray(connectors)) return null;
  const calendars = connectors.filter((entry) => entry !== null && typeof entry === 'object'
    && /** @type {{channel?: unknown}} */ (entry).channel === 'calendar');
  if (calendars.some((entry) => /** @type {{status?: unknown}} */ (entry).status === 'active')) {
    return 'Calendario condiviso: collegato';
  }
  if (calendars.some((entry) => /** @type {{status?: unknown}} */ (entry).status === 'suspended'
    || /** @type {{status?: unknown}} */ (entry).status === 'revoked')) {
    return 'Calendario condiviso: scollegato';
  }
  return 'Calendario condiviso: da collegare';
}

/**
 * backlog:67e14a50efb6 (specs/account.md C14): one tile per active channel
 * of the space, in the same vocabulary the Connettori rows paint
 * (`CONNECTOR_BADGES`, `CONNECTOR_CATALOG` — reused, never redefined). The
 * calendar is not a tile: it keeps its own state line above. Sorted by
 * channel so the row is stable regardless of store order; an entry without
 * a usable channel never tiles, and an unknown channel tiles «?» like the
 * Connettori rows instead of inventing one. Anything but an array tiles
 * nothing.
 * @param {unknown} connectors
 */
export function teamChannelTiles(connectors) {
  if (!Array.isArray(connectors)) return [];
  const seen = new Set();
  const tiles = [];
  for (const entry of connectors) {
    if (entry === null || typeof entry !== 'object') continue;
    const shaped = /** @type {{channel?: unknown, status?: unknown}} */ (entry);
    if (typeof shaped.channel !== 'string' || shaped.channel === '' || shaped.channel === 'calendar') continue;
    if (shaped.status !== 'active') continue;
    if (seen.has(shaped.channel)) continue;
    seen.add(shaped.channel);
    const badge = /** @type {Record<string, {tile: string, tint: string}>} */ (CONNECTOR_BADGES)[shaped.channel]
      ?? { tile: '?', tint: 'ui-chip-plain' };
    const catalog = CONNECTOR_CATALOG.find((candidate) => candidate.channel === shaped.channel) ?? null;
    tiles.push({
      channel: shaped.channel,
      tile: badge.tile,
      tint: badge.tint,
      label: catalog !== null ? catalog.label : shaped.channel,
    });
  }
  return tiles.sort((left, right) => (left.channel < right.channel ? -1 : left.channel > right.channel ? 1 : 0));
}

/**
 * One space card: identity from the shell space, the operator's role beside
 * it, and whether this is the space being worked in.
 *
 * backlog:56c9ec170eaa: the badge sigla and color are the menu's own —
 * `spaceMenuItems` (admin-shell.js) decides them for both views, so the
 * card can never read «PR» black while the menu reads another sigla.
 * @param {{spaces?: Array<{id?: unknown, name?: unknown, initials?: unknown}>, activeSpaceId?: unknown, role?: unknown}} input
 */
export function buildSpaziCards({ spaces = [], activeSpaceId = null, role = null } = {}) {
  const list = Array.isArray(spaces) ? spaces : [];
  const valid = list
    .filter((space) => space && typeof space === 'object' && typeof space.id === 'string' && space.id !== '');
  const shared = new Map(spaceMenuItems(valid, activeSpaceId).map((entry) => [entry.id, entry]));
  return valid
    .map((space) => {
      const badge = shared.get(space.id) ?? { initials: '·', badgeClass: '' };
      return {
      id: space.id,
      name: typeof space.name === 'string' && space.name !== '' ? space.name : space.id,
      // Prototype 08 prints a line under the name («Interior design ·
      // Milano»). Only a space that carries one shows it: the shell's
      // space list holds no description today, and none is ever invented.
      description: typeof /** @type {any} */ (space).description === 'string'
        && /** @type {any} */ (space).description.trim() !== ''
        ? /** @type {any} */ (space).description.trim()
        : null,
      initials: badge.initials,
      badgeClass: badge.badgeClass,
      role: spaceRoleLabel(role),
      roleKnown: typeof role === 'string' && role !== '',
      active: space.id === activeSpaceId,
      };
    });
}

/**
 * The team builders live in admin-labels.js (see the import above): this
 * module re-exports them, never a second definition. The invite in-flight
 * marker stays here: only this view paints «invio in corso» while the grant
 * 200 is out, and only this view reads it back.
 */

/**
 * Client-only marker for a membership whose grant request is still out:
 * the row paints «invio in corso», never a status the 200 has not
 * confirmed. The re-read (or the confirmed 200 below) replaces it with the
 * server truth. Never sent to the server, never read from it.
 */
const INVITE_SENDING_STATUS = 'sending';

/**
 * The verified session subject from a settled `/api/spine/context` read
 * (`identity.subject`, else `membership.subject`), or null.
 * @param {{ok: boolean, value: any}} settled
 */
function selfSubjectOf(settled) {
  if (!settled || settled.ok !== true) return null;
  // Review Muse #897 P2: an empty identity subject never hides the
  // membership one — each candidate is checked for a non-empty value.
  for (const value of [settled.value?.identity?.subject, settled.value?.membership?.subject]) {
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

/** The team rows and duplicate hints moved to admin-labels.js (see above): this
 * module imports and re-exports them, so the view paints the same rows the
 * Impostazioni count reads. */

/**
 * The five switches with their effective value: the flipped row wins, the
 * package default covers the rest. Rows of another space never leak in —
 * only rows carrying this space id are honored.
 * @param {string} spaceId
 * @param {Array<{spaceId?: unknown, permission?: unknown, enabled?: unknown}>} [overrideRows]
 */
export function effectiveSwitches(spaceId, overrideRows = []) {
  const rows = Array.isArray(overrideRows) ? overrideRows : [];
  return SPAZI_AI_SWITCHES.map((entry) => {
    const flipped = rows.find(
      (row) => row && typeof row === 'object' && row.spaceId === spaceId && row.permission === entry.key,
    );
    return {
      key: entry.key,
      label: entry.label,
      line: entry.line,
      enabled: flipped ? flipped.enabled === true : SPAZI_AI_DEFAULTS[entry.key] === true,
    };
  });
}

/**
 * The master AI state of one space: the flipped master row wins, the
 * package default (on) covers a space with no master row. Rows of another
 * space never leak in — only rows carrying this space id are honored.
 * @param {string} spaceId
 * @param {Array<{spaceId?: unknown, permission?: unknown, enabled?: unknown}>} [overrideRows]
 * @returns {boolean} true while the space AI is on
 */
export function masterEnabled(spaceId, overrideRows = []) {
  const rows = Array.isArray(overrideRows) ? overrideRows : [];
  const flipped = rows.find(
    (row) => row && typeof row === 'object' && row.spaceId === spaceId && row.permission === SPAZI_AI_MASTER.key,
  );
  return flipped ? flipped.enabled === true : SPAZI_AI_MASTER_DEFAULT === true;
}

/**
 * The master verdict: the stored switch corrected by the gate
 * (backlog:b139d83617f3). The owner ceiling locks whatever the stored
 * switch says — with the gate off and code `LLM_SPACE_DISABLED` the
 * space reads off and unflippable, with who can enable it (a flip would
 * be refused up there, so nothing promises «riaccendi»). Anything else
 * follows the stored switch, and a missing, empty or unreadable gate
 * (standalone framework, failed read) changes nothing — the stored
 * permission is the authority there. The gate never turns a switch on.
 * @param {{storedOn?: unknown, gate?: {enabled: boolean, code: string|null}|null}} [input]
 * @returns {{on: boolean, locked: boolean}}
 */
export function aiMasterVerdict({ storedOn = true, gate = null } = {}) {
  const locked = gate !== null && gate.enabled === false && gate.code === 'LLM_SPACE_DISABLED';
  return { on: storedOn === true && !locked, locked };
}

/**
 * backlog:2de01913d276 (verifica 17/11: 11 caricamenti di profilo e membri
 * in 60 s dopo un 429): one load reads once. Concurrent identical GETs in
 * the same load share one in-flight request — profile and members leave
 * exactly once per load no matter how many code paths ask for them. Writes
 * and distinct paths are never shared, and nothing is cached across loads:
 * a «Riprova» always reads again. A new wrapper per load bounds the sharing
 * to that load.
 * @param {{ request: (path: string, options?: any) => Promise<any> }} base
 */
export function coalesceSpaceReads(base) {
  const flying = new Map();
  return {
    request(path, options = {}) {
      const method = String(options?.method ?? 'GET').toUpperCase();
      if (method !== 'GET') return base.request(path, options);
      const key = `${method} ${String(path)}`;
      if (!flying.has(key)) flying.set(key, base.request(path, options));
      return flying.get(key);
    },
  };
}

/**
 * @param {Document} doc
 * @param {string} tag
 * @param {{text?: string, cls?: string, attrs?: Record<string, string>}} [options]
 */
import { el, uiAddOption, uiMarkBusy, uiSkeleton } from './admin-ui.js'; // BO-F6-02: the single component library.

/**
 * A view controller for the Spazi e accessi screen. Injecting `doc`,
 * `client`, spaces and the space picker keeps it testable without a browser.
 *
 * @param {{doc: Document, mount: any, client: {request: (path: string, options?: any) => Promise<any>}, navigate?: (hash: string) => void, spaces?: () => Array<{id: string, name?: string, initials?: string}>, activeSpaceId?: () => string | null, onPickSpace?: (id: string) => void, onSwitches?: () => void, toast?: (message: string, error?: boolean) => void, storage?: any}} deps
 */
export function createSpaziAccessiView(deps) {
  const { doc, mount, navigate } = deps;
  // POSTs go through the submission controller with idempotency, like every
  // other admin view; GETs stay on the raw client.
  const { client } = bindAdminMutations(deps.client, deps);
  const toast = deps.toast ?? (() => {});
  const readSpaces = () => {
    try {
      const spaces = deps.spaces ? deps.spaces() : [];
      return Array.isArray(spaces) ? spaces : [];
    } catch {
      return [];
    }
  };
  const readActiveSpace = () => {
    try {
      const id = deps.activeSpaceId ? deps.activeSpaceId() : null;
      return typeof id === 'string' ? id : '';
    } catch {
      return '';
    }
  };

  const state = {
    /** backlog:1a96094db71d: the first reads are pending (skeleton panels). */
    loading: false,
    /** The invite form opens in place from the team card head. */
    inviteOpen: false,
    /** The invite menu (C21) opens above the inline form. */
    inviteMenuOpen: false,
    /** The new-space menu (C20) opens from the dashed box (C11). */
    newSpaceMenuOpen: false,
    /** @type {string|null} honest note when space creation is picked */
    newSpaceNote: null,
    /** @type {string|null} my membership role, or null when unknown */
    myRole: null,
    // backlog:9d06eb1e174b: the verified session subject (who «Tu» is), and
    // whether the context read that names the role is still out.
    selfSubject: null,
    contextPending: false,
    // backlog:71a6574a: the session profile's own member (name, mailbox),
    // read with the stats — the self row's fallback when the roster is bare.
    /** @type {{name: string|null, email: string|null}|null} */
    profileMember: null,
    // backlog:2de01913d276: why the role is not shown after the context read
    // failed (a 429, a refused connection, a 5xx). A failed read is never an
    // unknown role: the cards say the read failed and offer «Riprova».
    /** @type {string|null} */
    contextUnavailable: null,
    /** @type {Array<string>|null} roles the server advertises, or null */
    roles: null,
    /** @type {Array<any>|null} team rows, or null when unread */
    members: null,
    /** @type {Array<any>|null} this space's agents (backlog:33782ba68747), null when unread */
    agents: null,
    agentCatalog: null,
    /** @type {string|null} why the team is not shown */
    membersUnavailable: null,
    /** @type {Array<any>|null} override rows, or null when unread */
    overrides: null,
    /** @type {string|null} why the switches are not shown */
    switchesUnavailable: null,
    // backlog:b139d83617f3: the gate verdict behind the master switch
    // ({enabled, code} or null when unread, failed or unshaped — the
    // stored permission stays the authority then).
    /** @type {{enabled: boolean, code: string|null}|null} */
    gate: null,
    /** @type {Map<string, string>} card statistic by space id; a space with
     * an unknown count simply has no entry, never an invented row */
    stats: new Map(),
    // backlog:2de01913d276: the statistic (connectors, customers, profile)
    // lands after the data — while it is out the tiles wait instead of
    // failing, and the page paints without it.
    statsPending: false,
    /**
     * backlog:67e14a50efb6: the raw connector entries behind each space's
     * statistic, so every team row paints this space's calendar state and
     * channel tiles from what production produced — no second request. An
     * unreadable space keeps `{entries: null}` with why, and the rows say
     * so instead of tiling nothing silently.
     * @type {Map<string, {entries: Array<any>|null, unreadable: 'not-composed'|'failed'|null}>}
     */
    spaceConns: new Map(),
    /** @type {string|null} subject armed for the two-step removal */
    confirmRemove: null,
    /** @type {{subject: string, reason: string, note: string}|null} a removal with refused subjects, offered again as «Riprova» */
    removeRetry: null,
    /** @type {{key: string, to: boolean}|null} switch flip armed for confirm */
    confirmFlip: null,
    busy: false,
    /**
     * backlog:7d30fb517785 (production 10/11: a refused AI switch printed its
     * refusal twice, once under the invite form, which opened by itself):
     * each refusal belongs to the control that failed and shows only there.
     * @type {string|null} last refused invite, shown inside the invite form
     */
    inviteRefusal: null,
    /** @type {{key: string, message: string}|null} last refused switch flip, shown under that switch */
    switchRefusal: null,
    // Voce 19c2e22a64a1 (1): the current space's own live fix count for the
    // Stato sync badge on the tab row — explicit, never another space's.
    /** @type {number | null} */ fixCount: null,
    /** @type {string | null} */ fixSpace: null,
  };

  // The two pop-up menus (C20 new-space, C21 invite): one open at a time,
  // Escape closes, a click outside closes — the same contract as the clienti
  // and personalizzazione menus (MEM_ACC_REUSE: no parallel invention).
  // Documents without addEventListener (the dependency-free fake DOM of the
  // unit tests) skip the outside closer; the toggles, the voices and Escape
  // still work there.
  // Toggling a menu repaints the whole view, so the node that had keyboard
  // focus is gone after render(): closing returns focus to the toggle that
  // opened the menu (backlog:dd570f6d501e) — Escape and an outside click
  // alike, so focus never falls back to the body.
  /** Currently rendered menu nodes, rebuilt on every render. */
  const liveMenuWraps = [];
  const newSpaceToggleSelector = 'button[data-menu="nuovo-spazio"]';
  const inviteToggleSelector = 'button[data-menu="invita-persona"]';
  function focusToggle(selector) {
    if (typeof selector !== 'string' || !mount || typeof mount.querySelector !== 'function') return;
    const target = mount.querySelector(selector);
    if (target && typeof target.focus === 'function') target.focus();
  }
  function closeMenus(refocusSelector = null) {
    if (!state.newSpaceMenuOpen && !state.inviteMenuOpen) return;
    state.newSpaceMenuOpen = false;
    state.inviteMenuOpen = false;
    render();
    focusToggle(refocusSelector);
  }
  // An outside click must not repaint the whole view: render() replaces
  // every node, including the control the user just clicked, so its focus
  // and form state would be lost (review P2 on #753). Dismissing only
  // removes the open menu wraps, marks both toggles collapsed and returns
  // focus to the opener; every other node survives untouched.
  function dismissMenus(refocusSelector = null) {
    if (!state.newSpaceMenuOpen && !state.inviteMenuOpen) return;
    state.newSpaceMenuOpen = false;
    state.inviteMenuOpen = false;
    for (const wrap of liveMenuWraps.splice(0)) {
      if (wrap && wrap.parentNode && typeof wrap.parentNode.removeChild === 'function') {
        wrap.parentNode.removeChild(wrap);
      }
    }
    if (mount && typeof mount.querySelector === 'function') {
      for (const selector of [newSpaceToggleSelector, inviteToggleSelector]) {
        const toggle = mount.querySelector(selector);
        if (toggle && typeof toggle.setAttribute === 'function') toggle.setAttribute('aria-expanded', 'false');
      }
    }
    lastPaint = childrenOf();
    focusToggle(refocusSelector);
  }
  function trackMenuWrap(node, toggleSelector = null) {
    liveMenuWraps.push(node);
    node.addEventListener('keydown', (event) => {
      if (event?.key === 'Escape' || event?.key === 'Esc') closeMenus(toggleSelector);
    });
  }
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', (event) => {
      let node = event?.target ?? null;
      while (node) {
        if (liveMenuWraps.includes(node)) return;
        node = node.parentNode ?? null;
      }
      dismissMenus(state.newSpaceMenuOpen ? newSpaceToggleSelector : state.inviteMenuOpen ? inviteToggleSelector : null);
    });
    // Codex P2 on #763: render() removes the focused toggle, so in a real
    // browser focus falls back to the body and Escape never reaches the
    // menu/toggle keydown handlers. Listen at document level, where Escape
    // always lands however the menu was opened.
    doc.addEventListener('keydown', (event) => {
      if (event?.key === 'Escape' || event?.key === 'Esc') {
        closeMenus(state.newSpaceMenuOpen ? newSpaceToggleSelector : inviteToggleSelector);
      }
    });
  }

  function clear() {
    while (mount.firstChild) mount.removeChild(mount.firstChild);
  }

  /**
   * backlog:7d30fb517785: the text for a write the server answered but could
   * not take. A 5xx carrying the server's own code (production 10/11: 503
   * OPERATION_APP_UNAVAILABLE) is a server that cannot save right now, never
   * a refusal and never a connection fault; anything else keeps `refused`.
   * @param {any} failure @param {string} refused
   */
  function writeFailedText(failure, refused) {
    const status = typeof failure?.status === 'number' ? failure.status : null;
    return status !== null && status >= 500 ? 'Non riesco a salvare la modifica adesso, riprova tra poco.' : refused;
  }

  /** @param {string} message @param {boolean} [isError] */
  function say(message, isError = false) {
    toast(message, isError);
  }

  /**
   * Whether the last render put a write refusal next to its control. Review
   * #746 (P1): when it could not (the reload after the failure failed too,
   * or the control is gone), the refusal falls back to one toast with the
   * same text — there is always exactly one visible message.
   */
  let refusalPainted = false;

  /** After the post-failure render: the toast only when no inline copy shows. @param {string} message */
  function sayIfHidden(message) {
    if (!refusalPainted) say(message, true);
  }

  /**
   * Normalize a client rejection without losing what the page branches on.
   * A rejection with a code passes through untouched; anything else becomes
   * {code: 'UNKNOWN', ...} keeping the record's own status and message, so a
   * status-only 404 still reads as not-composed and the log keeps the cause.
   * @param {unknown} error
   */
  function errorOf(error) {
    if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return error;
    if (error instanceof Error) {
      // A fetch that never got an answer rejects with a TypeError: it keeps
      // the NETWORK code, so it is the one failure that reads «Connessione
      // non riuscita» (backlog:7d30fb517785).
      /** @type {{code: string, message: string, status?: number}} */
      const normalized = { code: error instanceof TypeError ? 'NETWORK' : 'UNKNOWN', message: error.message };
      const status = /** @type {any} */ (error).status;
      if (typeof status === 'number') normalized.status = status;
      return normalized;
    }
    if (error && typeof error === 'object') return { ...error, code: 'UNKNOWN' };
    return { code: 'UNKNOWN', message: String(error) };
  }

  /**
   * The statistic of one space card from the composed reads. Any unreadable
   * count yields null and the card shows no statistic: a failure here is a
   * missing enhancement, never a page error, so it stays silent.
   * @param {string} spaceId
   * @param {Promise<number|null>} memberCountRead the rendered team size, once read
   * @param {Promise<unknown>} [profileRead] the /api/profile answer for this space, null otherwise
   */
  async function loadSpaceStat(spaceId, memberCountRead, profileRead = Promise.resolve(null), readsClient = client) {
    // Voce 785aeb28bd18: on entry this runs in the second wave only
    // (beginStatReads starts it after the team data lands), so the two reads
    // below never start beside the roster; the post-write reload() overlaps
    // them with the data instead (same wrapper, one read per path). Either
    // way only the statistic waits for the member count and the profile it
    // formats with.
    const reads = Promise.allSettled([
      readsClient.request(`/api/connectors?spaceId=${encodeURIComponent(spaceId)}`),
      readsClient.request(`/api/customer-data/customers?spaceId=${encodeURIComponent(spaceId)}`),
    ]);
    const [memberCount, profile] = await Promise.all([memberCountRead, profileRead]);
    if (memberCount === null) return null;
    return finishSpaceStat(spaceId, memberCount, profile, await reads);
  }

  /**
   * Paint the space statistic from two settled reads — the connectors and
   * the customers answers — whether they flew as single requests or arrived
   * inside the summary. Same honest states both ways: an unreadable count
   * is a missing enhancement, never a page error.
   * @param {string} spaceId
   * @param {number} memberCount the rendered team size
   * @param {unknown} profile the /api/profile answer, null when unread
   * @param {[PromiseSettledResult<any>, PromiseSettledResult<any>]} settled
   */
  async function finishSpaceStat(spaceId, memberCount, profile, settled) {
    try {
      const [channelsSettled, customersSettled] = settled;
      // backlog:67e14a50efb6: keep the raw entries beside the statistic, so
      // the team rows tile this space's calendar and channels from the same
      // answer — no second request. A failed customer count never hides the
      // team indicators: the connectors answer survives on its own (Codex P2
      // on #756).
      // backlog:67e14a50efb6: keep the raw entries beside the statistic, so
      // the team rows tile this space's calendar and channels from the same
      // answer — no second request. The connectors answer is stored before
      // the customer read can fail, so a failed customer count never hides
      // the team indicators (Codex P2 on #756).
      if (channelsSettled.status === 'rejected') throw channelsSettled.reason;
      const channelsAnswer = channelsSettled.value;
      const entries = Array.isArray(channelsAnswer?.connectors) ? channelsAnswer.connectors : null;
      state.spaceConns.set(spaceId, { entries, unreadable: entries === null ? 'failed' : null });
      if (customersSettled.status === 'rejected') throw customersSettled.reason;
      const customersAnswer = customersSettled.value;
      return formatSpaceStat({
        channels: countSpaceChannels(channelsAnswer, profile),
        members: memberCount,
        customers: countSpaceCustomers(customersAnswer),
      });
    } catch (error) {
      // A missing row is not a page error, but a swallowed read nobody can
      // diagnose is: log the safe fields (code/status plus the space id,
      // never a message that could carry personal data), like AGENTS.md asks.
      const record = error !== null && typeof error === 'object' ? error : {};
      const code = typeof /** @type {{code?: unknown}} */ (record).code === 'string'
        ? /** @type {{code?: unknown}} */ (record).code
        : 'UNKNOWN';
      const status = typeof /** @type {{status?: unknown}} */ (record).status === 'number'
        ? /** @type {{status?: unknown}} */ (record).status
        : null;
      // A missing statistic is a handled state: a warn, never console.error.
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[bo] lettura fallita', { code, status, spaceId });
      }
      // backlog:67e14a50efb6: the team rows read this too — a 404 (the
      // connectors are not composed here) is honest scope, anything else a
      // transient failure — and both say so on the row, never silently bare.
      // A failed customer count keeps the good connector entries above: only
      // a failed connector read marks the rows unreadable (Codex P2 on #756).
      const kept = state.spaceConns.get(spaceId);
      if (kept === undefined || kept.entries === null) {
        state.spaceConns.set(spaceId, {
          entries: null,
          unreadable: code === 'NOT_FOUND' || status === 404 ? 'not-composed' : 'failed',
        });
      }
      return null;
    }
  }

  /**
   * Reset the reads for one load. Entry and space changes drop the previous
   * statistic; every read restarts, so a refresh after a write rereads.
   * Returns false without an open space: nothing starts then.
   * @param {string} space
   */
  function resetLoadState(space) {
    state.myRole = null;
    state.contextPending = true;
    state.profileMember = null;
    state.contextUnavailable = null;
    state.roles = null;
    state.members = null;
    state.membersUnavailable = null;
    // Voce 785aeb28bd18: the early roster paint below must never wear
    // another load's agents — they land in the second stage.
    state.agents = null;
    state.overrides = null;
    state.switchesUnavailable = null;
    state.gate = null;
    state.stats = new Map();
    state.spaceConns = new Map();
    // backlog:2de01913d276: the statistic follows the data, never the other
    // way round — a slow /api/profile (verifica 13/11: 7,6 s) waits its
    // turn instead of holding the whole page.
    state.statsPending = true;
    state.confirmRemove = null;
    state.removeRetry = null;
    state.confirmFlip = null;
    state.inviteRefusal = null;
    state.switchRefusal = null;
    state.inviteMenuOpen = false;
    state.newSpaceMenuOpen = false;
    state.newSpaceNote = null;
    if (space === '') {
      state.contextPending = false;
      state.statsPending = false;
      return false;
    }
    return true;
  }

  /**
   * The data the page paints — role, team, agents and permissions — started
   * at once (backlog:1a96094db71d: they used to run one after the other —
   * context, team, agents, permissions, profile, then the space cards —
   * eight round trips of 2,5–4 s each in production). Voce 785aeb28bd18:
   * the card statistic (profile, connectors, customers) no longer starts
   * here — {@link beginStatReads} starts it only after this data lands, so
   * the member step never queues behind the slow card reads (verifica Mac
   * 19/11: 1,1–2,8 s su questa schermata, sotto 1 s sulle altre). Only the
   * no-summary fallback uses these single reads: the summary-first
   * {@link beginReads} tries one aggregate first.
   * @param {string} space
   * @param {{ request: (path: string, options?: any) => Promise<any> }} [readsClient] one load reads once
   * (backlog:2de01913d276): concurrent identical GETs share one request.
   */
  function beginLegacyReads(space, readsClient = client) {
    const settle = (promise) => promise.then(
      (value) => ({ ok: true, value, error: null }),
      (error) => ({ ok: false, value: null, error }),
    );
    const contextRead = settle(Promise.resolve().then(() => readsClient.request('/api/spine/context')));
    const membersRead = settle(Promise.resolve().then(() => readsClient.request('/api/spine/memberships')));
    const agentsRead = loadSpaceAgents(readsClient, space);
    const switchesRead = settle(Promise.resolve().then(() => readsClient.request(
      `/api/space-permissions/effective?spaceId=${encodeURIComponent(space)}`,
    )));
    // backlog:b139d83617f3: the gate verdict behind the master switch — one
    // read per load, beside the data (the skeleton covers it: no switch
    // flips before its value is known).
    const gateRead = settle(Promise.resolve().then(() => readsClient.request(ASSISTANT_STATUS_PATH)));
    return { contextRead, membersRead, agentsRead, switchesRead, gateRead };
  }

  /**
   * Voce 785aeb28bd18: the card statistic starts only after the data above
   * landed and painted — profile, connectors and customers of the open
   * space, never beside the roster. The statistic counts what the team list
   * shows: rendered rows only, so a malformed membership never leaks into
   * the card number.
   * @param {string} space
   * @param {{ contextRead: Promise<any>, membersRead: Promise<any> }} data the landed team reads
   * @param {{ request: (path: string, options?: any) => Promise<any> }} [readsClient] one load reads once
   * (backlog:2de01913d276): concurrent identical GETs share one request.
   */
  function beginStatReads(space, { membersRead, contextRead }, readsClient = client, shared = null) {
    const ids = readSpaces()
      .filter((entry) => entry !== null && typeof entry === 'object'
        && typeof /** @type {{id?: unknown}} */ (entry).id === 'string'
        && /** @type {{id?: unknown}} */ (entry).id !== '')
      .map((entry) => /** @type {string} */ (/** @type {{id?: unknown}} */ (entry).id));
    // The profile describes the session's own space: its links count on
    // that card only, never on another space's (review #782 P1). One read
    // per app start (backlog:30f7ce51c87a): the shell keeps the /api/profile
    // answer, so the second wave of every screen reuses it. A failed read
    // is never kept — the next screen asks again.
    const profileRead = ids.length > 0
      ? (shared !== null ? shared.profileRead() : readCachedProfile(readsClient))
      : Promise.resolve(null);
    const memberCountRead = Promise.all([membersRead, contextRead]).then(([answer, context]) => (answer.ok
      ? buildTeamRows(Array.isArray(answer.value?.items) ? answer.value.items : [], { selfSubject: selfSubjectOf(context) }).length
      : null));
    const current = space;
    // backlog:30f7ce51c87a: the summary that carried the data already holds
    // the statistic sections — no second wave of single reads. Without them
    // the statistic reads its three singles, behind the painted roster.
    const statsRead = (async () => {
      const summary = shared !== null ? await shared.summarySettled : null;
      if (summary !== null && summary.ok) {
        const connectors = fullSection(summary.value, 'connectors');
        const customers = fullSection(summary.value, 'customers');
        const memberCount = await memberCountRead;
        if (memberCount !== null) {
          if (connectors !== null && customers !== null) {
            const profile = await profileRead;
            const stat = await finishSpaceStat(space, memberCount, profile, [
              { status: 'fulfilled', value: connectors },
              { status: 'fulfilled', value: customers },
            ]);
            if (stat !== null) state.stats.set(space, stat);
            return;
          }
          if (summary.value !== null && typeof summary.value === 'object'
            && (summary.value.connectors !== undefined || summary.value.customers !== undefined)) {
            // A refused half is the same missing enhancement the single
            // reads would paint: run the same finish with the refusal.
            const toSettled = (name, section) => (section === null
              ? { status: 'rejected', reason: sectionError(summary.value, name) }
              : { status: 'fulfilled', value: section });
            const profile = await profileRead;
            const stat = await finishSpaceStat(space, memberCount, profile, [
              toSettled('connectors', connectors),
              toSettled('customers', customers),
            ]);
            if (stat !== null) state.stats.set(space, stat);
            return;
          }
        }
      }
      // backlog:9d06eb1e174b: only the open space's connectors and customers
      // are read. Another space's GET /api/connectors?spaceId=… answers 403
      // to this session (verifica 13-14/11): its card shows no statistic
      // instead of a refused read.
      await Promise.all(ids.filter((id) => id === current).map(async (id) => {
        const stat = await loadSpaceStat(id, memberCountRead, id === current ? profileRead : Promise.resolve(null), readsClient);
        if (stat !== null) state.stats.set(id, stat);
      }));
    })();
    // backlog:71a6574a (punto 5): the profile read resolves with the stats —
    // refresh() and reload() enrich the self row from it when the roster
    // leaves a bare handle. The card statistic keeps reading it too.
    return { statsRead, profileRead };
  }

  /**
   * A usable summary section: present and not refused. A refused section
   * carries `{ unavailable: { code, status } }` and maps to the same refusal
   * the single route would answer, so the honest notes never change.
   */
  const fullSection = (summary, name) => {
    if (summary === null || typeof summary !== 'object') return null;
    const section = summary[name];
    if (section === undefined) return null;
    if (section !== null && typeof section === 'object' && 'unavailable' in section) return null;
    return section;
  };
  const sectionError = (summary, name) => {
    const section = summary !== null && typeof summary === 'object' ? summary[name] : null;
    const reason = section !== null && typeof section === 'object' ? section.unavailable : null;
    return {
      code: reason !== null && typeof reason === 'object' && typeof reason.code === 'string' && reason.code !== ''
        ? reason.code
        : 'UNKNOWN',
      status: reason !== null && typeof reason === 'object' && typeof reason.status === 'number'
        ? reason.status
        : null,
    };
  };

  /**
   * What the waves of one load share (backlog:30f7ce51c87a): the one
   * aggregate read and the kept profile. The profile starts lazily — only
   * the second wave asks for it — so a load without a summary still reads
   * its data first and its statistic after, as voce 785aeb28bd18 requires.
   * @param {string} space
   * @param {{ request: (path: string, options?: any) => Promise<any> }} [readsClient] one load reads once
   */
  function beginShared(space, readsClient = client) {
    const summarySettled = Promise.resolve().then(() => readsClient.request(
      `/api/spazi-accessi/summary?spaceId=${encodeURIComponent(space)}`,
    )).then(
      (value) => ({ ok: true, value, error: null }),
      (error) => ({ ok: false, value: null, error }),
    );
    // The profile is the pilot's answer and the summary cannot carry it:
    // the shell keeps it once per app start (readCachedProfile), so the
    // second open of any screen reads nothing new.
    let keptProfileRead = null;
    const profileRead = () => (keptProfileRead ??= readCachedProfile(client));
    return { summarySettled, profileRead };
  }

  /**
   * The data of one load through the summary (backlog:30f7ce51c87a): a single
   * GET /api/spazi-accessi/summary carries context, team, agents and switches
   * instead of four single reads. Each section maps to the exact state the
   * single reads would set — an unavailable section becomes the same
   * {code, status} refusal the single route would answer. When the summary
   * itself is missing or fails as a whole, the load falls back to the
   * single reads above: same page, same notes, more round trips.
   * @param {string} space
   * @param {{ request: (path: string, options?: any) => Promise<any> }} [readsClient] one load reads once
   * @param {{ summarySettled: Promise<any> }} [shared] the load's summary
   */
  function beginReads(space, readsClient = client, shared = null) {
    const summarySettled = shared !== null
      ? shared.summarySettled
      : Promise.resolve().then(() => readsClient.request(
        `/api/spazi-accessi/summary?spaceId=${encodeURIComponent(space)}`,
      )).then(
        (value) => ({ ok: true, value, error: null }),
        (error) => ({ ok: false, value: null, error }),
      );
    let legacyReads = null;
    const legacy = () => (legacyReads ??= beginLegacyReads(space, readsClient));
    // The summary sections are named after their payload; the single-read
    // fallbacks are named after their promise (`contextRead`, `membersRead`,
    // `switchesRead`). A missing entry here reads `undefined` and crashes
    // the paint with «cannot read ok of undefined» instead of falling back.
    const LEGACY_KEYS = { context: 'contextRead', memberships: 'membersRead', switches: 'switchesRead' };
    const settledFromSummary = async (name) => {
      const summary = await summarySettled;
      if (summary.ok) {
        const section = fullSection(summary.value, name);
        if (section !== null) return { ok: true, value: section, error: null };
        if (summary.value !== null && typeof summary.value === 'object' && summary.value[name] !== undefined) {
          return { ok: false, value: null, error: sectionError(summary.value, name) };
        }
      }
      return legacy()[LEGACY_KEYS[name] ?? name];
    };
    const contextRead = settledFromSummary('context');
    const membersRead = settledFromSummary('memberships');
    const agentsRead = summarySettled.then((summary) => {
      if (summary.ok) {
        const section = fullSection(summary.value, 'agents');
        if (section !== null) {
          // Same shape as loadSpaceAgents (rows array, null when the read
          // failed): renderTeamAgentRows takes an array, never {rows, capped}.
          const items = Array.isArray(section.items) ? section.items : [];
          return items.slice(0, AGENTI_READ_LIMIT);
        }
        if (summary.value !== null && typeof summary.value === 'object' && summary.value.agents !== undefined) {
          return null;
        }
      }
      return legacy().agentsRead;
    });
    const switchesRead = settledFromSummary('switches');
    // The statistic is not started here: voce 785aeb28bd18 starts it only
    // after this data lands and paints, through beginStatReads, which reuses
    // the same summary sections below — no second wave of single reads.
    // The tab badge from the same summary: open issues plus unresolved
    // duplicate candidates plus the team duplicates the screen paints,
    // plus the sync extra — the same addends loadFixCount reads singly.
    // A summary without the fix section (or a failed one) keeps the
    // single-read badge: degraded, never silent.
    const fixRead = summarySettled.then(async (summary) => {
      if (summary.ok) {
        const fix = fullSection(summary.value, 'fix');
        const members = fullSection(summary.value, 'memberships');
        if (fix !== null && members !== null && Array.isArray(fix.issues) && Array.isArray(fix.candidates)
          && Array.isArray(members.items)) {
          const extra = typeof fix.needsFix === 'number' && Number.isInteger(fix.needsFix) && fix.needsFix > 0
            ? fix.needsFix
            : 0;
          try {
            return countFixes({ issues: fix.issues, candidates: fix.candidates })
              + duplicateTeamHints(buildTeamRows(members.items)).length + extra;
          } catch {
            return null;
          }
        }
      }
      return loadFixCount(readsClient, { spaceId: space });
    });
    // backlog:b139d83617f3 + backlog:30f7ce51c87a: the gate verdict stays a
    // single read beside the summary — the summary carries no gate section
    // (the framework serves no assistant status to aggregate), and the
    // skeleton covers it until it lands. It flies alone on purpose: routing
    // it through legacy() fires the other four singles beside it, and one
    // open costs seven reads instead of three (CI fast red on c78ef1e0).
    // When the whole summary fails the legacy bundle below still fires its
    // own gate read, but the per-load coalescing wrapper shares the one
    // in-flight request instead of flying it twice.
    const gateRead = Promise.resolve().then(() => readsClient.request(ASSISTANT_STATUS_PATH)).then(
      (value) => ({ ok: true, value, error: null }),
      (error) => ({ ok: false, value: null, error }),
    );
    const reads = { contextRead, membersRead, agentsRead, switchesRead, gateRead };
    // backlog:b9b5e6bda5e7: lazy, read only when the space has agents.
    const catalogRead = () => loadAgentCatalog(readsClient, space);
    return { ...reads, fixRead, catalogRead };
  }

  /**
   * Voce 785aeb28bd18 (verifica Mac 20/11 sul live c089949: effective da
   * sola sta in 0,2-0,6 s ma con le 7 letture della prima ondata arriva
   * sempre ultima a 2,5-5 s, e il roster aspetta): the roster half of the
   * data — role and team. The page paints as soon as this half lands, never
   * behind agents, switches, the fix count or the statistic.
   * @param {{ contextRead: Promise<any>, membersRead: Promise<any> }} reads
   */
  async function loadRoster(reads) {
    const context = await reads.contextRead;
    state.contextPending = false;
    state.selfSubject = selfSubjectOf(context);
    if (context.ok) {
      state.myRole = typeof context.value?.membership?.role === 'string' ? context.value.membership.role : null;
      state.roles = context.value?.roles && typeof context.value.roles === 'object'
        ? Object.keys(context.value.roles).filter((name) => name !== '')
        : null;
      state.contextUnavailable = null;
    } else {
      state.myRole = null;
      state.roles = null;
      // backlog:2de01913d276: a failed context read (verifica 17/11: a 429
      // on context and members painted «ruolo non riconosciuto») is a read
      // error with «Riprova», never an unknown role. No automatic re-read:
      // one load reads once, the next read is the operator's «Riprova».
      state.contextUnavailable = humanReadError(context.error, {
        failed: 'Non sono riuscito a leggere il tuo ruolo. Riprova con il pulsante qui sotto.',
      });
    }
    const members = await reads.membersRead;
    if (members.ok) {
      state.members = Array.isArray(members.value?.items) ? members.value.items : [];
    } else {
      const failure = errorOf(members.error);
      state.members = null;
      state.membersUnavailable = failure.code === 'SPINE_MEMBERSHIP_FORBIDDEN' || failure.status === 403
        ? 'Non hai il permesso di vedere il team: il server ha rifiutato la lettura, e questa non \u00E8 una lista vuota.'
        : humanReadError(failure, {
          failed: 'Il team non si \u00E8 potuto leggere. Riprova pi\u00F9 tardi: niente \u00E8 stato inventato al suo posto.',
        });
    }
  }

  /**
   * Voce 785aeb28bd18: agents and switches fill the second paint, beside
   * the roster already on screen — a slow effective never holds the team.
   * The statistic is not awaited here either — it fills in with
   * {@link loadStats}.
   * @param {{ agentsRead: Promise<any>, switchesRead: Promise<any> }} reads
   */
  async function loadRest(reads) {
    // backlog:33782ba68747: agents sit beside people; a failed or absent
    // read leaves the Team exactly as it was.
    state.agents = await reads.agentsRead;
    state.agentCatalog = Array.isArray(state.agents) && state.agents.length > 0 && typeof reads.catalogRead === 'function'
      ? await reads.catalogRead()
      : null;
    const switches = await reads.switchesRead;
    if (switches.ok) {
      state.overrides = Array.isArray(switches.value?.overrides) ? switches.value.overrides : [];
    } else {
      const failure = errorOf(switches.error);
      state.overrides = null;
      state.switchesUnavailable = humanReadError(failure, {
        failed: 'I permessi AI non si sono potuti leggere. Riprova pi\u00F9 tardi.',
        notComposed: 'I permessi AI non sono attivi in questo spazio: la schermata li mostra quando saranno attivi.',
      });
    }
    // backlog:b139d83617f3: the verdict the master switch obeys. A refused
    // read still carries the server's truth (a refusal with the ceiling
    // code locks like a 200 with it); anything unreadable or unshaped is
    // null and the stored permission stays the authority.
    const gate = await reads.gateRead;
    state.gate = gate.ok ? assistantGateOf(gate.value) : assistantGateOf(gate.error);
  }

  /**
   * The statistic after the data: connectors, customers and the profile
   * merge that formats the channel count. Never throws — {@link loadSpaceStat}
   * keeps a failed count as a missing enhancement, never a page error.
   * @param {{ statsRead: Promise<any> }} reads
   */
  async function loadStats(reads) {
    await reads.statsRead;
  }

  /**
   * Reread everything after a refused write without painting: the caller
   * reopens its confirmation on the fresh state and paints once. This is
   * the pre-two-phase `load()` the refusal paths called: same reset, same
   * reads, no render.
   */
  async function reload({ keepOverrides = null, keepMembers = null } = {}) {
    const space = readActiveSpace().trim();
    if (!resetLoadState(space)) return;
    if (Array.isArray(keepOverrides)) {
      // Same confirmed snapshot as refresh(): a write the 200 just
      // confirmed keeps its values while the re-read is out. The GET in
      // loadCore still replaces this with the server truth (or its error).
      state.overrides = keepOverrides.map((row) => ({ ...row }));
    }
    if (Array.isArray(keepMembers)) {
      // backlog:71a6574a review giro 3 (P1): the just-painted team stays in
      // state while the re-read is out — any render then paints the chosen
      // team, never «Team non disponibile.». The membership GET in loadCore
      // still replaces this with the server truth (or its error).
      state.members = keepMembers.map((row) => ({ ...row }));
    }
    // backlog:2de01913d276: one load reads once — the post-write reread
    // shares one coalescing wrapper like the entry load above.
    const readsClient = coalesceSpaceReads(client);
    const reads = beginReads(space, readsClient);
    // Voce 785aeb28bd18 (review indipendente su #1086, P2): overlap the
    // waves here only — start the card-statistic reads before the team data
    // lands (same coalescing wrapper: one read per path still holds), then
    // land the roster first and the statistic after. This path has no paint
    // in between (the caller repaints once on the fresh state), so
    // serializing here would bill the refusal repaint core+stat instead of
    // max(core,stat) as on main. The entry refresh() keeps the deferred
    // start so the roster still paints first.
    const stats = beginStatReads(space, reads, readsClient);
    await loadRoster(reads);
    await loadRest(reads);
    await loadStats(stats);
    state.statsPending = false;
    // backlog:71a6574a: the profile resolved with the stats above — the
    // self row reads it when the roster leaves it bare. The caller paints.
    state.profileMember = profileMemberOf(await stats.profileRead);
  }

  async function mutate(path, body) {
    state.busy = true;
    busyPath = path; // cta-loading: the button that wrote reads «…» on the re-render
    render();
    try {
      return await client.request(path, { method: 'POST', body });
    } finally {
      state.busy = false;
    }
  }
  let busyPath = '';
  const busyOn = (test) => state.busy && test(busyPath);

  /**
   * backlog:71a6574a (verifica Mac 11/11, punto 2): after a 200 the screen
   * paints the write at once — state and buttons come back with the new
   * values instead of staying grey through the re-read. Each helper applies
   * only what the 200 just confirmed; the refresh after it reconciles with
   * the server truth, so a wrong guess never sticks.
   */
  function applySwitchFlip(spaceId, key, to) {
    if (!Array.isArray(state.overrides)) return;
    const found = state.overrides.find(
      (row) => row !== null && typeof row === 'object' && row.spaceId === spaceId && row.permission === key,
    );
    if (found !== undefined) found.enabled = to === true;
    else state.overrides.push({ spaceId, permission: key, enabled: to === true });
  }
  /**
   * The team rows a 200 just confirmed, copied for the re-read: refresh()
   * and reload() reset the state first, and the copy paints until the
   * membership GET replaces it (backlog:71a6574a review giro 3, P1).
   * @returns {Array<any>|null}
   */
  function snapshotMembers() {
    return Array.isArray(state.members) ? state.members.map((row) => ({ ...row })) : null;
  }
  /**
   * The grant request is out but the 200 has not answered yet: the person
   * paints at once as «invio in corso», never as «invitato». A subject the
   * store already lists is left alone — a second row would be the invented
   * one, not this paint.
   */
  function markInviteSending(subject, role) {
    if (!Array.isArray(state.members)) return;
    const found = state.members.find((row) => row !== null && typeof row === 'object' && row.subject === subject);
    if (found !== undefined) return;
    state.members.push({ subject, role, status: INVITE_SENDING_STATUS });
  }
  /**
   * The 200 refused the grant (or never confirmed a status): drop the
   * «invio in corso» row so the re-read paints only the server truth.
   */
  function removeInviteSending(subject) {
    if (!Array.isArray(state.members)) return;
    const at = state.members.findIndex(
      (row) => row !== null && typeof row === 'object' && row.subject === subject && row.status === INVITE_SENDING_STATUS,
    );
    if (at >= 0) state.members.splice(at, 1);
  }
  function applyInvite(subject, role, status) {
    if (!Array.isArray(state.members)) return;
    const found = state.members.find((row) => row !== null && typeof row === 'object' && row.subject === subject);
    if (found !== undefined) {
      // The store already lists the subject (a re-read landed between the
      // 200 and this paint): the confirmed role and status still apply at
      // once.
      found.role = role;
      found.status = status;
      return;
    }
    state.members.push({ subject, role, status });
  }
  function applySuspensions(subjects) {
    if (!Array.isArray(state.members)) return;
    const wanted = new Set(subjects);
    for (const member of state.members) {
      if (member !== null && typeof member === 'object' && wanted.has(member.subject)) member.status = 'suspended';
    }
  }
  /**
   * The status the 200 just confirmed for an invited person: its own
   * status, or the nested membership's (the grant route answers
   * `{entity, binding, event}`, the status living on the entity). Null
   * when the answer confirms nothing — the caller then keeps the
   * «invio in corso» row until the re-read paints the server truth, and
   * never invents an «invited» the 200 did not confirm.
   * @param {unknown} answer
   * @returns {string|null}
   */
  function inviteStatusOf(answer) {
    const pick = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
    if (answer === null || typeof answer !== 'object') return null;
    const direct = pick(/** @type {{status?: unknown}} */ (answer).status);
    if (direct !== null) return direct;
    for (const key of ['entity', 'membership']) {
      const nested = /** @type {Record<string, unknown>} */ (answer)[key];
      if (nested !== null && typeof nested === 'object') {
        const confirmed = pick(/** @type {{status?: unknown}} */ (nested).status);
        if (confirmed !== null) return confirmed;
      }
    }
    return null;
  }

  function activeSpace() {
    const spaces = readSpaces();
    const id = readActiveSpace();
    return spaces.find((space) => space && space.id === id) ?? null;
  }

  function renderHeader(box) {
    box.appendChild(el(doc, 'p', { text: 'Spazi e accessi', cls: 'bo-kicker' }));
    box.appendChild(el(doc, 'h2', { text: 'Spazi di lavoro', cls: 'bo-spazi-title' }));
    box.appendChild(el(doc, 'p', {
      text: 'Passa da un\u2019attivit\u00E0 all\u2019altra senza uscire. Ogni spazio ha i suoi canali e clienti, e nessuno vede i dati degli altri; il team invece \u00E8 uno solo per tutta l\u2019organizzazione.',
      cls: 'bo-muted bo-spazi-lede',
    }));
  }

  function renderSpaces(box) {
    const cards = buildSpaziCards({ spaces: readSpaces(), activeSpaceId: readActiveSpace(), role: state.myRole });
    const grid = el(doc, 'div', { cls: 'bo-spazi-grid' });
    if (cards.length === 0) {
      grid.appendChild(el(doc, 'p', {
        text: 'Nessuno spazio in questa organizzazione: aggiungi uno spazio prima di continuare.',
        cls: 'bo-muted',
      }));
    }
    for (const card of cards) {
      const cell = el(doc, 'div', { cls: 'bo-spazi-card' });
      const head = el(doc, 'div', { cls: 'bo-spazi-head' });
      head.appendChild(el(doc, 'span', { text: card.initials, cls: `bo-space-badge ${card.badgeClass}` }));
      const names = el(doc, 'div', { cls: 'bo-spazi-names' });
      names.appendChild(el(doc, 'div', { text: card.name, cls: 'bo-spazi-name' }));
      if (card.description !== null) {
        names.appendChild(el(doc, 'div', { text: card.description, cls: 'bo-muted bo-spazi-desc' }));
      }
      head.appendChild(names);
      cell.appendChild(head);
      const stat = state.stats.get(card.id) ?? null;
      if (stat !== null) {
        // Visible text keeps the prototype pattern (C7); the title qualifies
        // the org-wide numbers so no card reads as per-space customers.
        cell.appendChild(el(doc, 'div', {
          text: stat,
          cls: 'bo-spazi-stat bo-muted',
          attrs: { title: 'canali di questo spazio; persone e clienti dell\u2019intera organizzazione' },
        }));
      }
      // Prototype 08: the card foot pairs \u00abTu: <ruolo>\u00bb with the badge or
      // the small dark \u00abApri\u00bb on the right.
      const foot = el(doc, 'div', { cls: 'bo-spazi-foot' });
      const you = el(doc, 'span', { text: 'Tu: ', cls: 'bo-muted bo-spazi-you' });
      // backlog:9d06eb1e174b: while the context read is out the role is a
      // skeleton, never «ruolo non riconosciuto» for the 2-7 s of the read.
      // backlog:2de01913d276: a failed context read (a 429, a refused
      // connection, a 5xx) is a read error with «Riprova», never
      // «ruolo non riconosciuto»: a network error is not an unknown role.
      // «ruolo non riconosciuto» stays only for a context that answered
      // without a role. The retry is the operator's: no automatic re-read.
      if (state.contextUnavailable !== null && !card.roleKnown && !state.contextPending) {
        you.appendChild(el(doc, 'strong', { text: 'non leggibile' }));
        you.appendChild(el(doc, 'span', { text: ` — ${state.contextUnavailable}`, cls: 'bo-muted' }));
        foot.appendChild(you);
        const retry = el(doc, 'button', {
          text: 'Riprova',
          cls: 'ui-btn ui-btn-secondary ui-btn-small bo-spazi-retry',
          attrs: { type: 'button' },
        });
        retry.addEventListener('click', () => { void refresh({ skeleton: true }); });
        foot.appendChild(retry);
      } else {
        if (card.roleKnown) you.appendChild(el(doc, 'strong', { text: card.role }));
        else if (state.contextPending) {
          you.setAttribute('aria-busy', 'true');
          you.appendChild(uiSkeleton(doc, { width: '64px' }));
        } else you.appendChild(el(doc, 'strong', { text: 'ruolo non riconosciuto' }));
        foot.appendChild(you);
      }
      if (card.active) {
        foot.appendChild(el(doc, 'span', { text: 'Stai lavorando qui', cls: 'bo-spazi-here' }));
      } else if (typeof deps.onPickSpace === 'function') {
        const open = el(doc, 'button', { text: 'Apri', cls: 'ui-btn ui-btn-primary ui-btn-small bo-spazi-open', attrs: { type: 'button' } });
        open.disabled = state.busy;
        open.addEventListener('click', () => {
          deps.onPickSpace(card.id);
          if (typeof navigate === 'function') navigate('#/');
          void refresh();
        });
        foot.appendChild(open);
      }
      cell.appendChild(foot);
      grid.appendChild(cell);
    }
    // C11: the dashed box stays last; its menu carries the verbatim C20
    // voices. Creation itself lives in the management console (no capability
    // here), so picking a voice never invents a space.
    // The new-space menu opens as a popover over the page (absolute on this
    // relative anchor), like the clienti and personalizzazione add menus:
    // opening it never pushes the grid or the panels below.
    const adder = el(doc, 'div', { cls: 'bo-spazi-card bo-spazi-adder', attrs: { style: 'position: relative;' } });
    const adderToggle = el(doc, 'button', {
      text: '+ Nuovo spazio di lavoro',
      cls: 'bo-spazi-quiet',
      attrs: {
        type: 'button',
        'data-menu': 'nuovo-spazio',
        'aria-haspopup': 'true',
        'aria-expanded': state.newSpaceMenuOpen ? 'true' : 'false',
      },
    });
    adderToggle.disabled = state.busy;
    adderToggle.addEventListener('click', (event) => {
      // The opening click bubbles to the document in a real browser: stop
      // it, or the outside closer would shut the menu just opened.
      event?.stopPropagation?.();
      const willOpen = !state.newSpaceMenuOpen;
      state.newSpaceMenuOpen = willOpen;
      if (willOpen) state.inviteMenuOpen = false;
      state.newSpaceNote = null;
      render();
      // Opening paints the menu new: move keyboard focus to its first voice
      // (review P2 on #753 — the claimed cure), so Esc and Tab continue from
      // inside the menu. Closing from the toggle replaces the toggle itself:
      // keep keyboard focus on it, so Tab continues from the button.
      if (willOpen) {
        const menuNode = mount.querySelector('div[aria-label="Nuovo spazio di lavoro"]');
        const firstVoice = menuNode && typeof menuNode.querySelector === 'function' ? menuNode.querySelector('button') : null;
        if (firstVoice && typeof firstVoice.focus === 'function') firstVoice.focus();
      } else focusToggle(newSpaceToggleSelector);
    });
    adderToggle.addEventListener('keydown', (event) => {
      if (event?.key === 'Escape' || event?.key === 'Esc') closeMenus(newSpaceToggleSelector);
    });
    adder.appendChild(adderToggle);
    if (state.newSpaceMenuOpen) {
      const menu = el(doc, 'div', {
        cls: 'ui-add-menu',
        attrs: {
          role: 'menu',
          'aria-label': 'Nuovo spazio di lavoro',
          style: 'position: absolute; top: calc(100% + 8px); left: 50%; transform: translateX(-50%); z-index: 30; margin: 0;',
        },
      });
      const aiVoice = uiAddOption(doc, { kind: 'ai', title: 'Crea con l\u2019AI', line: 'Descrivi l\u2019attivit\u00E0, propongo canali e team' });
      aiVoice.addEventListener('click', () => {
        state.newSpaceMenuOpen = false;
        state.newSpaceNote = null;
        say('La creazione con l\u2019AI non \u00E8 ancora pronta: crea lo spazio dalla console di gestione, poi invita qui il team.');
        render();
        focusToggle(newSpaceToggleSelector);
      });
      const manualVoice = uiAddOption(doc, { kind: 'manual', title: 'Compila manualmente', line: 'Nome e settore' });
      manualVoice.addEventListener('click', () => {
        state.newSpaceMenuOpen = false;
        state.newSpaceNote = 'I nuovi spazi si creano nella console di gestione: qui non \u00E8 stato creato nessuno spazio.';
        render();
        focusToggle(newSpaceToggleSelector);
      });
      menu.appendChild(aiVoice);
      menu.appendChild(manualVoice);
      trackMenuWrap(menu, newSpaceToggleSelector);
      adder.appendChild(menu);
    }
    if (state.newSpaceNote !== null) {
      adder.appendChild(el(doc, 'p', { text: state.newSpaceNote, cls: 'bo-muted' }));
    }
    grid.appendChild(adder);
    box.appendChild(grid);
  }

  /**
   * backlog:67e14a50efb6 (specs/account.md C13/C14): the calendar-and-channels
   * line of one team row — the shared state from `conns`, painted with text
   * only (createElement + textContent, never markup). An unreadable space
   * says why on the row instead of staying silently bare.
   * @param {{entries: Array<any>|null, unreadable: 'not-composed'|'failed'|null}} conns
   */
  function renderTeamConns(conns, statsOut) {
    const line = el(doc, 'div', { cls: 'bo-spazi-conns' });
    if (conns.entries !== null) {
      line.appendChild(el(doc, 'span', { text: teamCalendarState(conns.entries), cls: 'bo-spazi-calendar' }));
      for (const tile of teamChannelTiles(conns.entries)) {
        line.appendChild(el(doc, 'span', {
          text: tile.tile,
          cls: `ui-chip ${tile.tint} bo-spazi-tile`,
          attrs: { title: `${tile.label} di questo spazio` },
        }));
      }
      return line;
    }
    // backlog:2de01913d276: a count that never started failing is not a
    // failure — while the statistic reads are out the tiles wait for them.
    line.appendChild(el(doc, 'span', {
      text: statsOut === true
        ? 'Leggo canali e calendario…'
        : conns.unreadable === 'not-composed'
          ? 'Canali e calendario non sono attivi in questo spazio.'
          : 'Canali e calendario non leggibili al momento.',
      cls: 'bo-spazi-calendar',
    }));
    return line;
  }

  function renderTeam(box) {
    const section = el(doc, 'section', { cls: 'bo-spazi-section bo-spazi-panel bo-spazi-team-panel' });
    // Prototype 08: the team card head carries the green «Invita persona»,
    // which opens the invite form in place.
    const teamHead = el(doc, 'div', { cls: 'bo-spazi-teamhead' });
    teamHead.appendChild(el(doc, 'h3', { text: 'Team dell\u2019organizzazione' }));
    // C21: «Invita persona» opens a two-voice menu with verbatim subtitles.
    // Manual entry opens the existing inline spine form below; the AI voice
    // stays honest (no invention) until a capability exists.
    // The invite menu opens as a popover under its button (absolute on this
    // relative wrap), like every other add menu: opening it never pushes
    // the team list or the invite form below.
    const inviteWrap = el(doc, 'div', { cls: 'bo-spazi-invite-wrap', attrs: { style: 'position: relative; margin-left: auto;' } });
    const inviteToggle = el(doc, 'button', { text: 'Invita persona ▾', cls: 'cta bo-spazi-invite-toggle', attrs: { type: 'button', 'data-menu': 'invita-persona', 'aria-haspopup': 'true', 'aria-expanded': (state.inviteMenuOpen || state.inviteOpen) ? 'true' : 'false' } });
    inviteToggle.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      const wasMenuOpen = state.inviteMenuOpen;
      if (state.inviteMenuOpen) {
        state.inviteMenuOpen = false;
      } else if (state.inviteOpen) {
        state.inviteOpen = false;
      } else {
        state.inviteMenuOpen = true;
        state.newSpaceMenuOpen = false;
      }
      render();
      // Same promise as the new-space toggle: closing from the toggle keeps
      // keyboard focus on it.
      if (wasMenuOpen) focusToggle(inviteToggleSelector);
      else if (state.inviteMenuOpen) {
        // Opening paints the menu new: focus its first voice, as the
        // new-space menu does (backlog:5eea67c89cae).
        const menuNode = mount.querySelector('div[aria-label="Invita persona"]');
        const firstVoice = menuNode && typeof menuNode.querySelector === 'function' ? menuNode.querySelector('button') : null;
        if (firstVoice && typeof firstVoice.focus === 'function') firstVoice.focus();
      }
    });
    inviteToggle.addEventListener('keydown', (event) => {
      if (event?.key === 'Escape' || event?.key === 'Esc') closeMenus(inviteToggleSelector);
    });
    inviteWrap.appendChild(inviteToggle);
    teamHead.appendChild(inviteWrap);
    section.appendChild(teamHead);
    if (state.inviteMenuOpen) {
      const inviteMenu = el(doc, 'div', {
        cls: 'ui-add-menu bo-spazi-invite-menu',
        attrs: {
          role: 'menu',
          'aria-label': 'Invita persona',
          style: 'position: absolute; top: calc(100% + 6px); right: 0; z-index: 30; margin: 0;',
        },
      });
      const inviteAi = uiAddOption(doc, { kind: 'ai', title: 'Crea con l\u2019AI', line: 'Es. \u00ABLuca, vendite, solo Instagram e WhatsApp\u00BB' });
      inviteAi.addEventListener('click', () => {
        state.inviteMenuOpen = false;
        say('Gli inviti con l\u2019AI non sono ancora disponibili: usa Compila manualmente.');
        render();
        focusToggle(inviteToggleSelector);
      });
      const inviteManual = uiAddOption(doc, { kind: 'manual', title: 'Compila manualmente', line: 'Email e ruolo' });
      inviteManual.addEventListener('click', () => {
        state.inviteMenuOpen = false;
        state.inviteOpen = true;
        render();
        focusToggle(inviteToggleSelector);
      });
      inviteMenu.appendChild(inviteAi);
      inviteMenu.appendChild(inviteManual);
      trackMenuWrap(inviteMenu, inviteToggleSelector);
      inviteWrap.appendChild(inviteMenu);
    }
    section.appendChild(el(doc, 'p', {
      text: 'Lo stesso team per tutta l\u2019organizzazione: rimuovere sospende la persona nell\u2019intera organizzazione, non nel singolo spazio.',
      cls: 'bo-muted',
    }));
    if (state.members === null) {
      section.appendChild(el(doc, 'p', { text: state.membersUnavailable ?? 'Team non disponibile.', cls: 'bo-muted' }));
      // backlog:2de01913d276: a team the server refused (verifica 17/11: a
      // 429) offers «Riprova» beside the honest note — the retry is the
      // operator's, never an automatic re-read.
      if (state.membersUnavailable !== null) {
        const retry = el(doc, 'button', {
          text: 'Riprova',
          cls: 'ui-btn ui-btn-secondary ui-btn-small bo-spazi-retry',
          attrs: { type: 'button' },
        });
        retry.addEventListener('click', () => { void refresh({ skeleton: true }); });
        section.appendChild(retry);
      }
      box.appendChild(section);
      return;
    }
    // backlog:71a6574a: the self row borrows the session profile's name or
    // mailbox when the roster leaves it with a bare handle («khaoss85»).
    const rows = buildTeamRows(state.members, {
      selfSubject: state.selfSubject,
      selfName: state.profileMember !== null ? state.profileMember.name : null,
      selfEmail: state.profileMember !== null ? state.profileMember.email : null,
    });
    // backlog:67e14a50efb6 (specs/account.md C13/C14): every team row paints
    // this space's shared calendar state and channel tiles from the same
    // connectors answer the cards counted — the team is one per organization
    // while the channels live per space, so the line repeats on each row and
    // the titles say whose it is.
    const conns = state.spaceConns.get(readActiveSpace()) ?? { entries: null, unreadable: 'failed' };
    const connsOut = state.statsPending && conns.entries === null;
    const list = el(doc, 'div', { cls: 'bo-spazi-team' });
    if (state.selfSubject === null && rows.length > 0) {
      list.appendChild(el(doc, 'p', {
        text: 'Rimuovi non \u00E8 disponibile: non sono riuscito a verificare il tuo account. Ricarica la pagina per riprovare.',
        cls: 'bo-muted bo-spazi-remove-off',
      }));
    }
    if (rows.length === 0) {
      list.appendChild(el(doc, 'p', { text: 'Nessun membro oltre a te.', cls: 'bo-muted' }));
    }
    // backlog:6563edf41aab: possible duplicates read like the customer
    // cards — one spaced line per colliding name, never a merge and never a
    // removal advice: Rimuovi suspends the person in the whole organisation.
    for (const hint of duplicateTeamHints(rows)) {
      list.appendChild(el(doc, 'p', { text: `Possibile doppione: ${hint.text}`, cls: 'bo-muted bo-spazi-duplicate' }));
    }
    for (const row of rows) {
      const item = el(doc, 'div', { cls: 'bo-spazi-member' });
      const identity = el(doc, 'div', { cls: 'bo-spazi-identity' });
      identity.appendChild(el(doc, 'span', { text: row.initials, cls: 'bo-spazi-avatar', attrs: { 'aria-hidden': 'true' } }));
      const names = el(doc, 'div', { cls: 'bo-spazi-names' });
      // backlog:71a6574a (verifica Mac 11/11): name over email, always —
      // «Daniele Pelleri · attivo» never stands where the email belongs —
      // and the status lives in its own column beside the role. The email
      // line keeps the ellipsis (C13) with the full address in its title.
      names.appendChild(el(doc, 'div', { text: row.name, cls: 'bo-spazi-subject' }));
      if (row.email !== null) {
        names.appendChild(el(doc, 'div', { text: row.email, cls: 'bo-spazi-email', attrs: { title: row.email } }));
      } else if (row.access !== null) {
        // backlog:9d06eb1e174b: no real mailbox — the access kind still
        // tells same-named rows apart under the name.
        names.appendChild(el(doc, 'div', { text: row.access, cls: 'bo-spazi-access' }));
      }
      names.appendChild(renderTeamConns(conns, connsOut));
      identity.appendChild(names);
      item.appendChild(identity);
      item.appendChild(el(doc, 'span', { text: row.status, cls: 'bo-spazi-status' }));
      item.appendChild(el(doc, 'span', { text: row.role, cls: 'bo-spazi-role' }));
      if (state.confirmRemove !== null && row.subjects.includes(state.confirmRemove)) {
        const retry = state.removeRetry !== null && row.subjects.includes(state.removeRetry.subject)
          ? state.removeRetry
          : null;
        const confirmBox = el(doc, 'div', { cls: 'bo-spazi-confirm' });
        confirmBox.appendChild(el(doc, 'p', {
          text: `Rimuovere ${row.name} dal team? La sospensione vale per l\u2019intera organizzazione. Il motivo resta registrato.`,
          cls: 'bo-muted',
        }));
        if (retry !== null) {
          confirmBox.appendChild(el(doc, 'p', { text: retry.note, cls: 'bo-spazi-refusal', attrs: { role: 'alert' } }));
          refusalPainted = true;
        }
        const reason = el(doc, 'input', {
          cls: 'bo-spazi-input',
          attrs: { type: 'text', placeholder: 'Motivo (obbligatorio)', 'aria-label': `Motivo della rimozione di ${row.name}` },
        });
        if (retry !== null) reason.value = retry.reason;
        confirmBox.appendChild(reason);
        const yes = el(doc, 'button', {
          text: retry !== null ? 'Riprova' : 'Conferma rimozione',
          cls: 'bo-spazi-danger',
          attrs: { type: 'button' },
        });
        yes.disabled = state.busy;
        if (busyOn((path) => path.endsWith('/suspend'))) uiMarkBusy(yes, 'Rimuovo…');
        yes.addEventListener('click', async () => {
          const motive = String(reason.value ?? '').trim();
          if (motive === '') {
            say('Serve un motivo: senza, il server rifiuta la rimozione.', true);
            return;
          }
          // One person may hold several subjects: each is suspended through
          // the same spine route, one at a time (mutate holds the busy flag),
          // and every outcome is collected — a refusal never hides what
          // already happened. Riprova then asks only for what was refused:
          // the reloaded roster no longer lists a suspended subject as live.
          /** @type {Array<{subject: string, failure: any}>} */
          const refused = [];
          for (const subjectId of row.removable) {
            try {
              await mutate(`/api/spine/memberships/${encodeURIComponent(subjectId)}/suspend`, { reason: motive });
            } catch (error) {
              refused.push({ subject: subjectId, failure: errorOf(error) });
            }
          }
          if (refused.length === 0) {
            say(`${row.name} rimosso dal team.`);
            state.confirmRemove = null;
            state.removeRetry = null;
            // backlog:71a6574a: the 200s suspended every subject — the row
            // reads sospeso now with live buttons; the refresh reconciles.
            applySuspensions(row.removable);
            // Review giro 2 (P2): the confirmed overrides snapshot survives
            // the refresh like on the flip path — a click while the re-read
            // is out never paints «Permessi non disponibili.».
            const confirmedRemoval = Array.isArray(state.overrides)
              ? state.overrides.map((row) => ({ ...row }))
              : null;
            // backlog:71a6574a review giro 3 (P1): the suspended team paints
            // on while the re-read is out.
            const keptRemovalMembers = snapshotMembers();
            render();
            await refresh({ keepOverrides: confirmedRemoval, keepMembers: keptRemovalMembers });
            return;
          }
          const total = row.removable.length;
          const done = total - refused.length;
          const why = humanWriteError(refused[0].failure, {
            failed: writeFailedText(refused[0].failure, total === 1
              ? 'La rimozione non \u00E8 riuscita. Riprova pi\u00F9 tardi.'
              : 'Il server ha rifiutato la sospensione.'),
          });
          const note = total === 1
            ? why
            : done === 0
              ? `Nessuno dei ${total} account di ${row.name} \u00E8 stato sospeso. ${why}`
              : `${row.name}: account sospesi ${done} su ${total}, rifiutati ${refused.length}. ${why} Riprova sospende solo quelli rifiutati.`;
          // One message, inside the row that failed; a toast only if it cannot show.
          // backlog:71a6574a: the subjects the server took read sospeso now;
          // the reload after it reconciles every row with the server truth.
          const refusedSubjects = new Set(refused.map((entry) => entry.subject));
          applySuspensions(row.removable.filter((subject) => !refusedSubjects.has(subject)));
          // Review giro 2 (P2): the confirmed overrides snapshot survives the
          // reload like on the flip path — a click while the re-read is out
          // never paints «Permessi non disponibili.».
          const confirmedPartial = Array.isArray(state.overrides)
            ? state.overrides.map((row) => ({ ...row }))
            : null;
          // backlog:71a6574a review giro 3 (P1): the partly suspended team
          // paints on while the re-read is out.
          const keptPartialMembers = snapshotMembers();
          render();
          await reload({ keepOverrides: confirmedPartial, keepMembers: keptPartialMembers });
          // reload() closes every confirmation: reopen this one on a subject
          // that is still there, with the refusal and the motive kept.
          state.confirmRemove = refused[0].subject;
          state.removeRetry = { subject: refused[0].subject, reason: motive, note };
          render();
          sayIfHidden(note);
        });
        const no = el(doc, 'button', { text: 'Annulla', cls: 'bo-spazi-quiet', attrs: { type: 'button' } });
        no.addEventListener('click', () => { state.confirmRemove = null; state.removeRetry = null; render(); });
        confirmBox.appendChild(yes);
        confirmBox.appendChild(no);
        item.appendChild(confirmBox);
      } else if (state.selfSubject !== null && !row.self) {
        // backlog:9d06eb1e174b: never «Rimuovi» on one's own account — and
        // fail closed (review Muse #897 giro 2): while who «Tu» is stays
        // unknown (context unread, failed or without a subject) no row
        // offers it; the note above the list says why.
        const remove = el(doc, 'button', { text: 'Rimuovi', cls: 'bo-spazi-quiet', attrs: { type: 'button' } });
        remove.disabled = state.busy;
        remove.addEventListener('click', () => { state.confirmRemove = row.subject; state.removeRetry = null; render(); });
        item.appendChild(remove);
      }
      list.appendChild(item);
    }
    section.appendChild(list);
    const agentRows = renderTeamAgentRows(doc, state.agents, state.agentCatalog);
    if (agentRows) section.appendChild(agentRows);

    const invite = el(doc, 'div', { cls: `bo-spazi-invite${state.inviteOpen || state.inviteRefusal !== null ? ' open' : ''}` });
    invite.appendChild(el(doc, 'h4', { text: 'Invita persona' }));
    const subject = el(doc, 'input', {
      cls: 'bo-spazi-input',
      attrs: { type: 'text', placeholder: 'Email o account Google della persona', 'aria-label': 'Identificativo della persona da invitare' },
    });
    invite.appendChild(subject);
    const role = el(doc, 'select', { cls: 'bo-spazi-input', attrs: { 'aria-label': 'Ruolo del nuovo membro' } });
    const roleNames = Array.isArray(state.roles) && state.roles.length > 0
      ? state.roles
      : ['owner', 'operator', 'observer'];
    for (const name of roleNames) {
      const option = el(doc, 'option', { text: spaceRoleLabel(name), attrs: { value: name } });
      role.appendChild(option);
    }
    try { role.value = 'operator'; } catch { /* keep the rendered order */ }
    invite.appendChild(role);
    const reason = el(doc, 'input', {
      cls: 'bo-spazi-input',
      attrs: { type: 'text', placeholder: 'Motivo (obbligatorio, resta registrato)', 'aria-label': 'Motivo dell\u2019invito' },
    });
    invite.appendChild(reason);
    const send = el(doc, 'button', { text: 'Invita', cls: 'bo-spazi-open', attrs: { type: 'button' } });
    send.disabled = state.busy;
    if (busyOn((path) => path === '/api/spine/memberships')) uiMarkBusy(send, 'Invito…');
    send.addEventListener('click', async () => {
      const who = String(subject.value ?? '').trim();
      const picked = String(role.value ?? '').trim() || 'operator';
      const motive = String(reason.value ?? '').trim();
      if (who === '' || motive === '') {
        say('Servono la persona e il motivo: senza motivo, il server rifiuta l\u2019invito.', true);
        return;
      }
      // backlog:71a6574a review giro 4 (P1): the row paints now, before
      // the 200, as «invio in corso» — never as «invitato», which only a
      // 200 may confirm. The pending row rides the same keepMembers
      // snapshot as the giro 3 cure, so one source of truth covers it.
      markInviteSending(who, picked);
      render();
      try {
        const answer = await mutate('/api/spine/memberships', { subject: who, role: picked, reason: motive });
        say(`${who} invitato come ${spaceRoleLabel(picked)}.`);
        // backlog:71a6574a: the 200 created the membership — the row paints
        // now with live buttons; the refresh after it reconciles. Only a
        // status the 200 confirmed replaces the pending row, otherwise the
        // pending row stays until the re-read paints the server truth.
        const confirmed = inviteStatusOf(answer);
        if (confirmed !== null) {
          removeInviteSending(who);
          applyInvite(who, picked, confirmed);
        }
        // Review giro 2 (P2): the confirmed overrides snapshot survives the
        // refresh like on the flip path — a click while the re-read is out
        // never paints «Permessi non disponibili.».
        const confirmedInvite = Array.isArray(state.overrides)
          ? state.overrides.map((row) => ({ ...row }))
          : null;
        // backlog:71a6574a review giro 3 (P1): the invited team paints on
        // while the re-read is out.
        const keptInviteMembers = snapshotMembers();
        render();
        await refresh({ keepOverrides: confirmedInvite, keepMembers: keptInviteMembers });
        return;
      } catch (error) {
        const failure = errorOf(error);
        const message = humanWriteError(failure, { failed: writeFailedText(failure, 'L’invito non è riuscito. Riprova più tardi.') });
        // One message, inside the form that failed; a toast only if it cannot show.
        // Review giro 2 (P2): same confirmed snapshot as above — the refused
        // invite still rereads, but the switches stay painted meanwhile.
        const confirmedInviteRefusal = Array.isArray(state.overrides)
          ? state.overrides.map((row) => ({ ...row }))
          : null;
        // backlog:71a6574a review giro 3 (P1): the refused invite changed
        // nothing, so the team in state is the truth to keep. The pending
        // «invio in corso» row goes first: a refused grant leaves no row.
        removeInviteSending(who);
        const keptInviteRefusalMembers = snapshotMembers();
        await reload({ keepOverrides: confirmedInviteRefusal, keepMembers: keptInviteRefusalMembers });
        state.inviteRefusal = message;
        render();
        sayIfHidden(message);
        return;
      }
    });
    invite.appendChild(send);
    if (state.inviteRefusal !== null) {
      invite.appendChild(el(doc, 'p', { text: state.inviteRefusal, cls: 'bo-spazi-refusal', attrs: { role: 'alert' } }));
      refusalPainted = true;
    }
    invite.appendChild(el(doc, 'p', {
      text: 'Nessuna email parte da qui: la persona entra con il suo account Google al primo accesso.',
      cls: 'bo-muted',
    }));
    section.appendChild(invite);
    box.appendChild(section);
  }

  function renderSwitches(box, space) {
    const section = el(doc, 'section', { cls: 'bo-spazi-section bo-spazi-panel bo-spazi-ai-panel' });
    section.appendChild(el(doc, 'h3', { text: '\u2726 Cosa pu\u00F2 fare l\u2019AI' }));
    if (state.overrides === null) {
      // Voce 785aeb28bd18: the roster paints before effective lands, so the
      // AI panel waits honestly beside it — a read still out is «Leggo…»,
      // never a failure (mirrors the team tiles' «Leggo canali e
      // calendario…» while the statistic is out).
      section.appendChild(el(doc, 'p', { text: state.switchesUnavailable ?? 'Leggo i permessi AI…', cls: 'bo-muted' }));
      box.appendChild(section);
      return;
    }
    // The master switch (backlog:2c3156a47f8e) renders first and its state
    // is the panel's headline: with the master off the five stay visible
    // with their own honest values but disabled, because they decide
    // nothing until the master is back on.
    // backlog:b139d83617f3: the stored switch corrected by the gate — a
    // ceiling-kept space reads off and locked, with who can enable it,
    // never «finché non la riaccendi» (there is nothing to re-flip here).
    // The locked line branches on the viewer role like the Assistente
    // panel: the titolare is told where to turn it on, never to ask
    // themself (review rev-agent-crm-1126-4389fec29d94 P1).
    const verdict = aiMasterVerdict({ storedOn: masterEnabled(space.id, state.overrides), gate: state.gate });
    const master = verdict.on;
    const lockedNotice = state.myRole === 'owner'
      ? ASSISTANT_SPACE_DISABLED_OWNER_NOTICE
      : ASSISTANT_SPACE_DISABLED_NOTICE;
    section.appendChild(el(doc, 'p', {
      text: master
        ? `AI dello spazio: accesa. Vale per tutto lo spazio ${space.name}. Quello che \u00E8 spento diventa una proposta da approvare.`
        : verdict.locked
          ? `AI dello spazio: spenta. Vale per tutto lo spazio ${space.name}. ${lockedNotice}`
          : `AI dello spazio: spenta. Vale per tutto lo spazio ${space.name}: le azioni dell\u2019AI diventano proposte da approvare, finch\u00E9 non la riaccendi; quello che fai tu resta com\u2019è.`,
      cls: 'bo-muted',
    }));
    const switches = [
      {
        key: SPAZI_AI_MASTER.key,
        label: SPAZI_AI_MASTER.label,
        line: SPAZI_AI_MASTER.line,
        enabled: master,
        master: true,
      },
      ...effectiveSwitches(space.id, state.overrides),
    ];
    const list = el(doc, 'div', { cls: 'bo-spazi-switches' });
    for (const entry of switches) {
      const row = el(doc, 'div', { cls: 'bo-spazi-switch' });
      const texts = el(doc, 'div', { cls: 'bo-spazi-texts' });
      texts.appendChild(el(doc, 'div', { text: entry.label, cls: 'bo-spazi-label' }));
      texts.appendChild(el(doc, 'div', { text: entry.line, cls: 'bo-muted' }));
      row.appendChild(texts);
      const toggle = el(doc, 'button', {
        cls: 'bo-spazi-toggle',
        attrs: { type: 'button', role: 'switch', 'aria-checked': entry.enabled ? 'true' : 'false', 'aria-label': entry.label },
      });
      // backlog:1cfc68175ab7: with the space AI off the five decide
      // nothing, so none of them reads on (green): each shows off and «in
      // pausa», and keeps its own value for when the AI is back on.
      const paused = master === false && entry.master !== true;
      if (paused) {
        toggle.setAttribute('aria-checked', 'false');
        toggle.setAttribute('data-paused', 'true');
        texts.appendChild(el(doc, 'div', {
          // backlog:b139d83617f3: under the ceiling lock nothing «riparte
          // quando riaccendi» — flipping is refused up there, so every
          // paused switch says only that it is paused.
          text: verdict.locked || !entry.enabled
            ? 'In pausa finch\u00E9 l\u2019AI dello spazio \u00E8 spenta.'
            : 'In pausa: riparte acceso quando riaccendi l\u2019AI.',
          cls: 'bo-spazi-paused',
        }));
      }
      toggle.setAttribute('data-on', entry.enabled && !paused ? 'true' : 'false');
      // backlog:b139d83617f3: the locked master is not flippable — the flip
      // would be refused by the ceiling, so no confirm opens for it.
      toggle.disabled = state.busy || paused || (verdict.locked && entry.master === true);
      toggle.addEventListener('click', () => {
        state.confirmFlip = { key: entry.key, to: !entry.enabled };
        state.switchRefusal = null;
        render();
      });
      const knob = el(doc, 'span', { cls: 'bo-spazi-knob' });
      toggle.appendChild(knob);
      row.appendChild(toggle);
      list.appendChild(row);
      if (state.confirmFlip !== null && state.confirmFlip.key === entry.key) {
        const pending = state.confirmFlip;
        const confirmBox = el(doc, 'div', { cls: 'bo-spazi-confirm' });
        confirmBox.appendChild(el(doc, 'p', {
          text: entry.master === true
            ? (pending.to
              ? 'Accendere l\u2019AI dello spazio? Da accesa, i cinque interruttori decidono uno per uno.'
              : 'Spegnere l\u2019AI dello spazio? Da spenta, le azioni dell\u2019AI diventano proposte da approvare; quello che fai tu resta com\u2019è.')
            : (pending.to
              ? `Accendere \u00AB${entry.label}\u00BB? Da accesa, l\u2019AI agisce da sola.`
              : `Spegnere \u00AB${entry.label}\u00BB? Da spenta, diventa una proposta da approvare.`),
          cls: 'bo-muted',
        }));
        const yes = el(doc, 'button', { text: 'Conferma', cls: 'bo-spazi-open', attrs: { type: 'button' } });
        yes.disabled = state.busy;
        if (busyOn((path) => path === '/api/space-permissions/set-permission')) uiMarkBusy(yes, 'Salvo…');
        yes.addEventListener('click', async () => {
          let confirmed = null;
          let keptMembers = null;
          try {
            await mutate('/api/space-permissions/set-permission', {
              spaceId: space.id,
              permission: pending.key,
              enabled: pending.to ? 'on' : 'off',
            });
            say(`\u00AB${entry.label}\u00BB ${pending.to ? 'accesa' : 'spenta'}.`);
            // backlog:71a6574a: the 200 applied the flip — paint it now with
            // live buttons; the refresh after it reconciles with the server.
            // Review giro 1 (P2): the refresh clears the reads, so a click
            // while the re-read is out painted «Permessi non disponibili.»
            // instead of opening its confirm. The confirmed snapshot below
            // paints until the GET lands; the server truth still wins.
            applySwitchFlip(space.id, pending.key, pending.to);
            confirmed = Array.isArray(state.overrides)
              ? state.overrides.map((row) => ({ ...row }))
              : null;
            // backlog:71a6574a review giro 3 (P1): the team paints on while
            // the flip re-read is out, like the confirmed switches above.
            keptMembers = snapshotMembers();
            render();
          } catch (error) {
            const failure = errorOf(error);
            // A server that cannot take the change right now (a 5xx with
            // its own code, e.g. OPERATION_APP_UNAVAILABLE) says so; a
            // refusal keeps its text; «Connessione non riuscita» only when
            // no answer came at all (humanWriteError draws that line).
            const message = humanWriteError(failure, { failed: writeFailedText(failure, 'La modifica non \u00E8 riuscita. Riprova pi\u00F9 tardi.') });
            // One message, under the switch that failed; a toast only if it cannot show.
            // backlog:71a6574a review giro 3 (P1): the refused flip changed
            // nothing, so the team in state is the truth to keep — only the
            // overrides snapshot stays out (review P2, seguito).
            keptMembers = snapshotMembers();
            await reload({ keepMembers: keptMembers });
            state.confirmFlip = null;
            state.switchRefusal = { key: pending.key, message };
            render();
            sayIfHidden(message);
            return;
          }
          state.confirmFlip = null;
          await refresh({ keepOverrides: confirmed, keepMembers: keptMembers });
          // backlog 3136d15da7bd: a flipped switch may be the space AI
          // master — the top AI bar re-reads it at once instead of naming
          // questions while the AI is off (or hiding that it is back on).
          if (typeof deps.onSwitches === 'function') {
            try {
              deps.onSwitches();
            } catch {
              // The bar keeps its last words; the panel already said them.
            }
          }
        });
        const no = el(doc, 'button', { text: 'Annulla', cls: 'bo-spazi-quiet', attrs: { type: 'button' } });
        no.addEventListener('click', () => { state.confirmFlip = null; state.switchRefusal = null; render(); });
        confirmBox.appendChild(yes);
        confirmBox.appendChild(no);
        list.appendChild(confirmBox);
      }
      if (state.switchRefusal !== null && state.switchRefusal.key === entry.key && state.confirmFlip === null) {
        list.appendChild(el(doc, 'p', { text: state.switchRefusal.message, cls: 'bo-spazi-refusal', attrs: { role: 'alert' } }));
        refusalPainted = true;
      }
    }
    section.appendChild(list);
    box.appendChild(section);
  }

  // Every refresh stamps its own generation and snapshots the mount's
  // children. While its requests are in flight the operator may open another
  // module, which renders into the same shared mount (the catalog and clienti
  // views keep a token for their own reloads; a token alone cannot see a
  // takeover from another view). A late answer renders only when it is still
  // the newest refresh AND the mount still holds exactly what it held before
  // the load — otherwise the shell moved on and this screen stays out.
  let generation = 0;
  const childrenOf = () => Array.from(mount?.childNodes ?? []);

  // review #830 P2: the nodes this view painted last. A menu opened while
  // the first reads are pending repaints the mount from inside this view;
  // that is still this screen, so the late answer must paint over it.
  /** @type {Array<any> | null} */
  let lastPaint = null;
  const sameNodes = (left, right) => Array.isArray(left) && Array.isArray(right)
    && left.length === right.length && left.every((node, index) => node === right[index]);

  function render() {
    paint();
    lastPaint = childrenOf();
  }

  // Voce 785aeb28bd18 (review indipendente su #1112, P2): the fill-in
  // paints below replace whole panels while the operator may be typing —
  // typing never replaces DOM nodes, so the mount guards cannot see it and
  // a late paint would silently clear the invite form or a removal reason.
  // Unsubmitted field values (and focus) therefore survive those paints:
  // snapshotted from the live DOM before, restored onto the fresh nodes
  // after, keyed by tag and aria-label. Only childNodes/tagName/value/focus
  // are used — real-DOM surface, so the tests exercise the same path. The
  // first paint after resetLoadState keeps fresh-state semantics (a form
  // consumed by its submit reopens empty); only the fill-in paints on the
  // same state preserve drafts.
  function snapshotDrafts() {
    const drafts = [];
    const walk = (node) => {
      for (const child of node?.childNodes ?? []) {
        if (child !== null && typeof child === 'object'
          && (child.tagName === 'INPUT' || child.tagName === 'SELECT' || child.tagName === 'TEXTAREA')) {
          drafts.push({
            tag: child.tagName,
            label: typeof child.getAttribute === 'function' ? child.getAttribute('aria-label') : null,
            value: typeof child.value === 'string' ? child.value : '',
            focused: doc !== null && doc.activeElement === child,
          });
        }
        walk(child);
      }
    };
    walk(mount);
    return drafts;
  }
  function restoreDrafts(drafts) {
    if (!Array.isArray(drafts) || drafts.length === 0) return;
    const used = new Set();
    const labelOf = (node) => (typeof node.getAttribute === 'function' ? node.getAttribute('aria-label') : null);
    const walk = (node) => {
      for (const child of node?.childNodes ?? []) {
        if (child !== null && typeof child === 'object'
          && (child.tagName === 'INPUT' || child.tagName === 'SELECT' || child.tagName === 'TEXTAREA')) {
          const index = drafts.findIndex((entry, at) => !used.has(at)
            && entry.tag === child.tagName && entry.label === labelOf(child));
          if (index !== -1) {
            used.add(index);
            try {
              child.value = drafts[index].value;
            } catch {
              // A field that refuses its draft never breaks the paint.
            }
            if (drafts[index].focused) {
              try {
                child.focus();
              } catch {
                // Focus is a courtesy: the draft above is what must survive.
              }
            }
          }
        }
        walk(child);
      }
    };
    walk(mount);
  }

  function paint() {
    refusalPainted = false;
    liveMenuWraps.length = 0;
    clear();
    const space = activeSpace();
    mount.appendChild(settingsTabs(doc, { activeId: 'spazi-accessi', fixCount: state.fixCount, navigate: typeof navigate === 'function' ? navigate : () => {} }));
    renderHeader(mount);
    renderSpaces(mount);
    if (space === null) {
      mount.appendChild(el(doc, 'p', {
        text: 'Scegli uno spazio per vederne il team e i permessi AI.',
        cls: 'bo-muted',
      }));
      return;
    }
    // Team and AI panels sit side by side on wide screens (flex row, team
    // 1.5fr + AI 1fr, like prototype screen 08) and stack in one column
    // under 700px. The panels wrap instead of overflowing in between.
    const panels = el(doc, 'div', { cls: 'bo-spazi-panels' });
    if (state.loading) {
      renderSkeleton(panels);
    } else {
      renderTeam(panels);
      renderSwitches(panels, space);
    }
    mount.appendChild(panels);
  }

  /**
   * The team and AI panels while their reads are pending
   * (backlog:1a96094db71d): the same two cards with their titles and grey
   * bars, marked busy — never a fake row, never a switch that can be
   * flipped before its value is known.
   * @param {any} box
   */
  function renderSkeleton(box) {
    box.setAttribute('aria-busy', 'true');
    const panels = [
      { cls: 'bo-spazi-team-panel', title: 'Team dell\u2019organizzazione', rows: 3 },
      { cls: 'bo-spazi-ai-panel', title: '\u2726 Cosa pu\u00F2 fare l\u2019AI', rows: 6 },
    ];
    for (const panel of panels) {
      const section = el(doc, 'section', { cls: `bo-spazi-section bo-spazi-panel ${panel.cls}`, attrs: { 'data-skeleton': 'true' } });
      section.appendChild(el(doc, 'h3', { text: panel.title }));
      for (let index = 0; index < panel.rows; index += 1) {
        const row = el(doc, 'div', { cls: 'bo-spazi-skeleton-row' });
        row.appendChild(uiSkeleton(doc, { width: index % 2 === 0 ? '70%' : '50%', block: true }));
        section.appendChild(row);
      }
      box.appendChild(section);
    }
  }

  async function refresh({ skeleton = false, keepOverrides = null, keepMembers = null } = {}) {
    const mine = (generation += 1);
    const space = readActiveSpace().trim();
    // A space change drops the previous space's count before anything
    // paints: the tabs never wear another space's badge, not even briefly.
    if (state.fixSpace !== space) {
      state.fixSpace = space;
      state.fixCount = null;
    }
    // backlog:1a96094db71d: the badge count reads beside the page, never
    // after it. Voce 19c2e22a64a1 (1): it counts this space live, and a
    // space move mid-read keeps the unknown state instead of painting
    // another space's late count.
    // backlog:2de01913d276: one load reads once — every read of this load
    // shares one coalescing wrapper, so profile and members leave exactly
    // once per load (verifica 17/11: 11 caricamenti in 60 s dopo un 429).
    const readsClient = coalesceSpaceReads(client);
    const hasSpace = resetLoadState(space);
    if (Array.isArray(keepOverrides)) {
      // Review giro 1 (P2): a write the 200 just confirmed keeps its
      // snapshot while the re-read is out — a click then paints against
      // confirmed values, never «Permessi non disponibili.». The GET in
      // loadCore still replaces this with the server truth (or its error).
      state.overrides = keepOverrides.map((row) => ({ ...row }));
    }
    if (Array.isArray(keepMembers)) {
      // backlog:71a6574a review giro 3 (P1): same promise for the team — the
      // just-painted rows stay in state while the re-read is out, never
      // «Team non disponibile.». The membership GET in loadCore still
      // replaces this with the server truth (or its error).
      state.members = keepMembers.map((row) => ({ ...row }));
    }
    // backlog:30f7ce51c87a: one aggregate per load, shared by both waves —
    // the data reads it first, the statistic reuses its sections after.
    const shared = hasSpace ? beginShared(space, readsClient) : null;
    const reads = hasSpace ? beginReads(space, readsClient, shared) : null;
    // backlog:30f7ce51c87a: the badge counts from the same summary the page
    // reads — no extra round trips. Without a summary (or a failed one) the
    // load falls back to the single reads, badge included.
    const countRead = reads !== null && reads.fixRead !== undefined
      ? reads.fixRead
      : (space !== '' ? loadFixCount(readsClient, { spaceId: space }) : Promise.resolve(null));
    // Voce 785aeb28bd18: the card statistic starts only after the data below
    // landed and painted — never beside the roster. (Review indipendente su
    // #1086, P3: the statsDone pre-render flip is gone — the statistic can
    // no longer land before the first data paint, so the dead branch went
    // with it and the first paint below is always stats-pending.)
    let stats = null;
    const startStats = () => {
      if (stats !== null || reads === null) return stats;
      stats = beginStatReads(space, reads, readsClient, shared);
      return stats;
    };
    // backlog:1a96094db71d: on entry the page paints at once — tabs,
    // header, space cards and a skeleton where team and AI switches will
    // be — instead of «Carico…» for the whole of the reads. A refresh after
    // a write keeps the screen as it is until the answer lands.
    if (skeleton && space !== '') {
      state.loading = true;
      render();
    }
    const before = childrenOf();
    // Voce 785aeb28bd18 (verifica Mac 20/11 sul live c089949 con #1086:
    // effective arriva ultima a 2,5-5 s e il roster aspetta): the roster —
    // role and team only — paints as soon as its reads land, never behind
    // agents, switches, the fix count or the statistic (verifica 13/11:
    // 7,6 s for the same hold on the whole data).
    if (reads !== null) await loadRoster(reads);
    // Only the newest refresh decides the loading state: an older one
    // landing late never lifts a newer one's skeleton.
    if (mine !== generation) return;
    state.loading = false;
    // Paint only while the mount still holds this screen: what it held
    // when the reads started, or what this view painted since (a menu
    // opened meanwhile). Anything else is another screen: stay out.
    const now = childrenOf();
    if (!sameNodes(now, before) && !sameNodes(now, lastPaint)) return;
    render();
    if (reads === null) return;
    // Voce 785aeb28bd18: agents, switches and the badge fill the second
    // paint beside the roster already on screen — from this load's reads,
    // never a reread. «Da sistemare» lands here, after the roster painted:
    // it never holds the team, and the team never waits for it.
    await loadRest(reads);
    const count = await countRead;
    if (mine !== generation) return;
    if (space !== '' && readActiveSpace().trim() === space) state.fixCount = count;
    if (!sameNodes(childrenOf(), lastPaint)) return;
    // Review indipendente su #1112 (P2): the operator may be typing in the
    // invite form or a removal reason while this fill-in paint lands.
    const drafts = snapshotDrafts();
    render();
    restoreDrafts(drafts);
    // Voce 785aeb28bd18: the second wave starts only now that the data is
    // on screen — the roster never queued behind the card reads.
    const statsNow = startStats();
    // The statistic fills its tiles and the card line late. A space move
    // meanwhile belongs to the newer refresh; a repaint with nothing new
    // to show would only steal focus.
    // backlog:2de01913d276: whether the paint above still waited for the
    // statistic. The stat data can land between that paint and the snapshot
    // below (set into state while the data paint is on screen): the rows
    // then still read «Leggo canali…» and skipping the second paint would
    // freeze that waiting line. Skip only when the first paint already
    // showed the final state.
    const paintedPending = state.statsPending;
    const statBefore = state.stats.get(space);
    const connsBefore = state.spaceConns.get(space);
    if (statsNow !== null) await loadStats(statsNow);
    state.statsPending = false;
    // backlog:71a6574a: the profile resolved with the stats above — the
    // self row reads its name or mailbox when the roster leaves it bare.
    const profileMember = profileMemberOf(statsNow !== null ? await statsNow.profileRead : null);
    const profileChanged = (profileMember?.name ?? null) !== (state.profileMember?.name ?? null)
      || (profileMember?.email ?? null) !== (state.profileMember?.email ?? null);
    state.profileMember = profileMember;
    if (mine !== generation) return;
    if (space === '' || readActiveSpace().trim() !== space) return;
    if (!paintedPending && !profileChanged && state.stats.get(space) === statBefore && state.spaceConns.get(space) === connsBefore) return;
    if (!sameNodes(childrenOf(), lastPaint)) return;
    // Review indipendente su #1112 (P2): same draft preservation as the
    // fill-in paint above — the operator may still be typing.
    const statDrafts = snapshotDrafts();
    render();
    restoreDrafts(statDrafts);
  }

  async function renderView() {
    await refresh({ skeleton: true });
  }

  return { render: renderView };
}
