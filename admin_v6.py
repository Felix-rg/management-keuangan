"""Preview-only super admin: separate credentials and opaque revocable sessions.
No financial-data access, impersonation, or user deletion.
"""
import os
import hmac
import secrets
import uuid
from datetime import datetime, timezone, timedelta
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text
from beta_v6 import engine, enabled, origin_guard, digest, throttle, settings
from auth_v6 import verify_password, hash_password

router = APIRouter(prefix="/api/v6/admin")
COOKIE = "km_v6_admin"

def config():
    enabled()

def setup(c):
    # Schema already created by the migration owner. Runtime has DML only.
    c.execute(text("SELECT pg_advisory_xact_lock(70431064)"))
    c.execute(text("SELECT 1 FROM km_beta.admin_users LIMIT 1"))

def require_admin(c, request):
    config()
    token = request.cookies.get(COOKIE, "")
    if not token or len(token) > 128:
        raise HTTPException(401, "Silakan masuk sebagai admin.")
    setup(c)
    actor = c.execute(text("""SELECT s.actor FROM km_beta.admin_sessions s JOIN km_beta.admin_users u ON u.username=s.actor
        WHERE s.token_hash=:token AND s.expires_at>now() AND u.active"""),
        {"token":digest(token)}).scalar_one_or_none()
    if not actor:
        raise HTTPException(401, "Sesi admin tidak valid.")
    return actor

@router.post("/login")
def login(request: Request, body: dict):
    config()
    origin_guard(request)
    throttle(request, "admin-login")
    name = body.get("username", "")
    if not isinstance(name,str) or not 1<=len(name)<=254:
        raise HTTPException(401,"Kredensial admin tidak valid.")
    token = secrets.token_urlsafe(32)
    with engine().begin() as c:
        setup(c)
        password = c.execute(text("SELECT password_hash FROM km_beta.admin_users WHERE username=:name AND active"),{"name":name}).scalar_one_or_none()
        if not password or not verify_password(body.get("password"),password):
            raise HTTPException(401,"Kredensial admin tidak valid.")
        username=name
        c.execute(text("DELETE FROM km_beta.admin_sessions WHERE expires_at<=now()"))
        c.execute(text("INSERT INTO km_beta.admin_sessions VALUES (:token,:actor,:expiry)"),
            {"token":digest(token),"actor":username,"expiry":datetime.now(timezone.utc)+timedelta(hours=2)})
        c.execute(text("INSERT INTO km_beta.admin_audit(actor,action) VALUES (:actor,'login')"),{"actor":username})
    response=JSONResponse({"ok":True})
    response.set_cookie(COOKIE,token,httponly=True,secure=bool(os.getenv("VERCEL")) or os.getenv("APP_ENV")=="production",samesite="strict",max_age=7200,path="/api/v6/admin")
    return response

@router.post("/logout")
def logout(request: Request):
    origin_guard(request)
    with engine().begin() as c:
        require_admin(c,request)
        c.execute(text("DELETE FROM km_beta.admin_sessions WHERE token_hash=:token"),{"token":digest(request.cookies[COOKIE])})
    response=JSONResponse({"ok":True})
    response.delete_cookie(COOKIE,path="/api/v6/admin",httponly=True,samesite="strict",secure=bool(os.getenv("VERCEL")) or os.getenv("APP_ENV")=="production")
    return response

@router.get("/overview")
def overview(request: Request):
    config()
    with engine().begin() as c:
        require_admin(c,request)
        counts=c.execute(text("""SELECT count(*) AS total,count(*) FILTER (WHERE active) AS active,
            count(*) FILTER (WHERE created_at>now()-interval '7 days') AS new_week FROM km_beta.users""")).mappings().one()
        sessions=c.execute(text("SELECT count(DISTINCT s.user_id) FROM km_beta.sessions s JOIN km_beta.users u ON u.id=s.user_id WHERE s.expires_at>now() AND u.active")).scalar_one()
        return {**dict(counts),"signed_in":sessions}

@router.get("/users")
def users(request: Request, page: int=1):
    config()
    if not 1<=page<=10000:
        raise HTTPException(400,"Halaman tidak valid.")
    with engine().begin() as c:
        require_admin(c,request)
        rows=c.execute(text("SELECT id,display_name,active,created_at FROM km_beta.users ORDER BY created_at DESC,id LIMIT 50 OFFSET :offset"),{"offset":(page-1)*50}).mappings().all()
        return {"users":[dict(r) for r in rows],"page":page}

@router.patch("/users/{user_id}")
def set_active(user_id: uuid.UUID, request: Request, body: dict):
    config()
    origin_guard(request)
    if type(body.get("active")) is not bool:
        raise HTTPException(400,"Status akun tidak valid.")
    with engine().begin() as c:
        actor=require_admin(c,request)
        result=c.execute(text("UPDATE km_beta.users SET active=:active WHERE id=:id RETURNING id"),{"active":body["active"],"id":user_id}).scalar_one_or_none()
        if result is None:
            raise HTTPException(404,"Akun tidak ditemukan.")
        if not body["active"]:
            c.execute(text("DELETE FROM km_beta.sessions WHERE user_id=:id"),{"id":user_id})
        c.execute(text("INSERT INTO km_beta.admin_audit(actor,action,target_id) VALUES (:actor,:action,:id)"),{"actor":actor,"action":"activate" if body["active"] else "suspend","id":user_id})
    return {"ok":True}

@router.get("/audit")
def audit(request: Request):
    config()
    with engine().begin() as c:
        require_admin(c,request)
        rows=c.execute(text("SELECT actor,action,target_id,created_at FROM km_beta.admin_audit ORDER BY id DESC LIMIT 100")).mappings().all()
        return {"events":[dict(r) for r in rows]}

@router.post("/bootstrap",status_code=201)
def bootstrap(request: Request, body: dict):
    config()
    origin_guard(request)
    throttle(request,"admin-bootstrap")
    # First administrator requires existing owner credentials; no public claim.
    from app import config as owner_config, verify_password as owner_verify
    owner_config()
    username=os.getenv("APP_USERNAME","owner")
    supplied=body.get("owner_username","")
    old_password=body.get("owner_password","")
    if not isinstance(supplied,str) or not isinstance(old_password,str) or len(old_password)>256 or not hmac.compare_digest(supplied.encode(),username.encode()) or not owner_verify(old_password):
        raise HTTPException(401,"Kredensial owner tidak valid.")
    name=body.get("username")
    if not isinstance(name,str) or not 1<=len(name.strip())<=254:
        raise HTTPException(400,"Username admin tidak valid.")
    try:
        pw=hash_password(body.get("password"))
    except ValueError as exc:
        raise HTTPException(400,str(exc))
    with engine().begin() as c:
        setup(c)
        if c.execute(text("SELECT count(*) FROM km_beta.admin_users")).scalar_one():
            raise HTTPException(409,"Admin pertama sudah tersedia.")
        c.execute(text("INSERT INTO km_beta.admin_users(username,password_hash) VALUES (:name,:pw)"),{"name":name.strip(),"pw":pw})
        c.execute(text("INSERT INTO km_beta.admin_audit(actor,action) VALUES (:name,'bootstrap')"),{"name":name.strip()})
    return {"ok":True}

@router.get("/settings")
def get_settings(request: Request):
    config()
    with engine().begin() as c:
        require_admin(c,request)
        return settings(c)

@router.patch("/settings")
def update_settings(request: Request, body: dict):
    config()
    origin_guard(request)
    mode=body.get("registration_mode")
    maintenance=body.get("maintenance")
    if mode not in ("closed","invite") or type(maintenance) is not bool:
        raise HTTPException(400,"Pengaturan tidak valid. Registrasi publik belum tersedia.")
    with engine().begin() as c:
        actor=require_admin(c,request)
        c.execute(text("UPDATE km_beta.platform_settings SET registration_mode=:mode,maintenance=:maintenance WHERE id=1"),{"mode":mode,"maintenance":maintenance})
        c.execute(text("INSERT INTO km_beta.admin_audit(actor,action) VALUES (:actor,'settings_update')"),{"actor":actor})
    return {"ok":True}

@router.post("/invites",status_code=201)
def create_invite(request: Request):
    config()
    origin_guard(request)
    alphabet="ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    with engine().begin() as c:
        actor=require_admin(c,request)
        for _ in range(20):
            code="".join(secrets.choice(alphabet) for _ in range(6))
            inserted=c.execute(text("INSERT INTO km_beta.invite_codes(code_hash,expires_at) VALUES (:code,now()+interval '24 hours') ON CONFLICT (code_hash) DO NOTHING RETURNING code_hash"),{"code":digest(code)}).scalar_one_or_none()
            if inserted is not None:
                break
        else:
            raise HTTPException(503,"Gagal membuat undangan. Coba lagi.")
        c.execute(text("INSERT INTO km_beta.admin_audit(actor,action) VALUES (:actor,'invite_create')"),{"actor":actor})
    return {"code":code,"expires_in_hours":24}
