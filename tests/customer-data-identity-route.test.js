import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRouter } from '../apps/server/src/http-server.js';

test('826e377c: identity link and unlink POST routes delegate with the server actor', async () => {
  const calls = [];
  const app = {
    async linkCustomerIdentity(input) {
      calls.push({ operation: 'link', input });
      return { outcome: 'linked' };
    },
    async unlinkCustomerIdentity(input) {
      calls.push({ operation: 'unlink', input });
      return { outcome: 'unlinked' };
    },
  };
  const input = {
    resource: 'contact', id: '01K8YZ4D5KZFSYV43DKBFC9N3M',
    system: 'whatsapp', externalId: '+39000000001', confirm: true,
  };
  const operations = ['link', 'unlink'];
  const router = buildRouter(app);
  const routes = operations.map((operation) =>
    router.match('POST', '/api/customer-data/identities/' + operation));
  assert.deepEqual(routes.map(Boolean), [true, true], 'both POST routes are registered');
  const actor = { type: 'user', id: 'scheda-route' };
  const results = [];
  for (const route of routes) {
    results.push(await route.handler({
      body: { ...input, actor: { type: 'user', id: 'someone-else' } },
      actor,
    }));
  }
  assert.deepEqual(results.map(({ outcome }) => outcome), ['linked', 'unlinked']);
  assert.deepEqual(calls, operations.map((operation) => ({
    operation, input: { ...input, actor },
  })));
});
