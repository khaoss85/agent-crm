// backlog:bb3dbbd37b96 — Verifica Mac 20/11: con la domanda «Cosa può fare l'AI
// senza chiedermi?» la prima voce era «Cerca tra clienti e offerte…» e
// l'assistente la seconda, e la frase partiva come ricerca clienti. Cura:
// una domanda ha l'assistente come prima (unica) voce e non legge clienti.
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCommandRows, createCommandMenu, isQuestionQuery } from '../apps/admin/public/admin-cmdk.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';

const PAGES = [{ label: 'Cosa fare oggi', href: '#/oggi' }];
const CUSTOMER = { resource: 'contacts', id: 'ct_01', name: 'Chiara Rossi', company: { name: 'Rossi Srl' } };

test('una domanda: la prima voce è «Chiedi all’assistente», senza righe di ricerca', () => {
  const query = 'Cosa può fare l’AI senza chiedermi?';
  const rows = buildCommandRows({ query, pages: PAGES, customers: [CUSTOMER], offers: [] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'ask');
  assert.equal(rows[0].text, query);
});

test('anche senza «?» una frase che apre con una parola interrogativa è una domanda', () => {
  assert.equal(isQuestionQuery('come posso importare i clienti'), true);
  assert.equal(isQuestionQuery('Perché il preventivo non parte'), true);
  assert.equal(buildCommandRows({ query: 'quanti clienti ho', customers: [CUSTOMER] })[0].kind, 'ask');
});

test('un nome, una parola sola o una @ non sono domande: la ricerca resta com’era', () => {
  for (const text of ['Chiara Rossi', 'come', 'cosa fare', '@Prova', 'Rossi', '']) {
    assert.equal(isQuestionQuery(text), false, text);
  }
  const rows = buildCommandRows({ query: 'Rossi', customers: [CUSTOMER] });
  assert.equal(rows[0].kind, 'customer');
  assert.equal(rows[rows.length - 1].kind, 'ask');
});

test('la barra non legge clienti né offerte per una domanda e Invio la manda all’assistente', async () => {
  const doc = createFakeDocument();
  const form = createMount();
  const field = doc.createElement('input');
  const reads = { customers: 0, offers: 0 };
  const asked = [];
  const menu = createCommandMenu({
    doc,
    pages: () => PAGES,
    search: {
      customers: async () => { reads.customers += 1; return [CUSTOMER]; },
      offers: async () => { reads.offers += 1; return []; },
    },
    navigate: () => {},
    ask: (text) => asked.push(text),
    schedule: (fn) => { fn(); return 1; },
  });
  menu.attach(form, field);
  field.value = 'Cosa può fare l’AI senza chiedermi?';
  field.dispatch('input', {});
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  assert.deepEqual(reads, { customers: 0, offers: 0 });
  const event = { key: 'Enter', preventDefault() {}, stopPropagation() {} };
  field.dispatch('keydown', event);
  assert.deepEqual(asked, ['Cosa può fare l’AI senza chiedermi?']);
});
