"""Keuangan Mandiri: single-owner financial tracker on Vercel + Neon PostgreSQL.

The API is protected by a signed HttpOnly session and CSRF header. The repository
contains no login credentials or DB secrets. Money amounts are INTEGER rupiah.
"""
import calendar
import hashlib
import hmac
import os
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response, RedirectResponse
from fastapi.staticfiles import StaticFiles
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import and_, case, func, or_
from sqlalchemy.exc import IntegrityError

from database import session_factory
from models import GuidePreference, Account, Budget, Category, Debt, DebtPayment, Goal, GoalDeposit, LoginAttempt, Recurring, Transaction

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

APP_NAME = 'Keuangan Mandiri'
app = FastAPI(title=APP_NAME, docs_url=None, redoc_url=None, openapi_url=None)
from beta_v6 import router as beta_v6_router
app.include_router(beta_v6_router)
from admin_v6 import router as admin_v6_router
app.include_router(admin_v6_router)
from owner_import_v6 import router as owner_import_v6_router
app.include_router(owner_import_v6_router)
from planning_v6 import router as planning_v6_router
app.include_router(planning_v6_router)

STATIC = Path(__file__).resolve().parent / 'public'
# Di Vercel, public/ dipublikasikan melalui CDN dan sering tidak ikut masuk
# ke bundle Python Function. Mount hanya untuk pengembangan lokal.
assets_dir = STATIC / 'assets'
if not os.getenv('VERCEL') and assets_dir.is_dir():
    app.mount('/assets', StaticFiles(directory=str(assets_dir)), name='assets')
COOKIE = 'km_session'
KINDS = ('income','expense','transfer')

@app.middleware('http')
async def headers(request: Request, call_next):
    try:
        response = await call_next(request)
    except RuntimeError:
        return JSONResponse({'detail':'Konfigurasi server/database belum lengkap. Periksa DATABASE_URL dan secret.'},status_code=503)
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Referrer-Policy'] = 'no-referrer'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://cdn.jsdelivr.net https://tessdata.projectnaptha.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    if request.url.path.startswith('/api/'):
        response.headers['Cache-Control'] = 'no-store, private'
    return response

@app.get('/', include_in_schema=False)
def index():
    # File public/index.html tidak selalu tersedia di fungsi serverless Vercel.
    # CDN Vercel otomatis menyajikan public/index.html sebagai /index.html.
    page = STATIC / 'index.html'
    if page.is_file():
        return FileResponse(page)
    return RedirectResponse(url='/index.html', status_code=307)

@app.get('/health', include_in_schema=False)
def health():
    return {'status':'ok', 'app':'Keuangan Mandiri', 'version':'2.1'}


@app.get('/health/db', include_in_schema=False)
def health_db():
    """Tes database tanpa membocorkan URI atau kredensial PostgreSQL."""
    from sqlalchemy import text
    try:
        Session = session_factory()
        with Session() as db:
            db.execute(text('SELECT 1')).scalar_one()
        return {'status':'ok', 'database':'connected'}
    except Exception:
        # Rincian teknis hanya tersedia di Vercel Runtime Logs.
        import logging
        logging.getLogger(__name__).exception('Database health check failed')
        return JSONResponse({'status':'error', 'database':'unavailable',
                             'hint':'Cek DATABASE_URL / Runtime Logs Vercel'}, status_code=503)


def today():
    return datetime.now(ZoneInfo('Asia/Jakarta')).date()


def fail(message, status=400):
    raise HTTPException(status_code=status, detail=message)


def config():
    secret = os.getenv('SESSION_SECRET','')
    password = os.getenv('APP_PASSWORD','')
    pw_hash = os.getenv('APP_PASSWORD_HASH','')
    if len(secret) < 32 or (not password and not pw_hash):
        raise RuntimeError('SESSION_SECRET (32+ chars) dan APP_PASSWORD/APP_PASSWORD_HASH wajib diatur')
    return secret, password, pw_hash


def signer():
    return URLSafeTimedSerializer(config()[0],salt='km-owner-session-v1')


def is_production():
    return os.getenv('VERCEL') == '1' or os.getenv('APP_ENV') == 'production'


def current_user(request: Request, write=False):
    raw = request.cookies.get(COOKIE)
    if not raw:
        fail('Silakan login terlebih dahulu.',401)
    try:
        session = signer().loads(raw,max_age=60*60*24*7)
    except (BadSignature,SignatureExpired):
        fail('Sesi habis, silakan login ulang.',401)
    if not isinstance(session,dict) or session.get('u') != 'owner':
        fail('Sesi tidak valid.',401)
    if write:
        provided = request.headers.get('x-csrf-token','')
        expected = session.get('csrf','')
        if not provided or not isinstance(expected,str) or not hmac.compare_digest(provided,expected):
            fail('Token keamanan tidak valid. Muat ulang halaman.',403)
        origin = request.headers.get('origin')
        if origin:
            from urllib.parse import urlsplit
            url = urlsplit(origin)
            if url.scheme != request.url.scheme or url.netloc != request.url.netloc:
                # trusted reverse proxy may have incoming scheme=http on Vercel;
                # compare Host and HTTPS production separately.
                host = request.headers.get('host','')
                if url.netloc != host or (is_production() and url.scheme != 'https'):
                    fail('Origin tidak diizinkan.',403)
    return session


def verify_password(given):
    _,plain,encoded = config()
    if encoded:
        try:
            algorithm,iterations,salt,hash_hex = encoded.split('$')
            if algorithm != 'pbkdf2_sha256' or not (100000 <= int(iterations) <= 2000000):
                return False
            derived = hashlib.pbkdf2_hmac('sha256',given.encode(),bytes.fromhex(salt),int(iterations)).hex()
            return hmac.compare_digest(derived,hash_hex)
        except (ValueError,TypeError):
            return False
    return hmac.compare_digest(given.encode(),plain.encode())


def row(m):
    from sqlalchemy import inspect
    from decimal import Decimal
    def val(v):
        if isinstance(v, Decimal): return str(v)
        if isinstance(v,(date,datetime)):
            return v.isoformat()
        return v
    return {c.key:val(getattr(m,c.key)) for c in inspect(m).mapper.column_attrs}


def txt(data,key,max_len=180,required=False):
    value = str(data.get(key,'') or '').strip()
    if required and not value:
        fail(f'{key} wajib diisi.')
    if len(value)>max_len:
        fail(f'{key} terlalu panjang (maks {max_len} karakter).')
    return value


def integer(data,key,positive=True,allow_zero=False):
    value = data.get(key)
    if isinstance(value,bool) or value is None or not re.fullmatch(r'-?\d+',str(value)):
        fail(f'{key} harus berupa angka rupiah bulat.')
    num = int(value)
    if abs(num)>10**13:
        fail(f'{key} terlalu besar.')
    if positive and (num < 0 if allow_zero else num <=0):
        fail(f'{key} harus positif.')
    return num


def day(data,key,nullable=False):
    value = data.get(key)
    if nullable and not value:
        return None
    try:
        return date.fromisoformat(str(value))
    except (ValueError,TypeError):
        fail(f'{key} bukan tanggal YYYY-MM-DD yang valid.')


def month_field(value):
    value = str(value or today().strftime('%Y-%m'))
    if not re.fullmatch(r'\d{4}-(0[1-9]|1[0-2])',value):
        fail('Bulan harus YYYY-MM.')
    if not 2000<=int(value[:4])<=2100:
        fail('Tahun di luar batas.')
    return value


def get_one(db, cls, ident):
    try:
        pk = int(ident)
    except (TypeError,ValueError):
        fail('ID tidak valid.')
    value = db.get(cls,pk)
    if value is None:
        fail('Data tidak ditemukan.',404)
    return value


def account(db,ident):
    obj=get_one(db,Account,ident)
    if obj.archived:
        fail('Akun diarsipkan. Pilih akun aktif.')
    return obj


def category(db,ident,kind):
    obj=get_one(db,Category,ident)
    if obj.archived or obj.kind != kind:
        fail('Kategori tidak aktif atau tipenya tidak cocok.')
    return obj


def tx_fields(db,data):
    kind=txt(data,'kind',16,True)
    if kind not in KINDS:
        fail('Tipe transaksi tidak dikenal.')
    amount=integer(data,'amount')
    from_id=account(db,data.get('account_id')).id
    to_id=None
    cat_id=None
    if kind=='transfer':
        to_id=account(db,data.get('to_account_id')).id
        if to_id==from_id:
            fail('Akun asal dan tujuan harus berbeda.')
    else:
        cat_id=category(db,data.get('category_id'),kind).id
    return dict(tx_date=day(data,'tx_date'),kind=kind,amount=amount,account_id=from_id,
                to_account_id=to_id,category_id=cat_id,note=txt(data,'note',240))


def create_tx(db,data):
    t=Transaction(**tx_fields(db,data))
    db.add(t)
    db.flush()
    return t


def add_months(d,months):
    ym=d.year*12+d.month-1+months
    yy,mm=divmod(ym,12)
    mm+=1
    return date(yy,mm,min(d.day,calendar.monthrange(yy,mm)[1]))


def next_day(d,interval):
    if interval=='weekly':
        return d+timedelta(days=7)
    if interval=='monthly':
        return add_months(d,1)
    if interval=='yearly':
        return add_months(d,12)
    fail('Interval transaksi berulang tidak valid.')


@app.post('/api/auth/login')
async def login(request: Request):
    body=await request.json()
    supplied=str(body.get('password',''))
    name=str(body.get('username','')).strip()
    username=os.getenv('APP_USERNAME','owner')
    secret,_,_=config()
    addr = request.headers.get('x-real-ip') or (request.client.host if request.client else 'unknown')
    fingerprint=hmac.new(secret.encode(),str(addr).encode(),hashlib.sha256).hexdigest()
    now=datetime.now(timezone.utc).replace(tzinfo=None)
    Session=session_factory()
    refused=False
    with Session.begin() as db:
        attempts=db.query(LoginAttempt).filter(LoginAttempt.ip_hash==fingerprint,LoginAttempt.at>=now-timedelta(minutes=15)).count()
        if attempts>=8:
            fail('Terlalu banyak percobaan. Coba lagi dalam 15 menit.',429)
        valid_name=hmac.compare_digest(name.encode(),username.encode())
        valid_pass=verify_password(supplied)
        if not (valid_name and valid_pass):
            db.add(LoginAttempt(ip_hash=fingerprint))
            refused=True
        else:
            db.query(LoginAttempt).filter(LoginAttempt.ip_hash==fingerprint).delete(synchronize_session=False)
    if refused:
        fail('Username atau password salah.',401)
    csrf=secrets.token_urlsafe(32)
    cookie=signer().dumps({'u':'owner','csrf':csrf})
    response=JSONResponse({'ok':True,'username':username,'csrf':csrf})
    response.set_cookie(COOKIE,cookie,httponly=True,secure=is_production(),samesite='strict',max_age=604800,path='/')
    return response


@app.get('/api/auth/me')
def me(request:Request):
    s=current_user(request)
    return {'ok':True,'username':os.getenv('APP_USERNAME','owner'),'csrf':s['csrf']}


@app.post('/api/auth/logout')
def logout(request: Request):
    current_user(request,write=True)
    response=JSONResponse({'ok':True})
    response.delete_cookie(COOKIE,path='/',secure=is_production(),httponly=True,samesite='strict')
    return response


@app.get('/api/bootstrap')
def bootstrap(request:Request, month:str|None=None):
    current_user(request)
    m=month_field(month)
    first=date.fromisoformat(m+'-01')
    stop=add_months(first,1)
    Session=session_factory()
    with Session() as db:
        accounts=db.query(Account).order_by(Account.archived,Account.name).all()
        categories=db.query(Category).order_by(Category.kind,Category.name).all()
        recent=db.query(Transaction).filter(Transaction.tx_date>=first,Transaction.tx_date<stop).order_by(Transaction.tx_date.desc(),Transaction.id.desc()).limit(400).all()
        total_rows=len(recent) if len(recent)<400 else (db.query(func.count(Transaction.id)).filter(Transaction.tx_date>=first,Transaction.tx_date<stop).scalar() or 0)
        # One grouped query instead of seven sequential network round trips.
        from sqlalchemy import extract
        year=extract('year',Transaction.tx_date)
        month_num=extract('month',Transaction.tx_date)
        grouped=db.query(year,month_num,Transaction.kind,func.sum(Transaction.amount)).filter(
            Transaction.tx_date>=add_months(first,-5),Transaction.tx_date<stop,
            Transaction.kind.in_(['income','expense'])).group_by(year,month_num,Transaction.kind).all()
        sums_by_month={(int(y),int(n),k):int(v) for y,n,k,v in grouped}
        months=[]
        for n in range(5,-1,-1):
            d=add_months(first,-n)
            months.append({'month':d.strftime('%Y-%m'),'income':sums_by_month.get((d.year,d.month,'income'),0),'expense':sums_by_month.get((d.year,d.month,'expense'),0)})
        month_sum=months[-1]
        inflows=dict(db.query(Transaction.account_id,func.coalesce(func.sum(case((Transaction.kind=='income',Transaction.amount),else_=-Transaction.amount)),0)).group_by(Transaction.account_id).all())
        incoming=dict(db.query(Transaction.to_account_id,func.coalesce(func.sum(Transaction.amount),0)).filter(Transaction.kind=='transfer').group_by(Transaction.to_account_id).all())
        portfolio_debits=dict(db.query(AssetTrade.account_id,func.sum(case((AssetTrade.side=='buy',-AssetTrade.gross_idr-AssetTrade.fee_idr),else_=AssetTrade.gross_idr-AssetTrade.fee_idr))).join(PortfolioCashLink,PortfolioCashLink.trade_id==AssetTrade.id).group_by(AssetTrade.account_id).all())
        for account_id, amount in portfolio_debits.items():
            inflows[account_id]=int(inflows.get(account_id,0))+int(amount)
        bycat=dict(db.query(Transaction.category_id,func.coalesce(func.sum(Transaction.amount),0)).filter(
            Transaction.tx_date>=first,Transaction.tx_date<stop,Transaction.kind=='expense').group_by(Transaction.category_id).all())
        budget=db.query(Budget).filter(Budget.month==m).all()
        goals=db.query(Goal).order_by(Goal.id.desc()).all()
        deposits=db.query(GoalDeposit.goal_id,func.coalesce(func.sum(GoalDeposit.amount),0)).group_by(GoalDeposit.goal_id).all()
        debts=db.query(Debt).order_by(Debt.id.desc()).all()
        paid=dict(db.query(DebtPayment.debt_id,func.coalesce(func.sum(DebtPayment.amount),0)).group_by(DebtPayment.debt_id).all())
        recurring=db.query(Recurring).order_by(Recurring.active.desc(),Recurring.next_date).all()
        return {'month':m,'accounts':[dict(row(a),balance=a.opening_balance+int(inflows.get(a.id,0))+int(incoming.get(a.id,0))) for a in accounts],
                'categories':[row(c) for c in categories], 'transactions':[row(t) for t in recent],
                'transaction_count':total_rows,'budgets':[dict(row(b),spent=int(bycat.get(b.category_id,0))) for b in budget],
                'goals':[dict(row(g),saved=int(deposits.get(g.id,0))) for g in goals],
                'debts':[dict(row(d),paid=int(paid.get(d.id,0))) for d in debts], 'recurring':[row(r) for r in recurring],
                'expense_by_category':[{'category_id':c,'amount':int(total)} for c,total in bycat.items()],
                'summary':{'income':int(month_sum.get('income',0)),'expense':int(month_sum.get('expense',0)),'balance':sum(a.opening_balance+int(inflows.get(a.id,0))+int(incoming.get(a.id,0)) for a in accounts)},
                'trend':months,'server_date':today().isoformat()}


@app.get('/api/planner/history')
def planner_history(request: Request):
    current_user(request)
    from sqlalchemy import extract
    now=today()
    stop=now.replace(day=1)
    first=add_months(stop,-6)
    with session_factory()() as db:
        y=extract('year',Transaction.tx_date)
        m=extract('month',Transaction.tx_date)
        rows=db.query(y,m,Transaction.kind,func.sum(Transaction.amount),func.count(Transaction.id)).filter(
            Transaction.tx_date>=first,Transaction.tx_date<stop,
            Transaction.kind.in_(['income','expense'])).group_by(y,m,Transaction.kind).all()
        grouped={}
        for year,month,kind,total,count in rows:
            key=f'{int(year):04d}-{int(month):02d}'
            item=grouped.setdefault(key,{'income':0,'expense':0,'income_count':0,'expense_count':0})
            item[kind]=int(total);item[kind+'_count']=int(count)
        months=[]
        for i in range(6):
            day=add_months(first,i);key=day.strftime('%Y-%m')
            months.append(dict(grouped.get(key,{'income':0,'expense':0,'income_count':0,'expense_count':0}),month=key))
        return {'months':months,'as_of':now.isoformat(),'basis':'completed_calendar_months'}

@app.post('/api/command')
async def command(request:Request):
    current_user(request,write=True)
    payload=await request.json()
    from starlette.concurrency import run_in_threadpool
    return await run_in_threadpool(execute_command,payload)


def execute_command(payload):
    entity=str(payload.get('entity',''))
    action=str(payload.get('action','create'))
    data=payload.get('data') or {}
    if not isinstance(data,dict):
        fail('Format data tidak valid.')
    if entity not in ('account','category','transaction','budget','goal','goal_deposit','debt','debt_payment','recurring'):
        fail('Entitas tidak dikenal.')
    if action not in ('create','update','delete'):
        fail('Perintah tidak dikenal.')
    if entity in ('goal_deposit','debt_payment') and action!='create':
        fail('Catatan pembayaran/setoran hanya bisa dibuat dari menu ini.')
    Session=session_factory()
    try:
        with Session.begin() as db:
            cls={'account':Account,'category':Category,'transaction':Transaction,'budget':Budget,'goal':Goal,
                 'debt':Debt,'recurring':Recurring}.get(entity)
            obj=get_one(db,cls,data.get('id')) if action!='create' else None
            if action=='delete':
                if entity in ('account','category'):
                    obj.archived=True
                elif entity=='transaction':
                    if obj.payment_id is not None:
                        fail('Transaksi pembayaran hutang/piutang tidak bisa dihapus terpisah.')
                    db.delete(obj)
                elif entity=='goal':
                    db.query(GoalDeposit).filter(GoalDeposit.goal_id==obj.id).delete()
                    db.delete(obj)
                elif entity=='debt':
                    payments=db.query(DebtPayment).filter(DebtPayment.debt_id==obj.id).all()
                    for p in payments:
                        if p.transaction_id:
                            t=db.get(Transaction,p.transaction_id)
                            if t:
                                db.delete(t)
                        db.delete(p)
                    db.delete(obj)
                else:
                    db.delete(obj)
                return {'ok':True}
            if entity=='account':
                name=txt(data,'name',90,True)
                kind=txt(data,'kind',25,True)
                if kind not in ('cash','bank','ewallet','savings','other'):
                    fail('Jenis akun tidak valid.')
                if action=='create':
                    db.add(Account(name=name,kind=kind,opening_balance=integer(data,'opening_balance',positive=False)))
                else:
                    obj.name=name; obj.kind=kind
                    if 'opening_balance' in data:
                        obj.opening_balance=integer(data,'opening_balance',positive=False)
                    if 'archived' in data:
                        obj.archived=bool(data['archived'])
            elif entity=='category':
                name=txt(data,'name',70,True)
                kind=txt(data,'kind',10,True)
                if kind not in ('income','expense'):
                    fail('Jenis kategori tidak valid.')
                if action=='create':
                    db.add(Category(name=name,kind=kind))
                else:
                    if obj.kind!=kind:
                        fail('Jenis kategori lama tidak boleh diubah.')
                    obj.name=name
                    if 'archived' in data:
                        obj.archived=bool(data['archived'])
            elif entity=='transaction':
                fields=tx_fields(db,data)
                if action=='create':
                    db.add(Transaction(**fields))
                else:
                    if obj.payment_id is not None:
                        fail('Transaksi hasil pembayaran hutang/piutang tidak boleh diubah.')
                    for key,value in fields.items():
                        setattr(obj,key,value)
            elif entity=='budget':
                c=category(db,data.get('category_id'),'expense')
                values=dict(category_id=c.id,month=month_field(data.get('month')),amount=integer(data,'amount'))
                if action=='create':
                    db.add(Budget(**values))
                else:
                    for k,v in values.items():setattr(obj,k,v)
            elif entity=='goal':
                values=dict(name=txt(data,'name',100,True),target=integer(data,'target'))
                if action=='create':db.add(Goal(**values))
                else:
                    for k,v in values.items():setattr(obj,k,v)
            elif entity=='goal_deposit':
                g=get_one(db,Goal,data.get('goal_id'))
                db.add(GoalDeposit(goal_id=g.id,amount=integer(data,'amount'),deposit_date=day(data,'deposit_date'),note=txt(data,'note',240)))
            elif entity=='debt':
                kind=txt(data,'kind',12,True)
                if kind not in ('debt','receivable'):
                    fail('Jenis hutang/piutang tidak valid.')
                amount=integer(data,'amount')
                values=dict(kind=kind,person=txt(data,'person',110,True),amount=amount,
                            due_date=day(data,'due_date',True),note=txt(data,'note',240))
                if action=='create':db.add(Debt(**values))
                else:
                    total=db.query(func.coalesce(func.sum(DebtPayment.amount),0)).filter(DebtPayment.debt_id==obj.id).scalar()
                    if amount < total:
                        fail('Total hutang/piutang tidak boleh lebih kecil dari yang telah dibayar.')
                    if kind!=obj.kind and total:
                        fail('Jenis tidak boleh berubah setelah ada pembayaran.')
                    for k,v in values.items():setattr(obj,k,v)
            elif entity=='debt_payment':
                d=get_one(db,Debt,data.get('debt_id'))
                a=account(db,data.get('account_id'))
                amount=integer(data,'amount')
                already=db.query(func.coalesce(func.sum(DebtPayment.amount),0)).filter(DebtPayment.debt_id==d.id).scalar()
                if already+amount>d.amount:
                    fail('Pembayaran melebihi sisa hutang/piutang.')
                paid_date=day(data,'paid_date')
                p=DebtPayment(debt_id=d.id,account_id=a.id,amount=amount,paid_date=paid_date)
                db.add(p); db.flush()
                kind='expense' if d.kind=='debt' else 'income'
                # Payments appear in cashflow without being double-counted as manual transactions.
                t=Transaction(tx_date=paid_date,kind=kind,amount=amount,account_id=a.id,
                              note=('Bayar hutang: ' if kind=='expense' else 'Terima piutang: ')+d.person,
                              payment_id=p.id)
                db.add(t); db.flush(); p.transaction_id=t.id
            elif entity=='recurring':
                fields=tx_fields(db,dict(data,tx_date=data.get('next_date')))
                interval=txt(data,'interval',10,True)
                if interval not in ('weekly','monthly','yearly'):
                    fail('Interval harus mingguan, bulanan, atau tahunan.')
                values={k:v for k,v in fields.items() if k!='tx_date'}
                values.update(next_date=day(data,'next_date'),interval=interval,active=bool(data.get('active',True)))
                if action=='create':db.add(Recurring(**values))
                else:
                    for k,v in values.items():setattr(obj,k,v)
            db.flush()
            return {'ok':True}
    except IntegrityError:
        fail('Data duplikat, sedang dipakai, atau melanggar aturan database. Cek kembali isian.',409)


@app.post('/api/recurring/process')
def process_recurring(request:Request):
    current_user(request,write=True)
    Session=session_factory()
    count=0
    with Session.begin() as db:
        jobs=db.query(Recurring).filter(Recurring.active.is_(True),Recurring.next_date<=today()).order_by(Recurring.id).with_for_update(skip_locked=True).all()
        for r in jobs:
            processed=0
            while r.next_date<=today() and processed<24:
                exists=db.query(Transaction.id).filter(Transaction.recurring_id==r.id,Transaction.tx_date==r.next_date).first()
                if not exists:
                    db.add(Transaction(tx_date=r.next_date,kind=r.kind,amount=r.amount,
                                       account_id=r.account_id,to_account_id=r.to_account_id,
                                       category_id=r.category_id,note=r.note,recurring_id=r.id))
                    count+=1
                r.next_date=next_day(r.next_date,r.interval)
                processed+=1
    return {'ok':True,'processed':count}


@app.get('/api/backup')
def backup(request:Request):
    current_user(request)
    Session=session_factory()
    tables=[Account,Category,Transaction,Budget,Goal,GoalDeposit,Debt,DebtPayment,Recurring,Asset,AssetTrade,AssetQuote,PortfolioCashLink,AssetQuoteHistory,AssetProviderValue,WealthMission,WealthSnapshot,GuidePreference]
    with Session() as db:
        content={'format':'keuangan-mandiri-neon-v1','generated_at':datetime.now(timezone.utc).isoformat(),
                 'tables':{m.__tablename__:[row(x) for x in db.query(m).all()] for m in tables}}
        response=JSONResponse(content)
        response.headers['Content-Disposition']='attachment; filename="keuangan-mandiri-backup.json"'
        return response


from portfolio_models import Asset, AssetTrade, AssetQuote, PortfolioCashLink, AssetQuoteHistory
from portfolio_api import register as register_portfolio
register_portfolio(app, current_user, session_factory)

# Wealth reporting is read-only except for explicit mission/snapshot saves.
from portfolio_models import WealthMission, WealthSnapshot, AssetProviderValue
from portfolio_math import position
from decimal import Decimal

def wealth_current(db, now):
    liquid=int(db.query(func.coalesce(func.sum(Account.opening_balance),0)).scalar())
    liquid+=int(db.query(func.coalesce(func.sum(case((Transaction.kind=='income',Transaction.amount),(Transaction.kind=='expense',-Transaction.amount),else_=0)),0)).filter(Transaction.tx_date<=now).scalar())
    liquid+=int(db.query(func.coalesce(func.sum(case((AssetTrade.side=='buy',-AssetTrade.gross_idr-AssetTrade.fee_idr),else_=AssetTrade.gross_idr-AssetTrade.fee_idr)),0)).join(PortfolioCashLink,PortfolioCashLink.trade_id==AssetTrade.id).filter(AssetTrade.trade_date<=now).scalar())
    paid=dict(db.query(DebtPayment.debt_id,func.sum(DebtPayment.amount)).filter(DebtPayment.paid_date<=now).group_by(DebtPayment.debt_id).all())
    debts=db.query(Debt).all()
    debt_net=sum((1 if x.kind=='receivable' else -1)*max(0,x.amount-int(paid.get(x.id,0))) for x in debts)
    trades={}
    for t in db.query(AssetTrade).filter(AssetTrade.trade_date<=now).order_by(AssetTrade.trade_date,AssetTrade.id).all():
        trades.setdefault(t.asset_id,[]).append(t)
    quotes={q.asset_id:q for q in db.query(AssetQuote).all()}
    assets=0; missing=0; stale=0; unlinked=0
    linked={x[0] for x in db.query(PortfolioCashLink.trade_id).all()}
    for aid,items in trades.items():
        q=quotes.get(aid)
        p=position(items,q.unit_price_idr if q else None)
        if any(t.id not in linked for t in items):unlinked+=1
        if Decimal(p['quantity'])==0:continue
        if p['market_value_idr'] is None:missing+=1
        else:
            assets+=p['market_value_idr']
            if q.observed_at < datetime.now(timezone.utc).replace(tzinfo=None)-timedelta(days=1):stale+=1
    return dict(liquid_idr=liquid,asset_value_idr=assets,debt_net_idr=debt_net,
                net_worth_idr=liquid+assets+debt_net,missing_quotes=missing,stale_quotes=stale,unlinked_assets=unlinked)

@app.get('/api/wealth')
def wealth_report(request:Request):
    current_user(request)
    now=today();stop=now.replace(day=1);first=add_months(stop,-6)
    from sqlalchemy import extract
    with session_factory()() as db:
        current=wealth_current(db,now)
        mission=db.get(WealthMission,1)
        snapshots=db.query(WealthSnapshot).order_by(WealthSnapshot.snapshot_date.desc()).limit(366).all()
        y=extract('year',Transaction.tx_date);m=extract('month',Transaction.tx_date)
        rows=db.query(y,m,Transaction.kind,Category.name,func.sum(Transaction.amount),func.count(Transaction.id)).outerjoin(Category,Category.id==Transaction.category_id).filter(Transaction.tx_date>=first,Transaction.tx_date<stop,Transaction.kind.in_(['income','expense'])).group_by(y,m,Transaction.kind,Category.name).all()
        months={}
        for i in range(6):
            key=add_months(first,i).strftime('%Y-%m')
            months[key]=dict(month=key,income=0,expense=0,salary=0,business=0,other_income=0,income_count=0,expense_count=0)
        for year,month,kind,name,total,count in rows:
            item=months[f'{int(year):04d}-{int(month):02d}']
            item[kind]+=int(total);item[kind+'_count']+=int(count)
            if kind=='income':
                bucket='salary' if name=='Gaji' else 'business' if name=='Usaha' else 'other_income'
                item[bucket]+=int(total)
        return dict(current=current,mission=row(mission) if mission else None,snapshots=[row(x) for x in reversed(snapshots)],months=list(months.values()),as_of=now.isoformat())

@app.put('/api/wealth/mission')
async def wealth_mission(request:Request):
    current_user(request,write=True)
    data=await request.json()
    if not isinstance(data,dict):fail('Format tidak valid.')
    target=integer(data,'target_idr');monthly=integer(data,'monthly_savings_idr',allow_zero=True)
    from starlette.concurrency import run_in_threadpool
    def save():
        with session_factory().begin() as db:
            db.merge(WealthMission(id=1,target_idr=target,monthly_savings_idr=monthly))
        return {'ok':True}
    return await run_in_threadpool(save)

@app.post('/api/wealth/snapshot')
def wealth_snapshot(request:Request):
    current_user(request,write=True)
    now=today()
    with session_factory().begin() as db:
        current=wealth_current(db,now)
        if current['missing_quotes'] or current['stale_quotes']:
            fail('Lengkapi dan perbarui harga aset sebelum menyimpan snapshot.')
        values={k:current[k] for k in ('liquid_idr','asset_value_idr','debt_net_idr','net_worth_idr')}
        from models import utcnow
        db.merge(WealthSnapshot(snapshot_date=now,observed_at=utcnow(),**values))
    return {'ok':True}

@app.get('/api/preferences/guide')
def get_guide(request: Request):
    user=current_user(request)['u']
    with session_factory()() as db:
        item=db.get(GuidePreference,user)
        return {'status':item.tutorial_status,'step':item.tutorial_step,'hidden':item.checklist_hidden} if item else {'status':'new','step':0,'hidden':False}

@app.put('/api/preferences/guide')
async def put_guide(request: Request):
    user=current_user(request,write=True)['u']
    data=await request.json()
    if not isinstance(data,dict):
        fail('Preferensi panduan tidak valid.')
    status=data.get('status')
    step=data.get('step')
    hidden=data.get('hidden')
    if status not in ('new','active','done','skipped') or type(step) is not int or not 0<=step<=5 or type(hidden) is not bool:
        fail('Preferensi panduan tidak valid.')
    from sqlalchemy.dialects.postgresql import insert as pg_insert
    from sqlalchemy.dialects.sqlite import insert as sqlite_insert
    with session_factory().begin() as db:
        insert=pg_insert if db.bind.dialect.name=='postgresql' else sqlite_insert
        stmt=insert(GuidePreference).values(username=user,tutorial_status=status,tutorial_step=step,checklist_hidden=hidden)
        db.execute(stmt.on_conflict_do_update(index_elements=['username'],set_={'tutorial_status':status,'tutorial_step':step,'checklist_hidden':hidden}))
    return {'status':status,'step':step,'hidden':hidden}
