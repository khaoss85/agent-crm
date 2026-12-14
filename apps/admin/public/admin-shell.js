// @ts-check

import { readSessionProfile, sessionRoleLabel } from './admin-session.js';
import { el, uiAddOption, uiBusy, uiIcon, uiTabs } from './admin-ui.js'; // BO-F6-02: the single component library.
import { createCommandMenu } from './admin-cmdk.js';
import { moduleScreenLabel } from './admin-labels.js';
import { AGENT_MENTION_NEUTRAL, agentMentionPlaceholder } from './admin-agenti.js'; // MEM_ACC_REUSE: the team-agent placeholder lives with the team.
import { buildTeamRows, duplicateTeamHints } from './admin-labels.js'; // backlog:6563edf41aab (d): the Impostazioni count reads the same team rows the Spazi view paints.
import { isNotComposedFailure } from './admin-core.js'; // backlog:797922a0c15e: the shared 404/NOT_FOUND predicate, so the badge reads "not composed" like every other screen.

// BO-F0-02 — Backoffice shell and navigation model (sidebar, topbar, spaces).
//
// Reference: the approved backoffice prototype (sidebar on every screen with
// a space selector, Oggi, the "Moduli nativi / Moduli personalizzati" groups,
// "+ Nuovo modulo", "Impostazioni" with a badge and a user row with logout;
// topbar with the path and the AI bar entry). The bar opens the BO-F0-04
// assistant panel (apps/admin/public/admin-assistant.js); without an
// onAiSubmit callback it stays a plain entry that asks for a description.
//
// Conventions follow apps/admin/public/admin-core.js: the model builders are
// pure and DOM-free (unit-tested under node:test without a browser) and the
// renderer uses DOM APIs only — createElement + textContent/setAttribute —
// never innerHTML with data, so hostile space, user or module names are inert
// text, never markup.

/** Route for the settings entry. Its tabs land in BO-F0-03. */
export const SETTINGS_ROUTE = '#/impostazioni';

// BO-F6-01 icons and the element helper come from the single component
// library (BO-F6-02, apps/admin/public/admin-ui.js): `el` keeps the bo-*
// classes and adds the ui-* system ones, `uiIcon` covers every shell voice.
// No local icon geometry here (MEM_ACC_REUSE).

/** Storage keys for the local shell state (space selection only). */
export const ACTIVE_SPACE_KEY = 'accordo.activeSpace';
export const SPACES_KEY = 'accordo.spaces';

/**
 * Fixed sidebar voices from the prototype, in Italian, in prototype order.
 * `route: null` in this static table means the voice cannot link on its own:
 * `buildShellNav` resolves what the composition allows (Clienti, Pipeline,
 * Sequenze) and the rest renders disabled with the story named, never as a
 * dead link. Calendario links unconditionally like Reporting: the screen
 * itself renders honest states (not composed, no members named, empty week),
 * so it is never a dead link to a blank screen.
 * @typedef {{ id: string, label: string, group: 'home' | 'native' | 'custom' | 'settings', route: string | null, story: string, icon: string }} ShellItem
 */
export const SHELL_ITEMS = Object.freeze([
  { id: 'oggi', label: 'Oggi', group: 'home', route: '#/', story: 'BO-F0-02', icon: 'oggi' },
  { id: 'clienti', label: 'Clienti', group: 'native', route: '#/customer-data', story: 'BO-F1', icon: 'clienti' },
  { id: 'pipeline', label: 'Pipeline', group: 'native', route: null, story: 'BO-F2', icon: 'pipeline' },
  { id: 'calendario', label: 'Calendario', group: 'native', route: '#/calendario', story: 'BO-F3', icon: 'calendario' },
  // backlog:33782ba68747 put «Agenti» in the sidebar; backlog:b368bbf992ce
  // (Dan 11/11) gives Sequenze its voice back when the sequences module is
  // composed: `nav: false` here, and buildShellNav lifts it only then.
  { id: 'agenti', label: 'Agenti', group: 'native', route: null, story: 'backlog:33782ba68747', icon: 'agenti' },
  // backlog:0d2d8f2e puts «Squadre» in the sidebar: the teams of agents
  // with their backlog A, backlog B, routines and advisor metric.
  { id: 'squadre', label: 'Squadre', group: 'native', route: null, story: 'backlog:0d2d8f2e', icon: 'squadre' },
  { id: 'sequenze', label: 'Sequenze', group: 'native', route: null, story: 'BO-F3', icon: 'sequenze', nav: false },
  { id: 'reporting', label: 'Reporting', group: 'custom', route: '#/reporting', story: 'BO-F5-01', icon: 'reporting' },
  // No voice of its own (prototype, design pass 6): the dashed "+ Nuovo modulo"
  // button under the voices is the entry, and its "Compila manualmente" opens
  // this route. Kept here so the route still resolves to a known screen.
  { id: 'nuovo-modulo', label: 'Nuovo modulo', group: 'custom', route: '#/nuovo-modulo', story: 'BO-F5-01', icon: 'nuovo-modulo', nav: false },
  // The Impostazioni voice opens the Personalizzazione tab directly (its
  // first area), never the settings index: the sidebar stays highlighted
  // through screenLabelFor('personalizzazione'). SETTINGS_ROUTE still names
  // the index for the space-manage entry.
  { id: 'impostazioni', label: 'Impostazioni', group: 'settings', route: '#/personalizzazione', story: 'BO-F0-02', icon: 'impostazioni' },
]);

/** Sidebar group headers, in render order. `null` renders no header. */
export const SHELL_GROUPS = Object.freeze([
  { id: 'home', header: null },
  { id: 'native', header: 'Moduli nativi' },
  { id: 'custom', header: 'Moduli personalizzati' },
  { id: 'settings', header: null },
]);

/**
 * The four settings areas from the prototype. Stato sync opens its own
 * screen (BO-F1-03, #/stato-sync) — the indicator, the fix list and the
 * channel table — once the customer-data package is composed, and stays an
 * honest note otherwise; Personalizzazione opens the
 * Skill/Connettori/Pacchetti screen (BO-F4-01), Catalogo prodotti opens
 * the product table delivered by BO-F2-05, and Spazi e accessi opens the
 * team screen delivered by BO-F0-06.
 */
export const SETTINGS_AREAS = Object.freeze([
  { id: 'personalizzazione', label: 'Personalizzazione', route: '#/personalizzazione', story: 'BO-F4-01' },
  { id: 'catalogo', label: 'Catalogo prodotti', route: '#/catalogo', story: 'BO-F2 (catalogo)' },
  { id: 'stato-sync', label: 'Stato sync', route: '#/stato-sync', story: 'BO-F1-03' },
  { id: 'spazi-accessi', label: 'Spazi e accessi', route: '#/spazi-accessi', story: 'BO-F0-06' },
  // backlog:8618ad3f72db: Profilo is a settings tab too, not only the name
  // at the foot of the sidebar.
  { id: 'profilo', label: 'Profilo', route: '#/profilo', story: 'BO-F6 (profilo)' },
]);

/**
 * Reason shown when the customer-data package is not composed in the space:
 * Clienti and Stato sync stay disabled instead of opening a blank screen.
 */
export const CUSTOMER_DATA_UNAVAILABLE_REASON = 'Clienti non composto in questo spazio';

/**
 * Reason shown by every schema-driven voice while the space's schema has
 * not been read yet (backlog:312dd81f83ba, ritorno 1): the menu waits
 * instead of claiming «non composto in questo spazio» for a space it has
 * not seen. A space known to lack the package keeps the reason above.
 */
export const SCHEMA_LOADING_REASON = 'Spazio in caricamento…';

/** AI-bar entry placeholder per screen, in Italian, from the prototype. */
const AI_PLACEHOLDERS = Object.freeze({
  oggi: 'Chiedi: «cosa è più urgente oggi?»',
  clienti: 'Chiedi: «chi devo ricontattare oggi?»',
  pipeline: 'Chiedi: «quanto posso chiudere questo mese?»',
  calendario: 'Scrivi: «trova 45 minuti con Marco e Sara»',
  sequenze: 'Scrivi: «crea una sequenza per i lead del sito»',
  // backlog:f06d06f242d6: no agent of the team can work yet (or the team is
  // still unknown): no example @name that would reach nobody.
  agenti: AGENT_MENTION_NEUTRAL,
  reporting: 'Chiedi: «chi ha gestito più call questo mese?»',
  'nuovo-modulo': 'Descrivi: «un modulo sonde per i KPI del pilota»',
  impostazioni: 'Chiedi: «cosa può fare l\u2019AI senza chiedermi?»',
  // BO-F6-16: the sync screen asks about sync, never the generic fallback.
  'stato-sync': 'Chiedi: «c\u2019è qualcosa che non si è sincronizzato?»',
});

// backlog:dd6a01de569b: no ⌘K here — the fallback also paints on unknown
// pages at 390px, where no keyboard exists. Desktop keeps the kbd hint.
export const AI_ENTRY_FALLBACK = 'Chiedi o fai qualcosa…';

/**
 * Backlog 3136d15da7bd: with the space AI off the top bar must say so —
 * inviting a question would promise an AI that stays silent. The bar keeps
 * working (search never needed the AI), only its words change.
 */
export const AI_SPACE_OFF_PLACEHOLDER = 'AI dello spazio spenta: la riaccendi in Spazi e accessi';

/**
 * Backlog 7d169a3b1dd2: on the Agenti screen the placeholder names an
 * agent of this team that can work (backlog:f06d06f242d6), so «@Nome»
 * always reaches somebody; otherwise a neutral line.
 * @param {string} screenId
 * @param {string} [agentName]
 * @param {boolean} [spaceAiOff] backlog 3136d15da7bd: with the space AI off
 *   the bar says so instead of inviting a question.
 */
export function aiPlaceholder(screenId, agentName = '', spaceAiOff = false) {
  if (spaceAiOff === true) return AI_SPACE_OFF_PLACEHOLDER;
  if (typeof screenId !== 'string') return AI_ENTRY_FALLBACK;
  if (screenId === 'agenti' && typeof agentName === 'string' && agentName.trim() !== '') {
    return agentMentionPlaceholder([{ name: agentName.trim() }]);
  }
  return AI_PLACEHOLDERS[screenId] ?? AI_ENTRY_FALLBACK;
}

/**
 * Breadcrumb for the topbar: "<space> / <screen>", as in the prototype.
 * @param {string} spaceName
 * @param {string} screenLabel
 */
export function crumb(spaceName, screenLabel) {
  return `${spaceName} / ${screenLabel}`;
}

/**
 * Badge text for the Impostazioni entry. The badge lights up only from a
 * real count of things to fix: zero (or unknown) renders no badge at all.
 * @param {unknown} fixCount
 */
export function settingsBadge(fixCount) {
  if (typeof fixCount !== 'number' || !Number.isInteger(fixCount) || fixCount <= 0) return '';
  return String(fixCount);
}

/**
 * Badge text for the Clienti entry (BO-F6-01): the live client count, like
 * the prototype's grey pill. Unknown (or uncomposed) renders no badge at
 * all — never 0-as-none. A partial server scan keeps its "+" so the pill
 * never claims an exactness the read does not have.
 * @param {unknown} count
 * @param {unknown} [exact]
 */
export function clientBadge(count, exact = true) {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return '';
  return exact === false ? `${count}+` : String(count);
}

/**
 * Ceiling for reads flying together through the shared app queue
 * (backlog:e1b3d56730fa): the same pilot bound Oggi already keeps
 * (OGGI_MAX_IN_FLIGHT in admin-oggi.js) — one bound for the app, never a
 * new one per screen.
 */
export const SHELL_MAX_IN_FLIGHT = 6;

/**
 * One shared queue for every read behind a client: the wrapped client runs
 * at most `max` requests at once, the rest wait their turn. Fail-soft like
 * before — a refused read still rejects to its own caller, and the queue
 * keeps flowing. The page waves and the shell counters share the one
 * instance in app.js, so the total in-flight peak stays within
 * SHELL_MAX_IN_FLIGHT (backlog:e1b3d56730fa). Same shape as createReadGate
 * in admin-oggi.js (MEM_ACC_REUSE): Oggi keeps its per-load instance, the
 * app-wide one lives here.
 * @param {{ request: (path: string, options?: any) => Promise<any> }} client
 * @param {number} [max]
 */
export function createReadGate(client, max = SHELL_MAX_IN_FLIGHT) {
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
 * Read the live client count for the badge: the smallest supported page
 * over the same customer list the Clienti screen reads, keeping only its
 * `total`. pageSize=1 is rejected by parseCustomerListQuery (400: only 10,
 * 25 and 50 are accepted), so the badge asks for pageSize=10 — the endpoint
 * default — and never for an unsupported size.
 * Returns null (unknown) when the customer-data package is not composed or
 * a read fails — an unknown count must never light the badge.
 * @param {{ request: (path: string, options?: object) => Promise<any> }} client
 * @returns {Promise<{ count: number, exact: boolean } | null>}
 */
export async function loadClientCount(client) {
  try {
    const page = await client.request('/api/customer-data/customers?pageSize=10');
    const total = page?.total;
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) return null;
    return { count: total, exact: page?.totalIsExact !== false };
  } catch (error) {
    // Review gate (AGENTS.md): a swallowed failure must leave its cause
    // diagnosable. Only the error name is logged — never record bodies,
    // cookies or personal data here.
    try {
      console.warn('bo-shell client count unreadable:', error instanceof Error ? error.name : 'unknown');
    } catch {
      // Logging must never break the badge read.
    }
    return null;
  }
}

/**
 * Count the real "things to fix": open data-quality issues plus unresolved
 * duplicate candidates. Same predicates the customer-data section renders
 * (`status === 'open'` / `status === 'unresolved'`), counted from the rows
 * actually read — never invented.
 * @param {{ issues?: Array<{ status?: unknown }>, candidates?: Array<{ status?: unknown }> }} rows
 */
export function countFixes({ issues = [], candidates = [] } = {}) {
  const openIssues = issues.filter((row) => row != null && row.status === 'open').length;
  const openCandidates = candidates.filter((row) => row != null && row.status === 'unresolved').length;
  return openIssues + openCandidates;
}

/**
 * Which space the Impostazioni badge counts for. The live session space
 * wins: under a real session the stored local space is empty (or belongs
 * to the development identity), and counting with it would silently drop
 * the sync half of the badge. Without a session the stored selection is
 * the space; with neither, the sync half stays unknown.
 * @param {unknown} sessionSpaceId the live session's space id, if any
 * @param {{ getItem?: unknown } | null | undefined} storage
 * @param {string} [key]
 * @returns {string} the space id to count for, or '' when unknown
 */
export function resolveBadgeSpaceId(sessionSpaceId, storage, key = ACTIVE_SPACE_KEY) {
  if (typeof sessionSpaceId === 'string' && sessionSpaceId !== '') return sessionSpaceId;
  try {
    const stored = storage?.getItem?.(key);
    if (typeof stored === 'string' && stored !== '') return stored;
  } catch {
    // A broken storage never breaks the badge: the count degrades to the
    // quality half, like an unknown space.
  }
  return '';
}

/**
 * Count the possible team duplicates the Spazi e accessi screen paints for
 * the same roster (`GET /api/spine/memberships`): the same painted rows
 * (`buildTeamRows`) through the same hints (`duplicateTeamHints`), so the
 * Impostazioni count and the screen never disagree. A failed or shapeless
 * read counts 0 instead of failing the badge — the screen shows its own
 * honest note for that half.
 * @param {{ request: (path: string, options?: object) => Promise<any> }} client
 * @param {{ spaceId?: unknown }} [options] the selected workspace, for the
 * diagnostic line — the team itself is one per organization.
 * @returns {Promise<number>}
 */
export async function loadTeamDuplicateCount(client, options = {}) {
  // Review #1066 P2: a swallowed team failure must name the workspace scope
  // like the sync half does — the team is org-wide, so an unknown space
  // reads as the organization, never as a missing scope.
  const scope = typeof options?.spaceId === 'string' && options.spaceId.trim() !== ''
    ? options.spaceId.trim()
    : 'organizzazione';
  try {
    const membersRead = await client.request('/api/spine/memberships');
    if (!Array.isArray(membersRead?.items)) {
      try {
        console.warn('bo-shell team count unreadable: shapeless memberships', `spaceId=${scope}`);
      } catch {
        // Logging must never break the badge read.
      }
      return 0;
    }
    return duplicateTeamHints(buildTeamRows(membersRead.items)).length;
  } catch (error) {
    // Review gate (AGENTS.md): a swallowed failure must leave its cause
    // diagnosable. Only the error name and the workspace scope are logged —
    // never record bodies, cookies or personal data here.
    try {
      console.warn('bo-shell team count unreadable:', error instanceof Error ? error.name : 'unknown', `spaceId=${scope}`);
    } catch {
      // Logging must never break the badge read.
    }
    return 0;
  }
}

/**
 * Read one quality list for the badge. A 404/NOT_FOUND means the module is
 * not composed here: there are no rows to fix, so that half counts 0 —
 * never unknown (backlog:797922a0c15e). Any other failure still fails the
 * caller, like before.
 * @param {{ request: (path: string, options?: object) => Promise<any> }} client
 * @param {string} path
 * @returns {Promise<any>}
 */
async function readQualityItems(client, path) {
  try {
    return await client.request(path);
  } catch (error) {
    if (isNotComposedFailure(error)) {
      try {
        console.warn('bo-shell fix count not-composed:', path);
      } catch {
        // Logging must never break the badge read.
      }
      return { items: [] };
    }
    throw error;
  }
}

/**
 * Read the real fix count for the badge. Returns null (unknown) when a
 * read fails: an unknown count must never light the badge, and it must
 * never render as "none" either. A 404/NOT_FOUND on a quality list is not
 * a failure — the module is not composed here, so there is nothing to fix
 * and that half counts 0 (backlog:797922a0c15e).
 * With a selected space the count also adds the sync attention rows the
 * Stato sync screen lists (quarantined inbox rows plus open dead letters,
 * read from the same activity payload); a failed or uncomposed sync read
 * keeps the quality count instead of failing the badge — the screen shows
 * its own honest note for that half.
 * The team is one per organization, not per space, so the count always
 * adds the possible team duplicates the Spazi e accessi screen paints
 * (backlog:6563edf41aab): the same roster, the same rows, the same hints.
 * A failed or shapeless team read keeps the base count instead of failing
 * the badge — the screen shows its own honest note for that half.
 * @param {{ request: (path: string, options?: object) => Promise<any> }} client
 * @param {{ spaceId?: unknown }} [options]
 * @returns {Promise<number | null>}
 */
export async function loadFixCount(client, options = {}) {
  try {
    const [issuesRead, candidatesRead] = await Promise.all([
      readQualityItems(client, '/api/modules/data-quality-issue/records?limit=100'),
      readQualityItems(client, '/api/modules/duplicate-candidate/records?limit=100'),
    ]);
    if (!Array.isArray(issuesRead?.items) || !Array.isArray(candidatesRead?.items)) return null;
    const spaceId = typeof options?.spaceId === 'string' ? options.spaceId.trim() : '';
    const base = countFixes({ issues: issuesRead.items, candidates: candidatesRead.items })
      + await loadTeamDuplicateCount(client, { spaceId });
    if (spaceId === '') return base;
    try {
      const activity = await client.request(
        `/api/connectors/activity?spaceId=${encodeURIComponent(spaceId)}&feedLimit=1`,
      );
      const extra = activity !== null && typeof activity === 'object'
        && Number.isInteger(activity.needsFix) && activity.needsFix > 0 ? activity.needsFix : 0;
      return base + extra;
    } catch (error) {
      // Review gate (AGENTS.md): a swallowed failure must leave its cause
      // diagnosable. Only the error name and the workspace id are logged —
      // never record bodies, cookies or personal data here.
      try {
        console.warn('bo-shell sync count unreadable:', error instanceof Error ? error.name : 'unknown', `spaceId=${spaceId}`);
      } catch {
        // Logging must never break the badge read.
      }
      return base;
    }
  } catch (error) {
    // Review gate (AGENTS.md): a swallowed failure must leave its cause
    // diagnosable. Only the error name is logged — never record bodies,
    // cookies or personal data here.
    try {
      console.warn('bo-shell fix count unreadable:', error instanceof Error ? error.name : 'unknown');
    } catch {
      // Logging must never break the badge read.
    }
    return null;
  }
}

/**
 * A single local space, used until space records exist (BO-F0-06). Extra
 * spaces can be injected (tests, future backend); the switcher only moves
 * among the user's own spaces.
 */
export function defaultSpaces() {
  return [{ id: 'locale', name: 'Spazio locale', initials: 'SL' }];
}

/**
 * Read the spaces this browser actually stored — visited space mounts —
 * without any fallback: missing, corrupt or empty data is an empty list,
 * never a fictitious space. Use it when another source (the session
 * profile) already names the person's spaces; the development fallback
 * would leak a «Spazio locale» into a real session and persist it.
 * @param {{ getItem?: (key: string) => string | null } | null | undefined} storage
 */
export function readStoredSpaces(storage) {
  try {
    const raw = storage?.getItem?.(SPACES_KEY);
    if (typeof raw !== 'string' || raw === '') return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry != null && typeof entry.id === 'string' && entry.id !== ''
        && typeof entry.name === 'string' && entry.name !== '')
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        // backlog:44f7bfe8: older mounts cached initials from the first two
        // letters. Use the same name rule even when the profile omits a space.
        initials: spaceInitialsFor(entry.name),
      }));
  } catch {
    return [];
  }
}

/**
 * Read user spaces from a storage-like object. Corrupt or missing data
 * falls back to the single local space — never an empty list. Sessionless
 * shell only: under a session use readStoredSpaces so the fallback never
 * merges into the person's real spaces.
 * @param {{ getItem?: (key: string) => string | null } | null | undefined} storage
 */
export function readSpaces(storage) {
  const stored = readStoredSpaces(storage);
  return stored.length > 0 ? stored : defaultSpaces();
}

/**
 * Join two space lists into one menu list (backlog:029409ff): the primary
 * source first (the session profile's spaces), then any extra the secondary
 * source names (spaces this browser already opened, under a session that
 * only carries the current space). Entries keep the readSpaces shape;
 * blanks are dropped, duplicates collapse on id, order is stable — the
 * menu never renders a blank or doubled row, and the result is never
 * empty: with nothing usable it falls back to the single local space.
 * @param {unknown} primary
 * @param {unknown} secondary
 */
export function mergeSpaces(primary, secondary) {
  const clean = (value) => {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const entry of value) {
      if (entry === null || typeof entry !== 'object') continue;
      const id = typeof /** @type {any} */ (entry).id === 'string'
        ? /** @type {any} */ (entry).id.trim() : '';
      const name = typeof /** @type {any} */ (entry).name === 'string'
        ? /** @type {any} */ (entry).name.trim() : '';
      if (id === '' || name === '') continue;
      if (out.some((known) => known.id === id)) continue;
      const initials = typeof /** @type {any} */ (entry).initials === 'string'
        && /** @type {any} */ (entry).initials.trim() !== ''
        ? /** @type {any} */ (entry).initials.trim().slice(0, 2).toUpperCase()
        : spaceInitialsFor(name);
      out.push({ id, name, initials });
    }
    return out;
  };
  const merged = [...clean(primary)];
  for (const entry of clean(secondary)) {
    if (merged.some((known) => known.id === entry.id)) continue;
    merged.push(entry);
  }
  return merged.length > 0 ? merged : defaultSpaces();
}

/**
 * Canonical space order (backlog:8e1092b95c8a): spaces sorted by id, so the
 * menu numbers (⌘N), the de-duplicated initials and the ⌘1/2/3 shortcuts all
 * read from the same order no matter which source listed the spaces first.
 * The same space keeps the same number and initials in every menu render.
 * @param {unknown} spaces
 */
export function canonicalSpaceOrder(spaces) {
  const list = Array.isArray(spaces) ? [...spaces] : [];
  list.sort((left, right) => {
    const a = left != null && typeof left.id === 'string' ? left.id : '';
    const b = right != null && typeof right.id === 'string' ? right.id : '';
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return list;
}

/**
 * Resolve a ⌘1/2/3 (or Ctrl+1/2/3) keypress to a space id among the user's
 * spaces, in canonical order (see `canonicalSpaceOrder`). Anything else —
 * no modifier, another key, out of range — is null.
 * @param {{ metaKey?: boolean, ctrlKey?: boolean, key?: string }} event
 * @param {Array<{ id: string }>} spaces
 */
export function resolveSpaceShortcut(event, spaces) {
  if (event == null || (event.metaKey !== true && event.ctrlKey !== true)) return null;
  const key = event.key;
  if (typeof key !== 'string' || !/^[1-9]$/.test(key)) return null;
  const ordered = canonicalSpaceOrder(spaces);
  const index = Number(key) - 1;
  if (index < 0 || index >= ordered.length) return null;
  const target = ordered[index];
  return target != null && typeof target.id === 'string' ? target.id : null;
}

/**
 * Space badge initials from the space name (backlog:ecb26347d12c): the
 * first letter of the first two words («Presti Group» → «PG»), else the
 * first two alphanumeric characters («Presti» → «PR»). The same word rule
 * as `nameInitials` in admin-spazi-accessi.js — reused here, never a new
 * rule — so «Spazio locale» reads «SL» like defaultSpaces().
 * @param {unknown} name
 */
export function spaceInitialsFor(name) {
  if (typeof name !== 'string') return '·';
  const words = name.split(/\s+/)
    .map((word) => word.replace(/[^0-9a-zA-ZÀ-Þà-ÿ]/g, ''))
    .filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  const clean = name.replace(/[^0-9a-zA-ZÀ-Þà-ÿ]/g, '');
  if (clean === '') return '·';
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Badge palette for spaces (backlog:c4127dcbb7f1): 16 distinct entries,
 * each readable with the paper text (WCAG AA >= 4.5:1, ratios in
 * styles.css next to the `.bo-space-badge--pN` rules). The palette fits
 * in one screen of CSS instead of one rule per hue.
 */
const SPACE_BADGE_PALETTE = [
  { h: 0, s: 60, l: 42 },
  { h: 23, s: 60, l: 40 },
  { h: 45, s: 60, l: 31 },
  { h: 68, s: 60, l: 27 },
  { h: 90, s: 60, l: 29 },
  { h: 113, s: 60, l: 30 },
  { h: 135, s: 60, l: 30 },
  { h: 158, s: 60, l: 30 },
  { h: 180, s: 60, l: 29 },
  { h: 203, s: 60, l: 39 },
  { h: 225, s: 60, l: 42 },
  { h: 248, s: 60, l: 42 },
  { h: 270, s: 60, l: 42 },
  { h: 293, s: 60, l: 42 },
  { h: 315, s: 60, l: 42 },
  { h: 338, s: 60, l: 42 },
];

/**
 * Palette slot for one space (backlog:c4127dcbb7f1): a deterministic
 * FNV-1a hash of the space id, so the same space reads the same
 * everywhere. Neighboring ids spread across the palette instead of
 * landing on neighboring hues; with fewer spaces than palette entries
 * each space normally reads its own color.
 * @param {unknown} id
 */
export function spaceBadgeIndex(id) {
  const text = typeof id === 'string' ? id : '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % SPACE_BADGE_PALETTE.length;
}

/**
 * Badge hue for one space (backlog:c4127dcbb7f1): the hue of the
 * palette entry the space maps to, so the hue and the color string
 * never disagree.
 * @param {unknown} id
 */
export function spaceBadgeHue(id) {
  return SPACE_BADGE_PALETTE[spaceBadgeIndex(id)].h;
}

/**
 * Badge color for one space (backlog:c4127dcbb7f1): the palette entry
 * as an `hsl()` string, identical to the matching stylesheet rule.
 * @param {unknown} id
 */
export function spaceBadgeColor(id) {
  const entry = SPACE_BADGE_PALETTE[spaceBadgeIndex(id)];
  return `hsl(${entry.h} ${entry.s}% ${entry.l}%)`;
}

/**
 * Stylesheet class carrying one space's badge color (backlog:c4127dcbb7f1):
 * the color lives in styles.css (`.bo-space-badge--p<slot>`), never in an
 * inline `style` attribute or a CSSOM write, so a pilot CSP that refuses
 * inline styles cannot strip it. Same slot as spaceBadgeColor, no new shade.
 * @param {unknown} id
 */
export function spaceBadgeClass(id) {
  return `bo-space-badge--p${spaceBadgeIndex(id)}`;
}

/**
 * The «Cambia spazio» button label (backlog:ecb26347d12c): it lists only
 * the shortcuts that exist — «Cambia spazio (⌘1/2)» with two spaces,
 * never the fixed «(⌘1/2/3)». Past nine spaces only ⌘1…⌘9 exist.
 * @param {unknown} spaces
 */
export function spaceSwitcherLabel(spaces) {
  const count = Array.isArray(spaces) ? spaces.length : 0;
  const shown = Math.max(0, Math.min(count, 9));
  if (shown < 2) return 'Cambia spazio';
  const parts = [];
  for (let n = 1; n <= shown; n++) parts.push(String(n));
  return `Cambia spazio (⌘${parts.join('/')})`;
}

/**
 * Space-menu rows with the ⌘N hint, in canonical id order
 * (backlog:8e1092b95c8a). Only the first nine spaces
 * get a hint; the rest render without one. Display initials never repeat
 * (backlog:ecb26347d12c): the stored sigla wins while it is unique, then
 * the word rule («Prova Validazione B1» → «PV»), then longer slices of
 * the name — the first unused candidate, so «Presti Group» and «Prova
 * Validazione B1» read differently even when both arrive as «PR».
 * (backlog:44f7bfe8: the session profile now carries name-based siglas —
 * «PG»/«PV» — so the stored value the menu prefers is already the name's.)
 * Rows outside the host's live member list (backlog:ca7008cac764) carry
 * `needsAccess`: visited mounts the session profile does not name may land
 * on the space login instead of switching, so the menu marks them instead
 * of promising a seamless switch. Without a member list every row reads
 * as a plain switch, like before.
 * @param {Array<{ id: string, name: string, initials?: string }>} spaces
 * @param {string} activeId
 * @param {Array<string> | null} [memberIds] ids the session profile names
 */
export function spaceMenuItems(spaces, activeId, memberIds = null) {
  // backlog:8e1092b95c8a: canonical order, so number and initials never
  // depend on which source listed the spaces first.
  const list = canonicalSpaceOrder(spaces);
  const seen = new Set();
  const memberSet = memberIds == null ? null : new Set(
    (Array.isArray(memberIds) ? memberIds : []).filter((id) => typeof id === 'string'),
  );
  return list.map((space, index) => {
    const name = typeof space?.name === 'string' ? space.name : '';
    const stored = typeof space?.initials === 'string' && space.initials.trim() !== ''
      ? space.initials.trim().toUpperCase()
      : '';
    const word = spaceInitialsFor(name);
    const clean = name.replace(/[^0-9a-zA-ZÀ-Þà-ÿ]/g, '').toUpperCase();
    const candidates = stored !== '' ? [stored, word] : [word];
    if (clean.length >= 3) candidates.push(clean.slice(0, 3));
    if (clean.length >= 3) candidates.push(`${clean[0]}${clean[clean.length - 1]}`);
    let initials = candidates[0] ?? '·';
    for (const candidate of candidates) {
      if (candidate !== '' && !seen.has(candidate)) {
        initials = candidate;
        break;
      }
    }
    seen.add(initials);
    return {
      id: space.id,
      name: space.name,
      initials,
      color: spaceBadgeColor(space?.id),
      badgeClass: spaceBadgeClass(space?.id),
      keyHint: index < 9 ? `⌘${index + 1}` : '',
      active: space.id === activeId,
      needsAccess: memberSet !== null && space.id !== activeId && !memberSet.has(space.id),
    };
  });
}

/**
 * Whether the open screen must re-render when the operator switches space
 * (review #661): every screen that reads or writes space-scoped rows. The
 * card shows space-scoped calls, Stato sync pulls for one space, the
 * mounted home greets with the space name, and Agenti / Sequenze read and
 * write the space's agents and sequences — left alone they would keep the
 * space just left behind. Calendario too (review #664): its week and its
 * queued phrase search belong to one space.
 * Voce 5fc6709109fa: the dashboard is Oggi, the most space-scoped screen
 * of all — after Cambia spazio it re-reads the new space in place instead
 * of keeping the space just left behind. Unmounted the dashboard is the
 * framework demo, so re-routing it is a no-op paint.
 * @param {unknown} view the routed view id
 * @param {{ mounted?: boolean }} [options]
 */
export function rerendersOnSpaceSwitch(view, { mounted = false } = {}) {
  if (view === 'dashboard') return true;
  return view === 'customer-card' || view === 'sync' || view === 'agenti' || view === 'squadre' || view === 'sequenze' || view === 'calendario';
}

/**
 * Build the sidebar model: fixed prototype voices plus the user's custom
 * modules (opt-in bundles are the "personalizzati" group). BO-F6-01: kernel
 * generated tables (channel inbox rows, import state, quality rows and the
 * like) never list — only entries the server marks `origin: 'bundle'` join
 * the sidebar, so an unknown or kernel origin stays out fail-closed. The
 * Pipeline voice resolves to the first composed pipeline; every other
 * not-yet delivered voice stays disabled with its story named. Clienti is
 * available only when the customer-data package is composed in the space
 * (customerDataAvailable), Sequenze only when the sequences package is
 * composed (sequencesAvailable): otherwise each stays disabled with its
 * story, like Pipeline/Calendario, never as a dead link to a blank screen.
 * Agenti only when the agents package is composed (agentsAvailable).
 * Squadre only when the same package serves squads (squadsAvailable).
 * `schemaKnown: false` while the space's schema has not been read yet:
 * every voice the schema drives waits with the loading reason instead of
 * claiming the package is missing (backlog:312dd81f83ba, ritorno 1).
 * @param {{ pipelines?: Array<{ name?: unknown, label?: unknown }>, customModules?: Array<{ name?: unknown, origin?: unknown }>, customerDataAvailable?: boolean, sequencesAvailable?: boolean, agentsAvailable?: boolean, squadsAvailable?: boolean, schemaKnown?: boolean }} input
 */
export function buildShellNav({ pipelines = [], customModules = [], customerDataAvailable = false, sequencesAvailable = false, agentsAvailable = false, squadsAvailable = false, schemaKnown = true } = {}) {
  const firstPipeline = pipelines.find(
    (pipeline) => typeof pipeline?.name === 'string' && /^[a-z][a-z0-9-]*$/.test(pipeline.name),
  );
  if (schemaKnown !== false) {
    return buildKnownShellNav({ pipelines, customModules, customerDataAvailable, sequencesAvailable, agentsAvailable, squadsAvailable, firstPipeline });
  }
  // The schema has not answered yet: schema-driven voices wait. Voices that
  // need no schema (Oggi, Calendario, Reporting…) keep their shape, and
  // Sequenze stays out until the schema says it is composed.
  const items = SHELL_ITEMS.map((item) => {
    if (item.id === 'clienti' || item.id === 'pipeline' || item.id === 'agenti' || item.id === 'squadre' || item.id === 'sequenze') {
      return { ...item, route: null, available: false, disabledReason: SCHEMA_LOADING_REASON };
    }
    if (item.route === null) {
      return { ...item, available: false, disabledReason: `In arrivo con ${item.story}` };
    }
    return { ...item, available: true, disabledReason: '' };
  });
  return items;
}

/**
 * Build the sidebar model from a schema already read: generated modules are
 * the "personalizzati" group, the first composed pipeline backs Pipeline.
 * @param {{ pipelines?: Array<{ name?: unknown, label?: unknown }>, customModules?: Array<{ name?: unknown, origin?: unknown }>, customerDataAvailable?: boolean, sequencesAvailable?: boolean, agentsAvailable?: boolean, squadsAvailable?: boolean, firstPipeline?: { name?: unknown, label?: unknown } }} input
 */
function buildKnownShellNav({ pipelines = [], customModules = [], customerDataAvailable = false, sequencesAvailable = false, agentsAvailable = false, squadsAvailable = false, firstPipeline = null } = {}) {
  const items = SHELL_ITEMS.map((item) => {
    if (item.id === 'clienti') {
      if (customerDataAvailable) {
        return { ...item, available: true, disabledReason: '' };
      }
      return { ...item, route: null, available: false, disabledReason: CUSTOMER_DATA_UNAVAILABLE_REASON };
    }
    if (item.id === 'pipeline') {
      if (firstPipeline) {
        return { ...item, route: `#/pipelines/${firstPipeline.name}`, available: true, disabledReason: '' };
      }
      return { ...item, route: null, available: false, disabledReason: 'Nessuna pipeline composta' };
    }
    if (item.id === 'agenti') {
      if (agentsAvailable) {
        return { ...item, route: '#/agenti', available: true, disabledReason: '' };
      }
      return { ...item, route: null, available: false, disabledReason: 'Agenti non attivi in questo spazio' };
    }
    if (item.id === 'squadre') {
      if (squadsAvailable) {
        return { ...item, route: '#/squadre', available: true, disabledReason: '' };
      }
      return { ...item, route: null, available: false, disabledReason: 'Squadre non attive in questo spazio' };
    }
    if (item.id === 'sequenze') {
      if (sequencesAvailable) {
        return { ...item, route: '#/sequenze', available: true, disabledReason: '', nav: true };
      }
      return { ...item, route: null, available: false, disabledReason: 'In arrivo con BO-F3' };
    }
    if (item.route === null) {
      return { ...item, available: false, disabledReason: `In arrivo con ${item.story}` };
    }
    return { ...item, available: true, disabledReason: '' };
  });
  for (const module of customModules) {
    if (module == null || typeof module.name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(module.name)) continue;
    if (module.origin !== 'bundle') continue;
    items.push({
      id: `module-${module.name}`,
      label: module.name,
      group: 'custom',
      route: `#/modules/${module.name}`,
      story: 'BO-F0-02',
      icon: 'module',
      available: true,
      disabledReason: '',
    });
  }
  return items;
}

/**
 * Render the BO-F0-02 shell chrome (sidebar + topbar) into the given
 * mounts. All labels come from the model above; every value that can carry
 * user or tenant data is inserted as text.
 *
 * @param {{
 *   doc: object,
 *   sidebar: object,
 *   topbar: object,
 *   spaces?: Array<{ id: string, name: string, initials?: string }>,
 *   user?: { name?: string, email?: string, role?: string },
 *   screenId?: string,
 *   screenLabel?: string,
 *   navigate?: (hash: string) => void,
 *   notify?: (message: string) => void,
 *   onLogout?: () => void,
 *   onPickSpace?: (id: string) => void,
 *   onAiSubmit?: ((text: string) => void) | null,
 *   commandSearch?: { customers?: (query: string) => Promise<Array<any> | null>, offers?: () => Promise<Array<any> | null>, agents?: () => Promise<Array<any> | null> } | null,
 *   schedule?: (fn: () => void, ms: number) => any,
 *   win?: { addEventListener?: (type: string, handler: (event: any) => void) => void } | null,
 * }} options
 */
export function createShellView({
  doc,
  sidebar,
  topbar,
  spaces: initialSpaces,
  user = {},
  screenId = 'oggi',
  screenLabel = 'Oggi',
  navigate = () => {},
  notify = () => {},
  onLogout = () => {},
  onPickSpace = () => {},
  onAiSubmit = null,
  commandSearch = null,
  schedule = undefined,
  win = null,
} = {}) {
  const state = {
    spaces: Array.isArray(initialSpaces) && initialSpaces.length > 0 ? initialSpaces : defaultSpaces(),
    activeSpaceId: null,
    activeScreenId: screenId,
    // BO-F6-16: the AI bar may ask about a screen finer than the sidebar
    // highlight (Stato sync lives under Impostazioni). Null falls back to
    // the highlighted screen id.
    aiScreenId: null,
    // Backlog 7d169a3b1dd2: first named team agent, told by the Agenti
    // screen once its read lands — the bar placeholder names the team.
    aiAgentName: '',
    // Backlog 3136d15da7bd: the space AI master, told by app.js (the shell
    // does its own reads never). True paints the off words in the bar.
    aiSpaceOff: false,
    screenLabel,
    fixCount: 0,
    clientCount: null,
    clientCountExact: true,
    user: user != null && typeof user === 'object' ? { ...user } : {},
    items: buildShellNav(),
    // design: shell telefono — on a phone the sidebar is a drawer behind
    // the ☰ button; desktop never shows the button, so this stays false.
    drawerOpen: false,
  };
  if (!state.spaces.some((space) => space.id === state.activeSpaceId)) {
    state.activeSpaceId = state.spaces[0].id;
  }

  // backlog:ca7008cac764: the host's live member list — the session
  // profile's spaces. Rows outside it are visited mounts the host may no
  // longer know, so opening one can land on the space login; the menu
  // marks them instead of promising a seamless switch. Without a session
  // (local development) every pick switches in-tab: nothing is marked.
  const sessionMemberIds = (() => {
    try {
      const ids = readSessionProfile(doc)?.spaces?.map((entry) => entry?.id);
      return Array.isArray(ids) ? ids : null;
    } catch {
      return null;
    }
  })();

  const activeSpace = () => state.spaces.find((space) => space.id === state.activeSpaceId) ?? state.spaces[0];

  // backlog:f6ad46980054 (review #895 P3): the agent name is space-scoped —
  // every local space switch drops it, so the bar never names for a moment
  // the previous space's agent before the new space's read lands.
  function switchSpace(id) {
    if (state.activeSpaceId !== id) state.aiAgentName = '';
    state.activeSpaceId = id;
  }

  function clearMount(mount) {
    while (mount.firstChild) mount.removeChild(mount.firstChild);
  }

  /** The live ☰ button: the top bar repaints on every update. */
  let menuToggle = null;
  const sidebarId = () => {
    const id = typeof sidebar.getAttribute === 'function' ? sidebar.getAttribute('id') : null;
    if (typeof id === 'string' && id !== '') return id;
    sidebar.setAttribute('id', 'boSidebar');
    return 'boSidebar';
  };

  function paintToggle() {
    if (menuToggle === null) return;
    menuToggle.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
    menuToggle.setAttribute('aria-label', state.drawerOpen ? 'Chiudi il menu' : 'Apri il menu');
  }

  /** The sidebar's own landmark label, restored when the drawer closes. */
  let landmarkLabel = null;

  /**
   * The drawer's focusable controls in document order: links with an href
   * and enabled buttons, skipping closed menus (`.hidden` subtrees). A tree
   * walk, so it reads the same in a browser and in the test DOM.
   */
  function drawerFocusables() {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes ?? []) {
        if (child.classList?.contains?.('hidden')) continue;
        const tag = String(child.tagName ?? '').toLowerCase();
        if ((tag === 'a' && child.getAttribute('href')) || (tag === 'button' && !child.disabled)) out.push(child);
        walk(child);
      }
    };
    walk(sidebar);
    return out;
  }

  function openDrawer() {
    state.drawerOpen = true;
    sidebar.classList.add('bo-drawer-open');
    // A modal drawer: announced as the «Menu» dialog, the page behind it
    // locked until it closes (the lock rule lives in the phone block only).
    landmarkLabel = sidebar.getAttribute('aria-label');
    sidebar.setAttribute('role', 'dialog');
    sidebar.setAttribute('aria-modal', 'true');
    sidebar.setAttribute('aria-label', 'Menu');
    doc.body?.classList?.add('bo-scroll-lock');
    paintToggle();
    // Focus moves into the drawer: its first control is the space switcher.
    const first = sidebar.querySelector('button');
    if (first && typeof first.focus === 'function') first.focus();
  }

  /** @param {{ refocus?: boolean }} [options] */
  function closeDrawer({ refocus = false } = {}) {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    sidebar.classList.remove('bo-drawer-open');
    sidebar.removeAttribute('role');
    sidebar.removeAttribute('aria-modal');
    if (landmarkLabel === null) sidebar.removeAttribute('aria-label');
    else sidebar.setAttribute('aria-label', landmarkLabel);
    doc.body?.classList?.remove('bo-scroll-lock');
    paintToggle();
    if (refocus && menuToggle !== null && typeof menuToggle.focus === 'function') menuToggle.focus();
  }

  /** Every route chosen inside the sidebar closes the drawer first. */
  const go = (hash) => {
    closeDrawer();
    navigate(hash);
  };

  function renderSidebar() {
    clearMount(sidebar);
    // backlog:ecb26347d12c: the menu rows carry de-duplicated initials and
    // per-space colors, so two spaces never read the same; the button label
    // lists only the shortcuts that exist.
    const items = spaceMenuItems(state.spaces, state.activeSpaceId, sessionMemberIds);
    const space = items.find((entry) => entry.active) ?? items[0];
    const switcherLabel = spaceSwitcherLabel(state.spaces);

    const spaceButton = el(doc, 'button', 'bo-space');
    spaceButton.setAttribute('aria-haspopup', 'true');
    spaceButton.setAttribute('title', switcherLabel);
    spaceButton.setAttribute('aria-label', switcherLabel);
    // backlog:b545aca18b8f: the color comes from the stylesheet class,
    // never from an inline style, so the pilot CSP cannot strip it.
    const badge = el(doc, 'span', `bo-space-badge ${space.badgeClass}`, space.initials);
    // BO-F6-01: the switcher shows the space name with the member's role
    // under it, like the prototype ("Studio Aurora / Titolare").
    const spaceText = el(doc, 'span', 'bo-space-text');
    spaceText.appendChild(el(doc, 'span', 'bo-space-name', space.name));
    // BO-F6-03: the role label comes from the session contract
    // (Titolare/Operatore/Osservatore), reused here, never raw text.
    const spaceRole = sessionRoleLabel(state.user.role);
    if (spaceRole !== '') spaceText.appendChild(el(doc, 'span', 'bo-space-role', spaceRole));
    spaceButton.appendChild(badge);
    spaceButton.appendChild(spaceText);
    spaceButton.appendChild(el(doc, 'span', 'bo-space-chevron', '▾'));
    spaceButton.addEventListener('click', () => {
      menu.classList.toggle('hidden', !menu.classList.contains('hidden'));
    });
    sidebar.appendChild(spaceButton);

    const menu = el(doc, 'div', 'bo-space-menu hidden');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Spazi di lavoro');
    for (const entry of items) {
      const pick = el(doc, 'button', entry.active ? 'bo-space-pick active' : 'bo-space-pick');
      pick.setAttribute('role', 'menuitem');
      // backlog:09644bb7e7e9: il nome va a capo per intero (CSS) e resta
      // comunque tutto a un hover di distanza.
      pick.setAttribute('title', entry.name);
      const ini = el(doc, 'span', `bo-space-badge ${entry.badgeClass}`, entry.initials);
      const label = el(doc, 'span', 'bo-space-pick-name', entry.name);
      pick.appendChild(ini);
      pick.appendChild(label);
      if (entry.keyHint !== '') pick.appendChild(el(doc, 'span', 'bo-space-key', entry.keyHint));
      // backlog:ca7008cac764: a row the session profile does not name may
      // land on the space login instead of switching — the menu says so.
      if (entry.needsAccess === true) {
        pick.appendChild(el(doc, 'span', 'bo-space-pick-note bo-muted', 'può chiedere l\u2019accesso'));
        pick.setAttribute('title', 'Questo spazio potrebbe chiedere di accedere di nuovo');
      }
      if (entry.active) pick.appendChild(el(doc, 'span', 'bo-space-check', '✓'));
      else pick.addEventListener('click', () => {
        switchSpace(entry.id);
        onPickSpace(entry.id);
        renderSidebar();
        renderTopbar();
      });
      menu.appendChild(pick);
    }
    const manage = el(doc, 'button', 'bo-space-manage', 'Gestisci spazi e accessi');
    // backlog:2302655b1fcf: the entry opens Spazi e accessi directly, never
    // the settings index — the route is read from the tab it opens, not a copy.
    const spaziAccessi = SETTINGS_AREAS.find((area) => area.id === 'spazi-accessi');
    manage.addEventListener('click', () => go(spaziAccessi?.route ?? '#/spazi-accessi'));
    menu.appendChild(manage);
    sidebar.appendChild(menu);

    // One voice row: icon, label, then the voice's live badge, if any.
    // Clienti carries the live client count (grey pill, BO-F6-01);
    // Impostazioni carries the real "things to fix" count (yellow pill).
    // backlog:09644bb7e7e9: every row ends with exactly one 20px trailing
    // element — the badged voices keep their pinned `is-empty` placeholder
    // (backlog:b76770f82fe9), the others get a neutral hidden slot — so all
    // rows measure the same and no «0» ever shows before the real number.
    function appendPillSlot(link) {
      const slot = el(doc, 'span', 'bo-pill-slot');
      slot.setAttribute('aria-hidden', 'true');
      link.appendChild(slot);
    }
    function appendVoice(container, item) {
      const link = el(doc, item.available ? 'a' : 'span', 'bo-nav-item'
        + (item.id === state.activeScreenId ? ' active' : '')
        + (item.available ? '' : ' disabled'));
      if (item.available) {
        link.setAttribute('href', item.route);
        if (item.id === state.activeScreenId) link.setAttribute('aria-current', 'page');
        link.addEventListener('click', (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          go(item.route);
        });
      } else {
        link.setAttribute('aria-disabled', 'true');
        link.setAttribute('title', item.disabledReason);
      }
      // BO-F6-02: voices use the single component-library icon (MEM_ACC_REUSE);
      // custom modules (no icon named) fall back to the neutral glyph inside uiIcon.
      link.appendChild(uiIcon(doc, item.icon === 'nuovo-modulo' ? 'nuovo' : item.icon));
      link.appendChild(el(doc, 'span', 'bo-nav-label', item.label));
      if (item.id === 'clienti') {
        const countText = clientBadge(state.clientCount, state.clientCountExact);
        if (countText !== '') {
          const pill = el(doc, 'span', 'bo-count', countText);
          if (state.clientCountExact === false) pill.setAttribute('title', 'conteggio parziale: la scansione è limitata');
          link.appendChild(pill);
        } else {
          // backlog:b76770f82fe9: the pill's room stays reserved while the
          // count is unknown, so the rows below never move when it lights.
          const empty = el(doc, 'span', 'bo-count is-empty', '0');
          empty.setAttribute('aria-hidden', 'true');
          link.appendChild(empty);
        }
      }
      if (item.id === 'impostazioni') {
        const badgeText = settingsBadge(state.fixCount);
        if (badgeText !== '') {
          link.appendChild(el(doc, 'span', 'bo-badge', badgeText));
        } else {
          // backlog:b76770f82fe9: same reserved room for the fix count.
          // backlog:acd136b3cd5d: the placeholder carries no «0» text — the
          // room stays reserved by the badge's own min-width, and the link's
          // accessible name reads exactly «Impostazioni».
          const empty = el(doc, 'span', 'bo-badge is-empty', '');
          empty.setAttribute('aria-hidden', 'true');
          link.appendChild(empty);
        }
      }
      if (item.id !== 'clienti' && item.id !== 'impostazioni') appendPillSlot(link);
      container.appendChild(link);
    }

    function appendGroups(container, groupIds) {
      for (const group of SHELL_GROUPS.filter((candidate) => groupIds.includes(candidate.id))) {
        if (group.header !== null) container.appendChild(el(doc, 'div', 'bo-nav-header', group.header));
        for (const item of state.items.filter((candidate) => candidate.group === group.id && candidate.nav !== false)) {
          appendVoice(container, item);
        }
      }
    }

    const nav = el(doc, 'nav', 'bo-nav');
    nav.setAttribute('aria-label', 'Sezioni');
    appendGroups(nav, ['home', 'native', 'custom']);
    sidebar.appendChild(nav);

    const addWrap = el(doc, 'div', 'bo-add');
    const addButton = el(doc, 'button', 'bo-add-button', '+ Nuovo modulo');
    addButton.setAttribute('aria-haspopup', 'true');
    const addMenu = el(doc, 'div', 'bo-add-menu ui-add-menu hidden');
    const aiOption = uiAddOption(doc, { kind: 'ai', title: 'Crea con l\u2019AI',
      line: 'Descrivi il modulo con parole tue: ti faccio io le domande giuste' });
    aiOption.addEventListener('click', () => {
      addMenu.classList.toggle('hidden', true);
      if (typeof onAiSubmit === 'function') {
        onAiSubmit('');
      } else {
        focusAiEntry();
        notify('Descrivi il modulo nella barra AI e premi Invio.');
      }
    });
    const manualOption = uiAddOption(doc, { kind: 'manual', title: 'Compila manualmente',
      line: 'Nome, dati usati e chi può vederlo' });
    manualOption.addEventListener('click', () => {
      addMenu.classList.toggle('hidden', true);
      go('#/nuovo-modulo');
    });
    addMenu.appendChild(aiOption);
    addMenu.appendChild(manualOption);
    addButton.addEventListener('click', () => {
      addMenu.classList.toggle('hidden', !addMenu.classList.contains('hidden'));
    });
    addWrap.appendChild(addButton);
    addWrap.appendChild(addMenu);
    sidebar.appendChild(addWrap);

    const spacer = el(doc, 'div', 'bo-spacer');
    sidebar.appendChild(spacer);

    // BO-F6-01: Impostazioni sits at the bottom, above the user row, like
    // the prototype — with its yellow "things to fix" badge when lit.
    const bottomNav = el(doc, 'nav', 'bo-nav bo-nav-bottom');
    bottomNav.setAttribute('aria-label', 'Impostazioni');
    appendGroups(bottomNav, ['settings']);
    sidebar.appendChild(bottomNav);

    const member = state.user;
    const userRow = el(doc, 'div', 'bo-user');
    const initials = typeof member.name === 'string' && member.name.trim() !== ''
      ? member.name.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()
      : 'LO';
    const userBadge = el(doc, 'span', 'bo-user-badge', initials);
    const who = el(doc, 'div', 'bo-user-who');
    who.appendChild(el(doc, 'div', 'bo-user-name', typeof member.name === 'string' && member.name !== '' ? member.name : 'Operatore locale'));
    who.appendChild(el(doc, 'div', 'bo-user-email', typeof member.email === 'string' && member.email !== '' ? member.email : 'sviluppo locale'));
    // BO-F6-03: the session role travels with the user (Titolare/Operatore/
    // Osservatore). Absent without a session — never a development string.
    const roleLabel = sessionRoleLabel(member.role);
    if (roleLabel !== '') who.appendChild(el(doc, 'div', 'bo-user-role', roleLabel));
    // Design pass 8: the person opens their profile (#/profilo); the exit
    // stays its own button beside it.
    const profileLink = el(doc, 'a', 'bo-user-link');
    profileLink.setAttribute('href', '#/profilo');
    profileLink.setAttribute('aria-label', 'Il tuo profilo');
    profileLink.setAttribute('title', 'Il tuo profilo');
    profileLink.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      go('#/profilo');
    });
    profileLink.appendChild(userBadge);
    profileLink.appendChild(who);
    userRow.appendChild(profileLink);
    // BO-F6-01: the exit keeps the prototype's icon; the visible label names
    // the action (BO-F6-03 reviewed behavior), labelled for assistive tech.
    const logout = el(doc, 'button', 'bo-logout', 'Esci');
    logout.appendChild(uiIcon(doc, 'logout'));
    logout.setAttribute('title', 'Esci');
    logout.setAttribute('aria-label', 'Esci');
    logout.addEventListener('click', () => onLogout());
    userRow.appendChild(logout);
    sidebar.appendChild(userRow);
  }

  /** @type {object | null} */
  let aiInput = null;
  /** @type {any} */
  let aiForm = null;
  /** The space the ⌘K list last read for; undefined before the first bar. */
  let commandSpaceId;

  /**
   * backlog:be99004b06e4: the bar finds before it asks. Pages come from the
   * shell's own voices and settings areas; customers, offers and (backlog
   * 1f7cb20d3c30) the space's agents from the reads app.js already makes
   * (commandSearch). The AI is the last row.
   */
  function commandPages() {
    const customerData = state.items.some((item) => item.id === 'clienti' && item.available === true);
    const pages = [];
    for (const item of state.items) {
      if (item.available === true && typeof item.route === 'string' && item.route.startsWith('#/')) {
        pages.push({ label: item.label, href: item.route });
      }
    }
    for (const area of SETTINGS_AREAS) {
      if (area.id === 'stato-sync' && !customerData) continue;
      pages.push({ label: area.label, href: area.route, sub: 'Impostazioni' });
    }
    pages.push({ label: 'Connettori', href: '#/connettori', sub: 'Impostazioni' });
    return pages;
  }

  const commandMenu = createCommandMenu({
    doc,
    pages: commandPages,
    search: commandSearch,
    navigate: (href) => go(href),
    ask: (text) => {
      if (typeof onAiSubmit === 'function') onAiSubmit(text);
      else notify('Barra AI: descrivi cosa fare e premi Invio.');
    },
    ...(typeof schedule === 'function' ? { schedule, cancel: () => {} } : {}),
  });

  function focusAiEntry() {
    commandMenu.focus();
  }

  function renderTopbar() {
    clearMount(topbar);
    const space = activeSpace();
    // design: shell telefono — on a phone the top bar names the space
    // (badge, name, role, where the sidebar switcher sits) and the ☰ button
    // opens the sidebar as a drawer. Both hidden above 560px by the
    // stylesheet, so desktop is unchanged.
    const phoneSpace = el(doc, 'div', 'bo-phonebar-space');
    // backlog:ecb26347d12c: the phone bar shows the same de-duplicated
    // initials and color as the sidebar switcher.
    const phoneItems = spaceMenuItems(state.spaces, state.activeSpaceId);
    const phoneSpaceEntry = phoneItems.find((entry) => entry.active) ?? phoneItems[0];
    const phoneBadge = el(doc, 'span', `bo-space-badge ${phoneSpaceEntry.badgeClass}`, phoneSpaceEntry.initials);
    phoneSpace.appendChild(phoneBadge);
    const phoneSpaceText = el(doc, 'span', 'bo-space-text');
    phoneSpaceText.appendChild(el(doc, 'span', 'bo-space-name', space.name));
    const phoneRole = sessionRoleLabel(state.user.role);
    if (phoneRole !== '') phoneSpaceText.appendChild(el(doc, 'span', 'bo-space-role', phoneRole));
    phoneSpace.appendChild(phoneSpaceText);
    topbar.appendChild(phoneSpace);
    menuToggle = el(doc, 'button', 'bo-menu-toggle', '☰');
    menuToggle.setAttribute('type', 'button');
    menuToggle.setAttribute('aria-controls', sidebarId());
    paintToggle();
    menuToggle.addEventListener('click', () => {
      if (state.drawerOpen) closeDrawer();
      else openDrawer();
    });
    topbar.appendChild(menuToggle);
    // backlog:dd6a01de569b: the crumb keeps "<space> / <screen>" on desktop,
    // but on a phone the bar above already names the space — the space part
    // gets its own span so the ≤700px stylesheet can drop the repetition
    // while desktop, textContent and screen readers keep the full path.
    const screen = screenLabelFor(state.activeScreenId);
    const path = el(doc, 'div', 'bo-crumb');
    path.appendChild(el(doc, 'span', 'bo-crumb-space', crumb(space.name, '')));
    path.appendChild(el(doc, 'span', 'bo-crumb-screen', screen));
    path.setAttribute('aria-label', 'Percorso');
    topbar.appendChild(path);

    const form = el(doc, 'form', 'bo-ai');
    form.setAttribute('role', 'search');
    // BO-F6-01: the AI bar opens with the ✦ mark, like the prototype.
    form.appendChild(el(doc, 'span', 'bo-ai-spark', '✦'));
    aiInput = doc.createElement('input');
    aiInput.setAttribute('type', 'search');
    aiInput.setAttribute('class', 'bo-ai-input ui-field'); // BO-F6-02: system field class.
    aiInput.setAttribute('aria-label', 'Barra AI: chiedi o fai qualcosa');
    // backlog 3136d15da7bd: with the space AI off the placeholder says so
    // instead of inviting a question the AI would not answer.
    const aiOff = state.aiSpaceOff === true;
    const aiWords = aiOff
      ? AI_SPACE_OFF_PLACEHOLDER
      : aiPlaceholder(state.aiScreenId ?? state.activeScreenId, state.aiAgentName);
    aiInput.setAttribute('placeholder', aiWords);
    aiInput.setAttribute('title', aiOff ? AI_SPACE_OFF_PLACEHOLDER : 'Barra AI (⌘K): chiedi o fai qualcosa');
    form.appendChild(aiInput);
    const hint = el(doc, 'kbd', 'bo-ai-key', '⌘K');
    form.appendChild(hint);
    form.addEventListener('submit', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      // backlog:be99004b06e4 (review #779): every submit path goes through
      // the results list — the selected row opens, exactly once per Enter.
      if (commandMenu.submit()) return;
      if (typeof onAiSubmit === 'function') {
        onAiSubmit(aiInput !== null && typeof aiInput.value === 'string' ? aiInput.value : '');
      } else {
        notify('Barra AI: descrivi cosa fare e premi Invio.');
      }
    });
    topbar.appendChild(form);
    aiForm = form;
    // Review #779: what the list read belongs to one space — a switch
    // (menu, ⌘1/2/3, setSpaces) drops it before the bar is bound again.
    if (commandSpaceId !== state.activeSpaceId) {
      if (commandSpaceId !== undefined) commandMenu.invalidate();
      commandSpaceId = state.activeSpaceId;
    }
    commandMenu.attach(form, aiInput);
  }

  function screenLabelFor(id) {
    // BO-F6-16: the crumb names the open screen (Stato sync, Connettori,
    // Personalizzazione), not the sidebar section hosting it (Impostazioni):
    // the prototype reads "<SPACE> / <SCREEN>", uppercased by .bo-crumb.
    if (typeof state.screenLabel === 'string' && state.screenLabel !== '') return state.screenLabel;
    const found = state.items.find((item) => item.id === id);
    if (found) return found.label;
    return 'Oggi';
  }

  if (win != null && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', (event) => {
      if (event == null) return;
      if (event.key === 'Escape' && state.drawerOpen) {
        closeDrawer({ refocus: true });
        return;
      }
      // Focus trap: Tab and Shift+Tab cycle inside the open drawer.
      if (event.key === 'Tab' && state.drawerOpen) {
        const focusables = drawerFocusables();
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = doc.activeElement ?? null;
        const inside = current !== null && sidebar.contains(current);
        const wrapTo = event.shiftKey === true
          ? (!inside || current === first ? last : null)
          : (!inside || current === last ? first : null);
        if (wrapTo !== null) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          wrapTo.focus();
        }
        return;
      }
      const isShortcut = event.metaKey === true || event.ctrlKey === true;
      if (!isShortcut || typeof event.key !== 'string') return;
      if (event.key.toLowerCase() === 'k') {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        focusAiEntry();
        return;
      }
      const spaceId = resolveSpaceShortcut(event, state.spaces);
      if (spaceId !== null) {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        switchSpace(spaceId);
        onPickSpace(spaceId);
        renderSidebar();
        renderTopbar();
      }
    });
    // A tap outside the open drawer closes it; the ☰ button handles its own.
    // Capture phase, and the tap stops there: the scrim is only a shadow, so
    // without this the tap that dismisses the menu would also press the
    // button underneath it.
    win.addEventListener('click', (event) => {
      commandMenu.closeUnlessInside(event?.target ?? null, aiForm);
      if (!state.drawerOpen) return;
      const target = event?.target ?? null;
      if (sidebar.contains(target) || (menuToggle !== null && menuToggle.contains(target))) return;
      if (typeof event?.preventDefault === 'function') event.preventDefault();
      if (typeof event?.stopPropagation === 'function') event.stopPropagation();
      closeDrawer();
    }, true);
    // backlog:dd6a01de569b: the sticky bar needs an edge once the page
    // slides under it — otherwise bar and content read as one surface.
    // The stylesheet draws the edge (phone only); here only the flag.
    const paintTopbarScrolled = () => {
      const y = typeof win.scrollY === 'number' ? win.scrollY
        : typeof win.pageYOffset === 'number' ? win.pageYOffset
        : 0;
      if (typeof topbar.classList?.toggle === 'function') topbar.classList.toggle('bo-topbar-scrolled', y > 0);
    };
    win.addEventListener('scroll', paintTopbarScrolled, { passive: true });
    paintTopbarScrolled();
  }

  renderSidebar();
  renderTopbar();

  return {
    update({ fixCount, clientCount, clientCountExact, activeScreenId, aiScreenId, aiAgentName, aiSpaceOff, screenLabel: nextLabel, items, user: nextUser } = {}) {
      if (fixCount !== undefined) state.fixCount = fixCount;
      if (clientCount !== undefined) state.clientCount = clientCount;
      if (clientCountExact !== undefined) state.clientCountExact = clientCountExact;
      if (typeof activeScreenId === 'string') state.activeScreenId = activeScreenId;
      if (aiScreenId === null || typeof aiScreenId === 'string') state.aiScreenId = aiScreenId;
      if (typeof aiAgentName === 'string') state.aiAgentName = aiAgentName;
      // backlog 3136d15da7bd: the space AI master state, pushed by app.js.
      if (typeof aiSpaceOff === 'boolean') state.aiSpaceOff = aiSpaceOff;
      if (typeof nextLabel === 'string' && nextLabel !== '') state.screenLabel = nextLabel;
      if (Array.isArray(items)) state.items = items;
      if (nextUser != null && typeof nextUser === 'object' && !Array.isArray(nextUser)) {
        state.user = { ...state.user, ...nextUser };
      }
      renderSidebar();
      renderTopbar();
    },
    setSpaces(spaces, activeId) {
      if (Array.isArray(spaces) && spaces.length > 0) state.spaces = spaces;
      if (typeof activeId === 'string' && state.spaces.some((space) => space.id === activeId)) {
        switchSpace(activeId);
      } else if (!state.spaces.some((space) => space.id === state.activeSpaceId)) {
        switchSpace(state.spaces[0].id);
      }
      renderSidebar();
      renderTopbar();
    },
    getState() {
      return {
        activeSpaceId: state.activeSpaceId,
        activeScreenId: state.activeScreenId,
        fixCount: state.fixCount,
        clientCount: state.clientCount,
      };
    },
  };
}

/**
 * Render the screen for a backoffice address the router cannot open
 * (backlog:55985e25ddd2): plain Italian and a way back to Oggi, in the same
 * panel the old English message used.
 * @param {{ doc: object, mount: object }} options
 */
export function renderUnknownRoute({ doc, mount }) {
  while (mount.firstChild) mount.removeChild(mount.firstChild);
  const box = el(doc, 'div', 'panel');
  box.appendChild(el(doc, 'p', 'empty', 'Questa pagina non esiste.'));
  const home = el(doc, 'a', undefined, 'Vai a Oggi');
  home.setAttribute('href', '#/');
  box.appendChild(home);
  mount.appendChild(box);
}

/**
 * What the Impostazioni screen says when the «things to fix» count could not
 * be read (backlog:1d33b335fba0): what is missing, and that it may not be zero.
 */
export const SETTINGS_FIX_UNREAD_MESSAGE = 'Non sono riuscito a leggere le cose da sistemare (problemi nei dati e schede doppie): potrebbero essercene.';

/**
 * Backlog 2302655b1fcf: the settings header both the Impostazioni index and
 * Personalizzazione paint — one component (h2.panel-title plus its
 * subtitle), so the two pages keep the same title, subtitle and hero size.
 * The 46px hero size comes from the `.panel.personalizzazione` ancestor both
 * pages paint around it (styles.css), never from a copied rule.
 * @param {any} doc
 * @param {any} box the panel the header opens
 * @param {{ title?: string, subtitle?: string }} [options]
 */
export function paintSettingsHead(doc, box, { title = '', subtitle = '' } = {}) {
  box.appendChild(el(doc, 'h2', { text: title, cls: 'panel-title' }));
  box.appendChild(el(doc, 'p', { text: subtitle, cls: 'muted' }));
}

/**
 * Render the Impostazioni screen: the four areas from the prototype. Areas
 * backed by an existing view link there; the rest name the story that
 * delivers them (BO-F0-03 owns the tabs). The Stato sync row carries the
 * same real fix-count badge as the sidebar entry: it renders only from a
 * count above zero, never at zero and never when the count is unknown.
 * @param {{ doc: object, mount: object, fixCount?: unknown, navigate?: (hash: string) => void, customerDataAvailable?: boolean }} options
 */
export function renderSettingsPanel({ doc, mount, fixCount = null, navigate = () => {}, customerDataAvailable = false, onRetry = null } = {}) {
  while (mount.firstChild) mount.removeChild(mount.firstChild);
  // backlog:2302655b1fcf: the index paints the same chrome as every other
  // settings screen — the IMPOSTAZIONI tab row (no tab underlined: the index
  // is none of the areas) above the shared header component, never the
  // «Backoffice» kicker the other screens dropped.
  mount.appendChild(settingsTabs(doc, { activeId: null, fixCount, navigate }));
  const panel = el(doc, 'div', { cls: 'panel personalizzazione' });
  mount.appendChild(panel);
  paintSettingsHead(doc, panel, {
    title: 'Impostazioni',
    subtitle: 'Personalizzazione, catalogo, sincronizzazioni, spazi e profilo di questo spazio.',
  });
  const unknown = fixCount === null || fixCount === undefined;
  const badgeText = unknown ? '' : settingsBadge(fixCount);
  const summary = el(
    doc,
    'p',
    'bo-muted',
    unknown
      // backlog:1d33b335fba0: say what was not read, in plain words, with
      // a way to try again — never «leggerle» with nothing it refers to.
      // backlog:6563edf41aab: singular agrees — «1 cosa», never «1 cose».
      ? SETTINGS_FIX_UNREAD_MESSAGE
      : badgeText === ''
        ? 'Niente da sistemare.'
        : fixCount === 1
          ? '1 cosa da sistemare (vedi Stato sync).'
          : `${badgeText} cose da sistemare (vedi Stato sync).`,
  );
  panel.appendChild(summary);
  if (unknown && typeof onRetry === 'function') {
    summary.setAttribute('role', 'status');
    const retry = el(doc, 'button', 'ui-btn ui-btn-secondary ui-btn-small bo-settings-retry', 'Riprova');
    retry.setAttribute('type', 'button');
    retry.setAttribute('data-action', 'settings-retry');
    retry.addEventListener('click', () => {
      void uiBusy(retry, 'Riprovo…', async () => {
        let count = null;
        // Review #833 P2: the retry answers the live state, not only the
        // count — Stato sync may have become available since the first
        // paint. A bare number keeps the availability the panel had.
        let available = customerDataAvailable;
        try {
          const answer = await onRetry();
          if (answer !== null && typeof answer === 'object') {
            count = answer.fixCount ?? null;
            if (typeof answer.customerDataAvailable === 'boolean') available = answer.customerDataAvailable;
          } else {
            count = answer ?? null;
          }
        } catch {
          count = null;
        }
        // The operator may have left meanwhile: repaint only the panel
        // still on screen, never over the screen just opened. Both links
        // of the chain must hold: the summary in its panel and the panel
        // in the mount (clearing the mount detaches the panel but leaves
        // the summary inside it).
        if (summary.parentNode !== panel || panel.parentNode !== mount) return;
        renderSettingsPanel({ doc, mount, fixCount: count, navigate, customerDataAvailable: available, onRetry });
      });
    });
    panel.appendChild(retry);
  }
  const list = el(doc, 'div', 'bo-settings');
  for (const area of SETTINGS_AREAS) {
    const row = el(doc, 'div', 'bo-setting-row');
    row.appendChild(el(doc, 'span', 'bo-setting-label', area.label));
    // Stato sync opens its own screen (BO-F1-03, #/stato-sync): without the
    // customer-data package composed it stays an honest note, never a link
    // to a blank screen. Every other area with a route links there.
    if (area.id === 'stato-sync' && !customerDataAvailable) {
      row.appendChild(el(doc, 'span', 'bo-setting-coming', CUSTOMER_DATA_UNAVAILABLE_REASON));
    } else if (area.route !== null) {
      const link = el(doc, 'a', 'bo-setting-link', 'Apri');
      link.setAttribute('href', area.route);
      link.addEventListener('click', (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        navigate(area.route);
      });
      // BO-F0-03: the Stato sync tab carries the badge with the real
      // "things to fix" count — the same text as the sidebar badge, so it
      // is absent at zero and when the count is unknown. Restyle
      // 454f1189ff97: the badge sits before «Apri», so «Apri» stays at the
      // right edge like on every other row.
      if (area.id === 'stato-sync' && badgeText !== '') {
        row.appendChild(el(doc, 'span', 'bo-badge', badgeText));
      }
      row.appendChild(link);
    } else {
      row.appendChild(el(doc, 'span', 'bo-setting-coming', `In arrivo con ${area.story}`));
    }
    list.appendChild(row);
  }
  panel.appendChild(list);
}

/**
 * The routed views that sit under the Impostazioni tab row, by the area
 * their tab opens (the `view` of parseModuleRoute → SETTINGS_AREAS id).
 */
export const SETTINGS_VIEW_AREAS = Object.freeze({
  personalizzazione: 'personalizzazione',
  catalog: 'catalogo',
  sync: 'stato-sync',
  'spazi-accessi': 'spazi-accessi',
  profilo: 'profilo',
});

/**
 * Keep the Impostazioni tabs on screen while a tab's content loads
 * (backlog:1cfc68175ab7). The router clears the shared mount and paints
 * its loading line on every navigation, so switching tab blanked the whole
 * page, tabs included, for the 3–5 s of the new tab's reads. For a settings
 * view this puts the tab row back above the loading line, the new tab
 * already underlined: only the content below reloads. Returns whether the
 * row was painted (false for any other view, or with no loading line).
 * @param {any} doc
 * @param {{ mount: any, loading: any, view: unknown, fixCount?: unknown, navigate?: (hash: string) => void }} options
 */
export function keepSettingsTabs(doc, { mount, loading, view, fixCount = null, navigate = () => {} }) {
  if (typeof view !== 'string' || !Object.hasOwn(SETTINGS_VIEW_AREAS, view)) return false;
  if (!loading || !Array.from(mount.childNodes ?? []).includes(loading)) return false;
  const tabs = settingsTabs(doc, { activeId: SETTINGS_VIEW_AREAS[view], fixCount, navigate });
  mount.removeChild(loading);
  mount.appendChild(tabs);
  mount.appendChild(loading);
  return true;
}

/**
 * The `IMPOSTAZIONI` tab row of the prototype (BO-F6-16): the four areas in
 * order with the open one underlined, plus the yellow "things to fix" badge
 * on Stato sync while its count is above zero (same count the sidebar shows,
 * absent at zero and when unknown). Tabs reuse the `ui-tabs` builders
 * (BO-F6-02); the badge reuses `.bo-badge`, like the sidebar pill.
 * @param {any} doc
 * @param {{ activeId?: string, fixCount?: unknown, navigate?: (hash: string) => void }} [options]
 */
export function settingsTabs(doc, { activeId = 'stato-sync', fixCount = null, navigate = () => {} } = {}) {
  const wrap = el(doc, 'div', 'bo-settings-tabs');
  wrap.appendChild(el(doc, 'p', 'bo-settings-label', 'IMPOSTAZIONI'));
  const bar = uiTabs(doc, SETTINGS_AREAS.map((area) => ({
    id: area.id,
    label: area.label,
    active: area.id === activeId,
  })));
  for (const area of SETTINGS_AREAS) {
    const tab = typeof bar.querySelector === 'function'
      ? bar.querySelector(`button[data-tab="${area.id}"]`)
      : null;
    if (tab === null || tab === undefined) continue;
    if (area.id !== activeId) tab.addEventListener('click', () => navigate(area.route));
    // The badge lights on the Stato sync tab (open or not) while its count
    // is above zero — the same count the sidebar pill shows for this screen.
    if (area.id === 'stato-sync') {
      const badgeText = settingsBadge(fixCount);
      if (badgeText !== '') {
        const badge = el(doc, 'span', 'bo-badge', badgeText);
        badge.setAttribute('aria-label', `${badgeText} da sistemare`);
        tab.appendChild(badge);
      }
    }
  }
  wrap.appendChild(bar);
  return wrap;
}

/**
 * The sidebar voice and topbar crumb of one routed view (moved here from
 * app.js so the mapping is testable). backlog:8618ad3f72db: every view
 * under the Impostazioni tab row — Catalogo prodotti and Profilo included —
 * keeps «Impostazioni» highlighted in the sidebar.
 * @param {{ view?: string, moduleName?: string, from?: unknown }} target
 */
export function shellScreenFor(target) {
  switch (target.view) {
    case 'dashboard': return { id: 'oggi', label: 'Oggi' };
    case 'customer-data':
    case 'customer-card': return { id: 'clienti', label: 'Clienti' };
    case 'customer-import': return { id: 'clienti', label: 'Importa clienti' };
    case 'customer-new': return { id: 'clienti', label: 'Nuovo cliente' };
    case 'pipeline': return { id: 'pipeline', label: 'Pipeline' };
    case 'sequenze': return { id: 'sequenze', label: 'Sequenze' };
    case 'agenti': return { id: 'agenti', label: 'Agenti' };
    case 'squadre': return { id: 'squadre', label: 'Squadre' };
    case 'settings': return { id: 'impostazioni', label: 'Impostazioni' };
    case 'list':
    case 'new':
    case 'detail':
      // backlog:1d99c8207f90: the crumb (uppercased by .bo-crumb) read
      // «OPPORTUNITY» on Nuova offerta: a module route names its screen in
      // Italian, never the raw module key.
      return target.moduleName
        ? { id: `module-${target.moduleName}`, label: moduleScreenLabel(target.view, target.moduleName) }
        : { id: null, label: 'Modulo' };
    // Admin views outside the backoffice prototype: an honest crumb with no
    // sidebar highlight, never the previous screen left stale.
    case 'spine': return { id: null, label: 'Identità e accessi' };
    case 'work': return { id: null, label: 'Lavoro' };
    case 'work-task': return { id: null, label: 'Attività' };
    case 'marketing': return { id: null, label: 'Proposte' };
    case 'marketing-proposal': return { id: null, label: 'Proposta' };
    // backlog:cab8e663a7d8: the list highlights the same voice as the single
    // preventivo (Pipeline), never an empty sidebar.
    case 'quotes': return { id: 'pipeline', label: 'Preventivi' };
    case 'catalog': return { id: 'impostazioni', label: 'Catalogo prodotti' };
    // backlog:bfc070243427: the quote lives on the offer's board — Pipeline
    // stays highlighted on the preventivo, like on the offer.
    case 'quote-detail': return { id: 'pipeline', label: 'Preventivo' };
    // backlog:96c7b56001ba: an offer opened from a scheda stays under Clienti.
    case 'offer-detail': return { id: target.from ? 'clienti' : 'pipeline', label: 'Offerta' };
    case 'connectors': return { id: 'impostazioni', label: 'Connettori' };
    case 'connector-detail': return { id: 'impostazioni', label: 'Dettaglio connettore' };
    // BO-F6-16: the sidebar still highlights Impostazioni, but the AI bar
    // asks about sync (its own placeholder), not the generic settings one.
    case 'sync': return { id: 'impostazioni', label: 'Stato sync', ai: 'stato-sync' };
    case 'reporting': return { id: 'reporting', label: 'Reporting' };
    case 'calendario': return { id: 'calendario', label: 'Calendario' };
    case 'nuovo-modulo': return { id: 'nuovo-modulo', label: 'Nuovo modulo' };
    case 'personalizzazione': return { id: 'impostazioni', label: 'Personalizzazione' };
    case 'skill-detail': return { id: 'impostazioni', label: 'Dettaglio skill' };
    case 'spazi-accessi': return { id: 'impostazioni', label: 'Spazi e accessi' };
    case 'profilo': return { id: 'impostazioni', label: 'Profilo' };
    case 'componenti': return { id: null, label: 'Componenti' };
    case 'invalid': return { id: null, label: 'Percorso non valido' };
    default: return { id: null, label: 'Vista' };
  }
}

