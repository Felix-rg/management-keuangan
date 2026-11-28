"""Additive portfolio schema; monetary values are integer IDR."""
from datetime import date, datetime
from decimal import Decimal
from sqlalchemy import BigInteger, Date, DateTime, ForeignKey, Integer, Numeric, String, UniqueConstraint, CheckConstraint
from sqlalchemy.orm import Mapped, mapped_column
from models import Base, utcnow

class Asset(Base):
    __tablename__ = 'portfolio_assets'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    symbol: Mapped[str] = mapped_column(String(60))
    kind: Mapped[str] = mapped_column(String(30))
    currency: Mapped[str] = mapped_column(String(3), default='IDR')
    __table_args__ = (UniqueConstraint('kind', 'symbol', name='uq_portfolio_asset_symbol'),)

class AssetTrade(Base):
    __tablename__ = 'portfolio_trades'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    asset_id: Mapped[int] = mapped_column(ForeignKey('portfolio_assets.id', ondelete='RESTRICT'), index=True)
    account_id: Mapped[int] = mapped_column(ForeignKey('accounts.id', ondelete='RESTRICT'))
    trade_date: Mapped[date] = mapped_column(Date, index=True)
    side: Mapped[str] = mapped_column(String(4))
    quantity: Mapped[Decimal] = mapped_column(Numeric(28, 12))
    gross_idr: Mapped[int] = mapped_column(BigInteger)
    fee_idr: Mapped[int] = mapped_column(BigInteger, default=0)
    request_key: Mapped[str] = mapped_column(String(80), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    __table_args__ = (
        CheckConstraint("side IN ('buy', 'sell')", name='ck_portfolio_side'),
        CheckConstraint('quantity > 0 AND gross_idr > 0 AND fee_idr >= 0', name='ck_portfolio_trade_values'),
        CheckConstraint("side != 'sell' OR fee_idr <= gross_idr", name='ck_portfolio_sale_fee'),
    )

class AssetQuote(Base):
    __tablename__ = 'portfolio_quotes'
    asset_id: Mapped[int] = mapped_column(ForeignKey('portfolio_assets.id', ondelete='CASCADE'), primary_key=True)
    unit_price_idr: Mapped[Decimal] = mapped_column(Numeric(28, 8))
    source: Mapped[str] = mapped_column(String(100))
    observed_at: Mapped[datetime] = mapped_column(DateTime)
    __table_args__ = (CheckConstraint('unit_price_idr > 0', name='ck_portfolio_quote_positive'),)


class PortfolioCashLink(Base):
    __tablename__ = 'portfolio_cash_links'
    trade_id: Mapped[int] = mapped_column(ForeignKey('portfolio_trades.id', ondelete='CASCADE'), primary_key=True)


class AssetQuoteHistory(Base):
    __tablename__ = 'portfolio_quote_history'
    asset_id: Mapped[int] = mapped_column(ForeignKey('portfolio_assets.id', ondelete='CASCADE'), primary_key=True)
    observed_at: Mapped[datetime] = mapped_column(DateTime, primary_key=True)
    unit_price_idr: Mapped[Decimal] = mapped_column(Numeric(28, 8))
    source: Mapped[str] = mapped_column(String(100))
    __table_args__ = (CheckConstraint('unit_price_idr > 0', name='ck_portfolio_history_positive'),)


class AssetProviderValue(Base):
    """Manual statement valuation, separate from market quotes and trade ledger."""
    __tablename__ = 'portfolio_provider_values'
    asset_id: Mapped[int] = mapped_column(ForeignKey('portfolio_assets.id', ondelete='CASCADE'), primary_key=True)
    provider: Mapped[str] = mapped_column(String(100))
    quantity: Mapped[Decimal] = mapped_column(Numeric(28, 12))
    value_idr: Mapped[int] = mapped_column(BigInteger)
    observed_at: Mapped[datetime] = mapped_column(DateTime)
    __table_args__ = (CheckConstraint('quantity > 0 AND value_idr >= 0', name='ck_provider_value_positive'),)


class WealthSnapshot(Base):
    __tablename__ = 'wealth_snapshots'
    snapshot_date: Mapped[date] = mapped_column(Date, primary_key=True)
    liquid_idr: Mapped[int] = mapped_column(BigInteger)
    asset_value_idr: Mapped[int] = mapped_column(BigInteger)
    debt_net_idr: Mapped[int] = mapped_column(BigInteger)
    net_worth_idr: Mapped[int] = mapped_column(BigInteger)
    observed_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

class WealthMission(Base):
    __tablename__ = 'wealth_mission'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    target_idr: Mapped[int] = mapped_column(BigInteger)
    monthly_savings_idr: Mapped[int] = mapped_column(BigInteger)
    __table_args__ = (CheckConstraint('target_idr > 0 AND monthly_savings_idr >= 0', name='ck_wealth_mission_amount'),)
