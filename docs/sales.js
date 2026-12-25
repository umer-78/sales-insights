// The browser half of salesinsights: the rules of clean.py and the questions of analysis.py, on plain arrays.
// tests/web holds every figure to what pandas gives for the same file.

// ── reading a file ─────────────────────────────────────────────
export function parseCSV(text) {
  const head = text.slice(0, 4000).split(/\r?\n/)[0];
  const sep = [',', ';', '\t', '|'].map((c) => [head.split(c).length, c]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const header = (rows.shift() || []).map((v) => v.trim());
  return { header, rows: rows.map((r) => (r.length === header.length ? r : header.map((_, i) => r[i] ?? ''))) };
}

// the columns the analysis needs, and the names other shops give them
export const FIELDS = [
  [
    'order_id',
    'Order number',
    true,
    /^(order|invoice|receipt|transaction)?[ _-]?(id|no|number|name|#)$|^(order|invoice|name)$/i,
  ],
  ['order_date', 'Date', true, /date|created|placed|time/i],
  ['unit_price', 'Price of one', true, /(unit|item|line)[ _-]?(item[ _-]?)?(price|cost|amount)|^price|price$|^rate$/i],
  ['quantity', 'Quantity', false, /qty|quantity|units|pieces/i],
  ['customer_id', 'Customer', false, /customer|client|buyer|email/i],
  ['product', 'Product', false, /product|item[ _-]?name|lineitem[ _-]?name|description|title/i],
  ['sku', 'Product code', false, /sku|stock ?code|barcode|item[ _-]?code/i],
  ['category', 'Category', false, /categ|department|type/i],
  ['discount_percent', 'Discount, %', false, /discount.*(%|percent|pct|rate)|^discount$/i],
  ['country', 'Country', false, /country|region/i],
  ['channel', 'Channel', false, /channel|source/i],
];
export function guessColumns(header) {
  const map = {};
  const used = new Set();
  const take = (f, i) => {
    if (i >= 0 && !used.has(i)) {
      map[f] = i;
      used.add(i);
    }
  };
  for (const [f] of FIELDS)
    take(
      f,
      header.findIndex((n) => n.toLowerCase().replace(/[ -]+/g, '_') === f),
    );
  for (const [f, , , like] of FIELDS)
    if (!(f in map))
      take(
        f,
        header.findIndex((n, i) => !used.has(i) && like.test(n)),
      );
  return map;
}
export const missingColumns = (map) => FIELDS.filter(([f, , need]) => need && !(f in map)).map(([, name]) => name);

// ── cleaning ───────────────────────────────────────────────────
const COUNTRIES = {
  pakistan: 'Pakistan',
  pk: 'Pakistan',
  'united arab emirates': 'United Arab Emirates',
  uae: 'United Arab Emirates',
  'united kingdom': 'United Kingdom',
  uk: 'United Kingdom',
  'saudi arabia': 'Saudi Arabia',
  ksa: 'Saudi Arabia',
};
export function toNumber(v) {
  const t = String(v ?? '').replace(/[^\d.-]/g, '');
  return t === '' || !Number.isFinite(Number(t)) ? NaN : Number(t);
}
// each known format by name, never guessed row by row: 03/04/2026 is always the 3rd of April here
export function toDate(v) {
  const t = String(v ?? '').trim();
  let m = t.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?(?:Z| ?[+-]\d{2}:?\d{2})?$/,
  );
  let p = m && [m[1], m[2], m[3], m[4], m[5]];
  if (!p) {
    m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2}))?$/);
    p = m && [m[3], m[2], m[1], m[4], m[5]];
  }
  if (!p) return NaN;
  const [y, mo, d, hh = 0, mm = 0] = p.map((x) => (x === undefined ? 0 : Number(x)));
  const at = Date.UTC(y, mo - 1, d, hh, mm);
  const back = new Date(at);
  return back.getUTCMonth() === mo - 1 && back.getUTCDate() === d && hh < 24 && mm < 60 ? at : NaN;
}
export const RULES = { duplicates: true, prices: true, returns: true, dates: true, countries: true };
const cents = (v) => {
  const r = Math.round(Math.abs(v) * 100 + 1e-7) / 100;
  return v < 0 ? -r : r;
};

// Turning a rule off shows what the figures would have been without it, the way a hurried spreadsheet gets them.
export function clean({ header, rows }, map = guessColumns(header), rules = RULES) {
  const get = (r, f, d = '') => (f in map ? r[map[f]] : d);
  const report = {
    rows_in: rows.length,
    rows_out: 0,
    duplicates_removed: 0,
    bad_dates: 0,
    bad_prices: 0,
    missing_customers: 0,
    returns: 0,
    countries_normalised: 0,
    day_first: 0,
    symbols: 0,
  };
  const seen = new Set();
  const orders = [];
  const fates = [];
  rows.forEach((r, i) => {
    const key = JSON.stringify(r);
    if (seen.has(key)) {
      report.duplicates_removed++;
      if (rules.duplicates) {
        fates.push('duplicate');
        return;
      }
    } else seen.add(key);
    const raw = get(r, 'order_date');
    let at = toDate(raw);
    if (/^\d{1,2}\/\d/.test(raw.trim())) {
      report.day_first++;
      if (!rules.dates && !Number.isNaN(at)) {
        const d = new Date(at);
        if (d.getUTCDate() <= 12) at = Date.UTC(d.getUTCFullYear(), d.getUTCDate() - 1, d.getUTCMonth() + 1);
      }
    }
    if (Number.isNaN(at)) {
      report.bad_dates++;
      fates.push('date');
      return;
    }
    const text = String(get(r, 'unit_price'));
    const price = rules.prices
      ? toNumber(text)
      : /^\s*-?\d+(\.\d+)?\s*$/.test(text)
        ? Number(text)
        : Number.parseFloat(text.replace(/^[^\d-]+/, '')) || NaN;
    if (/[^\d.\-\s]/.test(text)) report.symbols++;
    if (Number.isNaN(price)) {
      report.bad_prices++;
      fates.push('price');
      return;
    }
    let qty = 'quantity' in map ? Math.trunc(toNumber(get(r, 'quantity')) || 0) : 1;
    if (qty < 0) {
      report.returns++;
      if (!rules.returns) qty = -qty;
    }
    const who = String(get(r, 'customer_id')).trim();
    if (!who) report.missing_customers++;
    const was = String(get(r, 'country'));
    const country = rules.countries ? COUNTRIES[was.trim().toLowerCase()] || was : was;
    if (country !== was) report.countries_normalised++;
    const off = toNumber(get(r, 'discount_percent', '0')) || 0;
    const d = new Date(at);
    fates.push('kept');
    orders.push({
      row: i,
      id: get(r, 'order_id') || `row ${i + 1}`,
      at,
      month: d.getUTCFullYear() * 12 + d.getUTCMonth(),
      who: who || 'guest',
      sku: get(r, 'sku') || get(r, 'product') || 'unknown',
      product: get(r, 'product') || get(r, 'sku') || 'Unnamed',
      category: get(r, 'category') || '',
      qty,
      price,
      off,
      country,
      channel: String(get(r, 'channel')).trim().toLowerCase(),
      revenue: cents(qty * price * (1 - off / 100)),
    });
  });
  report.rows_out = orders.length;
  return { orders, report, fates };
}

// ── the questions ──────────────────────────────────────────────
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
function group(a, f) {
  const m = new Map();
  for (const x of a) {
    const k = f(x);
    (m.get(k) || m.set(k, []).get(k)).push(x);
  }
  return m;
}
const uniq = (a, f) => new Set(a.map(f)).size;
export const monthName = (m, long) =>
  new Date(Date.UTC(Math.floor(m / 12), m % 12)).toLocaleDateString('en', {
    month: long ? 'long' : 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

export function totals(orders) {
  const sales = orders.filter((o) => o.qty >= 0);
  const back = orders.filter((o) => o.qty < 0);
  const gross = sum(sales, (o) => o.revenue);
  const returned = -sum(back, (o) => o.revenue);
  return {
    gross,
    returned,
    net: gross - returned,
    orders: uniq(sales, (o) => o.id),
    customers: new Set(orders.filter((o) => o.who !== 'guest').map((o) => o.who)).size,
  };
}
export function monthly(orders) {
  const sales = group(
    orders.filter((o) => o.qty >= 0),
    (o) => o.month,
  );
  const back = group(
    orders.filter((o) => o.qty < 0),
    (o) => o.month,
  );
  return [...sales.keys()]
    .sort((a, b) => a - b)
    .map((month) => {
      const s = sales.get(month);
      const revenue = sum(s, (o) => o.revenue);
      const returns = -sum(back.get(month) || [], (o) => o.revenue);
      const n = uniq(s, (o) => o.id);
      return {
        month,
        revenue,
        returns,
        net: revenue - returns,
        orders: n,
        customers: uniq(s, (o) => o.who),
        average: revenue / n,
      };
    });
}
export function products(orders) {
  const back = group(
    orders.filter((o) => o.qty < 0),
    (o) => o.sku,
  );
  const sales = orders.filter((o) => o.qty >= 0);
  const all = sum(sales, (o) => o.revenue);
  return [...group(sales, (o) => o.sku)]
    .map(([sku, s]) => {
      const units = sum(s, (o) => o.qty);
      const returned = -sum(back.get(sku) || [], (o) => o.qty);
      const revenue = sum(s, (o) => o.revenue);
      return {
        sku,
        product: s[0].product,
        category: s[0].category,
        units,
        returned,
        revenue,
        orders: uniq(s, (o) => o.id),
        returnRate: (100 * returned) / (units + returned || 1),
        share: (100 * revenue) / (all || 1),
      };
    })
    .sort((a, b) => b.revenue - a.revenue);
}
// guests are left out: rows with no customer can't be followed from month to month
export function cohorts(orders, months = 6) {
  const people = group(
    orders.filter((o) => o.qty >= 0 && o.who !== 'guest'),
    (o) => o.who,
  );
  const table = new Map();
  let last = 0;
  for (const [, s] of people) {
    const first = Math.min(...s.map((o) => o.month));
    const row = table.get(first) || table.set(first, { size: 0, back: [] }).get(first);
    row.size++;
    for (const m of new Set(s.map((o) => o.month - first))) row.back[m] = (row.back[m] || 0) + 1;
    last = Math.max(last, ...s.map((o) => o.month));
  }
  return [...table]
    .sort((a, b) => a[0] - b[0])
    .map(([month, r]) => ({
      month,
      size: r.size,
      kept: Array.from({ length: months + 1 }, (_, k) =>
        month + k > last ? null : Math.round(((r.back[k] || 0) / r.size) * 1000) / 10,
      ),
    }));
}
// quartiles the way pandas.qcut cuts them: linear interpolation, right edges included
function quartile(values, unique) {
  const v = values.slice().sort((a, b) => a - b);
  const q = [0, 0.25, 0.5, 0.75, 1].map((p) => {
    const i = p * (v.length - 1);
    const lo = Math.floor(i);
    return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (i - lo);
  });
  const edges = unique ? q.filter((x, i) => !i || x !== q[i - 1]) : q;
  return (x) => {
    for (let i = 1; i < edges.length; i++) if (x <= edges[i]) return i;
    return Math.max(1, edges.length - 1);
  };
}
const ranks = (people, f) => {
  const o = people.map((p, i) => [f(p), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const r = [];
  o.forEach(([, i], k) => {
    r[i] = k + 1;
  });
  return r;
};
export const SEGMENTS = ['champions', 'loyal', 'new or occasional', 'at risk (valuable)', 'needs attention', 'lost'];
export function segmentOf(r, f, m) {
  if (r >= 3 && f >= 3) return m >= 3 ? 'champions' : 'loyal';
  if (r >= 3) return 'new or occasional';
  if (f >= 3 && m >= 3) return 'at risk (valuable)';
  return r === 1 && f <= 2 ? 'lost' : 'needs attention';
}
export function rfm(orders) {
  const sales = orders.filter((o) => o.qty >= 0 && o.who !== 'guest');
  if (!sales.length) return [];
  const now = sales.reduce((t, o) => Math.max(t, o.at), 0);
  const people = [...group(sales, (o) => o.who)]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([who, s]) => {
      const last = s.reduce((t, o) => Math.max(t, o.at), 0);
      const fav = [...group(s, (o) => o.product)].sort(
        (a, b) => sum(b[1], (o) => o.qty) - sum(a[1], (o) => o.qty),
      )[0][0];
      return {
        who,
        last,
        days: Math.floor((now - last) / 864e5),
        orders: uniq(s, (o) => o.id),
        spent: sum(s, (o) => o.revenue),
        favourite: fav,
      };
    });
  const rq = quartile(
    people.map((p) => p.days),
    true,
  );
  const fr = ranks(people, (p) => p.orders);
  const mr = ranks(people, (p) => p.spent);
  const fq = quartile(fr);
  const mq = quartile(mr);
  people.forEach((p, i) => {
    p.r = 5 - rq(p.days);
    p.f = fq(fr[i]);
    p.m = mq(mr[i]);
    p.segment = segmentOf(p.r, p.f, p.m);
  });
  return people.sort((a, b) => b.spent - a.spent);
}
export function segments(people) {
  const all = sum(people, (p) => p.spent);
  return [...group(people, (p) => p.segment)]
    .map(([segment, s]) => ({
      segment,
      customers: s.length,
      revenue: sum(s, (p) => p.spent),
      share: (100 * sum(s, (p) => p.spent)) / (all || 1),
      orders: sum(s, (p) => p.orders) / s.length,
      days: sum(s, (p) => p.days) / s.length,
    }))
    .sort((a, b) => b.revenue - a.revenue);
}
export function seasons(orders) {
  const sales = orders.filter((o) => o.qty >= 0);
  const day = Array(7).fill(0);
  const byMonth = group(sales, (o) => o.month % 12);
  for (const o of sales) day[(new Date(o.at).getUTCDay() + 6) % 7] += o.revenue;
  const m = [...byMonth]
    .sort((a, b) => a[0] - b[0])
    .map(([k, s]) => ({ month: k, revenue: sum(s, (o) => o.revenue), years: uniq(s, (o) => o.month) }));
  const mean = sum(m, (x) => x.revenue) / (m.length || 1);
  return { months: m.map((x) => ({ ...x, index: (100 * x.revenue) / mean })), days: day };
}
export const toCSV = (rows) =>
  rows
    .map((r) =>
      r
        .map((v) => {
          const t = String(v ?? '');
          const safe = typeof v === 'string' && /^[=+@\t\r]|^-(?!\d)/.test(t) ? `'${t}` : t;
          return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\n') + '\n';
