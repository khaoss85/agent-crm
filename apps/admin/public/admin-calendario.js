// @ts-check

// Team calendar (BO-F3 \"07 Calendario\"): the week the team holds, the
// \"fissa con una frase\" draft box, the free-slot proposals and the manual
// booking form — over the declared appointments operations, never over a
// second store. Every value renders through textContent/setAttribute, never
// innerHTML, so hostile member identities, notes or subjects are inert text.
//
// Honest states, never a blank screen: when the appointments package is not
// composed the week panel says so (the route answers 404 and the nav voice
// names the story); the team is the space roster when it reads, auto-listed
// with its week on mount — the typed filter stays only while the roster is
// unread, and a week for nobody is never answered with everyone's bookings;
// when nothing is held the week shows seven empty days, not an error. With
// no calendar connected the panel says so and points at Profilo. The human
// confirms every booking: propose plans, confirm creates, and a slot click
// only ever proposes — the confirm click is always the operator's own.
//
// Rome clock: every instant renders with timeZone 'Europe/Rome' through the
// Oggi helpers, never as UTC or ISO.

import { formatAmount, humanReadError, humanWriteError, isNotComposedFailure, isUnsupportedContractFailure, isWakeTransient, pendingRequestId, readBackPending, unrefWait, WAKE_WAIT_TEXT } from './admin-core.js';
import { markUnsaved } from './admin-version.js';
import { isTodayInRome, romeDayKey, romeLongDay, romeShortDay, romeTime } from './admin-oggi.js';
import { bindAdminMutations } from './admin-submission.js';
import { takePendingCalendarEvent, takePendingCustomerPick } from './admin-prefill.js';
import { ACTIVE_SPACE_KEY } from './admin-shell.js';
import { readCachedProfile } from './admin-profilo.js';
import { buildTeamRows, duplicateTeamHints, isTechnicalMemberText, nameFromProfile, subjectText, teamPeople } from './admin-labels.js';
import { accessLabel } from './admin-spazi-accessi.js';
import { uiAddOption, uiButton, uiChannelChip, uiIcon, uiMarkBusy, uiSearchField, uiSecondaryButton, uiSelect, uiSkeleton } from './admin-ui.js';

/**
 * The currently open "Nuovo appuntamento" menu, if any: one live view at a
 * time, so one closer slot is enough. Set when a menu opens, cleared when it
 * closes — a stale closer only hides a detached menu, never live content.
 * @type {{ wrap: any, close: () => void } | null}
 */
let openMenu = null;

/**
 * The open event popover (Dan 11/11: the event detail opens beside the
 * event, like Google Calendar and Outlook): one live view at a time, so one
 * slot is enough. Set while a popover is painted, cleared when it closes or
 * the view routes away.
 * @type {{ close: () => void } | null}
 */
let openEventPop = null;

/** The document the single outside-click closer is installed on, if any. */
let outsideInstalledOn = null;

/**
 * True when the click landed in the event popover or on an event block.
 * Matched by attribute, never by node identity: a click that repaints the
 * view (the block toggling its selection, a popover button) leaves its
 * target in the detached old tree, which still carries the same markers.
 * @param {any} target
 */
function insideEventPop(target) {
  let node = target ?? null;
  while (node) {
    const read = typeof node.getAttribute === 'function' ? (name) => node.getAttribute(name) : () => null;
    if (read('data-role') === 'event-detail' || read('data-event-id') !== null) return true;
    node = node.parentNode ?? null;
  }
  return false;
}

/**
 * Install once per document: a click outside the open menu closes it, and
 * a click outside the event popover (or Esc anywhere) closes the popover.
 * The containment walk uses parentNode, so the dependency-free fake DOM
 * used by the unit tests behaves like a real Element. Documents without
 * addEventListener (the fake document) skip the closer; the toggle button,
 * the voices and Escape still work there.
 * @param {any} doc
 */
function installOutsideCloser(doc) {
  if (outsideInstalledOn === doc || typeof doc?.addEventListener !== 'function') return;
  outsideInstalledOn = doc;
  doc.addEventListener('click', (event) => {
    if (openEventPop && !insideEventPop(event?.target)) openEventPop.close({ restoreFocus: false });
    const current = openMenu;
    if (!current) return;
    let node = event?.target ?? null;
    while (node) {
      if (node === current.wrap) return;
      node = node.parentNode ?? null;
    }
    current.close();
  });
  doc.addEventListener('keydown', (event) => {
    if ((event?.key === 'Escape' || event?.key === 'Esc') && openEventPop) {
      // Focus lost to a repaint (on the page body) goes back to the event;
      // focus the operator put in another control stays there.
      const active = doc.activeElement ?? null;
      const lost = active === null || active === doc.body || insideEventPop(active);
      openEventPop.close({ restoreFocus: lost });
    }
  });
}

/**
 * Where the event popover sits (Dan 11/11): right of the event, or left of
 * it when the right side has no room, and never past the screen edges.
 * Rects are viewport coordinates (getBoundingClientRect); the answer is
 * relative to `box`, the positioned container the popover is absolute in.
 * Pure, so the placement is unit-tested without a browser.
 * @param {{ anchor: {left: number, right: number, top: number}, box: {left: number, top: number},
 *   width: number, height: number, viewportWidth: number, viewportHeight: number, gap?: number, margin?: number }} input
 * @returns {{ left: number, top: number, side: 'right' | 'left' }}
 */
export function eventPopoverPlacement(input) {
  const gap = input.gap ?? 12;
  const margin = input.margin ?? 8;
  const { anchor, box, width, height, viewportWidth, viewportHeight } = input;
  const rightStart = anchor.right + gap;
  const leftStart = anchor.left - gap - width;
  const fitsRight = rightStart + width <= viewportWidth - margin;
  const fitsLeft = leftStart >= margin;
  // Neither side fits whole: the side with more room, clamped on screen.
  const side = fitsRight || (!fitsLeft && viewportWidth - anchor.right >= anchor.left) ? 'right' : 'left';
  const maxLeft = Math.max(margin, viewportWidth - margin - width);
  const left = Math.min(Math.max(side === 'right' ? rightStart : leftStart, margin), maxLeft);
  const maxTop = Math.max(margin, viewportHeight - margin - height);
  const top = Math.min(Math.max(anchor.top, margin), maxTop);
  return { left: Math.round(left - box.left), top: Math.round(top - box.top), side };
}

/**
 * The week the calendar opens on (backlog:c51dca86dc66, was df55cf25): the
 * Rome Mon..Sun week containing `now`, Saturday and Sunday included — the
 * painted week shows the current day even on the weekend, never the coming
 * days while today still holds bookings. Pure and DOM-free so it is
 * unit-tested without a browser.
 */
export function openingWeekKeys(now = new Date()) {
  const instant = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  return romeWeekKeys(instant);
}

/** Rome week (Monday..Sunday) containing `now`, as YYYY-MM-DD keys. */
export function romeWeekKeys(now = new Date()) {
  const instant = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const todayKey = romeDayKey(instant);
  if (!todayKey) return [];
  // Noon UTC of the Rome day is afternoon in Rome on the same calendar
  // day, so its UTC weekday is the Rome weekday — no DST arithmetic.
  const monday = new Date(`${todayKey}T12:00:00Z`);
  const dayIndex = (monday.getUTCDay() + 6) % 7;
  monday.setUTCDate(monday.getUTCDate() - dayIndex);
  const keys = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const day = new Date(monday.getTime() + offset * 24 * 3600 * 1000);
    keys.push(day.toISOString().slice(0, 10));
  }
  return keys;
}

/**
 * ISO window covering a Rome week: the Rome Monday 00:00 is Sunday 22:00Z
 * (summer) or 23:00Z (winter), so a day of margin on each side keeps every
 * event of the Rome week inside whatever the offset is.
 * @param {Array<string>} weekKeys
 */
export function weekWindow(weekKeys) {
  if (!Array.isArray(weekKeys) || weekKeys.length === 0) return null;
  const first = Date.parse(`${weekKeys[0]}T00:00:00Z`);
  const last = Date.parse(`${weekKeys[weekKeys.length - 1]}T00:00:00Z`);
  if (Number.isNaN(first) || Number.isNaN(last)) return null;
  return {
    from: new Date(first - 24 * 3600 * 1000).toISOString(),
    to: new Date(last + 2 * 24 * 3600 * 1000).toISOString(),
  };
}

/**
 * Split a member filter line (\"marco, sara\") into identities.
 * @param {unknown} value
 */
export function parseMemberFilter(value) {
  if (typeof value !== 'string') return [];
  return [...new Set(
    value.split(',').map((entry) => entry.trim()).filter((entry) => entry !== ''),
  )];
}

/**
 * Required manual booking fields, checked before any request
 * (backlog:9046f940). Pure and DOM-free so it is unit-tested without a
 * browser. The customer rides the name-search pick, never a typed id:
 * without a pick the claim would book «senza-cliente», so a missing pick
 * counts as missing too. Returns the Italian labels of the empty fields.
 * @param {{teamMemberId?: unknown, serviceKey?: unknown, date?: unknown, start?: unknown, end?: unknown}} values
 * @param {unknown} hasCustomerPick
 */
export function missingBookingFields(values, hasCustomerPick) {
  const read = (name) => String(values?.[name] ?? '').trim();
  const missing = [];
  if (hasCustomerPick !== true) missing.push('cliente');
  if (read('teamMemberId') === '') missing.push('persona del team');
  if (read('serviceKey') === '') missing.push('servizio');
  if (read('date') === '') missing.push('giorno');
  if (read('start') === '') missing.push('inizio');
  if (read('end') === '') missing.push('fine');
  return missing;
}

/**
 * backlog:9ff9a9ee1fea — the place fails closed in Italian before any
 * request, like the missing fields above: a link without its label never
 * leaves the form (the detail hangs the link on the label), and a link the
 * server would refuse never leaves either. Null when the place is fine.
 * Pure and DOM-free so it is unit-tested without a browser.
 * @param {unknown} value
 */
export function isWebLink(value) {
  if (typeof value !== 'string') return false;
  const link = value.trim();
  const lower = link.toLowerCase();
  const schemeLen = lower.startsWith('https://') ? 8 : lower.startsWith('http://') ? 7 : 0;
  if (schemeLen === 0) return false;
  // A bare scheme ('https://' with no host) is not a meeting link: the
  // popover would paint a clickable anchor to nowhere and the write would
  // fail late. The host carries at least a dotted name, no whitespace.
  const host = link.slice(schemeLen);
  if (host === '' || host.includes('.') === false) return false;
  return /^\S+$/.test(host);
}

export function placeRefusal(claim) {
  const place = typeof claim?.location === 'string' ? claim.location.trim() : '';
  const link = typeof claim?.locationUrl === 'string' ? claim.locationUrl.trim() : '';
  if (link === '') return null;
  if (place === '') return 'Scrivi il luogo («Online») accanto al link: un link da solo non dice dove ci si vede.';
  if (!isWebLink(link)) return 'Il link della riunione deve iniziare con http(s)://, come un indirizzo web.';
  return null;
}

/** Week label for the nav ("19 – 25 ott 2026"), null when unparsable. */
export function weekLabel(weekKeys) {
  if (!Array.isArray(weekKeys) || weekKeys.length === 0) return null;
  const first = romeShortDay(`${weekKeys[0]}T12:00:00Z`);
  const last = romeShortDay(`${weekKeys[weekKeys.length - 1]}T12:00:00Z`);
  if (!first || !last) return null;
  // The short day labels carry no year, and a Rome week can straddle New
  // Year: name both years when they differ instead of pinning the first
  // key's year on the January days.
  const firstYear = String(weekKeys[0]).slice(0, 4);
  const lastYear = String(weekKeys[weekKeys.length - 1]).slice(0, 4);
  if (firstYear === lastYear) return `${first} – ${last} ${lastYear}`;
  return `${first} ${firstYear} – ${last} ${lastYear}`;
}

/**
 * BO-F6-11 fetta 4 (specs/calendario.md C13, backlog:c51dca86dc66): the
 * prototype shows a work week — Monday..Friday against an 09:00–18:00 hour
 * axis — plus the current Rome day when it falls on the weekend, so the
 * grid shows today even on Saturday and Sunday. The loaded week stays
 * Monday..Sunday (the pager and the window do not move); only the painted
 * columns are the first five keys and, on the weekend, today's key.
 * @param {Array<string>} weekKeys
 * @param {Date} [now]
 */
export function displayKeys(weekKeys, now = new Date()) {
  if (!Array.isArray(weekKeys)) return [];
  const painted = weekKeys.slice(0, 5);
  const todayKey = romeDayKey(now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date());
  if (todayKey !== null && !painted.includes(todayKey) && weekKeys.includes(todayKey)) painted.push(todayKey);
  return painted;
}

/**
 * Grid geometry, 09:00 (inclusive) to 18:00. backlog:7587307d5215: the day
 * columns are drawn in quarter-hour rows of a FIXED height (CSS), so every
 * hour is the same height in every column and a block covers exactly its
 * time — rows that grew with their content drew 11:00–13:00 between about
 * 11:25 and 12:35. A plain click still picks half an hour.
 */
export const GRID_START_MINUTES = 9 * 60;
/** Customer names read per loaded week for the block titles (backlog:5fbebe8559e9). */
const WEEK_PROFILE_READS = 40;
export const GRID_END_MINUTES = 18 * 60;
export const GRID_SLOT_MINUTES = 30;
/** One drawn row, and the step a drag, a stretch or a pick snaps to. */
export const GRID_ROW_MINUTES = 15;
export const GRID_ROWS = (GRID_END_MINUTES - GRID_START_MINUTES) / GRID_ROW_MINUTES;
/** The page grid keeps half-hour rows for the hour labels beside the columns. */
const GRID_HALF_HOURS = (GRID_END_MINUTES - GRID_START_MINUTES) / 30;

/** Column header `<ddd> <n>` ("lun 19"), null when unparsable. */
export function dayHead(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  try {
    return new Intl.DateTimeFormat('it-IT', {
      timeZone: 'Europe/Rome', weekday: 'short', day: 'numeric',
    }).format(new Date(`${key}T12:00:00Z`)).replace(/\./g, '');
  } catch {
    return null;
  }
}

/**
 * Member colour, deterministic per identity: the same member keeps the same
 * tint across days and renders. No roster exists (space-permissions stores
 * no members), so the tint hashes the opaque member id — never a name.
 * @param {unknown} memberId
 */
export function memberColorIndex(memberId) {
  const id = typeof memberId === 'string' ? memberId : '';
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  return hash % CAL_MEMBER_TINTS;
}

/** Person tints the calendar palette paints (cal-m0..cal-m4 in styles.css). */
export const CAL_MEMBER_TINTS = 5;

/**
 * Unique tint per identity, stable across reloads (backlog:bffe778332e6):
 * two different people share no tint while the palette has room — the old
 * hash alone painted khaoss85 and daniele pelleri with the same tint. Order
 * is the sorted identity, never the roster order, so reloads alone never
 * repaint anyone; the hashed tint stays the first pick, so a lone person
 * keeps the tint it always had. A newcomer takes the first free tint from
 * its hash and may shift later members by one on collision. Past the
 * palette size tints wrap, still deterministically.
 * @param {unknown} ids
 * @returns {Map<string, number>}
 */
export function assignMemberColors(ids) {
  const unique = [...new Set(
    (Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id !== ''),
  )].sort();
  const taken = new Set();
  const colors = new Map();
  for (const id of unique) {
    const base = memberColorIndex(id);
    let color = base;
    while (taken.has(color) && taken.size < CAL_MEMBER_TINTS) {
      color = (color + 1) % CAL_MEMBER_TINTS;
    }
    taken.add(color);
    colors.set(id, color);
  }
  return colors;
}

/**
 * Avatar initials from the painted person name ("Dan" → "DA"): unicode
 * letters, so accented Italian names keep their initial ("Èlena" → "ÈL").
 * Falls back to the opaque subject when no name is known, and to "··" when
 * nothing readable names the person. @param {unknown} memberId
 */
export function memberInitials(memberId) {
  if (typeof memberId !== 'string') return '··';
  const letters = Array.from(memberId.replace(/[^\p{L}]/gu, '')).slice(0, 2).join('').toUpperCase();
  return letters === '' ? '··' : letters;
}

/**
 * WhatsApp origin marker, fail-closed: only an explicit 'whatsapp' channel
 * on the row paints the WA badge. Team-week rows carry no channel today, so
 * live rows show no badge and never a guess — the origin capability
 * (interaction-log/timeline) plugs in here when it is composed.
 * @param {any} row
 */
export function channelOf(row) {
  return row && row.channel === 'whatsapp' ? 'whatsapp' : null;
}

/**
 * backlog:29bb3f2c0d64 — where a week row was booked, read only from what
 * the row proves: the explicit WhatsApp marker first, then the booking
 * source key every writer stamps with its own prefix — `gcal:` for an
 * event imported by calendar-sync (packages/calendar-sync sourceKeyFor),
 * `booking-link:` for the public booking link (appointments bookFromLink),
 * `calendario:` for a booking made on this screen (manual form or phrase
 * Conferma, indistinguishable on the row). Anything else is null: no pill,
 * never a guess.
 * @param {any} row
 * @returns {'whatsapp'|'google'|'link'|'calendario'|null}
 */
export function originOf(row) {
  if (channelOf(row) === 'whatsapp') return 'whatsapp';
  const key = typeof row?.sourceKey === 'string' ? row.sourceKey : '';
  if (key.startsWith('gcal:')) return 'google';
  if (key.startsWith('booking-link:')) return 'link';
  if (key.startsWith('calendario:')) return 'calendario';
  return null;
}

/**
 * BO-F6-11 fetta 6 (specs/calendario.md C10): one Team toggle row per NAMED
 * member — never invented people. The framework stores no roster
 * (space-permissions keeps no members; membership is control-plane data),
 * so each row shows the opaque identity the operator named, tinted and
 * initialled by that identity. No role line: no role source exists in the
 * framework, and an invented role would lie to the operator.
 * @param {unknown} named @param {unknown} hidden
 */
export function teamRows(named, hidden) {
  const names = Array.isArray(named) ? named.filter((id) => typeof id === 'string' && id !== '') : [];
  const off = new Set(Array.isArray(hidden) ? hidden.filter((id) => typeof id === 'string') : []);
  const unique = [...new Set(names)];
  const colors = assignMemberColors(unique);
  return unique.map((id) => ({
    id,
    active: !off.has(id),
    color: colors.get(id) ?? memberColorIndex(id),
    initials: memberInitials(id),
  }));
}

/**
 * backlog:df55cf25 — one Team row per PERSON, never a technical id on
 * screen. The roster (`GET /api/spine/memberships`, enriched by the pilot
 * with the control-plane displayName/email beside each opaque subject) names
 * the human behind every subject, and one human can hold several subjects
 * (`github|…`, `google|…`, mailbox): subjects merge through the shared
 * `teamPeople` (admin-labels.js) — the person key first, then mailbox AND
 * name together, so Dan is one row called Dan. A mailbox alone or a shared
 * display name alone never merges — two email-less homonyms are two humans,
 * two rows with distinct booking identities and ordinal labels («Rossi (1)»,
 * «Rossi (2)» in member-creation order, never a technical id). A group
 * with no roster name and no mailbox paints the teamPeople label (plain
 * words for a stored id, the operator's own typed words, a pipe id never
 * paints anywhere); such a row falls back to the generic «Membro del
 * team». No role chip: the E2E takes the «Proprietario» chip out
 * of the card — the Team card filters the week, roles live on in Spazi e
 * accessi. Each row still carries a small sub-line like Spazi e accessi:
 * the mailbox when it adds to the painted name, else the access kind
 * («Accesso Google», …), else nothing. Tint stays hashed on the stable
 * primary subject and initials
 * follow the painted name, so a block and its toggle always match.
 * @param {unknown} named @param {unknown} hidden @param {unknown} members
 */
export function personRows(named, hidden, members) {
  const names = Array.isArray(named) ? [...new Set(named.filter((id) => typeof id === 'string' && id !== ''))] : [];
  const off = new Set(Array.isArray(hidden) ? hidden.filter((id) => typeof id === 'string') : []);
  // backlog:6563edf41aab: identity matching ignores case — a typed filter
  // and a roster subject that differ only by case are the same person.
  const namedFold = new Set(names.map((id) => id.toLowerCase()));
  const roster = Array.isArray(members)
    ? members.filter((member) => member && typeof member.subject === 'string' && member.subject !== '')
    : [];
  // backlog:3ce220e60c33 (famiglia F5): one person per row through the
  // shared teamPeople (admin-labels.js) — person key first, then mailbox AND
  // name; a mailbox alone or a name alone never merges (backlog:f4a1f25048c8,
  // the Spazi e accessi rule of agent-crm#644/#742).
  const groups = teamPeople(roster).map((person, index) => ({
    subjects: [...person.subjects], displayName: person.name, email: person.email, label: person.label,
    born: person.born, bornIndex: index,
  }));
  const bySubject = new Map();
  const byFold = new Map();
  for (const group of groups) {
    for (const subject of group.subjects) {
      bySubject.set(subject, group);
      if (!byFold.has(subject.toLowerCase())) byFold.set(subject.toLowerCase(), group);
    }
  }
  // backlog:6563edf41aab: the operator's named filter joins the roster
  // person whatever the case — «Daniele Pelleri» typed over a «daniele
  // pelleri» roster row is one row, not the same person read twice.
  const groupFor = (subject) => bySubject.get(subject)
    ?? (typeof subject === 'string' ? byFold.get(subject.toLowerCase()) ?? null : null);
  // The operator's named filter joins in: a named subject joins its roster
  // group, an unknown one stands alone with no roster name.
  for (const id of names) {
    const found = groupFor(id);
    if (!found) {
      const group = {
        subjects: [id], displayName: null, email: null, label: subjectText(id) ?? 'Membro del team',
        born: null, bornIndex: groups.length,
      };
      groups.push(group);
      bySubject.set(id, group);
      if (!byFold.has(id.toLowerCase())) byFold.set(id.toLowerCase(), group);
    } else if (!found.subjects.includes(id)) {
      // backlog:6563edf41aab (review #960 giro 1, P2): the typed filter
      // joined case-insensitively without adding its identity to the row —
      // the week request carried both spellings while the toggle hid one,
      // so blocks stayed visible with no toggle left to hide them. The
      // typed identity stays on the row: toggle, request and grid hide
      // the same identities.
      found.subjects.push(id);
      bySubject.set(id, found);
    }
  }
  const order = [];
  const seen = new Set();
  const rosterSubjects = roster.map((member) => member.subject);
  for (const id of [...names, ...rosterSubjects]) {
    const group = groupFor(id);
    if (group && !seen.has(group)) {
      seen.add(group);
      order.push(group);
    }
  }
  const painted = order.map((group) => {
    const primary = group.subjects.find((subject) => names.includes(subject))
      ?? group.subjects.find((subject) => namedFold.has(subject.toLowerCase()))
      ?? group.subjects[0];
    const name = group.displayName ?? group.email;
    const listed = group.subjects.some((subject) => namedFold.has(subject.toLowerCase()));
    // backlog:e52c5e0dd49f (review Muse #750 giro 2): a row without a name
    // paints the teamPeople label (name, mailbox, plain words, else the
    // generic fallback) — never the raw stored id, so no slug leaks.
    const base = name ?? group.label;
    return { group, primary, name, listed, base };
  });
  // Same base label on two humans is unreadable: the operator could not tell
  // which toggle hides whose blocks (owner 04/11: «Marco Rossi (1)»,
  // «Marco Rossi (2)», in member-creation order, never a technical id).
  // Numbering follows member creation — member.createdAt when the roster
  // carries it, else the roster's own order — and stays in this one place,
  // so Team, manual choice and booking lines read the same label.
  const byBase = new Map();
  for (const entry of painted) {
    // backlog:6563edf41aab: same rule as teamPeople — names equal modulo
    // case number like the homonyms, never two identical-looking rows.
    const key = entry.base.toLowerCase();
    const list = byBase.get(key) ?? [];
    list.push(entry);
    byBase.set(key, list);
  }
  const ordinalOf = new Map();
  for (const entries of byBase.values()) {
    if (entries.length < 2) continue;
    const dated = entries.every((entry) => entry.group.born !== null);
    const ranked = [...entries].sort((left, right) => (
      dated
        ? (left.group.born - right.group.born || left.group.bornIndex - right.group.bornIndex)
        : (left.group.bornIndex - right.group.bornIndex)
    ));
    ranked.forEach((entry, index) => ordinalOf.set(entry.group, index + 1));
  }
  // backlog:bffe778332e6 — one tint per person, unique while the palette
  // has room: the hashed tint alone painted two people the same.
  const colors = assignMemberColors(painted.map((entry) => entry.primary));
  return painted.map(({ group, primary, name, listed, base }) => {
    const ordinal = ordinalOf.get(group);
    const label = ordinal === undefined ? base : `${base} (${ordinal})`;
    const email = group.email ?? null;
    // backlog:c0b718741f0f — the small sub-line like Spazi e accessi: the
    // mailbox when it adds to the painted name, else the access kind of the
    // person's subjects, else nothing (a row whose label already is the
    // mailbox never repeats it).
    const sub = email !== null && name !== email ? email : (accessLabel(group.subjects) ?? null);
    return {
      ids: [...group.subjects],
      id: primary,
      name,
      label,
      email,
      sub,
      listed,
      // Pressed while any of the person's identities paints: a partially
      // hidden row still shows blocks, so it reads as on until fully off.
      // backlog:6563edf41aab (review #960 giro 1, P2): hidden-state matching
      // stays exact — two distinct roster identities («Alice», «alice»)
      // hide independently; the case-insensitive join above already keeps
      // the typed spelling on the row, so the real toggle (which hides
      // every row id) still switches the whole person off.
      active: listed && group.subjects.some((subject) => !off.has(subject)),
      color: colors.get(primary) ?? memberColorIndex(primary),
      initials: memberInitials(name ?? primary),
    };
  });
}

/**
 * backlog:df55cf25 — the readable member name for a week subject: the
 * roster person name when the roster knows the subject, else the
 * operator's own typed words unless they look like a technical subject. A
 * pipe id never paints — the caller omits the member part instead. Null
 * when nothing readable names the subject.
 * @param {unknown} subject @param {unknown} named @param {unknown} members
 */
export function resolveMemberName(subject, named, members) {
  if (typeof subject !== 'string' || subject === '') return null;
  const rows = personRows(named, [], members);
  const group = rows.find((row) => row.ids.includes(subject));
  // The painted person label, with the homonym ordinal when two humans share
  // the base name — the same string the Team toggle and the manual choice
  // show, so every line names the same human.
  if (group && group.name) return group.label;
  // A readable nickname the phrase or slot named paints back; a pipe id is
  // a technical subject and never paints — the caller omits it instead. A
  // stored slug reads as words, never the raw id (backlog:e52c5e0dd49f).
  return subjectText(subject);
}

/**
 * backlog:df55cf25 — the painted Team label for a week subject: the person
 * name, the operator's typed words, or the generic fallback. Used where a
 * line needs a member unconditionally (draft and confirmation lines).
 * @param {unknown} subject @param {unknown} named @param {unknown} members
 */
export function memberLabelFor(subject, named, members) {
  return resolveMemberName(subject, named, members) ?? 'Membro del team';
}

/**
 * Rome wall minutes since midnight for an instant, or null when the instant
 * does not parse. Presentation only: the server stays the write authority.
 * @param {unknown} value
 */
export function romeMinutes(value) {
  const instant = value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date(String(value ?? ''));
  if (Number.isNaN(instant.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(instant);
    const get = (type) => Number(parts.find((part) => part.type === type)?.value);
    const hour = get('hour') % 24;
    const minute = get('minute');
    if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

/**
 * Quarter-hour grid rows (1-based, inside the day column) for an event: start
 * row and span, clamped into the 09:00–18:00 body so an out-of-hours booking
 * still paints at the edge with its exact time in the label — never dropped.
 * @param {unknown} startsAt @param {unknown} endsAt
 */
export function gridRowsFor(startsAt, endsAt) {
  const startMin = romeMinutes(startsAt);
  const endMin = romeMinutes(endsAt);
  if (startMin === null || endMin === null || endMin <= startMin) return { row: 1, span: 1 };
  return gridRowsForMinutes(startMin, endMin);
}

/** Grid bounds shared by stored events and the editable slot pick. @param {number} startMin @param {number} endMin */
function gridRowsForMinutes(startMin, endMin) {
  const clampedStart = Math.min(Math.max(startMin, GRID_START_MINUTES), GRID_END_MINUTES);
  const clampedEnd = Math.min(Math.max(endMin, GRID_START_MINUTES + GRID_ROW_MINUTES), GRID_END_MINUTES);
  const row = Math.min(Math.floor((clampedStart - GRID_START_MINUTES) / GRID_ROW_MINUTES), GRID_ROWS - 1) + 1;
  const span = Math.max(1, Math.ceil((Math.max(clampedEnd, clampedStart + 1) - (GRID_START_MINUTES + (row - 1) * GRID_ROW_MINUTES)) / GRID_ROW_MINUTES));
  return { row, span: Math.min(span, GRID_ROWS - row + 1) };
}

/** @param {number} start @param {number} end */
function slotPickStyle(start, end) {
  const { row, span } = gridRowsForMinutes(start, end);
  return `grid-row: ${row} / span ${span}; grid-column: 1 / -1`;
}

/** @param {number} start @param {number} end */
function slotPickOverlapsGrid(start, end) {
  return start < GRID_END_MINUTES && end > GRID_START_MINUTES;
}

/**
 * Whether a proposed slot paints inside the 09:00–18:00 grid body: only a
 * slot starting inside the painted hours lands on its own rows. Anything
 * earlier or later would clamp onto another hour's row under its real time
 * (a 19:00 proposal painted on the 17:00 row), so the grid names it below
 * instead of painting it — the grid covers the proposal hours or says so.
 * @param {unknown} startsAt @param {unknown} endsAt
 */
export function slotInGrid(startsAt, endsAt) {
  const startMin = romeMinutes(startsAt);
  const endMin = romeMinutes(endsAt);
  if (startMin === null || endMin === null || endMin <= startMin) return false;
  // 18:00 is the bottom edge of the grid, not a row: a slot starting there
  // would clamp onto the 17:30 row (backlog:5fbebe8559e9), so it is named
  // below the grid like every other out-of-hours step.
  return startMin >= GRID_START_MINUTES && startMin < GRID_END_MINUTES;
}

/**
 * backlog:8f10bea47ac8 — the manual form's opening proposal as a Rome day
 * plus HH:MM: today at its first half-hour slot strictly after now when one
 * still fits the 09:00–18:00 grid, else tomorrow 09:30–10:00. A real
 * free-slot read needs the person, still unnamed at this point, so the
 * default stays a proposal the operator confirms or moves — never an empty
 * form that books a midnight. Pure so tests pin it without a clock.
 * @param {number} [nowMs]
 */
export function defaultManualSlot(nowMs = Date.now()) {
  const pad = (value) => String(value).padStart(2, '0');
  const label = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  const now = new Date(nowMs);
  const todayKey = romeDayKey(now);
  const nowMin = romeMinutes(now);
  if (todayKey !== null && nowMin !== null) {
    // 10:17 Roma proposes today 10:30–11:00: the first grid step after now,
    // never tomorrow 09:30 with today still free.
    let start = Math.floor(nowMin / GRID_SLOT_MINUTES) * GRID_SLOT_MINUTES;
    if (start <= nowMin) start += GRID_SLOT_MINUTES;
    if (start < GRID_START_MINUTES) start = GRID_START_MINUTES;
    if (start + GRID_SLOT_MINUTES <= GRID_END_MINUTES) {
      return { date: todayKey, start: label(start), end: label(start + GRID_SLOT_MINUTES) };
    }
  }
  const tomorrow = romeDayKey(new Date(nowMs + 24 * 3600 * 1000).toISOString());
  if (!tomorrow) return null;
  return { date: tomorrow, start: '09:30', end: '10:00' };
}

/** Phrase read-back cadence: every 3 s, about a minute (production 07/11). */
/** Quiet time after the last keystroke before the customer search reads (backlog:29bb3f2c0d64). */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * backlog:a332dcd070ca — how long a move still queued on the shared /bo
 * waits before the week is read again, so the grid shows where the worker
 * actually put it.
 */
export const QUEUED_MOVE_REREAD_MS = 4000;
/**
 * backlog:3771ac637027 — slot Conferma refusals the manual form fixes. They
 * name the form by its title, never «qui sotto»: a slot Conferma only
 * exists after a phrase draft, which opens and fills the form
 * (fillManual), so the form is always open here — but it sits in the
 * rail, or in the popover beside the grid, not necessarily below the card.
 */
const CONFIRM_SERVICE_NOTE = 'Conferma non riuscita: scegli un servizio dal listino nel modulo «Nuovo appuntamento».';
const CONFIRM_FORM_NOTE = 'Conferma non riuscita: controlla cliente, servizio e prezzo nel modulo «Nuovo appuntamento».';
export const PHRASE_RESUME_EVERY_MS = 3000;
export const PHRASE_RESUME_ROUNDS = 20;

/**
 * backlog:d1e4d90e — draft duration in whole minutes for the suggest path:
 * the model's endsAt minus startsAt when the draft searched that size, else
 * the stated durationMinutes when the search accepts it, else the default
 * step. A «45 minuti» sentence without a time still searches 45, never 30.
 * @param {any} draft
 */
export function draftMinutes(draft) {
  const from = draft?.startsAt ? Date.parse(draft.startsAt) : NaN;
  const to = draft?.endsAt ? Date.parse(draft.endsAt) : NaN;
  const pair = Math.round((to - from) / 60000);
  const stated = draft?.durationMinutes;
  const statedOk = Number.isSafeInteger(stated) && BOOKING_MINUTES.includes(stated);
  // A day-only draft (midnight start, production 07/11) carries an end the
  // model padded, not one the sentence stated: the stated minutes win.
  if (statedOk && draftDayOnly(draft)) return stated;
  if (BOOKING_MINUTES.includes(pair)) return pair;
  if (statedOk) return stated;
  return 30;
}

/**
 * backlog:913c61ec — production 10/11: «giovedì alle 15 con Guido» drafted
 * a start with no end (the sentence states no duration), so Fine stayed
 * empty. A timed draft without an end closes at its start plus the minutes
 * the sentence stated (any whole minutes the server accepted, 20 stays 20),
 * else the 30-minute default. A day-only draft keeps its hours to choose;
 * an end the model gave is kept as it is.
 * @param {any} draft
 */
export function draftWithEnd(draft) {
  if (!draft || typeof draft !== 'object' || draft.endsAt !== undefined) return draft;
  if (typeof draft.startsAt !== 'string' || draftDayOnly(draft)) return draft;
  const from = Date.parse(draft.startsAt);
  if (!Number.isFinite(from)) return draft;
  const stated = draft.durationMinutes;
  const minutes = Number.isSafeInteger(stated) && stated >= 1 && stated <= 1440 ? stated : draftMinutes(draft);
  return { ...draft, endsAt: new Date(from + minutes * 60000).toISOString() };
}

/**
 * Production 07/11 («trova 45 minuti con Daniele giovedì» drafted «12 nov
 * 00:00–00:30»): the model answers a named day without a time as a Rome
 * midnight instant. A midnight start is a day, not a time — the booking
 * hours never start at 00:00 — so the draft paints «orario da scegliere»
 * and the manual form leaves the hours empty.
 * @param {any} draft
 */
export function draftDayOnly(draft) {
  const startsAt = typeof draft?.startsAt === 'string' ? draft.startsAt : '';
  if (startsAt !== '') return romeTime(startsAt) === '00:00';
  // backlog:65ed7430 — the server names a stated day without a time as
  // `day` with no startsAt: still a day, not a time.
  return typeof draft?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(draft.day);
}

/**
 * backlog:3aabaea07bfe — loose customer-name comparison for the phrase
 * draft: case, hyphens, underscores and repeated spaces never tell two
 * names apart, so a serviceKey reading «prova-verifica-40-noteinvio» is
 * the customer «Prova verifica 40 NoteInvio». Pure, shared with the tests.
 * @param {unknown} value
 */
export function normalizeCustomerName(value) {
  return String(value ?? '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * backlog:3aabaea07bfe — the customer the phrase books for, as stated in
 * the draft (the name after «per»): trimmed text, else ''. A slug-shaped
 * serviceKey is not a statement — the resolver checks that one against the
 * customer list on its own. Pure, shared with the tests.
 * @param {any} draft
 */
export function draftCustomerText(draft) {
  const text = typeof draft?.customer === 'string' ? draft.customer.trim() : '';
  return text;
}

/**
 * The Rome day a phrase draft names, or null: the slot search is bound to
 * it, so «giovedì» never proposes Monday first (production 07/11).
 * @param {any} draft
 */
export function draftDayKey(draft) {
  // backlog:65ed7430 — a stated `day` with no startsAt names the day the
  // same way, so the slot search stays bound to it.
  if (typeof draft?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(draft.day)) return draft.day;
  const startsAt = typeof draft?.startsAt === 'string' ? draft.startsAt : '';
  return startsAt === '' ? null : romeDayKey(startsAt);
}

/**
 * The draft line's «when»: day and hours when the sentence gave a time,
 * the day plus «orario da scegliere» when it named only a day, else the
 * minutes it will search — never «00:00» and never «? –».
 * @param {any} draft
 */
export function draftWhen(draft) {
  const day = romeShortDay(draft?.startsAt);
  if (day && draftDayOnly(draft)) {
    // The weekday leads, so «giovedì» reads back as the operator said it.
    const weekday = romeWeekdayShort(draft.startsAt);
    return `${weekday ? `${weekday} ` : ''}${day} · orario da scegliere · ${draftMinutes(draft)} minuti`;
  }
  // backlog:65ed7430 — a stated `day` with no startsAt reads the same way:
  // noon UTC always falls on the same Rome day (+1/+2). Never «?».
  if (!day && typeof draft?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(draft.day)) {
    const noon = `${draft.day}T12:00:00Z`;
    const label = romeShortDay(noon) ?? draft.day;
    const weekday = romeWeekdayShort(noon);
    return `${weekday ? `${weekday} ` : ''}${label} · orario da scegliere · ${draftMinutes(draft)} minuti`;
  }
  const from = romeTime(draft?.startsAt);
  const to = romeTime(draft?.endsAt);
  if (day && from && to) return `${day} ${from}–${to}`;
  if (day && from) return `${day} ${from}`;
  return `${draftMinutes(draft)} minuti`;
}

/** Short Italian Rome weekday («gio») of an instant, or null. @param {unknown} value */
function romeWeekdayShort(value) {
  const at = Date.parse(String(value ?? ''));
  if (!Number.isFinite(at)) return null;
  try {
    return new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', weekday: 'short' })
      .format(new Date(at)).replace(/\./g, '');
  } catch {
    return null;
  }
}

/**
 * Proposal row label (backlog:29bb3f2c0d64): weekday, day and month, then
 * the hours, the prototype's «Mar 20 · 11:30–12:15» in the screen's own
 * words — «gio 13 nov · 10:00–10:45». Without the weekday the operator had
 * to count days to know which «13 nov» it was.
 * @param {any} slot
 */
export function slotLabel(slot) {
  const day = [romeWeekdayShort(slot?.startsAt), romeShortDay(slot?.startsAt)].filter(Boolean).join(' ');
  return `${day} · ${romeTime(slot?.startsAt) ?? ''}–${romeTime(slot?.endsAt) ?? ''}`;
}

/**
 * The listino key a typed service names: the key itself when typed, or
 * the key of the one catalog product whose name the operator typed
 * («Lezione prova» → `lezione-prova`). Anything else travels as typed when
 * its shape is sendable and the server decides; an unsendable shape never
 * leaves the form (servicePresendError, production 07/11).
 * @param {unknown} typed @param {Map<string, string> | null | undefined} names sku → name
 */
export function serviceKeyFor(typed, names) {
  const text = typeof typed === 'string' ? typed.trim() : '';
  if (text === '' || !(names instanceof Map)) return text;
  if (names.has(text.toLowerCase())) return text.toLowerCase();
  const wanted = text.toLowerCase();
  const hits = [...names.entries()].filter(([, name]) => String(name).trim().toLowerCase() === wanted);
  return hits.length === 1 ? hits[0][0] : text;
}

/** A listino product key: lowercase slug, like the booking server requires. */
const CATALOG_SLUG_RE = /^[a-z][a-z0-9-]{0,47}$/;

/**
 * backlog:810ed0bf — the catalog slug of a product or offer name
 * («Lezione prova» → `lezione-prova`): lowercase, spaces and underscores
 * become one hyphen, anything outside the key alphabet drops out. Empty
 * when the name holds no slug character at all — never guessed.
 * @param {unknown} value
 */
export function slugifyServiceKey(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-').replace(/^-+/, '').replace(/-+$/, '').slice(0, 48);
}

/** Minor units of one `one_time` component, or null when it fixes no hour price. @param {any} only */
function catalogSingleAmount(only) {
  if (!only || typeof only !== 'object') return null;
  if (only.chargeType !== 'one_time') return null;
  const amount = only.pricingModel === 'per_unit'
    ? only.unitAmountCents
    : (only.pricingModel === 'flat_fee' ? only.flatAmountCents : undefined);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

/**
 * backlog:810ed0bf — the bookable services of a `GET /api/catalog/products`
 * answer: one entry per active product with an active offer fixing one
 * `one_time` hour price — the same singles rule the booking worker uses, so
 * the menu never offers a pack, a subscription or a price the worker would
 * refuse. The key is the product sku the week titles already read as the
 * listino key, slugified from the product name when the sku is no key;
 * a product with no key and no nameable offer stays out. First
 * bookable offer wins per product, first product wins per key.
 * @param {unknown} payload
 */
export function catalogBookingServices(payload) {
  const products = Array.isArray(payload?.products) ? payload.products : [];
  const out = [];
  const seen = new Set();
  for (const product of products) {
    if (!product || typeof product !== 'object' || product.active !== true) continue;
    const sku = typeof product.sku === 'string' ? product.sku.trim().toLowerCase() : '';
    const name = typeof product.name === 'string' ? product.name.trim() : '';
    if (name === '' || name.length > 200) continue;
    const offers = Array.isArray(product.offers) ? product.offers : [];
    for (const offer of offers) {
      if (!offer || typeof offer !== 'object' || offer.active !== true) continue;
      // The claim and the menu label only speak EUR (the form prices in
      // EUR and the claim hardcodes currency:'EUR'): a non-EUR single
      // would be mislabeled and misbooked, so it stays out of the menu.
      const currency = offer.currency === 'EUR' ? 'EUR' : null;
      if (currency === null) continue;
      const components = Array.isArray(offer.components) ? offer.components : [];
      if (components.length !== 1) continue;
      const priceCents = catalogSingleAmount(components[0]);
      if (priceCents === null) continue;
      const key = CATALOG_SLUG_RE.test(sku) ? sku : slugifyServiceKey(name);
      if (key === '' || seen.has(key)) continue;
      seen.add(key);
      out.push(Object.freeze({ key, name, priceCents, currency }));
      break;
    }
  }
  return Object.freeze(out);
}

/**
 * backlog:c2f21b5debdd — one service in the «Nuovo appuntamento» menu:
 * the name and the price as Italian money («Lezione di prova · 1 €»,
 * «PT · 1.080 €»), never the dotted «1.00 €» the price field keeps for
 * typing. The single shared display helper (formatAmount in admin-core.js,
 * backlog:93e26f3d2cdc): same «1.080» grouping as Clienti, Reporting,
 * Pipeline and the scheda. A price that is not whole cents, or not in
 * euros, reads as the name alone.
 * @param {{name: string, priceCents: number, currency?: string}} entry
 */
export function serviceOptionLabel(entry) {
  const cents = entry?.priceCents;
  const currency = entry?.currency === undefined ? 'EUR' : entry.currency;
  // The menu books euros only (catalogBookingServices keeps EUR singles):
  // any other or unknown currency reads as the name alone, never a throw.
  if (!Number.isSafeInteger(cents) || cents < 0 || currency !== 'EUR') return String(entry?.name ?? '');
  return `${entry.name} · ${formatAmount(cents, 'EUR')}`;
}

/**
 * backlog:810ed0bf — minor units to the price text the manual form paints
 * (`4500` → `'45.00'`), two decimals, dot separator like the form hint.
 * Null when the amount is no integer of cents.
 * @param {unknown} priceCents
 */
export function formatPriceCents(priceCents) {
  if (!Number.isSafeInteger(priceCents) || priceCents < 0) return null;
  return `${Math.floor(priceCents / 100)}.${String(priceCents % 100).padStart(2, '0')}`;
}

/**
 * The sendable shape of the service the claim carries: the framework books
 * the listino product key (lowercase slug, letters, digits, hyphens, at most
 * 48 characters — `packages/appointments` SERVICE_KEY_RE), and the pilot
 * /bo route refuses anything else with BO_APPOINTMENT_SERVICE_REFUSED before
 * the queue. Mirrored here so the form blocks a hand-typed service that
 * could never book instead of sending it to a 400.
 */
const BOOKING_SERVICE_KEY_RE = /^[a-z][a-z0-9-]{0,47}$/;

/**
 * The Italian sentence blocking a hand-typed service before any request, or
 * null when the mapped key is sendable (backlog:9a853f44: a hand-written
 * service either books or is stopped here with a clear message — never a
 * 400 with «Riprova più tardi»). Empty stays null: a missing service is the
 * required-fields check's job, and the slot Conferma keeps its server
 * refusal for it. Pure and DOM-free, unit-tested without a browser.
 * @param {unknown} serviceKey the mapped claim value (serviceKeyFor first)
 */
export function servicePresendError(serviceKey) {
  if (typeof serviceKey !== 'string' || serviceKey === '') return null;
  if (BOOKING_SERVICE_KEY_RE.test(serviceKey)) return null;
  return 'Scegli un servizio dal listino: questo servizio non c’è.';
}

/**
 * The Italian sentence for a calendar refusal whose code names the cause
 * (production 07/11: a typed service fell to «Riprova più tardi», AI off
 * fell to «Ricerca non riuscita»). Null when the code is not one of these:
 * the caller keeps its generic sentence.
 * @param {unknown} error
 */
export function calendarRefusalText(error) {
  const record = error !== null && typeof error === 'object' ? /** @type {any} */ (error) : {};
  const code = record.code;
  // The pilot web refuses with its own code; the framework answers a
  // validation error naming the field.
  if (code === 'BO_APPOINTMENT_SERVICE_REFUSED' || record.details?.field === 'serviceKey') {
    return 'Scegli un servizio dal listino: questo servizio non c’è.';
  }
  // backlog:3771ac637027 (production 08/11): never «usa il modulo qui
  // sotto» — the manual form is closed until asked for. The card paints a
  // «Compila a mano» button beside these sentences (aiBlockOf).
  if (code === 'LLM_SPACE_DISABLED' || code === 'LLM_SECRET_UNAVAILABLE') {
    return 'AI spenta per questo spazio: puoi compilare l’appuntamento a mano.';
  }
  if (code === 'LLM_DAILY_CAP_EXCEEDED') {
    return 'Hai raggiunto il tetto di spesa AI di oggi: puoi compilare l’appuntamento a mano, o riprovare domani.';
  }
  // backlog:afa97ffe5a4d (production 18/11: 502 LLM_PROVIDER_FAILED, even
  // after the retry) — the assistant is not answering: say so in Italian
  // and offer the manual form (aiBlockOf 'down' paints «Compila a mano»
  // beside this sentence).
  if (isProviderFailure(error)) {
    return 'L’assistente non risponde: riprova tra poco, oppure compila l’appuntamento a mano.';
  }
  // backlog:3d0fbe7dc8d1 — a refused move keeps its sentence beside the
  // event: the slot is held, the reminder would strand, or the booking is
  // closed and moves nowhere. The event stays where it was.
  if (code === 'APPOINTMENTS_OVERLAP') {
    return 'Quella fascia è già occupata per questa persona: scegli un orario libero, l’appuntamento è rimasto dov’era.';
  }
  // backlog:5ddc73c3ba6e (live 18/11: una Conferma su uno slot davvero
  // occupato rispose 409 con «Riprova più tardi») — un conflitto vero dice
  // in italiano cosa occupa lo slot: la stessa frase del server pilota
  // (accordo-arvo-pilot src/shared/bo-appointments.js), mai il generico.
  if (code === 'APPOINTMENTS_LOG_CONFLICT') {
    return 'Esiste già una prenotazione con questi riferimenti ma con dati diversi: ricarica il calendario e controlla i dati.';
  }
  // backlog:0f2ae629e09b — la serie non si conferma con il calendario
  // collegato (la spinta coprirebbe solo la testa): niente è stato scritto.
  if (code === 'APPOINTMENTS_SERIES_CALENDAR_PENDING') {
    return 'Con Google Calendar collegato le ricorrenze arrivano presto: conferma un appuntamento alla volta, senza ripetizione.';
  }
  if (code === 'APPOINTMENTS_REMINDER_AFTER_SLOT') {
    return 'Il promemoria scatterebbe dopo il nuovo orario: sposta più avanti nel tempo, l’appuntamento è rimasto dov’era.';
  }
  if (code === 'APPOINTMENTS_INVALID_STATE') {
    return 'Questo appuntamento è chiuso (finito, mancato o annullato) e non si può più spostare.';
  }
  // backlog:573a1e85942f — a Google-linked series moves as one event: only
  // «tutti» is accepted, so the grid never diverges from Google.
  if (code === 'APPOINTMENTS_SERIES_GOOGLE_MOVE_UNSUPPORTED') {
    return 'Per cambiare i giorni o la regola della serie, modifica la ricorrenza su Google Calendar. La serie è rimasta com’era.';
  }
  if (code === 'APPOINTMENTS_SERIES_CALENDAR_UNAVAILABLE') {
    return 'Controlla il collegamento a Google Calendar. La serie è rimasta com’era.';
  }
  if (code === 'APPOINTMENTS_SERIES_SCOPE_NOT_SYNCED') {
    return 'Questa serie è collegata a Google Calendar: da qui si sposta solo «tutti» insieme, così Google resta uguale alla griglia. Scegli «Tutti», oppure sposta l’evento su Google.';
  }
  return null;
}

/**
 * backlog:0ffb1dd0 — what the «Trova slot liberi» search says when the host
 * was waking: the wait in plain words, never «Ricerca non riuscita». The
 * phrase answer is a POST, so only failures the shell retries as a POST
 * name the wait (isWakeTransient with method POST: an explicit starting
 * signal only — the shell toasts «Il server si sta svegliando…» around
 * that single retry). A bare 503, a gateway 502/504 UNKNOWN or a network
 * fault earns no POST retry and keeps the generic «Ricerca non riuscita».
 * A named refusal keeps its own sentence through calendarRefusalText,
 * checked first by the caller.
 * @param {unknown} error
 */
export function wakeSearchText(error) {
  return isWakeTransient(error, { method: 'POST' }) ? WAKE_WAIT_TEXT : null;
}

/**
 * The Italian sentence for a refused cancellation (backlog:5346ab531538),
 * or null when the shared write-error text says it better.
 * @param {any} error
 */
export function cancelRefusalText(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'APPOINTMENTS_INVALID_STATE') {
    return 'Questo appuntamento è già chiuso (svolto o cliente non presentato): non si può più annullare.';
  }
  if (code === 'VALIDATION_ERROR' || error?.status === 400) {
    return 'Il motivo è troppo lungo o contiene caratteri non validi: accorcialo e riprova.';
  }
  // backlog:573a1e85942f — the cancel twin of the move sentence above.
  if (code === 'APPOINTMENTS_SERIES_CALENDAR_UNAVAILABLE') {
    return 'Controlla il collegamento a Google Calendar. La serie è rimasta com’era.';
  }
  if (code === 'APPOINTMENTS_SERIES_SCOPE_NOT_SYNCED') {
    return 'Questa serie è collegata a Google Calendar: da qui si annulla solo «tutti» insieme, così Google resta uguale alla griglia. Scegli «Tutti», oppure annulla l’evento su Google.';
  }
  return null;
}

/**
 * The reason sent with a cancellation (backlog:5346ab531538): the
 * operator's own words when given, else the plain origin of the cancel.
 * One line, at most 300 characters, like the lifecycle requires.
 * @param {unknown} typed
 */
export function cancelReasonFrom(typed) {
  const text = String(typed ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text === '' ? 'Annullato dal calendario' : text.slice(0, 300);
}

/**
 * backlog:573a1e85942f — the scope question for one series occurrence:
 * «Solo questo», «Questo e i successivi», «Tutti». Only series rows paint
 * it; a single row keeps its wire with no scope at all.
 */
const SERIES_SCOPE_OPTIONS = Object.freeze([
  { value: 'single', label: 'Solo questo' },
  { value: 'following', label: 'Questo e i successivi' },
  { value: 'all', label: 'Tutti' },
]);

function seriesScopeField(doc, name, current, onPick) {
  const wrap = el(doc, 'fieldset', { className: 'cal-move-field', attrs: { 'data-role': 'series-scope' } });
  wrap.appendChild(el(doc, 'legend', { text: 'Quale appuntamento della serie?' }));
  for (const option of SERIES_SCOPE_OPTIONS) {
    const label = el(doc, 'label', { className: 'cal-scope-option', text: option.label });
    const input = el(doc, 'input', { attrs: { name, type: 'radio', value: option.value } });
    input.checked = option.value === current;
    input.addEventListener('change', () => { onPick(option.value); });
    label.appendChild(input);
    wrap.appendChild(label);
  }
  return wrap;
}

/**
 * backlog:5346ab531538 — a cancelled booking: it leaves the calendar grid
 * (like Google Calendar) and stays in the customer's history.
 * @param {any} row
 */
export function isCancelledRow(row) {
  return String(row?.status ?? '') === 'cancelled';
}

/**
 * backlog:3582d91635cb — what tells a homonym apart in the customer
 * suggestions: a partial email («ad…@example.com»), else the last four
 * digits of the held phone («tel. …4567»), else the company name; null
 * when the customer carries none of them. Never the whole address or
 * number: the hint distinguishes, it does not publish.
 *
 * Two homonyms may share the first characters of the address («Prova
 * Doppione 09/11» twice): the email shows the shortest prefix that no
 * sibling homonym shares (at least 2 characters), so the two hints read
 * apart. When even that would print the whole local part, the hint keeps
 * the first 2 and the last 2 characters («pr…e.a@example.com») instead.
 * @param {any} item one `/api/customer-data/customers` item
 * @param {any[]} [others] the other suggested customers; only the ones
 * with the same name can force a longer prefix
 */
export function customerHint(item, others = []) {
  const key = customerHintName(item);
  const sibs = Array.isArray(others)
    ? others.filter((other) => other !== item && customerHintName(other) === key)
    : [];
  // backlog:3582d91635cb — one hint only, in fallback order: a partial
  // email, else the held phone, else the company. Homonyms never join every
  // signal: the extra tails and names would publish PII nobody needs.
  return customerHintEmail(item, sibs)
    ?? customerHintPhone(item, sibs)
    ?? customerHintCompany(item, sibs)
    ?? null;
}

/** The homonym group key: the display name, lowercased. @param {any} item */
function customerHintName(item) {
  const name = typeof item?.name === 'string' && item.name !== '' ? item.name : 'Cliente senza nome';
  return name.toLowerCase();
}

/** A valid `local@domain` split, or null. @param {any} item */
function customerHintSplitEmail(item) {
  const email = typeof item?.email === 'string' ? item.email.trim() : '';
  const at = email.indexOf('@');
  if (at <= 0 || at >= email.length - 1) return null;
  return { local: email.slice(0, at), domain: email.slice(at + 1) };
}

/**
 * The partial email: the shortest local-part prefix no sibling homonym
 * shares (2 characters when nobody shares it); null when another homonym
 * holds the very same address. @param {any} item @param {any[]} sibs
 */
function customerHintEmail(item, sibs) {
  const split = customerHintSplitEmail(item);
  if (split === null) return null;
  const mine = item?.email.trim().toLowerCase();
  const sibMails = sibs.map((sib) => (typeof sib?.email === 'string' ? sib.email.trim().toLowerCase() : ''));
  if (sibMails.some((mail) => mail === mine)) return null;
  const low = split.local.toLowerCase();
  const myDomain = split.domain.toLowerCase();
  // backlog:3582d91635cb — only homonyms on the same domain can force a
  // longer local prefix: a different domain already reads apart, so the
  // short 2-char hint stays minimal.
  const sibLocals = sibs
    .map((sib) => customerHintSplitEmail(sib))
    .filter((part) => part !== null && part.domain.toLowerCase() === myDomain)
    .map((part) => part.local.toLowerCase());
  let len = Math.min(2, split.local.length);
  while (len < split.local.length && sibLocals.some((local) => local.slice(0, len) === low.slice(0, len))) len += 1;
  if (len < split.local.length) return `${split.local.slice(0, len)}…@${split.domain}`;
  if (split.local.length <= 2) return `${split.local}…@${split.domain}`;
  return `${split.local.slice(0, 2)}…${split.local.slice(-2)}@${split.domain}`;
}

/** The held phone digits. @param {any} item */
function customerHintDigits(item) {
  const phone = typeof item?.phone?.value === 'string'
    ? item.phone.value
    : (typeof item?.phone === 'string' ? item.phone : '');
  return String(phone ?? '').replace(/\D/g, '');
}

/**
 * The last four phone digits, unless a sibling homonym ends the same way.
 * @param {any} item @param {any[]} sibs
 */
function customerHintPhone(item, sibs) {
  const digits = customerHintDigits(item);
  if (digits.length < 4) return null;
  const tail = digits.slice(-4);
  if (sibs.some((sib) => customerHintDigits(sib).slice(-4) === tail && customerHintDigits(sib).length >= 4)) return null;
  return `tel. …${tail}`;
}

/**
 * The company name, unless a sibling homonym carries the same one.
 * @param {any} item @param {any[]} sibs
 */
function customerHintCompany(item, sibs) {
  const company = typeof item?.company?.name === 'string' ? item.company.name.trim() : '';
  if (company === '') return null;
  if (sibs.some((sib) => {
    const other = typeof sib?.company?.name === 'string' ? sib.company.name.trim().toLowerCase() : '';
    return other !== '' && other === company.toLowerCase();
  })) return null;
  return company;
}

/**
 * Fold for the form-side visible-match checks: lowercase without accents,
 * the same folding the server `searchNeedle` uses
 * (`packages/customer-data/src/customers.js`), so the form drops exactly
 * the rows whose match it cannot show.
 * @param {unknown} value
 */
function foldCustomerText(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '');
}

/** The folded words of a text: letters and digits, every other mark splits. @param {unknown} value */
function customerTextWords(value) {
  return foldCustomerText(value).split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');
}

/**
 * Words the server `searchNeedle` never blames a field for
 * (`packages/customer-data/src/customers.js`: channel names and their
 * aliases, the «di»/«su» glue, the leading «clienti di» phrase). The admin
 * bundle has no bundler, so the lists are mirrored here instead of
 * imported: a query of only these words matches on the channel, never on
 * text, and the row already passed the channel filter.
 */
const CUSTOMER_CHANNEL_BY_WORD = {
  whatsapp: 'whatsapp', wa: 'whatsapp', instagram: 'instagram', ig: 'instagram',
  facebook: 'facebook', messenger: 'facebook', fb: 'facebook', tiktok: 'tiktok',
  tik: 'tiktok', email: 'email', mail: 'email', gmail: 'email', telefono: 'phone',
  phone: 'phone', tel: 'phone', sms: 'sms', voce: 'voice',
};
const CUSTOMER_CHANNEL_ALIASES = {
  whatsapp: ['wa'], instagram: ['ig'], facebook: ['messenger', 'fb'],
  tiktok: ['tik'], email: ['mail', 'gmail'], phone: ['telefono', 'tel'],
  sms: [], voice: ['voce'],
};
const CUSTOMER_QUERY_GLUE_WORDS = new Set(['di', 'su']);

/**
 * The server-equivalent needle of a typed query: folded words minus the
 * channel words (only the words of a detected channel, like the server)
 * and the glue, split into text words, mixed-needle digit words and joined
 * digits. Pure, so the form and its tests share it.
 * @param {unknown} query the typed search text
 */
function splitCustomerNeedle(query) {
  const text = String(query ?? '');
  const stripped = text.replace(/^(chi è di|chi e di|clienti di|clienti)\s+/i, '');
  const rawWords = text.toLowerCase().split(/[^a-zà-öø-ÿ]+/i).filter((word) => word !== '');
  const found = new Set();
  for (const word of rawWords) {
    const channel = CUSTOMER_CHANNEL_BY_WORD[word];
    if (channel) found.add(channel);
  }
  const channelWords = new Set();
  for (const channel of found) {
    channelWords.add(channel);
    for (const alias of CUSTOMER_CHANNEL_ALIASES[channel] ?? []) channelWords.add(alias);
  }
  const words = customerTextWords(stripped)
    .filter((word) => !channelWords.has(word) && !CUSTOMER_QUERY_GLUE_WORDS.has(word));
  const textWords = words.filter((word) => !/^[0-9]+$/.test(word));
  const numericWords = words.filter((word) => /^[0-9]+$/.test(word));
  const digits = numericWords.join('');
  // backlog:f6b9d189 (owner 20/11 «40»): below the phone floor (mirrored
  // from the server `PHONE_SEARCH_MIN_DIGITS`) digits are words, not a
  // number — they read the shown fields like text, never the held phone.
  const shortDigitWords = textWords.length === 0 && digits !== '' && digits.length < 3 ? numericWords : [];
  return {
    textWords: [...textWords, ...shortDigitWords],
    // Digit words of a mixed needle also blame the shown fields (the same
    // rule the server `searchMatchFields` applies); a pure-digit needle at
    // or above the floor still names ONLY the held phone below, never the
    // shown fields.
    digitWords: textWords.length > 0 ? numericWords : [],
    digits,
  };
}

/**
 * Whether a folded needle word visibly sits in a shown field: the same
 * word-start/infix rule `searchRank` uses (an infix needs at least 4
 * characters, `SEARCH_INFIX_MIN_CHARS`), so «anna» never matches inside
 * «Canada» but still finds «Giovanna».
 * @param {string[]} fieldWords the folded words of the shown field
 * @param {string} word one folded needle word
 */
function customerWordHitIn(fieldWords, word) {
  if (fieldWords.some((candidate) => candidate.startsWith(word))) return true;
  return word.length >= 4 && fieldWords.some((candidate) => candidate.includes(word));
}

/**
 * Whether the needle visibly sits in one shown field value, by the same
 * text rule the server blames fields with (a digit word of a mixed needle
 * counts, like review #985 P2).
 * @param {unknown} fieldValue the shown name, email or company
 * @param {string[]} textWords the folded text words of the query
 * @param {string[]} digitWords the folded digit words of a mixed query
 */
function customerFieldShows(fieldValue, textWords, digitWords) {
  if (typeof fieldValue !== 'string' || fieldValue === '') return false;
  const words = customerTextWords(fieldValue);
  return textWords.some((word) => customerWordHitIn(words, word))
    || digitWords.some((word) => customerWordHitIn(words, word));
}

/**
 * Fold with an index map back to the original string (folding only drops
 * combining marks, never reorders): `origEndOf(foldedEnd)` is the
 * end-exclusive original index, so the shown motive keeps the typed
 * accents. @param {unknown} value
 */
function foldCustomerTextMapped(value) {
  const chars = [...String(value ?? '').toLowerCase()];
  let folded = '';
  const map = [];
  chars.forEach((ch, i) => {
    const piece = ch.normalize('NFD').replace(/\p{M}+/gu, '');
    for (let k = 0; k < piece.length; k += 1) map.push(i);
    folded += piece;
  });
  return { folded, origEndOf: (foldedEnd) => (foldedEnd <= 0 ? 0 : (map[foldedEnd - 1] ?? 0) + 1) };
}

/**
 * The end-exclusive index where a folded needle word sits in a folded
 * field, honoring the word-start/infix rule (-1 when it does not sit
 * there). Word start wins, like the server rank.
 * @param {string} folded the folded field text
 * @param {string} word one folded needle word
 */
function customerWordEndIn(folded, word) {
  const atStart = new RegExp(`(^|[^\\p{L}\\p{N}])${word}`, 'u').exec(folded);
  if (atStart) return atStart.index + atStart[0].length;
  if (word.length >= 4) {
    const inside = folded.indexOf(word);
    if (inside >= 0) return inside + word.length;
  }
  return -1;
}

/**
 * backlog:f6b9d189 — the email motive anchored on the searched words: the
 * smallest prefix still holding the end of a matched word
 * («mario.anna…@example.it» for «anna»), else a trailing window of at most
 * ten characters. When the match runs to the end of the local part, only
 * the matched word reads («…ova40…@esempio.it» for «ova40» on «prova40»),
 * never the whole local part on its own: the window always ends with «…»
 * (or is the short prefix the homonym hints already print), and the domain
 * stays whole. Null when no searched word sits in the
 * address — the row then has no visible email correspondence.
 * @param {any} item one `/api/customer-data/customers` item
 * @param {string[]} textWords the folded text words of the query
 * @param {string[]} digitWords the folded digit words of a mixed query
 */
function customerAnchoredEmail(item, textWords, digitWords) {
  const split = customerHintSplitEmail(item);
  if (split === null) return null;
  const { folded, origEndOf } = foldCustomerTextMapped(split.local);
  const winner = [...textWords, ...digitWords]
    .find((word) => customerWordEndIn(folded, word) >= 0) ?? null;
  const end = winner === null ? -1 : customerWordEndIn(folded, winner);
  if (end >= 0) {
    const origEnd = origEndOf(end);
    if (origEnd < split.local.length) {
      if (origEnd <= 12) return `${split.local.slice(0, origEnd)}…@${split.domain}`;
      return `…${split.local.slice(Math.max(0, origEnd - 10), origEnd)}…@${split.domain}`;
    }
    // The match closes the local part («ova40» on «prova40»): a plain
    // prefix would publish the whole local part, so only the matched word
    // reads, with «…» on both sides — the piece, never the rest.
    const start = origEndOf(Math.max(0, end - winner.length));
    return `…${split.local.slice(start, origEnd)}…@${split.domain}`;
  }
  // The blame can sit on the domain («e» in «bea@example.com»): the motive
  // then falls back to the minimal prefix, whose whole domain stays
  // visible — the correspondence still reads. Otherwise the row has no
  // visible email correspondence.
  const domainWords = customerTextWords(split.domain);
  if ([...textWords, ...digitWords].some((word) => customerWordHitIn(domainWords, word))) {
    return customerHintEmail(item, []);
  }
  return null;
}

/**
 * backlog:f6b9d189 — the phone motive anchored on the searched digits: the
 * tail when it holds the digits («tel. …4567», the homonym shape), else a
 * window holding the whole matched run plus its neighbours
 * («tel. 3933312…» for «333», «tel. …00000188…» for «000 001»), so phones
 * sharing a run still read apart. Same partial class as the homonym tails,
 * never the whole number (a window covering it falls back to the tail).
 * Null below the digit floor or when the held phone cannot show the digits
 * (fewer than four digits have no showable tail) — the row then has no
 * visible phone correspondence.
 * @param {any} item one `/api/customer-data/customers` item
 * @param {string} digits the joined digit words of the query
 */
function customerAnchoredPhone(item, digits) {
  if (digits === '' || digits.length < 3) return null;
  const held = customerHintDigits(item);
  if (held.length < 4 || !held.includes(digits)) return null;
  const tail = held.slice(-4);
  if (tail.includes(digits)) return `tel. …${tail}`;
  const at = held.indexOf(digits);
  const start = Math.max(0, at - 2);
  const end = Math.min(held.length, at + Math.max(digits.length, 4) + 2);
  if (start === 0 && end === held.length) return `tel. …${tail}`;
  const cut = `${start > 0 ? '…' : ''}${held.slice(start, end)}${end < held.length ? '…' : ''}`;
  return `tel. ${cut}`;
}

/**
 * backlog:f6b9d189 — which shown fields explain a text query, by the same
 * rules the server `searchMatchFields` uses (word-start/infix on name,
 * email and company; joined digits on the held phone with its floor). The
 * form uses it only when the server sent no `searchMatch` (an older
 * server): every row then still needs a visible correspondence, and the
 * company blame — a field the form never shows — drops the row.
 * @param {any} item one `/api/customer-data/customers` item
 * @param {unknown} query the typed search text
 */
export function customerLocalBlame(item, query = '') {
  const { textWords, digitWords, digits } = splitCustomerNeedle(query);
  const hits = [];
  if (textWords.length > 0) {
    const fields = [
      ['name', item?.name],
      ['email', item?.email],
      ['company', item?.company?.name],
    ];
    for (const [key, value] of fields) {
      if (customerFieldShows(value, textWords, digitWords)) hits.push(key);
    }
  }
  if (digits !== '' && digits.length >= 3 && customerHintDigits(item).includes(digits)) hits.push('phone');
  return hits;
}

/**
 * backlog:f6b9d189 — whether the shown name explains a name blame: the
 * blame must name the field AND every searched text word must visibly sit
 * in the name. One word is not enough («esempio.dan» on «Daniele …» read
 * bare while «esempio» matched only the hidden domain): the row then needs
 * a motive from another field. Digit words belong to the held phone, never
 * to the bare name. A name blame the name cannot show (or a channel-only
 * query, which blames nothing) explains nothing — the row then needs a
 * motive from another field or leaves the box.
 * @param {any} item one `/api/customer-data/customers` item
 * @param {unknown} match the explained fields, if the server sent them
 * @param {unknown} query the typed search text
 */
export function customerNameExplains(item, match, query = '') {
  if (!Array.isArray(match) || !match.includes('name')) return false;
  if (typeof item?.name !== 'string' || item.name === '') return false;
  const { textWords } = splitCustomerNeedle(query);
  if (textWords.length === 0) return false;
  const words = customerTextWords(item.name);
  return textWords.every((word) => customerWordHitIn(words, word));
}

/**
 * backlog:f6b9d189 — whether a customer suggestion stays listed for a
 * query: only when a blamed field is visible — the shown name holds the
 * words, or the anchored email/phone motive can print them. A blame on
 * the company (a field the form never shows) or a blame no motive can
 * print leaves the box, and so does a row an older server matched through
 * an unshown field. A channel-only query keeps its rows: the channel
 * filter already chose them. Pure, so the form and its tests share it.
 * @param {any} item one `/api/customer-data/customers` item
 * @param {unknown} match the explained fields, if the server sent them
 * @param {unknown} query the typed search text
 */
export function customerResultVisible(item, match, query = '') {
  const { textWords, digitWords, digits } = splitCustomerNeedle(query);
  if (textWords.length === 0 && digits === '') return true;
  const blame = Array.isArray(match) ? match : customerLocalBlame(item, query);
  if (!blame.some((field) => field === 'name' || field === 'email' || field === 'phone')) return false;
  if (blame.includes('name') && customerFieldShows(item?.name, textWords, digitWords)) return true;
  if (blame.includes('email') && customerAnchoredEmail(item, textWords, digitWords) !== null) return true;
  if (blame.includes('phone') && customerAnchoredPhone(item, digits) !== null) return true;
  return false;
}

/**
 * backlog:f6b9d189 — the visible reason a customer suggestion is listed
 * when the name itself does not explain it. Without a query it prints the
 * homonym shapes (the partial email, else the phone tail — never the whole
 * address or number). With the typed query it prints the motive anchored
 * on the searched words («mario.anna…@example.it» for «anna»,
 * «tel. …3331…» for «333»), so the correspondence is visible. Null when
 * neither matched field can be shown — the row then leaves the
 * suggestions, never unexplained. `match` is the item's `searchMatch`
 * from the server (or the form-side blame for an older server).
 * @param {any} item one `/api/customer-data/customers` item
 * @param {unknown} match the explained fields, if the server sent them
 * @param {unknown} [query] the typed search text, when the motive must show it
 */
export function customerMatchReason(item, match, query = '') {
  if (!Array.isArray(match)) return null;
  if (String(query ?? '').trim() === '') {
    if (match.includes('email')) {
      const mail = customerHintEmail(item, []);
      if (mail !== null) return mail;
    }
    if (match.includes('phone')) {
      const phone = customerHintPhone(item, []);
      if (phone !== null) return phone;
    }
    return null;
  }
  const { textWords, digitWords, digits } = splitCustomerNeedle(query);
  if (match.includes('email')) {
    const mail = customerAnchoredEmail(item, textWords, digitWords);
    if (mail !== null) return mail;
  }
  if (match.includes('phone')) {
    const phone = customerAnchoredPhone(item, digits);
    if (phone !== null) return phone;
  }
  return null;
}

/**
 * Whether a booking row still moves: only held states (`booked`,
 * `confirmed`) drag. Terminal states never regress — a repeat visit is a
 * new booking, like everywhere else (backlog:3d0fbe7dc8d1). The same rows
 * are the ones «Annulla appuntamento» offers to cancel.
 * @param {any} row
 */
export function isMovableAppointment(row) {
  // A masked «Occupato» row (backlog:9aa5c073) is someone else's private
  // booking: it never moves, opens no edit form and offers no cancellation
  // to this viewer — the server masked it, the grid keeps it still.
  if (row?.masked === true) return false;
  const status = String(row?.status ?? 'booked');
  return status === 'booked' || status === 'confirmed';
}

/**
 * backlog:afa97ffe5a4d — whether the phrase POST met the AI provider
 * failing (production 18/11: 502 LLM_PROVIDER_FAILED), not the pilot
 * refusing: the POST retries once, then the card says the assistant is
 * not answering and offers the manual form. Pure and DOM-free,
 * unit-tested without a browser.
 * @param {unknown} error
 */
export function isProviderFailure(error) {
  const record = error !== null && typeof error === 'object' ? error : {};
  return /** @type {any} */ (record).code === 'LLM_PROVIDER_FAILED';
}

/**
 * backlog:3771ac637027 — whether a phrase refusal blocks the AI for now:
 * 'off' (AI switched off or not configured for the space), 'cap' (the
 * daily AI spend ceiling, 429) or 'down' (the provider failed, even after
 * the retry — the next phrase may still work). All three offer
 * «Compila a mano»; null for any other refusal.
 * @param {unknown} error
 * @returns {'off'|'cap'|'down'|null}
 */
export function aiBlockOf(error) {
  const code = error !== null && typeof error === 'object' ? /** @type {any} */ (error).code : null;
  if (code === 'LLM_SPACE_DISABLED' || code === 'LLM_SECRET_UNAVAILABLE') return 'off';
  if (code === 'LLM_DAILY_CAP_EXCEEDED') return 'cap';
  if (isProviderFailure(error)) return 'down';
  return null;
}

/**
 * backlog:d1e4d90e — resolve a phrase-drafted person against the known team:
 * the model answers a name («Marco»), the search needs booking identities.
 * An exact identity wins; then the visible person name (case-insensitive,
 * without the painted homonym ordinal).
 * backlog:a16726b5ea76 (follow-up, live 18/11: «daniele pelleri»,
 * «Daniele Pelleri» and «daniele pelleri (2)» all answered «… non è nel
 * team» while «khaoss85» worked) — the person holds several identities
 * the roster does not join into one row (same cause as the
 * persona-identificativi family): the match is by visible name, without
 * case and without the « (N)» suffix, and rows showing the same name are
 * searched together. The search stays fail-closed (personFreeSlots offers
 * only steps free under EVERY identity), so a stranger or a homonym never
 * books as the wrong human: proposals spanning several distinct rows are
 * never directly bookable — the operator picks the person in the
 * «Nuovo appuntamento» form (review accordo-muse-review #1047 P1).
 * Strangers stay out — the caller sends them down the «non capisco»
 * path. Only the painted shape is stripped (« (2)»: one space, digits,
 * end); «Marco(2)» or «Marco  (2)» stay part of the searched name.
 * A literal roster name wins before any stripping, so a real
 * «Marco Rossi (2)» is not folded into «Marco Rossi» (review #1017
 * round 1, P2 regression) — but the generic «Membro del team» fallback
 * names nobody (review #1017 round 1, P2).
 * @param {unknown} draftMember @param {unknown} named @param {unknown} members
 * @returns {Array<object>} the matched person rows, in painted order
 */
export function matchDraftMemberRows(draftMember, named, members) {
  if (typeof draftMember !== 'string' || draftMember.trim() === '') return [];
  const rows = personRows(named, [], members);
  const exact = rows.find((row) => row.ids.includes(draftMember));
  if (exact) return [exact];
  const fold = (text) => String(text).trim().toLowerCase();
  const stripOrdinal = (text) => fold(text).replace(/ \(\d+\)$/, '');
  // A row without a person name only lends its painted label when the
  // label is a real signal (slug words like «Marco Rossi»); the generic
  // fallback (with or without a painted ordinal) matches nothing.
  const matchable = (row) => row.name !== null || stripOrdinal(row.label) !== 'membro del team';
  const namesOf = (row) => [row.name, row.label].filter((name) => typeof name === 'string');
  const wanted = fold(draftMember);
  // The raw step reads person names only, never painted labels: a literal
  // roster name («Marco Rossi (2)») still finds its own row before any
  // stripping (review #1017 giro 1, P2 regression).
  const raw = rows.filter((row) => matchable(row)
    && typeof row.name === 'string' && fold(row.name) === wanted);
  if (raw.length >= 1) return raw;
  const stripped = stripOrdinal(draftMember);
  if (stripped === '') return [];
  const byName = rows.filter((row) => matchable(row)
    && namesOf(row).some((name) => stripOrdinal(name) === stripped));
  if (byName.length >= 1) return byName;
  return [];
}

/**
 * backlog:a16726b5ea76 — the booking identities of the rows
 * matchDraftMemberRows finds, without doubles: one human split over
 * several identities searches them all together. The union is for the
 * search only — booking as one of them stays with the operator whenever
 * the rows are several (see the phrase flow and confirmSlot).
 * @param {unknown} draftMember @param {unknown} named @param {unknown} members
 */
export function resolveDraftMemberIds(draftMember, named, members) {
  return [...new Set(matchDraftMemberRows(draftMember, named, members).flatMap((row) => row.ids))];
}

/**
 * backlog:d1e4d90e — keep phrase proposals bookable: begun steps are cut, so
 * a «45 minuti con Marco» search never proposes the past. Out-of-hours steps
 * stay, named below the grid by their honest lines (BO-F6-11 fetta 8, owner
 * 29/10) — only the past is unbookable for everyone.
 * @param {unknown} slots @param {number} [nowMs]
 */
export function filterPhraseProposals(slots, nowMs = Date.now()) {
  if (!Array.isArray(slots)) return [];
  return slots.filter((slot) => {
    const startMs = Date.parse(String(slot?.startsAt ?? ''));
    return Number.isFinite(startMs) && startMs >= nowMs;
  });
}

/**
 * backlog:d1e4d90e — rank phrase proposals so the painted hours win: the
 * night is always free, so the first free steps of the week are night steps
 * and a plain time order fills every proposal with the night. Steps inside
 * the 09:00–18:00 grid come first (in time order), out-of-hours steps after
 * (in time order, for the honest lines below the grid) — never dropped, only
 * ordered, so fetta 8 still names them.
 * @param {unknown} slots
 */
export function rankPhraseProposals(slots) {
  if (!Array.isArray(slots)) return [];
  return [...slots].sort((left, right) => {
    const leftIn = slotInGrid(left?.startsAt, left?.endsAt) ? 0 : 1;
    const rightIn = slotInGrid(right?.startsAt, right?.endsAt) ? 0 : 1;
    if (leftIn !== rightIn) return leftIn - rightIn;
    return String(left?.startsAt ?? '').localeCompare(String(right?.startsAt ?? ''));
  });
}

/**
 * backlog:d1e4d90e — one person's free steps across every booking identity
 * they hold: the server answers per identity, so a step the human holds
 * under one identity looks free under their other one. A step is offered
 * only when every searched identity reports it free — otherwise Conferma
 * would book the same human twice. A searched identity with no answer
 * group proves nothing, so its steps stay unoffered (fail closed). A
 * single searched identity keeps the plain union, exactly as before.
 * The offered step books the drafted identity when the draft named one of
 * the searched identities, else the first searched identity — deterministic,
 * never invented.
 * @param {unknown} groups @param {unknown} searchIds @param {unknown} member
 */
export function personFreeSlots(groups, searchIds, member) {
  const list = Array.isArray(groups) ? groups : [];
  const ids = Array.isArray(searchIds)
    ? searchIds.filter((id) => typeof id === 'string' && id !== '')
    : [];
  const valid = (slot) => slot
    && typeof slot.startsAt === 'string' && slot.startsAt !== ''
    && typeof slot.endsAt === 'string' && slot.endsAt !== '';
  const named = typeof member === 'string' && ids.includes(member) ? member : null;
  if (ids.length <= 1) {
    const kept = [];
    for (const group of list) {
      for (const slot of group?.slots ?? []) {
        if (!slot?.startsAt || !slot?.endsAt) continue;
        kept.push({ startsAt: slot.startsAt, endsAt: slot.endsAt, teamMemberId: group?.teamMemberId ?? member });
      }
    }
    return kept;
  }
  const keyOf = (slot) => `${slot.startsAt} ${slot.endsAt}`;
  let common = null;
  for (const id of ids) {
    const group = list.find((entry) => entry?.teamMemberId === id);
    if (!group) return [];
    const keys = new Set((group.slots ?? []).filter(valid).map(keyOf));
    common = common === null ? keys : new Set([...common].filter((key) => keys.has(key)));
    if (common.size === 0) return [];
  }
  const first = list.find((entry) => entry?.teamMemberId === ids[0]);
  const bookAs = named ?? first?.teamMemberId ?? ids[0];
  const kept = [];
  for (const slot of first?.slots ?? []) {
    if (!valid(slot) || !common.has(keyOf(slot))) continue;
    kept.push({ startsAt: slot.startsAt, endsAt: slot.endsAt, teamMemberId: bookAs });
  }
  return kept;
}

/** Statuses that no longer hold their slot, in the operator's words (C14: never English). */
const STATUS_WORDS = Object.freeze({ cancelled: 'annullato', done: 'svolto', 'no-show': 'non presentato' });

/**
 * backlog:5fbebe8559e9 (C14) — the Italian word of a row status that no
 * longer holds its slot; anything unknown reads «non attivo», never the raw
 * English value.
 * @param {unknown} status
 */
export function statusWord(status) {
  const key = String(status ?? '').trim().toLowerCase();
  return Object.hasOwn(STATUS_WORDS, key) ? STATUS_WORDS[key] : 'non attivo';
}

/**
 * backlog:5fbebe8559e9 — the service name of a booked row: the catalog
 * product name for its listino key when the catalog names it, else the key
 * itself made readable («lezione-prova» → «Lezione prova»), never the raw
 * slug. A row without a key reads «Appuntamento».
 * @param {unknown} serviceKey @param {Map<string, string> | null | undefined} names sku → name
 */
export function serviceLabel(serviceKey, names) {
  const key = typeof serviceKey === 'string' ? serviceKey.trim() : '';
  if (key === '') return 'Appuntamento';
  const named = names instanceof Map ? names.get(key.toLowerCase()) : undefined;
  if (typeof named === 'string' && named !== '') return named;
  const words = key.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words === '' ? 'Appuntamento' : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * backlog:5fbebe8559e9 — a proposal never overlaps a booking the searched
 * person already holds in the painted week. The server answers free steps
 * per identity; this second check runs on the very rows the grid paints, so
 * a ghost can never sit on top of the person's own held block. Cancelled,
 * done and no-show rows free their time. Fail closed: a held row whose time
 * does not parse blocks nothing it cannot prove, a slot that does not parse
 * is dropped.
 * @param {unknown} slots @param {unknown} week team-week answer @param {unknown} searchIds
 */
export function dropHeldOverlaps(slots, week, searchIds) {
  if (!Array.isArray(slots)) return [];
  const ids = new Set(Array.isArray(searchIds) ? searchIds : []);
  /** @type {Array<[number, number]>} */
  const held = [];
  const groups = Array.isArray(/** @type {any} */ (week)?.members) ? /** @type {any} */ (week).members : [];
  for (const group of groups) {
    if (!ids.has(group?.teamMemberId)) continue;
    for (const row of group?.appointments ?? []) {
      const status = String(row?.status ?? 'booked');
      if (status !== 'booked' && status !== 'confirmed') continue;
      const from = Date.parse(String(row?.startsAt ?? ''));
      const to = Date.parse(String(row?.endsAt ?? ''));
      if (Number.isFinite(from) && Number.isFinite(to) && to > from) held.push([from, to]);
    }
  }
  return slots.filter((slot) => {
    const from = Date.parse(String(slot?.startsAt ?? ''));
    const to = Date.parse(String(slot?.endsAt ?? ''));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return false;
    return !held.some(([start, end]) => start < to && from < end);
  });
}

/**
 * Whether a loaded team week lists every searched identity, so the
 * held-overlap guard can read their bookings from it (review #657).
 * @param {any} week @param {Array<string>} searchIds
 */
export function weekCovers(week, searchIds) {
  const groups = Array.isArray(week?.members) ? week.members : null;
  if (!groups || !Array.isArray(searchIds) || searchIds.length === 0) return false;
  const listed = new Set(groups.map((group) => group?.teamMemberId));
  return searchIds.every((id) => listed.has(id));
}

/**
 * Overlap lanes per day column: blocks sharing grid rows split the column
 * width instead of painting over each other. Greedy by start time, keyed by
 * the row objects of this render pass, so every entry carries its lane and
 * the column lane count. Lanes follow the PAINTED quarter-hour rows, not the
 * exact minutes (backlog:5fbebe8559e9, backlog:7587307d5215): a 10:00–10:20
 * booking covers the 10:15 row, so a 10:15–11:00 proposal sits beside it,
 * while 10:00–10:45 and 10:45–11:30 touch without sharing a row and stack
 * in one lane.
 * Events and «✦ Proposta» ghosts share one pass, so a ghost never covers a
 * booking or another ghost.
 * @param {Array<any>} rows
 * @returns {Map<any, {lane: number, lanes: number}>}
 */
export function lanesFor(rows) {
  const ordered = [...rows].sort((a, b) => (
    String(a?.startsAt ?? '').localeCompare(String(b?.startsAt ?? ''))
    || String(a?.endsAt ?? '').localeCompare(String(b?.endsAt ?? ''))
  ));
  /** @type {Array<number>} */
  const laneEnd = [];
  /** @type {Map<any, {lane: number, lanes: number}>} */
  const placed = new Map();
  for (const row of ordered) {
    const painted = gridRowsFor(row?.startsAt, row?.endsAt);
    const startMin = painted.row;
    const endMin = painted.row + painted.span;
    let lane = laneEnd.findIndex((end) => end <= startMin);
    if (lane === -1) {
      lane = laneEnd.length;
      laneEnd.push(endMin);
    } else {
      laneEnd[lane] = endMin;
    }
    placed.set(row, { lane, lanes: 0 });
  }
  const lanes = Math.max(1, laneEnd.length);
  for (const entry of placed.values()) entry.lanes = lanes;
  return placed;
}

/** @param {any} doc @param {string} tag @param {{text?: string, className?: string, attrs?: Record<string,string>}} [options] */
import { el } from './admin-ui.js'; // BO-F6-02: the single component library.

/**
 * @param {{doc: any, mount: any, client: {request: (path: string, options?: any) => Promise<any>}, toast?: (message: string, error?: boolean) => void, storage?: any, now?: () => Date, navigate?: (hash: string) => void}} deps
 */
export function createCalendarioView(deps) {
  const { doc, mount, navigate = () => {} } = deps;
  const { client } = bindAdminMutations(deps.client, deps);
  const storage = deps.storage ?? null;
  const clock = typeof deps.now === 'function' ? deps.now : () => new Date();
  // The phrase read-back pause (BO_PHRASE_PENDING): injectable so tests run
  // the wait loop without real time, like the composer's send wait.
  const wait = typeof deps.wait === 'function' ? deps.wait : unrefWait;
  /** Guards the phrase search and its read-back: a newer search or a route away stops the old one. */
  let phraseSeq = 0;
  let renderToken = 0;
  /**
   * Bumps only when the operator leaves the Calendario (invalidate), never
   * on a week reload: a write in flight survives «Mostra settimana» and
   * still lands its outcome (review #781).
   */
  let viewToken = 0;
  /**
   * backlog:134f3ed7 — the next render() is a fresh entry (first paint or
   * back from another route), so it drops any old panel. Plain re-renders
   * (week reload, search answers, unsaved-work checks) keep the form, the
   * search and the selection.
   */
  let entryFresh = true;
  /** Guards the member-list read, like renderToken guards the week. */
  let memberToken = 0;
  /**
   * The event drag in flight (backlog:3d0fbe7dc8d1): `{ mode, id, startMin,
   * endMin, grabOffset, dayKey, targetDay, targetStart, targetEnd, moved,
   * originCol }`, or null.
   * Shared by every day column: the press starts on one, the release may
   * land on another. A full renderAll mid-drag never happens — the ghost is
   * painted directly — so no token guards it; the commit clears it first.
   */
  let eventDrag = null;
  /** A drag that moved eats the click that follows it: the event keeps its selection. */
  let suppressEventClick = false;
  /** A queued move's week reread that waits for the move in flight (review #811). */
  let rereadAfterMove = false;
  /**
   * Drops a pending read (backlog:607f33ee): the view paints into the
   * shell's shared mount, so a late week response must not repaint a
   * screen the operator already left. The shell calls this on every route
   * that is not Calendario.
   */
  function invalidate() {
    renderToken += 1;
    viewToken += 1;
    phraseSeq += 1;
    // backlog:134f3ed7 — leaving drops the panel on return: the next
    // render() is a fresh entry, never a plain re-render.
    entryFresh = true;
    // The search in flight is dropped with the route (review #664): the
    // card comes back idle, never wedged on «Sto cercando…».
    state.aiLoading = false;
    state.phraseWaiting = false;
    state.phrasePending = null;
    memberToken += 1;
    // A search pending or in flight dies with the route, like the week.
    cancelCustomerSearch();
    // The popover closer never repaints a screen the operator left.
    if (openEventPop === eventPopHandle) openEventPop = null;
    trackRetainedDraft();
  }

  /** Folds the popover's own steps (move form, cancel question) back. */
  function resetPopSteps() {
    state.moveOpen = false;
    state.cancelAsk = false;
    state.cancelNote = '';
    state.cancelReason = '';
    // backlog:573a1e85942f — a folded question forgets its scope pick and any
    // drag still waiting for one: the next series question starts at «solo
    // questo», never on a stale wider scope.
    state.cancelScope = null;
    state.moveScope = null;
    state.pendingDragMove = null;
  }

  /** This view's popover handle, registered while its popover is painted. */
  const eventPopHandle = { close: (/** @type {{restoreFocus?: boolean}} */ options = {}) => closeEventPop(options) };
  /** Painted event blocks by id, so focus returns to the event on close. @type {Map<string, any>} */
  const paintedEvents = new Map();
  /** The painted event popover, or null. @type {any} */
  let paintedPop = null;

  /**
   * Closes the event popover (×, Esc, a click outside). × and Esc put focus
   * back on the event it belonged to; a click outside leaves focus where the
   * operator clicked (a field, a toggle). A view no longer mounted only
   * drops the handle: the shared mount may already hold another screen.
   * @param {{restoreFocus?: boolean}} [options]
   */
  function closeEventPop({ restoreFocus = true } = {}) {
    if (openEventPop === eventPopHandle) openEventPop = null;
    if (state.selectedId === null) return;
    const id = state.selectedId;
    state.selectedId = null;
    resetPopSteps();
    state.moveNote = '';
    if (mount.querySelector('.cal-wrap') === null) return;
    // A light dismissal, never a full repaint (review #773): the click that
    // closes the popover may have just changed another control — the
    // «Nuovo appuntamento» menu it opened — and a repaint would put that
    // control back closed. Only the popover leaves and the block drops its
    // selected mark.
    detachNode(paintedPop);
    paintedPop = null;
    const block = paintedEvents.get(id);
    if (block && typeof block.setAttribute === 'function') {
      const classes = String(block.getAttribute?.('class') ?? '').split(/\s+/).filter((name) => name !== '' && name !== 'cal-selected');
      block.setAttribute('class', classes.join(' '));
      block.setAttribute('aria-pressed', 'false');
    }
    if (restoreFocus && block && typeof block.focus === 'function') block.focus();
  }

  /** True when keyboard focus sits inside the painted event popover. */
  function popHasFocus() {
    let node = doc?.activeElement ?? null;
    while (node) {
      if (node === paintedPop) return true;
      node = node.parentNode ?? null;
    }
    return false;
  }

  /**
   * Retained user text (backlog:49bd3657b0f8): the view keeps what the
   * operator typed in module state across re-renders, so after the shell
   * routes away the DOM check would read a clean page while the draft
   * survives here. Mirror it into the bundle watch: a kept draft defers
   * the reload behind the notice instead of losing the text. Runs on
   * every repaint and on every route away, so the mark always matches
   * the state — set or cleared, never stale. The auto-filled roster
   * (autoTeam) is nobody's text and never counts; only what the operator
   * typed does.
   */
  function trackRetainedDraft() {
    const typedFilter = state.autoTeam === true ? '' : (state.memberFilter ?? '');
    // Verifica 12/11: «Hai del testo non salvato» answered even with
    // nothing typed — the menu default and its price fill the form on
    // their own. Only what the operator typed counts.
    const manualText = [...state.manualTyped]
      .some((name) => String(state.manual?.[name] ?? '') !== '');
    markUnsaved('calendario-draft',
      (state.phrase ?? '') !== ''
      || String(typedFilter) !== ''
      || (state.customerQuery ?? '') !== ''
      || manualText);
  }
  installOutsideCloser(doc);

  const readSpace = () => {
    try {
      const stored = storage !== null ? storage.getItem(ACTIVE_SPACE_KEY) : null;
      return typeof stored === 'string' ? stored : '';
    } catch {
      return '';
    }
  };

  /** The booking buttons of the current paint, by key (cleared on every repaint). */
  /** @type {Map<string, Array<{ button: any, label: string }>>} */
  const bookingButtons = new Map();
  const state = {
    /** @type {string | null} cta-loading: the booking button whose write is in flight */
    bookingBusy: null,
    memberFilter: '',
    /** True while the filter holds the roster auto-fill nobody edited yet:
     * a later roster refusal clears it back to the honest prompt instead of
     * keeping names the space no longer lists. Any keystroke or toggle
     * click is the operator's own choice and clears it. */
    autoTeam: false,
    /** Deselected opaque member ids: their events stay loaded but hidden (C11). @type {Array<string>} */
    hiddenMembers: [],
    /** Organization team (`GET /api/spine/memberships` items), or null when
     * unread or refused: the card then keeps its typed-name fallback. @type {any} */
    members: null,
    /** Connected-calendar state from `GET /api/profile` (the same shape the
     * Profilo screen reads): null while unknown, else {connected}.
     * Only a positive `connected` calendar counts — anything else is the
     * honest "not connected" the week panel links to Profilo for. */
    calendar: null,
    weekKeys: openingWeekKeys(clock()),
    /** Selected event id: a block click opens the detail card (fetta 4). @type {string|null} */
    selectedId: null,
    /** An event another screen asked to open (Oggi «Fonti»): selected once its week loads. @type {string|null} */
    pendingEventId: null,
    /** Its team member: loaded and shown for that selection whatever the filters say (review Muse #792). @type {string|null} */
    pendingEventMember: null,
    /** Booked start the highlight falls back to when the confirm answer carries no id (production bridge). @type {string|null} */
    pendingEventStart: null,
    /** Latest move outcome beside the selected event, Italian (backlog:3d0fbe7dc8d1). */
    moveNote: '',
    /** True while a reschedule write is in flight: no second move meanwhile. */
    moveBusy: false,
    /** backlog:7587307d5215 — the roster read in flight: Team shows its skeleton, never «nessuna persona». */
    membersLoading: false,
    /** backlog:7587307d5215 — the first week read in flight: the grid shows its skeleton. */
    weekLoading: false,
    /** The «Modifica o sposta» form shows in the event popover (Dan 11/11). */
    moveOpen: false,
    /** backlog:5346ab531538 — the popover asks «Annullare l'appuntamento?». */
    cancelAsk: false,
    /** True while the cancellation write is in flight. */
    cancelBusy: false,
    /** The cancellation refusal, in Italian, beside the question. */
    cancelNote: '',
    /** The optional reason the operator typed, kept across repaints. */
    cancelReason: '',
    /** backlog:573a1e85942f — the scope picked for a series cancel, null until a series question paints. */
    cancelScope: null,
    /** backlog:573a1e85942f — the scope picked for a series move, null until a series question paints. */
    moveScope: null,
    /** backlog:573a1e85942f — a series drag waiting for its scope: `{ id, startsAt, endsAt }`, null otherwise. */
    pendingDragMove: null,
    /** backlog:0f2ae629e09b — the recurrence rule the manual form books: null is «Non si ripete». @type {any} */
    manualRecurrence: null,
    /** Slot chosen on the grid by press-and-drag (Google/Apple style): `{key, start, end}` in Rome minutes. @type {any} */
    selection: null,
    /** Resolved customer display names by `resource:id`, null when the profile is unavailable. @type {Record<string, string|null>} */
    profiles: {},
    /** Catalog product names by lowercase listino key; undefined until read, an empty Map when unreadable. @type {Map<string, string> | null | undefined} */
    services: undefined,
    /** Review #805: where the service menu came from — the server's own list ('served'), a served list that failed ('failed'), or the catalog rule ('fallback'). @type {'served' | 'failed' | 'fallback' | null} */
    servicesMode: null,
    /** @type {any} */
    week: null,
    weekError: null,
    unavailable: false,
    /** Free-text phrase, kept in the AI card field across re-renders. */
    phrase: '',
    /** Week proposals from "Trova slot liberi": real free slots, never invented. @type {Array<any>} */
    proposals: [],
    /** The AI search is in flight: the button stays disabled, no jargon. */
    aiLoading: false,
    /** Latest AI card note: zero slots, missing person, confirm outcome. */
    aiNote: '',
    /** The spaces the server said have the AI off: the phrase box stays disabled there only. @type {Set<string>} */
    aiOff: new Set(),
    /** The last phrase refusal blocked the AI ('off', 'cap' or 'down'): the card offers «Compila a mano». @type {'off'|'cap'|'down'|null} */
    aiBlocked: null,
    /** The last phrase answer carried no draft: the card offers «Compila a mano» too. */
    phraseNoDraft: false,
    /** The space the view last rendered for, so a switch drops that space's search. @type {string|null} */
    renderedSpace: null,
    /** The phrase POST was queued and is being read back: the card says «Sto cercando…». */
    phraseWaiting: false,
    /** The queued phrase request still pending after the read-back, the phrase and the space that asked it, for Riprova (never a new POST). @type {{requestId: string, phrase: string, spaceId: string}|null} */
    phrasePending: null,
    /** Live manual form nodes, so a slot Conferma books the claim the operator sees. @type {any} */
    manualNodes: null,
    /** @type {any} */
    draft: null,
    draftNote: '',
    bookingNote: '',
    /** backlog:1e3393038b8b — the panel note is the missing-data note: while true it is recomputed from the live fields on every edit and repaint, never cleared early. */
    bookingNoteMissing: false,
    /** The service field's own refusal, painted under it (BO_APPOINTMENT_SERVICE_REFUSED). */
    serviceError: '',
    /** @type {any} */
    confirmed: null,
    /** Last manual form values, restored on every re-render. @type {any} */
    manual: null,
    /** Verifica 12/11: the manual fields the operator typed in — prefilled values (a menu default, its price, a grid selection) are nobody's unsaved text. @type {Set<string>} */
    manualTyped: new Set(),
    /** The manual form shows once asked for, or once a draft or an edit fills it. */
    manualOpen: false,
    /** The member filter row, painted inside the Team card. @type {any} */
    filterRow: null,
    /** The painted manual form panel, opened in place by the menu voice. @type {any} */
    manualPanel: null,
    /** Draft absorbed into manual on submit. @type {any} */
    draftFill: null,
    /** backlog:913c61ec — the form values the last phrase draft wrote and the ones before it, for «Annulla». @type {{values: Record<string, string>, prior: Record<string, any>}|null} */
    draftWrote: null,
    /** backlog:3aabaea07bfe — what the last phrase draft set for the customer ({id, prior} on a pick, {query} on a prefill), so «Annulla» restores it. @type {any} */
    draftCustomer: null,
    /** Latest phrase input, so the "Crea con l'AI" voice can focus it. @type {any} */
    phraseInput: null,
    /** First manual-form field, so "Compila manualmente" can focus it. @type {any} */
    manualFirst: null,
    /** Manual booking customer picked by name, never typed as id: {resource, id, name} or null. @type {any} */
    customerPick: null,
    /** Live customer search text, kept across re-renders like the other edits. */
    customerQuery: '',
    /** Latest customer search results (`GET /api/customer-data/customers` items). @type {Array<any>} */
    customerItems: [],
    /** Server-side total of the latest search (pages beyond the first may still be unread). @type {number} */
    customerServerTotal: 0,
    /** Customer search failure in the operator's own words, or null. @type {string|null} */
    customerError: null,
    /** The last customer search answer was read in part (complete:false). */
    customerPartial: false,
  };
  /** Guards the customer search, like renderToken guards the week. */
  let customerSeq = 0;
  /**
   * backlog:29bb3f2c0d64 (production 08/11): the customer search fired one
   * request per keystroke; on the small web instance they queued (about 30 s
   * on the first round, then 5 s each, against 0.5 s for one read alone).
   * Typing now waits SEARCH_DEBOUNCE_MS of quiet before one request, and a
   * newer keystroke aborts the request in flight. Injectable for tests
   * (0 searches at once, like before).
   */
  const searchDelayMs = Number.isInteger(deps.searchDelayMs) && deps.searchDelayMs >= 0
    ? deps.searchDelayMs
    : SEARCH_DEBOUNCE_MS;
  /** The pending debounce timer, or null. @type {any} */
  let customerTimer = null;
  /** The controller of the search request in flight, or null. @type {AbortController|null} */
  let customerAbort = null;

  /** Drops the pending and in-flight customer search: no stale answer paints. */
  function cancelCustomerSearch() {
    if (customerTimer !== null) {
      clearTimeout(customerTimer);
      customerTimer = null;
    }
    if (customerAbort !== null) {
      customerAbort.abort();
      customerAbort = null;
    }
    customerSeq += 1;
  }

  /** One keystroke in the customer search: debounce, then one request. @param {string} query */
  function scheduleCustomerSearch(query) {
    cancelCustomerSearch();
    const q = String(query ?? '').trim();
    // A cleared or too-short query answers at once: nothing is read for it.
    if (searchDelayMs === 0 || q.length < 2) {
      void searchCustomers(query);
      return;
    }
    customerTimer = setTimeout(() => {
      customerTimer = null;
      void searchCustomers(query);
    }, searchDelayMs);
  }

  function clear() {
    while (mount.firstChild) mount.removeChild(mount.firstChild);
  }

  /** @param {string} message @param {{retry?: () => void}} [options] */
  function showMessage(message, { retry } = {}) {
    clear();
    const box = el(doc, 'div', { className: 'panel' });
    box.appendChild(el(doc, 'p', { className: 'empty', text: message }));
    if (retry) {
      const button = el(doc, 'button', { className: 'small secondary', text: 'Riprova' });
      button.addEventListener('click', retry);
      box.appendChild(button);
    }
    mount.appendChild(box);
  }

  function shiftWeek(days) {
    const keys = state.weekKeys;
    if (keys.length === 0) return;
    const base = Date.parse(`${keys[0]}T12:00:00Z`);
    if (Number.isNaN(base)) return;
    const next = new Date(base + days * 24 * 3600 * 1000);
    state.weekKeys = romeWeekKeys(next);
    state.week = null;
    // A moved week drops its proposals: ghosts belong to the searched week.
    state.proposals = [];
    state.aiNote = '';
    // The pager moves the window but keeps the named members: reload for
    // them like the "Oggi" button does, so browsing never drops back to the
    // "name someone" prompt mid-week.
    const members = parseMemberFilter(state.memberFilter);
    if (members.length > 0) void loadWeek(members);
    else renderAll();
  }

  /** @param {Array<string>} members */
  async function loadWeek(members) {
    const token = ++renderToken;
    const window = weekWindow(state.weekKeys);
    if (!window) {
      state.weekError = 'Settimana non valida.';
      return;
    }
    // backlog:7587307d5215: the first read paints the skeleton at once,
    // never an empty week that reads as «no appointments».
    state.weekLoading = true;
    if (!state.week && mount.querySelector('.cal-wrap') !== null) renderAll();
    try {
      // One row per person, every identity of each listed person: the roster
      // may name sibling subjects after the filter was set (or the filter
      // names a subset), and the merged row must show the whole person's
      // week — never the filter subset only. The typed filter stays
      // untouched: only the request widens to the listed rows' subjects.
      const listedIds = personRows(members, [], state.members)
        .filter((row) => row.listed)
        .flatMap((row) => row.ids);
      const expanded = [...members, ...listedIds.filter((id) => !members.includes(id))];
      // An event Oggi asked for loads with its member even when the typed
      // filter or the roster leaves them out (review Muse #792).
      if (state.pendingEventMember !== null && !expanded.includes(state.pendingEventMember)) expanded.push(state.pendingEventMember);
      const week = await client.request(
        `/api/appointments/team-week?teamMemberIds=${encodeURIComponent(expanded.join(','))}`
        + `&from=${encodeURIComponent(window.from)}&to=${encodeURIComponent(window.to)}`,
      );
      if (token !== renderToken) return;
      state.week = week;
      // backlog:134f3ed7 (review Muse #1001 P1) — the confirmed row rides
      // the fresh week only while the booking handshake is still open
      // (pendingEventId set): a reload that does not carry the just-booked
      // id yet (read lag) still paints its block, and the handshake below
      // selects it. Once the post-booking reload settles, the server week
      // is authoritative: carrying state.confirmed on every loadWeek would
      // resurrect a cancelled or moved booking as a highlighted phantom.
      if (state.pendingEventId !== null) carryBookedRow();
      state.weekError = null;
      state.unavailable = false;
      // backlog:bd5e84545021: the event Oggi asked for opens its detail
      // card as soon as its week is in; one try, a stale id selects nothing.
      if (state.pendingEventId !== null) {
        state.selectedId = state.pendingEventId;
        state.pendingEventId = null;
        state.pendingEventMember = null;
        // backlog:134f3ed7 (review Muse #1001 P1) — the first reload after
        // the booking reconciles the optimistic row: the server week owns
        // the id from here, so the confirmed copy retires instead of riding
        // every later reload as a phantom.
        state.confirmed = null;
        const asked = selectedRow();
        if (asked === null) state.selectedId = null;
        // The explicit request beats a retained «hide this person»
        // (review Muse #792): the asked event's member shows again.
        else state.hiddenMembers = state.hiddenMembers.filter((id) => id !== String(asked.teamMemberId ?? ''));
      }
      // backlog:134f3ed7 (seguito 18/11) — the confirm answer carried no id
      // (production bridge): the highlight falls back to the booked time and
      // person. The local copy rides until the server week carries a row
      // with the same time, which the highlight then adopts by id. A
      // cancelled server row with the same time retires everything: the
      // server stays authoritative, like the id handshake above.
      else if (state.pendingEventStart !== null && state.pendingEventMember !== null) {
        carryBookedRow();
        const match = pendingTimeRow();
        if (match !== null && typeof match.id === 'string' && match.id !== '') {
          state.selectedId = match.id;
          state.pendingEventStart = null;
          state.pendingEventMember = null;
          state.confirmed = null;
          state.hiddenMembers = state.hiddenMembers.filter((id) => id !== String(match.teamMemberId ?? ''));
        } else if (match === null && cancelledTimeRow()) {
          state.pendingEventStart = null;
          state.pendingEventMember = null;
          state.confirmed = null;
          state.selectedId = null;
        }
      }
      // A reloaded week drops deselections nobody named anymore: toggling a
      // ghost would filter nothing and confuse the next render. A hidden
      // sibling of a listed person stays hidden with its row — pruning to
      // the raw filter would resurrect half a hidden person. A selection
      // whose member stays hidden loses its detail card with the reload.
      state.hiddenMembers = state.hiddenMembers.filter((id) => expanded.includes(id));
      if (state.selectedId !== null) {
        const reselected = selectedRow();
        if (reselected && state.hiddenMembers.includes(String(reselected.teamMemberId ?? ''))) state.selectedId = null;
      }
    } catch (error) {
      if (token !== renderToken) return;
      if (error?.code === 'NOT_FOUND' || error?.status === 404) {
        state.unavailable = true;
        state.week = null;
        state.weekError = null;
      } else {
        state.weekError = humanReadError(error, {
          failed: 'La settimana non si è potuta leggere. Riprova più tardi.',
        });
      }
    }
    state.weekLoading = false;
    // Same mount guard as the roster and profile reads below: a late week
    // answer never paints over another screen sharing the mount
    // (backlog:607f33ee).
    if (mount.querySelector('.cal-wrap') !== null) {
      renderAll();
      void loadWeekLabels(token);
    }
  }

  /**
   * backlog:5fbebe8559e9 — the names a block title needs: the catalog
   * service names (read once per view) and the customer name of every linked
   * row in the loaded week (one read-only profile per customer, cached by
   * key, capped). One repaint when they settle, only while this week is
   * still the painted one; until then the block paints the readable key.
   * @param {number} token
   */
  async function loadWeekLabels(token) {
    const pending = [];
    if (state.services === undefined) {
      state.services = null;
      pending.push(ensureServices());
    }
    let reads = 0;
    for (const group of state.week?.members ?? []) {
      for (const row of group?.appointments ?? []) {
        const linked = subjectKeyOf(row);
        if (!linked || linked.key in state.profiles || reads >= WEEK_PROFILE_READS) continue;
        reads += 1;
        state.profiles[linked.key] = null;
        pending.push(fetchSubjectName(linked));
      }
    }
    if (pending.length === 0) return;
    await Promise.all(pending);
    if (token !== renderToken) return;
    if (mount.querySelector('.cal-wrap') !== null) renderAll();
  }

  /** The catalog read in flight, shared so a booking and the week labels read it once. @type {Promise<void>|null} */
  let servicesRead = null;
  /**
   * The catalog names a booking needs to turn a typed product name into its
   * listino key (review #657: a Conferma racing the first catalog read sent
   * the raw name and was refused). Resolves at once once the catalog is read.
   */
  function ensureServices() {
    // Review #805 giro 4 P1: a failed served list is never cached (state
    // holds no Map for it), so the next submit re-reads instead of
    // short-circuiting on the failure until reload or space switch.
    if (state.services instanceof Map && state.servicesMode !== 'failed') return Promise.resolve();
    if (servicesRead === null) {
      servicesRead = loadServices().finally(() => { servicesRead = null; });
    }
    return servicesRead;
  }

  /**
   * Review #805: with a served list the booking names one of its services;
   * an empty service (the worker would pick a default) or a failed list
   * books nothing.
   * @param {unknown} serviceKey
   */
  function servicesBlockBooking(serviceKey) {
    if (state.servicesMode === 'failed') return true;
    if (state.servicesMode !== 'served') return false;
    const key = typeof serviceKey === 'string' ? serviceKey : '';
    return !(Array.isArray(state.catalogServices) && state.catalogServices.some((entry) => entry.key === key));
  }

  /** Catalog product names for the block titles; fail-soft to the readable key. */
  async function loadServices() {
    // Review #805 giro 2: the list belongs to the space it was asked in; a
    // space switch while it loads reads its own (render resets the cache).
    const askedSpace = readSpace();
    /** @type {Map<string, string>} */
    const names = new Map();
    /** @type {Array<{key: string, name: string, priceCents: number, currency: string}>} */
    let bookable = [];
    // P1 11/11: the menu is the server's own bookable list when it serves
    // one (the pilot), so a Conferma never sends a key the worker refuses.
    // Review #805: a served list is the whole truth — its names alone map a
    // typed service and title the week, and a served list that failed (or
    // is empty) blocks the service field instead of reopening free text.
    // The catalog is read only when no list is served (review #805 P3).
    /** @type {'served' | 'failed' | 'fallback'} */
    let mode = 'fallback';
    try {
      const read = await readBookingServicesDetailed(client);
      bookable = [...read.services];
      if (read.served) {
        mode = read.failed ? 'failed' : 'served';
        if (read.failed) {
          console.warn(
            'bo-calendario services unreadable:',
            read.error instanceof Error ? read.error.name : (read.error?.code ?? 'unknown'),
            `status=${typeof read.error?.status === 'number' ? read.error.status : 'none'}`,
            `spaceId=${askedSpace}`,
          );
        }
      } else {
        // The framework on its own: catalog product names title the week.
        for (const product of Array.isArray(read.catalog?.products) ? read.catalog.products : []) {
          const sku = typeof product?.sku === 'string' ? product.sku.trim().toLowerCase() : '';
          const name = typeof product?.name === 'string' ? product.name.trim() : '';
          if (sku !== '' && name !== '' && !names.has(sku)) names.set(sku, name);
        }
      }
      for (const entry of bookable) names.set(entry.key, entry.name);
    } catch (error) {
      bookable = [];
      // No served list and no catalog in this project (or a stale bundle):
      // the readable key stays. Anything else is logged without the message.
      if (!isNotComposedFailure(error) && !isUnsupportedContractFailure(error)) {
        console.warn(
          'bo-calendario catalog unreadable:',
          error instanceof Error ? error.name : (error?.code ?? 'unknown'),
          `spaceId=${askedSpace}`,
        );
      }
    }
    if (readSpace() !== askedSpace) return;
    // Review #805 giro 4 P1: a failed served list is not cached as an
    // (empty) Map — state.services stays unset, so the next submit retries
    // the read (see ensureServices) instead of blocking until reload.
    state.services = mode === 'failed' ? undefined : names;
    state.catalogServices = bookable;
    state.servicesMode = mode;
    // The service menu paints from this read: repaint once it settles while
    // the calendar is still mounted (same guard as the roster read).
    if (mount.querySelector('.cal-wrap') !== null) renderAll();
  }


  /**
   * The organization team behind the Team card (specs/calendario.md C10):
   * one toggle row per member with its Italian role, only when the server
   * names a list. Any refusal — forbidden, uncomposed spine, network fault —
   * keeps `members` null, so the card falls back to its opaque named
   * toggles: no error where the week should be, no invented roster, and the
   * same fallback the Spazi e accessi screen states in words. A late answer
   * repaints only while the calendar is still mounted (same guard as the
   * profile read below).
   */
  /**
   * The connected-calendar state behind the week (backlog:0533362e8efe):
   * the same `GET /api/profile` answer the Profilo screen reads, reduced
   * to the calendar connector. Only status `connected` counts — a revoked,
   * error or missing calendar is "not connected", and an unreadable profile
   * stays unknown (null): the week keeps its old behavior instead of
   * crying wolf about a link the operator may already have.
   */
  async function loadCalendar() {
    try {
      const answer = await readCachedProfile(client);
      const items = answer?.connections?.available === true && Array.isArray(answer.connections.items)
        ? answer.connections.items
        : null;
      const calendar = Array.isArray(items)
        ? items.find((entry) => entry && entry.connector === 'calendar')
        : null;
      // Only the connector status travels: the account is the Profilo
      // screen's own line, and this panel never prints provider data.
      state.calendar = items === null ? null : { connected: calendar?.status === 'connected' };
    } catch {
      state.calendar = null;
    }
    if (mount.querySelector('.cal-wrap') !== null) renderAll();
  }

  async function loadMembers() {
    const token = ++memberToken;
    state.membersLoading = true;
    try {
      const answer = await client.request('/api/spine/memberships');
      if (token !== memberToken) return;
      state.membersLoading = false;
      state.members = Array.isArray(answer?.items) ? answer.items : [];
      // The roster is the team: with nobody named yet, list the whole
      // space and load its week at once — no typing (backlog:0533362e8efe).
      // A named filter is the operator's own choice and is never overwritten.
      const subjects = state.members
        .filter((member) => member && typeof member.subject === 'string' && member.subject !== '')
        .map((member) => member.subject);
      if (!state.autoTeam && parseMemberFilter(state.memberFilter).length === 0 && subjects.length > 0) {
        state.memberFilter = [...new Set(subjects)].join(', ');
        state.autoTeam = true;
        if (mount.querySelector('.cal-wrap') !== null) renderAll();
        void loadWeek([...new Set(subjects)]);
        return;
      }
    } catch (error) {
      if (token !== memberToken) return;
      state.membersLoading = false;
      // Fail-soft UI, but a failure nobody can diagnose blocks review
      // (AGENTS.md): record the sanitized cause with the active space —
      // never the message or personal data, like the profile read below.
      // A refused list (403) or an uncomposed spine (404) is an expected
      // absence, not a fault: silent.
      const refused = error?.code === 'SPINE_MEMBERSHIP_FORBIDDEN' || error?.status === 403;
      if (!refused && !isNotComposedFailure(error) && !isUnsupportedContractFailure(error)) {
        console.warn(
          'bo-calendario members unreadable:',
          error instanceof Error ? error.name : (error?.code ?? 'unknown'),
          `spaceId=${readSpace()}`,
        );
      }
      // A failed reload repaints too: without it the card would keep
      // showing the previous roster and its Italian roles instead of
      // falling back to the named toggles (same mount guard as
      // the success path, so a late answer never paints over another
      // screen sharing the mount). An auto-filled roster is not the
      // operator's choice: it clears back to the honest prompt, while a
      // typed filter stays — the operator named those people themselves.
      state.members = null;
      if (state.autoTeam) {
        state.memberFilter = '';
        state.autoTeam = false;
      }
      if (mount.querySelector('.cal-wrap') !== null) renderAll();
      return;
    }
    if (mount.querySelector('.cal-wrap') !== null) renderAll();
  }

  /** The selected row, when it is still in the loaded week. */
  function selectedRow() {
    if (state.selectedId === null || !state.week) return null;
    for (const group of state.week?.members ?? []) {
      for (const row of group?.appointments ?? []) {
        if (row && String(row.id ?? '') === state.selectedId && !isCancelledRow(row)) {
          return { ...row, teamMemberId: group.teamMemberId };
        }
      }
    }
    return null;
  }

  /**
   * backlog:134f3ed7 (seguito 18/11) — the non-cancelled row with the
   * just-booked time and person, for confirms whose answer carries no id
   * (production bridge). Only the grid highlight and the reload handshake
   * read it — never the detail selection, so no popover opens uninvited.
   */
  function pendingTimeRow() {
    if (state.pendingEventStart === null || state.pendingEventMember === null || !state.week) return null;
    for (const group of state.week?.members ?? []) {
      if (group?.teamMemberId !== state.pendingEventMember) continue;
      for (const row of group?.appointments ?? []) {
        if (isCancelledRow(row)) continue;
        if (String(row?.startsAt ?? '') === state.pendingEventStart) {
          return { ...row, teamMemberId: group.teamMemberId };
        }
      }
    }
    return null;
  }

  /** A cancelled server row with the just-booked time and person: the booking is gone, so the fallback retires. */
  function cancelledTimeRow() {
    if (state.pendingEventStart === null || state.pendingEventMember === null || !state.week) return false;
    for (const group of state.week?.members ?? []) {
      if (group?.teamMemberId !== state.pendingEventMember) continue;
      for (const row of group?.appointments ?? []) {
        if (!isCancelledRow(row)) continue;
        if (String(row?.startsAt ?? '') === state.pendingEventStart) return true;
      }
    }
    return false;
  }

  /**
   * backlog:739c0c81f55c — the field the operator is typing in, before a
   * repaint replaces it. Late reads (roster, week, labels, profile) repaint
   * the whole view, and a replaced node loses focus and caret: the next
   * keystrokes landed on the page and the phrase looked wiped (production
   * 08/11). Every typed control carries a `name`, so the new node is found
   * by it. Null when focus is outside the view or on a non-text control.
   */
  function focusedField() {
    const active = doc?.activeElement ?? null;
    if (!active || typeof mount.contains !== 'function' || !mount.contains(active)) return null;
    const tag = String(active.tagName ?? '').toLowerCase();
    if (tag !== 'textarea' && tag !== 'input' && tag !== 'select') return null;
    const name = typeof active.getAttribute === 'function' ? active.getAttribute('name') : null;
    if (typeof name !== 'string' || name === '' || !/^[A-Za-z0-9_-]+$/.test(name)) return null;
    let start = null;
    let end = null;
    let direction = null;
    try {
      // Some input types (date, number) have no text selection: null, or a
      // throw on older engines — focus is restored either way.
      start = typeof active.selectionStart === 'number' ? active.selectionStart : null;
      end = typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
      direction = typeof active.selectionDirection === 'string' ? active.selectionDirection : null;
    } catch {
      start = null;
      end = null;
    }
    return { tag, name, start, end, direction };
  }

  /**
   * Puts focus and caret back on the repainted field the operator was
   * typing in. The value itself already survives through state (every
   * typed field writes it on input). A field the repaint dropped, or one
   * now disabled, stays unfocused.
   * @param {{tag: string, name: string, start: number|null, end: number|null, direction: string|null} | null} kept
   */
  function restoreField(kept) {
    if (kept === null) return;
    const node = mount.querySelector(`${kept.tag}[name="${kept.name}"]`);
    if (!node || typeof node.focus !== 'function') return;
    if (node.disabled === true || (typeof node.getAttribute === 'function' && node.getAttribute('disabled') !== null)) return;
    node.focus();
    if (kept.start === null || kept.end === null) return;
    const length = String(node.value ?? '').length;
    const start = Math.min(kept.start, length);
    const end = Math.min(kept.end, length);
    try {
      if (typeof node.setSelectionRange === 'function') node.setSelectionRange(start, end, kept.direction ?? undefined);
      else {
        node.selectionStart = start;
        node.selectionEnd = end;
      }
    } catch {
      // A control without a text selection keeps the focus only.
    }
  }

  function renderAll() {
    const kept = focusedField();
    // A late repaint (customer name, week) must not drop the operator out
    // of the popover: Esc and Tab keep working where they were.
    const keepPop = paintedPop !== null && popHasFocus();
    renderView();
    restoreField(kept);
    if (keepPop && kept === null && paintedPop && typeof paintedPop.focus === 'function') paintedPop.focus();
  }

  function renderView() {
    bookingButtons.clear();
    clear();
    const wrap = el(doc, 'div', { className: 'cal-wrap' });
    wrap.appendChild(renderHeader());
    if (state.unavailable) {
      const box = el(doc, 'div', { className: 'panel' });
      box.appendChild(el(doc, 'p', {
        className: 'empty',
        text: 'Il calendario non è composto in questo spazio: nessun pacchetto appointments, nessuna settimana da mostrare.',
      }));
      wrap.appendChild(box);
      mount.appendChild(wrap);
      trackRetainedDraft();
      return;
    }
    // Supervisor design pass: the prototype's two columns — a 300 px rail
    // (phrase, team, manual form when asked, online booking) beside the
    // grid. The selected block's detail is a popover over the grid (Dan
    // 11/11), no longer a rail card.
    const layout = el(doc, 'div', { className: 'cal-layout' });
    const rail = el(doc, 'div', { className: 'cal-rail' });
    const main = el(doc, 'div', { className: 'cal-main' });
    paintedEvents.clear();
    paintedPop = null;
    const selected = selectedRow();
    if (!selected) {
      state.selectedId = null;
      resetPopSteps();
    }
    rail.appendChild(renderAi());
    rail.appendChild(renderTeam());
    rail.appendChild(renderBooking());
    main.appendChild(renderWeek());
    // Dan 11/11: the event detail opens beside the event, like Google
    // Calendar and Outlook — never only in the rail, which keeps the
    // phrase, the team and the forms.
    if (selected) {
      paintedPop = renderEventPopover(selected);
      main.appendChild(paintedPop);
      openEventPop = eventPopHandle;
    } else if (openEventPop === eventPopHandle) {
      openEventPop = null;
    }
    let pop = null;
    // backlog:6e6750ff8163 — the «Nuovo appuntamento» form lives in one
    // place only: this popover over the grid. A slot picked on the grid
    // seats it beside the pick; «Compila manualmente», «+ Prenota», «Compila
    // a mano» and a phrase draft open it at the top of the grid. The rail
    // never holds a second copy. × or Esc closes it and empties it.
    const formOpen = Boolean(state.selection || state.manualOpen || state.draftFill);
    // Painted closed too (hidden), like the prototype: a phrase draft or a
    // proposal Conferma always reads one live form — never a second copy.
    const formPop = el(doc, 'div', {
      className: `cal-pop cal-form-pop${formOpen ? '' : ' hidden'}`,
      attrs: { role: 'dialog', 'aria-label': 'Nuovo appuntamento', 'data-role': 'manual-pop', 'data-anchor': state.selection ? 'slot' : 'grid' },
    });
    if (!formOpen) formPop.setAttribute('hidden', '');
    const close = el(doc, 'button', { className: 'cal-pop-close', text: '×', attrs: { type: 'button', 'aria-label': 'Chiudi', 'data-action': 'manual-close' } });
    close.addEventListener('click', () => closeManual());
    formPop.appendChild(close);
    formPop.appendChild(renderManual());
    formPop.addEventListener?.('keydown', (event) => { if (event?.key === 'Escape' || event?.key === 'Esc') closeManual(); });
    main.appendChild(formPop);
    if (formOpen) pop = formPop;
    layout.appendChild(rail);
    layout.appendChild(main);
    wrap.appendChild(layout);
    mount.appendChild(wrap);
    if (pop) placePopover(main, pop);
    if (paintedPop) placeEventPopover(main, paintedPop, selected);
    trackRetainedDraft();
  }

  /** Seats the event popover beside its event: right, or left without room, always on screen. */
  function placeEventPopover(main, pop, row) {
    const anchor = paintedEvents.get(String(row?.id ?? ''));
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function' || typeof main.getBoundingClientRect !== 'function') return;
    const view = doc?.defaultView ?? null;
    const viewportWidth = Number(view?.innerWidth) || Number(doc?.documentElement?.clientWidth) || 0;
    const viewportHeight = Number(view?.innerHeight) || Number(doc?.documentElement?.clientHeight) || 0;
    if (viewportWidth <= 0 || viewportHeight <= 0) return;
    const size = typeof pop.getBoundingClientRect === 'function' ? pop.getBoundingClientRect() : null;
    const placed = eventPopoverPlacement({
      anchor: anchor.getBoundingClientRect(),
      box: main.getBoundingClientRect(),
      width: Number(size?.width) || 340,
      height: Number(size?.height) || 280,
      viewportWidth,
      viewportHeight,
    });
    pop.setAttribute('style', `left: ${placed.left}px; top: ${placed.top}px`);
    pop.setAttribute('data-side', placed.side);
  }

  /** Seats the popover beside the pick: right of it, or left on the last columns. */
  function placePopover(main, pop) {
    if (!pop || typeof main.getBoundingClientRect !== 'function') return;
    const view = doc?.defaultView ?? null;
    const viewportWidth = Number(view?.innerWidth) || Number(doc?.documentElement?.clientWidth) || 0;
    const viewportHeight = Number(view?.innerHeight) || Number(doc?.documentElement?.clientHeight) || 0;
    const box = main.getBoundingClientRect();
    const size = typeof pop.getBoundingClientRect === 'function' ? pop.getBoundingClientRect() : null;
    const width = Number(size?.width) || 340;
    const height = Number(size?.height) || 420;
    const draft = main.querySelector?.('[data-role="slot-pick"]');
    const pick = draft?.getAttribute('hidden') === null ? draft : null;
    if (!pick && (viewportWidth <= 0 || viewportHeight <= 0)) return;
    // backlog:3582d91635cb: the form never leaves the screen — beside the
    // picked slot, or at the top right of the grid, then clamped to the
    // viewport with its live height.
    if (pick && typeof pick.getBoundingClientRect === 'function') {
      const at = pick.getBoundingClientRect();
      if (viewportWidth <= 0 || viewportHeight <= 0) {
        const right = at.right - box.left + 12;
        const left = right + width > box.width ? Math.max(0, at.left - box.left - width - 12) : right;
        pop.setAttribute('style', `left: ${Math.round(left)}px; top: ${Math.round(Math.max(0, at.top - box.top))}px`);
        return;
      }
      const placed = eventPopoverPlacement({ anchor: at, box, width, height, viewportWidth, viewportHeight });
      pop.setAttribute('style', `left: ${placed.left}px; top: ${placed.top}px`);
      return;
    }
    const margin = 8;
    const topVp = Math.min(Math.max(box.top + 12, margin), Math.max(margin, viewportHeight - margin - height));
    const leftVp = Math.min(Math.max(box.right - 12 - width, margin), Math.max(margin, viewportWidth - margin - width));
    pop.setAttribute('style', `left: ${Math.round(leftVp - box.left)}px; top: ${Math.round(topVp - box.top)}px`);
  }

  /**
   * BO-F6-11 fetta 2 (specs/calendario.md C3): the "Nuovo appuntamento" menu.
   * The dropdown mechanics reuse the shared shell pattern (the same classes
   * as the clienti menus, no new CSS): a relative wrap, an absolutely
   * positioned menu, `hidden` to close. Every voice carries only system
   * classes through `el` normalization; subtitles reuse `ui-hint`.
   */
  function renderNewMenu() {
    const wrap = el(doc, 'div', { className: 'bo-clienti-menuwrap' });
    const toggle = uiButton(doc, {
      variant: 'cta',
      small: true,
      label: 'Nuovo appuntamento ▾',
      attrs: { type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false' },
    });
    const menu = el(doc, 'div', { className: 'bo-clienti-menu ui-add-menu hidden' });
    menu.setAttribute('role', 'menu');
    /** @type {{ wrap: any, close: () => void }} */
    const handle = { wrap, close: () => {} };
    const close = () => {
      menu.classList.toggle('hidden', true);
      toggle.setAttribute('aria-expanded', 'false');
      if (openMenu === handle) openMenu = null;
    };
    handle.close = close;
    const open = () => {
      if (openMenu && openMenu !== handle) openMenu.close();
      menu.classList.toggle('hidden', false);
      toggle.setAttribute('aria-expanded', 'true');
      openMenu = handle;
    };
    toggle.addEventListener('click', () => {
      if (menu.classList.contains('hidden')) open();
      else close();
    });
    wrap.addEventListener('keydown', (event) => {
      if (event?.key === 'Escape' || event?.key === 'Esc') {
        close();
        if (typeof toggle.focus === 'function') toggle.focus();
      }
    });
    const voices = [
      {
        title: "Crea con l'AI",
        sub: "Trovo gli slot liberi e invio l'invito",
        focus: () => state.phraseInput,
      },
      {
        title: 'Compila manualmente',
        sub: 'Giorno, ora, cliente e partecipanti',
        focus: () => {
          // backlog:6e6750ff8163: the voice opens the form popover over the
          // grid — never a scroll down to a rail card — with focus on the
          // customer field. An open event popover gives way: one at a time.
          state.manualOpen = true;
          state.selectedId = null;
          ensureManualDefaults();
          renderAll();
          return state.manualFirst;
        },
      },
    ];
    for (const voice of voices) {
      const item = uiAddOption(doc, { kind: voice.title === 'Compila manualmente' ? 'manual' : 'ai',
        title: voice.title, line: voice.sub });
      item.addEventListener('click', () => {
        close();
        const target = voice.focus();
        if (target && typeof target.focus === 'function') target.focus();
        // The phrase field sits in the rail and may be off screen; the form
        // opens where the operator looks, so it never scrolls the page.
        if (voice.title !== 'Compila manualmente' && target && typeof target.scrollIntoView === 'function') target.scrollIntoView();
      });
      menu.appendChild(item);
    }
    wrap.appendChild(toggle);
    wrap.appendChild(menu);
    return wrap;
  }

  function renderHeader() {
    const head = el(doc, 'div', { className: 'panel-heading cal-page-head' });
    const titleBox = el(doc, 'div');
    // BO-F6-11 fetta 2 (specs/calendario.md C1): fixed page chrome — the
    // eyebrow and title never carry data. The lede stays because the
    // bo:shots probe reads the pinned week from it (`.cal-wrap .lede`).
    // Fetta 4 (backlog:c51dca86dc66): the label names the painted work week
    // (Mon..Fri, plus today on the weekend), not the loaded seven days.
    titleBox.appendChild(el(doc, 'p', { className: 'eyebrow', text: 'Calendario condiviso' }));
    titleBox.appendChild(el(doc, 'h2', { className: 'cal-page-title', text: 'Agenda del team' }));
    const label = weekLabel(displayKeys(state.weekKeys, clock()));
    if (label) titleBox.appendChild(el(doc, 'p', { className: 'lede', text: `La settimana del team · ${label}` }));
    head.appendChild(titleBox);
    const nav = el(doc, 'div', { className: 'actions' });
    // BO-F6-11 fetta 2 (C2): ‹ interval › Oggi Nuovo-appuntamento, in order.
    const prev = el(doc, 'button', {
      className: 'secondary small',
      text: '‹',
      attrs: { type: 'button', 'aria-label': 'Settimana prima', title: 'Settimana prima' },
    });
    prev.addEventListener('click', () => shiftWeek(-7));
    const interval = el(doc, 'span', { attrs: { 'data-role': 'week-interval' }, text: label ?? '' });
    const next = el(doc, 'button', {
      className: 'secondary small',
      text: '›',
      attrs: { type: 'button', 'aria-label': 'Settimana dopo', title: 'Settimana dopo' },
    });
    next.addEventListener('click', () => shiftWeek(7));
    const today = el(doc, 'button', { className: 'secondary small', text: 'Oggi', attrs: { type: 'button' } });
    today.addEventListener('click', () => {
      state.weekKeys = openingWeekKeys(clock());
      state.week = null;
      state.proposals = [];
      state.aiNote = '';
      const members = parseMemberFilter(state.memberFilter);
      if (members.length > 0) void loadWeek(members);
      else renderAll();
    });
    nav.appendChild(prev);
    nav.appendChild(interval);
    nav.appendChild(next);
    nav.appendChild(today);
    nav.appendChild(renderNewMenu());
    head.appendChild(nav);
    // The team comes from the space roster when it is known
    // (backlog:0533362e8efe): no text field, the toggles below are the
    // team. The typed filter stays only while the roster is unread —
    // the fallback that keeps the week reachable when the list refuses.
    const filterRow = el(doc, 'div', { className: 'cal-filter' });
    if (state.members === null) {
      const input = el(doc, 'input', { attrs: { type: 'text', name: 'members', placeholder: 'Persone del team: marco, sara' } });
      input.value = state.memberFilter;
      input.addEventListener('input', () => {
        state.memberFilter = String(input.value ?? '');
        state.autoTeam = false;
      });
      const show = el(doc, 'button', { className: 'primary small', text: 'Mostra settimana' });
      show.addEventListener('click', () => {
        state.memberFilter = String(input.value ?? '');
        state.autoTeam = false;
        const members = parseMemberFilter(state.memberFilter);
        if (members.length === 0) {
          state.week = null;
          state.weekError = 'Indica almeno una persona del team: la settimana di nessuno resterebbe vuota.';
          renderAll();
          return;
        }
        void loadWeek(members);
      });
      filterRow.appendChild(input);
      filterRow.appendChild(show);
    }
    state.filterRow = filterRow;
    const box = el(doc, 'div');
    box.appendChild(head);
    return box;
  }

  /**
   * Group the loaded week rows by Rome day key, in week order: always the
   * Mon..Fri work days, plus a weekend day when the loaded week holds a
   * booking there (backlog:f9cf5e4616c2 — a Saturday appointment Oggi
   * lists must read in the team week on the same day, never vanish with
   * the weekend). Cancelled rows hold no day, like in the grid below.
   */
  function weekColumns() {
    /** Rome days holding a non-cancelled loaded booking. */
    const held = new Set();
    for (const group of state.week?.members ?? []) {
      for (const row of group?.appointments ?? []) {
        if (isCancelledRow(row)) continue;
        const day = romeDayKey(row?.startsAt);
        if (day !== null) held.add(day);
      }
    }
    const painted = [...displayKeys(state.weekKeys, clock())];
    for (const key of state.weekKeys ?? []) {
      if (!painted.includes(key) && held.has(key)) painted.push(key);
    }
    /** @type {Map<string, Array<any>>} */
    const byDay = new Map(painted.map((key) => [key, []]));
    const hidden = new Set(state.hiddenMembers);
    for (const group of state.week?.members ?? []) {
      // C11: a deselected member's events stay loaded but paint nothing —
      // reselecting shows them again with no reload.
      if (hidden.has(group?.teamMemberId)) continue;
      for (const row of group?.appointments ?? []) {
        // backlog:5346ab531538: a cancelled booking leaves the grid, like
        // Google Calendar; the customer's history still lists it.
        if (isCancelledRow(row)) continue;
        const key = romeDayKey(row.startsAt);
        if (key !== null && byDay.has(key)) byDay.get(key).push({ ...row, teamMemberId: group.teamMemberId });
      }
    }
    for (const rows of byDay.values()) {
      rows.sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt)));
    }
    return [...byDay.entries()];
  }

  /**
   * backlog:df55cf25 (specs/calendario.md C10, C11): the Team card — one
   * toggle row per PERSON, never a technical id. Each row paints the person
   * name (displayName, mailbox, or the operator's own typed words), tinted
   * and initialled to match its grid blocks, with the mailbox or the access
   * kind in piccolo underneath like Spazi e accessi. No role chip: the E2E
   * takes the «Proprietario» chip out of the card (roles live on in Spazi e
   * accessi). A click on a listed person hides all of their identities'
   * blocks (C11) with no reload; a click on a roster person nobody named yet
   * lists all of their subjects and loads their week instead of typing
   * blind. Hiding the selected block's member closes the detail card, since
   * its selection border is gone. Every row is a button, so the raw-control
   * walk stays green.
   */
  function renderTeam() {
    const panel = el(doc, 'div', { className: 'panel cal-team' });
    panel.appendChild(el(doc, 'h2', { text: 'Team' }));
    if (state.filterRow) panel.appendChild(state.filterRow);
    const named = parseMemberFilter(state.memberFilter);
    const rows = personRows(named, state.hiddenMembers, state.members);
    if (rows.length === 0 && state.membersLoading) {
      // backlog:7587307d5215: the roster is on its way — placeholders, one
      // status line, never the empty state.
      panel.setAttribute('aria-busy', 'true');
      panel.appendChild(el(doc, 'p', { className: 'sr-only', attrs: { role: 'status' }, text: 'Carico il team…' }));
      for (const width of ['70%', '55%', '62%']) {
        const line = el(doc, 'div', { className: 'cal-team-skeleton', attrs: { 'data-role': 'team-skeleton' } });
        line.appendChild(uiSkeleton(doc, { width, block: true }));
        panel.appendChild(line);
      }
      return panel;
    }
    if (rows.length === 0) {
      panel.appendChild(el(doc, 'p', {
        className: 'empty',
        text: state.members === null
          ? 'Nomina le persone del team sopra: qui compaiono come interruttori per filtrare la settimana.'
          : 'Nello spazio non risulta ancora nessuna persona: quando il titolare invita il team, la settimana si riempie da sé.',
      }));
      return panel;
    }
    // backlog:6563edf41aab: the same duplicate warning Spazi e accessi
    // paints, from the same roster rows through the same hints — «Daniele
    // Pelleri (1)» and «daniele pelleri (2)» stay two toggles until the
    // pilot merges them, but never again without an explanation.
    for (const hint of duplicateTeamHints(buildTeamRows(Array.isArray(state.members) ? state.members : []))) {
      panel.appendChild(el(doc, 'p', { className: 'bo-muted cal-team-duplicate', text: `Possibile doppione: ${hint.text}` }));
    }
    for (const row of rows) {
      const toggle = el(doc, 'button', {
        className: 'secondary small',
        attrs: {
          type: 'button',
          'aria-pressed': row.active ? 'true' : 'false',
          title: row.listed
            ? (row.active ? `Nascondi ${row.label} dalla settimana` : `Mostra ${row.label} nella settimana`)
            : `Mostra ${row.label} nella settimana`,
        },
      });
      const box = el(doc, 'span', { className: `cal-m${row.color}`, attrs: { 'aria-hidden': 'true' }, text: row.active ? '✓' : '' });
      toggle.appendChild(box);
      toggle.appendChild(el(doc, 'span', { className: `cal-m${row.color}`, attrs: { 'aria-hidden': 'true' }, text: row.initials }));
      // backlog:c0b718741f0f — the name with its small sub-line (mailbox or
      // access kind, like Spazi e accessi) underneath, never a role chip.
      const names = el(doc, 'span', { className: 'cal-team-names' });
      names.appendChild(el(doc, 'span', { text: row.label }));
      if (row.sub !== null && row.sub !== undefined) {
        names.appendChild(el(doc, 'div', {
          className: 'bo-spazi-status',
          attrs: row.sub === row.email ? { title: row.email } : {},
          text: row.sub,
        }));
      }
      toggle.appendChild(names);
      toggle.addEventListener('click', () => {
        // A toggle click is the operator's own choice: the roster auto-fill
        // no longer owns the filter from here on.
        state.autoTeam = false;
        const current = parseMemberFilter(state.memberFilter);
        if (!row.listed) {
          // A roster person nobody named yet: list all of their subjects and
          // load their week, like «Mostra settimana» does for typed names.
          // Only a fully-unlisted row takes this path — a listed row (even
          // partially listed) hides or shows with no reload below.
          state.memberFilter = [...current, ...row.ids.filter((id) => !current.includes(id))].join(', ');
          state.hiddenMembers = state.hiddenMembers.filter((id) => !row.ids.includes(id));
          const next = parseMemberFilter(state.memberFilter);
          if (next.length > 0) void loadWeek(next);
          else renderAll();
          return;
        }
        const hidden = new Set(state.hiddenMembers);
        if (row.active) {
          for (const id of row.ids) hidden.add(id);
          // A hidden selection has no visible border: close its detail card.
          const selected = selectedRow();
          if (selected && row.ids.includes(String(selected.teamMemberId ?? ''))) state.selectedId = null;
        } else {
          for (const id of row.ids) hidden.delete(id);
        }
        state.hiddenMembers = [...hidden];
        renderAll();
      });
      panel.appendChild(toggle);
    }
    return panel;
  }

  /**
   * BO-F6-11 fetta 7 (specs/calendario.md C12): the «Prenotazione online»
   * card — the prototype's title and fixed line, nothing else invented. The
   * package books from an online link token (`bookFromLink`) but nothing
   * issues or publishes `accordo.dev/p/<slug>` to /bo, and the space id is
   * opaque: so no URL is guessed and no `Copia` paints with nothing to copy
   * (a fake copy button would be a control without a function). When a link
   * source exists the card will show the link beside a `Copia` button; until
   * then the honest Italian line below states it. Every booking made from a
   * link lands on the customer card through the booking's subject, like the
   * manual form's bookings do.
   */
  function renderBooking() {
    const panel = el(doc, 'div', { className: 'panel cal-booking' });
    panel.appendChild(el(doc, 'h2', { text: 'Prenotazione online' }));
    panel.appendChild(el(doc, 'p', {
      text: 'I clienti vedono solo gli slot liberi del team. Ogni prenotazione finisce nella loro scheda.',
    }));
    panel.appendChild(el(doc, 'p', {
      className: 'empty',
      text: 'Il link pubblico non è configurato per questo spazio.',
    }));
    return panel;
  }

  /**
   * BO-F6-11 fetta 4 (specs/calendario.md C13–C16): the prototype time grid —
   * an 09:00–18:00 hour gutter beside five work-day columns, event blocks on
   * their Rome quarter-hour rows, the red now-line on the current day. Empty
   * days paint their empty timeline, never a message. DOM order interleaves
   * each day head with its column, so the narrow-screen stack (heads above
   * their day, hours hidden) needs no extra markup.
   */
  /**
   * The connect notice (backlog:0533362e8efe): with no calendar connected
   * the page says so in plain words and points at Profilo — the only place
   * a connection is made — instead of leaving an empty week. It paints
   * above the grid whenever the profile positively reports no connection;
   * an unreadable profile stays silent (unknown is not "not connected").
   */
  function renderConnectNotice() {
    if (state.calendar === null || state.calendar.connected) return null;
    const notice = el(doc, 'div', { className: 'notice' });
    notice.appendChild(el(doc, 'p', {
      text: 'Il calendario di Google non è collegato: la settimana mostra solo gli appuntamenti presi qui. Collegalo dal Profilo per vedere anche quelli del calendario.',
    }));
    const go = uiButton(doc, {
      variant: 'secondary', small: true, label: 'Vai al Profilo',
      attrs: { type: 'button' },
    });
    go.addEventListener('click', () => navigate('#/profilo'));
    notice.appendChild(go);
    return notice;
  }

  /** «HH:MM» for minutes after midnight. */
  function minutesLabel(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }

  /** The quarter-hour row under a pointer, as Rome minutes clamped to the grid body. */
  function minuteAt(col, event) {
    const rect = typeof col.getBoundingClientRect === 'function' ? col.getBoundingClientRect() : null;
    if (!rect || !(rect.height > 0)) return null;
    const fraction = Math.min(Math.max((Number(event.clientY) - rect.top) / rect.height, 0), 0.9999);
    return GRID_START_MINUTES + Math.floor(fraction * GRID_ROWS) * GRID_ROW_MINUTES;
  }

  /**
   * The rows a span of Rome minutes covers, as a grid-row value: whole rows
   * only, so a 20 or 50 minute booking still paints a valid span (review #834).
   */
  function rowsOf(start, end) {
    const first = Math.floor((start - GRID_START_MINUTES) / GRID_ROW_MINUTES);
    const last = Math.ceil((end - GRID_START_MINUTES) / GRID_ROW_MINUTES);
    return `${first + 1} / span ${Math.max(1, last - first)}`;
  }

  /** A pick spans at least half an hour from its first row (a plain click). */
  function pickEnd(anchor, current) {
    return Math.min(Math.max(Math.max(anchor, current) + GRID_ROW_MINUTES, Math.min(anchor, current) + GRID_SLOT_MINUTES), GRID_END_MINUTES);
  }

  /**
   * backlog:134f3ed7 + backlog:8f10bea47ac8 — every opening of the manual
   * form proposes a day and a time: the picked slot where one was clicked,
   * else today at its first slot after now, else tomorrow 09:30–10:00 Rome
   * (defaultManualSlot). A real free-slot read needs the person, still
   * unnamed at this point, so the default is a proposal the operator
   * confirms or moves — never an empty form that books a midnight.
   */
  function ensureManualDefaults() {
    const manual = { ...(state.manual ?? {}) };
    if ((manual.date ?? '') !== '' || (manual.start ?? '') !== '' || (manual.end ?? '') !== '') return;
    const slot = defaultManualSlot(clock().getTime());
    if (!slot) return;
    state.manual = { ...manual, ...slot };
  }

  /** Opens the manual form for a slot chosen on the grid. */
  function openSlot(key, start, end) {
    state.selection = { key, start, end };
    state.selectedId = null;
    state.manual = { ...(state.manual ?? {}), date: key, start: minutesLabel(start), end: minutesLabel(end) };
    state.manualOpen = true;
    renderAll();
    state.manualFirst?.focus?.();
  }

  /**
   * «+ Prenota» on a compact empty day (phone, backlog:5fbebe8559e9): the
   * manual form opens on that day, with the time left to the operator —
   * never an invented hour.
   * @param {string} key
   */
  function bookDay(key) {
    state.selection = null;
    state.selectedId = null;
    // Review #646 P1: the day is the only thing «+ Prenota» chooses. Times
    // from an earlier slot or phrase draft are dropped (never booked on the
    // wrong hour), and a pending phrase draft keeps only its person, service
    // and note — its own day and time would overwrite the tapped day.
    const pending = state.draftFill;
    state.draftFill = null;
    const kept = { ...(state.manual ?? {}) };
    if (pending) {
      if (typeof pending.teamMemberId === 'string' && pending.teamMemberId !== '') kept.teamMemberId = pending.teamMemberId;
      if (typeof pending.serviceKey === 'string' && pending.serviceKey !== '') kept.serviceKey = pending.serviceKey;
      if (typeof pending.notes === 'string' && pending.notes !== '') kept.notes = pending.notes;
    }
    state.manual = { ...kept, date: key, start: '', end: '' };
    state.manualOpen = true;
    renderAll();
    state.manualFirst?.focus?.();
  }

  /**
   * backlog:6e6750ff8163 + backlog:134f3ed7 — × or Esc on the «Nuovo
   * appuntamento» form: it closes AND drops the typed values — never the
   * old slot, customer or price left behind. The next opening proposes a
   * day and a time (today when a slot is still ahead, else tomorrow
   * 09:30–10:00) instead of an empty form. Focus
   * goes back to the «Nuovo appuntamento» button.
   */
  function closeManual() {
    if (!state.selection && !state.manualOpen && !state.draftFill) return;
    cancelCustomerSearch();
    state.selection = null;
    state.manualOpen = false;
    state.manual = null;
    state.manualRecurrence = null;
    // backlog:134f3ed7 (review giro 1 P2) — like markBooked(): the typed
    // marks go with the values, or the next opening reads the proposed
    // date as «written» and raises a false unsaved-text warning.
    state.manualTyped.clear();
    state.draftFill = null;
    state.draftWrote = null;
    state.customerPick = null;
    state.customerQuery = '';
    state.customerItems = [];
    state.customerError = null;
    state.customerPartial = false;
    state.bookingNote = '';
    state.bookingNoteMissing = false;
    state.serviceError = '';
    state.confirmed = null;
    renderAll();
    const toggle = mount.querySelector('button[aria-haspopup="true"]');
    if (toggle && typeof toggle.focus === 'function') toggle.focus();
  }

  /**
   * Press-and-drag on a day column: the live block follows the pointer in
   * half hours; release opens the form. Presses on an event, a ghost or the
   * pick itself keep their own click.
   * @param {any} col @param {string} key
   */
  function bindSlotDrag(col, key) {
    if (typeof col.addEventListener !== 'function') return;
    let drag = null;
    const paint = () => {
      if (!drag) return;
      const start = Math.min(drag.anchor, drag.current);
      const end = pickEnd(drag.anchor, drag.current);
      drag.node.setAttribute('style', `grid-row: ${rowsOf(start, end)}; grid-column: 1 / -1`);
      drag.node.textContent = `${minutesLabel(start)}–${minutesLabel(end)}`;
    };
    col.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (eventDrag) return;
      // One move at a time (review #757): while a reschedule is in flight
      // no second drag starts; a press on an event names the wait in
      // Italian instead of dropping the move silently.
      if (state.moveBusy) {
        const busyBlock = (event.target ?? null)?.closest?.('.cal-event') ?? null;
        if (busyBlock !== null) {
          event.preventDefault?.();
          sayMove(String(busyBlock.getAttribute?.('data-event-id') ?? ''), 'C’è già uno spostamento in corso: attendi un attimo e riprova.', true);
          if (mount.querySelector('.cal-wrap') !== null) renderAll();
        }
        return;
      }
      // A press on a movable event starts an event drag (backlog:3d0fbe7dc8d1),
      // never a slot pick: the body moves the block, the bottom edge
      // stretches it. Presses on ghosts, the pick or the add-slot button keep
      // their own click, like before.
      const target = event.target ?? null;
      const resizeHandle = target?.closest?.('[data-role="event-resize"]') ?? null;
      // The handle is a span inside the event button and carries no id: the
      // row lookup always resolves the enclosing .cal-event (review #757:
      // the handle alone left findWeekRow(null) and no resize ever started).
      const eventBlock = target?.closest?.('.cal-event') ?? null;
      const row = eventBlock !== null ? findWeekRow(eventBlock.getAttribute?.('data-event-id')) : null;
      if (row !== null && isMovableAppointment(row)) {
        const startMin = romeMinutes(row.startsAt);
        const endMin = romeMinutes(row.endsAt);
        if (startMin === null || endMin === null || endMin <= startMin) return;
        event.preventDefault?.();
        const pressMinute = minuteAt(col, event);
        eventDrag = {
          mode: resizeHandle !== null ? 'resize' : 'move',
          id: String(row.id ?? ''),
          row,
          startMin,
          endMin,
          // Where inside the event the press landed (review #757): the move
          // keeps this offset, so grabbing mid-event never shifts the start
          // by the grab distance on release.
          grabOffset: pressMinute === null ? 0 : pressMinute - startMin,
          dayKey: key,
          targetDay: key,
          targetStart: startMin,
          targetEnd: endMin,
          moved: false,
          // The column the press started on (review #757): a resize ghost
          // always paints here, never on the hovered column.
          originCol: col,
        };
        hookDocDragEnd();
        return;
      }
      if (eventBlock !== null) return;
      if (target?.closest?.('.bo-add-button, .cal-pick')) return;
      const minute = minuteAt(col, event);
      if (minute === null) return;
      event.preventDefault?.();
      const node = el(doc, 'div', { className: 'cal-pick is-dragging', attrs: { 'aria-hidden': 'true' } });
      col.appendChild(node);
      drag = { anchor: minute, current: minute, node };
      col.setPointerCapture?.(event.pointerId);
      paint();
    });
    col.addEventListener('pointermove', (event) => {
      if (eventDrag) {
        const minute = minuteAt(col, event);
        if (minute === null) return;
        retargetEventDrag(key, minute, col);
        return;
      }
      if (!drag) return;
      const minute = minuteAt(col, event);
      if (minute === null || minute === drag.current) return;
      drag.current = minute;
      paint();
    });
    col.addEventListener('pointerup', () => {
      if (eventDrag) {
        void commitEventDrag();
        return;
      }
      if (!drag) return;
      const start = Math.min(drag.anchor, drag.current);
      const end = pickEnd(drag.anchor, drag.current);
      drag = null;
      openSlot(key, start, end);
    });
    col.addEventListener('pointercancel', () => {
      if (eventDrag) {
        abortEventDrag();
        return;
      }
      drag?.node?.remove?.(); drag = null;
    });
  }

  /**
   * The booking row behind a dragged event (backlog:3d0fbe7dc8d1): the live
   * week row by id, so the commit moves the row the grid painted. Unknown
   * ids fail closed (null): a ghost button never starts a write.
   * @param {unknown} id
   */
  function findWeekRow(id) {
    const wanted = String(id ?? '');
    if (wanted === '') return null;
    for (const group of state.week?.members ?? []) {
      for (const row of group?.appointments ?? []) {
        if (String(row?.id ?? '') === wanted) return row;
      }
    }
    return null;
  }

  /**
   * Detach a node on the real DOM and on the test double: `remove()` exists
   * only on the real one, the double detaches through its parent.
   * @param {any} node
   */
  function detachNode(node) {
    if (!node) return;
    try {
      if (typeof node.remove === 'function') {
        node.remove();
        return;
      }
    } catch { /* fall through to the parent detach */ }
    try {
      node.parentNode?.removeChild?.(node);
    } catch { /* a detached ghost is already gone */ }
  }

  /**
   * A release outside every day column still ends the drag
   * (backlog:3d0fbe7dc8d1): the columns own the commit, the document only
   * guarantees the drag cannot stick with its ghost on screen. Installed
   * once per view; the fake test document has no listeners and is skipped.
   */
  let docDragHooked = false;
  /**
   * An interrupted drag (backlog:667f1f1c review P1): a resize stretches
   * the origin block live, so aborting must repaint — otherwise the mutated
   * inline grid-row stays painted on rows the booking no longer covers.
   */
  function abortEventDrag() {
    const aborted = eventDrag;
    eventDrag = null;
    detachNode(mount.querySelector('.cal-drag-ghost'));
    if (aborted?.mode === 'resize' && aborted.moved === true && mount.querySelector('.cal-wrap') !== null) renderAll();
  }
  function hookDocDragEnd() {
    if (docDragHooked || typeof doc?.addEventListener !== 'function') return;
    docDragHooked = true;
    doc.addEventListener('pointerup', () => { if (eventDrag) void commitEventDrag(); });
    doc.addEventListener('pointercancel', () => {
      if (!eventDrag) return;
      abortEventDrag();
    });
  }

  /**
   * Follow the pointer across columns while an event drag is in flight
   * (backlog:3d0fbe7dc8d1): a move keeps its duration and takes the hovered
   * day and hour, a resize keeps its start and day and takes the hovered
   * end on the same column. Both
   * stay inside the painted 09:00–18:00 hours in quarter-hour steps; the ghost
   * paints the target range on the hovered column, except a resize ghost,
   * which stays on the origin column (review #757).
   * @param {string} dayKey @param {number} minute @param {any} col
   */
  function retargetEventDrag(dayKey, minute, col) {
    const drag = eventDrag;
    if (!drag) return;
    const durationMin = Math.max(GRID_ROW_MINUTES, Math.round((Date.parse(drag.row.endsAt) - Date.parse(drag.row.startsAt)) / 60000));
    if (drag.mode === 'resize') {
      // The stretch stays on the origin day (review #757): sideways motion
      // into another column is ignored, so preview and commit agree.
      if (dayKey !== drag.dayKey) return;
      // backlog:7587307d5215: the bottom edge snaps to the quarter hour.
      const end = Math.min(Math.max(minute + GRID_ROW_MINUTES, drag.startMin + GRID_ROW_MINUTES), GRID_END_MINUTES);
      if (end === drag.targetEnd) return;
      drag.targetDay = drag.dayKey;
      drag.targetStart = drag.startMin;
      drag.targetEnd = end;
    } else {
      const latest = GRID_END_MINUTES - durationMin;
      // backlog:7587307d5215: the moved start snaps to the quarter hour,
      // whatever minute the booking started on; the duration stays whole.
      const snapped = Math.round((minute - (drag.grabOffset ?? 0)) / GRID_ROW_MINUTES) * GRID_ROW_MINUTES;
      const start = Math.min(
        Math.max(snapped, GRID_START_MINUTES),
        Math.max(GRID_START_MINUTES, latest),
      );
      if (start === drag.targetStart && dayKey === drag.targetDay) return;
      drag.targetDay = dayKey;
      drag.targetStart = start;
      drag.targetEnd = start + durationMin;
    }
    drag.moved = drag.targetDay !== drag.dayKey || drag.targetStart !== drag.startMin || drag.targetEnd !== drag.endMin;
    if (drag.mode === 'resize') {
      // backlog:667f1f1c: a stretch pulls the block itself, never a second
      // block under the preview — the origin node takes the target range
      // live, time label included (review P2), so the operator never aims
      // blind. Compact blocks (<45 min) rewrite their single line with the
      // live interval, which only they render (giro 3 P1).
      const origin = paintedEvents.get(String(drag.row?.id ?? ''));
      if (origin && typeof origin.setAttribute === 'function') {
        const current = String(origin.getAttribute?.('style') ?? '');
        const column = current.match(/grid-column:[^;]+;?/);
        origin.setAttribute('style', `grid-row: ${rowsOf(drag.targetStart, drag.targetEnd)}; ${column ? column[0] : ''}`.trim());
        const timeLabel = origin.querySelector?.('.cal-time') ?? null;
        if (timeLabel) timeLabel.textContent = `${minutesLabel(drag.targetStart)}–${minutesLabel(drag.targetEnd)}`;
        const compactLabel = origin.querySelector?.('.cal-compact') ?? null;
        if (compactLabel) compactLabel.textContent = `${titleOf(drag.row)}, ${minutesLabel(drag.targetStart)}–${minutesLabel(drag.targetEnd)}`;
      }
      return;
    }
    detachNode(mount.querySelector('.cal-drag-ghost'));
    const ghost = el(doc, 'div', {
      className: 'cal-pick is-dragging cal-drag-ghost',
      attrs: {
        'aria-hidden': 'true',
        style: `grid-row: ${rowsOf(drag.targetStart, drag.targetEnd)}; grid-column: 1 / -1`,
      },
      text: `${minutesLabel(drag.targetStart)}–${minutesLabel(drag.targetEnd)}`,
    });
    // A move ghost paints on the hovered column.
    col.appendChild(ghost);
  }

  /**
   * Release an event drag (backlog:3d0fbe7dc8d1): a press without movement
   * stays a click and selects the event; a moved block asks the server for
   * the new slot. The grid paints the new time at once (optimistic) and the
   * week reload confirms it; a refusal restores the old instants on the same
   * row and names the cause in Italian beside the event.
   */
  async function commitEventDrag() {
    const drag = eventDrag;
    eventDrag = null;
    detachNode(mount.querySelector('.cal-drag-ghost'));
    if (!drag || !drag.moved) return;
    // A second move while a reschedule is in flight is never dropped
    // silently (review #757): no suppress flag, an Italian note, the grid
    // repaints while the first request runs.
    if (state.moveBusy) {
      sayMove(String(drag.row?.id ?? ''), 'C’è già uno spostamento in corso: attendi un attimo e riprova.', true);
      if (mount.querySelector('.cal-wrap') !== null) renderAll();
      return;
    }
    suppressEventClick = true;
    const durationMs = Date.parse(drag.row.endsAt) - Date.parse(drag.row.startsAt);
    const startIso = romeWallToIso(drag.targetDay, Math.floor(drag.targetStart / 60), drag.targetStart % 60);
    if (startIso === null) {
      suppressEventClick = false;
      return;
    }
    const endIso = drag.mode === 'resize'
      ? romeWallToIso(drag.targetDay, Math.floor(drag.targetEnd / 60), drag.targetEnd % 60)
      : new Date(Date.parse(startIso) + durationMs).toISOString();
    if (endIso === null || Date.parse(endIso) <= Date.parse(startIso)) {
      suppressEventClick = false;
      return;
    }
    // backlog:573a1e85942f — a series occurrence never moves on drop alone:
    // the drop waits in the move form, where the operator picks the scope.
    // A single row keeps the old direct move.
    if (drag.row?.seriesKey) {
      suppressEventClick = true;
      resetPopSteps();
      state.selectedId = String(drag.row.id ?? '');
      state.moveOpen = true;
      state.cancelAsk = false;
      state.moveNote = '';
      state.pendingDragMove = { id: drag.row.id, startsAt: startIso, endsAt: endIso };
      renderAll();
      return;
    }
    await commitEventMove(drag.row, startIso, endIso, { fromDrag: true });
  }

  /**
   * The outcome of a move, where the operator looks (backlog:a332dcd070ca):
   * inside the event popover when it is open on that booking, else a toast
   * — a drag never opens the popover by itself, so its refusal must not
   * hide in a popover nobody sees. Nothing is said without a toast handle.
   * @param {string} id @param {string} text @param {boolean} error
   */
  function sayMove(id, text, error) {
    if (state.selectedId !== null && state.selectedId === id) {
      state.moveNote = text;
      return;
    }
    if (typeof deps.toast === 'function' && text !== '') deps.toast(text, error);
  }

  /**
   * Move one booking through the reschedule route (backlog:3d0fbe7dc8d1).
   * A drag (backlog:a332dcd070ca) leaves the selection as it was: the
   * popover opens only on a click, never by itself after a drop — refused
   * or not. The «Sposta» form inside the popover keeps its own selection.
   * On the shared /bo the move rides the worker queue: a move still queued
   * (`BO_CRM_PENDING`) stays where the operator dropped it and the week is
   * read again shortly, never reverted as if refused.
   * @param {any} row @param {string} startsAt @param {string} endsAt
   * @param {{fromDrag?: boolean, scope?: string}} [options]
   */
  async function commitEventMove(row, startsAt, endsAt, { fromDrag = false, scope = null } = {}) {
    // The generation this write started from (review #757): a route away
    // during the request invalidates the view, and the late answer must not
    // repaint the calendar over the next screen nor start another week load.
    // The busy flag still clears in the finally below.
    const token = renderToken;
    // A form submit racing a drag's request names the wait in Italian
    // instead of dropping silently (review #757).
    const id = String(row?.id ?? '');
    if (state.moveBusy) {
      sayMove(id, 'C’è già uno spostamento in corso: attendi un attimo e riprova.', true);
      if (mount.querySelector('.cal-wrap') !== null) renderAll();
      return;
    }
    const before = { startsAt: row.startsAt, endsAt: row.endsAt };
    if (!fromDrag) {
      // The «Sposta» form: its popover stays on this booking, folded
      // (move form and cancel question) when the booking changed.
      if (state.selectedId !== id) resetPopSteps();
      state.selectedId = id !== '' ? id : null;
    }
    if (before.startsAt === startsAt && before.endsAt === endsAt) {
      state.moveNote = '';
      renderAll();
      return;
    }
    // backlog:667f1f1c: a stretch keeps its start and changes its end —
    // compared by value (review P2): the same instant in a different ISO
    // spelling is still the same start. Computed before the write so the
    // queued outcome names it too.
    const sameStart = Date.parse(before.startsAt) === Date.parse(startsAt);
    const isStretch = sameStart && Date.parse(before.endsAt) !== Date.parse(endsAt);
    state.moveBusy = true;
    row.startsAt = startsAt;
    row.endsAt = endsAt;
    state.moveNote = '';
    renderAll();
    let ok = false;
    let queued = false;
    /** @type {{text: string, error: boolean} | null} */
    let outcome = null;
    try {
      const body = row.id !== undefined && row.id !== null && String(row.id) !== ''
        ? { id: row.id, startsAt, endsAt }
        : { sourceKey: row.sourceKey, startsAt, endsAt };
      // backlog:573a1e85942f — the scope rides only for a series occurrence.
      if (scope !== null) {
        body.scope = scope;
        const spaceId = readSpace();
        if (spaceId !== '') body.spaceId = spaceId;
      }
      const answer = await client.request('/api/appointments/reschedule', { method: 'POST', body });
      const moved = answer?.appointment ?? null;
      if (moved && typeof moved === 'object') {
        if (typeof moved.startsAt === 'string') row.startsAt = moved.startsAt;
        if (typeof moved.endsAt === 'string') row.endsAt = moved.endsAt;
      }
      const day = romeDayKey(row.startsAt);
      state.moveOpen = false;
      // backlog:573a1e85942f — a confirmed move answers any drag that waited
      // for its scope; a refused one keeps the drop so the operator retries.
      state.pendingDragMove = null;
      // backlog:7587307d5215: the day and the date, like a person says it —
      // «Spostato a martedì 10 novembre, 10:30–11:15.».
      // backlog:667f1f1c: a stretch keeps its start and changes its end —
      // the toast names it, «Allungato a …», never «Spostato».
      const date = day !== null ? `${dayName(day).toLowerCase()} ${romeLongDay(`${day}T12:00:00Z`) ?? ''}, ` : '';
      outcome = isStretch
        ? { text: `Allungato a ${date}${romeTime(row.startsAt) ?? ''}–${romeTime(row.endsAt) ?? ''}.`, error: false }
        : { text: `Spostato a ${date}${romeTime(row.startsAt) ?? ''}–${romeTime(row.endsAt) ?? ''}.`, error: false };
      if (scope !== null && (answer?.pushError != null || answer?.push?.status === 'conflict')) {
        outcome = { text: 'Serie spostata in Accordo. Controlla lo spostamento su Google Calendar.', error: true };
      }
      ok = true;
    } catch (error) {
      if (error?.code === 'BO_CRM_PENDING') {
        // Still queued on the worker: the drop stands where the operator
        // put it until the week read says otherwise. A stretch says so
        // (review P2), never «Spostamento».
        queued = true;
        outcome = isStretch
          ? { text: 'Allungamento in coda: lo confermo appena è registrato.', error: false }
          : { text: 'Spostamento in coda: lo confermo appena è registrato.', error: false };
      } else {
        row.startsAt = before.startsAt;
        row.endsAt = before.endsAt;
        outcome = {
          text: calendarRefusalText(error)
            ?? humanWriteError(error, {
              failed: 'Non sono riuscito a spostare l’appuntamento: è rimasto dov’era. Riprova.',
              notComposed: 'Il calendario non è composto in questo spazio.',
            }),
          error: true,
        };
      }
    } finally {
      state.moveBusy = false;
    }
    if (token !== renderToken) return;
    if (outcome !== null) sayMove(id, outcome.text, outcome.error);
    renderAll();
    const members = parseMemberFilter(state.memberFilter);
    // A queued reread deferred while this move was in flight (review #811):
    // the week read happens now, after this move's own outcome.
    const deferred = rereadAfterMove;
    rereadAfterMove = false;
    if ((ok || deferred) && members.length > 0) void loadWeek(members);
    if (queued && members.length > 0) {
      await wait(QUEUED_MOVE_REREAD_MS);
      if (token !== renderToken) return;
      // Review #811 (Muse P2): a reread never lands in the middle of another
      // move — it would repaint the server week over that move's optimistic
      // block and turn its outcome into a stale answer nobody hears. While a
      // move is in flight the reread waits for it and runs at its end.
      if (state.moveBusy) {
        rereadAfterMove = true;
        return;
      }
      void loadWeek(members);
    }
  }

  function renderWeek() {
    const panel = el(doc, 'div', { className: 'panel cal-week' });
    panel.appendChild(el(doc, 'h2', { text: 'Settimana del team' }));
    const notice = renderConnectNotice();
    if (notice) panel.appendChild(notice);
    if (state.weekError) {
      panel.appendChild(el(doc, 'p', { className: 'empty', text: state.weekError }));
      return panel;
    }
    // backlog:7587307d5215: while the first week (or the roster that names
    // it) is read, the grid shows a skeleton — never an empty week.
    const loadingWeek = !state.week && (state.weekLoading || state.membersLoading);
    if (!state.week) {
      // backlog:29bb3f2c0d64: with nobody to show (a space with no people
      // yet, or no names while the roster is unread) the week still paints
      // its empty grid, like the prototype, with one honest line above it —
      // never a bare message where the calendar should be. Nothing is read
      // for nobody: the grid is empty because no week was asked.
      // A known roster with people means their week is on its way (the
      // roster auto-fills the team): no line, the grid fills when it lands.
      const roster = Array.isArray(state.members) ? personRows([], [], state.members) : null;
      const line = roster === null
        ? 'Scegli le persone del team e premi «Mostra settimana»: niente settimana senza nomi, mai quella di tutti.'
        : (roster.length === 0
          ? 'Nello spazio non c’è ancora nessuna persona: la settimana resta vuota finché il titolare non invita il team.'
          : '');
      if (line !== '' && !loadingWeek) panel.appendChild(el(doc, 'p', { className: 'empty cal-week-empty', text: line }));
    }
    if (loadingWeek) {
      panel.setAttribute('aria-busy', 'true');
      panel.appendChild(el(doc, 'p', { className: 'sr-only', attrs: { role: 'status' }, text: 'Carico la settimana…' }));
    }
    const grid = el(doc, 'div', { className: loadingWeek ? 'cal-grid is-loading' : 'cal-grid' });
    grid.appendChild(el(doc, 'div', { className: 'cal-corner', attrs: { 'aria-hidden': 'true' } }));
    for (let hour = GRID_START_MINUTES / 60; hour <= GRID_END_MINUTES / 60; hour += 1) {
      const label = el(doc, 'div', {
        className: 'cal-hour',
        attrs: { 'aria-hidden': 'true', style: `grid-row: ${(hour - 9) * 2 + 2} / span 2` },
        text: `${String(hour).padStart(2, '0')}:00`,
      });
      grid.appendChild(label);
    }
    // Today in Rome, once per render: heads and the now-line share it.
    const now = clock();
    const nowMin = romeMinutes(now);
    const columns = weekColumns();
    /** Rome days holding any loaded booking, hidden people included. */
    const heldDays = new Set();
    for (const group of state.week?.members ?? []) {
      for (const row of group?.appointments ?? []) {
        if (isCancelledRow(row)) continue;
        const day = romeDayKey(row?.startsAt);
        if (day !== null) heldDays.add(day);
      }
    }
    columns.forEach(([key, rows], dayIndex) => {
      const ghosts = state.proposals.filter((slot) => romeDayKey(slot?.startsAt) === key
        && slotInGrid(slot?.startsAt, slot?.endsAt));
      // backlog:5fbebe8559e9: on the stacked phone layout a day with nothing
      // painted collapses to one compact row (CSS ≤ 700px); desktop keeps
      // the empty timeline, the compact row stays hidden there.
      // Review #646 round 3: «Nessun appuntamento» is a claim about the day,
      // so it reads the whole loaded week — a day whose only bookings belong
      // to a hidden person keeps its timeline, never the compact row.
      // Review #834: while the week loads no day is empty yet — the phone
      // layout would hide its skeletons under «Nessun appuntamento».
      const empty = !loadingWeek && rows.length === 0 && ghosts.length === 0 && state.selection?.key !== key && !heldDays.has(key);
      const head = el(doc, 'div', {
        className: empty ? 'cal-day-head is-empty' : 'cal-day-head',
        attrs: { style: `grid-column: ${dayIndex + 2}; grid-row: 1` },
      });
      const headText = dayHead(key) ?? key;
      if (isTodayInRome(`${key}T12:00:00Z`, now)) {
        // Today reads as a black disc with a light number, like the prototype.
        const disc = el(doc, 'span', { className: 'cal-today', text: headText });
        disc.setAttribute('aria-current', 'date');
        head.appendChild(disc);
      } else {
        head.appendChild(el(doc, 'span', { text: headText }));
      }
      grid.appendChild(head);
      const col = el(doc, 'div', {
        className: empty ? 'cal-day is-empty' : 'cal-day',
        attrs: { style: `grid-column: ${dayIndex + 2}; grid-row: 2 / span ${GRID_HALF_HOURS}` },
      });
      // Events and ghosts share the lanes (backlog:5fbebe8559e9): a ghost
      // never paints over a booking or over another ghost.
      const lanes = lanesFor([...rows, ...ghosts]);
      const laneCount = lanes.size === 0 ? 1 : Math.max(...[...lanes.values()].map((entry) => entry.lanes));
      col.setAttribute('style', `${col.getAttribute('style')}; --lanes: ${laneCount}`);
      for (const row of rows) {
        col.appendChild(renderEvent(row, lanes.get(row) ?? { lane: 0, lanes: 1 }));
      }
      if (loadingWeek) {
        // backlog:7587307d5215: two grey placeholder blocks per day while the
        // week is read, at fixed rows, carrying no text.
        for (const [start, span] of [[5 + dayIndex * 2, 4], [17 + dayIndex, 6]]) {
          col.appendChild(el(doc, 'div', {
            className: 'cal-skeleton',
            attrs: { 'aria-hidden': 'true', 'data-skeleton': 'true', style: `grid-row: ${start} / span ${span}; grid-column: 1 / -1` },
          }));
        }
      }
      // BO-F6-11 fetta 3 (specs/calendario.md C5): the "✦ Proposta" ghosts.
      // One dashed ghost per searched slot on its Rome day, clickable to
      // confirm like the card rows. The dashed `bo-add-button` is the shared
      // shell control for add-an-item blocks, not a new style. Fetta 4 seats
      // each ghost on its time rows, spanning the day width. Fetta 8: a slot
      // starting outside 09:00–18:00 never lands on another hour's row — it
      // joins the honest out-of-hours lines below the grid instead.
      for (const slot of ghosts) {
        const placed = gridRowsFor(slot?.startsAt, slot?.endsAt);
        const lane = lanes.get(slot) ?? { lane: 0, lanes: 1 };
        // backlog:a16726b5ea76 (review accordo-muse-review #1047 P1): a
        // slot spanning several rows paints as a marker, never as a
        // booking button — the click would book the wrong human.
        const choiceOnly = slot?.personChoiceRequired === true;
        const ghost = el(doc, choiceOnly ? 'div' : 'button', {
          className: 'bo-add-button',
          attrs: choiceOnly
            ? { style: `grid-row: ${placed.row} / span ${placed.span}; grid-column: ${lane.lane + 1}`, 'aria-disabled': 'true' }
            : { type: 'button', style: `grid-row: ${placed.row} / span ${placed.span}; grid-column: ${lane.lane + 1}` },
          text: `✦ Proposta ${romeTime(slot.startsAt) ?? ''}`,
        });
        if (!choiceOnly) {
          holdBookingButton(ghost, slotBusyKey(slot), 'Prenoto…');
          ghost.addEventListener('click', () => void busyBooking(slotBusyKey(slot), () => confirmSlot(slot)));
        }
        col.appendChild(ghost);
      }
      // Supervisor design pass (Dan 03/11, «come Google/Apple»): press on an
      // empty part of the day and drag to choose the slot; a plain click is
      // 30 minutes. Releasing opens the Nuovo appuntamento form beside the
      // chosen block, already filled with day, start and end.
      if (state.selection && state.selection.key === key) {
        const { start, end } = state.selection;
        col.appendChild(el(doc, 'div', {
          className: 'cal-pick',
          attrs: {
            'data-role': 'slot-pick',
            ...(slotPickOverlapsGrid(start, end) ? { style: slotPickStyle(start, end) } : { hidden: '' }),
          },
          text: `${minutesLabel(start)}–${minutesLabel(end)}`,
        }));
      }
      bindSlotDrag(col, key);
      // The red now-line crosses the current day at the current Rome time,
      // only while the time falls inside the painted hours.
      if (isTodayInRome(`${key}T12:00:00Z`, now) && nowMin !== null && nowMin >= GRID_START_MINUTES && nowMin < GRID_END_MINUTES) {
        const line = el(doc, 'div', {
          className: 'cal-now',
          attrs: {
            'aria-hidden': 'true',
            style: `top: ${(((nowMin - GRID_START_MINUTES) / (GRID_END_MINUTES - GRID_START_MINUTES)) * 100).toFixed(2)}%`,
          },
        });
        col.appendChild(line);
      }
      grid.appendChild(col);
      if (empty) {
        const compact = el(doc, 'div', { className: 'cal-day-compact', attrs: { 'data-day': key } });
        compact.appendChild(el(doc, 'span', { className: 'cal-day-compact-name', text: dayHead(key) ?? key }));
        compact.appendChild(el(doc, 'span', { text: 'Nessun appuntamento' }));
        const book = uiButton(doc, {
          variant: 'secondary', small: true, label: '+ Prenota',
          attrs: { type: 'button', 'aria-label': `Prenota ${dayName(key)} ${romeShortDay(`${key}T12:00:00Z`) ?? ''}`.trim() },
        });
        book.addEventListener('click', () => bookDay(key));
        compact.appendChild(book);
        grid.appendChild(compact);
      }
    });
    panel.appendChild(grid);
    // BO-F6-11 fetta 8 (owner 29/10: the grid covers the proposal hours or
    // says so): proposals starting outside 09:00–18:00 are named here with
    // their real time instead of landing on another hour's row. Confirming
    // stays in the «Fissa con una frase» card rows, like every other slot.
    for (const slot of state.proposals) {
      if (slotInGrid(slot?.startsAt, slot?.endsAt)) continue;
      const when = `${[romeWeekdayShort(slot?.startsAt), romeShortDay(slot?.startsAt)].filter(Boolean).join(' ')} ${romeTime(slot?.startsAt) ?? ''}`.trim();
      // backlog:a16726b5ea76 (review accordo-muse-review #1047 P1): a slot
      // spanning several rows is never confirmed from the card — the
      // operator picks the person in the form.
      panel.appendChild(el(doc, 'p', {
        className: 'empty',
        text: slot?.personChoiceRequired === true
          ? `✦ Proposta ${when}: è fuori dall'orario mostrato (09:00–18:00), la confermi dal modulo «Nuovo appuntamento» dopo aver scelto la persona.`
          : `✦ Proposta ${when}: è fuori dall'orario mostrato (09:00–18:00), la confermi dalla card «Fissa con una frase».`,
      }));
    }
    return panel;
  }

  /** Italian weekday name for a YYYY-MM-DD key, noon UTC avoids DST edges. */
  function dayName(key) {
    try {
      const text = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', weekday: 'long' })
        .format(new Date(`${key}T12:00:00Z`));
      return text.charAt(0).toUpperCase() + text.slice(1);
    } catch {
      return key;
    }
  }

  /**
   * backlog:bffe778332e6 — the tint a grid block or popover paints: the
   * colour of the person's Team toggle row, the same row the operator
   * filters with, so a block and its toggle always match even when the
   * person holds several subjects. Unknown subjects fall back to their
   * own hashed tint.
   * @param {unknown} subject
   */
  function tintIndexOf(subject) {
    if (typeof subject === 'string' && subject !== '') {
      const rows = personRows(parseMemberFilter(state.memberFilter), [], state.members);
      const hit = rows.find((row) => row.ids.includes(subject));
      if (hit) return hit.color;
    }
    return memberColorIndex(subject);
  }

  /**
   * A week block: the whole block is one button, so a click selects it and
   * opens the detail card (C6). Colour comes from the person's stable
   * primary subject while initials follow the painted person name
   * (backlog:df55cf25), like the Team toggle; gray stays reserved for
   * multi-participant rows, which team-week never returns (one member per
   * booking), so it never paints.
   * @param {any} row @param {{lane: number, lanes: number}} lane
   */
  function renderEvent(row, lane) {
    const placed = gridRowsFor(row?.startsAt, row?.endsAt);
    const classes = ['cal-event', `cal-m${tintIndexOf(row?.teamMemberId)}`];
    const memberName = resolveMemberName(row?.teamMemberId, parseMemberFilter(state.memberFilter), state.members);
    const timeFallback = state.selectedId === null && state.pendingEventStart !== null
      && state.pendingEventMember !== null
      && String(row?.teamMemberId ?? '') === state.pendingEventMember
      && String(row?.startsAt ?? '') === state.pendingEventStart;
    const selected = (state.selectedId !== null && String(row?.id ?? '') === state.selectedId) || timeFallback;
    if (selected) classes.push('cal-selected');
    const status = String(row?.status ?? 'booked');
    const cancelled = status !== 'booked' && status !== 'confirmed';
    if (cancelled) classes.push('cal-cancelled');
    const movable = isMovableAppointment(row);
    if (movable) classes.push('is-movable');
    const durationMin = Math.max(GRID_ROW_MINUTES, Math.round((Date.parse(row.endsAt) - Date.parse(row.startsAt)) / 60000));
    if (durationMin < 45) classes.push('is-short');
    else if (durationMin < 60) classes.push('is-medium');
    const id = String(row?.id ?? '');
    const item = el(doc, 'button', {
      className: classes.join(' '),
      attrs: {
        type: 'button',
        style: `grid-row: ${placed.row} / span ${placed.span}; grid-column: ${lane.lane + 1}`,
        'aria-pressed': selected ? 'true' : 'false',
        'data-event-id': id,
        'data-movable': movable ? '1' : '0',
      },
    });
    const time = `${romeTime(row.startsAt) ?? '?'}–${romeTime(row.endsAt) ?? '?'}`;
    const origin = originOf(row);
    // backlog:667f1f1c: below 60 min no row paints under the title rows —
    // the verifier saw the initials dot half-cut in a 43px block. Badges
    // (origin, cancelled) ride the line that already paints; the foot with
    // the initials dot paints only where it fits whole (60+ min).
    const badgeNodes = [];
    // backlog:29bb3f2c0d64: the channel pill of the prototype block — WA
    // keeps its badge, a Google-imported event and an online-link booking
    // carry their own short pill; a booking made here carries none, like
    // the prototype's non-WA blocks.
    if (origin === 'whatsapp') badgeNodes.push(el(doc, 'span', { className: 'cal-wa', text: 'WA' }));
    else if (origin === 'google') badgeNodes.push(el(doc, 'span', { className: 'cal-pill cal-pill-google', text: '↔ Google', attrs: { title: 'Da Google Calendar' } }));
    else if (origin === 'link') badgeNodes.push(el(doc, 'span', { className: 'cal-pill cal-pill-link', text: 'Link', attrs: { title: 'Prenotato con il link online' } }));
    // A cancelled booking still reads as cancelled: the tint alone must
    // never pass a dead booking as held.
    if (cancelled) badgeNodes.push(el(doc, 'span', { className: 'badge', text: statusWord(status) }));
    const lineBadges = () => {
      const wrap = el(doc, 'span', { className: 'cal-line-badges' });
      for (const badge of badgeNodes) wrap.appendChild(badge);
      return wrap;
    };
    if (durationMin < 45) {
      // A short block reads on one line, «Titolo, 12:00», cut with dots.
      item.appendChild(el(doc, 'span', { className: 'cal-compact', text: `${titleOf(row)}, ${romeTime(row.startsAt) ?? '?'}` }));
      if (badgeNodes.length > 0) item.appendChild(lineBadges());
    } else {
      item.appendChild(el(doc, 'span', { className: 'cal-time', text: time }));
      if (durationMin < 60 && badgeNodes.length > 0) item.appendChild(lineBadges());
      item.appendChild(el(doc, 'strong', { text: titleOf(row) }));
    }
    if (durationMin >= 60) {
      const foot = el(doc, 'span', { className: 'cal-day-foot' });
      // Initials decorate (the tint already encodes the member).
      foot.appendChild(el(doc, 'span', { className: 'cal-avatar', text: memberInitials(memberName ?? row?.teamMemberId), attrs: { 'aria-hidden': 'true' } }));
      if (badgeNodes.length > 0) foot.appendChild(lineBadges());
      item.appendChild(foot);
    }
    if (movable) {
      // The bottom edge stretches the booking (backlog:3d0fbe7dc8d1): a
      // span, never a button inside the event button. Dragging it changes
      // only the end; dragging the body moves the whole block.
      item.appendChild(el(doc, 'span', {
        className: 'cal-resize',
        attrs: { 'data-role': 'event-resize', 'aria-hidden': 'true', title: 'Allunga o accorcia' },
      }));
    }
    if (id !== '') paintedEvents.set(id, item);
    item.addEventListener('click', () => {
      if (suppressEventClick) {
        suppressEventClick = false;
        return;
      }
      state.selectedId = state.selectedId === id ? null : id;
      state.moveNote = '';
      resetPopSteps();
      // One popover at a time: an event opens over a slot pick or the form,
      // not beside it (the form keeps its values until × or Esc).
      state.selection = null;
      if (state.selectedId !== null) state.manualOpen = false;
      renderAll();
      // Focus follows the popover in, and back to the event when it closes.
      if (state.selectedId !== null && paintedPop && typeof paintedPop.focus === 'function') paintedPop.focus();
      else paintedEvents.get(id)?.focus?.();
    });
    return item;
  }

  /**
   * Event title, like the prototype «Prima call · Giulia Romano»: the service
   * name, then the customer name when the row is linked to a named customer
   * (backlog:5fbebe8559e9). Never the raw listino key, never an invented
   * name; the free notes move to the detail card.
   */
  function titleOf(row) {
    // A masked row (backlog:9aa5c073) is someone else's private booking:
    // the grid reads only «Occupato» — never the service, never the customer.
    if (row?.masked === true) return 'Occupato';
    const service = serviceLabel(row?.serviceKey, state.services);
    const customer = displayNameOf(row, subjectKeyOf(row));
    return customer ? `${service} · ${customer}` : service;
  }

  /**
   * The linked customer of a week row, or null: resource and id must both be
   * non-empty strings, so a half envelope never builds a scheda route.
   * @param {any} row
   */
  function subjectKeyOf(row) {
    const subject = row?.subject ?? {};
    const resource = typeof subject.resource === 'string' ? subject.resource : '';
    const id = typeof subject.id === 'string' ? subject.id : '';
    if (resource === '' || id === '') return null;
    return { resource, id, key: `${resource}:${id}` };
  }

  // nameFromProfile lives in admin-labels.js: Oggi reads the same name.

  /**
   * The customer display name: the cached profile name first, then the row
   * label the server attached — never the raw id, which is not a name. Pure
   * read: the caller fetches an uncached profile once (read-only,
   * fail-soft). @param {any} row @param {{resource: string, id: string, key: string} | null} linked
   */
  function displayNameOf(row, linked) {
    const cached = linked ? state.profiles[linked.key] : undefined;
    if (typeof cached === 'string' && cached !== '') return cached;
    const label = typeof row?.subject?.label === 'string' ? row.subject.label.trim() : '';
    return label !== '' ? label : null;
  }

  /** @param {{resource: string, id: string, key: string}} linked */
  async function loadSubjectName(linked) {
    await fetchSubjectName(linked);
    // The operator may have opened the customer card while the read was in
    // flight: that view clears this same mount, so no calendar wrap means
    // the calendar is gone and repainting would wipe the card in its place.
    if (state.selectedId !== null && mount.querySelector('.cal-wrap') !== null) renderAll();
  }

  /** @param {{resource: string, id: string, key: string}} linked */
  async function fetchSubjectName(linked) {
    // The cache is keyed, not selection-bound: a late answer stays valid
    // data for its key whatever is selected meanwhile — the repaint below
    // only refreshes the calendar while it is still the mounted view.
    try {
      const profile = await client.request(
        `/api/customer-data/profile/${encodeURIComponent(linked.resource)}/${encodeURIComponent(linked.id)}`,
      );
      state.profiles[linked.key] = nameFromProfile(profile);
    } catch (error) {
      // Unavailable (not composed, unknown customer, stale Admin bundle):
      // the card keeps the row label or id. Anything else — a network fault,
      // an HTTP 5xx — is unexpected: log the sanitized cause with the active
      // space, never the message or personal data, and keep the soft
      // fallback (AGENTS.md: a swallowed 5xx without a log blocks review).
      if (!isNotComposedFailure(error) && !isUnsupportedContractFailure(error)) {
        console.warn(
          'bo-calendario profile unreadable:',
          error instanceof Error ? error.name : (error?.code ?? 'unknown'),
          `spaceId=${readSpace()}`,
        );
      }
      state.profiles[linked.key] = null;
    }
  }

  /**
   * The event popover (Dan 11/11, like Google Calendar and Outlook): it opens
   * beside the clicked event and replaces the old rail card. On top the
   * actions — «Modifica o sposta» for a held booking, and × — then the title
   * with the event's colour square, the day · time row with the full month,
   * the customer as a link to the scheda, the team person with avatar and
   * name, the note and the origin. «Annulla appuntamento»
   * (backlog:5346ab531538) asks inside the popover — never the browser's
   * confirm() — and cancels through POST /api/appointments/cancel.
   *
   * Kept from the rail card (BO-F6-11 fetta 5, specs/calendario.md C7, C8):
   * the customer name resolves through the read-only profile (the row label
   * meanwhile, never an id as a name); the team person is the roster or
   * typed name, never the opaque subject; the WA pill paints only from the
   * explicit row marker; the other origins come from the source key
   * (originOf), never «✦ Fissato con l'AI»; the «↔ Google Calendar» line
   * only for events calendar-sync imported (`gcal:`).
   * @param {any} row
   */
  function renderEventPopover(row) {
    const pop = el(doc, 'div', {
      className: 'cal-pop cal-event-pop',
      attrs: {
        'data-role': 'event-detail',
        role: 'dialog',
        'aria-labelledby': 'cal-event-pop-title',
        tabindex: '-1',
      },
    });
    pop.addEventListener?.('keydown', (event) => {
      if (event?.key === 'Escape' || event?.key === 'Esc') closeEventPop();
    });
    const tools = el(doc, 'div', { className: 'cal-pop-tools' });
    if (isMovableAppointment(row)) {
      const edit = el(doc, 'button', {
        className: 'icon-button cal-pop-tool',
        attrs: {
          type: 'button',
          'data-action': 'event-edit',
          'aria-label': 'Modifica o sposta',
          title: 'Modifica o sposta',
          'aria-expanded': state.moveOpen ? 'true' : 'false',
        },
      });
      edit.appendChild(uiIcon(doc, 'matita'));
      // Review #790 (Muse P2): while a cancellation is in flight the move
      // form stays shut, so the cancellation's outcome always has its place.
      if (state.cancelBusy) edit.setAttribute('disabled', 'true');
      edit.addEventListener('click', () => {
        if (state.cancelBusy) return;
        state.moveOpen = !state.moveOpen;
        state.cancelAsk = false;
        renderAll();
        const first = state.moveOpen ? paintedPop?.querySelector?.('input[name="move-date"]') : paintedPop;
        if (first && typeof first.focus === 'function') first.focus();
      });
      tools.appendChild(edit);
      const cancel = el(doc, 'button', {
        className: 'icon-button cal-pop-tool',
        attrs: {
          type: 'button',
          'data-action': 'event-cancel',
          'aria-label': 'Annulla appuntamento',
          title: 'Annulla appuntamento',
          'aria-expanded': state.cancelAsk ? 'true' : 'false',
        },
      });
      cancel.appendChild(uiIcon(doc, 'cestino'));
      if (state.cancelBusy) cancel.setAttribute('disabled', 'true');
      cancel.addEventListener('click', () => {
        if (state.cancelBusy) return;
        state.cancelAsk = !state.cancelAsk;
        state.cancelNote = '';
        state.moveOpen = false;
        renderAll();
        // The safe answer takes the focus: Enter never cancels by accident.
        const target = state.cancelAsk ? paintedPop?.querySelector?.('button[data-action="cancel-no"]') : paintedPop;
        if (target && typeof target.focus === 'function') target.focus();
      });
      tools.appendChild(cancel);
    }
    const close = el(doc, 'button', {
      className: 'icon-button cal-pop-tool',
      attrs: { type: 'button', 'aria-label': 'Chiudi', title: 'Chiudi', 'data-action': 'event-close' },
    });
    close.appendChild(uiIcon(doc, 'x'));
    close.addEventListener('click', () => closeEventPop());
    tools.appendChild(close);
    pop.appendChild(tools);
    const tint = `cal-m${tintIndexOf(row?.teamMemberId)}`;
    const title = el(doc, 'h2', { className: 'cal-detail-title', attrs: { id: 'cal-event-pop-title' } });
    title.appendChild(el(doc, 'span', { className: `cal-swatch ${tint}`, attrs: { 'aria-hidden': 'true' } }));
    title.appendChild(el(doc, 'span', { text: titleOf(row) }));
    pop.appendChild(title);
    const key = romeDayKey(row?.startsAt);
    const day = key ? `${dayName(key)} ${romeLongDay(`${key}T12:00:00Z`) ?? ''}` : '?';
    pop.appendChild(el(doc, 'p', {
      className: 'cal-pop-when',
      text: `${day} · ${romeTime(row?.startsAt) ?? '?'}–${romeTime(row?.endsAt) ?? '?'}`,
    }));
    // A masked row (backlog:9aa5c073) is someone else's private booking:
    // the card reads «Occupato», the time and the team person — never the
    // customer, the service, the note or the origin. No edit, no
    // cancellation: isMovableAppointment already shut those tools above.
    if (row?.masked === true) {
      const member = resolveMemberName(row?.teamMemberId, parseMemberFilter(state.memberFilter), state.members);
      if (typeof member === 'string' && member !== '') {
        const person = el(doc, 'p', { className: 'cal-pop-row cal-pop-person', attrs: { 'data-role': 'event-member' } });
        person.appendChild(el(doc, 'span', { className: `cal-avatar ${tint}`, text: memberInitials(member), attrs: { 'aria-hidden': 'true' } }));
        person.appendChild(el(doc, 'span', { text: member }));
        pop.appendChild(person);
      }
      return pop;
    }
    // The move outcome (backlog:3d0fbe7dc8d1): success or the Italian
    // refusal, beside the event it belongs to. It clears on the next
    // selection change (the click handler above).
    if (state.moveNote !== '') {
      pop.appendChild(el(doc, 'p', { className: 'cal-move-note', attrs: { 'data-role': 'move-note', 'aria-live': 'polite' }, text: state.moveNote }));
    }
    if (state.cancelAsk && isMovableAppointment(row)) pop.appendChild(renderCancelAsk(row));
    if (state.moveOpen && isMovableAppointment(row)) pop.appendChild(renderMoveForm(row));
    const linked = subjectKeyOf(row);
    if (linked && !(linked.key in state.profiles)) {
      // In flight: the label paints meanwhile, and one request serves
      // every re-render until it resolves.
      state.profiles[linked.key] = null;
      void loadSubjectName(linked);
    }
    const display = displayNameOf(row, linked);
    if (linked) {
      const route = `#/customer-card/${encodeURIComponent(linked.resource)}/${encodeURIComponent(linked.id)}`;
      const line = el(doc, 'p', { className: 'cal-pop-row', attrs: { 'data-role': 'event-customer' } });
      const link = el(doc, 'a', {
        className: 'cal-pop-link',
        // Without a name yet the link says where it goes: an id is not a name.
        text: display ?? 'Apri scheda cliente',
        attrs: { href: route, title: 'Apri scheda cliente' },
      });
      link.addEventListener('click', (event) => {
        event?.preventDefault?.();
        navigate(route);
      });
      line.appendChild(link);
      pop.appendChild(line);
    } else if (display) {
      pop.appendChild(el(doc, 'p', { className: 'cal-pop-row', attrs: { 'data-role': 'event-customer' }, text: display }));
    }
    // backlog:df55cf25 — the team person is a person name, never the opaque
    // team subject: the roster name when known, else the operator's own
    // typed words, else nothing (a pipe id or a login never paints).
    const member = resolveMemberName(row?.teamMemberId, parseMemberFilter(state.memberFilter), state.members);
    if (typeof member === 'string' && member !== '') {
      const person = el(doc, 'p', { className: 'cal-pop-row cal-pop-person', attrs: { 'data-role': 'event-member' } });
      person.appendChild(el(doc, 'span', { className: `cal-avatar ${tint}`, text: memberInitials(member), attrs: { 'aria-hidden': 'true' } }));
      person.appendChild(el(doc, 'span', { text: member }));
      pop.appendChild(person);
    }
    // backlog:9ff9a9ee1fea — the place, like the Google Calendar event
    // detail: the label paints as text, and the meeting link hangs on it
    // so it stays readable aloud. Only an http(s) link becomes clickable —
    // anything else paints as plain text, never a scriptable address.
    const place = typeof row?.location === 'string' ? row.location.trim() : '';
    if (place !== '') {
      const placeUrl = typeof row?.locationUrl === 'string' ? row.locationUrl.trim() : '';
      const placeRow = el(doc, 'p', { className: 'cal-pop-row', attrs: { 'data-role': 'event-location' } });
      if (isWebLink(placeUrl)) {
        placeRow.appendChild(el(doc, 'span', { text: 'Luogo: ' }));
        placeRow.appendChild(el(doc, 'a', {
          className: 'cal-pop-link',
          text: place,
          attrs: { href: placeUrl, target: '_blank', rel: 'noopener', title: placeUrl },
        }));
      } else {
        placeRow.textContent = `Luogo: ${place}`;
      }
      pop.appendChild(placeRow);
    }
    const notes = typeof row?.notes === 'string' ? row.notes.trim() : '';
    if (notes !== '') pop.appendChild(el(doc, 'p', { className: 'cal-pop-row cal-pop-note', text: `Nota: ${notes}` }));
    const origin = originOf(row);
    if (origin === 'whatsapp') {
      const pill = el(doc, 'p', { className: 'cal-pop-row' });
      pill.appendChild(uiChannelChip(doc, 'WA'));
      // Leading space: the chip and the sentence are sibling inline boxes. A
      // raw id is not a name, so the pill degrades to the nameless sentence
      // instead of printing one.
      pill.appendChild(el(doc, 'span', {
        text: display ? ` Prenotato da ${display} su WhatsApp` : ' Prenotato su WhatsApp',
      }));
      pop.appendChild(pill);
    } else if (origin !== null) {
      // backlog:29bb3f2c0d64 (C8): the other origins the row proves, in the
      // prototype pill. A booking made here never claims «Fissato con
      // l'AI»: manual and phrase bookings look the same on the row.
      const words = {
        google: 'Arrivato da Google Calendar',
        link: 'Prenotato dal cliente con il link online',
        calendario: 'Fissato dal calendario',
      }[origin];
      const pill = el(doc, 'p', { className: 'cal-pop-row' });
      pill.appendChild(el(doc, 'span', { className: `cal-via cal-via-${origin}`, attrs: { 'data-role': 'event-origin' }, text: words }));
      pop.appendChild(pill);
    }
    if (origin === 'google') {
      // Review #678: «collegato» only on positive proof from the profile; an
      // unknown state (profile unavailable or unread) says only where the
      // event came from.
      const connected = state.calendar?.connected;
      pop.appendChild(el(doc, 'p', {
        className: 'cal-sync',
        attrs: { 'data-role': 'event-sync' },
        text: connected === true
          ? '↔ Google Calendar · evento importato dal calendario collegato'
          : connected === false
            ? '↔ Google Calendar · non più collegato: ricollegalo dal Profilo'
            : '↔ Google Calendar · evento importato da Google Calendar',
      }));
    }
    return pop;
  }

  /**
   * backlog:5346ab531538 — «Annullare l'appuntamento?» inside the popover,
   * never the browser's confirm(). «No» takes the focus (Enter never cancels
   * by accident); the optional reason rides the cancellation, else «Annullato
   * dal calendario». An event imported from Google Calendar says plainly
   * what happens there (backlog:27923678): with the calendar connected the
   * question promises only the attempt on Google — a connected profile
   * never proves the appointment itself pushes, so the popover no longer
   * says the event stays there; without a connected calendar the honest
   * line stays — «cancellalo anche lì» — because nothing would carry the
   * cancellation there. The real outcome speaks after the write, through
   * the toast.
   * @param {any} row
   */
  function renderCancelAsk(row) {
    const box = el(doc, 'div', {
      className: 'cal-pop-confirm',
      attrs: { 'data-role': 'cancel-confirm', role: 'group', 'aria-labelledby': 'cal-cancel-question' },
    });
    box.appendChild(el(doc, 'p', { className: 'cal-pop-question', attrs: { id: 'cal-cancel-question' }, text: 'Annullare l’appuntamento?' }));
    if (originOf(row) === 'google') {
      // backlog:27923678 — a connected calendar in /api/profile never proves
      // the appointment itself pushes to Google (the sync link can be missing
      // and the answer can carry push: null), so the question promises only
      // the attempt: the real outcome speaks after the write, through the
      // toast. Without a connected calendar nothing would carry the
      // cancellation there, so the honest manual-removal line stays.
      const connected = state.calendar?.connected === true;
      box.appendChild(el(doc, 'p', {
        className: 'cal-pop-hint',
        attrs: { 'data-role': 'cancel-google' },
        text: connected
          ? 'Arriva da Google Calendar: lo annullo qui in Accordo e provo ad annullarlo anche su Google Calendar; se non riesco, ti avviso di toglierlo a mano.'
          : 'Arriva da Google Calendar: lo annullo qui in Accordo. Su Google Calendar l’evento resta: cancellalo anche lì.',
      }));
    }
    // backlog:573a1e85942f — one occurrence of a series asks which part of
    // the series goes: a single row keeps its wire with no scope at all.
    if (row?.seriesKey) {
      if (state.cancelScope === null) state.cancelScope = 'single';
      box.appendChild(seriesScopeField(doc, 'cancel-scope', state.cancelScope, (value) => { state.cancelScope = value; }));
    }
    const field = el(doc, 'label', { className: 'cal-move-field', text: 'Motivo (facoltativo)' });
    const reason = el(doc, 'input', { attrs: { name: 'cancel-reason', type: 'text', autocomplete: 'off', maxlength: '300' } });
    reason.value = state.cancelReason;
    if (state.cancelBusy) reason.setAttribute('disabled', 'true');
    reason.addEventListener('input', () => { state.cancelReason = String(reason.value ?? ''); });
    field.appendChild(reason);
    box.appendChild(field);
    if (state.cancelNote !== '') {
      box.appendChild(el(doc, 'p', { className: 'cal-move-note', attrs: { 'data-role': 'cancel-note', 'aria-live': 'polite' }, text: state.cancelNote }));
    }
    const actions = el(doc, 'div', { className: 'cal-pop-actions' });
    const yes = uiButton(doc, {
      variant: 'danger',
      small: true,
      label: state.cancelBusy ? 'Annullamento in corso…' : 'Sì, annulla',
      attrs: { type: 'button', 'data-action': 'cancel-yes' },
    });
    const no = uiButton(doc, { variant: 'secondary', small: true, label: 'No', attrs: { type: 'button', 'data-action': 'cancel-no' } });
    if (state.cancelBusy) {
      yes.setAttribute('disabled', 'true');
      yes.setAttribute('aria-busy', 'true');
      no.setAttribute('disabled', 'true');
    } else {
      yes.addEventListener('click', () => { void submitCancel(row); });
      no.addEventListener('click', () => {
        state.cancelAsk = false;
        state.cancelNote = '';
        renderAll();
        const back = paintedPop?.querySelector?.('button[data-action="event-cancel"]');
        if (back && typeof back.focus === 'function') back.focus();
      });
    }
    actions.appendChild(yes);
    actions.appendChild(no);
    box.appendChild(actions);
    return box;
  }

  /**
   * Cancels the booking through POST /api/appointments/cancel
   * (backlog:5346ab531538, backlog:27923678). On success the row reads
   * cancelled at once — it leaves the grid and the popover closes — and the
   * week reloads; a refusal stays in the popover in Italian and the booking
   * stays where it was. The space rides the write so the server-side
   * auto-push converges the linked Google event under the owning space's
   * grant; when Google was unreachable the cancellation still stands and
   * the answer carries `pushError`, which the toast names as the manual
   * removal on Google.
   * @param {any} row
   */
  async function submitCancel(row) {
    if (state.cancelBusy) return;
    // The view generation, not the render token: a week reload during the
    // request is no route away (review #781).
    const token = viewToken;
    const id = String(row?.id ?? '');
    state.cancelBusy = true;
    state.cancelNote = '';
    renderAll();
    let ok = false;
    let failure = '';
    let pushFailed = false;
    let pushedToGoogle = false;
    let scope = null;
    try {
      const reason = cancelReasonFrom(state.cancelReason);
      const spaceId = readSpace();
      // backlog:573a1e85942f — the scope rides only for a series occurrence,
      // read once: the success path folds the question (resetting the pick)
      // before the toast speaks.
      scope = row?.seriesKey ? (state.cancelScope ?? 'single') : null;
      const body = id !== ''
        ? { id: row.id, reason, spaceId }
        : { sourceKey: row.sourceKey, reason, spaceId };
      if (scope !== null) body.scope = scope;
      const answer = await client.request('/api/appointments/cancel', { method: 'POST', body });
      pushFailed = answer?.pushError != null || answer?.push?.status === 'conflict';
      // backlog:27923678 — Google is named only on the real outcome: the
      // answer carried a push. A push: null (no sync link) stays silent.
      pushedToGoogle = !pushFailed && answer?.push != null;
      for (const group of state.week?.members ?? []) {
        for (const stored of group?.appointments ?? []) {
          if (stored && String(stored.id ?? '') === id) stored.status = 'cancelled';
        }
      }
      ok = true;
    } catch (error) {
      failure = cancelRefusalText(error)
        ?? humanWriteError(error, {
          failed: 'Non sono riuscito ad annullare l’appuntamento: è ancora in calendario. Riprova.',
          notComposed: 'Il calendario non è composto in questo spazio.',
        });
    } finally {
      state.cancelBusy = false;
    }
    // A route away during the request: the late answer never repaints the
    // next screen nor reloads a week nobody looks at.
    if (token !== viewToken) return;
    // The operator may have closed the popover or opened another event
    // meanwhile: the outcome then speaks through the toast, never inside
    // another event's popover.
    const stillOpen = state.selectedId === id;
    if (ok) {
      if (stillOpen) {
        state.selectedId = null;
        resetPopSteps();
        state.moveNote = '';
      }
      renderAll();
      // backlog:27923678 — the Accordo cancellation stands even when Google
      // was unreachable: the toast then names the manual removal on Google,
      // never a silent divergence. Google is named on success only when the
      // answer proves the push landed there. backlog:573a1e85942f — a scoped
      // series cancel names the part that went, like the question did.
      if (typeof deps.toast === 'function') {
        deps.toast(
          pushFailed
            ? (scope === 'all'
              ? 'Serie annullata in Accordo. Controlla l’annullamento su Google Calendar.'
              : 'Appuntamento annullato in Accordo, ma su Google Calendar va tolto a mano.')
            : scope !== null && scope !== 'single'
              ? 'Serie annullata: la settimana si rilegge.'
              : pushedToGoogle && originOf(row) === 'google'
                ? 'Appuntamento annullato qui e su Google Calendar.'
                : 'Appuntamento annullato.',
          pushFailed,
        );
      }
      const members = parseMemberFilter(state.memberFilter);
      if (members.length > 0) void loadWeek(members);
      return;
    }
    if (!stillOpen) {
      if (typeof deps.toast === 'function') deps.toast(failure, true);
      renderAll();
      return;
    }
    // The refusal always paints in the question it answers (review #790):
    // the question comes back open even if something folded it meanwhile.
    state.cancelAsk = true;
    state.moveOpen = false;
    state.cancelNote = failure;
    renderAll();
    const retry = paintedPop?.querySelector?.('button[data-action="cancel-yes"]');
    if (retry && typeof retry.focus === 'function') retry.focus();
  }

  /**
   * The «Sposta» form in the event card (backlog:3d0fbe7dc8d1): the same move
   * the drag performs, as named fields — the guaranteed path on a 390 px
   * phone, where a drag is awkward, and the keyboard path everywhere. Day as
   * YYYY-MM-DD, times as HH:MM; the write rides the same reschedule route,
   * so a refusal reads the same Italian sentence and the event stays put.
   * @param {any} row
   */
  function renderMoveForm(row) {
    const box = el(doc, 'div', { className: 'cal-move', attrs: { 'data-role': 'move-form' } });
    box.appendChild(el(doc, 'h3', { className: 'cal-move-title', text: 'Sposta' }));
    // backlog:573a1e85942f — a drag that landed on a series occurrence waits
    // here for its scope: the fields show the drop, nothing moves yet.
    const pending = state.pendingDragMove !== null && String(state.pendingDragMove.id ?? '') === String(row?.id ?? '')
      ? state.pendingDragMove
      : null;
    if (pending !== null) {
      box.appendChild(el(doc, 'p', {
        className: 'cal-pop-hint',
        attrs: { 'data-role': 'move-drag-scope' },
        text: 'Occorrenza di serie trascinata: scegli cosa spostare, poi premi Sposta.',
      }));
    }
    // backlog:573a1e85942f — like the cancel question, a series occurrence
    // asks which part moves; a single row keeps its wire.
    if (row?.seriesKey) {
      if (state.moveScope === null) state.moveScope = 'single';
      box.appendChild(seriesScopeField(doc, 'move-scope', state.moveScope, (value) => { state.moveScope = value; }));
    }
    const dayKey = pending?.startsAt !== undefined && pending !== null
      ? romeDayKey(pending.startsAt) ?? ''
      : romeDayKey(row?.startsAt) ?? '';
    const fields = [
      { name: 'move-date', label: 'Giorno (AAAA-MM-GG)', value: dayKey },
      { name: 'move-start', label: 'Inizio (HH:MM)', value: pending !== null ? romeTime(pending.startsAt) ?? '' : romeTime(row?.startsAt) ?? '' },
      { name: 'move-end', label: 'Fine (HH:MM)', value: pending !== null ? romeTime(pending.endsAt) ?? '' : romeTime(row?.endsAt) ?? '' },
    ];
    const inputs = {};
    for (const field of fields) {
      const wrap = el(doc, 'label', { className: 'cal-move-field', text: field.label });
      const input = el(doc, 'input', { attrs: { name: field.name, type: 'text', autocomplete: 'off' } });
      input.value = field.value;
      wrap.appendChild(input);
      box.appendChild(wrap);
      inputs[field.name] = input;
    }
    const move = uiButton(doc, {
      variant: 'secondary',
      small: true,
      label: 'Sposta',
      attrs: { type: 'button', 'data-action': 'move-submit' },
    });
    if (state.moveBusy) {
      uiMarkBusy(move, 'Spostamento in corso…'); // cta-loading: the shared waiting state
    } else {
      move.addEventListener('click', () => {
        void submitMoveForm(row, {
          date: String(inputs['move-date']?.value ?? ''),
          start: String(inputs['move-start']?.value ?? ''),
          end: String(inputs['move-end']?.value ?? ''),
        });
      });
    }
    box.appendChild(move);
    return box;
  }

  /**
   * Read the «Sposta» fields and move through the same route as the drag
   * (backlog:3d0fbe7dc8d1). Bad fields fail closed in Italian before any
   * request; the server refusal handling is the drag's own.
   * @param {any} row @param {{ date: string, start: string, end: string }} values
   */
  async function submitMoveForm(row, values) {
    const day = values.date.trim();
    const startsAt = romeInstant(day, values.start.trim());
    const endsAt = romeInstant(day, values.end.trim());
    if (startsAt === null || endsAt === null) {
      state.moveNote = 'Scrivi giorno e orari validi: giorno come AAAA-MM-GG, orari come HH:MM.';
      renderAll();
      return;
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      state.moveNote = 'L’orario di fine deve essere dopo l’inizio: l’appuntamento è rimasto dov’era.';
      renderAll();
      return;
    }
    // backlog:573a1e85942f — the scope rides only for a series occurrence,
    // and a confirmed drag answers the drop it waited on.
    const scope = row?.seriesKey ? (state.moveScope ?? 'single') : null;
    await commitEventMove(row, startsAt, endsAt, scope !== null ? { scope } : {});
  }

  /**
   * BO-F6-11 fetta 3 (specs/calendario.md C4, C5): the "✦ Fissa con una
   * frase" card. The phrase interprets to a draft (person, day, duration);
   * "Trova slot liberi" reads that person's free slots over the shown week
   * — never invented — and renders one row plus one grid ghost per slot.
   * Every Conferma (row or ghost) books through confirmBooking with the
   * claim the manual form below holds; a missing customer, service or price
   * fails closed with a plain sentence naming the manual form.
   */
  /**
   * backlog:3771ac637027 — «Compila a mano» from the phrase card: opens the
   * manual form like «Compila manualmente» and carries the phrase into its
   * Note field when the operator has not written a note yet, so nothing
   * typed is lost. Focus lands on the form's first field.
   */
  function openManualFromPhrase() {
    const phrase = String(state.phrase ?? '').trim();
    state.manualOpen = true;
    if (phrase !== '' && String(state.manual?.notes ?? '').trim() === '') {
      state.manual = { ...(state.manual ?? {}), notes: phrase.slice(0, 2000) };
    }
    ensureManualDefaults();
    renderAll();
    const target = state.manualFirst;
    if (target && typeof target.focus === 'function') target.focus();
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView();
  }

  function renderAi() {
    const panel = el(doc, 'div', { className: 'panel cal-ai' });
    panel.appendChild(el(doc, 'h2', { text: '✦ Fissa con una frase' }));
    panel.appendChild(el(doc, 'p', {
      className: 'lede',
      text: 'Scrivi come lo diresti: dalla frase leggo persona e durata, poi mostro gli slot liberi di quella persona nella settimana. Ogni Conferma prenota davvero.',
    }));
    const row = el(doc, 'div', { className: 'cal-filter' });
    const input = el(doc, 'textarea', {
      attrs: { name: 'phrase', rows: '3', placeholder: '«trova 45 minuti con Marco»' },
    });
    input.value = state.phrase;
    input.addEventListener('input', () => { state.phrase = String(input.value ?? ''); });
    state.phraseInput = input;
    const find = el(doc, 'button', { className: 'primary small', text: 'Trova slot liberi' });
    // AI off in this space (production 07/11): once the server said so, the
    // phrase box stays disabled for the visit and the note points at the
    // manual form, instead of a retry that can only fail the same way.
    const aiOff = state.aiOff.has(readSpace());
    if (aiOff) {
      input.setAttribute('disabled', 'true');
      find.setAttribute('disabled', 'true');
    } else if (state.aiLoading) uiMarkBusy(find, 'Cerco…'); // backlog:07895caaa4be: the button says it is searching
    else find.addEventListener('click', () => void submitAi(String(input.value ?? '')));
    row.appendChild(input);
    row.appendChild(find);
    panel.appendChild(row);
    if (state.aiLoading) {
      panel.appendChild(el(doc, 'p', {
        className: 'empty',
        text: state.phraseWaiting ? 'Sto cercando… la risposta arriva tra poco.' : 'Cerco gli slot liberi…',
      }));
    }
    const aiNote = state.aiNote || (aiOff ? calendarRefusalText({ code: 'LLM_SPACE_DISABLED' }) : '');
    if (aiNote) panel.appendChild(el(doc, 'p', { className: 'empty', text: aiNote }));
    if (!state.aiLoading && state.phrasePending && state.phrasePending.spaceId === readSpace()) {
      // Still queued after the read-back: Riprova reads the SAME request
      // back, never a new POST (the pilot parses each POST again).
      // The phrase that produced the request rides with it (review #664):
      // an edit after the timeout never paints that request's draft under
      // other words — Riprova restores the asked phrase with its answer.
      const queued = state.phrasePending;
      const retry = el(doc, 'button', { className: 'small secondary', text: 'Riprova', attrs: { type: 'button', 'data-action': 'phrase-resume' } });
      retry.addEventListener('click', () => void submitAi(queued.phrase, { resumeId: queued.requestId }));
      panel.appendChild(retry);
    }
    if (state.draft) panel.appendChild(renderDraft(state.draft));
    if (state.draftNote) panel.appendChild(el(doc, 'p', { className: 'empty', text: state.draftNote }));
    // backlog:3771ac637027: with the AI off or over today's ceiling the way
    // forward is the manual form, opened right here — the same form as
    // «Nuovo appuntamento › Compila manualmente» (also when the phrase gave
    // no draft). No «Accendi l'AI»: no /bo screen switches the AI on (the
    // pilot's operator does), so none is offered rather than a button that
    // leads nowhere.
    if (!state.aiLoading && (aiOff || state.aiBlocked !== null || state.phraseNoDraft)) {
      const manual = uiButton(doc, {
        variant: 'secondary', small: true, label: 'Compila a mano',
        attrs: { type: 'button', 'data-action': 'phrase-manual' },
      });
      manual.addEventListener('click', () => openManualFromPhrase());
      panel.appendChild(manual);
    }
    if (state.proposals.length > 0) {
      const list = el(doc, 'div', { className: 'cal-slots' });
      for (const slot of state.proposals.slice(0, 24)) {
        const item = el(doc, 'div');
        item.appendChild(el(doc, 'span', { text: slotLabel(slot) }));
        // backlog:a16726b5ea76 (review accordo-muse-review #1047 P1): a
        // slot spanning several rows offers no direct Conferma — booking
        // as the first identity could hit the wrong human.
        if (slot?.personChoiceRequired !== true) {
          const confirm = el(doc, 'button', { className: 'small secondary', text: 'Conferma' });
          holdBookingButton(confirm, slotBusyKey(slot), 'Prenoto…');
          confirm.addEventListener('click', () => void busyBooking(slotBusyKey(slot), () => confirmSlot(slot)));
          item.appendChild(confirm);
        }
        list.appendChild(item);
      }
      panel.appendChild(list);
    }
    return panel;
  }


  /**
   * The team week holding every searched identity: the painted week when it
   * already lists them all, else one team-week read for the searched ones
   * over the shown window (review #646 P2).
   * @param {Array<string>} searchIds @param {Array<string>} weekKeys the searched week
   */
  async function heldWeekFor(searchIds, weekKeys) {
    if (state.weekKeys === weekKeys && weekCovers(state.week, searchIds)) return state.week;
    const window = weekWindow(weekKeys);
    if (!window) throw new Error('Settimana non valida.');
    return client.request(
      `/api/appointments/team-week?teamMemberIds=${encodeURIComponent(searchIds.join(','))}`
      + `&from=${encodeURIComponent(window.from)}&to=${encodeURIComponent(window.to)}`,
    );
  }

  /**
   * Suggest window over the shown Rome week, with the day-margin idiom of
   * the booking path — or over the one Rome day the phrase named.
   * backlog:913c61ec — a draft with a time searches from that time to the
   * end of the painted hours (at least the draft's own minutes): never the
   * whole day, never the night before it.
   * @param {string|null} [dayKey] @param {any} [draft]
   */
  function suggestBounds(dayKey = null, draft = null) {
    const timed = draft && typeof draft.startsAt === 'string' && !draftDayOnly(draft)
      ? Date.parse(draft.startsAt) : NaN;
    if (Number.isFinite(timed) && typeof dayKey === 'string') {
      const close = Date.parse(romeInstant(dayKey, minutesLabel(GRID_END_MINUTES)) ?? '');
      const own = timed + draftMinutes(draft) * 60000;
      return {
        from: new Date(timed).toISOString(),
        to: new Date(Number.isFinite(close) ? Math.max(close, own) : own).toISOString(),
      };
    }
    const keys = typeof dayKey === 'string' && dayKey !== '' ? [dayKey] : state.weekKeys;
    if (!Array.isArray(keys) || keys.length === 0) return null;
    const first = Date.parse(`${keys[0]}T00:00:00Z`);
    const last = Date.parse(`${keys[keys.length - 1]}T00:00:00Z`);
    if (Number.isNaN(first) || Number.isNaN(last)) return null;
    return {
      from: new Date(first - 2 * 3600 * 1000).toISOString(),
      to: new Date(last + 26 * 3600 * 1000).toISOString(),
    };
  }

  /**
   * The phrase answer: the POST, or — when the pilot queues it (504
   * BO_PHRASE_PENDING with a requestId, production 07/11) — the same
   * request read back every 3 s for about a minute. Throws PHRASE_STILL_PENDING
   * (with the requestId) when it is still queued after that.
   * @param {{resumeId?: string|null, seq: number}} options
   */
  async function phraseAnswer({ resumeId = null, seq }) {
    let requestId = resumeId;
    if (requestId === null) {
      // backlog:afa97ffe5a4d (production 18/11: the phrase POST met a 502
      // LLM_PROVIDER_FAILED and the card gave up): a provider error retries
      // the same POST once — the pilot's provider hiccups, the sentence is
      // still there, so the operator never retypes it.
      // Codex P2 on #1062: the retry resends the phrase (and space) that
      // asked — never a later edit of the still-enabled field — and never
      // after a newer submission owned the card.
      const sentPhrase = state.phrase;
      const sentSpace = readSpace();
      const postPhrase = () => client.request('/api/appointments/phrase', {
        method: 'POST',
        body: { spaceId: sentSpace, phrase: sentPhrase },
      });
      let failed;
      try {
        return await postPhrase();
      } catch (error) {
        failed = error;
      }
      if (isProviderFailure(failed)) {
        if (seq !== phraseSeq) throw Object.assign(new Error('stale'), { code: 'PHRASE_STALE' });
        try {
          return await postPhrase();
        } catch (error) {
          failed = error;
        }
      }
      requestId = pendingRequestId(failed, 'BO_PHRASE_PENDING');
      if (requestId === null) throw failed;
    }
    // A route away (or a newer search) during the POST owns the mount now:
    // never paint the waiting card over it (review #664, backlog:607f33ee).
    if (seq !== phraseSeq) throw Object.assign(new Error('stale'), { code: 'PHRASE_STALE' });
    state.phraseWaiting = true;
    renderAll();
    const read = await readBackPending(client, '/api/appointments/phrase', requestId, {
      expectedCode: 'BO_PHRASE_PENDING',
      spaceId: readSpace(),
      wait, everyMs: PHRASE_RESUME_EVERY_MS, rounds: PHRASE_RESUME_ROUNDS, stale: () => seq !== phraseSeq,
    });
    if (read.stale) throw Object.assign(new Error('stale'), { code: 'PHRASE_STALE' });
    if (read.error) throw read.error;
    if (read.pending) throw Object.assign(new Error('pending'), { code: 'PHRASE_STILL_PENDING', requestId: read.requestId });
    return read.answer;
  }

  /**
   * backlog:3aabaea07bfe — the customer the phrase books for: the draft's
   * customer text (the name after «per»), or a serviceKey that reads like
   * one, is resolved against the customer list before anything paints. One
   * exact visible name match proposes that customer in the customer field;
   * several matches prefill the search so the operator chooses; a serviceKey
   * that exactly names a known customer is dropped from the draft, so the
   * name never reaches the service field. The list read is bounded (five
   * pages of ten, like the manual search) and never paints; a stale or
   * failed read changes nothing, while the deterministic text rule (the
   * stated customer equal to the drafted service) still drops the service.
   * @param {any} draft @param {number} seq @param {string} askedSpace
   */
  async function resolveDraftCustomer(draft, seq, askedSpace) {
    if (!draft || typeof draft !== 'object') return draft;
    const customerText = draftCustomerText(draft);
    const serviceText = typeof draft.serviceKey === 'string' ? draft.serviceKey.trim() : '';
    const normCustomer = normalizeCustomerName(customerText);
    const normService = normalizeCustomerName(serviceText);
    const names = [];
    if (normCustomer !== '') names.push({ norm: normCustomer, query: customerText });
    if (normService !== '' && normService !== normCustomer) {
      names.push({ norm: normService, query: serviceText.replace(/[-_]+/g, ' ') });
    }
    if (names.length === 0) return draft;
    /** @type {Array<any>} */
    const rows = [];
    try {
      for (const { query } of names) {
        if (seq !== phraseSeq || readSpace() !== askedSpace) return draft;
        let page = 1;
        let pages = 1;
        for (; page <= Math.min(pages, 5); page += 1) {
          const params = new URLSearchParams({ q: query, page: String(page), pageSize: '10' });
          if (askedSpace) params.set('spaceId', askedSpace);
          const answer = await client.request(`/api/customer-data/customers?${params.toString()}`);
          if (seq !== phraseSeq || readSpace() !== askedSpace) return draft;
          if (Array.isArray(answer?.items)) {
            for (const item of answer.items) {
              if (!customerResultVisible(item, Array.isArray(item?.searchMatch) ? item.searchMatch : null, query)) continue;
              if (rows.some((seen) => seen?.resource === item?.resource && seen?.id === item?.id)) continue;
              rows.push(item);
            }
          }
          const totalPages = Number(answer?.pages ?? 1);
          pages = Number.isFinite(totalPages) && totalPages >= 1 ? Math.floor(totalPages) : 1;
          // backlog:3aabaea07bfe — no early break on the first exact match:
          // homonyms may sit on later pages, and stopping early would
          // auto-pick the first one instead of listing the candidates. The
          // read stays bounded (five pages of ten, like the manual search).
        }
      }
    } catch {
      // A failed read never breaks the phrase: fall through to the text rule.
    }
    if (seq !== phraseSeq || readSpace() !== askedSpace) return draft;
    const exact = (norm) => rows.filter((item) => normalizeCustomerName(item?.name) === norm);
    const customerHits = normCustomer === '' ? [] : exact(normCustomer);
    const serviceHits = normService === '' ? [] : exact(normService);
    // backlog:3aabaea07bfe — a same-named customer drops the service only
    // in the legacy service-only shape, or when the service reads as the
    // stated customer itself: with a different customer stated, a real
    // service survives the collision.
    const dropService = serviceText !== ''
      && ((customerText === '' && serviceHits.length > 0)
        || (normCustomer !== '' && normService === normCustomer));
    let fixed = draft;
    if (dropService) {
      fixed = { ...draft };
      delete fixed.serviceKey;
    }
    // The stated customer wins; the legacy service-only shape still proposes
    // the customer its service text names. Never a guess among homonyms.
    const unique = customerText !== ''
      ? (customerHits.length === 1 ? customerHits[0] : null)
      : (serviceHits.length === 1 ? serviceHits[0] : null);
    const prior = state.customerPick ?? null;
    if (unique !== null) {
      const id = typeof unique?.id === 'string' ? unique.id : '';
      const resource = typeof unique?.resource === 'string' && unique.resource !== '' ? unique.resource : 'contact';
      const name = typeof unique?.name === 'string' && unique.name !== '' ? unique.name : null;
      if (id !== '' && name !== null) {
        state.customerPick = { resource, id, name };
        state.customerQuery = '';
        state.customerItems = [];
        state.customerError = null;
        state.draftCustomer = { id, query: null, prior };
        return fixed;
      }
    }
    if (customerText !== '' && customerHits.length > 1) {
      // Homonyms: no guess — the search box lists the candidates instead.
      state.customerQuery = customerText;
      state.customerItems = customerHits;
      state.customerError = null;
      state.draftCustomer = { id: null, query: customerText, prior };
    } else if (customerText === '' && serviceHits.length > 1) {
      // backlog:3aabaea07bfe — the legacy service-only shape naming a
      // customer with homonyms: no guess either — the candidates ride the
      // search box under the readable query, instead of dropping the
      // service in silence with no list to pick from.
      const readable = serviceText.replace(/[-_]+/g, ' ');
      state.customerQuery = readable;
      state.customerItems = serviceHits;
      state.customerError = null;
      state.draftCustomer = { id: null, query: readable, prior };
    }
    return fixed;
  }

  /** @param {string} phrase @param {{resumeId?: string|null}} [options] */
  async function submitAi(phrase, { resumeId = null } = {}) {
    const seq = ++phraseSeq;
    state.phrasePending = null;
    state.phraseWaiting = false;
    state.phrase = String(phrase ?? '');
    if (state.phrase.trim() === '' && resumeId === null) {
      state.draft = null;
      state.draftNote = '';
      state.proposals = [];
      state.aiNote = 'Scrivi prima la frase.';
      renderAll();
      return;
    }
    state.aiLoading = true;
    state.draft = null;
    state.draftCustomer = null;
    state.draftNote = '';
    state.proposals = [];
    state.aiNote = '';
    state.aiBlocked = null;
    state.phraseNoDraft = false;
    renderAll();
    // The phrase that asks this request (review #664): the queued id and the
    // answer both ride with it, never with a later edit of the textarea.
    const asked = state.phrase;
    // The space that asks it (review #664): a queued id is never read back
    // under another space.
    const askedSpace = readSpace();
    // backlog:3aabaea07bfe — restores what the form held before this phrase
    // when its draft is refused or fails; assigned before the customer
    // resolves, so the catch below can use it too.
    let dropPhraseCustomer = () => {};
    try {
      const answer = await phraseAnswer({ resumeId, seq });
      // e98e7a346b37: the asking space left while the answer was on its way
      // (space switch bumps phraseSeq in render): nothing of it paints here —
      // neither the note nor the lock — the new space never refused anything.
      if (seq !== phraseSeq || readSpace() !== askedSpace) return;
      state.phraseWaiting = false;
      // An edit while the answer was on its way never relabels it: the
      // draft paints under the phrase that asked it (review #664 P3).
      state.phrase = asked;
      // backlog:913c61ec: a timed draft without an end closes at its minutes,
      // so the card, the form's Fine and the search all read the same slot.
      // backlog:3aabaea07bfe: the customer the sentence names is resolved
      // before anything paints, so an existing customer lands in the
      // customer field and their name never reaches the service field.
      // backlog:3aabaea07bfe — what the form held before this phrase, so a
      // refused or failed draft restores it: the next manual booking never
      // inherits this phrase's customer.
      const customerBefore = {
        pick: state.customerPick ?? null,
        query: state.customerQuery,
        items: state.customerItems,
        error: state.customerError,
        draftCustomer: state.draftCustomer ?? null,
      };
      dropPhraseCustomer = () => {
        state.customerPick = customerBefore.pick;
        state.customerQuery = customerBefore.query;
        state.customerItems = customerBefore.items;
        state.customerError = customerBefore.error;
        state.draftCustomer = customerBefore.draftCustomer;
      };
      const draft = await resolveDraftCustomer(draftWithEnd(answer?.draft ?? null), seq, askedSpace);
      if (seq !== phraseSeq || readSpace() !== askedSpace) return;
      state.draft = draft;
      if (!draft) {
        dropPhraseCustomer();
        state.draftNote = 'Nessuna bozza dalla frase: riscrivila, o compila l’appuntamento a mano.';
        state.phraseNoDraft = true;
        return;
      }
      const member = typeof draft.teamMemberId === 'string' ? draft.teamMemberId : '';
      if (member === '') {
        dropPhraseCustomer();
        state.draftNote = '';
        state.draft = null;
        state.aiNote = 'Dalla frase non capisco la persona: scrivi con chi, per esempio «trova 45 minuti con Marco».';
        return;
      }
      // Production 07/11: «giovedì» named a day, the search spanned the
      // whole week and Monday came first. A named day bounds the search to
      // it, and the grid moves to that day's week so the ghosts show there.
      const dayKey = draftDayKey(draft);
      const movedWeek = Boolean(dayKey && !state.weekKeys.includes(dayKey));
      if (movedWeek) {
        state.weekKeys = romeWeekKeys(new Date(`${dayKey}T12:00:00Z`));
        state.week = null;
        const shown = parseMemberFilter(state.memberFilter);
        // The held-overlap guard below reads the named week: wait for it,
        // never filter against a nulled week (review #657).
        const wantedKeys = state.weekKeys;
        if (shown.length > 0) await loadWeek(shown);
        // A pager move during the preload leaves this answer unpublished:
        // the guard must never read a week other than the named one
        // (review #657, round 5). A space switch owns the card now
        // (e98e7a346b37): nothing of the old space paints here.
        if (seq !== phraseSeq || state.weekKeys !== wantedKeys || readSpace() !== askedSpace) return;
      }
      const bounds = suggestBounds(dayKey, draft);
      if (!bounds) {
        dropPhraseCustomer();
        state.aiNote = 'Settimana non valida.';
        return;
      }
      // Review #646 round 3: the searched week is captured once; a pager
      // move while the search runs leaves this answer unpublished.
      const searchKeys = state.weekKeys;
      // backlog:d1e4d90e — the draft names a person («Marco»), the search
      // needs booking identities: resolve against the known team, and search
      // every identity the human holds. Unresolved words keep the outsider
      // path below, never a booking as the wrong human.
      const memberIds = resolveDraftMemberIds(member, parseMemberFilter(state.memberFilter), state.members);
      // backlog:913c61ec — production 10/11: «Guido» matched nobody of the
      // known team and travelled as teamMemberIds, so the server answered
      // every step free for an identity that holds nothing. A plain name
      // outside a known team never filters the slots: the draft stays in the
      // form and the operator picks the person there. An opaque identity
      // (`provider|id`), or a screen whose team roster is unread (the filter
      // names only who is shown, never the whole team), keeps the search.
      const knownTeam = Array.isArray(state.members)
        && personRows([], [], state.members).length > 0;
      if (memberIds.length === 0 && knownTeam && !isTechnicalMemberText(member)) {
        dropPhraseCustomer();
        state.draftNote = '';
        // backlog:a16726b5ea76 (follow-up, supervisor 18/11): a name the
        // known team does not hold was never «in the team» — the phrase did
        // not name a person we know, so it says so instead of refusing them.
        state.aiNote = 'Dalla frase non capisco la persona: scrivi con chi, per esempio «trova 45 minuti con Marco».';
        // The return skips the prefill after the search: fill the form here,
        // the finally below paints it. The outsider name never fills
        // «Persona del team» (production after #735): the field stays empty,
        // or keeps the person the operator had already chosen.
        const withoutPerson = { ...draft };
        delete withoutPerson.teamMemberId;
        state.draftFill = withoutPerson;
        return;
      }
      const searchIds = memberIds.length > 0 ? memberIds : [member];
      // The draft paints (with its Annulla) while the slots are searched.
      renderAll();
      const found = await client.request(suggestSlotsPath(searchIds, bounds.from, bounds.to, draftMinutes(draft)));
      const groups = Array.isArray(found?.members) ? found.members : [];
      // backlog:d1e4d90e — the searched identities belong to one resolved
      // person: offer a step only when every identity reports it free, so a
      // booking under one identity never double-books their other one.
      const kept = personFreeSlots(groups, searchIds, member);
      // backlog:a16726b5ea76 (review accordo-muse-review #1047 P1): the
      // visible name can span several distinct rows — one human over split
      // identities, or true homonyms the roster cannot tell apart. The
      // proposals are real steps free under every identity, but no slot
      // may book directly as the wrong human: the operator picks the
      // person in the «Nuovo appuntamento» form.
      const needsPersonChoice = matchDraftMemberRows(
        member, parseMemberFilter(state.memberFilter), state.members).length > 1;
      if (needsPersonChoice) for (const slot of kept) slot.personChoiceRequired = true;
      // One row and one ghost per slot, like the week grid caps its own
      // columns: the first 24 carry the search, never an invented rest. Only
      // future steps are proposed — cut against the view clock so tests pin
      // it (backlog:d1e4d90e). Out-of-hours steps stay for the honest lines
      // below the grid (fetta 8), never dropped.
      // backlog:d1e4d90e — the night is always free, so rank the painted
      // hours first: day steps fill the proposals, night steps stay behind
      // for the honest lines, never dropped (fetta 8).
      // Review #646 P2: the held-booking guard reads the SEARCHED person's
      // week. When the painted week does not hold every searched identity
      // (nobody named, the filter shows marco and the phrase names sara, a
      // moved week the grid could not load), the guard reads theirs too — a
      // failed read proposes nothing, never an unguarded list (review #657).
      // A space switch owns the card now (e98e7a346b37).
      if (seq !== phraseSeq || state.weekKeys !== searchKeys || readSpace() !== askedSpace) return;
      let heldWeek = null;
      try {
        heldWeek = await heldWeekFor(searchIds, searchKeys);
      } catch {
        heldWeek = null;
      }
      if (seq !== phraseSeq || state.weekKeys !== searchKeys || readSpace() !== askedSpace) return;
      if (!heldWeek) {
        dropPhraseCustomer();
        state.aiNote = 'Non riesco a leggere gli appuntamenti di quella settimana: riprova tra poco.';
        return;
      }
      const onDay = dayKey ? kept.filter((slot) => romeDayKey(slot?.startsAt) === dayKey) : kept;
      const nowMs = clock().getTime();
      const ranked = rankPhraseProposals(dropHeldOverlaps(filterPhraseProposals(onDay, nowMs), heldWeek, searchIds));
      // backlog:913c61ec — a sentence with a time asks for that time: when it
      // is free the proposal is the draft itself; when it is missing the next
      // free steps of the same afternoon follow, with the reason said — «già
      // passate» for a begun hour, «già occupato» only when the server
      // answered the step held or a booking overlaps it (review #735).
      const timedAt = typeof draft.startsAt === 'string' && !draftDayOnly(draft) ? Date.parse(draft.startsAt) : NaN;
      const exact = Number.isFinite(timedAt)
        ? ranked.find((slot) => Date.parse(String(slot?.startsAt ?? '')) === timedAt) ?? null
        : null;
      // The exact step books the draft's own end (a stated 20 minutes inside
      // a free 30-minute step stays 20, never the search size).
      const proposals = exact ? [{ ...exact, endsAt: draft.endsAt ?? exact.endsAt }] : ranked;
      state.proposals = proposals.slice(0, 24);
      // backlog:a16726b5ea76 (review accordo-muse-review #1047 P1): with
      // several rows the recognition stands (the draft and its free steps),
      // but the booking waits for the operator's pick — never a direct
      // Conferma as the first identity.
      state.draftNote = needsPersonChoice
        ? 'Bozza pronta: con questo nome ci sono più persone, scegli nel modulo «Nuovo appuntamento» e conferma da lì.'
        : 'Bozza pronta: controlla i campi nel modulo e conferma.';
      let takenNote = '';
      if (Number.isFinite(timedAt) && !exact) {
        const stepOf = onDay.find((slot) => Date.parse(String(slot?.startsAt ?? '')) === timedAt) ?? null;
        const draftStep = { startsAt: draft.startsAt, endsAt: draft.endsAt ?? stepOf?.endsAt };
        if (timedAt < nowMs) takenNote = `Le ${romeTime(draft.startsAt) ?? ''} sono già passate`;
        else if (stepOf === null || dropHeldOverlaps([draftStep], heldWeek, searchIds).length === 0) {
          takenNote = `Alle ${romeTime(draft.startsAt) ?? ''} ${memberLabelFor(member, parseMemberFilter(state.memberFilter), state.members)} è già occupato`;
        }
      }
      state.aiNote = proposals.length === 0
        ? (dayKey ? 'Nessuno slot libero quel giorno, prova con un altro giorno.' : 'Nessuno slot libero questa settimana, prova con altri giorni.')
        : (takenNote !== '' ? `${takenNote}: ecco gli orari liberi dopo.` : '');
    } catch (error) {
      const record = error !== null && typeof error === 'object' ? error : {};
      // A newer search or a route away owns the card now: touch nothing.
      if (record.code === 'PHRASE_STALE') return;
      // e98e7a346b37: a late refusal from the space just left never locks or
      // labels the new space — it never refused anything.
      if (seq !== phraseSeq || readSpace() !== askedSpace) return;
      dropPhraseCustomer();
      state.draft = null;
      state.draftNote = '';
      state.proposals = [];
      state.phraseWaiting = false;
      if (record.code === 'PHRASE_STILL_PENDING') {
        // Never «Ricerca non riuscita» on an answer that may be ready: say
        // it is slow, and offer Riprova on the same request.
        console.warn('bo-calendario phrase still pending:', `requestId=${String(record.requestId ?? '')}`, `spaceId=${readSpace()}`);
        state.phrasePending = typeof record.requestId === 'string' ? { requestId: record.requestId, phrase: asked, spaceId: askedSpace } : null;
        state.aiNote = 'La ricerca sta impiegando più del previsto.';
        return;
      }
      const refusal = calendarRefusalText(error);
      if (record.code === 'LLM_SPACE_DISABLED' || record.code === 'LLM_SECRET_UNAVAILABLE') state.aiOff.add(askedSpace);
      state.aiBlocked = aiBlockOf(error);
      if (refusal !== null) console.warn('bo-calendario phrase refused:', String(record.code ?? 'unknown'), `spaceId=${readSpace()}`);
      // backlog:0ffb1dd0 — the waking host names its wait; log the cause
      // (code and space, never the message or personal data) like refusals do.
      const waking = refusal === null && record.code !== 'APPOINTMENTS_AI_DRAFT_IN_PAST' ? wakeSearchText(error) : null;
      if (waking !== null) console.warn('bo-calendario phrase waking:', String(record.code ?? 'unknown'), `spaceId=${readSpace()}`);
      state.aiNote = record.code === 'APPOINTMENTS_AI_DRAFT_IN_PAST'
        ? 'La frase indica un momento già passato: prova con un giorno futuro.'
        : refusal ?? waking ?? humanReadError(error, {
          failed: 'Ricerca non riuscita. Riprova più tardi.',
          notComposed: 'Il calendario non è composto in questo spazio.',
        });
    } finally {
      if (seq === phraseSeq) {
        state.aiLoading = false;
        renderAll();
      }
    }
    if (seq !== phraseSeq) return;
    // A resolved person prefills its single booking identity; with several
    // (or none) the choice stays with the operator on the manual form.
    if (state.draft) {
      const memberText = typeof state.draft.teamMemberId === 'string' ? state.draft.teamMemberId : '';
      const ids = resolveDraftMemberIds(memberText, parseMemberFilter(state.memberFilter), state.members);
      const multiRow = matchDraftMemberRows(memberText, parseMemberFilter(state.memberFilter), state.members).length > 1;
      // backlog:a16726b5ea76 (review accordo-muse-review #1047 P1): the
      // raw drafted name is nobody's identity — with several rows it must
      // not land in the person field (it would book the name itself). The
      // operator picks the person on the menu instead.
      const fillFor = (base) => {
        if (ids.length === 1) return { ...base, teamMemberId: ids[0] };
        if (!multiRow) return base;
        const rest = { ...base };
        delete rest.teamMemberId;
        return rest;
      };
      let fill = fillFor(state.draft);
      // backlog:134f3ed7 — a day-only draft left Inizio/Fine empty («--:--»):
      // every opening proposes a time, so the first free step of the drafted
      // day rides into the form — a real free slot, never an invented
      // midnight. Without a free step the hours stay empty and the note says
      // why («Nessuno slot libero quel giorno»).
      if (draftDayOnly(fill)) {
        const key = draftDayKey(fill);
        const first = key
          ? state.proposals.find((slot) => romeDayKey(slot?.startsAt) === key && romeTime(slot?.startsAt) && romeTime(slot?.endsAt))
          : null;
        if (first) {
          state.draft = { ...state.draft, startsAt: first.startsAt, endsAt: first.endsAt };
          fill = fillFor(state.draft);
        }
      }
      fillManual(fill);
    }
  }

  /** @param {any} draft */
  function renderDraft(draft) {
    const box = el(doc, 'div', { className: 'cal-draft' });
    // backlog:5fbebe8559e9 + backlog:65ed7430: one «when» line for every
    // draft shape — a day without a time reads «orario da scegliere»,
    // never «00:00» and never «?».
    const when = draftWhen(draft);
    box.appendChild(el(doc, 'p', {
      text: `Bozza: ${memberLabelFor(draft.teamMemberId, parseMemberFilter(state.memberFilter), state.members)} · ${when}`,
    }));
    if (draft.notes) box.appendChild(el(doc, 'p', { text: `Nota: ${draft.notes}` }));
    // backlog:913c61ec — production 10/11: the draft card had no way out but
    // a page reload. Annulla closes it in place and books nothing.
    const cancel = uiButton(doc, {
      variant: 'secondary', small: true, label: 'Annulla',
      attrs: { type: 'button', 'data-action': 'phrase-cancel' },
    });
    cancel.addEventListener('click', () => cancelDraft());
    box.appendChild(cancel);
    return box;
  }

  /**
   * backlog:913c61ec — «Annulla» on the draft card: the search in flight is
   * dropped (phraseSeq, like a route away), the draft, its note and its
   * proposals go, and the day and hours the draft wrote into the form are
   * cleared when still untouched — the person too. The phrase,
   * the customer and the service stay, so the operator can fix the sentence
   * and search again. No request is sent.
   */
  function cancelDraft() {
    phraseSeq += 1;
    state.aiLoading = false;
    state.phraseWaiting = false;
    state.phrasePending = null;
    state.draft = null;
    state.draftNote = '';
    state.draftFill = null;
    // backlog:3aabaea07bfe — a customer this draft proposed goes back too:
    // the pick returns to what the form held before, a prefilled search
    // clears only while the operator chose nobody since.
    const draftedCustomer = state.draftCustomer;
    state.draftCustomer = null;
    if (draftedCustomer) {
      if (draftedCustomer.id !== null && draftedCustomer.id !== undefined) {
        if (state.customerPick !== null && state.customerPick?.id === draftedCustomer.id) {
          state.customerPick = draftedCustomer.prior ?? null;
        }
      } else if (draftedCustomer.query && state.customerPick === null && state.customerQuery === draftedCustomer.query) {
        state.customerQuery = '';
        state.customerItems = [];
        state.customerError = null;
      }
    }
    state.proposals = [];
    state.aiNote = '';
    state.phraseNoDraft = false;
    // Each field this draft wrote and nobody changed since goes back to what
    // the form held before the draft (review #735: a value the operator
    // typed equal to the draft is restored, never blanked). A search
    // cancelled before the draft reached the form leaves the form as it was.
    const { values = {}, prior = {} } = state.draftWrote ?? {};
    if (state.manual) {
      const kept = { ...state.manual };
      for (const [name, value] of Object.entries(values)) {
        if (kept[name] === value) kept[name] = typeof prior[name] === 'string' ? prior[name] : '';
      }
      state.manual = kept;
    }
    state.draftWrote = null;
    renderAll();
  }

  /** Live manual values, from the rendered inputs when present. @param {string} name */
  function manualValue(name) {
    const node = state.manualNodes?.[name];
    if (node && typeof node.value === 'string') return node.value;
    const kept = state.manual?.[name];
    return typeof kept === 'string' ? kept : '';
  }

  /**
   * backlog:df55cf25 — the person identity the claim books: the visible
   * field when the operator typed or chose someone, else the opaque
   * identity kept in state. A pipe outsider never paints, so an empty
   * visible field still books the exact drafted subject.
   * @param {any} inputs
   */
  function claimedMember(inputs) {
    const typed = String(inputs.teamMemberId?.value ?? '').trim();
    if (typed !== '') return typed;
    const kept = typeof state.manual?.teamMemberId === 'string' ? state.manual.teamMemberId.trim() : '';
    return kept;
  }

  /**
   * The manual booking customer: picked by name from the search, never typed
   * as an id or a resource (owner 29/10). Without a pick the claim keeps the
   * historical fallback — contact with an empty id, «senza-cliente» downstream.
   */
  function pickedCustomer() {
    const pick = state.customerPick;
    const id = typeof pick?.id === 'string' ? pick.id : '';
    const resource = typeof pick?.resource === 'string' && pick.resource !== '' ? pick.resource : 'contact';
    return { resource, id };
  }

  /**
   * Customer name search for the manual form: the same read-only list the
   * Clienti view pages (`GET /api/customer-data/customers?q=`). The list
   * only serves pages 10, 25 and 50, so the search asks for the smallest
   * page and shows five rows at most. Late answers paint the live results
   * box only — never a full re-render, so the operator keeps typing without
   * losing focus. Stale answers lose the token race and paint nothing.
   * backlog:f6b9d189 (owner 20/11, regression on #1067: «pr» read «Nessun
   * cliente» while the server found 19 — the first page held company-only
   * rows the form hides, and the second page was never asked): when the
   * visible filter empties the page, the search asks for the next pages
   * until five visible rows or no more pages, never «nessun cliente» while
   * the server still has rows to read.
   * @param {unknown} query
   */
  async function searchCustomers(query) {
    const token = ++customerSeq;
    const q = String(query ?? '').trim();
    if (q.length < 2) {
      if (token !== customerSeq) return;
      state.customerItems = [];
      state.customerError = null;
      paintCustomerResults(liveCustomerBox());
      return;
    }
    // The space the search asked in: an answer never paints in another one.
    const askedSpace = readSpace();
    try {
      const spaceId = askedSpace;
      const read = [];
      let page = 1;
      let pages = 1;
      let partial = false;
      let serverTotal = 0;
      // At most five pages of ten: bounded, sequential, same read-only list.
      for (; page <= Math.min(pages, 5); page += 1) {
        const params = new URLSearchParams({ q, page: String(page), pageSize: '10' });
        if (spaceId) params.set('spaceId', spaceId);
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        customerAbort = controller;
        const answer = await client.request(
          `/api/customer-data/customers?${params.toString()}`,
          controller ? { signal: controller.signal } : {},
        );
        if (customerAbort === controller) customerAbort = null;
        if (token !== customerSeq || readSpace() !== askedSpace) return;
        if (Array.isArray(answer?.items)) read.push(...answer.items);
        if (answer?.complete === false) partial = true;
        const answeredTotal = Number(answer?.total ?? 0);
        if (Number.isFinite(answeredTotal) && answeredTotal > serverTotal) serverTotal = answeredTotal;
        const totalPages = Number(answer?.pages ?? 1);
        pages = Number.isFinite(totalPages) && totalPages >= 1 ? Math.floor(totalPages) : 1;
        const visible = read.filter((item) => customerResultVisible(
          item, Array.isArray(item?.searchMatch) ? item.searchMatch : null, q,
        ));
        if (visible.length >= 5) break;
      }
      state.customerItems = read;
      state.customerServerTotal = serverTotal;
      // backlog:d128847d21fc: a list the server read only in part says so,
      // never a flat «nessun cliente».
      state.customerPartial = partial;
      state.customerError = null;
    } catch (error) {
      // An aborted request belongs to a search a newer keystroke replaced.
      if (token !== customerSeq || error?.name === 'AbortError' || readSpace() !== askedSpace) return;
      state.customerPartial = false;
      state.customerItems = [];
      state.customerServerTotal = 0;
      state.customerError = humanReadError(error, {
        failed: 'L’elenco non si è potuto leggere. Riprova più tardi.',
      });
    }
    paintCustomerResults(liveCustomerBox());
  }

  /**
   * The customer-results box currently on screen, if the manual form is
   * still mounted: a re-render (week move, roster, slots) while a search is
   * in flight detaches the captured box, so late answers paint here.
   */
  function liveCustomerBox() {
    return mount.querySelector('[data-role="customer-results"]');
  }

  /**
   * Paint the last customer search into its box: one button per customer
   * carrying the name and nothing else — ids and resources never reach the
   * screen. A click picks the customer and rebuilds the form around the
   * pick, so the claim below books exactly the shown name.
   * backlog:f6b9d189: only results the form can explain stay listed —
   * a blamed field that is visible: the searched words sit in the shown
   * name, or the anchored email/phone motive prints them beside it. A
   * blame the form never shows (its company, or a name blame the name
   * cannot show) leaves the box: «anna» no longer lists a Massimiliano
   * Magrini matched through his company, and a row an older server
   * matched through an unshown field leaves it too.
   * @param {any} box
   */
  function paintCustomerResults(box) {
    if (!box || typeof box.appendChild !== 'function') return;
    while (box.firstChild) box.removeChild(box.firstChild);
    box.scrollTop = 0;
    if (state.customerError) {
      box.appendChild(el(doc, 'p', { className: 'empty', text: state.customerError }));
      return;
    }
    if (String(state.customerQuery ?? '').trim().length < 2) return;
    const query = String(state.customerQuery ?? '');
    // backlog:f6b9d189 (owner 20/11 «pr»): the search may have read several
    // pages — the box still shows five rows at most.
    const explained = state.customerItems.filter((item) => customerResultVisible(
      item, Array.isArray(item?.searchMatch) ? item.searchMatch : null, query,
    )).slice(0, 5);
    if (explained.length === 0) {
      // The server found rows but none the form can explain (company-only
      // matches): honest about the read rows, never a flat «nessun cliente»
      // while the server has more.
      const readAny = state.customerItems.length > 0 || (state.customerServerTotal ?? 0) > 0;
      box.appendChild(el(doc, 'p', {
        className: 'empty',
        text: (state.customerPartial || readAny)
          ? 'Nessun cliente corrisponde tra quelli letti: l’elenco è parziale. Prova con nome o cognome.'
          : 'Nessun cliente corrisponde. Prova con un altro nome.',
      }));
      return;
    }
    // backlog:7d82fd84 (review #678 giro-2 P3): a partial list says so above
    // the buttons too, not only on the empty branch — the operator could
    // otherwise pick a visible name while a better match stays unread past
    // the bound.
    if (state.customerPartial) {
      box.appendChild(el(doc, 'p', {
        className: 'empty',
        text: 'L’elenco è parziale: potrebbero esserci altri clienti oltre quelli letti.',
      }));
    }
    // backlog:3582d91635cb: two customers with the same name read apart —
    // a partial email or phone beside each homonym, never a guess.
    const nameOf = (item) => (typeof item?.name === 'string' && item.name !== '' ? item.name : 'Cliente senza nome');
    const seen = new Map();
    for (const item of explained) seen.set(nameOf(item).toLowerCase(), (seen.get(nameOf(item).toLowerCase()) ?? 0) + 1);
    for (const item of explained) {
      const name = nameOf(item);
      const pick = uiSecondaryButton(doc, name);
      const match = Array.isArray(item?.searchMatch) ? item.searchMatch : customerLocalBlame(item, query);
      // backlog:f6b9d189 (owner 20/11 «-note@»/«.dan» nascosti nei puntini):
      // when the name does not explain the query the anchored motive wins
      // even between homonyms — the disambiguator («pr…@») would hide the
      // matched piece. It falls back to the disambiguator only when no
      // motive can print it.
      const motive = customerNameExplains(item, match, query) ? null : customerMatchReason(item, match, query);
      const hint = (seen.get(name.toLowerCase()) ?? 0) > 1
        ? (motive ?? customerHint(item, explained))
        : motive;
      if (hint !== null) {
        pick.appendChild(el(doc, 'span', { className: 'cal-customer-hint', text: ` · ${hint}` }));
      }
      pick.addEventListener('click', () => {
        // Review #690 (P2): the choice ends the search — no pending timer or
        // request in flight reads again after it.
        cancelCustomerSearch();
        // backlog:134f3ed7 + backlog:1e3393038b8b — the pick fills one
        // datum, never the note: a missing-data note stays (recomputed on
        // the repaint below) while other data is still missing.
        if (!state.bookingNoteMissing) state.bookingNote = '';
        state.customerPick = {
          resource: typeof item?.resource === 'string' && item.resource !== '' ? item.resource : 'contact',
          id: typeof item?.id === 'string' ? item.id : '',
          name,
        };
        state.customerQuery = '';
        state.customerItems = [];
        state.customerError = null;
        renderAll();
      });
      box.appendChild(pick);
    }
  }

  /** Price text to integer minor units, or null when empty — the manual form's own rule. @param {unknown} raw */
  function priceToCents(raw) {
    const price = String(raw ?? '').replace(',', '.');
    return price === '' ? null : Math.round(Number(price) * 100);
  }

  /**
   * A proposal Conferma (row or ghost) books through confirmBooking: the
   * claim is the manual form the operator sees, with the slot's person and
   * times. The source key binds member, slot and customer, so a retry or a
   * double click replays instead of double-booking.
   * @param {{teamMemberId?: unknown, startsAt?: unknown, endsAt?: unknown}} [slotFill]
   */
  function reopenManual(slotFill) {
    if (slotFill) {
      const fillMember = typeof slotFill.teamMemberId === 'string' ? slotFill.teamMemberId : '';
      const fillDate = romeDayKey(slotFill.startsAt);
      const fillStartMin = romeMinutes(slotFill.startsAt);
      const fillEndMin = romeMinutes(slotFill.endsAt);
      const manual = { ...(state.manual ?? {}) };
      if (fillMember !== '') manual.teamMemberId = fillMember;
      if (typeof fillDate === 'string' && fillDate !== '') manual.date = fillDate;
      if (fillStartMin !== null) manual.start = minutesLabel(fillStartMin);
      if (fillEndMin !== null) manual.end = minutesLabel(fillEndMin);
      state.manual = manual;
    }
    if (!state.manualOpen) {
      state.manualOpen = true;
      ensureManualDefaults();
    }
  }

  /**
   * A proposal Conferma (row or ghost) books through confirmBooking: the
   * claim is the manual form the operator sees, with the slot's person and
   * times. The source key binds member, slot and customer, so a retry or a
   * double click replays instead of double-booking.
   * @param {{teamMemberId?: unknown, startsAt?: unknown, endsAt?: unknown}} slot
   */
  async function confirmSlot(slot) {
    await ensureServices();
    const member = typeof slot?.teamMemberId === 'string' ? slot.teamMemberId : '';
    const startsAt = typeof slot?.startsAt === 'string' ? slot.startsAt : '';
    const endsAt = typeof slot?.endsAt === 'string' ? slot.endsAt : '';
    if (member === '' || startsAt === '' || endsAt === '') {
      state.aiNote = 'Questo slot non è più valido: cerca di nuovo gli slot.';
      renderAll();
      return;
    }
    // backlog:a16726b5ea76 (review accordo-muse-review #1047 P1): a slot
    // spanning several rows never books here — even a crafted call lands
    // on this refusal, and the operator picks the person in the form.
    if (slot?.personChoiceRequired === true) {
      state.aiNote = 'Con questo nome ci sono più persone: scegli nel modulo «Nuovo appuntamento» e conferma da lì.';
      renderAll();
      return;
    }
    // Team visibility (backlog:9aa5c073): the slot Conferma books the claim
    // the operator sees — the live select value, like the manual Conferma.
    const slotVisibility = manualValue('visibility');
    const claim = bookingClaim({
      spaceId: readSpace(),
      customer: pickedCustomer(),
      teamMemberId: member,
      serviceKey: serviceKeyFor(manualValue('serviceKey'), state.services),
      priceCents: priceToCents(manualValue('price')),
      startsAt,
      endsAt,
      notes: manualValue('notes') === '' ? null : manualValue('notes'),
      visibility: slotVisibility === '' ? undefined : slotVisibility,
      location: manualValue('location') === '' ? null : manualValue('location'),
      locationUrl: manualValue('locationUrl') === '' ? null : manualValue('locationUrl'),
    });
    state.confirmed = null;
    state.serviceError = '';
    if (servicesBlockBooking(claim.serviceKey)) {
      state.aiNote = state.servicesMode === 'failed'
        ? 'I servizi prenotabili non si sono potuti leggere: riprova tra poco.'
        : 'Scegli il servizio dal listino nel modulo «Nuovo appuntamento», poi conferma.';
      // The note names the form: reopen it even when shut, and keep the
      // missing-data note there too.
      state.bookingNote = state.servicesMode === 'failed'
        ? 'I servizi prenotabili non si sono potuti leggere: riprova tra poco, nessuna prenotazione parte senza.'
        : 'Mancano dei dati: servizio. Sceglilo dal listino e conferma.';
      reopenManual({ teamMemberId: member, startsAt, endsAt });
      renderAll();
      return;
    }
    const presend = servicePresendError(claim.serviceKey);
    if (presend !== null) {
      // A typed service the server could never book (backlog:9a853f44,
      // production 07/11): said under the field before anything is sent —
      // never a 400 with «Riprova più tardi».
      state.serviceError = presend;
      state.aiNote = CONFIRM_SERVICE_NOTE;
      state.bookingNote = 'Prenotazione non riuscita: scegli un servizio dal listino.';
      reopenManual({ teamMemberId: member, startsAt, endsAt });
      renderAll();
      return;
    }
    // backlog:9ff9a9ee1fea — a link without its place label never leaves
    // the row either: the detail hangs the link on the label.
    const slotPlace = placeRefusal(claim);
    if (slotPlace !== null) {
      state.aiNote = slotPlace;
      renderAll();
      return;
    }
    // Same in-flight rule as the manual Conferma (review #657): the queued
    // write can take a while, the stale draft note never stays on screen.
    state.draftNote = '';
    state.aiNote = 'Prenotazione in corso…';
    renderAll();
    try {
      const booked = await client.request('/api/appointments/confirm', {
        method: 'POST',
        body: { ...claim, confirmed: true },
      });
      if (booked?.decision === 'booked') {
        markBooked(booked.appointment ?? claim);
      } else {
        state.aiNote = 'Registrata come proposta: lo spazio non fissa in automatico.';
      }
    } catch (error) {
      const refusal = calendarRefusalText(error);
      if (refusal !== null && isServiceRefusal(error)) {
        // The cause is the service field: say it there, and point at it here.
        state.serviceError = refusal;
        state.aiNote = CONFIRM_SERVICE_NOTE;
        state.bookingNote = 'Prenotazione non riuscita: scegli un servizio dal listino.';
        reopenManual({ teamMemberId: member, startsAt, endsAt });
      } else {
        state.aiNote = humanWriteError(error, {
          failed: CONFIRM_FORM_NOTE,
          notComposed: 'Il calendario non è composto in questo spazio.',
        });
        reopenManual({ teamMemberId: member, startsAt, endsAt });
      }
    }
    renderAll();
    reloadAfterBooking();
  }

  /** @param {unknown} error */
  function isServiceRefusal(error) {
    const record = error !== null && typeof error === 'object' ? /** @type {any} */ (error) : {};
    return record.code === 'BO_APPOINTMENT_SERVICE_REFUSED' || record.details?.field === 'serviceKey';
  }

  /**
   * backlog:134f3ed7 — like Google Calendar: after a «booked» answer the
   * «Nuovo appuntamento» form closes and the new event shows highlighted.
   * No «Prenotato» line stays in a panel covering the day, and no old panel
   * survives leaving and returning: every draft note, proposal and form
   * value goes, the week moves to the booked day, and the reload selects
   * the new event once it paints.
   * @param {any} appointment
   */
  /**
   * backlog:134f3ed7 — the just-booked row rides the painted week: the new
   * block shows on the next paint, even before the reload lands or when the
   * reloaded week does not carry the id yet. Only the booked day inside the
   * painted week and its existing member group, added only when the id is
   * missing — never an invented row, never another member's lane, and never
   * replacing the authoritative server row when the id is already there.
   */
  function carryBookedRow() {
    const booked = state.confirmed;
    const id = typeof booked?.id === 'string' && booked.id !== '' ? booked.id : null;
    const member = typeof booked?.teamMemberId === 'string' && booked.teamMemberId !== '' ? booked.teamMemberId : null;
    if (member === null) return;
    if (!state.week || !Array.isArray(state.week.members)) return;
    const day = romeDayKey(booked?.startsAt);
    if (!day || !state.weekKeys.includes(day)) return;
    const group = state.week.members.find((entry) => entry?.teamMemberId === member);
    if (!group || !Array.isArray(group.appointments)) return;
    if (id === null) {
      // backlog:134f3ed7 (seguito 18/11) — the confirm answer carries no id
      // (production bridge): the booked time rides instead. A server row
      // with the same time already there wins, booked or cancelled — never
      // a duplicate, never a phantom over a cancellation.
      const start = typeof booked?.startsAt === 'string' && booked.startsAt !== '' ? booked.startsAt : null;
      if (start === null) return;
      if (group.appointments.some((row) => String(row?.startsAt ?? '') === start)) return;
      const appointments = [...group.appointments, booked];
      state.week = {
        ...state.week,
        members: state.week.members.map((entry) => (entry === group ? { ...entry, appointments } : entry)),
      };
      return;
    }
    const at = group.appointments.findIndex((row) => String(row?.id ?? '') === id);
    // backlog:134f3ed7 (arbitrato 17/11, review Muse #1001 giro 2) — the
    // reloaded server week is authoritative: when the id is already there
    // the server row wins and this function changes nothing (a row cancelled
    // elsewhere must never paint booked again). The local copy rides only
    // when the id is still missing (read lag).
    if (at >= 0) return;
    // Never mutate the loaded week in place (tests share the stub object):
    // rebuild the group, so only the painted state changes.
    const appointments = [...group.appointments, booked];
    state.week = {
      ...state.week,
      members: state.week.members.map((entry) => (entry === group ? { ...entry, appointments } : entry)),
    };
  }

  function markBooked(appointment) {
    state.confirmed = appointment ?? null;
    state.selection = null;
    state.manualOpen = false;
    state.manual = null;
    state.manualRecurrence = null;
    state.draft = null;
    state.draftNote = '';
    state.draftFill = null;
    state.draftWrote = null;
    state.draftCustomer = null;
    state.proposals = [];
    state.aiNote = '';
    state.bookingNote = '';
    state.bookingNoteMissing = false;
    state.serviceError = '';
    state.customerPick = null;
    state.customerQuery = '';
    state.customerItems = [];
    state.customerError = null;
    state.customerPartial = false;
    state.selectedId = null;
    state.manualTyped.clear();
    resetPopSteps();
    state.moveNote = '';
    const id = typeof appointment?.id === 'string' && appointment.id !== '' ? appointment.id : null;
    const member = typeof appointment?.teamMemberId === 'string' && appointment.teamMemberId !== '' ? appointment.teamMemberId : null;
    state.pendingEventId = id;
    state.pendingEventMember = member;
    state.pendingEventStart = typeof appointment?.startsAt === 'string' && appointment.startsAt !== '' ? appointment.startsAt : null;
    const day = romeDayKey(appointment?.startsAt);
    if (day && !state.weekKeys.includes(day)) {
      state.weekKeys = romeWeekKeys(new Date(`${day}T12:00:00Z`));
      state.week = null;
    }
    // backlog:134f3ed7 — the new block reads highlighted on the next paint:
    // the selection names it now and its row rides the painted week, so the
    // grid shows it before the reload lands. The reload reconciles.
    if (id !== null) {
      state.selectedId = id;
      carryBookedRow();
    } else if (member !== null && state.pendingEventStart !== null) {
      // backlog:134f3ed7 (seguito 18/11) — the confirm answer carries no id
      // (production bridge): the highlight falls back to the booked time and
      // person until the reload adopts the server row with the same time.
      state.selectedId = null;
      carryBookedRow();
    }
  }

  /** Reload the week after a booking, so the new event paints on the grid. */
  async function reloadAfterBooking() {
    if (!state.confirmed) return;
    const members = parseMemberFilter(state.memberFilter);
    if (members.length > 0) {
      void loadWeek(members);
      return;
    }
    // backlog:134f3ed7 — the filter may read empty (roster unreadable, the
    // operator cleared it): the booked member still scopes the reload, so
    // the new block paints and highlights instead of never reloading.
    if (state.pendingEventMember !== null) void loadWeek([state.pendingEventMember]);
    else renderAll();
  }

  /**
   * The manual form's customer block: a name search, never an id or a
   * resource field (owner 29/10 gap). Without a pick the operator types at
   * least two letters into the shared search field and picks one of the
   * five name buttons; with a pick the block names the chosen customer and
   * offers «Cambia cliente» to search again. Ids and resources never reach
   * the screen — they ride the claim from `pickedCustomer()` only.
   * @param {any} form
   */
  /**
   * backlog:6e6750ff8163 — every field of «Nuovo appuntamento» carries its
   * visible label (Cliente, Persona del team, Servizio, Prezzo, Giorno,
   * Inizio, Fine, Luogo, Link riunione, Note): a placeholder alone vanishes
   * as soon as the field holds a value («1.00» read as nothing). The label
   * wraps its control, so a click on the words focuses the field and screen
   * readers name it.
   * @param {string} label @param {any} control @param {{wide?: boolean}} [options]
   */
  function fieldBox(label, control, { wide = false } = {}) {
    const box = el(doc, 'label', { className: `cal-field${wide ? ' cal-field-wide' : ''}` });
    box.appendChild(el(doc, 'span', { className: 'cal-field-label', text: label }));
    box.appendChild(control);
    return box;
  }

  function renderCustomerPick(form) {
    const pick = state.customerPick;
    if (pick && typeof pick?.name === 'string') {
      // backlog:b0788e62ace6: the picked customer keeps the «Cliente» label
      // the search field carries, so the form reads its eight labels in
      // every state; the name sits under it, «Cambia cliente» beside.
      const field = el(doc, 'div', {
        className: 'cal-field cal-field-wide',
        attrs: { role: 'group', 'aria-labelledby': 'cal-customer-label', 'data-role': 'customer-field' },
      });
      field.appendChild(el(doc, 'span', { className: 'cal-field-label', attrs: { id: 'cal-customer-label' }, text: 'Cliente' }));
      const picked = el(doc, 'div', { className: 'cal-customer-picked' });
      picked.appendChild(el(doc, 'p', { attrs: { 'data-role': 'customer-pick' }, text: pick.name }));
      field.appendChild(picked);
      form.appendChild(field);
      const change = uiSecondaryButton(doc, 'Cambia cliente');
      change.addEventListener('click', () => {
        // Review #690 (P2): a search still pending never lands after the reset.
        cancelCustomerSearch();
        // backlog:134f3ed7 + backlog:1e3393038b8b — the reset is an edit: it
        // drops the customer, so a missing-data note stays for the repaint
        // to recompute instead of going with the click.
        if (!state.bookingNoteMissing) state.bookingNote = '';
        state.customerPick = null;
        state.customerQuery = '';
        state.customerItems = [];
        state.customerError = null;
        renderAll();
      });
      picked.appendChild(change);
      state.manualFirst = change;
      return;
    }
    // A short placeholder: the label says what the field is, so the hint
    // never gets cut on the 340 px popover.
    const search = uiSearchField(doc, {
      name: 'customerSearch',
      placeholder: 'Cerca per nome…',
      value: state.customerQuery,
    });
    const box = el(doc, 'div', {
      className: 'cal-customer-results',
      attrs: { 'data-role': 'customer-results' },
    });
    const field = search.querySelector('input');
    if (field) {
      field.addEventListener('input', () => {
        state.customerQuery = String(field.value ?? '');
        scheduleCustomerSearch(state.customerQuery);
      });
    }
    form.appendChild(fieldBox('Cliente', search, { wide: true }));
    form.appendChild(box);
    paintCustomerResults(box);
    if (field) state.manualFirst = field;
  }

  /**
   * BO-F6-11 fetta 9 (backlog:5fbebe8559e9, owner 29/10: never an id the
   * operator types blind): the manual form's person is a choice among the
   * known team — the same names the Team card toggles (named filter ids plus
   * roster subjects), through the design-system select, so the claim still
   * carries the opaque identity the server books. With nobody known, or when
   * a phrase draft names someone outside the known team, the plain «Persona
   * del team» text field stays so nothing the operator or the AI named is
   * lost. An empty choice books nothing: the server requires the person and
   * the form answers in plain words.
   * @param {any} form
   * @returns {any} the live teamMemberId node (the select, or the fallback input)
   */
  function renderPersonChoice(form) {
    const named = parseMemberFilter(state.memberFilter);
    const rows = personRows(named, state.hiddenMembers, state.members);
    const draftPerson = typeof state.draftFill?.teamMemberId === 'string' ? state.draftFill.teamMemberId : '';
    const keptPerson = typeof state.manual?.teamMemberId === 'string' ? state.manual.teamMemberId : '';
    const groupOf = (subject) => rows.find((row) => row.ids.includes(subject)) ?? null;
    // The incoming draft decides the control: a draft naming someone outside
    // the known team paints the fallback field, even when a previous choice
    // is kept — otherwise the draft id would be assigned to a select with no
    // matching option, the browser would clear it, and the snapshot would
    // save an empty person, losing the drafted identity (fetta 10, P2 di #481).
    const draftKnown = draftPerson === '' || rows.length === 0 || groupOf(draftPerson) !== null;
    const current = draftKnown ? (keptPerson !== '' ? keptPerson : draftPerson) : draftPerson;
    const known = rows.length > 0 && (current === '' || groupOf(current) !== null);
    if (!known) {
      const input = el(doc, 'input', { attrs: { type: 'text', name: 'teamMemberId', placeholder: 'Persona del team' } });
      if (current !== '' && !isTechnicalMemberText(current)) input.value = current;
      if (current !== '' && isTechnicalMemberText(current)) {
        // A pipe id never paints: the visible field stays empty while the
        // opaque identity rides in state for the claim only.
        state.manual = { ...(state.manual ?? {}), teamMemberId: current };
      }
      input.addEventListener('input', () => {
        state.manual = { ...(state.manual ?? {}), teamMemberId: String(input.value ?? '') };
        state.manualTyped.add('teamMemberId');
      });
      form.appendChild(fieldBox('Persona del team', input, { wide: true }));
      return input;
    }
    // One option per PERSON under the person label (backlog:810ed0bf:
    // the Team card and this menu read the same personRows, so three
    // identities of Dan are one «Dan» here too). The row's option carries
    // the exact chosen or drafted subject — never the row primary — so
    // the claim books precisely the identity the operator or the AI
    // named, with no silent remap to another opaque subject.
    const currentRow = current === '' ? null : groupOf(current);
    const shown = current;
    const options = [{ value: '', label: 'Scegli una persona…' },
      ...rows.map((row) => ({
        value: currentRow === row && current !== '' ? current : row.id,
        label: row.label,
      }))];
    const wrap = uiSelect(doc, { name: 'teamMemberId', value: shown, options });
    const select = wrap.querySelector('select');
    if (select) {
      if (shown !== '') select.value = shown;
      const track = () => {
        state.manual = { ...(state.manual ?? {}), teamMemberId: String(select.value ?? '') };
        // Review #818 (P2): a person the operator chose is their own work.
        state.manualTyped.add('teamMemberId');
      };
      select.addEventListener('input', track);
      select.addEventListener('change', track);
      form.appendChild(fieldBox('Persona del team', wrap, { wide: true }));
      return select;
    }
    form.appendChild(fieldBox('Persona del team', wrap, { wide: true }));
    return wrap;
  }

  /**
   * backlog:810ed0bf — the manual form's service field: a menu of the
   * bookable catalog singles (the same singles rule the booking worker
   * applies, read once with the week labels), never free text. The first
   * entry is preselected — the first bookable single, the same singles
   * rule the worker's default-service is confirmed against — and the price
   * field prefills from the chosen entry. The price follows every service
   * change; a typed price sticks until the service changes again. Without
   * a readable catalog the old typed field stays, and the server refuses
   * unknown keys in Italian under the field.
   * @param {any} form @param {any} priceInput
   */
  function renderServiceChoice(form, priceInput) {
    const bookable = Array.isArray(state.catalogServices) ? state.catalogServices : null;
    const paintUnder = (node) => {
      if (state.serviceError) {
        // Production 07/11: a refused service names its cause under the
        // field, never «Riprova più tardi». The hint clears on input AND
        // on change: a menu switch fires change only, and a stale refusal
        // must never stay painted under the newly chosen service.
        const hint = el(doc, 'small', { className: 'field-error', attrs: { role: 'alert', 'data-role': 'service-error' }, text: state.serviceError });
        node.setAttribute('aria-invalid', 'true');
        const clear = () => {
          state.serviceError = '';
          hint.setAttribute('class', 'field-error hidden');
          node.setAttribute('aria-invalid', 'false');
        };
        node.addEventListener('input', clear);
        node.addEventListener('change', clear);
        form.appendChild(hint);
      }
    };
    // Review #805: with a served list (or a served list that failed) the
    // service is never free text — a typed name could mint a key the
    // worker refuses. A failed or empty list blocks the field with why.
    if (state.servicesMode === 'failed' || (state.servicesMode === 'served' && (bookable === null || bookable.length === 0))) {
      const failed = state.servicesMode === 'failed';
      const wrap = uiSelect(doc, {
        name: 'serviceKey', value: '',
        options: [{ value: '', label: failed ? 'Servizi non disponibili' : 'Nessun servizio prenotabile' }],
      });
      const select = wrap.querySelector('select') ?? wrap;
      select.value = '';
      select.setAttribute('disabled', 'disabled');
      form.appendChild(fieldBox('Servizio', wrap, { wide: true }));
      form.appendChild(el(doc, 'small', {
        className: 'field-error',
        attrs: { role: 'alert', 'data-role': 'services-blocked' },
        text: failed
          ? 'I servizi prenotabili non si sono potuti leggere: riprova tra poco, nessuna prenotazione parte senza.'
          : 'Nessun servizio prenotabile nel listino: aggiungine uno in Catalogo.',
      }));
      return select;
    }
    if (bookable === null || bookable.length === 0) {
      const input = el(doc, 'input', { attrs: { type: 'text', name: 'serviceKey', placeholder: 'Servizio' } });
      if (state.manual?.serviceKey != null) input.value = String(state.manual.serviceKey);
      input.addEventListener('input', () => {
        state.manual = { ...(state.manual ?? {}), serviceKey: String(input.value ?? '') };
        state.manualTyped.add('serviceKey');
      });
      form.appendChild(fieldBox('Servizio', input, { wide: true }));
      paintUnder(input);
      return input;
    }
    const kept = typeof state.manual?.serviceKey === 'string' ? state.manual.serviceKey : '';
    const drafted = typeof state.draftFill?.serviceKey === 'string' ? state.draftFill.serviceKey : '';
    const wanted = kept !== '' ? kept : drafted;
    // A kept or drafted service is never replaced by a default: the match
    // is case-insensitive (plus the catalog-name mapping), and an unknown
    // key keeps the typed value in a text field instead of booking a
    // service the operator never chose. backlog:6e6750ff8163: with nothing
    // kept and nothing drafted the menu starts on «Scegli il servizio» —
    // never the first catalog entry, which on a real listino was a test
    // product — unless the listino holds exactly one bookable service,
    // like the scheda's «Nuovo appuntamento» window.
    const mapped = serviceKeyFor(wanted, state.services);
    const match = bookable.find((entry) => entry.key === wanted)
      ?? bookable.find((entry) => entry.key === wanted.toLowerCase())
      ?? bookable.find((entry) => entry.key === mapped)
      ?? (wanted === '' && bookable.length === 1 ? bookable[0] : null);
    if (match === null && wanted !== '' && state.servicesMode === 'served') {
      // A kept or drafted service the served list does not hold (#805): the
      // menu asks for a choice on its placeholder, never a free-text key.
      state.manual = { ...(state.manual ?? {}), serviceKey: '' };
    } else if (match === null && wanted !== '') {
      const input = el(doc, 'input', { attrs: { type: 'text', name: 'serviceKey', placeholder: 'Servizio' } });
      input.value = wanted;
      state.manual = { ...(state.manual ?? {}), serviceKey: wanted };
      input.addEventListener('input', () => {
        state.manual = { ...(state.manual ?? {}), serviceKey: String(input.value ?? '') };
        state.manualTyped.add('serviceKey');
      });
      form.appendChild(fieldBox('Servizio', input, { wide: true }));
      paintUnder(input);
      return input;
    }
    const priceText = (entry) => formatPriceCents(entry.priceCents) ?? '';
    const options = [
      ...(match === null ? [{ value: '', label: 'Scegli il servizio' }] : []),
      ...bookable.map((entry) => ({
        value: entry.key,
        label: serviceOptionLabel(entry),
      })),
    ];
    const chosenKey = match === null ? '' : match.key;
    const wrap = uiSelect(doc, { name: 'serviceKey', value: chosenKey, options });
    const select = wrap.querySelector('select') ?? wrap;
    select.value = chosenKey;
    const track = () => {
      const chosen = bookable.find((entry) => entry.key === String(select.value ?? '')) ?? null;
      state.manual = { ...(state.manual ?? {}), serviceKey: String(select.value ?? '') };
      // Review #818 (P2): a service the operator chose is their own work.
      state.manualTyped.add('serviceKey');
      if (chosen !== null && priceInput) {
        priceInput.value = priceText(chosen);
        state.manual = { ...(state.manual ?? {}), price: priceInput.value };
      } else if (chosen === null && priceInput) {
        // Back on «Scegli il servizio» (review #790, Muse P2): no service,
        // no price — never the price of a service nobody chose any more.
        priceInput.value = '';
        state.manual = { ...(state.manual ?? {}), price: '' };
      }
    };
    select.addEventListener('input', track);
    select.addEventListener('change', track);
    // The default is already chosen (backlog:810ed0bf): the price paints
    // with it unless the operator already typed their own price. The
    // default never lands in state: the claim, the snapshot and the next
    // render all read the live menu, so a preselect stored here could
    // never shadow a later draft as a «kept» choice (a kept choice is
    // only what the operator or an absorbed draft actually set).
    if (match !== null && priceInput && (typeof state.manual?.price !== 'string' || state.manual.price === '')) {
      priceInput.value = priceText(match);
      state.manual = { ...(state.manual ?? {}), price: priceInput.value };
    }
    form.appendChild(fieldBox('Servizio', wrap, { wide: true }));
    paintUnder(select);
    return select;
  }

  /**
   * backlog:0f2ae629e09b — the «Si ripete» choices of the manual form:
   * «Non si ripete» first, then the options computed from the chosen day.
   * The form paints from a YYYY-MM-DD Rome day, so the weekday and the
   * month position come straight from that day. No regex literals here
   * (backlog:b545aca18b8f: the pilot serves the /bo client through a pass
   * that cuts `//`, so a literal holding it breaks the whole shell).
   * @param {string} dayKey
   */
  function recurrenceChoiceLabels(dayKey) {
    const weekdays = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
    const raw = String(dayKey ?? '');
    const parts = raw.split('-');
    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const date = Number(parts[2]);
    const ok = parts.length === 3 && raw.length === 10
      && Number.isSafeInteger(year) && Number.isSafeInteger(month) && Number.isSafeInteger(date)
      && month >= 1 && month <= 12 && date >= 1 && date <= 31
      && !Number.isNaN(Date.parse(`${raw}T12:00:00Z`));
    if (!ok) {
      return [
        { value: 'none', label: 'Non si ripete' },
        { value: 'daily', label: 'Ogni giorno' },
        { value: 'weekly', label: 'Ogni settimana' },
        { value: 'monthly', label: 'Ogni mese' },
        { value: 'yearly', label: 'Ogni anno' },
        { value: 'weekdays', label: 'Tutti i giorni feriali (lun-ven)' },
        { value: 'custom', label: 'Personalizza…' },
      ];
    }
    const months = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
    const weekday = new Date(Date.UTC(year, month - 1, date)).getUTCDay();
    const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const nth = Math.floor((date - 1 - ((weekday - firstWeekday + 7) % 7)) / 7) + 1;
    return [
      { value: 'none', label: 'Non si ripete' },
      { value: 'daily', label: 'Ogni giorno' },
      { value: 'weekly', label: `Ogni settimana di ${weekdays[weekday]}` },
      { value: 'monthly', label: `Ogni mese il ${nth}° ${weekdays[weekday]}` },
      { value: 'yearly', label: `Ogni anno il ${date} ${months[month - 1]}` },
      { value: 'weekdays', label: 'Tutti i giorni feriali (lun-ven)' },
      { value: 'custom', label: 'Personalizza…' },
    ];
  }

  /**
   * backlog:0f2ae629e09b — how many appointments one honest click books.
   * DECISION (to be confirmed): the manual form has no end picker yet (the
   * count/until control is a follow-up), so every series the form sends
   * ends after 12 occurrences — bounded, and the row below «Si ripete»
   * says so. The server refuses an open-ended rule naming `recurrence`.
   */
  const MANUAL_RECURRENCE_DEFAULT_COUNT = 12;
  /**
   * backlog:0f2ae629e09b — the recurrence rule the manual form will book.
   * Null is «Non si ripete»; anything else is the validated kind plus its
   * end, so the claim can never fan out to hundreds of rows. With a
   * linked Google Calendar the form never sends a series.
   */
  function recurrenceRuleFromState() {
    // ARBITRATO 17/11 (backlog:0f2ae629e09b): con Google Calendar collegato
    // la serie non si conferma — il form non ne manda mai una.
    // Fail-closed (review giro 2): la serie parte solo quando il profilo
    // dice esplicitamente che il calendario NON è collegato; con stato
    // ignoto (profilo ancora in lettura o illeggibile) non parte mai.
    if (state.calendar?.connected !== false) return null;
    const rec = state.manualRecurrence;
    if (rec === null || rec === undefined || typeof rec !== 'object') return null;
    const kind = String(rec.kind ?? 'none');
    if (kind === '' || kind === 'none') return null;
    if (kind !== 'custom') return { kind, count: MANUAL_RECURRENCE_DEFAULT_COUNT };
    // «Personalizza…»: interval, unit, weekdays and an end the operator chose.
    const interval = Math.max(1, Math.min(99, Math.trunc(Number(rec.interval ?? 1)) || 1));
    const unit = ['day', 'week', 'month', 'year'].includes(String(rec.unit)) ? String(rec.unit) : 'week';
    const rule = { kind, interval, unit };
    if (unit === 'week' && Array.isArray(rec.days) && rec.days.length > 0) rule.days = [...rec.days];
    const until = String(rec.until ?? '');
    if (String(rec.endMode ?? 'count') === 'until' && until !== '') rule.until = until;
    else {
      const count = Math.trunc(Number(rec.count ?? MANUAL_RECURRENCE_DEFAULT_COUNT));
      rule.count = count >= 1 && count <= 365 ? count : MANUAL_RECURRENCE_DEFAULT_COUNT;
    }
    return rule;
  }

  /**
   * backlog:0f2ae629e09b — the «Si ripete» row of the manual form: the
   * four choices with the labels computed from the chosen day.
   * @param {any} form
   */
  function renderRecurrenceChoice(form) {
    const rec = state.manualRecurrence !== null && typeof state.manualRecurrence === 'object'
      ? state.manualRecurrence : { kind: 'none' };
    const dayKey = String(state.manual?.date ?? '');
    const wrap = uiSelect(doc, {
      name: 'recurrence', value: String(rec.kind ?? 'none'), options: recurrenceChoiceLabels(dayKey),
    });
    const select = wrap.querySelector('select') ?? wrap;
    // Explicit: the fake DOM in tests has no first-option default, and the
    // claim reads this node — the painted choice and the node agree.
    select.value = String(rec.kind ?? 'none');
    const trackKind = () => {
      state.manualRecurrence = { ...state.manualRecurrence, kind: String(select.value ?? 'none') };
      state.manualTyped.add('recurrence');
      if (!state.bookingNoteMissing) state.bookingNote = '';
      renderAll();
    };
    select.addEventListener('input', trackKind);
    select.addEventListener('change', trackKind);
    form.appendChild(fieldBox('Si ripete', wrap, { wide: true }));
    // The labels follow the chosen day: a day picked after the choice
    // renames «Ogni settimana di …» in place, without losing the choice.
    // Registered before the fail-closed return below so the dated labels
    // keep following the day even while the choice is disabled.
    const dayInput = form.querySelector?.('input[name="date"]') ?? null;
    if (dayInput && typeof dayInput.addEventListener === 'function') {
      dayInput.addEventListener('input', () => {
        const labels = recurrenceChoiceLabels(String(dayInput.value ?? ''));
        const options = select.findAll ? select.findAll('option') : [...(select.childNodes ?? [])].filter((node) => node.tagName === 'OPTION');
        for (const option of options) {
          const hit = labels.find((entry) => entry.value === option.getAttribute('value'));
          if (hit) option.textContent = hit.label;
        }
      });
    }
    // ARBITRATO 17/11 (backlog:0f2ae629e09b): con Google Calendar collegato
    // le ricorrenze arrivano presto — «Si ripete» resta su «Non si ripete»
    // e disattivato, con la riga che dice perché. Fail-closed (review giro
    // 2): finché il profilo non dice esplicitamente che il calendario non
    // è collegato, la scelta resta disattivata.
    if (state.calendar?.connected !== false) {
      state.manualRecurrence = { kind: 'none' };
      select.value = 'none';
      select.setAttribute('disabled', 'disabled');
      const note = el(doc, 'div', { attrs: { 'data-role': 'recurrence-linked-note' } });
      note.textContent = state.calendar?.connected === true
        ? 'Con Google Calendar collegato le ricorrenze arrivano presto: per ora un appuntamento alla volta.'
        : 'Le ricorrenze si attivano quando il profilo conferma che Google Calendar non è collegato.';
      form.appendChild(note);
      return select;
    }
    // backlog:0f2ae629e09b — the end one click books is painted, not just
    // sent: the operator sees how many appointments «Si ripete» creates
    // before pressing Conferma. No end picker yet (follow-up).
    if (String(select.value ?? 'none') === 'custom') {
      const box = el(doc, 'div', { attrs: { 'data-role': 'recurrence-custom' } });
      const patch = (change) => { state.manualRecurrence = { ...state.manualRecurrence, ...change }; };
      const numberInput = (name, value, min, max, label, key) => {
        const input = el(doc, 'input', { attrs: { type: 'number', name, min: String(min), max: String(max) } });
        input.value = String(value);
        const read = () => patch({ [key]: Number(input.value) });
        input.addEventListener('input', read);
        input.addEventListener('change', read);
        form.appendChild(fieldBox(label, input, {}));
      };
      numberInput('recurrenceInterval', rec.interval ?? 1, 1, 99, 'Ripeti ogni', 'interval');
      const unitWrap = uiSelect(doc, {
        name: 'recurrenceUnit', value: String(rec.unit ?? 'week'),
        options: [{ value: 'day', label: 'giorni' }, { value: 'week', label: 'settimane' }, { value: 'month', label: 'mesi' }, { value: 'year', label: 'anni' }],
      });
      const unitSelect = unitWrap.querySelector('select') ?? unitWrap;
      unitSelect.value = String(rec.unit ?? 'week');
      const readUnit = () => { patch({ unit: String(unitSelect.value ?? 'week') }); renderAll(); };
      unitSelect.addEventListener('change', readUnit);
      form.appendChild(fieldBox('Unità', unitWrap, {}));
      if (String(rec.unit ?? 'week') === 'week') {
        const names = ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
        const chosen = Array.isArray(rec.days) ? rec.days : [];
        const row = el(doc, 'div', { attrs: { 'data-role': 'recurrence-days' } });
        names.forEach((name, index) => {
          const box = el(doc, 'input', { attrs: { type: 'checkbox', name: 'recurrenceDay', value: String(index + 1) } });
          box.checked = chosen.includes(index + 1);
          box.addEventListener('change', () => {
            const now = new Set(Array.isArray(state.manualRecurrence?.days) ? state.manualRecurrence.days : []);
            if (box.checked) now.add(index + 1); else now.delete(index + 1);
            patch({ days: [...now].sort((a, b) => a - b) });
          });
          const lab = el(doc, 'label', { text: name });
          lab.appendChild(box);
          row.appendChild(lab);
        });
        form.appendChild(fieldBox('Giorni', row, { wide: true }));
      }
      const endWrap = uiSelect(doc, {
        name: 'recurrenceEnd', value: String(rec.endMode ?? 'count'),
        options: [{ value: 'count', label: 'Dopo un numero di volte' }, { value: 'until', label: 'In una data' }],
      });
      const endSelect = endWrap.querySelector('select') ?? endWrap;
      endSelect.value = String(rec.endMode ?? 'count');
      endSelect.addEventListener('change', () => { patch({ endMode: String(endSelect.value ?? 'count') }); renderAll(); });
      form.appendChild(fieldBox('Fine', endWrap, {}));
      if (String(rec.endMode ?? 'count') === 'until') {
        const untilInput = el(doc, 'input', { attrs: { type: 'date', name: 'recurrenceUntil' } });
        untilInput.value = String(rec.until ?? '');
        const readUntil = () => patch({ until: String(untilInput.value ?? '') });
        untilInput.addEventListener('input', readUntil);
        untilInput.addEventListener('change', readUntil);
        form.appendChild(fieldBox('Fino al', untilInput, {}));
      } else {
        numberInput('recurrenceCount', rec.count ?? MANUAL_RECURRENCE_DEFAULT_COUNT, 1, 365, 'Numero di volte', 'count');
      }
    } else if (String(select.value ?? 'none') !== 'none') {
      const endNote = el(doc, 'div', { attrs: { 'data-role': 'recurrence-end-note' } });
      endNote.textContent = 'La serie crea ' + String(MANUAL_RECURRENCE_DEFAULT_COUNT) + ' appuntamenti.';
      form.appendChild(endNote);
    }
    return select;
  }

  function renderManual() {
    // Closed until «Nuovo appuntamento → Compila manualmente» (prototype): the
    // form stays in the DOM inside its hidden popover, so a draft can still
    // prefill it.
    // The popover around it opens and closes the form (backlog:6e6750ff8163).
    const panel = el(doc, 'div', { className: 'panel cal-manual open' });
    state.manualPanel = panel;
    panel.appendChild(el(doc, 'h2', { text: 'Nuovo appuntamento' }));
    panel.appendChild(el(doc, 'p', {
      className: 'lede',
      text: 'Compila e premi «Proponi»: niente è scritto finché non premi «Conferma».',
    }));
    // backlog:134f3ed7 — no done state stays in the panel: after «booked»
    // the form closes and the new event shows highlighted on the grid.
    // state.confirmed only retriggers the week reload after the booking.
    const form = el(doc, 'div', { className: 'cal-form' });
    // The customer is picked by name from the search, never typed as an id
    // or a resource (owner 29/10): the search block below owns the pick, so
    // no raw customer field paints here.
    renderCustomerPick(form);
    const inputs = {};
    // The person is chosen from the known team, never typed as an opaque id
    // while the team is known (fetta 9): the select owns the claim value.
    inputs.teamMemberId = renderPersonChoice(form);
    // The price rides the chosen catalog entry (backlog:810ed0bf): it
    // prefills from the menu default and follows every service change
    // until the operator types their own price.
    const priceInput = el(doc, 'input', { attrs: { type: 'text', name: 'price', inputmode: 'decimal', placeholder: 'es. 45.00' } });
    if (state.manual?.price != null) priceInput.value = String(state.manual.price);
    priceInput.addEventListener('input', () => {
      state.manual = { ...(state.manual ?? {}), price: String(priceInput.value ?? '') };
      state.manualTyped.add('price');
    });
    // The service is a catalog menu with the default already chosen, never
    // free text (backlog:810ed0bf): the claim sends the menu key the worker
    // books by, with its price precompiled beside it.
    inputs.serviceKey = renderServiceChoice(form, priceInput);
    form.appendChild(fieldBox('Prezzo (€)', priceInput, { wide: true }));
    inputs.price = priceInput;
    // backlog:9ff9a9ee1fea — the place, like the Google Calendar event
    // form: a free address, or «Online» with the meeting link beside it.
    // Both ride the claim and the detail; a link never travels alone.
    const fields = [
      ['date', 'date', 'Giorno', ''],
      ['start', 'time', 'Inizio', ''],
      ['end', 'time', 'Fine', ''],
      ['location', 'text', 'Luogo', 'Indirizzo oppure Online'],
      ['locationUrl', 'text', 'Link riunione', 'Solo se Online: https://…'],
      ['notes', 'text', 'Note', 'Facoltative'],
    ];
    // backlog:1e3393038b8b — the grid block follows the edited end time: a
    // form opened from a slot pick keeps its block on the picked day,
    // resized in place as Inizio/Fine change. No re-render here — it would
    // drop focus from the field being typed — and no cross-day move: a new
    // day keeps the pick where it was until the operator re-picks.
    const followManualPick = () => {
      if (!state.selection) return;
      const day = String(inputs.date?.value ?? '');
      if (day !== state.selection.key) return;
      const toMin = (text) => {
        const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? ''));
        if (!match) return null;
        return Number(match[1]) * 60 + Number(match[2]);
      };
      const start = toMin(inputs.start?.value);
      const end = toMin(inputs.end?.value);
      if (start === null || end === null || end <= start) return;
      state.selection = { ...state.selection, start, end };
      const pick = mount.querySelector?.('[data-role="slot-pick"]');
      if (pick) {
        if (slotPickOverlapsGrid(start, end)) {
          pick.setAttribute('style', slotPickStyle(start, end));
          pick.removeAttribute('hidden');
        } else {
          pick.removeAttribute('style');
          pick.setAttribute('hidden', '');
        }
        pick.textContent = `${minutesLabel(start)}–${minutesLabel(end)}`;
      }
    };
    let linkBox = null;
    for (const [name, type, label, placeholder] of fields) {
      const input = el(doc, 'input', { attrs: { type, name, ...(placeholder !== '' ? { placeholder } : {}) } });
      // Keep what the operator typed: a re-render (propose, slots, week)
      // rebuilds the inputs, so restore the last manual values first — and
      // track every keystroke live, so an unrelated re-render (week load,
      // slot search, phrase draft) never discards unsubmitted edits.
      if (state.manual?.[name] != null) input.value = String(state.manual[name]);
      const tracksSlot = name === 'date' || name === 'start' || name === 'end';
      const trackValue = () => {
        state.manual = { ...(state.manual ?? {}), [name]: String(input.value ?? '') };
        state.manualTyped.add(name);
        if (tracksSlot) followManualPick();
      };
      input.addEventListener('input', trackValue);
      if (tracksSlot) input.addEventListener('change', trackValue);
      inputs[name] = input;
      // Giorno, Luogo, Link and Note take the row; Inizio and Fine sit side
      // by side, so no date ever gets cut on the 340 px popover.
      const box = fieldBox(label, input, { wide: name !== 'start' && name !== 'end' });
      if (name === 'locationUrl') linkBox = box;
      form.appendChild(box);
    }
    // backlog:0f2ae629e09b — «Si ripete» rides below the day and times, so
    // its labels are computed from the chosen day (see above).
    renderRecurrenceChoice(form);
    // Team visibility (backlog:9aa5c073), like Google Calendar: «Predefinita
    // / Pubblico / Privato». Predefinita is the team default (everyone
    // reads everything); Privato reads as «Occupato» for everyone but the
    // creator and the administrators. The select owns the claim value, like
    // the service menu: the claim reads the live node, never a copy.
    const visibilityWrap = uiSelect(doc, {
      name: 'visibility',
      value: 'default',
      options: [
        { value: 'default', label: 'Predefinita' },
        { value: 'public', label: 'Pubblico' },
        { value: 'private', label: 'Privato' },
      ],
    });
    const visibilitySelect = visibilityWrap.querySelector('select') ?? visibilityWrap;
    if (typeof state.manual?.visibility === 'string' && state.manual.visibility !== '') {
      visibilitySelect.value = state.manual.visibility;
    }
    const trackVisibility = () => {
      state.manual = { ...(state.manual ?? {}), visibility: String(visibilitySelect.value ?? '') };
      state.manualTyped.add('visibility');
    };
    visibilitySelect.addEventListener('input', trackVisibility);
    visibilitySelect.addEventListener('change', trackVisibility);
    form.appendChild(fieldBox('Visibilità', visibilityWrap, { wide: true }));
    inputs.visibility = visibilitySelect;
    // Restyle 19/11 (ece111d80305, regola AI-native: meno campi): «Link
    // riunione» shows only when the place says Online, or a link is
    // already there — an in-person booking never sees an empty extra field.
    const syncLinkBox = () => {
      if (linkBox === null) return;
      const place = String(inputs.location?.value ?? '');
      const link = String(inputs.locationUrl?.value ?? '');
      if (/online/i.test(place) || link.trim() !== '') linkBox.removeAttribute('hidden');
      else linkBox.setAttribute('hidden', '');
    };
    inputs.location?.addEventListener?.('input', syncLinkBox);
    syncLinkBox();
    // Live nodes for the slot Conferma: it books the claim the operator
    // sees, not a stale snapshot.
    state.manualNodes = inputs;
    // backlog:134f3ed7 + backlog:1e3393038b8b — a missing-data note never
    // outlives the edit that fixes the LAST datum, but no earlier one:
    // every keystroke recomputes it from the live fields, so it stays —
    // naming what is still missing — until nothing is. Other notes keep
    // the old rule: any edit clears them at once.
    const bookingNoteNode = el(doc, 'p', { className: 'empty', text: state.bookingNote });
    const refreshBookingNote = () => {
      const missing = state.bookingNoteMissing ? missingManualFields(inputs) : [];
      state.bookingNoteMissing = missing.length > 0;
      state.bookingNote = state.bookingNoteMissing ? missingNoteText(missing) : '';
      bookingNoteNode.textContent = state.bookingNote;
      if (!state.bookingNote) bookingNoteNode.setAttribute('hidden', 'hidden');
    };
    for (const node of Object.values(inputs)) {
      node?.addEventListener?.('input', refreshBookingNote);
      node?.addEventListener?.('change', refreshBookingNote);
    }
    // state.manualFirst is the customer search field (or the «Cambia
    // cliente» button over an existing pick), set by renderCustomerPick
    // above so «Compila manualmente» focuses the customer first.
    if (state.draftFill) {
      // backlog:913c61ec — the form as it was before this draft, for «Annulla».
      // A previous draft's untouched fields carry their own «before».
      const before = { ...(state.manual ?? {}) };
      const earlier = state.draftWrote;
      if (earlier) {
        for (const [name, value] of Object.entries(earlier.values)) {
          if (before[name] === value) before[name] = earlier.prior[name] ?? '';
        }
      }
      state.manualOpen = true;
      const draft = state.draftFill;
      if (draft.teamMemberId) {
        // The select offers one row per person whose option carries the
        // exact drafted subject, so a draft naming a known identity lands
        // on the person's row AND books that exact identity; a pipe
        // outsider never paints — its identity already rides in state for
        // the claim only.
        const raw = String(draft.teamMemberId);
        const people = personRows(parseMemberFilter(state.memberFilter), state.hiddenMembers, state.members);
        const person = people.find((row) => row.ids.includes(raw));
        if (inputs.teamMemberId?.tagName === 'SELECT') {
          if (person) inputs.teamMemberId.value = raw;
        } else if (person || !isTechnicalMemberText(raw)) inputs.teamMemberId.value = raw;
      }
      if (draft.serviceKey) {
        // The service is a menu (backlog:810ed0bf): a drafted key the
        // catalog knows lands on its option (case-insensitively, like the
        // menu match); an unknown one already paints as typed text from
        // the menu render, so here it only needs its value confirmed.
        const rawService = String(draft.serviceKey);
        if (inputs.serviceKey?.tagName === 'SELECT') {
          const bookable = Array.isArray(state.catalogServices) ? state.catalogServices : [];
          const hit = bookable.find((entry) => entry.key === rawService)
            ?? bookable.find((entry) => entry.key === rawService.toLowerCase())
            ?? null;
          if (hit !== null) {
            inputs.serviceKey.value = hit.key;
            const priceText = formatPriceCents(hit.priceCents) ?? '';
            if (inputs.price) inputs.price.value = priceText;
            state.manual = { ...(state.manual ?? {}), serviceKey: hit.key, price: priceText };
          }
        } else inputs.serviceKey.value = rawService;
      }
      if (draft.notes) inputs.notes.value = String(draft.notes);
      // backlog:9ff9a9ee1fea — a proposal draft round-trips the place the
      // server validated, like the note: confirming from it stores the same
      // place the draft described.
      if (draft.location) inputs.location.value = String(draft.location);
      if (draft.locationUrl) inputs.locationUrl.value = String(draft.locationUrl);
      syncLinkBox();
      // backlog:65ed7430 — a day-only phrase rides draft.day with no hour:
      // prefill the day and ask the hour, never paint an invented midnight.
      const dayKey = draftDayKey(draft);
      if (dayKey) inputs.date.value = dayKey;
      // A day-only draft (a Rome-midnight start, or `day` with no startsAt)
      // leaves the hours to choose: clear them, so neither 00:00 nor a stale
      // hour from an earlier edit is ever booked as stated (backlog:65ed7430).
      if (draftDayOnly(draft) || draft.startsAt === undefined) inputs.start.value = '';
      else if (romeTime(draft.startsAt)) inputs.start.value = romeTime(draft.startsAt);
      if (draftDayOnly(draft) || draft.endsAt === undefined) inputs.end.value = '';
      else if (romeTime(draft.endsAt)) inputs.end.value = romeTime(draft.endsAt);
      // The draft has been absorbed into the visible form: snapshot it, so
      // a later re-render keeps the draft values instead of replaying them
      // over the operator's own edits. A pipe outsider never painted, so an
      // empty field keeps the drafted identity from state, not a blank.
      const absorbed = snapshotManual(inputs);
      if (absorbed.teamMemberId === '' && typeof draft.teamMemberId === 'string' && draft.teamMemberId !== '') {
        absorbed.teamMemberId = String(draft.teamMemberId);
      }
      state.manual = absorbed;
      // backlog:913c61ec — what this draft wrote into the form and what the
      // form held before, so «Annulla» restores the operator's own values.
      const wrote = { start: absorbed.start, end: absorbed.end };
      if (dayKey) wrote.date = absorbed.date;
      if (draft.teamMemberId) wrote.teamMemberId = absorbed.teamMemberId;
      if (draft.notes) wrote.notes = absorbed.notes;
      if (draft.location) wrote.location = absorbed.location;
      if (draft.locationUrl) wrote.locationUrl = absorbed.locationUrl;
      state.draftWrote = { values: wrote, prior: before };
      state.draftFill = null;
    }
    const propose = el(doc, 'button', { className: 'primary small', text: 'Proponi' });
    holdBookingButton(propose, 'propose', 'Controllo…');
    propose.addEventListener('click', () => void busyBooking('propose', () => submitBooking(inputs, false)));
    const confirm = el(doc, 'button', { className: 'secondary small', text: 'Conferma' });
    holdBookingButton(confirm, 'confirm', 'Prenoto…');
    confirm.addEventListener('click', () => void busyBooking('confirm', () => submitBooking(inputs, true)));
    form.appendChild(propose);
    form.appendChild(confirm);
    panel.appendChild(form);
    // backlog:1e3393038b8b — a repaint recomputes a live missing-data note
    // from the fields on screen, so picks, resets and re-renders name what
    // is still missing instead of keeping a stale list or dropping it.
    if (state.bookingNoteMissing) refreshBookingNote();
    if (state.bookingNote) panel.appendChild(bookingNoteNode);
    return panel;
  }

  /** Prefill the manual form from a phrase draft or a picked slot. */
  function fillManual(draft) {
    state.draftFill = draft;
    renderAll();
  }

  /** Live manual values, field by field, as the operator sees them. */
  function snapshotManual(inputs) {
    return Object.fromEntries(
      Object.entries(inputs).map(([name, node]) => [name, String(node?.value ?? '')]),
    );
  }

  /** Build the booking claim from the manual form: Rome day + HH:MM to instants. */
  function claimFrom(inputs) {
    const read = (name) => String(inputs[name]?.value ?? '').trim();
    const day = read('date');
    const start = read('start');
    const end = read('end');
    const startsAt = day !== '' && start !== '' ? romeInstant(day, start) : null;
    const endsAt = day !== '' && end !== '' ? romeInstant(day, end) : null;
    const priceCents = priceToCents(read('price'));
    const member = claimedMember(inputs);
    // The customer rides the name-search pick, never a typed id or
    // resource: without a pick the historical contact/empty fallback stays.
    return {
      claim: bookingClaim({
        spaceId: readSpace(),
        customer: pickedCustomer(),
        teamMemberId: member,
        serviceKey: serviceKeyFor(read('serviceKey'), state.services),
        priceCents,
        startsAt,
        endsAt,
        notes: read('notes') === '' ? null : read('notes'),
        // backlog:0f2ae629e09b — «Non si ripete» is null; anything else is
        // the validated rule the series books.
        recurrence: recurrenceRuleFromState(),
        visibility: read('visibility'),
        location: read('location') === '' ? null : read('location'),
        locationUrl: read('locationUrl') === '' ? null : read('locationUrl'),
      }),
    };
  }

  /** Rome day + HH:MM to an ISO instant, or null when not a real time. */
  function romeInstant(day, hm) {
    const [hour, minute] = String(hm).split(':').map(Number);
    if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T12:00:00Z`))) return null;
    return romeWallToIso(day, hour, minute);
  }

  /**
   * Interpret HH:MM on a Rome day as a Rome wall time, returned as ISO.
   * Solved by round-trip: guess UTC, read back the Rome wall datetime,
   * correct the guess. A late-evening guess reads back on the next Rome
   * day, so whole-day drift is corrected separately from minutes — and the
   * answer is accepted only when the full Rome wall datetime (day, hour,
   * minute) matches. A drift that cannot be corrected fails closed (null),
   * never books the wrong date. The server re-checks DST edges on write.
   */
  function romeWallToIso(day, hour, minute) {
    const fmt = (instant) => {
      try {
        const seenDay = romeDayKey(instant);
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false,
        }).formatToParts(instant);
        const get = (type) => Number(parts.find((part) => part.type === type)?.value);
        if (seenDay === null || Number.isNaN(get('hour')) || Number.isNaN(get('minute'))) return null;
        return { day: seenDay, h: get('hour') % 24, m: get('minute') };
      } catch {
        return null;
      }
    };
    let guess = Date.parse(`${day}T${pad(hour)}:${pad(minute)}:00Z`);
    if (Number.isNaN(guess)) return null;
    for (let pass = 0; pass < 3; pass += 1) {
      const seen = fmt(new Date(guess));
      if (!seen) return null;
      if (seen.day === day && seen.h === hour && seen.m === minute) return new Date(guess).toISOString();
      if (seen.day !== day) {
        const drift = Math.round((Date.parse(`${seen.day}T12:00:00Z`) - Date.parse(`${day}T12:00:00Z`)) / 86400000);
        if (!Number.isFinite(drift) || drift === 0) return null;
        guess -= drift * 86400000;
        continue;
      }
      guess += ((hour * 60 + minute) - (seen.h * 60 + seen.m)) * 60000;
    }
    const seen = fmt(new Date(guess));
    if (!seen || seen.day !== day || seen.h !== hour || seen.m !== minute) return null;
    return new Date(guess).toISOString();
  }

  /** @param {number} value */
  function pad(value) {
    return String(value).padStart(2, '0');
  }

  /**
   * backlog:1e3393038b8b — the missing-data panel note for the live field
   * list, naming what is still empty. One function, both writers: the
   * submit refusal and every later recompute, so the note never goes stale.
   * @param {Array<string>} missing
   */
  function missingNoteText(missing) {
    const message = `Mancano dei dati: ${missing.join(', ')}.`;
    return state.servicesMode === 'failed' && missing.includes('servizio')
      ? `${message} I servizi prenotabili non si sono potuti leggere: riprova tra poco, nessuna prenotazione parte senza.`
      : `${message} Compilali prima di confermare.`;
  }
  /**
   * Required manual fields of the live form nodes, checked before sending a
   * booking request (backlog:9046f940).
   * @param {any} inputs
   */
  function missingManualFields(inputs) {
    return missingBookingFields(
      {
        teamMemberId: claimedMember(inputs),
        serviceKey: String(inputs.serviceKey?.value ?? ''),
        date: String(inputs.date?.value ?? ''),
        start: String(inputs.start?.value ?? ''),
        end: String(inputs.end?.value ?? ''),
      },
      Boolean(state.customerPick && typeof state.customerPick.id === 'string' && state.customerPick.id !== ''),
    );
  }

  /** @param {any} inputs @param {boolean} confirm */
  /**
   * cta-loading (Dan 11/11): one booking at a time, and the pressed button
   * reads «Prenoto…» on every re-render until the answer is in.
   * @param {string} key @param {() => Promise<void>} work
   */
  async function busyBooking(key, work) {
    if (state.bookingBusy) return;
    state.bookingBusy = key;
    // Review Muse #775 giro 2: the buttons on screen go off now, before the
    // first await, not at the next repaint — no window where a second
    // booking button looks pressable and drops its click.
    for (const [shownKey, entries] of bookingButtons) {
      for (const { button, label } of entries) holdBookingButton(button, shownKey, label, false);
    }
    try {
      await work();
    } finally {
      state.bookingBusy = null;
      renderAll();
    }
  }
  /**
   * Review Muse #775: while one booking is in flight every booking button is
   * off — the pressed one reads «Prenoto…», the others are simply not
   * pressable — so no click is ever silently dropped.
   * @param {any} button @param {string} key @param {string} label
   */
  function holdBookingButton(button, key, label, remember = true) {
    if (remember) bookingButtons.set(key, [...(bookingButtons.get(key) ?? []), { button, label }]);
    if (!state.bookingBusy) return;
    if (state.bookingBusy === key) {
      uiMarkBusy(button, label);
      return;
    }
    button.disabled = true;
    button.setAttribute('disabled', 'disabled');
  }
  /** @param {any} slot */
  const slotBusyKey = (slot) => `slot:${slot?.teamMemberId ?? ''}:${slot?.startsAt ?? ''}`;

  async function submitBooking(inputs, confirm) {
    await ensureServices();
    const { claim } = claimFrom(inputs);
    // The manual form is the source of truth for this submit: remember every
    // raw value (draft-derived ones included) so the re-render after propose
    // shows the same form Conferma will book. The draft has been absorbed.
    // A pipe outsider never painted: an empty field must not wipe the
    // identity the claim just booked.
    state.manual = snapshotManual(inputs);
    if (state.manual.teamMemberId === '' && typeof claim.teamMemberId === 'string' && claim.teamMemberId !== '') {
      state.manual.teamMemberId = claim.teamMemberId;
    }
    state.draftFill = null;
    state.confirmed = null;
    state.serviceError = '';
    const missing = missingManualFields(inputs);
    if (missing.length > 0) {
      state.bookingNoteMissing = true;
      state.bookingNote = missingNoteText(missing);
      renderAll();
      return;
    }
    state.bookingNoteMissing = false;
    if (servicesBlockBooking(claim.serviceKey)) {
      state.bookingNote = state.servicesMode === 'failed'
        ? 'I servizi prenotabili non si sono potuti leggere: riprova tra poco, nessuna prenotazione parte senza.'
        : 'Scegli il servizio dal listino: questo servizio non c’è.';
      renderAll();
      return;
    }
    const presend = servicePresendError(claim.serviceKey);
    if (presend !== null) {
      // Same rule as the slot Conferma above (backlog:9a853f44): one
      // function, both callers — a typed service the server could never
      // book never leaves the form, on Proponi or Conferma alike.
      state.serviceError = presend;
      state.bookingNote = 'Prenotazione non riuscita: scegli un servizio dal listino.';
      renderAll();
      return;
    }
    // backlog:9ff9a9ee1fea — a link without its place label never leaves
    // the form, on Proponi or Conferma alike: the detail hangs the link on
    // the label, and a bare url would paint as an unreadable link.
    const placeStop = placeRefusal(claim);
    if (placeStop !== null) {
      state.bookingNote = placeStop;
      renderAll();
      return;
    }
    // The queued write can take a while on the pilot: the stale «Bozza
    // pronta» never stays on screen while Conferma is in flight.
    state.bookingNote = confirm ? 'Prenotazione in corso…' : 'Controllo lo slot…';
    renderAll();
    try {
      if (!confirm) {
        const proposed = await client.request('/api/appointments/propose', {
          method: 'POST',
          body: claim,
        });
        state.bookingNote = proposed?.decision === 'proposal'
          ? 'Registrata come proposta: lo spazio non fissa in automatico.'
          : 'Bozza pronta: premi «Conferma» per scriverla davvero.';
        renderAll();
        return;
      }
      // Explicit confirmation rides the idempotent confirm operation
      // directly: the server re-checks the slot and replays the same source
      // key, so a retry after a committed-but-lost confirm reaches the
      // replay instead of dying on propose against the confirmed row.
      const booked = await client.request('/api/appointments/confirm', {
        method: 'POST',
        body: { ...claim, confirmed: true },
      });
      if (booked?.decision === 'booked') {
        markBooked(booked.appointment ?? claim);
      } else {
        state.bookingNote = 'Registrata come proposta: lo spazio non fissa in automatico.';
      }
    } catch (error) {
      if (isServiceRefusal(error)) {
        // The cause is the service field: the sentence sits under it, and
        // the panel note says what to do, never «Riprova più tardi».
        console.warn('bo-calendario booking refused:', String(error?.code ?? 'unknown'), `spaceId=${readSpace()}`);
        state.serviceError = calendarRefusalText(error) ?? '';
        state.bookingNote = 'Prenotazione non riuscita: scegli un servizio dal listino.';
      } else if (String(error?.code ?? '') === 'APPOINTMENTS_SERIES_CALENDAR_PENDING') {
        // backlog:0f2ae629e09b — la serie non si conferma con Google
        // collegato: il server non ha scritto niente, la frase dice cosa fare.
        state.bookingNote = calendarRefusalText(error) ?? 'Con Google Calendar collegato le ricorrenze arrivano presto.';
      } else if (String(error?.code ?? '') === 'APPOINTMENTS_OVERLAP' && claim?.recurrence) {
        // backlog:0f2ae629e09b — a series is checked occurrence by
        // occurrence: the refusal names which one is busy, never a bare
        // «riprova più tardi».
        const details = error?.details ?? {};
        const total = Number(details.occurrenceCount ?? 0);
        const at = Number(details.occurrenceIndex ?? 0) + 1;
        state.bookingNote = Number.isFinite(total) && total > 0
          ? `L'occorrenza ${at} di ${total} è occupata per questa persona: scegli un altro orario o annulla l'appuntamento che la occupa, poi riprova.`
          : 'Una delle occorrenze è occupata per questa persona: scegli un altro orario, poi riprova.';
      } else {
        // backlog:5ddc73c3ba6e — un rifiuto nominato (slot occupato,
        // conflitto di riferimenti) parla italiano come negli spostamenti;
        // solo l'ignoto resta sul generico.
        state.bookingNote = calendarRefusalText(error) ?? humanWriteError(error, {
          failed: 'Prenotazione non riuscita. Riprova più tardi.',
          notComposed: 'Il calendario non è composto in questo spazio.',
        });
      }
    }
    renderAll();
    reloadAfterBooking();
  }

  async function render() {
    // A space switch while on Calendario (review #664): the search in flight
    // and the queued request belong to the space just left — drop them, so
    // nothing of space A is read back or painted under space B.
    const space = readSpace();
    if (state.renderedSpace !== null && state.renderedSpace !== space) {
      phraseSeq += 1;
      state.aiLoading = false;
      state.phraseWaiting = false;
      state.phrasePending = null;
      state.aiNote = '';
      state.aiBlocked = null;
      state.phraseNoDraft = false;
      // Review #690 (P1): the customer search of space A dies with the
      // switch too — no pending timer fires under B, no answer read for A
      // paints A's customer names in B, and A's query, results and picked
      // customer never carry over into B's booking form.
      cancelCustomerSearch();
      state.customerQuery = '';
      state.customerItems = [];
      state.customerError = null;
      state.customerPartial = false;
      state.draftCustomer = null;
      state.customerPick = null;
      // Review #805 giro 2: space B has its own bookable list — never
      // book or block with space A's.
      state.services = undefined;
      state.catalogServices = undefined;
      state.servicesMode = null;
      servicesRead = null;
    }
    state.renderedSpace = space;
    // backlog:134f3ed7 — a fresh entry starts with no old panel: a form
    // left open (or kept open after a booking) never survives leaving and
    // returning. A fresh pick below reopens the form around the named
    // customer; without one the form stays shut. Plain re-renders skip
    // this, so a search in flight, a typed form and a selection survive.
    if (entryFresh) {
      entryFresh = false;
      state.selection = null;
      state.manualOpen = false;
      state.manual = null;
      state.manualRecurrence = null;
      // backlog:134f3ed7 (review giro 1 P2) — like markBooked(): leaving
      // and returning drops the typed marks too, never a stale «written».
      state.manualTyped.clear();
      state.draftFill = null;
      state.draftWrote = null;
      state.draftCustomer = null;
      state.customerPick = null;
      state.customerQuery = '';
      state.customerItems = [];
      state.customerError = null;
      state.customerPartial = false;
      state.bookingNote = '';
      state.bookingNoteMissing = false;
      state.serviceError = '';
      state.confirmed = null;
      state.selectedId = null;
      state.pendingEventId = null;
      state.pendingEventMember = null;
      state.pendingEventStart = null;
      resetPopSteps();
      state.moveNote = '';
      cancelCustomerSearch();
    }
    // Voce 714433c2: «Nuovo appuntamento» from the scheda cliente stashes a
    // one-time pick the calendar takes here, once, on entry — read and
    // cleared, so a later visit starts unpicked. A fresh pick opens the
    // manual form around the named customer; without one the form stays shut.
    // backlog:bd5e84545021: Oggi's «Fonti: Appuntamento delle …» lands on
    // the event's own week with the event selected, like a block click.
    const askedEvent = takePendingCalendarEvent(storage);
    if (askedEvent !== null) {
      state.weekKeys = romeWeekKeys(new Date(`${askedEvent.day}T12:00:00Z`));
      state.week = null;
      state.proposals = [];
      state.aiNote = '';
      state.selectedId = null;
      state.pendingEventId = askedEvent.id;
      state.pendingEventMember = askedEvent.member ?? null;
      state.pendingEventStart = null;
    }
    const freshPick = takePendingCustomerPick(storage, 'appointment');
    if (freshPick !== null) {
      state.customerPick = freshPick;
      state.manualOpen = true;
      ensureManualDefaults();
    }
    // backlog:7587307d5215: the roster read starts with this paint, so the
    // first frame shows the loading skeletons, never «nessuna persona».
    if (state.members === null) state.membersLoading = true;
    renderAll();
    // The roster arrives beside the week and becomes the team once it
    // lands (auto-fill plus week load inside loadMembers); its failure is
    // silent by design (the typed filter stays). The connection state
    // arrives the same way and only adds the Profilo notice when the
    // profile positively reports no connected calendar.
    void loadMembers();
    void loadCalendar();
    // The service menu reads the catalog on entry (backlog:810ed0bf), not
    // only with the first week: the manual form shows its options and its
    // preselected default before any member is named. Shared in-flight
    // with the week labels; the settled read repaints while mounted.
    void ensureServices();
    const members = parseMemberFilter(state.memberFilter);
    if (members.length > 0) await loadWeek(members);
    // backlog:f9cf5e4616c2: the event Oggi asked for scopes the entry load
    // when no member is named (roster refused or empty) — like
    // reloadAfterBooking below — so its week reads instead of staying empty.
    else if (state.pendingEventMember !== null) await loadWeek([state.pendingEventMember]);
  }

  return { render, invalidate };
}

/**
 * The one booking claim every Conferma sends to `/api/appointments/confirm`
 * (manual form, proposal row, and the scheda cliente «Nuovo appuntamento»
 * window): the customer as a host subject, the listino key and price in
 * EUR, and the source key that binds person, start and customer, so a retry
 * or a double click replays instead of double-booking. Without a person or
 * a start there is no source key yet (the server refuses the claim).
 * @param {{spaceId: unknown, customer: {resource?: unknown, id?: unknown} | null | undefined,
 *   teamMemberId: string, serviceKey: string, priceCents: number | null,
 *   startsAt: string | null, endsAt: string | null, notes?: string | null,
 *   visibility?: string, location?: string | null, locationUrl?: string | null,
 *   recurrence?: { kind: string } | null}} input
 */
export function bookingClaim(input) {
  const id = typeof input.customer?.id === 'string' ? input.customer.id : '';
  const resource = typeof input.customer?.resource === 'string' && input.customer.resource !== ''
    ? input.customer.resource : 'contact';
  const member = input.teamMemberId;
  // backlog:9ff9a9ee1fea — the place rides every claim (manual form,
  // phrase Conferma, scheda window): trimmed here so every caller sends
  // the same shape the server validates. An absent place omits the keys
  // entirely, so the wire shape without a place is the one from before
  // (the /bo bridge refuses fields it does not know: revert #1021).
  const location = typeof input.location === 'string' && input.location.trim() !== '' ? input.location.trim() : null;
  const locationUrl = typeof input.locationUrl === 'string' && input.locationUrl.trim() !== '' ? input.locationUrl.trim() : null;
  return {
    spaceId: input.spaceId,
    subject: { resource, id, owner: 'host' },
    teamMemberId: member,
    serviceKey: input.serviceKey,
    priceCents: input.priceCents,
    currency: 'EUR',
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    notes: input.notes ?? null,
    // backlog:0f2ae629e09b — «Non si ripete» rides null; a series rides
    // the validated rule the server expands.
    recurrence: input.recurrence ?? null,
    // Team visibility (backlog:9aa5c073): the live select value, or absent
    // when the form never painted one — the server reads absent as the team
    // default and refuses anything outside default/public/private.
    visibility: input.visibility === '' || input.visibility == null ? undefined : input.visibility,
    ...(location === null ? {} : { location }),
    ...(locationUrl === null ? {} : { locationUrl }),
    sourceKey: member !== '' && input.startsAt
      ? `calendario:${member}:${input.startsAt}:${id || 'senza-cliente'}`
      : undefined,
    source: { package: 'host', action: 'calendar-book' },
  };
}

/**
 * The free-slot read for one person over a window: every searched booking
 * identity, the bounds and the slot size, as `suggest-slots` expects them.
 * @param {ReadonlyArray<string>} searchIds @param {string} from @param {string} to @param {number} minutes
 */
export function suggestSlotsPath(searchIds, from, to, minutes) {
  return `/api/appointments/suggest-slots?teamMemberIds=${encodeURIComponent(searchIds.join(','))}`
    + `&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    + `&slotMinutes=${encodeURIComponent(String(minutes))}`;
}

/** The slot sizes `suggest-slots` accepts, in minutes. */
export const BOOKING_MINUTES = Object.freeze([15, 30, 45, 60, 90, 120]);

/**
 * P1 11/11: the services a booking can name, as the server that books
 * them lists them. The pilot answers `GET /api/appointments/services` with
 * the very list its worker resolves a Conferma against (the menu used to
 * key services by product SKU, and every key was refused). Only when the
 * server answers that it serves no such list — a 404 or 405, the
 * framework on its own — the menu falls back to the catalog singles rule.
 * Any other failure is thrown: guessing a list the server would refuse is
 * the bug this ends.
 * @param {{request: (path: string, options?: any) => Promise<any>}} client
 * @param {{catalog?: any}} [options] a catalog answer already read, for the fallback
 * @returns {Promise<ReadonlyArray<{key: string, name: string, priceCents: number, currency: string}>>}
 */
export async function readBookingServices(client, { catalog = undefined } = {}) {
  const read = await readBookingServicesDetailed(client, { catalog });
  if (read.failed) throw read.error;
  return read.services;
}

/**
 * Review #805: the same read, saying where the list came from. `served`
 * is true when the server answers the list (its answer is the whole truth,
 * even empty); `failed` when it serves one and the read failed — the
 * caller blocks the booking then, never falls back to catalog keys.
 * @param {{request: (path: string, options?: any) => Promise<any>}} client
 * @param {{catalog?: any}} [options]
 * @returns {Promise<{served: boolean, failed: boolean, error: any, catalog: any, services: ReadonlyArray<{key: string, name: string, priceCents: number, currency: string}>}>}
 */
export async function readBookingServicesDetailed(client, { catalog = undefined } = {}) {
  let answer;
  try {
    answer = await client.request('/api/appointments/services');
  } catch (error) {
    // Review #805 giro 2: fallback only where the server answers that it
    // serves no list — 404/405 or the framework's not-composed answer. Any
    // other failure, a missing HTTP answer included (a timeout, a dropped
    // connection), blocks like a 5xx: guessing catalog keys is the bug.
    const status = typeof error?.status === 'number' ? error.status : null;
    const notServed = status === 404 || status === 405 || (status !== null && isNotComposedFailure(error));
    if (!notServed) {
      return { served: true, failed: true, error, services: Object.freeze([]), catalog: undefined };
    }
    // The caller's own catalog read when it has one: never read it twice.
    const read = catalog !== undefined ? catalog : await client.request('/api/catalog/products?limit=200');
    return { served: false, failed: false, error: null, services: catalogBookingServices(read), catalog: read };
  }
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(answer?.services) ? answer.services : []) {
    const key = typeof entry?.serviceKey === 'string' ? entry.serviceKey.trim() : '';
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (!CATALOG_SLUG_RE.test(key) || name === '' || seen.has(key)) continue;
    if (!Number.isSafeInteger(entry.priceCents) || entry.priceCents < 0 || entry.currency !== 'EUR') continue;
    seen.add(key);
    out.push(Object.freeze({ key, name, priceCents: entry.priceCents, currency: 'EUR' }));
  }
  return { served: true, failed: false, error: null, services: Object.freeze(out), catalog: undefined };
}
