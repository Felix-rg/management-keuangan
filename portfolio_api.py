from decimal import Decimal
from fastapi import Request
from sqlalchemy import select
from portfolio_models import Asset, AssetTrade, AssetQuote, PortfolioCashLink, AssetQuoteHistory, AssetProviderValue
from portfolio_math import position

def save_quote(db, quote):
    # Serialize quote changes for the same asset and retain the previous observation.
    asset = db.scalar(select(Asset).where(Asset.id == quote.asset_id).with_for_update())
    if asset is None:
        return False
    old = db.get(AssetQuote, quote.asset_id, populate_existing=True)
    def remember(q):
        if db.get(AssetQuoteHistory, (q.asset_id, q.observed_at)) is None:
            db.add(AssetQuoteHistory(asset_id=q.asset_id, observed_at=q.observed_at,
                unit_price_idr=q.unit_price_idr, source=q.source))
            db.flush()
    if old is not None:
        remember(old)
        if old.observed_at >= quote.observed_at:
            return False
    remember(quote)
    db.merge(quote)
    return True

def register(app, current_user, session_factory):
    @app.get('/api/portfolio/assets/{asset_id}/market-history')
    def market_history(asset_id: int, request: Request, period: str = '30d'):
        current_user(request)
        from fastapi import HTTPException
        from datetime import datetime, timezone, timedelta
        from urllib.request import urlopen, Request as URLRequest
        from urllib.parse import urlencode
        import json
        durations={'1d':1,'7d':7,'30d':30}
        if period not in durations:
            raise HTTPException(400, 'Periode tidak tersedia')
        with session_factory()() as db:
            asset = db.get(Asset, asset_id)
            if asset is None:
                raise HTTPException(404, 'Aset tidak ditemukan')
            kind,symbol=asset.kind,asset.symbol
        mapping={'BTC':'bitcoin','ETH':'ethereum','SOL':'solana'}
        if kind=='crypto' and symbol in mapping:
            import os
            headers={'Accept':'application/json','User-Agent':'KeuanganMandiri/3'}
            key=os.getenv('COINGECKO_DEMO_API_KEY','').strip()
            if key: headers['x-cg-demo-api-key']=key
            url='https://api.coingecko.com/api/v3/coins/'+mapping[symbol]+'/market_chart?'+urlencode({'vs_currency':'idr','days':durations[period]})
            try:
                with urlopen(URLRequest(url,headers=headers),timeout=8) as response:
                    payload=json.loads(response.read(1048576),parse_float=Decimal)
                history={}
                cutoff=datetime.now(timezone.utc)-timedelta(days=durations[period],minutes=5)
                for t,v in payload['prices']:
                    stamp=datetime.fromtimestamp(float(t)/1000,timezone.utc)
                    price=Decimal(str(v))
                    if cutoff<=stamp<=datetime.now(timezone.utc)+timedelta(minutes=5) and price.is_finite() and 0<price<Decimal('1e20'):
                        history[stamp.isoformat()]={'observed_at':stamp.isoformat(),'unit_price_idr':str(price),'source':'CoinGecko'}
                if not history: raise ValueError('Empty prices')
                return {'currency':'IDR','unit':'coin','source':'CoinGecko','history':[history[t] for t in sorted(history)]}
            except Exception:
                raise HTTPException(503,'Riwayat CoinGecko tidak tersedia.') from None
        if kind!='gold' or symbol!='XAU' or period=='1d':
            raise HTTPException(404, 'Riwayat pasar tidak tersedia')
        now = datetime.now(timezone.utc)
        first = now.date() - timedelta(days=6 if period == '7d' else 29)
        params = urlencode({'symbol':'XAU-USD-SPOT','interval':'1d','from':first.isoformat(),'to':now.date().isoformat(),'limit':40})
        try:
            with urlopen(URLRequest('https://api.goldprice.dev/v1/bars?'+params,headers={'Accept':'application/json','User-Agent':'KeuanganMandiri/3'}),timeout=8) as response:
                payload=json.loads(response.read(262144))
            if payload['symbol'] != 'XAU-USD-SPOT' or payload['interval'] != '1d':
                raise ValueError('Unexpected series')
            points={}
            for bar in payload['bars']:
                stamp=datetime.fromisoformat(bar['bar_start'].replace('Z','+00:00'))
                value=Decimal(str(bar['close']))
                if stamp.tzinfo is None or not first <= stamp.date() <= now.date() or not value.is_finite() or value <= 0 or value > 100000:
                    continue
                points[stamp.isoformat()]=str(value)
            if not points:
                raise ValueError('Empty history')
            fx_start=first-timedelta(days=7)
            fx_url=f'https://api.frankfurter.dev/v1/{fx_start.isoformat()}..{now.date().isoformat()}?base=USD&symbols=IDR'
            with urlopen(URLRequest(fx_url,headers={'Accept':'application/json','User-Agent':'KeuanganMandiri/3'}),timeout=8) as response:
                fx=json.loads(response.read(262144),parse_float=Decimal)
            if fx.get('base')!='USD':
                raise ValueError('Unexpected FX base')
            rates={}
            for day, item in fx['rates'].items():
                rate=Decimal(str(item['IDR']))
                if rate.is_finite() and 1000 < rate < 100000:
                    rates[day]=rate
            history=[]
            for stamp,value in sorted(points.items()):
                day=stamp[:10]
                eligible=[d for d in rates if d<=day]
                if not eligible:
                    continue
                rate_day=max(eligible)
                if (datetime.fromisoformat(day)-datetime.fromisoformat(rate_day)).days>7:
                    continue
                price=(Decimal(value)*rates[rate_day]/Decimal('31.1034768')).quantize(Decimal('1'))
                history.append({'observed_at':stamp,'unit_price_idr':str(price),'fx_date':rate_day,'source':'goldprice.dev + Frankfurter'})
            if not history:
                raise ValueError('Missing historical FX')
            return {'currency':'IDR','unit':'gram','source':'goldprice.dev + Frankfurter','estimated':True,'history':history}
        except Exception:
            raise HTTPException(503,'Riwayat pasar eksternal tidak tersedia. Coba lagi nanti.') from None

    @app.get('/api/portfolio/assets/{asset_id}/history')
    def quote_history(asset_id: int, request: Request, period: str | None = None):
        current_user(request)
        from fastapi import HTTPException
        from datetime import timedelta
        from models import utcnow
        durations = {'1d': 1, '7d': 7, '30d': 30}
        if period is not None and period not in durations:
            raise HTTPException(400, 'Periode tidak valid')
        cutoff = utcnow() - timedelta(days=durations[period]) if period else None
        with session_factory()() as db:
            if db.get(Asset, asset_id) is None:
                raise HTTPException(404, 'Aset tidak ditemukan')
            query = select(AssetQuoteHistory).where(AssetQuoteHistory.asset_id == asset_id)
            if cutoff is not None:
                query = query.where(AssetQuoteHistory.observed_at >= cutoff)
            query = query.order_by(AssetQuoteHistory.observed_at.desc())
            rows = db.scalars(query if period else query.limit(365)).all()
            points = {q.observed_at: q for q in rows}
            latest = db.get(AssetQuote, asset_id)
            if latest is not None and (cutoff is None or latest.observed_at >= cutoff):
                points[latest.observed_at] = latest
            ordered = sorted(points.items())
            return {'history': [{'observed_at': t.isoformat()+'Z', 'unit_price_idr': str(q.unit_price_idr),
                'source': q.source} for t,q in (ordered if period else ordered[-365:])]}

    @app.get('/api/portfolio')
    def portfolio(request: Request):
        current_user(request)
        from models import utcnow
        from datetime import timedelta
        with session_factory()() as db:
            assets = db.scalars(select(Asset).order_by(Asset.id)).all()
            trades = db.scalars(select(AssetTrade).order_by(AssetTrade.trade_date, AssetTrade.id)).all()
            quotes = {q.asset_id:q for q in db.scalars(select(AssetQuote)).all()}
            provider_values = {v.asset_id:v for v in db.scalars(select(AssetProviderValue)).all()}
            grouped = {}
            for trade in trades:
                grouped.setdefault(trade.asset_id, []).append(trade)
            items = []
            for asset in assets:
                quote = quotes.get(asset.id)
                result = position(grouped.get(asset.id, []), quote.unit_price_idr if quote else None)
                v=provider_values.get(asset.id)
                valid=bool(v and v.quantity==Decimal(result['quantity']))
                provider=dict(provider=v.provider,quantity=str(v.quantity),value_idr=v.value_idr,observed_at=v.observed_at.isoformat()+'Z',valid=valid,
                    unrealized_idr=v.value_idr-result['cost_idr'] if valid else None,
                    return_pct=round((v.value_idr-result['cost_idr'])*100/result['cost_idr'],2) if valid and result['cost_idr'] else None) if v else None
                items.append(dict(result, provider_value=provider, id=asset.id, name=asset.name, symbol=asset.symbol,
                    kind=asset.kind, average_cost_idr=str(Decimal(result['cost_idr'])/Decimal(result['quantity'])) if Decimal(result['quantity']) else None, unit_price_idr=str(quote.unit_price_idr) if quote else None, quote_source=quote.source if quote else None,
                    quote_at=quote.observed_at.isoformat()+'Z' if quote else None,
                    quote_stale=bool(quote and quote.observed_at < utcnow()-timedelta(days=1)),
                    return_pct=round(result['unrealized_idr']*100/result['cost_idr'],2) if result['cost_idr'] and result['unrealized_idr'] is not None else None))
            return {'assets':items, 'total_cost_idr':sum(x['cost_idr'] for x in items), 'known_market_value_idr':sum(x['market_value_idr'] or 0 for x in items), 'known_unrealized_idr':sum(x['unrealized_idr'] or 0 for x in items), 'valuation_complete':all(x['market_value_idr'] is not None or Decimal(x['quantity']) == 0 for x in items)}

    @app.put('/api/portfolio/assets/{asset_id}/provider-value')
    async def provider_value(asset_id: int, request: Request):
        current_user(request, write=True)
        from fastapi import HTTPException
        from decimal import InvalidOperation
        from models import utcnow
        data=await request.json()
        try:
            provider=str(data['provider']).strip()
            qty=Decimal(str(data['quantity']))
            value=int(str(data['value_idr']))
            if not provider or len(provider)>100 or not qty.is_finite() or not 0<qty<Decimal('1e16') or qty.as_tuple().exponent < -12 or not 0<=value<=10**13:
                raise ValueError()
        except (KeyError,TypeError,ValueError,InvalidOperation):
            raise HTTPException(400,'Data valuasi tidak valid')
        with session_factory().begin() as db:
            asset=db.scalar(select(Asset).where(Asset.id==asset_id).with_for_update())
            if asset is None: raise HTTPException(404,'Aset tidak ditemukan')
            trades=db.scalars(select(AssetTrade).where(AssetTrade.asset_id==asset_id).order_by(AssetTrade.trade_date,AssetTrade.id)).all()
            if Decimal(position(trades,None)['quantity'])!=qty:
                raise HTTPException(409,'Jumlah di laporan berbeda dengan kepemilikan. Koreksi riwayat transaksi dahulu.')
            db.merge(AssetProviderValue(asset_id=asset_id,provider=provider,quantity=qty,value_idr=value,observed_at=utcnow()))
        return {'ok':True}

    @app.delete('/api/portfolio/assets/{asset_id}/provider-value')
    def clear_provider_value(asset_id: int, request: Request):
        current_user(request, write=True)
        with session_factory().begin() as db:
            db.scalar(select(Asset).where(Asset.id==asset_id).with_for_update())
            v=db.get(AssetProviderValue,asset_id)
            if v: db.delete(v)
        return {'ok':True}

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
            save_quote(db, AssetQuote(asset_id=asset_id, unit_price_idr=price, source='manual', observed_at=utcnow()))
        return {'ok':True}

    @app.post('/api/portfolio/holdings')
    async def add_holding(request: Request):
        return await record_movement(request, 'buy')

    @app.post('/api/portfolio/disposals')
    async def add_disposal(request: Request):
        return await record_movement(request, 'sell')

    async def record_movement(request: Request, side: str):
        current_user(request, write=True)
        from fastapi import HTTPException
        from decimal import Decimal, InvalidOperation
        from datetime import date, datetime, timezone, timedelta
        from models import Account
        from sqlalchemy.exc import IntegrityError
        data = await request.json()
        try:
            quantity = Decimal(str(data['quantity']))
            gross = int(str(data['gross_idr']))
            fee = int(str(data.get('fee_idr', 0)))
            if not 0 <= fee <= 10**13 or gross + fee > 10**13: raise ValueError()
            account_id = int(str(data['account_id']))
            asset_id = int(str(data['asset_id']))
            acquired = date.fromisoformat(data['trade_date'])
            if acquired > datetime.now(timezone(timedelta(hours=7))).date(): raise ValueError()
            if side == 'sell' and fee > gross: raise ValueError()
            key = data['request_key']
            debit = data.get('affects_cash', False)
            if not isinstance(debit, bool): raise ValueError()
            if not quantity.is_finite() or quantity <= 0 or quantity >= Decimal('1e16') or quantity.as_tuple().exponent < -12 or not 0 < gross <= 10**13 or not isinstance(key,str) or not 1 <= len(key) <= 80:
                raise ValueError()
        except (KeyError, TypeError, ValueError, InvalidOperation):
            raise HTTPException(400, 'Invalid holding')
        try:
            with session_factory().begin() as db:
                asset = db.scalar(select(Asset).where(Asset.id == asset_id).with_for_update())
                if asset is None: raise HTTPException(404, 'Aset tidak ditemukan')
                existing = db.scalar(select(AssetTrade).where(AssetTrade.request_key == key))
                if existing:
                    if existing.side != side: raise HTTPException(409, 'Request key already used')
                    if (existing.asset_id, existing.account_id, existing.quantity, existing.gross_idr, existing.fee_idr, existing.trade_date) != (asset_id, account_id, quantity, gross, fee, acquired):
                        raise HTTPException(409, 'Request key already used')
                    if bool(db.get(PortfolioCashLink, existing.id)) != debit:
                        raise HTTPException(409, 'Request key already used')
                    return {'id':existing.id}
                account = db.get(Account, account_id)
                if account is None or account.archived:
                    raise HTTPException(400, 'Rekening tidak tersedia')
                holding = AssetTrade(asset_id=asset_id, account_id=account_id, trade_date=acquired,
                    side=side, quantity=quantity, gross_idr=gross, fee_idr=fee, request_key=key)
                db.add(holding)
                db.flush()
                trades = db.scalars(select(AssetTrade).where(AssetTrade.asset_id == asset_id).order_by(AssetTrade.trade_date, AssetTrade.id)).all()
                try:
                    position(trades)
                except ValueError:
                    raise HTTPException(409, 'Jumlah kepemilikan tidak mencukupi pada tanggal pencatatan atau riwayat setelahnya')
                if debit:
                    db.add(PortfolioCashLink(trade_id=holding.id))
                return {'id':holding.id}
        except IntegrityError:
            raise HTTPException(409, 'Duplicate holding request')


    @app.post('/api/portfolio/quotes/refresh')
    def refresh_quotes(request: Request):
        current_user(request, write=True)
        import json
        from urllib.request import Request as URLRequest, urlopen
        from models import utcnow
        from datetime import timedelta
        mapping = {'BTC':'bitcoin','ETH':'ethereum','SOL':'solana'}
        with session_factory()() as db:
            assets = [(a.id, mapping[a.symbol]) for a in db.scalars(select(Asset)).all() if a.kind == 'crypto' and a.symbol in mapping]
            now = utcnow()
            assets = [(i,k) for i,k in assets if not (q:=db.get(AssetQuote,i)) or q.observed_at < now-timedelta(minutes=15)]
        if not assets:
            return {'updated':0,'message':'Tidak ada harga yang perlu diperbarui'}
        ids = ','.join(sorted({k for _,k in assets}))
        try:
            url = 'https://api.coingecko.com/api/v3/simple/price?ids='+ids+'&vs_currencies=idr&include_last_updated_at=true'
            with urlopen(URLRequest(url,headers={'Accept':'application/json','User-Agent':'KeuanganMandiri/3'}),timeout=5) as response:
                payload = json.loads(response.read(65536),parse_float=Decimal)
        except Exception:
            from fastapi import HTTPException
            raise HTTPException(503,'Sumber harga tidak tersedia. Harga sebelumnya tetap disimpan.')
        from datetime import datetime, timezone
        count = 0
        with session_factory().begin() as db:
            for i,k in assets:
                try:
                    item=payload[k]
                    price=Decimal(str(item['idr'])).quantize(Decimal('0.00000001'))
                    observed=datetime.fromtimestamp(int(item['last_updated_at']),timezone.utc).replace(tzinfo=None)
                    if not price.is_finite() or not 0 < price < Decimal('1e20') or observed > utcnow()+timedelta(minutes=5): continue
                except (KeyError,ValueError,TypeError,ArithmeticError,OverflowError): continue
                if not db.get(Asset,i): continue
                old=db.get(AssetQuote,i)
                if old and old.observed_at >= observed: continue
                if save_quote(db, AssetQuote(asset_id=i,unit_price_idr=price,source='CoinGecko',observed_at=observed)):
                    count+=1
        return {'updated':count}


    @app.post('/api/portfolio/quotes/gold/refresh')
    def refresh_gold(request: Request):
        current_user(request, write=True)
        import re
        from html import unescape
        from urllib.request import urlopen, Request as URLRequest
        from datetime import datetime, timedelta, timezone
        from models import utcnow
        from fastapi import HTTPException
        with session_factory()() as db:
            ids=[a.id for a in db.scalars(select(Asset)).all() if a.kind=='gold' and a.symbol=='ANTAM']
        if not ids: return {'updated':0}
        try:
            with urlopen(URLRequest('https://www.logammulia.com/id/sell/gold?npwp=off',headers={'User-Agent':'KeuanganMandiri/3'}),timeout=6) as response:
                raw=response.read(1000000).decode('utf-8')
            plain=unescape(re.sub(r'<[^>]*>', ' ', raw))
            pattern=r'Harga\s+Buyback\s*:\s*Rp\s*([0-9.,]+)'
            datepattern=r'Perubahan\s+Terakhir\s*:\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4}\s+\d{2}:\d{2}:\d{2})'
            m=re.search(pattern,plain,re.I)
            t=re.search(datepattern,plain,re.I)
            price=Decimal(re.sub(r'[.,]','',m.group(1)))
            observed=datetime.strptime(t.group(1),'%d %b %Y %H:%M:%S').replace(tzinfo=timezone(timedelta(hours=7))).astimezone(timezone.utc).replace(tzinfo=None)
            if not 100000 <= price <= 100000000 or observed>utcnow()+timedelta(minutes=5): raise ValueError()
        except Exception:
            raise HTTPException(503,'Harga Antam tidak dapat diverifikasi. Harga lama tetap disimpan.')
        count=0
        with session_factory().begin() as db:
            for i in ids:
                old=db.get(AssetQuote,i)
                if old and old.observed_at>=observed: continue
                if save_quote(db, AssetQuote(asset_id=i,unit_price_idr=price,source='Antam LM buyback / gram',observed_at=observed)):
                    count+=1
        return {'updated':count}


    def editable_holding(db, holding_id):
        from fastapi import HTTPException
        asset_id=db.scalar(select(AssetTrade.asset_id).where(AssetTrade.id==holding_id))
        if asset_id is None:
            raise HTTPException(404,'Transaksi tidak ditemukan')
        db.scalar(select(Asset).where(Asset.id==asset_id).with_for_update())
        trade=db.scalar(select(AssetTrade).where(AssetTrade.id==holding_id).with_for_update())
        if trade is None:
            raise HTTPException(404,'Transaksi tidak ditemukan')
        if trade.side!='buy' or db.scalar(select(AssetTrade.id).where(AssetTrade.asset_id==asset_id,AssetTrade.side=='sell').limit(1)) is not None:
            raise HTTPException(409,'Aset memiliki penjualan; koreksi membutuhkan rekonsiliasi terlebih dahulu.')
        return trade

    @app.put('/api/portfolio/holdings/{holding_id}')
    async def edit_holding(holding_id: int, request: Request):
        current_user(request, write=True)
        from fastapi import HTTPException
        from decimal import InvalidOperation
        from datetime import date
        from models import Account
        data=await request.json()
        try:
            quantity=Decimal(str(data['quantity']))
            gross=int(str(data['gross_idr']))
            fee=int(str(data.get('fee_idr',0)))
            acquired=date.fromisoformat(data['trade_date'])
            account_id=int(str(data['account_id']))
            debit=data['affects_cash']
            if not isinstance(debit,bool) or not quantity.is_finite() or not 0<quantity<Decimal('1e16') or quantity.as_tuple().exponent < -12 or not 0<gross<=10**13 or not 0<=fee<=10**13 or gross+fee>10**13:
                raise ValueError()
        except (KeyError,TypeError,ValueError,InvalidOperation):
            raise HTTPException(400,'Data pembelian tidak valid')
        with session_factory().begin() as db:
            trade=editable_holding(db,holding_id)
            account=db.get(Account,account_id)
            if account is None or (account.archived and account_id!=trade.account_id):
                raise HTTPException(400,'Rekening tidak tersedia')
            trade.quantity=quantity
            trade.gross_idr=gross
            trade.fee_idr=fee
            trade.trade_date=acquired
            trade.account_id=account_id
            link=db.get(PortfolioCashLink,trade.id)
            if debit and link is None: db.add(PortfolioCashLink(trade_id=trade.id))
            elif not debit and link is not None: db.delete(link)
        return {'ok':True}

    @app.delete('/api/portfolio/holdings/{holding_id}')
    def delete_holding(holding_id: int, request: Request):
        current_user(request, write=True)
        with session_factory().begin() as db:
            trade=editable_holding(db,holding_id)
            link=db.get(PortfolioCashLink,trade.id)
            restored=trade.gross_idr+trade.fee_idr if link is not None else 0
            if link is not None:
                db.delete(link)
                db.flush()
            db.delete(trade)
        return {'ok':True,'restored_cash_idr':restored}

    @app.get('/api/portfolio/holdings')
    def holding_history(request: Request):
        current_user(request)
        with session_factory()() as db:
            trades=db.scalars(select(AssetTrade).order_by(AssetTrade.trade_date.desc(),AssetTrade.id.desc())).all()
            return {'holdings':[{'id':t.id,'side':t.side,'asset_id':t.asset_id,'account_id':t.account_id,'trade_date':t.trade_date.isoformat(),'quantity':str(t.quantity),'gross_idr':t.gross_idr,'fee_idr':t.fee_idr,'purchase_unit_price_idr':str(Decimal(t.gross_idr)/t.quantity),'affects_cash':bool(db.get(PortfolioCashLink,t.id))} for t in trades]}


    @app.post('/api/portfolio/quotes/spot/refresh')
    def refresh_spot(request: Request):
        current_user(request, write=True)
        import os, json, logging
        from urllib.error import HTTPError, URLError
        from urllib.request import urlopen, Request as URLRequest
        from datetime import datetime, timezone, timedelta
        from models import utcnow
        from fastapi import HTTPException
        with session_factory()() as db:
            ids=[a.id for a in db.scalars(select(Asset)).all() if a.kind=='gold' and a.symbol=='XAU']
        if not ids: return {'updated':0,'status':'no_asset'}
        key=os.environ.get('GOLDAPI_DEV_KEY','').strip()
        if not key: raise HTTPException(503,'API emas spot belum dikonfigurasi.')
        source='goldapi.dev spot 24K / gram'
        def fetch(path):
            with urlopen(URLRequest('https://goldapi.dev/api/v1/'+path,headers={'X-API-Key':key,'Accept':'application/json','User-Agent':'KeuanganMandiri/3'}),timeout=5) as response:
                return json.loads(response.read(65536),parse_float=Decimal)
        def parse_stamp(value):
            stamp=datetime.fromisoformat(value.replace('Z','+00:00'))
            if stamp.tzinfo is None: raise ValueError()
            observed=stamp.astimezone(timezone.utc).replace(tzinfo=None)
            if observed>utcnow()+timedelta(minutes=5): raise ValueError()
            return observed
        try:
            currency='IDR'
            try:
                data=fetch('price/XAU/IDR/24')
            except HTTPError as exc:
                if exc.code!=400: raise
                try:
                    reason=json.loads(exc.read(8192)).get('error')
                except Exception:
                    reason=None
                if reason!='unknown_currency_or_unavailable':
                    raise HTTPException(503,'GoldAPI menolak parameter harga IDR.') from None
                currency='USD'
                data=fetch('price/XAU/USD/24')
            if data['symbol']!='XAU' or data['currency']!=currency or data['karat']!=24: raise ValueError()
            price=Decimal(str(data['gram']))
            observed=parse_stamp(data['updatedAt'])
            if currency=='USD':
                rates=fetch('rates')
                if rates['base']!='USD': raise ValueError()
                rate=Decimal(str(rates['rates']['IDR']))
                if not rate.is_finite() or rate<=0: raise ValueError()
                observed=min(observed,parse_stamp(rates['_server_time']))
                price*=rate
                source='goldapi.dev spot 24K / gram (USD x IDR rate)'
            price=price.quantize(Decimal('0.00000001'))
            if not price.is_finite() or not 100000<=price<=100000000: raise ValueError()
        except HTTPError as exc:
            try:
                code=json.loads(exc.read(8192)).get('error')
            except Exception:
                code=None
            messages={
                'invalid_api_key':'API key GoldAPI tidak valid.',
                'api_key_required':'GoldAPI tidak menerima API key.',
                'email_not_verified':'Email akun GoldAPI belum diverifikasi.',
                'key_disabled':'API key GoldAPI dinonaktifkan.',
                'account_suspended':'Akun GoldAPI ditangguhkan.',
                'unknown_currency_or_unavailable':'Harga emas IDR tidak tersedia.',
                'rate_limit_exceeded':'Kuota GoldAPI habis. Coba lagi nanti.',
                'prices_unavailable':'Harga GoldAPI sedang tidak tersedia.',
                'not_found':'Endpoint GoldAPI tidak ditemukan.',
            }
            logging.getLogger(__name__).warning('GoldAPI HTTP %s',exc.code)
            raise HTTPException(503,messages.get(code,f'GoldAPI HTTP {exc.code}.')+' Harga lama dipertahankan.') from None
        except (URLError, TimeoutError, OSError):
            logging.getLogger(__name__).warning('GoldAPI connection failed')
            raise HTTPException(503,'Koneksi ke GoldAPI gagal. Harga lama dipertahankan.') from None
        except (ValueError, TypeError, KeyError, ArithmeticError, AttributeError):
            logging.getLogger(__name__).warning('GoldAPI invalid quote response')
            raise HTTPException(503,'Respons harga GoldAPI tidak valid. Harga lama dipertahankan.') from None
        count=0
        with session_factory().begin() as db:
            for i in ids:
                old=db.get(AssetQuote,i)
                if not db.get(Asset,i) or (old and old.observed_at>=observed): continue
                if save_quote(db, AssetQuote(asset_id=i,unit_price_idr=price,source=source,observed_at=observed)):
                    count+=1
        return {'updated':count,'status':'live','quote':{'unit_price_idr':str(price),'observed_at':observed.isoformat()+'Z','source':source}}


    @app.put('/api/portfolio/assets/{asset_id}')
    async def edit_asset(asset_id: int, request: Request):
        current_user(request, write=True)
        from fastapi import HTTPException
        from sqlalchemy.exc import IntegrityError
        data = await request.json()
        name = data.get('name') if isinstance(data, dict) else None
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
            raise HTTPException(400, 'Nama aset tidak valid')
        try:
            with session_factory().begin() as db:
                asset = db.get(Asset, asset_id)
                if asset is None:
                    raise HTTPException(404, 'Aset tidak ditemukan')
                asset.name = name.strip()
        except IntegrityError:
            raise HTTPException(409, 'Data aset konflik')
        return {'ok': True}

    @app.delete('/api/portfolio/assets/{asset_id}')
    def delete_asset(asset_id: int, request: Request):
        current_user(request, write=True)
        from fastapi import HTTPException
        from sqlalchemy.exc import IntegrityError
        try:
            with session_factory().begin() as db:
                asset = db.scalar(select(Asset).where(Asset.id == asset_id).with_for_update())
                if asset is None:
                    raise HTTPException(404, 'Aset tidak ditemukan')
                if db.scalar(select(AssetTrade.id).where(AssetTrade.asset_id == asset_id).limit(1)) is not None:
                    raise HTTPException(409, 'Aset memiliki riwayat transaksi dan tidak boleh dihapus')
                quote = db.get(AssetQuote, asset_id)
                if quote is not None:
                    db.delete(quote)
                    db.flush()
                db.query(AssetQuoteHistory).filter(AssetQuoteHistory.asset_id == asset_id).delete(synchronize_session=False)
                db.delete(asset)
        except IntegrityError:
            raise HTTPException(409, 'Aset masih digunakan')
        return {'ok': True}
