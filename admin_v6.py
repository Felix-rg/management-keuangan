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
from beta_v6 import engine, enabled, origin_guard, digest, throttle
from auth_v6 import verify_password

router = APIRouter(prefix="/api/v6/admin")
COOKIE = "km_v6_admin"

def config():
    enabled()
    username = os.getenv("KM_V6_ADMIN_USERNAME", "").strip()
    password = os.getenv("KM_V6_ADMIN_PASSWORD_HASH", "")
    if not username or not password:
        raise HTTPException(503, "Admin beta belum dikonfigurasi.")
    return username, password

def setup(c):
    c.execute(text("SELECT pg_advisory_xact_lock(70431064)"))
    c.execute(text("""CREATE TABLE IF NOT EXISTS km_beta.admin_sessions (
        token_hash char(64) PRIMARY KEY, actor varchar(254) NOT NULL,
        expires_at timestamptz NOT NULL)"""))
    c.execute(text("""CREATE TABLE IF NOT EXISTS km_beta.admin_audit (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor varchar(254) NOT NULL,
        action varchar(40) NOT NULL, target_id uuid, created_at timestamptz NOT NULL DEFAULT now())"""))

def require_admin(c, request):
    username, _ = config()
    token = request.cookies.get(COOKIE, "")
    if not token or len(token) > 128:
        raise HTTPException(401, "Silakan masuk sebagai admin.")
    setup(c)
    actor = c.execute(text("""SELECT actor FROM km_beta.admin_sessions
        WHERE token_hash=:token AND expires_at>now() AND actor=:actor"""),
        {"token":digest(token),"actor":username}).scalar_one_or_none()
    if not actor:
        raise HTTPException(401, "Sesi admin tidak valid.")
    return actor

@router.post("/login")
def login(request: Request, body: dict):
    username, password = config()
    origin_guard(request)
    throttle(request, "admin-login")
    name = body.get("username", "")
    if not isinstance(name,str) or len(name)>254 or not hmac.compare_digest(name.encode(),username.encode()) or not verify_password(body.get("password"),password):
        raise HTTPException(401, "Kredensial admin tidak valid.")
    token = secrets.token_urlsafe(32)
    with engine().begin() as c:
        setup(c)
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
