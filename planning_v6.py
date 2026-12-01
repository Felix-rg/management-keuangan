"""V6 tenant-scoped planning and manual valuation records."""
import uuid
import re
from datetime import date,datetime
from zoneinfo import ZoneInfo
from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from beta_v6 import engine, identity, origin_guard, money, clean_name

router=APIRouter(prefix="/api/v6/planning")
TABLES=("budgets","goals","assets","debts")

@router.get("")
def overview(request:Request):
    with engine().begin() as c:
        u=identity(c,request)
        p={"uid":u["id"]}
        data={}
        for table in TABLES:
            data[table]=[dict(r) for r in c.execute(text(f"SELECT * FROM km_beta.{table} WHERE user_id=:uid ORDER BY id LIMIT 500"),p).mappings()]
        for b in data["budgets"]:
            b["spent"]=int(c.execute(text("""SELECT coalesce(sum(amount),0) FROM km_beta.transactions
              WHERE user_id=:uid AND kind='expense' AND lower(trim(category_name))=lower(trim(:category))
              AND to_char(coalesce(tx_date,(created_at AT TIME ZONE 'Asia/Jakarta')::date),'YYYY-MM')=:month"""),
              {**p,"category":b["category"],"month":b["month"]}).scalar_one())
        liquid=c.execute(text("""SELECT coalesce(sum(opening_balance),0)+(SELECT coalesce(sum(CASE WHEN kind='income' THEN amount WHEN kind='expense' THEN -amount ELSE 0 END),0) FROM km_beta.transactions WHERE user_id=:uid) FROM km_beta.accounts WHERE user_id=:uid"""),p).scalar_one()
        assets=c.execute(text("SELECT coalesce(sum(value),0) FROM km_beta.assets WHERE user_id=:uid"),p).scalar_one()
        debt=c.execute(text("SELECT coalesce(sum(CASE WHEN kind='receivable' THEN amount-paid ELSE -(amount-paid) END),0) FROM km_beta.debts WHERE user_id=:uid"),p).scalar_one()
        data["wealth"]={"liquid":int(liquid),"assets":int(assets),"debt_net":int(debt),"net":int(liquid+assets+debt)}
        return data

def validate(table,b):
    if table=="budgets":
        m=b.get("month")
        if not isinstance(m,str) or not re.fullmatch(r"20[0-9]{2}-(0[1-9]|1[0-2])",m):
            raise HTTPException(400,"Bulan tidak valid.")
        return dict(category=clean_name(b.get("category"),70),month=m,amount=money(b.get("amount"),1))
    if table=="goals":
        return dict(name=clean_name(b.get("name"),100),target=money(b.get("target"),1),saved=money(b.get("saved",0)))
    if table=="assets":
        return dict(name=clean_name(b.get("name"),120),kind=clean_name(b.get("kind"),30),cost=money(b.get("cost",0)),value=money(b.get("value",0)))
    if table=="debts":
        kind=b.get("kind")
        if kind not in ("debt","receivable"):
            raise HTTPException(400,"Jenis tidak valid.")
        amount=money(b.get("amount"),1)
        paid=money(b.get("paid",0))
        if paid>amount:
            raise HTTPException(400,"Pembayaran melebihi nominal.")
        try:
            due=date.fromisoformat(b["due_date"]) if b.get("due_date") else None
        except (ValueError,TypeError):
            raise HTTPException(400,"Tanggal tidak valid.")
        note=b.get("note","")
        if not isinstance(note,str) or len(note)>240:
            raise HTTPException(400,"Catatan tidak valid.")
        return dict(person=clean_name(b.get("person"),110),kind=kind,amount=amount,paid=paid,due_date=due,note=note)
    raise HTTPException(404,"Modul tidak ditemukan.")

@router.post("/{table}",status_code=201)
def create(table:str,request:Request,body:dict):
    origin_guard(request)
    values=validate(table,body)
    try:
        ident=str(uuid.UUID(str(body.get("request_id"))))
    except (ValueError,TypeError):
        raise HTTPException(400,"ID permintaan tidak valid.")
    cols=",".join(values)
    args=",".join(":"+k for k in values)
    try:
        with engine().begin() as c:
            u=identity(c,request)
            p={**values,"uid":u["id"],"id":ident}
            c.execute(text(f"INSERT INTO km_beta.{table}(user_id,id,{cols}) VALUES (:uid,:id,{args}) ON CONFLICT (user_id,id) DO NOTHING"),p)
            found=c.execute(text(f"SELECT {cols} FROM km_beta.{table} WHERE user_id=:uid AND id=:id"),p).mappings().one()
            if any(found[k]!=v for k,v in values.items()):
                raise HTTPException(409,"ID permintaan telah digunakan.")
    except IntegrityError:
        raise HTTPException(409,"Data sudah ada atau tidak valid.")
    return {"id":ident,"ok":True}

@router.put("/{table}/{ident}")
def update(table:str,ident:uuid.UUID,request:Request,body:dict):
    origin_guard(request)
    values=validate(table,body)
    assignments=",".join(k+"=:"+k for k in values)
    if table=="assets":
        assignments+=",observed_at=now()"
    try:
        with engine().begin() as c:
            u=identity(c,request)
            row=c.execute(text(f"UPDATE km_beta.{table} SET {assignments} WHERE user_id=:uid AND id=:id RETURNING id"),{**values,"uid":u["id"],"id":ident}).scalar_one_or_none()
            if row is None:
                raise HTTPException(404,"Data tidak ditemukan.")
    except IntegrityError:
        raise HTTPException(409,"Data sudah ada atau tidak valid.")
    return {"ok":True}
