// Reads the event list that magic.gg/schedule embeds in its HTML.
//
// The page is a Nuxt app: its data is a script of the form
//   window.__NUXT__=(function(a,b,c){return {...}}("x",2,"y"));
// where the object literal refers to repeated values by parameter name. Rather than run
// magic.gg's script, this parses that one expression: object and array literals, strings,
// numbers, the parameter names, and the few other forms Nuxt writes (!0, void 0, new Date(n),
// Object.create(null)).

import { daysBetween } from '../../js/core.js';

export const SCHEDULE_BEHIND_DAYS = 14; // entries that ended longer ago than this are ignored

class Ref { constructor(name) { this.name = name; } }

function parser(src, pos) {
  const fail = (what) => { throw new Error(`magic.gg schedule: ${what} at ${pos}: ${JSON.stringify(src.slice(pos, pos + 40))}`); };
  const ws = () => { while (pos < src.length && /\s/.test(src[pos])) pos++; };
  const eat = (s) => { ws(); if (!src.startsWith(s, pos)) fail(`expected ${s}`); pos += s.length; };
  const peek = (s) => { ws(); return src.startsWith(s, pos); };
  const IDENT = /[A-Za-z_$][\w$]*/y;
  const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  const STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/y;
  const match = (re) => { ws(); re.lastIndex = pos; const m = re.exec(src); if (m) pos = re.lastIndex; return m?.[0]; };

  const string = (s) => (s[0] === '"' ? JSON.parse(s) : JSON.parse(`"${s.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`));

  function value() {
    ws();
    if (peek('{')) {
      eat('{');
      const obj = {};
      while (!peek('}')) {
        const quoted = match(STRING);
        const key = quoted !== undefined ? string(quoted) : (match(IDENT) ?? match(NUMBER) ?? fail('expected a key'));
        eat(':');
        obj[key] = value();
        if (!peek('}')) eat(',');
      }
      eat('}');
      return obj;
    }
    if (peek('[')) {
      eat('[');
      const arr = [];
      while (!peek(']')) {
        arr.push(value());
        if (!peek(']')) eat(',');
      }
      eat(']');
      return arr;
    }
    if (peek('!0')) { pos += 2; return true; }
    if (peek('!1')) { pos += 2; return false; }
    const s = match(STRING);
    if (s !== undefined) return string(s);
    const n = match(NUMBER);
    if (n !== undefined) return Number(n);
    const id = match(IDENT) ?? fail('unexpected value');
    if (id === 'void') { value(); return undefined; }
    if (id === 'new') {
      const ctor = match(IDENT);
      eat('(');
      const arg = peek(')') ? undefined : value();
      eat(')');
      if (ctor !== 'Date') fail(`unexpected new ${ctor}`);
      return typeof arg === 'number' ? new Date(arg).toISOString() : arg;
    }
    if (id === 'Object' && peek('.create(')) {
      eat('.create(');
      eat('null');
      eat(')');
      return {};
    }
    if (id === 'true') return true;
    if (id === 'false') return false;
    if (id === 'null') return null;
    if (id === 'undefined') return undefined;
    return new Ref(id);
  }

  return {
    value, eat, peek, match, IDENT,
    get pos() { return pos; },
    set pos(p) { pos = p; },
  };
}

function resolve(v, scope) {
  if (v instanceof Ref) {
    if (!(v.name in scope)) throw new Error(`magic.gg schedule: unknown name ${v.name}`);
    return scope[v.name];
  }
  if (Array.isArray(v)) return v.map((x) => resolve(x, scope));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, scope)]));
  return v;
}

// The page's whole Nuxt state, as plain data.
export function parseNuxt(html) {
  const start = html.indexOf('window.__NUXT__=');
  if (start < 0) throw new Error('magic.gg schedule: no Nuxt data in the page');
  const p = parser(html, start + 'window.__NUXT__='.length);
  if (!p.peek('(')) return resolve(p.value(), {}); // a plain object literal, no wrapper
  p.eat('(');
  p.eat('function');
  p.eat('(');
  const params = [];
  while (!p.peek(')')) {
    params.push(p.match(p.IDENT));
    if (!p.peek(')')) p.eat(',');
  }
  p.eat(')');
  p.eat('{');
  // Nuxt sometimes writes assignments for shared references before the return; they only
  // link values that are already in the literal, so skip to it.
  const ret = html.indexOf('return', p.pos);
  if (ret < 0) throw new Error('magic.gg schedule: no return in the Nuxt data');
  p.pos = ret + 'return'.length;
  const body = p.value();
  // Then past the rest of the function body to its arguments: }( ... )
  const call = html.indexOf('}(', p.pos);
  if (call < 0) throw new Error('magic.gg schedule: no arguments for the Nuxt data');
  p.pos = call + 2;
  const args = [];
  while (!p.peek(')')) {
    args.push(p.value());
    if (!p.peek(')')) p.eat(',');
  }
  const scope = Object.fromEntries(params.map((name, i) => [name, resolve(args[i], {})]));
  return resolve(body, scope);
}

// Every schedule entry on the page, once each, in a stable shape. Dates and times are as
// magic.gg gives them: times carry a US Pacific offset whatever the venue, so "dates" (the
// days the calendar shows) and the title are what to trust for events elsewhere.
export function scheduleEntries(html) {
  const found = new Map();
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    if (o.id && o.startTime && o.eventScheduleType) {
      found.set(o.id, {
        id: o.id,
        type: o.eventScheduleType.typeTitle || o.eventScheduleType.name || '',
        title: o.entryTitle || o.eventName || '',
        dates: [o.month, o.dates, o.year].filter(Boolean).join(' '),
        start: o.startTime,
        end: o.endTime || o.startTime,
        location: o.location || '',
        platform: o.gameType || '',
        link: o.link || '',
      });
      return;
    }
    Object.values(o).forEach(walk);
  };
  walk(parseNuxt(html));
  return [...found.values()].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

// The online events we list (Champions Showcases, Arena Championships, the Arena Limited
// Championship), by their titles: the calendar's other digital entries aren't events we list.
const ONLINE_LISTED = /\b(champions showcase|arena (limited )?championship)\b/i;

// Entries worth a look: paper events of the kinds the source matches, and the online events we
// list, not long past. The source's `match` and `exclude` regexes are tested against "<type> | <title>".
export function scheduleCandidates(entries, { match, exclude } = {}, today) {
  return entries.filter((e) => {
    const hay = `${e.type} | ${e.title}`;
    return (e.platform === 'Tabletop' || ONLINE_LISTED.test(e.title))
      && daysBetween(e.end.slice(0, 10), today) <= SCHEDULE_BEHIND_DAYS
      && (!match || new RegExp(match, 'i').test(hay))
      && !(exclude && new RegExp(exclude, 'i').test(hay));
  });
}

// The fields that, when magic.gg changes them, are worth a fresh look.
export const entryFields = (e) => ({ title: e.title, type: e.type, dates: e.dates, start: e.start, end: e.end, location: e.location, link: e.link });

// Entries to read this run: those not seen before, and those whose fields changed since.
// `seen` maps entry ids to the fields recorded last time.
export function scheduleChanges(entries, seen = {}) {
  const out = [];
  for (const e of entries) {
    const now = entryFields(e);
    const was = seen[e.id]?.fields;
    if (!was) out.push({ entry: e, status: 'new' });
    else if (JSON.stringify(was) !== JSON.stringify(now)) out.push({ entry: e, status: 'changed', was });
  }
  return out;
}

// The text Claude reads: one block per new or changed entry.
export function scheduleText(changes) {
  return changes.map(({ entry: e, status, was }) => {
    const lines = [
      `${status === 'new' ? 'New entry' : 'Changed entry'} (magic.gg id ${e.id})`,
      `Title: ${e.title}`,
      `Type: ${e.type}`,
      `Dates shown: ${e.dates}`,
      `Start: ${e.start}`,
      `End: ${e.end}`,
    ];
    if (e.location) lines.push(`Location: ${e.location}`);
    if (e.link) lines.push(`Link: ${e.link}`);
    if (was) {
      const diffs = Object.entries(entryFields(e)).filter(([k, v]) => was[k] !== v).map(([k]) => `${k} was "${was[k] ?? ''}"`);
      lines.push(`Before this change: ${diffs.join('; ')}`);
    }
    return lines.join('\n');
  }).join('\n\n');
}
