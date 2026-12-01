"""Isolated V6 beta API. Never uses legacy financial tables.
One PostgreSQL database, shared tables, owner-scoped rows and forced RLS.
Closed by default; invite-only testing, not public registration.
"""
import os
import hmac
import re
import hashlib
import secrets
import uuid
from functools import lru_cache
from datetime import datetime, timezone, timedelta, date
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from auth_v6 import normalize_email, hash_password, verify_password

router = APIRouter(prefix="/api/v6")
COOKIE = "km_v6_beta"
DDL = (
    "CREATE SCHEMA IF NOT EXISTS km_beta",
    """CREATE TABLE IF NOT EXISTS km_beta.users (
        id uuid PRIMARY KEY, email varchar(254) UNIQUE NOT NULL,
        display_name varchar(100) NOT NULL, password_hash text NOT NULL,
        active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS km_beta.sessions (
        token_hash char(64) PRIMARY KEY, user_id uuid NOT NULL REFERENCES km_beta.users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS km_beta.accounts (
        user_id uuid NOT NULL REFERENCES km_beta.users(id) ON DELETE CASCADE,
        id uuid NOT NULL, name varchar(90) NOT NULL,
        opening_balance bigint NOT NULL DEFAULT 0,
        PRIMARY KEY(user_id,id), UNIQUE(user_id,name)
    )""",
    """CREATE TABLE IF NOT EXISTS km_beta.transactions (
        user_id uuid NOT NULL, id uuid NOT NULL, account_id uuid NOT NULL,
        amount bigint NOT NULL CHECK(amount > 0), kind text NOT NULL CHECK(kind IN ('income','expense')),
        note varchar(240) NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(user_id,id), FOREIGN KEY(user_id,account_id) REFERENCES km_beta.accounts(user_id,id)
    )""",
    "CREATE INDEX IF NOT EXISTS km_beta_tx_owner_date ON km_beta.transactions(user_id,created_at DESC)",
    "CREATE TABLE IF NOT EXISTS km_beta.attempts (fingerprint char(64) NOT NULL, created_at timestamptz NOT NULL DEFAULT now())",
    "CREATE INDEX IF NOT EXISTS km_beta_attempts_idx ON km_beta.attempts(fingerprint,created_at)",
    """CREATE TABLE IF NOT EXISTS km_beta.platform_settings (id integer PRIMARY KEY CHECK(id=1), registration_mode text NOT NULL DEFAULT 'closed' CHECK(registration_mode IN ('closed','invite')), maintenance boolean NOT NULL DEFAULT false)""",
    "INSERT INTO km_beta.platform_settings(id) VALUES (1) ON CONFLICT DO NOTHING",
    """CREATE TABLE IF NOT EXISTS km_beta.invite_codes (code_hash char(64) PRIMARY KEY, expires_at timestamptz NOT NULL, used_at timestamptz)""",
    """CREATE TABLE IF NOT EXISTS km_beta.admin_users (username varchar(254) PRIMARY KEY, password_hash text NOT NULL, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())""",
)

def unavailable():
    raise HTTPException(503, "Multi-user beta belum diaktifkan.")

def enabled():
    if os.getenv("VERCEL_ENV") == "production" or not os.getenv("KM_V6_DATABASE_URL"):
        unavailable()

@lru_cache(maxsize=1)
def engine():
    enabled()
    url = make_url(os.environ["KM_V6_DATABASE_URL"])
    if url.drivername not in ("postgres", "postgresql", "postgresql+psycopg"):
        unavailable()
    legacy = os.getenv("DATABASE_URL")
    if legacy:
        other = make_url(legacy)
        def endpoint(u):
            return ((u.host or "").replace("-pooler.", "."), u.port or 5432, u.database)
        if endpoint(url) == endpoint(other):
            unavailable()
    e = create_engine(url.set(drivername="postgresql+psycopg"), pool_size=2, max_overflow=1,
                      pool_pre_ping=True, pool_timeout=10, connect_args={"connect_timeout":8,"prepare_threshold":None})
    try:
        with e.begin() as c:
            c.execute(text("SELECT pg_advisory_xact_lock(70431063)"))
            bypass = c.execute(text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user")).scalar_one()
            if bypass:
                raise HTTPException(503, "Role database V6 memiliki BYPASSRLS atau SUPERUSER. Gunakan role PostgreSQL tanpa kedua hak tersebut.")
            # Schema is provisioned by the migration owner, never by runtime.
            count = c.execute(text("""SELECT count(*) FROM pg_class c
                JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='km_beta' AND c.relname IN ('accounts','transactions')
                AND c.relrowsecurity AND c.relforcerowsecurity
                AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname=current_user)""")).scalar_one()
            if count != 2:
                raise HTTPException(503,"Proteksi RLS V6 belum tersedia.")
            c.execute(text("SELECT id FROM km_beta.platform_settings WHERE id=1")).scalar_one()
    except HTTPException:
        e.dispose()
        raise
    except Exception as exc:
        e.dispose()
        import logging
        logging.getLogger(__name__).error("V6 schema initialization failed: %s; SQLSTATE=%s", type(exc).__name__, getattr(getattr(exc, "orig", None), "sqlstate", None))
        raise HTTPException(503, "Koneksi PostgreSQL V6 atau schema yang telah diprovisikan belum tersedia.") from None
    return e

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def origin_guard(request):
    from urllib.parse import urlsplit
    origin = request.headers.get("origin", "")
    parsed = urlsplit(origin)
    expected_scheme = "https" if os.getenv("VERCEL") else request.url.scheme
    if parsed.scheme != expected_scheme or parsed.netloc != request.url.netloc:
        raise HTTPException(403, "Origin tidak diizinkan.")

def scope(c, uid):
    c.execute(text("SELECT set_config('km.user_id', :uid, true)"), {"uid": str(uid)})

def identity(c, request):
    token = request.cookies.get(COOKIE, "")
    if not token or len(token) > 128:
        raise HTTPException(401, "Silakan login.")
    if settings(c)["maintenance"]:
        raise HTTPException(503,"Sedang dalam pemeliharaan.")
    user = c.execute(text("""SELECT u.id,u.email,u.display_name FROM km_beta.sessions s
        JOIN km_beta.users u ON u.id=s.user_id WHERE s.token_hash=:token
        AND s.expires_at>now() AND u.active"""), {"token":digest(token)}).mappings().first()
    if not user:
        raise HTTPException(401, "Sesi tidak valid.")
    scope(c, user["id"])
    return dict(user)

def throttle(request, action):
    addr = request.client.host if request.client else "unknown"
    fingerprint = digest(action+":"+addr)
    with engine().begin() as c:
        c.execute(text("SELECT pg_advisory_xact_lock(hashtext(:fp))"), {"fp":fingerprint})
        c.execute(text("DELETE FROM km_beta.attempts WHERE created_at < now()-interval '1 hour'"))
        count = c.execute(text("SELECT count(*) FROM km_beta.attempts WHERE fingerprint=:fp AND created_at>now()-interval '15 minutes'"), {"fp":fingerprint}).scalar_one()
        if count >= 8:
            raise HTTPException(429, "Terlalu banyak percobaan.")
        c.execute(text("INSERT INTO km_beta.attempts(fingerprint) VALUES (:fp)"), {"fp":fingerprint})

def settings(c, lock=False):
    return dict(c.execute(text("SELECT registration_mode,maintenance FROM km_beta.platform_settings WHERE id=1"+(" FOR UPDATE" if lock else ""))).mappings().one())

@router.get("/status")
def status():
    try:
        with engine().begin() as c:
            policy=settings(c)
        return {"beta":not policy["maintenance"],"registration_mode":policy["registration_mode"] if not policy["maintenance"] else "closed","public_registration":False,"workspace":"isolated-beta"}
    except HTTPException as exc:
        return JSONResponse({"beta":False,"registration_mode":"closed","public_registration":False,"detail":exc.detail},status_code=503)
    except Exception:
        return JSONResponse({"beta":False,"registration_mode":"closed","public_registration":False,"detail":"Database V6 tidak tersedia."},status_code=503)

@router.post("/auth/register",status_code=201)
def register(request: Request, body: dict):
    enabled()
    origin_guard(request)
    throttle(request,"register")
    invite = body.get("invite","")
    if not isinstance(invite,str):
        raise HTTPException(403,"Undangan tidak valid.")
    invite = invite.strip()
    # Keep previously issued long codes valid until expiry.
    if len(invite) == 6:
        invite = invite.upper()
        if not re.fullmatch(r"[A-Z0-9]{6}", invite):
            raise HTTPException(403,"Undangan tidak valid.")
    elif not 32 <= len(invite) <= 256:
        raise HTTPException(403,"Undangan tidak valid.")
    try:
        email=normalize_email(body.get("email"))
        password_hash=hash_password(body.get("password"))
        name=body.get("display_name")
        if not isinstance(name,str) or not 1<=len(name.strip())<=100:
            raise ValueError("Nama tidak valid")
        name=name.strip()
    except ValueError as exc:
        raise HTTPException(400,str(exc))
    uid=str(uuid.uuid4())
    try:
        with engine().begin() as c:
            policy=settings(c,lock=True)
            if policy["maintenance"] or policy["registration_mode"]!="invite":
                raise HTTPException(403,"Registrasi ditutup.")
            consumed=c.execute(text("UPDATE km_beta.invite_codes SET used_at=now() WHERE code_hash=:code AND used_at IS NULL AND expires_at>now() RETURNING code_hash"),{"code":digest(invite)}).scalar_one_or_none()
            if consumed is None:
                raise HTTPException(403,"Undangan tidak valid atau kedaluwarsa.")
            c.execute(text("INSERT INTO km_beta.users(id,email,display_name,password_hash) VALUES (:id,:email,:name,:pw)"), {"id":uid,"email":email,"name":name,"pw":password_hash})
            scope(c,uid)
            c.execute(text("INSERT INTO km_beta.accounts(user_id,id,name) VALUES (:uid,:id,'Tunai')"), {"uid":uid,"id":str(uuid.uuid4())})
    except IntegrityError:
        raise HTTPException(409,"Akun tidak dapat dibuat.")
    return {"ok":True}

@router.post("/auth/login")
def login(request: Request, body: dict):
    enabled()
    origin_guard(request)
    throttle(request,"login")
    try:
        email=normalize_email(body.get("email"))
    except ValueError:
        raise HTTPException(401,"Email atau password salah.")
    with engine().begin() as c:
        if settings(c)["maintenance"]:
            raise HTTPException(503,"Sedang dalam pemeliharaan.")
        u=c.execute(text("SELECT id,display_name,password_hash,active FROM km_beta.users WHERE email=:email"),{"email":email}).mappings().first()
        if not u or not u["active"] or not verify_password(body.get("password"),u["password_hash"]):
            raise HTTPException(401,"Email atau password salah.")
        token=secrets.token_urlsafe(32)
        c.execute(text("INSERT INTO km_beta.sessions(token_hash,user_id,expires_at) VALUES (:token,:uid,:expiry)"),{"token":digest(token),"uid":u["id"],"expiry":datetime.now(timezone.utc)+timedelta(hours=24)})
    response=JSONResponse({"ok":True,"display_name":u["display_name"]})
    response.set_cookie(COOKIE,token,httponly=True,secure=bool(os.getenv("VERCEL")),samesite="strict",max_age=86400,path="/api/v6")
    return response

@router.get("/auth/me")
def me(request: Request):
    enabled()
    with engine().begin() as c:
        return identity(c,request)

@router.post("/auth/logout")
def logout(request: Request):
    enabled()
    origin_guard(request)
    with engine().begin() as c:
        identity(c,request)
        c.execute(text("DELETE FROM km_beta.sessions WHERE token_hash=:token"),{"token":digest(request.cookies[COOKIE])})
    response=JSONResponse({"ok":True})
    response.delete_cookie(COOKIE,path="/api/v6",secure=bool(os.getenv("VERCEL")),httponly=True,samesite="strict")
    return response

@router.get("/accounts")
def accounts(request: Request):
    enabled()
    with engine().begin() as c:
        u=identity(c,request)
        rows=c.execute(text("SELECT a.id,a.name,a.opening_balance,a.kind,a.archived,             a.opening_balance+coalesce((SELECT sum(CASE WHEN t.kind='income' THEN t.amount ELSE -t.amount END) FROM km_beta.transactions t WHERE t.user_id=a.user_id AND t.account_id=a.id),0)+coalesce((SELECT sum(t.amount) FROM km_beta.transactions t WHERE t.user_id=a.user_id AND t.to_account_id=a.id AND t.kind='transfer'),0) AS balance FROM km_beta.accounts a WHERE a.user_id=:uid ORDER BY a.name"),{"uid":u["id"]}).mappings().all()
        return {"accounts":[dict(r) for r in rows]}

@router.get("/transactions")
def transactions(request: Request, offset: int=0, limit: int=50):
    if offset<0 or not 1<=limit<=200:
        raise HTTPException(400,"Pagination tidak valid.")
    enabled()
    with engine().begin() as c:
        u=identity(c,request)
        rows=c.execute(text("SELECT id,account_id,to_account_id,amount,kind,note,created_at,tx_date,category_name FROM km_beta.transactions WHERE user_id=:uid ORDER BY coalesce(tx_date,created_at::date) DESC,created_at DESC,id DESC LIMIT :limit OFFSET :offset"),{"uid":u["id"],"limit":limit,"offset":offset}).mappings().all()
        return {"transactions":[dict(r) for r in rows],"offset":offset,"limit":limit,"has_more":len(rows)==limit}


def money(value, minimum=0):
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= 10**13:
        raise HTTPException(400, "Nominal rupiah tidak valid.")
    return value

def clean_name(value, limit):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit:
        raise HTTPException(400, "Nama tidak valid.")
    return value.strip()

def account_uuid(value):
    try:
        return str(uuid.UUID(str(value)))
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(400, "ID rekening tidak valid.")

@router.post("/accounts", status_code=201)
def create_account(request: Request, body: dict):
    enabled()
    origin_guard(request)
    name = clean_name(body.get("name"), 90)
    balance = money(body.get("opening_balance", 0))
    ident = str(uuid.uuid4())
    try:
        with engine().begin() as c:
            u = identity(c, request)
            c.execute(text("INSERT INTO km_beta.accounts(user_id,id,name,opening_balance) VALUES (:uid,:id,:name,:balance)"),
                      {"uid":u["id"],"id":ident,"name":name,"balance":balance})
    except IntegrityError:
        raise HTTPException(409, "Rekening tidak dapat dibuat.")
    return {"id":ident,"name":name,"opening_balance":balance}

@router.post("/transactions", status_code=201)
def create_transaction(request: Request, body: dict):
    enabled()
    origin_guard(request)
    account_id = account_uuid(body.get("account_id"))
    amount = money(body.get("amount"), 1)
    kind = body.get("kind")
    note = body.get("note", "")
    if kind not in ("income", "expense", "transfer") or not isinstance(note, str) or len(note)>240:
        raise HTTPException(400, "Transaksi tidak valid.")
    destination=account_uuid(body.get("to_account_id")) if kind=="transfer" else None
    if destination==account_id:
        raise HTTPException(400,"Rekening tujuan harus berbeda.")
    from zoneinfo import ZoneInfo
    try:
        tx_date=date.fromisoformat(body.get("tx_date") or datetime.now(ZoneInfo("Asia/Jakarta")).date().isoformat())
    except (TypeError,ValueError):
        raise HTTPException(400,"Tanggal transaksi tidak valid.")
    category=body.get("category_name") or None
    if category is not None:
        category=clean_name(category,70)
    if kind=="transfer":
        category=None
    # Client-generated UUID is an idempotency key, scoped by authenticated owner.
    ident = account_uuid(body.get("request_id"))
    with engine().begin() as c:
        u = identity(c, request)
        params = {"uid":u["id"],"id":ident,"account":account_id,"amount":amount,"kind":kind,"note":note.strip(),"destination":destination,"tx_date":tx_date,"category":category}
        exists = c.execute(text("SELECT id FROM km_beta.accounts WHERE user_id=:uid AND id=:account AND NOT archived"),params).scalar_one_or_none()
        if exists is None:
            raise HTTPException(404, "Rekening tidak ditemukan.")
        if destination and c.execute(text("SELECT id FROM km_beta.accounts WHERE user_id=:uid AND id=:destination AND NOT archived"),params).scalar_one_or_none() is None:
            raise HTTPException(404,"Rekening tujuan tidak ditemukan.")
        c.execute(text("""INSERT INTO km_beta.transactions(user_id,id,account_id,to_account_id,amount,kind,note,tx_date,category_name)
            VALUES (:uid,:id,:account,:destination,:amount,:kind,:note,:tx_date,:category) ON CONFLICT (user_id,id) DO NOTHING"""),params)
        row = c.execute(text("SELECT account_id,to_account_id,amount,kind,note,tx_date,category_name FROM km_beta.transactions WHERE user_id=:uid AND id=:id"),params).mappings().one()
        if (str(row["account_id"]),str(row["to_account_id"]) if row["to_account_id"] else None,row["amount"],row["kind"],row["note"],row["tx_date"],row["category_name"]) != (account_id,destination,amount,kind,note.strip(),tx_date,category):
            raise HTTPException(409, "ID permintaan sudah digunakan.")
    return {"id":ident,"ok":True}

@router.get("/summary")
def summary(request: Request):
    enabled()
    with engine().begin() as c:
        u = identity(c, request)
        uid = {"uid":u["id"]}
        opening = c.execute(text("SELECT coalesce(sum(opening_balance),0) FROM km_beta.accounts WHERE user_id=:uid"),uid).scalar_one()
        totals = dict(c.execute(text("SELECT kind,sum(amount) FROM km_beta.transactions WHERE user_id=:uid GROUP BY kind"),uid).all())
        income, expense = int(totals.get("income",0)), int(totals.get("expense",0))
        return {"balance":int(opening)+income-expense,"income":income,"expense":expense}

@router.get("/cashflow")
def cashflow(request: Request):
    enabled()
    with engine().begin() as c:
        u=identity(c,request)
        rows=c.execute(text("""SELECT to_char(date_trunc('month',coalesce(tx_date,(created_at AT TIME ZONE 'Asia/Jakarta')::date)),'YYYY-MM') AS month,
            coalesce(sum(amount) FILTER (WHERE kind='income'),0) AS income,
            coalesce(sum(amount) FILTER (WHERE kind='expense'),0) AS expense
            FROM km_beta.transactions WHERE user_id=:uid
            AND coalesce(tx_date,(created_at AT TIME ZONE 'Asia/Jakarta')::date)>=
            (date_trunc('month',now() AT TIME ZONE 'Asia/Jakarta')-interval '5 months')::date
            AND coalesce(tx_date,(created_at AT TIME ZONE 'Asia/Jakarta')::date)<
            (date_trunc('month',now() AT TIME ZONE 'Asia/Jakarta')+interval '1 month')::date
            GROUP BY 1 ORDER BY 1"""),{"uid":u["id"]}).mappings().all()
        return {"months":[dict(r) for r in rows]}
