// @ts-check

import { hashWithVista, takePendingClientiView, vistaOfHash } from './admin-prefill.js';
import { elFor, uiAddOption, uiIcon } from './admin-ui.js'; // BO-F6-02: the single component library.
import { CLIENTI_NUOVO_ROUTE } from './admin-cliente-nuovo.js'; // backlog:273de560: manual entry opens the form.

// BO-F1-05 — Elenco Clienti: viste rapide, ricerca, filtri raggruppati con
// "Crea un filtro con l'AI", × sui filtri, ordinamento, colonne configurabili
// (tra cui "Budget dichiarato" estratto dall'AI con fonte) e paginazione
// 10/25/50 con ellissi.
//
// Reference: the approved backoffice prototype ("04 Clienti"). The list is a
// read-only projection over `GET /api/customer-data/customers`, which owns
// views (saved query descriptors), filters, sorting and server pagination —
// this view sends the query and renders the page, nothing else. Like every
// admin view, values travel as text, never HTML, so hostile customer names or
// AI excerpts stay inert text. Rows link to the scheda cliente (BO-F1-06).
//
// AI functions ("Crea un filtro con l'AI", natural-language search) run
// through the BO-F0-04 assistant panel via `onAskAi`: without an LLM backend
// the panel stays usable and those questions answer with the key notice —
// the entry point never breaks. The deterministic channel-word search
// ("marco whatsapp") needs no LLM and always works.

import { customerInitials, formatAmount, humanReadError } from './admin-core.js';

/**
 * backlog:2262771da550 — which customer mailboxes never paint. Only real
 * system identities hide: the broker's reserved domain (`…@accordo.invalid`)
 * and provider subjects that carry no address shape (`google|…`, `github|…`
 * with no `@`). A deliverable customer mailbox always reads — even a
 * plus-addressed one (`broker+tag@gmail.com`: `broker+` is a local part, not
 * the broker) or one containing `|` — so the team filter in admin-labels.js
 * (which hides any `broker+…` or `|` string for team screens) never applies
 * here.
 * @param {unknown} value
 * @returns {boolean}
 */
function isSystemCustomerEmail(value) {
  if (typeof value !== 'string') return true;
  const text = value.trim();
  if (text === '') return true;
  if (text.toLowerCase().endsWith('@accordo.invalid')) return true;
  if (!text.includes('@') && text.includes('|')) return true;
  return false;
}

/**
 * backlog:2262771da550 — a customer mailbox worth showing, trimmed, or null
 * when it is empty or a system identity (see isSystemCustomerEmail).
 * @param {unknown} value
 * @returns {string | null}
 */
function customerEmailText(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text !== '' && !isSystemCustomerEmail(text) ? text : null;
}

/**
 * Where the governed file import lives since the Clienti screen stopped
 * embedding it (backlog:80b25fb0, restyle backlog:5b164ab5): the list never
 * writes. Manual entry opens the customer form (backlog:273de560,
 * `#/clienti/nuovo`); the import stays a separate tool, reached from the
 * menu's own voice.
 */
export const CLIENTI_IMPORT_ROUTE = '#/import-clienti';

const CHANNEL_LABELS = Object.freeze({
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  facebook: 'Messenger',
  tiktok: 'TikTok',
  email: 'Email',
  phone: 'Telefono',
  'website-form': 'Form sito',
});

const STATO_LABELS = Object.freeze({ cliente: 'Cliente', contatto: 'Contatto' });

/**
 * backlog:2262771da550 — the Calendario cell names the live appointment
 * state in plain Italian. Terminal states (svolto, non presentato,
 * annullato) never reach the cell: the server ships only the next live one.
 */
const CALENDAR_STATUS_LABELS = Object.freeze({ booked: 'prenotato', confirmed: 'confermato' });

/**
 * backlog:7471d0bd718f — the Stato pill never surfaces the server's raw
 * `status.reason` (technical English diagnostics naming packages, e.g.
 * «no signed business found in the composed packages (orders: not readable
 * here; …)»). The tooltip says in plain Italian why the customer is in
 * that state; an unknown state carries no tooltip rather than a raw
 * diagnostic. The Contatto wording stays honest when the evidence is not
 * all readable («…so this is not a claim none exist»): «finora non
 * risultano» claims no definitive absence (ritorno 1, verifier-back
 * 2026-11-17).
 */
const STATO_TOOLTIPS = Object.freeze({
  cliente: 'È un cliente perché ha almeno un acquisto confermato.',
  contatto: 'È un contatto perché finora non risultano acquisti confermati.',
});

/** Plain-Italian tooltip for a customer state, or null when unknown. */
export function statoTooltip(value) {
  return STATO_TOOLTIPS[String(value ?? '').toLowerCase()] ?? null;
}

/** localStorage key for the visible columns (operator-local, like the shell). */
export const CLIENTI_COLUMNS_KEY = 'accordo.clienti.columns';

/** Fallbacks before the first server answer names the real menus, in prototype order. */
const FALLBACK_VIEWS = Object.freeze([
  { id: 'tutti', label: 'Tutti' },
  { id: 'ricontattare-oggi', label: 'Da ricontattare oggi' },
  { id: 'nuovi-lead', label: 'Nuovi lead' },
  { id: 'clienti-attivi', label: 'Clienti attivi' },
  { id: 'rinnovi-30-giorni', label: 'Rinnovi entro 30 giorni' },
]);
const FALLBACK_SORTS = Object.freeze([
  { id: 'recent', label: 'Ultimo contatto' },
  { id: 'name', label: 'Nome A–Z' },
  { id: 'value', label: 'Valore offerta' },
  { id: 'status', label: 'Stato' },
]);
const FALLBACK_COLUMNS = Object.freeze([
  { id: 'canali', label: 'Canali', always: false, ai: false, def: true },
  { id: 'stato', label: 'Stato', always: false, ai: false, def: true },
  { id: 'ultimo', label: 'Ultimo contatto', always: false, ai: false, def: true },
  { id: 'prossimo', label: 'Prossimo passo', always: false, ai: false, def: true },
  { id: 'calendario', label: 'Calendario', always: false, ai: false, def: true },
  { id: 'email', label: 'Email', always: false, ai: false, def: false },
  { id: 'telefono', label: 'Telefono', always: false, ai: false, def: false },
  { id: 'offerta', label: 'Valore offerta', always: false, ai: false, def: false },
  { id: 'budget', label: 'Budget dichiarato', always: false, ai: true, def: false },
]);
const FALLBACK_SIZES = Object.freeze([10, 25, 50]);
/** Quiet time after the last keystroke before the list searches (same as the Calendario). */
export const SEARCH_DEBOUNCE_MS = 300;
/** «Da leggere»: how often the open list re-reads unread state. */
export const LIST_REFRESH_MS = 60_000;
/** The server's view of customers with unread inbound messages. */
const UNREAD_VIEW = 'da-leggere';
/** «Da rispondere» (backlog:c2bf6b206d96): lit like «Da leggere» when someone waits. */
const AWAITING_VIEW = 'da-rispondere';
/**
 * Grid track per column id: [minimum px, flexible share]. Optional and custom
 * columns get a readable 120px minimum (review #600 P2: never a 0px track).
 */
const COLUMN_TRACKS = Object.freeze({
  canali: [56, '.5fr'],
  stato: [88, '.6fr'],
  ultimo: [200, '2.4fr'],
  prossimo: [110, '1fr'],
  calendario: [110, '1fr'],
});
const OTHER_TRACK = [120, '1fr'];
const CLIENT_TRACK = [170, '1.4fr'];
const ROW_GAP = 16;
const ROW_PADDING = 40;
const CHEVRON = 16;

// The prototype's channel tiles: a short mono mark, the full name in the title.
const CHANNEL_MARKS = Object.freeze({ whatsapp: 'WA', instagram: 'IG', facebook: 'FB', email: '@', tiktok: 'TT', phone: 'TEL', sms: 'SMS', web: 'WEB' });
const channelMark = (system) => CHANNEL_MARKS[String(system ?? '').toLowerCase()] ?? String(system ?? '·').slice(0, 3).toUpperCase();
const ROME_DAY = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', timeZone: 'Europe/Rome' });
/** «20 ott» for a stored date or timestamp; the raw value only when it does not parse. */
const shortDay = (value) => {
  const raw = String(value ?? '');
  const date = new Date(raw.length === 10 ? `${raw}T12:00:00Z` : raw);
  return Number.isNaN(date.getTime()) ? raw.slice(0, 10) : ROME_DAY.format(date).replace('.', '');
};
const ROME_DAY_KEY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' });
const ROME_HM = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
/**
 * The prototype's quando: «oggi 10:20» for a contact of today (Rome), the
 * short day otherwise; the raw value only when it does not parse.
 */
const contactWhen = (value, todayKey = ROME_DAY_KEY.format(new Date())) => {
  const raw = String(value ?? '');
  const date = new Date(raw.length === 10 ? `${raw}T12:00:00Z` : raw);
  if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
  if (ROME_DAY_KEY.format(date) === todayKey) return `oggi ${ROME_HM.format(date)}`;
  return ROME_DAY.format(date).replace('.', '');
};
const channelLabel = (system) => CHANNEL_LABELS[String(system ?? '').toLowerCase()] ?? String(system ?? 'canale');

/**
 * Page numbers with ellipses, like the prototype: first, last and the
 * neighbours of the current page, gaps collapsed to "…".
 * @param {number} pages @param {number} page
 */

export function pageNumbers(pages, page) {
  const nums = [];
  for (let candidate = 1; candidate <= pages; candidate += 1) {
    if (candidate === 1 || candidate === pages || Math.abs(candidate - page) <= 1) nums.push(candidate);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  return nums;
}

/**
 * @param {{doc: any, mount: any, client: any, navigate?: (hash: string) => void,
 *   notify?: (message: string) => void, spaceId?: string | (() => (string | null | undefined)),
 *   onAskAi?: ((question: string) => void) | null,
 *   onManualAdd?: (() => void) | null, storage?: any, schedule?: any,
 *   searchDelayMs?: number, searchSchedule?: (fn: () => void, ms: number) => any,
 *   routeHash?: string | (() => (string | null | undefined)) | null,
 *   replaceHash?: ((hash: string) => void) | null,
 *   onTotal?: ((total: {count: number, exact: boolean}) => void) | null}} deps
 */
export function createCustomerListView(deps) {
  const { doc, mount, navigate = () => {}, notify = () => {}, onAskAi = null } = deps;
  // backlog:a762c28a646c: each name the list shows is remembered, so the
  // scheda it opens reads it at once.
  const knownNames = deps.knownNames && typeof deps.knownNames.remember === 'function' ? deps.knownNames : null;
  const { client } = deps;
  const activeSpaceId = () => {
    const raw = typeof deps.spaceId === 'function' ? deps.spaceId() : deps.spaceId;
    return typeof raw === 'string' && raw !== '' ? raw : null;
  };
  const store = deps.storage ?? null;
  // backlog:7cf5c4931cfc: the view lives in the address
  // (`#/customer-data?vista=...`), so a reload reopens it. Read late: the
  // hash at route entry wins over the one-time handoff, which stays as the
  // fallback when the query is lost. Never the window directly — injected
  // for tests.
  const currentRouteHash = () => {
    const raw = typeof deps.routeHash === 'function' ? deps.routeHash() : deps.routeHash;
    return typeof raw === 'string' && raw !== '' ? raw : null;
  };
  const replaceRouteHash = typeof deps.replaceHash === 'function' ? deps.replaceHash : null;
  /** Keep the address on the open view after a view tap, without re-routing. */
  function syncViewAddress() {
    if (replaceRouteHash === null) return;
    try {
      replaceRouteHash(hashWithVista(currentRouteHash() ?? '#/customer-data', state.vista));
    } catch {
      // The list already shows the view; the address stays as it was.
    }
  }

  const el = elFor(doc); // BO-F6-02: shared element builder.
  const link = (href, text, action) => {
    const node = el('a', undefined, text);
    node.setAttribute('href', href);
    if (action) node.setAttribute('data-action', action);
    return node;
  };

  // Custom fields (backlog:434cc39a): `campo` is the field key, `valore`
  // the optional needle — the same pair the list query reads server-side.
  const state = {
    vista: 'tutti', q: '', canale: 'all', stato: 'all', sort: 'recent',
    campo: '', valore: '',
    page: 1, pageSize: 10, columns: null,
  };
  let data = null;
  // backlog:5af848afdb63: the last answer's view pills, with their numbers,
  // so a failed read keeps the other views' counts instead of wiping them.
  let lastViews = null;
  let lastViewsKey = null;
  /** The space and the explicit filters a pill count was read over: counts
   * never depend on the active view, so a failed read reuses them while the
   * space and the filters match — never another space's numbers. */
  function filterKey() {
    return [activeSpaceId() ?? '', state.q, state.canale, state.stato, state.campo, state.valore].join('|');
  }
  // backlog:5af848afdb63 (seguito 19/11): the last known title total and
  // column menus, for a failed read: the title keeps its number (or nothing
  // when never read) and the columns toggle keeps its count. Keyed like the
  // pills, plus the view for the title — a total belongs to the view it was
  // read over.
  let lastTotal = null;
  let lastTotalKey = null;
  let lastColumns = null;
  let lastColumnsKey = null;
  /** Keep the last answer's view pills (with their numbers) for a later failed read. */
  function rememberViews(key) {
    if (Array.isArray(data?.views)) {
      lastViews = data.views;
      lastViewsKey = key;
    }
    // A failed read keeps the last known title number and column menus too —
    // never a fallback reshuffle.
    if (Array.isArray(data?.columns)) {
      lastColumns = data.columns;
      lastColumnsKey = key;
    }
    if (data && !data.error && Number.isFinite(Number(data.total))) {
      lastTotal = Number(data.total);
      lastTotalKey = `${key}|${state.vista}`;
    }
  }
  let renderToken = 0;
  // Search while typing (backlog:754918ad8da7): the quiet time before one
  // read, and the timer — both injectable so tests drive them by hand. A
  // newer keystroke, Enter or Azzera bumps the sequence and drops the
  // pending read.
  const searchDelayMs = Number.isInteger(deps.searchDelayMs) && deps.searchDelayMs >= 0
    ? deps.searchDelayMs
    : SEARCH_DEBOUNCE_MS;
  const searchSchedule = typeof deps.searchSchedule === 'function'
    ? deps.searchSchedule
    : (fn, ms) => setTimeout(fn, ms);
  let searchSeq = 0;
  // «Da leggere»: while the list is on screen and the server serves read
  // state, it re-reads quietly so a new message lights its row up without a
  // reload. Injectable for tests; the handle never keeps a process alive.
  const schedule = typeof deps.schedule === 'function'
    ? deps.schedule
    : (fn, ms) => { const handle = setTimeout(fn, ms); handle?.unref?.(); return handle; };

  /**
   * Every known column carries an explicit boolean: a stored choice where the
   * operator made one, the server default otherwise. A missing key must read
   * as off (`=== true` everywhere below), never as on — otherwise an opt-in
   * column like the AI budget renders before the operator asks for it, and
   * its toggle can never switch it on.
   */
  function normalizeColumns(columnsMeta, stored) {
    const normalized = {};
    for (const column of columnsMeta) {
      if (column.always) continue;
      if (stored && typeof stored[column.id] === 'boolean') normalized[column.id] = stored[column.id];
      else normalized[column.id] = column.def === true;
    }
    return normalized;
  }

  function readStoredColumns() {
    try {
      const raw = store?.getItem?.(CLIENTI_COLUMNS_KEY);
      if (typeof raw !== 'string' || raw === '') return null;
      const parsed = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function writeStoredColumns() {
    try {
      store?.setItem?.(CLIENTI_COLUMNS_KEY, JSON.stringify(state.columns));
    } catch {
      // Private mode: the columns still apply to this tab.
    }
  }

  function clearMount() {
    while (mount.firstChild) mount.removeChild(mount.firstChild);
  }

  function queryString() {
    const params = new URLSearchParams();
    params.set('vista', state.vista);
    params.set('sort', state.sort);
    params.set('page', String(state.page));
    params.set('pageSize', String(state.pageSize));
    if (state.q !== '') params.set('q', state.q);
    if (state.canale !== 'all') params.set('canale', state.canale);
    if (state.stato !== 'all') params.set('stato', state.stato);
    if (state.campo !== '') params.set('campo', state.campo);
    if (state.campo !== '' && state.valore !== '') params.set('valore', state.valore);
    const spaceId = activeSpaceId();
    if (spaceId) params.set('spaceId', spaceId);
    return params.toString();
  }

  /**
   * The screen frame (title, search, views, tools, chips, table) is built
   * once per route entry (backlog:754918ad8da7): a reload repaints only the
   * parts that read the answer, so the search field keeps its focus and its
   * caret while the list filters, an open menu stays open, and the rows
   * stay on screen while the next page loads — no blank frame, no jump.
   */
  let frame = null;

  /** Route entry: a fresh frame, then the read. */
  function render() {
    // A keystroke read left pending by the previous frame dies here.
    searchSeq += 1;
    // backlog:c2bf6b206d96: Oggi's «Vedi tutte» opens the list on a view —
    // the view alone, never a search or filter left from an earlier visit
    // (review Muse #795). backlog:7cf5c4931cfc: the address names the view,
    // so a reload reopens it; the handoff is taken (cleared) either way and
    // only applies when the address names none. Every hash-driven entry
    // resets (review #935 giro 1 P1: same-view Oggi entry must clear too);
    // only a hash naming no view keeps the search and filters
    // (backlog:2067a415405c: back from a scheda).
    const pendingView = takePendingClientiView(store);
    const hashView = vistaOfHash(currentRouteHash());
    if (hashView !== null) {
      Object.assign(state, {
        vista: hashView, q: '', canale: 'all', stato: 'all', campo: '', valore: '', sort: 'recent', page: 1,
      });
    } else if (pendingView !== null && pendingView !== state.vista) {
      Object.assign(state, {
        vista: pendingView, q: '', canale: 'all', stato: 'all', campo: '', valore: '', sort: 'recent', page: 1,
      });
    }
    // backlog:2067a415405c: coming back to Clienti (e.g. Indietro from a
    // scheda) keeps the search too — like the filters, it shows in the bar
    // and clears only with its own Azzera.
    drawShell();
    return load();
  }

  async function load() {
    const token = ++renderToken;
    if (frame === null) drawShell();
    const statusLine = frame.status;
    // The first read has nothing to show yet; a later read with a search
    // says the search is running (backlog:120f2994, production 14/11: the
    // list stayed grey for 30 s with no sign of work), so the wait never
    // reads as a stuck screen. A later read without a search keeps the
    // old line: only the table reads busy, the bar never jumps.
    // (Same outcomes as backlog:88ab568cdcba: first read «Caricamento…»,
    // later read with a search «Ricerca in corso…», rows and focus kept.)
    if (statusLine && (data === null || state.q !== '')) {
      statusLine.textContent = data === null ? 'Caricamento…' : 'Ricerca in corso…';
    }
    frame.body.setAttribute('aria-busy', 'true');
    const key = filterKey();
    try {
      data = await client.request(`/api/customer-data/customers?${queryString()}`);
    } catch (error) {
      if (token !== renderToken) return;
      if (resetUnavailableFitSort(error)) return load();
      // A search the server could not answer in time (503 from the /bo
      // bridge timeout): say what happened and what to do, never a code.
      // Every failed read goes through humanReadError, the timeout too, so
      // the console always names status, code and space (review #904 giro 1:
      // the timeout branch used to skip reportFailure and log nothing).
      const timedOut = error?.status === 503 || error?.code === 'BO_ADMIN_READ_TIMEOUT';
      const spaceId = activeSpaceId();
      data = {
        error: humanReadError(error, {
          failed: timedOut
            ? 'La ricerca ha impiegato troppo tempo. Riprova tra poco con meno parole.'
            : 'L\u2019elenco non si \u00E8 potuto leggere.',
          log: spaceId === null ? undefined : (text, cause) => console.error(text, { ...cause, spaceId }),
        }),
        status: error?.status ?? null,
      };
    }
    if (token !== renderToken) return;
    rememberViews(key);
    paint();
    reportTotal();
    armRefresh(token);
  }

  /**
   * The unfiltered list total is the Clienti badge (backlog:ff8bb60f417f):
   * whenever the list reads it, the sidebar takes it, so the badge never
   * stays behind a customer created anywhere — form, AI, import or another
   * tab. A filtered page or a failed read says nothing.
   */
  function reportTotal() {
    if (typeof deps.onTotal !== 'function' || !data || data.error) return;
    const unfiltered = state.vista === 'tutti' && state.q === '' && state.canale === 'all'
      && state.stato === 'all' && state.campo === '';
    const total = Number(data.total);
    if (!unfiltered || !Number.isInteger(total) || total < 0) return;
    try {
      deps.onTotal({ count: total, exact: data.totalIsExact !== false });
    } catch {
      // The badge stays as it was; the list is already painted.
    }
  }

  function resetUnavailableFitSort(error) {
    if (state.sort !== 'fit' || error?.code !== 'CUSTOMER_FIT_SORT_UNAVAILABLE') return false;
    Object.assign(state, { sort: 'recent', page: 1 });
    return true;
  }

  /** True when the server names read state on the rows (`unreadCount`). */
  const servesReadState = (answer) => Array.isArray(answer?.items)
    && answer.items.some((row) => Number.isFinite(Number(row?.unreadCount)) && row?.unreadCount !== null);
  /** What a quiet re-read compares: who is unread and what was said last. */
  const unreadShape = (answer) => JSON.stringify((answer?.items ?? []).map((row) => [
    row?.id, row?.unreadCount ?? null, row?.lastContactAt ?? null,
  ]).concat((answer?.views ?? []).map((view) => [view?.id, view?.count ?? null])));

  /** When fit is offered, the score and its reasons can change independently of messages. */
  const fitShape = (answer) => answer?.columns?.some(({ id }) => id === 'punteggio')
    ? JSON.stringify((answer.items ?? []).map(({ fit }) => fit ?? null))
    : null;

  function armRefresh(token) {
    if (!servesReadState(data)) return;
    schedule(() => { void refreshQuietly(token); }, LIST_REFRESH_MS);
  }

  async function refreshQuietly(token) {
    if (token !== renderToken) return;
    // Never repaint under the operator's hands: a hidden tab, a focused
    // search field or an open menu waits for the next round.
    const busy = doc?.visibilityState === 'hidden'
      || openMenus.some((entry) => !String(entry?.menu?.getAttribute?.('class') ?? 'hidden').split(/\s+/).includes('hidden'))
      || mount.querySelector?.('.bo-clienti-search input') === doc?.activeElement;
    if (busy) {
      armRefresh(token);
      return;
    }
    let next;
    const key = filterKey();
    try {
      next = await client.request(`/api/customer-data/customers?${queryString()}`);
    } catch (error) {
      if (token !== renderToken) return;
      if (resetUnavailableFitSort(error)) return load();
      armRefresh(token);
      return;
    }
    if (token !== renderToken) return;
    if (unreadShape(next) !== unreadShape(data) || fitShape(next) !== fitShape(data)) {
      data = next;
      rememberViews(key);
      paint();
    }
    armRefresh(token);
  }

  function reload(resetPage = true) {
    if (resetPage) state.page = 1;
    void load();
  }

  // Pop-up menus: one open at a time, Escape closes, a click outside closes.
  // Each view instance owns its handler (no global doc flag): the handler
  // only touches this view's menus, so navigation away/back never leaves a
  // view without outside-close. Clicks inside a menu wrap (including the
  // opening click, which bubbles to the document in a real browser) are
  // ignored via the wrap guard plus stopPropagation on the toggles.
  const openMenus = [];
  const isInsideMenuWrap = (node) => {
    let current = node ?? null;
    while (current) {
      const classes = typeof current.getAttribute === 'function'
        ? String(current.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
        : [];
      if (classes.includes('bo-clienti-menuwrap')) return true;
      current = current.parentNode ?? null;
    }
    return false;
  };
  const syncAllMenus = () => {
    for (const entry of openMenus) entry.sync();
  };
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', (event) => {
      if (isInsideMenuWrap(event?.target ?? null)) return;
      for (const entry of openMenus) entry.menu.classList.add('hidden');
      syncAllMenus();
    });
  }

  function closeMenus(except = null) {
    for (const entry of openMenus) {
      if (entry.menu !== except) {
        entry.menu.classList.add('hidden');
        entry.sync();
      }
    }
  }

  /**
   * The prototype's toolbar toggle: a stroke icon, an optional count and an
   * optional badge, never words. The accessible name always says what the
   * icon means, so the icon-only toggle stays usable without sight.
   */
  function toolLabel(icon, { text = null, word = null, badge = null } = {}) {
    const node = el('span', 'bo-clienti-tool');
    node.appendChild(uiIcon(doc, icon));
    if (text !== null) node.appendChild(el('span', 'bo-clienti-toolcount', text));
    if (word !== null) node.appendChild(el('span', 'bo-clienti-toolword', word));
    if (badge !== null && badge > 0) node.appendChild(el('span', 'bo-clienti-toolbadge', String(badge)));
    return node;
  }

  // Note: a live NodeList has no .find, so copy it first — the fake DOM
  // used by the unit tests backs childNodes with a plain array.
  const toggleOf = (wrap) => Array.from(wrap?.childNodes ?? [])
    .find((node) => String(node.tagName ?? '').toLowerCase() === 'button') ?? null;

  function menuBox(label, build, title, buttonClass = 'bo-clienti-menubutton', scope = 'frame') {
    const wrap = el('div', 'bo-clienti-menuwrap');
    const button = el('button', buttonClass, typeof label === 'string' ? label : '');
    if (label !== null && typeof label === 'object') button.appendChild(label);
    button.setAttribute('aria-haspopup', 'true');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('title', title ?? label);
    const menu = el('div', 'bo-clienti-menu hidden');
    const syncExpanded = () => {
      button.setAttribute('aria-expanded', menu.classList.contains('hidden') ? 'false' : 'true');
    };
    openMenus.push({ menu, sync: syncExpanded, scope });
    button.addEventListener('click', (event) => {
      event?.stopPropagation?.();
      const willOpen = menu.classList.contains('hidden');
      closeMenus(menu);
      menu.classList.toggle('hidden', !willOpen);
      syncExpanded();
    });
    const closeOnEscape = (event) => {
      if (event?.key === 'Escape') {
        menu.classList.add('hidden');
        syncExpanded();
      }
    };
    button.addEventListener('keydown', closeOnEscape);
    menu.addEventListener('keydown', closeOnEscape);
    menu.addEventListener('click', (event) => {
      event?.stopPropagation?.();
    });
    build(menu, () => {
      menu.classList.add('hidden');
      syncExpanded();
    });
    wrap.appendChild(button);
    wrap.appendChild(menu);
    return wrap;
  }

  /**
   * What the current read selects: the view label and the active explicit
   * filters. The empty page and the failed read name the same scope, so
   * «Nessun cliente…» and the error line agree (backlog:5af848afdb63).
   */
  function readScope(views, columnsMeta) {
    const viewLabel = views.find((view) => view?.id === state.vista)?.label ?? null;
    const inView = state.vista !== 'tutti' && viewLabel !== null ? ` in «${viewLabel}»` : '';
    const excluding = [];
    if (state.q !== '') excluding.push(`ricerca «${state.q}»`);
    if (state.canale !== 'all') excluding.push(`canale ${channelLabel(state.canale)}`);
    if (state.stato !== 'all') excluding.push(`stato ${STATO_LABELS[state.stato] ?? state.stato}`);
    if (state.campo !== '') {
      const campoLabel = columnsMeta.find((column) => column.id === `campo:${state.campo}`)?.label ?? state.campo;
      excluding.push(state.valore !== '' ? `${campoLabel}: «${state.valore}»` : `campo ${campoLabel}`);
    }
    return { viewLabel, inView, excluding };
  }

  /** The menus and the columns, from the last answer or the prototype fallbacks. */
  function metaOf() {
    // backlog:5af848afdb63: a failed read keeps the last pills — with their
    // numbers — while the space and the filters match, so one refusing list
    // never wipes the others' counts, nor borrows another space's. Unknown
    // stays bare: a missing count is «unknown», never a false 0.
    const views = Array.isArray(data?.views) ? data.views
      : (lastViews !== null && lastViewsKey === filterKey() ? lastViews : FALLBACK_VIEWS);
    const sorts = data?.sorts ?? FALLBACK_SORTS;
    // Custom fields (backlog:434cc39a): every space-wide definition reads
    // as an opt-in list column, off until the operator asks for it — the
    // same explicit-boolean rule as the AI budget column.
    const customDefs = Array.isArray(data?.customColumns) ? data.customColumns : [];
    // backlog:5af848afdb63 (seguito 19/11): the columns toggle keeps the last
    // menus it knew, so a failed read never reshuffles its count.
    const columnsMeta = [
      ...(data?.columns ?? (lastColumns !== null && lastColumnsKey === filterKey() ? lastColumns : FALLBACK_COLUMNS)),
      ...customDefs.map((def) => ({
        id: `campo:${def?.key ?? ''}`,
        label: def?.label ?? def?.key ?? 'campo',
        always: false,
        ai: false,
        def: false,
      })),
    ];
    const sizes = data?.pageSizes ?? FALLBACK_SIZES;
    return { views, sorts, customDefs, columnsMeta, sizes };
  }

  /**
   * One choice in a pick-one menu (backlog:754918ad8da7): the active option
   * carries the ✓ and aria-checked, like the Pipeline filter voices, so the
   * open menu says which order or filter is on.
   */
  function choiceItem(label, active) {
    const item = el('button', 'bo-clienti-item' + (active ? ' active' : ''));
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', active ? 'true' : 'false');
    const check = el('span', 'bo-clienti-check', active ? '✓' : '');
    check.setAttribute('aria-hidden', 'true');
    item.appendChild(check);
    item.appendChild(el('span', undefined, label));
    return item;
  }

  /** Builds the frame once per route entry: nothing in it reads the answer. */
  function drawShell() {
    clearMount();
    openMenus.length = 0;
    const panel = el('section', 'bo-clienti');
    const title = el('h1', 'bo-clienti-title', 'Clienti');
    const headRow = el('div', 'bo-clienti-bar');
    headRow.appendChild(title);
    // "Aggiungi cliente": AI paste writes nothing until applied (preview is
    // the plan-then-confirm surface below), manual entry opens the customer
    // form (#/clienti/nuovo) — the list owns no record creation of its own.
    // The governed JSON import stays a separate tool on #/import-clienti.
    headRow.appendChild(menuBox('Aggiungi cliente', (menu, closeMenu) => {
      menu.classList.add('ui-add-menu');
      const addItem = (action, label, hint, onPick) => {
        // backlog:4968615de0a4: the import has its own file mark, never
        // the pencil of «Compila manualmente».
        const item = uiAddOption(doc, { kind: action === 'add-ai' ? 'ai' : 'manual', title: label, line: hint,
          icon: action === 'add-import' ? 'importa' : undefined,
          attrs: { 'data-action': action } });
        item.addEventListener('click', () => {
          closeMenu();
          onPick();
        });
        menu.appendChild(item);
      };
      addItem('add-ai', "Crea con l'AI", 'Incolla un messaggio o un biglietto da visita', () => {
        if (typeof onAskAi === 'function') {
          onAskAi('Voglio creare un cliente: ti incollo un messaggio o un biglietto da visita.');
        } else {
          notify('Apri la barra AI (⌘K) e incolla un messaggio o un biglietto da visita.');
        }
      });
      addItem('add-manual', 'Compila manualmente', 'Nome, recapiti e azienda', () => {
        if (typeof deps.onManualAdd === 'function') {
          deps.onManualAdd();
        } else {
          navigate(CLIENTI_NUOVO_ROUTE);
        }
      });
      addItem('add-import', 'Importa da file', 'CSV: abbina le colonne e importa', () => {
        navigate(CLIENTI_IMPORT_ROUTE);
      });
    }, 'Aggiungi cliente', 'bo-clienti-menubutton ui-btn-primary'));
    panel.appendChild(headRow);
    // The status line (first read, empty page, errors) sits under the bar,
    // beside the table it speaks about: its text never pushes the search
    // and the tools down (backlog:754918ad8da7).
    const status = el('p', 'bo-muted bo-clienti-status', '');
    status.setAttribute('aria-live', 'polite');

    // ── search (the prototype's ✦ field), then views and tools on one bar ──
    const form = el('form', 'bo-clienti-search');
    form.appendChild(el('span', 'bo-clienti-spark', '✦'));
    form.setAttribute('role', 'search');
    const input = el('input', 'ui-field'); // BO-F6-02: through the library, never raw.
    // backlog:4968615de0a4: one way to clear the search — the field's own
    // Azzera. A plain text field carries no browser ×, and the search is no
    // chip either (it is already in the field); Invio still searches.
    input.setAttribute('type', 'text');
    input.setAttribute('enterkeyhint', 'search');
    input.setAttribute('name', 'q');
    input.setAttribute('aria-label', 'Cerca clienti');
    input.setAttribute('placeholder', 'Cerca per nome o chiedi: «lead da Instagram», «chi è di Milano»');
    input.value = state.q;
    const clearSearch = el('button', 'bo-clienti-searchclear', 'Azzera');
    clearSearch.setAttribute('type', 'button');
    clearSearch.setAttribute('data-action', 'clear-search');
    const syncClearSearch = () => {
      clearSearch.classList.toggle('hidden', String(input.value ?? '') === '');
    };
    syncClearSearch();
    // The list filters while the operator types (backlog:754918ad8da7): one
    // read after SEARCH_DEBOUNCE_MS of quiet, never one per keystroke. The
    // field itself is never rebuilt, so focus and caret stay where they are.
    // Enter still searches at once.
    // The quiet-time read skips a query already on screen; an explicit
    // Cerca/Invio or Azzera always reads, so it also retries a failed read.
    const searchNow = ({ explicit = false } = {}) => {
      searchSeq += 1;
      const next = String(input.value ?? '').trim().replace(/\s+/g, ' ');
      if (!explicit && next === state.q && !data?.error) return;
      state.q = next;
      reload();
    };
    input.addEventListener('input', () => {
      syncClearSearch();
      const seq = ++searchSeq;
      searchSchedule(() => {
        if (seq !== searchSeq) return;
        searchNow();
      }, searchDelayMs);
    });
    clearSearch.addEventListener('click', () => {
      input.value = '';
      syncClearSearch();
      searchNow({ explicit: true });
    });
    const go = el('button', undefined, 'Cerca');
    go.setAttribute('type', 'submit');
    form.appendChild(input);
    form.appendChild(clearSearch);
    form.appendChild(go);
    form.addEventListener('submit', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      searchNow({ explicit: true });
    });
    panel.appendChild(form);

    const viewsRow = el('div', 'bo-clienti-views');
    viewsRow.setAttribute('role', 'tablist');
    viewsRow.setAttribute('aria-label', 'Viste rapide');
    const toolbar = el('div', 'bo-clienti-toolbar');
    const bar = el('div', 'bo-clienti-bar');
    bar.appendChild(viewsRow);
    bar.appendChild(toolbar);
    panel.appendChild(bar);
    const chips = el('div', 'bo-clienti-chips');
    panel.appendChild(chips);
    panel.appendChild(status);
    const body = el('div', 'bo-clienti-body');
    panel.appendChild(body);
    mount.appendChild(panel);
    frame = { panel, title, status, input, syncClearSearch, viewsRow, toolbar, chips, body };
    paintFrame();
  }

  /** Repaints what reads the answer: title count, views, tools, chips and the table. */
  function paint() {
    if (frame === null) drawShell();
    else paintFrame();
  }

  function paintFrame() {
    const meta = metaOf();
    if (state.columns === null) state.columns = normalizeColumns(meta.columnsMeta, readStoredColumns());
    else state.columns = normalizeColumns(meta.columnsMeta, state.columns);
    // backlog:5af848afdb63 (seguito 19/11): the title keeps the last number it
    // knew for this view — or nothing when it never read one.
    const readTotal = data && Number.isFinite(Number(data.total)) ? Number(data.total) : null;
    const total = readTotal
      ?? (lastTotal !== null && lastTotalKey === `${filterKey()}|${state.vista}` ? lastTotal : null);
    frame.title.textContent = total === null ? 'Clienti' : 'Clienti ';
    if (total !== null) frame.title.appendChild(el('span', 'bo-clienti-count', String(total)));
    paintViews(meta);
    paintTools(meta);
    paintChips(meta);
    frame.body.removeAttribute('aria-busy');
    while (frame.body.firstChild) frame.body.removeChild(frame.body.firstChild);
    frame.status.textContent = '';
    if (!data) return;
    if (data.error) {
      // backlog:5af848afdb63: a failed read names what it was for — the view
      // and the filters, like the empty page — and offers Riprova on the same
      // read, in Italian. The pills above keep the last numbers read.
      const unavailable = data.status === 404;
      frame.status.textContent = '';
      if (unavailable) {
        frame.status.textContent = 'Clienti non composto in questo spazio';
      } else {
        const { viewLabel, excluding } = readScope(meta.views, meta.columnsMeta);
        const viewName = state.vista !== 'tutti' && viewLabel !== null ? `«${viewLabel}»` : (excluding.length > 0 ? 'Clienti' : '');
        const scope = viewName === '' ? '' : (excluding.length > 0 ? `${viewName} con ${excluding.join(', ')}` : viewName);
        const failed = String(data.error ?? '');
        frame.status.textContent = scope === '' ? failed : `${scope}: ${failed.charAt(0).toLowerCase()}${failed.slice(1)}`;
      }
      const retry = el('button', 'bo-clienti-retry ui-btn', 'Riprova');
      retry.setAttribute('type', 'button');
      retry.setAttribute('data-action', 'clienti-retry');
      retry.addEventListener('click', () => { reload(); });
      frame.status.appendChild(retry);
      return;
    }
    drawList(frame.body, meta.columnsMeta, meta.sizes);
  }

  // ── quick views ─────────────────────────────────────────────────────
  function paintViews({ views }) {
    const viewsRow = frame.viewsRow;
    while (viewsRow.firstChild) viewsRow.removeChild(viewsRow.firstChild);
    for (const view of views) {
      // backlog:5af848afdb63: every view carries its number when the server
      // named it — even 0. A view whose count was never read (the answer is
      // not in yet, or the server refused that derived view) shows its bare
      // label: a missing count is «unknown», never a false 0.
      const count = typeof view.count === 'number' && Number.isFinite(view.count) ? view.count : null;
      const label = count === null ? view.label : `${view.label} ${count}`;
      const button = el('button', 'bo-clienti-view' + (state.vista === view.id ? ' active' : ''), label);
      button.setAttribute('role', 'tab');
      button.setAttribute('data-view', view.id);
      if ((view.id === UNREAD_VIEW || view.id === AWAITING_VIEW) && Number.isFinite(count) && count > 0) button.setAttribute('data-attention', 'true');
      if (state.vista === view.id) button.setAttribute('aria-selected', 'true');
      button.addEventListener('click', () => {
        if (state.vista === view.id) return;
        state.vista = view.id;
        syncViewAddress();
        reload();
      });
      viewsRow.appendChild(button);
    }
  }

  function paintTools({ sorts, customDefs, columnsMeta }) {
    const toolbar = frame.toolbar;
    while (toolbar.firstChild) toolbar.removeChild(toolbar.firstChild);
    for (let index = openMenus.length - 1; index >= 0; index -= 1) {
      if (openMenus[index].scope === 'tools') openMenus.splice(index, 1);
    }

    // The prototype toolbar carries exactly three icons (filters, sort,
    // columns with its visible/total), so the assistant entry joins the
    // Filtri menu instead of a fourth word beside it: same question, same
    // fallback, same action, one tap away.
    const activeFilters = (state.canale !== 'all' ? 1 : 0) + (state.stato !== 'all' ? 1 : 0) + (state.campo !== '' ? 1 : 0);
    const filtersBox = menuBox(toolLabel('filtri', { badge: activeFilters }), (menu, closeMenu) => {
      const aiItem = el('button', 'bo-clienti-item', '✦ Crea un filtro con l’AI');
      aiItem.setAttribute('data-action', 'ai-filter');
      aiItem.setAttribute('title', 'Descrivi chi vuoi vedere: senza chiave LLM il pannello resta utilizzabile e la domanda libera è spenta');
      aiItem.addEventListener('click', () => {
        closeMenu();
        if (typeof onAskAi === 'function') {
          onAskAi('Crea un filtro per i clienti: chi devo vedere?');
        } else {
          notify('Apri la barra AI (⌘K) e descrivi chi vuoi vedere.');
        }
      });
      menu.appendChild(aiItem);
      menu.appendChild(el('p', 'bo-clienti-group', 'Canale'));
      for (const value of ['all', 'whatsapp', 'instagram', 'facebook', 'email', 'tiktok', 'phone']) {
        const item = choiceItem(value === 'all' ? 'Tutti i canali' : channelLabel(value), state.canale === value);
        item.setAttribute('data-filter', `canale:${value}`);
        item.addEventListener('click', () => {
          state.canale = value;
          reload();
        });
        menu.appendChild(item);
      }
      menu.appendChild(el('p', 'bo-clienti-group', 'Stato'));
      for (const value of ['all', 'cliente', 'contatto']) {
        const item = choiceItem(value === 'all' ? 'Tutti gli stati' : STATO_LABELS[value], state.stato === value);
        item.setAttribute('data-filter', `stato:${value}`);
        item.addEventListener('click', () => {
          state.stato = value;
          reload();
        });
        menu.appendChild(item);
      }
      // Custom fields (backlog:434cc39a): one space-wide field filters the
      // list, with an optional value needle — the pair the server reads.
      if (customDefs.length > 0) {
        menu.appendChild(el('p', 'bo-clienti-group', 'Campo personalizzato'));
        for (const def of customDefs) {
          const key = String(def?.key ?? '');
          if (key === '') continue;
          const item = el('button', 'bo-clienti-item' + (state.campo === key ? ' active' : ''),
            String(def?.label ?? key));
          item.setAttribute('data-campo', key);
          item.addEventListener('click', () => {
            state.campo = state.campo === key ? '' : key;
            state.valore = '';
            reload();
          });
          menu.appendChild(item);
        }
        if (state.campo !== '') {
          const needle = el('input', 'ui-field');
          needle.setAttribute('type', 'search');
          needle.setAttribute('name', 'valore');
          needle.setAttribute('aria-label', 'Valore del campo personalizzato');
          needle.setAttribute('placeholder', 'Valore…');
          needle.value = state.valore;
          menu.appendChild(needle);
          const apply = el('button', 'bo-clienti-item', 'Applica valore');
          apply.setAttribute('data-action', 'apply-campo');
          apply.addEventListener('click', () => {
            state.valore = String(needle.value ?? '').trim();
            reload();
          });
          menu.appendChild(apply);
        }
      }
      menu.appendChild(el('p', 'bo-muted', 'Es. «clienti di Milano con offerta sopra 10.000 €»'));
    }, 'Filtri', undefined, 'tools');
    toggleOf(filtersBox)?.setAttribute('aria-label', activeFilters > 0 ? `Filtri: ${activeFilters} attivi` : 'Filtri');
    toolbar.appendChild(filtersBox);

    // backlog:754918ad8da7: the toggle reads «Ordina: <ordine>» on screen,
    // not only in its accessible name, and the open menu ticks the order on.
    const currentSort = sorts.find((sort) => sort.id === state.sort) ?? null;
    const sortBox = menuBox(toolLabel('ordina', { word: currentSort ? `Ordina: ${currentSort.label}` : null }), (menu) => {
      menu.appendChild(el('p', 'bo-clienti-group', 'Ordina per'));
      for (const sort of sorts) {
        const item = choiceItem(sort.label, state.sort === sort.id);
        item.setAttribute('data-sort', sort.id);
        item.addEventListener('click', () => {
          if (state.sort === sort.id) return;
          state.sort = sort.id;
          reload();
        });
        menu.appendChild(item);
      }
    }, `Ordina: ${currentSort?.label ?? ''}`, undefined, 'tools');
    toggleOf(sortBox)?.setAttribute('aria-label', `Ordina: ${currentSort?.label ?? ''}`);
    toolbar.appendChild(sortBox);

    const configurable = columnsMeta.filter((column) => !column.always);
    const visibleCount = () => configurable.filter((column) => state.columns[column.id] === true).length;
    // Prototype "04 Clienti": the columns toggle is an icon with its
    // visible/total count, like the toolbar's other two icons.
    const columnsLabel = toolLabel('colonne', { text: `${visibleCount()}/${configurable.length}` });
    /** @type {Array<{column: any, item: any}>} */
    const columnItems = [];
    const columnsBox = menuBox(columnsLabel, (menu) => {
      menu.appendChild(el('p', 'bo-clienti-group', 'Colonne visibili'));
      for (const column of columnsMeta) {
        if (!column.always) continue;
        const fixed = el('span', 'bo-muted', `${column.label} · sempre visibile`);
        fixed.setAttribute('aria-disabled', 'true');
        menu.appendChild(fixed);
      }
      for (const column of columnsMeta) {
        if (column.always) continue;
        const item = el('button', 'bo-clienti-item', '');
        item.setAttribute('data-column', column.id);
        item.setAttribute('role', 'menuitemcheckbox');
        item.addEventListener('click', () => {
          state.columns = { ...state.columns, [column.id]: state.columns[column.id] !== true };
          applyColumns();
        });
        columnItems.push({ column, item });
        menu.appendChild(item);
      }
      const reset = el('button', 'bo-clienti-item', 'Ripristina');
      reset.setAttribute('data-action', 'reset-columns');
      reset.addEventListener('click', () => {
        state.columns = normalizeColumns(columnsMeta, null);
        applyColumns();
      });
      menu.appendChild(reset);
    }, 'Colonne', undefined, 'tools');
    const columnsToggle = toggleOf(columnsBox);
    const countNode = columnsLabel.querySelector?.('.bo-clienti-toolcount') ?? null;
    const syncColumnsMenu = () => {
      for (const { column, item } of columnItems) {
        const on = state.columns[column.id] === true;
        item.textContent = `${on ? '✓' : '○'} ${column.label}${column.ai ? ' ✦' : ''}`;
        item.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      if (countNode) countNode.textContent = `${visibleCount()}/${configurable.length}`;
      columnsToggle?.setAttribute('aria-label', `Colonne: ${visibleCount()} di ${configurable.length} visibili`);
    };
    // A column tick repaints the table and this menu's own lines only: the
    // menu stays open between ticks (backlog:754918ad8da7).
    const applyColumns = () => {
      writeStoredColumns();
      syncColumnsMenu();
      if (data && !data.error) {
        while (frame.body.firstChild) frame.body.removeChild(frame.body.firstChild);
        const meta = metaOf();
        drawList(frame.body, meta.columnsMeta, meta.sizes);
      }
    };
    syncColumnsMenu();
    toolbar.appendChild(columnsBox);
  }

  // ── active filter chips with × ────────────────────────────────────────
  function paintChips({ customDefs }) {
    const chips = frame.chips;
    while (chips.firstChild) chips.removeChild(chips.firstChild);
    const chip = (label, clear) => {
      const node = el('span', 'bo-clienti-chip');
      node.appendChild(el('span', undefined, label));
      const button = el('button', 'bo-clienti-chipx', '×');
      button.setAttribute('aria-label', `Rimuovi filtro ${label}`);
      button.addEventListener('click', clear);
      node.appendChild(button);
      chips.appendChild(node);
    };
    if (state.canale !== 'all') chip(channelLabel(state.canale), () => { state.canale = 'all'; reload(); });
    if (state.stato !== 'all') chip(STATO_LABELS[state.stato] ?? state.stato, () => { state.stato = 'all'; reload(); });
    if (state.campo !== '') {
      const def = customDefs.find((entry) => String(entry?.key ?? '') === state.campo) ?? null;
      const label = String(def?.label ?? state.campo);
      chip(state.valore !== '' ? `${label}: ${state.valore}` : label, () => {
        state.campo = '';
        state.valore = '';
        reload();
      });
    }
    if (chips.childNodes.length > 0) {
      // Clears the filters only: the search keeps its own Azzera.
      const clearAll = el('button', 'bo-clienti-clear', 'Azzera filtri');
      clearAll.addEventListener('click', () => {
        state.canale = 'all';
        state.stato = 'all';
        state.campo = '';
        state.valore = '';
        reload();
      });
      chips.appendChild(clearAll);
    }
    chips.classList.toggle('hidden', chips.childNodes.length === 0);
  }

  /** A cleared search empties the field too, and drops a pending keystroke read. */
  function clearSearchField() {
    if (frame === null) return;
    searchSeq += 1;
    frame.input.value = '';
    frame.syncClearSearch();
  }

  function cellFor(row, columnId) {
    switch (columnId) {
      case 'canali': {
        // backlog:2262771da550 — the row's channel state: the held union
        // the server ships, honest about holes. A partial or unreadable
        // message/call scan never reads as an exact list: empty reads
        // «non disponibile», a best-effort union carries the shortfall in
        // its title instead of claiming to be exact.
        const channels = Array.isArray(row.channels) ? row.channels : [];
        if (channels.length === 0) {
          if (row.channelsComplete === false) {
            const none = el('span', 'bo-muted', 'non disponibile');
            none.setAttribute('title', 'I canali non si sono letti tutti: riprova più tardi.');
            return none;
          }
          return el('span', 'bo-muted', '—');
        }
        const tiles = el('span', 'bo-clienti-tiles');
        for (const system of channels) {
          const tile = el('span', `bo-clienti-tile bo-tile-${String(system).toLowerCase()}`, channelMark(system));
          tile.setAttribute('title', channelLabel(system));
          tile.setAttribute('aria-label', channelLabel(system));
          tiles.appendChild(tile);
        }
        if (row.channelsComplete === false) {
          tiles.setAttribute('title', 'Elenco parziale: alcuni messaggi non si sono letti.');
        }
        return tiles;
      }
      case 'stato': {
        const value = String(row.status?.value ?? '');
        const node = el('span', `bo-clienti-pill bo-pill-${value || 'none'}`, STATO_LABELS[value] ?? (value || '—'));
        const hint = statoTooltip(value);
        if (hint) node.setAttribute('title', hint);
        return node;
      }
      case 'ultimo': {
        // Prototype "04 Clienti": the channel mark, the message excerpt, then
        // the mono line «<canale> · <quando>». Calls carry no text, so the
        // excerpt stays out there; every value travels as text, never HTML.
        // Two lines that never run together (Dan 05/11: «giovedì.WhatsApp»):
        // the meta line — mark and mono «canale · quando» — then the excerpt,
        // clamped to two lines so every row keeps the same rhythm.
        // backlog:fe9be5f0af4a (production 13/11: «mai» beside a customer
        // with notes and an offer of today): the column counts messages and
        // calls with the customer, and says so — a note or an offer is the
        // team's work, not a contact.
        if (!row.lastContactAt) {
          const none = el('span', 'bo-muted', 'nessun messaggio');
          none.setAttribute('title', 'Conta solo messaggi e chiamate con il cliente: note e offerte non sono contatti.');
          return none;
        }
        const wrap = el('span', 'bo-clienti-last');
        const meta = el('span', 'bo-clienti-last-meta');
        const channel = String(row.lastContactChannel ?? '');
        if (channel !== '') {
          const mark = el('span', `bo-clienti-tile bo-tile-${channel.toLowerCase()}`, channelMark(channel));
          mark.setAttribute('title', channelLabel(channel));
          mark.setAttribute('aria-label', channelLabel(channel));
          meta.appendChild(mark);
        }
        meta.appendChild(el('span', 'bo-clienti-when', `${channelLabel(channel)} · ${contactWhen(row.lastContactAt)}`));
        wrap.appendChild(meta);
        if (typeof row.lastContactText === 'string' && row.lastContactText !== '') {
          const excerpt = el('span', 'bo-clienti-last-text', row.lastContactText);
          excerpt.setAttribute('title', row.lastContactText);
          wrap.appendChild(excerpt);
        }
        return wrap;
      }
      case 'prossimo': {
        if (!row.nextStep) return el('span', 'bo-muted', '—');
        const text = `✦ ${row.nextStep.title ?? 'attività'}${row.nextStep.dueAt ? ` · ${shortDay(row.nextStep.dueAt)}` : ''}${row.nextStep.overdue ? ' (in ritardo)' : ''}`;
        return el('span', undefined, text);
      }
      case 'calendario': {
        // backlog:2262771da550 — the row's calendar state: the next live
        // appointment as «quando · stato». An exact none reads «—»; a
        // partial or unreadable appointment scan reads «non disponibile»,
        // never an exact none over a hole.
        if (row.calendarComplete === false) {
          const none = el('span', 'bo-muted', 'non disponibile');
          none.setAttribute('title', 'Lo stato del calendario non si è letto: riprova più tardi.');
          return none;
        }
        const next = row.nextAppointment ?? null;
        if (!next || typeof next.startsAt !== 'string' || next.startsAt === '') return el('span', 'bo-muted', '—');
        // Unknown states never paint the raw server key (backlog:7471d0bd718f
        // bans raw English on screen): date-only, like a state with no label.
        const statusLabel = CALENDAR_STATUS_LABELS[String(next.status ?? '').toLowerCase()] ?? '';
        const text = statusLabel !== '' ? `${contactWhen(next.startsAt)} · ${statusLabel}` : contactWhen(next.startsAt);
        const node = el('span', undefined, text);
        node.setAttribute('title', `Prossimo appuntamento: ${next.startsAt}${typeof next.endsAt === 'string' && next.endsAt !== '' ? `–${next.endsAt}` : ''}`);
        return node;
      }
      case 'email': {
        // backlog:2262771da550 — system mailboxes never paint: the customer
        // predicate (customerEmailText, here) reads reserved identities
        // («…@accordo.invalid», «google|…», «github|…» with no address) as
        // null, so they render «—» like a missing email — while a real
        // plus-addressed mailbox always reads.
        const shown = customerEmailText(row.email);
        return shown ? el('span', undefined, shown) : el('span', 'bo-muted', '—');
      }
      case 'telefono':
        return row.phone?.value ? el('span', undefined, `${row.phone.value} (${channelLabel(row.phone.system)})`) : el('span', 'bo-muted', '—');
      case 'offerta': {
        // backlog:1adf95307b31: valute miste — ogni subtotale con la sua
        // valuta («1.000 € + 500 USD»), mai un numero nudo.
        if (Array.isArray(row.offerParts) && row.offerParts.length > 1) {
          return el('span', undefined, row.offerParts
            .map((part) => formatAmount(Number(part?.valueCents), part?.currency ?? ''))
            .join(' + '));
        }
        if (row.offerValueCents === null || row.offerValueCents === undefined) return el('span', 'bo-muted', '—');
        // backlog:5c2f8bc67859: «1.080 €» like the Pipeline, never «1080,00 EUR».
        return el('span', undefined, formatAmount(Number(row.offerValueCents), row.offerCurrency ?? ''));
      }
      case 'budget': {
        if (row.budget?.available !== true) return el('span', 'bo-muted', row.budget?.reason ?? 'non disponibile');
        const wrap = el('span', undefined, `✦ ${row.budget.value ?? ''} `);
        const source = link(`#/customer-card/${encodeURIComponent(row.resource)}/${encodeURIComponent(row.id)}`, 'fonte', 'open-budget-source');
        wrap.appendChild(source);
        return wrap;
      }
      case 'punteggio': {
        // Native disclosure makes the reasons readable by touch and keyboard.
        if (row.fit?.available !== true) {
          return el('span', 'bo-muted', row.fit?.reason ?? row.fit?.reasons?.[0] ?? 'non disponibile');
        }
        const details = el('details');
        details.appendChild(el('summary', undefined, `✦ ${row.fit.value}`));
        const reasons = el('ul');
        for (const reason of row.fit.reasons ?? []) {
          reasons.appendChild(el('li', undefined, reason));
        }
        details.appendChild(reasons);
        return details;
      }
      default: {
        // Custom fields (backlog:434cc39a): `campo:<key>` reads the row's
        // own customFields entry — a value every defined field carries, null
        // when never set.
        if (columnId.startsWith('campo:')) {
          const key = columnId.slice('campo:'.length);
          const entry = (row.customFields ?? []).find((field) => field?.key === key) ?? null;
          const value = entry?.value;
          if (value === null || value === undefined || String(value) === '') return el('span', 'bo-muted', '—');
          return el('span', undefined, String(value));
        }
        return el('span', 'bo-muted', '—');
      }
    }
  }

  function drawList(panel, columnsMeta, sizes) {
    const items = Array.isArray(data.items) ? data.items : [];
    const total = Number(data.total ?? 0);
    const page = Number(data.page ?? 1);
    const pages = Math.max(1, Number(data.pages ?? 1));
    const pageSize = Number(data.pageSize ?? state.pageSize);
    const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
    const to = Math.min(page * pageSize, total);
    const prefix = data.totalIsExact === false ? 'almeno ' : '';
    const range = total === 0 ? '0 di 0' : `${from}–${to} di ${prefix}${total}`;
    const statusLine = frame?.status ?? null;
    if (statusLine) {
      // backlog:ee1244a145c9 + backlog:5af848afdb63: an empty page names what
      // excludes — the view, the filters, or both — never a bare «no
      // customers». «Nessun cliente corrisponde…» only answers an actual
      // search or filter.
      const { inView, excluding } = readScope(data?.views ?? FALLBACK_VIEWS, columnsMeta);
      statusLine.textContent = total === 0
        ? (excluding.length === 0
          ? (state.vista === AWAITING_VIEW ? 'Nessuno aspetta una risposta.'
            : inView === '' ? 'Nessun cliente ancora.' : `Nessun cliente${inView}.`)
          : (`Nessun cliente${inView} con ${excluding.join(', ')}.`
            + (state.q !== '' ? ' Prova con un nome, una città o un canale.' : '')))
        : '';
      if (data.totalIsExact === false) statusLine.setAttribute('title', 'conteggio parziale: la scansione è limitata');
    }
    const visible = columnsMeta.filter((column) => !column.always && state.columns[column.id] === true);
    // Each column gets the room its content needs: the excerpt is the widest
    // read, channel marks and the status pill are narrow.
    const tracks = [CLIENT_TRACK, ...visible.map((column) => COLUMN_TRACKS[column.id] ?? OTHER_TRACK)];
    const grid = `${tracks.map(([min, share]) => `minmax(${min}px, ${share})`).join(' ')} ${CHEVRON}px`;
    // The row floor follows the visible columns: the four defaults keep the
    // usual 760px, every extra column widens the scrolling table instead of
    // squeezing a track to nothing.
    const floor = Math.max(760, tracks.reduce((sum, [min]) => sum + min, 0) + CHEVRON + ROW_GAP * tracks.length + ROW_PADDING);
    const table = el('div', 'bo-clienti-table');
    const head = el('div', 'bo-clienti-thead');
    head.setAttribute('style', `grid-template-columns: ${grid}; min-width: ${floor}px`);
    head.setAttribute('role', 'row');
    head.appendChild(el('span', 'bo-clienti-th', 'Cliente'));
    for (const column of visible) head.appendChild(el('span', 'bo-clienti-th', column.label));
    head.appendChild(el('span', undefined, ''));
    table.appendChild(head);
    const list = el('div', 'bo-clienti-list');
    // «Da leggere»: with read state served, a row with unread inbound
    // messages lights up (dot on the avatar, «N nuovi» beside the name) and
    // the others quiet down. Without it the rows read exactly as before.
    if (servesReadState(data)) list.setAttribute('data-read-state', 'on');
    for (const row of items) {
      const card = el('article', 'bo-clienti-row');
      card.setAttribute('data-customer', `${row.resource}:${row.id}`);
      const unread = Number(row.unreadCount);
      const hasUnread = Number.isInteger(unread) && unread > 0;
      if (hasUnread) card.setAttribute('data-unread', String(unread));
      card.setAttribute('style', `grid-template-columns: ${grid}; min-width: ${floor}px`);
      const head = el('div', 'bo-clienti-head');
      const name = String(row.name ?? '');
      knownNames?.remember(row.resource, row.id, row.name);
      head.appendChild(el('span', 'bo-clienti-avatar', customerInitials(name)));
      const who = el('div', 'bo-clienti-who');
      const nameLink = link(
        `#/customer-card/${encodeURIComponent(row.resource)}/${encodeURIComponent(row.id)}`,
        row.name ?? 'Cliente senza nome',
        'open-customer-card',
      );
      if (hasUnread) {
        const nameLine = el('span', 'bo-clienti-nameline');
        nameLine.appendChild(nameLink);
        const badge = el('span', 'bo-clienti-unread', unread === 1 ? '1 nuovo' : `${unread > 99 ? '99+' : unread} nuovi`);
        badge.setAttribute('title', unread === 1 ? '1 messaggio da leggere' : `${unread} messaggi da leggere`);
        nameLine.appendChild(badge);
        who.appendChild(nameLine);
      } else {
        who.appendChild(nameLink);
      }
      // The second line names the company; a contact with none (or with a
      // stored placeholder such as `Unknown (…)`, which the API reads as
      // none) shows its email instead (production 10/11) — unless the email
      // is a system mailbox, which never paints (backlog:2262771da550).
      const sub = row.company?.name ? String(row.company.name) : (customerEmailText(row.email) ?? '');
      if (sub !== '') who.appendChild(el('span', 'bo-muted bo-clienti-sub', sub));
      head.appendChild(who);
      card.appendChild(head);
      for (const column of visible) {
        const line = el(column.id === 'punteggio' ? 'div' : 'p', 'bo-clienti-fact');
        line.setAttribute('data-column', column.id);
        line.appendChild(el('span', 'bo-clienti-label', `${column.label}: `));
        line.appendChild(cellFor(row, column.id));
        card.appendChild(line);
      }
      card.appendChild(el('span', 'bo-clienti-chevron', '›'));
      list.appendChild(card);
    }
    table.appendChild(list);
    panel.appendChild(table);

    // ── pagination: 10/25/50 with ellipses ──────────────────────────────
    const pager = el('nav', 'bo-clienti-pager');
    pager.setAttribute('aria-label', 'Paginazione');
    pager.appendChild(el('span', 'bo-clienti-range', range));
    const pagesBox = el('div', 'bo-clienti-pages');
    const sizesBox = el('div', 'bo-clienti-sizes');
    const prev = el('button', undefined, '‹');
    prev.setAttribute('data-page', 'prev');
    prev.setAttribute('aria-label', 'Pagina precedente');
    if (page <= 1) prev.setAttribute('disabled', 'true');
    else prev.addEventListener('click', () => { state.page = page - 1; void load(); });
    pagesBox.appendChild(prev);
    for (const num of pageNumbers(pages, page)) {
      if (num === '…') {
        pagesBox.appendChild(el('span', 'bo-clienti-gap', '…'));
        continue;
      }
      const button = el('button', 'bo-clienti-page' + (num === page ? ' active' : ''), String(num));
      button.setAttribute('data-page', String(num));
      if (num !== page) button.addEventListener('click', () => { state.page = num; void load(); });
      else {
        button.setAttribute('aria-current', 'page');
        button.setAttribute('aria-label', `Pagina ${num}`);
      }
      pagesBox.appendChild(button);
    }
    const next = el('button', undefined, '›');
    next.setAttribute('data-page', 'next');
    next.setAttribute('aria-label', 'Pagina successiva');
    if (page >= pages) next.setAttribute('disabled', 'true');
    else next.addEventListener('click', () => { state.page = page + 1; void load(); });
    pagesBox.appendChild(next);
    pager.appendChild(pagesBox);
    sizesBox.appendChild(el('span', 'bo-clienti-sizeslabel', 'Righe per pagina'));
    const sizeGroup = el('div', 'bo-clienti-sizegroup');
    for (const size of sizes) {
      const button = el('button', 'bo-clienti-size' + (pageSize === size ? ' active' : ''), String(size));
      button.setAttribute('data-size', String(size));
      button.setAttribute('aria-label', `${size} righe per pagina`);
      button.addEventListener('click', () => {
        state.pageSize = size;
        reload();
      });
      sizeGroup.appendChild(button);
    }
    sizesBox.appendChild(sizeGroup);
    pager.appendChild(sizesBox);
    panel.appendChild(pager);
  }

  /**
   * Drops a pending list read (backlog:80b25fb0): the list renders straight
   * into the shell's shared mount, so a late response must not repaint a
   * screen the operator already left. The shell calls this on every route
   * that is not the list; the render token already covers overlapping list
   * reads, never navigation.
   */
  function invalidate() {
    renderToken += 1;
    // A pending keystroke read never fires on a screen the operator left.
    searchSeq += 1;
  }

  return { render, reload, invalidate, getState: () => ({ ...state }) };
}
