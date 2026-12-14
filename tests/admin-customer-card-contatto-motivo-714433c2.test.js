import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerCardView } from '../apps/admin/public/admin-customer-card.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';
import { enforceAdminWriteGate } from './helpers/admin-strict-client.js';


const baseCard = (over = {}) => ({
  customerCardContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  name: 'Guido Presti',
  company: { id: 'co1', name: 'Palestra Esempio' },
  phone: { available: false, value: null, system: null, reason: 'no phone' },
  email: '',
  socials: [],
  status: { value: 'contatto', reason: 'x' },
  ...over,
});

const TIMELINE = {
  customerTimelineContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  conversations: { available: true, count: 0, truncated: false, items: [] },
  entries: { available: true, count: 0, truncated: false, items: [] },
  appointments: { available: true, count: 0, truncated: false, items: [] },
};

const noOfferProfile = () => ({
  customerProfileContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  canonicalIdentity: { linked: false, members: [] },
  identity: {
    company: { id: 'co1', name: 'Palestra Esempio' },
    contact: { id: 'c1', firstName: 'Guido', lastName: 'Presti', email: '', companyId: 'co1' },
  },
  externalIdentities: [],
  opportunities: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
  quotes: { available: true, count: 0, countIsComplete: true, truncated: false, items: [] },
});

const ENRICHED = {
  customerEnrichmentContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  linked: false,
  optedOut: null,
  items: [],
};

function fakeClient({ card, onSchema = null, companyProfile = null } = {}) {
  const profile = noOfferProfile();
  return {
    async request(path, options = {}) {
      enforceAdminWriteGate(path, options);
      if ((options?.method ?? 'GET') !== 'GET') return { ok: true };
      if (path.startsWith('/api/customer-hub/card/')) return card;
      if (path.startsWith('/api/customer-hub/timeline/')) return TIMELINE;
      if (path.startsWith('/api/customer-data/profile/company/')) {
        if (companyProfile) return companyProfile;
        throw Object.assign(new Error('Not Found'), { status: 404 });
      }
      if (path.startsWith('/api/customer-data/profile/')) return profile;
      if (path === '/api/schema') {
        if (onSchema) return onSchema();
        return { pipelines: [] };
      }
      if (path === '/api/spine/memberships') return { items: [] };
      if (path.startsWith('/api/audit')) return { items: [] };
      if (path === '/api/catalog/products?active=true') return { products: [] };
      if (path === '/api/profile') return { member: { name: 'Elena Rinaldi' } };
      throw Object.assign(new Error('Not Found'), { status: 404 });
    },
  };
}

const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function open(client) {
  const doc = createFakeDocument();
  const mount = createMount();
  const view = createCustomerCardView({ doc, mount, client, spaceId: 'presti' });
  await view.renderCard('contact', 'c1');
  await flush();
  return mount;
}

const byAction = (mount, action) => mount.findAll('button')
  .find((node) => node.getAttribute('data-action') === action) ?? null;
const offerCards = (mount) => mount.findAll('section')
  .filter((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-card-offer'));

const badgeOf = (mount) => mount.findAll('span')
  .find((node) => String(node.getAttribute('class') ?? '').split(/\s+/).includes('bo-scheda-badge'));

// backlog:714433c2af86: il badge «Contatto» con ordini e contratti non composti
// non aveva title. Rosso prima della cura (title null), verde dopo.
test('714433c2af86: un Contatto con moduli non composti ha il motivo in italiano nel title', async () => {
  const mount = await open(fakeClient({ card: baseCard() }));
  const badge = badgeOf(mount);
  assert.ok(badge, 'il badge c\'è');
  assert.equal(badge.getAttribute('title'), 'È un contatto perché finora non risultano acquisti confermati.');
});
