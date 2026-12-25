import {
  FIELDS,
  RULES,
  SEGMENTS,
  clean,
  cohorts,
  guessColumns,
  missingColumns,
  monthName,
  monthly,
  parseCSV,
  products,
  rfm,
  seasons,
  segments,
  toCSV,
  totals,
} from './sales.js';
import { $, $$, css, download, dropFile, h, lineChart, mix, stage, still, tip, load as fetchData } from './viz.js';
import { animate, spring, stagger } from './motion.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const S = {
  name: '',
  sample: true,
  table: null,
  map: {},
  rules: { ...RULES },
  made: null,
  orders: [],
  people: [],
  unit: '',
  group: 'at risk (valuable)',
  rows: 'changed',
  version: 0,
};
const n = (v) => Math.round(v).toLocaleString('en');
const pct = (v, d = 0) => `${v.toFixed(d)}%`;
function money(v, full) {
  const a = Math.abs(v);
  const text =
    full || a < 1e4
      ? a.toLocaleString('en', { maximumFractionDigits: a < 100 && a % 1 ? 2 : 0 })
      : a < 1e6
        ? `${(a / 1e3).toFixed(a < 1e5 ? 1 : 0)}K`
        : a < 1e9
          ? `${(a / 1e6).toFixed(a < 1e8 ? 1 : 0)}M`
          : `${(a / 1e9).toFixed(1)}B`;
  return `${v < 0 ? '−' : ''}${S.unit}${S.unit.length > 1 ? '\u00a0' : ''}${text}`;
}
const plural = (k, one, many = `${one}s`) => `${n(k)} ${k === 1 ? one : many}`;
const say = (id, ...parts) => $(id).replaceChildren(...parts.map((p) => (Array.isArray(p) ? h('mark', {}, p[0]) : p)));

// ═══ the file ══════════════════════════════════════════════════
function open(text, name, sample) {
  const table = parseCSV(text);
  if (!table.header.length || !table.rows.length) {
    fail('That file has no rows to read. It needs a line of column names and at least one order under it.');
    return;
  }
  if (table.rows.length > 400000) {
    fail(
      `That file has ${n(table.rows.length)} rows. This page handles up to 400,000. The Python package has no such limit.`,
    );
    return;
  }
  Object.assign(S, { table, name, sample, map: guessColumns(table.header), rules: { ...RULES } });
  const at = S.map.unit_price;
  const marks = {};
  if (at !== undefined)
    for (const r of table.rows.slice(0, 400)) {
      const m = String(r[at]).match(/^\s*([^\d\s.,-]{1,4})/);
      if (m) marks[m[1]] = (marks[m[1]] || 0) + 1;
    }
  S.unit = Object.entries(marks).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  $('#sample').hidden = sample;
  $('#colGrid').replaceChildren(
    ...FIELDS.map(([f, label, need]) =>
      h(
        'div',
        { class: 'field' },
        h('label', { for: `c-${f}` }, label, need ? '' : h('output', {}, 'optional')),
        h(
          'select',
          {
            id: `c-${f}`,
            onchange: (e) => {
              if (e.target.value === '') delete S.map[f];
              else S.map[f] = Number(e.target.value);
              refresh(true);
            },
          },
          h('option', { value: '' }, 'Not in the file'),
          table.header.map((c, i) =>
            h('option', { value: String(i), selected: S.map[f] === i }, c || `Column ${i + 1}`),
          ),
        ),
      ),
    ),
  );
  refresh(true);
}
function fail(text) {
  $('#problem').hidden = !text;
  $('#problem').textContent = text || '';
  $('#cleanArea').hidden = $('#answersArea').hidden = !!text;
}

const FIXES = [
  [
    'duplicates',
    (r) => r.duplicates_removed,
    'rows are exact copies of another. Removed.',
    'Leave them in and revenue reads',
  ],
  ['prices', (r) => r.symbols + r.bad_prices, null, 'Read them as plain numbers and revenue reads'],
  [
    'returns',
    (r) => r.returns,
    'rows are returns, with a minus in the quantity. Kept, and taken off revenue.',
    'Count them as sales and revenue reads',
  ],
  ['dates', (r) => r.day_first, 'dates are written day first, like 03/04/2026. Read as 3 April, not March 4.', null],
  [
    'countries',
    (r) => r.countries_normalised,
    'country names are spelled another way, like PK for Pakistan. Made one.',
    null,
  ],
];
function refresh(newFile) {
  const missing = missingColumns(S.map);
  $('#fileSays').textContent = S.sample
    ? `You’re looking at the sample: ${n(S.table.rows.length)} rows from a made-up electronics shop, messed up on purpose.`
    : `${S.name}: ${plural(S.table.rows.length, 'row')}, ${S.table.header.length} columns.`;
  if (missing.length) {
    $('#cols').open = true;
    fail(
      `Tell me which column holds the ${missing.map((m) => m.toLowerCase()).join(' and the ')}. Pick it above and the rest follows.`,
    );
    return;
  }
  S.made = clean(S.table, S.map, S.rules);
  const { report } = S.made;
  const honest = clean(S.table, S.map, RULES);
  const truth = totals(honest.orders).net;
  if (!S.made.orders.length) {
    $('#cols').open = true;
    fail(
      `None of the ${n(S.table.rows.length)} rows has a date and a price I can read. Dates can be 2026-04-03 or 03/04/2026. Check that the right columns are picked above.`,
    );
    return;
  }
  fail('');
  $('#ledger').replaceChildren(
    ...FIXES.map(([key, count, text, cost]) => {
      const k = count(honest.report);
      if (!k) return '';
      const without = clean(S.table, S.map, { ...RULES, [key]: false });
      const gap = totals(without.orders).net - truth;
      const on = S.rules[key];
      const words =
        key === 'prices'
          ? `prices needed work: ${n(honest.report.symbols)} written like “${example()}”${honest.report.bad_prices ? `, ${n(honest.report.bad_prices)} left blank and dropped` : ''}.`
          : text;
      let note = cost ? `${cost} ${money(Math.abs(gap))} too ${gap > 0 ? 'high' : 'low'}.` : '';
      if (key === 'dates') {
        const a = monthly(honest.orders);
        const b = new Map(monthly(without.orders).map((m) => [m.month, m.net]));
        const moved =
          a.filter((m) => Math.abs((b.get(m.month) || 0) - m.net) > 1).length +
          [...b.keys()].filter((m) => !a.some((x) => x.month === m)).length;
        note = moved
          ? `Guess instead, and ${plural(moved, 'month')} of figures come out wrong.`
          : 'None are ambiguous here.';
      }
      if (key === 'countries')
        note = `Skip it and ${n(new Set(honest.orders.map((o) => o.country)).size)} countries turn into ${n(new Set(without.orders.map((o) => o.country)).size)}.`;
      return h(
        'div',
        { class: `fix${on ? '' : ' off'}` },
        h(
          'label',
          { class: 'switch' },
          h('input', {
            type: 'checkbox',
            checked: on,
            'aria-label': `Fix: ${words}`,
            onchange: (e) => {
              S.rules[key] = e.target.checked;
              refresh();
            },
          }),
          h('i'),
        ),
        h('b', {}, n(k)),
        h('p', {}, words),
        h('p', { class: 'cost' }, note),
      );
    }).filter(Boolean),
  );
  const now = totals(S.made.orders);
  const off = Object.values(S.rules).some((v) => !v);
  const gap = now.net - truth;
  const dropped = report.rows_in - report.rows_out;
  if (off)
    say(
      '#cleanSays',
      'With those fixes off, the file claims ',
      [money(now.net)],
      ' of net revenue. ',
      Math.abs(gap) < 1
        ? 'The total survives, but what’s underneath is wrong.'
        : `The true figure is ${money(truth)}, so that’s ${money(Math.abs(gap))} too ${gap > 0 ? 'high' : 'low'}.`,
    );
  else
    say(
      '#cleanSays',
      `${n(report.rows_in)} rows in, ${n(report.rows_out)} out${dropped ? `, and all ${n(dropped)} that went are accounted for` : ''}. Net revenue is `,
      [money(now.net)],
      report.missing_customers
        ? `. ${plural(report.missing_customers, 'row')} had no customer, so they count as sales but not as people.`
        : '.',
    );
  drawRows();
  if (newFile) {
    for (const [id, f, all] of [
      ['#country', 'country', 'All countries'],
      ['#channel', 'channel', 'All channels'],
    ]) {
      const v = [...new Set(honest.orders.map((o) => o[f]))].filter(Boolean).sort();
      $(id).replaceChildren(h('option', { value: '' }, all), ...v.map((x) => h('option', {}, x)));
      $(id).closest('.field').hidden = v.length < 2;
    }
    $('.filters').hidden = $$('.filters .field').every((f) => f.hidden);
  }
  answers();
}
const example = () => {
  const i = S.map.unit_price;
  return (S.table.rows.find((r) => /[^\d.\-\s]/.test(r[i])) || [])[i]?.trim() || 'Rs 9,800';
};

// the raw rows, marked up like a proof
const KINDS = { changed: 'Changed', duplicate: 'Duplicates', price: 'No price', returns: 'Returns', all: 'First rows' };
function drawRows() {
  const { fates, orders } = S.made;
  const by = new Map(orders.map((o) => [o.row, o]));
  const picks = [];
  const want = S.rows;
  const get = (r, f) => (f in S.map ? r[S.map[f]] : '');
  for (let i = 0; i < fates.length && picks.length < 40; i++) {
    const r = S.table.rows[i];
    const o = by.get(i);
    const odd = /^\d{1,2}\//.test(get(r, 'order_date'));
    if (
      want === 'all' ||
      (want === 'changed' && o && (odd || (picks.length < 14 && o.country !== get(r, 'country')))) ||
      (want === 'returns' && Number(get(r, 'quantity')) < 0) ||
      fates[i] === want ||
      (want === 'price' && fates[i] === 'date')
    )
      picks.push(i);
  }
  $('#rowKind').replaceChildren(
    ...Object.entries(KINDS).map(([k, name]) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(k === want),
          onclick: () => {
            S.rows = k;
            drawRows();
            $(`#rowKind [aria-pressed=true]`).focus();
          },
        },
        name,
      ),
    ),
  );
  const show = ['order_id', 'order_date', 'customer_id', 'product', 'quantity', 'unit_price', 'country'].filter(
    (f) => f in S.map,
  );
  const title = Object.fromEntries(FIELDS.map(([f, t]) => [f, t]));
  const cell = (r, o, f) => {
    const was = String(get(r, f));
    let now = was;
    if (o) {
      if (f === 'order_date' && /^\d{1,2}\//.test(was))
        now = new Date(o.at).toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        });
      if (f === 'unit_price') now = String(o.price);
      if (f === 'country') now = o.country;
      if (f === 'customer_id' && !was) now = 'guest';
    }
    return h('td', {}, now === was ? was : [was ? h('del', {}, was) : '', h('ins', {}, now)]);
  };
  const fate = (i, r) =>
    ({ duplicate: 'Copy, removed', price: 'No price, removed', date: 'No date, removed' })[fates[i]] ||
    (Number(get(r, 'quantity')) < 0 ? 'Return' : 'Kept');
  $('#raw').replaceChildren(
    picks.length
      ? h(
          'table',
          {},
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', {}, 'What happened'),
              show.map((f) => h('th', {}, title[f])),
            ),
          ),
          h(
            'tbody',
            {},
            picks.map((i) => {
              const r = S.table.rows[i];
              const o = by.get(i);
              return h(
                'tr',
                { class: o ? '' : 'gone' },
                h('td', {}, fate(i, r)),
                show.map((f) => cell(r, o, f)),
              );
            }),
          ),
        )
      : h('p', { class: 'fine' }, 'There are none of these in this file.'),
  );
}

// ═══ the answers ═══════════════════════════════════════════════
const chart = lineChart($('#monthChart'), {
  height: 300,
  series: [{ name: 'Net revenue', color: 'var(--c6)', y: [0, 1] }],
  x: {},
  y: { zero: true },
  table: true,
  label: 'Net revenue by month, with returns',
});
function answers() {
  const c = $('#country').value;
  const ch = $('#channel').value;
  const O = (S.orders = S.made.orders.filter((o) => (!c || o.country === c) && (!ch || o.channel === ch)));
  S.people = rfm(O);
  S.version++;
  // months: a part month at either end is no guide to a trend
  const m = monthly(O);
  const names = m.map((x) => monthName(x.month));
  const t = totals(O);
  if (!m.length) {
    say('#monthSays', 'There are no sales with those choices.');
  } else {
    const best = m.reduce((a, b) => (b.net > a.net ? b : a));
    const full = m.length > 7 ? m.slice(1, -1) : m;
    const half = full.length > 3 ? Math.floor(full.length / 2) : 0;
    const a = full.slice(0, half);
    const b = full.slice(-half);
    const avg = (q) => q.reduce((s, x) => s + x.net, 0) / (q.length || 1);
    const change = half ? (100 * (avg(b) - avg(a))) / avg(a) : 0;
    say(
      '#monthSays',
      [money(t.net)],
      ` over ${plural(m.length, 'month')} from ${plural(t.orders, 'order')}. ${half ? `The later half ran ${Math.abs(change) < 3 ? 'level with' : `${pct(Math.abs(change))} ${change > 0 ? 'above' : 'below'}`} the earlier half, and the best month was ${monthName(best.month, true)}.` : ''}${t.returned ? ` Returns took back ${money(t.returned)}, ${pct((100 * t.returned) / t.gross, 1)} of sales.` : ''}`,
    );
  }
  chart.update({
    series: [
      { name: 'Net revenue', color: 'var(--c6)', width: 3, area: true, y: m.map((x) => x.net) },
      { name: 'Returned', color: 'var(--c8)', dash: '4 4', y: m.map((x) => x.returns) },
    ],
    x: { fmt: (i) => names[i] || '', label: 'Month', whole: true },
    y: { zero: true, fmt: (v) => money(v) },
  });
  groups();
  loyalty();
  shelf();
  when();
}
for (const id of ['#country', '#channel']) $(id).addEventListener('change', answers);

// ── customers ──
const ADVICE = {
  champions:
    'They buy often, recently, and spend the most. Look after them: early access, a thank-you, never a discount they didn’t need.',
  loyal: 'They buy often but spend little each time. A bundle or a bigger size is the thing to offer.',
  'new or occasional':
    'They bought recently, but not often yet. The second order decides it, so follow up while they remember you.',
  'at risk (valuable)': 'They used to buy often and spend well, and they’ve gone quiet. Call these first.',
  'needs attention': 'Slipping, and not big spenders. A reminder by email is worth it, a phone call isn’t.',
  lost: 'It’s been a long time and they never bought much. Leave them be.',
};
const cap = (t) => t[0].toUpperCase() + t.slice(1);
function groups() {
  const seg = new Map(segments(S.people).map((x) => [x.segment, x]));
  $('#people').hidden = !S.people.length;
  if (!S.people.length) return;
  if (!seg.has(S.group)) S.group = [...seg.keys()][0];
  $('#groups').replaceChildren(
    ...SEGMENTS.map((k) => {
      const x = seg.get(k);
      return h(
        'button',
        {
          type: 'button',
          disabled: !x,
          'aria-pressed': String(k === S.group),
          onclick: () => {
            S.group = k;
            groups();
            $('#groups [aria-pressed=true]').focus();
          },
        },
        h('b', {}, x ? n(x.customers) : '0'),
        cap(k),
        h('small', {}, x ? `${pct(x.share)} of revenue` : 'none'),
      );
    }),
  );
  const x = seg.get(S.group);
  const who = S.people.filter((p) => p.segment === S.group);
  say('#groupSays', [`${plural(x.customers, 'customer')}, ${money(x.revenue)}.`], ` ${ADVICE[S.group]}`);
  $('#callTable').replaceChildren(
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          ['Customer', 'Spent', 'Orders', 'Last order'].map((q) => h('th', {}, q)),
        ),
      ),
      h(
        'tbody',
        {},
        who
          .slice(0, 7)
          .map((p) =>
            h(
              'tr',
              {},
              h(
                'td',
                {},
                p.who,
                h('small', { class: 'fine', style: { display: 'block', margin: 0 } }, `mostly ${p.favourite}`),
              ),
              h('td', {}, money(p.spent)),
              h('td', {}, n(p.orders)),
              h('td', {}, `${n(p.days)} days ago`),
            ),
          ),
      ),
    ),
  );
  $('#saveCalls').textContent = `Download all ${n(who.length)}`;
  winback();
  cloud.wake();
}
function winback() {
  const who = S.people.filter((p) => p.segment === S.group);
  const away = ['at risk (valuable)', 'lost', 'needs attention'].includes(S.group);
  const share = Number($('#win').value);
  const back = Math.round((who.length * share) / 100);
  const basket = who.reduce((q, p) => q + p.spent, 0) / (who.reduce((q, p) => q + p.orders, 0) || 1);
  $('#winV').textContent = `${share}%`;
  say(
    '#winSays',
    `${plural(back, away ? 'customer' : 'customer')} buying once more at this group’s usual ${money(basket)} an order is worth `,
    [money(back * basket)],
    '. That’s arithmetic, not a forecast.',
  );
}
$('#win').addEventListener('input', winback);
$('#saveCalls').addEventListener('click', () =>
  download(
    `${S.group.replace(/[^a-z]+/g, '-').replace(/-$/, '')}-customers.csv`,
    toCSV([
      ['customer', 'spent', 'orders', 'days_since_last_order', 'mostly_buys', 'group'],
      ...S.people
        .filter((p) => p.segment === S.group)
        .map((p) => [p.who, Math.round(p.spent * 100) / 100, p.orders, p.days, p.favourite, p.segment]),
    ]),
  ),
);
$('#save').addEventListener('click', () => {
  if (S.made)
    download(
      'orders-clean.csv',
      toCSV([
        [
          'order_id',
          'order_date',
          'customer_id',
          'sku',
          'product',
          'category',
          'quantity',
          'unit_price',
          'discount_percent',
          'country',
          'channel',
          'revenue',
        ],
        ...S.made.orders.map((o) => [
          o.id,
          new Date(o.at).toISOString().slice(0, 16).replace('T', ' '),
          o.who,
          o.sku,
          o.product,
          o.category,
          o.qty,
          o.price,
          o.off,
          o.country,
          o.channel,
          o.revenue,
        ]),
      ]),
    );
});

const cloud = stage(
  $('#cloud'),
  ({ THREE, root, colour, label }) => {
    const on = colour('--accent');
    const rest = colour('--w-dim').lerp(colour('--w-bg'), 0.55);
    const ink = colour('--w-ink');
    const A = 3;
    const ball = new THREE.SphereGeometry(1, 14, 10);
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const z = new THREE.Vector3();
    const tone = new THREE.Color();
    root.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(A * 2, A * 1.5, A * 2)),
        new THREE.LineBasicMaterial({ color: ink, transparent: true, opacity: 0.35 }),
      ),
    );
    const floor = new THREE.GridHelper(A * 2, 8, ink, ink);
    floor.material.transparent = true;
    floor.material.opacity = 0.12;
    floor.position.y = -A * 0.75;
    root.add(floor);
    label('bought recently →', 'soft').set(0, -A * 0.75 - 0.35, A + 0.2);
    label('orders →', 'soft').set(A + 0.35, -A * 0.75 - 0.3, 0);
    label('spent ↑', 'soft').set(-A + 0.6, A * 0.75 + 0.35, A);
    let mesh;
    let seen = -1;
    let who = [];
    let spot = [];
    let size = [];
    let group = '';
    const fit = () => {
      seen = S.version;
      who = S.people;
      group = '';
      if (mesh) {
        root.remove(mesh);
        mesh.dispose();
        mesh.material.dispose();
      }
      mesh = new THREE.InstancedMesh(ball, new THREE.MeshLambertMaterial(), Math.max(1, who.length));
      mesh.count = who.length;
      root.add(mesh);
      const far = Math.max(1, ...who.map((p) => p.days));
      const often = Math.log(1 + Math.max(1, ...who.map((p) => p.orders)));
      const money = who.map((p) => p.spent).sort((a, b) => a - b);
      const lo = Math.log(Math.max(1, money[Math.floor(money.length * 0.03)]));
      const hi = Math.log(Math.max(2, money.at(-1)));
      spot = who.map((p, i) => {
        const j = ((i * 7919) % 97) / 97 - 0.5;
        return [
          (1 - 2 * Math.sqrt(p.days / far)) * A * 0.95,
          (Math.max(0, (Math.log(Math.max(1, p.spent)) - lo) / (hi - lo || 1)) - 0.5) * A * 1.42,
          (0.5 - Math.log(1 + p.orders) / often) * -A * 1.9 + j * 0.16,
        ];
      });
      size = who.map(() => 0);
    };
    return {
      frame() {
        if (!S.people.length) return false;
        if (seen !== S.version) fit();
        let busy = false;
        const ease = still() ? 1 : 0.16;
        who.forEach((p, i) => {
          const hit = p.segment === S.group;
          const to = hit ? 0.11 : 0.055;
          size[i] += (to - size[i]) * ease;
          if (Math.abs(to - size[i]) > 0.001) busy = true;
          const s = size[i];
          mesh.setMatrixAt(i, m.compose(v.set(...spot[i]), q, z.set(s, s, s)));
          if (group !== S.group) mesh.setColorAt(i, tone.copy(hit ? on : rest));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (group !== S.group) {
          group = S.group;
          mesh.instanceColor.needsUpdate = true;
        }
        mesh.computeBoundingSphere();
        return busy;
      },
      pick(ray, e, what) {
        const hit = ray && mesh && ray.intersectObject(mesh)[0];
        if (!hit) {
          tip.hide();
          return;
        }
        const p = who[hit.instanceId];
        if (what === 'click' && p.segment !== S.group) {
          S.group = p.segment;
          groups();
        }
        tip.show(e.clientX, e.clientY, `${p.who}, ${p.segment}`, [
          { value: money(p.spent), label: 'spent' },
          { value: n(p.orders), label: p.orders === 1 ? 'order' : 'orders' },
          { value: `${n(p.days)} days`, label: 'since the last' },
        ]);
      },
    };
  },
  { distance: 12.4, lift: 0.03, yaw: 0.62, pitch: 0.3, sway: 0.12, fov: 38 },
);

// ── loyalty ──
function loyalty() {
  const c = cohorts(S.orders, 6);
  $('#loyal').hidden = c.length < 2;
  if (c.length < 2) return;
  const mean = Array.from({ length: 7 }, (_, k) => {
    const q = c.filter((r) => r.kept[k] !== null && r.size >= 1);
    const w = q.reduce((t, r) => t + r.size, 0);
    return w ? q.reduce((t, r) => t + r.kept[k] * r.size, 0) / w : null;
  });
  const later = mean.slice(1).filter((v) => v !== null);
  const avg = later.reduce((a, b) => a + b, 0) / (later.length || 1);
  const top = Math.max(10, ...c.flatMap((r) => r.kept.slice(1).filter((v) => v !== null)));
  const a = css('--w-bg');
  const b = css('--accent');
  say(
    '#loyalSays',
    'In any later month, about ',
    [`${pct(avg)} of customers`],
    ` who’ve bought once come back and buy again.${later.length > 3 ? (mean[1] - (mean[5] ?? mean[1]) > 4 ? ' It fades as the months go by, so the first few weeks matter most.' : ' It holds steady rather than fading, which means the ones who stay really stay.') : ''}`,
  );
  $('#heat').replaceChildren(
    h(
      'table',
      { class: 'heat' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'First bought'),
          h('th', {}, 'Customers'),
          ['Same month', ...Array.from({ length: 6 }, (_, k) => `${k + 1} later`)].map((t) => h('th', {}, t)),
        ),
      ),
      h(
        'tbody',
        {},
        c.map((r) =>
          h(
            'tr',
            {},
            h('th', {}, monthName(r.month)),
            h('td', { class: 'size' }, n(r.size)),
            r.kept.map((v, k) => {
              if (v === null) return h('td', {});
              const u = k ? Math.min(1, v / top) : 0;
              const q = mix(a, b, u * 0.85);
              const bright = (q.r * 299 + q.g * 587 + q.b * 114) / 1000;
              return h(
                'td',
                {
                  style: k ? { background: `rgb(${q.r} ${q.g} ${q.b})`, color: bright > 140 ? '#0d0d0d' : '#fff' } : {},
                },
                pct(v),
              );
            }),
          ),
        ),
      ),
      h(
        'tfoot',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'Everyone'),
          h('td', { class: 'size' }, n(c.reduce((t, r) => t + r.size, 0))),
          mean.map((v) => h('td', {}, v === null ? '' : pct(v))),
        ),
      ),
    ),
  );
}

// ── products and seasons ──
function shelf() {
  const p = products(S.orders);
  $('#sells').hidden = !p.length;
  if (!p.length) return;
  const top = p[0];
  const max = Math.max(...p.map((x) => x.revenue / (1 - x.returnRate / 100 || 1)));
  const bad = p.filter((x) => x.units >= 20).sort((a, b) => b.returnRate - a.returnRate)[0];
  say(
    '#sellSays',
    [top.product],
    ` brings in ${pct(top.share)} of sales.${bad?.returned ? ` Watch ${bad.product === top.product ? 'its returns too' : bad.product}: ${pct(bad.returnRate, 1)} of the units sold come back.` : ''}`,
  );
  $('#shelf').replaceChildren(
    ...p.slice(0, 12).map((x) => {
      const lost = x.revenue * (x.returned / (x.units || 1));
      return h(
        'div',
        {
          class: 'good',
          onpointermove: (e) =>
            tip.show(e.clientX, e.clientY, x.product, [
              { value: money(x.revenue), label: 'sold' },
              { value: n(x.units), label: 'units' },
              { value: n(x.returned), label: 'came back' },
            ]),
          onpointerleave: () => tip.hide(),
        },
        h('span', {}, x.product),
        h(
          'div',
          { class: 'b' },
          h('i', { style: { width: `${(100 * (x.revenue - lost)) / max}%` } }),
          x.returned ? h('em', { style: { width: `${(100 * lost) / max}%` } }) : '',
        ),
        h(
          'span',
          {},
          money(x.revenue),
          h('small', {}, x.returned ? `${pct(x.returnRate, 1)} returned` : 'none returned'),
        ),
      );
    }),
    h(
      'p',
      { class: 'fine' },
      `Solid is what stayed sold. Striped is the share that came back.${p.length > 12 ? ` Showing 12 of ${n(p.length)} products.` : ''}`,
    ),
  );
  if (!still())
    animate(
      $$('#shelf .b i'),
      { transform: ['scaleX(.6)', 'scaleX(1)'] },
      { type: spring, bounce: 0.12, duration: 0.5, delay: stagger(0.02) },
    );
}
function columns(host, items, fmt, hi) {
  const max = Math.max(1, ...items.map((x) => x.v));
  $(host).replaceChildren(
    h(
      'div',
      { class: 'cols-chart', role: 'img', 'aria-label': items.map((x) => `${x.name} ${fmt(x.v)}`).join(', ') },
      items.map((x) =>
        h(
          'div',
          {
            class: hi(x) ? 'hi' : '',
            onpointermove: (e) => tip.show(e.clientX, e.clientY, x.name, [{ value: x.tip }]),
            onpointerleave: () => tip.hide(),
          },
          h('span', {}, fmt(x.v)),
          h('i', { style: { height: `${(82 * x.v) / max}%` } }),
        ),
      ),
    ),
    h(
      'div',
      { class: 'cols-names', 'aria-hidden': 'true' },
      items.map((x) => h('span', {}, x.name.slice(0, 3))),
    ),
  );
}
function when() {
  const { months, days } = seasons(S.orders);
  $('#when').hidden = !months.length;
  if (!months.length) return;
  // months that came round twice are averaged, so a long file doesn't favour them
  const per = months.map((m) => ({ ...m, v: m.revenue / m.years }));
  const avg = per.reduce((s, m) => s + m.v, 0) / per.length;
  const hot = per.reduce((a, b) => (b.v > a.v ? b : a));
  const all = days.reduce((a, b) => a + b, 0);
  const top = days.indexOf(Math.max(...days));
  const low = days.indexOf(Math.min(...days));
  const spread = (days[top] - days[low]) / (all / 7);
  say(
    '#whenSays',
    [MONTHS[hot.month]],
    ` is the strongest month, ${pct((100 * hot.v) / avg - 100)} above an average one. ${spread < 0.25 ? 'Days of the week barely differ, so staff them the same.' : `${DAYS[top]} is the busiest day and ${DAYS[low]} the quietest.`}`,
  );
  columns(
    '#byMonth',
    per.map((m) => ({
      name: MONTHS[m.month],
      v: (100 * m.v) / avg,
      tip: `${money(m.v)} in a typical ${MONTHS[m.month]}`,
    })),
    (v) => n(v),
    (x) => x.name === MONTHS[hot.month],
  );
  columns(
    '#byDay',
    days.map((v, i) => ({ name: DAYS[i], v: (100 * v) / all, tip: money(v) })),
    (v) => pct(v),
    (x) => x.name === DAYS[top],
  );
}

// ═══ start ═════════════════════════════════════════════════════
const sampleText = await fetchData('data/orders.csv', 'text');
dropFile($('#drop'), $('#pick'), (text, name) => open(text, name, false));
$('#sample').addEventListener('click', () => open(sampleText, 'orders.csv', true));
open(sampleText, 'orders.csv', true);
addEventListener('fx:theme', () => setTimeout(loyalty, 80));
