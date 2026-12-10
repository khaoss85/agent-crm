// @ts-check

import { AppError, NotFoundError, ValidationError, findStage, isOpenOfferStage, normalizeActor } from '../../core/index.js';
import { serializeCorrespondents, teamCorrespondents } from '../../core/sender-kind.js';
import { createBulkRunner } from './bulk.js';
import { createCleanupProposals } from './cleanup.js';
import { createErasureOperations, isErased, readErasedSubjects } from './erasure.js';
import { aggregateChannelOrigins } from './capability-channel-origins.js';
import { deriveCustomerStatus } from './customer-status.js';
import {
  CUSTOMER_CHANNELS, CUSTOMER_COLUMNS, CUSTOMER_IDENTITY_SCAN_LIMIT, CUSTOMER_LIST_CONTRACT, CUSTOMER_PAGE_SIZES,
  CUSTOMER_SCAN_LIMIT, CUSTOMER_SEARCH_COMPANY_RESERVE, CUSTOMER_SEARCH_SCAN_LIMIT,
  CUSTOMER_SORTS, CUSTOMER_VIEWS, PHONE_BEARING_SYSTEMS, PHONE_SEARCH_MIN_DIGITS,
  applyCustomerListQuery, awaitingReplyFor, channelWordsIn, filterCustomerRows,
  isDeletedCustomerRow,
  matchesSearch, normalizeCustomerFit, parseCustomerListQuery, phoneDigitsOf, searchMatchFields, searchNeedle, shapeCustomerRow,
} from './customers.js';
import { createCustomerDataExport } from './export.js';
import { IMPORT_MAPPING, REASON, mappingFingerprint, resolveBatch } from './import.js';
import { detectIssues } from './quality.js';
import { belongsToCustomer, canonicalClusterFor, coalescedProfileFor } from './profile.js';
// backlog:e80c6aee42c5 — the contact-fit scorer arrives as the `fitScorer`
// option (a plain function like `interactions`), never through an import:
// a domain package reaches another only through requires plus capability
// (AGENTS.md rule 9), so the intelligence-owned rule is handed over at
// composition and an absent scorer reads unavailable instead of breaking
// the load of this module.
import {
  CHANNEL_SYSTEMS, UNLINKABLE_SYSTEMS, createPolicyReader, createSubjectForRow, isNoCompany, isWinnerConflict,
  normalizeChannelHandle, recordCandidatePairs, recordExternalIdentityRow,
} from './sender.js';
import { requireSystem, safeString } from './normalize.js';
import {
  deciding, optional, orderedPair, resolvedNames, subjectFields, subjectKey, trusted,
} from './store.js';
import { ENRICHABLE_FIELDS } from './enrichment.js';

/**
 * **The application operations (ADR-032): import preview, import apply, bulk
 * apply, export, and the consolidated profile read.**
 *
 * These are application-scoped rather than record actions because none of them
 * belongs to a single record: an import is about a batch that may create the
 * very records it targets, a bulk spans many records, an export spans a whole
 * record set, and a profile spans every optional package that happens to be
 * composed. That is exactly the shape ADR-032 exists for, and the bounded
 * context it hands over — database, modules, events, config — is all they
 * take.
 *
 * The three properties worth stating once:
 *
 * - **preview writes nothing.** It resolves and returns receipts. No business
 *   record, no `customer-data` record, no audit entry, no event.
 * - **apply re-resolves inside its own transaction.** A preview is never an
 *   authorisation; the same resolution runs again against state as it is at
 *   commit time.
 * - **the profile reads.** It creates nothing, and a package that is not
 *   composed reads `available: false` with a reason rather than an empty list
 *   that would read as "this customer has none".
 */

/** Provenance for identities an operator holds by hand: outside any import run. */
const SUBJECT_PHONE_RUN_ID = 'subject-phone';

/** @param {any} runtime @param {any} registries */
/** Provenance for manually linked/unlinked identities: the scheda operator, not an import or sender run. */
const MANUAL_LINK_RUN_ID = 'manual-link';
const MANUAL_UNLINK_RUN_ID = 'manual-unlink';

/**
 * Validate a manual identity link/unlink request. Throws fail-closed before
 * anything is read or written: a missing or empty subject, a system outside
 * the allowed vocabulary, or an unshapable handle refuses with
 * ValidationError.
 *
 * Link and unlink share this one gate and differ only in vocabulary: link
 * keeps the sender whitelist (CHANNEL_SYSTEMS) while unlink accepts every
 * system a held row can carry (UNLINKABLE_SYSTEMS) — a held sms or gmail
 * row the card offers Scollega on must not end in a 400 from a shared
 * link-only check (backlog:826e377c).
 * @param {any} request
 * @param {ReadonlyArray<string>} allowedSystems
 */
function requireIdentityRequest(request, allowedSystems) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new ValidationError('an identity link needs a request object');
  }
  const resource = safeString(request.resource, 'resource', { max: 64, required: true });
  if (resource !== 'contact' && resource !== 'company') {
    throw new ValidationError('an identity link names a contact or a company subject', { field: 'resource' });
  }
  const id = safeString(request.id, 'id', { required: true });
  const system = requireSystem(String(request.system ?? '').toLowerCase());
  if (!allowedSystems.includes(/** @type {any} */ (system))) {
    throw new ValidationError(`system must be one of ${allowedSystems.join(', ')}`, { field: 'system' });
  }
  // The stored form is the sender's own normalization, so a manual link of
  // an observed handle meets the automatic row instead of doubling it.
  const externalId = normalizeChannelHandle(system, request.externalId);
  return { subject: { resource, id }, system, externalId };
}

/**
 * Validate a manual identity link request: sender vocabulary only.
 * @param {any} request
 */
function requireIdentityLink(request) {
  return requireIdentityRequest(request, CHANNEL_SYSTEMS);
}

/**
 * Validate a manual identity unlink request: every system a held row can
 * carry, so no offered Scollega ends in a 400.
 * @param {any} request
 */
function requireIdentityUnlink(request) {
  return requireIdentityRequest(request, UNLINKABLE_SYSTEMS);
}

/**
 * The named customer must exist: like the card, a link for a ghost record
 * answers NOT_FOUND, never a held identity pointing at nobody.
 * @param {{modules: any, names: any}} runtime @param {{resource: string, id: string}} subject
 */
async function requireLinkSubject({ modules, names }, subject) {
  const service = optional(modules, subject.resource);
  let record = null;
  if (service && typeof service.get === 'function') {
    try {
      record = await service.get(subject.id);
    } catch (error) {
      // A missing record reads as a ghost subject (NOT_FOUND below); any
      // other read failure (a storage outage behind `get`) must surface as
      // itself — mapping it to NOT_FOUND would mask the outage as a ghost
      // record and the operator would retry a link that can never succeed.
      if (error instanceof NotFoundError || error?.code === 'NOT_FOUND' || error?.status === 404) {
        record = null;
      } else {
        throw error;
      }
    }
  }
  if (!record) throw new NotFoundError(subject.resource === 'contact' ? 'Contact' : 'Company', subject.id);
  // An erased customer reads as gone: no identity is held for it (backlog:d271d723).
  if (await isErased({ modules, names }, subject.resource, subject.id)) {
    throw new NotFoundError(subject.resource === 'contact' ? 'Contact' : 'Company', subject.id);
  }
}

/**
 * The one source of truth for a manual identity link (backlog:826e377c).
 *
 * Round 1 let a released (superseded) handle be reclaimed by re-pointing
 * the row; round 2 showed the decision must run on the row as stored when
 * the link commits — a snapshot captured before a concurrent reclaim
 * committed is not an input here, so a late link can only lose with
 * IDENTITY_HELD_ELSEWHERE, never overwrite the winner. The caller reads
 * the fresh row inside its committing transaction and hands it in; there
 * is no other parameter for "what the row looked like earlier".
 * @param {{status?: unknown, subjectResource?: unknown, subjectId?: unknown} | null} fresh
 * @param {{resource: string, id: string}} subject
 * @param {string} system
 */
export function decideIdentityLinkStep(fresh, subject, system) {
  if (fresh && fresh.status === 'active') {
    const heldHere = fresh.subjectResource === subject.resource && fresh.subjectId === subject.id;
    if (!heldHere) {
      throw new AppError(`that ${system} handle is already linked to another customer`, {
        code: 'IDENTITY_HELD_ELSEWHERE', status: 409, details: { system },
      });
    }
    return 'already-linked';
  }
  return fresh ? 'reactivate' : 'create';
}

/**
 * The one source of truth for a manual identity unlink (backlog:826e377c).
 *
 * The mirror of decideIdentityLinkStep: the decision runs on the row as
 * stored when the unlink commits, inside the committing transaction — never
 * on an authorization read taken before it. A late confirm after a
 * concurrent reclaim committed finds the row superseded, gone, or held
 * elsewhere and refuses with NOT_FOUND instead of superseding the winner's
 * freshly linked row. Anything but the active row held by this subject
 * answers NOT_FOUND, never another customer's state.
 * @param {{status?: unknown, subjectResource?: unknown, subjectId?: unknown} | null} fresh
 * @param {{resource: string, id: string}} subject
 */
export function decideIdentityUnlinkStep(fresh, subject) {
  if (!fresh || fresh.status !== 'active') return 'missing';
  const heldHere = fresh.subjectResource === subject.resource && fresh.subjectId === subject.id;
  return heldHere ? 'unlink' : 'missing';
}

export function createCustomerDataOperations({ database, modules, events, config, core, policy, names, followUpProvider = null, interactions = null, fitScorer = null, pipelines = null }) {
  if (!database || !modules || !events) {
    throw new ValidationError('customer-data operations need database, modules and events');
  }
  if (!policy || typeof policy.resolve !== 'function') {
    throw new ValidationError('customer-data operations need the declared match policy');
  }

  /**
   * The read side the policy resolves against. It is built per call so a
   * resolution always sees current state — never a cached view captured when
   * the operation was composed. Shared with the channel sender resolution.
   */
  const readerFor = () => createPolicyReader({ modules, names, core });

  const erasure = createErasureOperations({ database, modules, events, core, names });

  /**
   * Shared summary shape for both preview and apply.
   *
   * A preview resolves read-only, so a row that would create a record
   * carries `subject: null` with `willCreate: true` — nothing exists yet.
   * An apply creates those records inside its transaction, so it fills the
   * same receipts with the created subjects (backlog:273de560): a caller
   * that navigates to the new scheda needs the id, not a second lookup.
   */
  const summarize = (resolution, mode, runId = null, subjectsBy = null) => ({
    mode,
    runId,
    system: resolution.system,
    acceptance: resolution.acceptance,
    mapping: { name: IMPORT_MAPPING.name, version: IMPORT_MAPPING.version, fingerprint: mappingFingerprint() },
    policy: { name: policy.name, version: policy.version, fingerprint: policy.fingerprint },
    idempotencyKey: resolution.idempotencyKey,
    counts: resolution.counts,
    receipts: resolution.receipts.map((receipt) => Object.freeze({
      index: receipt.index,
      outcome: receipt.outcome,
      reasonCode: receipt.reasonCode,
      reason: receipt.reason,
      matchRule: receipt.rule,
      subject: subjectsBy?.get(receipt.index) ?? receipt.subject ?? null,
      candidates: receipt.candidates ?? [],
      willCreate: Boolean(receipt.created),
    })),
    limitations: LIMITATIONS,
  });

  /**
   * The import-apply write path with no transaction of its own: resolve
   * authoritatively, then write the run, the rows, the identities, the
   * candidates and the findings. The caller holds the single enclosing
   * `database.transactionAsync` — the public apply opens one, and the
   * phrase apply (backlog:434cc39a) opens one around the customer, the
   * definitions and the values together, so a refusal anywhere rolls
   * everything back. Returns the public receipt shape plus the run
   * coordinates the caller emits after its own commit.
   */
  const importInTransaction = async (request) => {
    const actor = normalizeActor(request?.actor);
    // Re-resolve authoritatively. A preview handed in by the caller is
    // deliberately ignored: stale readiness authorises nothing.
    const resolution = await resolveBatch({ request, policy, reader: readerFor() });

    if (resolution.acceptance === 'all_or_nothing' && resolution.counts.rejected + resolution.counts.skipped > 0) {
      throw new AppError(
        `This import is all-or-nothing and ${resolution.counts.rejected + resolution.counts.skipped} of ${resolution.counts.rows} rows could not be accepted, so nothing was written`,
        {
          code: 'IMPORT_NOT_FULLY_ACCEPTABLE', status: 409,
          details: Object.freeze({ counts: resolution.counts, firstProblemRow: resolution.receipts.find((r) => r.outcome !== 'accepted')?.index ?? null }),
        },
      );
    }

    const runs = trusted(modules, names.run);
    const existing = (await runs.listWhere({ idempotencyKey: resolution.idempotencyKey }))[0];
    if (existing) {
      // Same payload → same run. A *different* payload cannot reach here:
      // the key is derived from the payload itself. The stored rows carry
      // the subjects the first apply created, so a replay answers the same
      // shape as the original — never accepted with a missing subject.
      const stored = await trusted(modules, names.row).listWhere({ runId: existing.id });
      return Object.freeze({
        receipt: Object.freeze({
          ...summarize(resolution, 'apply', existing.id, subjectsByIndex(stored)),
          replayed: true,
          writes: 'nothing new — this exact import was already applied, and its run is returned unchanged',
        }),
        runId: existing.id,
        system: resolution.system,
        counts: resolution.counts,
      });
    }

    const run = await runs.createManaged({
      sourceKey: `customer-import:${resolution.idempotencyKey}`,
      idempotencyKey: resolution.idempotencyKey,
      system: resolution.system,
      mapping: IMPORT_MAPPING.name,
      mappingVersion: IMPORT_MAPPING.version,
      mappingFingerprint: mappingFingerprint(),
      policy: policy.name,
      policyVersion: policy.version,
      policyFingerprint: policy.fingerprint,
      acceptance: resolution.acceptance,
      status: 'applied',
      rowCount: resolution.counts.rows,
      acceptedCount: resolution.counts.accepted,
      rejectedCount: resolution.counts.rejected,
      skippedCount: resolution.counts.skipped,
      candidateCount: 0,
      issueCount: 0,
      actorType: actor.type,
      actorId: actor.id,
      appliedAt: new Date().toISOString(),
    }, { actor });

    let candidateCount = 0;
    let issueCount = 0;
    const createdSubjects = new Map();

    for (const receipt of resolution.receipts) {
      let subject = receipt.subject ?? null;

      // Create the record the row names, when nothing matched it.
      if (receipt.outcome === 'accepted' && receipt.created) {
        subject = await createSubjectFor(receipt.row, actor);
        createdSubjects.set(receipt.index, subject);
      }

      await trusted(modules, names.row).createManaged({
        sourceKey: `customer-import-row:${run.id}:${receipt.index}`,
        runId: run.id,
        rowIndex: receipt.index,
        inputDigest: receipt.inputDigest,
        outcome: receipt.outcome,
        reasonCode: receipt.reasonCode,
        reason: receipt.reason,
        matchRule: receipt.rule,
        ...subjectFields(subject ?? { resource: 'none', id: 'none', owner: 'host', ownerPackage: null, label: null }),
        createdSubject: Boolean(receipt.created),
      }, { actor });

      // External identity: recorded for every accepted row that carries one.
      if (receipt.outcome === 'accepted' && subject && receipt.row?.externalId) {
        await recordExternalIdentity(receipt.row, subject, run.id, actor);
      }

      // Ambiguity becomes a candidate for a human, never a decision.
      if (receipt.outcome === 'skipped' && receipt.reasonCode === REASON.AMBIGUOUS) {
        candidateCount += await recordCandidates(receipt, run.id, actor);
      }
    }

    // Data-quality findings from this run's own evidence.
    issueCount = await recordIssues({ resolution, runId: run.id, actor });

    await runs.applyManaged(run.id, { candidateCount, issueCount }, { actor });
    return Object.freeze({
      receipt: Object.freeze({
        ...summarize(resolution, 'apply', run.id, createdSubjects),
        replayed: false,
        candidateCount,
        issueCount,
      }),
      runId: run.id,
      system: resolution.system,
      counts: resolution.counts,
    });
  };

  return {
    /**
     * Import preview. **Writes nothing** — the whole point of the surface.
     * @param {any} request
     */
    async previewCustomerImport(request) {
      const resolution = await resolveBatch({ request, policy, reader: readerFor() });
      return Object.freeze({
        ...summarize(resolution, 'preview'),
        writes: 'nothing — this is a preview, and it records neither business data nor an import run',
      });
    },

    /**
     * Import apply. Human-or-agent, but every write is inside one transaction
     * and the resolution is recomputed here rather than trusted from a caller.
     * @param {any} request
     */
    async applyCustomerImport(request) {
      const applied = await database.transactionAsync(() => importInTransaction(request));
      events.emit?.('customer-data.import.applied', {
        runId: applied.runId, system: applied.system, counts: applied.counts,
      });
      return applied.receipt;
    },

    /**
     * INTERNAL to this package (backlog:434cc39a): the import-apply write
     * path without a transaction of its own. The caller MUST already hold
     * `database.transactionAsync` — nested outer transactions are refused
     * on one connection, so the phrase apply opens the single enclosing
     * transaction and this path joins it. Never call it outside one: a
     * refusal partway through would leave the earlier rows committed.
     * @param {any} request
     */
    async applyCustomerImportInTransaction(request) {
      return importInTransaction(request);
    },

    /**
     * Bulk-apply one of this package's human decisions across many records.
     * One transaction per item, one receipt per item, and a run that reads
     * `partial` when not every item applied. See `./bulk.js` for the
     * resume and replay discipline.
     * @param {any} request
     */
    async applyBulkCustomerAction(request) {
      return createBulkRunner({ database, modules, events, config, core, policy, names })
        .applyBulkAction(request);
    },

    /**
     * Export one of this package's managed record sets: counted first,
     * refused rather than truncated, complete or not at all. Writes nothing.
     * @param {any} request
     */
    async exportCustomerRecords(request) {
      return createCustomerDataExport({ database, modules, events, config })
        .exportCustomerRecords(request);
    },

    /**
     * The consolidated, read-only profile. Creates nothing.
     * @param {{resource?: string, id?: string}} request
     */
    async readCustomerProfile(request) {
      const resource = request?.resource;
      const id = request?.id;
      if (typeof resource !== 'string' || typeof id !== 'string' || resource === '' || id === '') {
        throw new ValidationError('a profile read needs a subject resource and id', { field: 'id' });
      }
      // An erased customer reads as gone on the direct link (backlog:d271d723).
      if (await isErased({ modules, names }, resource, id)) {
        throw new AppError('cliente non trovato', { code: 'CUSTOMER_ERASED', status: 404 });
      }
      return coalescedProfileFor({ modules, core, names, subject: { resource, id } });
    },

    /**
     * Erase one customer for good (backlog:d271d723, validazione B6).
     * A human decision with an explicit confirmation: anonymizes what is
     * writable, records it in the append-only erasure log and excludes the
     * subject from every product read. Refuses with 409 when signed
     * business (orders, contracts, subscriptions) must be kept.
     * @param {any} request
     */
    async eraseCustomer(request) {
      return erasure.eraseCustomer(request);
    },

    /**
     * The enrichment read for the scheda cliente (BO-F4-03): every active
     * enriched field of the customer's whole cluster — linked identities
     * included — each with the free source that filled it and its
     * observation date, plus the opt-out state of the subject. Creates
     * nothing: enrichment rows land only through the enrichment action,
     * which refuses opted-out subjects before writing. A manually entered
     * value always wins by construction (enrichment never writes the
     * record), so these rows are the fallback the scheda shows — each
     * citing its source, never a sourceless value.
     * @param {{resource?: string, id?: string}} request
     */
    async readCustomerEnrichment(request) {
      const resource = request?.resource;
      const id = request?.id;
      if (typeof resource !== 'string' || typeof id !== 'string' || resource === '' || id === '') {
        throw new ValidationError('an enrichment read needs a subject resource and id', { field: 'id' });
      }
      // The whole cluster, not just the named record: enriched fields hang
      // off member contacts while the scheda may name the company.
      const cluster = await canonicalClusterFor({ modules, names, subject: { resource, id } });
      const memberIndex = new Map(cluster.members.map((member, index) => [subjectKey(member), index]));
      const fieldOrder = new Map(ENRICHABLE_FIELDS.map((field, index) => [field, index]));
      const enrichedSvc = trusted(modules, names.enriched);
      const collected = [];
      for (const member of cluster.members) {
        const rows = await deciding(enrichedSvc, {
          subjectResource: member.resource, subjectId: member.id, status: 'active',
        });
        for (const row of rows) {
          collected.push(Object.freeze({
            subject: Object.freeze({ resource: member.resource, id: member.id }),
            field: row.field,
            value: row.value,
            source: row.source,
            sourceDetail: row.sourceDetail ?? null,
            observedAt: row.observedAt,
          }));
        }
      }
      collected.sort((a, b) => (
        (memberIndex.get(subjectKey(a.subject)) ?? 0) - (memberIndex.get(subjectKey(b.subject)) ?? 0)
        || (fieldOrder.get(a.field) ?? ENRICHABLE_FIELDS.length) - (fieldOrder.get(b.field) ?? ENRICHABLE_FIELDS.length)
        || String(a.source).localeCompare(String(b.source))
      ));
      const optOut = (await deciding(trusted(modules, names.optOut), {
        subjectResource: resource, subjectId: id,
      }))[0] ?? null;
      return Object.freeze({
        customerEnrichmentContract: 1,
        subject: Object.freeze({ resource, id }),
        linked: cluster.linked,
        optedOut: optOut
          ? Object.freeze({ reason: optOut.reason ?? null, optedOutAt: optOut.optedOutAt ?? null })
          : null,
        items: Object.freeze(collected),
      });
    },

    /**
     * The customer list (BO-F1-05): one server page over the host contact and
     * company records, enriched from the same reads the scheda uses. Creates
     * nothing. Every read behind a row is a complete exact-match query except
     * the host scan itself, which is a bounded display read: when the bound
     * truncates it the answer says `complete: false` and the total is a
     * floor, never an exact count.
     * @param {any} request
     */
    async listCustomerRecords(request) {
      return listCustomerRecords({ modules, core, names, interactions, fitScorer, pipelines }, request);
    },

    /**
     * Channel origins (BO-F6-13, slice 2): new customers per origin channel
     * and ISO week from the active external-identity rows. Creates nothing.
     * The same pure aggregation the `customer-channel-origins@1` capability
     * answers, so the pilot route and any declared consumer read identical
     * numbers by construction.
     * @param {any} request ignored: the aggregate is whole-table by design
     */
    async countCustomerChannelOrigins(request) {
      void request;
      // A correctness read, never a display page: see `deciding` in store.js.
      const rows = await deciding(trusted(modules, names.identity), { status: 'active' });
      const { origins, undated } = aggregateChannelOrigins(rows);
      return Object.freeze({ origins, undated });
    },

    /**
     * Record one operator-held phone number beside a contact or company
     * (voce 105563eea902: the scheda cliente's "Aggiungi telefono").
     *
     * One identifier names one record, once — the same promise the sender
     * resolution keeps: a number already held beside the same subject
     * refreshes its sighting, while a number held beside another subject
     * refuses 409 PHONE_ALREADY_HELD instead of being re-linked. The check
     * and the write run inside one transaction and the uniqueness loser
     * replays the winner, so two operators adding the same number race
     * safely. E.164 only: «Chiama» dials the stored value, so a number the
     * card cannot dial is refused here instead of stored as a dead button.
     * @param {any} request
     */
    async recordSubjectPhone(request) {
      const actor = normalizeActor(request?.actor);
      if (actor.type !== 'user') {
        // The same human-actor boundary as the scheda's "Aggiungi nota":
        // inlined, not imported — a domain package reaches another only
        // through requires + capability, never through a source import
        // (docs/PACKAGE_AUTHORING.md), and core owns no human-actor helper.
        throw new AppError('Recording a subject phone is a human decision', {
          code: 'HUMAN_APPROVAL_REQUIRED', status: 403,
        });
      }
      const resource = request?.resource;
      if (resource !== 'contact' && resource !== 'company') {
        throw new AppError('a subject phone needs a contact or company subject', {
          code: 'CUSTOMER_DATA_PHONE_SUBJECT_INVALID', status: 400,
        });
      }
      const id = request?.id;
      if (typeof id !== 'string' || id.trim() === '') {
        throw new ValidationError('a subject phone needs the subject id', { field: 'id' });
      }
      const externalId = normalizeChannelHandle('phone', request?.phone);
      if (!/^\+[1-9]\d{6,14}$/.test(externalId)) {
        // The card dials exactly this shape (toDialablePhone in
        // packages/customer-hub/src/card.js, mirrored here rather than
        // imported: neither package may source-import the other). A stored
        // number that cannot dial would render a dead «Chiama».
        throw new ValidationError(
          'the phone number must be callable E.164 (+ followed by 7-15 digits): the scheda dials exactly this',
          { field: 'phone' },
        );
      }
      const subject = {
        resource, id: id.trim(), owner: 'host', ownerPackage: null, label: null,
      };
      const sourceKey = `phone:${externalId}`;
      const heldBy = (row) => row !== null && typeof row === 'object'
        ? { resource: row.subjectResource, id: row.subjectId } : null;
      return database.transactionAsync(async () => {
        const identities = trusted(modules, names.identity);
        const seen = (await deciding(identities, { sourceKey }))[0] ?? null;
        if (seen !== null) {
          const holder = heldBy(seen);
          if (holder === null || holder.resource !== resource || holder.id !== subject.id) {
            throw new AppError('This phone number is already held beside another customer', {
              code: 'PHONE_ALREADY_HELD', status: 409,
            });
          }
        }
        let outcome;
        try {
          outcome = await recordExternalIdentityRow({
            modules, names, system: 'phone', externalId, subject,
            runId: SUBJECT_PHONE_RUN_ID, actor,
          });
        } catch (error) {
          if (!isWinnerConflict(error)) throw error;
          const winner = (await deciding(trusted(modules, names.identity), { sourceKey }))[0] ?? null;
          const holder = heldBy(winner);
          if (holder !== null && holder.resource === resource && holder.id === subject.id) {
            outcome = 'refreshed';
          } else {
            throw new AppError('This phone number is already held beside another customer', {
              code: 'PHONE_ALREADY_HELD', status: 409,
            });
          }
        }
        if (outcome === 'refreshed') {
          // A concurrent hold beside another customer may have committed
          // between the pre-check above and the write: the shared row
          // helper refreshes any sighting, so the holder is re-read inside
          // the same transaction and a foreign row refuses 409 instead of
          // reporting success for it. The throw rolls the foreign refresh
          // back with the transaction — no sighting is bumped, and the
          // number never lands on the wrong card.
          const current = (await deciding(trusted(modules, names.identity), { sourceKey }))[0] ?? null;
          const holder = heldBy(current);
          if (holder === null || holder.resource !== resource || holder.id !== subject.id) {
            throw new AppError('This phone number is already held beside another customer', {
              code: 'PHONE_ALREADY_HELD', status: 409,
            });
          }
        }
        return Object.freeze({
          outcome, system: 'phone', externalId,
          subject: Object.freeze({ resource, id: subject.id }),
        });
      });
    },

    /**
     * Propose data-cleanup corrections (backlog:4c8bd203): scan the stored
     * records and open one «Da fare» task per finding through the composed
     * work follow-up@1 edge, plus deterministic duplicate-candidate rows for
     * the merge suspects. Proposals only — never a contact, company or
     * identity row: the merge, the completion and the next step happen
     * through the existing governed writes after a human confirms.
     * @param {{actor?: unknown}} [request]
     */
    async proposeDataCleanup(request) {
      const receipt = await createCleanupProposals({
        database, modules, policy, names, followUpProvider,
      }).proposeDataCleanup(request);
      // The proof a worker log line quotes (backlog:088b639d96a2): when the
      // scan ran, on how many records, with how many proposals. The space id
      // and the log line itself belong to the caller (the pilot worker).
      events.emit?.('customer-data.cleanup.proposed', {
        operation: receipt.operation,
        at: receipt.at,
        complete: receipt.complete,
        scope: receipt.scope,
        counts: receipt.counts,
      });
      return receipt;
    },

    /**
     * Manually link one channel identity to the customer named on the
     * scheda (backlog:826e377c): the operator saw the number, handle or
     * address in the customer's messages and records it as a held
     * `external-identity`, with their own actor on the write. The stored
     * form is `normalizeChannelHandle`, the same normalization the sender
     * resolution records — so a manual link of an observed handle replays
     * the automatic row instead of doubling it. A handle actively held by
     * another customer refuses with IDENTITY_HELD_ELSEWHERE, never by
     * touching the other customer's row. A superseded row names nobody
     * (the unlink contract), so linking re-points and reactivates that row
     * for the linking subject — even a different customer reclaiming a
     * released handle — instead of refusing forever.
     * @param {any} request
     */
    async linkCustomerIdentity(request) {
      const { subject, system, externalId } = requireIdentityLink(request);
      const actor = normalizeActor(request?.actor);
      const identities = trusted(modules, names.identity);
      const sourceKey = `${system}:${externalId}`;
      const now = new Date().toISOString();
      const heldHere = (row) => row?.subjectResource === subject.resource && row?.subjectId === subject.id;
      const shape = (outcome, extra = {}) => Object.freeze({
        outcome, replayed: false, reactivated: false,
        subject: Object.freeze({ ...subject }),
        system, externalId, sourceKey, ...extra,
      });
      const write = async () => {
        // The customer is re-read inside the committing transaction: a record
        // erased or deleted since the card loaded must not receive a write.
        await requireLinkSubject({ modules, names }, subject);
        // The decision reads the row inside the committing transaction:
        // nothing captured before it (in particular a superseded snapshot
        // taken before a concurrent reclaim committed) reaches decide().
        const fresh = (await deciding(identities, { sourceKey }))[0] ?? null;
        const step = decideIdentityLinkStep(fresh, subject, system);
        if (step === 'already-linked') return shape('already-linked', { replayed: true });
        if (step === 'reactivate') {
          // A superseded row names nobody, so linking re-points it at the
          // linking subject and reactivates it — the same subject healing an
          // unlink, or a new customer reclaiming a released handle. The
          // sourceKey stays unique, so no second row is ever written. The
          // first sighting stays the row's own: the sender refresh path
          // preserves firstObserved and only touches lastObserved, and a
          // manual relink must not rewrite when the handle was first seen —
          // otherwise a later audit cannot tell the original sighting from
          // the relink. Only the latest sighting moves to this write.
          await identities.applyManaged(fresh.id, {
            ...subjectFields(subject),
            status: 'active',
            lastObservedRunId: MANUAL_LINK_RUN_ID, lastObservedAt: now,
          }, { actor });
          return shape('linked', { reactivated: true });
        }
        await identities.createManaged({
          sourceKey, system, externalId,
          ...subjectFields(subject),
          status: 'active',
          firstObservedRunId: MANUAL_LINK_RUN_ID, lastObservedRunId: MANUAL_LINK_RUN_ID,
          firstObservedAt: now, lastObservedAt: now,
        }, { actor });
        return shape('linked');
      };
      try {
        return await database.transactionAsync(write);
      } catch (error) {
        if (!isWinnerConflict(error)) throw error;
        // A concurrent link won: replay the winner, never a second row.
        const winner = (await deciding(identities, { sourceKey }))[0] ?? null;
        if (winner && winner.status === 'active' && heldHere(winner)) {
          return shape('already-linked', { replayed: true });
        }
        throw new AppError(`that ${system} handle is already linked to another customer`, {
          code: 'IDENTITY_HELD_ELSEWHERE', status: 409, details: { system },
        });
      }
    },

    /**
     * Manually unlink one channel identity from the customer named on the
     * scheda (backlog:826e377c): the held row moves `active` → `superseded`
     * with the operator's actor on the write — a superseded identity names
     * nobody anymore, so the profile, the card and the list stop reading it
     * without deleting the observation. Only the row held by this subject
     * unlinks; anything else (unknown handle, another customer's handle,
     * already unlinked) answers NOT_FOUND, never another customer's state.
     * @param {any} request
     */
    async unlinkCustomerIdentity(request) {
      const { subject, system, externalId } = requireIdentityUnlink(request);
      const actor = normalizeActor(request?.actor);
      const identities = trusted(modules, names.identity);
      const sourceKey = `${system}:${externalId}`;
      const now = new Date().toISOString();
      // The authorization reads the row inside the committing transaction:
      // a confirm authorized before a concurrent reclaim committed re-reads
      // and refuses NOT_FOUND instead of superseding the winner's row.
      await database.transactionAsync(async () => {
        // The customer is re-read inside the committing transaction: a record
        // erased or deleted since the card loaded must not receive a write.
        await requireLinkSubject({ modules, names }, subject);
        const fresh = (await deciding(identities, { sourceKey }))[0] ?? null;
        if (decideIdentityUnlinkStep(fresh, subject) !== 'unlink') {
          throw new NotFoundError('external-identity', sourceKey);
        }
        await identities.applyManaged(fresh.id, {
          status: 'superseded', lastObservedRunId: MANUAL_UNLINK_RUN_ID, lastObservedAt: now,
        }, { actor });
      });
      return Object.freeze({
        outcome: 'unlinked',
        subject: Object.freeze({ ...subject }),
        system, externalId, sourceKey,
      });
    },
  };

  /** Create the Company/Contact this row names, through the core adapters. Shared with the sender resolution. */
  async function createSubjectFor(row, actor) {
    // An empty Azienda stays empty (production 07/11): the import never
    // turns the email domain into a company.
    return createSubjectForRow(core, row, actor, { companyFromEmail: false });
  }

  async function recordExternalIdentity(row, subject, runId, actor) {
    await recordExternalIdentityRow({
      modules, names, system: row.system, externalId: row.externalId, subject, runId, actor,
    });
  }

  async function recordCandidates(receipt, runId, actor) {
    const list = receipt.candidates ?? [];
    const pairs = [];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        pairs.push(orderedPair(list[i], list[j]));
      }
    }
    return recordCandidatePairs({
      modules, names, policy, pairs, rule: receipt.rule, evidence: receipt.reason, runId, actor,
    });
  }

  async function recordIssues({ resolution, runId, actor }) {
    const issues = trusted(modules, names.issue);
    const found = await detectIssues({ resolution, modules, names });
    let written = 0;
    for (const issue of found) {
      const sourceKey = `issue:${issue.kind}:${issue.subject ? subjectKey(issue.subject) : `run:${runId}:${issue.index ?? 0}`}`;
      if ((await issues.listWhere({ sourceKey }))[0]) continue;
      await issues.createManaged({
        sourceKey,
        kind: issue.kind,
        ...subjectFields(issue.subject ?? { resource: 'none', id: 'none', owner: 'host', ownerPackage: null, label: null }),
        evidence: issue.evidence,
        detector: issue.detector,
        detectorVersion: 1,
        detectedByRunId: runId,
        detectedAt: new Date().toISOString(),
        status: 'open',
        resolutionReason: null,
        decidedByType: null,
        decidedById: null,
        decidedAt: null,
      }, { actor });
      written += 1;
    }
    return written;
  }
}

/**
 * Rebuild the subject envelope for each stored row of an already-applied
 * run, so a replayed apply answers the same receipts as the original —
 * including the subjects the first apply created (backlog:273de560).
 * @param {Array<any>} storedRows
 */
function subjectsByIndex(storedRows) {
  const byIndex = new Map();
  for (const row of storedRows ?? []) {
    if (!row || row.subjectResource === 'none' || row.subjectResource == null || row.subjectId == null) continue;
    byIndex.set(row.rowIndex, Object.freeze({
      resource: row.subjectResource,
      id: row.subjectId,
      owner: row.subjectOwner ?? 'host',
      ownerPackage: row.subjectOwnerPackage ?? null,
      label: row.subjectLabel ?? null,
    }));
  }
  return byIndex;
}

/**
 * One record by exact id, or null when it cannot be read (backlog:7d82fd84):
 * an identity that points at a deleted record must not break the search —
 * its subject is skipped, never invented.
 * @param {{get?: unknown}} service contact or company service
 * @param {unknown} id
 */
async function exactSubjectRecord(service, id, spaceId = 'unknown') {
  if (!service || typeof service.get !== 'function' || typeof id !== 'string' || id === '') return null;
  try {
    return await service.get(id);
  } catch (error) {
    // A subject that cannot be read is skipped, never invented — but the
    // cause is logged with the space, so a failure nobody can diagnose is
    // impossible (review agent-crm#707: swallowed identity-store errors).
    console.error(
      `[accordo] customer search subject unreadable: ${error?.name ?? 'Error'} ${error?.code ?? ''} (space ${spaceId})`.trim(),
    );
    return null;
  }
}

/**
 * The subjects behind a digit-only search (backlog:7d82fd84, review #678
 * giro-2 P3): the needle's joined digits name a phone number, so the held
 * identities are scanned for the digit substring on phone-bearing systems.
 * The digits are the needle's numeric words joined (so «Ada 333» scans for
 * «333»); a full number (7 or more digits, the E.164 minimum the scheda
 * dials) is also looked up by exact identity key — complete by
 * construction, so a number past every scan bound is still found. The
 * substring scan is bounded (CUSTOMER_IDENTITY_SCAN_LIMIT over the identity
 * display page, newest first), never the whole table; past it the answer
 * stays complete:false. Without an identity service, or without digits in
 * the needle, no subject: never an invented match. The name half of a mixed
 * query is enforced later by the row filter, which matches the same
 * phone-substring rule.
 * @param {{modules: any, names: any}} runtime
 * @param {Array<string>} needle from searchNeedle
 * @param {unknown} spaceId the space being searched, for the failure log
 * @param {unknown} rawQuery the unparsed query text: a pasted number keeps
 *   its separators here, so the exact lookup below can probe the stored
 *   legacy format as typed (review agent-crm#707: formatted identities)
 */
async function phoneIdentitySubjects({ modules, names }, needle, spaceId = 'unknown', rawQuery = '') {
  if (!Array.isArray(needle) || needle.length === 0) return [];
  const digits = needle.filter((word) => /^[0-9]+$/.test(word)).join('');
  if (digits.length < PHONE_SEARCH_MIN_DIGITS) return [];
  const identitySvc = optional(modules, names?.identity);
  if (!identitySvc) return [];
  const found = new Map();
  const keep = (resource, id) => {
    if ((resource === 'contact' || resource === 'company') && typeof id === 'string' && id !== '') {
      found.set(`${resource}:${id}`, { resource, id });
    }
  };
  const logSwallowed = (error, what) => {
    // A degraded identity read never silences its cause (review
    // agent-crm#707): the search reaches less far, and the log names the
    // error, its code and the space.
    console.error(
      `[accordo] customer phone ${what} unreadable: ${error?.name ?? 'Error'} ${error?.code ?? ''} (space ${spaceId})`.trim(),
    );
  };
  // A full number is looked up by exact key, per phone-bearing system: an
  // exact read is complete, so a number past every bound is still found.
  // Stored phone identities keep the leading `+` (normalizeChannelHandle),
  // but legacy rows may not — and legacy sms/voice/tel/mobile rows keep the
  // separators as typed (trimmed, never compacted). So besides the compact
  // `+<digits>` and bare `<digits>` forms, probe the pasted number as typed:
  // a user pasting '+39 333 1234567' finds the legacy row stored exactly
  // that way. Every candidate needs 7 or more digits (the E.164 minimum the
  // scheda dials), so a short query never fans out into exact reads.
  if (digits.length >= 7 && typeof identitySvc.listWhere === 'function') {
    const candidates = new Set([`+${digits}`, digits]);
    for (const token of String(rawQuery ?? '').match(/\+?[0-9][0-9 ()\-./]*/g) ?? []) {
      const typed = token.trim().replace(/[ ()\-./]+$/, '');
      const compact = typed.replace(/[^0-9]/g, '');
      if (compact.length >= 7) {
        candidates.add(typed);
        candidates.add(`+${compact}`);
        candidates.add(compact);
      }
    }
    for (const system of PHONE_BEARING_SYSTEMS) {
      for (const externalId of candidates) {
        try {
          for (const row of await identitySvc.listWhere({ sourceKey: `${system}:${externalId}` })) {
            if (row?.status === 'active' || row?.status == null) keep(row?.subjectResource, row?.subjectId);
          }
        } catch (error) {
          // An identity shape the service does not declare stays unread,
          // never misread — the substring scan below still runs.
          logSwallowed(error, 'exact identity lookup');
        }
      }
    }
  }
  // Partial digits match as a substring of the held number's digits, over
  // one bounded identity read (the record service's display page, newest
  // first, clamped by its own cap). A null status is a legacy row from
  // before status was recorded: it reads like an active one, here and where
  // the row is shaped below — otherwise an exact hit above would lose its
  // phone value downstream (review agent-crm#707: null-status tolerance).
  try {
    const rows = typeof identitySvc.list === 'function'
      ? await identitySvc.list({ limit: CUSTOMER_IDENTITY_SCAN_LIMIT })
      : [];
    for (const row of rows ?? []) {
      if (row?.status !== 'active' && row?.status != null) continue;
      if (!PHONE_BEARING_SYSTEMS.includes(String(row?.system ?? '').toLowerCase())) continue;
      if (!phoneDigitsOf(row?.externalId).includes(digits)) continue;
      keep(row?.subjectResource, row?.subjectId);
      if (found.size >= CUSTOMER_SCAN_LIMIT) break;
    }
  } catch (error) {
    // An unreadable identity scan leaves the exact lookups above: a phone
    // search never refuses, it only reaches less far.
    logSwallowed(error, 'identity scan');
  }
  return [...found.values()];
}

/**
 * The customer keys one list row can name (backlog:120f2994, production
 * 14/11: the Clienti search answered 503 after 30 s). The same fields
 * `belongsToCustomer` reads — contact, company, opportunity and the
 * subject link — so the candidate set below always covers every row the
 * rule would keep, and the rule itself still decides.
 * @param {any} row
 */
function customerRowKeys(row) {
  if (row === null || typeof row !== 'object') return [];
  const keys = [];
  if (row.contactId !== null && row.contactId !== undefined && row.contactId !== '') {
    keys.push(`contact:${row.contactId}`);
  }
  if (row.companyId) keys.push(`company:${row.companyId}`);
  if (row.opportunityId) keys.push(`opp:${row.opportunityId}`);
  if ((row.subjectResource === 'contact' || row.subjectResource === 'company')
    && row.subjectId !== null && row.subjectId !== undefined && row.subjectId !== '') {
    keys.push(`${row.subjectResource}:${row.subjectId}`);
  }
  return keys;
}

/**
 * One pass over a row set, bucketed by customer key (backlog:120f2994).
 * @param {Array<any>} rows
 */
function indexRowsByCustomer(rows) {
  const byKey = new Map();
  const list = Array.isArray(rows) ? rows : [];
  for (let at = 0; at < list.length; at += 1) {
    for (const key of customerRowKeys(list[at])) {
      let bucket = byKey.get(key);
      if (bucket === undefined) {
        bucket = [];
        byKey.set(key, bucket);
      }
      bucket.push(at);
    }
  }
  return { rows: list, byKey };
}

/**
 * The rows of one customer out of a bucketed set (backlog:120f2994): only
 * the buckets its keys name are visited, the survivors keep their source
 * order, and `mine` — the same `belongsToCustomer` predicate the full scan
 * used, contact-scoped narrowing included — still decides each row.
 * @param {{rows: Array<any>, byKey: Map<string, Array<number>>}} indexed
 * @param {Array<string>} keys
 * @param {(row: any) => boolean} mine
 */
function selectSubjectRows(indexed, keys, mine) {
  const hits = new Set();
  for (const key of keys) {
    const bucket = indexed.byKey.get(key);
    if (bucket === undefined) continue;
    for (const at of bucket) hits.add(at);
  }
  if (hits.size === 0) return [];
  const ordered = [...hits].sort((a, b) => a - b);
  const out = [];
  for (const at of ordered) {
    const row = indexed.rows[at];
    if (mine(row)) out.push(row);
  }
  return out;
}

/**
 * An evidence summary over already-selected rows (backlog:120f2994): the
 * same available/count/complete shape the status derivation needs, without
 * re-scanning the whole table per customer.
 */
function summarizeSectionRows(read, rows) {
  if (!read || read.readable !== true) {
    return { available: false, count: null, countIsComplete: true };
  }
  return { available: true, count: rows.length, countIsComplete: read.complete !== false };
}

/**
 * The customer list read (BO-F1-05). Module-level so tests drive it with a
 * fake module map; the operation above hands it the composed runtime.
 *
 * Reads, all optional except the host records:
 * - contacts + companies (bounded display scan; truncation is reported);
 * - channel identities beside each subject (complete exact-match reads);
 * - signed-business evidence, opportunities, work tasks, subscriptions,
 *   messages, calls and budget signals (complete when the owning module
 *   offers `listWhere`, otherwise a bounded page flagged partial, otherwise
 *   unavailable with its reason — never an empty claim).
 * Writes nothing.
 */
export async function listCustomerRecords({ modules, core, names, interactions = null, fitScorer = null, pipelines = null }, request) {
  void core;
  const query = parseCustomerListQuery(request);
  const contactsSvc = optional(modules, 'contact');
  const companiesSvc = optional(modules, 'company');
  if (!contactsSvc || typeof contactsSvc.list !== 'function') {
    throw new AppError('the customer list needs the host contact records', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  if (!companiesSvc || typeof companiesSvc.list !== 'function') {
    throw new AppError('the customer list needs the host company records', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  // Voce 91c92940274c: la vista «Archiviati» legge solo gli archiviati
  // (mai gli eliminati); le altre viste non li vedono mai.
  // backlog:4eec2e48 (B2, 25/11: la linguetta «Archiviati 0» con due
  // contatti archiviati): le linguette si contano sulle righe della
  // scansione, che fuori dalla vista «Archiviati» escludeva gli archiviati
  // — il conteggio leggeva sempre 0. La scansione li include sempre
  // (seconda lettura limitata, mai gli eliminati); il filtro di riga li
  // tiene fuori dalle altre viste e pagine come prima.
  const wantArchived = query.view?.filters?.archiviati === true;
  // backlog:4eec2e48 (review #1161 P2 su c50be6af): la vista «Archiviati»
  // non dipende mai dalla lettura degli attivi — main non la emetteva per
  // quella vista. La lettura è protetta come quella dei soli archiviati
  // (causa nel log come gli altri percorsi 5xx che AGENTS.md richiede);
  // solo la vista che la partizione serve rifiuta, l'altra la ignora.
  let activeContacts = [];
  let activeContactsError = null;
  try {
    activeContacts = await contactsSvc.list({ limit: CUSTOMER_SCAN_LIMIT });
  } catch (error) {
    activeContactsError = error;
    console.error(
      `[accordo] customer active contacts unreadable: ${error?.name ?? 'Error'} ${error?.code ?? ''} (space ${(query.spaceId ?? 'unknown')})`.trim(),
    );
  }
  if (!wantArchived && activeContactsError !== null) throw activeContactsError;
  // backlog:4eec2e48 (review #1161 P2): la lettura dei soli archiviati serve
  // solo alla vista «Archiviati» e alla sua linguetta — un suo guasto non
  // deve mai rompere le pagine che non ne hanno bisogno. Si degrada con la
  // causa nel log (nome, codice, spazio) come gli altri percorsi 5xx che
  // AGENTS.md richiede; solo la vista «Archiviati» rifiuta con un codice.
  let archivedContacts = [];
  let archivedContactsError = null;
  try {
    archivedContacts = await contactsSvc.list({
      limit: CUSTOMER_SCAN_LIMIT, includeArchived: true, archivedOnly: true,
    });
  } catch (error) {
    archivedContactsError = error;
    console.error(
      `[accordo] customer archived contacts unreadable: ${error?.name ?? 'Error'} ${error?.code ?? ''} (space ${(query.spaceId ?? 'unknown')})`.trim(),
    );
  }
  if (wantArchived && archivedContactsError !== null) {
    throw new AppError('the archiviati view needs the archived records, which are not readable here', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  // Le due letture chiedono predicati disgiunti (stesso tetto), ma un
  // servizio che ignorasse archivedOnly tornerebbe le stesse righe due
  // volte: l'unione deduplica per id (vince l'attivo) così le linguette
  // non contano mai un contatto due volte.
  const seenContactIds = new Set();
  let contacts = [...activeContacts, ...archivedContacts].filter((contact) => {
    const id = contact?.id;
    if (typeof id !== 'string' || id === '' || seenContactIds.has(id)) return false;
    seenContactIds.add(id);
    return true;
  });
  let companies = await companiesSvc.list({ limit: CUSTOMER_SCAN_LIMIT });
  // backlog:4eec2e48 (review #1161 P1): la completezza è per partizione —
  // un troncamento nella partizione che la vista risposta non mostra non
  // avvelena la sua esattezza (totalIsExact, linguette, scansione di
  // ricerca). Le aziende sono condivise: se mancano loro, mancano a tutti.
  const activeComplete = activeContactsError === null
    && activeContacts.length < CUSTOMER_SCAN_LIMIT
    && companies.length < CUSTOMER_SCAN_LIMIT;
  const archivedComplete = archivedContactsError === null
    && archivedContacts.length < CUSTOMER_SCAN_LIMIT
    && companies.length < CUSTOMER_SCAN_LIMIT;
  // La vista risposta decide: «Archiviati» legge la sua partizione, tutte le
  // altre solo gli attivi (filterCustomerRows li esclude sempre lì).
  const complete = wantArchived ? archivedComplete : activeComplete;
  // backlog:d128847d21fc: the scan holds the newest records only, so a
  // search over a truncated scan could never find an older customer — a
  // space with hundreds of fresh contacts (a mailbox sync) hid «Prova …»
  // created the day before. With text to search, one bounded search scan
  // (newest first, never the whole table: the web runs on a small
  // instance) adds the customers past the display bound whose name, email
  // or company match. Past the ceiling the answer stays complete:false and
  // the screens say the list is partial.
  // backlog:7d82fd84 (review #678 giro-2 P3, review agent-crm#707): the
  // ceiling is shared and the remainder is preserved, never split fixed —
  // contacts scan up to the ceiling minus CUSTOMER_SEARCH_COMPANY_RESERVE,
  // companies up to the ceiling minus the contacts actually read (at least
  // the reserve), so a small contact table leaves its unused budget to the
  // companies. And when the contact scan fills its budget while companies
  // are few, the leftover company budget re-scans the contacts deeper, so
  // a contact past position 4000 is still found. Past the ceiling the
  // answer stays complete:false. Digits in the query also scan the held
  // identities for the digit substring (plus an exact identity-key lookup
  // for a full number), so a phone held beside a customer past the subject
  // scans is still found.
  const needle = searchNeedle(query.q ?? '');
  if (!complete && needle.length > 0
    && typeof contactsSvc.scan === 'function' && typeof companiesSvc.scan === 'function') {
    // Voce 91c92940274c (review P1 su #1077, giro 2): la scansione di
    // ricerca della vista «Archiviati» chiede solo archiviati (predicato in
    // SQL), come la list sopra — senza archivedOnly gli attivi affamano la
    // pagina oltre il tetto e gli archiviati vecchi non tornano mai.
    let scannedContactsAll = await contactsSvc.scan({ limit: CUSTOMER_SEARCH_SCAN_LIMIT - CUSTOMER_SEARCH_COMPANY_RESERVE, ...(wantArchived ? { includeArchived: true, archivedOnly: true } : {}) });
    const scannedCompaniesAll = await companiesSvc.scan({
      limit: Math.max(
        CUSTOMER_SEARCH_COMPANY_RESERVE,
        CUSTOMER_SEARCH_SCAN_LIMIT - scannedContactsAll.length,
      ),
    });
    if (scannedContactsAll.length === CUSTOMER_SEARCH_SCAN_LIMIT - CUSTOMER_SEARCH_COMPANY_RESERVE
      && scannedCompaniesAll.length < Math.max(
        CUSTOMER_SEARCH_COMPANY_RESERVE,
        CUSTOMER_SEARCH_SCAN_LIMIT - scannedContactsAll.length,
      )) {
      // The contact budget filled while companies left budget unused: spend
      // the leftover on a deeper contact scan (newest first, so this
      // supersedes the scan above).
      scannedContactsAll = await contactsSvc.scan({
        limit: Math.max(
          CUSTOMER_SEARCH_SCAN_LIMIT - CUSTOMER_SEARCH_COMPANY_RESERVE,
          CUSTOMER_SEARCH_SCAN_LIMIT - scannedCompaniesAll.length,
        ),
        ...(wantArchived ? { includeArchived: true, archivedOnly: true } : {}),
      });
    }
    const phoneSubjects = await phoneIdentitySubjects({ modules, names }, needle, query.spaceId, query.q ?? '');
    const phoneCompanies = [];
    const phoneContacts = [];
    const knownContactIds = new Set([...contacts, ...scannedContactsAll].map((contact) => contact?.id).filter(Boolean));
    const knownCompanyIds = new Set([...companies, ...scannedCompaniesAll].map((company) => company?.id).filter(Boolean));
    for (const subject of phoneSubjects) {
      if (subject.resource === 'contact' && !knownContactIds.has(subject.id)) {
        knownContactIds.add(subject.id);
        phoneContacts.push(await exactSubjectRecord(contactsSvc, subject.id, query.spaceId));
      } else if (subject.resource === 'company' && !knownCompanyIds.has(subject.id)) {
        knownCompanyIds.add(subject.id);
        const record = await exactSubjectRecord(companiesSvc, subject.id, query.spaceId);
        if (record !== null) {
          phoneCompanies.push(record);
        }
      }
    }
    const companyNameById = new Map([...companies, ...scannedCompaniesAll, ...phoneCompanies]
      .map((company) => [company.id, company?.name ?? null]));
    // The scan rows carry no phone (the record holds none — the phone lives
    // beside it as an identity), so the pre-filter below can only judge the
    // text half of the needle (review agent-crm#707: a digit pre-filter over
    // phone-less parts drops true in-scan phone matches). A digit-only
    // query pre-filters on nothing and lets the shaped-row filter — which
    // sees the held phone — decide, but the candidates below stay capped
    // (review agent-crm#707 giro-2 P1); a mixed query pre-filters on its
    // text words only. Without digits the needle is unchanged.
    const textNeedle = needle.filter((word) => !/^[0-9]+$/.test(word));
    const scannedContacts = new Set(contacts.map((contact) => contact.id));
    const extraContacts = scannedContactsAll
      .filter((contact) => !scannedContacts.has(contact.id)
        && (textNeedle.length === 0 || matchesSearch(
          [contact?.firstName, contact?.lastName, contact?.email, companyNameById.get(contact?.companyId)],
          textNeedle,
        )));
    // A digit-carrying query is decided by the shaped-row filter (which
    // sees the held phone), but its candidates keep the display-size cap
    // (review agent-crm#707 giro-2 P1): every 3-digit search otherwise
    // shapes ~5k rows plus batched reads. Identity-derived subjects come
    // first, then a bounded top-up from the search scan — never the whole
    // scan, never the whole table.
    const dedupedPhoneContacts = phoneContacts.filter((contact) => contact !== null
      && !scannedContacts.has(contact.id));
    const cappedExtraContacts = [
      ...dedupedPhoneContacts,
      ...extraContacts.filter((contact) => !dedupedPhoneContacts.some((entry) => entry.id === contact.id)),
    ].slice(0, CUSTOMER_SCAN_LIMIT);
    const scannedCompanies = new Set(companies.map((company) => company.id));
    const behindExtra = new Set([...cappedExtraContacts.map((contact) => contact?.companyId),
      ...phoneContacts.map((contact) => contact?.companyId)].filter(Boolean));
    const extraCompaniesUncapped = scannedCompaniesAll
      .filter((company) => !scannedCompanies.has(company.id)
        && (behindExtra.has(company.id) || textNeedle.length === 0
          || matchesSearch([company?.name], textNeedle)));
    const dedupedPhoneCompanies = phoneCompanies.filter((company) => !scannedCompanies.has(company.id));
    const extraCompanies = [
      ...dedupedPhoneCompanies,
      ...extraCompaniesUncapped.filter((company) => !dedupedPhoneCompanies.some((entry) => entry.id === company.id)),
    ].slice(0, CUSTOMER_SCAN_LIMIT);
    contacts = [...contacts, ...cappedExtraContacts];
    companies = [...companies, ...extraCompanies];
  }
  // Erased customers leave Clienti and the search (backlog:d271d723): the
  // registry names them, and the scan drops them before shaping any row —
  // after the search extension, so erased subjects never re-enter through
  // the extra scan either.
  const erased = await readErasedSubjects({ modules, names });
  if (erased.size > 0) {
    contacts = contacts.filter((contact) => !erased.has(`contact:${contact?.id}`));
    companies = companies.filter((company) => !erased.has(`company:${company?.id}`));
  }
  const companyById = new Map(companies.map((company) => [company.id, company]));
  const subjects = [];
  const seenCompanies = new Set();
  for (const contact of contacts) {
    const company = (contact?.companyId && companyById.get(contact.companyId)) || null;
    // backlog:4eec2e48 (review #1161 P1 su c50be6af + P1 su 9cdde55cc, stessa
    // radice: l'unione delle partizioni trattata come una sola): la riga
    // azienda-sola vive solo nelle viste non archiviate (filterCustomerRows
    // scarta le righe archiviate lì e le tombstone ovunque), quindi solo un
    // contatto che quelle viste mostrano — né archiviato né cancellato, gli
    // stessi predicati del filtro di riga — nasconde la riga azienda-sola.
    // Un archiviato (o una tombstone) non la nasconde più nelle viste attive.
    if (company && !contact?.archivedAt && !isDeletedCustomerRow(contact)) {
      seenCompanies.add(company.id);
    }
    subjects.push({ contact, company });
  }
  for (const company of companies) {
    // A «no company» placeholder (production 07/11) is never a customer of
    // its own: it only stands behind a contact, so it lists no row.
    if (!seenCompanies.has(company.id) && !isNoCompany(company)) subjects.push({ contact: null, company });
  }
  const refs = {
    companyIds: new Set(companies.map((company) => company.id)),
    contactIds: new Set(contacts.map((contact) => contact.id)),
    opportunityIds: new Set(),
  };
  const keyOf = (resource, id) => `${resource}:${id}`;
  const subjectKeys = subjects.map(({ contact, company }) => (
    contact ? keyOf('contact', contact.id) : keyOf('company', company.id)
  ));

  // One batched exact-match read per module: the IN shapes for both host
  // kinds at once, so the whole list costs a bounded handful of indexed
  // queries instead of one read per customer.
  const batched = async (moduleName, extraShapes = []) => {
    const service = optional(modules, moduleName);
    if (!service) return { rows: [], readable: false };
    const shapes = [
      { subjectResource: 'contact', subjectId: [...refs.contactIds] },
      { subjectResource: 'company', subjectId: [...refs.companyIds] },
      ...extraShapes,
    ].filter((shape) => Array.isArray(shape.subjectId) ? shape.subjectId.length > 0 : true);
    // No customer in the scan: no row can belong to one, so the exact
    // answer is the empty one (pin #543, 12/11: an empty space fell through
    // to the bounded page below, read as partial, and da-rispondere refused
    // with a 409 the /bo counted as a failed read).
    if (shapes.length === 0) return { rows: [], readable: true, complete: true };
    if (typeof service.listWhere === 'function') {
      const byId = new Map();
      // Backlog ca53e443db44 (the list's reads ran one after the other: the
      // contact shapes, the company shapes, then every module in turn): the
      // shapes of one module start together, each fail-soft per shape as
      // before — a shape that refuses still leaves the sibling shapes' rows.
      const settled = await Promise.all(shapes.map(async (shape) => {
        const part = new Map();
        try {
          for (const row of await service.listWhere(shape)) part.set(row.id, row);
          return { part, ok: true };
        } catch {
          // A module that declares none of these shapes is not readable from
          // here; the sibling shapes (and the fallback below) still run.
          return { part: null, ok: false };
        }
      }));
      let exact = false;
      for (const { part, ok } of settled) {
        if (!ok) continue;
        exact = true;
        for (const [id, row] of part) byId.set(id, row);
      }
      // An exact read with zero rows is complete, not partial: falling
      // through to the bounded page would mislabel an exact zero as a floor.
      if (exact) return { rows: [...byId.values()], readable: true, complete: true };
    }
    if (typeof service.list === 'function') {
      const rows = (await service.list({ limit: CUSTOMER_SCAN_LIMIT }))
        .filter((row) => belongsToCustomer(row, refs));
      return { rows, readable: true, complete: false };
    }
    return { rows: [], readable: false };
  };

  // Backlog ca53e443db44 (every module read awaited the previous one, so the
  // server view paid one round trip per module in a row): the reads that
  // need nothing but the scanned subjects start together. Only the evidence
  // reads wait, because they hop through the opportunity ids found above.
  // Fail-soft is unchanged: a shape that refuses still leaves its siblings'
  // rows, and a module without the exact read still falls back to the
  // bounded page.
  const readFns = interactions ?? null;
  const [
    identities,
    opportunities,
    tasks,
    messages,
    calls,
    // «Da rispondere» (backlog:c2bf6b206d96): the threads only lend their
    // closed state and label; an unreadable conversation module reads none.
    conversations,
    // backlog:2262771da550 — the Calendario column: the same batched exact
    // read over the appointment records, keyed by customer subject. Without
    // the module composed the rows carry no calendar state, never an
    // invented «nessuno».
    appointments,
    // The space's own mailboxes (review Muse #821): the accounts of its email
    // connections, read straight at the record module like the reads above.
    // Mail from them is the team's own, never a customer waiting.
    ownAddresses,
    // «Da leggere» (backlog:9e003582): one member's read watermarks over
    // every conversation, read once for the whole page. The member is always
    // the request actor — the query names no member — and without one (or
    // without the watermark table composed, or without the interactions
    // read-state functions) every row below carries nulls: no read state,
    // never an invented count. The table lives in the interactions package,
    // but this read goes straight at the record module (like the message and
    // call reads above), never through that package's code — a domain package
    // reaches another only through requires plus capability, and this list
    // has no edge to add for a display column. The one unread rule arrives
    // through `options.interactions` instead, so both readers count alike.
    watermarks,
    signals,
    // Custom fields (backlog:434cc39a): definitions and values join the
    // same wave — they read nothing but the scanned subjects. The checks
    // below (unknown campo refuses, unread values refuse under a campo
    // filter) run after every read resolves, as before.
    customDefs,
    customValues,
    // backlog:e80c6aee42c5 — the Punteggio column: the space's sales
    // playbook, read straight at its record module like the reads above
    // (never through another package's code). Without the module, without a
    // space, or when the read fails, every row below reads unavailable —
    // the column stays out of the answer instead of scoring against nothing.
    playbook,
  ] = await Promise.all([
    batched(names.identity),
    batched('opportunity', [
      { companyId: [...refs.companyIds] },
      { contactId: [...refs.contactIds] },
    ]),
    batched('work-task'),
    batched('interaction-message'),
    batched('interaction-call'),
    batched('conversation'),
    batched('appointment'),
    (async () => {
      const service = optional(modules, 'channel-connection');
      if (!service) return [];
      try {
        const rows = typeof service.listWhere === 'function'
          ? await service.listWhere(query.spaceId ? { channel: 'email', spaceId: query.spaceId } : { channel: 'email' })
          : (await service.list({ limit: CUSTOMER_SCAN_LIMIT })).filter((row) => row?.channel === 'email' && (!query.spaceId || row?.spaceId === query.spaceId));
        return rows.filter((row) => typeof row?.account === 'string' && row.account.includes('@')).map((row) => row.account);
      } catch (error) {
        // Degraded, never silent (review Muse #821): the cause, never data.
        console.error(
          `[accordo] customer own mailboxes unreadable: ${error?.name ?? 'Error'} ${error?.code ?? ''} (space ${(query.spaceId ?? 'unknown')})`.trim(),
        );
        return [];
      }
    })(),
    (async () => {
      if (readFns === null || typeof readFns.actorMemberId !== 'function') return null;
      const member = readFns.actorMemberId(normalizeActor(request?.actor));
      if (member === null) return null;
      const reads = optional(modules, 'conversation-read');
      if (!reads || typeof reads.listWhere !== 'function') return null;
      const byConversation = new Map();
      const marks = await reads.listWhere({ memberId: member });
      for (const row of marks ?? []) {
        if (row?.conversationId === undefined || row?.conversationId === null || row?.conversationId === '') continue;
        byConversation.set(String(row.conversationId), row?.lastReadAt ?? null);
      }
      return byConversation;
    })(),
    (async () => {
      if (!query.spaceId) return { rows: [], readable: false };
      const signalSvc = optional(modules, 'call-signal');
      if (!signalSvc || typeof signalSvc.listWhere !== 'function') return { rows: [], readable: false };
      const byId = new Map();
      await Promise.all(['contact', 'company'].map(async (resource) => {
        const ids = resource === 'contact' ? [...refs.contactIds] : [...refs.companyIds];
        if (ids.length === 0) return;
        try {
          for (const row of await signalSvc.listWhere({ spaceId: query.spaceId, subjectResource: resource, subjectId: ids })) {
            if (row?.signalType === 'budget') byId.set(row.id, row);
          }
        } catch {
          // A renamed signal module stays unreadable, never misread.
        }
      }));
      return { rows: [...byId.values()], readable: true };
    })(),
    (async () => {
      const service = optional(modules, names.fieldDef);
      if (!service) return [];
      const shaped = [];
      const rows = typeof service.listWhere === 'function'
        ? await service.listWhere({})
        : (typeof service.list === 'function' ? await service.list({ limit: CUSTOMER_SCAN_LIMIT }) : []);
      for (const row of rows) {
        if (!row || typeof row.fieldKey !== 'string' || row.fieldKey === '') continue;
        let options = [];
        if (typeof row.options === 'string' && row.options !== '') {
          try {
            const parsed = JSON.parse(row.options);
            if (Array.isArray(parsed)) options = parsed.filter((entry) => typeof entry === 'string');
          } catch { /* a malformed options text reads as no options, never a crash */ }
        }
        shaped.push({
          key: row.fieldKey,
          label: typeof row.label === 'string' && row.label !== '' ? row.label : row.fieldKey,
          type: typeof row.fieldType === 'string' ? row.fieldType : 'testo',
          options,
        });
      }
      return shaped;
    })(),
    (async () => {
      const service = optional(modules, names.fieldValue);
      if (!service || typeof service.listWhere !== 'function') return { rows: [], failed: null };
      const rows = [];
      let failed = null;
      await Promise.all(['contact', 'company'].map(async (resource) => {
        const ids = resource === 'contact' ? [...refs.contactIds] : [...refs.companyIds];
        if (ids.length === 0) return;
        try {
          for (const row of await service.listWhere({ subjectResource: resource, subjectId: ids })) {
            rows.push(row);
          }
        } catch (error) {
          // A module that declares none of these shapes stays unread here;
          // the rows below then read null values, never invented ones. Any
          // other failure is recorded: it refuses below when a campo filter
          // would turn it into an exact-looking wrong page.
          failed = error;
          console.error(
            `[accordo] customer custom values unreadable: ${error?.name ?? 'Error'} ${error?.code ?? ''} (space ${(query.spaceId ?? 'unknown')})`.trim(),
          );
        }
      }));
      return { rows, failed };
    })(),
    (async () => {
      if (typeof fitScorer !== 'function' || !query.spaceId) return null;
      const service = optional(modules, 'sales-playbook');
      if (!service || typeof service.getBySpace !== 'function') return null;
      try {
        return await service.getBySpace(query.spaceId);
      } catch (error) {
        // Degraded, never silent: the rows below read unavailable, and the
        // cause is logged with the space, never data (AGENTS.md).
        console.error(
          `[accordo] customer playbook unreadable: ${error?.name ?? 'Error'} ${error?.code ?? ''} (space ${(query.spaceId ?? 'unknown')})`.trim(),
        );
        return null;
      }
    })(),
  ]);
  const identitiesBySubject = new Map(subjectKeys.map((key) => [key, []]));
  for (const row of identities.rows) {
    const key = keyOf(row.subjectResource, row.subjectId);
    // A null status is a legacy row from before status was recorded: it
    // reads like an active one (review agent-crm#707), so an exact phone
    // hit keeps its phone value instead of shaping a phone-less row.
    if (identitiesBySubject.has(key) && (row?.status === 'active' || row?.status == null)) {
      identitiesBySubject.get(key).push(row);
    }
  }

  for (const row of opportunities.rows) {
    if (row?.id) refs.opportunityIds.add(row.id);
  }

  // Evidence after opportunities: an evidence row may name the opportunity
  // rather than the customer, and that hop is explicit, never guessed.
  // The three evidence modules read together, like the wave above.
  const evidenceReads = {};
  await Promise.all([['orders', 'order'], ['contracts', 'commercial-contract'], ['subscriptions', 'subscription']].map(
    async ([sectionKey, moduleName]) => {
      evidenceReads[sectionKey] = await batched(moduleName, [
        { companyId: [...refs.companyIds] },
        { contactId: [...refs.contactIds] },
        ...(refs.opportunityIds.size > 0 ? [{ opportunityId: [...refs.opportunityIds] }] : []),
      ]);
    },
  ));

  const appointmentsComplete = appointments.readable === true && appointments.complete !== false;
  // Who the team ever wrote to, over every message of the scan (review
  // Muse #821 giro 2): one scope for every row, like Oggi over its read.
  const correspondents = teamCorrespondents(messages.rows);

  // Custom fields (backlog:434cc39a): space-wide definitions with this
  // customer's value. The def/value modules are package-owned, so a missing
  // service here is a fake module map in tests — zero definitions and zero
  // columns, never a claim. The definitions come from the complete
  // exact-match read, never a bounded display page: past 500 fields the
  // page would hide older keys while the card still reads them, and a
  // campo filter over one would wrongly refuse CUSTOM_FIELD_UNKNOWN.
  // A campo filter over an unknown field refuses CUSTOM_FIELD_UNKNOWN
  // instead of answering an exact-looking empty page.
  if (query.campo !== undefined && !customDefs.some((def) => def.key === query.campo)) {
    throw new AppError(`custom field «${query.campo}» is not defined: add it first`, { code: 'CUSTOM_FIELD_UNKNOWN', status: 404 });
  }
  // A value read that fails is never a silent empty: with a campo filter
  // the rows below would drop every match and still report an exact page,
  // so the read refuses instead. Without a filter the scheda still reads
  // — with null values — but the cause is logged with the space, never
  // swallowed, so a failure nobody can diagnose is impossible (AGENTS.md).
  const customValuesFailed = customValues.failed;
  const customValueRows = customValues.rows;
  if (customValuesFailed !== null && query.campo !== undefined) {
    throw new AppError('the campo filter needs the custom-field values, which are not readable here', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  const customValuesBySubject = new Map(subjectKeys.map((key) => [key, new Map()]));
  for (const row of customValueRows) {
    if (!row || typeof row.fieldKey !== 'string') continue;
    const key = keyOf(row.subjectResource, row.subjectId);
    if (customValuesBySubject.has(key)) customValuesBySubject.get(key).set(row.fieldKey, row);
  }
  const customFieldsBySubject = new Map(subjectKeys.map((key) => [key, customDefs.map((def) => {
    const row = customValuesBySubject.get(key).get(def.key) ?? null;
    return {
      key: def.key, label: def.label, type: def.type, options: def.options,
      value: row?.value ?? null, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null,
    };
  })]));

  // backlog:e80c6aee42c5 — one fit per customer, computed on read from the
  // playbook above and never stored: a rewritten ideal customer re-scores
  // every row on the next read with no button and no stale row. The scorer
  // is the intelligence-owned pure function handed over at composition (or
  // in tests); without it every row reads unavailable, never a zero that
  // would read as «not a fit». A scorer throw reads unavailable too, never
  // a verdict on the row.
  const scorer = typeof fitScorer === 'function' ? fitScorer : null;
  const fitBySubject = new Map(subjectKeys.map((key) => [key, null]));
  for (const { contact, company } of subjects) {
    const key = contact ? keyOf('contact', contact.id) : keyOf('company', company.id);
    let fit = null;
    if (scorer === null) {
      fit = { available: false, value: null, reasons: ['il punteggio non è disponibile: lo scorer del cliente ideale non è composto'] };
    } else if (typeof playbook?.idealCustomer !== 'string' || playbook.idealCustomer.trim() === '') {
      fit = { reasons: ['il cliente ideale non è compilato: compila il playbook e il punteggio compare'] };
    } else try {
      fit = scorer({ contact, company }, playbook);
    } catch (error) {
      // A scorer throw is a bug in the new code, never a verdict on the row:
      // the row reads unavailable, and the cause is logged with the space,
      // never data (AGENTS.md review rules).
      console.error(
        `[accordo] contact-fit scorer threw: ${error?.name ?? 'Error'} (space ${(query.spaceId ?? 'unknown')})`.trim(),
      );
      fit = null;
    }
    fitBySubject.set(key, normalizeCustomerFit(fit));
  }
  // The column (and its sort) is answered only when at least one row scored:
  // without a playbook, or with an ideal customer that carries no usable
  // cue, the answer names no punteggio column instead of an empty one.
  const fitAvailable = [...fitBySubject.values()].some((fit) => fit?.available === true);
  // An explicit fit sort with no scored row refuses instead of silently
  // answering name order (review agent-crm#987: the parse allows fit because
  // it is a declared sort, so the operation owns the refusal, like the
  // canale and derived-view 409s above).
  if (query.sort === 'fit' && fitAvailable !== true) {
    throw new AppError('the fit sort needs a playbook with a usable ideal customer: no row scored, so punteggio order is unavailable here', { code: 'CUSTOMER_FIT_SORT_UNAVAILABLE', status: 409 });
  }

  // Review giro-7 on 826e377c (P1 head 3c77ca1): the observed half of CANALI
  // is only exact when both the message and the call scans are readable and
  // complete. A partial or unreadable scan must not feed an exact-looking
  // channel filter: a canale-filtered query refuses, and shaped rows carry
  // the shortfall in channelsComplete instead of an exact union.
  const observedComplete = messages.readable === true && messages.complete !== false
    && calls.readable === true && calls.complete !== false;
  const channelFiltered = query.canale !== 'all' || channelWordsIn(query.q ?? '').length > 0;
  if (channelFiltered && observedComplete !== true) {
    const missing = messages.readable !== true || messages.complete === false
      ? 'interaction-message' : 'interaction-call';
    throw new AppError(`the canale filter needs the ${missing} records, which are not readable here`, { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }

  // A derived view over an unreadable dependency refuses with its reason,
  // never with an exact-looking empty page: the two derived views need the
  // work and subscription packages, and without them "no renewals" would be
  // a claim the application cannot make. A truncated dependency read
  // (complete:false from a list-only fallback or a bound the scan hit)
  // refuses the same way: it would silently omit renewals or callbacks
  // while totalIsExact stays true.
  if (query.view?.id === 'rinnovi-30-giorni'
    && (evidenceReads.subscriptions.readable !== true || evidenceReads.subscriptions.complete === false)) {
    throw new AppError('the rinnovi-30-giorni view needs the subscription records, which are not readable here', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  if (query.view?.id === 'ricontattare-oggi'
    && (tasks.readable !== true || tasks.complete === false)) {
    throw new AppError('the ricontattare-oggi view needs the work-task records, which are not readable here', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  if (query.view?.id === 'da-leggere'
    && (messages.readable !== true || messages.complete === false)) {
    throw new AppError('the da-leggere view needs the interaction-message records, which are not readable here', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  // «Da rispondere» stands on the messages and on the threads' closed state
  // (review Muse #795): a missing conversation module has no closed threads
  // to hide, but a partial or failing read would count closed threads as
  // waiting with an exact-looking total — refuse instead, like da-leggere.
  const conversationsSound = conversations.readable !== true
    ? optional(modules, 'conversation') === null
    : conversations.complete !== false;
  const repliesReadable = messages.readable === true && messages.complete !== false && conversationsSound;
  if (query.view?.id === 'da-rispondere' && !repliesReadable) {
    const missing = messages.readable !== true || messages.complete === false ? 'interaction-message' : 'conversation';
    throw new AppError(`the da-rispondere view needs the ${missing} records, which are not readable here`, { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }
  if (query.view?.id === 'da-leggere' && watermarks === null) {
    throw new AppError('the da-leggere view needs the read-state records, which are not readable here', { code: 'CUSTOMER_LIST_UNAVAILABLE', status: 409 });
  }

  // backlog:120f2994 (production 14/11, the 30 s search that answered
  // 503): every table below is bucketed once by customer key, so each
  // subject gathers only its own candidates instead of scanning every
  // table once per subject. The deciding predicate is unchanged.
  // backlog:1adf95307b31: the composed pipeline for opportunities, read
  // once — the shared closed/won rule with Reporting resolves a row's
  // pipeline stage through its type (Pagato is won). Null without a
  // composed pipeline: the canonical stages decide.
  const opportunityPipeline = typeof pipelines?.forModule === 'function'
    ? pipelines.forModule('opportunity')
    : null;
  const opportunityIndex = indexRowsByCustomer(opportunities.rows);
  const orderIndex = indexRowsByCustomer(evidenceReads.orders.rows);
  const contractIndex = indexRowsByCustomer(evidenceReads.contracts.rows);
  const subscriptionIndex = indexRowsByCustomer(evidenceReads.subscriptions.rows);
  const taskIndex = indexRowsByCustomer(tasks.rows);
  const messageIndex = indexRowsByCustomer(messages.rows);
  const callIndex = indexRowsByCustomer(calls.rows);
  const appointmentIndex = indexRowsByCustomer(appointments.rows);
  const conversationIndex = indexRowsByCustomer(conversations.rows);
  const signalIndex = indexRowsByCustomer(signals.rows);

  const today = new Date().toISOString().slice(0, 10);
  const rows = subjects.map(({ contact, company }) => {
    const resource = contact ? 'contact' : 'company';
    const id = contact?.id ?? company?.id;
    const key = keyOf(resource, id);
    const directIds = {
      companyIds: new Set(company ? [company.id] : []),
      contactIds: new Set(contact ? [contact.id] : []),
    };
    const subject = { resource, id };
    // This customer's own opportunities first (company/contact reference),
    // so the opportunity hop below is scoped to this customer: an order
    // that names another customer's opportunity must not promote this one.
    // On a contact row a company match alone never pulls in another
    // contact's contact-scoped record, or every card in the company shares
    // the same offer.
    // backlog:120f2994: the candidates come from the buckets this subject
    // names — the predicate deciding each row is the same as the full scan.
    const baseKeys = contact
      ? [`contact:${contact.id}`, ...(company ? [`company:${company.id}`] : [])]
      : [`company:${company.id}`];
    const myOpportunities = selectSubjectRows(opportunityIndex, baseKeys, (row) => belongsToCustomer(row, {
      ...directIds,
      opportunityIds: new Set(),
    }, subject));
    const mine = (row) => belongsToCustomer(row, {
      ...directIds,
      opportunityIds: new Set(myOpportunities.map((entry) => entry?.id).filter((entry) => entry != null)),
    }, subject);
    const subjectKeys = [...baseKeys, ...myOpportunities
      .map((entry) => entry?.id)
      .filter((entry) => entry != null)
      .map((entry) => `opp:${entry}`)];
    const myOrders = selectSubjectRows(orderIndex, subjectKeys, mine);
    const myContracts = selectSubjectRows(contractIndex, subjectKeys, mine);
    const mySubscriptions = selectSubjectRows(subscriptionIndex, subjectKeys, mine);
    const statusBySubject = new Map([[key, deriveCustomerStatus({
      orders: summarizeSectionRows(evidenceReads.orders, myOrders),
      contracts: summarizeSectionRows(evidenceReads.contracts, myContracts),
      subscriptions: summarizeSectionRows(evidenceReads.subscriptions, mySubscriptions),
    })]]);
    // backlog:5c2f8bc67859 (giro UX 11/11): «Valore offerta» on a contact
    // row sums only the offers that name this contact, the same rule as the
    // scheda (profile.js, voce 1e89d516cfc3). A company-linked offer (empty
    // contactId) matched every contact under its company, so all the
    // contacts of one company read the company's total. The wide rule above stays
    // for status evidence: an order filed on the company still counts.
    const myOffers = resource === 'contact'
      ? myOpportunities.filter((row) => row?.contactId != null && row.contactId !== '' && row.contactId === id)
      : myOpportunities;
    // backlog:1adf95307b31: «Valore offerta» counts only open offers — won and
    // lost never count. A customer with only won offers (or no open offer at
    // all) reads «—», never «0 €». Mixed currencies never sum into one naked
    // number: each currency keeps its own subtotal with its own code.
    // The open rule is the shared one with Reporting
    // (packages/core/src/pipeline-registry.js): a row moved to Pagato keeps
    // the canonical stage but names the paid pipeline stage, and Pagato is
    // won — so a pipeline-stage row on the composed pipeline reads through
    // its type, anything else through the canonical stage.
    const openOffers = myOffers.filter((row) => {
      const key = typeof row?.pipelineStage === 'string' && row.pipelineStage !== '' ? row.pipelineStage : null;
      // Review giro 1 (agent-crm#1038, P2): a stage key belongs to the
      // pipeline that defines it — only a row filed under the composed
      // pipeline (pipelineKey names it) reads through its types, anything
      // else through the canonical stage. A row with a pipeline stage but
      // no pipeline key is not on any pipeline, so the canonical stage
      // decides for it too.
      const rowPipeline = typeof row?.pipelineKey === 'string' && row.pipelineKey !== '' ? row.pipelineKey : null;
      if (key !== null && opportunityPipeline !== null
        && rowPipeline === opportunityPipeline.name
        && findStage(opportunityPipeline, key) !== null) {
        return isOpenOfferStage(opportunityPipeline, key);
      }
      return isOpenOfferStage(null, row?.stage);
    });
    const openValue = openOffers
      .reduce((sum, row) => sum + (Number(row?.valueCents ?? 0) || 0), 0);
    const totalsByCurrency = new Map();
    for (const row of openOffers) {
      const code = typeof row?.currency === 'string' ? row.currency : '';
      totalsByCurrency.set(code, (totalsByCurrency.get(code) ?? 0) + (Number(row?.valueCents ?? 0) || 0));
    }
    const currencyKeys = [...totalsByCurrency.keys()].filter((code) => code !== '');
    const singleCurrency = currencyKeys.length === 1 && !totalsByCurrency.has('')
      ? currencyKeys[0]
      : null;
    const currencyParts = singleCurrency === null && openOffers.length > 0
      ? [...totalsByCurrency.entries()].map(([code, valueCents]) => ({ valueCents, currency: code === '' ? null : code }))
      : null;
    const myTasks = selectSubjectRows(taskIndex, subjectKeys, mine).filter((row) => row?.status === 'open');
    // The callback view filters on this one value, so it must be the most
    // actionable open task — overdue first, then due today — never the
    // earliest-sorted row, where an undated task ('') would sort before any
    // date and hide a callback that is due.
    const taskRank = (row) => {
      const day = typeof row?.dueAt === 'string' ? row.dueAt.slice(0, 10) : '';
      if (day !== '' && day < today) return 0;
      if (day === today) return 1;
      return 2;
    };
    myTasks.sort((a, b) => (taskRank(a) - taskRank(b))
      || String(a?.dueAt ?? '').localeCompare(String(b?.dueAt ?? '')));
    const next = myTasks[0] ?? null;
    // backlog:2262771da550 — the row's calendar state: the soonest live
    // appointment at or after now. Only live states (booked, confirmed, the
    // complement of APPOINTMENT_TERMINAL in packages/appointments) name the
    // next slot: an allowlist, so a malformed or future unknown state never
    // reads as live. A partial or unreadable appointment scan shapes
    // no «next»: the row says so in calendarComplete instead.
    const myAppointments = appointmentsComplete
      ? selectSubjectRows(appointmentIndex, subjectKeys, mine)
      : [];
    let nextAppointment = null;
    if (appointmentsComplete) {
      const nowMs = Date.parse(new Date().toISOString());
      for (const row of myAppointments) {
        const status = String(row?.status ?? '');
        if (status !== 'booked' && status !== 'confirmed') continue;
        const startMs = Date.parse(String(row?.startsAt ?? ''));
        if (!Number.isFinite(startMs) || startMs < nowMs) continue;
        if (nextAppointment === null || startMs < Date.parse(String(nextAppointment.startsAt))) {
          nextAppointment = Object.freeze({
            startsAt: row.startsAt,
            endsAt: typeof row?.endsAt === 'string' ? row.endsAt : null,
            status,
          });
        }
      }
    }
    const myMessageRows = selectSubjectRows(messageIndex, subjectKeys, mine);
    const myMessages = [...myMessageRows, ...selectSubjectRows(callIndex, subjectKeys, mine)];
    // The row's unread badge, from the message rows already in hand — no new
    // query. Calls never count (only what the scheda badges counts), and a
    // null here (no member, no watermark table, no read-state functions)
    // shapes nulls downstream.
    const myUnread = readFns !== null && typeof readFns.countUnreadForSubject === 'function'
      ? readFns.countUnreadForSubject(myMessageRows, watermarks)
      : null;
    // «Da rispondere»: from the same message rows, no new query. Unreadable
    // messages shape nulls, never «nobody waits».
    const myAwaiting = repliesReadable
      ? awaitingReplyFor(myMessageRows, selectSubjectRows(conversationIndex, subjectKeys, mine), { ownAddresses, correspondents })
      : null;
    // The channels observed on this customer's own messages and calls, read
    // from the rows already in hand (backlog:826e377c): no new query, only
    // on CUSTOMER_CHANNELS, the same whitelist parseCustomerListQuery
    // enforces, so the observed half never names a channel its own filter
    // refuses. The held half stays unfiltered (every system main listed,
    // including legacy sms/gmail/voice): the CANALI union is held plus
    // in-filter observed, not the scheda section's observed-only display
    // vocabulary — see shapeCustomerRow. When either scan behind the
    // observed half is partial or unreadable, the union is best effort and
    // the row says so in channelsComplete (canale-filtered queries already
    // refused above).
    const observedChannels = [...new Set(myMessages
      .map((row) => String(row?.channel ?? '').toLowerCase())
      .filter((channel) => CUSTOMER_CHANNELS.includes(channel)))].sort();
    let lastContactAt = null;
    let lastContactChannel = null;
    // The preview is the latest message body read above — calls name no
    // body field, so a latest call (or a non-string body) previews as null.
    let lastContactText = null;
    // An email's stored subject heads the preview, like a mail client.
    let lastContactSubject = null;
    // backlog:1740985ba18c: whether the latest activity is a message — only
    // then does an empty preview read the shared no-text fallback downstream
    // — and whether it carried a file, so an attachment-only mail previews
    // as 'Allegato' like the Oggi inbox (admin-oggi.js) instead of the
    // no-text fallback.
    let lastContactIsMessage = false;
    let lastContactHasAttachment = false;
    const messageRowSet = new Set(myMessageRows);
    for (const row of myMessages) {
      const time = Date.parse(String(row?.occurredAt ?? ''));
      if (!Number.isFinite(time)) continue;
      if (lastContactAt === null || time > Date.parse(String(lastContactAt))) {
        lastContactAt = row.occurredAt;
        lastContactChannel = row.channel ?? null;
        lastContactText = typeof row?.body === 'string' ? row.body : null;
        lastContactSubject = typeof row?.mailSubject === 'string' ? row.mailSubject : null;
        lastContactIsMessage = messageRowSet.has(row);
        lastContactHasAttachment = lastContactIsMessage && row?.attachmentKind !== undefined
          && row?.attachmentKind !== null && row?.attachmentKind !== '';
      }
    }
    const renewalWithinDays = mySubscriptions.some((row) => (
      row?.status === 'active' && withinDays(row?.endDate, today, 30)
    ));
    const mySignals = selectSubjectRows(signalIndex, subjectKeys, mine);
    mySignals.sort((a, b) => String(b?.observedAt ?? '').localeCompare(String(a?.observedAt ?? '')));
    const budgetSignal = mySignals[0] ?? null;
    return shapeCustomerRow({ contact, company }, {
      identitiesBySubject,
      observedChannelsBySubject: new Map(observedChannels.length === 0 ? [] : [[key, observedChannels]]),
      observedComplete,
      unreadBySubject: new Map(myUnread === null ? [] : [[key, myUnread]]),
      awaitingBySubject: new Map(myAwaiting === null ? [] : [[key, myAwaiting]]),
      statusBySubject,
      activityBySubject: new Map(lastContactAt === null ? [] : [[key, { occurredAt: lastContactAt, channel: lastContactChannel, text: lastContactText, subject: lastContactSubject, isMessage: lastContactIsMessage, hasAttachment: lastContactHasAttachment }]]),
      offerBySubject: new Map(openOffers.length === 0 ? [] : [[key, {
        valueCents: openValue, currency: singleCurrency, parts: currencyParts,
      }]]),
      taskBySubject: new Map(next === null ? [] : [[key, {
        title: next.title ?? null,
        dueAt: next.dueAt ?? null,
        overdue: typeof next.dueAt === 'string' && next.dueAt !== '' && next.dueAt.slice(0, 10) < today,
      }]]),
      renewalBySubject: new Map([[key, renewalWithinDays]]),
      appointmentBySubject: new Map(nextAppointment === null ? [] : [[key, nextAppointment]]),
      appointmentsComplete,
      budgetBySubject: new Map(budgetSignal === null ? [] : [[key, {
        available: true,
        value: typeof budgetSignal.excerpt === 'string' && budgetSignal.excerpt !== '' ? budgetSignal.excerpt : null,
        source: { resource, id },
      }]]),
      fitBySubject: new Map([[key, fitBySubject.get(key) ?? null]]),
      customFieldsBySubject: new Map([[key, customFieldsBySubject.get(key) ?? []]]),
    });
  });

  const page = applyCustomerListQuery(rows, query, today);
  // Per-view pill counts (prototype checklist C10: `<etichetta> <n>`): the
  // same predicate the page applies, counted without pagination over the
  // current explicit filters. A view without a count renders its label
  // only — honest absence, never an exact-looking floor: no count when the
  // subject scan truncated (complete:false), nor for a derived view whose
  // dependency is unreadable or partial here.
  const views = CUSTOMER_VIEWS.map((view) => {
    const entry = { id: view.id, label: view.label };
    // backlog:4eec2e48 (review #1161 P1): ogni linguetta dipende dalla sua
    // partizione — «Archiviati» dagli archiviati, tutte le altre dagli attivi.
    const viewNeedsArchived = view.filters?.archiviati === true;
    if ((viewNeedsArchived ? archivedComplete : activeComplete) !== true) return entry;
    if (view.id === 'ricontattare-oggi' && (tasks.readable !== true || tasks.complete === false)) return entry;
    if (view.id === 'da-leggere' && (messages.readable !== true || messages.complete === false || watermarks === null)) return entry;
    if (view.id === 'da-rispondere' && !repliesReadable) return entry;
    if (view.id === 'rinnovi-30-giorni'
      && (evidenceReads.subscriptions.readable !== true || evidenceReads.subscriptions.complete === false)) return entry;
    return { ...entry, count: filterCustomerRows(rows, query, view, today).length };
  });
  return Object.freeze({
    customerListContract: CUSTOMER_LIST_CONTRACT,
    // La base «mai scritto» della scansione (seguito P2 review Muse #821
    // giro 4, backlog:095fb37de6bb): chi il team ha mai contattato, sugli
    // stessi messaggi da cui la vista «Da rispondere» decide — Oggi la riusa
    // per le notifiche invece dei suoi ultimi 100. Solo quando la lettura
    // dei messaggi è esatta e completa; la vista rifiuta (409) altrimenti,
    // quindi questa base non descrive mai una lettura parziale.
    teamCorrespondents: serializeCorrespondents(repliesReadable ? correspondents : null),
    // backlog:f6b9d189: every item names the fields that explain the text
    // match (`searchMatchFields`), so a picker can drop what it cannot show
    // and print the reason beside the rest. Clienti ignores the key. The
    // frozen items/rows contract holds: a new frozen array of frozen rows
    // (review #985 P2).
    items: Object.freeze(page.items.map((item) => Object.freeze({ ...item, searchMatch: searchMatchFields(item, query.q ?? '') }))),
    total: page.total,
    page: page.page,
    pageSize: page.pageSize,
    pages: page.pages,
    complete,
    totalIsExact: complete,
    views,
    sorts: (fitAvailable ? CUSTOMER_SORTS : CUSTOMER_SORTS.filter((sort) => sort.id !== 'fit'))
      .map((sort) => ({ ...sort })),
    columns: (fitAvailable ? CUSTOMER_COLUMNS : CUSTOMER_COLUMNS.filter((column) => column.id !== 'punteggio'))
      .map((column) => ({ ...column })),
    customColumns: Object.freeze(customDefs.map((def) => Object.freeze({
      key: def.key, label: def.label, type: def.type, options: Object.freeze([...def.options]),
    }))),
    pageSizes: [...CUSTOMER_PAGE_SIZES],
  });
}

/** YYYY-MM-DD within (today, today + days]. */
function withinDays(value, today, days) {
  if (typeof value !== 'string' || value === '') return false;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const end = new Date(`${today}T00:00:00.000Z`).getTime() + days * 86400000;
  const endDay = new Date(end).toISOString().slice(0, 10);
  return day > today && day <= endDay;
}

/** Stated on every operation result, because a limit nobody reads is not a limit. */
export const LIMITATIONS = Object.freeze([
  'NO_FUZZY_MATCHING — every rule is exact; ambiguity is reported unresolved and never guessed',
  'NO_AUTOMATIC_MERGE — a duplicate candidate is never resolved without a human decision',
  'NO_CONTACT_WITHOUT_EMAIL — a sender that matches nothing and carries no email creates no contact: a contact needs a globally-unique email and the sender resolution invents none',
  'NO_PHYSICAL_MERGE — canonical identity is a logical link; no record is deleted, rewritten or cascaded',
  'NO_REMOTE_PROVIDER — v1 accepts bounded rows only: no credential, no fetch, no file path',
  'NO_RAW_PAYLOAD — provenance is stored, the source payload is not',
  'NO_MANUAL_OVERWRITE — enrichment never writes the contact record: a manually entered value wins by construction and enriched fields live beside it with their source and date',
  'NO_PAID_ENRICHMENT — enrichment reads free sources only (Google Contacts, email signatures): no paid enrichment service is wired, called or referenced',
  'OPT_OUT_IS_FINAL — an opted-out subject is never enriched again and its active enriched fields are purged on opt-out',
  'NO_RBAC — a human actor is an audit identity, not role enforcement; the Production Spine does not exist',
  'NO_LEGAL_ASSURANCE — nothing here is a GDPR, consent, retention or erasure claim',
  'NOT_A_COMPLETE_TIMELINE — the profile spans Accordo-managed records only, and says so per package',
  'PARTIAL_IS_PARTIAL — a bulk run that did not apply every item reads partial, never completed',
  'NO_SILENT_TRUNCATION — an export that would exceed its bound refuses instead of returning a short file',
]);

export { canonicalClusterFor };
