import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createProfiloView } from '../apps/admin/public/admin-profilo.js';
import { createFakeDocument, createMount } from './helpers/fake-dom.js';
import { enforceAdminWriteGate } from './helpers/admin-strict-client.js';

// backlog:3ff581d8f8ce: name not repeated while editing, Salva/Annulla apart,
// focus back on Modifica after Annulla.
function isConnected(node, root) {
  for (let current = node; current; current = current.parentNode ?? null) if (current === root) return true;
  return false;
}

async function open() {
  const doc = createFakeDocument();
  const mount = createMount();
  const state = { active: null };
  const rawCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const node = rawCreate(tag);
    node.focus = () => { if (isConnected(node, mount)) state.active = node; };
    return node;
  };
  const view = createProfiloView({ doc, mount,
    member: () => ({ name: 'Elena Rinaldi', email: 'elena@studioaurora.it', role: 'owner' }),
    client: { request: async (path, options = {}) => {
      enforceAdminWriteGate(path, options);
      return { member: { name: 'Elena Rinaldi' }, connections: { available: true, reason: null, items: [] } };
    } },
  });
  await view.render();
  return { mount, state };
}
const btn = (mount, text) => mount.findAll('button').find((n) => n.textContent === text);

test('3ff581d8f8ce: in modifica il titolo non ripete il nome', async () => {
  const { mount } = await open();
  btn(mount, 'Modifica').dispatch('click');
  const h1 = mount.findAll('h1')[0];
  assert.ok(!h1.textContent.includes('Elena Rinaldi'));
});

test('3ff581d8f8ce: dopo Annulla il focus torna a Modifica', async () => {
  const { mount, state } = await open();
  btn(mount, 'Modifica').dispatch('click');
  btn(mount, 'Annulla').dispatch('click');
  assert.equal(state.active, btn(mount, 'Modifica'));
  assert.equal(mount.findAll('h1')[0].textContent, 'Elena Rinaldi');
});

test('3ff581d8f8ce: Salva e Annulla stanno in un contenitore con spazio', () => {
  const css = readFileSync(new URL('../apps/admin/public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.bo-profilo-edit-actions\s*\{[^}]*gap:\s*8px/);
});
