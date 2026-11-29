import os
import threading
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool
from sqlalchemy.orm import sessionmaker
from models import Base, Account, Category

_engine = None
_sessionmaker = None
_ready = False
_guard = threading.Lock()

DEFAULT_CATEGORIES = [
 ('Gaji','income'),('Bonus','income'),('Usaha','income'),('Hadiah','income'),('Lainnya','income'),
 ('Makan & Minum','expense'),('Transportasi','expense'),('Belanja','expense'),('Tagihan','expense'),
 ('Kesehatan','expense'),('Pendidikan','expense'),('Hiburan','expense'),('Keluarga','expense'),('Lainnya','expense')
]

def session_factory():
    global _engine, _sessionmaker, _ready
    if _sessionmaker is None:
        with _guard:
            if _sessionmaker is None:
                url = os.getenv('DATABASE_URL_V6', '').strip()
                if not url:
                    raise RuntimeError('DATABASE_URL_V6 belum disetel di Vercel Environment Variables.')
                if url.startswith('postgres://'):
                    url = 'postgresql://' + url[len('postgres://'):]
                if url.startswith('postgresql://'):
                    url = 'postgresql+psycopg://' + url[len('postgresql://'):]
                if (os.getenv('VERCEL') or os.getenv('APP_ENV') == 'production') and url.startswith('sqlite'):
                    raise RuntimeError('SQLite tidak boleh digunakan di Vercel. Pakai Neon DATABASE_URL_V6.')
                # Small per-instance pool: reuse warm Neon connections without
                # unbounded connection growth across Vercel instances.
                if url.startswith('postgresql'):
                    _engine = create_engine(url, pool_size=2, max_overflow=1,
                        pool_timeout=10, pool_recycle=240, pool_pre_ping=True,
                        pool_use_lifo=True, connect_args={'connect_timeout': 8, 'prepare_threshold': None})
                else:
                    _engine = create_engine(url, poolclass=NullPool, pool_pre_ping=True)
                _sessionmaker = sessionmaker(bind=_engine, expire_on_commit=False)
    if not _ready:
        with _guard:
            if not _ready:
                # Serialize additive schema initialization across PostgreSQL workers.
                from portfolio_models import AssetQuoteHistory
                with _engine.begin() as conn:
                    if conn.dialect.name == 'postgresql':
                        conn.execute(text('SELECT pg_advisory_xact_lock(70431003)'))
                    Base.metadata.create_all(bind=conn)
                    conn.execute(text('INSERT INTO portfolio_quote_history (asset_id, observed_at, unit_price_idr, source) SELECT asset_id, observed_at, unit_price_idr, source FROM portfolio_quotes WHERE NOT EXISTS (SELECT 1 FROM portfolio_quote_history h WHERE h.asset_id = portfolio_quotes.asset_id AND h.observed_at = portfolio_quotes.observed_at)'))
                with _sessionmaker.begin() as db:
                    if db.query(Account.id).first() is None:
                        db.add(Account(name='Tunai', kind='cash', opening_balance=0))
                    if db.query(Category.id).first() is None:
                        db.add_all(Category(name=n,kind=k) for n,k in DEFAULT_CATEGORIES)
                _ready = True
    return _sessionmaker
