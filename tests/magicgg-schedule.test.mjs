import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseNuxt, scheduleEntries, scheduleCandidates, scheduleChanges, scheduleText, entryFields,
} from '../scripts/lib/magicgg-schedule.mjs';

// A made-up page in the shape magic.gg/schedule serves: repeated values are passed in as the
// wrapper function's arguments and referred to by parameter name.
const entry = (id, title, type, start, end, game, extra = '') =>
  `{id:"${id}",entryTitle:"${title}",eventScheduleType:{id:"t-${id}",name:"Event Type | ${type}",typeTitle:${type === 'Magic Spotlight Series' ? 's' : `"${type}"`},isFilterable:!0,metadata:{id:a,tags:[],concepts:[]}},` +
  `year:"${start.slice(0, 4)}",startTime:"${start}",endTime:"${end}",month:m,dates:"${extra || '9–10'}",gameType:${game},link:"https:\\u002F\\u002Fexample.com\\u002F${id}",metadata:{id:a,tags:[],concepts:[]}}`;

const page = `<html><head><title>Schedule</title></head><body><div id="__nuxt"></div><script>window.__NUXT__=(function(a,m,s,t,d,o){return {layout:"default",data:[{id:"page",items:[
  ${entry('spot-1', 'Magic Spotlight: Testset — Springfield, US', 'Magic Spotlight Series', '2027-01-09T10:00-08:00', '2027-01-10T20:00-08:00', 't', '9–10')},
  ${entry('rc-1', 'Regional Championship at Example: Shelbyville - January 22-24, 2027', 'Championships', '2027-01-22T10:00-08:00', '2027-01-24T20:00-08:00', 't', '22–24')},
  ${entry('cf-1', 'CommandFest Ogdenville', 'CommandFest', '2027-01-15T10:00-08:00', '2027-01-17T20:00-08:00', 't', '15–17')},
  ${entry('con-1', 'Example Con', 'Convention', '2027-01-15T10:00-08:00', '2027-01-17T20:00-08:00', 't', '15–17')},
  ${entry('pre-1', 'Testset Prerelease', 'Prereleases', '2027-01-02T10:00-08:00', '2027-01-02T20:00-08:00', 't', '2')},
  ${entry('ac-1', 'Arena Championship 99', 'Championships', '2027-01-16T09:00-08:00', '2027-01-17T09:00-08:00', 'd', '16–17')},
  ${entry('old-1', 'Magic Spotlight: Oldset — Capital City, US', 'Magic Spotlight Series', '2026-10-02T10:00-07:00', '2026-10-04T20:00-07:00', 't', '2–4')}
]},{id:"again",items:[
  ${entry('spot-1', 'Magic Spotlight: Testset — Springfield, US', 'Magic Spotlight Series', '2027-01-09T10:00-08:00', '2027-01-10T20:00-08:00', 't', '9–10')}
]}],flags:{shown:!0,hidden:!1,missing:void 0,empty:null,bag:Object.create(null)},fetched:new Date(1796450583100),list:[1,-2.5,'it\\'s',o]}}(void 0,"January","Magic Spotlight Series","Tabletop","MTG Arena",["x",{y:2}]));</script></body></html>`;

const SOURCE = { match: '^(pro tour|championships|world championships?|magic spotlight series|limited championship)\\b' };
const TODAY = '2026-12-05';

test('parseNuxt fills in the wrapper function\'s arguments and Nuxt\'s other forms', () => {
  const nuxt = parseNuxt(page);
  assert.equal(nuxt.layout, 'default');
  assert.deepEqual(nuxt.flags, { shown: true, hidden: false, missing: undefined, empty: null, bag: {} });
  assert.equal(nuxt.fetched, new Date(1796450583100).toISOString());
  assert.deepEqual(nuxt.list, [1, -2.5, "it's", ['x', { y: 2 }]]);
  const spot = nuxt.data[0].items[0];
  assert.equal(spot.eventScheduleType.typeTitle, 'Magic Spotlight Series', 'a parameter name becomes its argument');
  assert.equal(spot.month, 'January');
  assert.equal(spot.gameType, 'Tabletop');
  assert.equal(spot.metadata.id, undefined, 'void 0 passed as an argument');
  assert.equal(spot.link, 'https://example.com/spot-1', 'escapes in strings are decoded');
});

test('parseNuxt says what it could not read', () => {
  assert.throws(() => parseNuxt('<html>no data</html>'), /no Nuxt data/);
  assert.throws(() => parseNuxt('<script>window.__NUXT__=(function(a){return {x:b}}(1));</script>'), /unknown name b/);
  assert.throws(() => parseNuxt('<script>window.__NUXT__=(function(a){return {x:new Map()}}(1));</script>'), /unexpected new Map/);
});

test('scheduleEntries lists each entry once, in date order', () => {
  const entries = scheduleEntries(page);
  assert.deepEqual(entries.map((e) => e.id), ['old-1', 'pre-1', 'spot-1', 'cf-1', 'con-1', 'ac-1', 'rc-1']);
  assert.deepEqual(entries.find((e) => e.id === 'spot-1'), {
    id: 'spot-1',
    type: 'Magic Spotlight Series',
    title: 'Magic Spotlight: Testset — Springfield, US',
    dates: 'January 9–10 2027',
    start: '2027-01-09T10:00-08:00',
    end: '2027-01-10T20:00-08:00',
    location: '',
    platform: 'Tabletop',
    link: 'https://example.com/spot-1',
  });
});

test('scheduleCandidates keeps the events we list, paper and online, that are not long past', () => {
  const entries = scheduleEntries(page);
  assert.deepEqual(scheduleCandidates(entries, SOURCE, TODAY).map((e) => e.id), ['spot-1', 'ac-1', 'rc-1']);
  // Ended 14 days ago: still in; 15 days ago: out.
  assert.deepEqual(scheduleCandidates(entries, SOURCE, '2026-10-18').map((e) => e.id), ['old-1', 'spot-1', 'ac-1', 'rc-1']);
  assert.deepEqual(scheduleCandidates(entries, SOURCE, '2026-10-19').map((e) => e.id), ['spot-1', 'ac-1', 'rc-1']);
  assert.deepEqual(scheduleCandidates(entries, { ...SOURCE, exclude: 'shelbyville' }, TODAY).map((e) => e.id), ['spot-1', 'ac-1']);
  // Other digital entries aren't events we list.
  const direct = { ...entries.find((e) => e.id === 'ac-1'), id: 'direct-1', title: 'Arena Direct: Testset' };
  assert.deepEqual(scheduleCandidates([direct], SOURCE, TODAY), []);
});

test('scheduleChanges reports new and changed entries, not unchanged ones', () => {
  const [spot, rc] = scheduleCandidates(scheduleEntries(page), SOURCE, TODAY).filter((e) => e.platform === 'Tabletop');
  assert.deepEqual(scheduleChanges([spot, rc], {}).map((c) => [c.entry.id, c.status]), [['spot-1', 'new'], ['rc-1', 'new']]);

  const seen = {
    'spot-1': { fields: entryFields(spot), checked: '2026-12-01' },
    'rc-1': { fields: { ...entryFields(rc), dates: 'January 23–24 2027' }, checked: '2026-12-01' },
  };
  const changes = scheduleChanges([spot, rc], seen);
  assert.deepEqual(changes.map((c) => [c.entry.id, c.status]), [['rc-1', 'changed']]);
  assert.equal(changes[0].was.dates, 'January 23–24 2027');
});

test('scheduleText gives Claude each entry, and what a changed one said before', () => {
  const [spot, rc] = scheduleCandidates(scheduleEntries(page), SOURCE, TODAY).filter((e) => e.platform === 'Tabletop');
  const text = scheduleText([
    { entry: spot, status: 'new' },
    { entry: rc, status: 'changed', was: { ...entryFields(rc), dates: 'January 23–24 2027' } },
  ]);
  const [first, second] = text.split('\n\n');
  assert.match(first, /^New entry \(magic\.gg id spot-1\)\nTitle: Magic Spotlight: Testset — Springfield, US\n/);
  assert.match(first, /Dates shown: January 9–10 2027/);
  assert.match(first, /Link: https:\/\/example\.com\/spot-1/);
  assert.doesNotMatch(first, /Before this change/);
  assert.match(second, /^Changed entry \(magic\.gg id rc-1\)/);
  assert.match(second, /Before this change: dates was "January 23–24 2027"$/);
});
