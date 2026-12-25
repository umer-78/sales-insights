// The demo's cleaning and analysis against pandas, on the project's own messy export. Run with: node --test tests/web/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  RULES,
  clean,
  cohorts,
  guessColumns,
  missingColumns,
  monthly,
  parseCSV,
  products,
  rfm,
  seasons,
  segmentOf,
  segments,
  toCSV,
  toDate,
  toNumber,
  totals,
} from '../../docs/sales.js';

const text = readFileSync(new URL('../../docs/data/orders.csv', import.meta.url), 'utf8');
const want = JSON.parse(readFileSync(new URL('./expected.json', import.meta.url), 'utf8'));
const table = parseCSV(text);
const { orders, report, fates } = clean(table);
const close = (a, b, why, by = 0.011) => assert.ok(Math.abs(a - b) <= by, `${why}: ${a} is not ${b}`);
const ym = (m) => `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;

test('cleaning counts the same problems as pandas', () => {
  for (const [k, v] of Object.entries(want.report)) assert.equal(report[k], v, k);
  assert.equal(fates.length, report.rows_in);
  assert.equal(fates.filter((f) => f === 'kept').length, report.rows_out);
});
test('months match', () => {
  const got = monthly(orders);
  assert.equal(got.length, want.monthly.length);
  got.forEach((m, i) => {
    const [name, revenue, returns, net, n, customers] = want.monthly[i];
    assert.equal(ym(m.month), name);
    close(m.revenue, revenue, name);
    close(m.returns, returns, name);
    close(m.net, net, name);
    assert.deepEqual([m.orders, m.customers], [n, customers], name);
  });
});
test('products match, return rates included', () => {
  products(orders).forEach((p, i) => {
    const [sku, units, revenue, rate, share] = want.products[i];
    assert.equal(p.sku, sku);
    assert.equal(p.units, units);
    close(p.revenue, revenue, sku);
    close(p.returnRate, rate, sku, 0.051);
    close(p.share, share, sku, 0.051);
  });
});
test('cohorts match, and months that have not happened yet are blank rather than zero', () => {
  cohorts(orders).forEach((c, i) => {
    const [name, ...kept] = want.cohorts[i];
    assert.equal(ym(c.month), name);
    c.kept.forEach((v, k) => (v === null ? assert.equal(kept[k], 0) : close(v, kept[k], `${name}+${k}`, 0.051)));
  });
});
test('every customer lands in the segment pandas puts them in', () => {
  const people = rfm(orders);
  const by = new Map(people.map((p) => [p.who, p]));
  for (const [who, days, n, spent, r, f, m, segment] of want.people) {
    const p = by.get(who);
    close(p.spent, spent, who);
    assert.deepEqual([p.days, p.orders, p.r, p.f, p.m, p.segment], [days, n, r, f, m, segment], who);
  }
  segments(people).forEach((s, i) => {
    const [name, customers, revenue, share] = want.segments[i];
    assert.deepEqual([s.segment, s.customers], [name, customers]);
    close(s.revenue, revenue, name, 0.06);
    close(s.share, share, name, 0.051);
  });
});
test('the season index matches and averages 100', () => {
  const { months, days } = seasons(orders);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  months.forEach((m) => close(m.index, want.season[names[m.month]], names[m.month], 0.051));
  close(months.reduce((s, m) => s + m.index, 0) / months.length, 100, 'mean', 1e-9);
  assert.equal(days.length, 7);
});
test('dates and prices are read by rule, never guessed', () => {
  assert.equal(toDate('03/04/2026'), Date.UTC(2026, 3, 3));
  assert.equal(toDate('2026-04-03 18:05'), Date.UTC(2026, 3, 3, 18, 5));
  assert.equal(toDate('2026-04-03T18:05:22Z'), Date.UTC(2026, 3, 3, 18, 5));
  for (const bad of ['31/02/2026', '04-03-2026', 'yesterday', '', '2026-13-01'])
    assert.ok(Number.isNaN(toDate(bad)), bad);
  assert.equal(toNumber('Rs 9,800'), 9800);
  assert.equal(toNumber('$1,234.50'), 1234.5);
  assert.ok(Number.isNaN(toNumber('')));
});
test('switching a rule off changes the answer it protects', () => {
  const net = (off) => totals(clean(table, undefined, { ...RULES, [off]: false }).orders).net;
  const honest = totals(orders).net;
  assert.ok(net('duplicates') > honest, 'duplicates inflate revenue');
  assert.ok(net('returns') > honest, 'returns read as sales inflate it more');
  assert.ok(net('prices') < honest / 50, 'Rs 9,800 read as 9 loses nearly all of it');
  assert.notDeepEqual(
    monthly(clean(table, undefined, { ...RULES, dates: false }).orders).map((m) => m.net),
    monthly(orders).map((m) => m.net),
  );
});
test('other shops’ files are understood', () => {
  const shop = parseCSV(
    'Name;Created at;Lineitem name;Lineitem quantity;Lineitem price;Email\n#1001;2026-01-05 10:00:00 +0500;"Lamp; blue";2;12.50;a@b.c\n#1002;2026-02-07 11:30:00 +0500;Rug;1;80;a@b.c\n',
  );
  const map = guessColumns(shop.header);
  assert.deepEqual(missingColumns(map), []);
  const r = clean(shop, map);
  assert.equal(r.report.rows_out, 2);
  assert.equal(r.orders[0].product, 'Lamp; blue');
  assert.equal(totals(r.orders).net, 105);
  assert.deepEqual(missingColumns(guessColumns(['foo', 'bar'])), ['Order number', 'Date', 'Price of one']);
});
test('CSV round trip, quotes, blank lines, and cells a spreadsheet would run as a formula', () => {
  const { header, rows } = parseCSV('\ufeffa,b\r\n"x ""y""","1,2"\r\n\r\nlast,"two\nlines"');
  assert.deepEqual(header, ['a', 'b']);
  assert.deepEqual(rows, [
    ['x "y"', '1,2'],
    ['last', 'two\nlines'],
  ]);
  assert.equal(toCSV([['=1+1', -5, 'a,b']]), '\'=1+1,-5,"a,b"\n');
});
test('small and empty shops do not break the scoring', () => {
  assert.deepEqual(rfm([]), []);
  const one = rfm(clean(parseCSV('order_id,order_date,unit_price,customer_id\n1,2026-01-01,5,A\n')).orders);
  assert.equal(one.length, 1);
  assert.equal(segmentOf(4, 4, 4), 'champions');
  assert.deepEqual(monthly([]), []);
});
