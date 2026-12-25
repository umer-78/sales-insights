"""Copy the sample export into the web demo and record what pandas makes of it.

    python tools/export_demo.py

Writes docs/data/orders.csv (the same messy file as data/orders.csv) and tests/web/expected.json,
which the browser's figures are compared with.
"""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import pandas as pd  # noqa: E402

from salesinsights.analysis import (  # noqa: E402
    cohort_retention,
    monthly_summary,
    rfm_segments,
    seasonality,
    segment_summary,
    top_products,
)
from salesinsights.clean import clean_orders  # noqa: E402


def main() -> None:
    source = ROOT / "data" / "orders.csv"
    target = ROOT / "docs" / "data" / "orders.csv"
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)

    df, report = clean_orders(pd.read_csv(source))
    months, people = monthly_summary(df), rfm_segments(df)
    cohorts, season = cohort_retention(df), seasonality(df)
    expected = {
        "report": {k: v for k, v in vars(report).items() if k != "notes"},
        "monthly": [[f"{i:%Y-%m}", r.revenue, r.returns, r.net_revenue, int(r.orders), int(r.customers)] for i, r in months.iterrows()],
        "products": [[i[0], int(r.units), r.revenue, r.return_rate_percent, r.revenue_share_percent] for i, r in top_products(df, 50).iterrows()],
        "cohorts": [[f"{i:%Y-%m}", *[float(v) for v in r]] for i, r in cohorts.iterrows()],
        "segments": [[i, int(r.customers), r.revenue, r.revenue_share_percent] for i, r in segment_summary(people).iterrows()],
        "people": [[i, int(r.recency_days), int(r.frequency), r.monetary, int(r.r_score), int(r.f_score), int(r.m_score), r.segment]
                   for i, r in people.iloc[::37].iterrows()],
        "season": {i: r.index_vs_average for i, r in season.dropna(subset=["index_vs_average"]).iterrows()},
    }
    out = ROOT / "tests" / "web" / "expected.json"
    out.write_text(json.dumps(expected, indent=1) + "\n", encoding="utf-8")
    print(report.summary())
    print(f"wrote {target.relative_to(ROOT)} and {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
