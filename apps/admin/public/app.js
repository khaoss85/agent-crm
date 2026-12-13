import { createSubmissionController, requireSubmissionContext } from './admin-submission.js';
import { createAssistantPanel } from './admin-assistant.js';
import { canonicalShellPath, resolveAdminBase } from './admin-base.js';
import { sessionLostTarget } from './admin-session.js';
import { startBundleWatch } from './admin-version.js';
import { createShellSchemaClient, schemaStampOf } from './admin-schema-cache.js';
import { createKnownNames } from './admin-known-names.js';
import { createComposerHandoff } from './admin-composer-handoff.js';
import { afterScreen, createMountGate, createOfferCrumbs, customerCrumbLabel, paintScreenFailure, paintScreenLoading, resetScreenScroll } from './admin-navigation.js';

// The mount prefix the shell is served under: '' at the domain root, the
// mount's subtree (e.g. '/bo') when embedded (backlog:ecdf7dc4). Every
// absolute API path below is prefixed, so the shell works unchanged.
const ADMIN_BASE = resolveAdminBase();
// Every /bo in-page link: settle on the base path so links never reload
// the shell (see canonicalShellPath in admin-base.js).
try {
  const settled = canonicalShellPath(window.location, document.querySelector('base')?.getAttribute('href'));
  if (settled !== null) window.history.replaceState(window.history.state, '', settled);
} catch {
  // Best-effort: links still work, they only reload.
}

// Under a space mount (e.g. `/bo`) the home is the Oggi frame and the
// framework demo is never rendered (backlog:7eee63a5). The standalone
// development server owns the domain root and keeps the demo.
const MOUNTED = isSpaceMount(ADMIN_BASE);

const boMain = document.querySelector('.bo-main');
const dashboardView = document.querySelector('#view-dashboard');
const moduleView = document.querySelector('#view-module');
// Every view gets its own gated handle on the shared mount: only the routed
// view can paint, so a late read from a screen already left lands nowhere
// (admin-navigation.js). The router paints its own screens on moduleView.
const mountGate = createMountGate(moduleView);
// Standalone only: the served HTML carries no demo markup, so the demo
// chrome is rendered here, before any ref below is captured.
const demoRefs = MOUNTED
  ? null
  : renderDemoChrome({ doc: document, main: boMain, moduleView, dashboardView });

const elements = {
  metrics: demoRefs?.metrics ?? null,
  opportunities: demoRefs?.opportunities ?? null,
  opportunitiesEmpty: demoRefs?.opportunitiesEmpty ?? null,
  approvals: demoRefs?.approvals ?? null,
  approvalsEmpty: demoRefs?.approvalsEmpty ?? null,
  traces: demoRefs?.traces ?? null,
  tracesEmpty: demoRefs?.tracesEmpty ?? null,
  demoButton: demoRefs?.demoButton ?? null,
  refreshButton: demoRefs?.refreshButton ?? null,
  traceDetail: demoRefs?.traceDetail ?? null,
  traceTitle: demoRefs?.traceTitle ?? null,
  traceSpans: demoRefs?.traceSpans ?? null,
  closeTrace: demoRefs?.closeTrace ?? null,
  toast: document.querySelector('#toast'),
};

const headers = {
  'content-type': 'application/json',
  'x-actor-type': 'user',
  'x-actor-id': 'admin-demo',
};

function isMutation(method) {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method ?? 'GET').toUpperCase());
}

async function api(path, options = {}) {
  const method = options.method ?? 'GET';
  // backlog:0d25ed7dc34f (review Muse #1009): the navigation token at call
  // time — route() bumps navSeq on every navigation, so a poll left behind
  // aborts instead of fetching stray requests for a screen already left.
  const navToken = navSeq;
  /** @type {Record<string, string>} */
  const requestHeaders = { ...headers, ...(options.headers || {}) };
  if (isMutation(method)) {
    requestHeaders['Idempotency-Key'] = requireSubmissionContext(options);
  }
  // B4 wake-up (backlog:5a40c73e54aa): after the web slept the first answer
  // may be a waking service — one retry, same key, instead of an error.
  // The body is read as text first (review khaoss85/agent-crm#673): a waking
  // host may answer non-JSON (e.g. 503 HTML), and response.json() would throw
  // a bare SyntaxError the wake verdict never sees.
  const run = async () => {
    const response = await fetch(`${ADMIN_BASE}${path}`, { ...options, headers: requestHeaders });
    const text = await response.text();
    let body;
    try {
      body = text === '' ? null : JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      throw apiFailure(response.status, body ?? null);
    }
    if (body === undefined) {
      throw Object.assign(new Error('Invalid server response'), { code: 'INVALID_RESPONSE', status: response.status });
    }
    return body;
  };
  // backlog:0d25ed7dc34f: a write keeps the single retry, same key; a read
  // polls past the first refusal while the space wakes, so the screen paints
  // by itself when the space answers. The poll dies with the screen that
  // started it (review Muse #1009): a late answer never fetches on, and a
  // dropped read throws coded stale — never a failure on the new screen.
  if (isMutation(method)) return withWakeRetry(run, { method, onWaking: wakingNotice });
  return readWhileWaking(run, { method, stale: () => navToken !== navSeq, onWaking: spaceWakingNotice });
}

const submissions = createSubmissionController({
  transport: (path, options) => api(path, {
    method: options.method,
    body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body ?? {}),
    idempotencyKey: options.idempotencyKey,
    // backlog:fe9be5f0af4a (review Muse #878): the same keepalive as the
    // views' write client, never silently dropped here.
    ...(options.keepalive === true ? { keepalive: true } : {}),
  }),
});

// Under a mount the shell has no session of its own: the host gates every
// API read on the space session, and a lost session must land the browser
// on the space login — never on the development identity with "not
// composed" states (a cached page outliving its session). Standalone keeps
// the local behavior: there is no login to land on.
/**
 * The space a kept draft is bound to (review #634): the same active space
 * every space-scoped read and write uses. Called at run time only, after the
 * shell's space state is initialized.
 */
function draftSpace() {
  return shellActiveSpace ?? shellSpaces[0]?.id ?? null;
}

function leaveForSpaceLogin(target) {
  if (typeof target !== 'string' || target === '') return;
  // backlog:5a40c73e54aa (B4): the page is about to be thrown away — keep
  // the text typed into the open view so the return from the login offers
  // it back instead of losing it.
  try {
    captureDrafts({ root: moduleView, hash: window.location.hash, space: draftSpace(), storage: window.sessionStorage });
  } catch {
    // Keeping a draft is best-effort; leaving for the login must not fail.
  }
  try {
    // Replace, not assign: the dead shell must not stay in history, or the
    // back button would return to it and bounce forward again.
    if (typeof window !== 'undefined' && typeof window?.location?.replace === 'function') {
      window.location.replace(target);
    }
  } catch (error) {
    // Navigation is best-effort and the error below still throws, but a
    // failure to leave must stay diagnosable: the exception name only —
    // never cookies, tokens or personal data.
    try {
      console.warn('bo-shell space login navigation failed:', error instanceof Error ? error.name : 'unknown');
    } catch {
      // Logging must never break the shell.
    }
  }
}

// backlog:e1b3d56730fa: one queue for every read of the app — the page's
// waves and the shell counters share it, so the in-flight peak stays within
// SHELL_MAX_IN_FLIGHT (the same pilot bound Oggi already keeps). Codex P2
// on #1062: the gate sits beneath the schema cache — every network fetch
// behind the cache (first read and background renewal) takes a queue slot,
// so an expired copy never adds a fetch past the bound. Cache hits answer
// without holding a slot. schemaCachedRequest is only called at request
// time, once the module below is fully evaluated.
const sharedReads = createReadGate({
  request: (path, options) => moduleClient.rawRequest(path, options),
});

// Request client for generated-module views. A declared identity for audit —
// NOT authentication; a local caller can set any actor. The Admin is
// local-development-only until a deployment supplies an identity verifier.
const moduleClient = {
  // One schema read per open, shared by every view (admin-schema-cache.js).
  // backlog:e7bdcbcc6864: every rejection names its request, so the log
  // helpers tell a failed POST from a failed read.
  request(path, options = {}) {
    return schemaCachedRequest(path, options).catch((error) => {
      throw tagRequestFailure(error, options.method ?? 'GET', path);
    });
  },
  async rawRequest(path, options = {}) {
    const method = options.method ?? 'GET';
    // backlog:0d25ed7dc34f (review Muse #1009): same navigation token as
    // api() — a module read left behind aborts instead of fetching on.
    const navToken = navSeq;
    /** @type {Record<string, string>} */
    const requestHeaders = {
      'content-type': 'application/json',
      'x-actor-type': 'user',
      'x-actor-id': 'admin-ui',
      ...(options.headers || {}),
    };
    if (isMutation(method)) {
      requestHeaders['Idempotency-Key'] = requireSubmissionContext(options);
    }
    // B4 wake-up (backlog:5a40c73e54aa): after the web slept the first
    // answer may be a waking service — while the screen still shows its
    // loading state, instead of an error. A lost session is never a retry:
    // it leaves for the login at once and only once (review #673 giro 3:
    // isWakeTransient excludes it). A write keeps the single retry, same
    // key (backlog:0d25ed7dc34f); a read polls until the space answers.
    const once = async () => {
      const response = await fetch(`${ADMIN_BASE}${path}`, {
        ...options,
        headers: requestHeaders,
      });
      // fetch followed the host's login redirect (the mount emits no other
      // redirect for API paths): the session is gone. Navigated once here;
      // the branches below skip a second navigation for the same answer.
      const followedLogin = MOUNTED && response.redirected === true;
      if (followedLogin) {
        leaveForSpaceLogin(sessionLostTarget({ redirected: true, adminBase: ADMIN_BASE }));
      }
      const text = await response.text();
      let payload;
      try {
        payload = text === '' ? null : JSON.parse(text);
      } catch {
        payload = undefined;
      }
      if (!response.ok) {
        // apiFailure (admin-core.js): a 504 BO_SEND_PENDING keeps requestId
        // and claimId on the error, so the composer reads it back.
        const error = apiFailure(response.status, payload);
        // A followed login redirect still throws: carry the signal so the
        // calling view can tell a lost session from a refused write.
        if (followedLogin) Object.assign(error, { redirected: true });
        if (MOUNTED && !followedLogin) {
          leaveForSpaceLogin(sessionLostTarget({
            status: response.status,
            code: /** @type {any} */ (error).code,
            adminBase: ADMIN_BASE,
          }));
        }
        throw error;
      }
      if (payload === undefined) {
        if (MOUNTED && !followedLogin) {
          // A 200 that is not JSON under a mount is the followed login page
          // fetch no longer flags (or a host that answered HTML directly).
          leaveForSpaceLogin(sessionLostTarget({ invalidResponse: true, adminBase: ADMIN_BASE }));
        }
        // A 200 that is not JSON still throws: carry which login-page shape
        // it was, so the calling view reads it like the shell just did.
        const invalid = Object.assign(new Error('Invalid server response'), { code: 'INVALID_RESPONSE' });
        if (followedLogin) Object.assign(invalid, { redirected: true });
        else if (MOUNTED) Object.assign(invalid, { invalidResponse: true });
        throw invalid;
      }
      return payload;
    };
    if (isMutation(method)) return withWakeRetry(once, { method, onWaking: wakingNotice });
    return readWhileWaking(once, { method, stale: () => navToken !== navSeq, onWaking: spaceWakingNotice });
  },
};
// backlog:c048bf6f2dd3: the schema answers from the space's last copy and
// renews behind it. Review Muse #898: a renewed copy that differs refreshes
// the navigation only — the screen in use reads it at its next navigation.
const schemaCachedRequest = createShellSchemaClient({
  request: (path, options) => sharedReads.request(path, options),
  adminBase: ADMIN_BASE,
  activeSpace: () => shellActiveSpace,
  storage: tabSessionStorage(),
  refreshNav: () => populateNav({ repaintScreen: false }),
});

/** The tab's sessionStorage, or null where the browser refuses it. */
function tabSessionStorage() {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * backlog:2b62c771f1f9: while reads wait for the host to wake, the shell
 * says so once — «Il server si sta svegliando…» — and the screen keeps its
 * loading state; the scheda's parallel reads share one notice.
 */
let wakingReads = 0;
function wakingNotice(waking) {
  if (!waking) {
    wakingReads = Math.max(0, wakingReads - 1);
    return;
  }
  wakingReads += 1;
  if (wakingReads === 1 && elements.toast) toast(WAKING_TEXT);
}

/**
 * backlog:0d25ed7dc34f: while a read waits for the space to wake past a
 * single retry, the shell says so once — the waiting line, never a refusal
 * — and the screen keeps its loading state until the space answers and
 * paints. The notice stays for the whole wait: a plain toast hides after
 * 3.2 s while the poll runs up to a minute (Codex review on #1009), so the
 * wait carries its own duration and leaves only with the last waiting read
 * — and only when it still shows ours. Writes keep the short notice above:
 * a second write attempt may already have committed, so it never polls.
 */
let spaceWakingReads = 0;
function spaceWakingNotice(waking) {
  if (!waking) {
    spaceWakingReads = Math.max(0, spaceWakingReads - 1);
    if (spaceWakingReads === 0 && toaster !== null) toaster.hideScope('space-waking');
    return;
  }
  spaceWakingReads += 1;
  if (spaceWakingReads === 1 && elements.toast) toast(SPACE_WAKING_TEXT, false, { duration: 65000, scope: 'space-waking' });
}

async function refresh() {
  toggleBusy(elements.refreshButton, true);
  try {
    const metricsPromise = api('/api/admin/metrics').then(
      (body) => ({ available: true, counts: body.counts }),
      () => ({ available: false, counts: null }),
    );
    const [health, metrics, opportunities, approvals, traces, pendingWrites] = await Promise.all([
      api('/health'),
      metricsPromise,
      api('/api/opportunities'),
      api('/api/approvals?status=pending'),
      api('/api/traces?limit=8'),
      api('/api/write-outcomes').then((body) => body, () => ({ items: [] })),
    ]);
    if (health.ok !== true) throw new Error('Runtime health check failed');
    if (metrics.available) renderMetrics(metrics.counts);
    else renderMetricsUnavailable();
    renderOpportunities(opportunities.items);
    renderApprovals(approvals.items);
    renderTraces(traces.items);
    await refreshShellCounts();
    const unacked = Array.isArray(pendingWrites?.items) ? pendingWrites.items.length : 0;
    if (unacked > 0) {
      toast(`${unacked} unacknowledged submission${unacked === 1 ? '' : 's'} recovered.`);
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    toggleBusy(elements.refreshButton, false);
  }
}

function metricItems(counts) {
  return [
    ['Companies', counts.companies],
    ['Opportunities', counts.opportunities],
    ['Pending approvals', counts.pendingApprovals],
    ['Traced runs', counts.workflowRuns],
  ];
}

function renderMetrics(counts) {
  elements.metrics.innerHTML = metricItems(counts).map(([label, value]) => `
    <div class="metric"><strong>${value}</strong><span>${label}</span></div>
  `).join('');
}

function renderMetricsUnavailable() {
  const items = [
    ['Companies', '—'],
    ['Opportunities', '—'],
    ['Pending approvals', '—'],
    ['Traced runs', '—'],
  ];
  elements.metrics.innerHTML = items.map(([label, value]) => `
    <div class="metric"><strong>${value}</strong><span>${label}</span></div>
  `).join('');
}

function renderOpportunities(items) {
  elements.opportunitiesEmpty.classList.toggle('hidden', items.length > 0);
  elements.opportunities.innerHTML = items.map((item) => {
    const action = item.stage === 'qualification'
      ? `<button class="small secondary" data-stage="${item.id}">Request proposal</button>`
      : '';
    return `
      <tr>
        <td><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.type.replace('_', ' '))}</small></td>
        <td>${escapeHtml(item.companyName || '—')}</td>
        <td><strong>${formatMoney(item.valueCents, item.currency)}</strong></td>
        <td><span class="badge ${item.stage}">${escapeHtml(item.stage)}</span></td>
        <td>${escapeHtml(item.owner)}</td>
        <td>${action}</td>
      </tr>
    `;
  }).join('');

  elements.opportunities.querySelectorAll('[data-stage]').forEach((button) => {
    button.addEventListener('click', () => requestProposal(button.dataset.stage, button));
  });
}

function renderApprovals(items) {
  elements.approvalsEmpty.classList.toggle('hidden', items.length > 0);
  elements.approvals.innerHTML = items.map((item) => `
    <div class="card">
      <div class="card-row">
        <div>
          <strong>${escapeHtml(item.opportunityName || item.opportunityId)}</strong>
          <p>${escapeHtml(item.companyName || '')} · ${formatMoney(item.valueCents, item.currency)}</p>
        </div>
        <span class="badge ${item.status}">${item.status}</span>
      </div>
      <p>${escapeHtml(item.reason)}</p>
      <div class="card-actions">
        <button class="small primary" data-approve="${item.id}">Approve</button>
        <button class="small danger" data-reject="${item.id}">Reject</button>
      </div>
    </div>
  `).join('');

  elements.approvals.querySelectorAll('[data-approve]').forEach((button) => {
    button.addEventListener('click', () => decide(button.dataset.approve, 'approve', button));
  });
  elements.approvals.querySelectorAll('[data-reject]').forEach((button) => {
    button.addEventListener('click', () => decide(button.dataset.reject, 'reject', button));
  });
}

function renderTraces(items) {
  elements.tracesEmpty.classList.toggle('hidden', items.length > 0);
  elements.traces.innerHTML = items.map((item) => `
    <div class="card" data-trace="${item.id}">
      <div class="card-row">
        <div>
          <strong>${escapeHtml(item.workflowName)}</strong>
          <p>${new Date(item.startedAt).toLocaleString()}</p>
        </div>
        <span class="badge ${item.status}">${item.status}</span>
      </div>
    </div>
  `).join('');
  elements.traces.querySelectorAll('[data-trace]').forEach((card) => {
    card.addEventListener('click', () => showTrace(card.dataset.trace));
  });
}

async function requestProposal(id, button) {
  toggleBusy(button, true);
  try {
    const result = await submissions.submit({
      path: `/api/opportunities/${id}/stage`,
      method: 'POST',
      body: { targetStage: 'proposal' },
    });
    toast(result.output.outcome === 'approval_required' ? 'Approval requested.' : 'Moved to Proposal.');
    await refresh();
  } catch (error) {
    toast(error.message, true);
  } finally {
    toggleBusy(button, false);
  }
}

async function decide(id, decision, button) {
  toggleBusy(button, true);
  try {
    await submissions.submit({
      path: `/api/approvals/${id}/${decision}`,
      method: 'POST',
      body: {},
    });
    toast(decision === 'approve' ? 'Renewal approved.' : 'Renewal rejected.');
    await refresh();
  } catch (error) {
    toast(error.message, true);
  } finally {
    toggleBusy(button, false);
  }
}

async function showTrace(id) {
  try {
    const run = await api(`/api/traces/${id}`);
    elements.traceTitle.textContent = `${run.workflowName} · ${run.status}`;
    elements.traceSpans.innerHTML = run.spans.map((span) => `
      <div class="span ${span.status}">
        <div class="dot"></div>
        <div>
          <h3>${escapeHtml(span.name)}</h3>
          ${span.error ? `<pre>${escapeHtml(span.error)}</pre>` : `<pre>${escapeHtml(JSON.stringify(span.output, null, 2))}</pre>`}
        </div>
        <span class="meta">${duration(span.startedAt, span.finishedAt)}</span>
      </div>
    `).join('');
    elements.traceDetail.classList.remove('hidden');
    elements.traceDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    toast(error.message, true);
  }
}

async function runDemo() {
  toggleBusy(elements.demoButton, true);
  try {
    await submissions.submit({ path: '/api/demo/run', method: 'POST', body: {} });
    toast('Demo created: €20k moved to Proposal; €80k awaits approval.');
    await refresh();
  } catch (error) {
    toast(error.message, true);
  } finally {
    toggleBusy(elements.demoButton, false);
  }
}

function formatMoney(cents, currency = 'EUR') {
  if (cents == null) return '—';
  return new Intl.NumberFormat('en-IE', { style: 'currency', currency, maximumFractionDigits: 0 }).format(cents / 100);
}

function duration(start, end) {
  if (!start || !end) return '—';
  return `${Math.max(0, new Date(end) - new Date(start))} ms`;
}

function toggleBusy(element, busy) {
  if (!element) return;
  element.disabled = busy;
  element.setAttribute?.('aria-busy', busy ? 'true' : 'false');
}

/** The shell toast and its clock (backlog:2f72000d4a4d), built on first use. */
let toaster = null;
/**
 * @param {string} message @param {boolean} [error]
 * @param {{ action?: { label: string, run: () => void }, duration?: number }} [options] one action
 *   button (backlog:7b2203e69826: «Annulla» after a Pipeline move); a toast
 *   with an action stays at least 10 s, and never hides under the pointer.
 */
function toast(message, error = false, options = {}) {
  if (toaster === null) toaster = createToastController(document, elements.toast);
  toaster.show(message, error, options ?? {});
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

if (elements.demoButton) elements.demoButton.addEventListener('click', runDemo);
if (elements.refreshButton) elements.refreshButton.addEventListener('click', refresh);
if (elements.closeTrace) {
  elements.closeTrace.addEventListener('click', () => elements.traceDetail.classList.add('hidden'));
}

// ---- Hash routing + generated-module navigation -------------------------

import {
  ACTIVE_SPACE_KEY,
  SPACES_KEY,
  buildShellNav,
  createReadGate,
  createShellView,
  keepSettingsTabs,
  loadClientCount,
  loadFixCount,
  mergeSpaces,
  readSpaces,
  readStoredSpaces,
  renderSettingsPanel,
  renderUnknownRoute,
  rerendersOnSpaceSwitch,
  resolveBadgeSpaceId,
  shellScreenFor,
} from './admin-shell.js';
import { buildOggiLinks, createOggiView, isSpaceMount } from './admin-oggi.js';
import { DEV_USER, readSessionProfile, resolveLogoutTarget, spaceMountFor } from './admin-session.js';
import { renderDemoChrome } from './admin-demo.js';
import { createModuleAdmin } from './admin-modules.js';
import { createPipelineBoard } from './admin-pipeline.js';
import { createQuoteView } from './admin-quotes.js';
import { createOfferDetail } from './admin-offer.js';
import { createCatalogView, commercialBlock } from './admin-catalog.js';
import { createWorkView } from './admin-work.js';
import { createMarketingView } from './admin-marketing.js';
import { createCustomerCardView } from './admin-customer-card.js';
import { captureDrafts, pendingDraftRoute, restoreDrafts } from './admin-draft-keep.js';
import { CLIENTI_IMPORT_ROUTE, createCustomerListView } from './admin-clienti.js';
import { CLIENTI_NUOVO_ROUTE, createCustomerFormView, tabDraftStorage } from './admin-cliente-nuovo.js';
import { createCustomerDataView } from './admin-customer-data.js';
import { createConnectorsView } from './admin-connectors.js';
import { createConnectorDetailView } from './admin-connector-detail.js';
import { createSyncView } from './admin-sync.js';
import { createReportingView } from './admin-reporting.js';
import { createSequenzeView } from './admin-sequenze.js';
import { createAgentiView } from './admin-agenti.js';
import { createSquadreView } from './admin-squadre.js';
import { readCommandAgents } from './admin-cmdk.js';
import { createCalendarioView } from './admin-calendario.js';
import { createPersonalizzazioneView } from './admin-personalizzazione.js';
import { createSkillDetailView } from './admin-skill-detail.js';
import { createUiCatalogView } from './admin-ui-catalog.js';
import { createToastController } from './admin-ui.js';
import { createSpaziAccessiView, masterEnabled } from './admin-spazi-accessi.js';
import { createProfiloView } from './admin-profilo.js';
import { createSpineView } from './admin-spine.js';
import { SPACE_WAKING_TEXT, WAKING_TEXT, apiFailure, humanizeLabel, isStaleRead, parseModuleRoute, readWhileWaking, shellNavInput, tagRequestFailure, withWakeRetry } from './admin-core.js';

const generatedNav = document.querySelector('#generatedNav');

// Shell persistence first: the views below read this at construction, so it
// must exist before any of them (a later `const` would throw a temporal-dead-zone
// error on every page load). Private mode keeps tab state without persisting.
// The space a real session is bound to, set once the session profile is
// read below. Under a session every view's active space IS this space: the
// views read ACTIVE_SPACE_KEY from storage, which a fresh browser never wrote,
// so without this every space-scoped read and write left with spaceId ''
// and the pilot refused it (BO_SPACE_MISMATCH, production 30/10).
let sessionSpaceId = null;

function guardedStorage() {
  let base = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  try {
    if (typeof window !== 'undefined' && window.localStorage) base = window.localStorage;
  } catch {
    // Private mode: shell state simply does not persist.
  }
  return {
    getItem: (key) => (key === ACTIVE_SPACE_KEY && sessionSpaceId !== null ? sessionSpaceId : base.getItem(key)),
    setItem: (key, value) => base.setItem(key, value),
    removeItem: (key) => base.removeItem(key),
  };
}

const shellStorage = guardedStorage();

const moduleAdmin = createModuleAdmin({
  doc: document,
  mount: mountGate.owned(['list', 'new', 'detail']),
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
  toast,
  // Voce 714433c2: «Nuova offerta» takes the one-time customer pick the
  // scheda stashed — the same shell storage the card writes through.
  storage: shellStorage,
});

const pipelineBoard = createPipelineBoard({
  doc: document,
  mount: mountGate.owned('pipeline'),
  client: moduleClient,
  submissions,
  // backlog:3d811389bb4c: the Pipeline's messages are its own — they close
  // when the person leaves the Pipeline (see the hashchange below).
  toast: (message, error, options) => toast(message, error, { ...(options ?? {}), scope: 'pipeline' }),
  // backlog:85630aa14a4f: a failed move says so on its card; its waiting toast goes away.
  hideToast: () => { if (toaster !== null) toaster.hideScope('pipeline'); },
  navigate: (hash) => { window.location.hash = hash; },
  // C3 `Crea con l'AI`: same assistant seam as Clienti and Reporting —
  // the voice opens the BO-F0-04 panel on the pipeline screen.
  onAskAi: (screenId, description) => {
    if (assistantPanel) void assistantPanel.open(screenId, description);
    else toast('Apri la barra AI (⌘K) e descrivi l\u2019offerta che vuoi creare.');
  },
});

// Quote builder (ADR-016) over the ADR-009 override seam: the generic action
// forms cannot browse a price book, so this focused view owns that experience
// while every mutation still goes through the same server actions.
/** The crumb of the offer page last read (backlog:f2d39e473e3a, review Muse #881). */
const offerCrumbs = createOfferCrumbs({ space: () => shellActiveSpace ?? null });

/** The customer names the views already showed (backlog:a762c28a646c). */
const knownNames = createKnownNames({ space: () => shellActiveSpace ?? null });

/** backlog:ab7c38cbcca5: the offer message the offer page hands to the scheda composer. */
const composerHandoff = createComposerHandoff({ space: () => shellActiveSpace ?? null });

const offerDetail = createOfferDetail({
  doc: document,
  mount: mountGate.owned('offer-detail'),
  client: moduleClient,
  knownNames,
  composerHandoff,
  submissions,
  toast,
  navigate: (hash) => { window.location.hash = hash; },
  // backlog:f2d39e473e3a: the crumb names the customer and the offer once
  // read, and keeps them when the shell re-syncs (the schema landing after
  // the offer); a page that is no longer routed never retitles the screen.
  onTitle: (label) => {
    if (!mountGate.isActive('offer-detail')) return;
    if (!offerCrumbs.named(targetForHash(window.location.hash || '#/'), label)) return;
    if (shellView) shellView.update({ screenLabel: label });
  },
});

const quoteView = createQuoteView({
  doc: document,
  mount: mountGate.owned(['quotes', 'quote-detail']),
  client: moduleClient,
  submissions,
  spaceName: () => currentSpaceName(),
  role: () => shellUser?.role ?? null,
  navigate: (hash) => { window.location.hash = hash; },
});

// Product catalog (BO-F2-05): the backoffice product table with its source
// summary. Renders only while the server publishes the commercial package;
// otherwise the view itself says so.
const catalogView = createCatalogView({
  doc: document,
  mount: mountGate.owned('catalog'),
  client: moduleClient,
  navigate: (hash) => { window.location.hash = hash; },
  // Voce 19c2e22a64a1 (1): the Stato sync badge on the Catalogo tab row
  // counts this same live space, like every other space-scoped view.
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  // «✦ Aggiungi con l'AI» drafts a product from one sentence inline, through
  // the same confirm-gated create route as the manual form; the assistant
  // panel stays the path for free questions.
});

// Work (ADR-030): the package-scoped task queue and its activity timeline. The
// section renders only while the server publishes the work package.
const workView = createWorkView({
  doc: document,
  mount: mountGate.owned(['work', 'work-task']),
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
});

// Marketing proposals (MK1): the review screen for a complete-or-refused
// campaign proposal. Renders only while the server publishes the marketing
// package.
const marketingView = createMarketingView({
  doc: document,
  mount: mountGate.owned(['marketing', 'marketing-proposal']),
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
});

// Customer scheda (BO-F1-06): the three-column customer view, a read-only
// projection over the hub. Renders only while the server publishes the
// customer-hub package; otherwise the view itself says so.
/**
 * The name the customer card last gave its breadcrumb, for the customer it
 * named (backlog:fe9be5f0af4a). @type {{ resource: string, id: string, name: string | null } | null}
 */
let customerTitle = null;
/** The remembered name, only in the space it was read in (review Muse #878). */
function rememberedCustomerTitle() {
  return customerTitle !== null && customerTitle.space === (shellActiveSpace ?? null) ? customerTitle : null;
}

const customerCardView = createCustomerCardView({
  doc: document,
  mount: mountGate.owned('customer-card'),
  client: moduleClient,
  knownNames,
  composerHandoff,
  toast,
  // backlog:947260f9f036: a withdrawal sent early takes its «Annulla» away.
  hideToast: (scope) => { if (toaster !== null) toaster.hideScope(scope); },
  navigate: (hash) => { window.location.hash = hash; },
  // The shell's active space, read late: the calls read stays
  // space-explicit and follows the space switcher (BO-F1-08).
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  // backlog:f48593bb06d4: with the space AI off the composer sends the
  // titolare to Spazi e accessi and tells the others whom to ask.
  role: () => shellUser?.role ?? null,
  // Voce 714433c2: «Nuova offerta» and «Nuovo appuntamento» stash the shown
  // customer here; without the shell storage the buttons only navigate.
  storage: shellStorage,
  // Voce d525f4aa48b2: «✦ Chiedi all'AI» in Dettagli opens the BO-F0-04
  // panel with the shown customer already in the context (same seam as
  // the Clienti onAskAi above, plus the customer identity).
  onAskAi: (screenId, draft, customer) => {
    if (assistantPanel) void assistantPanel.open(screenId, draft, customer);
    else toast('Apri la barra AI (⌘K) e descrivi cosa vuoi fare per questo cliente.');
  },
  // Voce 2f2d22f2: the breadcrumb follows the shown customer — «Clienti /
  // <nome>» once the card names one, plain «Clienti» while it loads or when
  // the read fails. The router already paints «Clienti» on entry (syncShell),
  // so the hook only narrows it to the name. Review #722: a slow card read
  // resolving after the operator moved on must never retitle the new
  // screen, so a title from a card that is no longer routed is dropped.
  onCustomerTitle: (name) => {
    if (!mountGate.isActive('customer-card')) return;
    // backlog:fe9be5f0af4a: remembered for the routed customer, so a later
    // re-sync of the shell (the schema read landing after the card) keeps it.
    const target = targetForHash(window.location.hash || '#/');
    customerTitle = target.view === 'customer-card'
      ? { resource: target.resource, id: target.subjectId, name: name ?? null, space: shellActiveSpace ?? null }
      : null;
    if (shellView) shellView.update({ screenLabel: customerCrumbLabel(target, 'Clienti', rememberedCustomerTitle()) });
  },
});

// Clienti list (BO-F1-05, backlog:80b25fb0): the table alone, no import tool.
// Manual entry opens the customer form (backlog:273de560) — the list
// itself never writes. The import stays a separate tool on #/import-clienti.
const clientiListView = createCustomerListView({
  doc: document,
  // backlog:ff8bb60f417f: the list stays under the Nuovo cliente window.
  mount: mountGate.owned(['customer-data', 'customer-new']),
  client: moduleClient,
  knownNames,
  navigate: (hash) => { window.location.hash = hash; },
  notify: (message) => toast(message),
  // The unfiltered total is the sidebar badge: it never lags the list.
  onTotal: ({ count, exact }) => { shellView?.update({ clientCount: count, clientCountExact: exact }); },
  // BO-F1-05: the space the calls read stays space-explicit, and the AI
  // filter entry opens the BO-F0-04 assistant on the Clienti screen (its
  // dry-run answers the key notice when no LLM backend is present).
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  onAskAi: () => {
    if (assistantPanel) void assistantPanel.open('clienti');
    else toast('Apri la barra AI (⌘K) e descrivi chi vuoi vedere.');
  },
  onManualAdd: () => { window.location.hash = CLIENTI_NUOVO_ROUTE; },
  storage: shellStorage,
  // backlog:7cf5c4931cfc: the Clienti view lives in the address
  // (`#/customer-data?vista=...`), so the link saves and a reload reopens
  // it. Read late (a function): the hash at route entry. View taps update
  // the address silently — replaceState never re-routes, the list is
  // already on the tapped view.
  routeHash: () => window.location.hash,
  replaceHash: (next) => {
    try {
      window.history.replaceState(window.history.state, '', next);
    } catch {
      // The list already shows the view; the address stays as it was.
    }
  },
});

// New customer form (backlog:273de560): nome, email, telefono, azienda,
// stato and nota with Salva/Annulla. Salva creates through the same
// governed import-apply operation as the tool, then lands on the scheda.
const customerFormView = createCustomerFormView({
  doc: document,
  // backlog:ff8bb60f417f: a window over the list, like the scheda's panels.
  // It lives in the shared screen mount beside the list frame (the list
  // repaints only inside its own frame), so the session-loss keep/restore,
  // which reads moduleView, keeps its text too (review #791 giro 1). The
  // router closes it on every other route (invalidate).
  mount: moduleView,
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
  notify: (message) => toast(message),
  // f0d425d0: after a creation the Clienti badge recounts at once, without
  // leaving the page. refreshShellCounts reads the live count and degrades
  // to unknown on a failed read — it never throws onto the navigation.
  onSaved: () => { void refreshShellCounts(); },
  // B4 (backlog:5a40c73e54aa): the half-written customer survives the login
  // round-trip in the tab store, and returns after sign-in. Tab-scoped (never
  // the shared shell storage), keyed by space and operator, so another
  // space, operator or restart never reads it.
  storage: shellStorage,
  draftStorage: tabDraftStorage() ?? shellStorage,
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  operator: () => shellUser?.email ?? null,
});

// Clienti import tool (ADR-037, backlog:80b25fb0, restyle backlog:5b164ab5):
// the file import, duplicate candidates and the data quality queue. It lives
// on its own screen (#/import-clienti), reached from the list's entries.
// Renders only while the server publishes the customer-data package; the
// read-only profile below renders on the scheda route. The workspace name
// feeds the page breadcrumb («<spazio> / Clienti / Importa»).
const customerDataView = createCustomerDataView({
  doc: document,
  mount: mountGate.owned('customer-import'),
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  spaceName: () => currentSpaceName(),
});

// Connectors (BO-F1-02).

// Production Spine (ADR-038): verified identity, the tenant, memberships and
// what this build cannot promise. Always available — an application with no
// spine composed still renders the section, saying exactly that, because a
// missing security screen reads as "fine" and it is not.
const spineView = createSpineView({
  doc: document,
  mount: mountGate.owned('spine'),
  client: moduleClient,
  submissions,
});

// ---- Backoffice shell (BO-F0-02) ------------------------------------------
// Sidebar + topbar chrome on every screen: Italian voices from the approved
// prototype, space selector (⌘1/2/3), Impostazioni badge from the real
// data-quality count, AI bar (⌘K) opening the BO-F0-04 assistant panel.
// Spaces are local shell state until space records exist (BO-F0-06).

// Connectors (BO-F1-02): the 3-step connect flow over the channels package.
// Renders only while the server publishes the channels package; otherwise
// the view itself says so.
const connectorsView = createConnectorsView({
  doc: document,
  mount: mountGate.owned('connectors'),
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
  storage: shellStorage,
  // The shell's live space, like Stato sync (backlog:24a57904a428).
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  toast,
});

// Connector detail (BO-F5-03): the sections of one connector, all read from
// the same channel-connection row, plus the declared consumers. Same shape
// as the connectors view above; the single write is the grant renewal
// through the existing record action (hidden for observers, like Stato sync).
const connectorDetailView = createConnectorDetailView({
  doc: document,
  mount: mountGate.owned('connector-detail'),
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
  storage: shellStorage,
  // The shell's live space, like Stato sync (backlog:24a57904a428).
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  // The session role for the read-only state: observers watch without
  // touching, like on Stato sync.
  role: () => shellUser?.role ?? null,
  toast,
});

// Stato sync (BO-F1-03): the indicator, the fix list and the channel table
// over GET /api/connectors/activity, with the pull behind Sincronizza ora.
// Same shape as the connectors view above; owns no storage and no write.
const syncView = createSyncView({
  doc: document,
  mount: mountGate.owned('sync'),
  client: moduleClient,
  submissions,
  navigate: (hash) => { window.location.hash = hash; },
  storage: shellStorage,
  // The shell's live space, read late like every other space-scoped view:
  // under a session mount the stored pick is empty and the screen must
  // still show the current space's state, never ask to choose one.
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  // The session role for the read-only screen state (BO-F6-16, fetta 6):
  // observers watch without touching. Local development has no session
  // (shellUser is the dev identity without a role), so it keeps writing.
  role: () => shellUser?.role ?? null,
  toast,
});

// Reporting and "+ Nuovo modulo" (BO-F5-01, docs/BUNDLES.md): the reference
// bundle's live rows plus the double option and the 'Sviluppa per Accordo'
// card. The AI option forwards to the assistant panel on the nuovo-modulo
// screen (same seam as the Clienti onAskAi above); nothing is generated in
// the browser.
const reportingView = createReportingView({
  doc: document,
  mount: mountGate.owned(['reporting', 'nuovo-modulo']),
  client: moduleClient,
  navigate: (hash) => { window.location.hash = hash; },
  // backlog:766e9cf9469e: the shell's active space, read late — the AI
  // summary request carries the space the model spends on, like every other
  // space-scoped view.
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  onAskAi: (screenId, description) => {
    if (assistantPanel) void assistantPanel.open(screenId, description);
    else toast('Apri la barra AI (⌘K) e descrivi il modulo che vuoi creare.');
  },
});

// Team calendar (BO-F3 \"07 Calendario\"): the week, the phrase draft, the
// slot proposals and the manual form over the appointments operations.
// Renders honest states when the package is not composed; otherwise the
// week is real. The space rides the shell storage like the connectors view.
const calendarioView = createCalendarioView({
  doc: document,
  mount: mountGate.owned('calendario'),
  client: moduleClient,
  navigate: (hash) => { window.location.hash = hash; },
  storage: shellStorage,
  toast,
});

// Personalizzazione (BO-F4-01): Skill, Connettori and Pacchetti per space.
// Renders only while the server publishes the space-permissions composition
// catalog; otherwise the view itself says so.
const personalizzazioneView = createPersonalizzazioneView({
  doc: document,
  mount: mountGate.owned('personalizzazione'),
  client: moduleClient,
  navigate: (hash) => { window.location.hash = hash; },
  spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  storage: shellStorage,
  toast,
});

// Skill detail (BO-F4-02): the seven sections of one catalog skill —
// cycle, activatable rules, real-format definition, worked example with
// trace, used connectors, copyable coding-agent prompt. Same shape as the
// connector detail; owns no write (activation stays in Personalizzazione).
const skillDetailView = createSkillDetailView({
  doc: document,
  mount: mountGate.owned('skill-detail'),
  client: moduleClient,
  navigate: (hash) => { window.location.hash = hash; },
  storage: shellStorage,
  toast,
});

// Spazi e accessi (BO-F0-06): spaces, team and AI switches of one space.
// The spaces are the shell's own list (the sidebar switcher reads the same
// source); picking one here switches the same active space everywhere.
const spaziAccessiView = createSpaziAccessiView({
  doc: document,
  mount: mountGate.owned('spazi-accessi'),
  client: moduleClient,
  navigate: (hash) => { window.location.hash = hash; },
  spaces: () => shellSpaces,
  activeSpaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
  onPickSpace: (id) => {
    pickSpace(id);
  },
  // backlog 3136d15da7bd: a flipped switch may be the space AI master — the
  // top bar re-reads it at once instead of keeping yesterday's words.
  onSwitches: () => { void refreshSpaceAi(); },
  storage: shellStorage,
  toast,
});
// Profilo (design pass 8): the session person and their Google connections.
// The member is read lazily: the session profile is resolved just below.
const profiloView = createProfiloView({
  doc: document,
  mount: mountGate.owned('profilo'),
  client: moduleClient,
  member: () => shellUser,
  // backlog:8618ad3f72db: the Impostazioni tab row above the profile.
  navigate: (hash) => { window.location.hash = hash; },
  fixCount: () => shellFixCount,
  // backlog 3136d15da7bd: after Salva the sidebar footer wears the new name
  // at once — the page title already does, the shell waited for a reload.
  onMember: (person) => {
    if (!person || typeof person !== 'object') return;
    for (const key of ['name', 'email', 'role']) {
      if (typeof person[key] === 'string' && person[key] !== '') shellUser[key] = person[key];
    }
    shellView?.update({ user: { ...shellUser } });
  },
});
// BO-F6-03: the session profile the host injected (a real session under a
// mount: space, role, name, email and the space logout URL), or null locally
// without a verifier. With a session the shell shows the session's space and
// person — never the development identity — and Oggi greets with the same
// name; without one the development identity stays (criterion 3).
const sessionProfile = readSessionProfile(document);
// The «Cambia spazio» menu lists every space the person can open
// (backlog:029409ff), not just the current one. The session profile leads
// when the host names the person's spaces; otherwise this browser's own
// history fills in: every space mount visited on this origin merges its
// space in, so after opening each space once the menu shows all of them.
// The history is read without the development fallback, so a fresh
// browser never adds a fictitious «Spazio locale» to a real session.
// A stored entry the person lost stays a plain row: picking it lands on
// that space's mount, where the host refuses or logs in, never inside the
// wrong space.
const shellSpaces = sessionProfile
  ? mergeSpaces(sessionProfile.spaces, readStoredSpaces(shellStorage))
  : readSpaces(shellStorage);
if (sessionProfile) {
  try {
    shellStorage.setItem(SPACES_KEY, JSON.stringify(shellSpaces));
  } catch {
    // The menu still switches for this tab without persisting.
  }
}
const shellUser = sessionProfile
  ? { name: sessionProfile.name, email: sessionProfile.email, role: sessionProfile.role ?? undefined }
  : { ...DEV_USER };
const sessionLogoutUrl = resolveLogoutTarget({ profile: sessionProfile });
let shellActiveSpace = sessionProfile ? sessionProfile.space.id : null;
if (sessionProfile) sessionSpaceId = sessionProfile.space.id;
if (!sessionProfile) {
  try {
    const stored = shellStorage.getItem(ACTIVE_SPACE_KEY);
    if (typeof stored === 'string' && shellSpaces.some((space) => space.id === stored)) shellActiveSpace = stored;
  } catch {
    // Keep the default space.
  }
}

/**
 * Every «Cambia spazio» pick in this shell — the sidebar menu, the ⌘N
 * shortcuts, the Spazi e accessi cards — lands here (backlog:029409ff).
 * Under a session the spaces are sibling mounts (`/w/<id>/bo`), so picking
 * another space navigates to its mount: the operator never hand-edits the
 * URL. The landing is the space home (`#/`), never a deep link: a card or
 * route id from this space must not reopen inside the next one. Without a
 * derivable sibling mount (local development, an unknown base shape) the
 * pick stays the in-tab switch it always was.
 * @param {unknown} id
 */
function pickSpace(id) {
  if (typeof id !== 'string' || id === '') return;
  if (sessionProfile !== null && id !== shellActiveSpace) {
    const target = spaceMountFor({
      adminBase: resolveAdminBase(document),
      currentSpaceId: sessionProfile.space.id,
      targetSpaceId: id,
    });
    if (target !== null) {
      try { shellStorage.setItem(ACTIVE_SPACE_KEY, id); } catch {
        // The navigation still lands on the picked space.
      }
      window.location.assign(`${target}#/`);
      return;
    }
  }
  shellActiveSpace = id;
  try { shellStorage.setItem(ACTIVE_SPACE_KEY, id); } catch {
    // The switch still applies to this tab.
  }
  if (shellView) shellView.setSpaces(shellSpaces, id);
  // backlog:312dd81f83ba (ritorno 1): the new space has its own schema —
  // the menu waits for it instead of keeping the space just left behind.
  shellItems = buildShellNav({ schemaKnown: false });
  syncShell(targetForHash(window.location.hash || '#/'));
  void populateNav();
  // backlog 3136d15da7bd: the bar keeps the last words until the new
  // space's own master is read — no optimistic aiSpaceOff:false, which
  // would flash an inviting question for a space whose AI is off (or
  // unknown when the read fails). The sequenced refresh below paints.
  void refreshSpaceAi();
  // The open card shows space-scoped calls (BO-F1-08): re-render it on
  // the new space instead of leaving the previous space's summaries.
  // The mounted home greets with the space name: re-render it too.
  // The Stato sync screen (BO-F1-03) reads space-scoped activity: it
  // re-renders with the new space so its controls never submit a pull
  // for the space just left behind.
  const openView = targetForHash(window.location.hash || '#/').view;
  // Agenti and Sequenze too (review #661): rerendersOnSpaceSwitch.
  if (rerendersOnSpaceSwitch(openView, { mounted: MOUNTED })) route();
}

let currentScreenId = 'oggi';
let assistantPanel = null;
const boAssistant = document.querySelector('#boAssistant');
if (boAssistant) {
  assistantPanel = createAssistantPanel({
    doc: document,
    mount: boAssistant,
    client: moduleClient,
    navigate: (hash) => { window.location.hash = hash; },
    notify: (message) => toast(message),
    // backlog:33782ba68747: «@Agente …» in the bar reads this space's agents.
    spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
    // backlog:1968c3320cd3: Esc closes the panel; the titolare is never
    // told to ask the titolare.
    role: () => shellUser?.role ?? null,
    win: window,
  });
}

let shellView = null;
const boSidebar = document.querySelector('#boSidebar');
const boTopbar = document.querySelector('#boTopbar');
if (boSidebar && boTopbar) {
  shellView = createShellView({
    doc: document,
    sidebar: boSidebar,
    topbar: boTopbar,
    spaces: shellSpaces,
    user: shellUser,
    navigate: (hash) => { window.location.hash = hash; },
    notify: (message) => toast(message),
    onLogout: () => {
      if (sessionLogoutUrl !== null) {
        // A real session: the space logout closes it and returns to the
        // space login. A full navigation, not a hash change: the session
        // cookie lives on that route, not in this page.
        window.location.assign(sessionLogoutUrl);
        return;
      }
      if (sessionProfile !== null) {
        // A session without a host logout route: never fake a logout with
        // the local reset while the real session stays alive.
        toast('Esci non disponibile: manca l’indirizzo di logout dello spazio.');
        return;
      }
      try { shellStorage.removeItem(ACTIVE_SPACE_KEY); } catch {
        // Logout still lands home without persistence.
      }
      shellActiveSpace = null;
      if (shellView) shellView.setSpaces(shellSpaces, shellSpaces[0].id);
      window.location.hash = '#/';
      toast('Spazio locale reimpostato.');
    },
    // The words typed in the top bar travel to the panel (Dan 05/11):
    // they run the closest suggestion instead of being dropped.
    onAiSubmit: (text) => {
      if (assistantPanel) void assistantPanel.open(currentScreenId, undefined, undefined, text);
    },
    // backlog:be99004b06e4: ⌘K lists customers and offers while typing,
    // from the reads Clienti and Pipeline already make — never the AI.
    commandSearch: {
      async customers(query) {
        if (!shellItems.some((item) => item.id === 'clienti' && item.available === true)) return null;
        const params = new URLSearchParams({ q: query, pageSize: '10' });
        const spaceId = shellActiveSpace ?? shellSpaces[0]?.id ?? null;
        if (typeof spaceId === 'string' && spaceId !== '') params.set('spaceId', spaceId);
        const answer = await moduleClient.request(`/api/customer-data/customers?${params.toString()}`);
        return Array.isArray(answer?.items) ? answer.items : [];
      },
      async offers() {
        if (!shellItems.some((item) => item.id === 'pipeline' && item.available === true)) return null;
        const answer = await moduleClient.request('/api/opportunities?limit=100');
        return Array.isArray(answer?.items) ? answer.items : [];
      },
      // backlog:1f7cb20d3c30 + backlog:fd1c564a21d9: the «@» rows of
      // the ⌘K bar read the space's agents from the same teammate-agent
      // module read the Agenti screen makes — never gated on the
      // navigation voice, so the bar suggests an agent whenever the
      // screen itself could list one. The hand-written agent suggests
      // like the catalogue ones.
      async agents() {
        const spaceId = shellActiveSpace ?? shellSpaces[0]?.id ?? null;
        return readCommandAgents((path) => moduleClient.request(path), spaceId);
      },
    },
    onPickSpace: (id) => {
      pickSpace(id);
    },
    win: typeof window !== 'undefined' ? window : null,
  });
  if (shellActiveSpace) shellView.setSpaces(shellSpaces, shellActiveSpace);
}

// backlog:312dd81f83ba (ritorno 1): until the space's schema is read, the
// menu waits («Spazio in caricamento…») instead of claiming packages the
// space was never asked about are missing.
let shellItems = buildShellNav({ schemaKnown: false });

/** The Oggi home view, created once per session under a space mount. */
let oggiView = null;
/** The Sequenze screen, created once per session under a space mount. */
let sequenzeView = null;
/** Navigation sequence: a render that settles after a newer navigation is stale. */
let navSeq = 0;
/** The last routed view, so the Clienti list survives its Nuovo cliente window. @type {string | null} */
let lastRoutedView = null;
const CLIENTI_PAIR = new Set(['customer-data', 'customer-new']);
/** The Agenti screen (backlog:33782ba68747), created once per session. */
let agentiView = null;
/** The Squadre screen (backlog:0d2d8f2e), created once per session. */
let squadreView = null;
let shellFixCount = null;
let shellCustomerData = false;
/** The render of the screen opened at boot (backlog:94eabbd4762f). @type {Promise<unknown> | null} */
let bootScreen = null;

function currentSpaceName() {
  const active = shellSpaces.find((space) => space.id === shellActiveSpace) ?? shellSpaces[0];
  return typeof active?.name === 'string' ? active.name : '';
}

function syncShell(target) {
  if (!shellView) return;
  const screen = shellScreenFor(target);
  currentScreenId = typeof screen?.id === 'string' && screen.id !== '' ? screen.id : 'oggi';
  shellView.update({
    fixCount: shellFixCount,
    items: shellItems,
    activeScreenId: typeof screen?.id === 'string' ? screen.id : '',
    aiScreenId: typeof screen?.ai === 'string' && screen.ai !== '' ? screen.ai : null,
    screenLabel: customerCrumbLabel(target, offerCrumbs.label(target) ?? (typeof screen?.label === 'string' && screen.label !== '' ? screen.label : 'Vista'), rememberedCustomerTitle()),
  });
}

async function refreshShellCounts() {
  if (!shellView) return;
  // The Impostazioni badge counts what the Stato sync screen points at: the
  // data-quality rows plus the sync attention rows, both read live. Without
  // a selected space the sync half is unknown and the badge keeps the
  // quality count. The live session space wins over the stored local one
  // (BO-F6-03). The Clienti badge (BO-F6-01) is the live client count from
  // the same customer list the Clienti screen reads — unknown (never zero)
  // when the read fails, so the pill lights only from a real count.
  // backlog:797922a0c15e: the fix half reads even when customer-data is not
  // composed — a 404 there counts 0 (loadFixCount), never unknown — so the
  // card can say «Niente da sistemare.» instead of the unreadable note.
  const spaceId = resolveBadgeSpaceId(shellActiveSpace, shellStorage);
  const [fixes, clients] = await Promise.all([
    loadFixCount(moduleClient, { spaceId }),
    shellCustomerData ? loadClientCount(moduleClient) : null,
  ]);
  shellFixCount = fixes;
  shellView.update({
    fixCount: fixes,
    clientCount: clients == null ? null : clients.count,
    clientCountExact: clients == null ? true : clients.exact,
  });
  // backlog:797922a0c15e: the Impostazioni index paints with the count known
  // at paint time (null at cold load) and never re-reads: once the live
  // count lands, repaint an open index, so the card never keeps the
  // unreadable note for a count that has since arrived.
  if (MOUNTED && targetForHash(window.location.hash || '#/').view === 'settings') route();
}

/**
 * Backlog 3136d15da7bd: the top AI bar names the space AI state. The shell
 * never reads on its own, so app.js pushes it: a space whose master switch
 * is off gets the off words instead of an inviting question. A read that
 * fails leaves the bar as it was — an unknown state must never claim the
 * AI is off, and a late answer for a space left behind never paints.
 */
let spaceAiSeq = 0;
async function refreshSpaceAi() {
  if (!shellView) return;
  const spaceId = shellActiveSpace ?? shellSpaces[0]?.id ?? null;
  if (typeof spaceId !== 'string' || spaceId === '') return;
  const mine = ++spaceAiSeq;
  try {
    const answer = await moduleClient.request(
      `/api/space-permissions/effective?spaceId=${encodeURIComponent(spaceId)}`,
    );
    if (mine !== spaceAiSeq) return;
    const rows = Array.isArray(answer?.overrides) ? answer.overrides : [];
    shellView.update({ aiSpaceOff: !masterEnabled(spaceId, rows) });
  } catch (error) {
    // Unknown keeps the last words; the Spazi e accessi panel says its own.
    if (mine !== spaceAiSeq) return;
    // backlog 3136d15da7bd: a failed master read never silences its cause —
    // name and code with the space, never body, token or personal data.
    const cause = error instanceof Error ? error.name : (/** @type {any} */ (error)?.code ?? 'unknown');
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('bo-ai space master unreadable:', cause, /** @type {any} */ (error)?.code ?? null, `spaceId=${spaceId}`);
    }
  }
}

/**
 * @param {{ repaintScreen?: boolean }} [options] review Muse #898: a schema
 * renewed in the background refreshes the navigation only, never the screen.
 */
// backlog:c048bf6f2dd3 (ritorno 1, EVIDENCE_LINE_NOT_PASS 2026-11-17): the
// identity of the copy the navigation was built from, stamped on the shell
// root where the supervisor's browser probe can read it. On a reload the
// stamp is already there when the page paints (the copy answered, no wait);
// a background renewal that differs moves the stamp while rebuilding the
// nav. Stamping never breaks the shell.
function stampSchemaIdentity(schema) {
  try {
    if (typeof document === 'undefined' || !document || !document.documentElement) return;
    const stamp = schemaStampOf(schema);
    document.documentElement.dataset.boSchemaVersion = stamp.version;
    document.documentElement.dataset.boSchemaDigest = stamp.digest;
  } catch {
    // A stamp that fails never breaks the navigation.
  }
}

/** A schema read that failed stays diagnosable (backlog:312dd81f83ba). @param {unknown} error */
function warnSchemaRead(error) {
  if (typeof console === 'undefined' || typeof console.warn !== 'function') return;
  const cause = error instanceof Error ? error.name : (/** @type {any} */ (error)?.code ?? 'unknown');
  console.warn('bo-nav schema unreadable:', cause, /** @type {any} */ (error)?.code ?? null);
}

/** @param {number} ms */
const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One delayed re-read after a refused schema wait (backlog:312dd81f83ba). */
const SCHEMA_NAV_RETRY_MS = 3000;

/**
 * The space's schema for the navigation (backlog:312dd81f83ba, ritorno 1):
 * one delayed re-read covers a transient refusal (release, wake-up). The
 * menu keeps its loading state — never a false «non composto».
 */
async function readNavSchema() {
  try {
    return await moduleClient.request('/api/schema');
  } catch (error) {
    warnSchemaRead(error);
  }
  await waitMs(SCHEMA_NAV_RETRY_MS);
  try {
    return await moduleClient.request('/api/schema');
  } catch (retryError) {
    warnSchemaRead(retryError);
    throw retryError;
  }
}

async function populateNav({ repaintScreen = true } = {}) {
  try {
    // The space the wait left for: a switch meanwhile owns the repaint, so
    // a late answer for the space just left never paints over the new one.
    const waitedSpace = shellActiveSpace;
    const schema = await readNavSchema();
    if (shellActiveSpace !== waitedSpace) return;
    stampSchemaIdentity(schema);
    // Backoffice shell (BO-F0-02): generated modules are the
    // "personalizzati" group; the first composed pipeline backs Pipeline.
    // The envelope-to-input reading lives in shellNavInput (admin-core.js),
    // unit-tested there — this stays the same call with the same result.
    const input = shellNavInput(schema);
    const { customModules: modules, modulesSupported: supported } = input;
    shellCustomerData = input.customerDataAvailable;
    shellItems = buildShellNav({ ...input, schemaKnown: true });
    // The route owns screen state: re-sync to the current hash after the
    // shell items update, so a cold deep link keeps its screen.
    syncShell(targetForHash(window.location.hash || '#/'));
    // backlog:94eabbd4762f: the badges read after the screen opened at boot
    // has read what it shows — never in front of its reads.
    void afterScreen(bootScreen).then(() => refreshShellCounts()).catch(() => {});
    // backlog 3136d15da7bd: the top AI bar reads the space master once the
    // boot screen has read what it shows — never in front of its reads.
    void afterScreen(bootScreen).then(() => refreshSpaceAi()).catch(() => {});
    // Mounted home (backlog:7eee63a5): the Oggi links follow the delivered
    // screens, which are known only after the schema arrives — re-render an
    // open home so it never shows the pre-schema voices.
    if (repaintScreen && MOUNTED && targetForHash(window.location.hash || '#/').view === 'dashboard') route();
    // The legacy module nav lives inside the demo chrome, which is rendered
    // standalone only: under a mount there is nothing to fill here.
    if (!generatedNav) return;
    while (generatedNav.firstChild) generatedNav.removeChild(generatedNav.firstChild);
    if (!supported) {
      const note = document.createElement('span');
      note.className = 'modnav-note';
      note.textContent = 'Generated modules need an Admin update';
      generatedNav.appendChild(note);
      return;
    }
    for (const module of modules) {
      const link = document.createElement('a');
      link.setAttribute('href', `#/modules/${module.name}`);
      link.setAttribute('data-nav', `module-${module.name}`);
      link.textContent = humanizeLabel(module.name); // safe: textContent
      generatedNav.appendChild(link);
    }
    // Quote builder (ADR-016): one nav link when the project has commercial
    // operations installed (the schema block is additive).
    if (schema?.commercial?.commercialContract === 1 && modules.some((module) => module.name === 'quote')) {
      const link = document.createElement('a');
      link.setAttribute('href', '#/quotes');
      link.setAttribute('data-nav', 'quotes');
      link.textContent = 'Preventivi'; // backlog:cf270ae1f808: la voce si raggiunge dal menu, in italiano.
      generatedNav.appendChild(link);
    }
    // Product catalog (BO-F2-05): one nav link when the commercial product
    // records are composed — the table reads `product`, so without it the
    // view would only ever say it is unavailable. The block lives under
    // `domains.commercial` (same helper as the view), never top-level.
    if (commercialBlock(schema)?.commercialContract === 1 && modules.some((module) => module.name === 'product')) {
      const link = document.createElement('a');
      link.setAttribute('href', '#/catalogo');
      link.setAttribute('data-nav', 'catalog');
      link.textContent = 'Catalogo';
      generatedNav.appendChild(link);
    }
    // Marketing (MK1): one nav link when the project composes the marketing package.
    if (schema?.domains?.marketing?.marketingContract === 1) {
      const link = document.createElement('a');
      link.setAttribute('href', '#/marketing');
      link.setAttribute('data-nav', 'marketing');
      link.textContent = 'Proposals';
      generatedNav.appendChild(link);
    }
    // Work (ADR-030): one nav link when the project composes the work package.
    if (schema?.domains?.work?.workContract === 1) {
      const link = document.createElement('a');
      link.setAttribute('href', '#/work');
      link.setAttribute('data-nav', 'work');
      link.textContent = 'Work';
      generatedNav.appendChild(link);
    }
    // Customer data (ADR-037): one nav link when the package is composed.
    if (schema?.domains?.['customer-data']?.metadata?.customerDataContract === 1
      || schema?.domains?.['customer-data']?.customerDataContract === 1) {
      const link = document.createElement('a');
      link.setAttribute('href', '#/customer-data');
      link.setAttribute('data-nav', 'customer-data');
      link.textContent = 'Customer data';
      generatedNav.appendChild(link);
    }
    // The spine link is unconditional: whether or not a spine is composed is
    // exactly the thing an operator needs to be able to look up.
    {
      const link = document.createElement('a');
      link.setAttribute('href', '#/spine');
      link.setAttribute('data-nav', 'spine');
      link.textContent = 'Identity & access';
      generatedNav.appendChild(link);
    }
    // Pipeline boards (ADR-014): one nav link per registered pipeline, from
    // the same schema payload, canonical names only.
    if (schema?.pipelineContract === 1 && Array.isArray(schema.pipelines)) {
      for (const pipeline of schema.pipelines) {
        if (typeof pipeline?.name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(pipeline.name)) continue;
        const link = document.createElement('a');
        link.setAttribute('href', `#/pipelines/${pipeline.name}`);
        link.setAttribute('data-nav', `pipeline-${pipeline.name}`);
        link.textContent = typeof pipeline.label === 'string' ? pipeline.label : pipeline.name; // safe: textContent
        generatedNav.appendChild(link);
      }
    }
  } catch {
    // A refusal that stays leaves the loading menu and its warnings above;
    // a failure can never break the dashboard.
  }
}

function targetForHash(hash) {
  // Backoffice shell (BO-F0-02): the Impostazioni entry. Its tabs land in
  // BO-F0-03; Stato sync opens its own screen (BO-F1-03, #/stato-sync).
  if (/^#\/impostazioni\/?$/.test(String(hash || '').split('?')[0])) return { view: 'settings' };
  return parseModuleRoute(hash);
}

async function route() {
  // backlog:5a40c73e54aa (B4): the login may land on the home instead of
  // the scheda the operator was writing in; go back there once so the kept
  // text is offered where it was typed.
  try {
    const home = window.location.hash === '' || window.location.hash === '#' || window.location.hash === '#/';
    const back = home ? pendingDraftRoute({ storage: window.sessionStorage, space: draftSpace() }) : null;
    if (back) {
      window.location.hash = back;
      return;
    }
  } catch {
    // Without storage there is nothing to go back to.
  }
  const hash = window.location.hash || '#/';
  const navToken = ++navSeq;
  // Review Muse #881: leaving the offer page (settings included) forgets
  // its crumb, so a later visit never shows a stale one before its read.
  offerCrumbs.routed(targetForHash(hash));
  // backlog:ff8bb60f417f: opening or closing the Nuovo cliente window keeps
  // the list under it as it was — no reload, no loading frame.
  const previousView = lastRoutedView;
  lastRoutedView = targetForHash(hash).view;
  const keepClienti = CLIENTI_PAIR.has(lastRoutedView) && CLIENTI_PAIR.has(previousView ?? '');
  // backlog:25cf0cd8c678: la nuova schermata parte da scrollY 0 con il
  // titolo visibile — lo scroll della finestra non sopravvive al cambio.
  // Solo la coppia lista/finestra «Nuovo cliente» resta com'era (backlog
  // ff8bb60f417f: la lista sotto la finestra non si ricarica).
  if (!keepClienti) resetScreenScroll({ win: window, doc: document });
  if (targetForHash(hash).view === 'settings') {
    // The panel paints synchronously on the real mount: no view handle
    // may paint over it.
    mountGate.activate(null);
    clientiListView.invalidate();
    customerFormView.invalidate();
    customerCardView.invalidate();
    // backlog:607f33ee: same shared-mount race as below — a late async
    // view must not repaint the settings panel just opened.
    if (oggiView) oggiView.invalidate();
    if (sequenzeView) sequenzeView.invalidate();
    if (agentiView) agentiView.invalidate();
    if (squadreView) squadreView.invalidate();
    calendarioView.invalidate();
    dashboardView.classList.add('hidden');
    moduleView.classList.remove('hidden');
    renderSettingsPanel({
      doc: document,
      mount: moduleView,
      fixCount: shellFixCount,
      navigate: (next) => { window.location.hash = next; },
      customerDataAvailable: shellCustomerData,
      // backlog:1d33b335fba0: Riprova reads the count again, like the
      // sidebar badge, and the panel shows the fresh answer.
      onRetry: () => refreshShellCounts().then(() => ({ fixCount: shellFixCount, customerDataAvailable: shellCustomerData })),
    });
    syncShell({ view: 'settings' });
    return;
  }
  const target = targetForHash(hash);
  // backlog:6542f55ecf8d: the old profile path opens the scheda; rewrite
  // the address to the scheda's own hash (replace, so the old path does
  // not stay in history). The hashchange re-enters route() canonical.
  if (target.view === 'customer-card' && hash.startsWith('#/customer-data/')
    && typeof window?.location?.replace === 'function') {
    window.location.replace(`#/customer-card/${encodeURIComponent(target.resource)}/${encodeURIComponent(target.subjectId)}`);
    return;
  }
  syncShell(target);
  // The breadcrumb just moved: the old screen leaves the shared mount now,
  // in the same tick, and the new screen shows its loading state until its
  // own paint replaces it. Only the routed view's handle can paint from
  // here on, so a slower screen left behind never paints over this one.
  // The router's own screens (unknown route, component catalog) paint
  // synchronously on the real mount and own no handle.
  const routedView = target.view === 'invalid' || target.view === 'componenti' ? null : target.view;
  mountGate.activate(routedView);
  const screenLabel = shellScreenFor(target)?.label;
  const loadingLine = routedView !== null && !keepClienti && (routedView !== 'dashboard' || MOUNTED)
    ? paintScreenLoading({ doc: document, mount: moduleView, label: screenLabel })
    : null;
  // backlog:1cfc68175ab7: a settings tab keeps the tab row while it loads.
  keepSettingsTabs(document, {
    mount: moduleView,
    loading: loadingLine,
    view: routedView,
    fixCount: shellFixCount,
    navigate: (next) => { window.location.hash = next; },
  });
  // backlog:80b25fb0: the list paints straight into the shared mount, so a
  // list read still in flight must die when the operator leaves the list —
  // otherwise its late response clears the screen just opened.
  if (!CLIENTI_PAIR.has(target.view)) clientiListView.invalidate();
  // backlog:273de560: the form paints straight into the shared mount, so a
  // save still in flight must die when the operator leaves the form —
  // otherwise its late response clears the screen just opened.
  if (target.view !== 'customer-new') customerFormView.invalidate();
  // Voce 2f2d22f2, review #722: a card read still in flight must die when
  // the operator leaves the card — otherwise its late response retitles the
  // screen just opened. Same shared-mount race as the list and the form.
  if (target.view !== 'customer-card') {
    customerCardView.invalidate();
    // backlog:fc09e6f16326: leaving the scheda takes its «Nota eliminata ·
    // Annulla» toast away — never left on the next screen. A withdrawal
    // still waiting stays waiting: back on the same customer the card shows
    // its Annulla again until the window ends (never silently undone).
    customerCardView.suspendNoteToast();
    // Leaving the scheda forgets its name: a later visit never paints a
    // stale one before its own read (review Muse #878).
    customerTitle = null;
  }
  // backlog:607f33ee: every async view paints straight into the shared
  // mount, so a read still in flight must die when the operator leaves
  // the view — otherwise its late response repaints the screen just
  // opened (Sequenze overwriting Calendario, Oggi overwriting a deep
  // link opened right after login).
  if (target.view !== 'dashboard' && oggiView) oggiView.invalidate();
  if (target.view !== 'sequenze' && sequenzeView) sequenzeView.invalidate();
  if (target.view !== 'agenti' && agentiView) agentiView.invalidate();
  if (target.view !== 'squadre' && squadreView) squadreView.invalidate();
  if (target.view !== 'calendario') calendarioView.invalidate();
  const onDashboard = target.view === 'dashboard';
  if (onDashboard && MOUNTED) {
    // Space home (BO-F3-04): the Oggi screen, never the demo. The
    // demo dashboard stays hidden for the whole session under a mount.
    // The view paints its greeting frame first and fills the sections in
    // once the records arrive.
    dashboardView.classList.add('hidden');
    moduleView.classList.remove('hidden');
    if (!oggiView) {
      oggiView = createOggiView({
        doc: document,
        mount: mountGate.owned('dashboard'),
        client: moduleClient,
        navigate: (next) => { window.location.hash = next; },
        // backlog:bd5e84545021: «Fonti: Appuntamento …» hands the event to
        // the Calendario through the shared shell storage.
        storage: shellStorage,
        // backlog:803d127c4458: the live space, so the connections read is
        // scoped to it like every other space-scoped view.
        spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
      });
    }
    await oggiView.render({
      spaceName: currentSpaceName(),
      userName: shellUser.name,
      links: buildOggiLinks(shellItems),
      now: new Date(),
    });
    return;
  }
  dashboardView.classList.toggle('hidden', !onDashboard);
  moduleView.classList.toggle('hidden', onDashboard);
  // Set the active nav link by comparing the safe href we built ourselves,
  // never by constructing a selector from route input.
  for (const link of (generatedNav?.querySelectorAll('a') ?? [])) {
    const active = !onDashboard && (
      link.getAttribute('href') === `#/modules/${target.moduleName}` ||
      (target.view === 'pipeline' && link.getAttribute('href') === `#/pipelines/${target.pipelineName}`) ||
      ((target.view === 'quotes' || target.view === 'quote-detail') && link.getAttribute('href') === '#/quotes') ||
      (target.view === 'catalog' && link.getAttribute('href') === '#/catalogo') ||
      (target.view === 'calendario' && link.getAttribute('href') === '#/calendario') ||
      (target.view === 'squadre' && link.getAttribute('href') === '#/squadre') ||
      ((target.view === 'work' || target.view === 'work-task') && link.getAttribute('href') === '#/work') ||
      ((target.view === 'marketing' || target.view === 'marketing-proposal') && link.getAttribute('href') === '#/marketing') ||
      ((target.view === 'customer-data' || target.view === 'customer-card' || target.view === 'customer-import' || target.view === 'customer-new') && link.getAttribute('href') === '#/customer-data')
      || (target.view === 'spine' && link.getAttribute('href') === '#/spine')
    );
    link.classList.toggle('active', active);
  }
  if (onDashboard) return;
  if (target.view === 'invalid') {
    renderUnknownRoute({ doc: document, mount: moduleView });
    return;
  }
  try {
    if (target.view === 'list') await moduleAdmin.renderList(target.moduleName);
    else if (target.view === 'new') await moduleAdmin.renderNew(target.moduleName);
    else if (target.view === 'detail') await moduleAdmin.renderDetail(target.moduleName, target.id);
    else if (target.view === 'pipeline') await pipelineBoard.renderBoard(target.pipelineName);
    else if (target.view === 'catalog') await catalogView.renderTable();
    else if (target.view === 'quotes') await quoteView.renderQuoteList();
    else if (target.view === 'quote-detail') await quoteView.renderQuoteDetail(target.quoteId, { from: target.from ?? null });
    else if (target.view === 'offer-detail') await offerDetail.renderOfferDetail(target.offerId, { from: target.from ?? null });
    else if (target.view === 'spine') await spineView.render();
    else if (target.view === 'customer-data') {
      if (!keepClienti) await clientiListView.render();
    }
    else if (target.view === 'customer-import') await customerDataView.render();
    else if (target.view === 'customer-new') {
      const list = keepClienti ? null : clientiListView.render();
      await customerFormView.render();
      if (list) await list;
    }
    else if (target.view === 'connectors') await connectorsView.render();
    else if (target.view === 'connector-detail') await connectorDetailView.render(target.channel, target.binding ?? null);
    else if (target.view === 'sync') await syncView.render();
    else if (target.view === 'reporting') await reportingView.renderReporting();
    else if (target.view === 'sequenze') {
      if (!sequenzeView) {
        sequenzeView = createSequenzeView({
          doc: document,
          mount: mountGate.owned('sequenze'),
          client: moduleClient,
          submissions,
          storage: shellStorage,
          // The shell's active space, read late: the calls read stays
          // space-explicit and follows the space switcher (BO-F1-08).
          spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
        });
      }
      await sequenzeView.renderSequenze();
    }
    else if (target.view === 'agenti') {
      if (!agentiView) {
        agentiView = createAgentiView({
          doc: document,
          // #655: paint only while Agenti is the routed screen.
          mount: mountGate.owned('agenti'),
          client: moduleClient,
          submissions,
          storage: shellStorage,
          spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
          navigate: (next) => { window.location.hash = next; },
          // backlog:7d169a3b1dd2: the AI bar names an agent of this team.
          onTeamAgent: (name) => { shellView?.update({ aiAgentName: name }); },
        });
      }
      await agentiView.render();
    }
    else if (target.view === 'squadre') {
      if (!squadreView) {
        squadreView = createSquadreView({
          doc: document,
          // backlog:0d2d8f2e: paint only while Squadre is the routed screen.
          mount: mountGate.owned('squadre'),
          client: moduleClient,
          submissions,
          storage: shellStorage,
          spaceId: () => shellActiveSpace ?? shellSpaces[0]?.id ?? null,
          navigate: (next) => { window.location.hash = next; },
        });
      }
      await squadreView.render();
    }
    else if (target.view === 'calendario') await calendarioView.render();
    else if (target.view === 'nuovo-modulo') await reportingView.renderNuovoModulo();
    else if (target.view === 'personalizzazione') await personalizzazioneView.render();
    else if (target.view === 'skill-detail') await skillDetailView.render(target.skill);
    else if (target.view === 'componenti') createUiCatalogView({ doc: document, mount: moduleView }).render();
    else if (target.view === 'spazi-accessi') await spaziAccessiView.render();
    else if (target.view === 'profilo') await profiloView.render();
    else if (target.view === 'customer-card') await customerCardView.renderCard(target.resource, target.subjectId);
    else if (target.view === 'work') await workView.renderQueue();
    else if (target.view === 'work-task') await workView.renderTask(target.taskId);
    else if (target.view === 'marketing') await marketingView.renderProposalList();
    else if (target.view === 'marketing-proposal') await marketingView.renderProposalDetail(target.proposalId);
    // backlog:5a40c73e54aa (B4): back from the login on the same route, the
    // text the lost session would have thrown away is filled in again.
    let restored = 0;
    try {
      restored = restoreDrafts({ root: moduleView, hash: window.location.hash, space: draftSpace(), storage: window.sessionStorage });
    } catch {
      restored = 0;
    }
    if (restored > 0) toast('Ho ripreso il testo che non era stato salvato: controllalo e salva di nuovo.');
  } catch (error) {
    // backlog:0d25ed7dc34f (review Muse #1009): a read dropped because its
    // screen moved on proves nothing — no toast, no failure paint.
    // backlog:f268787b: the drop still logs a sanitized warn (cause and
    // view, never the payload) before the return, so a stale failure stays
    // diagnosable like the stale branch below.
    if (isStaleRead(error)) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('bo-nav stale read dropped:', error?.code ?? null, target.view);
      }
      return;
    }
    if (navToken !== navSeq) {
      // A screen already left: its handle was inert and the operator is on
      // another screen, so no toast there — but the failure stays
      // diagnosable (sanitized cause and view, never the payload).
      const cause = error instanceof Error ? error.name : (error?.code ?? 'unknown');
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('bo-nav stale view failed:', cause, error?.code ?? null, target.view);
      }
      return;
    }
    toast(error.message, true);
    // The loading line painted for this screen must not hang on: an honest
    // note with Riprova replaces it while nothing else painted.
    paintScreenFailure({ doc: document, mount: moduleView, loading: loadingLine, label: screenLabel, onRetry: () => { void route(); } });
  }
}

window.addEventListener('hashchange', route);
// backlog:3d811389bb4c: a Pipeline message never follows the person to another page.
window.addEventListener('hashchange', () => {
  if (toaster !== null && !/^#\/pipelines?(\/|$)/.test(window.location.hash)) toaster.hideScope('pipeline');
});
populateNav();
// backlog:94eabbd4762f: the screen opened at boot; the badges wait for it.
bootScreen = route();
// backlog:49bd3657b0f8: after a release the tab still runs the old bundle
// in memory, so the shell polls the served bundle identity — once now, on
// every navigation and every minute — and shows a persistent notice the
// operator confirms (the shell never reloads on its own, so no text is
// ever lost). The watch never breaks the shell: a failed poll only waits
// for the next.
startBundleWatch({ adminBase: ADMIN_BASE });
// backlog:3f74a2f296ec: the shell frame (nav + view skeleton) is on screen
// from here, so the branded loading splash leaves now; the views fill their
// data in afterwards. If the boot above ever throws, the splash stays —
// a brand, never a blank page.
document.getElementById('bo-splash')?.remove();
// The demo dashboard fetches framework records: standalone only. Under a
// mount the home is the Oggi frame, which reads no record at all.
if (!MOUNTED) refresh();
