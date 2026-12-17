import assert from 'node:assert/strict';
import { join } from 'node:path';
import { boot, project } from './customer-data-project.js';

/**
 * **Manual channel identity link/unlink (backlog:826e377c).**
 *
 * The Collega/Scollega buttons under Identità collegate on the scheda
 * cliente: an operator records an observed number, handle or address as a
 * held `external-identity` (link), or retires a held one to `superseded`
 * without deleting the observation (unlink).
 *
 * What it must prove: link records an observed handle as a held identity
 * with manual-link provenance (the operator's write, not a sender or import
 * run) and replays on a repeat; unlink hides the identity from the profile,
 * the card and the list while keeping the row; a handle held by another
 * customer refuses with IDENTITY_HELD_ELSEWHERE and is never touched;
 * unknown or foreign handles unlink as NOT_FOUND; malformed requests and
 * ghost subjects refuse fail-closed before anything is read or written.
 */

/** The operator who links or unlinks an identity by hand. */
export const ACTOR = { type: 'user', id: 'operator' };

export async function scene(t, tag) {
  const root = project(t, {});
  const context = await boot(root, join(root, 'data', `${tag}.sqlite`));
  t.after(() => context.close());
  return { root, ...context };
}

export async function adaByEmail(app) {
  // Ada writes from the form carrying only her email: the sender resolution
  // creates her contact and holds the email identity, nothing else.
  const resolved = await app.resolveChannelSender({
    channel: 'email', handle: 'ada.rossi@example.it',
    firstName: 'Ada', lastName: 'Rossi', actor: ACTOR,
  });
  assert.equal(resolved.outcome, 'created');
  return resolved.contact;
}

export async function seedHeldLegacy(app, subject, system, externalId) {
  const now = new Date().toISOString();
  await app.modules.get('external-identity').service.createManaged({
    sourceKey: `${system}:${externalId}`,
    system,
    externalId,
    subjectResource: subject.resource,
    subjectId: subject.id,
    subjectOwner: 'host',
    subjectOwnerPackage: null,
    subjectLabel: null,
    status: 'active',
    firstObservedRunId: 'import-run',
    lastObservedRunId: 'import-run',
    firstObservedAt: now,
    lastObservedAt: now,
  }, { actor: ACTOR });
}

export function activeIdentities(app, contactId) {
  return app.modules.get('external-identity').service
    .listWhere({ subjectResource: 'contact', subjectId: contactId, status: 'active' });
}
