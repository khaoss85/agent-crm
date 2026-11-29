// @ts-check

/**
 * Backoffice BO-F6-05 — `npm run bo:shots [--out <dir>] [--screen <name>]`.
 *
 * Serves the real `/bo` static assets (`apps/admin/public`) on loopback with
 * demo fixtures and saves one PNG per backoffice screen, at 1440x1800 and
 * at 390x1600:
 *
 *   login, oggi, clienti, cliente, pipeline, calendario, sequenze, agenti, reporting, nuovo-modulo,
 *   personalizzazione, catalogo, stato-sync, spazi-accessi, connettori,
 *   componenti (the F6-02 component catalog)
 *
 * Each screen renders the real /bo page — the shell (`createShellView` from
 * `admin-shell.js`: sidebar plus topbar with the path and the AI bar) with
 * the view module mounted where the app mounts it — plus the real
 * `styles.css` inside a real Chromium, driven by the same demo-shaped
 * fixtures the repo's unit and `*-shots` tests already prove filled —
 * nothing is invented for the camera. The completion probe stays in the DOM
 * but hidden, so it can never leak into a PNG. The Chromium lookup mirrors
 * the `*-shots` tests (`CHROMIUM_BIN`, then the Playwright headless-shell
 * caches). Sandbox-less Linux executors refuse Chromium's zygote bootstrap,
 * so the runnable probe retries once with `--no-sandbox` and every render
 * run reuses the winning flags. Where no binary exists, or none runs even
 * without the sandbox, the command fails loudly (exit 1) instead of
 * skipping in silence: missing PNGs must never look like a pass.
 *
 * The command never touches the network: the fixture server binds 127.0.0.1
 * and Chromium runs with background networking disabled. The default output
 * directory is outside the repo (`<repo>/../bo-shots`); `--out` overrides
 * it, `--screen` renders a single screen.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The bo:shots composition profile (backlog:1ef6dd76): the photographed
// pipeline is the production accordo-sales definition, statically imported —
// the same code-first source the pilot opts into per space. The default
// `packages/pipelines/generated/index.js` stays `[]` (opt-in per space, never
// a default), so no project changes behavior.
import { accordoSalesPipeline } from '../packages/pipelines/accordo-sales.js';

// The photographed Previsione reuses the production money formatter
// (backlog:1ce3a1f0): the obiettivo line can never again show cents as
// euros, because no second formatter exists for it.
import { formatMinor, formatMonth } from '../packages/analytics/src/dashboard.js';
import { currentPeriod } from '../apps/admin/public/admin-reporting.js';
import { CONNECTOR_CATALOG } from '../apps/admin/public/admin-connectors.js';

const scriptDir = join(fileURLToPath(import.meta.url), '..');

export const DESKTOP = Object.freeze({ width: 1440, height: 1800 });
export const PHONE = Object.freeze({ width: 390, height: 1600 });

export const SCREEN_NAMES = Object.freeze([
  'login',
  'oggi',
  'clienti',
  'cliente',
  'import',
  'pipeline',
  'calendario',
  'sequenze',
  'agenti',
  'reporting',
  'nuovo-modulo',
  'personalizzazione',
  'catalogo',
  'stato-sync',
  'profilo',
  'spazi-accessi',
  'connettori',
  'componenti',
]);

/**
 * Parse the CLI arguments. Pure: `root` defaults to the working directory.
 * @param {Array<string>} argv arguments without the node/script prefix
 * @param {{ root?: string }} [options]
 */
export function parseArgs(argv, options = {}) {
  const root = options.root ?? process.cwd();
  let out = null;
  let screen = null;
  let period = null;
  let theme = 'light';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      out = argv[index + 1];
      index += 1;
      if (typeof out !== 'string' || out === '' || out.startsWith('--')) {
        throw new Error('bo:shots --out needs a directory (for example --out /tmp/bo-shots)');
      }
    } else if (arg === '--screen') {
      screen = argv[index + 1];
      index += 1;
      if (typeof screen !== 'string' || screen === '') {
        throw new Error(`bo:shots --screen needs one of: ${SCREEN_NAMES.join(', ')}`);
      }
      if (!SCREEN_NAMES.includes(screen)) {
        throw new Error(`bo:shots unknown screen "${screen}" (one of: ${SCREEN_NAMES.join(', ')})`);
      }
    } else if (arg === '--period') {
      // backlog:c0726d0f6d13: YYYY-MM the reporting demo answers to (the
      // current UTC month when omitted).
      period = argv[index + 1];
      index += 1;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period ?? '')) {
        throw new Error('bo:shots --period needs YYYY-MM (for example --period 2026-10)');
      }
    } else if (arg === '--theme') {
      // backlog:c0726d0f6d13: light (default) or dark (Chromium
      // --force-dark-mode) for the design checks.
      theme = argv[index + 1];
      index += 1;
      if (theme !== 'light' && theme !== 'dark') {
        throw new Error('bo:shots --theme needs light or dark (for example --theme dark)');
      }
    } else if (arg === '--help' || arg === '-h') {
      return { help: true, out: null, screen: null, period: null, theme: 'light' };
    } else {
      throw new Error(`bo:shots unknown argument "${arg}" (see --help)`);
    }
  }
  return { help: false, out: resolve(root, out ?? join('..', 'bo-shots')), screen, period, theme };
}

export const USAGE = `usage: npm run bo:shots [--out <dir>] [--screen <nome>] [--period YYYY-MM] [--theme light|dark]

Renders every /bo screen to PNG with demo data, at 1440x1800 and 390x1600.
Output defaults outside the repo (<repo>/../bo-shots).
--period YYYY-MM photographs that month in reporting (default: current UTC
month); --theme dark renders with Chromium --force-dark-mode. Non-default
period/theme are suffixed to the PNG names.

screens: ${SCREEN_NAMES.join(', ')}`;

/**
 * PNG dimensions and byte size. Throws on a missing or non-PNG file, so an
 * empty or failed render can never pass as a shot.
 * @param {string} file
 */
export function readPngSize(file) {
  const bytes = readFileSync(file);
  if (bytes.length < 8 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error(`not a PNG: ${file}`);
  }
  return { bytes: bytes.length, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// ---------------------------------------------------------------------------
// Demo fixtures. Same shapes as the repo's unit and `*-shots` tests, which
// already prove each view renders them filled: the Palestra Esempio space
// (Giulia Romano's trial, Guido Presti's card, the B2B pipeline, October
// 2026 agendas) the whole backoffice is demoed against.
// ---------------------------------------------------------------------------

// The demo tasks carry the channel and the advisor note the prototype cards
// show (channel tile, channel verb, violet third row): same optional fields
// the unit tests already drive the view with. Titles, counts and the probe
// stay untouched.
const DEMO_TASKS = [
  {
    id: 'task-1', status: 'open', title: 'Richiama per il preventivo',
    subjectResource: 'lead', subjectId: 'lead-1', subjectOwner: 'host',
    subjectLabel: 'Giulia Romano', dueAt: '2026-10-19T00:00:00.000Z',
    openedAt: '2026-10-18T08:00:00.000Z', channel: 'phone',
    note: '✦ Ho preparato il testo per il richiamo: lo vedi prima di chiamare',
  },
  {
    id: 'task-2', status: 'open', title: 'Prepara la call con i prezzi del pacchetto',
    subjectResource: 'lead', subjectId: 'lead-1', subjectOwner: 'host',
    subjectLabel: 'Giulia Romano', dueAt: '2026-10-20T00:00:00.000Z',
    openedAt: '2026-10-18T09:00:00.000Z', channel: 'email',
    note: '✦ Ho preparato una email breve: la vedi prima di inviarla',
  },
];

const DEMO_APPOINTMENTS = [
  {
    id: 'appt-1', status: 'booked', subjectResource: 'lead', subjectId: 'lead-1',
    subjectOwner: 'host', subjectLabel: 'Giulia Romano',
    startsAt: '2026-10-19T08:00:00.000Z', notes: 'Vuole la scheda con i prezzi del pacchetto.',
  },
  {
    id: 'appt-2', status: 'booked', subjectResource: 'lead', subjectId: 'lead-2',
    subjectOwner: 'host', subjectLabel: 'Marco Rossi',
    startsAt: '2026-10-19T14:00:00.000Z', notes: 'Prova gratuita, portare il modulo.',
  },
];

const DEMO_MESSAGES = [
  {
    id: 'msg-1', channel: 'whatsapp', body: 'Ciao, posso passare giovedi per una prova?',
    occurredAt: '2026-10-18T15:00:00.000Z', subjectResource: 'lead', subjectId: 'lead-1',
  },
];

const DEMO_CLIENTS = [
  {
    resource: 'contact', id: 'c1', name: 'Marco Rossi',
    company: { id: 'co1', name: 'Palestra Esempio' }, email: 'marco@palestra-esempio.it',
    phone: { value: '+393331234567', system: 'whatsapp' }, channels: ['whatsapp'],
    status: { value: 'cliente', reason: 'signed business on record: orders' },
    lastContactAt: '2026-10-20T09:00:00.000Z', lastContactChannel: 'whatsapp',
    lastContactText: 'Ciao, posso passare giovedi per una prova?',
    offerValueCents: 120000, offerCurrency: 'EUR',
    nextStep: { title: 'Prova gratuita', dueAt: '2026-10-22', overdue: false },
    calendarComplete: true,
    nextAppointment: { startsAt: '2026-10-23T09:30:00.000Z', endsAt: '2026-10-23T10:00:00.000Z', status: 'confirmed' },
    budget: { available: true, value: '200/mese', source: { resource: 'contact', id: 'c1' }, reason: null },
  },
  {
    resource: 'contact', id: 'c2', name: 'Anna Bianchi',
    company: null, email: 'anna@esempio.it', phone: null, channels: ['instagram'],
    status: { value: 'contatto', reason: 'no signed business on record' },
    lastContactAt: null, lastContactChannel: null,
    offerValueCents: null, offerCurrency: null, nextStep: null,
    calendarComplete: false, nextAppointment: null,
    budget: { available: false, value: null, source: null, reason: 'nessun budget estratto per questo cliente' },
  },
  {
    resource: 'contact', id: 'c3', name: 'Luca Verdi',
    company: { id: 'co2', name: 'Studio Aurora' }, email: 'luca@studioaurora.it',
    phone: { value: '+393339876543', system: 'phone' }, channels: ['phone'],
    status: { value: 'contatto', reason: 'no signed business on record' },
    lastContactAt: '2026-10-19T16:30:00.000Z', lastContactChannel: 'phone',
    offerValueCents: 9900, offerCurrency: 'EUR',
    nextStep: { title: 'Inviare il preventivo', dueAt: '2026-10-24', overdue: false },
    calendarComplete: true, nextAppointment: null,
    budget: { available: false, value: null, source: null, reason: 'nessun budget estratto per questo cliente' },
  },
];

const DEMO_CARD = {
  customerCardContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  name: 'Guido Presti',
  company: { id: 'co1', name: 'Palestra Esempio' },
  phone: { available: true, value: '+39 333 1234567', system: 'whatsapp', reason: null },
  email: 'guido@palestra-esempio.it',
  socials: [{ system: 'instagram', handle: 'guido.presti' }],
  status: { value: 'contatto', reason: 'no signed business in the composed packages' },
  activePackage: {
    available: true, count: 1, countIsComplete: true, countNote: null, truncated: false,
    active: [{ id: 'sub1', name: '10 ingressi', status: 'active' }],
    items: [{ id: 'sub1', name: '10 ingressi', status: 'active' }],
    reason: null,
  },
  notes: { available: false, items: null, reason: 'this application composes no notes record' },
  history: { available: false, items: [], count: 0, truncated: false, completeTimeline: false, reason: 'no history' },
};

const DEMO_TIMELINE = {
  customerTimelineContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  conversations: { available: true, count: 2, truncated: false, items: [], unthreadedMessages: 0, unthreadedCalls: 0 },
  entries: {
    available: true, count: 4, truncated: false,
    items: [
      {
        entry: 'message', id: 'm1', conversationId: 't1', channel: 'whatsapp', direction: 'inbound',
        sync: 'received', body: 'Ciao, vorrei prenotare una prova', teamAuthorId: null,
        remoteHandle: '+39 333 1234567', errorCode: null, occurredAt: '2026-10-20T09:00:00.000Z',
      },
      {
        entry: 'message', id: 'm2', conversationId: 't1', channel: 'whatsapp', direction: 'outbound',
        sync: 'delivered', body: 'Certo, ti propongo giovedi alle 18', teamAuthorId: 'elena',
        remoteHandle: '+39 333 1234567', errorCode: null, occurredAt: '2026-10-20T09:05:00.000Z',
      },
      {
        entry: 'message', id: 'm3', conversationId: 't2', channel: 'instagram', direction: 'inbound',
        sync: 'received', body: 'Quanto costa il pacchetto?', teamAuthorId: null,
        remoteHandle: 'guido.presti', errorCode: null, occurredAt: '2026-10-20T11:00:00.000Z',
      },
      {
        entry: 'call', id: 'c9', conversationId: null, channel: 'phone', direction: 'outbound',
        sync: 'completed', durationSec: 372, teamAuthorId: 'marco',
        remoteHandle: '+39 333 1234567', errorCode: null, occurredAt: '2026-10-20T12:00:00.000Z',
      },
    ],
  },
  appointments: {
    available: true, count: 1, truncated: false,
    items: [{
      id: 'b1', status: 'booked', startsAt: '2099-10-23T16:00:00.000Z', endsAt: '2099-10-23T17:00:00.000Z',
      serviceKey: 'pt-single', teamMemberId: 'coach-guido', priceCents: 4000, currency: 'EUR', notes: null,
    }],
  },
  contactPoints: { available: true, count: 3, items: [] },
  timelineNote: 'Accordo-managed threads and bookings only.',
};

const DEMO_PROFILE = {
  customerProfileContract: 1,
  subject: { resource: 'contact', id: 'c1' },
  canonicalIdentity: {
    linked: true, clusterKey: 'k1',
    canonical: { resource: 'contact', id: 'c1', role: 'canonical' },
    members: [
      {
        resource: 'contact', id: 'c1', role: 'canonical', decisionId: 'd1',
        decidedAt: '2026-10-19T10:00:00.000Z', reason: 'stesso numero su WhatsApp e Instagram',
        decidedBy: { type: 'user', id: 'elena' },
      },
    ],
    note: 'every record below still exists and was never rewritten',
  },
  identity: { company: { id: 'co1', name: 'Palestra Esempio' }, contact: { id: 'c1', email: 'guido@palestra-esempio.it' } },
  externalIdentities: [],
  opportunities: { available: true, count: 1, countIsComplete: true, items: [{ id: 'o1', status: 'open', name: 'Pacchetto 10 ingressi' }], truncated: false },
  quotes: { available: true, count: 1, countIsComplete: true, items: [{ id: 'q1', status: 'sent', name: 'Preventivo 10 ingressi', amountCents: 32000, currency: 'EUR' }], truncated: false },
  orders: { available: false, reason: 'not composed', items: null, count: null },
  contracts: { available: false, reason: 'not composed', items: null, count: null },
  subscriptions: { available: false, reason: 'not composed', items: null, count: null },
  deliveryProjects: { available: false, reason: 'not composed', items: null, count: null },
  serviceCoverages: { available: false, reason: 'not composed', items: null, count: null },
  supportCases: { available: false, reason: 'not composed', items: null, count: null },
  workTasks: {
    available: true, count: 2, countIsComplete: true,
    items: [
      { id: 'w1', status: 'open', name: 'Richiamare per la prova', openedByType: 'agent' },
      { id: 'w2', status: 'done', name: 'Inviare il listino' },
    ],
    truncated: false,
  },
  successions: { available: false, reason: 'not composed', items: null, count: null },
  dataQualityIssues: [],
  duplicateCandidates: [],
  completeTimeline: false,
  timelineNote: 'This profile spans Accordo-managed records only.',
  limitations: [],
};

// The photographed board is the production pipeline, not a demo invention:
// the static accordo-sales definition above. Demo deals ride its real stage
// keys, spread across open and terminal stages like the prototype board.
const DEMO_PIPELINE = accordoSalesPipeline;

// BO-F6-10 (backlog:61800913): demo deals carry the card fields the story
// proves (referente owner, chiusura date), so the committed PNGs show the
// sigla badge and the `chiusura <data>` line like the prototype cards.
const DEMO_DEALS = [
  { id: 'a', name: 'Palestra Esempio', companyName: 'Palestra Esempio', valueCents: 120000, currency: 'EUR', pipelineKey: 'accordo-sales', pipelineStage: 'richiesta-info', owner: 'Marco Ferri', expectedCloseDate: '2026-11-15T00:00:00.000Z' },
  { id: 'b', name: 'Studio Aurora', companyName: 'Studio Aurora', valueCents: 50000, currency: 'EUR', pipelineKey: 'accordo-sales', pipelineStage: 'prova', owner: 'Sara Conti', expectedCloseDate: '2026-11-30T00:00:00.000Z' },
  { id: 'c', name: 'Deal estero', companyName: 'Gym Intl', valueCents: 2500, currency: 'USD', pipelineKey: 'accordo-sales', pipelineStage: 'proposta', owner: 'Marco Ferri', expectedCloseDate: '2026-12-10T00:00:00.000Z' },
  { id: 'd', name: 'Cliente vinto', companyName: 'Fit Club', valueCents: 9900, currency: 'EUR', pipelineKey: 'accordo-sales', pipelineStage: 'pagato', owner: 'Sara Conti' },
  { id: 'e', name: 'Perso per budget', companyName: 'Acme', valueCents: 30000, currency: 'EUR', pipelineKey: 'accordo-sales', pipelineStage: 'perso', owner: 'Marco Ferri', closeReason: 'No budget' },
];

const DEMO_WEEK = {
  from: '2026-10-19T00:00:00.000Z',
  to: '2026-10-26T00:00:00.000Z',
  members: [
    {
      teamMemberId: 'marco',
      appointments: [
        {
          id: 'a1', status: 'booked', startsAt: '2026-10-22T16:00:00.000Z', endsAt: '2026-10-22T16:30:00.000Z',
          serviceKey: 'taglio', teamMemberId: 'marco', priceCents: 4500, currency: 'EUR', notes: null,
          sourceKey: 'calendario:marco:1:c1', subject: { resource: 'contact', id: 'c1', owner: 'host', ownerPackage: null, label: 'Ada' },
        },
      ],
    },
    {
      teamMemberId: 'sara',
      appointments: [
        // backlog:667f1f1c: the long block keeps its full Rome interval
        // (09:00–10:30) while the 30-min taglio above reads one compact line.
        {
          id: 'a2', status: 'booked', startsAt: '2026-10-23T07:00:00.000Z', endsAt: '2026-10-23T08:30:00.000Z',
          serviceKey: 'barba', teamMemberId: 'sara', priceCents: 2000, currency: 'EUR', notes: null,
          sourceKey: 'calendario:sara:1:c2', subject: { resource: 'contact', id: 'c2', owner: 'host', ownerPackage: null, label: 'Bo' },
        },
      ],
    },
  ],
};

// The first slot sits beside the held taglio, never on it: a proposal that
// overlaps the person's own booking is dropped (backlog:5fbebe8559e9).
const DEMO_SLOTS = [
  { startsAt: '2026-10-22T14:00:00.000Z', endsAt: '2026-10-22T14:30:00.000Z' },
  { startsAt: '2026-10-22T17:00:00.000Z', endsAt: '2026-10-22T17:30:00.000Z' },
];

const DEMO_SEQUENCES = [
  { id: 7, sourceKey: 'seq-bentornato', spaceId: 'presti', name: 'Bentornato in palestra', status: 'draft', triggerLabel: 'un nuovo contatto scrive', stopLabel: 'il cliente risponde' },
  { id: 8, sourceKey: 'seq-promemoria', spaceId: 'presti', name: 'Promemoria appuntamento', status: 'active', triggerLabel: 'manca poco all\u2019appuntamento', stopLabel: 'il cliente conferma' },
];

const DEMO_SEQUENCE_STEPS = [
  { id: 1, sequenceSourceKey: 'seq-bentornato', spaceId: 'presti', stepOrder: 0, dayOffset: 0, channel: 'whatsapp', templateName: 'Ciao, ci manchi', templateLanguage: 'it', templateVars: '["name"]' },
  { id: 2, sequenceSourceKey: 'seq-bentornato', spaceId: 'presti', stepOrder: 1, dayOffset: 2, channel: 'email', templateName: 'Ritroviamoci', templateLanguage: 'it', templateVars: '["name"]' },
];

const DEMO_ENROLLMENTS = [
  { id: 11, sequenceSourceKey: 'seq-bentornato', spaceId: 'presti', subjectLabel: 'Giulia Rossi', status: 'active', currentStep: 0, nextDueAt: '2026-10-26T09:00:00.000Z' },
  { id: 12, sequenceSourceKey: 'seq-bentornato', spaceId: 'presti', subjectLabel: 'Marco Bianchi', status: 'stopped-replied', currentStep: 1, nextDueAt: null },
];

const DEMO_SENDS = [
  { id: 21, sequenceSourceKey: 'seq-bentornato', spaceId: 'presti', status: 'sent' },
  { id: 22, sequenceSourceKey: 'seq-bentornato', spaceId: 'presti', status: 'waiting-approval' },
];

// The Agenti screen (backlog:33782ba68747): two agents in the team (one
// with a weekly and a one-off assignment, one run that proposed a message
// and waits in Da fare), the catalogue with both marked «Nel tuo team».
const DEMO_AGENT_CATALOG = [
  { slug: 'riaggancio', name: 'Riaggancio', role: 'Ricontatta i clienti rimasti senza risposta', instructions: 'Trova i clienti arrivati da WhatsApp, Instagram o email a cui nessuno ha risposto e prepara un messaggio per ciascuno. Ogni messaggio aspetta il tuo ok.', examplePhrase: 'occupati dei lead WhatsApp non contattati', agentSourceKey: 'agent:presti:riaggancio' },
  { slug: 'report-vendite', name: 'Report vendite', role: 'Prepara il riepilogo delle vendite', instructions: 'Raccoglie le offerte aperte, chiuse e perse del periodo e scrive un riepilogo breve.', examplePhrase: 'ogni lunedì il report vendite', agentSourceKey: 'agent:presti:report-vendite' },
  { slug: 'pulizia-contatti', name: 'Pulizia contatti', role: 'Tiene in ordine i clienti', instructions: 'Cerca doppioni e dati mancanti tra i clienti e propone come sistemarli.', examplePhrase: 'ogni venerdì controlla i doppioni', agentSourceKey: 'agent:presti:pulizia-contatti' },
];
const DEMO_AGENTS = [
  { id: 1, sourceKey: 'agent:presti:riaggancio', spaceId: 'presti', name: 'Riaggancio', role: 'Ricontatta i clienti rimasti senza risposta', status: 'active', decidedAt: '2026-11-02T08:00:00.000Z' },
  { id: 2, sourceKey: 'agent:presti:report-vendite', spaceId: 'presti', name: 'Report vendite', role: 'Prepara il riepilogo delle vendite', status: 'active', decidedAt: '2026-11-03T08:00:00.000Z' },
];
const DEMO_ASSIGNMENTS = [
  { id: 1, sourceKey: 'a-1', spaceId: 'presti', agentSourceKey: 'agent:presti:riaggancio', phrase: 'occupati dei lead WhatsApp non contattati', cadence: 'once', timeOfDay: '08:00', status: 'active', decidedAt: '2026-11-06T09:00:00.000Z' },
  { id: 2, sourceKey: 'a-2', spaceId: 'presti', agentSourceKey: 'agent:presti:report-vendite', phrase: 'ogni lunedì il report vendite', cadence: 'weekly', weekday: 1, timeOfDay: '08:00', status: 'active', decidedAt: '2026-11-03T08:05:00.000Z' },
];
const DEMO_RUNS = [
  { id: 1, sourceKey: 'run-1', spaceId: 'presti', agentSourceKey: 'agent:presti:riaggancio', assignmentSourceKey: 'a-1', startedAt: '2026-11-06T09:01:00.000Z', decidedAt: '2026-11-06T09:01:00.000Z', costCents: 42, outcome: 'proposed', proposals: JSON.stringify([{ action: 'send-message', payload: { summary: 'WhatsApp a Giulia Romano: «Ciao Giulia, ti scrivo per la prova che avevi chiesto: ti va giovedì alle 18?»' } }, { action: 'send-message', payload: { summary: 'Instagram a Marco Rossi: «Ciao Marco, hai ancora voglia di provare il corso?»' } }]) },
  { id: 2, sourceKey: 'run-2', spaceId: 'presti', agentSourceKey: 'agent:presti:report-vendite', assignmentSourceKey: 'a-2', startedAt: '2026-11-02T08:00:00.000Z', decidedAt: '2026-11-02T08:00:00.000Z', costCents: 18, outcome: 'artifact' },
];

const DEMO_REPORT = {
  period: '2026-10-20',
  periodLabel: 'ottobre 2026',
  owner: null,
  currency: 'EUR',
  currencies: { shown: 'EUR', others: ['USD'] },
  generatedAt: '2026-10-22T20:00:00.000Z',
  metrics: { modelVersion: 1 },
  truncated: false,
  kpis: [
    // Review #761: displays come from the server formatter (never a
    // hand-typed «EUR»), counts with the server's singular for one.
    { id: 'open-value', label: 'Valore pipeline aperto', display: formatMinor(2600000, 'EUR'), sub: '6 preventivi aperti' },
    { id: 'open-count', label: 'Preventivi aperti', display: '6', sub: formatMinor(2600000, 'EUR') },
    { id: 'won-period', label: 'Vinte in ottobre 2026', display: formatMinor(1400000, 'EUR'), sub: '2 chiusure' },
    { id: 'win-rate', label: 'Tasso di chiusura', display: '67%', sub: '2 vinte, 1 persa' },
    { id: 'closing-period', label: 'In chiusura in ottobre 2026', display: formatMinor(1400000, 'EUR'), sub: '2 preventivi' },
  ],
  // backlog:6e927ba9dd16: one scale everywhere (minor cents): the open
  // stages add up to the open-value KPI (6 quotes, 2.600.000) and the won
  // stage to the won-period KPI (2 closures, 1.400.000).
  funnel: [
    { stage: 'qualification', label: 'Qualifica', count: 4, minor: 1500000 },
    { stage: 'negotiation', label: 'Trattativa', count: 2, minor: 1100000 },
    { stage: 'won', label: 'Vinte', count: 2, minor: 1400000 },
  ],
  valueByStage: [
    { stage: 'qualification', label: 'Qualifica', count: 4, minor: 1500000 },
    { stage: 'negotiation', label: 'Trattativa', count: 2, minor: 1100000 },
  ],
  monthly: [
    { month: '2026-09', label: 'settembre 2026', openCount: 1, expectedMinor: 250000, wonCount: 0, wonMinor: 0 },
    { month: '2026-10', label: 'ottobre 2026', openCount: 2, expectedMinor: 1400000, wonCount: 2, wonMinor: 1400000 },
  ],
  team: [
    { owner: 'alice', openCount: 4, openMinor: 1500000, wonCount: 1, wonMinor: 900000, lostCount: 1, winRate: 0.5, winRateDisplay: '50%' },
    { owner: 'bob', openCount: 2, openMinor: 1100000, wonCount: 1, wonMinor: 500000, lostCount: 0, winRate: 1, winRateDisplay: '100%' },
  ],
  owners: ['alice', 'bob'],
  forecast: {
    currency: 'EUR', closedMinor: 1400000, probableMinor: 933333, bestMinor: 1400000, targetMinor: 2000000,
    heuristic: true, label: 'Stima',
    method: 'Le probabili usano il tasso di chiusura storico (vinte su vinte + perse); non è una promessa.',
    note: `Obiettivo ${formatMinor(2000000, 'EUR')}.`,
  },
  channels: {
    weeks: [
      { week: '2026-09-28', label: '28 set' },
      { week: '2026-10-05', label: '5 ott' },
      { week: '2026-10-12', label: '12 ott' },
      { week: '2026-10-19', label: '19 ott' },
    ],
    channels: [
      { channel: 'instagram', total: 18, weeks: [4, 5, 6, 3] },
      { channel: 'whatsapp', total: 10, weeks: [2, 3, 3, 2] },
    ],
    total: 28,
    undated: 0,
  },
  insights: [
    { id: 'redistribute', text: 'alice tiene molto aperto con il tasso più basso: propone di spostare i lead senza data a bob.' },
  ],
  proposal: {
    title: 'Proposta di ridistribuzione lead',
    moves: [{ from: 'alice', to: 'bob', count: 1, reason: '1 preventivi senza data, tasso 50% contro 100%' }],
    note: 'La proposta non sposta nulla da sola: la riassegnazione resta dell\u2019operatore.',
  },
  csv: { filename: 'reporting-2026-10.csv', content: 'reporting;2026-10;tutti;EUR\nalice;4;1500000;1;900000;1;50%\nbob;2;1100000;1;500000;0;100%\n' },
};

/**
 * Italian long month label for a YYYY-MM period (UTC), like the server's
 * formatMonth(query.period).
 * @param {string} period
 */
export function reportingMonthLabel(period) {
  return new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1)));
}

/**
 * Shift a YYYY-MM period by delta months.
 * @param {string} period
 * @param {number} delta
 */
export function reportingShiftMonth(period, delta) {
  const date = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Demo reporting model for the asked period (backlog:06d4b855fac4): like
 * the real server, period, periodLabel, the «Vinte in» / «In chiusura in»
 * card labels, the monthly window, the channel weeks and the CSV name all
 * follow the period the screen asks for, never a fixed October. An invalid
 * period falls back to the fixture's own month.
 * @param {string} period YYYY-MM the screen asks for
 */
export function reportingModelFor(period) {
  const asked = /^\d{4}-(0[1-9]|1[0-2])$/.test(period ?? '') ? period : DEMO_REPORT.period.slice(0, 7);
  const periodLabel = reportingMonthLabel(asked);
  const model = structuredClone(DEMO_REPORT);
  model.period = asked;
  model.periodLabel = periodLabel;
  const labels = { 'won-period': `Vinte in ${periodLabel}`, 'closing-period': `In chiusura in ${periodLabel}` };
  model.kpis = model.kpis.map((kpi) => (labels[kpi.id] ? { ...kpi, label: labels[kpi.id] } : kpi));
  const last = model.monthly.length - 1;
  model.monthly = model.monthly.map((entry, index) => {
    const month = reportingShiftMonth(asked, index - last);
    return { ...entry, month, label: reportingMonthLabel(month) };
  });
  // Like channelWeeksOf(period) on the server: the four Monday-start weeks
  // opening the asked month, never a fixed «28 set … 19 ott».
  const first = Date.UTC(Number(asked.slice(0, 4)), Number(asked.slice(5, 7)) - 1, 1);
  const monday = first - ((new Date(first).getUTCDay() + 6) % 7) * 86400000;
  const dayLabel = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  model.channels = {
    ...model.channels,
    weeks: model.channels.weeks.map((slot, index) => {
      const start = new Date(monday + index * 7 * 86400000);
      return { week: start.toISOString().slice(0, 10), label: dayLabel.format(start).replace(/\./g, '') };
    }),
  };
  if (model.csv) {
    model.csv = {
      filename: `reporting-${asked}.csv`,
      content: model.csv.content.replace(DEMO_REPORT.period.slice(0, 7), asked),
    };
  }
  return model;
}

/**
 * Demo reporting bundle rows for the asked period (backlog:06d4b855fac4):
 * the summary table's «Ultimo periodo» follows the same month as the cards.
 * @param {string} period YYYY-MM the screen asks for
 */
export function reportingBundleRows(period) {
  return [{ id: 'r1', metric: 'chiamate', period, value: 20, unit: 'call' }];
}

const DEMO_UNITS = [
  { name: 'channels', kind: 'package', label: 'Canali', blurb: 'Messaggi in un unico inbox.' },
  { name: 'payments', kind: 'package', label: 'Pagamenti', blurb: 'Richieste di pagamento.' },
  { name: 'skill:debug-crm-run', kind: 'skill', label: 'Diagnosi', blurb: 'Diagnosi di un workflow.' },
];

const DEMO_PACKAGE_ROWS = [
  { unit: 'channels', status: 'active', id: 'row-channels' },
];

const DEMO_CATALOG = {
  products: [{
    productId: 'p1', sku: 'YOGA-10', name: 'Pacchetto 10 lezioni',
    description: 'Dieci ingressi.', category: 'pacchetti', source: 'manual',
    priceReadOnly: false, active: true, version: 2,
    offers: [{
      offerId: 'o1', name: 'Pacchetto 10 lezioni', active: true,
      currency: 'EUR', quoteEligible: true, unsupportedReason: null,
      components: [{
        key: 'prezzo-pacchetto', label: 'Prezzo del pacchetto',
        chargeType: 'one_time', pricingModel: 'flat_fee',
        interval: null, intervalCount: null, unitAmountCents: null,
        flatAmountCents: 9900, externalPriceId: null,
        sourcePricingModel: 'manual:flat_fee', tiers: [],
      }],
    }],
    unit: 'pacchetto', maxDiscountBps: 1000,
  }, {
    // backlog:b44fe65ac3e5: the summary counts one Stripe product, so the
    // photographed rows carry it too — the Stripe block and the Fonte chips
    // never disagree on camera.
    productId: 'p2', sku: 'YOGA-MESE', name: 'Abbonamento Yoga',
    description: 'Ingressi illimitati.', category: 'abbonamenti', source: 'stripe-test',
    priceReadOnly: true, active: true, version: 1, unit: 'mese',
    offers: [{
      offerId: 'o2', name: 'Abbonamento Yoga — Canone mensile', active: true,
      currency: 'EUR', quoteEligible: true, unsupportedReason: null,
      components: [{
        key: 'canone', label: 'Canone mensile',
        chargeType: 'recurring', pricingModel: 'per_unit',
        interval: 'month', intervalCount: 1, unitAmountCents: 4900,
        flatAmountCents: null, externalPriceId: 'price_yoga_mese',
        sourcePricingModel: 'stripe:recurring.per_unit', tiers: [],
      }],
    }],
  }],
  summary: { manual: 1, byProvider: { 'stripe-test': 1 }, stripeConnected: true },
};

const DEMO_SYNC_ACTIVITY = {
  spaceId: 'locale',
  connections: [
    {
      connectionKey: 'wa-1', channel: 'whatsapp', account: '+39 333 1234567',
      adapter: 'whatsapp', adapterVersion: 1, status: 'active', importable: true,
      sync: null,
      inbox: {
        received: 10, applied: 9, quarantined: 0, ignored: 0, duplicate: 1, pending: 0,
        lastReceivedAt: '2026-10-25T11:30:00.000Z',
      },
      outbox: { openDeadLetters: 0, lastFailedAt: null },
      direction: 'both', health: 'ok', needsFix: 0,
    },
  ],
  feed: [
    { direction: 'in', connectionKey: 'wa-1', channel: 'whatsapp', at: '2026-10-25T11:30:00.000Z', kind: 'applied' },
  ],
  needsFix: 0,
  lastActivityAt: '2026-10-25T11:30:00.000Z',
};

const DEMO_SPACES = [
  { id: 'spazio-1', name: 'Negozio via Roma', initials: 'NE' },
  { id: 'spazio-2', name: 'Palestra centro', initials: 'PA' },
];

// The roster as the pilot enriches it (displayName/email beside each opaque
// subject). Elena holds two subjects — an adopted broker member and her
// Google one — and the screen paints one row for her (backlog:6b44b0e9fcdf).
const DEMO_MEMBERS = [
  { subject: 'broker|owner-1', role: 'owner', status: 'active', displayName: 'Elena Rinaldi', email: 'elena@studioaurora.it' },
  { subject: 'google|1001', role: 'owner', status: 'active', displayName: 'Elena Rinaldi', email: 'Elena@studioaurora.it' },
  { subject: 'google|1002', role: 'operator', status: 'active', displayName: 'Marco Ferri', email: 'marco@studioaurora.it', operatorAccountId: 'op-marco' },
  // The calendar books Marco as `marco` (the week's teamMemberId): the same
  // person key joins it to Marco Ferri, so the shots prove the per-person
  // union, not only the fallback (design check #750).
  { subject: 'marco', role: 'operator', status: 'active', operatorAccountId: 'op-marco' },
];

// Sara as the calendar roster names her (the week books her as «sara»).
const DEMO_SARA = { subject: 'sara', role: 'operator', status: 'active', displayName: 'Sara Conti', email: 'sara@studioaurora.it' };

// The connectors screen (BO-F6-02): every catalog channel has a composed
// fake adapter and no connection yet, so all eight rows paint the
// da-collegare preview with its guided-flow button through the system
// library — the "after" state of the F6-02 migration.
const DEMO_CONNECTORS_SCHEMA = {
  domains: {
    channels: {
      metadata: {
        channelsContract: 1,
        adapters: [
          { channel: 'whatsapp', name: 'wa-fake', version: 1, label: 'WhatsApp (prova)' },
          { channel: 'instagram', name: 'ig-fake', version: 1, label: 'Instagram (prova)' },
          { channel: 'facebook', name: 'fb-fake', version: 1, label: 'Facebook (prova)' },
          { channel: 'tiktok', name: 'tt-fake', version: 1, label: 'TikTok (prova)' },
          { channel: 'sms', name: 'sms-fake', version: 1, label: 'SMS (prova)' },
          { channel: 'email', name: 'mail-fake', version: 1, label: 'Email (prova)' },
          { channel: 'voice', name: 'voice-fake', version: 1, label: 'Chiamate (prova)' },
          { channel: 'site-form', name: 'form-fake', version: 1, label: 'Form del sito (prova)' },
        ],
      },
    },
  },
};

const DEMO_CONNECTORS_SYNC = { connectors: [] };

// ---------------------------------------------------------------------------
// Screens. `module` is the real view served from apps/admin/public (null for
// the static login page). The harness page first runs the shell prelude
// (`shellBoot`, from SHELL_SCREENS below), then `code` drives the view with
// the fixtures above and ends by setting document.title to `<name>-ready`,
// the same convention the `*-shots` tests use to prove the harness ran to
// completion. `expect` lists demo strings that must appear in the painted
// DOM: a screen that renders empty fails even when Chromium writes a PNG.
// Every expect is a dynamic-only marker — a string the static page chrome
// can never contain — because the static chrome alone (buttons, input
// placeholders) already matches naive demo words. The primary proof is the
// #probe JSON each fixture writes (see assertProbe): renderScreen parses it
// from the dump-dom run and fails the screen unless the painted counts
// match the demo fixtures.
// ---------------------------------------------------------------------------

export const SCREENS = Object.freeze([
  { name: 'login', module: null, ready: null, expect: ['Ricevi il link di accesso', 'Ogni conversazione'] },
  { name: 'oggi', module: 'admin-oggi.js', ready: 'oggi-ready', expect: ['Richiama per il preventivo', 'Giulia Romano'] },
  { name: 'clienti', module: 'admin-clienti.js', ready: 'clienti-ready', expect: ['Marco Rossi', 'Anna Bianchi'] },
  { name: 'cliente', module: 'admin-customer-card.js', ready: 'cliente-ready', expect: ['Guido Presti', 'Ciao, vorrei prenotare una prova'] },
  { name: 'import', module: 'admin-customer-data.js', ready: 'import-ready', expect: ['Importa clienti', 'Trascina qui il file', 'Abbina le colonne'] },
  { name: 'pipeline', module: 'admin-pipeline.js', ready: 'pipeline-ready', expect: ['Palestra Esempio', 'Proposta'] },
  // backlog:667f1f1c: short blocks read one compact line «Titolo, 18:00»;
  // the long demo block keeps its full Rome interval.
  { name: 'calendario', module: 'admin-calendario.js', ready: 'calendario-ready', expect: ['Taglio · Ada, 18:00', '09:00–10:30', 'cal-event'] },
  { name: 'sequenze', module: 'admin-sequenze.js', ready: 'sequenze-ready', expect: ['Bentornato in palestra', 'Promemoria appuntamento'] },
  { name: 'agenti', module: 'admin-agenti.js', ready: 'agenti-ready', expect: ['occupati dei lead WhatsApp non contattati', 'Ciao Giulia, ti scrivo per'] },
  // backlog:06d4b855fac4: the demo dashboard follows the requested period
  // (backlog:c0726d0f6d13: --period, else the current UTC month, the same
  // currentPeriod() the fixture builds the demo with), so the cards must
  // read that month — never a hard-coded «ottobre 2026».
  { name: 'reporting', module: 'admin-reporting.js', ready: 'reporting-ready', expect: ['Valore pipeline aperto', `Vinte in ${formatMonth(currentPeriod())}`] },
  { name: 'nuovo-modulo', module: 'admin-reporting.js', ready: 'nuovo-modulo-ready', expect: ['Nuovo modulo personalizzato', 'Genera il modulo'] },
  { name: 'personalizzazione', module: 'admin-personalizzazione.js', ready: 'personalizzazione-ready', expect: ['Kit social', 'Canali di conversazione'] },
  { name: 'catalogo', module: 'admin-catalog.js', ready: 'catalogo-ready', expect: ['Pacchetto 10 lezioni', 'Collegato a Stripe'] },
  { name: 'stato-sync', module: 'admin-sync.js', ready: 'stato-sync-ready', expect: ['Tutto sincronizzato', 'WhatsApp'] },
  { name: 'profilo', module: 'admin-profilo.js', ready: 'profilo-ready', expect: ['I tuoi collegamenti', 'Google Calendar'] },
  { name: 'spazi-accessi', module: 'admin-spazi-accessi.js', ready: 'spazi-accessi-ready', expect: ['Negozio via Roma', 'Palestra centro'] },
  { name: 'connettori', module: 'admin-connectors.js', ready: 'connettori-ready', expect: ['Canali', 'Da collegare', 'Tocca la riga per il dettaglio'] },
  { name: 'componenti', module: 'admin-ui-catalog.js', ready: 'componenti-ready', expect: ['Catalogo dei componenti', 'Primario scuro'] },
]);

export const BO_SCREENS = Object.freeze(SCREENS.map((screen) => screen.name));

// ---------------------------------------------------------------------------
// Shell identity per screen. Mirrors the /bo router (apps/admin/public/app.js
// `shellScreenFor`): the photographed page highlights the same sidebar voice
// and crumbs the same path the app shows for that screen. `id: ''` means the
// screen has an honest crumb with no sidebar highlight, exactly like the app.
// ---------------------------------------------------------------------------

export const SHELL_SCREENS = Object.freeze({
  oggi: { id: 'oggi', label: 'Oggi' },
  clienti: { id: 'clienti', label: 'Clienti' },
  cliente: { id: 'clienti', label: 'Clienti' },
  // The Clienti import tool (backlog:5b164ab5): its own screen
  // (#/import-clienti), reached from the list, with the list's voice
  // highlighted — exactly like shellScreenFor in apps/admin/public/app.js.
  import: { id: 'clienti', label: 'Importa clienti' },
  pipeline: { id: 'pipeline', label: 'Pipeline' },
  calendario: { id: 'calendario', label: 'Calendario' },
  sequenze: { id: 'sequenze', label: 'Sequenze' },
  // backlog:33782ba68747: Agenti, the voice that took Sequenze's place.
  agenti: { id: 'agenti', label: 'Agenti' },
  reporting: { id: 'reporting', label: 'Reporting' },
  'nuovo-modulo': { id: 'nuovo-modulo', label: 'Nuovo modulo' },
  personalizzazione: { id: 'impostazioni', label: 'Personalizzazione' },
  catalogo: { id: 'impostazioni', label: 'Catalogo prodotti' },
  'stato-sync': { id: 'impostazioni', label: 'Stato sync', ai: 'stato-sync' },
  'spazi-accessi': { id: 'impostazioni', label: 'Spazi e accessi' },
  profilo: { id: 'impostazioni', label: 'Profilo' },
  // The connectors screen (BO-F6-02): the same sidebar voice and path the
  // app crumbs for it, exactly like shellScreenFor in app.js.
  connettori: { id: 'impostazioni', label: 'Connettori' },
  // The component catalog (BO-F6-02): an honest crumb with no sidebar
  // highlight, exactly like shellScreenFor in apps/admin/public/app.js.
  componenti: { id: '', label: 'Componenti' },
});

const SHELL_DEMO_SPACE = Object.freeze({ id: 'locale', name: 'Studio Aurora', initials: 'SA' });
const SHELL_DEMO_USER = Object.freeze({ name: 'Elena Rinaldi', email: 'elena@studioaurora.it', role: 'owner' });

/**
 * The shell prelude every harness page runs before its view module: the real
 * `createShellView` renders the sidebar and the topbar (path + AI bar) into
 * the page's shell mounts, with the demo composition the Oggi fixtures use
 * (one pipeline, customer data and sequences composed).
 * @param {string} name
 */
function shellBoot(name) {
  const shell = SHELL_SCREENS[name];
  if (!shell) throw new Error(`bo:shots has no shell identity for screen "${name}"`);
  return `
import { buildShellNav as buildHarnessShellNav, createShellView } from './admin-shell.js';
const shellView = createShellView({
  doc: document,
  sidebar: document.getElementById('boSidebar'),
  topbar: document.getElementById('boTopbar'),
  spaces: [${JSON.stringify(SHELL_DEMO_SPACE)}],
  user: ${JSON.stringify(SHELL_DEMO_USER)},
  screenId: ${JSON.stringify(shell.id)},
  screenLabel: ${JSON.stringify(shell.label)},
  navigate: () => {},
  notify: () => {},
  onLogout: () => {},
  onPickSpace: () => {},
  win: null,
});
shellView.update({
  items: buildHarnessShellNav({
    pipelines: [{ name: 'vendite', label: 'Vendite' }],
    customerDataAvailable: true,
    sequencesAvailable: true,
    agentsAvailable: true,
  }),
  activeScreenId: ${JSON.stringify(shell.id)},
  aiScreenId: ${JSON.stringify(shell.ai ?? null)},
  screenLabel: ${JSON.stringify(shell.label)},
  // The prototype stages a lived-in space: 3 clients and 2 things to fix,
  // so the Clienti and Impostazioni badges paint like the reference.
  clientCount: 3,
  clientCountExact: true,
  fixCount: 2,
});
// The screenshot run fires on page load, not on painted text: under the
// virtual-time budget the Bricolage variable face loses the race and the
// shell paints in fallback metrics (CI recall 0.08 with the webfont
// missing). Await the faces the shell paints before the fixtures run, so
// the load event — and the screenshot — wait for real glyphs. Rejections
// settle the wait instead of hanging the harness.
// backlog:30dc70e6b076: a face loads and decodes in real time; the page
// pacer (PACE_PRELUDE) keeps the virtual clock from running out meanwhile.
await Promise.all([
  document.fonts.load('400 14px "Bricolage Grotesque"', 'Studio Aurora Oggi Clienti'),
  document.fonts.load('700 14px "Bricolage Grotesque"', 'Studio Aurora Oggi Clienti'),
  document.fonts.load('400 12px "Spline Sans Mono"', 'STUDIO AURORA / OGGI 0123456789'),
]).catch(() => {});
await document.fonts.ready.catch(() => {});
const diagEl = document.getElementById('bodiag');
if (diagEl) {
  let cssRules = -1;
  try {
    const link = document.querySelector('link[href="/styles.css"]');
    cssRules = link && link.sheet ? link.sheet.cssRules.length : -3;
  } catch (error) { cssRules = -2; }
  const fonts = document.fonts || null;
  const rectOf = (selector) => {
    const node = document.querySelector(selector);
    if (!node) return null;
    const box = node.getBoundingClientRect();
    return [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)];
  };
  diagEl.textContent = JSON.stringify({
    rects: {
      space: rectOf('.bo-space'),
      badge: rectOf('.bo-space-badge'),
      name: rectOf('.bo-space-name'),
      role: rectOf('.bo-space-role'),
      navFirst: rectOf('.bo-nav-item'),
      pill: rectOf('.bo-nav-item.active'),
      sidebar: rectOf('.bo-sidebar'),
      topbar: rectOf('.bo-topbar'),
      bottomNav: rectOf('.bo-nav-bottom'),
      user: rectOf('.bo-user'),
      logout: rectOf('.bo-logout'),
    },
    roleText: (document.querySelector('.bo-space-role') || { textContent: null }).textContent,
    navCount: document.querySelectorAll('.bo-nav-item').length,
    fonts: fonts ? fonts.status : 'none',
    bricolage: fonts ? fonts.check('700 14px "Bricolage Grotesque"') : false,
    mono: fonts ? fonts.check('400 12px "Spline Sans Mono"') : false,
    cssRules,
    sidebarKids: document.getElementById('boSidebar').childElementCount,
    pill: (document.querySelector('.bo-nav-item.active') || { textContent: null }).textContent,
    space: (document.querySelector('.bo-space-name') || { textContent: null }).textContent,
    dpr: window.devicePixelRatio || 0,
    vw: window.innerWidth || 0,
    vh: window.innerHeight || 0,
  });
}`;
}

const MIN_BYTES = Object.freeze({ desktop: 20000, phone: 10000 });

// First shot plus exactly one retake of a below-floor PNG, then fail naming
// the screen (backlog:418b90704674). The floor itself never moves down.
export const SHOT_MAX_ATTEMPTS = 2;

/**
 * Painted-bytes floor for a viewport kind.
 * @param {string} kind
 */
export function shotFloor(kind) {
  if (kind === 'desktop') return MIN_BYTES.desktop;
  if (kind === 'phone') return MIN_BYTES.phone;
  throw new Error(`bo:shots has no byte floor for viewport "${kind}"`);
}

/**
 * PNG existence plus dimensions for a screenshot file. A below-floor byte
 * count is NOT thrown here: that is the paint race the caller retakes once,
 * while dimensions come straight from `--window-size` and are deterministic,
 * so they throw at once.
 * @param {string} file
 * @param {string} screenName
 * @param {string} kind
 * @param {{ width: number, height: number }} viewport
 */
export function checkShotSize(file, screenName, kind, viewport) {
  if (!existsSync(file)) {
    throw new Error(`${screenName} ${kind}: chromium exits 0 without writing the screenshot`);
  }
  const shot = readPngSize(file);
  if (shot.width !== viewport.width || shot.height !== viewport.height) {
    throw new Error(`${screenName} ${kind}: the PNG is ${shot.width}x${shot.height}, expected ${viewport.width}x${viewport.height}`);
  }
  return shot;
}

/** @param {string} name */
/**
 * @param {string} name
 * @param {{ period?: string|null }} [options] YYYY-MM the reporting demo
 * answers to (backlog:c0726d0f6d13); null reads the current UTC month
 */
function fixtureScript(name, options = {}) {
  switch (name) {
    case 'oggi': return `
import { createOggiView, buildOggiLinks } from './admin-oggi.js';
import { buildShellNav } from './admin-shell.js';
const TASKS = ${JSON.stringify(DEMO_TASKS)};
const APPOINTMENTS = ${JSON.stringify(DEMO_APPOINTMENTS)};
const MESSAGES = ${JSON.stringify(DEMO_MESSAGES)};
const ACTIVITY = ${JSON.stringify(DEMO_SYNC_ACTIVITY)};
const seenChannelReads = [];
const client = {
  async request(path, options = {}) {
    if (String(options.method ?? 'GET').toUpperCase() !== 'GET') {
      return { task: { ...TASKS[0], status: 'completed' } };
    }
    if (path === '/api/schema') return { domains: { work: {}, appointments: {}, channels: {}, interactions: {} } };
    if (path === '/api/profile') return null;
    if (path === '/api/spine/memberships') return { items: [] };
    if (path.startsWith('/api/modules/work-task/records/')) {
      const id = path.split('/').pop();
      return TASKS.find((task) => task.id === id) ?? TASKS[0];
    }
    if (path.startsWith('/api/modules/work-task/records')) return { items: TASKS };
    if (path.startsWith('/api/modules/appointment/records')) return { items: APPOINTMENTS };
    if (path.startsWith('/api/modules/channel-connection/records')) {
      seenChannelReads.push(path);
      return { items: [] };
    }
    if (path.startsWith('/api/connectors/activity?spaceId=locale&')) return ACTIVITY;
    if (path.startsWith('/api/modules/interaction-message/records')) return { items: MESSAGES };
    if (path.startsWith('/api/modules/interaction-call/records')) return { items: [] };
    throw new Error('unexpected read: ' + path);
  },
};
const links = buildOggiLinks(buildShellNav({
  pipelines: [{ name: 'vendite', label: 'Vendite' }],
  customerDataAvailable: true,
  sequencesAvailable: true,
}));
// The live page opens Oggi with the active space (app.js passes a spaceId
// reader): without it loadOggiData skips the scoped connections read and
// the shot paints the read-failure line instead of the channel strip.
const view = createOggiView({ doc: document, mount: document.getElementById('view-module'), client, spaceId: () => 'locale', navigate: () => {} });
await view.render({ spaceName: 'Spazio locale', userName: 'Elena', links, now: new Date('2026-10-19T07:00:00.000Z') });
// Rendered mounts only: whole-page text would also include this very module
// script (fixture JSON plus the match patterns), so page-wide counts reject
// healthy renders. The same rule holds for every probe below: read the
// painted #view-module, never the whole page.
const oggiViewText = document.getElementById('view-module').textContent;
const oggiTitles = [...document.querySelectorAll('#view-module .bo-oggi-title')].map((node) => node.textContent);
document.getElementById('probe').textContent = JSON.stringify({
  recap: oggiViewText.includes('Oggi hai 2 cose da fare e 2 appuntamenti'),
  tasks: oggiTitles.filter((title) => title === 'Richiama per il preventivo' || title === 'Prepara la call con i prezzi del pacchetto').length,
  strip: oggiViewText.includes('1 di 11 collegati'),
  channelsError: oggiViewText.includes('non si sono potuti leggere'),
  unscoped: seenChannelReads.filter((read) => !String(read).includes('filter.spaceId')).length,
});
document.title = 'oggi-ready';`;
    case 'clienti': return `
import { createCustomerListView } from './admin-clienti.js';
const ROWS = ${JSON.stringify(DEMO_CLIENTS)};
const MENUS = {
  // Demo-shaped counts (Tutti 3 covers the 3 demo rows); rinnovi names no
  // count on purpose, so the render proves the honest absence (bare label,
  // never a false 0) for an unreadable dependency
  // (backlog:22d4dd0f, C10; backlog:5af848afdb63).
  views: [
    { id: 'tutti', label: 'Tutti', count: 3 },
    { id: 'ricontattare-oggi', label: 'Da ricontattare oggi', count: 1 },
    { id: 'nuovi-lead', label: 'Nuovi lead', count: 1 },
    { id: 'clienti-attivi', label: 'Clienti attivi', count: 1 },
    { id: 'rinnovi-30-giorni', label: 'Rinnovi entro 30 giorni' },
  ],
  sorts: [
    { id: 'recent', label: 'Ultimo contatto' },
    { id: 'name', label: 'Nome A-Z' },
    { id: 'value', label: 'Valore offerta' },
    { id: 'status', label: 'Stato' },
  ],
  columns: [
    { id: 'canali', label: 'Canali', always: false, ai: false, def: true },
    { id: 'stato', label: 'Stato', always: false, ai: false, def: true },
    { id: 'ultimo', label: 'Ultimo contatto', always: false, ai: false, def: true },
    { id: 'prossimo', label: 'Prossimo passo', always: false, ai: false, def: true },
    { id: 'calendario', label: 'Calendario', always: false, ai: false, def: true },
    { id: 'email', label: 'Email', always: false, ai: false, def: false },
    { id: 'telefono', label: 'Telefono', always: false, ai: false, def: false },
    { id: 'offerta', label: 'Valore offerta', always: false, ai: false, def: false },
    { id: 'budget', label: 'Budget dichiarato', always: false, ai: true, def: false },
  ],
  pageSizes: [10, 25, 50],
};
const client = {
  async request(path) {
    if (path === '/api/schema') return { customerListContract: 1 };
    return { customerListContract: 1, items: ROWS, total: ROWS.length, page: 1, pageSize: 10, pages: 1, totalIsExact: true, ...MENUS };
  },
};
const store = { map: new Map(), getItem(k) { return this.map.get(k) ?? null; }, setItem(k, v) { this.map.set(k, v); } };
const view = createCustomerListView({ doc: document, mount: document.getElementById('view-module'), client, storage: store, notify: () => {} });
await view.render();
document.getElementById('probe').textContent = JSON.stringify({
  rows: document.querySelectorAll('#view-module .bo-clienti-row').length,
  pills: Array.from(document.querySelectorAll('#view-module button[role="tab"]'), (tab) => tab.textContent),
});
document.title = 'clienti-ready';`;
    case 'cliente': return `
import { createCustomerCardView } from './admin-customer-card.js';
const CARD = ${JSON.stringify(DEMO_CARD)};
const TIMELINE = ${JSON.stringify(DEMO_TIMELINE)};
const PROFILE = ${JSON.stringify(DEMO_PROFILE)};
const client = {
  async request(path) {
    if (path.startsWith('/api/customer-hub/')) {
      if (path.includes('/card/')) return CARD;
      return TIMELINE;
    }
    if (path.startsWith('/api/customer-data/profile/')) return PROFILE;
    if (path.startsWith('/api/customer-data/enriched/')) {
      return { customerEnrichmentContract: 1, subject: { resource: 'contact', id: 'c1' }, linked: false, optedOut: null, items: [] };
    }
    if (path.startsWith('/api/call-intelligence/calls/')) return { calls: [] };
    throw new Error('unexpected request ' + path);
  },
};
await createCustomerCardView({ doc: document, mount: document.getElementById('view-module'), client }).renderCard('contact', 'c1');
document.getElementById('probe').textContent = JSON.stringify({
  name: document.getElementById('view-module').textContent.includes('Guido Presti'),
});
document.title = 'cliente-ready';`;
    case 'import': return `
import { createCustomerDataView } from './admin-customer-data.js';
const META = {
  customerDataContract: 1,
  import: {
    mapping: { name: 'customer-rows', version: 1 },
    maxRows: 500,
    acceptance: ['partial', 'all_or_nothing'],
  },
};
const client = {
  async request(path) {
    if (path === '/api/schema') return { domains: { 'customer-data': { metadata: META } } };
    return { items: [] };
  },
};
const view = createCustomerDataView({ doc: document, mount: document.getElementById('view-module'), client, navigate: () => {}, notify: () => {}, spaceName: 'Studio Aurora' });
await view.render();
// Drive the tool like the operator: load a demo CSV through the real file
// control, so the shot proves all three steps (drop zone, column match,
// table check) instead of the empty first step.
const input = document.querySelector('#view-module input[name="file"]');
const CSV = 'nome,email,telefono\\nAda,ada@esempio.it,+39 333 1234567\\nBo,bo@esempio.it,+39 333 7654321\\n';
const transfer = new DataTransfer();
transfer.items.add(new File([CSV], 'clienti.csv', { type: 'text/csv' }));
input.files = transfer.files;
// The demo file's bytes are already here: hand them over without a Blob
// read. Chromium's virtual clock waits for network fetches, not for Blob
// I/O, so on a loaded runner the read used to land after the budget and
// the shot ended with no import-ready (bo:shots import, PR #828 and #833).
// The view still reads the file through its own file.arrayBuffer() call.
const bytes = new TextEncoder().encode(CSV);
Object.defineProperty(input.files[0], 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer.slice(0)) });
input.dispatchEvent(new Event('change', { bubbles: true }));
// The mapping step paints once the view's own promise chain settles: wait
// for that paint, never for a wall-clock deadline that spends the budget.
await new Promise((resolve, reject) => {
  const mount = document.getElementById('view-module');
  const ready = () => mount.querySelector('select[name="mapping-0"]') !== null;
  if (ready()) { resolve(); return; }
  const watch = new MutationObserver(() => {
    if (!ready()) return;
    watch.disconnect();
    resolve();
  });
  watch.observe(mount, { childList: true, subtree: true });
  // A refused file paints its own error line instead of the mapping: say
  // so, never wait for a step that will not come.
  const refused = mount.querySelector('.customer-data-error');
  if (refused !== null) {
    new MutationObserver(() => {
      if (refused.textContent.trim() !== '') reject(new Error('the import tool refused the demo file: ' + refused.textContent));
    }).observe(refused, { childList: true, characterData: true, subtree: true });
  }
});
const painted = document.getElementById('view-module');
document.getElementById('probe').textContent = JSON.stringify({
  back: painted.querySelectorAll('[data-action="back-to-clienti"]').length,
  title: painted.textContent.includes('Importa clienti'),
  crumb: painted.textContent.includes('Clienti') && painted.textContent.includes('Importa'),
  drop: painted.querySelectorAll('[data-drop="customer-import"]').length,
  rows: painted.querySelectorAll('.bo-import-table tr').length,
});
document.title = 'import-ready';`;
    case 'pipeline': return `
import { createPipelineBoard } from './admin-pipeline.js';
const PIPELINE = ${JSON.stringify(DEMO_PIPELINE)};
const DEALS = ${JSON.stringify(DEMO_DEALS)};
const client = {
  async request(path, options = {}) {
    if (path === '/api/schema') return { pipelineContract: 1, pipelines: [PIPELINE] };
    if (options.method === 'POST') return { ok: true };
    return { items: DEALS };
  },
};
const board = createPipelineBoard({ doc: document, mount: document.getElementById('view-module'), client });
await board.renderBoard('accordo-sales');
document.getElementById('probe').textContent = JSON.stringify({
  deals: document.querySelectorAll('#view-module .pipeline-card').length,
});
document.title = 'pipeline-ready';`;
    case 'calendario': return `
import { createCalendarioView } from './admin-calendario.js';
const WEEK = ${JSON.stringify(DEMO_WEEK)};
const SLOTS = ${JSON.stringify(DEMO_SLOTS)};
// backlog:913c61ec: a phrase with a time proposes that time only, so the shot
// drafts a day without a time («giovedì») to paint two proposals and a ghost.
const DRAFT = { teamMemberId: 'marco', serviceKey: 'taglio', day: '2026-10-22', durationMinutes: 30, notes: 'taglio per Ada' };
// The space roster (design check #750): the week books «marco» and «sara»;
// the roster joins «marco» to Marco Ferri (google|1002) by person key and
// names Sara, so Team and «Scegli una persona…» paint people, never ids.
const MEMBERS = ${JSON.stringify([...DEMO_MEMBERS, DEMO_SARA])};
const client = {
  async request(path) {
    if (path === '/api/spine/memberships') return { items: MEMBERS };
    if (path.startsWith('/api/appointments/team-week')) return WEEK;
    // Block titles read the catalog service names (backlog:5fbebe8559e9);
    // the demo has no customer profiles, so the row labels name them.
    if (path.startsWith('/api/catalog/products')) {
      return { products: [{ sku: 'taglio', name: 'Taglio' }, { sku: 'barba', name: 'Barba' }] };
    }
    if (path.startsWith('/api/customer-data/profile/')) {
      throw Object.assign(new Error('no profile'), { code: 'NOT_FOUND', status: 404 });
    }
    if (path === '/api/appointments/phrase') return { draft: DRAFT, dryRun: false, spaceId: 'demo' };
    if (path.startsWith('/api/appointments/suggest-slots')) {
      // Marco holds two identities (marco, google|1002): the search asks for
      // the whole person, both answer the same free slots.
      return { from: '', to: '', slotMinutes: 30, members: [{ teamMemberId: 'marco', slots: SLOTS }, { teamMemberId: 'google|1002', slots: SLOTS }] };
    }
    throw new Error('unexpected ' + path);
  },
};
// Fetta 9 renders teamMemberId as a <select> when the team is known, so the
// lookup spans every named field, never only <input>.
const byName = (inputName) => document.querySelector('[name="' + inputName + '"]');
const click = (label) => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(label)).click();
// The demo clock is a workday inside the fixture week: openingWeekKeys
// (backlog:df55cf25) rolls Saturday/Sunday forward to the coming week,
// and a weekend pin would open an empty week with no demo events.
const view = createCalendarioView({
  doc: document,
  mount: document.getElementById('view-module'),
  client,
  now: () => new Date('2026-10-22T10:00:00Z'),
});
await view.render();
// The roster loads the whole team's week by itself: no typed filter.
await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 100));
document.querySelector('textarea[name="phrase"]').value = 'trova 30 minuti con marco giovedì';
click('Trova slot liberi');
await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 100));
// No Conferma click here: booking belongs to the operator, and the demo
// client answers no confirm endpoint — the PNG proves rows and ghosts.
document.getElementById('probe').textContent = JSON.stringify({
  days: document.querySelectorAll('.cal-day').length,
  // backlog:667f1f1c: short blocks carry no strong — their line lives in
  // .cal-compact («Titolo, 18:00»), like tests/admin-calendario-shots.test.js.
  events: [...document.querySelectorAll('.cal-event strong, .cal-event .cal-compact')].map((n) => n.textContent),
  lede: document.querySelector('.cal-wrap .lede') ? document.querySelector('.cal-wrap .lede').textContent : null,
  filled: byName('teamMemberId').value + '|' + byName('date').value + '|' + byName('start').value,
  proposals: [...document.querySelectorAll('.cal-slots button')].filter((b) => b.textContent === 'Conferma').length,
  ghosts: [...document.querySelectorAll('button')].filter((b) => b.textContent.startsWith('✦ Proposta')).length,
  // Fetta 8 names out-of-grid proposals under the grid instead of ghosting
  // them: the 19:00 demo slot paints this note, never a second ghost.
  outside: [...document.querySelectorAll('p.empty')].filter((n) => n.textContent.startsWith('✦ Proposta')).length,
});
document.title = 'calendario-ready';`;
    case 'sequenze': return `
import { createSequenzeView } from './admin-sequenze.js';
const SEQUENCES = ${JSON.stringify(DEMO_SEQUENCES)};
const STEPS = ${JSON.stringify(DEMO_SEQUENCE_STEPS)};
const ENROLLMENTS = ${JSON.stringify(DEMO_ENROLLMENTS)};
const SENDS = ${JSON.stringify(DEMO_SENDS)};
const client = {
  async request(path) {
    if (path === '/api/schema') return { domains: { sequences: { sequencesContract: 1 } } };
    if (path.includes('/sequence-step/')) return { items: STEPS.filter((s) => path.includes(encodeURIComponent(s.sequenceSourceKey)) || !path.includes('filter.sequenceSourceKey')) };
    if (path.includes('/sequence-enrollment/')) return { items: ENROLLMENTS };
    if (path.includes('/sequence-send/')) return { items: SENDS };
    if (path.includes('/sequence/')) return { items: SEQUENCES };
    throw new Error('unexpected ' + path);
  },
};
const view = createSequenzeView({ doc: document, mount: document.getElementById('view-module'), client, spaceId: () => 'presti' });
await view.renderSequenze();
await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 100));
document.querySelector('button[data-open]').click();
await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 100));
document.querySelector('button[data-action]').click();
await new Promise((r) => setTimeout(r, 100));
document.getElementById('probe').textContent = JSON.stringify({
  rows: document.querySelectorAll('.bo-seq-row').length,
  names: [...document.querySelectorAll('.bo-seq-name')].map((n) => n.textContent),
  detail: document.querySelectorAll('.bo-seq-section h3')[1] ? document.querySelectorAll('.bo-seq-section h3')[1].textContent : null,
  steps: document.querySelectorAll('.bo-seq-step').length,
  firstDay: document.querySelector('.bo-seq-day') ? document.querySelector('.bo-seq-day').textContent : null,
  firstChannel: document.querySelector('.bo-seq-channel') ? document.querySelector('.bo-seq-channel').textContent : null,
  confirm: document.querySelector('.bo-seq-confirm') ? document.querySelector('.bo-seq-confirm').textContent : null,
});
document.title = 'sequenze-ready';`;
    case 'agenti': return `
import { createAgentiView } from './admin-agenti.js';
const CATALOG = ${JSON.stringify(DEMO_AGENT_CATALOG)};
const AGENTS = ${JSON.stringify(DEMO_AGENTS)};
const ASSIGNMENTS = ${JSON.stringify(DEMO_ASSIGNMENTS)};
const RUNS = ${JSON.stringify(DEMO_RUNS)};
const client = {
  async request(path) {
    if (path.indexOf('/api/agents/catalog') === 0) return { agents: CATALOG };
    if (path.includes('/teammate-agent/')) return { items: AGENTS };
    if (path.includes('/teammate-assignment/')) return { items: ASSIGNMENTS };
    if (path.includes('/teammate-run/')) return { items: RUNS };
    throw new Error('unexpected ' + path);
  },
};
const view = createAgentiView({ doc: document, mount: document.getElementById('view-module'), client, spaceId: () => 'presti', now: () => '2026-11-07T10:00:00.000Z' });
await view.render();
document.getElementById('probe').textContent = JSON.stringify({
  agents: document.querySelectorAll('#view-module .bo-agent-card').length,
  dafare: document.querySelectorAll('#view-module .bo-dafare-item').length,
  catalog: document.querySelectorAll('#view-module .bo-catalog-item').length,
  disabled: Array.from(document.querySelectorAll('#view-module .bo-dafare-actions button')).filter((b) => b.disabled).length,
  live: Array.from(document.querySelectorAll('#view-module .bo-dafare-actions button')).filter((b) => !b.disabled).length,
  talk: document.querySelectorAll('#view-module .bo-agent-talk').length,
});
document.title = 'agenti-ready';`;
    case 'reporting': {
      // backlog:06d4b855fac4: the whole demo answers the period the screen
      // asks for (backlog:c0726d0f6d13: --period, else the current UTC
      // month): model, bundle rows, card labels and CSV name alike, never a
      // fixed October.
      const period = options.period ?? currentPeriod();
      const MODEL = JSON.stringify(reportingModelFor(period));
      const ROWS = JSON.stringify(reportingBundleRows(period));
      return `
import { createReportingView } from './admin-reporting.js';
const MODEL = ${MODEL};
const client = {
  async request(path) {
    if (path.includes('/api/reporting/dashboard')) return structuredClone(MODEL);
    return { items: ${ROWS} };
  },
};
const view = createReportingView({ doc: document, mount: document.getElementById('view-module'), client, navigate: () => {}, log: () => {}, download: () => {} });
await view.renderReporting();
document.getElementById('probe').textContent = JSON.stringify({
  kpis: ((document.querySelector('#view-module .metrics')?.textContent ?? '').match(/Valore pipeline aperto|Preventivi aperti|Tasso di chiusura/g) ?? []).length,
});
document.title = 'reporting-ready';`;
    }
    case 'nuovo-modulo': return `
import { createReportingView } from './admin-reporting.js';
const client = { async request() { return { items: [] }; } };
const view = createReportingView({ doc: document, mount: document.getElementById('view-module'), client, navigate: () => {}, onAskAi: () => {}, log: () => {}, download: () => {} });
view.renderNuovoModulo();
// The prototype's "+ Nuovo modulo" menu, open, so the photo shows both options.
const add = document.querySelector('.bo-add-button');
if (add) add.click();
document.getElementById('probe').textContent = JSON.stringify({
  questions: document.querySelectorAll('.bo-modulo-field').length,
  cta: [...document.querySelectorAll('button')].some((b) => b.textContent === 'Genera il modulo'),
  devClosed: document.querySelector('details.bo-modulo-dev') ? !document.querySelector('details.bo-modulo-dev').open : false,
});
document.title = 'nuovo-modulo-ready';`;
    case 'profilo': return `
import { createProfiloView } from './admin-profilo.js';
const client = { async request() { return {
  member: { name: 'Elena Rinaldi', email: 'elena@studioaurora.it', role: 'owner' },
  connections: { available: true, reason: null, items: [
    { connector: 'calendar', status: 'connected', account: 'elena@studioaurora.it' },
    { connector: 'gmail', status: 'disconnected', account: null },
  ] },
}; } };
const view = createProfiloView({ doc: document, mount: document.getElementById('view-module'), client,
  member: () => ({ name: 'Elena Rinaldi', email: 'elena@studioaurora.it', role: 'owner' }) });
await view.render();
document.getElementById('probe').textContent = JSON.stringify({
  rows: document.querySelectorAll('.bo-profilo-conn').length,
  collega: document.querySelectorAll('.bo-profilo-collega').length,
});
document.title = 'profilo-ready';`;
    case 'personalizzazione': return `
import { createPersonalizzazioneView } from './admin-personalizzazione.js';
const UNITS = ${JSON.stringify(DEMO_UNITS)};
const ROWS = ${JSON.stringify(DEMO_PACKAGE_ROWS)};
const client = {
  async request(path, options = {}) {
    if (path === '/api/space-packages/catalog') return { units: UNITS };
    if (path.startsWith('/api/modules/space-package/records')) return { items: ROWS };
    if (path.startsWith('/api/space-packages/preview')) {
      return { headline: 'Canali: 1 riga. La Prova non scrive nulla.', counts: [{ module: 'channel-connection', count: 1 }], uncomposed: [], writes: 0 };
    }
    // A mixed state, like the prototype: two channels connected (✓), the rest to connect (+).
    if (path.startsWith('/api/connectors?')) return { connectors: [
      { channel: 'whatsapp', connectionKey: 'wa-demo', status: 'active' },
      { channel: 'email', connectionKey: 'mail-demo', status: 'active' },
    ] };
    throw new Error('unexpected request ' + path);
  },
};
const view = createPersonalizzazioneView({ doc: document, mount: document.getElementById('view-module'), client, navigate: () => {}, spaceId: () => 'locale' });
// The shots prove the Connettori content (hero + prototype card sections),
// the screen the review compares against the prototype.
view.test.state.tab = 'connettori';
await view.render();
document.getElementById('probe').textContent = JSON.stringify({
  hero: document.getElementById('view-module').textContent.includes('Kit social'),
  sections: (document.getElementById('view-module').textContent.match(/Canali di conversazione|Agenda, lead e pagamenti/g) ?? []).length,
  connected: document.querySelectorAll('[title="Collegato"]').length,
  toConnect: document.querySelectorAll('button[aria-label^="Collega "]').length,
});
document.title = 'personalizzazione-ready';`;
    case 'catalogo': return `
import { createCatalogView } from './admin-catalog.js';
const MANUAL = ${JSON.stringify(DEMO_CATALOG)};
const SCHEMA = { commercial: { commercialContract: 1, discountPolicies: [{
  name: 'catalog-price-rules', version: 1, label: 'Catalog price rules',
  fingerprint: 'shot', config: { autoApproveMaxBps: 1000, ownerApprovalMaxBps: 3000, approvalKey: 'owner' },
}] } };
const client = {
  async request(path) {
    if (path === '/api/schema') return SCHEMA;
    if (path.startsWith('/api/catalog/products')) return MANUAL;
    throw new Error('unexpected ' + path);
  },
};
const view = createCatalogView({ doc: document, mount: document.getElementById('view-module'), client });
await view.renderTable({});
document.getElementById('probe').textContent = JSON.stringify({
  table: document.querySelector('.catalog-list') ? document.querySelector('.catalog-list').textContent.slice(0, 200) : null,
  stripe: (document.querySelector('.catalog-stripe') ?? { textContent: null }).textContent,
  rules: (document.querySelector('.catalog-rule-bands') ?? { textContent: null }).textContent,
});
document.title = 'catalogo-ready';`;
    case 'stato-sync': return `
import { createSyncView } from './admin-sync.js';
const ACTIVITY = ${JSON.stringify(DEMO_SYNC_ACTIVITY)};
const client = {
  async request(path, options = {}) {
    if (String(options.method ?? 'GET').toUpperCase() !== 'GET') {
      if (path === '/api/connectors/sync-now') return { pulled: 1 };
      throw new Error('unexpected mutation ' + path);
    }
    if (path === '/api/schema') return { domains: { channels: { metadata: { channelsContract: 1, adapters: [] } } } };
    if (path.startsWith('/api/connectors/activity')) return ACTIVITY;
    if (path.startsWith('/api/modules/data-quality-issue/records')) return { items: [] };
    if (path.startsWith('/api/modules/duplicate-candidate/records')) return { items: [] };
    throw new Error('unexpected GET ' + path);
  },
};
const storage = { getItem: () => 'locale', setItem: () => {}, removeItem: () => {} };
const view = createSyncView({ doc: document, mount: document.getElementById('view-module'), client, storage, navigate: () => {}, toast: () => {} });
await view.render();
document.getElementById('probe').textContent = JSON.stringify({
  ok: document.getElementById('view-module').textContent.includes('Tutto sincronizzato'),
  count: document.querySelector('.bo-sync-count')?.textContent,
});
document.title = 'stato-sync-ready';`;
    case 'spazi-accessi': return `
import { SPAZI_AI_MASTER, createSpaziAccessiView } from './admin-spazi-accessi.js';
const SPACES = ${JSON.stringify(DEMO_SPACES)};
const MEMBERS = ${JSON.stringify(DEMO_MEMBERS)};
const TEAM_AGENTS = ${JSON.stringify(DEMO_AGENTS)};
// The proof exercises the wired production path (app.js passes onPickSpace
// and serves the same reads): connectors and the exact customer total paint
// the C7 statistic on both cards, and the non-active card paints «Apri».
const client = {
  async request(path, options) {
    const opts = options || {};
    if (path === '/api/spine/context') {
      // The production shape: the verified session subject (Elena's Google
      // login), so «Rimuovi» shows on the other rows (backlog:9d06eb1e174b).
      return { identity: { subject: 'google|1001', kind: 'verified-user' }, membership: { role: 'owner', subject: 'google|1001' }, roles: { owner: [], operator: [], observer: [] } };
    }
    if (path === '/api/spine/memberships' && String(opts.method || 'GET').toUpperCase() !== 'POST') {
      return { items: MEMBERS };
    }
    if (path.indexOf('/api/space-permissions/effective') === 0) {
      return { spaceId: 'spazio-1', overrides: [] };
    }
    if (path.indexOf('/api/connectors') === 0) {
      // Real rows name their channel: the space card counts linked channels
      // with the shared count (backlog:e381c48581fa), two here.
      return { connectors: [
        { channel: 'whatsapp', connectionKey: 'wa-1', status: 'active' },
        { channel: 'email', connectionKey: 'mail-1', status: 'active' },
        { channel: 'instagram', connectionKey: 'ig-1', status: 'revoked' },
      ] };
    }
    if (path.indexOf('/api/customer-data/customers') === 0) {
      return { items: [], total: 3, totalIsExact: true, page: 1, pageSize: 10, pages: 1 };
    }
    // backlog:33782ba68747: the space's agents sit beside the people.
    if (path.indexOf('/api/modules/teammate-agent/records') === 0) return { items: TEAM_AGENTS };
    throw new Error('unexpected ' + path);
  },
};
const view = createSpaziAccessiView({
  doc: document,
  mount: document.getElementById('view-module'),
  client,
  spaces: function () { return SPACES; },
  activeSpaceId: function () { return 'spazio-1'; },
  onPickSpace: function () {},
});
await view.render();
// backlog:2c3156a4: the master «AI dello spazio» switch sits above the five.
const toggles = Array.from(document.querySelectorAll('#view-module button[role="switch"]'));
const masterToggles = toggles.filter((node) => node.getAttribute('aria-label') === SPAZI_AI_MASTER.label);
const masterTop = masterToggles.length === 1 ? masterToggles[0].getBoundingClientRect().top : null;
const masterAbove = masterToggles.length === 1 && toggles[0] === masterToggles[0]
  && toggles.slice(1).every((node) => node.getBoundingClientRect().top > masterTop);
document.getElementById('probe').textContent = JSON.stringify({
  spaces: document.querySelectorAll('#view-module .bo-spazi-card').length,
  here: document.querySelector('#view-module .bo-spazi-here')
    ? document.querySelector('#view-module .bo-spazi-here').textContent : null,
  members: document.querySelectorAll('#view-module .bo-spazi-member').length,
  avatars: document.querySelectorAll('#view-module .bo-spazi-avatar').length,
  pills: document.querySelectorAll('#view-module .bo-spazi-role').length,
  switches: toggles.length,
  master: masterToggles.length,
  masterAbove,
  stats: Array.from(document.querySelectorAll('#view-module .bo-spazi-stat'), (node) => node.textContent),
  apri: Array.from(document.querySelectorAll('#view-module button')).filter((node) => node.textContent === 'Apri').length,
  agents: document.querySelectorAll('#view-module .bo-agent-member').length,
});
document.title = 'spazi-accessi-ready';`;
    case 'connettori': return `
import { createConnectorsView } from './admin-connectors.js';
const SCHEMA = ${JSON.stringify(DEMO_CONNECTORS_SCHEMA)};
const SYNC = ${JSON.stringify(DEMO_CONNECTORS_SYNC)};
const client = {
  async request(path) {
    if (path === '/api/schema') return SCHEMA;
    if (path.startsWith('/api/connectors?')) return SYNC;
    throw new Error('unexpected request ' + path);
  },
};
const storage = { getItem: () => 'locale', setItem: () => {}, removeItem: () => {} };
const view = createConnectorsView({ doc: document, mount: document.getElementById('view-module'), client, navigate: () => {}, storage });
await view.render();
document.getElementById('probe').textContent = JSON.stringify({
  rows: document.querySelectorAll('#view-module .bo-conn-row').length,
  badges: document.querySelectorAll('#view-module .bo-conn-row .bo-profilo-tile').length,
  openers: document.querySelectorAll('#view-module .bo-conn-row .bo-conn-open').length,
  flows: document.querySelectorAll('#view-module [data-action="connect-open"]').length,
  unavailable: [...document.querySelectorAll('#view-module .bo-conn-row .ui-channel-state')]
    .filter((node) => node.textContent.includes('Non ancora disponibile')).length,
});
document.title = 'connettori-ready';`;
    case 'componenti': return `
import { createUiCatalogView } from './admin-ui-catalog.js';
createUiCatalogView({ doc: document, mount: document.getElementById('view-module') }).render();
document.getElementById('probe').textContent = JSON.stringify({
  sections: document.querySelectorAll('.ui-section').length,
  controls: document.querySelectorAll('button,select,input,textarea').length,
});
document.title = 'componenti-ready';`;
    default:
      throw new Error(`bo:shots has no harness for screen "${name}"`);
  }
}

// ---------------------------------------------------------------------------
// Harness pages and the loopback fixture server. The server only serves the
// repo's own static assets plus one generated harness page per screen: no
// proxy, no external fetch, so the run works fully offline.
// ---------------------------------------------------------------------------

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
});

/**
 * The page Chromium opens for a screen: the static login page as-is, or the
 * /bo page itself (apps/admin/public/index.html) with the real shell chrome
 * and the view module mounted where the app mounts it. The completion probe
 * stays in the DOM but hidden, so it can never leak into a PNG.
 * @param {string} name
 * @param {string} publicDir
 * @param {{ period?: string|null }} [options] forwarded to fixtureScript
 * (backlog:c0726d0f6d13)
 */
/**
 * The login probe writer. The static login page carries no `#probe` div, so
 * the harness appends one plus a module script that records the painted
 * login facts the review gate asserts (see `assertProbe` 'login'): the
 * magic-link form, its email field, the Google button, the story panel and
 * the installed #408 progressive enhancement (`form.noValidate`). The div
 * stays hidden, so the photograph keeps the real page pixels.
 */
const LOGIN_PROBE_HTML = `<div id="probe" hidden></div><script type="module">
const loginForm = document.querySelector('form.login-magic');
document.getElementById('probe').textContent = JSON.stringify({
  magic: loginForm !== null,
  email: document.querySelectorAll('#login-email').length,
  google: document.querySelectorAll('.login-google').length,
  story: document.querySelectorAll('.login-story h1').length,
  noValidate: loginForm !== null && loginForm.noValidate === true,
});
</script>`;

export function harnessHtml(name, publicDir, options = {}) {
  if (name === 'login') {
    const markup = readFileSync(join(publicDir, 'login.html'), 'utf8');
    if (!markup.includes('</body>')) {
      throw new Error('bo:shots has no body close for the login harness');
    }
    return markup.replace('</body>', `${LOGIN_PROBE_HTML}</body>`);
  }
  const screen = SCREENS.find((entry) => entry.name === name);
  if (!screen || !screen.module) throw new Error(`bo:shots has no harness for screen "${name}"`);
  return `<!doctype html><html lang="it"><head><meta charset="utf-8">`
    + PACE_PRELUDE
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<link rel="stylesheet" href="/styles.css">`
    // The text caret blinks on the real clock's beat (see PACE_PRELUDE): a
    // focused field would show it in one run and not the next.
    + `<style>* { caret-color: transparent !important; }</style></head>`
    + `<body><main class="bo-shell">`
    + `<aside class="bo-sidebar" id="boSidebar" aria-label="Navigazione backoffice"></aside>`
    + `<div class="bo-main"><div class="bo-topbar" id="boTopbar"></div>`
    + `<section id="view-module" aria-live="polite"></section>`
    + `<footer data-bo-technical><span>Accordo v0.1.0</span>`
    + `<span>Same services behind Admin · REST · CLI · MCP</span></footer>`
    + `</div></main>`
    + `<aside class="bo-assistant-slot" id="boAssistant" aria-label="Assistente AI"></aside>`
    + `<div id="probe" hidden></div>`
    + `<div id="bodiag" hidden></div>`
    + `<script type="module">${shellBoot(name)}${fixtureScript(name, options)}</script></body></html>`;
}

/**
 * The pacer (backlog:30dc70e6b076). Chromium's `--virtual-time-budget`
 * keeps the virtual clock still while a network fetch is pending, and only
 * then: the moment the page waits on anything else with no fetch open — a
 * webfont decoding, a Blob read, any work off the main thread — the clock
 * jumps straight to the next timer, and with none pending to the end of
 * the budget, so the run ends. On a loaded runner such a wait ended shots
 * before their ready title («import desktop … no import-ready»,
 * «nuovo-modulo phone …», then «cliente desktop … no cliente-ready» on
 * #836 and #839). Holding each known wait (#841) cured the waits we knew
 * of, one by one, and a hold freezes the clock outright: a webfont load
 * that needs the clock to move then hangs until the hold gives up.
 *
 * The cure lives here, once, for every harness: until the harness writes
 * its `<name>-ready` title (or throws), the page keeps one beat going — a
 * fetch the shot server answers after PACE_MS of real time, then a virtual
 * timer of PACE_STEP_MS. While the fetch is pending the clock stands still;
 * during the timer it can move at most PACE_STEP_MS. So the virtual clock
 * never runs faster than PACE_STEP_MS per PACE_MS of real time while the
 * harness works: a wait off the main thread costs its real length, never
 * the whole budget, and timers, frames and webfonts keep moving. At the
 * ready title the beat stops and the budget runs out at once, as before.
 */
export const VIRTUAL_BUDGET_MS = 600_000;
/**
 * backlog:c7e97de6cf1f — the budget above is no deadline. In CI under load
 * a harness did not reach its ready title (or the PNG came out almost
 * blank, 11631 bytes) because 8 s of virtual time is ~16 s of real time at
 * the pacer's rate: a module graph that took longer to compile on a busy
 * runner simply ran out of clock. Now the run ends on the page's own
 * signals: at the ready title the beat stops and the clock jumps to the end
 * at once (a large budget costs nothing then), and a harness that stops
 * making progress — no asset fetched, no DOM change, no new resource for
 * STALL_MS of real time — is stopped by the shot server, which tells the
 * page to stop its beat. A slow machine that keeps working keeps going.
 */
export const STALL_MS = 30_000;
/** Real time of one beat. */
export const PACE_MS = 20;
/** Virtual time one beat may let pass. */
export const PACE_STEP_MS = 10;

export const PACE_PRELUDE = `<script>
(() => {
  const later = window.setTimeout.bind(window);
  let done = false;
  // backlog:c7e97de6cf1f: each beat carries how far the page got (DOM
  // changes, resources loaded, ready state); the shot server answers 205
  // once nothing moved for STALL_MS of real time, and the beat stops.
  // Structure and text only: a blinking or pulsing attribute is no progress.
  let changes = 0;
  new MutationObserver(() => { changes += 1; })
    .observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  // Resources seen by an observer (the timing buffer fills with beats), the
  // beats themselves left out.
  let loaded = 0;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.name.includes('/__bo-pace')) loaded += 1;
    }).observe({ type: 'resource', buffered: true });
  } catch {}
  const progress = () => \`\${changes}.\${loaded}.\${document.readyState}\`;
  const beat = () => {
    if (done) return;
    fetch('/__bo-pace?p=' + encodeURIComponent(progress())).then((answer) => {
      if (answer.status === 205) {
        document.documentElement.setAttribute('data-bo-stalled', answer.headers.get('x-bo-stall-ms') || 'true');
        finish();
      }
    }, () => {}).then(() => {
      if (!done) later(beat, ${PACE_STEP_MS});
    });
  };
  const finish = () => {
    if (done) return;
    done = true;
    // backlog:c7e97de6cf1f: the harness is done (or stopped). With a budget
    // that is no deadline, a page timer still ticking (an interval, a frame
    // loop) would walk the clock through the rest of the budget — minutes
    // of virtual time a loaded runner pays in real time, with no request a
    // guard could see. So the page's timers stop here and the clock jumps
    // to the end: what was painted at the ready title is what is shot.
    const top = later(() => {}, 0);
    for (let id = 0; id <= top; id += 1) { clearTimeout(id); clearInterval(id); }
    const frame = requestAnimationFrame(() => {});
    for (let id = 0; id <= frame; id += 1) cancelAnimationFrame(id);
    window.setTimeout = () => 0;
    window.setInterval = () => 0;
    window.requestAnimationFrame = () => 0;
  };
  new MutationObserver(() => {
    if (/-ready$/.test(document.title)) finish();
  }).observe(document.head, { childList: true, subtree: true, characterData: true });
  // A harness that throws, or a module that does not load, stops the beat:
  // the run fails at once instead of spending the budget slowly. A missing
  // image is not the harness failing.
  window.addEventListener('error', (event) => {
    if (event instanceof ErrorEvent || event.target instanceof HTMLScriptElement) finish();
  }, true);
  window.addEventListener('unhandledrejection', finish);
  beat();
})();
</script>`;


/**
 * Serves the public /bo assets and the harness pages on 127.0.0.1 only.
 * @param {string} publicDir
 * @param {(name: string) => string} pageFor
 */
export function startServer(publicDir, pageFor, { stallMs = STALL_MS, now = () => Date.now() } = {}) {
  /** Beats not answered yet: closing the server answers them. */
  const beats = new Set();
  // backlog:c7e97de6cf1f: the last real moment a page moved (an asset
  // fetched, a new progress signature on a beat) and the last request of
  // any kind — the browser run's idle guard reads it.
  let progressAt = now();
  let activityAt = now();
  let lastSignature = null;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://shot.test');
    activityAt = now();
    // backlog:30dc70e6b076: one beat of the page pacer (see PACE_PRELUDE).
    if (url.pathname === '/__bo-pace') {
      const signature = url.searchParams.get('p');
      if (signature !== lastSignature) {
        lastSignature = signature;
        progressAt = now();
      }
      const stalled = now() - progressAt > stallMs;
      const answer = () => {
        clearTimeout(timer);
        beats.delete(answer);
        if (res.writableEnded) return;
        res.writeHead(stalled ? 205 : 204, { 'cache-control': 'no-store', ...(stalled ? { 'x-bo-stall-ms': String(stallMs) } : {}) });
        res.end();
      };
      const timer = setTimeout(answer, PACE_MS);
      beats.add(answer);
      res.on('close', answer);
      return;
    }
    // Anything else the page asks for is progress (a module, a font).
    progressAt = now();
    lastSignature = null;
    const page = /^\/shot-([a-z-]+)\.html$/.exec(url.pathname);
    if (page) {
      try {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(pageFor(page[1]));
      } catch {
        res.writeHead(404);
        res.end('no');
      }
      return;
    }
    if (url.pathname === '/login.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageFor('login'));
      return;
    }
    const relative = normalize(url.pathname.replace(/^\/+/, ''));
    const file = join(publicDir, relative);
    const extension = relative.includes('.') ? `.${relative.split('.').pop()}` : '';
    if (relative === '' || relative.startsWith('..') || !file.startsWith(publicDir + sep)) {
      res.writeHead(404);
      res.end('no');
      return;
    }
    if (MIME[extension] && existsSync(file)) {
      res.writeHead(200, { 'content-type': MIME[extension] });
      res.end(readFileSync(file));
      return;
    }
    res.writeHead(404);
    res.end('no');
  });
  // A beat pending at shutdown never keeps the process alive.
  server.on('close', () => {
    for (const answer of [...beats]) answer();
  });
  /** The last real moment the server heard from a page (the browser run's idle guard). */
  server.boActivityAt = () => activityAt;
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function readDirSafe(directory) {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

/**
 * The Chromium binary to render with, or null. Injectable environment, home
 * and system paths so the lookup itself is testable.
 * backlog:d30d17880f63: the Linux CI runner carries Playwright's
 * `chromium_headless_shell-<rev>/chrome-headless-shell-linux64/chrome-headless-shell`
 * layout (the one scripts/site-shots.js already scans): without it every
 * browser proof on that runner skipped as «no runnable Chromium».
 * @param {{ env?: Record<string, string|undefined>, home?: string, system?: Array<string> }} [options]
 */
export function findChromium({ env = process.env, home = homedir(), system = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'] } = {}) {
  const candidates = [env.CHROMIUM_BIN, ...system].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  const bases = [
    join(home, '.cache', 'ms-playwright'),
    join(home, 'Library', 'Caches', 'ms-playwright'),
  ];
  for (const base of bases) {
    for (const entry of readDirSafe(base)) {
      for (const suffix of [
        ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
        ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
        ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
        ['chrome-linux', 'headless_shell'],
      ]) {
        const path = join(base, entry, ...suffix);
        if (existsSync(path)) return path;
      }
    }
  }
  return null;
}

/**
 * A present binary is not a runnable one: sandboxed executors (and bare CI
 * images) carry the Playwright cache while the OS refuses Chromium's Mach
 * bootstrap, so every launch dies before painting. Probe once with a blank
 * page: only an exit-0 HTML dump counts as runnable.
 * @param {string | null} binary
 */
export function chromiumRuns(binary) {
  if (!binary) return false;
  try {
    const probe = spawnSync(binary, ['--headless', '--disable-gpu', '--dump-dom', 'about:blank'], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    return probe.status === 0 && String(probe.stdout ?? '').includes('<html');
  } catch {
    return false;
  }
}

/**
 * Sandbox-less Linux executors (this lane: unprivileged user namespaces
 * disabled) refuse Chromium's zygote bootstrap, so a plain probe dies with
 * "No usable sandbox" on a binary that paints fine without the sandbox.
 * Probe once with a blank page, retrying once with `--no-sandbox`: only an
 * exit-0 HTML dump counts as runnable. Returns the winning extra flags
 * (`[]` when the sandbox works, `['--no-sandbox']` when only the retry
 * paints) or `null` when nothing runs. Every render run reuses the winning
 * flags, so the probe and the PNGs always launch Chromium the same way.
 * (backlog:cd0ad69b)
 * @param {string | null} binary
 * @returns {Array<string> | null}
 */
export function chromiumFlags(binary) {
  if (!binary) return null;
  const probe = (extra) => {
    try {
      const out = spawnSync(binary, ['--headless', '--disable-gpu', '--dump-dom', ...extra, 'about:blank'], {
        encoding: 'utf8',
        timeout: 60_000,
      });
      return out.status === 0 && String(out.stdout ?? '').includes('<html');
    } catch {
      return false;
    }
  };
  if (probe([])) return [];
  if (probe(['--no-sandbox'])) return ['--no-sandbox'];
  return null;
}

/**
 * The one way browser proofs find and launch Chromium (backlog:d30d17880f63):
 * the binary findChromium picks and the flags chromiumFlags proved it paints
 * with — `--no-sandbox` included on sandbox-less Linux runners, where a plain
 * probe (chromiumRuns) fails on a binary that renders fine. Null when nothing
 * runs here.
 * @returns {{ binary: string, flags: Array<string> } | null}
 */
export function runnableChromium() {
  const binary = findChromium();
  const flags = chromiumFlags(binary);
  return binary !== null && flags !== null ? { binary, flags } : null;
}

/**
 * How far a harness got when its run ended without the ready title: the
 * title it reached, whether the shell and the view painted, and the last
 * Chromium stderr line. A red run then says where it stopped instead of
 * only that it stopped.
 * @param {{ stdout: string, stderr: string }} dom
 */
export function harnessStage(dom) {
  const out = String(dom.stdout ?? '');
  const title = out.match(/<title>(.*?)<\/title>/s)?.[1] ?? null;
  const sidebar = /id="boSidebar"[^>]*>\s*</.test(out) && !/id="boSidebar"[^>]*>\s*<\/aside>/.test(out);
  const view = out.match(/<section id="view-module"[^>]*>([\s\S]*?)<\/section>\s*<footer/)?.[1] ?? '';
  const stderr = String(dom.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? '';
  // The window the server applied, as the page recorded it (review Muse #900).
  const stalledMs = out.match(/<html[^>]*data-bo-stalled="(\d+|true)"/)?.[1] ?? null;
  const stalled = stalledMs === null ? ''
    : `stalled (no progress for ${stalledMs === 'true' ? STALL_MS : Number(stalledMs)} ms), `;
  return `${stalled}title ${JSON.stringify(title)}, dom ${out.length} chars, shell ${sidebar ? 'painted' : 'empty'}, `
    + `view ${view.length} chars${/aria-busy="true"/.test(view) ? ' (still loading)' : ''}`
    + `${stderr ? `, stderr ${JSON.stringify(stderr.slice(-200))}` : ''}`;
}

/**
 * The browser must run WITHOUT blocking this process: the fixture server
 * lives on the same event loop, so a synchronous spawn would starve it and
 * the page could never load. Async spawn keeps the loop free to serve.
 * @param {string} binary
 * @param {Array<string>} args
 * @param {{ activityAt?: () => number, idleMs?: number }} [options]
 */
export function runChromium(binary, args, { activityAt = () => Date.now(), idleMs = BROWSER_IDLE_MS, maxMs = BROWSER_MAX_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const startedAt = Date.now();
    // backlog:c7e97de6cf1f: no total deadline — a browser is stopped only
    // when neither it nor its page made any sign of life (output, a request
    // to the shot server) for idleMs. A slow run that keeps working goes on.
    let lifeAt = startedAt;
    child.stdout.on('data', (chunk) => { stdout += String(chunk); lifeAt = Date.now(); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); lifeAt = Date.now(); });
    const guard = setInterval(() => {
      const last = Math.max(lifeAt, activityAt());
      // Review Muse #900 (P1): progress decides the normal case; this
      // safety cap stops the pathological one — a page always busy and
      // never ready. It is never reached by a normal run.
      if (Date.now() - startedAt > maxMs) {
        clearInterval(guard);
        child.kill('SIGKILL');
        reject(new Error(`chromium still running after ${maxMs}ms: safety cap (a page always busy and never ready; never reached in a normal run)`));
        return;
      }
      if (Date.now() - last <= idleMs) return;
      clearInterval(guard);
      child.kill('SIGKILL');
      reject(new Error(`chromium showed no sign of life for ${idleMs}ms`));
    }, Math.min(1000, Math.max(50, Math.floor(Math.min(idleMs, maxMs) / 4))));
    child.on('error', (error) => { clearInterval(guard); reject(error); });
    child.on('close', (status) => {
      clearInterval(guard);
      resolve({ status, stdout, stderr });
    });
  });
}

/** How long a browser run may show no sign of life before it is stopped. */
export const BROWSER_IDLE_MS = 2 * STALL_MS;
/**
 * The safety cap of one browser run: 5 minutes, never reached in a normal
 * run (a full screen takes seconds, ~60 s on a heavily loaded machine). It
 * only stops a page that keeps changing and never signals ready.
 */
export const BROWSER_MAX_MS = 5 * 60_000;

/**
 * Reads the #probe JSON out of a `--dump-dom` stdout. The probe is the only
 * proof tied to the painted counts: substring checks on the DOM can match
 * static chrome (buttons, placeholders), so a screen with an empty grid
 * would still pass them. Throws when the probe is missing or not JSON.
 * @param {string} stdout the dump-dom output
 * @param {string} name the screen the DOM claims to paint
 */
export function readProbe(stdout, name) {
  const match = String(stdout ?? '').match(/<div id="probe"[^>]*>(.*?)<\/div>/s);
  if (!match) {
    throw new Error(`${name}: the harness probe is missing from the painted DOM`);
  }
  const json = match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  try {
    const probe = JSON.parse(json);
    if (probe === null || typeof probe !== 'object' || Array.isArray(probe)) {
      throw new Error('not an object');
    }
    return probe;
  } catch {
    throw new Error(`${name}: the harness probe is not valid JSON`);
  }
}

/**
 * Fails a screen whose probe proves an empty or half-painted render, using
 * the same invariants the `*-shots` tests assert on the same views: the
 * calendario week holds five work-day columns with the demo events, the AI
 * proposal rows with their ghosts and a prefilled manual form, sequenze lists both sequences with detail and
 * steps, the catalog holds the product table with its Stripe state and
 * price-rule bands, spazi-accessi holds both spaces plus the dashed new-space
 * box with both members,
 * connettori holds every catalog channel row with its badge tile, row opener
 * and Collega button, the login page its magic-link form with the installed
 * enhancement. The
 * per-screen counts for oggi/clienti/pipeline/reporting prove the demo
 * fixtures painted instead of an empty shell. Throws on the first mismatch.
 * @param {string} name
 * @param {any} probe the parsed #probe JSON (untyped by construction)
 */
export function assertProbe(name, probe) {
  if (probe === null || typeof probe !== 'object' || Array.isArray(probe)) {
    throw new Error(`${name}: the harness probe is not a JSON object`);
  }
  switch (name) {
    case 'login': {
      if (probe.magic !== true) throw new Error('login: the probe shows no magic-link form');
      if (probe.email !== 1) throw new Error(`login: the probe lists ${String(probe.email)} email fields, expected 1`);
      if (probe.google !== 1) throw new Error(`login: the probe lists ${String(probe.google)} Google buttons, expected 1`);
      if (probe.story !== 1) throw new Error('login: the probe shows no story panel');
      if (probe.noValidate !== true) {
        throw new Error('login: the progressive enhancement did not install (stale pre-#408 markup?)');
      }
      return;
    }
    case 'oggi': {
      if (probe.recap !== true) throw new Error('oggi: the probe shows no appointments recap');
      if (probe.tasks !== 2) throw new Error(`oggi: the probe lists ${String(probe.tasks)} tasks, expected 2`);
      if (probe.strip !== true) throw new Error('oggi: the probe shows no channel strip (expected «1 di 11 collegati» from the Stato sync fixture)');
      if (probe.channelsError !== false) throw new Error('oggi: the probe shows a channel read failure');
      if (probe.unscoped !== 0) throw new Error(`oggi: the probe lists ${String(probe.unscoped)} channel-connection reads without filter.spaceId, expected 0`);
      return;
    }
    case 'clienti': {
      if (probe.rows !== 3) throw new Error(`clienti: the probe lists ${String(probe.rows)} rows, expected 3`);
      const pills = Array.isArray(probe.pills) ? probe.pills : [];
      const expectedPills = ['Tutti 3', 'Da ricontattare oggi 1', 'Nuovi lead 1', 'Clienti attivi 1', 'Rinnovi entro 30 giorni'];
      if (pills.length !== expectedPills.length || pills.some((pill, index) => pill !== expectedPills[index])) {
        throw new Error(`clienti: the pills read ${JSON.stringify(pills)}, expected ${JSON.stringify(expectedPills)}`);
      }
      return;
    }
    case 'cliente': {
      if (probe.name !== true) throw new Error('cliente: the probe shows no customer name');
      return;
    }
    case 'import': {
      if (probe.back !== 1) throw new Error(`import: the probe lists ${String(probe.back)} back links, expected 1`);
      if (probe.title !== true) throw new Error('import: the probe shows no Importa clienti title');
      if (probe.crumb !== true) throw new Error('import: the probe shows no Clienti / Importa crumb');
      if (probe.drop !== 1) throw new Error(`import: the probe lists ${String(probe.drop)} drop zones, expected 1`);
      if (probe.rows !== 3) throw new Error(`import: the probe lists ${String(probe.rows)} check rows, expected 3`);
      return;
    }
    case 'pipeline': {
      if (probe.deals !== 5) throw new Error(`pipeline: the probe lists ${String(probe.deals)} deals, expected 5`);
      return;
    }
    case 'calendario': {
      if (probe.days !== 5) throw new Error(`calendario: the probe holds ${String(probe.days)} day columns, expected 5`);
      const events = Array.isArray(probe.events) ? probe.events : [];
      if (!events.some((text) => /^taglio\b/i.test(String(text)))) {
        throw new Error('calendario: the probe lists no week events (expected taglio)');
      }
      if (typeof probe.lede !== 'string' || !probe.lede.includes('ott')) {
        throw new Error(`calendario: the probe names no pinned week (${String(probe.lede)})`);
      }
      if (typeof probe.filled !== 'string' || !probe.filled.startsWith('marco|2026-10-22|')) {
        throw new Error(`calendario: the interpreted draft prefilled no manual form (${String(probe.filled)})`);
      }
      if (probe.proposals !== 2) {
        throw new Error(`calendario: the probe lists ${String(probe.proposals)} proposal rows, expected 2`);
      }
      if (probe.ghosts !== 1) {
        throw new Error(`calendario: the probe paints ${String(probe.ghosts)} ghosts, expected 1`);
      }
      if (probe.outside !== 1) {
        throw new Error(`calendario: the probe names ${String(probe.outside)} out-of-hours proposals, expected 1`);
      }
      return;
    }
    case 'sequenze': {
      if (probe.rows !== 2) throw new Error(`sequenze: the probe lists ${String(probe.rows)} rows, expected 2`);
      const names = Array.isArray(probe.names) ? probe.names : [];
      if (!names.includes('Bentornato in palestra') || !names.includes('Promemoria appuntamento')) {
        throw new Error('sequenze: the probe names neither demo sequence');
      }
      if (probe.detail !== 'Bentornato in palestra') {
        throw new Error(`sequenze: opening a row paints no dettaglio (${String(probe.detail)})`);
      }
      if (probe.steps !== 2) throw new Error(`sequenze: the dettaglio lists ${String(probe.steps)} steps, expected 2`);
      return;
    }
    case 'reporting': {
      if (probe.kpis !== 3) throw new Error(`reporting: the probe holds ${String(probe.kpis)} KPIs, expected 3`);
      return;
    }
    case 'nuovo-modulo': {
      if (probe.questions !== 4) throw new Error(`nuovo-modulo: the probe holds ${String(probe.questions)} questions, expected 4`);
      if (probe.cta !== true) throw new Error('nuovo-modulo: the probe shows no Genera il modulo');
      if (probe.devClosed !== true) throw new Error('nuovo-modulo: the developer steps are not closed');
      return;
    }
    case 'profilo': {
      if (probe.rows !== 2) throw new Error(`profilo: the probe holds ${String(probe.rows)} connections, expected 2`);
      if (probe.collega !== 1) throw new Error('profilo: the probe shows no Collega on the disconnected connector');
      return;
    }
    case 'personalizzazione': {
      if (probe.hero !== true) throw new Error('personalizzazione: the probe shows no Kit social hero');
      if (typeof probe.sections !== 'number' || probe.sections < 1) {
        throw new Error('personalizzazione: the probe shows no channel sections');
      }
      if (typeof probe.connected !== 'number' || probe.connected < 1 || typeof probe.toConnect !== 'number' || probe.toConnect < 1) {
        throw new Error('personalizzazione: the probe must show both connected (✓) and to-connect (+) cards');
      }
      return;
    }
    case 'catalogo': {
      if (typeof probe.table !== 'string' || !probe.table.includes('Pacchetto 10 lezioni')) {
        throw new Error('catalogo: the probe holds no product table');
      }
      if (typeof probe.stripe !== 'string' || !probe.stripe.includes('Collegato a Stripe')) {
        throw new Error('catalogo: the probe holds no Stripe state');
      }
      if (typeof probe.rules !== 'string' || !probe.rules.includes('10%')) {
        throw new Error('catalogo: the probe holds no price-rule bands');
      }
      return;
    }
    case 'stato-sync': {
      if (probe.ok !== true) throw new Error('stato-sync: the probe shows no healthy sync state');
      if (probe.count !== '1 di 11 collegati') throw new Error('stato-sync: the channel count differs from the Oggi fixture');
      return;
    }
    case 'agenti': {
      // Two agent cards each with its talk box, one proposed run in Da
      // fare with Approva, Modifica and Rifiuta live (backlog:
      // 31a76b6f19a3), three catalogue tiles.
      if (probe.agents !== 2) throw new Error(`agenti: the probe holds ${String(probe.agents)} agents, expected 2`);
      if (probe.talk !== 2) throw new Error(`agenti: the probe holds ${String(probe.talk)} talk boxes, expected 2`);
      if (probe.dafare !== 1) throw new Error(`agenti: the probe holds ${String(probe.dafare)} Da fare items, expected 1`);
      if (probe.live !== 3) throw new Error(`agenti: the probe holds ${String(probe.live)} live Da fare controls, expected 3`);
      if (probe.disabled !== 0) throw new Error(`agenti: the probe holds ${String(probe.disabled)} disabled Da fare controls, expected 0`);
      if (probe.catalog !== 3) throw new Error(`agenti: the probe holds ${String(probe.catalog)} catalogue tiles, expected 3`);
      return;
    }
    case 'spazi-accessi': {
      // Two space cards plus the dashed "+ Nuovo spazio di lavoro" box (C11),
      // which shares the card class: keep in sync with
      // tests/admin-spazi-accessi-shots.test.js.
      if (probe.spaces !== 3) throw new Error(`spazi-accessi: the probe holds ${String(probe.spaces)} spaces, expected 3`);
      if (probe.members !== 2) throw new Error(`spazi-accessi: the probe holds ${String(probe.members)} members, expected 2`);
      // backlog:2c3156a4: the master «AI dello spazio» plus the five, the
      // master first and painted above them.
      if (probe.switches !== 6) throw new Error(`spazi-accessi: the probe holds ${String(probe.switches)} AI switches, expected 6 (the master plus the five)`);
      if (probe.master !== 1) throw new Error(`spazi-accessi: the probe holds ${String(probe.master)} master AI switches, expected 1`);
      if (probe.masterAbove !== true) throw new Error('spazi-accessi: the master AI switch is not above the five');
      // C7: the open space's card paints the real statistic (2 linked
      // channels, 2 rendered members, exact total 3). backlog:9d06eb1e174b:
      // another space is never read (its connectors answer 403 to this
      // session), so exactly one card carries the row.
      const stats = Array.isArray(probe.stats) ? probe.stats : [];
      const expectedStat = '2 canali · 2 persone · 3 clienti';
      if (stats.length !== 1 || stats.some((stat) => stat !== expectedStat)) {
        throw new Error(`spazi-accessi: the probe holds ${JSON.stringify(probe.stats)} stats, expected one ${JSON.stringify(expectedStat)}`);
      }
      // The non-active card paints «Apri» (the wired production path passes
      // onPickSpace); the active card marks «Stai lavorando qui» instead.
      if (probe.apri !== 1) throw new Error(`spazi-accessi: the probe holds ${String(probe.apri)} Apri buttons, expected 1`);
      return;
    }
    case 'connettori': {
      // One row per CONNECTOR_CATALOG entry (read from the catalog, not a
      // number: #513 added Telegram and the hard-coded 8 broke the shots):
      // every channel paints its Canali card row with its badge tile, its
      // row opener and its status pill.
      const n = CONNECTOR_CATALOG.length;
      if (probe.rows !== n) throw new Error(`connettori: the probe lists ${String(probe.rows)} channel rows, expected ${n}`);
      if (probe.badges !== n) {
        throw new Error(`connettori: the probe lists ${String(probe.badges)} badge tiles, expected ${n}`);
      }
      if (probe.openers !== n) {
        throw new Error(`connettori: the probe lists ${String(probe.openers)} row openers, expected ${n}`);
      }
      // A channel with no adapter and no link reads «Non ancora disponibile»
      // (the shared channel state, backlog:e381c48581fa) and offers no Collega (Telegram in the demo data). Every other
      // row offers one.
      const connectable = n - (typeof probe.unavailable === 'number' ? probe.unavailable : 0);
      if (probe.flows !== connectable) {
        throw new Error(`connettori: the probe lists ${String(probe.flows)} Collega buttons, expected ${connectable}`);
      }
      return;
    }
    case 'componenti': {
      if (typeof probe.sections !== 'number' || probe.sections < 1) {
        throw new Error('componenti: the probe holds no catalog sections');
      }
      if (typeof probe.controls !== 'number' || probe.controls < 1) {
        throw new Error('componenti: the probe holds no controls');
      }
      return;
    }
    default:
      throw new Error(`bo:shots has no probe assertion for screen "${name}"`);
  }
}

/**
 * Renders one screen at both viewports. Throws on the first failed proof:
 * a missing PNG, a wrong width, a too-small file (nothing painted), a
 * harness that never finished, demo text missing from the painted DOM, a
 * probe that proves an empty or half-painted render, a missing PNG, a wrong
 * width, or a too-small file (nothing painted). The DOM proof and the PNG
 * come from two Chromium runs over the same harness URL with the same
 * fixtures under a frozen virtual clock, so both runs paint the same
 * logical page state — and the proof run goes first: the screenshot is only
 * taken after the harness signalled its `<name>-ready` title, never on a
 * half-drawn page. A below-floor PNG is retaken exactly once and then fails
 * naming the screen; the floor itself never moves down.
 * (backlog:418b90704674).
 * @param {{ binary: string, flags: Array<string>, port: number, screen: object, outDir: string, theme?: string, tag?: string }} options
 */
async function renderScreen({ binary, flags, port, screen, outDir, theme = 'light', tag = '', activityAt = () => Date.now() }) {
  // backlog:c0726d0f6d13: dark renders with Chromium --force-dark-mode.
  const themeFlags = theme === 'dark' ? ['--force-dark-mode'] : [];
  const page = screen.name === 'login'
    ? `http://127.0.0.1:${port}/login.html`
    : `http://127.0.0.1:${port}/shot-${screen.name}.html`;
  // Prove the page serves before launching anything, so a server failure
  // can never disguise itself as a passing render.
  const served = await fetch(page).then((response) => response.text());
  const marker = screen.module ?? 'login-magic';
  if (!served.includes(marker)) {
    throw new Error(`${screen.name}: the harness does not serve the real ${marker} markup`);
  }
  const shots = [];
  for (const [kind, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
    const file = join(outDir, `${screen.name}${tag}-${viewport.width}x${viewport.height}.png`);
    // The proof run goes first (backlog:418b90704674): only a harness that
    // signalled its ready title gets photographed, never a half-drawn page.
    const dom = await runChromium(binary, [
      '--headless', ...flags, ...themeFlags, '--dump-dom',
      `--window-size=${viewport.width},${viewport.height}`,
      `--virtual-time-budget=${VIRTUAL_BUDGET_MS}`,
      '--force-prefers-reduced-motion',
      '--disable-background-networking',
      page,
    ], { activityAt });
    if (dom.status !== 0) {
      throw new Error(`${screen.name} ${kind}: the probe run exits ${dom.status} (stderr: ${(dom.stderr ?? '').slice(-500)})`);
    }
    if (screen.ready !== null && !dom.stdout.includes(`<title>${screen.ready}</title>`)) {
      throw new Error(`${screen.name} ${kind}: the harness module did not run to completion (no ${screen.ready}; ${harnessStage(dom)})`);
    }
    if (screen.module !== null) {
      if (!dom.stdout.includes('id="boSidebar"') || !dom.stdout.includes('id="boTopbar"')) {
        throw new Error(`${screen.name} ${kind}: the photographed page misses the shell (no #boSidebar or #boTopbar)`);
      }
      if (!/id="probe" hidden/.test(dom.stdout)) {
        throw new Error(`${screen.name} ${kind}: the harness probe is not hidden from the photograph`);
      }
    }
    // The probe is the primary proof: substring expects below can match
    // static chrome, so a styled-but-empty grid would still pass them. The
    // dump-dom run paints the same harness URL with the same fixtures under
    // the same frozen virtual clock as the screenshot run, so gating the PNG
    // on this probe ties the file to the proven DOM state.
    const diag = String(dom.stdout ?? '').match(/<div id="bodiag"[^>]*>(.*?)<\/div>/s);
    if (diag) {
      console.log(`  · ${screen.name} ${kind} paint: ${diag[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')}`);
    }
    try {
      assertProbe(screen.name, readProbe(dom.stdout, screen.name));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${screen.name} ${kind}: ${reason}`);
    }
    for (const expected of screen.expect) {
      if (!dom.stdout.includes(expected)) {
        throw new Error(`${screen.name} ${kind}: the painted screen misses its demo data (${JSON.stringify(expected)})`);
      }
    }
    // Reduced motion: the pacer lets the virtual clock follow the real one
    // while a harness works, so the moment a looping animation (the Stato
    // sync dot, a skeleton pulse) starts differs run to run. The still
    // shows each element at rest, and two runs give the same PNG.
    // A below-floor PNG is a paint race, so it gets exactly one retake and
    // then fails naming the screen; the floor itself never moves down.
    const take = () => runChromium(binary, [
      '--headless',
      ...flags,
      ...themeFlags,
      `--screenshot=${file}`,
      `--window-size=${viewport.width},${viewport.height}`,
      `--virtual-time-budget=${VIRTUAL_BUDGET_MS}`,
      '--force-prefers-reduced-motion',
      '--hide-scrollbars',
      '--disable-background-networking',
      page,
    ], { activityAt });
    const floor = shotFloor(kind);
    let shot = null;
    for (let attempt = 1; attempt <= SHOT_MAX_ATTEMPTS; attempt += 1) {
      const run = await take();
      if (run.status !== 0) {
        throw new Error(`${screen.name} ${kind}: chromium exits ${run.status} (stderr: ${(run.stderr ?? '').slice(-500)})`);
      }
      shot = checkShotSize(file, screen.name, kind, viewport);
      if (shot.bytes >= floor || attempt === SHOT_MAX_ATTEMPTS) break;
    }
    if (shot.bytes < floor) {
      throw new Error(`${screen.name} ${kind}: the PNG holds ${shot.bytes} bytes, below the ${floor}-byte painted floor (retaken once)`);
    }
    shots.push({ file, width: shot.width, height: shot.height, bytes: shot.bytes, viewport: kind });
    console.log(`  ✓ ${screen.name} ${kind} ${shot.width}×${shot.height} ${shot.bytes} bytes`);
  }
  return shots;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`bo:shots: ${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const publicDir = join(process.cwd(), 'apps', 'admin', 'public');
  if (!existsSync(join(publicDir, 'styles.css')) || !existsSync(join(publicDir, 'login.html'))) {
    console.error('bo:shots: run from the agent-crm checkout root (apps/admin/public not found).');
    process.exitCode = 1;
    return;
  }
  const binary = findChromium();
  const flags = chromiumFlags(binary);
  if (flags === null) {
    console.error('bo:shots: no runnable Chromium found, even with --no-sandbox (set CHROMIUM_BIN to override).');
    process.exitCode = 1;
    return;
  }
  const wanted = args.screen ?? null;
  // backlog:c0726d0f6d13: the asked month names the painted cards; the tag
  // keeps non-default runs from overwriting the default PNGs.
  const screens = SCREENS
    .filter((screen) => wanted === null || screen.name === wanted)
    .map((screen) => (args.period !== null && screen.name === 'reporting'
      ? { ...screen, expect: ['Valore pipeline aperto', `Vinte in ${formatMonth(args.period)}`] }
      : screen));
  const tag = `${args.period !== null ? `-${args.period}` : ''}${args.theme === 'dark' ? '-dark' : ''}`;
  const outDir = args.out;
  mkdirSync(outDir, { recursive: true });
  const server = await startServer(publicDir, (name) => harnessHtml(name, publicDir, { period: args.period }));
  const address = server.address();
  if (!address || typeof address !== 'object') {
    console.error('bo:shots: the fixture server did not listen on 127.0.0.1.');
    process.exitCode = 1;
    server.close();
    return;
  }
  const manifest = [];
  try {
    for (const screen of screens) {
      const shots = await renderScreen({
        binary, flags, port: address.port, screen, outDir, theme: args.theme, tag,
        activityAt: () => server.boActivityAt(),
      });
      for (const shot of shots) manifest.push({ screen: screen.name, ...shot });
    }
  } catch (error) {
    console.error(`bo:shots: ${error.message}`);
    process.exitCode = 1;
    server.close();
    return;
  }
  server.close();
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify({ generatedAt: new Date().toISOString(), shots: manifest }, null, 2)}\n`);
  console.log(`\n${manifest.length} PNG(s) in ${outDir}`);
}

// Importing this module (the committed tests do) never starts the run:
// under node:test, process.argv[1] is the test file, not this script.
const isMain = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`bo:shots: ${error?.message ?? error}`);
    process.exitCode = 1;
  });
}

