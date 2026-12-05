// Applies proposed event changes to the schedule, one at a time, keeping only those that
// leave the data valid. Used by scripts/update-events.mjs; tested in tests/merge.test.mjs.
import { validate, withinWeekend, weekendOf, placeLabel, FILTER_GROUPS } from '../../js/core.js';

// An event goes on the schedule as soon as its type and dates are known; the rest is filled in
// as it's announced.
const REQUIRED_FOR_ADD = ['type', 'start', 'end'];
const DEFAULT_NAMES = { pt: 'Pro Tour', worlds: 'World Championship', lc: 'Limited Championship', rc: 'Regional Championship', spotlight: 'Spotlight',
  mocs: 'Champions Showcase', ac: 'Arena Championship', alc: 'Arena Limited Championship' };
const EDITABLE = ['name', 'start', 'end', 'days', 'formats', 'set', 'city', 'country', 'lat', 'lng', 'platform',
  'organizer', 'venue', 'feeds', 'notes'];
const isOnline = (type) => FILTER_GROUPS.online.types.includes(type);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Returns the field-by-field differences a change would make to an event, as [field, old, new].
function diffFields(event, fields) {
  const diffs = [];
  for (const key of EDITABLE) {
    if (fields[key] === undefined || fields[key] === null) continue;
    if (!same(event[key], fields[key])) diffs.push([key, event[key], fields[key]]);
  }
  for (const [key, url] of Object.entries(fields.links || {})) {
    if (!url) continue;
    if ((event.links || {})[key] !== url) diffs.push([`links.${key}`, event.links?.[key], url]);
  }
  return diffs;
}

function applyFields(event, fields) {
  for (const key of EDITABLE) {
    if (fields[key] !== undefined && fields[key] !== null) event[key] = fields[key];
  }
  const links = Object.fromEntries(Object.entries(fields.links || {}).filter(([, v]) => v));
  if (Object.keys(links).length) event.links = { ...(event.links || {}), ...links };
}

// data: the parsed events.json (left untouched). changes: [{ action, id, reason, evidence, fields }].
// Returns { data, applied: [{ change, diffs }], rejected: [{ change, why }] }.
export function applyChanges(data, changes, { source } = {}) {
  let current = structuredClone(data);
  const applied = [];
  const rejected = [];

  for (const change of changes) {
    const next = structuredClone(current);
    const fields = change.fields || {};
    let event = next.events.find((e) => e.id === change.id);
    let diffs;

    if (event) {
      if (fields.type && fields.type !== event.type) {
        rejected.push({ change, why: `would change the event type from ${event.type} to ${fields.type}` });
        continue;
      }
      diffs = diffFields(event, fields);
      if (!diffs.length) continue; // Already up to date.
      // Names are easy to guess wrong (a Pro Tour named after the season's set, say), so a rename
      // stands only when the quoted source contains the new name.
      if (fields.name && fields.name !== event.name && !fold(change.evidence || '').includes(fold(fields.name))) {
        rejected.push({ change, why: `the quoted source doesn't contain the new name "${fields.name}"` });
        continue;
      }
      applyFields(event, fields);
    } else if (change.action === 'update') {
      rejected.push({ change, why: `no event with id ${change.id}` });
      continue;
    } else {
      const missing = REQUIRED_FOR_ADD.filter((k) => fields[k] === undefined || fields[k] === null);
      if (missing.length) {
        rejected.push({ change, why: `new event is missing ${missing.join(', ')}` });
        continue;
      }
      // An online event has a platform in place of a city.
      event = { id: change.id, type: fields.type, name: DEFAULT_NAMES[fields.type] || 'Event', formats: ['tbd'],
        ...(isOnline(fields.type) ? {} : { city: 'TBD' }) };
      applyFields(event, fields);
      next.events.push(event);
      diffs = [['added', null, `${event.name}, ${placeLabel(event)}, ${event.start}–${event.end}`]];
    }

    // Spotlights are listed by their convention weekend: Friday to Sunday.
    const weekend = event.type === 'spotlight' && weekendOf(event.start);
    if (weekend) { event.start = weekend.start; event.end = weekend.end; }
    const errors = validate(next).filter((e) => e.includes(`(${change.id})`) || !e.includes('('));
    // Paper events run within a weekend; an online event keeps the days it's played.
    if (!isOnline(event.type) && !withinWeekend(event)) errors.push(`${event.start}–${event.end} is not within one Friday–Sunday weekend`);
    if (errors.length) {
      rejected.push({ change, why: errors.join('; ') });
      continue;
    }
    current = next;
    applied.push({ change, diffs, source });
  }

  current.events.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  return { data: current, applied, rejected };
}

// Claude reports one flat record per field ({ id, action, field, value, reason, evidence }).
// Groups them into { action, id, reason, evidence, fields } per event.
export function toChanges(records) {
  const byId = new Map();
  for (const r of records) {
    if (!byId.has(r.id)) byId.set(r.id, { action: 'update', id: r.id, reasons: [], evidence: [], fields: {} });
    const c = byId.get(r.id);
    if (r.action === 'add') c.action = 'add';
    if (r.reason && !c.reasons.includes(r.reason)) c.reasons.push(r.reason);
    if (r.evidence && !c.evidence.includes(r.evidence)) c.evidence.push(r.evidence);
    const v = String(r.value ?? '').trim();
    if (r.field.startsWith('links.')) {
      c.fields.links = { ...c.fields.links, [r.field.slice(6)]: v };
    } else if (r.field === 'days') {
      c.fields.days = v.split(/[\s,]+/).filter(Boolean);
    } else if (r.field === 'platform') {
      c.fields.platform = v.toLowerCase();
    } else if (r.field === 'formats') {
      c.fields.formats = v.toLowerCase().split(/[\s,+]+/).map((f) => f.replace(/_/g, '-')).filter(Boolean);
    } else if (r.field === 'lat' || r.field === 'lng') {
      c.fields[r.field] = Number(v);
    } else if (r.field === 'country') {
      c.fields.country = v.toUpperCase();
    } else {
      c.fields[r.field] = v;
    }
  }
  return [...byId.values()].map(({ reasons, evidence, ...c }) => ({
    ...c, reason: reasons[0] || '', evidence: evidence.join(' … '),
  }));
}
