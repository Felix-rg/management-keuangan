from fastapi import Request
from sqlalchemy import select
from portfolio_models import Asset, AssetTrade, AssetQuote
from portfolio_math import position

def register(app, current_user, session_factory):
    @app.get('/api/portfolio')
    def portfolio(request: Request):
        current_user(request)
        with session_factory()() as db:
            assets = db.scalars(select(Asset).order_by(Asset.id)).all()
            trades = db.scalars(select(AssetTrade).order_by(AssetTrade.trade_date, AssetTrade.id)).all()
            quotes = {q.asset_id:q for q in db.scalars(select(AssetQuote)).all()}
            grouped = {}
            for trade in trades:
                grouped.setdefault(trade.asset_id, []).append(trade)
            items = []
            for asset in assets:
                quote = quotes.get(asset.id)
                result = position(grouped.get(asset.id, []), quote.unit_price_idr if quote else None)
                items.append(dict(result, id=asset.id, name=asset.name, symbol=asset.symbol,
                    kind=asset.kind, quote_source=quote.source if quote else None,
                    quote_at=quote.observed_at.isoformat() if quote else None))
            return {'assets':items, 'valuation_complete':all(x['market_value_idr'] is not None or x['quantity']=='0' for x in items)}
