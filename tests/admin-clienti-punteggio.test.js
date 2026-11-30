import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENTI_COLUMNS_KEY, createCustomerListView } from '../apps/admin/public/admin-clienti.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';
import { enforceAdminWriteGate } from './helpers/admin-strict-client.js';

/**
 * The Clienti Punteggio cell (backlog:e80c6aee42c5).
 *
 * What it must prove: when the server names the punteggio column the list
 * shows the score with expandable reasons — never a bare number — and
 * an unavailable row reads its reason; when the server names no punteggio
 * column (no playbook) no score renders anywhere.
 */

const FIT_MENUS = {
  views: [{ id: 'tutti', label: 'Tutti' }],
  sorts: [
    { id: 'recent', label: 'Ultimo contatto' },
    { id: 'fit', label: 'Punteggio' },
  ],
  columns: [
    { id: 'cliente', label: 'Cliente', always: true, ai: false },
    { id: 'punteggio', label: 'Punteggio', always: false, ai: true, def: true },
  ],
  pageSizes: [10, 25, 50],
};

const ROW_SCORED = {
  resource: 'contact', id: 'c1', name: 'Guido Presti',
  company: { id: 'co1', name: 'Palestra Esempio' },
  email: 'guido@palestra-esempio.it', phone: null, channels: ['whatsapp'],
  status: { value: 'contatto', reason: 'x' },
  lastContactAt: null, lastContactChannel: null,
  offerValueCents: null, offerCurrency: null, nextStep: null,
  fit: { available: true, value: 80, reasons: ['ruolo «titolare» nel cliente ideale', 'azienda «palestra» nel cliente ideale'], reason: null },
};

const ROW_PLAIN = {
  resource: 'contact', id: 'c2', name: 'Anna Bianchi',
  company: null, email: 'anna@esempio.it', phone: null, channels: [],
  status: { value: 'contatto', reason: 'x' },
  lastContactAt: null, lastContactChannel: null,
  offerValueCents: null, offerCurrency: null, nextStep: null,
  fit: { available: false, value: null, reasons: ['il cliente ideale non è compilato: compila il playbook e il punteggio compare'], reason: 'il cliente ideale non è compilato: compila il playbook e il punteggio compare' },
};

const stubClient = (answer) => ({
  async request(path, options = {}) {
    enforceAdminWriteGate(path, options);
    return typeof answer === 'function' ? answer(path) : answer;
  },
});

const render = async (answer, visible = null, schedule = undefined) => {
  const doc = createFakeDocument();
  const mount = createMount();
  const store = { map: new Map(), getItem(k) { return this.map.get(k) ?? null; }, setItem(k, v) { this.map.set(k, v); } };
  // The Punteggio column is opt-in like Budget: the operator turns it on.
  if (visible) store.map.set(CLIENTI_COLUMNS_KEY, JSON.stringify(visible));
  const view = createCustomerListView({ doc, mount, client: stubClient(answer), storage: store, notify: () => {}, schedule });
  await view.render();
  return { mount };
};

const answerWith = (items, menus) => ({
  customerListContract: 1, items, total: items.length, page: 1, pageSize: 10, pages: 1,
  totalIsExact: true, ...menus,
});

test('the punteggio column shows the score with expandable reasons', async () => {
  const { mount } = await render(answerWith([ROW_SCORED, ROW_PLAIN], FIT_MENUS), { punteggio: true });
  assert.ok(mount.textContent.includes('80'), 'the score value renders');
  const scored = mount.findAll('summary').find((node) => node.textContent === '✦ 80');
  assert.ok(scored, 'the score reads with its mark');
  const disclosure = mount.findAll('details')[0];
  assert.ok(disclosure.textContent.includes('ruolo «titolare» nel cliente ideale'));
  assert.ok(disclosure.textContent.includes('azienda «palestra» nel cliente ideale'));
  assert.ok(mount.textContent.includes('cliente ideale non è compilato'), 'an unscored row reads its reason');
});

test('without the server column no score renders anywhere', async () => {
  const menus = { ...FIT_MENUS, columns: FIT_MENUS.columns.filter((column) => column.id !== 'punteggio'), sorts: FIT_MENUS.sorts.filter((sort) => sort.id !== 'fit') };
  const { mount } = await render(answerWith([ROW_SCORED, ROW_PLAIN], menus));
  assert.ok(!mount.textContent.includes('✦ 80'), 'no score without the column');
  assert.ok(!mount.textContent.includes('titolare» nel cliente ideale'), 'no reasons without the column');
});

test('a response without column and sort metadata does not offer fit', async () => {
  const { mount } = await render(answerWith([ROW_SCORED], {}), { punteggio: true });
  assert.ok(!mount.textContent.includes('✦ 80'), 'a saved preference does not enable fit on its own');
  assert.ok(!mount.textContent.includes('Punteggio'), 'fallback menus do not offer fit');
});

test('when fit sorting becomes unavailable the list recovers with the default sort', async () => {
  const sorts = [];
  const { mount } = await render((path) => {
    const sort = new URL(path, 'https://fixture.invalid').searchParams.get('sort');
    sorts.push(sort);
    if (sort === 'fit') throw Object.assign(new Error('no scored customers'), { code: 'CUSTOMER_FIT_SORT_UNAVAILABLE', status: 409 });
    return sorts.length === 1
      ? answerWith([ROW_SCORED], FIT_MENUS)
      : answerWith([ROW_PLAIN], {});
  }, { punteggio: true });
  mount.findAll('button').find((button) => button.textContent.includes('Ordina:')).dispatch('click');
  mount.findAll('button').find((button) => button.getAttribute('data-sort') === 'fit').dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sorts, ['recent', 'fit', 'recent']);
  assert.ok(mount.textContent.includes('Anna Bianchi'));
  assert.ok(!mount.textContent.includes('Punteggio'));
});

test('a quiet re-read updates the score and hides the column when the playbook is removed', async () => {
  const scheduled = [];
  const row = { ...ROW_SCORED, unreadCount: 0 };
  let answer = answerWith([row], FIT_MENUS);
  const { mount } = await render(() => answer, { punteggio: true }, (fn) => scheduled.push(fn));

  answer = answerWith([{ ...row, fit: { ...row.fit, value: 20, reasons: ['scheda completa'] } }], FIT_MENUS);
  scheduled.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(mount.findAll('summary').some((node) => node.textContent === '✦ 20'));
  assert.ok(mount.textContent.includes('scheda completa'));

  answer = answerWith([{ ...row, fit: ROW_PLAIN.fit }], {});
  scheduled.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!mount.textContent.includes('Punteggio'));
  assert.ok(!mount.textContent.includes('✦ 20'));
});

test('a quiet fit-sort refusal reloads the list once with the default sort', async () => {
  const scheduled = [];
  const sorts = [];
  let hasPlaybook = true;
  const { mount } = await render((path) => {
    const sort = new URL(path, 'https://fixture.invalid').searchParams.get('sort');
    sorts.push(sort);
    if (!hasPlaybook && sort === 'fit') {
      throw Object.assign(new Error('no scored customers'), { code: 'CUSTOMER_FIT_SORT_UNAVAILABLE', status: 409 });
    }
    return hasPlaybook
      ? answerWith([{ ...ROW_SCORED, unreadCount: 0 }], FIT_MENUS)
      : answerWith([{ ...ROW_PLAIN, unreadCount: 0 }], {});
  }, { punteggio: true }, (fn) => scheduled.push(fn));

  mount.findAll('button').find((button) => button.textContent.includes('Ordina:')).dispatch('click');
  mount.findAll('button').find((button) => button.getAttribute('data-sort') === 'fit').dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));

  hasPlaybook = false;
  for (const refresh of scheduled.splice(0)) refresh();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sorts, ['recent', 'fit', 'fit', 'recent']);
  assert.ok(mount.textContent.includes('Anna Bianchi'));
  assert.ok(!mount.textContent.includes('Punteggio'));
});
