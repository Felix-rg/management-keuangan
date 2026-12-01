"""Read-only inventory for a controlled legacy-to-V6 migration.

Run locally with LEGACY_DATABASE_URL set to the original database.
Never prints personal records or credentials. No writes to source or target.
"""
import os
import json
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

TABLES = (
    "accounts", "categories", "transactions", "budgets", "goals",
    "goal_deposits", "debts", "debt_payments", "recurring",
    "portfolio_assets", "portfolio_trades", "portfolio_quotes",
    "portfolio_quote_history", "portfolio_cash_links",
    "portfolio_provider_values", "wealth_snapshots", "wealth_mission",
    "guide_preferences",
)

def inventory():
    url = make_url(os.environ["LEGACY_DATABASE_URL"])
    if url.drivername not in ("postgres", "postgresql", "postgresql+psycopg"):
        raise RuntimeError("PostgreSQL required")
    engine = create_engine(url.set(drivername="postgresql+psycopg"),
                           connect_args={"connect_timeout":8})
    try:
        with engine.connect() as conn:
            with conn.begin():
                conn.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
                result = {}
                for table in TABLES:
                    present = conn.execute(text("SELECT to_regclass(:name)"),{"name":"public."+table}).scalar_one()
                    result[table] = conn.execute(text(f'SELECT count(*) FROM public."{table}"')).scalar_one() if present else None
                if result["transactions"] is not None:
                    result["transaction_kinds"] = dict(conn.execute(text("SELECT kind,count(*) FROM public.transactions GROUP BY kind")).all())
                return result
    finally:
        engine.dispose()

if __name__ == "__main__":
    print(json.dumps(inventory(),indent=2))
