// @ts-check

import { elFor, uiAddOption, uiBusy, uiIcon, uiMarkBusy, uiSkeleton } from './admin-ui.js'; // BO-F6-02: the single component library.
import { apiErrorToFormErrors, customerInitials, formatAmount, humanReadError, humanWriteError, isNotComposedFailure, logWriteFailure, pendingRequestId, readBackPending } from './admin-core.js';
import { activityReceived, channelState, countedChannel, identitySyncText } from './admin-channels-count.js';
import { directionOf, matchConnections } from './admin-connectors.js';
import { readCachedProfile, readProfile } from './admin-profilo.js';
import { bindAdminMutations } from './admin-submission.js';
import { SYNC_LABELS, auditActorLabel, authorName, offerCreatorLabel, OFFER_AUDIT_LIMIT, isTechnicalMemberText, italianDateTime, offerStageLabel, offerStateLabel, personOf, plural, readableName, stageMoveLabels, stageMoveOf, teamPeople, upperFirst } from './admin-labels.js';
import { openOfferPanel, offerShareMessage, offerShareShortLabel, offerShareUrl, OFFER_SHARE_LIVE_LINK_LOST } from './admin-offer-panel.js';
import { openAppointmentPanel } from './admin-appointment-panel.js';
import { mergeHandoffIntoDraft } from './admin-composer-handoff.js';
import { knownNumbers, openCallNumberPanel } from './admin-call-number.js';
import { openSchedaWindow } from './admin-scheda-window.js';
import { cleanMessageBody, cleanPreviewText, decodeHtmlEntities, isPlaceholderBody, messagePreview } from './admin-message-preview.js';
import { createStageConfirm, readStageConfirm, showStageConfirm, stageNeedsConfirm } from './admin-pipeline.js';
import { ASSISTANT_STATUS_PATH, assistantStatusCode } from './admin-assistant.js';
import {
  addFieldForm,
  defineField,
  fetchFieldDefs,
  fetchFieldValues,
  fieldControl,
  formatCustomValue,
  saveFieldValue,
} from './admin-custom-fields.js';
import { cancelReasonFrom, cancelRefusalText, readBookingServices } from './admin-calendario.js';

/**
 * **The customer scheda (BO-F1-06): one customer, three columns.**
 *
 * A read-only projection over records other packages already hold — the card
 * (`read-customer-card`), the timeline (`read-customer-timeline`) and the
 * consolidated profile (`read-customer-profile`). It creates nothing: no
 * master row, no copy, no new table.
 *
 * Layout, like the backoffice prototype ("05 Scheda cliente"):
 * - left: quick actions, linked identities with their human motivation,
 *   details, "Arricchito dall'AI" with the free source and date of every
 *   datum (BO-F4-03, read from the customer-data enrichment operations);
 * - center: the channel timeline, every passage with channel, direction and
 *   sync state, filterable per channel;
 * - right: AI summary, next steps, offer, next appointment.
 *
 * Every panel the composed packages cannot feed stays in plain Italian: data
 * panels with nothing readable show a short empty state, blocks whose
 * package is not composed at all stay hidden instead of explaining
 * themselves — never an empty value that could be mistaken for "none",
 * never an English system reason, id or ISO date on screen (those live on
 * in the API responses and the logs). The
 * message composer «Scrivi» (BO-F1-07, backlog:e9b4fc2f) IS here: the
 * operator writes inside the scheda, choosing the channel among the
 * customer's own, and Invia queues through the outbox — the human click is
 * the approval, the worker sends. The call summary with signals and
 * transcript (BO-F1-08) IS here, read from the call-intelligence
 * operations: a call exists only under a recorded start-of-call notice,
 * and a transcript erased by retention reads as erased, never as missing.
 */

const CHANNEL_LABELS = Object.freeze({
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  facebook: 'Messenger',
  // Voce 19c2e22a64a1 (6): every CARD_CHANNEL_MARKS key reads Italian — the
  // scheda never prints a raw channel key. `messenger` follows `facebook`
  // (both paint FB); `calendar` follows the prototype chip (`Google
  // Calendar`); `web`/`form` follow the Oggi tile note (`WEB (Form sito)` in
  // admin-ui.js); `outlook` keeps its product name like `gmail` keeps Gmail.
  // Voce 59def6cb805d: stessa copertura per C15/C17.
  tiktok: 'TikTok',
  email: 'Email',
  gmail: 'Gmail',
  outlook: 'Outlook',
  sms: 'SMS',
  phone: 'Telefono',
  voice: 'Telefono',
  tel: 'Telefono',
  mobile: 'Telefono',
  messenger: 'Messenger',
  calendar: 'Google Calendar',
  web: 'Sito',
  form: 'Form sito',
});

/** The composer channel order (backlog:e9b4fc2f): Email first, like the prototype's quick actions. */
const COMPOSER_CHANNEL_ORDER = Object.freeze(['email', 'whatsapp', 'instagram', 'facebook', 'sms']);
// A send the worker has not settled within the web's own wait (504
// BO_SEND_PENDING) is read back every 4 s for about two and a half minutes:
// production 06/11 measured 2.5 min from tap to Gmail.
const SEND_RESUME_EVERY_MS = 4000;
/** An unknown send outcome: never «non inviato», and a re-tap is safe. */
const SEND_UNCERTAIN = 'Non sappiamo ancora se è partito: controlla la cronologia tra poco. Se lo invii di nuovo non parte due volte.';
/** Statuses that say «try later», never «refused». */
const TRANSIENT_STATUSES = new Set([408, 425, 429]);
/**
 * A 4xx that refuses the request itself (validation, not connected,
 * refused body). 408/425/429, 5xx, network errors and a missing status
 * leave the outcome unknown.
 * @param {any} error
 */
export function isDefinitiveRefusal(error) {
  const status = typeof error?.status === 'number' ? error.status : 0;
  return status >= 400 && status < 500 && !TRANSIENT_STATUSES.has(status);
}
const SEND_RESUME_ROUNDS = 40;

// Delivery/sync state words: shared with the assistant panel (admin-labels.js).

/**
 * Voce cc525cd6a3c5: the quote and opportunity-fallback stages share the
 * Italian-only table below (anything unknown reads back as null, never raw
 * English) — kept as one table with the 1a066ddf labels, not two.
 *
 * Voce 1a066ddfe42a: the scheda speaks only plain Italian. The API reasons
 * stay in English in the responses (the honest system phrases live there
 * and in the logs) — the page never prints them. Dates render readable in
 * Europe/Rome, ids and UUIDs never reach visible text.
 */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value) => UUID_SHAPE.test(String(value ?? '').trim());
/**
 * A handle readable by a human operator (a name or username), never a code:
 * UUIDs, letter-digit codes (`c1`, `user-123`) and long digit runs stay out.
 */
const isHumanHandle = (value) => {
  const text = String(value ?? '').trim();
  if (text === '' || isUuid(text)) return false;
  if (/[0-9]{4,}/.test(text)) return false;
  if (/^[a-zÀ-ÿ]*\d+$/i.test(text)) return false;
  if (/^[a-zÀ-ÿ]+-\d+$/i.test(text)) return false;
  return true;
};

const dateTimeParts = (value) => {
  const ms = Date.parse(String(value ?? ''));
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat('it-IT', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    timeZone: 'Europe/Rome',
  }).format(new Date(ms));
};

const dateParts = (value) => {
  const ms = Date.parse(String(value ?? ''));
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat('it-IT', {
    day: 'numeric', month: 'short', year: 'numeric',
    timeZone: 'Europe/Rome',
  }).format(new Date(ms));
};

/** «10 nov»: the short Rome day, no year (backlog:5346ab531538). */
const shortDayParts = (value) => {
  const ms = Date.parse(String(value ?? ''));
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat('it-IT', {
    day: 'numeric', month: 'short',
    timeZone: 'Europe/Rome',
  }).format(new Date(ms)).replace(/\./g, '');
};

const dayParts = (value) => {
  const ms = Date.parse(String(value ?? ''));
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat('it-IT', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    timeZone: 'Europe/Rome',
  }).format(new Date(ms));
};

const timeParts = (value) => {
  const ms = Date.parse(String(value ?? ''));
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat('it-IT', {
    hour: '2-digit', minute: '2-digit',
    timeZone: 'Europe/Rome',
  }).format(new Date(ms));
};

/**
 * Voce 59def6cb805d (C16): the Rome calendar day of an instant, as
 * `YYYY-MM-DD`, so the timeline can mark the passages of today with the
 * prototype's `OGGI · ` prefix. Day-level only — never an instant on screen.
 */
const romeDayKey = (ms) => {
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ms));
};

/**
 * Voce 59def6cb805d (C19): a call duration in `<m:ss>` for the timeline
 * card (`372` → `6:12`). Null when the data holds no usable duration — the
 * card then shows no duration instead of an invented one.
 */
const durationParts = (sec) => {
  const total = typeof sec === 'number' ? Math.floor(sec) : Number.NaN;
  if (!Number.isFinite(total) || total < 0) return null;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * Dan 07/11: the conversation reads like a chat, so the writer of an
 * outbound passage reads as a name, never as a handle. A slug handle
 * (`coach-guido`, `elena`) becomes `Coach Guido` / `Elena`; an e-mail keeps
 * its local part; anything that is not a human handle reads as null and the
 * caller says «il team».
 * @param {unknown} value
 */
export function teamName(value) {
  // A provider id or the broker's reserved mailbox is no name (production
  // 10/11: `broker+…@accordo.invalid` read «Broker»), shared filter.
  if (!isHumanHandle(value) || isTechnicalMemberText(value)) return null;
  const text = String(value).trim();
  const isEmail = text.includes('@');
  // An e-mail never shows its domain: the local part, without a `+tag`.
  const local = isEmail ? text.slice(0, text.indexOf('@')).split('+')[0] : text;
  if (!/^[a-zà-ÿ]+([._-][a-zà-ÿ]+)*$/i.test(local)) return isEmail ? (local === '' ? null : local) : text;
  return local.split(/[._-]/).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

/**
 * Own-property label lookup: a hostile or unknown key (`constructor`,
 * `toString`, `__proto__`, …) never reads through to `Object.prototype` —
 * it falls to the caller's fallback, never a function source on screen.
 */
const ownLabel = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;

const STATUS_LABELS = Object.freeze({ cliente: 'Cliente', contatto: 'Contatto' });
const statusLabel = (value) => ownLabel(STATUS_LABELS, String(value ?? '').toLowerCase())
  ?? String(value ?? 'Contatto').replace(/^./, (first) => first.toUpperCase());

/**
 * The Italian line under the stato: a definitive «none» only when the three
 * evidence sections are readable with exact zero counts — the same
 * absence-proof discipline the API verdict follows. Otherwise the line stays
 * honest about the unreadable checks.
 * Voce ebde30a307f2: when the space composes none of the order,
 * commercial-contract and subscription modules, every evidence section reads
 * «not composed» (or the whole profile is a 404 null) — the line is hidden
 * instead of printing a false «non leggibili adesso», which would read as a
 * fault. A read failure on composed modules keeps the temporary hedge.
 */
const EVIDENCE_KEYS = Object.freeze(['orders', 'contracts', 'subscriptions']);
const isNotComposedSection = (section) => section?.available === false
  && typeof section?.reason === 'string'
  && /not composed/i.test(section.reason);
const statusMicrocopy = (card, profile) => {
  if (String(card?.status?.value ?? '').toLowerCase() === 'cliente') return 'Attività firmata collegata';
  if (profile == null) return null;
  if (EVIDENCE_KEYS.every((key) => profile?.[key] == null || isNotComposedSection(profile[key]))) return null;
  const proven = EVIDENCE_KEYS.every((key) => profile?.[key]?.available === true
    && (profile[key]?.count ?? 0) === 0
    && profile[key]?.countIsComplete !== false);
  return proven
    ? 'Nessuna attività firmata collegata'
    : 'Ordini e contratti non leggibili adesso';
};

// Backlog a551982c06eb: the commercial states share one map with the
// Pipeline board and the offer detail (admin-labels.js).
const offerStatusLabel = offerStateLabel;

// Voce 714433c2: the opportunity stages the «Cambia stato» menu offers.
// Mirrors ALLOWED_TRANSITIONS in
// packages/modules/opportunity/src/opportunity-service.js (this view ships
// as a static file, so it names the table instead of importing it, like
// TERMINAL_APPOINTMENT below). A test pins this mirror to the governed
// table, so a workflow change that the menu ignores fails loudly. Every key
// has an Italian voice in OFFER_STATE_LABELS (admin-labels.js), so the menu never
// prints a raw stage key.
export const OPPORTUNITY_ALLOWED_TRANSITIONS = Object.freeze({
  discovery: ['qualification', 'lost'],
  qualification: ['proposal', 'approval_pending', 'lost'],
  proposal: ['approval_pending', 'negotiation', 'won', 'lost'],
  approval_pending: ['proposal', 'qualification', 'lost'],
  negotiation: ['proposal', 'won', 'lost'],
  won: [],
  lost: ['discovery'],
});

// System states the workflow enters on its own (only approval_pending
// today): the menu never offers them — they are reached through the approval
// gate, never hand-picked by the operator.
const GOVERNED_SYSTEM_STAGES = Object.freeze(['approval_pending']);

/**
 * The legal «Cambia stato» voices for the shown stage: the workflow's
 * allowed transitions minus the governed system states. Never the current
 * stage, never a raw key without an Italian voice upstream.
 * @param {unknown} current
 * @returns {Array<string>}
 */
export function offerStageTargets(current) {
  const key = String(current ?? '').toLowerCase();
  const allowed = OPPORTUNITY_ALLOWED_TRANSITIONS[key];
  if (!Array.isArray(allowed)) return [];
  return allowed.filter((stage) => stage !== key && !GOVERNED_SYSTEM_STAGES.includes(stage));
}

/**
 * Backlog a551982c06eb: the state the scheda offer line shows. An
 * opportunity reads its own stage; a quote reads the stage of the
 * opportunity it was made for — from the profile's join on the quote item,
 * else the opportunity row of the same profile — and only a quote with no
 * readable opportunity falls back to its own status.
 * @param {any} first the shown row (quote or opportunity)
 * @param {boolean} fromQuote
 * @param {Array<any> | null} opportunities the profile's opportunity rows
 * @param {unknown} pipelines `/api/schema` pipelines
 * @returns {string | null}
 */
export function shownOfferState(first, fromQuote, opportunities, pipelines) {
  if (!first || typeof first !== 'object') return null;
  if (!fromQuote) {
    return offerStageLabel(pipelines, {
      pipelineKey: first.pipelineKey, pipelineStage: first.pipelineStage, stage: first.stage ?? first.status,
    });
  }
  const joined = first.opportunityStage != null || first.opportunityPipelineStage != null
    ? { pipelineKey: first.opportunityPipelineKey, pipelineStage: first.opportunityPipelineStage, stage: first.opportunityStage }
    : null;
  const row = joined === null && typeof first.opportunityId === 'string' && Array.isArray(opportunities)
    ? opportunities.find((candidate) => candidate?.id === first.opportunityId) ?? null
    : null;
  const parent = joined ?? (row === null ? null : {
    pipelineKey: row.pipelineKey, pipelineStage: row.pipelineStage, stage: row.stage ?? row.status,
  });
  return (parent === null ? null : offerStageLabel(pipelines, parent)) ?? offerStateLabel(first.status);
}

/**
 * Backlog d4270d5efebe, review #1142: whether the quote-linked opportunity
 * counts toward the Clienti list «Valore offerta», by the same rule the list
 * uses (backlog:1adf95307b31, packages/core/src/pipeline-registry.js): a row
 * filed under the composed opportunity pipeline reads through its stage type
 * (open/renewal hold value), anything else through the canonical stage
 * (won/lost close it). The scheda paints the linked value only when open, so
 * a closed figure never reads as the list figure.
 * @param {any} linkedOffer the profile opportunity row the quote was made for
 * @param {unknown} pipelines `/api/schema` pipelines
 * @returns {boolean}
 */
export function isLinkedOfferOpen(linkedOffer, pipelines) {
  if (!linkedOffer || typeof linkedOffer !== 'object') return false;
  const key = typeof linkedOffer.pipelineStage === 'string' && linkedOffer.pipelineStage !== '' ? linkedOffer.pipelineStage : null;
  const rowPipeline = typeof linkedOffer.pipelineKey === 'string' && linkedOffer.pipelineKey !== '' ? linkedOffer.pipelineKey : null;
  const list = Array.isArray(pipelines) ? pipelines : [];
  const composed = list.find((pipeline) => pipeline !== null && typeof pipeline === 'object'
    && pipeline.module === 'opportunity' && Array.isArray(pipeline.stages)) ?? null;
  if (key !== null && composed !== null && rowPipeline === composed.name) {
    const stage = composed.stages.find((entry) => entry !== null && typeof entry === 'object' && entry.key === key) ?? null;
    if (stage !== null) return stage.type === 'open' || stage.type === 'renewal';
  }
  const canonical = linkedOffer.stage;
  return typeof canonical === 'string' && canonical !== 'won' && canonical !== 'lost'
    && LINKED_OFFER_OPEN_STAGES.has(canonical);
}

// The canonical open stages the list falls back to outside any composed
// pipeline (packages/core/src/schema.js OPPORTUNITY_STAGES minus the
// won/lost closers) — the same fallback backlog:1adf95307b31 uses.
const LINKED_OFFER_OPEN_STAGES = new Set(['discovery', 'qualification', 'proposal', 'approval_pending', 'negotiation']);

/**
 * Backlog 1e939a362c7c: the «Cambia stato» menu of the scheda offer line,
 * for every offer — a quote line acts on the opportunity it was made for.
 * An offer placed on a composed pipeline moves through that pipeline's
 * stages, on the same `move-stage` action the Pipeline board posts (the
 * line shows the pipeline stage, so the menu moves exactly that). An offer
 * outside any pipeline keeps the governed core workflow
 * (`POST /api/opportunities/:id/stage`). Null when no opportunity is known,
 * or when it is placed on a pipeline this reader does not compose (never a
 * core move the line would not show).
 * @param {any} first the shown row (quote or opportunity)
 * @param {boolean} fromQuote
 * @param {Array<any> | null} opportunities the profile's opportunity rows
 * @param {unknown} pipelines `/api/schema` pipelines
 * @returns {{ id: string, kind: 'pipeline', pipeline: any, current: string, voices: Array<{ key: string, label: string, type: string }> }
 *   | { id: string, kind: 'core', current: string, voices: Array<{ key: string, label: string, type: string }> } | null}
 */
export function offerStageMenu(first, fromQuote, opportunities, pipelines) {
  if (!first || typeof first !== 'object') return null;
  const row = fromQuote && typeof first.opportunityId === 'string' && Array.isArray(opportunities)
    ? opportunities.find((candidate) => candidate?.id === first.opportunityId) ?? null
    : null;
  const id = fromQuote ? first.opportunityId : first.id;
  if (typeof id !== 'string' || id === '') return null;
  const pick = (joined, own) => (typeof joined === 'string' && joined !== '' ? joined : (typeof own === 'string' && own !== '' ? own : null));
  const pipelineKey = fromQuote ? pick(first.opportunityPipelineKey, row?.pipelineKey) : pick(first.pipelineKey, null);
  const pipelineStage = fromQuote ? pick(first.opportunityPipelineStage, row?.pipelineStage) : pick(first.pipelineStage, null);
  const coreStage = fromQuote ? pick(first.opportunityStage, row?.stage ?? row?.status) : pick(first.stage, first.status);
  if (pipelineKey !== null && pipelineStage !== null) {
    const pipeline = (Array.isArray(pipelines) ? pipelines : [])
      .find((candidate) => candidate?.name === pipelineKey && Array.isArray(candidate?.stages));
    if (!pipeline || typeof pipeline.module !== 'string' || pipeline.module === '') return null;
    // Review #683: a stage the pipeline no longer defines (drift, «Fuori
    // definizione» on the board) offers no move — the server would refuse
    // every one with 409 PIPELINE_STATE_CORRUPT, like the board knows.
    if (!pipeline.stages.some((stage) => stage?.key === pipelineStage)) return null;
    const voices = pipeline.stages
      .filter((stage) => typeof stage?.key === 'string' && stage.key !== pipelineStage)
      .map((stage) => ({
        key: stage.key,
        label: typeof stage.label === 'string' && stage.label.trim() !== '' ? stage.label : stage.key,
        type: typeof stage.type === 'string' ? stage.type : 'open',
      }));
    return voices.length > 0 ? { id, kind: 'pipeline', pipeline, current: pipelineStage, voices } : null;
  }
  if (coreStage === null) return null;
  const current = coreStage.toLowerCase();
  const voices = offerStageTargets(current).map((stage) => ({
    key: stage, label: offerStateLabel(stage) ?? stage, type: 'core',
  }));
  return voices.length > 0 ? { id, kind: 'core', current, voices } : null;
}

const PACKAGE_STATUS_LABELS = Object.freeze({ active: 'attivo' });
const packageStatusLabel = (status) => ownLabel(PACKAGE_STATUS_LABELS, String(status ?? '').toLowerCase()) ?? null;

const RESOURCE_LABELS = Object.freeze({ contact: 'Contatto', company: 'Azienda' });
const resourceLabel = (resource) => ownLabel(RESOURCE_LABELS, String(resource ?? '').toLowerCase()) ?? 'Scheda';

const ROLE_LABELS = Object.freeze({ canonical: 'scheda principale', alias: 'scheda collegata' });
const roleLabel = (role) => ownLabel(ROLE_LABELS, String(role ?? '').toLowerCase()) ?? null;
const channelLabel = (channel) => ownLabel(CHANNEL_LABELS, String(channel ?? '').toLowerCase()) ?? String(channel ?? 'canale');
const syncLabel = (sync) => ownLabel(SYNC_LABELS, String(sync ?? '').toLowerCase()) ?? String(sync ?? 'stato ignoto');

/**
 * Voce 97cba17cbb8c (VALIDAZIONE A4): un invio fallito resta visibile in
 * cronologia con il motivo e Riprova. La riga del server porta `sync:
 * 'failed'` e il codice inglese in `errorCode`: qui si legge solo italiano,
 * mai il codice grezzo da solo.
 */
export function failedSendReason(errorCode) {
  const code = String(errorCode ?? '').trim();
  if (code === 'CHANNEL_TEMPLATE_REQUIRED') return 'Fuori dalla finestra di 24 ore: serve un modello approvato.';
  if (code === 'CHANNEL_CONNECTION_NOT_ACTIVE' || code === 'CHANNEL_CONNECTION_UNKNOWN') return 'Il canale non è collegato: aprilo in Connettori e riprova.';
  if (code === 'CHANNEL_SECRET_UNAVAILABLE') return 'Il canale non può firmare l’invio: ricontrolla il collegamento e riprova.';
  if (code !== '') return `Motivo: ${code}.`;
  return 'Non sappiamo perché: controlla il collegamento e riprova.';
}

/**
 * @param {{doc: any, mount: any, client: any, navigate?: (hash: string) => void,
 *   spaceId?: string | (() => (string | null | undefined)),
 *   onAskAi?: (screenId: string, draft: string, customer: { resource: string, id: string }) => void}} deps
 * `spaceId` is the shell's active space (string or thunk): the calls read
 * stays space-explicit, never inferred. Without it the calls section stays
 * honestly unavailable. `onAskAi` is the BO-F0-04 assistant seam (same as the
 * Clienti, Pipeline and Reporting views): the «✦ Chiedi all'AI» voice opens
 * the panel with this customer in the context instead of navigating away.
 */
/**
 * The counted channel (admin-channels-count.js) of one identity system the
 * scheda reads: phone numbers are the Telefono channel, web forms the Form
 * sito, any mailbox is Email; the shared aliases cover the rest.
 * @param {string} system
 */
function cardCountedChannel(system) {
  const local = { phone: 'voice', tel: 'voice', mobile: 'voice', web: 'site-form', form: 'site-form', outlook: 'email' };
  return Object.hasOwn(local, system) ? local[system] : countedChannel(system);
}

const CARD_CHANNEL_MARKS = Object.freeze({ whatsapp: 'WA', instagram: 'IG', facebook: 'FB', tiktok: 'TT', email: '@', gmail: '@', outlook: '@', phone: 'TEL', tel: 'TEL', mobile: 'TEL', voice: 'TEL', sms: 'SMS', web: 'WEB', form: 'WEB', calendar: 'CAL', messenger: 'FB' });

/** Identity systems whose handle is a phone number once display separators are stripped. */
const PHONE_LIKE_SYSTEMS = Object.freeze(['whatsapp', 'sms', 'voice', 'phone', 'tel', 'mobile']);

/**
 * Manual Collega/Scollega (backlog:826e377c) was split into a follow-up voce
 * by the owner: this PR keeps only the read of observed identities, so the
 * card offers no link buttons. When the follow-up returns, its Collega gate
 * mirrors `CHANNEL_SYSTEMS` in packages/customer-data/src/sender.js and its
 * Scollega gate accepts every system a held row can carry (imports accept
 * any lowercase system identifier, e.g. sms, gmail, voice), not just the
 * sender vocabulary.
 */

/**
 * List the channels observed on the customer's own messages (voce 826e377c,
 * read-only since the owner split manual Collega/Scollega into a follow-up
 * voce): one row per (system, handle). Rows come from the timeline the
 * scheda already loads — thread peers and entry remote handles, inbound and
 * outbound alike naming the customer — with the same honesty filter the
 * section always applied (Italian label only, no UUID handles). One number
 * in two display forms reads as one row (separators stripped on phone-like
 * systems, lowercased email), since no action depends on the key anymore.
 * Email appears when observed on the email channel — the contact record
 * email stays in Dettagli, not here. Held identities stay in the profile
 * and in the Clienti CANALI column, not in this section. Evidence that
 * names no handle (a call from an unknown number, a thread with no peer)
 * still counts as an observed channel — a display-only row with no handle,
 * never an invented one — instead of a silent under-count. A timeline
 * without readable conversations/entries sections (a 404 null, a foreign
 * shape) merges to available:false, never to an empty channel list; a
 * truncated section merges its page with complete:false, never an exact
 * count — the section names the shortfall instead.
 * @param {any} timeline the read-customer-timeline answer
 */
/**
 * Voce a5fb0770 (review #966): the handle half of an identity key — the same
 * normalization the row merge and the direction union share, so one mailbox
 * under two spellings keys alike and two mailboxes never do. Email
 * lowercases, phone-like systems strip separators, the rest compare raw.
 * @param {string} system the lowercase identity system
 * @param {unknown} handle the remote handle or external id
 */
function normalizeIdentityHandle(system, handle) {
  const value = String(handle ?? '');
  if (PHONE_LIKE_SYSTEMS.includes(system)) return value.replace(/[ .\-()/]/g, '');
  if (system === 'email' || system === 'gmail' || system === 'outlook') {
    // Voce a5fb07706bff verifier-back su 59c2c14: la stessa casella arriva
    // con il nome visualizzato («Fio Neri <fio@...>») o senza — l'unione
    // legge l'indirizzo nudo, maiuscole a parte.
    const bracket = value.match(/<([^<>@]+@[^<>@]+)>/);
    return (bracket ? bracket[1] : value).trim().toLowerCase();
  }
  return value;
}

export function mergeLinkedIdentities(timeline) {
  const rows = [];
  const seen = new Set();
  const dedupeKey = (system, externalId) => `${system}|${normalizeIdentityHandle(system, externalId)}`;
  const push = (system, externalId) => {
    const key = dedupeKey(system, externalId);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(Object.freeze({ system, externalId: String(externalId), source: 'observed' }));
  };
  // Review giro-7 on 826e377c (P2 head 3c77ca1): the merge honors the
  // timeline's own availability and truncation flags before claiming a
  // count. A null timeline (honest 404: the package is not composed) or a
  // shape without readable sections is unavailable, never an empty list;
  // a truncated section is a partial page, never an exact total.
  const sections = timeline != null && typeof timeline === 'object' ? timeline : null;
  const threads = Array.isArray(sections?.conversations?.items) ? sections.conversations.items : null;
  const entries = Array.isArray(sections?.entries?.items) ? sections.entries.items : null;
  const available = threads !== null && entries !== null;
  const truncated = available
    && (sections.conversations?.truncated === true || sections.entries?.truncated === true);
  // Every labeled channel the timeline names, with or without a handle: a
  // channel observed without a handle still reads here (as a handle-less
  // row below), never as a silent under-count. The list CANALI column shares
  // the in-filter observed channels with these rows and adds every held
  // identity system — the two surfaces overlap, they are not one union.
  const seenChannels = new Set();
  if (available) {
    for (const thread of threads) {
      const system = String(thread?.channel ?? '').toLowerCase();
      if (ownLabel(CHANNEL_LABELS, system) === undefined) continue;
      seenChannels.add(system);
      if (typeof thread?.peer !== 'string' || thread.peer.trim() === '') continue;
      if (isUuid(thread.peer)) continue;
      push(system, thread.peer);
    }
    for (const entry of entries) {
      const system = String(entry?.channel ?? '').toLowerCase();
      if (ownLabel(CHANNEL_LABELS, system) === undefined) continue;
      seenChannels.add(system);
      if (typeof entry?.remoteHandle !== 'string' || entry.remoteHandle.trim() === '') continue;
      if (isUuid(entry.remoteHandle)) continue;
      push(system, entry.remoteHandle);
    }
    // Channels observed without any handle (a call from an unknown number, a
    // thread with no peer): one display-only row per channel, with no handle
    // to link. The display vocabulary is wider than the list filter's, so an
    // observed legacy channel reads here while CANALI skips it.
    for (const system of [...seenChannels].sort()) {
      if (rows.some((row) => row.system === system)) continue;
      rows.push(Object.freeze({ system, externalId: null, source: 'observed' }));
    }
  }
  return Object.freeze({
    rows: Object.freeze(rows),
    channelCount: new Set(rows.map((row) => row.system)).size,
    available,
    complete: available && !truncated,
  });
}

/**
 * Backlog e5e3e886: the linked sources «Aggiorna» sends to the extraction
 * run — up to ten recent channel messages the scheda already shows, oldest
 * assumptions none. A call, a note or a message without text is not a
 * source: the operation refuses an empty list fail-closed, and the button
 * says so before any request leaves. Text and detail stay within the
 * operation's own bounds (8000/200 chars); the detail names the channel
 * and the handle, never markup.
 * @param {any} timeline the read-customer-timeline answer
 * @returns {Array<{kind: string, text: string, detail: string}>}
 */
export function extractionSourcesFromTimeline(timeline) {
  const items = Array.isArray(timeline?.entries?.items) ? timeline.entries.items : [];
  const sources = [];
  for (const entry of items) {
    if (sources.length >= 10) break;
    if (entry?.entry !== 'message') continue;
    const text = typeof entry?.body === 'string' ? entry.body : '';
    if (text.trim() === '') continue;
    const channel = String(entry?.channel ?? '').toLowerCase().replace(/[^a-z-]/g, '') || 'canale';
    const handle = String(entry?.remoteHandle ?? entry?.id ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || 'messaggio';
    sources.push(Object.freeze({
      kind: 'channel-message',
      text: text.slice(0, 8000),
      detail: `${channel}:${handle}`.slice(0, 200),
    }));
  }
  return Object.freeze(sources);
}

/**
 * Backlog e5e3e886: the extraction run refused before doing anything — no
 * adapter on this deployment, so no AI is active here. The button names
 * that, never «Nessun dato nuovo» (which now means the run happened and
 * found nothing).
 * @param {any} error
 */
const isEnrichmentAiUnavailable = (error) => error !== null && typeof error === 'object'
  && (/** @type {any} */ (error).code === 'ENRICHMENT_AI_UNAVAILABLE'
    || /** @type {any} */ (error).status === 503);

export const ENRICHMENT_EXTRACT_TIMEOUT_MS = 60000;
/**
 * Backlog c61b882bbf2a (prova del Mac 18/11 sul live: la scheda restò sui
 * riquadri scheletro oltre 60 s senza nessun messaggio mentre lo spazio si
 * riavviava): oltre questa soglia con il profilo ancora in volo la scheda
 * mostra un messaggio in italiano con un nuovo tentativo, al posto degli
 * scheletri muti del profilo. Il messaggio sparisce quando i dati arrivano
 * (la pittura finale non lo conosce). DECISION (to be confirmed): 10 s —
 * oltre il budget della prima ondata (3 s) ma molto prima del minuto muto.
 */
export const PROFILE_SLOW_MS = 10 * 1000;
/**
 * Backlog e5e3e886, seguito 17/11 (ANSWER 14/11 punto 2): «Estraggo…» never
 * spins without end — a run that answers nothing within the timeout refuses
 * with the retry code instead of hanging the section. The caller names the
 * wait in Italian («Non ha risposto in tempo: riprova.»). The clock is the
 * view's injectable `wait` seam, so tests fire it without real time.
 * @param {Promise<any>} promise @param {number} [ms] @param {(wms: number) => Promise<any>} [waitFn]
 * @returns {Promise<any>}
 */
export function withExtractionTimeout(promise, ms = ENRICHMENT_EXTRACT_TIMEOUT_MS, waitFn = null) {
  if (typeof waitFn === 'function') {
    const timeout = Promise.resolve(waitFn(ms)).then(() => {
      throw Object.assign(new Error('extraction timed out'), { code: 'ENRICHMENT_EXTRACT_TIMEOUT' });
    });
    return Promise.race([promise, timeout]);
  }
  // Review rev-agent-crm-989-12ce3848de6a P2 (:596): the default clock used to
  // leak one 60s timer per fast run — the losing timeout was never cleared.
  // The guard below clears it as soon as the wrapped promise settles.
  // No unref: an unref'd short timer lets the event loop drain before it
  // fires (CI: 'Promise resolution is still pending but the event loop has
  // already resolved'). Fast runs clear the timer below, so no 60s hang.
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('extraction timed out'), { code: 'ENRICHMENT_EXTRACT_TIMEOUT' }));
    }, ms);
  });
  const guarded = Promise.resolve(promise).then(
    (value) => { if (timer !== null) clearTimeout(timer); return value; },
    (error) => { if (timer !== null) clearTimeout(timer); throw error; },
  );
  return Promise.race([guarded, timeout]);
}
/** The Italian line for a run the timeout above refused. @param {any} error */
const isExtractionTimeout = (error) => error !== null && typeof error === 'object'
  && /** @type {any} */ (error).code === 'ENRICHMENT_EXTRACT_TIMEOUT';

/**
 * Dan 11/11: the numbers «Chiama» can offer — the one held on the card,
 * the phone-bearing identities the profile holds beside the record, and the
 * phone handles observed on its passages — deduplicated on their dialable
 * form (admin-call-number.js `knownNumbers`).
 * @param {any} card @param {any} profile @param {any} timeline
 */
export function schedaNumbers(card, profile, timeline) {
  const held = card?.phone?.available === true && typeof card.phone.value === 'string' ? card.phone.value : null;
  const identities = Array.isArray(profile?.externalIdentities) ? profile.externalIdentities : [];
  const observed = mergeLinkedIdentities(timeline).rows.filter((row) => PHONE_LIKE_SYSTEMS.includes(row.system));
  return knownNumbers({ held, identities, observed });
}

/**
 * Voce 59def6cb805d (C10): the directions observed per channel on the
 * customer's passages — `{in, out}` by lowercase system. Evidence only: a
 * direction nobody recorded is never assumed.
 * @param {any} timeline the read-customer-timeline answer
 * @returns {Map<string, {in: boolean, out: boolean}>}
 */
export function observedDirections(timeline) {
  /** @type {Map<string, {in: boolean, out: boolean}>} */
  const seen = new Map();
  const entries = Array.isArray(timeline?.entries?.items) ? timeline.entries.items : [];
  for (const entry of entries) {
    const system = String(entry?.channel ?? '').toLowerCase();
    if (system === '') continue;
    const direction = String(entry?.direction ?? '');
    if (direction !== 'inbound' && direction !== 'outbound') continue;
    const current = seen.get(system) ?? { in: false, out: false };
    if (direction === 'inbound') current.in = true;
    else current.out = true;
    seen.set(system, current);
  }
  return seen;
}

/**
 * «Da leggere»: the one rule for an unread passage, shared by the «Nuovo»
 * badge and by mark-read so the two never disagree — an inbound message the
 * server names unread, with a date mark-read can reach (`upTo`). A passage
 * outside it never lights up, so it can never stay lit forever.
 * @param {any} item a timeline entry
 * @returns {number | null} its time in ms when unread, null otherwise
 */
export function unreadInboundAt(item) {
  if (String(item?.direction ?? '') !== 'inbound' || item?.read !== false) return null;
  const ms = Date.parse(String(item?.occurredAt ?? ''));
  return Number.isFinite(ms) ? ms : null;
}

/** Timeline page size (Dan 06/11): the newest 20, then «Mostra precedenti». */
const TIMELINE_PAGE = 20;

/**
 * The open «Chiama dal CRM» panel, if any (voce 14d999de): one live view at
 * a time, like the calendar popover — set while the panel is painted,
 * cleared when it closes or the view routes away. A click outside the panel
 * closes it; Escape and Chiudi come from the shared window frame.
 * @type {{ shut: () => void, gone: () => boolean } | null}
 */
let openCallPanelHandle = null;

/** The document the single outside-click closer for «Chiama dal CRM» is installed on, if any. */
let callOutsideInstalledOn = null;

/**
 * True when the click landed inside the «Chiama dal CRM» panel or on its
 * opener tile. Matched by attribute, never by node identity: a click that
 * repaints the view leaves its target in the detached old tree, which still
 * carries the same markers.
 * @param {any} target
 */
function insideCallPanel(target) {
  let node = target ?? null;
  while (node) {
    const read = typeof node.getAttribute === 'function' ? (name) => node.getAttribute(name) : () => null;
    if (read('data-call') === 'open' || read('data-action') === 'call-customer') return true;
    node = node.parentNode ?? null;
  }
  return false;
}

/**
 * Install once per document: a click outside the open «Chiama dal CRM»
 * panel closes it. The containment walk uses parentNode, so the
 * dependency-free fake DOM used by the unit tests behaves like a real
 * Element. Documents without addEventListener (the fake document) skip the
 * closer; Escape and Chiudi still work there.
 * @param {any} doc
 */
function installCallOutsideCloser(doc) {
  if (callOutsideInstalledOn === doc || typeof doc?.addEventListener !== 'function') return;
  callOutsideInstalledOn = doc;
  doc.addEventListener('click', (event) => {
    const current = openCallPanelHandle;
    if (!current) return;
    if (current.gone()) {
      if (openCallPanelHandle === current) openCallPanelHandle = null;
      return;
    }
    if (insideCallPanel(event?.target)) return;
    openCallPanelHandle = null;
    current.shut();
  });
}
/** What a passage reads when neither its text nor its subject says anything. */
export const PASSAGE_NO_TEXT = '(nessun testo)';

/**
 * The line a passage shows in the cronologia, like Gmail (Dan 10/11):
 * «Oggetto — testo pulito» through the shared preview cleaning, bounded like
 * every other preview; the clean text alone without a subject (WhatsApp,
 * forms); the subject when the text cleans to nothing. '' when neither says
 * anything — the caller writes PASSAGE_NO_TEXT unless an attachment speaks.
 * @param {{ body?: unknown, subject?: unknown }} item
 */
export function passagePreview(item) {
  return messagePreview(typeof item?.body === 'string' ? item.body : null, { subject: item?.subject });
}

/**
 * The whole passage behind «Mostra tutto»: the full body as written, losing
 * only markup residue (always clean); '' for a body that is only a stand-in
 * («Please view this email in an HTML-capable email client»). A body that is
 * only a link keeps it here: the line shows the host, «Mostra tutto» the URL.
 * @param {{ body?: unknown }} item
 */
export function passageFullText(item) {
  const body = typeof item?.body === 'string' ? item.body : '';
  if (body === '' || (isPlaceholderBody(body) && !/(?:https?:\/\/|www\.)\S/i.test(body))) return '';
  return readableText(cleanMessageBody(body));
}

/**
 * The whole passage behind «Mostra tutto», like Gmail: the subject stays on
 * top and the full body follows (voce 0c24dc5b88b2 — an expanded mail used
 * to lose its subject and read body-only). Same subject rule as the preview
 * line: a body that opens with its own subject does not repeat it. '' when
 * there is nothing to show.
 * @param {{ body?: unknown, subject?: unknown }} item
 */
export function passageExpandedText(item) {
  const subject = cleanPreviewText(item?.subject);
  const full = passageFullText(item);
  if (subject === '') return full;
  if (full === '') return subject;
  const repeats = full.toLowerCase().startsWith(subject.toLowerCase())
    && (full.length === subject.length || /[\s|•·:,;.!?–—-]/.test(full[subject.length]));
  const rest = repeats ? full.slice(subject.length).replace(/^[\s|•·:,;.!?–—-]+/, '') : full;
  return rest === '' ? subject : `${subject} — ${rest}`;
}

/**
 * One passage per real message (Dan 10/11): the same mail synced several
 * times — same channel, direction, sender, subject, text and minute — reads
 * once in the cronologia. Notes, calls and attachments are never folded; the first copy
 * in the list wins.
 * @param {Array<any>} entries
 */
export function collapseDuplicatePassages(entries) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(entries) ? entries : []) {
    // An attachment is its own passage: two photos in one minute are two.
    const hasAttachment = item?.attachment != null && typeof item.attachment === 'object';
    if (item?.entry !== 'message' || hasAttachment) { out.push(item); continue; }
    const at = Date.parse(String(item?.occurredAt ?? ''));
    const minute = Number.isFinite(at) ? Math.floor(at / 60000) : null;
    const key = minute === null ? null : JSON.stringify([
      String(item?.channel ?? ''), String(item?.direction ?? ''), String(item?.remoteHandle ?? ''),
      cleanPreviewText(item?.subject), passageFullText(item) || passagePreview(item), minute,
    ]);
    if (key !== null && seen.has(key)) continue;
    if (key !== null) seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Message text as a person reads it: HTML entities the mail provider left in
 * the snippet are decoded (as text — nothing is ever parsed as markup), the
 * invisible preheader padding (U+034F, zero-widths, BOM, soft hyphen) is
 * dropped and runs of blanks collapse. The stored value stays untouched.
 * @param {string} value
 */
export function readableText(value) {
  // The shared decoder (Dan 12/11): «&zwnj;», «&lrm;» and the other
  // padding entities decode, then every format character goes.
  return decodeHtmlEntities(String(value ?? ''))
    .replace(/[\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\u00ad]/g, '')
    .replace(/[ \t\u00a0]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** «Aggiungi telefono»: the Italian reason for each refusal the server names. */
const PHONE_REFUSALS = Object.freeze({
  400: 'Numero non valido: scrivilo in formato internazionale, per esempio +393331234567',
  404: 'Il cliente non è più in questo spazio: ricarica la scheda',
  409: 'Questo numero è già collegato a un altro cliente',
});
const PHONE_SAVE_FAILED = 'Numero non salvato. Riprova più tardi.';
/** The /bo edge's generic refusal: Italian, but it says nothing the operator can act on. */
const GENERIC_PANEL_REFUSAL = 'Scrittura del pannello rifiutata';

/**
 * Whether a server message is an Italian sentence the operator can read:
 * the /bo edge answers its refusals in Italian, the standalone framework
 * in English, and a code or path never reaches the screen.
 * @param {unknown} message
 */
function isItalianSentence(message) {
  if (typeof message !== 'string') return false;
  const text = message.trim();
  if (text === '' || text.length > 240 || text === GENERIC_PANEL_REFUSAL) return false;
  if (/[_/{}<>]|\b[A-Z]{2,}_[A-Z]/.test(text)) return false;
  return /[àèéìòù]|\b(il|lo|la|non|un|una|questo|questa|già|del|della|di|per|scrivilo|ricarica)\b/i.test(text);
}

/**
 * Production 07/11 (pilot #426): «Aggiungi telefono» always said «Numero
 * non salvato…». A 400 (bad format), 404 (customer gone) or 409 (number
 * held by another customer) now reads its own reason — the server's Italian
 * sentence when it sends one, else the same reason in our words; anything
 * else (unknown, 5xx, network) keeps the generic retry line.
 * @param {unknown} error the rejection from `client.request`
 */
export function phoneRefusalText(error) {
  const record = error !== null && typeof error === 'object' ? /** @type {any} */ (error) : {};
  const status = typeof record.status === 'number' ? record.status
    : (record.code === 'PHONE_ALREADY_HELD' ? 409 : null);
  const own = status === null ? undefined : PHONE_REFUSALS[/** @type {400|404|409} */ (status)];
  if (own === undefined) {
    return humanReadError(error, { failed: PHONE_SAVE_FAILED });
  }
  humanReadError(error, { failed: own });
  return isItalianSentence(record.message) ? String(record.message).trim() : own;
}

const DETAILS_SAVE_FAILED = 'Salvataggio non riuscito. Riprova più tardi.';
const EMAIL_TAKEN_REFUSAL = 'Questa email è già di un altro cliente';

/**
 * Voce 5e13c9ef: «Dettagli» Salva said «Salvataggio non riuscito…» even for
 * a 409 the server already names (CONFLICT, email taken by another customer:
 * contact-service EMAIL_TAKEN_MESSAGE). A 409 now reads its own reason —
 * the server's Italian sentence when it sends one, else the same reason in
 * our words; anything else (other 4xx, 5xx, network) keeps the generic retry
 * line through humanReadError, exactly as before.
 * @param {unknown} error the rejection from `client.request`
 */
export function detailsRefusalText(error) {
  const record = error !== null && typeof error === 'object' ? /** @type {any} */ (error) : {};
  const status = typeof record.status === 'number' ? record.status
    : (record.code === 'CONFLICT' ? 409 : null);
  if (status !== 409) {
    return humanReadError(error, { failed: DETAILS_SAVE_FAILED });
  }
  humanReadError(error, { failed: EMAIL_TAKEN_REFUSAL });
  return isItalianSentence(record.message) ? String(record.message).trim() : EMAIL_TAKEN_REFUSAL;
}

/**
 * The reserved company a contact typed without Azienda sits under
 * (customer-data `NO_COMPANY_NAME`, production 07/11): the core needs a
 * company behind every contact, the scheda shows none.
 */
export const NO_COMPANY_NAME = 'Senza azienda';

/** The company name the scheda shows, or null for none / a placeholder. @param {any} card */
export function shownCompanyName(card) {
  // The core `placeholder` flag (backlog:ac65e448fcb4) marks the «no
  // company» row — never the name, so a real company named «Senza
  // azienda» still shows.
  const flag = card?.company?.placeholder;
  if (flag === true || flag === 1) return null;
  const name = typeof card?.company?.name === 'string' ? card.company.name.trim() : '';
  if (name === '') return null;
  if (flag === undefined || flag === null) {
    // Flag-missing shapes (stale cache, old server, legacy company
    // view): the name fallback, same normalization as customer-data.
    // A real company carrying its flag down skips this and shows.
    const normalized = name.normalize('NFC').replace(/\s+/gu, ' ').toLowerCase();
    if (normalized === NO_COMPANY_NAME.toLowerCase()) return null;
  }
  // A stored placeholder (`Unknown (assistenza@…)`) is no company either
  // (review #739 giro 3): the same rule as customer-data
  // `isPlaceholderCompanyName`, through the browser twin.
  if (readableName(name.replace(/\([^)]*\)/g, ' ')) === null) return null;
  // The display name, not the stored one (backlog:088b639d96a2): the same
  // rule as customer-data `companyDisplayName`. A documentation domain
  // (`esempio.invalid`) is no company; co-brands read by their own brand;
  // bare domains read united.
  let shown = name;
  // A pipe inside parentheses belongs to the qualifier, never a co-brand
  // cut (review rev-agent-crm-955-d7262d39): the scheda keeps the same rule
  // as customer-data `companyDisplayName`.
  const pipe = pipeOutsideParens(shown);
  if (pipe >= 0) shown = shown.slice(0, pipe).trim();
  if (shown === '') return null;
  if (!/\s/.test(shown) && BARE_COMPANY_DOMAIN.test(shown)) {
    const top = shown.slice(shown.lastIndexOf('.') + 1);
    if (/^(?:example|invalid|localhost|test)$/i.test(top)) return null;
    if (top.length >= 2) shown = shown.toLowerCase();
  }
  return shown;
}

/**
 * The first pipe outside parentheses (the customer-data `pipeOutsideParens`
 * rule, restated: the bundle cannot import a package).
 * @param {string} text
 */
function pipeOutsideParens(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth > 0) depth--;
    } else if (ch === '|' && depth === 0) return i;
  }
  return -1;
}

/**
 * A bare domain name with no spaces (the customer-data `companyDisplayName`
 * rule, restated: the bundle cannot import a package). The last label needs
 * at least two characters, so an abbreviation like `S.p.A` never counts.
 */
const BARE_COMPANY_DOMAIN = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/**
 * backlog:2a214b66fe12 — the write applied to what the scheda shows, so
 * the screen changes the moment the toast speaks. Each helper returns a new
 * `loaded` object and never touches the one it reads; the re-read of the
 * touched part replaces the copy with the server's answer right after.
 */

/** A just-saved note at the top of the cronologia. @param {any} loaded @param {any} saved @param {string} body */
export function withNote(loaded, saved, body) {
  const entries = loaded?.timeline?.entries;
  if (!entries || !Array.isArray(entries.items)) return loaded;
  const note = {
    entry: 'note',
    id: typeof saved?.id === 'string' && saved.id !== '' ? saved.id : `nota-${Date.now().toString(36)}`,
    conversationId: null,
    channel: null,
    direction: null,
    sync: null,
    body: typeof saved?.body === 'string' ? saved.body : body,
    teamAuthorId: typeof saved?.actorId === 'string' ? saved.actorId : null,
    teamAuthor: typeof saved?.teamAuthor === 'string' && saved.teamAuthor.trim() !== '' ? saved.teamAuthor.trim() : null,
    remoteHandle: null,
    errorCode: null,
    occurredAt: typeof saved?.occurredAt === 'string' ? saved.occurredAt : new Date().toISOString(),
  };
  return { ...loaded, timeline: { ...loaded.timeline, entries: { ...entries, items: [note, ...entries.items] } } };
}

/**
 * backlog:cb348c9fcaeb — a corrected note keeps its place, its writer and
 * its date, and reads the new wording, like the server's cronologia folds
 * a correction. @param {any} loaded @param {string} noteId @param {string} body
 */
export function withRevisedNote(loaded, noteId, body) {
  const entries = loaded?.timeline?.entries;
  if (!entries || !Array.isArray(entries.items)) return loaded;
  const items = entries.items.map((item) => (item?.entry === 'note' && item.id === noteId
    ? { ...item, body, revisedAt: new Date().toISOString() }
    : item));
  return { ...loaded, timeline: { ...loaded.timeline, entries: { ...entries, items } } };
}

/** backlog:cb348c9fcaeb — a withdrawn note leaves the cronologia. @param {any} loaded @param {string} noteId */
export function withoutNote(loaded, noteId) {
  const entries = loaded?.timeline?.entries;
  if (!entries || !Array.isArray(entries.items)) return loaded;
  // The count before the filter (review Muse #867, P2): a shape without
  // `count` starts from the list as it was, never from the filtered one.
  const before = Number(entries.count ?? entries.items.length);
  const items = entries.items.filter((item) => !(item?.entry === 'note' && item.id === noteId));
  return {
    ...loaded,
    timeline: { ...loaded.timeline, entries: { ...entries, count: Math.max(0, before - (entries.items.length - items.length)), items } },
  };
}

/** The saved Nome, Cognome and Email on the card, the header and Dettagli. @param {any} loaded @param {{firstName: string, lastName: string, email: string}} typed */
export function withContactDetails(loaded, typed) {
  const name = [typed.firstName, typed.lastName].map((part) => String(part ?? '').trim()).filter(Boolean).join(' ');
  const email = String(typed.email ?? '').trim();
  const card = loaded?.card ? { ...loaded.card, ...(name !== '' ? { name } : {}), email: email === '' ? null : email } : loaded?.card;
  const contact = loaded?.profile?.identity?.contact;
  const profile = contact
    ? { ...loaded.profile, identity: { ...loaded.profile.identity, contact: { ...contact, ...typed } } }
    : loaded?.profile;
  return { ...loaded, card, profile };
}

/** A just-created offer first among the profile's offers. @param {any} loaded @param {any} created */
export function withOpportunity(loaded, created) {
  const opportunities = loaded?.profile?.opportunities;
  if (!created || typeof created !== 'object' || typeof created.id !== 'string'
    || !opportunities || !Array.isArray(opportunities.items)) return loaded;
  const items = [created, ...opportunities.items.filter((row) => row?.id !== created.id)];
  return { ...loaded, profile: { ...loaded.profile, opportunities: { ...opportunities, available: true, items } } };
}

/**
 * The moved stage on the offer and on the quotes made for it.
 * @param {any} loaded @param {string} opportunityId @param {'pipeline' | 'core'} kind @param {string} stage
 */
export function withOfferStage(loaded, opportunityId, kind, stage) {
  const profile = loaded?.profile;
  if (!profile) return loaded;
  const own = kind === 'pipeline' ? { pipelineStage: stage } : { stage };
  const joined = kind === 'pipeline' ? { opportunityPipelineStage: stage } : { opportunityStage: stage };
  const mapItems = (section, match, change) => (section && Array.isArray(section.items)
    ? { ...section, items: section.items.map((row) => (match(row) ? { ...row, ...change } : row)) }
    : section);
  return {
    ...loaded,
    profile: {
      ...profile,
      opportunities: mapItems(profile.opportunities, (row) => row?.id === opportunityId, own),
      quotes: mapItems(profile.quotes, (row) => row?.opportunityId === opportunityId
        && (row.opportunityStage != null || row.opportunityPipelineStage != null), joined),
    },
  };
}

/** The longest note the server keeps (work `bounds.noteBody`). */
const NOTE_MAX = 1000;
const NOTE_TOO_LONG = `La nota è troppo lunga: al massimo ${NOTE_MAX} caratteri.`;

/**
 * Device dictation for the post-call voice note (voce 5036bc435465): the
 * browser's own speech recognition (voce 8f1dbd7a3c5e: the browser can
 * transcribe locally or send audio to a remote recognition service).
 * Answers null (like the probe) where
 * the browser has no recognition; otherwise a `{ stop }` handle delivering
 * said text to `hooks.onText`, recognition errors to `hooks.onError`
 * ('denied' for a refused microphone, 'unavailable' where no microphone
 * can be opened, 'service-blocked' for a refused recognition service)
 * and the end to `hooks.onEnd`.
 * @param {any} docNode @param {{ onText?: (text: string) => void, onEnd?: () => void, onError?: (kind: string) => void, probe?: boolean }} [hooks]
 */
export function defaultDeviceDictate(docNode, hooks = {}) {
  const view = docNode?.defaultView ?? null;
  const Recognition = view?.SpeechRecognition ?? view?.webkitSpeechRecognition ?? null;
  if (typeof Recognition !== 'function') return null;
  if (hooks?.probe === true) return { stop() {} };
  let instance = null;
  try {
    instance = new Recognition();
  } catch {
    return null;
  }
  instance.lang = 'it-IT';
  instance.interimResults = false;
  instance.maxAlternatives = 1;
  instance.onresult = (event) => {
    // Indexed walk (voce 5036bc435465): SpeechRecognitionResultList is an
    // indexed array-like but not iterable on every implementation
    // (historically webkit), so for...of would throw and no chunk would
    // ever reach the transcript.
    const results = event?.results ?? [];
    const count = typeof results?.length === 'number' ? results.length : 0;
    for (let index = 0; index < count; index += 1) {
      const result = results[index];
      if (result?.isFinal !== true) continue;
      const said = String(result?.[0]?.transcript ?? '').trim();
      if (said !== '') hooks?.onText?.(said);
    }
  };
  instance.onend = () => hooks?.onEnd?.();
  instance.onerror = (event) => {
    // Voce 8f1dbd7a3c5e: a refused microphone is not a silent stop — the
    // panel must say the microphone is blocked and how to go on.
    const code = typeof event?.error === 'string' ? event.error : '';
    if (code === 'not-allowed') hooks?.onError?.('denied');
    else if (code === 'service-not-allowed') hooks?.onError?.('service-blocked');
    else if (code === 'audio-capture') hooks?.onError?.('unavailable');
    hooks?.onEnd?.();
  };
  try {
    instance.start();
  } catch {
    return null;
  }
  return {
    stop() {
      try {
        instance.stop();
      } catch {
        // Already stopped: the onend already fired.
      }
    },
  };
}

/**
 * What a refused note says (backlog:82235e46e3e9 seguito, production
 * 12/11): a validation refusal names what to correct, never «Riprova più
 * tardi» — retrying the same text would be refused again. Anything else
 * keeps the write's own wording.
 * @param {unknown} error
 */
export function noteRefusalText(error) {
  const record = error !== null && typeof error === 'object' ? /** @type {any} */ (error) : {};
  const code = typeof record.code === 'string' ? record.code : '';
  const status = typeof record.status === 'number' ? record.status : null;
  if (code === 'VALIDATION_ERROR' || code === 'BO_CRM_BODY_REFUSED' || status === 400 || status === 422) {
    const said = String(record.message ?? '');
    if (/at most|between 1 and/i.test(said)) return NOTE_TOO_LONG;
    if (/control characters/i.test(said)) return 'La nota contiene caratteri non ammessi: riscrivila come testo semplice.';
    return `La nota non è stata accettata: scrivi un testo semplice, da 1 a ${NOTE_MAX} caratteri.`;
  }
  return humanWriteError(error, { failed: 'Nota non salvata. Riprova più tardi.' });
}

/**
 * What a refused custom-field value says (backlog:ed03a20360d5, verifica Mac
 * 20/11: «—» svuota, un 400 senza spiegazione no): a validation refusal
 * reads the reason the server named — retrying the same value would meet
 * the same refusal, so never «Riprova più tardi». Anything the server did
 * not name keeps the write's own wording.
 * @param {unknown} error
 */
export function fieldValueRefusalText(error) {
  const record = error !== null && typeof error === 'object' ? /** @type {any} */ (error) : {};
  const code = typeof record.code === 'string' ? record.code : '';
  const status = typeof record.status === 'number' ? record.status : null;
  if (code === 'VALIDATION_ERROR' || code === 'VALIDATION_FAILED' || status === 400 || status === 422) {
    const said = String(record.message ?? '').trim();
    if (said !== '') return said;
  }
  return humanWriteError(error, { failed: 'Campo non salvato: il server non risponde, riprova tra poco.' });
}

/**
 * What a refused «Modifica» or «Elimina» says (backlog:cb348c9fcaeb): each
 * refusal the server names reads what happened and what to do — never
 * «Riprova più tardi», which would only meet the same refusal again.
 * @param {unknown} error @param {string} failed the sentence for a failure the server did not name
 * @param {'revise' | 'withdraw'} [change] which command was refused
 */
export function noteChangeRefusalText(error, failed, change = 'revise') {
  const record = error !== null && typeof error === 'object' ? /** @type {any} */ (error) : {};
  const code = typeof record.code === 'string' ? record.code : '';
  if (code === 'WORK_NOTE_NOT_AUTHOR') return 'Solo chi ha scritto la nota può modificarla o eliminarla.';
  if (code === 'WORK_NOTE_NOT_FOUND') return 'Questa nota non c’è più: ricarica la scheda.';
  if (code === 'WORK_NOTE_WITHDRAWN') {
    return change === 'withdraw' ? 'Questa nota è già stata eliminata.' : 'Questa nota è stata eliminata: non si può più modificare.';
  }
  const status = typeof record.status === 'number' ? record.status : null;
  if (code === 'VALIDATION_ERROR' || code === 'BO_CRM_BODY_REFUSED' || status === 400 || status === 422) {
    return noteRefusalText(error);
  }
  return humanWriteError(error, { failed });
}

/**
 * How long «Elimina» waits before the withdrawal is sent: the time the
 * toast holds «Annulla» (a toast with an action stays 10 s). A withdrawal
 * on the server is final — it cannot be taken back — so «Annulla» stops
 * the request instead of reversing it (unlike the Pipeline, whose undo
 * writes the move back).
 */
export const NOTE_WITHDRAW_GRACE_MS = 10000;

/**
 * backlog:4eceae80a5ca — the withdrawals a page sent as it went away. The
 * keepalive POST of pagehide can land after the next page has already read
 * the cronologia (production 14/11: a reload right after Elimina showed the
 * note again, 2 tries out of 2). They are kept in sessionStorage — the
 * note, its customer, the space, the submission key and a deadline — so the
 * next scheda hides the note at once and, if the cronologia still lists
 * it, sends the withdrawal again with the SAME key (the server replays the
 * first one, never a second write). An entry leaves when the cronologia no
 * longer lists the note, or when its deadline passes.
 */
export const NOTE_WITHDRAWALS_STORAGE_KEY = 'accordo.bo.note-withdrawals.v1';
/** How long a stored withdrawal is kept for the next page. */
export const NOTE_WITHDRAWAL_KEEP_MS = 10 * 60 * 1000;

/** @typedef {{ spaceId: string | null, resource: string, id: string, noteId: string, idempotencyKey: string, expiresAt: number }} StoredWithdrawal */

/**
 * The stored withdrawals still in time, never a throw.
 * @param {any} storage @param {number} now
 * @returns {StoredWithdrawal[]}
 */
export function readStoredWithdrawals(storage, now) {
  let raw = null;
  try {
    raw = storage?.getItem?.(NOTE_WITHDRAWALS_STORAGE_KEY) ?? null;
  } catch {
    return [];
  }
  if (typeof raw !== 'string' || raw === '') return [];
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.filter((entry) => entry && typeof entry === 'object'
    && typeof entry.resource === 'string' && typeof entry.id === 'string'
    && typeof entry.noteId === 'string' && typeof entry.idempotencyKey === 'string'
    // The shell's own submission key shape (admin-submission.js), never
    // another string sent as a key (review Muse #883).
    && /^v1\.\d{8}\.[0-9a-f]{32}$/.test(entry.idempotencyKey)
    && (entry.spaceId === null || typeof entry.spaceId === 'string')
    && Number.isFinite(entry.expiresAt) && entry.expiresAt > now);
}

/**
 * The same withdrawal: space, record kind, customer and note (review Muse
 * #883, P3) — never the note id alone.
 * @param {{ spaceId: string | null, resource: string, id: string, noteId: string }} a
 * @param {{ spaceId: string | null, resource: string, id: string, noteId: string }} b
 */
export function sameWithdrawal(a, b) {
  return a.spaceId === b.spaceId && a.resource === b.resource && a.id === b.id && a.noteId === b.noteId;
}

/** @param {any} storage @param {StoredWithdrawal[]} list */
export function writeStoredWithdrawals(storage, list) {
  try {
    if (list.length === 0) storage?.removeItem?.(NOTE_WITHDRAWALS_STORAGE_KEY);
    else storage?.setItem?.(NOTE_WITHDRAWALS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Storage full or refused: the keepalive POST alone still goes.
  }
}

/** The owner of the «Nota eliminata · Annulla» toast, for the shell's hideScope. */
const NOTE_TOAST_SCOPE = 'scheda-nota';
/** The LLM gate codes that mean «the AI is off here», not an outage. */
const COMPOSER_AI_OFF_CODES = new Set(['LLM_SPACE_DISABLED', 'LLM_SECRET_UNAVAILABLE']);

export function createCustomerCardView(deps) {
  const { doc, mount, navigate = () => {} } = deps;
  // Every write of the card (note, Dettagli, phone, call, message, stage)
  // goes through the submission controller like every other view
  // (bindAdminMutations, #567): the raw client refuses a mutation without a
  // submission-owned Idempotency-Key before any request leaves, so in
  // production «Aggiungi nota» answered «Nota non salvata» with no request
  // at all (04/11).
  const { client, submissions } = bindAdminMutations(deps.client, deps);
  /** Dettagli saves in flight, view-wide: one PATCH per contact at a time. */
  const detailsInFlight = new Set();
  // backlog:26afd13657c5 (ritorno 1, supervisore 17/11): dopo «Salva» in
  // Modifica la conferma vive nei Dettagli, dove sta l'occhio — il solo
  // toast in basso a destra restava lontano dalla card salvata.
  /** @type {string | null} */
  let detailsSavedKey = null;
  // «Chiama» on a number just saved from the number window (Dan 11/11):
  // the call opens on the re-read card of that same customer, once.
  /** @type {{key: string, number: string} | null} */
  let pendingCallAfterSave = null;
  // The shell toast, like every sibling admin view: Aggiorna reports through
  // it, never through a bare status line. Without a shell it stays a noop.
  const toast = deps.toast ?? (() => {});
  // backlog:947260f9f036: the shell hides a toast of one owner (its scope),
  // so an «Annulla» that no longer works never stays on screen.
  const hideToast = typeof deps.hideToast === 'function' ? deps.hideToast : () => {};
  // The composer's poll-back pause (BO_SEND_PENDING): injectable so tests
  // run the wait loop without real time.
  const wait = typeof deps.wait === 'function'
    ? deps.wait
    : (ms) => new Promise((resolve) => {
      // Review rev-agent-crm-989-12ce3848de6a P2 (:596): the extraction
      // deadline below outlives a fast run — unref'd so the leftover 60s
      // never holds the loop (the race already ignored its late refusal).
      const timer = setTimeout(resolve, ms);
      if (timer && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
    });
  // The first-wave read budget (voce 4cd1bbb646d0): its own clock, so the
  // load backstop never sits among the screen's pauses above. Unref'd
  // where the host allows it, so an idle process never waits on it.
  const firstWaveWait = typeof deps.firstWaveWait === 'function'
    ? deps.firstWaveWait
    : (ms) => new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (timer && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
    });
  // Backlog c61b882bbf2a: the slow-profile clock — its own seam like the
  // first-wave budget above, so tests fire it without real time and the
  // load backstop never sits among the screen's user-facing `wait` pauses.
  // Unref'd where the host allows it, so an idle process never waits on it.
  const profileSlowWait = typeof deps.profileSlowWait === 'function'
    ? deps.profileSlowWait
    : (ms) => new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (timer && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
    });
  // Voce d525f4aa48b2: the BO-F0-04 assistant seam. Without a shell panel the
  // button toasts the ⌘K hint, like the Clienti seam in app.js.
  const onAskAi = typeof deps.onAskAi === 'function' ? deps.onAskAi : null;
  // Voce 2f2d22f2: the shell breadcrumb follows the shown customer. The hook
  // fires only when the shown name changes — the card name on a good read,
  // null when the card read fails — so a re-read of the same scheda does
  // not repaint the shell crumb. Without a shell hook nothing fires.
  const onCustomerTitle = typeof deps.onCustomerTitle === 'function' ? deps.onCustomerTitle : null;
  let lastTitle;
  let titleKnown = false;
  const resetTitle = () => {
    titleKnown = false;
    lastTitle = undefined;
  };
  /**
   * backlog:a762c28a646c: the names other views already showed (the
   * Clienti list, an offer's «Per <cliente>»): the scheda paints one at
   * once, before its own card read lands.
   * @type {{ remember: (resource: unknown, id: unknown, name: unknown) => void, get: (resource: unknown, id: unknown) => string | null } | null}
   */
  const knownNames = deps.knownNames && typeof deps.knownNames.get === 'function' ? deps.knownNames : null;
  // backlog:ab7c38cbcca5: the offer message handed over by the offer page.
  const composerHandoff = deps.composerHandoff && typeof deps.composerHandoff.take === 'function'
    ? deps.composerHandoff : null;
  /** The «Scrivi» opener of the shown scheda, set when its Azioni rapide paint. @type {null | ((card: any, navCtx: any, preferChannel?: string | null) => void)} */
  let composerOpener = null;
  /**
   * backlog:19adbbb982ef: clipboard write that never throws — false sends the
   * operator to the pill's own link. A denied clipboard stays diagnosable.
   * @param {string} text
   */
  const copyToClipboard = async (text) => {
    try {
      const clipboard = doc?.defaultView?.navigator?.clipboard
        ?? (typeof navigator !== 'undefined' ? navigator.clipboard : null);
      if (!clipboard || typeof clipboard.writeText !== 'function') return false;
      await clipboard.writeText(text);
      return true;
    } catch (error) {
      if (typeof console !== 'undefined' && typeof console.error === 'function') {
        console.error('[bo] copia negli appunti non riuscita', { name: error?.name ?? null });
      }
      return false;
    }
  };
  const emitTitle = (name) => {
    const title = typeof name === 'string' && name.trim() !== '' ? name.trim() : null;
    if (titleKnown && title === lastTitle) return;
    titleKnown = true;
    lastTitle = title;
    if (onCustomerTitle) onCustomerTitle(title);
  };
  const activeSpaceId = () => {
    const raw = typeof deps.spaceId === 'function' ? deps.spaceId() : deps.spaceId;
    return typeof raw === 'string' && raw !== '' ? raw : null;
  };
  /**
   * backlog:fe9be5f0af4a (production 13/11: after «Modifica» the focus was
   * on the page body): the cursor in the field, at the end of its text —
   * now if the field is on the page, and again once the paint that builds
   * it has landed.
   * @param {any} field
   */
  const focusAtEnd = (field) => {
    if (!field) return;
    const before = doc?.activeElement ?? null;
    const place = (deferred) => {
      if (field.isConnected === false) return;
      // Review Muse #878: the later attempt never takes the focus back from
      // a place the operator moved to in the meantime.
      const now = doc?.activeElement ?? null;
      if (deferred && now !== null && now !== field && now !== before && now !== doc?.body) return;
      if (typeof field.focus === 'function') field.focus();
      const end = String(field.value ?? '').length;
      try {
        if (typeof field.setSelectionRange === 'function') field.setSelectionRange(end, end);
      } catch {
        // An email input refuses a selection: the focus alone is enough.
      }
    };
    place(false);
    setTimeout(() => place(true), 0);
  };
  /** Whether `node` holds the focus of the page. @param {any} node */
  const hasFocus = (node) => node !== null && node !== undefined && doc?.activeElement === node;
  const el = elFor(doc); // BO-F6-02: shared element builder.
  // backlog:e381c48581fa + backlog:9790f4df7a93: the space's channel
  // state, read once per space (GET /api/connectors plus GET /api/profile,
  // the same pair Connettori reads, plus GET /api/connectors/activity, the
  // same counters Stato sync reads) and kept a minute, so «↔ sincronizzato»
  // is claimed only for a channel `channelState` calls collegato WITH a
  // first event already received (the shared `channelSynced` rule: zero or
  // unknown events never read sincronizzato). Never one of the scheda's own
  // reads: the identities paint at once and the claim lands when known.
  /** @type {{ spaceId: string, at: number, promise: Promise<{ rows: Array<any>, profile: unknown, profileRead: boolean, activity: unknown } | null> } | null} */
  let spaceChannelsRead = null;
  const readSpaceChannels = () => {
    const spaceId = activeSpaceId();
    if (spaceId === null) return Promise.resolve(null);
    if (spaceChannelsRead !== null && spaceChannelsRead.spaceId === spaceId
      && Date.now() - spaceChannelsRead.at < 60000) return spaceChannelsRead.promise;
    // A failed read is logged with its safe fields (name/code/status and
    // the space, never a message) and kept only as «unknown» (review #819
    // P2): an unread state never downgrades a line, it only claims nothing.
    const warn = (what, error) => {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn(`bo-scheda ${what} unreadable:`,
          error instanceof Error ? error.name : 'unknown',
          typeof error?.code === 'string' ? error.code : '',
          Number.isFinite(error?.status) ? error.status : '', `spaceId=${spaceId}`);
      }
    };
    const promise = Promise.all([
      readCachedProfile(client, (_label, status) => warn('profile', { code: 'PROFILE_UNREADABLE', status })),
      client.request(`/api/connectors?spaceId=${encodeURIComponent(spaceId)}`)
        .then((sync) => (Array.isArray(sync?.connectors) ? sync.connectors : []), (error) => {
          warn('channels', error);
          return null;
        }),
      client.request(`/api/connectors/activity?spaceId=${encodeURIComponent(spaceId)}`)
        .then((activity) => activity ?? null, (error) => {
          warn('activity', error);
          return null;
        }),
    ]).then(([profile, rows, activity]) => (rows === null ? null : { rows, profile, profileRead: profile !== null, activity }));
    spaceChannelsRead = { spaceId, at: Date.now(), promise };
    return promise;
  };
  // backlog:f48593bb06d4: the space AI state, from the read the Assistente
  // panel already probes (GET /api/assistant/status), decided by the same
  // gate code the panel reads to say «AI spenta» (assistantStatusCode:
  // `code`/`reason` of the answer or of its rejection). Off only for an
  // LLM gate code and never with `enabled: true`; anything else (pending,
  // failed, no code) is «unknown», Genera stays and the draft POST still
  // meets the gate. A settled answer is kept a minute per space; a draft
  // the gate refused updates it, so a reopen paints off at once.
  /** @type {{ spaceId: string, at: number, promise: Promise<string|null>, settled: boolean|null } | null} */
  let spaceAiRead = null;
  // `opening`: a new composer opening reuses only a settled answer — a
  // pending (504) or failed read was «unknown» for its own opening and is
  // asked again, never a minute of «unknown» while the worker catches up.
  // The AI row of the same opening reuses the read in flight.
  const readSpaceAi = (spaceId, { opening = false } = {}) => {
    if (spaceAiRead !== null && spaceAiRead.spaceId === spaceId
      && Date.now() - spaceAiRead.at < 60000
      && !(opening && spaceAiRead.settled === false)) return spaceAiRead.promise;
    /** @type {{ spaceId: string, at: number, promise: Promise<string|null>, settled: boolean|null }} */
    const entry = { spaceId, at: Date.now(), promise: Promise.resolve(null), settled: null };
    entry.promise = Promise.resolve()
      .then(() => client.request(ASSISTANT_STATUS_PATH))
      .then((status) => {
        const code = assistantStatusCode(status);
        // Settled: the gate said on or off. A 200 with neither (an
        // unknown shape) is asked again at the next opening.
        entry.settled = status?.enabled === true || status?.freeQuestions === 'enabled' || COMPOSER_AI_OFF_CODES.has(code);
        return status?.enabled !== true && COMPOSER_AI_OFF_CODES.has(code) ? code : null;
      }, (error) => {
        // A gate refusal (403/503 with the LLM code) is a settled «off».
        const code = assistantStatusCode(error);
        if (COMPOSER_AI_OFF_CODES.has(code)) {
          entry.settled = true;
          return code;
        }
        entry.settled = false;
        // A handled «unknown»: one info line with the safe fields, never an error.
        if (typeof console !== 'undefined' && typeof console.info === 'function') {
          console.info('bo-scheda ai state unreadable:', typeof error?.code === 'string' ? error.code : '',
            Number.isFinite(error?.status) ? error.status : '', `spaceId=${spaceId}`);
        }
        return null;
      });
    spaceAiRead = entry;
    return entry.promise;
  };
  const rememberSpaceAiOff = (spaceId, code) => {
    if (typeof spaceId === 'string' && COMPOSER_AI_OFF_CODES.has(code)) {
      spaceAiRead = { spaceId, at: Date.now(), promise: Promise.resolve(code), settled: true };
    }
  };
  // The session role: only the titolare is sent to Spazi e accessi, the
  // others are told who turns the AI on (the Assistente idiom, 1968c3320cd3).
  const readRole = typeof deps.role === 'function' ? deps.role : () => null;
  // Azioni rapide: the prototype's stroke icon above the label, drawn as a
  // real SVG element. A CSS data: mask is blocked by the host CSP
  // (default-src 'self'), so the icons of #627 never painted in production.
  const tile = (label, icon) => {
    const node = el('button', 'bo-scheda-tile');
    node.appendChild(uiIcon(doc, icon));
    node.appendChild(el('span', undefined, label));
    return node;
  };
  const link = (href, text, action) => {
    const node = el('a', undefined, text);
    node.setAttribute('href', href);
    if (action) node.setAttribute('data-action', action);
    return node;
  };

  let channelFilter = 'all';
  // The note writer picked under «Note» (Dan 06/11). Kept with the channel
  // filter through a re-read of the same scheda, reset on a new one.
  let noteAuthorFilter = null;
  // backlog:d77f434ba40c: the recap's «Vedi in cronologia» link resets the
  // timeline filter before scrolling — an active channel chip would hide
  // the past bookings the vista advertises. Re-assigned on every
  // timeline paint, so it always redraws the list on screen.
  let resetTimelineFilter = null;
  // How far the conversation is opened (Mostra precedenti). Kept with the
  // channel filter when the same scheda re-reads itself, reset on a new one.
  let timelineShown = TIMELINE_PAGE;
  // The scheda on screen, so a re-read of the same customer (after Invia,
  // a note, an edit) redraws in place instead of blanking the page.
  // Voce 8ce25b0f445f: every Scrivi press opens a new composer generation.
  // A slow first load never paints over (or crashes on) a newer opening:
  // stale callbacks return without touching the panel.
  let composerGeneration = 0;
  // Composer drafts by customer (Gmail habit, never lose text): ✕ and Esc
  // close the window, the typed text and subject stay here and come back
  // when the composer reopens on the same customer. Cleared only by a send
  // the server accepted. In memory: a reload still drops them, like any
  // unsent form. backlog:d998cf15f011: this state lives with the view, not
  // with one painted scheda — declared inside the quick actions it was born
  // again at every re-read, so a draft was lost on the way back from
  // another screen or after any save that re-reads the card.
  const composerDrafts = new Map();
  /** backlog:7fa422415232: minted offer links by quote, so a second «Invia offerta» press on the scheda reuses the same URL the server keeps. */
  const schedaShareLinks = new Map();
  // AI drafts still queued on the pilot (504 BO_DRAFT_PENDING), keyed by
  // space, customer, channel and words → requestId (review #664): a close
  // and reopen of the composer reads the same request back, never a new POST.
  /** @type {Map<string, string>} */
  const composerAiPending = new Map();
  // The idempotency key of a send whose outcome is not yet known, keyed by
  // the message itself (draft, channel, connection, subject, trimmed text). A re-tap of the same message reuses it, so
  // the server finds its own request instead of mailing twice (production
  // 06/11: the worker sent at +2.5 min while the panel said «non inviato»).
  // A changed text, subject or channel is a new message with a new key; a
  // definitive answer (sent, refused, failed) drops the key.
  const composerSendKeys = new Map();
  let shownKey = null;
  /** The card the on-screen «Riprova» buttons re-read (backlog:3a9bee845cc4). */
  let retryTarget = null;
  /** The router left the scheda and cleared the mount (backlog:947260f9f036). */
  let offScreen = false;
  let shownSides = [];
  // Review #612: what the person was typing in the scheda on screen (a note,
  // the open Dettagli form, a phone number) when a re-read swaps it. The new
  // scheda is built with it, so an Invia elsewhere never wipes their text.
  let pendingDrafts = null;
  // Review #612 round 5: what was being typed when a re-read of the same
  // scheda failed. The error panel replaces the scheda, so the typing is
  // kept here and handed to the next scheda that loads for this customer.
  let retainedDrafts = null;

  function readDrafts(root) {
    if (!root || typeof root.querySelector !== 'function') return null;
    const drafts = {};
    const note = root.querySelector('[name="noteBody"]');
    if (note && typeof note.value === 'string' && note.value !== '') drafts.note = note.value;
    if (hasFocus(note)) drafts.noteFocused = true;
    // backlog:cb348c9fcaeb: what is typed in an open «Modifica».
    const noteEdit = root.querySelector('[name="noteEditBody"]');
    if (noteEdit && typeof noteEdit.value === 'string') {
      drafts.noteEdit = { noteId: noteEdit.getAttribute('data-note-id'), value: noteEdit.value, focused: hasFocus(noteEdit) };
    }
    if (root.querySelector('button[data-action="save-details"]')) {
      // Review #612 round 3: only the fields the person changed travel to
      // the new scheda. An untouched field takes the freshly read value, so a
      // later Salva never writes back what another operator just changed.
      drafts.details = {};
      for (const name of ['firstName', 'lastName', 'email']) {
        const input = root.querySelector(`input[name="${name}"]`);
        if (input && typeof input.value === 'string' && input.value !== input.getAttribute('data-initial')) {
          drafts.details[name] = input.value;
        }
        // backlog:fe9be5f0af4a: the field the cursor was in keeps it.
        if (hasFocus(input)) drafts.detailsFocus = name;
      }
    }
    // Review Muse #835 (P2): a custom field being edited, or a field being
    // added, keeps its typing through a repaint — the sections of a first
    // read now land one by one, so the editor can be open while the rest
    // arrives.
    const editing = root.querySelector('.bo-campo-editing');
    if (editing) {
      const key = editing.getAttribute('data-editing-field');
      const control = typeof editing.querySelector === 'function'
        ? editing.querySelector(`[data-field-key="${key}"]`) : null;
      drafts.field = { key, value: String(control?.value ?? '') };
    }
    const adding = root.querySelector('.bo-campo-add');
    if (adding) {
      drafts.fieldAdd = {};
      for (const name of ['nuovo-campo-label', 'nuovo-campo-tipo', 'nuovo-campo-opzioni']) {
        const input = adding.querySelector(`[name="${name}"]`);
        if (input && typeof input.value === 'string') drafts.fieldAdd[name] = input.value;
      }
    }
    // Voce 5036bc435465 (design check 15/11): the open dictation panel is
    // typing in progress like «Scrivi una nota» — a section landing while
    // the panel is open repaints the scheda, and the panel must stay open
    // with the same dictated text and draft. The draftWrap carries which
    // text the draft was structured from (data-structured-for, read through
    // the class selector: the fake-DOM querySelector only answers
    // tag[attr="value"] and .class).
    const keptVoiceText = root.querySelector('[name="voiceNoteText"]');
    if (keptVoiceText) {
      const keptVoice = { open: true, text: String(keptVoiceText.value ?? '') };
      const keptRiassunto = root.querySelector('[name="voiceRiassunto"]');
      if (keptRiassunto) keptVoice.riassunto = String(keptRiassunto.value ?? '');
      const keptDecisioni = root.querySelector('[name="voiceDecisioni"]');
      if (keptDecisioni) keptVoice.decisioni = String(keptDecisioni.value ?? '');
      const keptPassi = root.querySelector('[name="voiceProssimiPassi"]');
      if (keptPassi) keptVoice.prossimiPassi = String(keptPassi.value ?? '');
      const keptDraftWrap = root.querySelector('.bo-scheda-voice-draft');
      const keptStructuredFor = typeof keptDraftWrap?.getAttribute === 'function'
        ? keptDraftWrap.getAttribute('data-structured-for') : null;
      if (typeof keptStructuredFor === 'string') keptVoice.structuredFor = keptStructuredFor;
      // Review #1065 (P2): the draft opened by «Scrivi tu» or by the AI-off
      // answer stays open through a repaint, empty fields included.
      if (typeof keptDraftWrap?.getAttribute === 'function' && keptDraftWrap.getAttribute('hidden') === null) {
        keptVoice.draftShown = true;
      }
      drafts.voice = keptVoice;
    }
    return Object.keys(drafts).length > 0 ? drafts : null;
  }

  // Voce 908f2eb9bbfb: one slow or failing read must never fail the whole
  // scheda. Every read settles on its own: the card stays the identity
  // source (without it there is no name to show), while every other read
  // feeds only its own section and carries its own failure there. A 404
  // keeps meaning "not composed here" (null, section hidden or empty as
  // before); any other failure is kept beside the value so the section
  // can name it instead of failing the card.
  // Voce 908f2eb9bbfb, review round 2: the work arrives as a thunk, so a
  // synchronously-throwing read settles like a rejection instead of escaping
  // while the Promise.all array is still being built.
  const settle = (thunk) => Promise.resolve().then(
    typeof thunk === 'function' ? thunk : () => thunk,
  ).then(
    (value) => ({ value, error: null }),
    (error) => ({ value: null, error }),
  );
  const nullOn404 = (settled) => (settled.error && isNotComposedFailure(settled.error)
    ? { value: null, error: null }
    : settled);

  // backlog:2a214b66fe12: the reads one write can re-read alone. `load`
  // uses the same three, so a section re-read is exactly the full read's.
  const PART_READS = Object.freeze({
    card: (encoded) => settle(() => client.request(`/api/customer-hub/card/${encoded}`)),
    timeline: (encoded) => settle(() => client.request(`/api/customer-hub/timeline/${encoded}`)),
    profile: (encoded) => settle(() => client.request(`/api/customer-data/profile/${encoded}`)),
  });

  /** Every read of the scheda, none landed yet (backlog:1a96094db71d). */
  const PART_NAMES_PENDING = () => new Set(['card', 'timeline', 'profile', 'enrichment', 'calls', 'fieldDefs', 'fieldValues', 'pipelines', 'services']);

  /**
   * The scheda's reads in two waves. backlog:1a96094db71d: with `onPart`
   * the caller hears each read as it lands (production 12/11: the card
   * answered in 5.4 s, the cronologia in 7 s, and the scheda waited for
   * the slowest before painting anything), so a section fills the moment
   * its own read is back. Voce 4cd1bbb646d0 (production 13/11: ~11 reads
   * in parallel at open, card and timeline queued behind them — alone they
   * answer in 466 ms and 281 ms, at open the name took 4-6 s): the first
   * wave is card and timeline alone, and the second wave starts after the
   * first of the two paints (or a small budget), so the name and the
   * cronologia never wait behind the secondary reads. No pool limit is
   * raised — the server keeps its single
   * reader; the client simply stops crowding it. The final answer is the
   * same shape as before.
   * @param {string} resource @param {string} id
   * @param {((loaded: any, pending: Set<string>) => void) | null} [onPart]
   */
  async function load(resource, id, onPart = null) {
    const encoded = `${encodeURIComponent(resource)}/${encodeURIComponent(id)}`;
    const spaceId = activeSpaceId();
    const loaded = {
      card: null, cardError: null, timeline: null, timelineError: null,
      profile: null, profileError: null, companyProfile: null,
      enrichment: null, enrichmentError: null,
      calls: null, callsError: null, fieldDefs: null, fieldDefsError: null,
      fieldValues: null, fieldValuesError: null, pipelines: [],
      services: null, servicesError: null,
    };
    const pending = PART_NAMES_PENDING();
    // Voce 908f2eb9bbfb, review round 2: a 404/NOT_FOUND is not a failure to
    // retry — the package is not composed for this reader, so the read stays
    // null and the section keeps its honest not-composed state. Only a
    // non-404 failure names the retry error on the section. The card is the
    // identity source: its failure is the scheda's.
    const take = (part, settledRead, notComposedIsNull = true) => {
      const settled = notComposedIsNull ? nullOn404(settledRead) : settledRead;
      if (part === 'pipelines') {
        loaded.pipelines = Array.isArray(settled.value?.pipelines) ? settled.value.pipelines : [];
      } else {
        loaded[part] = settled.value;
        loaded[`${part}Error`] = settled.error;
      }
      pending.delete(part);
      if (typeof onPart === 'function') onPart({ ...loaded }, new Set(pending));
    };
    // Voce 4cd1bbb646d0, review rev-agent-crm-865-10914b18 (P1): a hung
    // first-wave read must not starve the second wave. Promise.all over the
    // two first-wave reads never resolves when one of them never settles
    // (settle only converts rejections), so every secondary read behind it
    // never even starts. The second wave starts after the first progressive
    // paint (one of card/timeline landed) or after a small budget,
    // whichever comes first — a hung card can delay the name, never the
    // cronologia and the sections behind it. No pool limit is raised.
    const FIRST_WAVE_BUDGET_MS = 3000;
    let wave2go;
    const wave2gate = new Promise((resolve) => { wave2go = resolve; });
    // The budget is a backstop only, on its own clock (deps.firstWaveWait,
    // injectable so tests run it without real time). Never the shared
    // deps.wait: that one is the screen's user-facing pauses (send
    // read-back, the note Annulla window of #867), and a load backstop
    // parked there showed up as a pending pause on every scheda.
    void firstWaveWait(FIRST_WAVE_BUDGET_MS).then(wave2go, wave2go);
    const firstTake = (part, settledRead, notComposedIsNull = true) => {
      take(part, settledRead, notComposedIsNull);
      wave2go();
    };
    // Voce 4cd1bbb646d0: first wave — card and timeline alone. The two
    // takes paint the name and the cronologia through onPart before any
    // secondary read even starts, so a slow profile can never hold them
    // (or queue behind them on the server's single reader).
    const wave1 = Promise.all([
      PART_READS.card(encoded).then((read) => firstTake('card', read, false)),
      PART_READS.timeline(encoded).then((read) => firstTake('timeline', read)),
    ]);
    // backlog:a060a4aa65b6 (pilota 14/11: «Carico offerte e cambi di
    // stato…» for 3,0-4,1 s from «Per <cliente>»): the team roster needs
    // nothing, so it leaves as soon as the first wave is done (or its
    // budget ends), ahead of the profile and without waiting for it.
    // Review Muse #887 (P1): never beside card and timeline, which keep
    // the first wave to themselves. The profile's own paint reuses it
    // (rosterRead).
    // Voce 4970ba6a2e96 (review Muse giro 2 di #887, P3): the remembered
    // source offer is only a guess — reading its history here and the
    // shown offer's at the profile paint read the audit twice whenever
    // they differed. The profile names the shown offer, so its history is
    // read once at its paint (the cronologia and «Storia stati» paints
    // share the same in-flight read); the remembered offer is never read
    // ahead.
    if (typeof onPart === 'function') {
      void wave2gate.then(() => {
        void readRoster();
      // A client that throws at once fails the card on its own read; this
      // early start never adds a second, unhandled failure.
      }).catch(() => {});
    }
    // Voce 4cd1bbb646d0: second wave — everything else, after the first
    // paint of card/timeline (or the budget). take() never throws (settle
    // catches), so this await always runs: a failed card still reads the
    // sections behind it, exactly like the single wave did before.
    const wave2 = wave2gate.then(() => Promise.all([
      PART_READS.profile(encoded).then((read) => {
        take('profile', read);
        return read;
      }).then((read) => {
        // Voce 4ec1fe6d (merge con main 19/11): il link alle offerte
        // dell'azienda si dipinge solo se l'azienda ha offerte — la
        // lettura segue il profilo e solo per una scheda persona senza
        // offerte proprie. Fallisce chiusa (null): nessun link, mai un
        // riquadro fantasma (voce 4cfa30c164ca).
        const person = nullOn404(read).value;
        const company = person?.identity?.company;
        const companyId = typeof company?.id === 'string' && company.id !== '' ? company.id : null;
        if (resource !== 'contact' || read.error || commercialFirst(person) !== null || companyId === null) {
          take('companyProfile', { value: null, error: null });
          return;
        }
        return settle(() => client.request(`/api/customer-data/profile/company/${encodeURIComponent(companyId)}`))
          .then((companyRead) => take('companyProfile', companyRead));
      }),
      // The enrichment read lives in the same package as the profile, so it
      // shares its fate — but an older server that does not serve the route
      // yet answers 404, and the scheda must stay honest about the section
      // instead of failing the whole card.
      settle(() => client.request(`/api/customer-data/enriched/${encoded}`)).then((read) => take('enrichment', read)),
      // Without intelligence composed (honest 404) or without a space the
      // calls read stays unavailable — never a failed card.
      (spaceId === null
        ? Promise.resolve({ value: null, error: null })
        : settle(() => client.request(`/api/call-intelligence/calls/${encoded}?spaceId=${encodeURIComponent(spaceId)}`)))
        .then((read) => take('calls', read)),
      // Custom fields (backlog:434cc39a): the space-wide definitions with
      // this customer's values. An older server without the routes answers
      // 404, and the section hides instead of failing the card.
      settle(() => fetchFieldDefs(client)).then((read) => take('fieldDefs', read)),
      settle(() => fetchFieldValues(client, resource, id)).then((read) => take('fieldValues', read)),
      // Backlog a551982c06eb: the composed pipelines name the offer's stage
      // exactly like the Pipeline board (the shell shares one schema read).
      // Without them the offer line falls back to the core stage.
      settle(() => client.request('/api/schema')).then((read) => take('pipelines', read, false)),
      // backlog:0d68c387: the listino names the booked service — the same
      // bookable list the «Nuovo appuntamento» menu reads, so the scheda
      // and the menu never disagree. A failed read keeps the slug words
      // (the screen it replaces), never a failed scheda.
      // Review rev-agent-crm-889-4db30273 (P2): a non-404 failure is
      // diagnosable — one warn line with the cause only (name/code/status
      // and the space, never a payload), mirroring the calendario's
      // «bo-calendario services unreadable». A 404 stays silent: it only
      // means an older server without the listino.
      settle(() => readBookingServices(client)).then((read) => {
        if (read.error && !isNotComposedFailure(read.error)
          && typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(
            'bo-scheda services unreadable:',
            read.error instanceof Error ? read.error.name : (read.error?.code ?? 'unknown'),
            `status=${typeof read.error?.status === 'number' ? read.error.status : 'none'}`,
            `spaceId=${spaceId ?? 'none'}`,
          );
        }
        take('services', read);
      }),
    ]));
    await Promise.all([wave1, wave2]);
    return { ...loaded };
  }


  /**
   * Review Muse #1107 (P2): the archive / restore / delete write in flight,
   * per contact, held by the view — every repaint (paintPartial,
   * buildAndShow) builds new buttons, so the guard cannot live on a node.
   * While a write flies all three actions paint disabled and a second
   * click sends nothing.
   * @type {Map<string, { action: string, key: string }>}
   */
  const contactWrites = new Map();

  function header(panel, card, resource, id, profile = null) {
    // BO-F6-09 fetta 2a: ghost back button, avatar with initials, H1 name
    // and the stato pill. The meta line (città · provenienza · referente) is
    // NOT rendered: no record holds it yet (the contact record has no city,
    // nothing names a referente), so the header shows the company instead —
    // never an invented meta. Fetta C3 (backlog:f84626a0) renders it now:
    // the origin is the earliest-observed identity the card reports; city
    // and referente have no record yet, so those segments are left out.
    // Voce 714433c2 (correction liveprobe-20261113, riga 2026-11-07.md:73):
    // the Cliente/Contatto pill stays a derived indicator (customer-status.js,
    // shared with the list: the two views cannot disagree), never a menu —
    // but it now carries its Italian reason as a tooltip, so the derivation
    // is observable where the verifier looked for the menu.
    void resource;
    void id;
    const back = el('button', 'bo-scheda-back', '← Clienti');
    back.setAttribute('type', 'button');
    back.setAttribute('data-action', 'back-to-clienti');
    back.addEventListener('click', () => navigate('#/customer-data'));
    panel.appendChild(back);
    const head = el('div', 'bo-scheda-head');
    const avatar = el('span', 'bo-scheda-avatar', customerInitials(card?.name));
    avatar.setAttribute('aria-hidden', 'true');
    head.appendChild(avatar);
    const titles = el('div', 'bo-scheda-titles');
    titles.appendChild(el('h1', 'bo-scheda-name', card?.name ?? 'Scheda cliente'));
    const meta = el('div', 'bo-scheda-meta');
    const badge = el('span', 'bo-scheda-badge', statusLabel(card?.status?.value));
    const badgeReason = statusMicrocopy(card, profile);
    if (badgeReason !== null) badge.setAttribute('title', badgeReason);
    meta.appendChild(badge);
    // C3, as the prototype reads it: `<città> · via <canale> · la segue
    // <referente>`. Only what a record holds is shown: a missing segment is
    // left out, never written as `Da raccogliere` three times in a row
    // (that amber word belongs to the profile fields below). With no segment
    // at all the line keeps the company, as before C3. Only a system the
    // prototype names reads as its Italian label; every segment is text.
    const headline = card?.headline ?? null;
    const city = headline?.city?.available === true
      && typeof headline.city.value === 'string' && headline.city.value !== ''
      ? headline.city.value : null;
    const originSystem = headline?.origin?.available === true
      ? String(headline.origin.system ?? '').toLowerCase() : '';
    const origin = ownLabel(CHANNEL_LABELS, originSystem) ?? null;
    const follow = headline?.assignee?.available === true
      && typeof headline.assignee.value === 'string' && headline.assignee.value !== ''
      ? headline.assignee.value : null;
    const segments = [city, origin === null ? null : `via ${origin}`, follow === null ? null : `la segue ${follow}`]
      .filter((segment) => segment !== null);
    if (segments.length > 0) meta.appendChild(el('span', 'bo-scheda-sub', segments.join(' · ')));
    else if (shownCompanyName(card)) meta.appendChild(el('span', 'bo-scheda-sub', shownCompanyName(card)));
    titles.appendChild(meta);
    head.appendChild(titles);
    if (resource === 'contact' && typeof id === 'string' && id !== '') head.appendChild(contactTools(card, id));
    panel.appendChild(head);
  }

  /**
   * Voce 91c92940274c (Dan 19/11: «sui contatti non c'è la possibilità di
   * archiviare/cancellare quelli che non voglio»). Two quiet buttons in the
   * scheda head, never a menu to hunt for:
   * - «Archivia» is one click: the contact leaves lists and counts (it is
   *   found again under «Archiviati»), the toast keeps «Annulla» to bring
   *   it back, and the screen goes back to Clienti;
   * - «Elimina» is final, so it asks on the spot (never a native dialog)
   *   and says what stays: the audit trace. A contact with offers can only
   *   be archived: the server says so (409) and the strip offers Archivia.
   * An archived contact opened again shows a strip with «Ripristina».
   * @param {any} card @param {string} id
   */
  function contactTools(card, id) {
    const tools = el('div', 'bo-scheda-head-tools');
    const path = `/api/contacts/${encodeURIComponent(id)}`;
    const name = typeof card?.name === 'string' && card.name.trim() !== '' ? card.name.trim() : 'questo contatto';
    const button = (label, action, cls = 'ui-btn ui-btn-secondary') => {
      const node = el('button', cls, label);
      node.setAttribute('type', 'button');
      node.setAttribute('data-action', action);
      return node;
    };
    const say = el('p', 'bo-scheda-tools-note');
    // aria-live, not role=status: the scheda keeps one status line per
    // section, read by position; this note speaks only after a refusal.
    say.setAttribute('aria-live', 'polite');
    say.setAttribute('hidden', '');
    const tell = (text) => {
      say.textContent = text;
      if (text === '') say.setAttribute('hidden', '');
      else say.removeAttribute('hidden');
    };
    const refusal = (error, failed, action) => {
      // Only the named service verdict selects special wording. A bare
      // 409/503 keeps its actual cause and the shared failure handling.
      const code = String(error?.code ?? error?.body?.error?.code ?? '');
      if (code === 'CONTACT_HAS_OPPORTUNITIES') {
        logWriteFailure(error);
        return 'Questo contatto ha offerte collegate: si può archiviare, non eliminare.';
      }
      if (code === 'CONTACT_SERVICE_UNAVAILABLE') {
        logWriteFailure(error);
        const subject = { archive: 'Archiviazione non ancora attiva', restore: 'Ripristino non ancora attivo', delete: 'Eliminazione non ancora attiva' }[action];
        return `${subject} su questo rilascio: riprova dopo l’aggiornamento.`;
      }
      return humanWriteError(error, { failed });
    };
    /** @type {any[]} */
    const actionNodes = [];
    const busy = (node, on) => {
      for (const each of actionNodes) {
        if (on) each.setAttribute('disabled', '');
        else each.removeAttribute('disabled');
      }
      if (on) node.setAttribute('aria-busy', 'true');
      else node.removeAttribute('aria-busy');
    };
    /**
     * One write at a time per contact, across repaints.
     * @param {string} action @param {(key: string) => Promise<any>} send
     */
    const write = async (action, send) => {
      // A write already in flight for this contact (from this paint or an
      // earlier one): never a second request.
      if (contactWrites.has(id)) return { skipped: true };
      const entry = { action, key: submissions.issueKey() };
      contactWrites.set(id, entry);
      try {
        await send(entry.key);
        return { ok: true };
      } catch (error) {
        return { error };
      } finally {
        if (contactWrites.get(id) === entry) contactWrites.delete(id);
      }
    };
    const restore = (key) => client.request(`${path}/restore`, { method: 'POST', idempotencyKey: key, body: JSON.stringify({}) });
    const archivedAt = typeof card?.archivedAt === 'string' && card.archivedAt !== '' ? card.archivedAt : null;
    if (archivedAt !== null) {
      tools.setAttribute('data-archived', 'true');
      tools.appendChild(el('span', 'bo-scheda-archived-pill', 'Archiviato'));
      const back = button('Ripristina', 'contact-restore', 'ui-btn ui-btn-primary');
      actionNodes.push(back);
      back.addEventListener('click', async () => {
        busy(back, true);
        const result = await write('restore', restore);
        if (result.skipped) return;
        if (result.error) {
          busy(back, false);
          tell(refusal(result.error, 'Contatto non ripristinato. Riprova più tardi.', 'restore'));
          return;
        }
        toast('Contatto ripristinato');
        await renderCard('contact', id);
      });
      tools.appendChild(back);
      if (contactWrites.has(id)) busy(back, true);
      tools.appendChild(say);
      return tools;
    }
    const archive = button('Archivia', 'contact-archive');
    archive.setAttribute('title', 'Toglilo da liste e conteggi: lo ritrovi in «Archiviati»');
    const drop = button('Elimina', 'contact-delete', 'ui-btn ui-btn-secondary bo-scheda-danger');
    drop.setAttribute('title', 'Eliminalo per sempre');
    const doArchive = async () => {
      busy(archive, true);
      tell('');
      const result = await write('archive', (key) => client.request(`${path}/archive`, { method: 'POST', idempotencyKey: key, body: JSON.stringify({}) }));
      if (result.skipped) return;
      if (result.error) {
        busy(archive, false);
        tell(refusal(result.error, 'Contatto non archiviato. Riprova più tardi.', 'archive'));
        return;
      }
      toast(`${name} archiviato`, false, {
        action: {
          label: 'Annulla',
          run: async () => {
            const undo = await write('restore', restore);
            if (undo.skipped) return;
            if (undo.error) {
              toast(refusal(undo.error, 'Contatto non ripristinato: lo trovi in «Archiviati».', 'restore'), true);
              return;
            }
            toast('Contatto ripristinato');
            navigate(`#/customer-card/contact/${encodeURIComponent(id)}`);
          },
        },
      });
      navigate('#/customer-data');
    };
    archive.addEventListener('click', doArchive);
    const confirmRow = el('div', 'bo-scheda-confirm');
    confirmRow.setAttribute('hidden', '');
    confirmRow.setAttribute('data-confirm', 'contact-delete');
    confirmRow.appendChild(el('span', undefined, `Eliminare ${name} per sempre? Spariscono scheda e dati; resta solo la traccia di chi l’ha fatto.`));
    const sure = button('Elimina per sempre', 'contact-delete-confirm', 'ui-btn ui-btn-danger');
    const keep = button('Annulla', 'contact-delete-cancel');
    confirmRow.appendChild(sure);
    confirmRow.appendChild(keep);
    drop.addEventListener('click', () => {
      tell('');
      confirmRow.removeAttribute('hidden');
      drop.setAttribute('hidden', '');
    });
    keep.addEventListener('click', () => {
      confirmRow.setAttribute('hidden', '');
      drop.removeAttribute('hidden');
    });
    sure.addEventListener('click', async () => {
      busy(sure, true);
      const result = await write('delete', (key) => client.request(path, { method: 'DELETE', idempotencyKey: key, body: JSON.stringify({}) }));
      if (result.skipped) return;
      if (result.error) {
        busy(sure, false);
        confirmRow.setAttribute('hidden', '');
        drop.removeAttribute('hidden');
        tell(refusal(result.error, 'Contatto non eliminato. Riprova più tardi.', 'delete'));
        return;
      }
      toast(`${name} eliminato`);
      navigate('#/customer-data');
    });
    actionNodes.push(archive, drop, sure);
    tools.appendChild(archive);
    tools.appendChild(drop);
    tools.appendChild(confirmRow);
    tools.appendChild(say);
    // A write still in flight from an earlier paint keeps every action off.
    if (contactWrites.has(id)) busy(archive, true);
    return tools;
  }

  /**
   * Voce 714433c2: the customer the creation flows start with. Only a
   * named contact/company record qualifies — anything else navigates
   * unpicked instead of inventing a customer.
   */
  function customerPickFor(navCtx, card) {
    const resource = navCtx?.resource;
    const id = navCtx?.id;
    const name = typeof card?.name === 'string' ? card.name.trim() : '';
    if ((resource !== 'contact' && resource !== 'company')) return null;
    if (typeof id !== 'string' || id === '' || name === '') return null;
    // The offer form files under a company: a company pick is its own
    // company, a contact pick rides the linked one (null when the scheda
    // knows none — the offer form then says so honestly).
    // Review #654: a contact typed without Azienda shows no company (the
    // card API names none for its «no company» placeholder). Its offer is
    // still filed under the contact's own placeholder — the one id the core
    // accepts beside this contact, shared with no other customer — and the
    // offer form reads the person's name, never «Senza azienda».
    const shown = shownCompanyName(card);
    const companyId = shown !== null && typeof card?.company?.id === 'string' && card.company.id !== ''
      ? card.company.id : null;
    const ownCompanyId = typeof navCtx?.contactCompanyId === 'string' && navCtx.contactCompanyId !== ''
      ? navCtx.contactCompanyId : null;
    const company = resource === 'company'
      ? { id, name }
      : (companyId !== null
        ? { id: companyId, name: shown }
        : (shown === null && ownCompanyId !== null ? { id: ownCompanyId, name } : null));
    return { resource, id, name, company };
  }

  /**
   * The channels the «Scrivi» composer offers (backlog:e9b4fc2f): Email
   * through the linked Gmail, WhatsApp, Instagram, Messenger, SMS — the
   * same five the server route accepts, so the screen can never offer one
   * the send refuses. `facebook` is the Messenger connection channel, like
   * the scheda labels it; every row is text, never a raw channel key.
   * @param {any} card the frozen card from `read-customer-card`
   * @param {unknown} connections the sync-state entries (`GET /api/connectors`), or null before they load
   * @param {unknown} profile the space-profile answer (`GET /api/profile`, served by
   *   the pilot), or null when unreadable — its linked Gmail mailbox also
   *   connects Email (backlog:a935af6a6d19)
   */
  function composerChannelsFor(card, connections, profile) {
    /** A `profile:` handle (any case) is a pilot key, never an account or a route. */
    const isProfileKey = (value) => typeof value === 'string' && value.trim().toLowerCase().startsWith('profile:');
    /** The pilot's profile mailbox merged as a connection row: never a route. */
    const isSyntheticRow = (entry) => entry?.source === 'profile' || isProfileKey(entry?.connectionKey);
    const list = Array.isArray(connections) ? connections : [];
    // Voce a935af6a6d19: the profile Google link counts for Email. The
    // Connettori screen links channel connections (one row per account),
    // while Profilo links the operator's Gmail mailbox — without this the
    // composer says «non collegato» on a space whose mailbox is linked.
    // A revoked, errored or unreadable link changes nothing: only a
    // `connected` Gmail item with a mailbox connects the channel.
    const items = Array.isArray(profile?.connections?.items) && profile.connections.available === true
      ? profile.connections.items
      : [];
    const gmail = items.find((item) => item?.connector === 'gmail' && item?.status === 'connected'
      && typeof item?.account === 'string' && item.account.trim() !== '') ?? null;
    const gmailSender = gmail !== null ? gmail.account.trim() : null;
    const socials = Array.isArray(card?.socials) ? card.socials : [];
    const handleFor = (system) => {
      const found = socials.find((row) => String(row?.system ?? '').toLowerCase() === system
        && typeof row?.handle === 'string' && row.handle.trim() !== '');
      return found ? found.handle.trim() : null;
    };
    const phone = card?.phone?.available === true
      && typeof card.phone.value === 'string' && card.phone.value.trim() !== ''
      ? card.phone.value.trim() : null;
    const recipientFor = (channel) => {
      if (channel === 'email') {
        return typeof card?.email === 'string' && card.email.trim() !== '' ? card.email.trim() : null;
      }
      if (channel === 'whatsapp' || channel === 'sms') return phone;
      return handleFor(channel === 'instagram' ? 'instagram' : 'facebook');
    };
    return COMPOSER_CHANNEL_ORDER.map((channel) => {
      const recipient = recipientFor(channel);
      // A real channel connection is preferred over the pilot's synthetic
      // profile row, whatever their order (review #648, giro 2): the real
      // row's key is a route readSyncState knows and its account is the
      // mailbox that route sends from, so «Da» and the route agree. The
      // synthetic row only stands in when it is the sole active one.
      const active = matchConnections(channel, list).filter((entry) => entry.status === 'active');
      const live = active.find((entry) => !isSyntheticRow(entry)) ?? active[0] ?? null;
      // The channel connection wins (it carries the connectionKey the send
      // queues on); the profile Gmail mailbox only fills the gap, with no
      // key — the server still needs its own email connection to send.
      const gmailLinked = channel === 'email' && live === null && gmailSender !== null;
      // Voce eaa84ccafc53: the pilot now merges the profile mailbox into the
      // connections as an active email row (`profile:gmail`). Its account is
      // the mailbox the «Da» row names; without one the profile Gmail still
      // fills it. A connection key is never a sender: a `profile:` handle
      // (any case) or the row's own key posing as an account counts as
      // missing.
      const liveAccount = channel === 'email' && live !== null && typeof live.account === 'string'
        && live.account.trim() !== '' && !isProfileKey(live.account)
        && live.account.trim() !== String(live.connectionKey ?? '').trim()
        ? live.account.trim() : null;
      const sender = liveAccount ?? (gmailLinked ? gmailSender : null);
      // The synthetic profile row is no channel connection: its key is not
      // a route the send queues on, so it is never sent (the server derives
      // the route from the space's own mailbox).
      const synthetic = live !== null && isSyntheticRow(live);
      // «Connected» implies a sender for Email: a linked row that names no
      // valid mailbox reads off with its Connettori link, never an enabled
      // channel with an empty «Da».
      const linked = live !== null || gmailLinked;
      return Object.freeze({
        channel,
        label: ownLabel(CHANNEL_LABELS, channel) ?? channel,
        recipient,
        linked,
        connected: linked && (channel !== 'email' || sender !== null),
        connectionKey: live !== null && !synthetic && typeof live.connectionKey === 'string'
          && live.connectionKey !== '' ? live.connectionKey : null,
        sender,
      });
    });
  }

  /** The worker still holds the send: a 504 naming its request to read back. */
  function isSendPending(error) {
    return error?.code === 'BO_SEND_PENDING'
      && typeof error.requestId === 'string' && error.requestId !== ''
      && typeof error.claimId === 'string' && error.claimId !== '';
  }

  /** One fresh idempotency key per send: retries reuse it, two sends never share it. */
  function freshMessageKey() {
    try {
      const uuid = globalThis.crypto?.randomUUID?.();
      if (typeof uuid === 'string' && uuid !== '') return uuid;
    } catch {
      // No secure randomness here: the dated fallback below stays unique.
    }
    return `composer-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
  }

  function quickActions(box, card, navCtx, extra = {}) {
    // backlog:ab7c38cbcca5: the composer opener lives in this scope; the
    // handed-over offer message (openHandedMessage) opens it from here.
    composerOpener = openComposer;
    box.appendChild(el('h4', undefined, 'Azioni rapide'));
    const row = el('div', 'bo-scheda-actions');
    const phone = card?.phone?.available === true
      && typeof card.phone.value === 'string' && card.phone.value.trim() !== ''
      ? card.phone.value.trim() : null;
    const numbers = Array.isArray(extra.numbers) ? extra.numbers : [];
    // Voce 105563eea902: voice-aware «Chiama» — the number is dialed from
    // the CRM only through a linked voice connection (the call then enters
    // the scheda cronologia through POST /api/customer-hub/calls); without
    // one the card says so and falls back to `tel:`, never logging a call
    // the CRM never placed. A hostile value stays text in the title: the
    // href is built only from the fallback branch below, never here.
    // Dan 11/11: «Chiama» is always there. With one known number it calls
    // as before; with none, or with several, it asks which number in a
    // window, saves a new one on the contact, then calls.
    const call = tile('Chiama', 'telefono');
    call.setAttribute('type', 'button');
    call.setAttribute('data-action', 'call-customer');
    call.setAttribute('title', phone !== null ? `Chiama ${phone}` : 'Chiama: scegli o scrivi il numero');
    call.addEventListener('click', () => {
      if (phone !== null && numbers.length <= 1) openCallPanel(card, navCtx, phone);
      else openNumberWindow(card, navCtx, numbers);
    });
    row.appendChild(call);
    // A number just saved from the number window: the call starts on the
    // re-read card, with the number the server now holds.
    if (pendingCallAfterSave !== null) {
      const wanted = pendingCallAfterSave;
      pendingCallAfterSave = null;
      // Another customer took the screen meanwhile: no call there.
      const same = wanted.key === `${navCtx.resource}/${navCtx.id}`;
      const held = phone === null ? null : phone.replace(/[\s\-().]/g, '');
      if (same && held === wanted.number) openCallPanel(card, navCtx, phone);
      else if (same && phone !== null) {
        // The card still dials another number: never call one the
        // operator did not choose.
        toast(`Numero salvato, ma la scheda chiama ancora ${phone}: la chiamata non parte. Riprova da «Chiama».`, true);
      } else if (same) toast('Numero salvato, ma la scheda non lo mostra ancora: riprova tra poco.', true);
    }
    // Voce 2f2d22f2: the prototype names its channels — «WhatsApp» and
    // «Email» open the same composer with their channel preselected
    // (backlog:e9b4fc2f: no mailto: anywhere, Invia sends through the
    // outbox worker).
    // backlog:9b28b3bc6003: each channel tile needs its own recipient — a
    // customer with an email but no phone reads Email only, never
    // WhatsApp, and vice versa. «Chiama» stays always (Dan 11/11: with no
    // number it opens the number window instead of calling).
    const channels = composerChannelsFor(card, null);
    let shownChannels = 0;
    for (const channel of ['whatsapp', 'email']) {
      const entry = channels.find((row) => row.channel === channel);
      if (entry?.recipient === null || entry?.recipient === undefined) continue;
      const label = channel === 'whatsapp' ? 'WhatsApp' : 'Email';
      const channelTile = tile(label, 'messaggio');
      channelTile.setAttribute('type', 'button');
      channelTile.setAttribute('data-action', channel === 'whatsapp' ? 'compose-whatsapp' : 'compose-email');
      channelTile.setAttribute('title', `Scrivi al cliente su ${label}`);
      channelTile.addEventListener('click', () => {
        openComposer(card, navCtx, channel);
      });
      row.appendChild(channelTile);
      shownChannels += 1;
    }
    if (shownChannels === 0) {
      row.appendChild(el('span', 'bo-scheda-disabled', 'Nessun canale scrivibile'));
    }
  /**
   * «Chiama» without a number, or with several (Dan 11/11): the number
   * window asks which one. A number not yet held on the card is saved
   * through `POST /api/customer-hub/phone` (the server validates E.164 and
   * refuses a number held beside another customer, 409, in Italian), then
   * the card re-reads and the usual «Chiama» flow starts on the number the
   * server holds — the CRM call route dials only that one.
   */
  function openNumberWindow(card, navCtx, numbers, options = {}) {
    // backlog:7eb7dc663bbd: from the composer the window only saves the
    // number and re-reads the card — the call starts only from «Chiama».
    const callAfterSave = options.callAfterSave !== false;
    closeSchedaWindows();
    openCallNumberPanel({
      doc,
      host: mount,
      customer: typeof card?.name === 'string' ? card.name : null,
      numbers,
      ...(callAfterSave ? {} : {
        mode: 'save',
        // backlog:28511aa43cc7: Annulla brings the composer back with the
        // typed text — the draft survives through composerDrafts.
        onCancel: typeof options.onCancel === 'function'
          ? options.onCancel
          : () => openComposer(card, navCtx, 'email'),
      }),
      choose: async (number, held) => {
        if (held) {
          if (!callAfterSave) return null;
          openCallPanel(card, navCtx, number);
          return null;
        }
        try {
          await client.request('/api/customer-hub/phone', {
            method: 'POST',
            body: JSON.stringify({ resource: navCtx.resource, id: navCtx.id, phone: number }),
          });
        } catch (error) {
          return phoneRefusalText(error);
        }
        toast('Numero salvato');
        // The window closes before the re-read, so it never survives it.
        const open = mount.querySelector('div[data-phone="open"]');
        if (open && open.parentNode) open.parentNode.removeChild(open);
        // Review #776 (P2): another customer took the screen while the
        // number was saving — never repaint this one over it, never call.
        const key = `${navCtx.resource}/${navCtx.id}`;
        if (shownKey !== key) return null;
        if (!callAfterSave) {
          await renderCard(navCtx.resource, navCtx.id);
          return null;
        }
        // Review #776 (P1): the call starts on the number the operator
        // chose, and only once the re-read card holds that very number.
        pendingCallAfterSave = { key, number };
        await renderCard(navCtx.resource, navCtx.id);
        return null;
      },
    });
  }
  /** The windows over the scheda: one at a time (Scrivi keeps its draft). */
  function closeSchedaWindows(keep = null) {
    for (const attr of ['data-composer', 'data-offer-panel', 'data-appointment-panel', 'data-phone', 'data-call']) {
      if (attr === keep) continue;
      const open = mount.querySelector(`div[${attr}="open"]`);
      if (open && open.parentNode) open.parentNode.removeChild(open);
    }
  }
  /**
   * The voice-aware «Chiama» panel (voce 105563eea902): with an active
   * voice connection the operator declares the outcome and the call is
   * logged through `POST /api/customer-hub/calls`, entering the scheda
   * cronologia; without one the panel says so and offers the device
   * dialer (`tel:`) instead — never a logged call the CRM never placed.
   * The dialed number is shown, never sent: the server re-derives it from
   * the card.
   */
  // Voce 105563eea902 (giri 1-2): one source of truth for the device
  // dialer. Dialing needs no space and no connectors read, so every
  // branch that cannot offer the CRM-logged form still offers the same
  // tel: fallback — no space, no linked voice, or a connectors read that
  // failed (404 not composed or any other error).
  const appendDeviceDialFallback = (into, dialPhone) => {
    const dialable = dialPhone.replaceAll(/[^\d+]/g, '');
    const dial = link(
      `tel:${dialable === '' ? dialPhone : dialable}`,
      `Chiama ${dialPhone} (tel:)`, 'call-fallback');
    // Voce 14d999de: a /bo link, never the browser-default blue underline.
    dial.setAttribute('class', 'bo-call-fallback');
    into.appendChild(dial);
  };
  function openCallPanel(card, navCtx, phone) {
    // Voce 14d999de: the shared scheda window frame — the same dark head
    // (purpose, customer, Riduci, Chiudi) as «Scrivi» and the number window —
    // so the panel reads as /bo and Escape/Chiudi close it. A click outside
    // closes it too, through the document closer below.
    // Seguito ANSWER 17/11 (stessa trappola della #605): the fixed panel
    // hangs off the view, never the action card — inside the left column it
    // painted under the Offerta column, covering Riduci/Chiudi. One window
    // at a time, like Scrivi and the offer window.
    closeSchedaWindows();
    installCallOutsideCloser(doc);
    const win = openSchedaWindow({
      doc, host: mount, attr: 'data-call', action: 'call',
      title: 'Chiama dal CRM',
      customer: typeof card?.name === 'string' ? card.name : null,
    });
    if (openCallPanelHandle && !openCallPanelHandle.gone()) openCallPanelHandle.shut();
    openCallPanelHandle = win;
    const { body } = win;
    const spaceId = activeSpaceId();
    if (spaceId === null) {
      body.appendChild(el('p', 'bo-muted', 'Scegli uno spazio per chiamare dal CRM.'));
      appendDeviceDialFallback(body, phone);
      return;
    }
    const wait = el('p', 'bo-muted', 'Controllo il connettore voce…');
    body.appendChild(wait);
    client.request(`/api/connectors?spaceId=${encodeURIComponent(spaceId)}`).then(
      (sync) => {
        if (win.gone()) return;
        body.removeChild(wait);
        const entries = Array.isArray(sync?.connectors) ? sync.connectors : [];
        // The same gate the calls route enforces: active AND a non-empty
      // connectionKey. An entry without a key would be refused 409
      // VOICE_CONNECTION_NOT_ACTIVE after the operator already filled the
      // outcome form, so the form is offered exactly when the route would
      // accept it.
      const voice = matchConnections('voice', entries)
        .find((entry) => entry.status === 'active'
          && typeof entry.connectionKey === 'string' && entry.connectionKey !== '') ?? null;
        if (voice === null) {
          body.appendChild(el('p', 'bo-muted',
            'Nessun connettore voce collegato: la chiamata parte dal telefono del computer.'));
          appendDeviceDialFallback(body, phone);
          return;
        }
        buildCallForm(body, navCtx, spaceId, phone);
      },
      (error) => {
        if (win.gone()) return;
        body.removeChild(wait);
        body.appendChild(el('p', 'bo-muted',
          'La chiamata dal CRM non è disponibile qui: chiama dal telefono.'));
        body.appendChild(el('p', 'field-error', humanReadError(error, {
          failed: 'Il connettore voce non si è potuto leggere. Riprova più tardi.',
        })));
        appendDeviceDialFallback(body, phone);
      },
    );
  }
  function buildCallForm(panel, navCtx, spaceId, phone) {
    panel.appendChild(el('p', 'bo-muted',
      `Chiamata al ${phone} dal CRM: dopo la chiamata dichiara com'è andata.`));
    const outcomeLabel = el('label', 'bo-scheda-field-label', "Com'è andata la chiamata?");
    outcomeLabel.setAttribute('for', 'call-outcome');
    const outcome = el('select');
    outcome.setAttribute('id', 'call-outcome');
    for (const choice of [
      { value: 'completed', label: 'Completata' },
      { value: 'missed', label: 'Persa' },
      { value: 'no-answer', label: 'Senza risposta' },
      { value: 'failed', label: 'Fallita' },
    ]) {
      const option = el('option', undefined, choice.label);
      option.setAttribute('value', choice.value);
      outcome.appendChild(option);
      if (outcome.value === undefined || outcome.value === '') outcome.value = choice.value;
    }
    panel.appendChild(outcomeLabel);
    panel.appendChild(outcome);
    // The 'Fallita' outcome needs the errorCode validateCallRequest
    // requires, and no other outcome may send one: the code field lives in
    // this wrapper only while 'failed' is picked, so the payload carries
    // errorCode exactly when the server demands it.
    const codeWrap = el('div');
    codeWrap.setAttribute('data-code', 'error-code');
    const codeLabel = el('label', 'bo-scheda-field-label', 'Codice errore (solo se fallita)');
    codeLabel.setAttribute('for', 'call-error-code');
    const code = el('input');
    code.setAttribute('id', 'call-error-code');
    code.value = '';
    const syncCodeField = () => {
      if (outcome.value === 'failed') {
        if (!codeWrap.contains(code)) {
          codeWrap.appendChild(codeLabel);
          codeWrap.appendChild(code);
        }
      } else {
        codeWrap.textContent = '';
      }
    };
    outcome.addEventListener('change', syncCodeField);
    panel.appendChild(codeWrap);
    const durationLabel = el('label', 'bo-scheda-field-label', 'Durata in secondi (solo se completata)');
    durationLabel.setAttribute('for', 'call-duration');
    const duration = el('input');
    duration.setAttribute('id', 'call-duration');
    duration.setAttribute('inputmode', 'numeric');
    duration.value = '0';
    panel.appendChild(durationLabel);
    panel.appendChild(duration);
    const err = el('p', 'field-error', '');
    const save = el('button', undefined, 'Registra chiamata');
    save.setAttribute('type', 'button');
    save.setAttribute('data-action', 'log-call');
    panel.appendChild(save);
    panel.appendChild(err);
    let busy = false;
    save.addEventListener('click', () => uiBusy(save, 'Registro…', async () => {
      if (busy) return;
      busy = true;
      err.textContent = '';
      try {
        const callBody = {
          spaceId,
          resource: navCtx.resource,
          id: navCtx.id,
          callKey: freshMessageKey(),
          outcome: outcome.value,
          durationSec: Number(duration.value),
        };
        if (outcome.value === 'failed') {
          const errorCode = code.value.trim();
          if (errorCode === '') {
            err.textContent = 'Indica il codice di errore per una chiamata fallita.';
            return;
          }
          callBody.errorCode = errorCode;
        }
        await client.request('/api/customer-hub/calls', {
          method: 'POST',
          body: JSON.stringify(callBody),
        });
        toast('Chiamata registrata');
        // Voce 600964e2d14e: dopo una chiamata dall'azione rapida «Chiama»
        // la scheda propone «Detta nota vocale» per quella chiamata — il
        // pannello Chiama si chiude e la rilettura riapre il dettato, vuoto,
        // con il cursore dentro. Solo la finestra della chiamata si chiude
        // (uno «Scrivi» aperto resta dov'è); retainedDrafts è il canale
        // disegnato per portare le bozze nella pittura dopo la rilettura —
        // paint lo consuma una volta sola e la digitazione vera vince sopra.
        // Senza chiamata registrata dal CRM (tel: di ripiego) non c'è nessun
        // gancio: il dettato resta l'opzione già visibile nella scheda.
        const open = mount.querySelector('div[data-call="open"]');
        if (open && open.parentNode) open.parentNode.removeChild(open);
        retainedDrafts = { ...(retainedDrafts ?? {}), voice: { open: true, text: '' } };
        await renderCard(navCtx.resource, navCtx.id);
        focusAtEnd(mount.querySelector('[name="voiceNoteText"]'));
      } catch (error) {
        err.textContent = humanReadError(error, { failed: 'Chiamata non registrata. Riprova più tardi.' });
      } finally {
        busy = false;
      }
    }));
  }
  /**
   * The «Scrivi» composer panel (backlog:e9b4fc2f): channel choice among
   * the customer's own channels, preselected recipient, text, Invia.
   * A channel without a connection reads switched off with its link to
   * Connettori — except Email with the space Gmail linked in the profile,
   * which reads connected with its sender (backlog:a935af6a6d19); a channel
   * without any address names that instead. Invia queues through
   * `POST /api/customer-hub/messages` — the recipient stays server-derived,
   * the panel only shows it.
   */

  // Voce 2f2d22f2: the quick-action tile names its channel — the composer
  // opens with that channel preselected when it is usable, and falls back
  // to the first usable channel when it is not (never a dead selection).
  function openComposer(card, navCtx, preferChannel = null) {
    const generation = (composerGeneration += 1);
    closeSchedaWindows('data-composer');
    // The window hangs off the view, not off the Azioni column: a sticky
    // column is its own stacking layer painted in page order, so a fixed
    // window inside the left column sat under the right one (#605).
    const old = mount.querySelector('div[data-composer="open"]');
    if (old) {
      while (old.firstChild) old.removeChild(old.firstChild);
    }
    const panel = old ?? el('div', 'bo-scheda-composer');
    panel.setAttribute('data-composer', 'open');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Scrivi al cliente');
    panel.removeAttribute?.('data-minimized');
    if (!old) mount.appendChild(panel);
    // Gmail-style window (Dan 04/11): a header bar with the purpose and the
    // customer, minimize and close; the form lives in the body below.
    const head = el('div', 'bo-composer-head');
    const customer = typeof card?.name === 'string' ? card.name.trim() : '';
    const title = el('h4', 'bo-composer-title', 'Scrivi al cliente');
    if (customer !== '') title.appendChild(el('span', 'bo-composer-to-name', ` · ${customer}`));
    head.appendChild(title);
    const minimize = el('button', 'bo-composer-icon', '–');
    minimize.setAttribute('type', 'button');
    minimize.setAttribute('aria-label', 'Riduci');
    minimize.setAttribute('data-action', 'composer-minimize');
    minimize.addEventListener('click', () => {
      if (panel.getAttribute('data-minimized') === 'true') panel.removeAttribute?.('data-minimized');
      else panel.setAttribute('data-minimized', 'true');
    });
    const close = el('button', 'bo-composer-icon', '✕');
    close.setAttribute('type', 'button');
    close.setAttribute('aria-label', 'Chiudi');
    close.setAttribute('data-action', 'composer-close');
    close.addEventListener('click', () => {
      // Closing supersedes this composer: pending loads and AI drafts stop.
      composerGeneration += 1;
      if (panel.parentNode) panel.parentNode.removeChild(panel);
    });
    head.appendChild(minimize);
    head.appendChild(close);
    panel.appendChild(head);
    const spaceId = activeSpaceId();
    if (spaceId === null) {
      panel.appendChild(el('p', 'bo-muted', 'Scegli uno spazio per collegare i canali e inviare.'));
      return;
    }
    const wait = el('p', 'bo-muted', 'Leggo i canali collegati…');
    panel.appendChild(wait);
    // backlog:f48593bb06d4: the AI state starts with the channel reads, in
    // parallel; the AI row reads the same (cached) answer when it paints.
    void readSpaceAi(spaceId, { opening: true });
    // Voce a935af6a6d19: Email also reads the space profile's Gmail link
    // (`GET /api/profile`, served by the pilot). An unreadable profile
    // resolves to null and changes nothing — the channel connections
    // decide alone, like before. A fresh read per opening, never the kept
    // one: each opening's own read is its load token, so a second opening
    // while the first loads supersedes it instead of sharing its answer
    // (backlog:30f7ce51c87a exception, test 8ce25b0f445f).
    readProfile(client).then((profile) => {
      if (generation !== composerGeneration) return;
      client.request(`/api/connectors?spaceId=${encodeURIComponent(spaceId)}`).then(
      (sync) => {
        if (generation !== composerGeneration) return;
        if (wait.parentNode === panel) panel.removeChild(wait);
        buildComposerForm(panel, card, navCtx, spaceId, Array.isArray(sync?.connectors) ? sync.connectors : [], profile, preferChannel);
      },
      (error) => {
        if (generation !== composerGeneration) return;
        if (wait.parentNode === panel) panel.removeChild(wait);
        if (isNotComposedFailure(error)) {
          buildComposerForm(panel, card, navCtx, spaceId, [], profile, preferChannel);
          return;
        }
        panel.appendChild(el('p', 'field-error', humanReadError(error, {
          failed: 'I canali non si sono potuti leggere. Riprova più tardi.',
        })));
      },
      );
    });
  }

  /**
   * «Chiedi all'AI» (Dan 05/11: the composer is agentic — a prompt writes
   * the text, as an alternative to writing it from scratch). The prompt goes
   * to `POST /api/customer-hub/messages/draft` { spaceId, contactId, channel,
   * prompt } → { corta, lunga, diretta, subject? } (backlog:01289e73): the
   * server drafts three labeled wordings from the customer's own history
   * through the space LLM gate and never sends. The member picks one of
   * the three — Corta, Lunga or Diretta — and it lands in the message
   * field, editable. The three stay on screen until the send or the close
   * (production 10/11): another pick refills the field with no new call,
   * after an inline «Sostituire il testo modificato?» if the member edited
   * it; Rigenera asks three new ones. The previous text can be restored
   * once with «Annulla»;
   * Invia stays the person's click. A single-text answer from a pilot
   * before the three-version cure still fills the field at once. AI off
   * (503 LLM_SPACE_DISABLED / LLM_SECRET_UNAVAILABLE) or a pilot without
   * the route (404/405) turns the row into one honest line, never a dead
   * button.
   */
  const COMPOSER_PROMPT_MAX = 500;
  function composerAiRow({ spaceId, navCtx, text, channel, subject, restoreSubject, changed, baseline, setBaseline, connectorLink }) {
    const row = el('div', 'bo-composer-ai');
    // The composer generation this row was built in: Scrivi again, ✕ or Esc
    // supersede it (openComposer bumps the counter on every opening).
    const born = composerGeneration;
    const stale = () => born !== composerGeneration || row.isConnected === false;
    const mark = el('span', 'bo-composer-ai-mark', '✦');
    mark.setAttribute('aria-hidden', 'true');
    const prompt = el('input', 'bo-composer-ai-input');
    prompt.setAttribute('type', 'text');
    prompt.setAttribute('aria-label', 'Chiedi all’AI di scrivere il messaggio');
    prompt.setAttribute('placeholder', 'Chiedi all’AI: «conferma la prova di giovedì, tono amichevole»');
    prompt.setAttribute('maxlength', String(COMPOSER_PROMPT_MAX));
    const go = el('button', 'bo-composer-ai-go', 'Genera');
    go.setAttribute('type', 'button');
    go.setAttribute('data-action', 'composer-ai-generate');
    const line = el('p', 'bo-composer-ai-line', '');
    line.setAttribute('aria-live', 'polite');
    // The request field is described by this line (backlog:d30d17880f63):
    // with the AI off a screen reader hears why the field takes no words.
    line.setAttribute('id', `bo-composer-ai-line-${composerGeneration}`);
    // The three versions live in their own row, so a pick or a message in
    // `line` never wipes them (production 10/11: after «Diretta» the other
    // two were gone and only Rigenera — a new AI call — brought them back).
    const choice = el('div', 'bo-composer-ai-picks');
    const field = el('div', 'bo-composer-ai-field');
    field.appendChild(mark);
    field.appendChild(prompt);
    field.appendChild(go);
    row.appendChild(field);
    row.appendChild(choice);
    row.appendChild(line);
    // The wording the AI last put in the field: a different field value
    // means the member edited it by hand.
    /** @type {string|null} */
    let filled = null;
    /** @type {any[]} */
    let pickButtons = [];
    // The line as it was before an open «Sostituire…?» confirmation, taken
    // once (Muse P2 on #737): a second pick while one is open updates it in
    // place, and «Tieni il mio» always brings back the draft line.
    /** @type {any[]|null} */
    let beforeConfirm = null;
    const markPicked = (kind) => {
      for (const node of pickButtons) node.setAttribute('aria-pressed', node.getAttribute('data-version') === kind ? 'true' : 'false');
    };
    let busy = false;
    // A draft the pilot still held after the read-back (504 BO_DRAFT_PENDING)
    // lives in composerAiPending, outside this row (review #664): the next
    // Genera with the same words and channel — even after ✕ and Scrivi —
    // reads that request back instead of asking the AI again.
    // The latest Genera (a newer one supersedes a read-back) and the key of
    // the queued draft being read back, if any.
    let drafting = 0;
    /** @type {string|null} */
    let reading = null;
    const pendingKey = (words, picked) => `${spaceId ?? ''}:${navCtx?.resource ?? ''}:${navCtx?.id ?? ''}:${picked}:${words}`;
    // The person's own text before the first AI draft (review #599 P2): kept
    // with the shared per-customer draft, so Annulla survives ✕/Esc and a
    // reopen, and restores the subject too.
    // Genera switched off with its reason beside it (backlog:f48593bb06d4).
    // The request field and the words typed in it stay, read-only and out
    // of the Tab order, still selectable to copy (backlog:d30d17880f63) —
    // never a row wiped after a refusal.
    const switchOff = () => {
      go.setAttribute('disabled', 'disabled');
      go.setAttribute('aria-disabled', 'true');
      if (go.textContent === 'Scrivo…') go.textContent = baseline() === null ? 'Genera' : 'Rigenera';
    };
    // The reason Genera is off, kept so Annulla repaints it (Annulla
    // survives the off state: the person's text before an AI draft stays
    // one click away even with the AI switched off).
    /** @type {{ code: string|null, status: number|null } | null} */
    let offState = null;
    const paintOff = () => {
      if (offState === null) return;
      const { code, status } = offState;
      // backlog:d30d17880f63: the AI reason always leads — with the AI off
      // Genera stays off even once a channel is linked — and the missing
      // channel follows it. «Scrivi il messaggio qui sotto» only where the
      // message can leave (a usable channel).
      const canWrite = channel() !== null;
      const hand = canWrite ? ': scrivi il messaggio qui sotto' : '';
      say('');
      if (code === 'LLM_SPACE_DISABLED') {
        // Who turns it on: the titolare gets the way there, one click; the
        // others are told whom to ask (the Assistente idiom).
        if (readRole() === 'owner') {
          line.appendChild(el('span', undefined, `L’AI non è attiva in questo spazio${canWrite ? `${hand}, o ` : ': '}`));
          line.appendChild(link('#/spazi-accessi', 'accendila da Spazi e accessi', 'composer-ai-settings'));
        } else {
          line.appendChild(el('span', undefined, `L’AI non è attiva in questo spazio${hand}. Per accenderla chiedi al titolare.`));
        }
      } else if (code === 'LLM_SECRET_UNAVAILABLE') {
        line.appendChild(el('span', undefined, `L’AI non è ancora configurata${hand}.`));
      } else if (status === 404 || status === 405) {
        line.appendChild(el('span', undefined, `La scrittura con l’AI non è ancora disponibile qui${hand}.`));
      }
      if (!canWrite && connectorLink === true) {
        // backlog:88ab568cdcba: a single Collega per composer — the off line
        // above already links Connettori.
        line.appendChild(el('span', undefined, ' · Manca anche un canale collegato.'));
      } else if (!canWrite) {
        line.appendChild(el('span', undefined, ' · Manca anche un canale collegato: '));
        line.appendChild(link('#/connettori', 'Collega in Connettori', 'composer-connectors'));
      }
      const kept = baseline();
      if (kept !== null && (kept.text.trim() !== '' || kept.subject.trim() !== '')) appendUndo();
    };
    const off = (code, status = null) => {
      row.setAttribute('data-off', 'true');
      switchOff();
      // backlog:d30d17880f63 (review #880): read-only, so the words typed
      // stay selectable and copyable; out of the Tab order; described by
      // the reason line; the keys that would write are swallowed below, so
      // a press never scrolls the page under a field that ignores it.
      prompt.setAttribute('readonly', 'readonly');
      prompt.setAttribute('aria-disabled', 'true');
      prompt.setAttribute('tabindex', '-1');
      prompt.setAttribute('aria-describedby', line.getAttribute('id'));
      prompt.setAttribute('placeholder', 'Scrittura con l’AI non disponibile');
      // backlog:88ab568cdcba: no unexplained cursor jump — an off state
      // landing while the person is in the request leaves the focus where
      // the person put it (words stay selectable); the reason line says
      // where to write instead. Only an explicit press on the empty off
      // row moves to the message field (see the mousedown below).
      offState = { code: typeof code === 'string' ? code : null, status: typeof status === 'number' ? status : null };
      paintOff();
    };
    // A press on the off row with nothing to copy goes to the message field;
    // with words in the request it is left alone, so they can be selected.
    // backlog:88ab568cdcba (verifier 17/11): the move is announced in the
    // aria-live reason line, so the cursor never jumps without saying so.
    field.addEventListener?.('mousedown', (event) => {
      if (row.getAttribute('data-off') !== 'true' || prompt.value !== '') return;
      event.preventDefault?.();
      if (typeof text.focus === 'function') text.focus({ preventScroll: true });
      if (!line.textContent.includes('cursore')) {
        line.appendChild(el('span', undefined, ' · Il cursore è nel messaggio al cliente.'));
      }
    });
    // Keys in the off request field: selection and copy keep working (Tab,
    // arrows, Home/End, Shift, Cmd/Ctrl combinations); any key that would
    // write or scroll (letters, Space, PageDown…) does nothing.
    const OFF_KEYS_ALLOWED = new Set(['Tab', 'Shift', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape', 'Meta', 'Control', 'Alt']);
    prompt.addEventListener?.('keydown', (event) => {
      if (row.getAttribute('data-off') !== 'true') return;
      if (OFF_KEYS_ALLOWED.has(event.key) || event.metaKey || event.ctrlKey) return;
      event.preventDefault?.();
    });
    // Annulla: back to the person's own text before the first AI draft.
    function appendUndo() {
      const back = el('button', 'bo-composer-ai-undo', 'Annulla');
      back.setAttribute('type', 'button');
      back.setAttribute('data-action', 'composer-ai-undo');
      back.addEventListener('click', () => {
        const kept = baseline();
        if (kept === null) return;
        filled = null;
        markPicked(null);
        text.value = kept.text;
        // Muse P2 on #599: with no subject field mounted (channel switched
        // to WhatsApp) the undone subject goes to the shared draft, so the
        // AI subject never comes back when Email returns.
        restoreSubject(kept.subject);
        setBaseline(null);
        changed();
        go.textContent = 'Genera';
        // With the AI off the reason stays on the line (backlog:f48593bb06d4).
        if (offState !== null) paintOff();
        else say('Testo di prima ripristinato.');
      });
      line.appendChild(el('span', undefined, ' · '));
      line.appendChild(back);
    }
    const say = (sentence, undo = false) => {
      beforeConfirm = null;
      while (line.firstChild) line.removeChild(line.firstChild);
      line.textContent = '';
      if (sentence === '') return;
      line.appendChild(el('span', undefined, sentence));
      if (undo) appendUndo();
    };
    // No channel to write on: the one way forward is Connettori. Genera is
    // off with this reason beside it from the opening (backlog:f48593bb06d4):
    // the draft is written for one channel, and Invia has none either.
    // backlog:88ab568cdcba: the composer carries a single Collega — when the
    // off line above already links Connettori this line names it in words.
    const sayConnect = () => {
      say('');
      if (connectorLink === true) {
        line.appendChild(el('span', undefined, 'Genera si accende con un canale collegato.'));
        return;
      }
      line.appendChild(el('span', undefined, 'Genera si accende con un canale collegato · '));
      line.appendChild(link('#/connettori', 'Collega in Connettori', 'composer-connectors'));
    };
    // The line under an AI draft: reread it, and Annulla when there is a
    // text of the person's own to go back to.
    const sayDrafted = () => {
      const kept = baseline();
      say('Bozza dell’AI: rileggila e modificala prima di inviare.', kept !== null && (kept.text.trim() !== '' || kept.subject.trim() !== ''));
    };
    async function generate() {
      // AI off: Invio in the prompt asks nothing either (backlog:f48593bb06d4).
      if (row.getAttribute('data-off') === 'true') return;
      const words = prompt.value.trim().slice(0, COMPOSER_PROMPT_MAX);
      const picked = channel();
      // Review #664: during the minute of read-back a Genera with other
      // words supersedes the queued read (its request stays for the next
      // Genera with those words); the same words keep the read going. While
      // the POST itself is in flight Genera stays off, as before.
      if (busy && (reading === null || reading === pendingKey(words, picked))) return;
      if (picked === null) {
        // backlog:bd9ae1482194 (verifica 11/11): with nothing to pick, the
        // line says what to do. Scrivi only opens for a customer with an
        // address, so «no channel to pick» always means the customer's
        // channels are not linked (or not usable) yet: Connettori.
        sayConnect();
        return;
      }
      if (words === '') {
        say('Scrivi cosa vuoi dire al cliente, poi Genera.');
        return;
      }
      const mine = ++drafting;
      const gone = () => stale() || mine !== drafting;
      reading = null;
      busy = true;
      go.setAttribute('disabled', 'disabled');
      go.textContent = 'Scrivo…';
      say('');
      try {
        // Production 07/11 (same shape as the calendar phrase): a queued
        // draft answers 504 *_PENDING with a requestId; it is read back on
        // the same path every 3 s for about a minute, never asked again.
        const key = pendingKey(words, picked);
        let requestId = composerAiPending.get(key) ?? null;
        composerAiPending.delete(key);
        let answer = null;
        if (requestId === null) {
          try {
            answer = await client.request('/api/customer-hub/messages/draft', {
              method: 'POST',
              body: JSON.stringify({ spaceId, contactId: navCtx.id, channel: picked, prompt: words }),
            });
          } catch (error) {
            requestId = pendingRequestId(error, 'BO_DRAFT_PENDING');
            if (requestId === null) throw error;
          }
        }
        if (requestId !== null) {
          if (gone()) {
            composerAiPending.set(key, requestId);
            return;
          }
          say('Scrivo ancora… la bozza arriva tra poco.');
          // Genera comes back on during the read-back, so other words can
          // supersede it (review #664).
          reading = key;
          go.removeAttribute?.('disabled');
          go.textContent = 'Genera';
          const read = await readBackPending(client, '/api/customer-hub/messages/draft', requestId, {
            expectedCode: 'BO_DRAFT_PENDING',
            spaceId: spaceId ?? null,
            wait, everyMs: 3000, rounds: 20, stale: gone,
          });
          if (mine === drafting) reading = null;
          if (read.stale) {
            // Closed while reading back: the request stays for the next Genera.
            composerAiPending.set(key, requestId);
            return;
          }
          if (read.error) throw read.error;
          if (read.pending) {
            composerAiPending.set(key, read.requestId);
            console.warn('[bo] bozza AI ancora in coda', { requestId: read.requestId, spaceId: spaceId ?? null });
            say('L’AI sta impiegando più del previsto: premi di nuovo Genera per riprendere la stessa bozza.');
            return;
          }
          answer = read.answer;
        }
        // Review #599 P2: the composer may have been closed or reopened while
        // the AI wrote. A stale answer never touches a detached form nor the
        // shared per-customer draft; a superseded one never overwrites the
        // newer draft (review #664).
        if (gone()) return;
        // Three labeled wordings the member chooses from (backlog:01289e73):
        // the pilot's own labels (`corta`, `lunga`, `diretta`), one
        // vocabulary for the same choice on every surface.
        const kinds = [['corta', 'Corta'], ['lunga', 'Lunga'], ['diretta', 'Diretta']];
        const versions = [];
        for (const [kind, label] of kinds) {
          const wording = typeof answer?.[kind] === 'string' ? answer[kind].trim() : '';
          if (wording !== '') versions.push({ kind, label, text: wording.slice(0, 2000) });
        }
        const title = typeof answer?.subject === 'string' ? answer.subject.trim() : '';
        // Regenerating keeps the person's original, never a previous AI draft.
        const fill = (picked, kind = null) => {
          // Muse #718 P2: read the live subject at pick time — a channel
          // switch between the answer and the pick replaces the input.
          const subjectField = subject();
          if (baseline() === null) setBaseline({ text: text.value, subject: subjectField !== null ? subjectField.value : '' });
          text.value = picked;
          filled = picked;
          markPicked(kind);
          if (subjectField !== null && title !== '' && subjectField.value.trim() === '') subjectField.value = title.slice(0, 256);
          changed();
          // A pick during a Rigenera in flight leaves Genera's own label alone.
          if (!busy) go.textContent = 'Rigenera';
          sayDrafted();
          if (typeof text.focus === 'function') text.focus();
        };
        if (versions.length === kinds.length) {
          while (choice.firstChild) choice.removeChild(choice.firstChild);
          pickButtons = [];
          choice.appendChild(el('span', undefined, 'Scegli la versione da usare:'));
          for (const version of versions) {
            const pick = el('button', 'bo-composer-ai-pick', '');
            pick.setAttribute('type', 'button');
            pick.setAttribute('data-action', 'composer-ai-pick');
            pick.setAttribute('data-version', version.kind);
            pick.setAttribute('aria-pressed', 'false');
            // Voce 1ca42058: every version reads before the pick — the full
            // wording on hover plus a visible excerpt under the label, so the
            // member sees what each version holds without picking it first.
            pick.setAttribute('title', version.text);
            pick.appendChild(el('span', 'bo-composer-ai-pick-label', version.label));
            // P3 on #859: truncate on code points, never a UTF-16 slice that
            // can split a surrogate pair (emoji) and paint U+FFFD.
            const chars = Array.from(version.text);
            const excerpt = chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : version.text;
            pick.appendChild(el('span', 'bo-composer-ai-preview', excerpt));
            // Only a closed or reopened composer retires the versions: a
            // Rigenera in flight leaves them working until the new three.
            pick.addEventListener('click', () => {
              if (stale()) return;
              if (filled === null || text.value === filled) {
                fill(version.text, version.kind);
                return;
              }
              // Hand edits never go in silence: ask inline, never a browser dialog.
              if (beforeConfirm === null) beforeConfirm = Array.from(line.childNodes ?? []);
              const before = beforeConfirm;
              while (line.firstChild) line.removeChild(line.firstChild);
              line.textContent = '';
              line.appendChild(el('span', undefined, `Sostituire il testo modificato con la versione ${version.label}? `));
              const replace = el('button', 'bo-composer-ai-undo', 'Sostituisci');
              replace.setAttribute('type', 'button');
              replace.setAttribute('data-action', 'composer-ai-replace');
              replace.addEventListener('click', () => { if (!stale()) fill(version.text, version.kind); });
              const keep = el('button', 'bo-composer-ai-undo', 'Tieni il mio');
              keep.setAttribute('type', 'button');
              keep.setAttribute('data-action', 'composer-ai-keep');
              keep.addEventListener('click', () => {
                beforeConfirm = null;
                while (line.firstChild) line.removeChild(line.firstChild);
                line.textContent = '';
                for (const node of before) line.appendChild(node);
              });
              line.appendChild(replace);
              line.appendChild(el('span', undefined, ' · '));
              line.appendChild(keep);
            });
            choice.appendChild(pick);
            pickButtons.push(pick);
          }
          // Voce 1ca42058 (Dan 13/11): Genera fills the field at once with
          // the first version, marked as picked, with the «Bozza dell'AI»
          // line — the member reads a draft right away instead of an empty
          // field. A new set after a pick keeps the earlier wording instead,
          // none of the new three selected yet.
          // P1 on #859: `filled` is per-row, but the person's original
          // (`baseline()`) survives ✕/Esc in the shared draft — after a
          // reopen a Rigenera must not overwrite hand edits in silence.
          // The first fill happens only when no AI draft exists yet.
          if (filled === null && baseline() === null && versions.length > 0) fill(versions[0].text, versions[0].kind);
          else if (filled !== null || baseline() !== null) sayDrafted();
          return;
        }
        // A single-text answer from a pilot before the three-version cure
        // still fills the field at once, never a dead choice.
        const drafted = typeof answer?.body === 'string' ? answer.body.trim() : '';
        if (drafted === '') {
          say('L’AI non ha scritto niente: prova a dirlo in un altro modo.');
          return;
        }
        while (choice.firstChild) choice.removeChild(choice.firstChild);
        pickButtons = [];
        // Same P1 on #859 as the three-version path: after ✕/Esc and a
        // reopen, a legacy single-text answer must not overwrite hand edits
        // in silence either.
        if (filled === null && baseline() === null) fill(drafted.slice(0, 2000));
        else sayDrafted();
      } catch (error) {
        if (gone()) return;
        const code = error?.code ?? null;
        const status = error?.status ?? null;
        const aiOff = COMPOSER_AI_OFF_CODES.has(code) || status === 404 || status === 405;
        if (aiOff) {
          // A handled state, not a fault (backlog:f48593bb06d4): one warn
          // line for the operator, never console.error, never the prompt.
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('[bo] AI spenta nel composer', { code, status: typeof status === 'number' ? status : null, spaceId: spaceId ?? null });
          }
          rememberSpaceAiOff(spaceId, code);
          off(code, status);
        } else if (status === 400) say('Richiesta non valida: scrivila più breve e con parole tue.');
        else say(humanReadError(error, { failed: 'L’AI non ha risposto. Riprova tra poco.' }));
      } finally {
        if (mine !== drafting) return;
        busy = false;
        reading = null;
        if (row.getAttribute('data-off') !== 'true') {
          go.removeAttribute?.('disabled');
          if (go.textContent === 'Scrivo…') go.textContent = baseline() === null ? 'Genera' : 'Rigenera';
        }
      }
    }
    go.addEventListener('click', () => { void generate(); });
    // Reopened after an AI draft: the way back to the person's text stays.
    const kept = baseline();
    if (kept !== null) {
      go.textContent = 'Rigenera';
      say('Bozza dell’AI: rileggila e modificala prima di inviare.', kept.text.trim() !== '' || kept.subject.trim() !== '');
    }
    // backlog:f48593bb06d4: the row knows at opening whether Genera can work.
    // No usable channel: off, with Connettori beside it. AI off in the space
    // (the cached state read): off, with the reason and who turns it on. A
    // Genera already in flight is left to the gate's own answer.
    // backlog:d30d17880f63: the AI state is read with or without a channel —
    // an AI that is off is the first reason, the channel the second.
    if (channel() === null) {
      switchOff();
      sayConnect();
    }
    void readSpaceAi(spaceId).then((code) => {
      if (code === null || stale() || busy || row.getAttribute('data-off') === 'true') return;
      off(code);
    });
    prompt.addEventListener?.('keydown', (event) => {
      if (event.key === 'Enter' && !(event.metaKey || event.ctrlKey)) {
        event.preventDefault?.();
        // The composer's Cmd/Ctrl+Invio still means Invia; plain Invio in
        // the prompt means Genera, never a send.
        event.stopPropagation?.();
        void generate();
      }
    });
    return row;
  }


  function buildComposerForm(panel, card, navCtx, spaceId, connections, profile, preferChannel = null) {
    // Keyed by space too: a draft never crosses into another workspace
    // (Muse P2 on #588), the same boundary the send payload keeps.
    const draftKey = `${spaceId ?? ''}:${navCtx?.resource ?? ''}:${navCtx?.id ?? ''}`;
    const draft = composerDrafts.get(draftKey) ?? { text: '', subject: '', aiBefore: null };
    const keepDraft = () => {
      const subject = subjectInput !== null ? subjectInput.value : draft.subject;
      const aiBefore = draft.aiBefore ?? null;
      if (text.value === '' && subject === '' && aiBefore === null) composerDrafts.delete(draftKey);
      else composerDrafts.set(draftKey, { text: text.value, subject, aiBefore });
      draft.subject = subject;
    };
    const channels = composerChannelsFor(card, connections, profile);
    const body = el('div', 'bo-composer-body');
    // Channel chips: one radio per channel (kept for keyboard and tests),
    // visually a pill row like Gmail's «Da/A» chips. Unusable channels stay
    // visible but switched off, and say why in one line under the row.
    const list = el('div', 'bo-scheda-composer-channels');
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', 'Canale');
    const offLine = el('p', 'bo-composer-off', '');
    const fromRow = el('div', 'bo-composer-row');
    const toRow = el('div', 'bo-composer-row');
    const toLine = el('span', 'bo-composer-value', '');
    const fromValue = el('span', 'bo-composer-value', '');
    fromRow.appendChild(el('span', 'bo-composer-label', 'Da'));
    fromRow.appendChild(fromValue);
    toRow.appendChild(el('span', 'bo-composer-label', 'A'));
    toRow.appendChild(toLine);
    const subjectHolder = el('div', 'bo-composer-subject-row', '');
    const text = el('textarea', 'bo-scheda-composer-text');
    text.setAttribute('rows', '8');
    text.setAttribute('placeholder', 'Scrivi il messaggio…');
    text.setAttribute('aria-label', 'Messaggio');
    if (draft.text !== '') text.value = draft.text;
    text.addEventListener?.('input', keepDraft);
    const foot = el('div', 'bo-composer-foot');
    const limitHint = el('span', 'bo-composer-limit', 'Massimo 2000 caratteri');
    // Voce 59def6cb805d (C22): the prototype's channel note beside Invia.
    const channelHint = el('span', 'bo-composer-hint', '');
    // Voce 59def6cb805d (C21): the placeholder names the customer by first
    // name and the chosen channel, like the prototype.
    const firstName = typeof card?.name === 'string' ? (card.name.trim().split(/\s+/)[0] ?? '') : '';
    const sendLabel = () => (selected !== null ? `Invia su ${selected.label}` : 'Invia');
    const err = el('p', 'field-error', '');
    const send = el('button', 'primary', 'Invia');
    send.setAttribute('type', 'button');
    send.setAttribute('data-action', 'composer-send');
    let selected = null;
    let subjectInput = null;
    const radios = [];
    const select = (entry) => {
      selected = entry;
      for (const row of radios) {
        row.radio.checked = row.entry === entry;
        row.chip.setAttribute('data-selected', row.entry === entry ? 'true' : 'false');
      }
      toLine.textContent = entry.recipient;
      text.setAttribute('placeholder', firstName !== ''
        ? `Scrivi a ${firstName} su ${entry.label}…`
        : `Scrivi su ${entry.label}…`);
      if (send.getAttribute('aria-busy') !== 'true') send.textContent = sendLabel();
      channelHint.textContent = `parte da ${entry.label} · resta anche lì`;
      const sender = typeof entry.sender === 'string' && entry.sender !== '' ? entry.sender : '';
      fromValue.textContent = sender;
      fromRow.setAttribute('data-empty', sender === '' ? 'true' : 'false');
      if (subjectInput !== null) {
        subjectHolder.removeChild(subjectInput);
        subjectInput = null;
      }
      subjectHolder.setAttribute('data-empty', entry.channel === 'email' ? 'false' : 'true');
      if (entry.channel === 'email') {
        subjectInput = el('input', 'bo-scheda-composer-subject');
        subjectInput.setAttribute('type', 'text');
        subjectInput.setAttribute('placeholder', 'Oggetto');
        subjectInput.setAttribute('aria-label', 'Oggetto');
        subjectInput.setAttribute('maxlength', '256');
        if (draft.subject !== '') subjectInput.value = draft.subject;
        subjectInput.addEventListener?.('input', keepDraft);
        subjectHolder.appendChild(subjectInput);
      }
    };
    const offLinked = [];
    for (const entry of channels) {
      const chip = el('label', 'bo-scheda-composer-channel');
      const radio = el('input', undefined, '');
      radio.setAttribute('type', 'radio');
      radio.setAttribute('name', 'composer-channel');
      radio.setAttribute('value', entry.channel);
      chip.appendChild(radio);
      chip.appendChild(el('span', undefined, entry.label));
      if (entry.recipient === null) {
        radio.setAttribute('disabled', 'disabled');
        chip.setAttribute('data-off', 'true');
        chip.setAttribute('aria-disabled', 'true');
        // backlog:7eb7dc663bbd: a phone channel without a number names the
        // missing number — the operator may come from «WhatsApp» and must
        // read why it is missing, not a bare «no address».
        const needsNumber = entry.channel === 'whatsapp' || entry.channel === 'sms';
        chip.setAttribute('title', needsNumber
          ? `${entry.label}: il cliente non ha un numero`
          : `${entry.label}: nessun indirizzo su questo canale`);
      } else if (!entry.connected) {
        radio.setAttribute('disabled', 'disabled');
        chip.setAttribute('data-off', 'true');
        chip.setAttribute('aria-disabled', 'true');
        chip.setAttribute('title', `${entry.label}: ${entry.recipient}, non collegato`);
        // Voce 8ce25b0f445f: the address reads in the line too, not only in
        // the title — a phone has no hover.
        offLinked.push(`${entry.label} (${entry.recipient})`);
      } else {
        chip.setAttribute('title', `${entry.label}: ${entry.recipient}`);
        radio.addEventListener('click', () => select(entry));
        // Arrow keys move a radio with `change`, not `click` (Muse P2 on #588).
        radio.addEventListener('change', () => select(entry));
        if (selected === null) selected = entry;
      }
      list.appendChild(chip);
      radios.push({ entry, radio, chip });
    }
    // Voce 2f2d22f2: the tile's channel wins over the first-usable default —
    // but only when it is usable (a recipient and a connection). Otherwise
    // the honest default stays, never a disabled selection.
    if (typeof preferChannel === 'string' && preferChannel !== '') {
      const preferred = radios.find((row) => row.entry.channel === preferChannel
        && row.entry.recipient !== null && row.entry.connected === true);
      if (preferred) select(preferred.entry);
    }
    // backlog:7eb7dc663bbd: the customer holds no phone number — the
    // composer says WhatsApp is missing for that reason, with a way to add
    // one. The number window saves through POST /api/customer-hub/phone
    // (the «Aggiungi telefono» write) and only re-reads the card — no call
    // starts from here (openNumberWindow's callAfterSave). The draft
    // survives the window through composerDrafts, like through ✕.
    const missingPhone = channels.find((entry) => (entry.channel === 'whatsapp' || entry.channel === 'sms')
      && entry.recipient === null) ?? null;
    // backlog:28511aa43cc7: the missing number reads on its own status
    // line, never merged into the channels line below — one sentence per
    // line, like the AI row reads them.
    const offLines = [];
    if (missingPhone !== null) {
      const ownLine = el('p', 'bo-composer-off', `${missingPhone.label} manca perché il cliente non ha un numero. `);
      const add = el('button', 'bo-composer-add-phone', 'Aggiungi un numero');
      add.setAttribute('type', 'button');
      add.setAttribute('data-action', 'composer-add-phone');
      add.addEventListener('click', () => {
        // backlog:28511aa43cc7: Annulla in the number window brings the
        // composer back with the typed text — the draft survives through
        // composerDrafts, like through ✕.
        openNumberWindow(card, navCtx, [], {
          callAfterSave: false,
          onCancel: () => openComposer(card, navCtx, 'email'),
        });
      });
      ownLine.appendChild(add);
      offLines.push(ownLine);
    }
    // backlog:bd9ae1482194: the space links none of the channels the
    // composer writes on (no active row, no profile Gmail). Production
    // 6b886ee: the customer has addresses, so the per-channel «canale non
    // collegato» line used to win — with nothing linked at all the one line
    // is the way to Connettori.
    const spaceUnlinked = !channels.some((entry) => entry.linked === true);
    if (missingPhone === null) {
      if (spaceUnlinked) {
        offLine.appendChild(link('#/connettori', 'Collega un canale per scrivere a questo cliente', 'composer-connectors'));
      } else if (offLinked.length > 0) {
        offLine.appendChild(el('span', undefined, `${offLinked.join(', ')}: canale non collegato · `));
        offLine.appendChild(link('#/connettori', 'Collega in Connettori', 'composer-connectors'));
      }
      if (offLine.firstChild) offLines.push(offLine);
    } else if (spaceUnlinked || offLinked.length > 0) {
      const channelsLine = el('p', 'bo-composer-off', '');
      if (spaceUnlinked) {
        channelsLine.appendChild(link('#/connettori', 'Collega un canale per scrivere a questo cliente', 'composer-connectors'));
      } else {
        channelsLine.appendChild(el('span', undefined, `${offLinked.join(', ')}: canale non collegato · `));
        channelsLine.appendChild(link('#/connettori', 'Collega in Connettori', 'composer-connectors'));
      }
      offLines.push(channelsLine);
    }
    body.appendChild(el('p', 'bo-composer-label bo-composer-reply-on', 'Rispondi su'));
    body.appendChild(list);
    for (const statusLine of offLines) body.appendChild(statusLine);
    body.appendChild(fromRow);
    body.appendChild(toRow);
    body.appendChild(subjectHolder);
    // backlog:88ab568cdcba: the off line above is the composer's single
    // Collega when it links Connettori — the AI row then names it in words.
    const ai = composerAiRow({
      spaceId, navCtx, text,
      connectorLink: offLines.length > 0,
      channel: () => (selected !== null ? selected.channel : null),
      subject: () => subjectInput,
      restoreSubject: (value) => {
        if (subjectInput !== null) subjectInput.value = value;
        else draft.subject = value;
      },
      changed: keepDraft,
      baseline: () => draft.aiBefore ?? null,
      setBaseline: (value) => { draft.aiBefore = value; keepDraft(); },
    });
    body.appendChild(ai);
    body.appendChild(text);
    body.appendChild(err);
    foot.appendChild(send);
    foot.appendChild(channelHint);
    foot.appendChild(limitHint);
    panel.appendChild(body);
    panel.appendChild(foot);
    if (selected !== null) select(selected);
    else {
      send.setAttribute('disabled', 'disabled');
      // backlog:88ab568cdcba: with nothing to send on the reason sits
      // beside the switched-off Invia; the way to Connettori stays the one
      // single link in the off line above, never one per channel.
      channelHint.textContent = spaceUnlinked
        ? 'Serve un canale collegato per inviare'
        : 'Nessun canale collegato per questo cliente';
      // backlog:bd9ae1482194: the space has no channel at all, or only
      // channels this customer cannot be reached on.
      toLine.textContent = spaceUnlinked ? 'Nessun canale collegato' : 'Nessun canale collegato per questo cliente';
      fromRow.setAttribute('data-empty', 'true');
      subjectHolder.setAttribute('data-empty', 'true');
    }
    // Gmail habits: Esc closes, Cmd/Ctrl+Invio sends. openComposer reuses the
    // panel across rebuilds, so the listener is added once per panel and
    // always reaches the current form's send (Muse P1 on #588: one listener
    // per rebuild queued one POST each).
    panel.__composerSend = () => doSend();
    if (panel.__composerKeys !== true) {
      panel.__composerKeys = true;
      panel.addEventListener?.('keydown', (event) => {
        if (event.key === 'Escape') {
          composerGeneration += 1;
          if (panel.parentNode) panel.parentNode.removeChild(panel);
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault?.();
          if (typeof panel.__composerSend === 'function') void panel.__composerSend();
        }
      });
    }
    // backlog:d30d17880f63: the opening focus never scrolls the window body —
    // a scrolled body hid «Rispondi su» under the header (1512×773).
    if (typeof text.focus === 'function' && selected !== null) text.focus({ preventScroll: true });
    let busy = false;
    send.addEventListener('click', () => { void doSend(); });
    const setBusy = (on) => {
      busy = on;
      send.textContent = on ? 'Invio…' : sendLabel();
      if (on) send.setAttribute('disabled', 'disabled');
      else send.removeAttribute?.('disabled');
      send.setAttribute('aria-busy', on ? 'true' : 'false');
    };
    const showStatus = (message) => {
      err.textContent = message;
      err.setAttribute('data-tone', message === '' ? '' : 'pending');
    };
    const showError = (message) => {
      err.textContent = message;
      err.setAttribute('data-tone', 'error');
    };
    async function doSend() {
      if (busy || selected === null) return;
      // The window this send belongs to. Reopening «Scrivi» rebuilds the
      // form in the same panel and bumps the generation: from then on this
      // send is stale and never touches the UI (the key stays, so the same
      // text sent again from the new form reads back the same request).
      const generation = composerGeneration;
      const stale = () => generation !== composerGeneration || panel.parentNode == null;
      if (text.value.trim() === '') {
        showError('Scrivi il messaggio prima di inviarlo.');
        return;
      }
      setBusy(true);
      showStatus('');
      const payload = {
        spaceId,
        resource: navCtx.resource,
        id: navCtx.id,
        channel: selected.channel,
        text: text.value,
      };
      if (selected.connectionKey !== null) payload.connectionKey = selected.connectionKey;
      if (selected.channel === 'email' && subjectInput !== null && subjectInput.value.trim() !== '') {
        payload.subject = subjectInput.value.trim();
      }
      // Trimmed like the empty check above: a trailing space or newline
      // added after a pending send is still the same message.
      const sendKey = `${draftKey}\0${payload.channel}\0${payload.connectionKey ?? ''}\0${payload.subject ?? ''}\0${payload.text.trim()}`;
      // One key per message, never one slot per customer: a second message
      // sent while the first is still queued must not evict its key.
      const messageKey = composerSendKeys.get(sendKey) ?? freshMessageKey();
      composerSendKeys.set(sendKey, messageKey);
      payload.messageKey = messageKey;
      const sent = async () => {
        if (stale()) return;
        composerSendKeys.delete(sendKey);
        composerDrafts.delete(draftKey);
        toast('Messaggio in consegna');
        // The re-read below keeps open windows through the in-place swap
        // (#612); the sent message's own window closes first, as it always
        // did, so the sent text never stays under a live Invia.
        composerGeneration += 1;
        if (panel.parentNode) panel.parentNode.removeChild(panel);
        await renderCard(navCtx.resource, navCtx.id);
      };
      try {
        await client.request('/api/customer-hub/messages', { method: 'POST', body: JSON.stringify(payload) });
        await sent();
        return;
      } catch (error) {
        if (stale()) return;
        if (!isSendPending(error)) {
          failSend(error, sendKey);
          return;
        }
        // The worker holds the message: say so and read the same request
        // back, never a second POST. The log carries the ids to trace it,
        // never the claim or the text.
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[bo] invio in attesa', { code: error.code, status: typeof error.status === 'number' ? error.status : null, requestId: error.requestId });
        }
        showStatus('In consegna: il messaggio è in coda. Non serve inviarlo di nuovo.');
        let pending = error;
        for (let round = 0; round < SEND_RESUME_ROUNDS; round += 1) {
          await wait(SEND_RESUME_EVERY_MS);
          // The panel was closed or reopened: stop reading back. The key
          // stays, so a re-tap after reopening still finds the same request.
          if (stale()) return;
          try {
            const query = `spaceId=${encodeURIComponent(spaceId)}&requestId=${encodeURIComponent(pending.requestId)}&claimId=${encodeURIComponent(pending.claimId)}`;
            await client.request(`/api/customer-hub/messages?${query}`);
            await sent();
            return;
          } catch (next) {
            if (stale()) return;
            if (isSendPending(next)) {
              pending = next;
              continue;
            }
            // The worker's verdict on the original send: failed or
            // cancelled. Only this ends the wait with an error.
            if (next?.code === 'BO_SEND_FAILED' || next?.code === 'BO_SEND_CANCELLED') {
              failSend(next, sendKey);
              return;
            }
            // A transient miss of the read itself (gateway, network, rate
            // limit, unreadable status): the message is still queued, keep
            // reading the same request.
            if (!isDefinitiveRefusal(next)) continue;
            // The read was refused outright: the send's outcome is unknown,
            // never «non inviato». The key stays for a safe re-tap.
            showStatus(SEND_UNCERTAIN);
            return;
          }
        }
        // Still queued: the key stays, so a re-tap finds the same request.
        if (stale()) return;
        showStatus('Ancora in coda: comparirà nella cronologia appena parte. Non serve inviarlo di nuovo.');
      } finally {
        if (!stale()) setBusy(false);
      }
    }
    function failSend(error, sendKey) {
      // Only a definitive answer drops the key and reads «non inviato»: a
      // refused request replayed under the same key would answer the same
      // refusal forever. An unknown outcome (gateway timeout, 5xx, 408/425/
      // 429, network) keeps the key — the first request may still be queued,
      // and a re-tap under the same key cannot mail twice.
      if (!isDefinitiveRefusal(error) && error?.code !== 'BO_SEND_FAILED' && error?.code !== 'BO_SEND_CANCELLED') {
        humanReadError(error, { failed: SEND_UNCERTAIN });
        showStatus(SEND_UNCERTAIN);
        return;
      }
      composerSendKeys.delete(sendKey);
      const logged = humanReadError(error, { failed: 'Messaggio non inviato. Riprova più tardi.' });
      const formErrors = apiErrorToFormErrors(error);
      showError(formErrors.fields.text ?? logged);
    }
  }
    // Voce 714433c2: «Nuova offerta» and «Nuovo appuntamento» start with
    // this customer already chosen, in a window over the scheda; without a
    // named record they open their screens unpicked instead of inventing a
    // customer.
    const pick = customerPickFor(navCtx, card);
    // The manual voice of the Offerta menu: Dan 06/11, the offer is written
    // where the customer is — a window over the scheda like «Scrivi», never
    // a jump to another page. Only one window at a time: the composer steps
    // aside (its draft is kept).
    const openManualOffer = () => {
      if (pick === null) {
        navigate('#/modules/opportunity/new');
        return;
      }
      closeSchedaWindows('data-offer-panel');
      openOfferPanel({
        doc,
        host: mount,
        client,
        issueKey: () => submissions.issueKey(),
        card,
        navCtx,
        company: pick.company,
        spaceId: activeSpaceId(),
        toast,
        // backlog:2a214b66fe12: the new offer shows at once, then only the
        // profile (where the offer section reads) is read again.
        onCreated: (created) => {
          void refreshParts(navCtx.resource, navCtx.id, ['profile'], (loaded) => withOpportunity(loaded, created));
        },
      });
    };
    // Voce 2c1c0e149cf9: the prototype's double option — «Offerta» opens the
    // same «Crea con l'AI / Compila manualmente» menu as the other creation
    // points (MEM_ACC_REUSE: uiAddOption voices, like the pipeline «Nuova
    // offerta» and the Clienti add menu), never a direct «Nuova offerta».
    const offerWrap = el('div', 'ui-conn-addwrap bo-scheda-offerwrap');
    const offer = tile('Offerta', 'offerta');
    offer.setAttribute('type', 'button');
    offer.setAttribute('data-action', 'new-offer');
    offer.setAttribute('aria-haspopup', 'menu');
    offer.setAttribute('aria-expanded', 'false');
    const offerMenu = el('div', 'ui-add-menu ui-conn-addmenu hidden');
    offerMenu.setAttribute('role', 'menu');
    const offerMenuHidden = () => String(offerMenu.getAttribute('class') ?? '').split(/\s+/).includes('hidden');
    const syncOfferMenu = () => offer.setAttribute('aria-expanded', offerMenuHidden() ? 'false' : 'true');
    // backlog:818092e31a15: opening the menu moves focus to its first
    // voice; Freccia giù on the button enters that voice, Esc closes and
    // gives focus back to the button.
    const focusOfferFirstVoice = () => {
      const first = offerMenu.querySelector('button');
      if (typeof first?.focus === 'function') first.focus();
    };
    const openOfferMenu = () => {
      offerMenu.setAttribute('class', 'ui-add-menu ui-conn-addmenu');
      syncOfferMenu();
      focusOfferFirstVoice();
    };
    const closeOfferMenu = (refocus = false) => {
      offerMenu.setAttribute('class', 'ui-add-menu ui-conn-addmenu hidden');
      syncOfferMenu();
      if (refocus && typeof offer.focus === 'function') offer.focus();
    };
    offer.addEventListener('click', () => {
      if (offerMenuHidden()) openOfferMenu();
      else closeOfferMenu();
    });
    offer.addEventListener('keydown', (event) => {
      if (event?.key === 'ArrowDown') {
        event.preventDefault?.();
        if (offerMenuHidden()) openOfferMenu();
        else focusOfferFirstVoice();
      } else if (event?.key === 'Escape') closeOfferMenu(true);
    });
    offerMenu.addEventListener('keydown', (event) => { if (event?.key === 'Escape') closeOfferMenu(true); });
    const offerAiName = typeof card?.name === 'string' && card.name.trim() !== '' ? card.name.trim() : 'questo cliente';
    const offerAi = uiAddOption(doc, {
      kind: 'ai', title: "Crea con l'AI", line: 'Descrivi l\u2019offerta all\u2019assistente',
      attrs: { 'data-voice': 'ai' },
    });
    offerAi.addEventListener('click', () => {
      closeOfferMenu();
      if (onAskAi) onAskAi('scheda-cliente', `Voglio creare un\u2019offerta per ${offerAiName} (${navCtx.resource}/${navCtx.id}): ti incollo i dettagli.`, { resource: navCtx.resource, id: navCtx.id });
      else toast('Apri la barra AI (⌘K) e descrivi l\u2019offerta che vuoi creare.');
    });
    const offerManual = uiAddOption(doc, {
      kind: 'manual', title: 'Compila manualmente', line: 'Voci, importo e scadenza',
      attrs: { 'data-voice': 'manual' },
    });
    offerManual.addEventListener('click', () => {
      closeOfferMenu();
      openManualOffer();
    });
    offerMenu.appendChild(offerAi);
    offerMenu.appendChild(offerManual);
    offerWrap.appendChild(offer);
    offerWrap.appendChild(offerMenu);
    // The wrap joins the row below, after Appuntamento — the prototype order
    // (voce 2c1c0e149cf9): Chiama, WhatsApp, Email, Appuntamento, Offerta,
    // ✦ Chiedi all'AI.
    const appointment = tile('Appuntamento', 'appuntamento');
    appointment.setAttribute('type', 'button');
    appointment.setAttribute('data-action', 'new-appointment');
    // Dan 11/11: the appointment is booked where the customer is — a
    // window over the scheda like «Nuova offerta», never a jump to the
    // Calendario. Without a named record the Calendario opens unpicked.
    appointment.addEventListener('click', () => {
      if (pick === null) {
        navigate('#/calendario');
        return;
      }
      closeSchedaWindows('data-appointment-panel');
      openAppointmentPanel({
        doc,
        host: mount,
        client,
        issueKey: () => submissions.issueKey(),
        customer: { resource: pick.resource, id: pick.id, name: pick.name },
        spaceId: activeSpaceId(),
        toast,
        // Review #776 (P2): only while this customer is still on screen.
        onBooked: () => {
          // backlog:2a214b66fe12: the booking reads in the cronologia
          // («Prossimo appuntamento»): only the cronologia is read again.
          if (shownKey === `${navCtx.resource}/${navCtx.id}`) void refreshParts(navCtx.resource, navCtx.id, ['timeline']);
        },
      });
    });
    row.appendChild(appointment);
    // Voce 2c1c0e149cf9: the prototype order — Appuntamento before Offerta
    // (Chiama, WhatsApp, Email, Appuntamento, Offerta, ✦ Chiedi all'AI).
    row.appendChild(offerWrap);
    // Voce 2f2d22f2: the prototype's sixth tile — the same AI voice as
    // Dettagli (voce d525f4aa48b2): the BO-F0-04 bar with this customer
    // already in the context. Without a named record there is no context
    // to open, so the tile stays out like the creation tiles' windows do.
    if (typeof navCtx?.resource === 'string' && navCtx.resource !== ''
      && typeof navCtx?.id === 'string' && navCtx.id !== '') {
      const ask = tile("✦ Chiedi all'AI", 'ai');
      ask.setAttribute('type', 'button');
      // Voce 2c1c0e149cf9: the AI tile wears the assistant's violet, never
      // the plain tile style — same tokens as the Dettagli AI voice. The
      // violet joins the tile's own classes (el() gave it the ui-* one),
      // never replaces them (BO-F6-09: every control carries the system).
      ask.setAttribute('class', `${ask.getAttribute('class') ?? ''} bo-scheda-tile-ai`.trim());
      ask.setAttribute('data-action', 'quick-ask-ai');
      ask.setAttribute('title', 'Chiedi all\u2019assistente con questo cliente nel contesto (⌘K)');
      ask.addEventListener('click', () => {
        const name = typeof card?.name === 'string' && card.name.trim() !== '' ? card.name.trim() : 'senza nome';
        if (onAskAi) onAskAi('scheda-cliente', `Cliente ${name} (${navCtx.resource}/${navCtx.id})`, { resource: navCtx.resource, id: navCtx.id });
        else toast('Apri la barra AI (⌘K) e descrivi cosa vuoi fare per questo cliente.');
      });
      row.appendChild(ask);
    }
    box.appendChild(row);
  }

  function linkedIdentities(box, profile, timeline, profileError = null, timelineError = null) {
    // Voce 1a066ddfe42a: every identity reads as plain Italian — a resource
    // label and a role label, never a bare id or UUID. The English cluster
    // note stays in the API response, never on screen.
    // Voce 59def6cb805d (C10): one row per observed channel — the badge the
    // prototype paints plus the handle the outside world called this customer.
    // Only systems with an Italian label read on screen (the enrichment-only
    // `google-contacts` system and UUID handles never do); a sync direction
    // (`↔ sincronizzato` / `← in entrata`) is NOT printed here because the
    // profile carries no connector direction — that needs the
    // channel-connection exposure of arch fetta 3, noted in the PR.
    // Voce 826e377c, read-only since the owner split manual Collega/Scollega
    // into a follow-up voce: the rows list only the channels observed on the
    // customer's own messages (the timeline the scheda already loads), so
    // messages list their number, handle or address with no buttons.
    box.appendChild(el('h4', undefined, 'Identità collegate'));
    // Voce 908f2eb9bbfb, review round 2: a failed profile read fails this
    // section too — hiding it would read as "no identities", which is a
    // different claim from "the read failed".
    if (profileError) {
      readError(box, profileError, 'Le identità non si sono potute leggere. Riprova più tardi.');
      return;
    }
    const cluster = profile?.canonicalIdentity;
    if (!cluster) {
      box.appendChild(el('p', 'bo-muted', 'identità non leggibili: il profilo non è disponibile'));
      return;
    }
    // Voce 826e377c review giro-6 (P1 head f1ed030c): a timeline read
    // failure must not claim knowledge of zero channels — merging null
    // yields zero rows and the zero-row branch would print 'nessun canale
    // osservato' beside the failure notice. The section names the failure
    // and stops: no count, no empty claim, no rows.
    if (timelineError) {
      readError(box, timelineError, 'I canali osservati non si sono potuti leggere. Riprova più tardi.');
      return;
    }
    const merged = mergeLinkedIdentities(timeline);
    // Voce 826e377c review giro-7 (P2 head 3c77ca1): the count is exact
    // only on a complete read. An unavailable timeline (honest 404: the
    // package is not composed) names its state instead of zero channels;
    // a truncated page names itself partial instead of an exact total.
    if (merged.available !== true) {
      box.appendChild(el('p', 'bo-muted', 'I canali osservati non sono disponibili.'));
      return;
    }
    const count = merged.channelCount;
    box.appendChild(el('p', 'bo-muted',
      merged.rows.length === 0
        ? 'Nessun canale osservato'
        : (merged.complete === true
          ? `${count} ${count === 1 ? 'canale' : 'canali'}`
          : `${count} ${count === 1 ? 'canale' : 'canali'} (elenco parziale)`)));
    // Voce a5fb0770: alias spellings share one mailbox — Gmail, Email and
    // Outlook read the union of their passages, Messenger the Facebook one —
    // so an Email row never reads «→ in uscita» alone while arrivals sit
    // under another spelling. Review #966: the union is keyed by counted
    // channel plus normalized handle, never by counted channel alone —
    // inbound on one mailbox plus outbound on another read ↔ on both rows
    // otherwise. Entries without a usable handle feed the handle-less bucket
    // their handle-less row reads.
    const directions = new Map();
    for (const entry of (Array.isArray(timeline?.entries?.items) ? timeline.entries.items : [])) {
      const system = String(entry?.channel ?? '').toLowerCase();
      if (system === '') continue;
      const direction = String(entry?.direction ?? '');
      if (direction !== 'inbound' && direction !== 'outbound') continue;
      const counted = cardCountedChannel(system);
      const remote = typeof entry?.remoteHandle === 'string' && entry.remoteHandle.trim() !== ''
        && !isUuid(entry.remoteHandle) ? normalizeIdentityHandle(system, entry.remoteHandle) : '';
      const key = `${counted}|${remote}`;
      const union = directions.get(key) ?? { in: false, out: false };
      if (direction === 'inbound') union.in = true;
      else union.out = true;
      directions.set(key, union);
    }
    const partial = merged.complete !== true ? ' (elenco parziale)' : '';
    /** @type {Array<{ node: any, counted: string, both: boolean, traffic: string }>} */
    const syncLines = [];
    for (const row of merged.rows) {
      const { system } = row;
      const line = el('p', 'bo-scheda-identity');
      line.setAttribute('data-channel', system);
      line.setAttribute('data-source', row.source);
      const known = Object.hasOwn(CARD_CHANNEL_MARKS, system);
      line.appendChild(el('span', `bo-scheda-chan bo-tile-${known ? system : 'other'}`, known ? CARD_CHANNEL_MARKS[system] : '·'));
      line.appendChild(el('span', undefined, row.externalId == null
        ? ` ${channelLabel(system)} · senza identificativo`
        : ` ${channelLabel(system)} · ${row.externalId}`));
      // Voce 59def6cb805d (C10): the prototype's sync line, from what the
      // passages on this channel prove — both directions seen reads
      // «↔ in entrata e in uscita», received only «← in entrata», sent only
      // «→ in uscita». A channel with no directed passage says nothing.
      // Review #650 (P2): the directions come from the entries page, so on
      // a truncated read a single direction is not exhaustive — the other
      // may sit on a later page. Both seen is proven either way; one seen
      // names the partial list, the same honesty standard as the count.
      // Voce a5fb0770: an in-only channel never reads outbound — the cap
      // comes from the shared matrix (`directionOf` in admin-connectors.js),
      // never from a hardcoded channel name, so a future in-only channel is
      // capped too. Voice keeps its outbound: operator calls («Chiama») are
      // real outbound traffic, and the tests fix it (59def6cb805d C10 phone
      // row plus the voice/site-form tests below).
      const counted = cardCountedChannel(system);
      const key = row.externalId == null
        ? `${counted}|`
        : `${counted}|${normalizeIdentityHandle(system, row.externalId)}`;
      const seen = directions.get(key) ?? { in: false, out: false };
      const inbound = seen.in === true;
      const outbound = seen.out === true && !(directionOf(counted) === 'in-only' && counted !== 'voice');
      const traffic = inbound && outbound ? '↔ in entrata e in uscita'
        : inbound ? `← in entrata${partial}` : outbound ? `→ in uscita${partial}` : null;
      if (traffic !== null) {
        // Voce a5fb0770: the channel state arrives after the paint
        // (/api/connectors is the last read). Until it lands the line is a
        // placeholder, never a claim the state then corrects: the final
        // text lands once, traffic then linked or unlinked.
        // backlog:e381c48581fa: both directions seen prove traffic, not a
        // sync. «↔ sincronizzato» needs the channel linked in the space (the
        // shared `channelState`); a channel known unlinked says so.
        const node = el('span', 'bo-scheda-identity-sync', '…');
        line.appendChild(node);
        syncLines.push({ node, counted, both: inbound && outbound, traffic });
      }
      box.appendChild(line);
    }
    if (syncLines.length > 0) {
      void readSpaceChannels().then((space) => {
        for (const entry of syncLines) {
          if (space === null) {
            entry.node.textContent = entry.traffic;
            continue;
          }
          const linked = channelState(entry.counted, space).state === 'collegato';
          // backlog:9790f4df7a93: one synced rule for both views — zero or
          // unknown events never read sincronizzato, even with two-way
          // traffic and a fresh update. «non collegato» only when known
          // (review #819 P2): with the profile unread a Profilo link cannot
          // be ruled out, so the line keeps the traffic it saw.
          entry.node.textContent = identitySyncText({
            linked,
            both: entry.both,
            traffic: entry.traffic,
            received: activityReceived(space.activity, entry.counted),
            profileRead: space.profileRead,
          });
        }
      });
    }
    // Voce 785428ec3de0: a customer with no union reads nothing here — no
    // technical line, no lone «scheda principale» row. The union block shows
    // only when several schede are linked as the same person.
    const members = cluster.linked === true && Array.isArray(cluster.members) ? cluster.members : [];
    if (cluster.linked === true) {
      box.appendChild(el('p', 'bo-muted',
        `${members.length} ${members.length === 1 ? 'scheda' : 'schede'} della stessa persona`));
    }
    for (const member of members) {
      const line = el('p', 'bo-scheda-identity');
      line.setAttribute('data-member', `${member?.resource ?? ''}:${member?.id ?? ''}`);
      const role = roleLabel(member?.role);
      line.appendChild(el('strong', undefined,
        role ? `${resourceLabel(member?.resource)} · ${role}` : resourceLabel(member?.resource)));
      // BO-F1-06: the motivation the decider recorded, with who and when —
      // never a bare id the operator has to trust.
      if (typeof member?.reason === 'string' && member.reason !== '') {
        line.appendChild(el('span', undefined, ` — ${member.reason}`));
      } else {
        line.appendChild(el('span', 'bo-muted', ' — motivazione non registrata'));
      }
      const when = dateParts(member?.decidedAt);
      if (isHumanHandle(member?.decidedBy?.id) || when) {
        const who = isHumanHandle(member?.decidedBy?.id) ? `da ${String(member.decidedBy.id).trim()}` : 'da un operatore';
        line.appendChild(el('span', 'bo-muted', ` (${when ? `${who} il ${when}` : who})`));
      }
      box.appendChild(line);
    }
    // Voce 59def6cb805d (C11): the prototype's violet note under the
    // identities — the union motivation the decider recorded, never an
    // invented one. Voce d525f4aa48b2: the ✦ phrase reads exactly once —
    // distinct recorded reasons join into one note, never one note each.
    // With no linked union, or no recorded reason, no note is shown.
    if (cluster.linked === true) {
      const reasons = [...new Set(members
        .map((member) => (typeof member?.reason === 'string' ? member.reason.trim() : ''))
        .filter((reason) => reason !== ''))];
      if (reasons.length > 0) {
        box.appendChild(el('p', 'bo-scheda-union-note', `✦ ${reasons.join(' · ')}`));
      }
    }
  }

  /**
   * Voce 714433c2: in-place edit of Dettagli for contact subjects. The form
   * edits what the section shows (Nome, Cognome, Email); company records
   * have no update path yet, so a company scheda keeps no Modifica button
   * (remaining). Salva PATCHes the contact and re-reads the card; Annulla
   * drops the edits by re-reading too, so nothing stale stays on screen.
   */
  function details(box, card, profile, editCtx, profileError = null) {
    box.appendChild(el('h4', undefined, 'Dettagli'));
    // Voce 908f2eb9bbfb: the profile failing must not fail the scheda. The
    // facts below join the card with the profile, so without the profile
    // they cannot be shown — but the name (header, from the card) and the
    // timeline stay, and only Dettagli names the failure.
    if (profileError) {
      readError(box, profileError, 'I dettagli non si sono potuti leggere. Riprova più tardi.');
      return;
    }
    const fact = (label, value) => {
      const row = el('p', 'bo-scheda-fact');
      row.appendChild(el('span', 'bo-scheda-fact-label', label));
      row.appendChild(el('span', undefined, value));
      box.appendChild(row);
    };
    // backlog:06457e5c9717: an empty field is hidden or invites the add —
    // never a bare «non disponibile». The edit path below opens the same
    // Dettagli form, with the cursor in the email field.
    const contact = profile?.identity?.contact ?? null;
    const canEdit = editCtx && card?.subject?.resource === 'contact'
      && contact && typeof contact.id === 'string' && contact.id !== '';
    // Dan 06/11: Annulla puts this card back as it was — no reload of the
    // whole scheda (it used to blank for seconds and jump to the top).
    const restore = () => {
      while (box.firstChild) box.removeChild(box.firstChild);
      details(box, card, profile, editCtx, profileError);
    };
    const openForm = (focusName) => {
      // backlog:26afd13657c5: il form aperto non mostra la conferma
      // del salvataggio di prima — niente riga vecchia sotto i campi.
      detailsSavedKey = null;
      renderDetailsForm(box, card, contact, editCtx, restore);
      // backlog:fe9be5f0af4a: the cursor in the field, at the end.
      focusAtEnd(box.querySelector(`input[name="${focusName}"]`));
    };
    fact('Nome', card?.name ?? '—');
    if (shownCompanyName(card)) fact('Azienda', shownCompanyName(card));
    if (typeof card?.email === 'string' && card.email.trim() !== '') {
      fact('Email', card.email);
    } else if (canEdit) {
      const row = el('p', 'bo-scheda-fact');
      row.appendChild(el('span', 'bo-scheda-fact-label', 'Email'));
      const add = el('button', 'bo-campo-value is-empty', 'Aggiungi');
      add.setAttribute('type', 'button');
      add.setAttribute('aria-label', 'Aggiungi Email');
      add.addEventListener('click', () => openForm('email'));
      row.appendChild(add);
      box.appendChild(row);
    }
    const phone = card?.phone?.available === true && card.phone.value ? String(card.phone.value) : '';
    if (phone.trim() !== '') fact('Telefono', phone);
    fact('Stato', statusLabel(card?.status?.value));
    // Voce 1a066ddfe42a, P2 di review: «nessuna attività» è definitivo solo a
    // prove complete (le tre sezioni leggibili con conteggio esatto a zero),
    // altrimenti l'italiano resta onesto sulle verifiche mancanti.
    // Voce ebde30a307f2: moduli order/commercial-contract/subscription non
    // composti → la riga non compare (statusMicrocopy null); a moduli
    // composti ma illeggibili resta il messaggio temporaneo.
    const microcopy = statusMicrocopy(card, profile);
    if (microcopy !== null) box.appendChild(el('p', 'bo-muted', microcopy));
    const active = card?.activePackage;
    const activeItems = active?.available === true && Array.isArray(active.active) ? active.active : null;
    if (activeItems && activeItems.length > 0) {
      for (const item of activeItems) {
        const itemStatus = packageStatusLabel(item?.status);
        const itemName = typeof item?.name === 'string' && item.name !== '' ? item.name : 'pacchetto';
        fact('Pacchetto', itemStatus ? `${itemName} (${itemStatus})` : itemName);
      }
    } else if (active?.available === true && active.truncated !== true && active.countIsComplete !== false) {
      // A complete readable page with no active row: honestly none.
      // Anything else (not composed, truncated, a floor count) hides the line
      // instead of printing the English reason or a false "none".
      box.appendChild(el('p', 'bo-muted', 'Nessun pacchetto attivo'));
    }
    // Voce 714433c2: Modifica opens the in-place form below. Company
    // records have no update path yet, so a company scheda shows no button.
    // backlog:26afd13657c5: la conferma del salvataggio sta nei Dettagli,
    // sopra il bottone — vicina alla card salvata, non solo nel toast.
    if (detailsSavedKey !== null && editCtx
      && `${editCtx.resource}/${editCtx.id}` === detailsSavedKey) {
      const saved = el('p', 'bo-scheda-saved', 'Dati salvati.');
      saved.setAttribute('role', 'status');
      box.appendChild(saved);
    }
    if (canEdit) {
      // backlog:4cfa30c164ca: a natural-width button like the other
      // secondary voices — never stretched full-width by the card column.
      const edit = el('button', 'bo-scheda-details-edit', 'Modifica');
      edit.setAttribute('type', 'button');
      edit.setAttribute('data-action', 'edit-details');
      edit.addEventListener('click', () => openForm('firstName'));
      box.appendChild(edit);
      if (pendingDrafts && pendingDrafts.details) {
        const typed = pendingDrafts.details;
        renderDetailsForm(box, card, contact, editCtx, restore);
        for (const name of Object.keys(typed)) {
          const input = box.querySelector(`input[name="${name}"]`);
          if (input) input.value = typed[name];
        }
        if (typeof pendingDrafts.detailsFocus === 'string') {
          focusAtEnd(box.querySelector(`input[name="${pendingDrafts.detailsFocus}"]`));
        }
        return;
      }
    }
    // Voce d525f4aa48b2: the main AI voice of the scheda, beside Modifica.
    // It opens the BO-F0-04 bar with this customer already in the context —
    // the panel then proposes «cambia telefono in …» and «aggiungi nota: …»,
    // and every write still passes its own confirmation, on the panel for
    // the assistant actions and on Salva/Invia for the scheda forms. Company
    // schede get it too: the context is the shown subject, not the edit path.
    if (editCtx && typeof editCtx.resource === 'string' && editCtx.resource !== ''
      && typeof editCtx.id === 'string' && editCtx.id !== '') {
      const ask = el('button', 'bo-scheda-ask-ai', "✦ Chiedi all'AI");
      ask.setAttribute('type', 'button');
      ask.setAttribute('data-action', 'ask-ai');
      ask.setAttribute('title', 'Chiedi all\u2019assistente con questo cliente nel contesto (⌘K)');
      ask.addEventListener('click', () => {
        const name = typeof card?.name === 'string' && card.name.trim() !== '' ? card.name.trim() : 'senza nome';
        const customer = { resource: editCtx.resource, id: editCtx.id };
        if (onAskAi) onAskAi('scheda-cliente', `Cliente ${name} (${editCtx.resource}/${editCtx.id})`, customer);
        else toast('Apri la barra AI (⌘K) e descrivi cosa vuoi fare per questo cliente.');
      });
      box.appendChild(ask);
    }
  }

  /**
   * Voce 714433c2: the Dettagli edit form. Salva PATCHes the contact and
   * re-reads the whole card (the same reload the section helpers use), so a
   * saved value is the server's value, never an optimistic copy. Annulla
   * drops the edits by re-reading too, so nothing stale stays on screen. A
   * refused save keeps the form with the server's Italian error, never a
   * blank card.
   */
  function renderDetailsForm(box, card, contact, editCtx, restore = null) {
    while (box.firstChild) box.removeChild(box.firstChild);
    box.appendChild(el('h4', undefined, 'Dettagli'));
    const field = (label, name, value) => {
      const labelNode = el('label', 'bo-scheda-field-label', label);
      const input = el('input');
      input.setAttribute('name', name);
      input.value = value;
      // What the form opened with: a re-read keeps only what differs from it.
      input.setAttribute('data-initial', value);
      input.setAttribute('aria-label', label);
      box.appendChild(labelNode);
      box.appendChild(input);
      return input;
    };
    const firstInput = field('Nome', 'firstName',
      typeof contact.firstName === 'string' ? contact.firstName : '');
    const lastInput = field('Cognome', 'lastName',
      typeof contact.lastName === 'string' ? contact.lastName : '');
    const emailInput = field('Email', 'email',
      typeof contact.email === 'string' ? contact.email : '');
    const error = el('small', 'field-error', '');
    const row = el('div', 'bo-scheda-form-actions');
    const save = el('button', undefined, 'Salva');
    save.setAttribute('type', 'button');
    save.setAttribute('data-action', 'save-details');
    const cancel = el('button', undefined, 'Annulla');
    cancel.setAttribute('type', 'button');
    cancel.setAttribute('data-action', 'cancel-details');
    row.appendChild(save);
    row.appendChild(cancel);
    box.appendChild(row);
    box.appendChild(error);
    // Production 07/11: one Salva sent PATCH /contacts/<id> twice. The
    // guard is the view's, not this form's: a second handler, a second form
    // on the same contact (a re-render that raced) or a double tap all find
    // the PATCH already in flight and send nothing.
    const flightKey = `PATCH contact ${contact.id}`;
    let busy = false;
    const doSave = () => uiBusy(save, 'Salvo…', async () => {
      if (busy || detailsInFlight.has(flightKey)) return;
      busy = true;
      detailsInFlight.add(flightKey);
      save.disabled = true;
      error.textContent = '';
      try {
        await client.request(`/api/contacts/${encodeURIComponent(contact.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            firstName: firstInput.value,
            lastName: lastInput.value,
            email: emailInput.value,
          }),
        });
        detailsInFlight.delete(flightKey);
        // backlog:26afd13657c5: la conferma vive nei Dettagli, dove sta
        // l'occhio — restore() la dipinge lì, poi la rilettura la tiene.
        detailsSavedKey = `${editCtx.resource}/${editCtx.id}`;
        if (typeof restore === 'function') restore();
        // backlog:2a214b66fe12: the new name and email show at once; then
        // only the card and the profile are read again.
        const typed = { firstName: firstInput.value, lastName: lastInput.value, email: emailInput.value };
        const refreshed = refreshParts(editCtx.resource, editCtx.id, ['card', 'profile'],
          (loaded) => withContactDetails(loaded, typed));
        toast('Dati salvati');
        await refreshed;
      } catch (err) {
        const refusal = detailsRefusalText(err);
        error.textContent = refusal;
        toast(refusal, true);
      } finally {
        detailsInFlight.delete(flightKey);
        busy = false;
        save.disabled = false;
      }
    });
    const doCancel = async () => {
      if (typeof restore === 'function') {
        restore();
        return;
      }
      // Nothing was written: the scheda comes back from what it shows.
      await repaintShown(editCtx.resource, editCtx.id);
    };
    save.addEventListener('click', doSave);
    cancel.addEventListener('click', doCancel);
    // backlog:82235e46e3e9: Invio saves and Esc cancels, from any field. A
    // save in flight is not cancelled under it: Esc waits for the answer.
    for (const input of [firstInput, lastInput, emailInput]) {
      input.addEventListener('keydown', (event) => {
        if (event?.isComposing) return;
        if (event?.key === 'Enter') {
          event.preventDefault?.();
          void doSave();
        } else if (event?.key === 'Escape' && !busy) {
          event.preventDefault?.();
          void doCancel();
        }
      });
    }
    void card;
  }

  /**
   * Campi personalizzati (backlog:434cc39a): every space-wide field with
   * this customer's value, editable in place, plus «+ Aggiungi campo». An
   * edit rewrites the single row and re-reads the whole card, so a reload
   * reads the edit. A failed read hides the section, never the scheda.
   * @param {any} box
   * @param {{defs: any, values: any, resource: string, id: string}} ctx
   */
  function customFields(box, ctx) {
    if (!Array.isArray(ctx?.defs)) return false;
    if (ctx.defs.length === 0 && !Array.isArray(ctx?.values)) return false;
    box.appendChild(el('h4', undefined, 'Campi personalizzati'));
    const byKey = new Map((Array.isArray(ctx.values) ? ctx.values : []).map((row) => [row?.key, row]));
    for (const def of ctx.defs) {
      const row = el('p', 'bo-scheda-fact');
      row.appendChild(el('span', 'bo-scheda-fact-label', def?.label ?? def?.key ?? 'campo'));
      const shown = formatCustomValue(def, byKey.get(def?.key)?.value ?? null);
      // Restyle 19/11 (7de82665ac2a): the value itself opens the edit — no
      // «Modifica» button per field; an empty field reads «Aggiungi».
      const label = def?.label ?? def?.key ?? 'campo';
      const edit = el('button', shown == null ? 'bo-campo-value is-empty' : 'bo-campo-value', shown ?? 'Aggiungi');
      edit.setAttribute('type', 'button');
      edit.setAttribute('data-action', `edit-field:${def?.key ?? ''}`);
      edit.setAttribute('aria-label', shown == null ? `Aggiungi ${label}` : `Modifica ${label}: ${shown}`);
      edit.addEventListener('click', () => renderFieldForm(box, ctx, def));
      row.appendChild(edit);
      box.appendChild(row);
    }
    const add = el('button', 'bo-campo-add-btn', '+ Aggiungi campo');
    add.setAttribute('type', 'button');
    add.setAttribute('data-action', 'add-field');
    const openAdd = (draft = null) => {
      if (box.querySelector?.('.bo-campo-add')) return;
      const form = addFieldForm(el, {
        onDefine: async (input) => {
          const created = await defineField(client, input);
          await renderCard(ctx.resource, ctx.id);
          toast('Campo creato: ora è in tutte le schede, nei filtri e nelle colonne.');
          return created;
        },
      });
      form.cancel.addEventListener('click', async () => {
        await renderCard(ctx.resource, ctx.id);
      });
      box.appendChild(form.wrap);
      if (draft !== null) {
        for (const [name, value] of Object.entries(draft)) {
          const input = form.wrap.querySelector?.(`[name="${name}"]`);
          if (input) {
            input.value = value;
            // The type select shows the options field for «Scelta».
            if (typeof input.dispatchEvent === 'function' && typeof Event === 'function') input.dispatchEvent(new Event('change'));
            else input.dispatch?.('change');
          }
        }
      }
    };
    add.addEventListener('click', () => openAdd());
    box.appendChild(add);
    // Review Muse #835 (P2): what was being typed comes back after a repaint.
    const kept = pendingDrafts;
    if (kept?.fieldAdd) openAdd(kept.fieldAdd);
    const editingDef = kept?.field ? ctx.defs.find((def) => def?.key === kept.field.key) : null;
    if (editingDef) renderFieldForm(box, ctx, editingDef, kept.field.value);
    return true;
  }

  /** In-place edit of one custom-field value: Salva rewrites the single row. */
  function renderFieldForm(box, ctx, def, draft = undefined) {
    while (box.firstChild) box.removeChild(box.firstChild);
    box.setAttribute('data-editing-field', String(def?.key ?? ''));
    const classes = String(box.getAttribute('class') ?? '');
    if (!classes.split(/\s+/).includes('bo-campo-editing')) box.setAttribute('class', `${classes} bo-campo-editing`.trim());
    // Verifica Mac 20/11 07:29Z: Salva (200) or Annulla must close the
    // editor. The repaint below re-reads open editors as drafts
    // (readDrafts, review #835), so the editing marks go first — otherwise
    // the repaint brings the same editor back and it never closes.
    const closeEditor = () => {
      box.removeAttribute('data-editing-field');
      const now = String(box.getAttribute('class') ?? '').split(/\s+/).filter((name) => name !== '' && name !== 'bo-campo-editing');
      box.setAttribute('class', now.join(' '));
    };
    box.appendChild(el('h4', undefined, 'Campi personalizzati'));
    const rows = Array.isArray(ctx.values) ? ctx.values : [];
    const current = rows.find((row) => row?.key === def?.key)?.value ?? null;
    const entry = fieldControl(el, def, draft !== undefined ? draft : current);
    box.appendChild(entry.wrap);
    const row = el('div', 'bo-scheda-form-actions');
    const save = el('button', undefined, 'Salva');
    save.setAttribute('type', 'button');
    save.setAttribute('data-action', 'save-field-value');
    const cancel = el('button', undefined, 'Annulla');
    cancel.setAttribute('type', 'button');
    cancel.setAttribute('data-action', 'cancel-field-value');
    row.appendChild(save);
    row.appendChild(cancel);
    box.appendChild(row);
    let busy = false;
    save.addEventListener('click', () => uiBusy(save, 'Salvo…', async () => {
      if (busy) return;
      busy = true;
      entry.setError('');
      try {
        await saveFieldValue(client, {
          resource: ctx.resource, id: ctx.id, key: def?.key, value: entry.read(),
        });
        toast('Campo salvato');
        closeEditor();
        await renderCard(ctx.resource, ctx.id);
      } catch (err) {
        entry.setError(fieldValueRefusalText(err));
        busy = false;
      }
    }));
    cancel.addEventListener('click', async () => {
      closeEditor();
      await renderCard(ctx.resource, ctx.id);
    });
  }

  const ENRICHED_FIELD_LABELS = Object.freeze({
    firstName: 'Nome', lastName: 'Cognome', role: 'Ruolo', companyName: 'Azienda', phone: 'Telefono',
  });
  const ENRICHMENT_SOURCE_LABELS = Object.freeze({
    'google-contacts': 'Contatti Google', 'email-signature': 'firma email',
    'channel-message': 'messaggio', 'company-website': 'sito azienda',
  });

  function enriched(box, enrichment, reload, enrichmentError = null, ctx = null, proposals = null) {
    // BO-F4-03, ref "05 Scheda cliente": every enriched datum cites the free
    // source that filled it and its observation date; an opted-out customer
    // reads as opted out, never as empty; no row without a recorded source
    // is ever shown. Values are text, never markup.
    // Backlog e5e3e886 (supera C13): the ghost `Aggiorna` button STARTS one
    // extraction run — a POST the network shows — instead of re-reading the
    // same GET. While the run is in flight the section reads `Estraggo…`;
    // a run that answers nothing refuses in time with the retry line, never
    // a wait without end. With no messages the button sends nothing and one
    // outcome lands with the re-read — never `Estraggo…`, never a busy label.
    // When the run lands
    // the section re-reads the facts and lists the stored
    // proposals beside them, each with its source. Without an AI adapter on
    // this deployment the run refuses before doing anything and the button
    // says the AI is off — `Nessun dato nuovo` now means the run happened
    // and found nothing. A failed run is the Italian retry sentence, and
    // the section keeps its previous rows. Accepting or dismissing a
    // proposal is a later voce (it needs the decide route first).
    box.appendChild(el('h4', undefined, "Arricchito dall'AI"));
    // Voce 908f2eb9bbfb: a failed enrichment read fails only this section,
    // never the scheda.
    if (enrichmentError) {
      readError(box, enrichmentError, "I dati arricchiti non si sono potuti leggere. Riprova più tardi.");
      return;
    }
    const extract = ctx !== null && typeof ctx === 'object' ? ctx.extract ?? null : null;
    const sourcesOf = ctx !== null && typeof ctx === 'object' ? ctx.timeline ?? null : null;
    if (typeof reload === 'function' && typeof extract === 'function') {
      // Backlog e5e3e886, review #853 giro 1 (P2): the run outlives this
      // paint — a repaint while it flies (a note save repaints the card)
      // must neither start a second run nor land in the detached box.
      const runKey = ctx !== null && typeof ctx === 'object' && typeof ctx.key === 'string' ? ctx.key : null;
      const refresh = el('button', 'bo-scheda-refresh', 'Aggiorna');
      refresh.setAttribute('type', 'button');
      refresh.setAttribute('data-action', 'refresh-enrichment');
      let busy = false;
      refresh.addEventListener('click', async () => {
        if (busy || (runKey !== null && enrichmentRuns.has(runKey))) return undefined;
        // Backlog e5e3e886, seguito 18/11 (prova del Mac 18/11 21:1xZ): with
        // no messages there is nothing to extract — one outcome per click
        // and the button back at once: the warning alone used to be covered
        // after 0,2 s by «Nessun dato nuovo» while the button stayed
        // «Aggiorno…» for 3,4 s. No busy label here — the button stays
        // «Aggiorna» while the re-read below flies under the same
        // single-flight guard as the extract run. The single outcome lands
        // with the re-read (arbitrato #853 P1, voce b9f6a2b58e00): changed
        // facts read «Dati aggiornati», unchanged facts the no-message
        // warning — never «Nessun dato nuovo», which now means a run
        // happened and found nothing, and never «Estraggo…».
        if (extractionSourcesFromTimeline(sourcesOf).length === 0) {
          busy = true;
          // Review rev-agent-crm-989-12ce3848de6a P2 (:3772): the re-read
          // without messages flies under the same single-flight guard as
          // the extract run — otherwise a repaint in flight lets two
          // reload()s race and lands the first answer in a detached box.
          // Backlog e5e3e886, VERIFIER_BACK 2026-11-18: the reload is not
          // an extract — it is tagged so the flying indicator never reads
          // «Estraggo…» for it, and the flight is released before any
          // landing paint, like the extract run below.
          const painted = lastShown;
          const flight = { kind: 'reload' };
          if (runKey !== null) enrichmentRuns.set(runKey, flight);
          try {
            let fresh;
            try {
              fresh = await withExtractionTimeout(reload(), ENRICHMENT_EXTRACT_TIMEOUT_MS, wait);
            } catch (error) {
              if (isExtractionTimeout(error)) {
                toast('Non ha risposto in tempo: riprova.', true);
                if (runKey !== null && enrichmentRuns.get(runKey) === flight) enrichmentRuns.delete(runKey);
                if (runKey !== null && lastShown !== null && lastShown !== painted && lastShown.key === runKey) {
                  paint(lastShown.key, lastShown.resource, lastShown.id, lastShown.loaded);
                }
              } else {
                toast(humanReadError(error, { failed: 'Qualcosa non ha funzionato. Riprova tra poco.' }), true);
              }
              return;
            }
            const before = JSON.stringify([enrichment?.optedOut ?? null, enrichment?.items ?? null]);
            const after = JSON.stringify([fresh?.optedOut ?? null, fresh?.items ?? null]);
            if (runKey !== null && enrichmentRuns.get(runKey) === flight) enrichmentRuns.delete(runKey);
            if (runKey !== null && lastShown !== null && lastShown !== painted && lastShown.key === runKey) {
              paint(lastShown.key, lastShown.resource, lastShown.id, lastShown.loaded);
            } else {
              while (box.firstChild) box.removeChild(box.firstChild);
              enriched(box, fresh, reload, null, ctx, null);
            }
            if (before === after) {
              toast('Non ci sono messaggi da cui estrarre: l\u2019AI parte dai messaggi del cliente.', true);
            } else {
              toast('Dati aggiornati');
            }
          } finally {
            busy = false;
            if (runKey !== null && enrichmentRuns.get(runKey) === flight) enrichmentRuns.delete(runKey);
          }
          return undefined;
        }
        return uiBusy(refresh, 'Estraggo…', async () => {
        busy = true;
        // The paint this click was painted on: landing anywhere else means
        // a repaint detached this box while the run flew.
        const painted = lastShown;
        // One POST per customer, however many paints happen while the run
        // flies; only the run that set it deletes it. Tagged as an extract
        // so the flying indicator reads «Estraggo…» only for a real run.
        const flight = { kind: 'extract' };
        if (runKey !== null) enrichmentRuns.set(runKey, flight);
        const release = () => {
          busy = false;
          if (runKey !== null && enrichmentRuns.get(runKey) === flight) enrichmentRuns.delete(runKey);
        };
        try {
          const sources = extractionSourcesFromTimeline(sourcesOf);
          const status = el('p', 'bo-scheda-extracting', 'Estraggo…');
          status.setAttribute('role', 'status');
          box.appendChild(status);
          let answer;
          try {
            // Backlog e5e3e886, seguito 17/11 (ANSWER 14/11 punto 2): a run
            // that answers nothing refuses in time with the retry line —
            // «Estraggo…» never spins without end.
            answer = await withExtractionTimeout(extract(sources), ENRICHMENT_EXTRACT_TIMEOUT_MS, wait);
          } catch (error) {
            if (isEnrichmentAiUnavailable(error)) {
              toast('L\u2019AI non \u00e8 attiva in questo spazio: accendila prima di riprovare \u00abAggiorna\u00bb.', true);
            } else if (isExtractionTimeout(error)) {
              toast('Non ha risposto in tempo: riprova.', true);
              // Review #989 (P2): a repaint may have detached this box while
              // the run flew, and its replacement shows the flying
              // «Estraggo…». The flight is over: release it before the
              // repaint below, or the new paint shows it again.
              if (runKey !== null && enrichmentRuns.get(runKey) === flight) enrichmentRuns.delete(runKey);
              if (runKey !== null && lastShown !== null && lastShown !== painted && lastShown.key === runKey) {
                paint(lastShown.key, lastShown.resource, lastShown.id, lastShown.loaded);
              }
            } else {
              toast(humanReadError(error, { failed: 'Qualcosa non ha funzionato. Riprova tra poco.' }), true);
            }
            return;
          } finally {
            if (status.parentNode) status.parentNode.removeChild(status);
          }
          // The run landed but the re-read failed: the stored proposals
          // stay stored (a later «Aggiorna» replays instead of doubling
          // them) and the section keeps its previous rows with the retry
          // line — never a silent old screen after a happened run.
          let fresh;
          try {
            // Review rev-agent-crm-989-12ce3848de6a P2 (:3848): the re-read
            // after a landed run flies under the same 60s deadline as the
            // extract — otherwise a hanging GET holds the flight forever and
            // every later «Aggiorna» no-ops with no retry line.
            fresh = await withExtractionTimeout(reload(), ENRICHMENT_EXTRACT_TIMEOUT_MS, wait);
          } catch (error) {
            if (isExtractionTimeout(error)) {
              toast('Non ha risposto in tempo: riprova.', true);
              if (runKey !== null && enrichmentRuns.get(runKey) === flight) enrichmentRuns.delete(runKey);
              if (runKey !== null && lastShown !== null && lastShown !== painted && lastShown.key === runKey) {
                paint(lastShown.key, lastShown.resource, lastShown.id, lastShown.loaded);
              }
            } else {
              toast(humanReadError(error, { failed: 'Qualcosa non ha funzionato. Riprova tra poco.' }), true);
            }
            return;
          }
          const freshProposals = Array.isArray(answer?.proposals) ? answer.proposals : [];
          // The flight is over before the landing paints, so the landing
          // paint never reads its own «Estraggo…» state.
          if (runKey !== null && enrichmentRuns.get(runKey) === flight) enrichmentRuns.delete(runKey);
          if (runKey !== null && lastShown !== null && lastShown !== painted && lastShown.key === runKey) {
            // A repaint detached this box while the run flew: the run lands
            // on the screen, never in the detached box.
            enrichmentProposals.set(runKey, freshProposals);
            try {
              paint(lastShown.key, lastShown.resource, lastShown.id, lastShown.loaded);
            } finally {
              enrichmentProposals.delete(runKey);
            }
          } else {
            while (box.firstChild) box.removeChild(box.firstChild);
            enriched(box, fresh, reload, null, ctx, freshProposals);
          }
          if (freshProposals.length > 0) {
            const count = freshProposals.length;
            toast(`L\u2019AI propone ${count} campo${count === 1 ? '' : 'i'} da decidere qui sotto.`);
          } else {
            // Backlog e5e3e886, arbitrato #853 P1: a run that proposes
            // nothing reports like main (voce b9f6a2b58e00) — «Dati
            // aggiornati» when the re-read changed the facts, «Nessun
            // dato nuovo» only when it did not.
            const before = JSON.stringify([enrichment?.optedOut ?? null, enrichment?.items ?? null]);
            const after = JSON.stringify([fresh?.optedOut ?? null, fresh?.items ?? null]);
            toast(before === after ? 'Nessun dato nuovo' : 'Dati aggiornati');
          }
        } finally {
          release();
        }
        });
      });
      box.appendChild(refresh);
      // Backlog e5e3e886, VERIFIER_BACK 2026-11-18: only a real extract run
      // reads «Estraggo…» — a no-message re-read in flight (kind 'reload')
      // never promises an extraction it did not start.
      const flyingFlight = runKey !== null ? enrichmentRuns.get(runKey) : undefined;
      if (flyingFlight !== undefined && flyingFlight.kind !== 'reload') {
        // A run this button did not start is still flying (a repaint
        // detached its box): the section still reads «Estraggo…», and the
        // button above no-ops until it lands.
        const flying = el('p', 'bo-scheda-extracting', 'Estraggo…');
        flying.setAttribute('role', 'status');
        box.appendChild(flying);
      }
    }
    const items = Array.isArray(enrichment?.items) ? enrichment.items : null;
    if (items === null) {
      box.appendChild(el('p', 'bo-muted', 'I dati arricchiti non si sono potuti leggere per questo cliente'));
      return;
    }
    if (enrichment?.optedOut) {
      const when = dateParts(enrichment.optedOut.optedOutAt);
      box.appendChild(el('p', 'bo-muted',
        `arricchimento disattivato${when ? ` il ${when}` : ''} (opt-out): nessun nuovo dato verrà salvato`));
    }
    // Backlog e5e3e886: the stored proposals land beside the facts, each
    // with the source that produced it — even when no fact is stored yet,
    // so a first run never reads as «Nessun dato arricchito ancora».
    // Accepting or dismissing one is a later voce (it needs the decide
    // route first): here they read as proposals, never as facts.
    // Backlog e5e3e886, review #853 giro 1 (P2): proposals a landed run
    // stored while a repaint detached its box, until the repaint that
    // shows them.
    const runKey = ctx !== null && typeof ctx === 'object' && typeof ctx.key === 'string' ? ctx.key : null;
    const pending = Array.isArray(proposals) ? proposals
      : runKey !== null ? enrichmentProposals.get(runKey) ?? [] : [];
    if (items.length === 0 && pending.length === 0) {
      box.appendChild(el('p', 'bo-muted', 'Nessun dato arricchito ancora'));
      // Restyle 19/11 (7de82665ac2a): the empty state says what the AI does.
      if (typeof extract === 'function') {
        box.appendChild(el('p', 'bo-muted bo-scheda-enrich-hint',
          'Con «Aggiorna» l’AI legge i messaggi di questo cliente e propone nome, ruolo, azienda e telefono, ognuno con la sua fonte.'));
      }
      return;
    }
    for (const item of items) {
      const label = ownLabel(ENRICHED_FIELD_LABELS, String(item?.field ?? '')) ?? String(item?.field ?? 'dato');
      const source = ownLabel(ENRICHMENT_SOURCE_LABELS, String(item?.source ?? '')) ?? String(item?.source ?? 'fonte non registrata');
      const when = dateParts(item?.observedAt);
      box.appendChild(el('p', 'bo-scheda-enriched',
        `${label}: ${String(item?.value ?? '—')} (fonte: ${source}${when ? ` · ${when}` : ''})`));
    }
    for (const proposal of pending) {
      const label = ownLabel(ENRICHED_FIELD_LABELS, String(proposal?.field ?? '')) ?? String(proposal?.field ?? 'dato');
      const source = ownLabel(ENRICHMENT_SOURCE_LABELS, String(proposal?.source ?? '')) ?? String(proposal?.source ?? 'fonte non registrata');
      const detail = typeof proposal?.sourceDetail === 'string' && proposal.sourceDetail.trim() !== ''
        ? ` · ${proposal.sourceDetail.trim().slice(0, 80)}` : '';
      const when = dateParts(proposal?.observedAt);
      box.appendChild(el('p', 'bo-scheda-proposal',
        `L\u2019AI propone: ${label}: ${String(proposal?.value ?? '—')} (fonte: ${source}${detail}${when ? ` · ${when}` : ''})`));
    }
  }

  /**
   * backlog:cb348c9fcaeb — «Modifica» and «Elimina» under the operator's own
   * note. Another member's note shows neither: only who wrote a note
   * corrects or withdraws it.
   * @param {any} item @param {{resource: string, id: string}} noteCtx
   */
  function noteCommands(item, noteCtx) {
    const bar = el('p', 'bo-scheda-note-actions');
    const edit = el('button', 'bo-scheda-note-action', 'Modifica');
    edit.setAttribute('type', 'button');
    edit.setAttribute('data-action', 'edit-note');
    edit.setAttribute('data-note-id', item.id);
    edit.addEventListener('click', () => {
      noteEditing = { key: `${noteCtx.resource}/${noteCtx.id}`, noteId: item.id, draft: null, error: '', focus: true };
      repaintIfShown(noteCtx.resource, noteCtx.id);
    });
    const drop = el('button', 'bo-scheda-note-action', 'Elimina');
    drop.setAttribute('type', 'button');
    drop.setAttribute('data-action', 'withdraw-note');
    drop.setAttribute('data-note-id', item.id);
    // The note leaves the screen at once; the withdrawal itself waits for
    // the «Annulla» window (withdrawNote).
    drop.addEventListener('click', () => uiBusy(drop, 'Elimino…', async () => {
      withdrawNote(noteCtx.resource, noteCtx.id, item.id);
    }));
    bar.appendChild(edit);
    bar.appendChild(drop);
    return bar;
  }

  /**
   * The note in place, editable: Invio saves, Maiusc+Invio goes to a new
   * line, Esc puts the note back as it was — like adding a note.
   * @param {any} item @param {{resource: string, id: string}} noteCtx
   */
  function noteEditor(item, noteCtx) {
    const editing = /** @type {NonNullable<typeof noteEditing>} */ (noteEditing);
    const form = el('div', 'bo-scheda-note-form bo-scheda-note-edit');
    const field = el('textarea', 'bo-scheda-note-input');
    field.setAttribute('name', 'noteEditBody');
    field.setAttribute('data-note-id', item.id);
    field.setAttribute('rows', '2');
    field.setAttribute('aria-label', 'Modifica la nota');
    const typed = pendingDrafts?.noteEdit?.noteId === item.id ? pendingDrafts.noteEdit.value : editing.draft;
    field.value = typeof typed === 'string' ? typed : String(item?.body ?? '');
    field.addEventListener('input', () => {
      if (noteEditing !== null && noteEditing.noteId === item.id) noteEditing.draft = String(field.value ?? '');
    });
    // backlog:fe9be5f0af4a: just opened, or the cursor was in it before a
    // repaint rebuilt it — the cursor goes (back) to the end of the text.
    if (editing.focus === true || (pendingDrafts?.noteEdit?.noteId === item.id && pendingDrafts.noteEdit.focused === true)) {
      editing.focus = false;
      focusAtEnd(field);
    }
    const row = el('div', 'bo-scheda-form-actions');
    const save = el('button', undefined, 'Salva');
    save.setAttribute('type', 'button');
    save.setAttribute('data-action', 'save-note-edit');
    const cancel = el('button', undefined, 'Annulla');
    cancel.setAttribute('type', 'button');
    cancel.setAttribute('data-action', 'cancel-note-edit');
    const error = el('small', 'field-error', editing.error ?? '');
    error.setAttribute('data-note-error', item.id);
    /** The refusal on the editor on screen (a repaint may have rebuilt it). @param {string} said */
    const say = (said) => {
      if (noteEditing !== null && noteEditing.noteId === item.id) noteEditing.error = said;
      const shown = mount.querySelector(`[data-note-error="${item.id}"]`) ?? error;
      shown.textContent = said;
    };
    const close = () => {
      noteEditing = null;
      repaintIfShown(noteCtx.resource, noteCtx.id);
    };
    const saveEdit = () => uiBusy(save, 'Salvo…', async () => {
      if (noteRevising) return;
      const live = mount.querySelector('[name="noteEditBody"]');
      const text = String((live?.getAttribute?.('data-note-id') === item.id ? live.value : field.value) ?? '');
      if (text.trim() === '') {
        say('Scrivi la nota prima di salvarla. Per toglierla usa «Elimina».');
        return;
      }
      if (text.trim().length > NOTE_MAX) {
        say(NOTE_TOO_LONG);
        return;
      }
      if (text === String(item?.body ?? '')) {
        close();
        return;
      }
      noteRevising = true;
      say('');
      try {
        await client.request('/api/customer-hub/notes/revise', {
          method: 'POST',
          body: JSON.stringify({ resource: noteCtx.resource, id: noteCtx.id, noteId: item.id, body: text }),
        });
        noteEditing = null;
        // The new wording shows at once; then only the cronologia is read again.
        const refreshed = refreshParts(noteCtx.resource, noteCtx.id, ['timeline'],
          (loaded) => withRevisedNote(loaded, item.id, text));
        toast('Nota modificata');
        await refreshed;
      } catch (failure) {
        if (noteEditing !== null && noteEditing.noteId === item.id) noteEditing.draft = text;
        const said = noteChangeRefusalText(failure, 'Nota non modificata. Riprova più tardi.');
        say(said);
        toast(said, true);
      } finally {
        noteRevising = false;
      }
    });
    save.addEventListener('click', saveEdit);
    cancel.addEventListener('click', close);
    field.addEventListener('keydown', (event) => {
      if (event?.key === 'Escape') {
        event.preventDefault?.();
        close();
        return;
      }
      if (event?.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault?.();
      void saveEdit();
    });
    form.appendChild(field);
    row.appendChild(save);
    row.appendChild(cancel);
    form.appendChild(row);
    form.appendChild(error);
    form.appendChild(el('p', 'bo-muted', 'Invio salva, Maiusc+Invio va a capo, Esc annulla.'));
    return form;
  }

  function timelineBox(box, timeline, noteCtx, profile = null, pipelines = [], profilePending = false, serviceNames = null, servicesReady = true) {
    // Voce 59def6cb805d (C14): the prototype names this section, not the
    // record kind behind it.
    box.appendChild(el('h4', undefined, 'Tutti i contatti'));
    // Restyle 19/11 (7de82665ac2a): the note and the dictation sit on top of
    // the cronologia, where the new note lands — no scrolling past every
    // row to write one.
    const composerSlot = noteCtx && typeof noteCtx.resource === 'string' && typeof noteCtx.id === 'string'
      ? el('div', 'bo-scheda-note-top') : null;
    if (composerSlot !== null) box.appendChild(composerSlot);
    // backlog:5346ab531538: a cancelled appointment reads in the cronologia
    // as its own row, under «Tutti» only (it has no channel), at the moment
    // it was cancelled — the slot left the calendar grid, not the history.
    // backlog:cb348c9fcaeb: a note whose «Elimina» waits for its «Annulla»
    // window is already gone from the screen.
    const timelineKey = noteCtx ? `${noteCtx.resource}/${noteCtx.id}` : null;
    const withdrawing = (item) => item?.entry === 'note' && timelineKey !== null
      && pendingWithdrawals.has(withdrawalKey(activeSpaceId(), noteCtx.resource, noteCtx.id, item.id));
    // backlog:26afd13657c5: the appointment rows wait for the listino —
    // while the services read is still in flight the cronologia paints
    // without them, so no row ever flashes the slug words first; they
    // join on the repaint the listino read triggers.
    const entries = [
      ...collapseDuplicatePassages(Array.isArray(timeline?.entries?.items) ? timeline.entries.items : [])
        .filter((item) => !withdrawing(item)),
      ...(servicesReady ? bookedAppointmentEntries(timeline, serviceNames) : []),
      ...(servicesReady ? cancelledAppointmentEntries(timeline, serviceNames) : []),
    ];
    const channels = [...new Set(entries.map((item) => String(item?.channel ?? '')).filter((channel) => channel !== ''))];
    // Dan 06/11: the notes get their own chip — «Note · N» — and, once
    // there, one chip per named writer («da dan»); a bucket nobody can
    // name gets no chip (backlog:3f3c143b).
    const notes = entries.filter((item) => item?.entry === 'note');
    // backlog:82235e46e3e9: a provider id the roster names is a writer too.
    const noteAuthor = (item) => {
      const id = typeof item?.teamAuthorId === 'string' ? item.teamAuthorId.trim() : '';
      return id !== '' && (rosterName(id) !== null || isHumanHandle(id)) ? id : '';
    };
    const authors = [...new Set(notes.map(noteAuthor))];
    // Review #612 round 3: a filter kept through a re-read may name a channel
    // (or a note writer) the fresh cronologia no longer has. It falls back to
    // «Tutti», like a new scheda, instead of a chip-less false empty state.
    const filterGone = channelFilter === 'note'
      ? notes.length === 0
      : channelFilter !== 'all' && !channels.includes(channelFilter);
    if (filterGone) {
      channelFilter = 'all';
      noteAuthorFilter = null;
      timelineShown = TIMELINE_PAGE;
    } else if (noteAuthorFilter !== null && !authors.includes(noteAuthorFilter)) {
      noteAuthorFilter = null;
      timelineShown = TIMELINE_PAGE;
    }
    const chips = el('p', 'bo-scheda-chips');
    const chip = (label, key, active, onPick) => {
      const node = el('button', undefined, label);
      node.setAttribute('type', 'button');
      node.setAttribute('data-channel', key);
      if (active) node.setAttribute('data-active', 'true');
      node.addEventListener('click', onPick);
      return node;
    };
    const drawChips = () => {
      while (chips.firstChild) chips.removeChild(chips.firstChild);
      const pick = (key) => () => {
        channelFilter = key;
        noteAuthorFilter = null;
        timelineShown = TIMELINE_PAGE;
        drawChips();
        drawList();
      };
      for (const key of ['all', ...channels]) {
        chips.appendChild(chip(key === 'all' ? 'Tutti' : channelLabel(key), key, channelFilter === key, pick(key)));
      }
      if (notes.length > 0) {
        // Review #617: a cut cronologia may hold older notes past the page,
        // so the count reads as a floor («3+»), never an exact total.
        const partial = timeline?.entries?.truncated === true;
        const noteChip = chip(`Note · ${notes.length}${partial ? '+' : ''}`, 'note', channelFilter === 'note', pick('note'));
        noteChip.setAttribute('class', 'bo-scheda-chip-note');
        chips.appendChild(noteChip);
      }
      // backlog:6c40dcfaeb3f: no chip that splits into names a moment
      // later. Review Muse #894 (P2): the chips that can already be named show at
      // once (a human handle, an API-named writer); a provider id the
      // roster alone can name waits for it. A bucket nobody can name never
      // gets a chip (backlog:3f3c143b).
      const chipAuthors = rosterSettled ? authors : authors.filter((author) => {
        if (author === '') return false;
        const first = notes.find((note) => noteAuthor(note) === author) ?? null;
        return first !== null && noteWriterName(first) !== null;
      });
      if (channelFilter === 'note' && authors.length > 1 && chipAuthors.length > 0) {
        const byAuthor = el('span', 'bo-scheda-chips-authors');
        for (const author of chipAuthors) {
          // backlog:2883ef12f233: like the signature, a chip prefers the
          // API-named author of one of its notes over the roster lookup.
          // backlog:3f3c143b: a bucket nobody can name gets no chip — never
          // «dal team» or «un membro del team»; its notes stay under «Note».
          const first = author === '' ? null : notes.find((note) => noteAuthor(note) === author) ?? null;
          const label = first === null ? null : noteWriterName(first);
          if (label === null) continue;
          const node = chip(`da ${label}`, `note:${author}`, noteAuthorFilter === author, () => {
            noteAuthorFilter = noteAuthorFilter === author ? null : author;
            timelineShown = TIMELINE_PAGE;
            drawChips();
            drawList();
          });
          node.setAttribute('data-author', author);
          byAuthor.appendChild(node);
        }
        if (byAuthor.firstChild) chips.appendChild(byAuthor);
      }
    };
    const list = el('div', 'bo-scheda-timeline');
    // Voce 32820692: the timeline entry carries the attachment reference
    // the host logged, and the card shows it — a thumbnail for photos, a
    // player for audio and video, an icon with the name for documents. A
    // captionless message still shows its attachment instead of an empty
    // bubble. Handles are server-validated (https without credentials, or
    // a provider media id fetched server-side); the card embeds same-shape
    // values only, never markup, and names stay text.
    const attachmentNode = (attachment) => {
      if (!attachment || typeof attachment !== 'object') return null;
      const kinds = ['photo', 'video', 'audio', 'document'];
      if (!kinds.includes(attachment.kind)) return null;
      const clean = (value) => (typeof value === 'string' && value !== ''
        && !/[\s\u0000-\u001f\u007f-\u009f]/.test(value) ? value : null);
      const handle = clean(attachment.preview) ?? clean(attachment.ref);
      if (!handle) return null;
      if (attachment.kind === 'photo') {
        const img = el('img', 'bo-scheda-allegato');
        img.setAttribute('src', handle);
        img.setAttribute('alt', typeof attachment.name === 'string' && attachment.name !== '' ? attachment.name : 'foto allegata');
        return img;
      }
      if (attachment.kind === 'video' || attachment.kind === 'audio') {
        const player = el(attachment.kind, 'bo-scheda-allegato');
        player.setAttribute('src', handle);
        player.setAttribute('controls', '');
        return player;
      }
      const name = typeof attachment.name === 'string' && attachment.name !== '' ? attachment.name : 'Documento';
      return el('p', 'bo-scheda-allegato', `Documento: ${name}`);
    };
    // backlog:82235e46e3e9: «Tutti» also tells the commercial story — each
    // offer when it was created, and the stage moves of the offer the
    // scheda shows (the same history «Storia stati» reads), signed by name.
    const companyName = typeof profile?.identity?.company?.name === 'string' && profile.identity.company.name !== ''
      ? profile.identity.company.name : null;
    const offers = profile?.opportunities?.available === true && Array.isArray(profile.opportunities.items)
      ? profile.opportunities.items : [];
    let offerEvents = offers
      .filter((row) => typeof row?.id === 'string' && Number.isFinite(Date.parse(String(row?.createdAt ?? ''))))
      .map((row) => ({
        entry: 'offer-created', id: `offerta:${row.id}`, occurredAt: row.createdAt,
        title: typeof row.name === 'string' && row.name.trim() !== '' ? row.name.trim() : 'offerta',
        who: writerName(row.createdBy ?? row.actorId) ?? null,
      }));
    let stageEvents = [];
    const quotes = profile?.quotes?.available === true && Array.isArray(profile.quotes.items) ? profile.quotes.items : [];
    const shownOffer = quotes[0] ?? offers[0] ?? null;
    const historyId = historyTarget(shownOffer, quotes.length > 0);
    const historyName = offers.find((row) => row?.id === historyId)?.name ?? null;
    /** The stage moves of the shown offer as cronologia rows. @param {{items: any, people: Array<any>}} answer */
    const stageRowsOf = ({ items, people }) => {
      const owner = offers.find((row) => row?.id === historyId)?.owner ?? null;
      const rows = [];
      for (const entry of Array.isArray(items) ? items : []) {
        const move = stageMoveOf(entry);
        if (move === null || !Number.isFinite(Date.parse(String(entry?.createdAt ?? '')))) continue;
        const words = stageMoveLabels(pipelines, move);
        const what = words === null ? 'stato cambiato' : `da ${words.from} a ${words.to}`;
        rows.push({
          entry: 'stage-moved', id: `stato:${String(entry?.id ?? rows.length)}`, occurredAt: entry.createdAt,
          text: historyName ? `${historyName}: ${what}` : what,
          who: auditActorLabel(entry, [owner, companyName], people),
        });
      }
      return rows;
    };
    // backlog:947260f9f036: «Tutti» is shown whole or says it is still
    // reading — never two events that become three a moment later. A history
    // already read (a repaint) draws complete at once.
    // backlog:f2d39e473e3a (pilota 13/11: 2 note → «Offerta creata» →
    // «Cambio di stato» in 4-5,6 s): the commercial story comes from two
    // later reads — the profile names the offers, then the trail their
    // moves. Until both are in, the messages and notes show with one marked
    // row; the offers' creation and their moves then arrive together.
    /**
     * The offer's trail read: its stage moves, and — backlog:6c40dcfaeb3f —
     * who created it, from the same source as the offer page's «Creata
     * da»: the offer's creation entry in that trail.
     * @param {{items: any, people: Array<any>}} answer
     */
    const applyHistory = (answer) => {
      stageEvents = stageRowsOf(answer);
      const record = offers.find((row) => row?.id === historyId) ?? null;
      // The offer page's own rule and guard (review Muse #894): a full page
      // of the trail may hide the creation, and then nobody is named.
      const who = record === null ? null : offerCreatorLabel(answer?.items, record, answer?.people ?? []);
      if (who === null || who === '—') return;
      offerEvents = offerEvents.map((event) => (event.id === `offerta:${historyId}` ? { ...event, who } : event));
    };
    /** @type {'none' | 'pending' | 'stale' | 'done' | 'failed'} */
    let historyState = profilePending ? 'pending' : 'none';
    if (!profilePending && typeof historyId === 'string' && historyId !== '') {
      const settled = historySettled.get(historyId);
      if (settled !== undefined) {
        applyHistory(settled);
        historyState = 'done';
      } else {
        // backlog:fb35de38db49: while the fresh history is in flight (a
        // «Cambia stato» dropped the live caches), draw the rows already
        // shown instead of hiding them — the repaint must not jump.
        const kept = historyKept.get(historyId);
        if (kept !== undefined) {
          applyHistory(kept);
          historyState = 'stale';
        } else {
          historyState = 'pending';
        }
      }
    }
    // backlog:fb35de38db49: the newest-first order of «Tutti», shared by
    // the paint and by the history landing — the fresh moves join the rows
    // already shown instead of pushing them out of the page.
    const orderedRows = () => {
      // The offers' creation waits for their moves: one step, never two.
      const events = channelFilter === 'all' && historyState !== 'pending' ? [...offerEvents, ...stageEvents] : [];
      const filtered = [...entries, ...events].filter((item) => {
        if (channelFilter === 'all') return true;
        if (channelFilter === 'note') return item?.entry === 'note' && (noteAuthorFilter === null || noteAuthor(item) === noteAuthorFilter);
        return String(item?.channel ?? '') === channelFilter;
      });
      return [...filtered].sort((a, b) => (Date.parse(String(b?.occurredAt ?? '')) || 0) - (Date.parse(String(a?.occurredAt ?? '')) || 0));
    };
    const drawList = () => {
      while (list.firstChild) list.removeChild(list.firstChild);
      const movesPending = channelFilter === 'all' && historyState === 'pending';
      list.setAttribute('aria-busy', movesPending ? 'true' : 'false');
      if (movesPending) {
        const wait = el('p', 'bo-scheda-moves-wait');
        wait.setAttribute('data-loading', 'true');
        wait.setAttribute('role', 'status');
        wait.appendChild(el('span', 'bo-muted', 'Carico offerte e cambi di stato…'));
        wait.appendChild(uiSkeleton(doc, { width: '60%', block: true }));
        list.appendChild(wait);
      } else if (channelFilter === 'all' && historyState === 'failed') {
        list.appendChild(el('p', 'bo-muted', 'Cambi di stato non leggibili: riprova più tardi.'));
      }
      // Voce 714433c2: operator notes are channel-less, so they read under
      // `Tutti` only — a channel filter shows that channel's passages alone.
      // Dan 06/11: newest first, a page at a time — 42 e-mails used to make
      // a 5.600px page. «Mostra precedenti» opens the next page below.
      const ordered = orderedRows();
      const visible = ordered.slice(0, timelineShown);
      if (ordered.length === 0) {
        // backlog:06457e5c9717: the empty state names no button that may not
        // exist and no «qui sotto» — the note field is below, but the words
        // must not point at it.
        if (channelFilter === 'note') {
          list.appendChild(el('p', 'bo-scheda-empty-title', 'Nessuna nota qui'));
          list.appendChild(el('p', 'bo-muted', 'Usa il campo nota per aggiungerne una: resta nella cronologia del cliente.'));
          return;
        }
        if (channelFilter === 'all') {
          if (movesPending) return;
          list.appendChild(el('p', 'bo-scheda-empty-title', 'Ancora nessun contatto'));
          list.appendChild(el('p', 'bo-muted', 'Le conversazioni e le note del cliente compariranno qui.'));
          return;
        }
        list.appendChild(el('p', 'bo-scheda-empty-title', 'Nessun messaggio su questo canale'));
        list.appendChild(el('p', 'bo-muted', 'Prova a scegliere un altro canale.'));
        return;
      }
      const todayKey = romeDayKey(Date.now());
      let currentDay = null;
      for (const item of visible) {
        // Voce 1a066ddfe42a: group and label by the readable Rome day.
        // Voce 59def6cb805d (C16): the day reads uppercase, like the
        // prototype (`LUNEDÌ 20 OTTOBRE 2026`), with the `OGGI · ` prefix on
        // the passages of today.
        const occurredMs = Date.parse(String(item?.occurredAt ?? ''));
        const dayKey = romeDayKey(occurredMs);
        const day = (dayParts(item?.occurredAt) ?? 'senza data').toUpperCase();
        const dayLabel = dayKey !== null && dayKey === todayKey ? `OGGI · ${day}` : day;
        if (dayLabel !== currentDay) {
          currentDay = dayLabel;
          list.appendChild(el('h5', 'bo-scheda-day', dayLabel));
        }
        const row = el('div', 'bo-scheda-entry');
        row.setAttribute('data-entry', String(item?.id ?? ''));
        if (item?.entry === 'appointment-booked') {
          // backlog:0d68c387: the booking's own row — the note card shape,
          // with a ✓ mark. No reason line: a booking carries none.
          row.setAttribute('class', 'bo-scheda-entry bo-scheda-entry-note bo-scheda-entry-booked');
          const mark = el('span', 'bo-scheda-chan bo-tile-booked', '✓');
          mark.setAttribute('aria-hidden', 'true');
          row.appendChild(mark);
          const paper = el('div', 'bo-scheda-note-paper');
          paper.appendChild(el('p', 'bo-scheda-entry-head', item.title));
          row.appendChild(paper);
          list.appendChild(row);
          continue;
        }
        if (item?.entry === 'appointment-cancelled') {
          row.setAttribute('class', 'bo-scheda-entry bo-scheda-entry-note bo-scheda-entry-cancelled');
          const mark = el('span', 'bo-scheda-chan bo-tile-cancelled', '×');
          mark.setAttribute('aria-hidden', 'true');
          row.appendChild(mark);
          const paper = el('div', 'bo-scheda-note-paper');
          paper.appendChild(el('p', 'bo-scheda-entry-head', item.title));
          if (item.reason) paper.appendChild(el('p', 'bo-scheda-note-body', `Motivo: ${item.reason}`));
          row.appendChild(paper);
          list.appendChild(row);
          continue;
        }
        if (item?.entry === 'offer-created' || item?.entry === 'stage-moved') {
          // backlog:82235e46e3e9: an offer or a stage move in the
          // cronologia — a system line with its own mark, never a bubble.
          // backlog:acd136b3cd5d: an author the reads cannot name paints
          // no «da —» tail — the fact stays, the empty author does not
          // (same rule as the offer page's historyLine).
          const when = timeParts(item?.occurredAt);
          const head = item.entry === 'offer-created' ? 'Offerta creata' : 'Cambio di stato';
          const by = typeof item.who === 'string' && item.who !== '' && item.who !== '—' ? ` · da ${item.who}` : '';
          row.setAttribute('class', 'bo-scheda-entry bo-scheda-entry-event');
          const mark = el('span', 'bo-scheda-chan bo-tile-event', item.entry === 'offer-created' ? '€' : '→');
          mark.setAttribute('aria-hidden', 'true');
          row.appendChild(mark);
          const paper = el('div', 'bo-scheda-event-paper');
          paper.appendChild(el('p', 'bo-scheda-entry-head', when ? `${head}${by} · ${when}` : `${head}${by}`));
          paper.appendChild(el('p', 'bo-scheda-event-body', item.text ?? item.title ?? ''));
          row.appendChild(paper);
          list.appendChild(row);
          continue;
        }
        if (item?.entry === 'note') {
          // Voce 714433c2: the operator note. No channel badge and no sync
          // line — it is a statement about the customer, not a passage.
          // The writer reads when the row names a human handle, like the
          // outbound passages above; markup in the body stays text.
          // Dan 06/11: «ho aggiunto una nota ma non si vede» — the note
          // reads as a note at a glance: its own mark and a paper tone.
          const when = timeParts(item?.occurredAt);
          // backlog:82235e46e3e9: signed with the writer's name from the
          // team roster, never «dal team» for a known operator.
          // backlog:2883ef12f233: the API-named author wins over the
          // roster, which an admin-gated read may withhold.
          const writer = noteWriterName(item);
          const waits = signatureWaits(item?.teamAuthorId, item?.teamAuthor);
          // backlog:3f3c143b: a writer nobody names stays unnamed — the head
          // reads «Nota · 10:00», never «dal team».
          const author = writer !== null && !waits ? `da ${writer}` : null;
          row.setAttribute('class', 'bo-scheda-entry bo-scheda-entry-note');
          const mark = el('span', 'bo-scheda-chan bo-tile-note', '✎');
          mark.setAttribute('aria-hidden', 'true');
          row.appendChild(mark);
          const paper = el('div', 'bo-scheda-note-paper');
          // backlog:fe9be5f0af4a: a corrected note says so, with the hour of
          // the correction beside the hour of the note.
          const revisedWhen = typeof item?.revisedAt === 'string' ? timeParts(item.revisedAt) : null;
          const revised = typeof item?.revisedAt === 'string' ? ` · modificata${revisedWhen ? ` ${revisedWhen}` : ''}` : '';
          // backlog:6c40dcfaeb3f: while the roster is read the writer's place
          // holds a grey bar — «Nota · ▬ · 10:00» — never «dal team».
          const noteHead = el('p', 'bo-scheda-entry-head');
          if (waits) {
            noteHead.appendChild(el('span', undefined, 'Nota · '));
            noteHead.appendChild(signaturePlaceholder());
            noteHead.appendChild(el('span', undefined, `${when ? ` · ${when}` : ''}${revised}`));
          } else {
            const headBits = ['Nota'];
            if (author !== null) headBits.push(author);
            if (when) headBits.push(when);
            noteHead.textContent = `${headBits.join(' · ')}${revised}`;
          }
          paper.appendChild(noteHead);
          const mine = myActorId();
          const own = noteCtx !== null && mine !== null && typeof item?.id === 'string' && item.id !== ''
            && typeof item?.teamAuthorId === 'string' && item.teamAuthorId.trim() === mine;
          if (own && noteEditing !== null && noteEditing.key === timelineKey && noteEditing.noteId === item.id) {
            paper.appendChild(noteEditor(item, noteCtx));
          } else {
            if (typeof item?.body === 'string' && item.body !== '') {
              paper.appendChild(el('p', 'bo-scheda-note-body', readableText(item.body)));
            }
            if (own) paper.appendChild(noteCommands(item, noteCtx));
          }
          row.appendChild(paper);
          list.appendChild(row);
          continue;
        }
        const channelKey = String(item?.channel ?? '').trim().toLowerCase();
        const known = Object.hasOwn(CARD_CHANNEL_MARKS, channelKey);
        const directionRaw = String(item?.direction ?? '');
        const isOutbound = directionRaw === 'outbound';
        const isInbound = directionRaw === 'inbound';
        // Dan 07/11: «inviato e ricevuto sarebbe più chiaro a destra e
        // sinistra, come una conversazione». Received passages sit on the
        // left, the team's on the right, each in its own bubble; the channel
        // badge stays on the outer edge so the filter chips still read. A
        // passage with no recorded direction is never guessed: it sits in
        // the middle, neutral, and says nothing about who wrote it.
        const side = isOutbound ? 'out' : isInbound ? 'in' : 'none';
        row.setAttribute('class', `bo-scheda-entry bo-scheda-entry-${side}`);
        row.setAttribute('data-direction', side);
        row.appendChild(el('span', `bo-scheda-chan bo-tile-${known ? channelKey : 'other'}`, known ? CARD_CHANNEL_MARKS[channelKey] : '·'));
        const bubble = el('div', 'bo-scheda-bubble');
        // The side already says the direction: the head names channel,
        // person and hour once (it used to repeat the channel three times).
        // backlog:6c40dcfaeb3f: an outbound passage's writer waits for the
        // roster like a note's — no «il team» that becomes a name later.
        const whoWaits = isOutbound && signatureWaits(item?.teamAuthorId);
        const who = isOutbound
          ? (whoWaits ? null : (writerName(item?.teamAuthorId) ?? 'il team'))
          : (typeof item?.remoteHandle === 'string' && item.remoteHandle.trim() !== ''
            ? item.remoteHandle.trim()
            // Review #626 giro 2: a received passage without a handle still
            // names its direction for sighted readers, like main did.
            : (isInbound ? 'ricevuto' : null));
        // Voce 59def6cb805d (C17): the day already heads the group, so the
        // card shows the hour only (`<hh:mm>`).
        const when = timeParts(item?.occurredAt);
        const entryHead = el('p', 'bo-scheda-entry-head');
        // The side is visual only: a screen reader hears the direction as
        // the first word of the bubble (review #626).
        if (side !== 'none') entryHead.appendChild(el('span', 'sr-only', isOutbound ? 'Inviato. ' : 'Ricevuto. '));
        // «Da leggere»: an unread passage (unreadInboundAt, the same rule
        // mark-read uses) lights up with «Nuovo» for this visit. Without the
        // field nothing changes — the server may not serve read state yet.
        if (unreadInboundAt(item) !== null) {
          row.setAttribute('data-unread', 'true');
          entryHead.appendChild(el('span', 'bo-scheda-new', 'Nuovo'));
        }
        if (whoWaits) {
          entryHead.appendChild(el('span', undefined, `${channelLabel(item?.channel)} · `));
          entryHead.appendChild(signaturePlaceholder());
          if (when) entryHead.appendChild(el('span', undefined, ` · ${when}`));
        } else {
          entryHead.appendChild(el('span', undefined, [channelLabel(item?.channel), who, when].filter(Boolean).join(' · ')));
        }
        bubble.appendChild(entryHead);
        const outcome = typeof item?.sync === 'string' && item.sync !== '' ? syncLabel(item.sync) : null;
        if (item?.entry === 'call') {
          // Voce 59def6cb805d (C19): the duration reads `<m:ss>`; with no
          // audio URL in the data no player is rendered (never a dead one).
          const dur = durationParts(item?.durationSec);
          bubble.appendChild(el('p', 'bo-scheda-entry-body',
            [isOutbound ? 'chiamata in uscita' : isInbound ? 'chiamata in entrata' : 'chiamata', dur, outcome].filter(Boolean).join(' · ')));
        } else {
          // Dan 10/11, like Gmail: the line reads «Oggetto — testo pulito»,
          // bounded like every preview; «Mostra tutto» opens the whole body,
          // always clean. Never an empty line: «(nessun testo)» unless an
          // attachment is what the passage carries.
          const line = passagePreview(item);
          const expanded = passageExpandedText(item);
          const hasAttachment = item?.attachment != null && typeof item.attachment === 'object';
          if (line !== '' || !hasAttachment) {
            const shown = line !== '' ? line : PASSAGE_NO_TEXT;
            const bodyNode = el('p', 'bo-scheda-entry-body', shown);
            bubble.appendChild(bodyNode);
            if (expanded !== '' && expanded !== shown) {
              bodyNode.setAttribute('data-folded', 'true');
              const more = el('button', 'bo-scheda-entry-more', 'Mostra tutto');
              more.setAttribute('type', 'button');
              more.setAttribute('data-action', 'entry-expand');
              more.addEventListener('click', () => {
                const folded = bodyNode.getAttribute('data-folded') === 'true';
                bodyNode.setAttribute('data-folded', folded ? 'false' : 'true');
                bodyNode.textContent = folded ? expanded : shown;
                more.textContent = folded ? 'Mostra meno' : 'Mostra tutto';
              });
              bubble.appendChild(more);
            }
          }
        }
        const attachment = attachmentNode(item?.attachment);
        if (attachment) bubble.appendChild(attachment);
        // The delivery state reads only where it says something: under the
        // team's messages (inviato, consegnato, letto, non consegnato) and
        // under a received one only when it is not the plain «ricevuto».
        const syncKey = String(item?.sync ?? '').trim().toLowerCase();
        const plainReceived = isInbound && syncKey === 'received';
        if (item?.entry !== 'call' && outcome && !plainReceived) {
          const state = el('p', 'bo-scheda-sync', outcome);
          state.setAttribute('data-sync', syncKey);
          bubble.appendChild(state);
        }
        // Voce 97cba17cbb8c (VALIDAZIONE A4): un invio fallito resta
        // visibile con il motivo italiano e Riprova. Riprova riusa la
        // stessa rotta del composer (un tasto nuovo, mai un doppio invio:
        // la chiave del messaggio è fresca a ogni tocco).
        if (item?.entry === 'message' && isOutbound && syncKey === 'failed') {
          const reason = el('p', 'bo-scheda-failed-reason', `Non consegnato: ${failedSendReason(item?.errorCode)}`);
          reason.setAttribute('data-failed-reason', String(item?.errorCode ?? ''));
          bubble.appendChild(reason);
          const body = typeof item?.body === 'string' ? item.body : '';
          const channel = typeof item?.channel === 'string' ? item.channel : '';
          if (body !== '' && channel !== '') {
            const retry = el('button', 'bo-scheda-retry', 'Riprova');
            retry.setAttribute('type', 'button');
            retry.setAttribute('data-action', 'message-retry');
            retry.addEventListener('click', () => uiBusy(retry, 'Invio…', async () => {
              retry.setAttribute('disabled', '');
              try {
                const spaceId = activeSpaceId();
                await client.request('/api/customer-hub/messages', {
                  method: 'POST',
                  body: JSON.stringify({
                    spaceId,
                    resource: noteCtx?.resource,
                    id: noteCtx?.id,
                    channel,
                    text: body,
                    messageKey: freshMessageKey(),
                  }),
                });
                toast('Messaggio in consegna');
                await renderCard(noteCtx?.resource, noteCtx?.id);
              } catch (error) {
                toast(humanReadError(error, { failed: 'Messaggio non inviato. Riprova più tardi.' }), true);
                retry.removeAttribute('disabled');
              }
            }));
            bubble.appendChild(retry);
          }
        }
        row.appendChild(bubble);
        list.appendChild(row);
      }
      if (ordered.length > visible.length) {
        const rest = ordered.length - visible.length;
        // backlog:acd136b3cd5d: «20 di 20» reads as if everything were
        // shown while a page is still hidden — a remainder that fits one
        // page names no counts, only the action.
        // backlog:f733f95742a1: the button names how many entries are still
        // hidden (never «20 di N»), and goes away when none are.
        const older = el('button', 'bo-scheda-older', `Mostra precedenti (${rest})`);
        older.setAttribute('type', 'button');
        older.setAttribute('data-action', 'timeline-older');
        older.addEventListener('click', () => {
          timelineShown += TIMELINE_PAGE;
          drawList();
        });
        list.appendChild(older);
      }
    };
    resetTimelineFilter = () => {
      channelFilter = 'all';
      noteAuthorFilter = null;
      timelineShown = TIMELINE_PAGE;
      drawChips();
      drawList();
    };
    drawChips();
    box.appendChild(chips);
    drawList();
    box.appendChild(list);
    if ((historyState === 'pending' || historyState === 'stale') && !profilePending) {
      void readHistory(historyId).then((answer) => {
        // backlog:fb35de38db49: the rows already on screen stay — the page
        // grows so the fresh moves join them instead of pushing shown notes
        // out (at open the history lands after the notes).
        const shown = new Set(
          Array.from(list.childNodes ?? [])
            .map((row) => row?.getAttribute?.('data-entry'))
            .filter((id) => typeof id === 'string' && id !== ''),
        );
        historyState = 'done';
        applyHistory(answer);
        // Review #1027 (P2): a history that lands after the operator opened
        // another customer paints a detached list — it must not grow the
        // shared page, or the new customer's next repaint shows extra rows
        // nobody asked for.
        if (shown.size > 0 && mount.contains(list)) {
          const order = orderedRows();
          const at = new Map(order.map((item, index) => [String(item?.id ?? ''), index]));
          let need = timelineShown;
          for (const id of shown) {
            const found = at.get(id);
            if (found !== undefined) need = Math.max(need, found + 1);
          }
          timelineShown = need;
        }
        drawList();
      }, () => {
        // backlog:fb35de38db49: a failed refresh keeps the rows already
        // shown (the shared read still logs its cause through «Storia
        // stati»); only a history never read says it is unreadable.
        if (historyState !== 'stale') historyState = 'failed';
        drawList();
      });
    }
    // Voce 714433c2: "Aggiungi nota" — the operator statement that reads
    // back in the cronologia above. Plain text only, like the work views; it
    // emails nobody and notifies nobody. A refused save keeps the text with
    // the server's Italian error, and a saved note re-reads the card so the
    // row is the server's row, never an optimistic copy.
    if (noteCtx && typeof noteCtx.resource === 'string' && typeof noteCtx.id === 'string') {
      const noteForm = el('div', 'bo-scheda-note-form');
      // backlog:82235e46e3e9: a note can hold more lines — Invio adds it,
      // Maiusc+Invio goes to a new line, like a chat.
      const noteInput = el('textarea', 'bo-scheda-note-input');
      noteInput.setAttribute('name', 'noteBody');
      noteInput.setAttribute('rows', '1');
      noteInput.setAttribute('aria-label', 'Nota da aggiungere alla cronologia del cliente');
      noteInput.setAttribute('placeholder', 'Scrivi una nota (massimo 1000 caratteri)');
      if (pendingDrafts && typeof pendingDrafts.note === 'string') noteInput.value = pendingDrafts.note;
      // backlog:4eceae80a5ca: a repaint never takes the cursor out of the note.
      if (pendingDrafts?.noteFocused === true) focusAtEnd(noteInput);
      const noteButton = el('button', undefined, 'Aggiungi nota');
      noteButton.setAttribute('type', 'button');
      noteButton.setAttribute('data-action', 'add-note');
      const noteError = el('small', 'field-error', '');
      // backlog:06457e5c9717: the count near the limit — it shows while the
      // last 100 characters are being written (or past it), and the too-long
      // error clears as soon as the text is valid again.
      const NOTE_COUNT_WARN_AT = NOTE_MAX - 100;
      const noteCount = el('small', 'bo-scheda-note-count', '');
      const paintNoteCount = () => {
        const length = String(noteInput.value ?? '').trim().length;
        noteCount.textContent = length >= NOTE_COUNT_WARN_AT ? `${length}/${NOTE_MAX} caratteri` : '';
        if (length <= NOTE_MAX && noteError.textContent === NOTE_TOO_LONG) noteError.textContent = '';
      };
      noteInput.addEventListener('input', paintNoteCount);
      const addNote = () => uiBusy(noteButton, 'Salvo…', async () => {
        // Review #793 (P2): the guard is the view's, not this form's — a
        // repaint while the note is saving (the roster arriving) rebuilds
        // the form, and its Invio must not post the same note again.
        if (noteSaving) return;
        if (String(noteInput.value ?? '').trim() === '') {
          noteError.textContent = 'Scrivi la nota prima di aggiungerla.';
          return;
        }
        if (String(noteInput.value).trim().length > NOTE_MAX) {
          noteError.textContent = NOTE_TOO_LONG;
          return;
        }
        noteSaving = true;
        noteError.textContent = '';
        try {
          const written = noteInput.value;
          const saved = await client.request('/api/customer-hub/notes', {
            method: 'POST',
            body: JSON.stringify({ resource: noteCtx.resource, id: noteCtx.id, body: written }),
          });
          noteInput.value = '';
          // backlog:2a214b66fe12: the note is in the cronologia the moment
          // the toast says so; then only the cronologia is read again.
          const refreshed = refreshParts(noteCtx.resource, noteCtx.id, ['timeline'],
            (loaded) => withNote(loaded, saved, written));
          // backlog:92829060f8ff (production 14/11: at 500 px the new note
          // lands at the top of the cronologia, ~1.650 px above the box, out
          // of view): the notice says where it went.
          toast('Nota aggiunta in cima alla cronologia');
          // backlog:4eceae80a5ca (production 14/11: after Invio the focus
          // was on the page body, and a second note typed at once lost its
          // letters): the cursor stays in the empty field, through the
          // repaint of the copy and the one of the re-read.
          focusAtEnd(mount.querySelector('[name="noteBody"]'));
          await refreshed;
          focusAtEnd(mount.querySelector('[name="noteBody"]'));
        } catch (error) {
          const said = noteRefusalText(error);
          noteError.textContent = said;
          toast(said, true);
        } finally {
          noteSaving = false;
        }
      });
      noteButton.addEventListener('click', addNote);
      noteInput.addEventListener('keydown', (event) => {
        if (event?.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault?.();
        void addNote();
      });
      noteForm.appendChild(noteInput);
      noteForm.appendChild(noteButton);
      noteForm.appendChild(noteError);
      noteForm.appendChild(noteCount);
      paintNoteCount();
      noteForm.appendChild(el('p', 'bo-muted',
        'Invio aggiunge la nota, Maiusc+Invio va a capo. Non viene inviata a nessuno.'));
      composerSlot.appendChild(noteForm);
      // Voce 5036bc435465: «Detta nota vocale» — after a call from any
      // phone (CRM-logged or tel: fallback) the operator dictates how it
      // went. The browser's recognition service transcribes (the `dictate`
      // seam, so tests dictate without a microphone; voce 8f1dbd7a3c5e:
      // the Web Speech API sends the audio to that service, so the panel
      // privacy line says so); where the browser cannot dictate the same
      // field is typed. «Ordina con l'AI» structures the text into
      // riassunto, decisioni and prossimi passi through POST
      // /api/call-intelligence/voice-note: the three fields stay editable
      // and «Salva in cronologia» writes them through the existing
      // subject-note write, signed like every note. Only the transcript
      // text is kept, so retention has no audio to erase; the spend lands
      // through the workspace LLM caps. With the AI off the option says so
      // (VOICE_NOTE_UNAVAILABLE / LLM_* codes) and the dictated text can
      // still be saved as-is.
      const voiceWrap = el('div', 'bo-scheda-voice-note');
      // Restyle 19/11 (Dan, foto Presti): the panel is one card — a
      // composer with the microphone and the AI action in its bar, the
      // three draft fields only once there is a draft, one dark «Salva».
      // Texts and data-action anchors are unchanged.
      const voiceToggle = el('button', 'ui-btn ui-btn-secondary bo-voice-toggle', 'Detta nota vocale');
      voiceToggle.setAttribute('type', 'button');
      voiceToggle.setAttribute('aria-expanded', 'false');
      voiceToggle.setAttribute('data-action', 'dictate-note');
      voiceWrap.appendChild(voiceToggle);
      const voicePanel = el('div', 'bo-scheda-voice-panel');
      // Voce 5036bc435465 (design check 15/11): open/closed, the dictation
      // and the three draft fields survive a repaint of the scheda — the
      // sections of a first read land one by one while the panel can be
      // open. The previous paint's words travel through pendingDrafts
      // (readDrafts), like «Scrivi una nota». A live microphone handle
      // cannot travel: a repaint keeps the said words, not the recording.
      const keptVoice = pendingDrafts?.voice?.open === true ? pendingDrafts.voice : null;
      let voiceOpen = keptVoice !== null;
      let voiceDictation = null;
      // The dictated text the AI draft was structured from (voce
      // 5036bc435465). Saving refuses a draft whose dictation changed
      // since, so a stale draft never lands in the cronologia as the new
      // dictation. Null until the first successful «Ordina». It travels
      // through pendingDrafts through data-structured-for on the draftWrap.
      let structuredFor = typeof keptVoice?.structuredFor === 'string' ? keptVoice.structuredFor : null;
      // Words said or typed before this paint (or before a close-then-reopen
      // inside one paint): the panel rebuilds with them.
      let carriedText = typeof keptVoice?.text === 'string' ? keptVoice.text : '';
      let carriedRiassunto = typeof keptVoice?.riassunto === 'string' ? keptVoice.riassunto : '';
      let carriedDecisioni = typeof keptVoice?.decisioni === 'string' ? keptVoice.decisioni : '';
      let carriedPassi = typeof keptVoice?.prossimiPassi === 'string' ? keptVoice.prossimiPassi : '';
      // Review #1065 (P2): whether the draft fields were open, carried like the words.
      let draftShownCarried = keptVoice?.draftShown === true;
      const stopDictation = () => {
        try {
          voiceDictation?.stop?.();
        } catch {
          // A stopped-twice device handle is already silent: nothing to say.
        }
        voiceDictation = null;
      };
      const stashPanelWords = () => {
        const curText = voicePanel.querySelector('[name="voiceNoteText"]');
        if (!curText) return;
        carriedText = String(curText.value ?? '');
        const curRiassunto = voicePanel.querySelector('[name="voiceRiassunto"]');
        if (curRiassunto) carriedRiassunto = String(curRiassunto.value ?? '');
        const curDecisioni = voicePanel.querySelector('[name="voiceDecisioni"]');
        if (curDecisioni) carriedDecisioni = String(curDecisioni.value ?? '');
        const curPassi = voicePanel.querySelector('[name="voiceProssimiPassi"]');
        if (curPassi) carriedPassi = String(curPassi.value ?? '');
      };
      const buildVoicePanel = () => {
        const voiceHead = el('div', 'bo-voice-head');
        voiceHead.appendChild(el('p', 'bo-voice-kicker', 'Nota della chiamata'));
        // Voce 8f1dbd7a3c5e: the Web Speech API lets the browser choose
        // between local and remote recognition.
        voiceHead.appendChild(el('p', 'bo-muted bo-voice-privacy',
          'Il browser trascrive l’audio sul dispositivo oppure può inviarlo a un servizio di trascrizione online.'));
        voicePanel.appendChild(voiceHead);
        const composer = el('div', 'bo-voice-composer');
        const voiceBar = el('div', 'bo-voice-bar');
        const dictateButton = el('button', 'ui-btn ui-btn-secondary bo-voice-mic', 'Detta');
        dictateButton.setAttribute('type', 'button');
        dictateButton.setAttribute('data-action', 'dictate-start');
        const dictateState = el('p', 'bo-muted bo-voice-state', '');
        const setRecording = (on) => {
          if (on) composer.setAttribute('data-state', 'recording');
          else composer.removeAttribute('data-state');
        };
        const voiceInput = el('textarea', 'bo-scheda-note-input bo-voice-input');
        voiceInput.setAttribute('name', 'voiceNoteText');
        voiceInput.setAttribute('rows', '3');
        voiceInput.setAttribute('aria-label', 'Dettato della chiamata');
        voiceInput.setAttribute('placeholder', 'Detta qui com’è andata la chiamata, oppure scrivilo…');
        if (carriedText !== '') voiceInput.value = carriedText;
        // The device dictation seam: `dictate(doc, hooks)` returns null when
        // the browser cannot dictate (then the probe below answers null
        // too), else a `{ stop }` handle delivering text to `hooks.onText`
        // and `hooks.onEnd`. With `{ probe: true }` it only answers whether
        // dictation is available, starting nothing.
        const startDictate = typeof deps.dictate === 'function' ? deps.dictate : defaultDeviceDictate;
        const canDictate = (() => {
          try {
            return startDictate(doc, { probe: true }) !== null;
          } catch {
            return false;
          }
        })();
        if (!canDictate) {
          dictateButton.setAttribute('disabled', '');
          dictateState.textContent = 'Questo browser non detta: scrivi qui sotto.';
        }
        dictateButton.addEventListener('click', () => {
          if (voiceDictation !== null) {
            stopDictation();
            setRecording(false);
            dictateButton.textContent = 'Detta';
            dictateState.textContent = 'Dettato fermo: controlla il testo qui sotto.';
            return;
          }
          dictateState.textContent = 'Detto… premi Stop quando hai finito.';
          dictateButton.textContent = 'Stop';
          setRecording(true);
          // Voce 8f1dbd7a3c5e: a refused microphone must read as refused —
          // the error kind lands here before the end that follows it.
          let dictateError = null;
          try {
            voiceDictation = startDictate(doc, {
              onError: (kind) => { dictateError = kind; },
              onText: (chunk) => {
                const said = typeof chunk === 'string' ? chunk : '';
                if (said === '') return;
                voiceInput.value = String(voiceInput.value ?? '') === ''
                  ? said : `${String(voiceInput.value).replace(/\s+$/, '')} ${said}`;
              },
              onEnd: () => {
                voiceDictation = null;
                setRecording(false);
                dictateButton.textContent = 'Detta';
                if (dictateError === 'denied') {
                  dictateState.textContent = 'Il microfono è bloccato: abilitalo per questo sito nelle impostazioni del browser, oppure scrivi qui sotto.';
                } else if (dictateError === 'unavailable') {
                  dictateState.textContent = 'Nessun microfono disponibile: scrivi qui sotto.';
                } else if (dictateError === 'service-blocked') {
                  dictateState.textContent = 'Il browser ha bloccato il servizio di dettatura: scrivi qui sotto.';
                } else if (dictateState.textContent === 'Detto… premi Stop quando hai finito.') {
                  dictateState.textContent = 'Dettato fermo: controlla il testo qui sotto.';
                }
              },
            });
          } catch {
            voiceDictation = null;
          }
          if (voiceDictation === null || typeof voiceDictation?.stop !== 'function') {
            voiceDictation = null;
            setRecording(false);
            dictateButton.textContent = 'Detta';
            dictateState.textContent = 'Il dettato non è partito: scrivi qui sotto.';
          }
        });
        composer.appendChild(voiceInput);
        voiceBar.appendChild(dictateButton);
        voiceBar.appendChild(dictateState);
        composer.appendChild(voiceBar);
        voicePanel.appendChild(composer);
        const voiceError = el('small', 'field-error', '');
        // Verifica Mac 19/11: «Detta o scrivi prima…» goes as soon as the
        // operator writes, like the note form's own error.
        voiceInput.addEventListener('input', () => {
          if (voiceError.textContent === 'Detta o scrivi prima com’è andata la chiamata.') voiceError.textContent = '';
        });
        const structureButton = el('button', 'ui-btn ui-btn-secondary bo-voice-ai', 'Ordina con l’AI');
        structureButton.setAttribute('type', 'button');
        structureButton.setAttribute('data-action', 'structure-voice-note');
        const draftWrap = el('div', 'bo-scheda-voice-draft');
        // The three fields stay in the DOM (repaint carry, tests by name):
        // hidden until a draft exists, the AI is off, or the operator asks
        // to write them by hand.
        const manualButton = el('button', 'ui-btn ui-btn-secondary bo-voice-manual', 'Scrivi tu riassunto, decisioni e prossimi passi');
        manualButton.setAttribute('type', 'button');
        manualButton.setAttribute('data-action', 'voice-draft-manual');
        const showDraft = (on) => {
          draftShownCarried = on;
          if (on) voicePanel.setAttribute('data-step', 'draft');
          else voicePanel.removeAttribute('data-step');
          if (on) {
            draftWrap.removeAttribute('hidden');
            manualButton.setAttribute('hidden', '');
          } else {
            draftWrap.setAttribute('hidden', '');
            manualButton.removeAttribute('hidden');
          }
        };
        const draftField = (name, label, rows) => {
          const wrap = el('div', 'bo-voice-draft-field');
          const title = el('label', 'bo-scheda-field-label bo-voice-draft-label', label);
          title.setAttribute('for', name);
          const field = el('textarea', 'bo-scheda-note-input');
          field.setAttribute('name', name);
          field.setAttribute('id', name);
          field.setAttribute('rows', String(rows));
          field.setAttribute('aria-label', label);
          wrap.appendChild(title);
          wrap.appendChild(field);
          draftWrap.appendChild(wrap);
          return field;
        };
        const riassuntoField = draftField('voiceRiassunto', 'Riassunto', 3);
        const decisioniField = draftField('voiceDecisioni', 'Decisioni', 2);
        const passiField = draftField('voiceProssimiPassi', 'Prossimi passi', 2);
        if (carriedRiassunto !== '') riassuntoField.value = carriedRiassunto;
        if (carriedDecisioni !== '') decisioniField.value = carriedDecisioni;
        if (carriedPassi !== '') passiField.value = carriedPassi;
        if (structuredFor !== null) draftWrap.setAttribute('data-structured-for', structuredFor);
        showDraft(draftShownCarried || structuredFor !== null || carriedRiassunto !== '' || carriedDecisioni !== '' || carriedPassi !== '');
        manualButton.addEventListener('click', () => {
          showDraft(true);
          riassuntoField.focus?.();
        });
        // Verifica Mac 19/11 (lente AI-native): before a draft the AI is the
        // main action and «Salva» stays secondary; once a draft is on screen
        // «Salva» takes the lead (data-step on the panel, CSS only).
        const saveButton = el('button', 'ui-btn ui-btn-secondary bo-voice-save', 'Salva in cronologia');
        saveButton.setAttribute('type', 'button');
        saveButton.setAttribute('data-action', 'save-voice-note');
        structureButton.addEventListener('click', () => uiBusy(structureButton, 'Ordino…', async () => {
          const spaceId = activeSpaceId();
          if (spaceId === null) {
            voiceError.textContent = 'Scegli uno spazio per ordinare la nota con l’AI.';
            return;
          }
          const text = String(voiceInput.value ?? '').trim();
          if (text === '') {
            voiceError.textContent = 'Detta o scrivi prima com’è andata la chiamata.';
            return;
          }
          voiceError.textContent = '';
          try {
            const draft = await client.request('/api/call-intelligence/voice-note', {
              method: 'POST',
              body: JSON.stringify({ spaceId, text }),
            });
            riassuntoField.value = String(draft?.riassunto ?? '');
            decisioniField.value = String(draft?.decisioni ?? '');
            passiField.value = String(draft?.prossimiPassi ?? '');
            showDraft(true);
            structuredFor = text;
            draftWrap.setAttribute('data-structured-for', text);
            voiceError.textContent = '';
          } catch (error) {
            const code = typeof error?.code === 'string' ? error.code : '';
            if (code === 'VOICE_NOTE_UNAVAILABLE' || COMPOSER_AI_OFF_CODES.has(code)) {
              voiceError.textContent = 'L’AI non è attiva in questo spazio: la bozza resta qui sotto, modificala e salvala lo stesso.';
              showDraft(true);
            } else if (Number(error?.status) === 400 || code === 'VALIDATION_ERROR') {
              // Verifica Mac 19/11 14:57Z: a refused dictation is not a silent
              // AI — say what the operator can do now, and open the draft.
              voiceError.textContent = 'L’AI non è riuscita a ordinare questo testo: salvalo così com’è, oppure dividilo tu qui sotto.';
              showDraft(true);
            } else {
              voiceError.textContent = humanReadError(error, { failed: 'L’AI non ha risposto. Riprova tra poco.' });
            }
          }
        }));
        saveButton.addEventListener('click', () => uiBusy(saveButton, 'Salvo…', async () => {
          if (noteSaving) return;
          const riassunto = String(riassuntoField.value ?? '').trim();
          const decisioni = String(decisioniField.value ?? '').trim();
          const passi = String(passiField.value ?? '').trim();
          const dictated = String(voiceInput.value ?? '').trim();
          // Without an AI draft the dictated text itself is the note, so the
          // AI-off path still saves — the option said why, it never blocks.
          // Verifica Mac 19/11: only the parts written land — no empty
          // «Decisioni:» in the cronologia.
          const parts = [['Riassunto', riassunto], ['Decisioni', decisioni], ['Prossimi passi', passi]]
            .filter(([, value]) => value !== '')
            .map(([label, value]) => `${label}: ${value}`);
          const body = parts.length > 0 ? parts.join('\n') : dictated;
          if (body === '') {
            voiceError.textContent = 'Detta o scrivi prima com’è andata la chiamata.';
            return;
          }
          if (body.length > NOTE_MAX) {
            voiceError.textContent = NOTE_TOO_LONG;
            return;
          }
          // A draft structured from older words never saves as the current
          // dictation (voce 5036bc435465): reordering after the dictation
          // changed — or clearing the draft to save the words as-is — comes
          // first. Untouched manual drafts (never structured) still save.
          if (body !== dictated && structuredFor !== null && dictated !== structuredFor) {
            voiceError.textContent = 'La bozza è di un dettato diverso: premi di nuovo «Ordina con l’AI» prima di salvare.';
            return;
          }
          noteSaving = true;
          voiceError.textContent = '';
          try {
            const saved = await client.request('/api/customer-hub/notes', {
              method: 'POST',
              body: JSON.stringify({ resource: noteCtx.resource, id: noteCtx.id, body }),
            });
            voiceInput.value = '';
            riassuntoField.value = '';
            decisioniField.value = '';
            passiField.value = '';
            structuredFor = null;
            carriedText = '';
            carriedRiassunto = '';
            carriedDecisioni = '';
            carriedPassi = '';
            draftWrap.removeAttribute('data-structured-for');
            showDraft(false);
            const refreshed = refreshParts(noteCtx.resource, noteCtx.id, ['timeline'],
              (loaded) => withNote(loaded, saved, body));
            toast('Nota aggiunta in cima alla cronologia');
            await refreshed;
          } catch (error) {
            const said = noteRefusalText(error);
            voiceError.textContent = said;
            toast(said, true);
          } finally {
            noteSaving = false;
          }
        }));
        voiceBar.appendChild(structureButton);
        voicePanel.appendChild(voiceError);
        voicePanel.appendChild(draftWrap);
        voicePanel.appendChild(manualButton);
        const voiceFoot = el('div', 'bo-voice-foot');
        voiceFoot.appendChild(el('p', 'bo-muted bo-voice-foot-hint', 'Va nella cronologia del cliente. Non viene inviata a nessuno.'));
        voiceFoot.appendChild(saveButton);
        voicePanel.appendChild(voiceFoot);
      };
      voiceToggle.addEventListener('click', () => {
        if (voiceOpen) {
          stashPanelWords();
          voiceOpen = false;
          voiceToggle.textContent = 'Detta nota vocale';
          voiceToggle.setAttribute('aria-expanded', 'false');
          while (voicePanel.firstChild) voicePanel.removeChild(voicePanel.firstChild);
          stopDictation();
          return;
        }
        voiceOpen = true;
        voiceToggle.textContent = 'Chiudi dettato';
        voiceToggle.setAttribute('aria-expanded', 'true');
        while (voicePanel.firstChild) voicePanel.removeChild(voicePanel.firstChild);
        buildVoicePanel();
      });
      if (voiceOpen) {
        voiceToggle.textContent = 'Chiudi dettato';
        voiceToggle.setAttribute('aria-expanded', 'true');
        buildVoicePanel();
      }
      voiceWrap.appendChild(voicePanel);
      composerSlot.appendChild(voiceWrap);
    }
  }

  // Voce 2c1c0e149cf9: the still-open work tasks for the recap panel's
  // PROSSIME AZIONI — the same server list, never an optimistic copy. Null
  // when the package is not composed. A cancelled step is not a next
  // action (seguito 17/11: it read as to-do in the block).
  const openTasksOf = (profile) => {
    if (profile?.workTasks?.available !== true) return null;
    const items = Array.isArray(profile.workTasks.items) ? profile.workTasks.items : [];
    return items.filter((item) => item?.status !== 'done' && item?.status !== 'completed' && item?.status !== 'cancelled');
  };
  // Voce 2c1c0e149cf9: an agent-opened task is an AI suggestion — the
  // prototype's «✦ suggeriti» mark, read from the record's openedByType
  // (the work package writes user|agent|system), never invented.
  const suggestedMark = (task) => (task?.openedByType === 'agent'
    ? el('span', 'bo-scheda-suggested', ' ✦ suggeriti') : null);
  // Voce 59def6cb805d (C24): the prototype's circular check before each
  // step. It completes the real work task through the work-task `complete`
  // action (the same path Oggi uses), then re-reads the card. Without an id
  // or a card context there is no button — the step stays plain text.
  function stepCompleteButton(taskId, name, stepCtx) {
    if (typeof taskId !== 'string' || taskId === ''
      || !stepCtx || typeof stepCtx.resource !== 'string' || typeof stepCtx.id !== 'string') return null;
    const check = el('button', 'bo-scheda-step-check', '');
    check.setAttribute('type', 'button');
    check.setAttribute('data-action', 'complete-step');
    check.setAttribute('aria-label', `Segna come fatto: ${name}`);
    check.setAttribute('title', 'Segna come fatto');
    let busy = false;
    check.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      check.setAttribute('aria-busy', 'true');
      try {
        await client.request(`/api/modules/work-task/records/${encodeURIComponent(taskId)}/actions/complete`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        toast(`Fatto: ${name}`);
        await renderCard(stepCtx.resource, stepCtx.id);
      } catch (error) {
        toast(humanReadError(error, { failed: 'Passo non aggiornato. Riprova più tardi.' }), true);
        busy = false;
        check.setAttribute('aria-busy', 'false');
      }
    });
    return check;
  }
  /** One open task row: the circular check, the name, the ✦ mark when the AI suggested it. */
  function stepRow(task, stepCtx) {
    const name = typeof task?.name === 'string' && task.name !== '' ? task.name : 'attività';
    const taskId = typeof task?.id === 'string' && task.id !== '' ? task.id : null;
    const check = taskId === null ? null : stepCompleteButton(taskId, name, stepCtx);
    if (check === null) {
      const line = el('p', 'bo-scheda-step', name);
      const mark = suggestedMark(task);
      if (mark) line.appendChild(mark);
      return line;
    }
    const row = el('div', 'bo-scheda-step bo-scheda-step-row');
    row.appendChild(check);
    const words = el('span', undefined, name);
    const mark = suggestedMark(task);
    if (mark) words.appendChild(mark);
    row.appendChild(words);
    return row;
  }

  /**
   * Voce 4ec1fe6d (verifica Mac 13/11 17:49Z): il link alle offerte
   * dell'azienda collegata per una scheda persona senza offerte proprie.
   * Il profilo dietro la scheda persona tiene solo i record del contatto
   * (voce 1e89d516cfc3: un'offerta dell'azienda su ogni scheda persona
   * mostrerebbe a tre contatti la stessa riga), così l'offerta dell'azienda
   * si apre dalla scheda dell'azienda — un click, mai una riga inventata
   * qui. Solo persona con azienda vera (il profilo nasconde già «Senza
   * azienda» e i segnaposto: identity.company null): id o nome vuoti,
   * scheda azienda e profilo illeggibile non collegano niente.
   * @param {any} profile @param {{ resource?: string } | null} offerCtx
   */
  /**
   * Voce 4ec1fe6d (merge con main 19/11, restringe contro 4cfa30c164ca):
   * l'azienda collegata conta solo se ha offerte da aprire — un link
   * verso una scheda azienda senza offerte ricreerebbe il riquadro
   * fantasma che 4cfa30c164ca ha tolto ad Ada Rossi.
   * @param {any} companyProfile
   */
  function companyHasOffers(companyProfile) {
    for (const section of [companyProfile?.opportunities, companyProfile?.quotes]) {
      if (section?.available !== true) continue;
      if (typeof section.count === 'number' && section.count > 0) return true;
      if (Array.isArray(section.items) && section.items.length > 0) return true;
    }
    return false;
  }

  function companyOfferLink(profile, offerCtx, companyProfile = null) {
    if (!offerCtx || offerCtx.resource !== 'contact') return null;
    if (!companyHasOffers(companyProfile)) return null;
    const company = profile?.identity?.company;
    const id = typeof company?.id === 'string' && company.id !== '' ? company.id : null;
    const name = typeof company?.name === 'string' && company.name.trim() !== '' ? company.name.trim() : null;
    if (id === null || name === null) return null;
    const link = el('a', 'bo-scheda-offer-link');
    link.setAttribute('href', `#/customer-card/company/${encodeURIComponent(id)}`);
    link.appendChild(el('span', 'bo-scheda-offer-company-name', `Offerte di ${name}`));
    return link;
  }

  function offer(box, profile, offerCtx, profileError = null, pipelines = [], companyProfile = null) {
    // Voce 908f2eb9bbfb, review round 2: a failed profile read fails this
    // section too, instead of vanishing as "no offer".
    if (profileError) {
      box.appendChild(el('h4', undefined, 'Offerta'));
      readError(box, profileError, "L'offerta non si è potuta leggere. Riprova più tardi.");
      return true;
    }
    // Voce cc525cd6a3c5: the offer panel shows one commercial line for THIS
    // customer only — the profile behind it is already scoped to the customer
    // (contact-scoped records never leak onto a company-mate's card), so the
    // first row here is this customer's own. A quote carries no human name of
    // its own, so it reads after the opportunity it was made for; the state
    // reads in Italian, never a raw English status or a bare record id.
    // Voce 1a066ddfe42a: uncomposed offer packages hide the whole block.
    // Voce 2f2d22f2: the card shows an offer only when there is one — a
    // readable-but-empty commercial page hides the whole block too, instead
    // of reading «Nessuna offerta firmata».
    const quotes = profile?.quotes?.available === true && Array.isArray(profile.quotes.items) ? profile.quotes.items : null;
    const opportunities = profile?.opportunities?.available === true && Array.isArray(profile.opportunities.items)
      ? profile.opportunities.items : null;
    if (quotes === null && opportunities === null) return false;
    const fromQuote = (quotes ?? []).length > 0;
    const first = fromQuote ? quotes[0] : ((opportunities ?? [])[0] ?? null);
    if (!first) {
      // Voce 4ec1fe6d: una persona senza offerte proprie ma con azienda
      // collegata CHE HA offerte collega le offerte dell'azienda (un link
      // alla scheda azienda, dove l'offerta si apre con il suo link)
      // invece di nascondere il riquadro: prima non mostrava né collegava
      // niente. Su azienda senza offerte (o illeggibile) il riquadro resta
      // nascosto (voce 4cfa30c164ca: niente fantasmi).
      const companyLink = companyOfferLink(profile, offerCtx, companyProfile);
      // No linked offer: when BOTH commercial sections were readable (even
      // empty) the customer plainly has none, and the card stays hidden —
      // the scheda reads an offer only when one exists. An empty
      // opportunities read never proves there are no quotes when the quotes
      // read itself failed — the unavailable reason reads instead, never a
      // confirmed absence.
      if (quotes !== null && opportunities !== null) {
        if (companyLink === null) return false;
        box.appendChild(el('h4', undefined, 'Offerta'));
        box.appendChild(companyLink);
        return true;
      }
      box.appendChild(el('h4', undefined, 'Offerta'));
      // The unavailable reason stays in the API response and the logs, never
      // on screen: production reasons are English system phrases, and the
      // scheda reads only fixed Italian (voce 1a066ddf).
      box.appendChild(el('p', 'bo-muted', 'offerte non disponibili'));
      return true;
    }
    box.appendChild(el('h4', undefined, 'Offerta'));
    const rawName = fromQuote ? (first?.opportunityName ?? first?.name) : first?.name;
    const name = typeof rawName === 'string' && rawName !== '' ? rawName : 'offerta';
    // Backlog a551982c06eb: the state is the offer's stage, as the Pipeline
    // board and the offer detail say it (offerStageLabel). A quote's own
    // status is its approval («approvata» meant the price was cleared, not
    // the sale): it reads only for a quote with no readable opportunity,
    // and in full on #/quotes/<id>, where the line links.
    // backlog:a060a4aa65b6 (verifica 14/11: «qualificazione» on an offer
    // outside any board): the state reads as the Pipeline names it, with a
    // capital — «Qualificazione», «Prova» — never the bare lower-case word.
    const offerStatus = upperFirst(shownOfferState(first, fromQuote, opportunities, pipelines));
    // Name and state read as one line for assistive tech and tests («nome · stato»); on screen the state is the prototype's pill.
    // backlog:06457e5c9717: the badge always in the same place — the last
    // thing on the line; an unknown state reads as a dash, never missing.
    const line = el('p', 'bo-scheda-offer');
    line.appendChild(el('span', 'bo-scheda-offer-name', name));
    line.appendChild(el('span', 'bo-scheda-sep', ' · '));
    line.appendChild(el('span', 'bo-scheda-offer-state', offerStatus || '—'));
    // backlog:a2ea75f705fd: the offer line opens the offer page
    // (#/offerte/<opportunity id>) — stato, valore, preventivi e storia in
    // one place — for a quote row (its offer) and an offer row alike. Only
    // a quote that names no offer keeps its own detail (#/quotes/<id>).
    const offerId = fromQuote
      ? (typeof first?.opportunityId === 'string' && first.opportunityId !== '' ? first.opportunityId : null)
      : (typeof first?.id === 'string' && first.id !== '' ? first.id : null);
    const quoteOnly = offerId === null && fromQuote && typeof first?.id === 'string' && first.id !== '' ? first.id : null;
    // backlog:96c7b56001ba: the offer page goes back to this scheda.
    const here = offerCtx && typeof offerCtx.resource === 'string' && typeof offerCtx.id === 'string'
      ? `/cliente/${encodeURIComponent(offerCtx.resource)}/${encodeURIComponent(offerCtx.id)}` : '';
    const offerPageHref = offerId !== null ? `#/offerte/${encodeURIComponent(offerId)}${here}` : null;
    const offerHref = offerPageHref ?? (quoteOnly !== null ? `#/quotes/${encodeURIComponent(quoteOnly)}` : null);
    // Voce 59def6cb805d (C25): the prototype's big amount, read from the
    // server total the profile carries — never summed here. No figure (a
    // recurring quote, a record without a value, an empty draft) shows none.
    const amount = Number.isSafeInteger(first?.amountCents) && first.amountCents > 0
      && typeof first?.currency === 'string' && first.currency !== ''
      ? el('p', 'bo-scheda-offer-amount', formatAmount(first.amountCents, first.currency)) : null;
    // backlog:1e07362849db: the figure reads with its label — a quote row
    // shows the quote total («preventivo», «preventivo in bozza» for a
    // draft), an offer row the offer value («valore dell’offerta», like the
    // offer page hero): never two bare figures that read as the same.
    const amountNote = amount === null ? null : el('p', 'bo-scheda-offer-amount-note',
      fromQuote ? (first?.status === 'draft' ? 'preventivo in bozza' : 'preventivo') : 'valore dell’offerta');
    // backlog:d4270d5efebe: a quote line hid the offer value the Clienti list
    // shows (the list sums open opportunities, the scheda showed only the
    // quote total: 1 € vs 15 € on 19/11). Paint the linked opportunity's own
    // value beside the quote total, with the same «valore dell’offerta»
    // label the offer row uses — the list's words for the linked row's own
    // figure. Shown only when it differs AND the linked row is open by the
    // same rule the list uses (review #1142 P1, isLinkedOfferOpen): a
    // won/lost/closed linked offer is out of the list total, so the scheda
    // never paints it beside the quote as if it were the list figure. With
    // several open offers the list sums them all while this line shows only
    // the linked one (follow-up, disclosed in the PR).
    const linkedOffer = fromQuote && typeof first?.opportunityId === 'string' && Array.isArray(opportunities)
      ? opportunities.find((candidate) => candidate?.id === first.opportunityId) ?? null
      : null;
    const linkedDiffers = linkedOffer !== null
      && (linkedOffer.amountCents !== first?.amountCents || linkedOffer.currency !== first?.currency);
    const offerAmount = linkedDiffers && isLinkedOfferOpen(linkedOffer, pipelines)
      && Number.isSafeInteger(linkedOffer?.amountCents) && linkedOffer.amountCents > 0
      && typeof linkedOffer?.currency === 'string' && linkedOffer.currency !== ''
      ? el('p', 'bo-scheda-offer-amount', formatAmount(linkedOffer.amountCents, linkedOffer.currency)) : null;
    const offerAmountNote = offerAmount === null ? null : el('p', 'bo-scheda-offer-amount-note', 'valore dell’offerta');
    if (offerHref === null) {
      box.appendChild(line);
      if (amount) box.appendChild(amount);
      if (amountNote) box.appendChild(amountNote);
      if (offerAmount) box.appendChild(offerAmount);
      if (offerAmountNote) box.appendChild(offerAmountNote);
    } else {
      const link = el('a', 'bo-scheda-offer-link');
      link.setAttribute('href', offerHref);
      link.appendChild(line);
      if (amount) link.appendChild(amount);
      if (amountNote) link.appendChild(amountNote);
      if (offerAmount) link.appendChild(offerAmount);
      if (offerAmountNote) link.appendChild(offerAmountNote);
      box.appendChild(link);
    }
    // Voce 714433c2: «Cambia stato» — the stato shown above changes from a
    // menu. The menu moves the shown opportunity through the governed
    // `request-opportunity-stage-change` workflow (POST
    // /api/opportunities/:id/stage), never a direct write: a renewal moving
    // to proposal past the approval threshold lands in «in attesa di
    // approvazione» with a toast saying so, like the pipeline board. The
    // menu acts on exactly the stato the line shows: since backlog
    // a551982c06eb that is the offer's stage even on a quote line, so the
    // menu acts on the quote's opportunity (the quote's own approval
    // changes from the quotes screen). A refused
    // move keeps the menu with the server's Italian error, and a completed
    // move re-reads the card so the line is the server's state, never an
    // optimistic copy. The header Cliente/Contatto pill stays derived (see
    // customer-status.js): this menu does not touch it.
    // Backlog 1e939a362c7c: every offer has the menu — a quote line acts on
    // its opportunity, a placed offer moves through its pipeline (see
    // offerStageMenu).
    const stageMenu = offerCtx && typeof offerCtx.resource === 'string' && typeof offerCtx.id === 'string'
      ? offerStageMenu(first, fromQuote, opportunities, pipelines) : null;
    if (stageMenu) {
      const wrap = el('div', 'bo-scheda-stage-menu');
      const button = el('button', undefined, 'Cambia stato');
      button.setAttribute('type', 'button');
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('data-action', 'change-offer-stage');
      const menu = el('div', 'bo-scheda-stage-voices hidden');
      menu.setAttribute('role', 'menu');
      const isClosed = () => String(menu.getAttribute('class') ?? '').split(/\s+/).includes('hidden');
      const syncMenu = () => {
        button.setAttribute('aria-expanded', isClosed() ? 'false' : 'true');
      };
      // backlog:818092e31a15: opening the menu moves focus to its first
      // voice; Freccia giù on the button enters that voice, Esc closes
      // and gives focus back to the button.
      const focusStageFirstVoice = () => {
        const first = menu.querySelector('button');
        if (typeof first?.focus === 'function') first.focus();
      };
      const openStageMenu = () => {
        menu.setAttribute('class', 'bo-scheda-stage-voices');
        syncMenu();
        focusStageFirstVoice();
      };
      const close = (refocus = false) => {
        if (!isClosed()) menu.setAttribute('class', 'bo-scheda-stage-voices hidden');
        syncMenu();
        if (refocus && typeof button.focus === 'function') button.focus();
      };
      button.addEventListener('click', () => {
        if (isClosed()) openStageMenu();
        else close();
      });
      button.addEventListener('keydown', (event) => {
        if (event?.key === 'ArrowDown') {
          event.preventDefault?.();
          if (isClosed()) openStageMenu();
          else focusStageFirstVoice();
        } else if (event?.key === 'Escape') close(true);
      });
      menu.addEventListener('keydown', (event) => { if (event?.key === 'Escape') close(true); });
      const stageError = el('small', 'field-error', '');
      const stageStatus = el('small', 'bo-muted', '');
      stageStatus.setAttribute('role', 'status');
      let stageBusy = false;
      const failed = 'Stato non aggiornato. Riprova più tardi.';
      /** One move: the pipeline's move-stage action or the governed core workflow. */
      const move = async (voice, reason = null) => {
        if (stageBusy) return;
        stageBusy = true;
        stageError.textContent = '';
        stageStatus.textContent = '';
        try {
          if (stageMenu.kind === 'pipeline') {
            const input = { toStage: voice.key, fromStage: stageMenu.current };
            if (reason) input.reason = reason;
            await client.request(
              `/api/modules/${encodeURIComponent(stageMenu.pipeline.module)}/records/${encodeURIComponent(stageMenu.id)}/actions/move-stage`,
              { method: 'POST', body: JSON.stringify(input) },
            );
            close();
            // backlog:2a214b66fe12: the pill moves the moment the toast
            // says so; then only card and profile are read again.
            historyReads.delete(stageMenu.id);
            historySettled.delete(stageMenu.id);
            const refreshed = refreshParts(offerCtx.resource, offerCtx.id, ['card', 'profile'],
              (loaded) => withOfferStage(loaded, stageMenu.id, 'pipeline', voice.key));
            // backlog:26afd13657c5: the board's words (upperFirst), like the
            // offer page — never the raw lowercase core voice.
            toast(`Spostata in ${upperFirst(voice.label)}.`);
            await refreshed;
          } else {
            const result = await client.request(
              `/api/opportunities/${encodeURIComponent(stageMenu.id)}/stage`,
              { method: 'POST', body: JSON.stringify({ targetStage: voice.key }) },
            );
            close();
            // The stage route returns the workflow envelope
            // { runId, status, output }: the approval gate reads in
            // output.outcome, never in a top-level outcome. A move waiting
            // for approval did not happen yet: nothing moves on screen.
            const waiting = result?.output?.outcome === 'approval_required';
            historyReads.delete(stageMenu.id);
            historySettled.delete(stageMenu.id);
            const refreshed = refreshParts(offerCtx.resource, offerCtx.id, ['card', 'profile'],
              waiting ? null : (loaded) => withOfferStage(loaded, stageMenu.id, 'core', voice.key));
            toast(waiting
              ? 'Stato aggiornato: serve un\u2019approvazione'
              : 'Stato aggiornato');
            await refreshed;
          }
        } catch (error) {
          // Review #683: a move the server still holds (the pilot queue) is
          // not a failure — it reads neutral, like «Non ancora confermato»
          // on the board, never as an error.
          if (error?.code === 'BO_CRM_PENDING') {
            close();
            const pending = 'Non ancora confermato: ricarica la scheda tra poco.';
            stageStatus.textContent = pending;
            toast(pending);
            return;
          }
          const text = humanReadError(error, { failed });
          stageError.textContent = text;
          toast(text, true);
        } finally {
          stageBusy = false;
        }
      };
      // A pipeline won/lost stage asks the board's own Conferma (shared
      // component, never a native confirm()): the question names the offer,
      // a lost stage needs the reason, and only Conferma posts.
      const confirmPanel = createStageConfirm(doc);
      let confirmVoice = null;
      const offerName = name;
      confirmPanel.yes.addEventListener('click', () => {
        if (!confirmVoice) return;
        const answer = readStageConfirm(confirmPanel, confirmVoice);
        if (!answer.ok) return;
        void uiBusy(confirmPanel.yes, 'Sposto…', () => move(confirmVoice, answer.reason ?? null));
      });
      confirmPanel.no.addEventListener('click', () => {
        confirmVoice = null;
        confirmPanel.box.setAttribute('class', 'card-confirm hidden');
      });
      for (const voiceDef of stageMenu.voices) {
        // backlog:26afd13657c5: the voices read the board's labels — the
        // state pill above and the board columns upper-case them, and so
        // does the offer page; the menu never shows the raw lowercase core
        // voice («proposta») beside a «Proposta» pill.
        const voice = el('button', undefined, upperFirst(voiceDef.label) ?? voiceDef.key);
        voice.setAttribute('type', 'button');
        voice.setAttribute('role', 'menuitem');
        voice.setAttribute('data-stage', voiceDef.key);
        voice.addEventListener('click', () => {
          if (stageMenu.kind === 'pipeline' && stageNeedsConfirm(voiceDef)) {
            confirmVoice = voiceDef;
            close();
            showStageConfirm(confirmPanel, offerName, voiceDef);
            return;
          }
          void uiBusy(voice, 'Sposto…', () => move(voiceDef));
        });
        menu.appendChild(voice);
      }
      wrap.appendChild(button);
      wrap.appendChild(menu);
      wrap.appendChild(confirmPanel.box);
      wrap.appendChild(stageStatus);
      wrap.appendChild(stageError);
      box.appendChild(wrap);
    }
    // backlog:7fa422415232: «Invia offerta» on the scheda offer line — only
    // when the line is an approved quote, the one state the server shares
    // through `share-link`. One press mints the public link (the server
    // reuses the live link of the same version, so a second press shows the
    // same URL), stages the ready Italian message as the composer draft so it
    // is already in the message field when the operator opens «Scrivi», and
    // fills the open composer at once when one is already open. The send
    // stays the operator's Invia; the sent message then lands in the
    // cronologia through the normal send flow.
    if (fromQuote && first?.status === 'approved' && typeof first?.id === 'string' && first.id !== ''
      && offerCtx && typeof offerCtx.resource === 'string' && typeof offerCtx.id === 'string') {
      const shareWrap = el('div', 'bo-scheda-share');
      // backlog:19adbbb982ef: the same shape and words as the offer page
      // (#1143) — «Invia offerta» is the main action of the line, the link
      // reads as a short copyable pill (never the raw URL, never a system
      // link), and one status line says where the message is. No toast for
      // the scheda on screen: the line is the one notice.
      const shareButton = el('button', 'primary small', 'Invia offerta');
      shareButton.setAttribute('type', 'button');
      shareButton.setAttribute('data-action', 'scheda-share-link');
      const sharePill = el('span', 'offer-share-pill');
      sharePill.setAttribute('hidden', 'hidden');
      const shareLine = el('p', 'bo-muted offer-share-line', '');
      shareLine.setAttribute('role', 'status');
      /** @param {string} text @param {boolean} [failed] */
      const sayShare = (text, failed = false) => {
        shareLine.setAttribute('class', failed ? 'field-error offer-share-line' : 'bo-muted offer-share-line');
        shareLine.textContent = text;
      };
      // backlog:e5de90ac5daf: a live link minted in another session is not
      // readable here (the server never resends its bearer): the single
      // status line reads the same words as the offer page, with «pagina
      // offerta» linked to the offer page where «Crea un nuovo link» mints
      // a fresh one. Never a toast — the line is the one notice.
      const sayShareLiveLink = () => {
        if (offerPageHref === null) {
          sayShare('Il link esiste già ma non è visibile qui. Questo preventivo non è associato a un’offerta.', true);
          return;
        }
        shareLine.setAttribute('class', 'field-error offer-share-line');
        shareLine.textContent = '';
        const [before, after] = OFFER_SHARE_LIVE_LINK_LOST.split('pagina offerta');
        const open = el('a', 'offer-share-link-open', 'pagina offerta');
        open.setAttribute('href', offerPageHref);
        open.setAttribute('title', 'Apri la pagina offerta');
        shareLine.appendChild(el('span', undefined, before));
        shareLine.appendChild(open);
        shareLine.appendChild(el('span', undefined, after));
      };
      /** The pill of the ready link: short label, whole URL only in the href and on the clipboard. @param {string} url */
      const showPill = (url) => {
        while (sharePill.firstChild) sharePill.removeChild(sharePill.firstChild);
        const open = el('a', 'offer-share-link-open', offerShareShortLabel(url));
        open.setAttribute('href', url);
        open.setAttribute('data-action', 'offer-share-open');
        open.setAttribute('title', 'Apri il link dell\u2019offerta');
        const copy = el('button', 'offer-share-copy', 'Copia link');
        copy.setAttribute('type', 'button');
        copy.setAttribute('data-action', 'offer-share-copy-link');
        copy.addEventListener('click', () => {
          void copyToClipboard(url).then((copied) => {
            copy.textContent = copied ? 'Copiato' : 'Copia non riuscita';
          });
        });
        sharePill.appendChild(open);
        sharePill.appendChild(copy);
        sharePill.removeAttribute('hidden');
      };
      const shareSend = () => uiBusy(shareButton, 'Creo il link…', async () => {
        // Review Muse #905 (P1): a slow share-link answer must never land
        // on another customer's composer. The scheda and the space are
        // captured before the POST; the draft and the link map keep the
        // pressed values, while the live composer and the status line
        // update only when the same scheda is still on screen.
        const pressShown = shownKey;
        const pressSpaceId = activeSpaceId();
        const pressKey = pressSpaceId !== null ? `${pressSpaceId}:${offerCtx.resource}:${offerCtx.id}` : null;
        sayShare('Creo il link…');
        try {
          const answer = await client.request(
            `/api/modules/quote/records/${encodeURIComponent(first.id)}/actions/share-link`,
            { method: 'POST', idempotencyKey: submissions.issueKey(), body: JSON.stringify({}) },
          );
          const result = answer?.result ?? answer ?? {};
          const fresh = typeof result.token === 'string' && result.token !== '' ? result.token : null;
          let staged = null;
          if (fresh !== null) {
            const origin = typeof deps.origin === 'string' && deps.origin !== ''
              ? deps.origin
              : (typeof globalThis.location?.origin === 'string' ? globalThis.location.origin : '');
            const url = offerShareUrl(origin, fresh);
            if (url === null) {
              if (mount.contains(shareLine)) sayShare('Link non creato: indirizzo non valido. Riprova più tardi.', true);
              return;
            }
            const share = result.share ?? null;
            staged = {
              url,
              expiresAt: typeof share?.expiresAt === 'string' ? share.expiresAt : null,
            };
            schedaShareLinks.set(first.id, staged);
          } else {
            staged = schedaShareLinks.get(first.id) ?? null;
          }
          if (staged === null) {
            if (mount.contains(shareLine)) {
              if (result.alreadyExisted === true) sayShareLiveLink();
              else sayShare('Link non creato: la risposta è senza link. Riprova più tardi.', true);
            }
            return;
          }
          const message = offerShareMessage({ offerName: name, url: staged.url, expiresAt: staged.expiresAt }) ?? staged.url;
          const offerSubject = typeof name === 'string' && name.trim() !== '' ? `Offerta «${name.trim()}»` : '';
          if (pressKey !== null) {
            const draft = composerDrafts.get(pressKey) ?? { text: '', subject: '', aiBefore: null };
            // backlog:dffa472d6baa (2): merge, never replace — typed text
            // stays first and the message lands after it, once.
            draft.text = mergeHandoffIntoDraft(draft.text, message);
            if ((draft.subject ?? '') === '' && offerSubject !== '') draft.subject = offerSubject;
            composerDrafts.set(pressKey, draft);
          }
          // The live composer belongs to whoever is on screen now: only
          // the pressed scheda, still shown in the same space, receives it.
          // That scheda is gone from the screen, so the toast is the only
          // place left to say where the link waits.
          if (shownKey !== pressShown || activeSpaceId() !== pressSpaceId || !mount.contains(shareLine)) {
            toast('Link pronto per la scheda precedente: riaprila per inviarlo.');
            return;
          }
          showPill(staged.url);
          sayShare(`${fresh === null ? 'Link già pronto, da inviare: è lo stesso di prima.' : 'Link pronto, da inviare.'} Messaggio pronto nel composer: premi Invia.`);
          // backlog:19adbbb982ef: one press, one place to send — the composer
          // opens with the message (or takes it, when already open).
          const area = mount.querySelector('.bo-scheda-composer-text');
          if (area) {
            // backlog:dffa472d6baa (2): the open composer merges too — what
            // the operator typed stays on screen, the message lands after it.
            area.value = mergeHandoffIntoDraft(area.value, message);
            // Review Muse #1157 (P1): the open composer shows the subject too —
            // the draft keeps what the fields show, so a subject held only in
            // the draft was wiped by the first keystroke. An empty subject
            // field takes the offer subject; a typed one stays.
            const subjectField = mount.querySelector('.bo-scheda-composer-subject');
            if (subjectField && String(subjectField.value ?? '') === '' && offerSubject !== '') subjectField.value = offerSubject;
          } else {
            const shownCard = lastShown !== null && lastShown.key === shownKey ? (lastShown.loaded?.card ?? null) : null;
            if (composerOpener !== null && shownCard !== null) composerOpener(shownCard, offerCtx);
          }
        } catch (error) {
          // backlog:dffa472d6baa (1): the same shown-scheda guard as the
          // success branch — an error landing after a navigation writes
          // nothing, not even on the detached line. humanWriteError logs
          // the cause first (review #1158 P1: the guarded return must not
          // swallow it), then the failure surfaces globally through the
          // toast, like the success branch does — never silently.
          const failure = humanWriteError(error, { failed: 'Link non creato. Riprova più tardi.' });
          if (shownKey !== pressShown || activeSpaceId() !== pressSpaceId || !mount.contains(shareLine)) {
            toast(failure, true);
            return;
          }
          sayShare(failure, true);
        }
      });
      shareButton.addEventListener('click', () => { void shareSend(); });
      shareWrap.appendChild(shareButton);
      shareWrap.appendChild(sharePill);
      shareWrap.appendChild(shareLine);
      shareWrap.__shareOffer = shareSend;
      const known = schedaShareLinks.get(first.id);
      if (known) {
        showPill(known.url);
        sayShare('Link già pronto, da inviare: il messaggio è nel composer.');
      }
      box.appendChild(shareWrap);
    }
    paintStateHistory(box, historyTarget(first, fromQuote), profile, pipelines);
    return true;
  }

  /**
   * Backlog c1649d1d: «Storia stati» — the state moves of the shown offer
   * (who, from which stage to which, when), read from the same audit trail
   * the offer detail paints. The trail is decoration: it fills after the
   * card, an unreadable trail reads one honest line (and logs its cause,
   * never its payload), and an offer with no move yet reads none. A move
   * whose side has no label reads the generic Italian line, like the
   * detail — never a raw key, and never a false-empty history when the
   * pipelines are unavailable.
   */

  /** Log a decoration-read failure with its cause, never its payload. */
  function logHistoryFailure(error, area = 'scheda-stati') {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[bo] offerta non leggibile', {
        area,
        code: error?.code ?? null,
        name: typeof error?.name === 'string' ? error.name : null,
        spaceId: activeSpaceId(),
        status: Number(error?.status ?? 0) || null,
      });
    }
  }
  function historyTarget(first, fromQuote) {
    if (!first || typeof first !== 'object') return null;
    if (fromQuote) {
      return typeof first.opportunityId === 'string' && first.opportunityId !== '' ? first.opportunityId : null;
    }
    return typeof first.id === 'string' && first.id !== '' ? first.id : null;
  }

  function paintStateHistory(box, targetId, profile, pipelines) {
    if (typeof targetId !== 'string' || targetId === '') return;
    const owner = profile?.opportunities?.available === true && Array.isArray(profile.opportunities.items)
      ? profile.opportunities.items.find((candidate) => candidate?.id === targetId)?.owner ?? null
      : null;
    const companyName = typeof profile?.identity?.company?.name === 'string'
      && profile.identity.company.name !== '' ? profile.identity.company.name : null;
    const title = el('p', 'bo-scheda-offer-history-title', 'Storia stati');
    box.appendChild(title);
    const loading = el('p', 'bo-muted', 'Caricamento…');
    // backlog:947260f9f036: a history already read fills at once on a repaint.
    const settled = historySettled.get(targetId);
    // backlog:fb35de38db49: while the fresh history is in flight, the rows
    // already shown stay — the fill below replaces them when it lands.
    const kept = settled === undefined ? historyKept.get(targetId) : undefined;
    if (settled === undefined && kept === undefined) box.appendChild(loading);
    const fill = (items, people = []) => {
      if (loading.parentNode) loading.parentNode.removeChild(loading);
      while (title.nextSibling) box.removeChild(title.nextSibling);
      const rows = [];
      for (const entry of Array.isArray(items) ? items : []) {
        const move = stageMoveOf(entry);
        if (move === null) continue;
        const words = stageMoveLabels(pipelines, move);
        const who = auditActorLabel(entry, [owner, companyName], people);
        const when = italianDateTime(entry?.createdAt) ?? '—';
        // backlog:acd136b3cd5d: an actor the reads cannot name paints no
        // «da —» tail — the move stays, the empty author does not (same
        // rule as the offer page's historyLine).
        const by = who === '—' || who === '' ? '' : ` · da ${who}`;
        if (words === null) {
          // Review giro 1 (P2): the audit holds a move but no side has a
          // label (pipelines unavailable, unknown keys). Like the detail,
          // the row reads the generic Italian line — never a raw key, and
          // never a false «no moves» message for moves that exist.
          // Backlog 169cd4bc988c: one word for every move, like the offer page.
          rows.push(`Cambio di stato${by} · ${when}`);
        } else {
          rows.push(`da ${words.from} a ${words.to}${by} · ${when}`);
        }
        if (rows.length >= 5) break;
      }
      if (rows.length === 0) {
        box.appendChild(el('p', 'bo-muted', 'Ancora nessun cambio di stato.'));
        return;
      }
      for (const text of rows) {
        box.appendChild(el('p', 'bo-scheda-offer-history', text));
      }
    };
    // backlog:e52c5e0dd49f (review Muse #750 giro 2, famiglia F5): the team
    // roster names the actors, like the offer detail — a team subject reads
    // its profile name, never «utente». A roster read that fails logs its
    // sanitized cause (P1 on this PR: an unavailable roster must stay
    // distinguishable from an empty one) and leaves the record names only,
    // never a new failure line.
    if (kept !== undefined) fill(kept.items, kept.people);
    else if (settled !== undefined) {
      fill(settled.items, settled.people);
      return;
    }
    const historyRead = readHistory(targetId);
    void historyRead.then(
      ({ items, people }) => fill(items, people),
      (error) => {
        // Review giro 1 (P2): the rejection cause reaches on-call, like the
        // detail does — area, code, name, space and status only, never
        // payload or PII.
        if (!loggedHistoryFailures.has(historyRead)) {
          loggedHistoryFailures.add(historyRead);
          logHistoryFailure(error);
        }
        if (loading.parentNode) loading.textContent = 'Storia stati non leggibile.';
      },
    );
  }

  // Terminal booking states, mirroring APPOINTMENT_TERMINAL in
  // packages/appointments/src/appointments.js (this view ships as a static
  // file, so it names the set instead of importing it).
  const TERMINAL_APPOINTMENT = Object.freeze(['done', 'no-show', 'cancelled']);

  // Voce 2c1c0e149cf9: the bookings that can still happen — a non-terminal
  // row starting now or later — shared by the «Prossimo appuntamento» card
  // and the recap panel's Appuntamenti vista.
  const upcomingOf = (timeline) => {
    const items = Array.isArray(timeline?.appointments?.items) ? timeline.appointments.items : [];
    // readSchedule lists every booking soonest-first, past and terminal rows
    // included: the next appointment is the soonest booking that can still
    // happen.
    const nowMs = Date.now();
    return items.filter((item) => {
      if (TERMINAL_APPOINTMENT.includes(String(item?.status ?? ''))) return false;
      const startsMs = Date.parse(String(item?.startsAt ?? ''));
      return Number.isFinite(startsMs) && startsMs >= nowMs;
    });
  };
  // backlog:d77f434ba40c: the bookings that already happened — a
  // booked/confirmed row starting before now — so «Nessun appuntamento»
  // never hides the past the cronologia still lists. Cancelled-only past
  // keeps the plain empty state (its row reads «Appuntamento annullato»).
  const pastBookedOf = (timeline) => {
    const items = Array.isArray(timeline?.appointments?.items) ? timeline.appointments.items : [];
    const nowMs = Date.now();
    return items.filter((item) => {
      if (!['booked', 'confirmed'].includes(String(item?.status ?? ''))) return false;
      const startsMs = Date.parse(String(item?.startsAt ?? ''));
      return Number.isFinite(startsMs) && startsMs < nowMs;
    });
  };
  /** The prototype card body for one upcoming booking (C26): title, then `<giorno> · <orari>`. */
  function appointmentBody(box, next, serviceNames = null, customerName = null) {
    // Soonest slot first, like the timeline projection. Voce 1a066ddfe42a:
    // the slot reads as a plain Italian date — no ISO instants, no member id.
    const start = dateTimeParts(next?.startsAt);
    if (!start) {
      box.appendChild(el('p', 'bo-scheda-appt', 'data non disponibile'));
      return;
    }
    const endTime = timeParts(next?.endsAt);
    const sameDay = dateParts(next?.startsAt) === dateParts(next?.endsAt);
    // Voce 59def6cb805d (C26, backlog:c51dca86dc66, review #908 P2): the
    // prototype card — a title, then `<giorno> · <orari>`. The title keeps
    // the team member suffix (`con …`, chi tiene l'appuntamento) and names
    // the same contact Oggi names for this appointment (`per …`), so the
    // booking reads as one person in both places and the operator still
    // sees who holds it. The contact-only fallback reads `per …`, never
    // `con …`, so the booking never reads as held by the client. Each name falls back silently when unreadable,
    // down to the service alone. The row names the long Rome day. No place
    // and no Google sync line: the booking records neither, so none is written.
    const contact = typeof customerName === 'string' && customerName.trim() !== '' ? customerName.trim() : null;
    const service = serviceTitle(next?.serviceKey, serviceNames);
    const member = teamName(next?.teamMemberId);
    const title = contact && member ? `${service} · con ${member} · per ${contact}`
      : contact ? `${service} · per ${contact}`
      : member ? `${service} · con ${member}`
      : service;
    box.appendChild(el('p', 'bo-scheda-appt-title', title));
    const day = dayParts(next?.startsAt);
    const startTime = timeParts(next?.startsAt);
    const hours = endTime && endTime !== startTime ? `${startTime}–${endTime}` : startTime;
    const when = day && sameDay
      ? `${day.charAt(0).toUpperCase()}${day.slice(1)} · ${hours}`
      : (endTime && endTime !== startTime ? `${start} – ${dateTimeParts(next?.endsAt)}` : start);
    box.appendChild(el('p', 'bo-scheda-appt', when));
  }

  // backlog:c51dca86dc66: the contact name rides along so the title matches Oggi.
  /**
   * backlog:4cfa30c164ca (supervisore 18/11, prova Mac live bd3ed7f con
   * #1014): the commercial row the offer section would paint — the same
   * choice offer() makes below — so the skeleton gate asks the same
   * question the section answers. Null when the customer has none (or the
   * profile is unknown): the skeleton then stays off.
   * @param {any} profile
   */
  const commercialFirst = (profile) => {
    const quotes = profile?.quotes?.available === true && Array.isArray(profile.quotes.items)
      ? profile.quotes.items : null;
    const opportunities = profile?.opportunities?.available === true && Array.isArray(profile.opportunities.items)
      ? profile.opportunities.items : null;
    if (quotes === null && opportunities === null) return null;
    const fromQuote = (quotes ?? []).length > 0;
    return fromQuote ? (quotes[0] ?? null) : ((opportunities ?? [])[0] ?? null);
  };

  function nextAppointment(box, timeline, timelineError = null, serviceNames = null, customerName = null, cancelCtx = null) {
    // Voce 908f2eb9bbfb, review round 2: a failed timeline read fails this
    // section too, instead of vanishing as "no appointment booked".
    if (timelineError) {
      box.appendChild(el('h4', undefined, 'Prossimo appuntamento'));
      readError(box, timelineError, 'Il prossimo appuntamento non si è potuto leggere. Riprova più tardi.');
      return true;
    }
    // Voce 2c1c0e149cf9: an empty card hides — the prototype shows no empty
    // «Prossimo appuntamento».
    const upcoming = upcomingOf(timeline);
    if (upcoming.length === 0) return false;
    box.appendChild(el('h4', undefined, 'Prossimo appuntamento'));
    appointmentBody(box, upcoming[0], serviceNames, customerName);
    // backlog:d29bc93caf92: the booking made from the scheda is cancelled
    // from the scheda.
    appointmentCancel(box, upcoming[0], cancelCtx);
    return true;
  }

  /**
   * backlog:d29bc93caf92: «Annulla» under «Prossimo appuntamento». The
   * question asks with the optional reason and posts the Calendario's own
   * POST /api/appointments/cancel (cancelReasonFrom/cancelRefusalText),
   * then re-reads the timeline like a booking does. Without a known
   * appointment id or customer the voice stays out, never a dead button.
   * @param {any} box @param {any} next @param {{ resource: string, id: string } | null} cancelCtx
   */
  function appointmentCancel(box, next, cancelCtx) {
    const apptId = typeof next?.id === 'string' && next.id !== '' ? next.id : null;
    const owner = cancelCtx !== null && typeof cancelCtx === 'object'
      && typeof cancelCtx.resource === 'string' && cancelCtx.resource !== ''
      && typeof cancelCtx.id === 'string' && cancelCtx.id !== '' ? cancelCtx : null;
    if (apptId === null || owner === null) return;
    const ask = el('button', 'bo-scheda-appt-cancel', 'Annulla');
    ask.setAttribute('type', 'button');
    ask.setAttribute('data-action', 'cancel-appointment');
    box.appendChild(ask);
    /** @type {any | null} */
    let confirmBox = null;
    ask.addEventListener('click', () => {
      if (confirmBox !== null && confirmBox.parentNode === box) return;
      confirmBox = el('div', 'bo-scheda-appt-cancel-ask');
      confirmBox.appendChild(el('p', 'bo-scheda-appt-cancel-q', 'Annullare l\u2019appuntamento?'));
      const reason = el('input', 'bo-offer-input');
      reason.setAttribute('name', 'appointment-cancel-reason');
      reason.setAttribute('placeholder', 'Motivo (facoltativo)');
      reason.setAttribute('autocomplete', 'off');
      confirmBox.appendChild(reason);
      const row = el('p', 'bo-scheda-appt-cancel-row');
      const yes = el('button', 'primary', 'Sì, annulla');
      yes.setAttribute('type', 'button');
      yes.setAttribute('data-action', 'cancel-appointment-yes');
      const no = el('button', undefined, 'Indietro');
      no.setAttribute('type', 'button');
      no.setAttribute('data-action', 'cancel-appointment-no');
      row.appendChild(yes);
      row.appendChild(no);
      confirmBox.appendChild(row);
      const failure = el('p', 'field-error', '');
      failure.setAttribute('role', 'alert');
      confirmBox.appendChild(failure);
      box.appendChild(confirmBox);
      no.addEventListener('click', () => {
        if (confirmBox !== null && confirmBox.parentNode === box) box.removeChild(confirmBox);
        confirmBox = null;
        if (typeof ask.focus === 'function') ask.focus();
      });
      yes.addEventListener('click', () => uiBusy(yes, 'Annullo…', async () => {
        const spaceId = activeSpaceId();
        if (spaceId === null) {
          failure.textContent = 'Scegli uno spazio in alto, poi annulla l\u2019appuntamento.';
          return;
        }
        try {
          const answer = await client.request('/api/appointments/cancel', {
            method: 'POST',
            idempotencyKey: submissions.issueKey(),
            body: JSON.stringify({ id: apptId, reason: cancelReasonFrom(reason.value), spaceId }),
          });
          const pushFailed = answer?.pushError != null;
          // backlog:27923678: like the Calendario, the Accordo cancellation
          // stands even when Google was unreachable — the toast then names
          // the manual removal on Google, never a silent divergence.
          toast(pushFailed
            ? 'Appuntamento annullato in Accordo, ma su Google Calendar va tolto a mano.'
            : 'Appuntamento annullato.', pushFailed);
          if (shownKey === `${owner.resource}/${owner.id}`) void refreshParts(owner.resource, owner.id, ['timeline']);
        } catch (error) {
          failure.textContent = cancelRefusalText(error)
            ?? humanWriteError(error, {
              failed: 'Non sono riuscito ad annullare l\u2019appuntamento: è ancora in programma. Riprova.',
              notComposed: 'Il calendario non è composto in questo spazio.',
            });
        }
      }));
      if (typeof reason.focus === 'function') reason.focus();
    });
  }


  /**
   * backlog:5346ab531538 — the cancelled appointments of the customer as
   * cronologia rows: «Appuntamento annullato · Lezione prova · 10 nov
   * 10:00», at the instant of the cancellation (the slot's start when the
   * row records none), with the reason the operator gave. Never an id.
   * @param {any} timeline
   */
  function cancelledAppointmentEntries(timeline, serviceNames = null) {
    const items = Array.isArray(timeline?.appointments?.items) ? timeline.appointments.items : [];
    return items
      .filter((item) => String(item?.status ?? '') === 'cancelled')
      .map((item) => {
        const slot = [shortDayParts(item?.startsAt), timeParts(item?.startsAt)].filter(Boolean).join(' ');
        const reason = typeof item?.cancelReason === 'string' ? readableText(item.cancelReason) : '';
        return {
          id: `appointment-cancelled:${String(item?.id ?? '')}`,
          entry: 'appointment-cancelled',
          occurredAt: typeof item?.decidedAt === 'string' && item.decidedAt !== '' ? item.decidedAt : item?.startsAt,
          title: ['Appuntamento annullato', serviceTitle(item?.serviceKey, serviceNames), slot].filter(Boolean).join(' · '),
          reason: reason !== '' ? reason : null,
        };
      });
  }

  /**
   * backlog:0d68c387 — a confirmed booking reads in the cronologia as its
   * own row («Appuntamento fissato · servizio · data»), at the instant it
   * was fixed (bookedAt), not at the slot: the booking used to leave no
   * row, only its cancellation. A cancelled booking keeps that row too
   * (the Mac saw two cancellations with no fissato row before them): the
   * cancellation row follows it at the decided instant, newest first. The
   * title still names the slot; only the grouping instant is the event.
   * backlog:df364d3027e5 — a cancelled booking with no recorded booking
   * instant reads no fissato row: its row would fall back to the slot, so
   * a slot still ahead would paint a green «fixed» check for a future that
   * will not happen. Only the «Appuntamento annullato» row stays. A
   * cancelled booking fixed at a known instant keeps its row (backlog:
   * 0d68c387, newest first), and a past slot stays documented either way.
   * @param {any} timeline
   * @param {Map<string, string> | null} serviceNames
   */
  function bookedAppointmentEntries(timeline, serviceNames = null) {
    const items = Array.isArray(timeline?.appointments?.items) ? timeline.appointments.items : [];
    const nowMs = Date.now();
    return items
      .filter((item) => {
        const status = String(item?.status ?? '');
        if (status === 'booked' || status === 'confirmed') return true;
        if (status !== 'cancelled') return false;
        const bookedMs = Date.parse(String(item?.bookedAt ?? ''));
        if (Number.isFinite(bookedMs)) return true;
        const startsMs = Date.parse(String(item?.startsAt ?? ''));
        return Number.isFinite(startsMs) && startsMs < nowMs;
      })
      .filter((item) => Number.isFinite(Date.parse(String(item?.startsAt ?? ''))))
      .map((item) => {
        const slot = [shortDayParts(item?.startsAt), timeParts(item?.startsAt)].filter(Boolean).join(' ');
        const bookedMs = Date.parse(String(item?.bookedAt ?? ''));
        return {
          id: `appointment-booked:${String(item?.id ?? '')}`,
          entry: 'appointment-booked',
          occurredAt: Number.isFinite(bookedMs) ? item.bookedAt : item?.startsAt,
          // backlog:ece111d80305 / 9ff9a9ee1fea: the place rides the timeline
          // read (#1092), so the row says where too — like the popover.
          title: ['Appuntamento fissato', serviceTitle(item?.serviceKey, serviceNames), slot,
            typeof item?.location === 'string' && item.location.trim() !== '' ? item.location.trim() : null]
            .filter(Boolean).join(' · '),
          reason: null,
        };
      });
  }

  /**
   * The listino names behind the booked keys (`serviceKey` or `key` →
   * `name`), from the same bookable list the booking menu reads. Unknown
   * keys stay unknown: serviceTitle falls back to the slug words.
   * @param {any} services the `readBookingServices` answer, or null
   */
  function serviceNamesOf(services) {
    /** @type {Map<string, string>} */
    const names = new Map();
    for (const entry of Array.isArray(services) ? services : []) {
      const key = typeof entry?.serviceKey === 'string' && entry.serviceKey !== ''
        ? entry.serviceKey
        : (typeof entry?.key === 'string' ? entry.key : '');
      const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
      if (key !== '' && name !== '' && !names.has(key)) names.set(key, name);
    }
    return names;
  }

  /**
   * Two keys name the same service when they only differ in case or
   * separators («PT-singola» vs «pt_singola»): the menu and the stored
   * booking may spell them apart, the listino name still wins.
   */
  function normalizeServiceKey(serviceKey) {
    return typeof serviceKey === 'string' ? serviceKey.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  }

  /**
   * The booked service as the listino names it («Lezione di prova»), never
   * the raw slug. A key the listino does not name reads as slug words —
   * with the sigle uppercase as in the listino («pt-singola» →
   * «PT singola», while «lezione-di-prova» stays «Lezione di prova» and
   * «my-lesson» stays «My lesson»): only a token the listino itself
   * writes uppercase (plus the known «PT») reads uppercase, never every
   * vowel-less word (review Codex P2 su c4f2faa: «my», «by», «gym»).
   */
  function serviceTitle(serviceKey, serviceNames = null) {
    const key = typeof serviceKey === 'string' ? serviceKey : '';
    if (serviceNames instanceof Map) {
      const named = serviceNames.get(key);
      if (typeof named === 'string' && named !== '') return named;
      const wanted = normalizeServiceKey(key);
      if (wanted !== '') {
        for (const [listedKey, listedName] of serviceNames) {
          if (typeof listedName === 'string' && listedName !== '' && normalizeServiceKey(listedKey) === wanted) return listedName;
        }
      }
    }
    const words = key.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (words === '') return 'Appuntamento';
    const sigle = new Set(['pt']);
    if (serviceNames instanceof Map) {
      for (const listedName of serviceNames.values()) {
        if (typeof listedName !== 'string') continue;
        for (const token of listedName.split(/\s+/)) {
          if (token.length >= 2 && /^[A-ZÀ-Þ]+$/.test(token)) sigle.add(token.toLowerCase());
        }
      }
    }
    const readable = words.split(' ').map((word) =>
      word.length >= 2 && sigle.has(word.toLowerCase()) ? word.toUpperCase() : word,
    ).join(' ');
    return `${readable.charAt(0).toUpperCase()}${readable.slice(1)}`;
  }

  const SIGNAL_LABELS = Object.freeze({
    budget: 'Budget', timing: 'Tempi', interest: 'Interesse', doubt: 'Dubbi',
  });

  function latestSummarized(calls) {
    const items = Array.isArray(calls?.calls) ? calls.calls : [];
    return items.find((call) => typeof call?.summary === 'string' && call.summary !== '') ?? null;
  }

  // Voce 2c1c0e149cf9: the customer's own messages, shared by the timeline
  // and the recap panel's Messaggi vista.
  const messageItemsOf = (timeline) => {
    const items = Array.isArray(timeline?.entries?.items) ? timeline.entries.items : [];
    return items.filter((item) => item?.entry === 'message');
  };

  /** The Chiamate vista body: the latest call's summary (BO-F1-08) with its signals and openable transcript. */
  function callVistaBody(box, calls, callsError = null, timeline = null) {
    // Voce 908f2eb9bbfb, review round 2: a failed calls read fails this
    // vista too, instead of vanishing as "no summary".
    if (callsError) {
      readError(box, callsError, 'Il riepilogo non si è potuto leggere. Riprova più tardi.');
      return;
    }
    // Voce 2c1c0e149cf9: this vista merges the two cards it replaces — the
    // «✦ Riepilogo AI» summary block and the «Chiamate» head, signals and
    // openable transcript — with the same honest states, never invented.
    const items = Array.isArray(calls?.calls) ? calls.calls : [];
    // backlog:619b477c0464: one source for the calls. A call the cronologia
    // shows (a missed one has no recording) is a call here too — never
    // «nessuna chiamata» beside «chiamata in entrata · persa».
    const logged = items.length === 0 && Array.isArray(timeline?.entries?.items)
      ? timeline.entries.items.filter((entry) => entry?.entry === 'call')
      : [];
    if (logged.length > 0) {
      const [last, ...before] = logged;
      const when = dateParts(last?.occurredAt);
      const direction = last?.direction === 'outbound' ? 'in uscita' : last?.direction === 'inbound' ? 'in entrata' : null;
      const outcome = typeof last?.sync === 'string' && last.sync !== '' ? syncLabel(last.sync).toLowerCase() : null;
      box.appendChild(el('p', 'bo-scheda-call-head',
        ['ultima chiamata', direction, when, outcome].filter(Boolean).join(' · ')));
      box.appendChild(el('p', 'bo-muted', 'Nessuna registrazione per questa chiamata'));
      if (before.length > 0) box.appendChild(el('p', 'bo-muted', `+ ${before.length} chiamate precedenti`));
      return;
    }
    if (items.length === 0) {
      box.appendChild(el('p', 'bo-muted',
        calls === null || calls === undefined
          ? 'Nessun dato di chiamata registrato per questo cliente'
          : 'Nessuna chiamata registrata per questo cliente'));
      return;
    }
    const [first] = items;
    const when = dateParts(first?.recordedAt);
    box.appendChild(el('p', 'bo-scheda-call-head',
      `ultima chiamata${first?.channel ? ` · ${channelLabel(first.channel)}` : ''}${when ? ` · ${when}` : ''}`));
    // BO-F1-08: the per-customer AI summary is the latest summarized call.
    // Without a recorded source it stays unavailable — never an invented one.
    // Voce 59def6cb805d (C23): the prototype's `<quando aggiornato>` row —
    // when the summarized call was recorded, never an invented freshness.
    const latest = latestSummarized(calls);
    if (latest) {
      const updated = dateTimeParts(latest?.recordedAt);
      if (updated) box.appendChild(el('p', 'bo-scheda-summary-when', `Aggiornato ${updated}`));
      box.appendChild(el('p', 'bo-scheda-summary', latest.summary));
    } else {
      box.appendChild(el('p', 'bo-muted', 'Nessun riepilogo registrato per questo cliente'));
    }
    const signals = Array.isArray(first?.signals) ? first.signals : [];
    if (signals.length > 0) {
      const list = el('ul', 'bo-scheda-signals');
      for (const signal of signals) {
        const label = ownLabel(SIGNAL_LABELS, String(signal?.type ?? '')) ?? String(signal?.type ?? 'segnale');
        // A purged transcript keeps its signal rows without the quoted words:
        // the label stays as proof of what was found, never an empty quote.
        const line = typeof signal?.excerpt === 'string' && signal.excerpt !== ''
          ? el('li', undefined, `${label}: “${signal.excerpt}”`)
          : el('li', undefined, `${label} (citazione cancellata: retention scaduta)`);
        list.appendChild(line);
      }
      box.appendChild(list);
    } else {
      box.appendChild(el('p', 'bo-muted', 'Nessun segnale registrato per questa chiamata'));
    }
    const transcript = first?.transcript;
    if (transcript?.available === true) {
      // Voce 59def6cb805d (C20): the prototype's toggle with its exact
      // texts — one speaker row per transcript line. The rows mount only
      // while open, so a closed transcript shows nothing of its content.
      const toggle = el('button', 'bo-scheda-transcript-toggle', 'Mostra trascrizione');
      toggle.setAttribute('type', 'button');
      toggle.setAttribute('aria-expanded', 'false');
      const body = el('div', 'bo-scheda-transcript');
      toggle.addEventListener('click', () => {
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        toggle.textContent = open ? 'Nascondi trascrizione' : 'Mostra trascrizione';
        while (body.firstChild) body.removeChild(body.firstChild);
        if (open) {
          for (const line of String(transcript.text ?? '').split('\n')) {
            if (line.trim() === '') continue;
            body.appendChild(el('p', 'bo-scheda-transcript-row', line));
          }
        }
      });
      box.appendChild(toggle);
      box.appendChild(body);
    } else {
      box.appendChild(el('p', 'bo-muted',
        typeof transcript?.reason === 'string' && transcript.reason !== ''
          ? `trascrizione ${transcript.reason}`
          : 'trascrizione non disponibile per questa chiamata'));
    }
    const older = items.slice(1);
    if (older.length > 0) {
      box.appendChild(el('p', 'bo-muted', `+ ${plural(older.length, 'chiamata precedente', 'chiamate precedenti')}`));
    }
  }

  /** The Messaggi vista body: the customer's own latest messages, newest first. */
  function messageVistaBody(box, timeline, timelineError = null) {
    // Voce 908f2eb9bbfb, review round 2: a failed timeline read fails this
    // vista too, instead of vanishing as "no messages".
    if (timelineError) {
      readError(box, timelineError, 'I messaggi non si sono potuti leggere. Riprova più tardi.');
      return;
    }
    // Voce 2c1c0e149cf9, review Codex #854: the timeline arrives oldest-first,
    // so the five-item preview takes the newest first — like the timeline
    // projection (line ~3135) — never the five oldest.
    const items = [...messageItemsOf(timeline)].sort(
      (a, b) => (Date.parse(String(b?.occurredAt ?? '')) || 0) - (Date.parse(String(a?.occurredAt ?? '')) || 0));
    if (items.length === 0) {
      box.appendChild(el('p', 'bo-muted', 'Nessun messaggio registrato per questo cliente'));
      return;
    }
    for (const item of items.slice(0, 5)) {
      const who = item?.direction === 'outbound'
        ? (writerName(item?.teamAuthorId) ?? 'il team')
        : (typeof item?.remoteHandle === 'string' && item.remoteHandle.trim() !== ''
          ? item.remoteHandle.trim() : 'ricevuto');
      const head = [channelLabel(item?.channel), who, dateParts(item?.occurredAt)].filter(Boolean).join(' · ');
      if (head !== '') box.appendChild(el('p', 'bo-scheda-recap-msg-head', head));
      const line = passagePreview(item);
      box.appendChild(el('p', 'bo-scheda-recap-msg', line !== '' ? line : '(nessun testo)'));
    }
    if (items.length > 5) {
      box.appendChild(el('p', 'bo-muted', `+ ${items.length - 5} messaggi precedenti`));
    }
  }

  /** The Appuntamenti vista body: the next booking that can still happen. */
  // backlog:c51dca86dc66: the contact name rides along so the title matches Oggi.
  function appointmentVistaBody(box, timeline, timelineError = null, serviceNames = null, customerName = null, servicesReady = true) {
    // Voce 908f2eb9bbfb, review round 2: a failed timeline read fails this
    // vista too, instead of vanishing as "none booked".
    if (timelineError) {
      readError(box, timelineError, 'Gli appuntamenti non si sono potuti leggere. Riprova più tardi.');
      return;
    }
    const upcoming = upcomingOf(timeline);
    if (upcoming.length === 0) {
      // backlog:d77f434ba40c: with past bookings only the section shows
      // upcoming ones, so it says so («Nessun appuntamento in programma»)
      // and the past stays one link away, in the cronologia below.
      const past = pastBookedOf(timeline);
      if (past.length === 0) {
        box.appendChild(el('p', 'bo-muted', 'Nessun appuntamento prenotato'));
        return;
      }
      // Review #1057 (P2): the timeline hides booked rows while the listino
      // loads, so the vista holds grey bars instead of advertising cronologia
      // rows that are not on screen yet — like the upcoming path below.
      if (!servicesReady) {
        box.appendChild(uiSkeleton(doc, { width: '62%', block: true }));
        box.appendChild(uiSkeleton(doc, { width: '40%', block: true }));
        return;
      }
      box.appendChild(el('p', 'bo-muted', 'Nessun appuntamento in programma'));
      box.appendChild(el('p', 'bo-muted',
        `${past.length === 1 ? '1 passato' : `${past.length} passati`} in cronologia`));
      const more = el('button', 'bo-scheda-vista', 'Vedi in cronologia');
      more.setAttribute('type', 'button');
      more.setAttribute('data-action', 'vista-past-appointments');
      more.addEventListener('click', () => {
        // Review Codex #1057 (P2): an active channel chip would hide the
        // past bookings at the destination — back to Tutti first, so the
        // cronologia the vista advertises is on screen after the scroll.
        resetTimelineFilter?.();
        let root = box;
        while (root.parentNode) root = root.parentNode;
        root.querySelector?.('.bo-scheda-timeline')?.scrollIntoView?.({ block: 'start' });
      });
      box.appendChild(more);
      return;
    }
    // backlog:26afd13657c5: the listino names the service here too — like
    // the cronologia «Appuntamento fissato» row and «Prossimo appuntamento»,
    // never slug words once the listino has landed. While the listino
    // loads the vista holds grey bars; the listino repaint paints the row.
    // backlog:c51dca86dc66: with a contact name the title matches Oggi.
    if (!servicesReady) {
      box.appendChild(uiSkeleton(doc, { width: '62%', block: true }));
      box.appendChild(uiSkeleton(doc, { width: '40%', block: true }));
      return;
    }
    appointmentBody(box, upcoming[0], serviceNames, customerName);
    if (upcoming.length > 1) {
      // backlog:f2e52f14: il singolare conta — «+ 1 appuntamenti successivi» è sbagliato.
      const rest = upcoming.length - 1;
      box.appendChild(el('p', 'bo-muted', rest === 1 ? '+ 1 appuntamento successivo' : `+ ${rest} appuntamenti successivi`));
    }
  }

  /**
   * Voce 2c1c0e149cf9: the prototype's violet «✦ Recap per» panel — it takes
   * the place of the «✦ Riepilogo AI» and «Chiamate» cards. «Vista per» tabs
   * switch one body across Chiamate, Messaggi and Appuntamenti; PROSSIME
   * AZIONI lists the open server tasks, the only copy on the scheda. A failed
   * read fails its vista (or the azioni block) like the card it replaces,
   * never vanishing as empty. DECISION (supervisore 17/11, verifier back su
   * 84ebe9e5 AC-3): the block always paints — with no open step it keeps its
   * title and an honest empty state, never hiding; only an uncomposed
   * package (null) hides the block, like every uncomposed section.
   */
  function recapPanel(box, parts) {
    const { card, calls, callsError, timeline, timelineError, profile, profileError, serviceNames, servicesReady = true, stepCtx } = parts;
    const name = typeof card?.name === 'string' && card.name.trim() !== '' ? card.name.trim() : null;
    box.appendChild(el('h4', undefined, name ? `✦ Recap per ${name}` : '✦ Recap'));
    const vistas = el('p', 'bo-scheda-viste');
    vistas.appendChild(el('span', 'bo-scheda-viste-label', 'Vista per'));
    const body = el('div', 'bo-scheda-recap-body');
    const painters = {
      chiamate: (target) => callVistaBody(target, calls, callsError, timeline),
      messaggi: (target) => messageVistaBody(target, timeline, timelineError),
      // backlog:26afd13657c5: the listino names the service under the vista title.
      // backlog:c51dca86dc66: the contact's name, so the title matches Oggi.
      appuntamenti: (target) => appointmentVistaBody(target, timeline, timelineError, serviceNames, name, servicesReady),
    };
    const order = [['chiamate', 'Chiamate'], ['messaggi', 'Messaggi'], ['appuntamenti', 'Appuntamenti']];
    let current = 'chiamate';
    const tabs = [];
    const paint = () => {
      while (body.firstChild) body.removeChild(body.firstChild);
      painters[current](body);
      for (const tab of tabs) {
        tab.setAttribute('data-active', tab.getAttribute('data-vista') === current ? 'true' : 'false');
      }
    };
    for (const [key, label] of order) {
      const tab = el('button', 'bo-scheda-vista', label);
      tab.setAttribute('type', 'button');
      tab.setAttribute('data-vista', key);
      tab.addEventListener('click', () => { current = key; paint(); });
      tabs.push(tab);
      vistas.appendChild(tab);
    }
    box.appendChild(vistas);
    box.appendChild(body);
    paint();
    const tasks = openTasksOf(profile);
    if (profileError) {
      box.appendChild(el('p', 'bo-scheda-recap-actions-title', 'Prossime azioni'));
      readError(box, profileError, 'Le prossime azioni non si sono potute leggere. Riprova più tardi.');
      return true;
    }
    if (tasks === null) return true;
    box.appendChild(el('p', 'bo-scheda-recap-actions-title', 'Prossime azioni'));
    // Seguito 17/11: with no open step the block stays with an honest empty
    // state — the prototype holds PROSSIME AZIONI, never a missing block.
    if (tasks.length === 0) {
      box.appendChild(el('p', 'bo-muted', 'Nessuna azione aperta.'));
      return true;
    }
    for (const task of tasks.slice(0, 5)) box.appendChild(stepRow(task, stepCtx));
    return true;
  }

  // Voce 908f2eb9bbfb: a section that fails shows its own error and leaves
  // the rest of the scheda. Only the card read failing fails the whole
  // scheda — it carries the name, and without a name there is no card.
  // backlog:3a9bee845cc4: one failed request logs once, however many sections
  // name it — the same error object reaches every riquadro, and each used to
  // log its own «[bo] lettura fallita» line (production 13/11: 52 lines for 6
  // requests under a 429). A failed section also offers «Riprova»: it
  // re-reads the scheda, so a passed rate limit paints instead of staying
  // failed.
  const loggedReadFailures = new WeakSet();
  const schedaRetryButton = () => {
    const retry = el('button', 'bo-scheda-retry', 'Riprova');
    retry.setAttribute('type', 'button');
    retry.setAttribute('data-action', 'scheda-retry');
    const target = retryTarget;
    retry.addEventListener('click', () => {
      // A double tap under a rate limit only crowds the server: the first tap
      // owns the re-read (renderCard keeps only the newest answer anyway).
      // cta-loading: the shared waiting state — off, aria-busy, «Riprovo…» —
      // so the guard in tests/admin-cta-busy.test.js sees this retry like
      // every other /bo write button.
      if (retry.getAttribute('aria-busy') === 'true') return;
      uiMarkBusy(retry, 'Riprovo…');
      if (target !== null) void renderCard(target.resource, target.id);
    });
    return retry;
  };
  const readError = (box, error, failed) => {
    const record = error !== null && (typeof error === 'object' || typeof error === 'function') ? error : null;
    const first = record === null || !loggedReadFailures.has(record);
    if (record !== null) loggedReadFailures.add(record);
    box.appendChild(el('p', 'field-error', humanReadError(error, { failed, log: first ? null : () => {} })));
    box.appendChild(schedaRetryButton());
  };

  /**
   * Puts the new scheda on screen in one step. A re-read of the scheda already
   * shown (after Invia, a note, an edit) keeps the old one up while it loads
   * and swaps in the same tick: no blank flash, the page and the side columns
   * keep their scroll, the conversation keeps its filter and its open pages.
   */
  function show(node, key, sides = []) {
    const page = doc.scrollingElement ?? null;
    const pageTop = key === shownKey && page ? page.scrollTop : null;
    const sideTops = key === shownKey ? shownSides.map((side) => side.scrollTop ?? 0) : [];
    // Review #612 round 2: the windows that hang off the view (Scrivi, the
    // offer panel) stay open through a re-read of the same customer, with
    // their text and focus; only the scheda itself is swapped.
    const isWindow = (child) => typeof child?.getAttribute === 'function'
      && ['data-composer', 'data-offer-panel', 'data-appointment-panel', 'data-phone', 'data-call']
        .some((attr) => child.getAttribute(attr) === 'open');
    const kept = key !== null && key === shownKey ? Array.from(mount.childNodes ?? []).filter(isWindow) : [];
    for (const child of Array.from(mount.childNodes ?? [])) {
      if (!kept.includes(child)) mount.removeChild(child);
    }
    if (kept.length > 0 && typeof mount.insertBefore === 'function') mount.insertBefore(node, kept[0]);
    else mount.appendChild(node);
    sides.forEach((side, index) => {
      if (sideTops[index]) side.scrollTop = sideTops[index];
    });
    if (pageTop !== null && page.scrollTop !== pageTop) page.scrollTop = pageTop;
    shownKey = key;
    shownSides = sides;
  }

  // Two renders racing (a route plus a re-read after a save) must not both
  // land: only the newest paints, so the scheda never holds two Dettagli
  // forms whose Salva would both write.
  let cardRenderToken = 0;
  /** A first read of a customer paints its sections as they land (backlog:1a96094db71d). */
  let progressive = false;

  async function renderCard(resource, id) {
    const key = `${resource}/${id}`;
    retryTarget = { resource, id };
    const renderToken = ++cardRenderToken;
    // A section re-read that starts while this full read is in flight is
    // newer for its part: the full answer never paints over it.
    // Review #787 (P2): a section re-read already in flight is older than
    // this full read: it never paints over it.
    for (const part of Object.keys(partSeq)) partSeq[part] += 1;
    const startSeq = { ...partSeq };
    historyReads.clear();
    historySettled.clear();
    historyKept.clear();
    rosterRead = null;
    // Who the operator is, asked again with every full read (review Muse
    // #867): the id belongs to the space, which may have changed.
    meRead = null;
    // backlog:947260f9f036: back on the same customer after another screen
    // (the router cleared the mount): the skeleton at once like a first
    // visit, but it is still this customer — a note in its «Annulla»
    // window stays waiting, and an open «Modifica» stays open.
    const returning = key === shownKey && offScreen;
    offScreen = false;
    if (key !== shownKey || returning) {
      // Another customer: clear at once, never leave the previous one up.
      // Backlog 608aa14d554c: the clear also removed the router's loading
      // line, so a direct link stayed blank for the whole read (5.8 s on
      // production). backlog:1a96094db71d: a loading line alone still left
      // 5-12 s of nothing to read — the scheda's structure shows at once
      // (paintPartial below) and each section fills as its own read lands.
      while (mount.firstChild) mount.removeChild(mount.firstChild);
      shownKey = null;
      progressive = true;
      shownSides = [];
      retainedDrafts = null;
      channelFilter = 'all';
      noteAuthorFilter = null;
      // backlog:26afd13657c5: un altro cliente non eredita la conferma
      // del salvataggio di prima.
      detailsSavedKey = null;
      timelineShown = TIMELINE_PAGE;
      // backlog:cb348c9fcaeb: an «Elimina» still in its «Annulla» window
      // leaves now — never silently undone by opening another customer —
      // and an open «Modifica» closes with the scheda it belonged to.
      if (!returning) {
        flushWithdrawals();
        noteEditing = null;
      } else {
        // backlog:fc09e6f16326: back on the same customer — a suspended
        // «Annulla» comes back with the scheda instead of sitting on the
        // screen the operator just left.
        reshowSuspendedWithdrawToast(resource, id);
      }
      // Voce 2f2d22f2 review #722: the router repaints «Clienti» on entry,
      // so the dedup must forget the previous name — a different customer
      // with the same name re-narrows the crumb instead of staying silent.
      resetTitle();
    }
    // backlog:4eceae80a5ca: what the previous page withdrew stays hidden —
    // restored after the switch above sent what the last customer left.
    restoreStoredWithdrawals(resource, id);
    const firstVisit = progressive;
    progressive = false;
    if (firstVisit) heldFailures = { token: renderToken, drops: [] };
    try {
      await finishRender(key, resource, id, renderToken, startSeq, firstVisit);
    } finally {
      releaseHeldFailures(renderToken);
    }
  }

  /**
   * The reads of renderCard and the paint of what they answered.
   * @param {string} key @param {string} resource @param {string} id
   * @param {number} renderToken @param {Record<string, number>} startSeq
   * @param {boolean} firstVisit
   */
  async function finishRender(key, resource, id, renderToken, startSeq, firstVisit) {
    // Voce 908f2eb9bbfb, review round 2: the load itself must never throw
    // out of here — a synchronous throw (a throwing spaceId thunk, a hostile
    // id) used to blank the scheda with neither the card nor the error panel.
    let loaded;
    // A partial paint is a courtesy: if it ever throws, the scheda waits for
    // the full answer like before instead of failing the read.
    let partials = firstVisit;
    // Backlog c61b882bbf2a: the slow-profile watch — the last partial paint,
    // so the threshold repaint says the same data with the notice added.
    let lastPartial = null;
    let lastPending = PART_NAMES_PENDING();
    let profileSlow = false;
    const partialPaint = (partial, pending) => {
      lastPartial = partial;
      lastPending = pending;
      if (!partials || renderToken !== cardRenderToken || pending.size === 0) return;
      try {
        paintPartial(key, resource, id, partial, pending, profileSlow);
      } catch (error) {
        // Review Muse #835 (P2): the cause reaches on-call — name, code and
        // the space only, never a value — so a stalled progressive load is
        // never mistaken for slow reads.
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[bo] scheda parziale non disegnata', {
            area: 'scheda-parziale',
            code: /** @type {any} */ (error)?.code ?? null,
            name: typeof /** @type {any} */ (error)?.name === 'string' ? /** @type {any} */ (error).name : null,
            spaceId: activeSpaceId(),
          });
        }
        partials = false;
      }
    };
    // backlog:a762c28a646c: the crumb names a customer another view already
    // showed at once; the card read confirms (or corrects) it.
    if (partials && knownNames !== null) {
      const known = knownNames.get(resource, id);
      if (known !== null) emitTitle(known);
    }
    partialPaint(null, PART_NAMES_PENDING());
    // Backlog c61b882bbf2a: past the threshold with the profile still in
    // flight, repaint the same partial with the notice — a newer render or
    // a landed profile makes this a noop, so the notice never outlives the
    // wait. Only a first visit shows skeletons, so only it watches. Like
    // every courtesy paint, a hostile clock never fails the read.
    if (firstVisit) {
      try {
        void profileSlowWait(PROFILE_SLOW_MS).then(() => {
          if (renderToken !== cardRenderToken || !lastPending.has('profile')) return;
          profileSlow = true;
          partialPaint(lastPartial, lastPending);
        }, () => {});
      } catch {
        // No notice: the full answer still lands like before.
      }
    }
    try {
      loaded = await load(resource, id, firstVisit ? partialPaint : null);
    } catch (error) {
      loaded = { card: null, cardError: error };
    }
    // A newer render started while this one loaded: it owns the screen.
    if (renderToken !== cardRenderToken) return;
    if (loaded.cardError) {
      emitTitle(null);
      const panel = el('div', 'bo-scheda-error');
      // backlog:06457e5c9717: Customer Hub uses NOT_FOUND for the subject and
      // the missing operation. Only a 404 naming this record (or confirming
      // its erasure) warrants sending the operator back to Clienti.
      const error = loaded.cardError;
      const customerMissing = error.status === 404 && (error.code === 'CUSTOMER_ERASED'
        || (error.code === 'NOT_FOUND' && error.details?.entity === resource && error.details?.id === id));
      const message = humanReadError(error, {
        failed: 'La scheda non si è potuta leggere. Riprova più tardi.',
        notComposed: customerMissing ? 'Questo cliente non esiste più.' : null,
      });
      panel.appendChild(el('h3', undefined, customerMissing ? 'Cliente non trovato' : 'Scheda non disponibile'));
      panel.appendChild(el('p', 'bo-muted', message));
      if (customerMissing) {
        const back = el('button', 'bo-scheda-back', '← Torna a Clienti');
        back.setAttribute('type', 'button');
        back.setAttribute('data-action', 'back-to-clienti');
        back.addEventListener('click', () => navigate('#/customer-data'));
        panel.appendChild(back);
      } else {
        // backlog:3a9bee845cc4: a rate limit failing the card read also leaves
        // a way back — the same re-read the failed sections offer.
        panel.appendChild(schedaRetryButton());
      }
      // Review #612 round 3: a failed re-read of the scheda already shown
      // keeps its windows (a half-written Scrivi), filter, pages and scroll;
      // only a first read that fails starts from nothing.
      if (key === shownKey) retainedDrafts = readDrafts(mount) ?? retainedDrafts;
      show(panel, key === shownKey ? key : null);
      return;
    }
    if (lastShown !== null && lastShown.key === key) {
      for (const part of Object.keys(partSeq)) {
        if (partSeq[part] !== startSeq[part]) {
          loaded = { ...loaded, [part]: lastShown.loaded[part], [`${part}Error`]: lastShown.loaded[`${part}Error`] };
        }
      }
    }
    lastShown = { key, resource, id, loaded };
    paint(key, resource, id, loaded);
    markRead(resource, id, loaded.timeline);
    // backlog:4eceae80a5ca: a withdrawal the previous page sent is done
    // once the cronologia no longer lists its note, and sent again if it
    // does — or if the cronologia could not be read.
    settleStoredWithdrawals(resource, id, loaded.timelineError ? null : loaded.timeline);
  }

  /**
   * C13: the re-read behind `Aggiorna` — the same enriched route the load
   * uses, with the same honest 404. Anything else still rejects, so the
   * button toasts the Italian retry instead of inventing rows.
   * @param {string} key @param {string} resource @param {string} id
   */
  function enrichmentReloader(key, resource, id) {
    const enrichedPath = `/api/customer-data/enriched/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`;
    return () => client.request(enrichedPath).catch((error) => {
      if (error && error.status === 404) return null;
      throw error;
    }).then((fresh) => {
      // Review #787 (P2): what Aggiorna read is what the scheda now shows —
      // a later repaint after a write keeps it, never the older copy.
      if (lastShown !== null && lastShown.key === key) {
        lastShown = { ...lastShown, loaded: { ...lastShown.loaded, enrichment: fresh, enrichmentError: null } };
      }
      return fresh;
    });
  }

  /**
   * Builds the scheda from what was read (renderCard) or from what the
   * scheda already shows plus one write (refreshParts): the typing in
   * progress, the open windows, the filters and the scroll stay.
   */
  function paint(key, resource, id, loaded) {
    void readRoster();
    // backlog:cb348c9fcaeb: who the operator is — once per view, so a note
    // written later already knows it is the operator's own.
    void readMe();
    const {
      card, timeline, timelineError, profile, profileError,
      companyProfile = null,
      enrichment, enrichmentError, calls, callsError,
      fieldDefs, fieldDefsError, fieldValues, fieldValuesError, pipelines,
      services,
    } = loaded;
    const reloadEnrichment = enrichmentReloader(key, resource, id);
    pendingDrafts = key === shownKey ? readDrafts(mount) : null;
    if (key === shownKey && retainedDrafts !== null) {
      pendingDrafts = { ...retainedDrafts, ...(pendingDrafts ?? {}) };
    }
    retainedDrafts = null;
    emitTitle(card?.name ?? null);
    knownNames?.remember(resource, id, card?.name);
    try {
      buildAndShow(key, resource, id, {
        card, timeline, timelineError, profile, profileError,
        companyProfile,
        enrichment, enrichmentError, calls, callsError,
        fieldDefs, fieldDefsError, fieldValues, fieldValuesError, reloadEnrichment, pipelines,
        services,
      });
    } finally {
      pendingDrafts = null;
    }
  }

  /** The «Storia stati» reads by offer id, shared by the repaints of one read. @type {Map<string, Promise<any>>} */
  const historyReads = new Map();
  /**
   * backlog:947260f9f036: what those reads answered, so a repaint (the
   * roster arriving, a section landing) draws the same complete history at
   * once instead of «Caricamento…» and a cronologia without its moves.
   * @type {Map<string, any>}
   */
  const historySettled = new Map();
  /**
   * backlog:fb35de38db49: the last settled answer by offer id, kept after a
   * write drops the live caches so a repaint (a «Cambia stato» re-read)
   * draws the rows already shown until the fresh answer lands, instead of a
   * gap. Cleared with the live caches on a full read.
   * @type {Map<string, any>}
   */
  const historyKept = new Map();
  /**
   * The offer's stage history with the roster that names its actors —
   * «Storia stati» and the cronologia share one read (backlog:2a214b66fe12:
   * a repaint after a note or a Dettagli save reuses it; a full re-read or a
   * stage move reads it again).
   * @param {string} targetId
   */
  function readHistory(targetId) {
    let read = historyReads.get(targetId);
    if (read === undefined) {
      const auditPath = `/api/audit?entityType=opportunity&entityId=${encodeURIComponent(targetId)}&limit=${OFFER_AUDIT_LIMIT}`;
      // backlog:947260f9f036: the roster and the trail leave together — in
      // a row they made «Storia stati» and the cronologia the last to land.
      read = Promise.all([readRoster(), client.request(auditPath)]).then(([people, answer]) => ({ items: answer?.items, people }));
      const mine = read;
      void read.then((answer) => {
        if (historyReads.get(targetId) !== mine) return;
        historySettled.set(targetId, answer);
        historyKept.set(targetId, answer);
      }, () => {});
      historyReads.set(targetId, read);
      // A failed read is not kept: the next paint asks again (after the
      // sections of a first read have landed, backlog:1a96094db71d).
      read.catch(() => holdOrDrop(() => { if (historyReads.get(targetId) === read) historyReads.delete(targetId); }));
    }
    return read;
  }

  /**
   * backlog:82235e46e3e9: the space roster names who wrote a note or a
   * message — a provider id (`google|…`) reads its person's name, never
   * «dal team». Read once per full read of the scheda and shared with
   * «Storia stati»; when it answers, the scheda repaints from what it shows.
   * @type {Promise<Array<any>> | null}
   */
  let rosterRead = null;
  /**
   * backlog:1a96094db71d: while a first read paints its sections as they
   * land, a failed roster or «Storia stati» read stays failed until the
   * last part is in — the partial paints never ask (and log) it again.
   * @type {{ token: number, drops: Array<() => void> } | null}
   */
  let heldFailures = null;
  /** @param {() => void} drop */
  function holdOrDrop(drop) {
    if (heldFailures === null) drop();
    else heldFailures.drops.push(drop);
  }
  /** @param {number} token */
  function releaseHeldFailures(token) {
    if (heldFailures === null || heldFailures.token !== token) return;
    const { drops } = heldFailures;
    heldFailures = null;
    for (const drop of drops) drop();
  }
  /** Each failed «Storia stati» read is logged once, however many paints show it. */
  const loggedHistoryFailures = new WeakSet();
  /** A note being saved, view-wide (review #793): one POST per note. */
  let noteSaving = false;
  /**
   * Backlog e5e3e886, review #853 giro 1 (P2): extraction runs in flight,
   * by customer key — one POST per customer, however many paints happen
   * while a run flies. The proposals a landed run stored, by customer key,
   * live only until the repaint that shows them.
   * @type {Map<string, unknown>}
   */
  const enrichmentRuns = new Map();
  /** @type {Map<string, Array<any>>} */
  const enrichmentProposals = new Map();
  /**
   * backlog:cb348c9fcaeb — «Modifica» open on one note: view state, so a
   * repaint (the roster arriving, another section's re-read) draws the
   * editor again with what was typed and its last refusal.
   * @type {{ key: string, noteId: string, draft: string | null, error: string, focus?: boolean } | null}
   */
  let noteEditing = null;
  /** A correction being saved, view-wide: one POST per tap. */
  let noteRevising = false;
  /**
   * «Elimina» waiting for its «Annulla» window, by `<resource>/<id>#<noteId>`.
   * The note is hidden at once; the withdrawal leaves when the window ends,
   * or at once when the scheda opens another customer.
   * @type {Map<string, { resource: string, id: string, noteId: string, spaceId: string | null, idempotencyKey?: string, restored?: boolean, state: 'waiting' | 'sending' | 'restored' }>}
   */
  const pendingWithdrawals = new Map();
  /**
   * The key of a withdrawal in the view: space, customer and note (review
   * Muse #883, P2) — the same record id in another space is another key.
   * @param {string | null} spaceId @param {string} resource @param {string} id @param {string} noteId
   */
  const withdrawalKey = (spaceId, resource, id, noteId) => `${spaceId ?? ''}|${resource}/${id}#${noteId}`;
  /** A withdrawal of this customer in the space on screen. @param {any} pending @param {string} resource @param {string} id */
  const withdrawalHere = (pending, resource, id) => pending.spaceId === activeSpaceId()
    && pending.resource === resource && pending.id === id;
  /**
   * backlog:fc09e6f16326: the «Nota eliminata · Annulla» toast the router hid
   * when the operator left the scheda for another screen. The withdrawals
   * still wait: back on the same customer the card shows their Annulla again
   * until the window ends, so the toast never sits on the wrong screen.
   */
  let noteToastSuspended = false;
  /**
   * The id this host signs the operator's writes with (`/api/spine/context`
   * `actor.id`): a note is the operator's own when its `teamAuthorId` is
   * this id. The id belongs to a space — on the pilot it is the space
   * binding — so it is read per space (review Muse #867, P2): asked again
   * at every full read of a scheda and whenever the space changes, never at
   * a repaint. Unread, failed or read for another space, no note offers
   * «Modifica» or «Elimina».
   * @type {{ spaceId: string | null, promise: Promise<string | null> } | null}
   */
  let meRead = null;
  /** @type {{ spaceId: string | null, id: string } | null} */
  let me = null;
  /** The operator's actor id in the space on screen, or null. */
  function myActorId() {
    return me !== null && me.spaceId === activeSpaceId() ? me.id : null;
  }
  function readMe() {
    const spaceId = activeSpaceId();
    if (meRead !== null && meRead.spaceId === spaceId) return meRead.promise;
    const promise = client.request('/api/spine/context').then(
      (context) => {
        const id = typeof context?.actor?.id === 'string' ? context.actor.id.trim() : '';
        return id === '' ? null : id;
      },
      (error) => {
        // Logged with its cause, never its payload; the notes simply show
        // no commands, and the next full read asks again.
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[bo] autore delle note non leggibile', {
            area: 'scheda-nota-autore',
            code: error?.code ?? null,
            name: typeof error?.name === 'string' ? error.name : null,
            spaceId,
            status: Number(error?.status ?? 0) || null,
          });
        }
        return null;
      },
    );
    const read = { spaceId, promise };
    meRead = read;
    void promise.then((id) => {
      if (meRead !== read) return;
      const before = myActorId();
      me = id === null ? null : { spaceId, id };
      if (myActorId() === before) return;
      // The commands arrive (or leave) after the paint: paint once more, no read.
      if (lastShown !== null && lastShown.key === shownKey) {
        paint(lastShown.key, lastShown.resource, lastShown.id, lastShown.loaded);
      }
    });
    return promise;
  }
  /** The scheda again from what it shows, only when it still shows this customer. @param {string} resource @param {string} id */
  function repaintIfShown(resource, id) {
    const key = `${resource}/${id}`;
    if (lastShown !== null && lastShown.key === key && shownKey === key) paint(key, resource, id, lastShown.loaded);
  }
  /** @param {string} pendingKey @param {{ keepalive?: boolean }} [options] */
  async function commitWithdrawal(pendingKey, { keepalive = false } = {}) {
    const pending = pendingWithdrawals.get(pendingKey);
    if (!pending || pending.state !== 'waiting') return;
    pending.state = 'sending';
    const { resource, id, noteId } = pending;
    const key = `${resource}/${id}`;
    try {
      await client.request('/api/customer-hub/notes/withdraw', {
        method: 'POST',
        body: JSON.stringify({ resource, id, noteId }),
        // One key per withdrawal (backlog:4eceae80a5ca): a send again from
        // the next page is the same submission, replayed by the server.
        idempotencyKey: pending.idempotencyKey,
        // Sent while the page goes away: the request outlives it.
        ...(keepalive ? { keepalive: true } : {}),
      });
      pendingWithdrawals.delete(pendingKey);
      forgetStoredWithdrawal(pending);
      // The note stays out of the cronologia; then only the cronologia is
      // read again, so the screen is the server's answer.
      if (lastShown !== null && lastShown.key === key && shownKey === key) {
        await refreshParts(resource, id, ['timeline'], (loaded) => withoutNote(loaded, noteId));
      }
    } catch (error) {
      pendingWithdrawals.delete(pendingKey);
      // A refused withdrawal is not tried again by the next page.
      forgetStoredWithdrawal(pending);
      const code = typeof error?.code === 'string' ? error.code : '';
      if (pending.restored === true && (code === 'WORK_NOTE_WITHDRAWN' || code === 'WORK_NOTE_NOT_FOUND')) {
        // The withdrawal the previous page sent already landed: done, quietly.
        if (lastShown !== null && lastShown.key === key && shownKey === key) {
          await refreshParts(resource, id, ['timeline'], (loaded) => withoutNote(loaded, noteId));
        }
        return;
      }
      // backlog:4eceae80a5ca: a send again from the next page that fails for
      // any other reason (the pilot refusing the same key, 502) never keeps
      // the note hidden in silence: it comes back, and the toast says so.
      toast(pending.restored === true
        ? 'Non sono riuscito a eliminare la nota: riprova.'
        : noteChangeRefusalText(error, 'Nota non eliminata. Riprova più tardi.', 'withdraw'), true);
      // The note comes back where it was, then the cronologia is read again.
      repaintIfShown(resource, id);
      if (lastShown !== null && lastShown.key === key && shownKey === key) {
        await refreshParts(resource, id, ['timeline']);
      }
    }
  }
  /**
   * Every withdrawal still waiting leaves now: the scheda opens another
   * customer, or the page goes away (`keepalive`). Its «Annulla» would no
   * longer work, so the toast that offers it leaves too.
   * @param {{ keepalive?: boolean }} [options]
   */
  function flushWithdrawals(options = {}) {
    const unsent = [...pendingWithdrawals.entries()]
      .filter(([, pending]) => pending.state === 'waiting' || pending.state === 'restored');
    // backlog:fc09e6f16326: whatever waited is sent now — a suspended toast
    // has nothing to come back to.
    noteToastSuspended = false;
    if (unsent.length === 0) return;
    if (unsent.some(([, pending]) => pending.state === 'waiting')) hideToast(NOTE_TOAST_SCOPE);
    // Review Muse #883 (P2): a withdrawal restored from the previous page
    // and not settled yet leaves too, never hidden until it expires.
    for (const [pendingKey, pending] of unsent) {
      pending.state = 'waiting';
      void commitWithdrawal(pendingKey, options);
    }
  }
  /**
   * backlog:fc09e6f16326: the operator left the scheda for another screen —
   * its «Nota eliminata · Annulla» toast leaves too, never sitting on the
   * next screen. A withdrawal still waiting stays waiting: the router calls
   * this next to invalidate(), and the card shows the Annulla again on the
   * way back to the same customer until the window ends.
   */
  function suspendNoteToast() {
    if (noteToastSuspended) return;
    const waiting = [...pendingWithdrawals.values()]
      .some((pending) => pending.state === 'waiting' || pending.state === 'restored');
    if (!waiting) return;
    hideToast(NOTE_TOAST_SCOPE);
    noteToastSuspended = true;
  }
  /**
   * backlog:fc09e6f16326: back on the same customer while the «Annulla»
   * window is still open — the toast the router hid on the way out comes
   * back with its working Annulla. After the window ends nothing still waits,
   * so nothing comes back.
   * @param {string} resource @param {string} id
   */
  function reshowSuspendedWithdrawToast(resource, id) {
    if (!noteToastSuspended) return;
    noteToastSuspended = false;
    for (const [pendingKey, pending] of [...pendingWithdrawals.entries()]) {
      if (pending.state !== 'waiting' || !withdrawalHere(pending, resource, id)) continue;
      showWithdrawToast(pending, pendingKey);
    }
  }
  // backlog:fe9be5f0af4a (production 13/11): a reload inside the «Annulla»
  // window lost the withdrawal — the timer died with the page and the note
  // came back. Leaving the page (pagehide: reload, close, navigation away)
  // sends what is still waiting at once, through the same /bo write client,
  // with keepalive. Hiding it (another browser tab) does nothing (review
  // Muse #878, P2): the «Annulla» window stays whole while the page lives.
  const pageWindow = deps.pageWindow ?? (typeof window === 'undefined' ? null : window);
  const sessionStore = deps.sessionStorage
    ?? (typeof globalThis.sessionStorage === 'undefined' ? null : globalThis.sessionStorage);
  const nowMs = typeof deps.now === 'function' ? deps.now : () => Date.now();
  /** @param {{ spaceId: string | null, resource: string, id: string, noteId: string }} pending */
  function forgetStoredWithdrawal(pending) {
    const list = readStoredWithdrawals(sessionStore, nowMs());
    const kept = list.filter((entry) => !sameWithdrawal(entry, pending));
    if (kept.length !== list.length) writeStoredWithdrawals(sessionStore, kept);
  }
  /**
   * backlog:4eceae80a5ca: what leaves with the page is written down first,
   * for the next page — the withdrawals still in their Annulla window and
   * the ones this page restored and has not settled yet (review Muse #883).
   */
  function storeWaitingWithdrawals() {
    const unsent = [...pendingWithdrawals.values()]
      .filter((pending) => pending.state === 'waiting' || pending.state === 'restored');
    if (unsent.length === 0) return;
    const fresh = unsent.map((pending) => ({
      spaceId: pending.spaceId, resource: pending.resource, id: pending.id, noteId: pending.noteId,
      idempotencyKey: pending.idempotencyKey, expiresAt: nowMs() + NOTE_WITHDRAWAL_KEEP_MS,
    }));
    const others = readStoredWithdrawals(sessionStore, nowMs())
      .filter((entry) => !fresh.some((item) => sameWithdrawal(item, entry)));
    writeStoredWithdrawals(sessionStore, [...others, ...fresh]);
  }
  if (pageWindow && typeof pageWindow.addEventListener === 'function') {
    pageWindow.addEventListener('pagehide', () => {
      storeWaitingWithdrawals();
      flushWithdrawals({ keepalive: true });
    });
  }
  /**
   * backlog:4eceae80a5ca — at the start of a scheda read: the withdrawals the
   * previous page sent for this customer in this space are hidden at once
   * (the cronologia may still list them for a moment).
   * @param {string} resource @param {string} id
   */
  function restoreStoredWithdrawals(resource, id) {
    const spaceId = activeSpaceId();
    for (const entry of readStoredWithdrawals(sessionStore, nowMs())) {
      if (entry.spaceId !== spaceId || entry.resource !== resource || entry.id !== id) continue;
      const pendingKey = withdrawalKey(entry.spaceId, resource, id, entry.noteId);
      if (pendingWithdrawals.has(pendingKey)) continue;
      pendingWithdrawals.set(pendingKey, {
        resource, id, noteId: entry.noteId, idempotencyKey: entry.idempotencyKey, restored: true, spaceId: entry.spaceId,
        state: /** @type {'waiting' | 'sending' | 'restored'} */ ('restored'),
      });
    }
  }
  /**
   * Once the cronologia is read: a stored withdrawal whose note is gone is
   * done — its entry leaves; one whose note is still listed is sent again
   * with its own key.
   * @param {string} resource @param {string} id @param {any} timeline
   */
  function settleStoredWithdrawals(resource, id, timeline) {
    const items = timeline?.entries?.items;
    if (!Array.isArray(items)) {
      // Review Muse #883 (P2): an unreadable cronologia cannot say the
      // withdrawal is done — it is sent again (same key), never left hidden.
      for (const [pendingKey, pending] of [...pendingWithdrawals.entries()]) {
        if (pending.state !== 'restored' || !withdrawalHere(pending, resource, id)) continue;
        pending.state = 'waiting';
        void commitWithdrawal(pendingKey);
      }
      return;
    }
    const listed = new Set(items.filter((item) => item?.entry === 'note').map((item) => item.id));
    // Review Muse #883 (P1): a cut cronologia (only its newest page) cannot
    // say an older note is gone — a note it does not list may sit further
    // back, so the withdrawal is sent again (same key), never dropped.
    const complete = timeline?.entries?.truncated !== true;
    const spaceId = activeSpaceId();
    const stored = readStoredWithdrawals(sessionStore, nowMs());
    const kept = stored.filter((entry) => !(complete && entry.spaceId === spaceId && entry.resource === resource
      && entry.id === id && !listed.has(entry.noteId)));
    if (kept.length !== stored.length) writeStoredWithdrawals(sessionStore, kept);
    for (const [pendingKey, pending] of [...pendingWithdrawals.entries()]) {
      if (pending.state !== 'restored' || !withdrawalHere(pending, resource, id)) continue;
      if (complete && !listed.has(pending.noteId)) {
        pendingWithdrawals.delete(pendingKey);
        continue;
      }
      pending.state = 'waiting';
      void commitWithdrawal(pendingKey);
    }
  }
  /**
   * backlog:fc09e6f16326: the «Nota eliminata · Annulla» toast of one waiting
   * withdrawal. Shown on «Elimina», and shown again on the way back to the
   * same customer when the router hid it on the way out — the same window,
   * the same Annulla, never a second timer.
   * @param {{ resource: string, id: string, noteId: string, spaceId: string | null, state: string }} pending @param {string} pendingKey
   */
  function showWithdrawToast(pending, pendingKey) {
    toast('Nota eliminata', false, {
      scope: NOTE_TOAST_SCOPE,
      duration: NOTE_WITHDRAW_GRACE_MS,
      action: {
        label: 'Annulla',
        run: () => {
          // The toast stays while the pointer is on it, so «Annulla» can
          // come after the withdrawal left: say so, never a silent tap.
          if (pending.state !== 'waiting' || pendingWithdrawals.get(pendingKey) !== pending) {
            toast('La nota è già stata eliminata: non si può più annullare.', true);
            return;
          }
          pendingWithdrawals.delete(pendingKey);
          noteToastSuspended = false;
          repaintIfShown(pending.resource, pending.id);
          toast('Nota ripristinata');
        },
      },
    });
  }
  /**
   * «Elimina» on the operator's own note: hidden at once, «Annulla» in the
   * toast for the grace window, the withdrawal sent when it ends.
   * @param {string} resource @param {string} id @param {string} noteId
   */
  function withdrawNote(resource, id, noteId) {
    const pendingKey = withdrawalKey(activeSpaceId(), resource, id, noteId);
    if (pendingWithdrawals.has(pendingKey)) return;
    const pending = {
      resource, id, noteId,
      // backlog:4eceae80a5ca: the submission key is chosen now, so the next
      // page can send the same withdrawal again under it.
      idempotencyKey: submissions.issueKey(),
      spaceId: activeSpaceId(),
      state: /** @type {'waiting' | 'sending' | 'restored'} */ ('waiting'),
    };
    pendingWithdrawals.set(pendingKey, pending);
    if (noteEditing !== null && noteEditing.noteId === noteId) noteEditing = null;
    repaintIfShown(resource, id);
    noteToastSuspended = false;
    showWithdrawToast(pending, pendingKey);
    void wait(NOTE_WITHDRAW_GRACE_MS).then(() => commitWithdrawal(pendingKey));
  }
  /** @type {Array<any> | null} */
  let rosterPeople = null;
  /**
   * backlog:6c40dcfaeb3f: whether a roster read has answered in this view
   * (names, an empty team or a refusal). Until then a signature waits — a
   * neutral placeholder, never «dal team» that turns into a name 8-15 s
   * later on a cold load.
   */
  let rosterSettled = false;
  function readRoster() {
    if (rosterRead === null) {
      const read = client.request('/api/spine/memberships').then(
        (team) => teamPeople(Array.isArray(team?.items) ? team.items : []),
        (error) => {
          logHistoryFailure(error, 'scheda-stati-roster');
          holdOrDrop(() => { if (rosterRead === read) rosterRead = null; });
          return [];
        },
      );
      rosterRead = read;
      void read.then((people) => {
        // Any answer settles the waiting signatures — a refusal too, whose
        // read is already dropped for the next paint to ask again.
        const firstAnswer = !rosterSettled;
        rosterSettled = true;
        if (rosterRead !== read && !firstAnswer) return;
        const firstNames = people.length > 0 && rosterPeople === null;
        if (people.length > 0) rosterPeople = people;
        // Names arrive after the first paint: paint once more, no read. The
        // first answer repaints even without names: the waiting signatures
        // then stay unnamed for a writer the team really does not name
        // (backlog:3f3c143b: «Nota · 10:00», never «dal team»).
        if ((firstNames || firstAnswer) && lastShown !== null && lastShown.key === shownKey) {
          paint(lastShown.key, lastShown.resource, lastShown.id, lastShown.loaded);
        }
      });
    }
    return rosterRead;
  }
  /** The roster name of a team subject, or null. @param {string} id */
  function rosterName(id) {
    // The same person lookup as «Storia stati» (subject or person key),
    // reading the author's profile word like cronologia/«Creata da» do
    // (backlog:3f3c143b seguito): never the Team ordinal («daniele
    // pelleri (2)»), never «dal team». A writer nobody names still reads
    // unnamed («Nota · 10:00»).
    const person = rosterPeople === null ? null : personOf(id, rosterPeople);
    const name = person !== null ? authorName(person) : null;
    return typeof name === 'string' && name.trim() !== '' ? name : null;
  }
  /** Who wrote a note or a message: the roster name, else the readable handle, else null. @param {unknown} id */
  function writerName(id) {
    if (typeof id !== 'string' || id.trim() === '') return null;
    return rosterName(id.trim()) ?? teamName(id);
  }
  /**
   * backlog:2883ef12f233: who wrote a note. The API names the author on
   * the entry (`teamAuthor`); that name wins, because the roster read is
   * admin-gated and a provider id is no name. Without it, the roster and
   * handle lookup below, unchanged.
   * @param {unknown} item
   */
  function noteWriterName(item) {
    const named = typeof item?.teamAuthor === 'string' ? item.teamAuthor.trim() : '';
    if (named !== '') return named;
    return writerName(item?.teamAuthorId);
  }
  /**
   * backlog:6c40dcfaeb3f: a signature that waits for the roster — the row
   * names a writer, the API gave no name and no roster answer is in yet.
   * @param {unknown} authorId @param {unknown} [apiName]
   */
  function signatureWaits(authorId, apiName = null) {
    if (rosterSettled) return false;
    if (typeof apiName === 'string' && apiName.trim() !== '') return false;
    if (typeof authorId !== 'string' || authorId.trim() === '') return false;
    // Review Muse #894 (P2): a writer whose name reads without the roster
    // (a human handle, «elena» → «Elena») is named at once; only an id the
    // roster alone can name waits.
    return writerName(authorId) === null;
  }
  /** The neutral place of a name still being read: a short grey bar, no words. */
  function signaturePlaceholder() {
    const bar = uiSkeleton(doc, { width: '4em' });
    bar.setAttribute('class', `${bar.getAttribute('class')} bo-scheda-who-pending`);
    bar.setAttribute('data-who-pending', 'true');
    return bar;
  }

  /**
   * backlog:1a96094db71d — the scheda while its reads land: the structure
   * at once (header, the three columns, every section card with grey bars),
   * then each section the moment its own read is back. A card read that
   * fails waits for the end, where the error panel takes the screen as
   * before; a section never shows a value it has not read.
   * @param {string} key @param {string} resource @param {string} id
   * @param {any} partial what has landed, or null for nothing yet
   * @param {Set<string> | null} pending the reads still in flight, null for all
   * @param {boolean} [profileSlow] the profile read passed its threshold
   */
  function paintPartial(key, resource, id, partial, pending, profileSlow = false) {
    const waiting = pending ?? PART_NAMES_PENDING();
    if (partial?.cardError) return;
    if (partial?.card) {
      emitTitle(partial.card.name ?? null);
      knownNames?.remember(resource, id, partial.card.name);
    }
    pendingDrafts = key === shownKey ? readDrafts(mount) : null;
    try {
      buildAndShow(key, resource, id, {
        ...(partial ?? {}),
        reloadEnrichment: enrichmentReloader(key, resource, id),
        pipelines: partial?.pipelines ?? [],
        pending: waiting,
        profileSlow,
      });
    } finally {
      pendingDrafts = null;
    }
  }

  /** A section card still waiting for its read: its title and grey bars. @param {any} box @param {string} title */
  function skeletonSection(box, title) {
    box.setAttribute('aria-busy', 'true');
    box.setAttribute('data-loading', 'true');
    box.appendChild(el('h4', undefined, title));
    for (const width of ['80%', '62%', '70%']) box.appendChild(uiSkeleton(doc, { width, block: true }));
    return true;
  }

  /** What the scheda on screen was built from (backlog:2a214b66fe12). */
  /** @type {{key: string, resource: string, id: string, loaded: any} | null} */
  let lastShown = null;
  /** One counter per part: only the newest re-read of a part paints. */
  const partSeq = { card: 0, timeline: 0, profile: 0 };

  /**
   * backlog:2a214b66fe12 — after a write the scheda changes at once and
   * re-reads only what the write touched. `patch` applies the write to what
   * is on screen (the same moment the toast says it), then the named parts
   * are read again — one or two reads instead of the eight of a full
   * re-read — and the server's answer replaces the local copy. A failed
   * re-read keeps the screen as it is: the write itself went through. With
   * nothing on screen for this customer it falls back to the full re-read.
   * @param {string} resource @param {string} id
   * @param {Array<'card' | 'timeline' | 'profile'>} parts
   * @param {((loaded: any) => any) | null} [patch]
   */
  async function refreshParts(resource, id, parts, patch = null) {
    const key = `${resource}/${id}`;
    if (lastShown === null || lastShown.key !== key || shownKey !== key) {
      await renderCard(resource, id);
      return;
    }
    if (typeof patch === 'function') {
      lastShown = { ...lastShown, loaded: patch(lastShown.loaded) };
      paint(key, resource, id, lastShown.loaded);
    }
    const asked = parts.map((part) => ({ part, seq: ++partSeq[part] }));
    const encoded = `${encodeURIComponent(resource)}/${encodeURIComponent(id)}`;
    const answers = await Promise.all(asked.map(({ part }) => PART_READS[part](encoded)));
    if (lastShown === null || lastShown.key !== key || shownKey !== key) return;
    let loaded = lastShown.loaded;
    let changed = false;
    asked.forEach(({ part, seq }, index) => {
      if (seq !== partSeq[part]) return;
      const answer = part === 'card' ? answers[index] : nullOn404(answers[index]);
      if (answer.error) {
        // Review #787 (P2): the write went through, the screen keeps it;
        // the failed re-read is logged with its cause, never its payload.
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          const error = answer.error;
          console.error('[bo] scheda non riletta', {
            area: `scheda-${part}`,
            code: error?.code ?? null,
            name: typeof error?.name === 'string' ? error.name : null,
            spaceId: activeSpaceId(),
            status: Number(error?.status ?? 0) || null,
          });
        }
        return;
      }
      loaded = { ...loaded, [part]: answer.value, [`${part}Error`]: null };
      changed = true;
    });
    if (!changed) return;
    lastShown = { ...lastShown, loaded };
    paint(key, resource, id, loaded);
  }

  /** The scheda again from what it shows, with no read (Annulla of a form). */
  function repaintShown(resource, id) {
    const key = `${resource}/${id}`;
    if (lastShown === null || lastShown.key !== key || shownKey !== key) return renderCard(resource, id);
    paint(key, resource, id, lastShown.loaded);
    return Promise.resolve();
  }

  function buildAndShow(key, resource, id, {
    card, timeline, timelineError, profile, profileError,
    companyProfile = null,
    enrichment, enrichmentError, calls, callsError,
    fieldDefs, fieldDefsError, fieldValues, fieldValuesError, reloadEnrichment, pipelines,
    services = null,
    pending = null,
    profileSlow = false,
  }) {
    // backlog:0d68c387: the listino names behind the booked service keys —
    // the booking menu's list, or an empty map (slug words) while it loads.
    const serviceNames = serviceNamesOf(services);
    const panel = el('div', 'bo-scheda');
    if (pending !== null && pending.size > 0) {
      panel.setAttribute('aria-busy', 'true');
      panel.setAttribute('data-loading', 'true');
    }
    // backlog:1a96094db71d: a part still in flight paints its section as a
    // skeleton (the same card, its title, grey bars), never an empty claim.
    const waits = (...parts) => pending !== null && parts.some((part) => pending.has(part));
    // backlog:4cfa30c164ca: what THIS customer's previous settled read had —
    // the offer and appointment skeletons paint only on that basis, never on
    // a first visit (another customer's read, or none, says nothing). On a
    // full settled paint (pending null) these stay unused.
    const prevLoaded = lastShown !== null && lastShown.key === key ? lastShown.loaded : null;
    const prevHadOffer = commercialFirst(prevLoaded?.profile ?? null) !== null
      || companyOfferLink(prevLoaded?.profile ?? null, { resource, id }, prevLoaded?.companyProfile ?? null) !== null;
    const prevHadAppt = upcomingOf(prevLoaded?.timeline ?? null).length > 0;
    // backlog:26afd13657c5: the appointment rows wait for the listino — a
    // row never flashes the slug words while the services read is still in
    // flight. A settled read paints at once, even failed or 404 (slug
    // words then, like the screen the scheda replaces).
    const servicesReady = !waits('services');
    if (waits('card')) {
      const head = el('div', 'bo-scheda-head');
      head.setAttribute('data-loading', 'true');
      head.setAttribute('aria-busy', 'true');
      // backlog:a762c28a646c: a name another view already showed reads at
      // once; the rest of the header stays grey until the card lands.
      const known = knownNames !== null ? knownNames.get(resource, id) : null;
      if (known !== null) {
        const avatar = el('span', 'bo-scheda-avatar', customerInitials(known));
        avatar.setAttribute('aria-hidden', 'true');
        head.appendChild(avatar);
        const titles = el('div', 'bo-scheda-titles');
        titles.appendChild(el('h1', 'bo-scheda-name', known));
        titles.appendChild(uiSkeleton(doc, { width: '22%', block: true }));
        head.appendChild(titles);
      } else {
        head.appendChild(uiSkeleton(doc, { width: '40%', block: true }));
        head.appendChild(uiSkeleton(doc, { width: '22%', block: true }));
      }
      panel.appendChild(head);
    } else {
      header(panel, card, resource, id, profile);
    }
    const grid = el('div', 'bo-scheda-grid');
    // Dan 06/11: the side columns stay put while the conversation scrolls.
    const left = el('div', 'bo-scheda-col bo-scheda-col-side');
    const center = el('div', 'bo-scheda-col bo-scheda-col-main');
    const right = el('div', 'bo-scheda-col bo-scheda-col-side');
    // Supervisor design pass: every section is its own card, like the
    // prototype; a section that hides itself (returns false) leaves no card.
    const section = (col, cls, fn, ...args) => {
      const box = el('section', `bo-scheda-card${cls ? ` ${cls}` : ''}`);
      const shown = fn(box, ...args);
      if (shown !== false && box.childNodes.length > 0) col.appendChild(box);
    };
    const skeleton = (col, cls, title) => section(col, cls, skeletonSection, title);
    // Backlog c61b882bbf2a: past the threshold with the profile still in
    // flight, the profile-gated skeletons would sit mute (live 18/11: oltre
    // 60 s). One notice speaks for all of them — in Italian, with a retry
    // that re-reads the scheda — and the other skeletons stay off, so no
    // mute grey box waits on the profile. Sections gated on other reads
    // keep their own skeletons: they are not the profile's wait.
    const slowProfile = profileSlow === true && waits('profile');
    let slowNoticeShown = false;
    /** @param {any} col */
    const profileSlowNotice = (col) => section(col, 'bo-scheda-card-profile-slow', (box) => {
      box.setAttribute('aria-busy', 'true');
      box.setAttribute('data-loading', 'true');
      box.appendChild(el('h4', undefined, 'Profilo'));
      box.appendChild(el('p', 'bo-muted', 'Il caricamento del profilo sta impiegando più del previsto.'));
      box.appendChild(schedaRetryButton());
      return true;
    });
    // The first profile-gated skeleton becomes the notice; the rest stay
    // off while it speaks, and everything repaints from the data the moment
    // it lands (the settled paint never sets profileSlow).
    const skeletonOrNotice = (col, cls, title) => {
      if (!slowProfile) { skeleton(col, cls, title); return; }
      if (!slowNoticeShown) { slowNoticeShown = true; profileSlowNotice(col); }
    };
    if (waits('card', 'profile', 'timeline')) skeletonOrNotice(left, '', 'Azioni rapide');
    else {
      section(left, '', quickActions, card, {
        resource, id, contactCompanyId: profile?.identity?.contact?.companyId ?? null,
      }, { numbers: schedaNumbers(card, profile, timeline) });
    }
    if (waits('profile', 'timeline')) skeletonOrNotice(left, '', 'Identità collegate');
    else section(left, '', linkedIdentities, profile, timeline, profileError, timelineError);
    if (waits('card', 'profile')) skeletonOrNotice(left, '', 'Dettagli');
    else section(left, '', details, card, profile, { resource, id }, profileError);
    // Custom fields (backlog:434cc39a): a failed defs/values read hides the
    // section, never the scheda — like enrichment above.
    if (waits('fieldDefs', 'fieldValues')) {
      // No skeleton: the section may well hide itself once read.
    } else if (!fieldDefsError && !fieldValuesError) {
      section(left, '', customFields, { defs: fieldDefs, values: fieldValues, resource, id });
    }
    if (waits('enrichment')) skeleton(left, '', "Arricchito dall'AI");
    else section(left, '', enriched, enrichment, reloadEnrichment, enrichmentError, {
      key,
      timeline,
      extract: (sources) => client.request(
        `/api/customer-data/enriched/${encodeURIComponent(resource)}/${encodeURIComponent(id)}/extract`,
        { method: 'POST', body: JSON.stringify({ sources }) }),
    });
    // Voce 908f2eb9bbfb (AC-3): the cronologia paints from the timeline read
    // alone — timelineBox only takes optional extras from the profile
    // (company name, offers, quotes, all null-safe), so a slow profile never
    // holds the entries hostage.
    if (waits('timeline')) {
      skeleton(center, 'bo-scheda-card-timeline', 'Tutti i contatti');
    } else if (timelineError) {
      section(center, 'bo-scheda-card-timeline', (box) => {
        box.appendChild(el('h4', undefined, 'Tutti i contatti'));
        readError(box, timelineError, 'La cronologia non si è potuta leggere. Riprova più tardi.');
      });
    } else {
      section(center, 'bo-scheda-card-timeline', timelineBox, timeline, { resource, id }, profile, pipelines, waits('profile'), serviceNames, servicesReady);
    }
    // Voce 2c1c0e149cf9: the prototype's violet panel takes the place of the
    // «✦ Riepilogo AI» and «Chiamate» cards — the scheda holds no card the
    // prototype has not got.
    if (waits('calls', 'timeline', 'profile')) {
      skeletonOrNotice(right, 'bo-scheda-ai', '✦ Recap');
    } else {
      section(right, 'bo-scheda-ai bo-scheda-recap', recapPanel, {
        card, calls, callsError, timeline, timelineError, profile, profileError,
        // backlog:26afd13657c5: the listino for the Appuntamenti vista.
        serviceNames,
        servicesReady,
        stepCtx: { resource, id },
      });
    }
    // Voce 2c1c0e149cf9 (design check 14/11): no separate «Prossimi passi»
    // card — the prototype holds those rows once, as the recap's PROSSIME
    // AZIONI above (docs/backoffice/verifica-2026-10-29/CONFRONTO.md:25).
    // backlog:9b28b3bc6003 (main, #992): the offer section hides itself
    // when the customer has none. Voce 4ec1fe6d: a contact with no own
    // offers still paints when the linked company has offers (a link to
    // the company card), never on an empty company (voce 4cfa30c164ca).
    // backlog:4cfa30c164ca (supervisore 18/11,
    // NON PASSA su Ada Rossi con #1014): the skeleton painted while the
    // profile was still in flight, then vanished — a ghost box on every
    // first visit. So the skeleton stays off until the read says whether
    // an offer exists: it paints only when the previous read of THIS
    // customer had one (a back-navigation re-read keeps its placeholder
    // instead of a blank-to-card jump, review P2 on c4e8586e), never on a
    // first visit. The pipelines only name the stage (the line falls back
    // to the core stage without them), so a slow schema read never paints
    // an «Offerta» skeleton over a customer with no offer. Measured by
    // tests/admin-customer-card-scheletro-fantasma-4cfa30c164ca.test.js.
    if (waits('profile')) {
      if (prevHadOffer) skeleton(right, 'bo-scheda-card-offer', 'Offerta');
    } else section(right, 'bo-scheda-card-offer', offer, profile, { resource, id }, profileError, pipelines, companyProfile);
    // backlog:26afd13657c5: like the cronologia rows, the card waits for the
    // listino — never the slug words first. backlog:4cfa30c164ca: the same
    // ghost rule as the offer card — while the timeline or the listino are
    // still in flight no skeleton paints unless the previous read of THIS
    // customer had an upcoming appointment.
    if (waits('timeline') || !servicesReady) {
      if (prevHadAppt) skeleton(right, 'bo-scheda-card-appt', 'Prossimo appuntamento');
    }
    // backlog:c51dca86dc66: the card name rides along so the title matches Oggi.
    else section(right, 'bo-scheda-card-appt', nextAppointment, timeline, timelineError, serviceNames, card?.name ?? null, { resource, id });
    grid.appendChild(left);
    grid.appendChild(center);
    grid.appendChild(right);
    panel.appendChild(grid);
    show(panel, key, [left, right]);
    // backlog:ab7c38cbcca5: «Scrivi a <cliente>» on the offer page — once the
    // scheda can write (card and channels read), the message waiting for
    // THIS customer in THIS space opens in the composer, ready for Invia.
    if (!waits('card', 'profile', 'timeline')) {
      openHandedMessage(card, { resource, id, contactCompanyId: profile?.identity?.contact?.companyId ?? null }, key);
    }
  }

  /**
   * backlog:ab7c38cbcca5: takes the offer message handed to the customer on
   * screen (one-shot, keyed by space and customer in the store) into the
   * composer draft of the same space and customer, then opens the composer.
   * A draft already typed keeps its text, the message goes after it.
   * @param {any} card @param {{ resource: string, id: string, contactCompanyId?: string | null }} navCtx @param {string} key
   */
  function openHandedMessage(card, navCtx, key) {
    if (composerHandoff === null || composerOpener === null || key !== shownKey) return;
    const spaceId = activeSpaceId();
    if (spaceId === null) return;
    const handed = composerHandoff.take(navCtx.resource, navCtx.id);
    if (handed === null) return;
    const draftKey = `${spaceId}:${navCtx.resource}:${navCtx.id}`;
    const draft = composerDrafts.get(draftKey) ?? { text: '', subject: '', aiBefore: null };
    draft.text = mergeHandoffIntoDraft(draft.text, handed.text);
    // The email subject only fills an empty one: a typed subject stays.
    if ((draft.subject ?? '') === '' && handed.subject !== '') draft.subject = handed.subject;
    composerDrafts.set(draftKey, draft);
    composerOpener(card, navCtx);
  }

  /**
   * «Da leggere»: opening the scheda marks its inbound messages read, up to
   * the newest unread one. The highlights stay for this visit — the operator
   * still sees what was new — and the list loses the badge on its next read.
   * Without read state (no `read: false` anywhere) or without a space nothing
   * is sent; a refused mark is silent, the badge simply stays.
   */
  function markRead(resource, id, timeline) {
    const items = Array.isArray(timeline?.entries?.items) ? timeline.entries.items : [];
    let upTo = null;
    let upToMs = -Infinity;
    for (const item of items) {
      const ms = unreadInboundAt(item);
      if (ms !== null && ms > upToMs) {
        upToMs = ms;
        upTo = String(item.occurredAt);
      }
    }
    if (upTo === null) return;
    let spaceId = null;
    try {
      spaceId = activeSpaceId();
    } catch {
      return;
    }
    if (spaceId === null) return;
    Promise.resolve()
      .then(() => client.request('/api/customer-hub/mark-read', {
        method: 'POST',
        body: JSON.stringify({ spaceId, resource, id, upTo }),
      }))
      .catch(() => {});
  }

  /**
   * Drops a pending card read (voce 2f2d22f2, review #722): the card reads
   * before its first paint, so a late response must not repaint a screen
   * the operator already left — and must not retitle its breadcrumb either.
   * The shell calls this on every route that is not the card; the render
   * token already covers overlapping card reads, never navigation. Leaving
   * also forgets the narrowed name: on re-entry the router repaints plain
   * «Clienti» and the fresh read narrows it again instead of staying silent
   * behind the once-per-name dedup.
   */
  function invalidate() {
    cardRenderToken += 1;
    // backlog:947260f9f036: the router leaves the scheda and clears the
    // mount, so nothing of it stays on screen: coming back to the same
    // customer paints the skeleton at once, never the router's lone
    // «Carico Clienti…» for the whole read (renderCard reads the flag).
    offScreen = true;
    resetTitle();
  }

  return { renderCard, invalidate, suspendNoteToast };
}
