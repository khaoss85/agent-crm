// @ts-check

// Offer detail (backlog:ef92f728): the deal page behind the pipeline card's
// `Apri` button. Reads the rendered opportunity record (never an expanded
// card): referente, fase, valore, chiusura prevista, creazione, ultima
// modifica, autore di creazione, preventivi collegati con le loro righe e la
// cronologia dagli eventi di audit. Every value renders as text (never HTML,
// never a technical id in visible text) and amounts use the Italian screen
// form from admin-core. The server stays the truth: Modifica PATCHes the
// same three commercial facts as the old card editor through
// `/api/opportunities/:id`.

import { elFor, uiBusy, uiSelect, uiSkeleton } from './admin-ui.js';
import { formatAmount, humanReadError, humanWriteError, italianDay } from './admin-core.js';
import { MAX_OFFER_VALUE_CENTS, centsToField, euroToCents, offerShareMessage, offerShareShortLabel, offerShareUrl, OFFER_SHARE_LIVE_LINK_LOST } from './admin-offer-panel.js';
import { isBoardPlacement, offerActorLabel, offerCreatorLabel, OFFER_AUDIT_LIMIT, discountRuleLabel, italianDateTime, offerCustomer, priceBookLabel, offerStageLabel, personLabel, personOf, stageMoveLabels, stageMoveOf, teamPeople, upperFirst } from './admin-labels.js';
import { offerStageMenu } from './admin-customer-card.js';
import { createStageConfirm, readStageConfirm, showStageConfirm, stageNeedsConfirm } from './admin-pipeline.js';
import { bindAdminMutations } from './admin-submission.js';

/** Day (YYYY-MM-DD) of an ISO timestamp, or null when absent/unparseable. */
function dayOf(value) {
  if (typeof value !== 'string' || !value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString().slice(0, 10);
}


/** Italian label of an audit action; unknown actions stay a generic line. */
function auditActionLabel(action) {
  if (action === 'opportunity.created') return 'Creata';
  if (action === 'opportunity.updated') return 'Offerta aggiornata';
  if (action === 'opportunity.stage_changed') return 'Cambio di stato';
  // backlog:bf1bc20a: one row per link creation — a mint, never a send
  // (review Muse #905 P1 still holds: no «Offerta inviata» here).
  if (action === 'opportunity.quote_link_shared') return 'Link creato';
  if (action === 'opportunity.quote_link_regenerated') return 'Nuovo link creato';
  if (action === 'quote.quote_link_shared') return 'Link creato';
  if (action === 'quote.quote_link_regenerated') return 'Nuovo link creato';
  return 'Variazione registrata';
}

/**
 * Backlog c1649d1d: the history line of one audit entry — who, from which
 * stage to which, when. A state move reads `da <from> a <to>` in the
 * operator's Italian; a side without a label falls back to the generic
 * line, never a raw key. Anything that is not a move keeps the action label
 * with the actor. Backlog 169cd4bc988c: one word for every move, the one
 * the «Cambia stato» button uses — «Cambio di stato», never «di fase» —
 * and states read capitalised («Proposta»).
 */
function historyLine(entry, schema, record, people = []) {
  // backlog:a060a4aa65b6: the day and the hour, like «Storia stati».
  const when = italianDateTime(entry?.createdAt) ?? '—';
  const who = actorLabel(entry, record, people);
  // backlog:bfc070243427: an actor the reads cannot name paints no «da —»
  // tail — the fact stays, the empty author does not.
  const by = who === '—' ? '' : ` · da ${who}`;
  const move = stageMoveOf(entry);
  const words = move === null ? null : stageMoveLabels(schema?.pipelines, move);
  if (move !== null && words !== null) {
    return { when, what: `Cambio di stato · da ${upperFirst(words.from)} a ${upperFirst(words.to)}${by}` };
  }
  return { when, what: `${auditActionLabel(entry?.action)}${by}` };
}

/** Italian label of a quote status; unknown states stay an em dash. */
function quoteStatusLabel(status) {
  if (status === 'draft') return 'Bozza';
  if (status === 'pending_approval') return 'In attesa di approvazione';
  if (status === 'approved') return 'Approvato';
  if (status === 'rejected') return 'Rifiutato';
  return '—';
}

/**
 * Italian label of a version policy decision. Same contract as the quote
 * screen (admin-quotes.js): approval flavours first, quote states as the
 * fallback, an em dash for anything unknown.
 */
function policyDecisionLabel(decision) {
  if (decision === 'approval_required') return 'Richiede approvazione';
  if (decision === 'auto_approve') return 'Approvazione automatica';
  return quoteStatusLabel(decision);
}

/**
 * Italian label of a commercial period. Same contract as the quote screen
 * (admin-quotes.js): month, year, week, day with singular and plural.
 */
function periodLabel(count, interval) {
  const n = Number(count) || 0;
  const one = n === 1;
  if (interval === 'month') return one ? 'mese' : 'mesi';
  if (interval === 'year') return one ? 'anno' : 'anni';
  if (interval === 'week') return one ? 'settimana' : 'settimane';
  if (interval === 'day') return one ? 'giorno' : 'giorni';
  return String(interval ?? '—');
}

/**
 * Display page bound, same as the other admin screens: a collection read
 * never claims completeness past this many rows without saying so.
 */
const LIST_LIMIT = 200;

/**
 * Backlog 8dc6d4a456e1: the audit trail is read through this cap; a page
 * that fills it is truncated, and nothing is derived from a partial page.
 */
const AUDIT_LIMIT = OFFER_AUDIT_LIMIT;

/**
 * Display name of an audit actor: the shared vocabulary in admin-labels.js
 * (backlog c1649d1d), corroborated by this deal's human display values (the
 * referente, the contact or the company the deal stores).
 */
function actorLabel(entry, record, people = []) {
  // One rule with the scheda cronologia (backlog:6c40dcfaeb3f).
  return offerActorLabel(entry, record, people);
}

/**
 * backlog:a2ea75f705fd: the quote the offer page opens first — the newest
 * one by creation, else the last row read — or null without quotes.
 * @param {Array<any>} rows
 */
function latestQuote(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => typeof row?.id === 'string' && row.id !== '');
  if (list.length === 0) return null;
  return [...list].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))).at(-1) ?? null;
}

/** The commercial schema block (same seam as the quote screen). */
function commercialBlock(schema) {
  return schema?.commercial ?? schema?.domains?.commercial;
}

/**
 * Backlog 169cd4bc988c: «← Pipeline» goes back to the board the offer sits
 * on; an offer outside any composed pipeline goes to the first board.
 * @param {any} schema @param {any} record
 */
function pipelineHref(schema, record) {
  const key = typeof record?.pipelineKey === 'string' ? record.pipelineKey : '';
  const composed = Array.isArray(schema?.pipelines) && schema.pipelines.some((pipeline) => pipeline?.name === key);
  return composed && /^[a-z][a-z0-9-]*$/.test(key) ? `#/pipelines/${key}` : '#/pipeline';
}

/**
 * backlog:96c7b56001ba: the page's way back. Opened from a customer's
 * scheda it returns to that scheda — named after the customer when the
 * offer is theirs — otherwise to the board the offer sits on.
 * @param {any} schema @param {any} record
 * @param {{resource: string, subjectId: string} | null} from
 * @returns {{href: string, label: string}}
 */
export function backLink(schema, record, from) {
  if (from && typeof from.resource === 'string' && typeof from.subjectId === 'string' && from.subjectId !== '') {
    const href = `#/customer-card/${encodeURIComponent(from.resource)}/${encodeURIComponent(from.subjectId)}`;
    const customer = offerCustomer(record);
    return { href, label: customer !== null && customer.href === href ? `← ${customer.name}` : '← Scheda cliente' };
  }
  return { href: pipelineHref(schema, record), label: '← Pipeline' };
}

/**
 * backlog:ab7c38cbcca5: the customer an offer's message can be handed to —
 * the linked contact or company with its scheda, or null when the offer
 * has no customer with a scheda (then «Scrivi a» never shows).
 * @param {any} record
 * @returns {{ resource: string, id: string, name: string, href: string } | null}
 */
export function offerComposeTarget(record) {
  const customer = offerCustomer(record);
  const parts = customer?.href ? /^#\/customer-card\/([a-z][a-z0-9-]*)\/([^/]+)$/.exec(customer.href) : null;
  if (customer === null || parts === null) return null;
  let id;
  try {
    id = decodeURIComponent(parts[2]);
  } catch {
    return null;
  }
  if (id === '') return null;
  return { resource: parts[1], id, name: customer.name, href: customer.href };
}

/**
 * backlog:f2d39e473e3a: the breadcrumb of the offer page names the customer
 * and the offer — «Offerta / Giulia Verdi / Cucina per Giulia» — never the
 * bare «Offerta». Missing parts are left out.
 * @param {any} record
 * @returns {string}
 */
export function offerCrumb(record) {
  const customer = offerCustomer(record);
  const name = typeof record?.name === 'string' && record.name.trim() !== '' ? record.name.trim() : null;
  return ['Offerta', customer?.name ?? null, name].filter((part) => part !== null).join(' / ');
}

/** @param {{doc: any, mount: any, client: any, navigate?: (hash: string) => void, toast?: (text: string, error?: boolean) => void, onTitle?: (label: string) => void}} deps */
export function createOfferDetail(deps) {
  const { doc, mount, navigate = () => {} } = deps;
  const onTitle = typeof deps.onTitle === 'function' ? deps.onTitle : () => {};
  // backlog:a762c28a646c: «Per <cliente>» opens a scheda that reads the
  // name at once.
  const knownNames = deps.knownNames && typeof deps.knownNames.remember === 'function' ? deps.knownNames : null;
  const { client, submissions } = bindAdminMutations(deps.client, deps);
  const toast = typeof deps.toast === 'function' ? deps.toast : () => {};
  // backlog:ab7c38cbcca5: the offer message handed to the scheda composer.
  const composerHandoff = deps.composerHandoff && typeof deps.composerHandoff.stage === 'function'
    ? deps.composerHandoff : null;
  const spaceOrigin = typeof deps.origin === 'string' && deps.origin !== ''
    ? deps.origin
    : (typeof globalThis.location?.origin === 'string' ? globalThis.location.origin : '');

  const el = elFor(doc);

  /** The offer's customer, remembered by the scheda it links to. @param {any} record */
  function rememberCustomer(record) {
    const customer = offerCustomer(record);
    const parts = customer?.href ? /^#\/customer-card\/([a-z][a-z0-9-]*)\/([^/]+)$/.exec(customer.href) : null;
    if (knownNames === null || parts === null) return;
    let id;
    try {
      id = decodeURIComponent(parts[2]);
    } catch {
      return;
    }
    knownNames.remember(parts[1], id, customer?.name);
    if (typeof knownNames.rememberOffer === 'function') knownNames.rememberOffer(parts[1], id, String(record?.id ?? ''));
  }
  let renderToken = 0;
  /** backlog:7fa422415232: minted links by quote, so a second «Invia offerta» press reuses the same URL the server keeps. */
  const shareLinks = new Map();
  /** The offer name the share message uses; set when the record lands. */
  let shareOfferName = '';
  /** backlog:ab7c38cbcca5: the customer the ready message can be handed to; set with the name. @type {ReturnType<typeof offerComposeTarget>} */
  let shareTarget = null;
  /** Record id with the edit form open. */
  let editing = false;
  /**
   * backlog:26afd13657c5 (ritorno 2): the offer whose inline edit just
   * saved — its actions row keeps «Dati salvati.» by the field until
   * Modifica opens again or another offer renders.
   */
  let offerSavedId = null;

  const clear = () => {
    while (mount.firstChild) mount.removeChild(mount.firstChild);
  };

  const money = (cents, currency) => formatAmount(cents, currency);

  /**
   * Italian label of the record's stage, or an em dash. Backlog
   * a551982c06eb: the same words as the scheda and the Pipeline board
   * (offerStageLabel in admin-labels.js).
   */
  function stageLabel(schema, record) {
    return upperFirst(offerStageLabel(schema?.pipelines, record)) ?? '—';
  }

  /**
   * One linked collection, read server-side by its indexed parent key so a
   * workspace with more than a page of records still finds this parent's
   * rows. The bound stays disclosed: callers show the notice when hit.
   */
  async function fetchLinked(module, field, id) {
    const result = await client.request(
      `/api/modules/${module}/records?limit=${LIST_LIMIT}&filter.${field}=${encodeURIComponent(String(id))}`,
    );
    const rows = Array.isArray(result?.items) ? result.items : [];
    return { rows, truncated: rows.length >= LIST_LIMIT };
  }

  /** Log a decoration-read failure with its cause, never its payload. */
  function logReadFailure(area, error) {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[bo] offerta non leggibile', { area, code: error?.code ?? null });
    }
  }

  /** @param {string} offerId */
  /**
   * The offer the pipeline card opened. The record read comes first; when
   * it answers not found, the same list the Pipeline board paints from
   * (`/api/opportunities`) is the fallback — production 03/11: the shared
   * space answered the record read 404 for a card the board had just shown,
   * and the detail said «Offerta non trovata».
   * @param {string} id
   */
  async function readOffer(id) {
    // backlog:a2ea75f705fd: the offer is a core record — its own route
    // (`/api/opportunities/:id`), never the generic records surface, which
    // never serves core modules and answered 404 on every open (pilota
    // 12/11, twice per page).
    try {
      return await client.request(`/api/opportunities/${encodeURIComponent(id)}`);
    } catch (error) {
      const status = Number(/** @type {any} */ (error)?.status ?? 0);
      if (status !== 404) throw error;
      const list = await client.request('/api/opportunities?limit=200');
      const found = Array.isArray(list?.items) ? list.items.find((item) => String(item?.id ?? '') === id) : null;
      if (found) return found;
      // A link that names the offer by one of its quotes (the scheda's
      // offer line used to): the quote names its offer, and the page opens
      // that offer instead of «Offerta non trovata».
      const viaQuote = await quoteOffer(id);
      if (viaQuote === null) throw error;
      return viaQuote;
    }
  }

  /** The offer behind a quote id, or null when the id is no quote of an offer. @param {string} id */
  async function quoteOffer(id) {
    let quote;
    try {
      quote = await client.request(`/api/modules/quote/records/${encodeURIComponent(id)}`);
    } catch {
      return null;
    }
    const opportunityId = typeof quote?.opportunityId === 'string' && quote.opportunityId !== '' ? quote.opportunityId : null;
    if (opportunityId === null || opportunityId === id) return null;
    try {
      return await client.request(`/api/opportunities/${encodeURIComponent(opportunityId)}`);
    } catch {
      return null;
    }
  }

  /**
   * backlog:d8175e1c3495: the offer page skeleton — the same frame the page
   * paints (sheet with the hero and the facts strip, the quotes card, the
   * history card) with grey bars where values arrive. Busy for assistive
   * tech, with one spoken line; the real paint replaces it whole.
   */
  function offerSkeleton(record = null) {
    const page = el('div', 'bo-offer bo-offer-skeleton');
    page.setAttribute('aria-busy', 'true');
    page.setAttribute('data-offer-skeleton', 'true');
    const spoken = el('p', 'sr-only', 'Carico l’offerta…');
    spoken.setAttribute('role', 'status');
    page.appendChild(spoken);
    const sheet = el('article', 'bo-offer-sheet');
    const hero = el('header', 'bo-offer-hero');
    const words = el('div', 'bo-offer-hero-words');
    words.appendChild(el('p', 'kicker', 'Offerta'));
    // backlog:a060a4aa65b6 (pilota 14/11: the title waited for the slowest
    // read, 2,9-5,8 s from a direct link): with the offer read, the title,
    // who it is for, the amount and the dates show at once; the stage, the
    // team and the history keep their grey bars until they land.
    const customer = record !== null ? offerCustomer(record) : null;
    const close = record !== null ? italianDay(record.expectedCloseDate) : null;
    if (record !== null) {
      words.appendChild(el('h2', 'bo-offer-title', String(record.name ?? 'Offerta')));
      const meta = el('p', 'bo-offer-meta');
      if (customer !== null) meta.appendChild(el('span', 'bo-offer-for', `Per ${customer.name}`));
      meta.appendChild(uiSkeleton(doc, { width: '6em' }));
      words.appendChild(meta);
    } else {
      words.appendChild(uiSkeleton(doc, { width: '55%', block: true }));
      words.appendChild(uiSkeleton(doc, { width: '30%', block: true }));
    }
    hero.appendChild(words);
    const value = el('div', 'bo-offer-value');
    if (record !== null) {
      value.appendChild(el('span', 'bo-offer-amount', money(record.valueCents, record.currency)));
      value.appendChild(el('span', 'bo-offer-amount-note', close !== null ? `chiusura prevista ${close}` : 'valore dell’offerta'));
    } else {
      value.appendChild(uiSkeleton(doc, { width: '8em', block: true }));
    }
    hero.appendChild(value);
    sheet.appendChild(hero);
    const facts = el('div', 'offer-facts');
    /** @type {Record<string, string | null>} */
    // backlog:bfc070243427: no close date, no row — never «Chiusura prevista —».
    // The skeleton keeps the final's grid: a row the final skips is skipped
    // here with the same predicates on the data known so far. The trail
    // never rides the skeleton, and an empty trail names nobody, so its row
    // is never held; an empty team resolves exactly like an unknown name.
    const known = record === null ? {} : {
      'Chiusura prevista': close,
      'Creata il': italianDay(record.createdAt) ?? '—',
      'Ultima modifica': italianDay(record.updatedAt) ?? '—',
    };
    const skeletonLabels = [];
    if (record === null || personLabel(record.owner, []) !== null) skeletonLabels.push('Referente');
    skeletonLabels.push('Stato');
    if (record === null || close !== null) skeletonLabels.push('Chiusura prevista');
    skeletonLabels.push('Creata il', 'Ultima modifica');
    for (const label of skeletonLabels) {
      const cell = el('p', 'offer-fact');
      cell.appendChild(el('span', 'offer-fact-label', label));
      if (typeof known[label] === 'string') cell.appendChild(el('span', 'offer-fact-value', known[label]));
      else cell.appendChild(uiSkeleton(doc, { width: '70%', block: true }));
      facts.appendChild(cell);
    }
    sheet.appendChild(facts);
    // backlog:bfc070243427 (seguito): the skeleton reserves the actions row
    // too, so «Modifica» and «Cambia stato» do not push the Preventivo block
    // down when they paint with the final.
    const actionsHold = el('div', 'bo-offer-actions');
    actionsHold.appendChild(uiSkeleton(doc, { width: '230px' }));
    sheet.appendChild(actionsHold);
    page.appendChild(sheet);
    for (const [cls, title] of [['offer-quotes', 'Preventivo'], ['offer-history', 'Cronologia']]) {
      const card = el('div', cls);
      card.appendChild(el('h3', undefined, title));
      for (const width of ['72%', '54%']) card.appendChild(uiSkeleton(doc, { width, block: true }));
      page.appendChild(card);
    }
    return page;
  }

  /**
   * backlog:96c7b56001ba: where the page goes back to. The router hands the
   * origin on entry (`#/offerte/<id>/cliente/<resource>/<id>` from the
   * scheda); the page's own re-reads (Salva, Cambia stato) keep it.
   * @type {{resource: string, subjectId: string} | null}
   */
  let origin = null;

  /**
   * The audit trail of an offer, never failing the page: an unreadable
   * trail is its own state, logged with its cause.
   * @param {string} id
   */
  function readAudit(id) {
    return client.request(
      `/api/audit?entityType=opportunity&entityId=${encodeURIComponent(id)}&limit=${AUDIT_LIMIT}`,
    ).then(
      (audit) => ({ items: Array.isArray(audit?.items) ? audit.items : [], unreadable: false }),
      // Backlog 8dc6d4a456e1: a page that fills the cap is truncated —
      // the trail order is newest first, so the creation event may sit
      // past it and the author must not be read from a partial page.
      (error) => {
        // The audit trail is decoration: facts, quotes and lines render
        // without it rather than failing the whole detail. An unreadable
        // trail is not an empty one: it gets its own line and a log cause.
        logReadFailure('audit', error);
        return { items: [], unreadable: true };
      },
    );
  }

  /**
   * The quotes of an offer (backlog:94eabbd4762f): the list is read while
   * the rest of the page still reads; every quote's lines and versions
   * fill their own place when ready — never holding the page
   * (review Muse #871). The cards are painted after the schema lands, so
   * the card already opened by the head («Apri il preventivo» on the
   * newest quote, backlog:ea616e16ebac) paints no second link.
   * @param {string} id
   */
  function readQuotes(id) {
    const read = fetchLinked('quote', 'opportunityId', id);
    read.catch(() => {});
    return read;
  }

  /** A place still filling: grey bars, busy for assistive tech. @param {string} cls */
  function waitingPlace(cls) {
    const node = el('div', cls);
    node.setAttribute('aria-busy', 'true');
    node.setAttribute('data-loading', 'true');
    for (const width of ['64%', '42%']) node.appendChild(uiSkeleton(doc, { width, block: true }));
    return node;
  }

  /**
   * backlog:94eabbd4762f: the price books, read beside the offer — never
   * after the page painted — so «Crea preventivo» and the empty line paint
   * together (backlog:96c7b56001ba). Only where the commercial block is
   * composed; an unreadable list is its own state.
   * @param {Promise<any>} schemaRead
   */
  function readBooks(schemaRead) {
    // backlog:f2d39e473e3a (pilota 13/11: the price books left 1,3-4,4 s
    // late, after the schema): the read leaves with the others; the schema
    // only decides, once in, whether its answer is used.
    const read = client.request(`/api/modules/price-book/records?limit=${LIST_LIMIT}`).then(
      (answer) => ({ books: Array.isArray(answer?.items) ? answer.items : [], error: null }),
      (error) => ({ books: null, error }),
    );
    const composed = schemaRead.then((schema) => Boolean(commercialBlock(schema)), () => false);
    return Promise.all([composed, read]).then(([commercial, answer]) => (commercial ? answer : { books: null, error: null }));
  }

  /**
   * @param {string} offerId
   * @param {{from?: {resource: string, subjectId: string} | null}} [entry] the router's entry; absent on the page's own re-reads
   */
  async function renderOfferDetail(offerId, entry) {
    if (entry !== undefined) origin = entry?.from ?? null;
    const token = ++renderToken;
    editing = false;
    offerSavedId = null;
    shareOfferName = '';
    shareTarget = null;
    clear();
    // backlog:d8175e1c3495: the page's own shape shows at once — the sheet,
    // the facts, the quotes and the history as grey bars — never a lone
    // «Caricamento…»; the wait is announced once, to assistive tech.
    mount.appendChild(offerSkeleton());
    let schema;
    let record;
    let quotes;
    /** @type {Array<Promise<any>>} */
    let quoteCards = [];
    let auditItems;
    let auditUnreadable = false;
    let auditTruncated = false;
    /** @type {Promise<{books: Array<any> | null, error: any}>} */
    let bookRead = Promise.resolve({ books: null, error: null });
    /** @type {Array<any>} */
    let people = [];
    try {
      // backlog:94eabbd4762f (pilota 13/11: 1,8-4 s dal clic, 4,6-5,9 s da
      // link diretto): every read of the page leaves at once, the offer
      // first. Quotes and history are asked by the id the page opened —
      // the offer's own id in every link — and asked again only when the
      // record turns out to be another one (a link naming a quote).
      const offerRead = readOffer(offerId);
      offerRead.catch(() => {});
      const schemaRead = client.request('/api/schema');
      schemaRead.catch(() => {});
      const quotesFirst = readQuotes(offerId);
      const auditFirst = readAudit(offerId);
      // The team names the referente and the authors by their profile
      // name (backlog:ddf7f416ad22); without it the deal still renders.
      const teamRead = client.request('/api/spine/memberships').then(
        (team) => teamPeople(Array.isArray(team?.items) ? team.items : []),
        (error) => {
          logReadFailure('team', error);
          return [];
        },
      );
      const booksRead = readBooks(schemaRead);
      // backlog:a060a4aa65b6: the offer paints its headline the moment it
      // is read, before the schema and the rest.
      record = await offerRead;
      if (token === renderToken && record && typeof record === 'object') {
        clear();
        mount.appendChild(offerSkeleton(record));
        onTitle(offerCrumb(record));
        rememberCustomer(record);
        shareOfferName = typeof record.name === 'string' ? record.name : '';
        shareTarget = offerComposeTarget(record);
      }
      // Review Muse #887 giro 2: the schema is decoration — a rejected
      // `/api/schema` read leaves the page unnamed (neutral columns, no
      // price-book action) instead of failing the whole detail.
      try {
        schema = await schemaRead;
      } catch (error) {
        logReadFailure('schema', error);
        schema = null;
      }
      const sameId = String(record?.id ?? '') === offerId;
      // Review Muse #871 (P1): the page paints with the offer, its quotes
      // list, the history and the team; the price books and each quote's
      // lines and versions fill their own place afterwards.
      const [quotesAnswer, audit, team] = await Promise.all([
        sameId ? quotesFirst : readQuotes(String(record.id)),
        sameId ? auditFirst : readAudit(String(record.id)),
        teamRead,
      ]);
      quotes = quotesAnswer;
      // backlog:ea616e16ebac: the head opens the newest quote with the
      // main action («Apri il preventivo», painted with the page — never
      // waiting for the price books, which only gate «Crea preventivo»),
      // so that card paints no second link for the same page — one
      // visible action per quote. Without the commercial block the head
      // paints no action, and every card keeps its own link.
      quoteCards = quotes.rows.map((quote) => paintQuote(quote, token, {
        hideOpen: Boolean(commercialBlock(schema))
          && quote?.id === latestQuote(quotes.rows)?.id,
        offerId,
      }));
      auditItems = audit.items;
      auditUnreadable = audit.unreadable;
      auditTruncated = auditItems.length >= AUDIT_LIMIT;
      people = team;
      bookRead = booksRead;
    } catch (error) {
      if (token !== renderToken) return;
      clear();
      mount.appendChild(el('p', 'muted', humanReadError(error, { failed: 'Offerta non trovata o non leggibile. Riprova più tardi.' })));
      return;
    }
    if (token !== renderToken || !record || typeof record !== 'object') return;
    clear();

    const customer = offerCustomer(record);

    // Design (Dan 06/11): the deal reads like the quote — a card with who it
    // is for, the stage and the value up front, the facts in one strip, the
    // quotes as cards and the history as a timeline.
    const page = el('div', 'bo-offer');
    // Backlog 169cd4bc988c: never a dead end — the way back to the board,
    // or (backlog:96c7b56001ba) to the scheda the offer was opened from.
    const way = backLink(schema, record, origin);
    const back = el('a', 'quote-back', way.label);
    back.setAttribute('href', way.href);
    back.setAttribute('data-action', 'offer-back');
    page.appendChild(back);
    const sheet = el('article', 'bo-offer-sheet');
    page.appendChild(sheet);
    const hero = el('header', 'bo-offer-hero');
    const words = el('div', 'bo-offer-hero-words');
    words.appendChild(el('p', 'kicker', 'Offerta'));
    words.appendChild(el('h2', 'bo-offer-title', String(record.name ?? 'Offerta')));
    const meta = el('p', 'bo-offer-meta');
    if (customer !== null) {
      // The customer opens their scheda; text only, a hostile name stays inert.
      const forLine = el('span', 'bo-offer-for', 'Per ');
      if (customer.href !== null) {
        const link = el('a', 'bo-offer-customer', customer.name);
        link.setAttribute('href', customer.href);
        forLine.appendChild(link);
      } else {
        forLine.appendChild(el('span', undefined, customer.name));
      }
      meta.appendChild(forLine);
    }
    meta.appendChild(el('span', 'bo-offer-stage', stageLabel(schema, record)));
    words.appendChild(meta);
    hero.appendChild(words);
    const valueBox = el('div', 'bo-offer-value');
    valueBox.appendChild(el('span', 'bo-offer-amount', money(record.valueCents, record.currency)));
    const close = italianDay(record.expectedCloseDate);
    valueBox.appendChild(el('span', 'bo-offer-amount-note', close !== null ? `chiusura prevista ${close}` : 'valore dell’offerta'));
    hero.appendChild(valueBox);
    sheet.appendChild(hero);

    // Who created the deal: the actor of its creation event, read through the
    // same rule as the history (never a technical id); no event — or a
    // truncated page that may hide it — a dash.
    // One rule with the scheda cronologia (backlog:6c40dcfaeb3f): a full
    // page may hide the creation, so it names nobody.
    const creator = auditTruncated ? null : offerCreatorLabel(auditItems, record, people, AUDIT_LIMIT);
    const facts = el('div', 'offer-facts');
    // backlog:bfc070243427: an unknown close date paints no row — never an
    // empty «Chiusura prevista —» field.
    // backlog:bfc070243427: like «Creata da» below, an owner the reads
    // cannot name paints no row — never an empty «Referente —» field.
    // personLabel returns null (never a dash) for an unknown owner.
    const referente = personLabel(record.owner, people);
    const factRows = [];
    if (referente !== null && referente !== '') factRows.push(['Referente', referente]);
    factRows.push(['Stato', stageLabel(schema, record)]);
    if (close !== null) factRows.push(['Chiusura prevista', close]);
    // backlog:bfc070243427: an author the reads cannot name paints no row —
    // never an empty «Creata da —» field, named or not. Naming an
    // existing-but-unresolved author stays with backlog:a2ea75f705fd and the
    // person-identifier family (backlog:91f4e2f0d650); once they name them,
    // the row paints.
    if (creator !== null && creator !== '—') factRows.push(['Creata da', creator]);
    factRows.push(
      ['Creata il', italianDay(record.createdAt) ?? '—'],
      ['Ultima modifica', italianDay(record.updatedAt) ?? '—'],
    );
    for (const [label, value] of factRows) {
      const cell = el('p', 'offer-fact');
      cell.appendChild(el('span', 'offer-fact-label', label));
      cell.appendChild(el('span', 'offer-fact-value', value ?? '—'));
      facts.appendChild(cell);
    }
    sheet.appendChild(facts);

    // The three editable commercial facts (same PATCH contract as the
    // pipeline card editor): importo, chiusura, referente. Backlog
    // 169cd4bc988c: beside them, «Cambia stato» on the same writes as the
    // board and the scheda.
    const actions = el('div', 'bo-offer-actions');
    sheet.appendChild(actions);
    paintStageMenu(actions, page, schema, record, offerId, token);
    const editWrap = el('div', 'offer-edit');
    actions.appendChild(editWrap);
    paintEdit(editWrap, record, offerId, token, people);
    mount.appendChild(page);

    const quotesPanel = el('div', 'offer-quotes');
    const quotesHead = el('div', 'offer-quotes-head');
    quotesHead.appendChild(el('h3', undefined, quotes.rows.length > 1 ? `Preventivi · ${quotes.rows.length}` : 'Preventivo'));
    quotesPanel.appendChild(quotesHead);
    // Review Muse #992 (P2): the newest quote stays reachable while the
    // price books are still reading — its head action paints with the
    // page, and the books fill only «Crea preventivo» afterwards.
    const newestFirst = latestQuote(quotes.rows);
    if (Boolean(commercialBlock(schema)) && newestFirst !== null) {
      quotesHead.appendChild(openQuoteLink(offerId, newestFirst));
      quotesHead.setAttribute('data-open-painted', 'true');
    }
    // backlog:96c7b56001ba: «Ancora nessun preventivo» and «Crea preventivo»
    // arrive together; while the price books read, their place is grey.
    const emptyLine = quotes.rows.length === 0 ? el('p', 'empty', 'Ancora nessun preventivo per questa offerta.') : null;
    const commercial = Boolean(commercialBlock(schema));
    const createPlace = commercial ? waitingPlace('offer-quote-create-wait') : null;
    if (createPlace !== null) quotesPanel.appendChild(createPlace);
    else if (emptyLine !== null) quotesPanel.appendChild(emptyLine);
    if (quotes.truncated) {
      quotesPanel.appendChild(el('p', 'muted', `Mostro solo i primi ${LIST_LIMIT} preventivi.`));
    }
    // backlog:d8175e1c3495: every quote reads its lines and versions at the
    // same time; each card fills its own place, in the order the quotes
    // were read.
    const fills = quoteCards.map((cardRead) => {
      const place = waitingPlace('offer-quote');
      quotesPanel.appendChild(place);
      return cardRead.then((card) => {
        if (token !== renderToken || place.parentNode == null) return;
        place.parentNode.insertBefore(card, place);
        place.parentNode.removeChild(place);
      });
    });
    if (createPlace !== null) {
      fills.push(bookRead.then((answer) => {
        if (token !== renderToken || createPlace.parentNode == null) return;
        const tail = el('div', 'offer-quote-create-fill');
        if (emptyLine !== null) tail.appendChild(emptyLine);
        paintCreateQuote(quotesHead, tail, record, token, latestQuote(quotes.rows), answer);
        while (tail.firstChild) createPlace.parentNode.insertBefore(tail.firstChild, createPlace);
        createPlace.parentNode.removeChild(createPlace);
      }));
    }
    page.appendChild(quotesPanel);

    const historyPanel = el('div', 'offer-history');
    historyPanel.appendChild(el('h3', undefined, 'Cronologia'));
    if (auditUnreadable) {
      historyPanel.appendChild(el('p', 'field-error', 'Cronologia non leggibile. Riprova più tardi.'));
    }
    // backlog:a060a4aa65b6: one row per state move — the card's order on
    // the board, written beside a drag move, is no event of the offer.
    const events = auditItems.filter((entry) => !isBoardPlacement(entry));
    // Review Muse #887: the server answers the last AUDIT_LIMIT rows, board
    // placements included. A full page says it is cut first — even when
    // the placements leave no row to show — never «nessun evento».
    if (!auditUnreadable && auditTruncated) {
      historyPanel.appendChild(el('p', 'muted', events.length === 0
        ? `Gli ultimi ${AUDIT_LIMIT} eventi sono solo spostamenti sulla board: quelli precedenti non sono mostrati.`
        : `Mostro solo gli ultimi ${AUDIT_LIMIT} eventi.`));
    } else if (!auditUnreadable && events.length === 0) {
      historyPanel.appendChild(el('p', 'empty', 'Ancora nessun evento registrato per questa offerta.'));
    }
    for (const entry of events) {
      const line = historyLine(entry, schema, record, people);
      const row = el('p', 'history-event');
      row.appendChild(el('span', 'history-when', line.when));
      row.appendChild(el('span', 'history-what', line.what));
      historyPanel.appendChild(row);
    }
    // backlog:7fa422415232, review Muse #905 (P1): the Cronologia paints
    // only server audit — a minted link never lands here as «Offerta
    // inviata». The link state stays in the share box below, where the
    // operator pressed.
    page.appendChild(historyPanel);
    // The page is complete when every place has filled (the shell's badges
    // wait for this, backlog:94eabbd4762f).
    await Promise.all(fills);
  }

  /**
   * Backlog 169cd4bc988c: the referente is picked from the team — one
   * option per person under their profile name, never free text. The stored
   * id is kept when it belongs to that person; an id the team does not know
   * stays the first option, so Salva never remaps it in silence. Without a
   * readable team the field stays a text field and the form still works.
   * @param {string} current @param {Array<any>} people @param {string} inputId
   */
  function ownerControl(current, people, inputId) {
    if (people.length === 0) {
      const input = el('input');
      input.setAttribute('type', 'text');
      input.value = current;
      return { node: input, control: input };
    }
    const mine = personOf(current, people);
    const options = [];
    if (current === '') options.push({ value: '', label: 'Scegli una persona…' });
    else if (mine === null) options.push({ value: current, label: personLabel(current, people) ?? 'Referente attuale' });
    for (const person of people) {
      const value = mine === person ? current : String(person.subjects[0] ?? '');
      if (value !== '') options.push({ value, label: person.label });
    }
    const node = uiSelect(doc, { name: 'owner', value: current, options });
    const control = node.querySelector('select');
    control.setAttribute('id', inputId);
    control.value = current;
    return { node, control };
  }

  /** Edit form (or its opener) for the three commercial facts. */
  /**
   * Backlog 26afd13657c5 (ritorno 2): the facts strip and the hero amount
   * show the saved values without a re-read — no skeleton, no jump to the
   * top. Rows the save could add or drop (Referente, Chiusura prevista)
   * are upserted in their board order; the stage never changes here.
   */
  function refreshOfferFacts(wrap, record, people) {
    const actions = wrap?.parentNode ?? null;
    const sheet = actions?.parentNode ?? null;
    if (!sheet || typeof sheet.querySelector !== 'function') return;
    const amount = sheet.querySelector('.bo-offer-amount');
    if (amount) amount.textContent = money(record.valueCents, record.currency);
    const close = italianDay(record.expectedCloseDate);
    const amountNote = sheet.querySelector('.bo-offer-amount-note');
    if (amountNote) amountNote.textContent = close !== null ? `chiusura prevista ${close}` : 'valore dell’offerta';
    const facts = sheet.querySelector('.offer-facts');
    if (!facts || !Array.isArray(facts.childNodes)) return;
    const labelOf = (cell) => cell?.childNodes?.[0]?.textContent ?? null;
    const valueOf = (label) => {
      if (label === 'Referente') {
        const named = personLabel(record.owner, people);
        return typeof named === 'string' && named !== '' ? named : null;
      }
      if (label === 'Chiusura prevista') return close;
      return undefined;
    };
    for (const label of ['Referente', 'Chiusura prevista']) {
      const wanted = valueOf(label);
      if (wanted === undefined) continue;
      const cell = Array.from(facts.childNodes).find((node) => labelOf(node) === label) ?? null;
      if (wanted !== null && cell && cell.childNodes[1]) {
        cell.childNodes[1].textContent = wanted;
      } else if (wanted === null && cell && typeof facts.removeChild === 'function') {
        facts.removeChild(cell);
      } else if (wanted !== null && !cell) {
        const fresh = el('p', 'offer-fact');
        fresh.appendChild(el('span', 'offer-fact-label', label));
        fresh.appendChild(el('span', 'offer-fact-value', wanted));
        const anchorLabel = label === 'Referente' ? 'Stato' : 'Creata il';
        const anchor = Array.from(facts.childNodes).find((node) => labelOf(node) === anchorLabel) ?? null;
        if (anchor) facts.insertBefore(fresh, anchor);
        else facts.appendChild(fresh);
      }
    }
  }

  function paintEdit(wrap, record, offerId, token, people = []) {
    while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
    const id = String(record.id);
    if (!editing) {
      // backlog:26afd13657c5 (ritorno 2): la conferma del salvataggio sta
      // vicino al campo salvato, non in un toast e non dopo un
      // ricaricamento. Riaprire Modifica la toglie.
      let saved = null;
      if (offerSavedId !== null && offerSavedId === id) {
        saved = el('small', 'offer-saved', 'Dati salvati.');
        saved.setAttribute('role', 'status');
        saved.setAttribute('tabindex', '-1');
        wrap.appendChild(saved);
      }
      const edit = el('button', 'offer-edit-open', 'Modifica');
      edit.setAttribute('type', 'button');
      const startEdit = () => {
        editing = true;
        offerSavedId = null;
        paintEdit(wrap, record, offerId, token, people);
      };
      edit.addEventListener('click', startEdit);
      wrap.appendChild(edit);
      wrap.__edit = startEdit;
      if (saved) {
        // La pagina non si è mossa: la conferma entra in vista qui dov'è
        // l'occhio, e il fuoco va lì.
        if (typeof saved.scrollIntoView === 'function') saved.scrollIntoView({ block: 'nearest' });
        if (typeof saved.focus === 'function') saved.focus({ preventScroll: true });
      }
      return;
    }

    const form = el('form', 'offer-edit-form');
    const errorNode = el('small', 'field-error hidden', '');
    form.appendChild(errorNode);
    /** @type {Record<string, any>} */
    const inputs = {};
    const addField = (name, label, { type = 'text', value = '' } = {}) => {
      const fieldRow = el('div', 'field-row');
      const inputId = `offer-${id}-${name}`;
      const labelNode = el('label', undefined, label);
      labelNode.setAttribute('for', inputId);
      fieldRow.appendChild(labelNode);
      if (name === 'owner') {
        const { node, control } = ownerControl(value, people, inputId);
        control.setAttribute('name', name);
        fieldRow.appendChild(node);
        form.appendChild(fieldRow);
        inputs[name] = control;
        return;
      }
      const input = el('input');
      input.setAttribute('id', inputId);
      input.setAttribute('name', name);
      input.setAttribute('type', type);
      input.value = value;
      fieldRow.appendChild(input);
      form.appendChild(fieldRow);
      inputs[name] = input;
    };
    // Backlog 169cd4bc988c: the amount reads in Italian («27.500,00»).
    addField('value', 'Valore EUR', {
      value: Number.isSafeInteger(record.valueCents) && record.valueCents >= 0 ? centsToField(record.valueCents) : '',
    });
    addField('expiry', 'Chiusura', { type: 'date', value: dayOf(record.expectedCloseDate) ?? '' });
    addField('owner', 'Referente', { value: typeof record.owner === 'string' ? record.owner : '' });

    let busy = false;
    const save = async (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      if (busy) return;
      const rawValue = String(inputs.value.value ?? '').trim();
      const cents = euroToCents(rawValue);
      const owner = String(inputs.owner.value ?? '').trim();
      const expiry = String(inputs.expiry.value ?? '').trim();
      /** @type {Record<string, string>} */
      const failures = {};
      // backlog:18cdf78c: a negative amount is refused as negative, never
      // as missing — euroToCents answers null for both.
      if (cents === null) {
        failures.value = rawValue.startsWith('-')
          ? 'Il valore non può essere negativo, in euro (es. 250,00).'
          : 'Il valore è obbligatorio, in euro (es. 250,00).';
      } else if (cents > MAX_OFFER_VALUE_CENTS) {
        // voce 05dac489: the live 17/11 saved 999.999.999.999,00 € — over
        // the ceiling the edit refuses before writing, the server too.
        failures.value = 'Il valore non può superare 1.000.000,00 €.';
      }
      if (owner === '') failures.owner = 'Il referente è obbligatorio.';
      if (expiry !== '' && Number.isNaN(Date.parse(expiry))) failures.expiry = 'La scadenza non è una data valida.';
      if (Object.keys(failures).length > 0) {
        errorNode.textContent = Object.values(failures)[0];
        errorNode.setAttribute('class', 'field-error');
        return;
      }
      busy = true;
      try {
        await client.request(
          `/api/opportunities/${encodeURIComponent(id)}`,
          { method: 'PATCH', body: JSON.stringify({ valueCents: cents, expectedCloseDate: expiry === '' ? null : expiry, owner }) },
        );
        // Review #786: an answer that lands after the page changed
        // (another offer opened) never repaints this page.
        if (token !== renderToken) return;
        // backlog:26afd13657c5 (ritorno 2, supervisore 19/11): Modifica →
        // Valore → Salva restava su «Salvo…» e poi ricaricava tutta la
        // pagina («Carico l’offerta…») senza nessuna conferma. La scheda si
        // aggiorna sul posto — niente scheletro, niente salto in alto — e
        // «Dati salvati.» resta vicino al campo, con il fuoco sopra.
        Object.assign(record, { valueCents: cents, expectedCloseDate: expiry === '' ? null : expiry, owner });
        editing = false;
        offerSavedId = id;
        paintEdit(wrap, record, offerId, token, people);
        refreshOfferFacts(wrap, record, people);
      } catch (error) {
        busy = false;
        // backlog:18cdf78c: «Modifica → Salva» è una scrittura: il rifiuto
        // del server porta il motivo vero (400 dati non validi, 404
        // offerta sparita), mai «Riprova più tardi».
        errorNode.textContent = humanWriteError(error, {
          failed: 'Modifica non riuscita. Riprova più tardi.',
          notComposed: 'Offerta non trovata, ricarica.',
        });
        errorNode.setAttribute('class', 'field-error');
      }
    };
    const cancelEdit = () => {
      editing = false;
      paintEdit(wrap, record, offerId, token, people);
    };
    // cta-loading: «Salvo…» on Salva; the submit never reloads the page, even on a second press.
    form.addEventListener('submit', (event) => { event?.preventDefault?.(); void uiBusy(saveButton, 'Salvo…', () => save(event)); });
    const saveButton = el('button', undefined, 'Salva');
    saveButton.setAttribute('type', 'submit');
    const cancelButton = el('button', undefined, 'Annulla');
    cancelButton.setAttribute('type', 'button');
    cancelButton.addEventListener('click', cancelEdit);
    // backlog:18cdf78c: Salva and Annulla share their own actions row, so a
    // shown error never pushes them onto a second line — the message keeps
    // its own full-width line above (see styles.css).
    const actions = el('div', 'offer-edit-actions');
    actions.appendChild(saveButton);
    actions.appendChild(cancelButton);
    form.appendChild(actions);
    wrap.appendChild(form);
    wrap.__save = save;
    wrap.__cancelEdit = cancelEdit;
    wrap.__editInputs = inputs;
    wrap.__editError = errorNode;
  }

  /**
   * Backlog 169cd4bc988c: «Cambia stato» on the offer page — the same menu
   * as the scheda (offerStageMenu) and the same writes: a placed offer posts
   * its pipeline's `move-stage`, an offer outside any pipeline the governed
   * core workflow. Won and lost ask the board's own Conferma (a lost move
   * needs its reason). Esc or a click elsewhere closes the menu; a refused
   * move keeps the server's Italian error on screen; a move the server still
   * holds reads neutral; a completed move re-reads the page.
   * Review #786: an answer that lands after the page changed (another
   * offer opened) never toasts, re-reads or navigates.
   * @param {any} box @param {any} page @param {any} schema @param {any} record @param {string} offerId @param {number} token
   */
  function paintStageMenu(box, page, schema, record, offerId, token) {
    const stageMenu = offerStageMenu(record, false, null, schema?.pipelines);
    if (stageMenu === null) return;
    const wrap = el('div', 'bo-offer-stage-menu');
    const button = el('button', 'secondary', 'Cambia stato');
    button.setAttribute('type', 'button');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('data-action', 'change-offer-stage');
    const menu = el('div', 'bo-offer-stage-voices hidden');
    menu.setAttribute('role', 'menu');
    const isClosed = () => String(menu.getAttribute('class') ?? '').split(/\s+/).includes('hidden');
    const setOpen = (open) => {
      menu.setAttribute('class', open ? 'bo-offer-stage-voices' : 'bo-offer-stage-voices hidden');
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    const close = (refocus = false) => {
      if (isClosed()) return;
      setOpen(false);
      if (refocus && typeof button.focus === 'function') button.focus();
    };
    button.addEventListener('click', () => setOpen(isClosed()));
    const onKey = (event) => {
      if (event?.key !== 'Escape') return;
      event.preventDefault?.();
      close(true);
    };
    button.addEventListener('keydown', onKey);
    menu.addEventListener('keydown', onKey);
    page.addEventListener('click', (event) => {
      const target = event?.target ?? null;
      if (target !== null && typeof wrap.contains === 'function' && wrap.contains(target)) return;
      close();
    });
    const stageError = el('small', 'field-error', '');
    stageError.setAttribute('role', 'alert');
    const stageStatus = el('small', 'bo-muted', '');
    stageStatus.setAttribute('role', 'status');
    let busy = false;
    const move = async (voice, reason = null) => {
      if (busy) return;
      busy = true;
      stageError.textContent = '';
      stageStatus.textContent = '';
      button.setAttribute('aria-busy', 'true');
      try {
        if (stageMenu.kind === 'pipeline') {
          const input = { toStage: voice.key, fromStage: stageMenu.current };
          if (reason) input.reason = reason;
          await client.request(
            `/api/modules/${encodeURIComponent(stageMenu.pipeline.module)}/records/${encodeURIComponent(stageMenu.id)}/actions/move-stage`,
            { method: 'POST', body: JSON.stringify(input) },
          );
          if (token !== renderToken) return;
          close();
          toast(`Spostata in ${upperFirst(voice.label)}.`);
        } else {
          const result = await client.request(
            `/api/opportunities/${encodeURIComponent(stageMenu.id)}/stage`,
            { method: 'POST', body: JSON.stringify({ targetStage: voice.key }) },
          );
          if (token !== renderToken) return;
          close();
          toast(result?.output?.outcome === 'approval_required'
            ? 'Stato aggiornato: serve un\u2019approvazione'
            : 'Stato aggiornato');
        }
        await renderOfferDetail(offerId);
      } catch (error) {
        if (token !== renderToken) return;
        if (error?.code === 'BO_CRM_PENDING') {
          close();
          stageStatus.textContent = 'Non ancora confermato: ricarica la pagina tra poco.';
          return;
        }
        const text = humanWriteError(error, { failed: 'Stato non aggiornato. Riprova più tardi.' });
        stageError.textContent = text;
        toast(text, true);
      } finally {
        busy = false;
        button.setAttribute('aria-busy', 'false');
      }
    };
    const confirmPanel = createStageConfirm(doc);
    let confirmVoice = null;
    const offerName = String(record.name ?? 'Offerta');
    confirmPanel.yes.addEventListener('click', () => {
      if (!confirmVoice) return;
      const answer = readStageConfirm(confirmPanel, confirmVoice);
      if (!answer.ok) return;
      void move(confirmVoice, answer.reason ?? null);
    });
    confirmPanel.no.addEventListener('click', () => {
      confirmVoice = null;
      confirmPanel.box.setAttribute('class', 'card-confirm hidden');
    });
    for (const voiceDef of stageMenu.voices) {
      const label = upperFirst(voiceDef.label) ?? voiceDef.key;
      const voice = el('button', 'bo-offer-stage-voice', label);
      voice.setAttribute('type', 'button');
      voice.setAttribute('role', 'menuitem');
      voice.setAttribute('data-stage', voiceDef.key);
      // Review #786: won and lost ask Conferma on every offer. A core move
      // (outside any pipeline) asks it too; its governed workflow records
      // no closing reason, so its Conferma asks none — never a reason that
      // would be collected and then dropped.
      const coreClosing = stageMenu.kind === 'core' && (voiceDef.key === 'won' || voiceDef.key === 'lost');
      voice.addEventListener('click', () => {
        if ((stageMenu.kind === 'pipeline' && stageNeedsConfirm(voiceDef)) || coreClosing) {
          confirmVoice = coreClosing ? { ...voiceDef, type: 'core' } : voiceDef;
          close();
          showStageConfirm(confirmPanel, offerName, { ...confirmVoice, label });
          return;
        }
        void move(voiceDef);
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

  /**
   * backlog:bfc070243427 (seguito): a quote opened from its offer names the
   * offer as the origin (`#/quotes/<id>/offerta/<offer>`), so the detail's
   * «←» returns to the offer it came from, never to the scheda.
   * @param {unknown} offerId @param {unknown} quoteId
   */
  function offerQuoteHref(offerId, quoteId) {
    const quote = `#/quotes/${encodeURIComponent(typeof quoteId === 'string' ? quoteId : '')}`;
    if (typeof offerId !== 'string' || offerId === '' || typeof quoteId !== 'string' || quoteId === '') return quote;
    return `${quote}/offerta/${encodeURIComponent(offerId)}`;
  }

  /** The main action beside an existing quote: open it. @param {unknown} offerId @param {{id: string}} quote */
  function openQuoteLink(offerId, quote) {
    const open = el('a', 'ui-btn ui-btn-primary offer-quote-open-main', 'Apri il preventivo');
    open.setAttribute('href', offerQuoteHref(offerId, quote.id));
    open.setAttribute('data-action', 'offer-open-quote');
    return open;
  }

  /**
   * Backlog 169cd4bc988c: «Crea preventivo» on the offer — the same
   * `create-quote` action as the quotes screen, on an active price book
   * (the one in the offer's currency first). One book is one button; more
   * books are a menu beside it; none is one honest line, never a dead
   * button. The new quote opens where its lines are added.
   * backlog:96c7b56001ba: the price books arrive with the page's other
   * reads, so the empty line and the action paint together, never a
   * «nessun preventivo» that changes a moment later.
   * @param {any} head @param {any} panel @param {any} record @param {number} token
   * @param {any} [existing] @param {{books: Array<any> | null, error: any}} [answer]
   */
  function paintCreateQuote(head, panel, record, token, existing = null, answer = { books: null, error: null }) {
    const line = el('p', 'bo-muted offer-quote-create-line', '');
    line.setAttribute('role', 'status');
    // Review Muse #992 (P2): the head action already paints with the page
    // — never a second «Apri il preventivo» for the same quote.
    const paintHeadOpen = (parent) => {
      if (existing === null || head.getAttribute?.('data-open-painted') === 'true') return;
      parent.appendChild(openQuoteLink(record.id, existing));
      head.setAttribute('data-open-painted', 'true');
    };
    if (answer.books === null) {
      if (answer.error) logReadFailure('price-books', answer.error);
      paintHeadOpen(head);
      line.textContent = 'Listini non leggibili: crea il preventivo più tardi.';
      panel.appendChild(line);
      return;
    }
    const books = answer.books
      .filter((book) => book?.active === true && typeof book?.id === 'string' && book.id !== '')
      .sort((a, b) => Number(b.currency === record.currency) - Number(a.currency === record.currency));
    if (books.length === 0) {
      if (existing !== null) {
        paintHeadOpen(head);
        return;
      }
      line.textContent = 'Per creare un preventivo serve un listino attivo nel Catalogo.';
      panel.appendChild(line);
      return;
    }
    const bar = el('div', 'offer-quote-create');
    let pickBook = () => books[0].id;
    if (books.length > 1) {
      const node = uiSelect(doc, {
        name: 'priceBookId',
        value: books[0].id,
        options: books.map((book) => ({ value: book.id, label: priceBookLabel(book) })),
      });
      const select = node.querySelector('select');
      select.setAttribute('aria-label', 'Listino del preventivo');
      select.value = books[0].id;
      pickBook = () => String(select.value ?? books[0].id);
      bar.appendChild(node);
    }
    // backlog:a2ea75f705fd: with a quote already there, the main action
    // opens it; a new quote stays possible, as the quiet second choice.
    if (existing !== null) paintHeadOpen(bar);
    const create = el('button', existing !== null ? 'secondary' : 'primary', existing !== null ? 'Nuovo preventivo' : 'Crea preventivo');
    create.setAttribute('type', 'button');
    create.setAttribute('data-action', 'offer-create-quote');
    let busy = false;
    // One key per quote being created: a retry after an uncertain failure
    // never opens a second quote; a refusal or another book frees it.
    /** @type {null | {key: string, book: string}} */
    let pending = null;
    const offerId = String(record.id);
    create.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      const book = pickBook();
      if (pending === null || pending.book !== book) pending = { key: submissions.issueKey(), book };
      create.setAttribute('disabled', 'disabled');
      create.setAttribute('aria-busy', 'true');
      line.textContent = '';
      try {
        const created = await client.request(
          `/api/modules/opportunity/records/${encodeURIComponent(offerId)}/actions/create-quote`,
          { method: 'POST', idempotencyKey: pending.key, body: JSON.stringify({ priceBookId: book }) },
        );
        pending = null;
        // Review #786: the page changed meanwhile — never pull the person
        // away from the offer they opened since.
        if (token !== renderToken) return;
        const quoteId = created?.result?.quote?.id;
        if (typeof quoteId !== 'string' || quoteId === '') throw new Error('quote without id');
        toast('Preventivo creato: aggiungi le righe.');
        navigate(offerQuoteHref(offerId, quoteId));
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 0;
        if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) pending = null;
        if (token !== renderToken) return;
        line.setAttribute('class', 'field-error offer-quote-create-line');
        line.textContent = humanWriteError(error, { failed: 'Preventivo non creato. Riprova più tardi: non ne verrà creato un secondo.' });
      } finally {
        busy = false;
        create.removeAttribute('disabled');
        create.setAttribute('aria-busy', 'false');
      }
    });
    bar.appendChild(create);
    head.appendChild(bar);
    panel.appendChild(line);
  }

  /**
   * backlog:7fa422415232: «Invia offerta» on an approved quote — the /bo end
   * of the offer link. One press mints the public acceptance link through the
   * quote `share-link` action; the server reuses the live link of the same
   * version, so a second press shows the same URL instead of a new one. When
   * the live link is lost (backlog:bf1bc20a: its token left with the first
   * answer), «Crea un nuovo link» revokes it and mints a fresh one through
   * `regenerate-link`, with an inline confirm. The
   * ready Italian message stays on screen for the operator to send from the
   * scheda composer. Review Muse #905 (P1): a mint is never an «Offerta
   * inviata» row in the server-audit Cronologia — this button never sends,
   * so the link state stays here as an explicit local decoration outside
   * the audit list. The send itself stays the operator's gesture.
   * What it does not cover: a link minted before this page opened is not
   * listed (the server keeps it, the page never read it), and the public page
   * behind the URL is the pilot's own route (its own PR with a contract test).
   */
  function paintShareBox(panel, quote, token) {
    // backlog:78f79b0768ac (restyle): one main action, one message at a time.
    // «Prepara e copia il messaggio» mints (or reuses) the link, paints the
    // ready Italian message with the link as a short copyable pill — never
    // the raw URL in the text — and puts the whole message on the clipboard.
    // «Crea un nuovo link» is a quiet secondary line, and every status reads
    // in the single `line` below, so two notices can never contradict.
    const box = el('div', 'offer-share');
    const actions = el('div', 'offer-share-actions');
    const button = el('button', 'primary', 'Prepara e copia il messaggio');
    button.setAttribute('type', 'button');
    button.setAttribute('data-action', 'offer-share-link');
    actions.appendChild(button);
    // backlog:ab7c38cbcca5: with the message ready, one press opens the
    // customer's scheda with the message already in its composer. Only for
    // an offer whose customer has a scheda; the send stays the operator's
    // Invia in the composer.
    const target = composerHandoff !== null ? shareTarget : null;
    /** @type {any} */
    let compose = null;
    if (target !== null) {
      compose = el('button', 'secondary offer-share-compose', `Scrivi a ${target.name}`);
      compose.setAttribute('type', 'button');
      compose.setAttribute('data-action', 'offer-share-compose');
      compose.setAttribute('title', `Apri la scheda di ${target.name} con il messaggio già nel composer`);
      compose.setAttribute('hidden', 'hidden');
      compose.addEventListener('click', () => {
        if (readyMessage === null || composerHandoff === null) return;
        const subject = shareOfferName.trim() !== '' ? `Offerta «${shareOfferName.trim()}»` : 'La tua offerta';
        if (!composerHandoff.stage(target.resource, target.id, readyMessage, subject)) return;
        navigate(target.href);
      });
      actions.appendChild(compose);
    }
    const ready = el('div', 'offer-share-ready');
    ready.setAttribute('hidden', 'hidden');
    /** @type {any} */
    let readyBody = null;
    /** @type {null | string} */
    let readyMessage = null;
    const line = el('p', 'bo-muted offer-share-line', '');
    line.setAttribute('role', 'status');
    /** The last ready notice, restored when an armed regeneration is cancelled. */
    let readyNotice = '';
    /** @param {string} text @param {boolean} [failed] */
    const say = (text, failed = false) => {
      line.setAttribute('class', failed ? 'field-error offer-share-line' : 'bo-muted offer-share-line');
      line.textContent = text;
    };
    /** @type {null | {key: string}} */
    let pending = null;
    let busy = false;
    // Review #995 (Muse P2, Codex P2): the send and «Crea un nuovo link»
    // never run together — one shared in-flight guard: send waits
    // while a regeneration runs and a regeneration waits while a send
    // runs, with both buttons disabled meanwhile. The epoch stays only
    // as a stale-answer guard for answers that were already superseded.
    let linkOp = 0;
    /** Clipboard write that never throws: false sends the operator to the pill. @param {string} text */
    const copyText = async (text) => {
      try {
        const clipboard = doc?.defaultView?.navigator?.clipboard
          ?? (typeof navigator !== 'undefined' ? navigator.clipboard : null);
        if (!clipboard || typeof clipboard.writeText !== 'function') return false;
        await clipboard.writeText(text);
        return true;
      } catch (error) {
        // A denied clipboard stays diagnosable; the pill keeps a direct copy.
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[bo] copia negli appunti non riuscita', { name: error?.name ?? null });
        }
        return false;
      }
    };
    const hideLink = () => {
      if (readyBody !== null) ready.removeChild(readyBody);
      readyBody = null;
      readyMessage = null;
      readyNotice = '';
      ready.setAttribute('hidden', 'hidden');
      compose?.setAttribute('hidden', 'hidden');
    };
    /** @param {string} url @param {string | null} expiresAt */
    /**
     * backlog:2afc9e94b34f: a real mint adds its row to the Cronologia at
     * once, without a reload; a reused link adds none (nothing was created).
     * @param {string} label
     */
    const addHistoryRow = (label) => {
      let root = box;
      while (root.parentNode) root = root.parentNode;
      const history = root.querySelector ? root.querySelector('.offer-history') : null;
      if (!history) return;
      const empty = history.querySelector('.empty');
      if (empty) history.removeChild(empty);
      const row = el('p', 'history-event');
      row.appendChild(el('span', 'history-when', italianDateTime(new Date().toISOString()) ?? '—'));
      row.appendChild(el('span', 'history-what', label));
      const head = history.querySelector('h3');
      if (head && head.nextSibling) history.insertBefore(row, head.nextSibling);
      else history.appendChild(row);
    };
    const showLink = (url, expiresAt) => {
      const message = offerShareMessage({ offerName: shareOfferName, url, expiresAt }) ?? url;
      const at = message.indexOf(url);
      if (readyBody !== null) ready.removeChild(readyBody);
      readyBody = el('p', 'offer-share-message');
      if (at > 0) readyBody.appendChild(el('span', undefined, message.slice(0, at)));
      const pill = el('span', 'offer-share-pill');
      // The pill reads short (host and the first characters of the token);
      // the whole URL lives only in the href and on the clipboard.
      const open = el('a', 'offer-share-link-open', offerShareShortLabel(url));
      open.setAttribute('href', url);
      open.setAttribute('data-action', 'offer-share-open');
      open.setAttribute('title', 'Apri il link dell’offerta');
      const copy = el('button', 'offer-share-copy', 'Copia link');
      copy.setAttribute('type', 'button');
      copy.setAttribute('data-action', 'offer-share-copy-link');
      copy.addEventListener('click', () => {
        void copyText(url).then((copied) => {
          copy.textContent = copied ? 'Copiato' : 'Copia non riuscita';
        });
      });
      pill.appendChild(open);
      pill.appendChild(copy);
      readyBody.appendChild(pill);
      // The pill sits on its own line, so the sentence after it starts
      // clean: the full stop that closed the URL stays on the clipboard only.
      const rest = at >= 0 ? message.slice(at + url.length).replace(/^\.\s*/, '') : '';
      if (rest !== '') {
        // backlog:2afc9e94b34f: a space between the pill and the sentence,
        // so the text reads «…link. Aprilo…» also as plain text.
        readyBody.appendChild(el('span', undefined, ' '));
        readyBody.appendChild(el('span', undefined, rest));
      }
      ready.appendChild(readyBody);
      ready.removeAttribute('hidden');
      readyMessage = message;
      compose?.removeAttribute('hidden');
    };
    /**
     * Review Muse #905 (P1): the mint state reads here, outside the
     * server-audit Cronologia — a mint is «pronto, da inviare», never
     * «inviata», and a reuse is a mint, never a send.
     * @param {string} lead @param {boolean} copied
     */
    const sayReady = (lead, copied) => {
      const via = compose !== null && target !== null ? `«Scrivi a ${target.name}»` : null;
      readyNotice = `${lead} ${copied
        ? (via !== null ? `Messaggio copiato: incollalo in chat, oppure mandalo da qui con ${via}.` : 'Messaggio copiato: incollalo nella chat con il cliente.')
        : (via !== null ? `Mandalo con ${via}, oppure copia il link qui sopra.` : 'Copia il link qui sopra e mandalo dal composer della scheda.')}`;
      say(readyNotice);
    };
    const send = async () => {
      // Review #995 P2: one shared in-flight guard — a regeneration that
      // is still running keeps this send out, and this send keeps a
      // regeneration out, so a late share answer can never paint over a
      // fresh regeneration.
      if (busy || regenBusy) return;
      busy = true;
      const myOp = ++linkOp;
      // One key per link being minted: a double press, a retry after an
      // uncertain failure or Enter+click mints one link, never two — the
      // same rule as «Crea preventivo» above.
      if (pending === null) pending = { key: submissions.issueKey() };
      disarmRegen();
      button.setAttribute('disabled', 'disabled');
      button.setAttribute('aria-busy', 'true');
      regenButton.setAttribute('disabled', 'disabled');
      regenButton.setAttribute('aria-busy', 'true');
      say('Creo il link…');
      try {
        const answer = await client.request(
          `/api/modules/quote/records/${encodeURIComponent(quote.id)}/actions/share-link`,
          { method: 'POST', idempotencyKey: pending.key, body: JSON.stringify({}) },
        );
        pending = null;
        if (token !== renderToken) return;
        if (myOp !== linkOp) return;
        const result = answer?.result ?? answer ?? {};
        const fresh = typeof result.token === 'string' && result.token !== '' ? result.token : null;
        const share = result.share ?? null;
        const expiresAt = typeof share?.expiresAt === 'string' ? share.expiresAt : null;
        let url = null;
        if (fresh !== null) {
          url = offerShareUrl(spaceOrigin, fresh);
          if (url !== null) shareLinks.set(quote.id, { url, expiresAt });
        } else {
          url = shareLinks.get(quote.id)?.url ?? null;
        }
        if (url === null) {
          hideLink();
          // backlog:e5de90ac5daf: the same words as the scheda: the lost
          // live link is remade with «Crea un nuovo link» below.
          say(result.alreadyExisted === true
            ? OFFER_SHARE_LIVE_LINK_LOST
            : 'Link non creato: la risposta è senza link. Riprova più tardi.', true);
          return;
        }
        showLink(url, expiresAt);
        if (fresh !== null) addHistoryRow('Link creato');
        const copied = await copyText(readyMessage ?? url);
        if (token !== renderToken) return;
        if (myOp !== linkOp) return;
        sayReady(fresh === null ? 'Link già pronto, da inviare: è lo stesso di prima.' : 'Link pronto, da inviare.', copied);
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 0;
        if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) pending = null;
        if (token !== renderToken) return;
        if (myOp !== linkOp) return;
        say(humanWriteError(error, { failed: 'Link non creato. Riprova più tardi: non ne verrà creato un secondo.' }), true);
      } finally {
        busy = false;
        button.removeAttribute('disabled');
        button.setAttribute('aria-busy', 'false');
        if (!regenBusy) {
          regenButton.removeAttribute('disabled');
          regenButton.setAttribute('aria-busy', 'false');
        }
      }
    };
    button.addEventListener('click', () => { void send(); });
    box.appendChild(actions);
    box.appendChild(ready);
    box.appendChild(line);
    box.__share = send;
    // backlog:bf1bc20a: «Crea un nuovo link» when the live link is lost
    // (its token left with the first answer): revokes the old link and mints
    // a fresh one through the quote `regenerate-link` action, so the
    // operator ends with one working link. Inline two-step, never a native
    // dialog: the first press arms, the second press runs, «Annulla» disarms.
    // backlog:78f79b0768ac: a quiet text action, and the armed pair has two
    // weights — the confirm is a bordered button, «Annulla» stays text.
    const regenRow = el('div', 'offer-share-regen-row');
    const regenButton = el('button', 'offer-share-regen', 'Crea un nuovo link');
    regenButton.setAttribute('type', 'button');
    regenButton.setAttribute('data-action', 'offer-share-regenerate');
    const regenCancel = el('button', 'offer-share-regen-cancel', 'Annulla');
    regenCancel.setAttribute('type', 'button');
    regenCancel.setAttribute('data-action', 'offer-share-regenerate-cancel');
    // backlog:2afc9e94b34f: a space between the two buttons, as plain text too.
    const regenGap = el('span', undefined, ' ');
    /** @type {null | {key: string}} */
    let regenPending = null;
    let regenArmed = false;
    let regenBusy = false;
    let regenCancelShown = false;
    function disarmRegen() {
      regenArmed = false;
      regenButton.textContent = 'Crea un nuovo link';
      regenButton.setAttribute('class', 'offer-share-regen');
      regenButton.setAttribute('data-action', 'offer-share-regenerate');
      if (regenCancelShown) {
        regenRow.removeChild(regenGap);
        regenRow.removeChild(regenCancel);
        regenCancelShown = false;
      }
    }
    const runRegen = async () => {
      // Review #995 P2: the other half of the shared guard — a send that
      // is still running keeps this regeneration out.
      if (regenBusy || busy) return;
      regenBusy = true;
      const myOp = ++linkOp;
      // One key per link being minted: a double press mints one link,
      // never two — the same rule as the send above.
      if (regenPending === null) regenPending = { key: submissions.issueKey() };
      regenButton.setAttribute('disabled', 'disabled');
      regenButton.setAttribute('aria-busy', 'true');
      button.setAttribute('disabled', 'disabled');
      button.setAttribute('aria-busy', 'true');
      say('Creo il nuovo link…');
      try {
        const answer = await client.request(
          `/api/modules/quote/records/${encodeURIComponent(quote.id)}/actions/regenerate-link`,
          { method: 'POST', idempotencyKey: regenPending.key, body: JSON.stringify({}) },
        );
        regenPending = null;
        if (token !== renderToken) return;
        if (myOp !== linkOp) return;
        const result = answer?.result ?? answer ?? {};
        const fresh = typeof result.token === 'string' && result.token !== '' ? result.token : null;
        const expiresAt = typeof result.share?.expiresAt === 'string' ? result.share.expiresAt : null;
        const url = fresh !== null ? offerShareUrl(spaceOrigin, fresh) : null;
        if (url === null) {
          say('Nuovo link non creato: la risposta è senza link. Riprova più tardi.', true);
          return;
        }
        shareLinks.set(quote.id, { url, expiresAt });
        disarmRegen();
        showLink(url, expiresAt);
        addHistoryRow('Nuovo link creato');
        const copied = await copyText(readyMessage ?? url);
        if (token !== renderToken) return;
        if (myOp !== linkOp) return;
        sayReady('Nuovo link pronto: il vecchio non funziona più.', copied);
      } catch (error) {
        if (token !== renderToken) return;
        if (myOp !== linkOp) return;
        const code = error?.code ?? null;
        const status = typeof error?.status === 'number' ? error.status : 0;
        if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
          regenPending = null;
        }
        // Review #995 P2 (giro 2): a lost contest (409 QUOTE_LINK_CONTEST)
        // means another regeneration won and revoked the bearer behind our
        // cached URL — forget it, so the next send asks for «Crea un nuovo
        // link» instead of painting a dead link. The only failure that may
        // keep the cache is the accepted receipt (QUOTE_LINK_ALREADY_ACCEPTED):
        // that link stays valid. Every other failure is uncertain — the new
        // link may have committed while its answer was lost — so only a
        // fresh token may paint a ready link again.
        disarmRegen();
        if (code === 'QUOTE_LINK_ALREADY_ACCEPTED') {
          say('Il link è già stato accettato: resta come ricevuta e non si può rinnovare.', true);
          return;
        }
        shareLinks.delete(quote.id);
        hideLink();
        say(humanWriteError(error, { failed: 'Nuovo link non creato. Riprova più tardi: non ne verrà creato un secondo.' }), true);
      } finally {
        regenBusy = false;
        regenButton.removeAttribute('disabled');
        regenButton.setAttribute('aria-busy', 'false');
        if (!busy) {
          button.removeAttribute('disabled');
          button.setAttribute('aria-busy', 'false');
        }
      }
    };
    regenButton.addEventListener('click', () => {
      if (regenBusy || busy) return;
      if (!regenArmed) {
        regenArmed = true;
        regenButton.textContent = 'Sì, crea un nuovo link';
        regenButton.setAttribute('class', 'secondary small offer-share-regen-confirm');
        regenButton.setAttribute('data-action', 'offer-share-regenerate-confirm');
        // One message at a time: the question replaces any ready notice.
        say('Il vecchio link smetterà di funzionare. Continuare?');
        regenRow.appendChild(regenGap);
        regenRow.appendChild(regenCancel);
        regenCancelShown = true;
        return;
      }
      void runRegen();
    });
    regenCancel.addEventListener('click', () => {
      disarmRegen();
      say(readyNotice);
    });
    regenRow.appendChild(regenButton);
    box.appendChild(regenRow);
    const known = shareLinks.get(quote.id);
    if (known) {
      showLink(known.url, known.expiresAt);
      readyNotice = 'Link già pronto, da inviare: è lo stesso di prima.';
      say(readyNotice);
    }
    panel.appendChild(box);
  }

  /**
   * One linked quote: stato, totali per periodo, righe e versioni. Periods
   * are never combined: the one-time group paints only when it carries a
   * value, and each recurring group paints with its own period, mirroring
   * the quote screen's `Totali per periodo commerciale`.
   * @param {any} quote @param {number} token @param {{hideOpen?: boolean, offerId?: string}} [options]
   */
  async function paintQuote(quote, token, options = {}) {
    const panel = el('div', 'offer-quote');
    panel.setAttribute('data-quote', quote.id);
    const totals = parseTotals(quote.totalsJson);
    const head = el('div', 'offer-quote-head');
    head.appendChild(el('span', `quote-status quote-status-${quote.status}`, quoteStatusLabel(quote.status)));
    head.appendChild(el('h4', 'offer-quote-total', quoteTotalSummary(totals, quote.currency)));
    // backlog:ea616e16ebac: the quotes head already opens this quote with
    // the main action, so the card paints no second «Apri il preventivo»
    // for the same page. Other cards keep theirs: every quote stays
    // reachable exactly once.
    if (options.hideOpen !== true) {
      const link = el('a', 'offer-quote-open', 'Apri il preventivo');
      link.setAttribute('href', offerQuoteHref(options.offerId, quote.id));
      head.appendChild(link);
    }
    panel.appendChild(head);
    // backlog:7fa422415232: only an approved quote has a version to share —
    // the server refuses the action on any other state with 409.
    if (quote.status === 'approved' && typeof quote.id === 'string' && quote.id !== '') {
      paintShareBox(panel, quote, token);
    }

    let lines = [];
    let versions = [];
    let partial = false;
    try {
      const [fetchedLines, fetchedVersions] = await Promise.all([
        fetchLinked('quote-line', 'quoteId', quote.id),
        fetchLinked('quote-version', 'quoteId', quote.id),
      ]);
      lines = fetchedLines.rows
        .filter((line) => line?.removed === false)
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      versions = fetchedVersions.rows
        .sort((a, b) => (b.versionNumber ?? 0) - (a.versionNumber ?? 0));
      partial = fetchedLines.truncated || fetchedVersions.truncated;
    } catch (error) {
      logReadFailure('lines-versions', error);
      panel.appendChild(el('p', 'field-error', 'Righe e versioni non leggibili. Riprova più tardi.'));
      return panel;
    }
    if (token !== renderToken) return panel;

    if (partial) {
      panel.appendChild(el('p', 'muted', `Mostro solo i primi ${LIST_LIMIT} elementi per elenco.`));
    }
    if (lines.length === 0) panel.appendChild(el('p', 'empty', 'Ancora nessuna voce in questo preventivo.'));
    for (const line of lines) {
      // Package, quantity, a discount only when one applies, amount on the
      // right: SKU and offer revision stay in the records.
      const row = el('p', 'quote-line');
      const discount = (line.discountBps ?? 0) > 0
        ? ` · sconto ${((line.discountBps ?? 0) / 100).toFixed(2).replace('.', ',')}%`
        : '';
      row.appendChild(el('span', 'quote-line-name', String(line.offerName ?? '—')));
      row.appendChild(el('span', 'quote-line-meta', `Quantità ${line.quantity ?? '—'}${discount}`));
      row.appendChild(el('span', 'quote-line-amount', money(line.netAmountCents, quote.currency)));
      panel.appendChild(row);
    }
    if (versions.length === 0) panel.appendChild(el('p', 'quote-version quote-version-empty', 'Ancora nessuna versione: nasce quando il preventivo va in approvazione.'));
    for (const version of versions) {
      const versionTotals = parseTotals(version.totalsJson);
      const policy = policyTag(version);
      panel.appendChild(el('p', 'quote-version',
        `Versione ${version.versionNumber ?? '—'} · ${policyDecisionLabel(version.policyDecision)}${policy ? ` · ${policy}` : ''} · ${quoteTotalSummary(versionTotals, version.currency ?? quote.currency)}`));
    }
    return panel;
  }

  return { renderOfferDetail };
}

/** Server-generated totals; malformed data degrades to empty, never throws. */
function parseTotals(text) {
  let totals = {};
  try {
    totals = typeof text === 'string' && text !== '' ? (JSON.parse(text) ?? {}) : {};
  } catch {
    totals = {};
  }
  return {
    oneTimeTotal: totals.oneTimeTotal ?? null,
    recurringTotals: Array.isArray(totals.recurringTotals) ? totals.recurringTotals : [],
  };
}

/**
 * A totals group carries a value only when its net is a nonzero integer:
 * the server always persists a zero-valued one-time group, even for
 * subscription-only quotes, so truthiness alone would paint `0 €`.
 */
function groupHasValue(group) {
  return Number.isSafeInteger(group?.netAmountCents) && group.netAmountCents !== 0;
}

/**
 * Header summary of a linked quote: the one-time group only when it carries
 * a value, then each valued recurring group with its own period. Periods
 * are never summed; with no valued group the header stays an em dash.
 */
function quoteTotalSummary(totals, currency) {
  const parts = [];
  if (groupHasValue(totals.oneTimeTotal)) {
    parts.push(`una tantum ${formatAmount(totals.oneTimeTotal.netAmountCents, currency)}`);
  }
  for (const group of totals.recurringTotals) {
    if (!groupHasValue(group)) continue;
    parts.push(`${formatAmount(group.netAmountCents, currency)} ogni ${group.intervalCount} ${periodLabel(group.intervalCount, group.interval)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : '—';
}

/**
 * Backlog 8dc6d4a456e1: the frozen version names the discount policy that
 * decided it, never nothing. backlog:bfc070243427: the name reads as words
 * (`discountRuleLabel`), never the raw `name@version` id.
 */
function policyTag(version) {
  return typeof version?.policy === 'string' && version.policy !== '' && Number.isSafeInteger(version?.policyVersion)
    ? discountRuleLabel(version.policy, version.policyVersion)
    : null;
}
