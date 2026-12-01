"""Owner-authenticated, one-time import of legacy accounts and transaction history.
Only the preview branch is permitted. Source is read-only; destination is atomic.
"""
import os
import uuid
from datetime import timezone
from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from beta_v6 import engine, enabled, origin_guard, throttle, scope, settings
from auth_v6 import normalize_email, hash_password

router = APIRouter(prefix="/api/v6/owner")
NAMESPACE = uuid.UUID("b17b36c2-1074-4854-8bb2-4370bcc4b764")

def mapped_id(uid, table, old_id):
    return str(uuid.uuid5(NAMESPACE, f"{uid}:{table}:{old_id}"))

def authorize(request, body):
    from app import config, verify_password
    import hmac
    enabled()
    origin_guard(request)
    throttle(request, "owner-import")
    config()
    supplied=body.get("owner_username")
    password=body.get("owner_password")
    expected=os.getenv("APP_USERNAME","owner")
    if (not isinstance(supplied,str) or not isinstance(password,str)
        or len(supplied)>254 or len(password)>256
        or not hmac.compare_digest(supplied.encode(),expected.encode())
        or not verify_password(password)):
        raise HTTPException(401,"Kredensial owner tidak valid.")

@router.post("/import",status_code=201)
def import_owner(request: Request, body: dict):
    authorize(request,body)
    from database import session_factory
    try:
        email=normalize_email(body.get("email"))
        password_hash=hash_password(body.get("password"))
        name=body.get("display_name")
        if not isinstance(name,str) or not 1<=len(name.strip())<=100:
            raise ValueError("Nama tidak valid.")
    except ValueError as exc:
        raise HTTPException(400,str(exc))
    # A consistent snapshot of the legacy preview copy; no source writes.
    with session_factory()() as src:
        src.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
        accounts=[dict(r) for r in src.execute(text("SELECT id,name,kind,opening_balance,archived,created_at FROM public.accounts ORDER BY id")).mappings()]
        tx=[dict(r) for r in src.execute(text("""SELECT t.id,t.tx_date,t.kind,t.amount,t.account_id,t.to_account_id,
            t.note,t.payment_id,t.recurring_id,t.created_at,t.category_id,c.name AS category_name
            FROM public.transactions t LEFT JOIN public.categories c ON c.id=t.category_id ORDER BY t.id""")).mappings()]
    ids={r["id"] for r in accounts}
    balances={r["id"]:int(r["opening_balance"]) for r in accounts}
    for r in tx:
        if r["kind"] not in ("income","expense","transfer") or r["amount"]<=0 or r["account_id"] not in ids:
            raise HTTPException(409,"Data sumber tidak konsisten; impor dibatalkan.")
        balances[r["account_id"]]+=r["amount"] if r["kind"]=="income" else -r["amount"]
        if r["kind"]=="transfer":
            if r["to_account_id"] not in ids or r["to_account_id"]==r["account_id"]:
                raise HTTPException(409,"Relasi transfer tidak valid; impor dibatalkan.")
            balances[r["to_account_id"]]+=r["amount"]
    uid=str(uuid.uuid4())
    try:
        with engine().begin() as c:
            c.execute(text("SELECT pg_advisory_xact_lock(70431065)"))
            if settings(c)["maintenance"]:
                raise HTTPException(503,"Sedang dalam pemeliharaan.")
            if c.execute(text("SELECT count(*) FROM km_beta.owner_imports")).scalar_one():
                raise HTTPException(409,"Impor owner sudah pernah dilakukan.")
            c.execute(text("INSERT INTO km_beta.users(id,email,display_name,password_hash) VALUES (:uid,:email,:name,:pw)"),
                      {"uid":uid,"email":email,"name":name.strip(),"pw":password_hash})
            scope(c,uid)
            for r in accounts:
                c.execute(text("""INSERT INTO km_beta.accounts(user_id,id,name,opening_balance,kind,archived,legacy_id)
                    VALUES (:uid,:id,:name,:opening_balance,:kind,:archived,:legacy_id)"""),
                    {**r,"uid":uid,"legacy_id":r["id"],"id":mapped_id(uid,"account",r["id"])})
            for r in tx:
                created=r["created_at"]
                if created.tzinfo is None:
                    created=created.replace(tzinfo=timezone.utc)
                c.execute(text("""INSERT INTO km_beta.transactions(user_id,id,account_id,to_account_id,amount,kind,note,
                    created_at,tx_date,legacy_id,legacy_category_id,category_name,legacy_payment_id,legacy_recurring_id)
                    VALUES (:uid,:id,:account,:destination,:amount,:kind,:note,:created,:tx_date,:legacy_id,
                    :category_id,:category_name,:payment_id,:recurring_id)"""),
                    {**r,"uid":uid,"id":mapped_id(uid,"transaction",r["id"]),"legacy_id":r["id"],
                     "account":mapped_id(uid,"account",r["account_id"]),
                     "destination":mapped_id(uid,"account",r["to_account_id"]) if r["to_account_id"] else None,
                     "created":created,"note":r["note"] or ""})
            actual=c.execute(text("""SELECT a.legacy_id,a.opening_balance+
                coalesce((SELECT sum(CASE WHEN t.kind='income' THEN t.amount ELSE -t.amount END)
                  FROM km_beta.transactions t WHERE t.user_id=a.user_id AND t.account_id=a.id),0)+
                coalesce((SELECT sum(t.amount) FROM km_beta.transactions t WHERE t.user_id=a.user_id
                  AND t.to_account_id=a.id AND t.kind='transfer'),0) AS balance
                FROM km_beta.accounts a WHERE a.user_id=:uid"""),{"uid":uid}).all()
            if {int(k):int(v) for k,v in actual}!=balances:
                raise HTTPException(409,"Rekonsiliasi saldo gagal; impor dibatalkan.")
            c.execute(text("INSERT INTO km_beta.owner_imports(user_id,account_count,transaction_count) VALUES (:uid,:a,:t)"),
                      {"uid":uid,"a":len(accounts),"t":len(tx)})
    except IntegrityError:
        raise HTTPException(409,"Akun atau data bertabrakan; impor dibatalkan.")
    return {"ok":True,"accounts":len(accounts),"transactions":len(tx),"reconciled":True}
