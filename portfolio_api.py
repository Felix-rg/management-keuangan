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

    @app.post('/api/portfolio/assets')
    async def add_asset(request: Request):
        current_user(request, write=True)
        from fastapi import HTTPException
        from sqlalchemy.exc import IntegrityError
        data = await request.json()
        if not isinstance(data, dict):
            raise HTTPException(400, 'Invalid data')
        name = str(data.get('name', '')).strip()
        symbol = str(data.get('symbol', '')).strip().upper()
        kind = str(data.get('kind', '')).strip()
        if not name or len(name)>120 or not symbol or len(symbol)>60 or kind not in ('gold','stock','crypto','fund','other'):
            raise HTTPException(400, 'Invalid asset')
        try:
            with session_factory().begin() as db:
                asset = Asset(name=name, symbol=symbol, kind=kind, currency='IDR')
                db.add(asset)
                db.flush()
                return {'id':asset.id}
        except IntegrityError:
            raise HTTPException(409, 'Asset already exists')

    @app.put('/api/portfolio/assets/{asset_id}/quote')
    async def manual_quote(asset_id: int, request: Request):
        current_user(request, write=True)
        from fastapi import HTTPException
        from decimal import Decimal, InvalidOperation
        from models import utcnow
        data = await request.json()
        try:
            price = Decimal(str(data['unit_price_idr']))
            if not price.is_finite() or price <= 0 or price >= Decimal('1e20') or price.as_tuple().exponent < -8:
                raise ValueError()
        except (KeyError, TypeError, ValueError, InvalidOperation):
            raise HTTPException(400, 'Invalid IDR price')
        with session_factory().begin() as db:
            if not db.get(Asset, asset_id):
                raise HTTPException(404, 'Asset not found')
            db.merge(AssetQuote(asset_id=asset_id, unit_price_idr=price, source='manual', observed_at=utcnow()))
        return {'ok':True}
