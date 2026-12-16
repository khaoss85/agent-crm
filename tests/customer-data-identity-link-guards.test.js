import assert from 'node:assert/strict';
import test from 'node:test';
import { decideIdentityUnlinkStep } from '../packages/customer-data/src/operations.js';
import { activeIdentities, adaByEmail, ACTOR, scene } from './helpers/customer-data-identity.js';

/**
 * customer-data-identity-link-guards.test.js — le scene del collega/scollega identità (backlog:826e377c).
 *
 * Ogni scena ha il proprio progetto e il proprio database, quindi i file
 * sono indipendenti: la CI li gira in parti parallele (un file unico con
 * tredici boot non entrava nel budget del gate).
 */
test('decideIdentityUnlinkStep: the unlink table the late confirm shares', () => {
  // NOT_GENERAL (backlog:826e377c): link and unlink decide on the row as
  // stored when the write commits, inside the committing transaction. This
  // table pins the unlink half: only the active row held by this subject
  // unlinks; a row reclaimed, released, missing or held elsewhere refuses
  // without touching anything.
  const ada = { resource: 'contact', id: 'ada' };
  const row = (overrides) => ({
    subjectResource: 'contact', subjectId: 'ada', status: 'active', ...overrides,
  });
  assert.equal(decideIdentityUnlinkStep(row({}), ada), 'unlink');
  assert.equal(decideIdentityUnlinkStep(null, ada), 'missing', 'a missing row unlinks as not-found');
  assert.equal(
    decideIdentityUnlinkStep(row({ status: 'superseded' }), ada),
    'missing',
    'an already unlinked row unlinks as not-found, never twice',
  );
  assert.equal(
    decideIdentityUnlinkStep(row({ subjectId: 'bianca' }), ada),
    'missing',
    "another customer's row answers not-found, never their state",
  );
  assert.equal(
    decideIdentityUnlinkStep(row({ subjectResource: 'company' }), ada),
    'missing',
    'the same id on another resource is still someone else',
  );
});
test('malformed requests and ghost subjects refuse before anything is read or written', async (t) => {
  const { app } = await scene(t, 'identity-link-validation');
  const ada = await adaByEmail(app);
  const before = (await activeIdentities(app, ada.id)).length;
  for (const bad of [
    { resource: 'contact', id: '', system: 'whatsapp', externalId: '+39 000 000 001' },
    { resource: 'ordine', id: ada.id, system: 'whatsapp', externalId: '+39 000 000 001' },
    { resource: 'contact', id: ada.id, system: 'piccioni', externalId: 'x' },
    { resource: 'contact', id: ada.id, system: 'whatsapp', externalId: '   ' },
    { resource: 'contact', id: ada.id, system: 'whatsapp', externalId: '---' },
    { resource: 'contact', id: ada.id, system: 'email', externalId: 'non-un-indirizzo' },
  ]) {
    await assert.rejects(
      app.linkCustomerIdentity({ ...bad, actor: ACTOR }),
      (error) => error.status === 400,
      `link refuses ${JSON.stringify(bad)}`,
    );
    await assert.rejects(
      app.unlinkCustomerIdentity({ ...bad, actor: ACTOR }),
      (error) => error.status === 400,
      `unlink refuses ${JSON.stringify(bad)}`,
    );
  }
  await assert.rejects(
    app.linkCustomerIdentity({
      resource: 'contact', id: 'contatto-fantasma', system: 'whatsapp', externalId: '+39 000 000 001', actor: ACTOR,
    }),
    (error) => error.code === 'NOT_FOUND' && error.status === 404,
    'a link for a ghost record answers not-found, never a held identity pointing at nobody',
  );
  await assert.rejects(
    app.unlinkCustomerIdentity({
      resource: 'contact', id: 'contatto-fantasma', system: 'whatsapp', externalId: '+39 000 000 001', actor: ACTOR,
    }),
    (error) => error.code === 'NOT_FOUND' && error.status === 404,
    'an unlink for a ghost record answers not-found',
  );
  assert.equal((await activeIdentities(app, ada.id)).length, before, 'every refusal wrote nothing');
});
test('a storage outage behind the subject read surfaces, never a ghost record', async (t) => {
  // Review giro-5 on head 23aac0b6 (P2 operations.js:110): requireLinkSubject
  // mapped every service.get throw to a null record, so an outage read as
  // NOT_FOUND and the operator retried a link that could never succeed.
  const { app } = await scene(t, 'identity-link-storage-outage');
  const ada = await adaByEmail(app);
  const service = app.modules.get('contact').service;
  const originalGet = service.get;
  const outage = new Error('storage down');
  outage.code = 'STORAGE_UNAVAILABLE';
  outage.status = 503;
  service.get = async () => { throw outage; };
  try {
    await assert.rejects(
      app.linkCustomerIdentity({
        resource: 'contact', id: ada.id, system: 'whatsapp', externalId: '+39 000 000 001', actor: ACTOR,
      }),
      (error) => error === outage,
      'a link during an outage rejects with the outage itself, not NOT_FOUND',
    );
    await assert.rejects(
      app.unlinkCustomerIdentity({
        resource: 'contact', id: ada.id, system: 'whatsapp', externalId: '+39 000 000 001', actor: ACTOR,
      }),
      (error) => error === outage,
      'an unlink during an outage rejects with the outage itself, not NOT_FOUND',
    );
  } finally {
    service.get = originalGet;
  }
  assert.equal((await activeIdentities(app, ada.id)).length, 1, 'the outage wrote nothing');
});
test('a relink after unlink keeps the original first sighting', async (t) => {
  // Review giro-5 on head 23aac0b6 (P2 operations.js:507): the reactivate
  // branch overwrote firstObservedRunId/At with the manual write, destroying
  // the sender's first sighting. A relink moves only the latest sighting.
  const { app } = await scene(t, 'identity-relink-provenance');
  const ada = await adaByEmail(app);
  const identities = app.modules.get('external-identity').service;
  const firstSeen = '2026-01-15T10:00:00.000Z';
  await identities.createManaged({
    sourceKey: 'whatsapp:+39000000001',
    system: 'whatsapp',
    externalId: '+39000000001',
    subjectResource: 'contact',
    subjectId: ada.id,
    subjectOwner: 'host',
    subjectOwnerPackage: null,
    subjectLabel: null,
    status: 'superseded',
    firstObservedRunId: 'channel-sender',
    lastObservedRunId: 'channel-sender',
    firstObservedAt: firstSeen,
    lastObservedAt: firstSeen,
  }, { actor: ACTOR });
  const relinked = await app.linkCustomerIdentity({
    resource: 'contact', id: ada.id, system: 'whatsapp', externalId: '+39 000 000 001', actor: ACTOR,
  });
  assert.equal(relinked.outcome, 'linked');
  assert.equal(relinked.reactivated, true, 'the superseded row is reused, not doubled');
  const rows = await identities.listWhere({ sourceKey: 'whatsapp:+39000000001' });
  assert.equal(rows.length, 1, 'no second row was written');
  assert.equal(rows[0].status, 'active');
  assert.equal(rows[0].firstObservedRunId, 'channel-sender', 'the relink keeps the sender first sighting');
  assert.equal(rows[0].firstObservedAt, firstSeen, 'the relink keeps the original first sighting instant');
  assert.equal(rows[0].lastObservedRunId, 'manual-link', 'only the latest sighting moves to the manual write');
});
test('an erased customer takes no link and no unlink: it reads as gone', async (t) => {
  const { app } = await scene(t, 'identity-link-erased');
  const ada = await adaByEmail(app);
  await app.eraseCustomer({
    resource: 'contact', id: ada.id, confirm: true, reason: 'richiesta-interessato', actor: ACTOR,
  });
  for (const operation of ['linkCustomerIdentity', 'unlinkCustomerIdentity']) {
    await assert.rejects(
      () => app[operation]({
        resource: 'contact', id: ada.id, system: 'whatsapp', externalId: '+39 000 000 001', actor: ACTOR,
      }),
      (error) => error.code === 'NOT_FOUND' || error.status === 404,
      `${operation} refuses an erased customer`,
    );
  }
  assert.equal((await activeIdentities(app, ada.id)).length, 0, 'nothing is held for the erased customer');
});
