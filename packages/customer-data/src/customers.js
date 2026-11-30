// @ts-check

import { ValidationError } from '../../core/index.js';
import { MESSAGE_NO_TEXT, messagePreview } from '../../core/message-preview.js';
import { isNotificationMessage, teamCorrespondents, teamWroteTo } from '../../core/sender-kind.js';
import { CHANNEL_SYSTEMS } from './sender.js';
import { companyDisplayName, contactDisplayName, shownCompanyOf } from './display-name.js';

/**
 * **The customer list (BO-F1-05): one page of customers, server-side.**
 *
 * Rows are the host records the application already owns (`contact` joined to
 * its `company`), enriched from the same reads the scheda uses — channel
 * identities beside the record (`external-identity`), signed-business
 * evidence (orders, contracts, subscriptions), open opportunities, open work
 * tasks, the latest message or call, and budget signals the intelligence
 * package stored. It creates nothing: no master customer row, no copy, no
 * new table.
 *
 * Two layers, like the card (`card.js`): the pure shaping below (provable
 * without a database) and the batched reads in `operations.js`
 * (`listCustomerRecords`), which stays the only place that touches storage.
 */

export const CUSTOMER_LIST_CONTRACT = 1;

/** Display bound of one scan: contacts and companies are display reads. */
export const CUSTOMER_SCAN_LIMIT = 500;

/**
 * The ceiling of the search scan (backlog:d128847d21fc): rows read across
 * contacts and companies together when a text search must reach past
 * CUSTOMER_SCAN_LIMIT. A fixed bound, never the whole table — the web runs
 * on a small instance and the list read is already the slow one. Past it
 * the answer stays complete:false.
 */
export const CUSTOMER_SEARCH_SCAN_LIMIT = 5000;

/**
 * Rows of the shared search ceiling reserved for companies
 * (backlog:7d82fd84, review #678 giro-2 P3): contacts are scanned up to the
 * ceiling minus this reserve, companies up to the reserve, so a contact
 * scan that fills its budget never starves the company scan. Past either
 * bound the answer stays complete:false.
 */
export const CUSTOMER_SEARCH_COMPANY_RESERVE = 1000;

/**
 * Rows of the bounded identity scan behind a phone search (backlog:7d82fd84):
 * a digit-only query also scans the held identities for the digit
 * substring, so a phone held beside a customer past the subject scans is
 * still found. A fixed bound, never the whole table; past it the answer
 * stays complete:false. A full number (7 or more digits) is also looked up
 * by exact identity key, complete by construction.
 */
export const CUSTOMER_IDENTITY_SCAN_LIMIT = 1000;

/**
 * Bound of the last-contact preview in a list row (prototype "04 Clienti":
 * the Ultimo contatto cell shows the channel mark plus a short message
 * excerpt, never the full body). Single-line: newlines collapse to spaces.
 */
export const LAST_CONTACT_PREVIEW_CHARS = 140;

/**
 * Short single-line excerpt of the latest message for the list row, read
 * like a mail client (Dan 10/11): «Oggetto — estratto pulito» for an email
 * with a stored subject, the cleaned excerpt otherwise — no URLs, HTML
 * residue, hidden preheaders or service lines (core `messagePreview`). A
 * body that cleans to nothing falls back to the subject. Calls carry no
 * text, so a latest call (or no activity) previews as null — the view
 * renders the channel and the date alone, never an invented excerpt.
 * @param {unknown} value the latest message body, if any
 * @param {unknown} [subject] the latest message's mail subject, if any
 */
export function previewLastContactText(value, subject = null) {
  const preview = messagePreview(typeof value === 'string' ? value : null, {
    subject: typeof subject === 'string' ? subject : null,
    max: LAST_CONTACT_PREVIEW_CHARS,
  });
  return preview === '' ? null : preview;
}

/**
 * Whether a latest-contact activity reads as a message for the no-text
 * fallback (backlog:1740985ba18c review). The isMessage flag operations.js
 * threads is authoritative; without it (legacy or direct readers, pre-flag
 * shape) the content decides — a body (even an empty one), a subject or an
 * attachment reads as a message, while neither reads like a call, which
 * carries no text — so no excerpt is ever invented for a call.
 * @param {any} entry the activityBySubject entry, if any
 */
export function isMessageActivity(entry) {
  if (entry == null || entry.isMessage === false) return false;
  if (entry.isMessage === true || entry.hasAttachment === true) return true;
  return entry.text != null || entry.subject != null;
}

/** Server page sizes from the approved prototype ("04 Clienti"). */
export const CUSTOMER_PAGE_SIZES = Object.freeze([10, 25, 50]);

/** Channels a customer row can carry: the sender vocabulary, reused. */
export const CUSTOMER_CHANNELS = Object.freeze([...CHANNEL_SYSTEMS]);

/**
 * Identity systems whose held id is a phone number. The subset mirrors the
 * card's `PHONE_SYSTEMS` (packages/customer-hub/src/card.js), which stays
 * the only dialability verdict: the list shows the held identity, never a
 * "callable" claim — that verdict is the scheda's, with its E.164 rule.
 */
export const PHONE_BEARING_SYSTEMS = Object.freeze(['whatsapp', 'sms', 'voice', 'phone', 'tel', 'mobile']);

/**
 * Quick views as saved queries. Each view is a filter descriptor over the
 * same query grammar the endpoint parses — saving a view stores the query,
 * never a row snapshot, so a view re-reads current records on every open.
 * The two derived views (`ricontattare-oggi`, `rinnovi-30-giorni`) need the
 * work and contracts packages: without them the view answers "not available"
 * with its reason, never a list that silently omits customers.
 */
/**
 * View order follows the approved prototype ("04 Clienti", checklist C10):
 * Tutti, Da ricontattare oggi, Nuovi lead, Clienti attivi, Rinnovi entro
 * 30 giorni. The list view renders the server order as sent, so the
 * canonical order lives here, not in the view.
 */
export const CUSTOMER_VIEWS = Object.freeze([
  { id: 'tutti', label: 'Tutti', filters: Object.freeze({}) },
  { id: 'ricontattare-oggi', label: 'Da ricontattare oggi', filters: Object.freeze({ ricontattareOggi: true }) },
  { id: 'nuovi-lead', label: 'Nuovi lead', filters: Object.freeze({ stato: 'contatto' }) },
  { id: 'clienti-attivi', label: 'Clienti attivi', filters: Object.freeze({ stato: 'cliente' }) },
  { id: 'rinnovi-30-giorni', label: 'Rinnovi entro 30 giorni', filters: Object.freeze({ rinnoviGiorni: 30 }) },
  // «Da leggere» (backlog:9e003582): only customers with unread inbound
  // messages, most recent unread first. A saved query like the rest: no row
  // snapshot, so it re-reads current records on every open. Rows without
  // read state (no member, no watermark table) carry unreadCount null and
  // never match — the view reads empty, never everybody.
  { id: 'da-leggere', label: 'Da leggere', filters: Object.freeze({ daLeggere: true }) },
  // «Da rispondere» (backlog:c2bf6b206d96, pilot MVP): customers with a
  // conversation whose last message is a person's, never answered after —
  // notifications (core/sender-kind.js) never wait. Newest waiting first.
  { id: 'da-rispondere', label: 'Da rispondere', filters: Object.freeze({ daRispondere: true }) },
  // «Archiviati» (voce 91c92940274c): i contatti archiviati spariscono da
  // viste e conteggi e si ritrovano solo qui. Mai gli eliminati.
  { id: 'archiviati', label: 'Archiviati', filters: Object.freeze({ archiviati: true }) },
]);

/**
 * The conversations of one customer waiting for the team (backlog:c2bf6b206d96):
 * one per thread (its conversation, else its channel), the thread waits
 * when its latest message is inbound from a person — not a notification by
 * the kernel sender rule — and the thread is not closed. Pure: the caller
 * hands every message row of the customer it already read (exact reads, no
 * display bound), so the count never stops at a page.
 * @param {Array<any>} messages the customer's interaction-message rows
 * @param {Array<any>} [conversations] the customer's conversation rows (closed state, labels)
 * @param {{ ownAddresses?: Iterable<unknown>, correspondents?: { conversations: Set<string>, addresses: Set<string> } }} [context]
 *   the space's own mailboxes (mail from them never waits) and who the team
 *   ever wrote to across the scan (`teamCorrespondents`; this customer's
 *   messages when absent)
 * @returns {{ count: number, lastAt: string | null, text: string | null, subject: string | null, channel: string | null }}
 */
export function awaitingReplyFor(messages, conversations = [], { ownAddresses = [], correspondents: scanned = null } = {}) {
  const byConversation = new Map();
  for (const row of Array.isArray(conversations) ? conversations : []) {
    if (row?.id !== undefined && row?.id !== null) byConversation.set(String(row.id), row);
  }
  const latest = new Map();
  for (const row of Array.isArray(messages) ? messages : []) {
    if (!row || row.entry === 'call') continue;
    const time = Date.parse(String(row.occurredAt ?? ''));
    if (!Number.isFinite(time)) continue;
    const thread = row.conversationId !== undefined && row.conversationId !== null && row.conversationId !== ''
      ? `c:${row.conversationId}` : `ch:${String(row.channel ?? '')}`;
    const seen = latest.get(thread);
    if (!seen || time > seen.time) latest.set(thread, { time, row });
  }
  // Mass-mail footers count only for a sender the team never wrote to
  // (backlog:bab63e32acdb) — per sender, never per customer (review Muse #821).
  const correspondents = scanned ?? teamCorrespondents(Array.isArray(messages) ? messages : []);
  let count = 0;
  let newest = null;
  for (const { time, row } of latest.values()) {
    if (row.direction !== 'inbound') continue;
    const conversation = row.conversationId != null ? byConversation.get(String(row.conversationId)) ?? null : null;
    if (conversation?.status === 'closed') continue;
    const message = { ...row, remoteHandle: row.remoteHandle ?? conversation?.remoteHandle ?? null };
    if (isNotificationMessage(message, {
      labels: [conversation?.subjectLabel], ownAddresses, weWrote: teamWroteTo(correspondents, message),
    })) continue;
    count += 1;
    if (newest === null || time > newest.time) newest = { time, row };
  }
  return {
    count,
    lastAt: newest === null ? null : String(newest.row.occurredAt),
    text: newest === null || typeof newest.row.body !== 'string' ? null : newest.row.body,
    subject: newest === null || typeof newest.row.mailSubject !== 'string' ? null : newest.row.mailSubject,
    channel: newest === null ? null : (newest.row.channel ?? null),
  };
}

/** Sort orders from the approved prototype ("04 Clienti"). */
export const CUSTOMER_SORTS = Object.freeze([
  { id: 'recent', label: 'Ultimo contatto' },
  { id: 'name', label: 'Nome A–Z' },
  { id: 'value', label: 'Valore offerta' },
  { id: 'status', label: 'Stato' },
  { id: 'fit', label: 'Punteggio' },
]);

/** Prototype status order for the Stato sort. */
export const CUSTOMER_STATUS_ORDER = Object.freeze(['cliente', 'contatto']);

/**
 * Configurable columns. `cliente` is always visible; `budget` is the AI
 * column: it renders only from stored budget signals with their source, and
 * stays off (not broken) when the intelligence package has none.
 */
export const CUSTOMER_COLUMNS = Object.freeze([
  { id: 'cliente', label: 'Cliente', always: true, ai: false },
  { id: 'canali', label: 'Canali', always: false, ai: false, def: true },
  { id: 'stato', label: 'Stato', always: false, ai: false, def: true },
  { id: 'ultimo', label: 'Ultimo contatto', always: false, ai: false, def: true },
  { id: 'prossimo', label: 'Prossimo passo', always: false, ai: false, def: true },
  { id: 'calendario', label: 'Calendario', always: false, ai: false, def: true },
  { id: 'email', label: 'Email', always: false, ai: false, def: false },
  { id: 'telefono', label: 'Telefono', always: false, ai: false, def: false },
  { id: 'offerta', label: 'Valore offerta', always: false, ai: false, def: false },
  { id: 'budget', label: 'Budget dichiarato', always: false, ai: true, def: false },
  { id: 'punteggio', label: 'Punteggio', always: false, ai: true, def: false },
]);

/**
 * Strict query parsing for the list read. Everything refused is refused with
 * a 400 rather than a silent default: a page the caller did not ask for is
 * the same false-completeness bug the strict collection filter guards.
 * @param {any} input
 */
export function parseCustomerListQuery(input = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const text = (value, field, max) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string') throw new ValidationError(`customer list query: ${field} must be a string`, { field });
    if (value.length > max) throw new ValidationError(`customer list query: ${field} must be at most ${max} characters`, { field });
    return value;
  };
  const q = text(source.q, 'q', 200);
  const canale = source.canale === undefined || source.canale === null || source.canale === ''
    ? 'all'
    : String(source.canale).toLowerCase();
  if (canale !== 'all' && !CUSTOMER_CHANNELS.includes(/** @type {any} */ (canale))) {
    throw new ValidationError(`customer list query: unknown channel ${String(source.canale)}`, { field: 'canale' });
  }
  const stato = source.stato === undefined || source.stato === null || source.stato === '' ? 'all' : String(source.stato).toLowerCase();
  if (stato !== 'all' && stato !== 'cliente' && stato !== 'contatto') {
    throw new ValidationError('customer list query: stato must be cliente or contatto', { field: 'stato' });
  }
  const sort = source.sort === undefined || source.sort === null || source.sort === '' ? 'recent' : String(source.sort);
  if (!CUSTOMER_SORTS.some((entry) => entry.id === sort)) {
    throw new ValidationError(`customer list query: unknown sort ${sort}`, { field: 'sort' });
  }
  const vista = source.vista === undefined || source.vista === null || source.vista === '' ? 'tutti' : String(source.vista);
  const view = CUSTOMER_VIEWS.find((entry) => entry.id === vista);
  if (!view) throw new ValidationError(`customer list query: unknown view ${vista}`, { field: 'vista' });
  const pageSizeRaw = source.pageSize === undefined || source.pageSize === null || source.pageSize === '' ? 10 : Number(source.pageSize);
  if (!CUSTOMER_PAGE_SIZES.includes(/** @type {any} */ (pageSizeRaw))) {
    throw new ValidationError('customer list query: pageSize must be 10, 25 or 50', { field: 'pageSize' });
  }
  const pageRaw = source.page === undefined || source.page === null || source.page === '' ? 1 : Number(source.page);
  if (!Number.isInteger(pageRaw) || pageRaw < 1) {
    throw new ValidationError('customer list query: page must be a positive integer', { field: 'page' });
  }
  const spaceId = text(source.spaceId, 'spaceId', 200);
  // Custom-field filter (backlog:434cc39a): one space-wide field key plus an
  // optional value needle. Syntax-checked here; the field must exist or the
  // read refuses CUSTOM_FIELD_UNKNOWN in operations.js — a filter over an
  // unknown field would answer an exact-looking empty page.
  const campoRaw = text(source.campo, 'campo', 40);
  const campo = campoRaw === undefined ? undefined : campoRaw.toLowerCase();
  if (campo !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(campo)) {
    throw new ValidationError('customer list query: campo must be a field key slug', { field: 'campo' });
  }
  const valore = text(source.valore, 'valore', 200);
  return Object.freeze({
    q, canale, stato, sort, vista, view,
    page: pageRaw, pageSize: pageSizeRaw, spaceId,
    campo, valore,
  });
}

/**
 * Channel words in a search string act as a channel filter (the prototype's
 * "clienti di Milano su WhatsApp" behavior): deterministic, no LLM needed.
 * @param {string} q
 */
export function channelWordsIn(q) {
  const words = String(q ?? '').toLowerCase().split(/[^a-zà-öø-ÿ]+/i).filter((word) => word !== '');
  const names = {
    whatsapp: 'whatsapp', wa: 'whatsapp', instagram: 'instagram', ig: 'instagram',
    facebook: 'facebook', messenger: 'facebook', fb: 'facebook', tiktok: 'tiktok', tik: 'tiktok',
    email: 'email', mail: 'email', gmail: 'email', telefono: 'phone', phone: 'phone', tel: 'phone',
    sms: 'sms', voce: 'voice',
  };
  const hit = new Set();
  for (const word of words) {
    const channel = names[word];
    if (channel) hit.add(channel);
  }
  return [...hit];
}

/**
 * Glue words of the supported natural-language grammar ("clienti di Milano
 * su WhatsApp"): they join the place to the channel and carry no search
 * meaning, so they leave the text needle like the channel words do.
 */
const NL_GLUE_WORDS = Object.freeze(new Set(['di', 'su']));

/**
 * Search text folded for matching (backlog:d128847d21fc): lowercase and
 * without accents, so «Josè», «JOSE» and «jose» are one word.
 * @param {unknown} value
 */
export function foldSearchText(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '');
}

/** The folded words of a text: letters and digits, every other mark splits. @param {unknown} value */
function searchWords(value) {
  return foldSearchText(value).split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');
}

/**
 * The text needle of a search (backlog:d128847d21fc): the folded words of
 * `q` minus the channel words (they filter by channel) and the glue words
 * of the phrase grammar. Empty when only channel or glue words were typed.
 * @param {unknown} q
 */
export function searchNeedle(q) {
  const text = String(q ?? '');
  if (text.trim() === '') return [];
  const channelWordSet = new Set(channelWordsIn(text).flatMap((channel) => [channel, ...channelAliases(channel)]));
  return searchWords(text.replace(/^(chi è di|chi e di|clienti di|clienti)\s+/i, ''))
    .filter((word) => !channelWordSet.has(word) && !NL_GLUE_WORDS.has(word));
}

/** The shortest needle word that may match inside a word, not only at its start. */
export const SEARCH_INFIX_MIN_CHARS = 4;

/**
 * Digits in a query name a phone number, not words (backlog:7d82fd84,
 * review #678 giro-2 P3): the numeric words joined match as one substring
 * of the digits of a held phone, so «333» finds «+39333123456» while «ada»
 * still never matches inside «Canada». Below the floor digits read as
 * words instead (backlog:f6b9d189: «40» finds «Prova verifica 40
 * NoteInvio»), still never on the held phone, so a one- or two-digit query
 * does not match every phone on the page.
 */
export const PHONE_SEARCH_MIN_DIGITS = 3;

/**
 * How a customer's searchable parts match the needle (backlog:d128847d21fc,
 * review #678): 0 when every needle word starts some word of the parts, 1
 * when every needle word matches but some only inside a word, -1 when one
 * does not match. A word of at least SEARCH_INFIX_MIN_CHARS letters may sit
 * inside a word («ovanni» finds «Giovanni», «xample» an «example» mailbox);
 * a shorter one only at the start, so «ada» finds «Ada Rossi» but not
 * «Canada». Case and accents never matter. Digits in the needle are also a
 * phone search (backlog:7d82fd84): the numeric words joined match inside
 * the digits of a held phone («333» finds «+39333123456»), ranked 1.
 * @param {Array<unknown>} parts name, email, company, phone
 * @param {Array<string>} needle from searchNeedle
 * @param {unknown} phone the phone-designated value (the held phone beside
 *   the row), or nothing when the caller has no phone: the digit rule below
 *   reads ONLY this value, never name/email/company digits, so «333» never
 *   matches «user333@example.com» (review agent-crm#707: digit-substring
 *   false positives).
 */
export function searchRank(parts, needle, phone = '') {
  if (!Array.isArray(needle) || needle.length === 0) return 0;
  // Single digit path (review agent-crm#707 giro-2 P1): a needle of ONLY
  // digits names a phone, never words — judged below against the digits
  // of the HELD phone with the PHONE_SEARCH_MIN_DIGITS floor. The
  // first-pass words also exclude the held phone value itself, so no
  // digit word ever matches the phone by word start (one source of truth).
  const phoneValue = typeof phone === 'string' ? phone : String(phone ?? '');
  const textWords = parts
    .filter((part) => typeof part === 'string' && part !== '' && part !== phoneValue)
    .flatMap(searchWords);
  const numeric = needle.filter((word) => /^[0-9]+$/.test(word));
  const text = needle.filter((word) => !/^[0-9]+$/.test(word));
  if (numeric.length === 0) {
    let rank = 0;
    for (const wanted of text) {
      if (textWords.some((word) => word.startsWith(wanted))) continue;
      if (wanted.length >= SEARCH_INFIX_MIN_CHARS && textWords.some((word) => word.includes(wanted))) {
        rank = 1;
        continue;
      }
      return -1;
    }
    return rank;
  }
  // A pure-digit needle names ONLY a phone (review agent-crm#707 giro-2
  // P1): «39» must not match every Italian phone by word start, and «333»
  // must not match «333 Studio» or «333@example.com» — digits read ONLY
  // the held phone, with the floor. Mixed needles (text plus digits, like
  // «verifica 07/11») still match their digit words by word start below.
  if (text.length === 0) {
    const digits = numeric.join('');
    if (digits.length >= PHONE_SEARCH_MIN_DIGITS
      && phoneDigitsOf(phoneValue).includes(digits)) {
      return 1;
    }
    // backlog:f6b9d189 (owner 20/11: «40» must find «Prova verifica 40
    // NoteInvio»): below the phone floor digits are words, not a number —
    // judge them by word start on the shown text (never on the held phone,
    // so «39» still matches no Italian phone, review agent-crm#707).
    if (digits.length > 0 && digits.length < PHONE_SEARCH_MIN_DIGITS) {
      let rank = 0;
      for (const wanted of numeric) {
        if (textWords.some((word) => word.startsWith(wanted))) continue;
        if (wanted.length >= SEARCH_INFIX_MIN_CHARS && textWords.some((word) => word.includes(wanted))) {
          rank = 1;
          continue;
        }
        return -1;
      }
      return rank;
    }
    return -1;
  }
  // A mixed needle (text plus digits, like «verifica 07/11») first tries
  // the word rules on every word, digits included, against the non-phone
  // words — so date fragments still find the row by word start.
  {
    let rank = 0;
    let failed = false;
    for (const wanted of needle) {
      if (textWords.some((word) => word.startsWith(wanted))) continue;
      if (wanted.length >= SEARCH_INFIX_MIN_CHARS && textWords.some((word) => word.includes(wanted))) {
        rank = 1;
        continue;
      }
      failed = true;
      break;
    }
    if (!failed) return rank;
  }
  // Otherwise the needle is also a phone search (backlog:7d82fd84): every
  // non-numeric word must still match by the word rules above, and the
  // joined digits must sit inside the digits of the HELD phone, so
  // «Ada 333» finds Ada Rossi by her phone. Ranked like an infix match,
  // never a word start. Below the digit floor or without a held phone
  // holding the digits, it matches nothing.
  const digits = numeric.join('');
  const textOk = text.every((wanted) => textWords.some((word) => word.startsWith(wanted))
    || (wanted.length >= SEARCH_INFIX_MIN_CHARS && textWords.some((word) => word.includes(wanted))));
  if (textOk && digits.length >= PHONE_SEARCH_MIN_DIGITS
    && phoneDigitsOf(phoneValue).includes(digits)) {
    return 1;
  }
  return -1;
}

/** The digits of a value, for the phone-substring rule. @param {unknown} value */
export function phoneDigitsOf(value) {
  return String(value ?? '').replace(/[^0-9]/g, '');
}

/**
 * Whether a customer's searchable parts match the needle (see searchRank).
 * @param {Array<unknown>} parts name, email, company, phone
 * @param {Array<string>} needle from searchNeedle
 * @param {unknown} phone the phone-designated value (see searchRank)
 */
export function matchesSearch(parts, needle, phone = '') {
  return searchRank(parts, needle, phone) >= 0;
}

/** The searchable parts of a shaped list row: name, email, company, phone. @param {any} row */
function searchPartsOf(row) {
  return [row?.name, row?.email, row?.company?.name, row?.phone?.value];
}

/**
 * Whether a digit word visibly sits in a shown field (backlog:f6b9d189
 * review #985 P2): the same word-start/infix rule `searchRank` uses for
 * mixed needles, so «07» in «Ada 07» keeps the row. Never used for a
 * pure-digit needle, which names ONLY the held phone.
 * @param {unknown} value the field text
 * @param {string} word one folded digit word of the needle
 */
function digitWordHitInField(value, word) {
  const words = searchWords(value);
  if (words.some((candidate) => candidate.startsWith(word))) return true;
  return word.length >= SEARCH_INFIX_MIN_CHARS && words.some((candidate) => candidate.includes(word));
}

/**
 * Which fields of a shaped list row explain a text match (backlog:f6b9d189:
 * the appointment form's «anna» listed Massimiliano Magrini with no visible
 * reason — the match sat on a field the form never shows). A subset of
 * `['name', 'email', 'company', 'phone']`, frozen, in that order; empty when
 * the needle carries no text (a channel-only query matches on the channel,
 * never on a visible field). Every text word keeps the `searchRank` word
 * rule and blames each field it sits in, so a word the row matches globally
 * (even on another field than its siblings, like «Ada» on the name and
 * «rossi» on the email) is always blamed on at least one field; the joined
 * digits keep the held-phone rule with its floor, and the digit words of a
 * mixed needle also blame the shown fields they visibly sit in (review
 * #985 P2). Pure, so the endpoint and the admin panel share it.
 * @param {any} row a shaped list row
 * @param {unknown} q the raw `q` query text
 */
export function searchMatchFields(row, q) {
  const needle = searchNeedle(q ?? '');
  if (needle.length === 0) return Object.freeze([]);
  const phoneValue = typeof row?.phone?.value === 'string' ? row.phone.value : '';
  const text = needle.filter((word) => !/^[0-9]+$/.test(word));
  const numericWords = needle.filter((word) => /^[0-9]+$/.test(word));
  const digits = numericWords.join('');
  // Digit words of a mixed needle also read the shown fields by the word
  // rules above (review #985 P2: «pizzeria 07» lists «Ada 07» of «Pizzeria»
  // through the mixed branch of searchRank, so «07» must blame the name or
  // the row is dropped as company-only). A pure-digit needle at or above
  // the phone floor still names ONLY the held phone below, never the shown
  // fields; below the floor it reads the shown words (backlog:f6b9d189).
  const digitWords = text.length > 0 ? needle.filter((word) => /^[0-9]+$/.test(word)) : [];
  const hits = [];
  if (text.length > 0) {
    const fields = [
      ['name', row?.name],
      ['email', row?.email],
      ['company', row?.company?.name],
    ];
    for (const [key, value] of fields) {
      if (typeof value !== 'string' || value === '') continue;
      if (text.some((word) => searchRank([value], [word], '') >= 0)
        || digitWords.some((word) => digitWordHitInField(value, word))) hits.push(key);
    }
  }
  // backlog:f6b9d189 (owner 20/11 «40»): the same short-digit fallback
  // searchRank applies above — blame the shown fields the digits visibly sit
  // in, so the picker can keep the row with its motive.
  if (text.length === 0 && digits !== '' && digits.length < PHONE_SEARCH_MIN_DIGITS) {
    const fields = [
      ['name', row?.name],
      ['email', row?.email],
      ['company', row?.company?.name],
    ];
    for (const [key, value] of fields) {
      if (typeof value !== 'string' || value === '') continue;
      if (numericWords.some((word) => digitWordHitInField(value, word))) hits.push(key);
    }
  }
  if (digits !== '' && digits.length >= PHONE_SEARCH_MIN_DIGITS
    && phoneDigitsOf(phoneValue).includes(digits)) {
    hits.push('phone');
  }
  return Object.freeze(hits);
}

/** All the words (canonical + aliases) that name one channel. */
function channelAliases(channel) {
  return {
    whatsapp: ['wa'], instagram: ['ig'], facebook: ['messenger', 'fb'],
    tiktok: ['tik'], email: ['mail', 'gmail'], phone: ['telefono', 'tel'],
    sms: [], voice: ['voce'],
  }[channel] ?? [];
}

/**
 * The saved-query semantic of one view: which extra predicates a view adds
 * on top of the explicit filters. Pure, so the endpoint and its tests share
 * it with the admin panel, which renders the same five views.
 * @param {{id: string}} view
 */
export function viewFilters(view) {
  return { ...(view?.filters ?? {}) };
}

/**
 * Voce 91c92940274c: un contatto eliminato non si mostra in nessuna vista
 * — né in Tutti né in Archiviati. La riga resta per audit e sync (la
 * lettura `get` la vede ancora), ma la lista non la dipinge mai. Unica
 * fonte in memoria per questa regola: la usano il filtro di ogni vista e
 * il test a tabella che tiene ogni caso dei due giri di review.
 * @param {{deletedAt?: unknown}} row a shaped customer row
 */
export function isDeletedCustomerRow(row) {
  return row?.deletedAt != null;
}

/**
 * The row-matching stage of the list query, without sorting or pagination.
 * Pure, so the endpoint reuses it for the per-view pill counts: a pill count
 * is the same predicate the page itself applies, with that view's filters.
 * @param {Array<any>} rows shaped rows
 * @param {ReturnType<typeof parseCustomerListQuery>} query explicit filters (q, canale, stato)
 * @param {{id: string}} view the view whose extra predicates apply
 * @param {string} [todayIso] YYYY-MM-DD for the ricontattare-oggi view (injectable for tests)
 */
export function filterCustomerRows(rows, query, view, todayIso) {
  const all = Array.isArray(rows) ? rows : [];
  const viewExtra = viewFilters(view);
  // A view's rule combines with the explicit filters (AND, backlog:0dd85ba9):
  // a view that names a stato never shows the other one, even when the
  // Stato filter asks for it — then the combination matches nothing, so the
  // pill counts zero and the page stays empty instead of listing Contatti
  // under «Clienti attivi».
  const viewStatus = viewExtra.stato ?? 'all';
  const statusConflict = viewStatus !== 'all' && query.stato !== 'all' && query.stato !== viewStatus;
  const wantedStatus = viewStatus !== 'all' ? viewStatus : query.stato;
  const channelHits = query.q ? channelWordsIn(query.q) : [];
  // Channel words filter by channel AND are removed from the text: unlike the
  // prototype (which ignored the remaining words once a channel hit), "marco
  // whatsapp" must not match every WhatsApp customer. The remaining words
  // match by word start (backlog:d128847d21fc), never as one glued phrase.
  const textNeedle = searchNeedle(query.q ?? '');

  const today = typeof todayIso === 'string' && todayIso !== '' ? todayIso : new Date().toISOString().slice(0, 10);
  const needle = typeof query.valore === 'string' && query.valore !== ''
    ? query.valore.toLowerCase() : null;
  const filtered = all.filter((row) => {
    if (statusConflict) return false;
    if (wantedStatus !== 'all' && row?.status?.value !== wantedStatus) return false;
    if (query.campo !== undefined) {
      const entry = (row?.customFields ?? []).find((field) => field?.key === query.campo) ?? null;
      if (entry === null || entry.value === null || entry.value === undefined) return false;
      if (needle !== null && !String(entry.value).toLowerCase().includes(needle)) return false;
    }
    if (query.canale !== 'all' && !(row?.channels ?? []).includes(query.canale)) return false;
    if (channelHits.length > 0 && !channelHits.some((channel) => (row?.channels ?? []).includes(channel))) return false;
    if (textNeedle.length > 0 && !matchesSearch(searchPartsOf(row), textNeedle, row?.phone?.value)) return false;
    if (viewExtra.ricontattareOggi === true && row?.nextStep?.dueAt?.slice(0, 10) !== today && !(row?.nextStep?.overdue === true)) return false;
    if (typeof viewExtra.rinnoviGiorni === 'number' && !(row?.renewalWithinDays === true)) return false;
    // «Da leggere»: only rows with unread inbound messages. A null
    // unreadCount (no member, no watermark table) never matches.
    if (viewExtra.daLeggere === true && !((row?.unreadCount ?? 0) > 0)) return false;
    // «Da rispondere»: only rows with a conversation waiting for the team.
    if (viewExtra.daRispondere === true && !((row?.awaitingReplyCount ?? 0) > 0)) return false;
    // Voce 91c92940274c (review P1 su #1077, giro 2 + giro 1 su 1954bb5d):
    // un'unica fonte per la visibilità di una riga — lo strato SQL
    // (contacts.list/scan escludono deleted_at) e questo strato in memoria
    // applicano la stessa regola, così un percorso che aggira la lista
    // (il top-up da identità telefonica esatta) non fa rientrare le
    // tombstone. Il giro 1 curava solo lo strato SQL: la cura generale è
    // questa, con il test a tabella che tiene ogni caso di entrambi i giri.
    if (isDeletedCustomerRow(row)) return false;
    if (viewExtra.archiviati === true && !row?.archivedAt) return false;
    if (viewExtra.archiviati !== true && row?.archivedAt) return false;
    return true;
  });
  return Object.freeze(filtered);
}

/**
 * Filter, sort and paginate shaped rows in memory. The scan behind `rows`
 * is a bounded display read (see CUSTOMER_SCAN_LIMIT): the answer carries
 * `complete: false` when the bound truncated it, and the total is exact only
 * when `complete` is true.
 * @param {Array<any>} rows shaped rows
 * @param {ReturnType<typeof parseCustomerListQuery>} query
 * @param {string} [todayIso] YYYY-MM-DD for the ricontattare-oggi view (injectable for tests)
 */
export function applyCustomerListQuery(rows, query, todayIso) {
  const filtered = filterCustomerRows(rows, query, query.view, todayIso);

  const byName = (a, b) => String(a?.name ?? '').localeCompare(String(b?.name ?? ''), 'it');
  const lastContactMs = (row) => {
    const time = Date.parse(String(row?.lastContactAt ?? ''));
    return Number.isFinite(time) ? time : -1;
  };
  const lastUnreadMs = (row) => {
    const time = Date.parse(String(row?.lastUnreadAt ?? ''));
    return Number.isFinite(time) ? time : -1;
  };
  const lastAwaitingMs = (row) => {
    const time = Date.parse(String(row?.lastAwaitingAt ?? ''));
    return Number.isFinite(time) ? time : -1;
  };
  const sorted = [...filtered];
  const fitScoreOf = (row) => (row?.fit?.available === true && Number.isFinite(Number(row.fit.value)) ? Number(row.fit.value) : -1);
  if (query.sort === 'name') sorted.sort(byName);
  else if (query.sort === 'value') sorted.sort((a, b) => (Number(b?.offerValueCents ?? 0) - Number(a?.offerValueCents ?? 0)) || byName(a, b));
  else if (query.sort === 'fit') sorted.sort((a, b) => (fitScoreOf(b) - fitScoreOf(a)) || byName(a, b));
  else if (query.sort === 'status') {
    sorted.sort((a, b) => (
      CUSTOMER_STATUS_ORDER.indexOf(a?.status?.value) - CUSTOMER_STATUS_ORDER.indexOf(b?.status?.value)
    ) || byName(a, b));
  } else if (query.view?.id === 'da-leggere') {
    // «Da leggere» recency is the newest unread message, not the newest
    // contact: a customer whose latest event is an outbound reply still sorts
    // by the inbound message nobody read. Nulls (no unread) sort last.
    sorted.sort((a, b) => (lastUnreadMs(b) - lastUnreadMs(a)) || byName(a, b));
  } else if (query.view?.id === 'da-rispondere') {
    // «Da rispondere» recency is the newest message still waiting.
    sorted.sort((a, b) => (lastAwaitingMs(b) - lastAwaitingMs(a)) || byName(a, b));
  } else {
    sorted.sort((a, b) => (lastContactMs(b) - lastContactMs(a)) || byName(a, b));
  }
  // Review #678: with text searched, word-start matches come first; the
  // chosen order holds inside each group (Array#sort is stable).
  const textNeedle = searchNeedle(query.q ?? '');
  if (textNeedle.length > 0) {
    const rankOf = new Map(sorted.map((row) => [row, searchRank(searchPartsOf(row), textNeedle, row?.phone?.value)]));
    sorted.sort((a, b) => rankOf.get(a) - rankOf.get(b));
  }

  const total = sorted.length;
  const pages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(query.page, pages);
  const start = (page - 1) * query.pageSize;
  return Object.freeze({
    items: Object.freeze(sorted.slice(start, start + query.pageSize)),
    total, page, pageSize: query.pageSize, pages,
  });
}

/** @param {any} result */
export function normalizeCustomerFit(result) {
  const reasons = Array.isArray(result?.reasons)
    ? result.reasons.filter((reason) => typeof reason === 'string' && reason.trim() !== '')
    : [];
  const value = result?.value;
  const available = result?.available === true
    && typeof value === 'number' && Number.isFinite(value)
    && value >= 0 && value <= 100 && reasons.length > 0;
  return {
    available,
    value: available ? value : null,
    reasons,
    reason: available ? null : (typeof result?.reason === 'string' ? result.reason : reasons[0] ?? 'punteggio non disponibile'),
  };
}

/**
 * Shape one list row from the host records and the batched reads. Pure: the
 * caller hands over maps keyed by `resource:id`, so this never touches
 * storage and the endpoint stays the only IO edge. The phone is the held
 * phone-bearing identity beside the record (a WhatsApp identity IS a phone
 * number; the contact record carries no phone field) — shown as held, never
 * as a dialability verdict, which stays the scheda's.
 * @param {{contact?: any, company?: any}} subject
 * @param {{identitiesBySubject?: Map<string, Array<any>>, observedChannelsBySubject?: Map<string, Array<string>>, observedComplete?: boolean, statusBySubject?: Map<string, any>, activityBySubject?: Map<string, any>, offerBySubject?: Map<string, any>, taskBySubject?: Map<string, any>, renewalBySubject?: Map<string, boolean>, appointmentBySubject?: Map<string, any>, appointmentsComplete?: boolean, budgetBySubject?: Map<string, any>, fitBySubject?: Map<string, any>, customFieldsBySubject?: Map<string, Array<any>>}} reads
 *   fitBySubject entries name `{ available, value, reasons }` (backlog:e80c6aee42c5):
 *   the contact-fit score against the space's ideal customer, computed on read
 *   and never stored — absent reads as unavailable, never zero.
 *   customFields entries are shaped `{ key, label, type, options, value, updatedAt, updatedBy }`
 *   (backlog:434cc39a): every defined field reads on every row — the list
 *   columns — with a null value when never set.
 *   observedComplete is scan-wide (backlog:826e377c): false when the
 *   message or call scan behind the observed channels was partial or
 *   unreadable — the row then reads channelsComplete:false instead of an
 *   exact union. Absent means exact, so hand-built reads stay honest.
 *   activity entries name `{ occurredAt, channel, text, subject, isMessage,
 *   hasAttachment }`: `text` is the latest message body (a call carries
 *   none, so it stays null there), `subject` its mail subject, `isMessage`
 *   false only for a call, and `hasAttachment` true when the latest message
 *   carried a file (then an empty body previews as 'Allegato', like the Oggi
 *   inbox). The flag is authoritative (see isMessageActivity): without it a
 *   present body, subject or attachment still reads as a message, while
 *   neither reads like a call — no excerpt is ever invented for a call.
 *   appointment entries name `{ startsAt, endsAt, status }`: the next live
 *   one shapes `nextAppointment`, with `appointmentsComplete` telling exact
 *   from partial.
 *   observed channels name the message channels read for this customer in
 *   the same scan (backlog:826e377c), already on the canale-filter
 *   vocabulary (CUSTOMER_CHANNELS, see operations.js).
 *   The CANALI column unions every held identity system (imports accept any
 *   lowercase system, so legacy sms/gmail/voice rows exist and are held —
 *   main listed them) with those observed channels, so a customer with
 *   messages but no held identity still shows its channels. It is NOT the
 *   same union the scheda's Identità collegate reads: that section lists
 *   only the observed timeline channels in the wider display vocabulary
 *   (CHANNEL_LABELS), while held identities stay in the profile and in this
 *   column. A held sms row names its channel here even though canale=sms
 *   still refuses with 400 — the filter vocabulary is unchanged on purpose.
 */
export function shapeCustomerRow(subject, reads = {}) {
  const contact = subject?.contact ?? null;
  const company = subject?.company ?? null;
  const resource = contact ? 'contact' : 'company';
  const id = contact?.id ?? company?.id ?? null;
  if (!id) throw new ValidationError('a customer row needs a contact or a company', { field: 'id' });
  const key = `${resource}:${id}`;
  // The one display rule (display-name.js, production 10/11): placeholders
  // dropped, never an address as a name.
  const shownCompany = shownCompanyOf(company, contact);
  const name = contact ? contactDisplayName(contact) : companyDisplayName(company);
  const identities = reads.identitiesBySubject?.get(key) ?? [];
  const observed = reads.observedChannelsBySubject?.get(key) ?? [];
  // Review giro-6 on 826e377c (P1 head f1ed030c): the held side keeps
  // every system main showed — filtering it to CUSTOMER_CHANNELS hid held
  // legacy sms/gmail/voice rows that main listed in CANALI. Only the
  // observed side keeps the filter vocabulary (operations.js already feeds
  // it on CUSTOMER_CHANNELS; the filter below keeps direct callers honest),
  // so the column never invents an observed channel its own filter refuses.
  const heldChannels = identities
    .map((row) => String(row?.system ?? '').toLowerCase())
    .filter((system) => system !== '');
  const observedChannels = observed
    .map((channel) => String(channel ?? '').toLowerCase())
    .filter((channel) => channel !== '' && CUSTOMER_CHANNELS.includes(/** @type {any} */ (channel)));
  const channels = [...new Set([...heldChannels, ...observedChannels])].sort();
  // Review giro-7 on 826e377c (P1 head 3c77ca1): the union is exact only
  // when the observed half behind it was fully read. A partial or
  // unreadable message/call scan still shapes its best-effort channels,
  // but the row marks them partial — canale-filtered queries refuse
  // upstream instead of filtering over this short union.
  const channelsComplete = reads.observedComplete !== false;
  const phoneIdentity = identities.find((row) => PHONE_BEARING_SYSTEMS.includes(String(row?.system ?? '').toLowerCase())) ?? null;
  const status = reads.statusBySubject?.get(key)
    ?? { value: 'contatto', reason: 'no signed-business evidence was read for this customer in the list scan' };
  const activity = reads.activityBySubject?.get(key) ?? null;
  const offer = reads.offerBySubject?.get(key) ?? null;
  // «Da leggere» (backlog:9e003582): inbound messages nobody read, counted
  // with the core's one unread rule. Nulls when the caller passed no read
  // state (no member, no watermark table) — never an invented zero.
  const unread = reads.unreadBySubject?.get(key) ?? null;
  // «Da rispondere» (backlog:c2bf6b206d96): conversations waiting for the
  // team; null when the messages were not read here, never an invented zero.
  const awaiting = reads.awaitingBySubject?.get(key) ?? null;
  const task = reads.taskBySubject?.get(key) ?? null;
  const budget = reads.budgetBySubject?.get(key)
    ?? { available: false, value: null, source: null, reason: 'nessun budget estratto dall\u2019AI per questo cliente' };
  // backlog:e80c6aee42c5 — the contact-fit score against the space's ideal
  // customer: computed on read from the playbook, never stored. Without a
  // playbook (or without a usable ideal customer) the row carries the
  // unavailable reason, never an invented zero.
  const fit = normalizeCustomerFit(reads.fitBySubject?.get(key)
    ?? { reasons: ['il cliente ideale non è compilato: compila il playbook e il punteggio compare'] });
  return Object.freeze({
    customerListContract: CUSTOMER_LIST_CONTRACT,
    subject: Object.freeze({ resource, id }),
    name, resource, id,
    // The reserved «no company» behind a contact typed without Azienda
    // reads as no company (production 07/11), never as a company name.
    // and a placeholder such as `Unknown (assistenza@…)` reads as none too.
    // A company subject named by a placeholder (`Unknown (…)`) lists no
    // company line either: the row keeps its id, never the placeholder
    // (review #739 giro 3). The line carries the display name, not the
    // stored one (backlog:088b639d96a2): co-brands read by their brand,
    // bare domains read united, placeholders read as none.
    company: shownCompany && companyDisplayName(shownCompany) !== null
      ? Object.freeze({ id: shownCompany.id, name: /** @type {string} */ (companyDisplayName(shownCompany)) }) : null,
    email: contact?.email ?? null,
    phone: phoneIdentity ? Object.freeze({ value: phoneIdentity.externalId ?? null, system: phoneIdentity.system ?? null }) : null,
    channels: Object.freeze(channels),
    channelsComplete,
    status: Object.freeze({ value: status.value ?? 'contatto', reason: status.reason ?? null }),
    lastContactAt: activity?.occurredAt ?? null,
    lastContactChannel: activity?.channel ?? null,
    // backlog:1740985ba18c: an empty message reads the same fallback as Oggi
    // (the subject when there is one, MESSAGE_NO_TEXT otherwise) instead of a
    // blank cell. A latest call still previews as nothing — the fallback is
    // for messages only. The isMessage flag is authoritative; without it
    // (legacy or direct readers, pre-flag shape) the content decides: a body
    // (even an empty one), a subject or an attachment reads as a message,
    // while neither reads like a call, which carries no text. When the empty
    // message carried a file, the row names it like the Oggi inbox does
    // ('Allegato', see apps/admin/public/admin-oggi.js).
    // Voce 91c92940274c: la vista «Archiviati» filtra su questa marca, e
    // le tombstone restano fuori da ogni vista (isDeletedCustomerRow).
    archivedAt: contact?.archivedAt ?? null,
    deletedAt: contact?.deletedAt ?? null,
    lastContactText: previewLastContactText(activity?.text ?? null, activity?.subject ?? null)
      ?? (isMessageActivity(activity)
        ? (activity.hasAttachment === true ? 'Allegato' : MESSAGE_NO_TEXT) : null),
    unreadCount: unread === null ? null : unread.unread,
    lastUnreadAt: unread === null ? null : (unread.lastUnreadAt ?? null),
    awaitingReplyCount: awaiting === null ? null : awaiting.count,
    lastAwaitingAt: awaiting === null ? null : awaiting.lastAt,
    awaitingChannel: awaiting === null ? null : awaiting.channel,
    awaitingText: awaiting === null ? null : previewLastContactText(awaiting.text, awaiting.subject),
    offerValueCents: offer?.valueCents ?? null,
    offerCurrency: offer?.currency ?? null,
    // backlog:1adf95307b31: valute miste — i subtotali per valuta, ognuno con
    // il suo codice; null quando la riga ha una sola valuta (o nessuna).
    offerParts: Array.isArray(offer?.parts)
      ? Object.freeze(offer.parts.map((part) => Object.freeze({
        valueCents: Number.isSafeInteger(part?.valueCents) ? part.valueCents : null,
        currency: typeof part?.currency === 'string' ? part.currency : null,
      })))
      : null,
    nextStep: task ? Object.freeze({ title: task.title ?? null, dueAt: task.dueAt ?? null, overdue: task.overdue ?? false }) : null,
    renewalWithinDays: reads.renewalBySubject?.get(key) === true,
    // backlog:2262771da550 — the row's calendar state: the next live
    // appointment (soonest start at or after now, terminal states excluded),
    // null when none is booked. calendarComplete is false when the
    // appointment scan was unreadable or partial: without it the cell would
    // read an exact «nessuno» over a hole.
    nextAppointment: reads.appointmentBySubject?.get(key) ?? null,
    calendarComplete: reads.appointmentBySubject !== undefined
      && reads.appointmentsComplete !== false,
    budget: Object.freeze({
      available: budget.available === true,
      value: budget.available === true ? (budget.value ?? null) : null,
      source: budget.available === true ? (budget.source ?? null) : null,
      reason: budget.available === true ? null : (budget.reason ?? null),
    }),
    fit: Object.freeze({ ...fit, reasons: Object.freeze(fit.reasons) }),
    customFields: Object.freeze((reads.customFieldsBySubject?.get(key) ?? []).map((entry) => Object.freeze({
      key: entry?.key ?? null,
      label: entry?.label ?? null,
      type: entry?.type ?? null,
      options: Object.freeze(Array.isArray(entry?.options) ? [...entry.options] : []),
      value: entry?.value ?? null,
      updatedAt: entry?.updatedAt ?? null,
      updatedBy: entry?.updatedBy ?? null,
    }))),
  });
}
