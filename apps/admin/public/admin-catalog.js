// @ts-check

import { elFor, UI_BUSY_LOCKED, uiBusy } from './admin-ui.js'; // BO-F6-02: the single component library.
import { formatAmount, humanReadError, humanizeLabel, parseEuroToCents } from './admin-core.js';
import { createSubmissionController } from './admin-submission.js';
import { loadFixCount, settingsTabs } from './admin-shell.js';

/**
 * Product catalog Admin (BO-F2-05 "11 Catalogo prodotti", BO-F2-04 rules):
 * the backoffice product table over `GET /api/catalog/products` — one row
 * per product with its source, active flag and current prices — plus the
 * Stripe connection state for this space, the enforced price rules read
 * from the schema, a confirm-gated "Aggiungi prodotto" creation over the
 * existing `POST /api/catalog/products` route, a "✦ Aggiungi con l'AI"
 * voice that drafts the same creation from one sentence (same route, same
 * confirmation — no new backend surface), and confirm-gated edits of
 * prices and flags over the existing `POST /api/catalog/...` routes (no new
 * backend surface).
 * Rules unchanged from the rest of the Admin: every value renders as text
 * (never HTML), the server is authoritative for every amount,
 * Stripe-sourced prices render read-only text (no inputs at all — the write
 * path refuses them with PROVIDER_PRICE_READONLY), a render token discards
 * stale responses, and every mutation goes through the shared submission
 * controller (idempotency key per user submission).
 * Every row not bound to Stripe — manual or imported — offers Modifica
 * prezzi, Attiva/Disattiva and Togli: the first operator edit takes an
 * imported row over into manual management (the confirm says so), so a
 * later sync never rewrites it; Stripe rows stay read-only and the page
 * says so. Togli archives through the existing active route (the product
 * deactivates and its current offers close; quoted evidence is never
 * rewritten): there is deliberately no hard delete, since products are
 * stable identity and the storage layer offers no row removal.
 *
 * DECISION (to be confirmed): the discount bands themselves (auto-approve,
 * owner max) stay composition config evaluated by the package — changing
 * them from the browser would bypass the definition-version drift gate, so
 * this view shows the live bands and leaves manual prices and product flags
 * (what the rules evaluate) editable with confirmation. A runtime band
 * editor is a separate backend voice, not this screen.
 */

const LIST_LIMIT = 200;

/**
 * The commercial schema block, wherever the composition publishes it: the
 * ambient top-level key before the extraction, the package's own contribution
 * under `domains` after it. Shared with the shell nav so the link and the
 * view gate on the same block.
 * @param {any} schema
 */
export function commercialBlock(schema) {
  return schema?.commercial ?? schema?.domains?.commercial;
}

function memoryStorage() {
  /** @type {Map<string, string>} */
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

/**
 * Basis points to a short percent label: 1000 -> "10%", 250 -> "2.5%".
 * Anything non-numeric reads null so the caller falls back to honest text.
 * @param {unknown} bps
 */
export function bpsLabel(bps) {
  if (typeof bps !== 'number' || !Number.isFinite(bps) || bps < 0) return null;
  const text = (bps / 100).toFixed(2).replace(/\.?0+$/, '');
  return `${text}%`;
}

// parseEuroToCents lives in admin-core (backlog:1f7cb20d3c30: Agenti reads
// the same euro amounts); re-exported so existing imports keep working.
export { parseEuroToCents };

/**
 * One sentence of backoffice free text becomes one product aisle: the first
 * euro amount reads as the price, a trailing "a <word>" ("a lezione",
 * "al mese") reads as the unit, everything else reads as the name. The
 * code is the upper-cased slug of the name, the currency is always EUR,
 * the category stays empty (the phrase names none — the manual form owns
 * corrections). Deterministic and offline: no worker round-trip, so it
 * works before the OpenAI key arrives and spends nothing.
 * Fail-closed: anything without a usable name or without a euro amount
 * reads `{ error }` with the reason in Italian, never a half draft.
 * @param {unknown} phrase
 */
const AI_SENTENCE_MAX_LENGTH = 280;

export function draftProductFromSentence(phrase) {
  const text = String(phrase ?? '').trim().replace(/\s+/g, ' ');
  if (text === '') {
    return { error: 'Scrivi una frase che descriva il prodotto: nome, prezzo in euro e unità, per esempio «Lezione di prova 15 euro a lezione».' };
  }
  if (text.length > AI_SENTENCE_MAX_LENGTH) {
    return { error: 'Una frase sola, non un documento: tienila sotto i 280 caratteri.' };
  }
  const priceMatch = /(\d+(?:[.,]\d{1,2})?)\s*(€|euro)\b|€\s*(\d+(?:[.,]\d{1,2})?)/i.exec(text);
  if (!priceMatch) {
    return { error: 'Non ho trovato un prezzo: aggiungi un importo in euro, per esempio «15 euro».' };
  }
  const cents = parseEuroToCents(priceMatch[1] ?? priceMatch[3]);
  if (cents === null) {
    return { error: 'Il prezzo deve essere un numero non negativo con al massimo due decimali.' };
  }
  const before = text.slice(0, priceMatch.index);
  const after = text.slice(priceMatch.index + priceMatch[0].length);
  const unitMatch = /^\s*(?:all[o']|alla|al|a|per)\s+([A-Za-zà-ÿ][A-Za-zà-ÿ'’]{1,23})/i.exec(after);
  let unit = null;
  let rest = after;
  if (unitMatch) {
    unit = unitMatch[1].toLowerCase();
    rest = after.slice(unitMatch[0].length);
  }
  let name = `${before} ${rest}`.replace(/\s+/g, ' ').trim()
    .replace(/^(?:a|al|alla|allo|di|da|per|con|in|su|euro|€)\b[\s.,;:]*/i, '')
    .replace(/[\s.,;:]*\b(a|al|alla|allo|di|da|per|con|in|su|euro|€)\.?$/i, '')
    .trim();
  if (name === '') {
    return { error: 'Non ho trovato un nome: aggiungi come si chiama il prodotto, per esempio «Lezione di prova 15 euro a lezione».' };
  }
  const sku = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  if (sku === '') {
    return { error: 'Non riesco a ricavare un codice dal nome: scrivilo con lettere o numeri.' };
  }
  return { draft: { name, sku, category: null, currency: 'EUR', unit, cents } };
}

/**
 * The single one-time flat component body the manual create form posts.
 * One builder, one route, one review shape (MEM_ACC_REUSE).
 */
export function buildCreateBody({ sku, name, category, currency, unit, cents }) {
  return {
    sku,
    name,
    category,
    currency,
    unit,
    components: [{
      key: 'prezzo',
      label: 'Prezzo',
      chargeType: 'one_time',
      pricingModel: 'flat_fee',
      unitAmountCents: null,
      flatAmountCents: cents,
      externalPriceId: null,
      tiers: [],
    }],
  };
}

/** @param {{doc: any, mount: any, client: any, navigate?: (hash: string) => void, submissions?: any, storage?: any}} deps */
export function createCatalogView(deps) {
  const { doc, mount } = deps;
  const { client } = deps;
  const submissions = deps.submissions ?? createSubmissionController({
    storage: deps.storage ?? (typeof globalThis.localStorage === 'undefined' ? memoryStorage() : globalThis.localStorage),
    transport: (path, options) => client.request(path, {
      method: options.method,
      body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body ?? {}),
      idempotencyKey: options.idempotencyKey,
      headers: { ...(options.headers ?? {}), 'Idempotency-Key': options.idempotencyKey },
    }),
  });
  let renderToken = 0;

  // Voce 19c2e22a64a1 (1): the Stato sync badge on this tab row reads the
  // current space's own live count (loadFixCount, the same loader the
  // sidebar pill uses), never a cached value from another space. Memoized
  // per space for the view lifetime so filter keystrokes do not refetch;
  // a space change refetches live, and a mid-read space move keeps the
  // previous space's count instead of painting the new one's late answer.
  const readSpaceId = () => {
    try {
      const raw = deps.spaceId;
      const id = typeof raw === 'function' ? raw() : raw;
      return typeof id === 'string' ? id.trim() : '';
    } catch {
      return '';
    }
  };
  let tabFixSpace = null;
  let tabFixCount = null;

  const el = elFor(doc); // BO-F6-02: shared element builder.
  const clear = () => {
    while (mount.firstChild) mount.removeChild(mount.firstChild);
  };
  const go = typeof deps.navigate === 'function'
    ? deps.navigate
    : (hash) => { if (globalThis.location) globalThis.location.hash = hash; };
  const SOURCE_LABELS = { manual: 'Manuale' };
  // backlog:252cabdf2350: the Fonte column never shows a raw provider slug
  // («presti-listino»): manual and Stripe keep their fixed Italian labels,
  // every other source reads through the shared humanizeLabel, so the row
  // pill and the Fonte menu agree on the same readable name («Presti
  // listino»). Option values stay the raw names `listProducts` filters by.
  const sourceLabel = (source) => SOURCE_LABELS[source] ?? (String(source ?? '').toLowerCase().includes('stripe')
    ? 'Stripe'
    : (humanizeLabel(String(source ?? '')) || '—'));
  const INTERVAL_LABELS = { day: 'giorno', week: 'settimana', month: 'mese', year: 'anno' };
  // Keys are the contract's PRICING_MODELS (packages/core/src/money.js); flat_fee and per_unit need no marker.
  const PRICING_MODEL_LABELS = { graduated: 'a scaglioni', volume: 'a volume' };
  const INTERVAL_PLURALS = { day: 'giorni', week: 'settimane', month: 'mesi', year: 'anni' };
  const money = (cents, currency) => (typeof cents === 'number' ? formatAmount(cents, currency) : '—');

  /** Quantity-tier labels ("etichette sconto quantità"): bounded ranges read as text. */
  function tierLabel(tier, currency) {
    const amount = money(tier.unitAmountCents ?? tier.flatAmountCents, currency);
    if (tier.upTo === null || tier.upTo === undefined) return `oltre: ${amount}`;
    return `fino a ${tier.upTo}: ${amount}`;
  }

  function priceLine(component, currency, bare = false) {
    const base = component.pricingModel === 'flat_fee'
      ? money(component.flatAmountCents, currency)
      : money(component.unitAmountCents, currency);
    // Stripe's interval and pricing model are machine words: the screen says them in Italian, and an unknown one is left out rather than shown raw.
    const model = PRICING_MODEL_LABELS[component.pricingModel];
    const per = model ? ` (${model})` : '';
    const interval = INTERVAL_LABELS[component.interval];
    const count = Number.isInteger(component.intervalCount) && component.intervalCount > 1 ? component.intervalCount : 1;
    const every = !interval ? '' : count === 1 ? ` / ${interval}` : ` / ogni ${count} ${INTERVAL_PLURALS[component.interval]}`;
    const schedule = Array.isArray(component.tiers) && component.tiers.length > 0
      ? ` — ${component.tiers.map((tier) => tierLabel(tier, currency)).join(' · ')}`
      : '';
    // The product's own unit reads in the Unità column, never here, so no
    // cell repeats what the grid already says.
    // One component reads as the bare price: «Prezzo del pacchetto: 99 €»
    // repeated the column name. Several components keep their own labels.
    if (bare) return `${base}${per}${every}${schedule}`;
    return `${component.label ?? 'Prezzo'}: ${base}${per}${every}${schedule}`;
  }

  /**
   * The row's own fields (product-version r2, spec catalogo.md C14-C16):
   * "sconto max" reads the percent ceiling or an honest dash, "quantità"
   * reads the stock count or a dash for services with no stock to count.
   * Read-only text on every row, manual and provider alike: changing them
   * stays in the price editor's review flow, not in this table.
   * @param {any} product
   */
  function rowFieldsLine(product) {
    const discount = bpsLabel(product?.maxDiscountBps) ?? '—';
    const stock = Number.isInteger(product?.stockQuantity) ? String(product.stockQuantity) : '—';
    return { discount, stock };
  }

  /**
   * The Stripe connection state for this space, in both states: connected
   * names the provider so the operator sees what "collegato" means, with a
   * confirm-gated re-sync over the existing sync route; disconnected keeps
   * the honest manual-management invite.
   * @param {any} summary
   */
  /**
   * Stripe connection state from the catalog summary. The server publishes
   * `stripeConnected` (packages/commercial/src/manual-catalog.js); a summary
   * without the flag falls back to the same by-provider derivation, so the
   * rows and the Stripe block never disagree about it.
   * @param {any} summary
   */
  function stripeIsConnected(summary) {
    if (summary && typeof summary.stripeConnected === 'boolean') return summary.stripeConnected;
    const providers = summary && typeof summary === 'object' && summary.byProvider
      && typeof summary.byProvider === 'object' ? summary.byProvider : {};
    return Object.keys(providers).some((name) => name.toLowerCase().includes('stripe'));
  }

  function renderStripeBlock(summary) {
    const box = el('div', 'catalog-stripe');
    box.appendChild(el('span', 'catalog-stripe-badge', 'S'));
    const text = el('div', 'catalog-stripe-text');
    box.appendChild(text);
    const byProvider = summary && typeof summary === 'object' && summary.byProvider
      && typeof summary.byProvider === 'object' ? summary.byProvider : {};
    const connected = stripeIsConnected(summary)
      ? Object.keys(byProvider).filter((name) => name.toLowerCase().includes('stripe'))
      : [];
    if (connected.length === 0) {
      box.setAttribute('data-state', 'manual');
      text.appendChild(el('strong', 'catalog-stripe-title', 'Stripe non collegato'));
      text.appendChild(el('p', 'catalog-invite', 'Stripe non è collegato: i prezzi si gestiscono a mano. Collega Stripe per importare il listino come fonte dei prezzi.'));
      return box;
    }
    text.appendChild(el('strong', 'catalog-stripe-title', 'Collegato a Stripe'));
    const counted = connected.map((name) => Number(byProvider[name]?.products ?? byProvider[name] ?? NaN)).filter(Number.isFinite);
    const total = counted.reduce((a, b) => a + b, 0);
    const imported = counted.length > 0 ? `${total} ${total === 1 ? 'prodotto importato' : 'prodotti importati'} da Stripe · ` : '';
    text.appendChild(el('p', 'catalog-stripe-ok', `${imported}prezzi di fonte in sola lettura: si cambiano su Stripe e si sincronizzano.`));
    const actions = el('div', 'catalog-stripe-actions');
    box.appendChild(actions);
    // Voce 19c2e22a64a1 (3): with several Stripe providers the buttons must
    // read differently — the short account suffix names the account on the
    // button and in the confirm, while the POST body keeps the full key.
    // A single provider keeps the plain «Sincronizza» (no noise).
    const crowded = connected.length > 1;
    const shortId = (provider) => {
      const tail = String(provider ?? '').replace(/^stripe[-_]?/i, '');
      const clean = tail.trim() === '' ? String(provider ?? '').trim() : tail.trim();
      return clean.length <= 8 ? clean : `…${clean.slice(-4)}`;
    };
    for (const provider of connected) {
      const label = crowded ? `Sincronizza (${shortId(provider)})` : 'Sincronizza';
      const syncButton = el('button', 'catalog-sync', label);
      syncButton.setAttribute('data-provider', provider);
      syncButton.setAttribute('title', `Sincronizza i prodotti da Stripe (${provider})`);
      const confirmBox = el('div', 'catalog-confirm');
      const confirmError = el('p', 'field-error', '');
      syncButton.addEventListener('click', () => {
        while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
        confirmBox.appendChild(el('p', undefined, crowded
          ? `Sincronizzare i prodotti da Stripe (${shortId(provider)})? Le offerte di fonte si aggiornano, quelle manuali restano.`
          : 'Sincronizzare i prodotti da Stripe? Le offerte di fonte si aggiornano, quelle manuali restano.'));
        const yes = el('button', undefined, 'Conferma');
        const no = el('button', undefined, 'Annulla');
        no.addEventListener('click', () => {
          while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
        });
        yes.addEventListener('click', () => uiBusy(yes, 'Sincronizzo…', async () => {
          yes.disabled = true;
          try {
            await submissions.submit({ path: '/api/catalog/sync', method: 'POST', body: { provider } });
            await renderTable();
          } catch (error) {
            confirmError.textContent = error?.message ?? 'Sincronizzazione fallita';
          } finally {
            yes.disabled = false;
          }
        }));
        confirmBox.appendChild(yes);
        confirmBox.appendChild(no);
        confirmBox.appendChild(confirmError);
      });
      actions.appendChild(syncButton);
      actions.appendChild(confirmBox);
    }
    return box;
  }

  /**
   * The enforced price rules (BO-F2-04), read from the schema: policy
   * identities with their live bands when the composition publishes them.
   * @param {any} schema
   */
  function renderRulesBlock(schema) {
    const box = el('div', 'catalog-rules');
    box.appendChild(el('h3', undefined, 'Regole di prezzo'));
    box.appendChild(el('p', 'muted', 'Valgono in tutte le offerte. Le regole bloccano anche l\u2019AI.'));
    const policies = commercialBlock(schema)?.discountPolicies;
    const list = Array.isArray(policies) ? policies : [];
    if (list.length === 0) {
      box.appendChild(el('p', 'catalog-empty', 'Nessuna regola di prezzo pubblicata dallo schema.'));
      return box;
    }
    for (const policy of list) {
      const item = el('div', 'catalog-rule');
      const name = policy?.name ?? '?';
      const version = policy?.version ?? '?';
      item.setAttribute('data-policy', `${name}@${version}`);
      const config = policy?.config;
      const auto = config && typeof config === 'object' ? bpsLabel(config.autoApproveMaxBps) : null;
      const ownerMax = config && typeof config === 'object' ? bpsLabel(config.ownerApprovalMaxBps) : null;
      if (auto !== null && ownerMax !== null) {
        const key = typeof config.approvalKey === 'string' && config.approvalKey !== '' ? config.approvalKey : 'owner';
        const who = key === 'owner' || key === 'titolare' ? 'della titolare' : `di ${key}`;
        item.appendChild(el('p', 'catalog-rule-bands', `Sconti approvati da soli fino al ${auto}; oltre serve l\u2019ok ${who} fino al ${ownerMax}; oltre, rifiutati.`));
      } else {
        item.appendChild(el('p', 'catalog-rule-bands', 'Fasce non pubblicate dallo schema.'));
      }
      box.appendChild(item);
    }
    return box;
  }

  /**
   * Confirm-gated active toggle for one operator-managed product over the
   * existing `POST /api/catalog/products/:id/active` route. On an imported
   * row the confirm names the takeover, so the operator knows the row
   * leaves its import source for manual management.
   * @param {any} product
   */
  function renderActiveToggle(product) {
    const target = product.active !== true;
    const imported = product.source !== 'manual';
    const button = el('button', `catalog-toggle catalog-switch${product.active === true ? ' on' : ''}`, target ? 'Attiva' : 'Disattiva');
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-checked', product.active === true ? 'true' : 'false');
    button.setAttribute('aria-label', product.active === true ? 'Attivo: disattiva' : 'Non attivo: attiva');
    const confirmBox = el('div', 'catalog-confirm');
    const confirmError = el('p', 'field-error', '');
    button.addEventListener('click', () => {
      while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
      confirmBox.appendChild(el('p', undefined, target
        ? `Attivare ${product.name ?? product.productId}? Le offerte correnti si riattivano.`
        : `Disattivare ${product.name ?? product.productId}? Le offerte correnti si disattivano.`));
      if (imported) {
        confirmBox.appendChild(el('p', 'catalog-takeover-note', 'La riga importata passa alla gestione manuale: non seguirà più la fonte di importazione.'));
      }
      const yes = el('button', undefined, 'Conferma');
      const no = el('button', undefined, 'Annulla');
      no.addEventListener('click', () => {
        while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
      });
      yes.addEventListener('click', () => uiBusy(yes, 'Salvo…', async () => {
        yes.disabled = true;
        try {
          await submissions.submit({
            path: `/api/catalog/products/${encodeURIComponent(product.productId)}/active`,
            method: 'POST',
            body: { active: target },
          });
          await renderTable();
        } catch (error) {
          confirmError.textContent = error?.message ?? 'Modifica fallita';
        } finally {
          yes.disabled = false;
        }
      }));
      confirmBox.appendChild(yes);
      confirmBox.appendChild(no);
      confirmBox.appendChild(confirmError);
    });
    const wrap = el('div', 'catalog-toggle-wrap');
    wrap.appendChild(button);
    wrap.appendChild(confirmBox);
    return wrap;
  }

  /**
   * Confirm-gated removal for one operator-managed product. There is no
   * hard delete anywhere in the stack (products are stable identity and
   * quoted evidence is never rewritten), so Togli archives through the
   * existing `POST /api/catalog/products/:id/active` route with
   * `{ active: false }`: the product deactivates, its current offers
   * close, and it leaves quoting while staying in the archive. The
   * confirm says exactly that, plus the takeover note on imported rows.
   * @param {any} product
   */
  function renderRemoveAction(product) {
    const button = el('button', 'catalog-remove', 'Togli');
    const confirmBox = el('div', 'catalog-confirm');
    const confirmError = el('p', 'field-error', '');
    button.addEventListener('click', () => {
      while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
      confirmBox.appendChild(el('p', undefined, `Togliere ${product.name ?? product.productId} dal catalogo? Il prodotto si disattiva e le sue offerte si chiudono: resta in archivio e non è più quotabile.`));
      if (product.source !== 'manual') {
        confirmBox.appendChild(el('p', 'catalog-takeover-note', 'La riga importata passa alla gestione manuale: non seguirà più la fonte di importazione.'));
      }
      const yes = el('button', undefined, 'Conferma');
      const no = el('button', undefined, 'Annulla');
      no.addEventListener('click', () => {
        while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
      });
      yes.addEventListener('click', () => uiBusy(yes, 'Rimuovo…', async () => {
        yes.disabled = true;
        try {
          await submissions.submit({
            path: `/api/catalog/products/${encodeURIComponent(product.productId)}/active`,
            method: 'POST',
            body: { active: false },
          });
          await renderTable();
        } catch (error) {
          confirmError.textContent = error?.message ?? 'Rimozione fallita';
        } finally {
          yes.disabled = false;
        }
      }));
      confirmBox.appendChild(yes);
      confirmBox.appendChild(no);
      confirmBox.appendChild(confirmError);
    });
    const wrap = el('div', 'catalog-remove-wrap');
    wrap.appendChild(button);
    wrap.appendChild(confirmBox);
    return wrap;
  }

  /**
   * Whether a manual product's prices can round-trip through set-prices:
   * every offer needs its row id, every component its declared key.
   * @param {any} product
   */
  function priceEditBlockers(product) {
    const offers = Array.isArray(product.offers) ? product.offers : [];
    if (offers.length === 0) return 'il prodotto non ha offerte da modificare.';
    for (const offer of offers) {
      if (typeof offer.offerId !== 'string' || offer.offerId === '') return 'manca l\u2019id di un\u2019offerta: rileggi il catalogo.';
      for (const component of Array.isArray(offer.components) ? offer.components : []) {
        if (typeof component.key !== 'string' || component.key === '') {
          return 'manca la chiave di un componente: rileggi il catalogo.';
        }
      }
    }
    return null;
  }

  /**
   * Confirm-gated price edit for one operator-managed product over the
   * existing `POST /api/catalog/products/:id/prices` route: Modifica ->
   * edit amounts -> Rivedi (old→new summary) -> Conferma. Tiers keep their
   * schedule with edited amounts; the server re-validates everything
   * fail-closed. On an imported row the first confirmation takes the row
   * over into manual management (the form says so).
   * @param {any} product
   */
  function renderPriceEditor(product) {
    const wrap = el('div', 'catalog-edit-wrap');
    const blocker = priceEditBlockers(product);
    if (blocker !== null) {
      wrap.appendChild(el('p', 'catalog-empty', `Prezzi non modificabili da qui: ${blocker}`));
      return wrap;
    }
    const openButton = el('button', 'catalog-edit', 'Modifica prezzi');
    const formBox = el('div', 'catalog-edit-form');
    const formError = el('p', 'field-error', '');
    openButton.addEventListener('click', () => {
      while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
      /** @type {Array<{component: any, offer: any, inputs: Array<{kind: string, tierIndex: number, side: string, input: any}>}>} */
      const editors = [];
      for (const offer of product.offers) {
        formBox.appendChild(el('p', 'catalog-offer-name', offer.name ?? 'Offerta'));
        for (const component of offer.components) {
          const inputs = [];
          const pushAmount = (kind, tierIndex, cents, side) => {
            const label = kind === 'tier'
              ? `${component.label ?? 'Prezzo'} — fascia ${tierIndex + 1}`
              : (component.label ?? 'Prezzo');
            formBox.appendChild(el('label', 'catalog-amount-label', label));
            const input = el('input');
            input.setAttribute('type', 'text');
            input.setAttribute('inputmode', 'decimal');
            input.setAttribute('aria-label', label);
            input.value = typeof cents === 'number' ? (cents / 100).toFixed(2) : '';
            formBox.appendChild(input);
            inputs.push({ kind, tierIndex, side, input });
          };
          if (component.pricingModel === 'flat_fee') pushAmount('flat', -1, component.flatAmountCents, 'flat');
          else if (component.pricingModel === 'per_unit') pushAmount('unit', -1, component.unitAmountCents, 'unit');
          else {
            for (const [tierIndex, tier] of (component.tiers ?? []).entries()) {
              // The edited side is the side the schedule prices on, so the
              // round-trip never moves an amount from flat to unit or back.
              const side = tier.unitAmountCents === null || tier.unitAmountCents === undefined ? 'flat' : 'unit';
              pushAmount('tier', tierIndex, tier.unitAmountCents ?? tier.flatAmountCents, side);
            }
          }
          editors.push({ component, offer, inputs });
        }
      }
      const reviewButton = el('button', undefined, 'Rivedi');
      reviewButton.addEventListener('click', () => {
        formError.textContent = '';
        /** @type {Array<{editor: any, entry: any, cents: number}>} */
        const parsed = [];
        for (const editor of editors) {
          for (const entry of editor.inputs) {
            const cents = parseEuroToCents(entry.input.value);
            if (cents === null) {
              formError.textContent = 'Ogni importo deve essere un numero non negativo con al massimo due decimali.';
              return;
            }
            parsed.push({ editor, entry, cents });
          }
        }
        while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
        const review = el('div', 'catalog-review');
        review.appendChild(el('p', undefined, `Confermi i nuovi prezzi di ${product.name ?? product.productId}?`));
        const changes = [];
        for (const { editor, entry, cents } of parsed) {
          const oldCents = entry.kind === 'flat' ? editor.component.flatAmountCents
            : entry.kind === 'unit' ? editor.component.unitAmountCents
              : (editor.component.tiers?.[entry.tierIndex]?.unitAmountCents
                ?? editor.component.tiers?.[entry.tierIndex]?.flatAmountCents);
          const currency = editor.offer.currency ?? undefined;
          changes.push(`${editor.component.label ?? 'Prezzo'}: ${money(oldCents, currency)} → ${money(cents, currency)}`);
        }
        // Unchanged amounts confirm as a no-op summary, never a blind write.
        const changed = parsed.some(({ editor, entry, cents }) => {
          const oldCents = entry.kind === 'flat' ? editor.component.flatAmountCents
            : entry.kind === 'unit' ? editor.component.unitAmountCents
              : (editor.component.tiers?.[entry.tierIndex]?.unitAmountCents
                ?? editor.component.tiers?.[entry.tierIndex]?.flatAmountCents);
          return oldCents !== cents;
        });
        for (const line of changes) review.appendChild(el('p', 'catalog-change', line));
        if (!changed) review.appendChild(el('p', 'catalog-empty', 'Nessuna modifica: confermare non scrive nulla.'));
        const yes = el('button', undefined, 'Conferma');
        const no = el('button', undefined, 'Annulla');
        no.addEventListener('click', async () => { await renderTable(); });
        yes.addEventListener('click', () => uiBusy(yes, 'Salvo…', async () => {
          yes.disabled = true;
          try {
            const offers = product.offers.map((offer) => ({
              name: offer.name,
              active: offer.active,
              components: offer.components.map((component) => {
                const take = (kind, tierIndex, fallback) => {
                  const found = parsed.find((candidate) => candidate.editor.component === component
                    && candidate.entry.kind === kind && candidate.entry.tierIndex === tierIndex);
                  return found ? found.cents : fallback;
                };
                return {
                  key: component.key,
                  label: component.label,
                  chargeType: component.chargeType,
                  pricingModel: component.pricingModel,
                  interval: component.interval ?? null,
                  intervalCount: component.intervalCount ?? null,
                  unitAmountCents: component.pricingModel === 'per_unit' ? take('unit', -1, component.unitAmountCents) : null,
                  flatAmountCents: component.pricingModel === 'flat_fee' ? take('flat', -1, component.flatAmountCents) : null,
                  externalPriceId: component.externalPriceId ?? null,
                  tiers: Array.isArray(component.tiers) ? component.tiers.map((tier, tierIndex) => {
                    const side = tier.unitAmountCents === null || tier.unitAmountCents === undefined ? 'flat' : 'unit';
                    const edited = take('tier', tierIndex, side === 'flat' ? tier.flatAmountCents : tier.unitAmountCents);
                    return {
                      upTo: tier.upTo ?? null,
                      unitAmountCents: side === 'flat' ? tier.unitAmountCents ?? null : edited,
                      flatAmountCents: side === 'flat' ? edited : tier.flatAmountCents ?? null,
                    };
                  }) : [],
                };
              }),
            }));
            await submissions.submit({
              path: `/api/catalog/products/${encodeURIComponent(product.productId)}/prices`,
              method: 'POST',
              body: { offerIds: product.offers.map((offer) => offer.offerId), offers },
            });
            await renderTable();
          } catch (error) {
            formError.textContent = error?.message ?? 'Modifica fallita';
            review.appendChild(formError);
          } finally {
            yes.disabled = false;
          }
        }));
        review.appendChild(yes);
        review.appendChild(no);
        formBox.appendChild(review);
      });
      formBox.appendChild(reviewButton);
      formBox.appendChild(formError);
    });
    wrap.appendChild(openButton);
    if (product.source !== 'manual') {
      wrap.appendChild(el('p', 'catalog-takeover-note', 'Prezzi importati: alla prima modifica la riga passa alla gestione manuale.'));
    }
    wrap.appendChild(formBox);
    return wrap;
  }

  /**
   * Confirm-gated product creation over the existing
   * `POST /api/catalog/products` route: Aggiungi prodotto -> fill the five
   * backoffice fields (name, code, category, price, unit) plus the currency
   * the write path requires -> Rivedi -> Conferma. The price becomes the
   * single one-time flat component of a new manual product; the server
   * re-validates everything fail-closed. The form stays manual-only in
   * shape: provider rows are never created here, so Stripe keeps nothing
   * to read here either.
   * @param {Set<unknown>} knownProductIds product ids already on screen
   * before this submission: only a row that is both new and a full match
   * of the submitted fields can reconcile an uncertain outcome, since the
   * create route keeps no replay protection and SKUs may repeat.
   * @param {{category?: string, active?: string, source?: string}} filters
   * the filters the table was read with: the reconcile reloads with the
   * same filters, so a filtered-out pre-existing row never reads as new.
   */
  /**
   * Whether a freshly reloaded row can stand in for this creation: a full
   * match of every submitted field on the single one-time flat component
   * this form creates, on a row the operator manages. The caller also
   * requires the row to be new since the table loaded; a matching code
   * alone never reconciles, and an imported or Stripe-owned row never does
   * either — this form only creates manual rows, so a matching provider
   * row is a pre-existing import, not this creation.
   * @param {any} row @param {{sku: string, name: string, category: string | null, currency: string, unit: string | null, cents: number}} submitted
   */
  function reconcilesSubmission(row, submitted) {
    if (row?.source !== 'manual' || row?.priceReadOnly !== false) return false;
    if (row.sku !== submitted.sku || row.name !== submitted.name) return false;
    if ((row.category ?? null) !== submitted.category) return false;
    if ((row.unit ?? null) !== submitted.unit) return false;
    const offers = Array.isArray(row.offers) ? row.offers : [];
    if (offers.length !== 1 || offers[0].currency !== submitted.currency) return false;
    const components = Array.isArray(offers[0].components) ? offers[0].components : [];
    return components.length === 1
      && components[0].pricingModel === 'flat_fee'
      && components[0].flatAmountCents === submitted.cents;
  }

  /**
   * Re-read the catalog after a COMMIT_OUTCOME_UNKNOWN creation: only a row
   * that is both new since this table loaded and a full match of the
   * submitted fields counts as this creation (the create route has no replay
   * protection). Used by the manual create form.
   */
  async function reconcileUncertainCreation(knownProductIds, filters, submitted) {
    try {
      const reloadParams = new URLSearchParams();
      if (typeof filters.category === 'string' && filters.category.trim() !== '') reloadParams.set('category', filters.category.trim());
      if (filters.active === 'true' || filters.active === 'false') reloadParams.set('active', filters.active);
      if (typeof filters.source === 'string' && filters.source.trim() !== '') reloadParams.set('source', filters.source.trim());
      reloadParams.set('limit', String(LIST_LIMIT));
      const reloaded = await client.request(`/api/catalog/products?${reloadParams.toString()}`);
      const rows = Array.isArray(reloaded?.products) ? reloaded.products : [];
      return rows.some((row) => row && typeof row === 'object'
        && typeof row.productId === 'string'
        && !knownProductIds.has(row.productId)
        && reconcilesSubmission(row, submitted));
    } catch (reloadError) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('bo-catalog reconcile unreadable:', reloadError instanceof Error ? reloadError.name : 'unknown');
      }
      return false;
    }
  }

  function renderCreateForm(knownProductIds, filters = {}) {
    const wrap = el('div', 'catalog-create-wrap');
    const openButton = el('button', 'catalog-create', 'Aggiungi prodotto');
    const formBox = el('div', 'catalog-create-form');
    const formError = el('p', 'field-error', '');
    openButton.addEventListener('click', () => {
      while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
      /** @type {Record<string, any>} */
      const fields = {};
      const addField = (name, label, options = {}) => {
        formBox.appendChild(el('label', 'catalog-create-label ui-label', label));
        const input = el('input', 'ui-field');
        input.setAttribute('name', name);
        input.setAttribute('aria-label', label);
        if (options.placeholder) input.setAttribute('placeholder', options.placeholder);
        if (options.inputmode) input.setAttribute('inputmode', options.inputmode);
        input.value = options.value ?? '';
        formBox.appendChild(input);
        fields[name] = input;
      };
      addField('name', 'Nome', { placeholder: 'Pacchetto 10 lezioni' });
      addField('sku', 'Codice', { placeholder: 'PACCHETTO-10' });
      addField('category', 'Categoria', { placeholder: 'pacchetti' });
      addField('price', 'Prezzo', { placeholder: '99,00', inputmode: 'decimal' });
      addField('unit', 'Unità', { placeholder: 'ingressi' });
      addField('currency', 'Valuta', { value: 'EUR' });
      const reviewButton = el('button', undefined, 'Rivedi');
      reviewButton.addEventListener('click', () => {
        formError.textContent = '';
        const name = fields.name.value.trim();
        const sku = fields.sku.value.trim();
        const category = fields.category.value.trim();
        const cents = parseEuroToCents(fields.price.value);
        const unit = fields.unit.value.trim();
        const currency = fields.currency.value.trim();
        // Declared outside the try so the catch can reconcile against the
        // same submission (a const inside try is invisible in catch).
        const submitted = {
          sku,
          name,
          category: category === '' ? null : category,
          currency,
          unit: unit === '' ? null : unit,
          cents,
        };
        if (name === '' || sku === '') {
          formError.textContent = 'Nome e codice sono obbligatori.';
          return;
        }
        if (cents === null) {
          formError.textContent = 'Il prezzo deve essere un numero non negativo con al massimo due decimali.';
          return;
        }
        if (!/^[A-Z]{3}$/.test(currency)) {
          formError.textContent = 'La valuta sono tre lettere maiuscole, per esempio EUR.';
          return;
        }
        while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
        const review = el('div', 'catalog-review');
        review.appendChild(el('p', undefined, `Creare ${name} (${sku}) a ${money(cents, currency)}?`));
        if (category !== '') review.appendChild(el('p', 'catalog-change', `Categoria: ${category}`));
        review.appendChild(el('p', 'catalog-change', `Unità: ${unit === '' ? '—' : unit}`));
        const yes = el('button', undefined, 'Conferma');
        const no = el('button', undefined, 'Annulla');
        no.addEventListener('click', async () => { await renderTable(); });
        yes.addEventListener('click', () => uiBusy(yes, 'Creo…', async () => {
          yes.disabled = true;
          try {
            await submissions.submit({
              path: '/api/catalog/products',
              method: 'POST',
              body: buildCreateBody(submitted),
            });
            await renderTable();
          } catch (error) {
            // An uncertain outcome (the creation POST may have committed
            // before its response was lost) never offers a blind retry: the
            // create route has no replay protection, so a second Conferma
            // would create a duplicate product. Reconcile first — only a row
            // that is both new since this table loaded and a full match of
            // the submitted fields (name, code, category, price, unit,
            // currency) counts as this creation; a matching code alone never
            // does, since SKUs may repeat. Anything else stays locked until
            // the operator reloads and checks.
            if (error && typeof error === 'object' && error.code === 'COMMIT_OUTCOME_UNKNOWN') {
              if (await reconcileUncertainCreation(knownProductIds, filters, submitted)) {
                await renderTable();
                return;
              }
              formError.textContent = 'Esito incerto: ricarica il catalogo e controlla se il prodotto è stato creato prima di riprovare.';
              review.appendChild(formError);
              return UI_BUSY_LOCKED;
            }
            formError.textContent = error?.message ?? 'Creazione fallita';
            review.appendChild(formError);
            yes.disabled = false;
          }
        }));
        review.appendChild(yes);
        review.appendChild(no);
        formBox.appendChild(review);
      });
      formBox.appendChild(reviewButton);
      formBox.appendChild(formError);
    });
    wrap.appendChild(openButton);
    wrap.appendChild(formBox);
    return wrap;
  }

  /**
   * "✦ Aggiungi con l'AI": one sentence in, one draft out. The voice opens
   * a text field (this was the 07/11 NON PASSA: the button opened no field
   * to write in); "Proponi" turns the sentence into a product draft with
   * `draftProductFromSentence` — deterministic and offline, no worker
   * round-trip — and the draft shows for confirmation. Only "Conferma"
   * writes, through the same `buildCreateBody` POST and the same
   * reconcile-on-uncertain-outcome as the manual form, so the two voices
   * never disagree about what the server validates; "Annulla" writes
   * nothing. Nothing is ever sent before Conferma.
   * DECISION (to be confirmed): deterministic local draft instead of a
   * worker round-trip — it works before the OpenAI key arrives (none is
   * configured yet), spends nothing and adds no backend surface; the
   * assistant bar stays the path for free questions once the key arrives.
   */
  function renderAiCreateForm(knownProductIds, filters = {}) {
    const wrap = el('div', 'catalog-create-wrap');
    const openButton = el('button', 'catalog-ai-open', '✦ Aggiungi con l’AI');
    openButton.setAttribute('title', 'Descrivi il prodotto in una frase: la bozza si rivede prima di salvare.');
    const formBox = el('div', 'catalog-create-form');
    const formError = el('p', 'field-error', '');
    openButton.addEventListener('click', () => {
      while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
      // backlog:0bbd62834c5a: open, the AI voice takes the bar's width, so
      // the field is wide enough for its own sentence (prod 11/11: ~145 px,
      // the placeholder cut).
      wrap.setAttribute('data-open', 'true');
      formBox.appendChild(el('label', 'catalog-create-label ui-label', 'Descrivi il prodotto in una frase'));
      const input = el('input', 'ui-field');
      input.setAttribute('name', 'ai-phrase');
      input.setAttribute('aria-label', 'Descrivi il prodotto in una frase');
      input.setAttribute('placeholder', 'Lezione di prova 15 euro a lezione');
      formBox.appendChild(input);
      const propose = el('button', undefined, 'Proponi');
      propose.addEventListener('click', () => {
        formError.textContent = '';
        const outcome = draftProductFromSentence(input.value);
        if (!outcome || outcome.error || !outcome.draft) {
          formError.textContent = (outcome && outcome.error)
            ?? 'Non ho capito la frase: riprova con nome, prezzo in euro e unità.';
          return;
        }
        const draft = outcome.draft;
        const submitted = {
          sku: draft.sku,
          name: draft.name,
          category: draft.category,
          currency: draft.currency,
          unit: draft.unit,
          cents: draft.cents,
        };
        while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
        const review = el('div', 'catalog-review');
        review.appendChild(el('p', undefined, `Creare ${draft.name} (${draft.sku}) a ${money(draft.cents, draft.currency)}?`));
        review.appendChild(el('p', 'catalog-change', `Categoria: ${draft.category ?? '—'}`));
        review.appendChild(el('p', 'catalog-change', `Unità: ${draft.unit ?? '—'}`));
        review.appendChild(el('p', 'muted', 'Bozza dalla frase: controlla i dati, solo «Conferma» scrive il prodotto.'));
        const yes = el('button', undefined, 'Conferma');
        const no = el('button', undefined, 'Annulla');
        no.addEventListener('click', async () => { await renderTable(); });
        yes.addEventListener('click', () => uiBusy(yes, 'Creo…', async () => {
          yes.disabled = true;
          try {
            await submissions.submit({
              path: '/api/catalog/products',
              method: 'POST',
              body: buildCreateBody(submitted),
            });
            await renderTable();
          } catch (error) {
            if (error && typeof error === 'object' && error.code === 'COMMIT_OUTCOME_UNKNOWN') {
              if (await reconcileUncertainCreation(knownProductIds, filters, submitted)) {
                await renderTable();
                return;
              }
              formError.textContent = 'Esito incerto: ricarica il catalogo e controlla se il prodotto è stato creato prima di riprovare.';
              review.appendChild(formError);
              return UI_BUSY_LOCKED;
            }
            formError.textContent = error?.message ?? 'Creazione fallita';
            review.appendChild(formError);
            yes.disabled = false;
          }
        }));
        review.appendChild(yes);
        review.appendChild(no);
        formBox.appendChild(review);
      });
      formBox.appendChild(propose);
      formBox.appendChild(formError);
    });
    wrap.appendChild(openButton);
    wrap.appendChild(formBox);
    return wrap;
  }

  /**
   * The prototype's search filters the visible rows by product name and
   * code (spec catalogo.md C9/C21): the read vocabulary has no search
   * param, so the match runs client-side over the loaded page, like the
   * category chips derivation below. Anything but non-empty text reads
   * unfiltered.
   * @param {any} product
   * @param {unknown} query
   */
  function matchesSearch(product, query) {
    const q = String(query ?? '').trim().toLowerCase();
    if (q === '') return true;
    const hay = [product?.name, product?.sku]
      .filter((value) => typeof value === 'string')
      .map((value) => value.toLowerCase());
    return hay.some((text) => text.includes(q));
  }

  /**
   * Live filters over the loaded page: the category chips and the Fonte
   * menu hold the read's own values (category exact, source exact raw
   * name — the same values and the same case-sensitive comparison
   * `listProducts` uses), so a selection that matches live matches on
   * reload too (Filtra / the state select), never wiping a visible row.
   * The search field stays the only free text, matched client-side on
   * name and code.
   * @param {any} product
   * @param {unknown} categoryQuery
   * @param {unknown} sourceQuery
   */
  function matchesLiveFilters(product, categoryQuery, sourceQuery) {
    const categoryQ = String(categoryQuery ?? '');
    if (categoryQ !== '' && product?.category !== categoryQ) return false;
    const sourceQ = String(sourceQuery ?? '');
    if (sourceQ !== '' && product?.source !== sourceQ) return false;
    return true;
  }

  /**
   * Render the product table. Filters mirror the read's own vocabulary
   * (category exact, active flag, source name); the search field filters
   * the loaded page client-side by name and code. Empty values read
   * unfiltered.
   */
  async function renderTable({ category = '', active = '', source = '', search = '' } = {}) {
    const token = ++renderToken;
    const space = readSpaceId();
    if (space === '') {
      tabFixSpace = '';
      tabFixCount = null;
    } else if (tabFixSpace !== space) {
      const count = await loadFixCount(client, { spaceId: space });
      if (token !== renderToken) return;
      // A space move mid-read keeps the previous space's count (or none):
      // this late answer is never painted for another space.
      if (readSpaceId() === space) {
        tabFixSpace = space;
        tabFixCount = count;
      }
    }
    clear();
    mount.appendChild(settingsTabs(doc, {
      activeId: 'catalogo',
      fixCount: tabFixSpace === space ? tabFixCount : null,
      navigate: go,
    }));
    const page = el('div', 'catalog-page');
    mount.appendChild(page);
    const top = el('div', 'catalog-top');
    top.appendChild(el('h2', 'panel-title', 'Catalogo prodotti'));
    top.appendChild(el('p', 'catalog-lede', 'Prodotti e servizi che usi nelle offerte. Prezzi, unità e sconti si applicano da soli quando aggiungi una voce.'));
    page.appendChild(top);
    const status = el('p', 'muted catalog-status', 'Caricamento catalogo…');
    page.appendChild(status);
    const params = new URLSearchParams();
    if (typeof category === 'string' && category.trim() !== '') params.set('category', category.trim());
    if (active === 'true' || active === 'false') params.set('active', active);
    if (typeof source === 'string' && source.trim() !== '') params.set('source', source.trim());
    params.set('limit', String(LIST_LIMIT));
    const query = params.toString();
    let schema;
    let table;
    try {
      schema = await client.request('/api/schema');
      table = await client.request(`/api/catalog/products${query ? `?${query}` : ''}`);
    } catch (error) {
      if (token !== renderToken) return;
      status.textContent = humanReadError(error, {
        failed: 'Il catalogo non si è potuto leggere. Riprova più tardi.',
      });
      return;
    }
    if (token !== renderToken) return;
    if (!commercialBlock(schema) || !table || !Array.isArray(table.products)) {
      status.textContent = 'Il catalogo non è attivo in questo progetto.';
      return;
    }
    const summary = table.summary ?? {};
    page.appendChild(renderStripeBlock(summary));
    const loaded = table.products;
    const createBar = el('div', 'catalog-create-bar');
    const knownProductIds = new Set(loaded.map((product) => product?.productId));
    createBar.appendChild(renderCreateForm(knownProductIds, { category, active, source }));
    createBar.appendChild(renderAiCreateForm(knownProductIds, { category, active, source }));
    page.appendChild(createBar);

    const filters = el('div', 'catalog-filters');
    // Fonte is a menu, never free text (supervisor arbitration on #516
    // round 2): Tutte plus the sources the read vocabulary knows — the
    // manual source when the summary counts manual rows, plus every
    // provider name from the summary, which runs over the complete product
    // set before filters. Option values are the raw names `listProducts`
    // filters by; labels read Italian through `sourceLabel`. The category
    // comes from the chips below or the exact-value box, with the exact
    // data value the server compares.
    const sourceSelect = el('select');
    sourceSelect.setAttribute('name', 'source');
    sourceSelect.setAttribute('aria-label', 'Filtra per fonte');
    const sourceOptions = [''];
    if (Number(summary?.manual ?? 0) > 0) sourceOptions.push('manual');
    const providerNames = summary && typeof summary === 'object'
      && summary.byProvider && typeof summary.byProvider === 'object'
      ? Object.keys(summary.byProvider) : [];
    for (const name of providerNames) {
      if (!sourceOptions.includes(name)) sourceOptions.push(name);
    }
    if (typeof source === 'string' && source !== '' && !sourceOptions.includes(source)) sourceOptions.push(source);
    for (const value of sourceOptions) {
      const option = el('option', undefined, value === '' ? 'Tutte' : sourceLabel(value));
      option.setAttribute('value', value);
      sourceSelect.appendChild(option);
    }
    sourceSelect.value = typeof source === 'string' && sourceOptions.includes(source) ? source : '';
    const activeSelect = el('select');
    activeSelect.setAttribute('name', 'active');
    activeSelect.setAttribute('aria-label', 'Filtra per stato');
    for (const [value, text] of [['', 'Tutti'], ['true', 'Attivi'], ['false', 'Non attivi']]) {
      const option = el('option', undefined, text);
      option.setAttribute('value', value);
      activeSelect.appendChild(option);
    }
    activeSelect.value = active === 'true' || active === 'false' ? active : '';
    // Category keeps a server-only exact-value box (review on #516 head
    // 3cc943a0, P2): the chips below cover only the loaded page, so a
    // category past the 200-row page would be unreachable without it. The
    // box is never used for the live repaint — its own change (Enter,
    // leaving the field, a suggestion picked), the state select and the
    // chips send it through renderTable, where the server compares it
    // exactly, like its own vocabulary does. No Filtra button
    // (backlog:b44fe65ac3e5): every filter acts by itself, in one row.
    const categoryInput = el('input', 'catalog-category-input');
    categoryInput.setAttribute('type', 'text');
    categoryInput.setAttribute('name', 'category');
    categoryInput.setAttribute('aria-label', 'Filtra per categoria (valore esatto)');
    categoryInput.setAttribute('placeholder', 'Categoria esatta');
    categoryInput.setAttribute('list', 'catalog-category-options');
    categoryInput.value = typeof category === 'string' ? category : '';
    const readCategory = () => categoryInput.value ?? '';
    const filterError = el('small', 'field-error', '');
    // The prototype's search (spec catalogo.md C9): exact placeholder,
    // live client-side match on name and code, never a server param.
    const searchInput = el('input', 'catalog-search');
    searchInput.setAttribute('type', 'search');
    searchInput.setAttribute('name', 'search');
    searchInput.setAttribute('aria-label', 'Cerca prodotto o codice');
    searchInput.setAttribute('placeholder', 'Cerca prodotto o codice');
    searchInput.value = typeof search === 'string' ? search : '';
    const readSearch = () => searchInput.value ?? '';
    // The search field and the Fonte menu filter the loaded rows in place
    // (no refetch, focus stays in the field) with the server's own values
    // and comparison. The category box stays server-only: typing there
    // never refetches, it applies on its change, the state select or a chip.
    const repaint = () => { paintList(readSearch(), category, sourceSelect.value ?? ''); };
    searchInput.addEventListener('input', repaint);
    searchInput.addEventListener('search', repaint);
    sourceSelect.addEventListener('change', repaint);
    activeSelect.addEventListener('change', async () => {
      try {
        await renderTable({ category: readCategory(), active: activeSelect.value, source: sourceSelect.value, search: readSearch() });
      } catch (error) {
        filterError.textContent = error?.message ?? 'Filtro fallito';
      }
    });
    categoryInput.addEventListener('change', async () => {
      try {
        await renderTable({ category: readCategory(), active: activeSelect.value, source: sourceSelect.value, search: readSearch() });
      } catch (error) {
        filterError.textContent = error?.message ?? 'Filtro fallito';
      }
    });
    filters.appendChild(sourceSelect);
    filters.appendChild(activeSelect);
    filters.appendChild(categoryInput);
    filters.appendChild(searchInput);
    filters.appendChild(filterError);
    // Category chips from the read itself, like the prototype's tabs. The
    // same page values also feed the exact-value box suggestions — typing
    // any other exact value still works, it just goes to the server.
    const counts = new Map();
    for (const product of table.products) {
      const key = typeof product.category === 'string' && product.category !== '' ? product.category : null;
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const categoryOptions = doc.createElement('datalist');
    categoryOptions.setAttribute('id', 'catalog-category-options');
    for (const key of counts.keys()) {
      const option = doc.createElement('option');
      option.setAttribute('value', key);
      categoryOptions.appendChild(option);
    }
    filters.appendChild(categoryOptions);
    const bar = el('div', 'catalog-bar');
    const chips = el('div', 'catalog-chips');
    const chip = (label, value, count) => {
      const button = el('button', `catalog-chip${(category ?? '') === value ? ' active' : ''}`, label);
      if (count !== null) button.appendChild(el('span', 'catalog-chip-count', String(count)));
      button.addEventListener('click', () => { void renderTable({ category: value, active, source, search: readSearch() }); });
      chips.appendChild(button);
    };
    chip('Tutti', '', category ? null : table.products.length);
    for (const [key, count] of counts) chip(key, key, count);
    bar.appendChild(chips);
    bar.appendChild(filters);
    page.appendChild(bar);

    const list = el('div', 'catalog-list');
    const HEAD_LABELS = ['Prodotto', 'Categoria', 'Prezzo', 'Unità', 'Sconto max', 'Quantità', 'Fonte', 'Attivo'];
    const buildRow = (product) => {
      const row = el('div', 'catalog-row');
      if (product.productId !== undefined) row.setAttribute('data-product', String(product.productId));
      const cell = el('div', 'catalog-cell-name');
      cell.setAttribute('data-label', 'Prodotto');
      cell.appendChild(el('h3', undefined, product.name ?? 'Senza nome'));
      cell.appendChild(el('p', 'catalog-sku', product.sku ?? '—'));
      row.appendChild(cell);
      const categoryCell = el('p', 'catalog-category', product.category ?? '—');
      categoryCell.setAttribute('data-label', 'Categoria');
      row.appendChild(categoryCell);
      const priceCell = el('div', 'catalog-cell-price');
      priceCell.setAttribute('data-label', 'Prezzo');
      row.appendChild(priceCell);
      // One row per product, one column per value: no cell repeats its
      // column name. The unit reads in its own column; sconto max and
      // quantità read as bare values with an honest dash when absent.
      const fields = rowFieldsLine(product);
      const unitCell = el('p', 'catalog-unit', typeof product?.unit === 'string' && product.unit.trim() !== '' ? product.unit : '—');
      unitCell.setAttribute('data-label', 'Unità');
      row.appendChild(unitCell);
      const discountCell = el('p', 'catalog-max-discount', fields.discount);
      discountCell.setAttribute('data-label', 'Sconto max');
      row.appendChild(discountCell);
      const stockCell = el('p', 'catalog-stock', fields.stock);
      stockCell.setAttribute('data-label', 'Quantità');
      row.appendChild(stockCell);
      const meta = el('p', 'catalog-meta');
      meta.setAttribute('data-label', 'Fonte');
      meta.appendChild(el('span', `catalog-source catalog-source-${product.source === 'manual' ? 'manual' : 'provider'}`, sourceLabel(product.source)));
      row.appendChild(meta);
      const switchCell = el('div', 'catalog-cell-switch');
      switchCell.setAttribute('data-label', 'Attivo');
      // The switch itself states the flag (backlog:b44fe65ac3e5): no text
      // in the Attivo column repeats its name. Rows without actions (Stripe)
      // show the same switch read-only, so every row still states it.
      row.appendChild(switchCell);
      // Only Stripe-bound rows stay read-only: the write path refuses them
      // with PROVIDER_PRICE_READONLY. Imported rows from any other source
      // are operator-managed (the first edit takes them over), so the
      // "change it on Stripe" note names Stripe rows only — and only while
      // a Stripe source is actually connected, so no row promises a Stripe
      // edit that has nowhere to go. Row identity uses the same derivation
      // the server guard uses, so the two never disagree about a row.
      const stripeRow = String(product.source ?? '').toLowerCase().includes('stripe');
      const manageable = !stripeRow && typeof product.productId === 'string' && product.productId !== '';
      if (stripeRow && stripeIsConnected(summary)) {
        priceCell.appendChild(el('p', 'catalog-readonly', 'Sola lettura: si cambia su Stripe.'));
      }
      const offers = Array.isArray(product.offers) ? product.offers : [];
      if (offers.length === 0) {
        priceCell.appendChild(el('p', 'catalog-empty', 'Nessuna offerta.'));
      }
      // backlog:0bbd62834c5a: a product with several offers names each
      // price («Pacchetto 10 PT 350 €», «PT singola 40 €»), never two bare
      // amounts side by side; a single offer keeps the bare price, its name
      // being the product's own.
      const named = offers.length > 1;
      for (const offer of offers) {
        const offerBox = el('div', named ? 'catalog-offer catalog-offer-named' : 'catalog-offer');
        const offerState = offer.active === true ? '' : ' (non attiva)';
        offerBox.appendChild(el('p', 'catalog-offer-name', `${offer.name ?? 'Offerta'}${offerState}`));
        if (offer.quoteEligible === false) {
          offerBox.appendChild(el('p', 'catalog-ineligible', `Non quotabile: ${offer.unsupportedReason ?? 'modello non supportato'}`));
        }
        const components = Array.isArray(offer.components) ? offer.components : [];
        for (const component of components) {
          offerBox.appendChild(el('p', 'catalog-price', priceLine(component, offer.currency ?? undefined, components.length === 1)));
        }
        priceCell.appendChild(offerBox);
      }
      if (manageable) {
        priceCell.appendChild(renderPriceEditor(product));
        switchCell.appendChild(renderActiveToggle(product));
        switchCell.appendChild(renderRemoveAction(product));
      } else {
        const state = el('span', `catalog-switch catalog-switch-static${product.active === true ? ' on' : ''}`);
        state.setAttribute('role', 'img');
        state.setAttribute('aria-label', product.active === true ? 'Attivo' : 'Non attivo');
        switchCell.appendChild(state);
      }
      return row;
    };
    // Text filters repaint the rows in place (no refetch, focus stays in
    // the field); filters with no match are a gentle note with an action
    // (spec catalogo.md C19), never a blank table or a technical text.
    const paintList = (query, categoryQuery = '', sourceQuery = '') => {
      const q = String(query ?? '').trim();
      const rows = loaded.filter((product) => matchesSearch(product, query)
        && matchesLiveFilters(product, categoryQuery, sourceQuery));
      while (list.firstChild) list.removeChild(list.firstChild);
      const head = el('div', 'catalog-thead');
      for (const label of HEAD_LABELS) head.appendChild(el('span', undefined, label));
      list.appendChild(head);
      if (rows.length === 0 && (q !== '' || String(categoryQuery ?? '').trim() !== '' || String(sourceQuery ?? '').trim() !== '')) {
        const empty = el('div', 'catalog-no-results');
        empty.appendChild(el('p', undefined, q !== ''
          ? `Nessun risultato per «${q}». Prova con un altro nome o codice.`
          : 'Nessun risultato per questi filtri. Prova a svuotarli.'));
        const clearSearch = el('button', 'catalog-clear-search', 'Cancella ricerca');
        // 'Cancella ricerca' clears only the search text (review on #516
        // head 3cc943a0, P2): the Fonte menu and the category box still
        // name the server filter that produced the loaded page, so the
        // repaint keeps them — otherwise the menu would read Tutte over
        // rows the server filtered, and the next Filtra would silently
        // drop a filter the operator never removed.
        clearSearch.addEventListener('click', () => {
          searchInput.value = '';
          paintList('', category, sourceSelect.value ?? '');
        });
        empty.appendChild(clearSearch);
        list.appendChild(empty);
      } else if (rows.length === 0) {
        // An empty catalog is a gentle note with the action, never a bare
        // header (spec catalogo.md C19): the create form stays above.
        const empty = el('div', 'catalog-no-results');
        empty.appendChild(el('p', undefined, 'Nessun prodotto in catalogo. Usa «Aggiungi prodotto» per crearne uno.'));
        list.appendChild(empty);
      } else {
        for (const product of rows) list.appendChild(buildRow(product));
      }
      const n = rows.length;
      const filtered = q !== '' || String(categoryQuery ?? '').trim() !== '' || String(sourceQuery ?? '').trim() !== '';
      status.textContent = filtered
        ? `${n} ${n === 1 ? 'risultato' : 'risultati'} per i filtri.`
        : (loaded.length >= LIST_LIMIT
          ? `Mostrati i primi ${LIST_LIMIT} prodotti.`
          : `${loaded.length} ${loaded.length === 1 ? 'prodotto' : 'prodotti'}.`);
    };
    page.appendChild(list);
    paintList(search, category, source);
    page.appendChild(renderRulesBlock(schema));
  }

  return { renderTable };
}
