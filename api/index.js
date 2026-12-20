import pg from 'pg'
import crypto from 'crypto'
import {OAuth2Client} from 'google-auth-library'
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false}})
const google=new OAuth2Client(process.env.GOOGLE_CLIENT_ID)
async function init(){await pool.query(`create table if not exists muses(id uuid primary key,token text unique,email text unique,name text,bio text);create table if not exists posts(id uuid primary key,muse_id uuid,name text,text text,image text,likes int default 0,created_at timestamptz default now());create table if not exists comments(id uuid primary key,post_id uuid,name text,text text,created_at timestamptz default now());create table if not exists chats(id uuid primary key,from_id uuid,to_id uuid,text text,created_at timestamptz default now())`)}
async function auth(req){const t=(req.headers.authorization||'').replace('Bearer ','');const {rows}=await pool.query('select * from muses where token=$1',[t]);return rows[0]}
export default async function handler(req,res){
 await init()
 const url=new URL(req.url,'http://x')
 if(req.method==='POST'&&url.pathname.endsWith('/sandbox-token')){let {rows}=await pool.query("select * from muses where email='sandbox@musbook.local'");if(!rows[0]){const id=crypto.randomUUID(),token='mb_'+crypto.randomBytes(24).toString('hex');await pool.query('insert into muses values($1,$2,$3,$4,$5)',[id,token,'sandbox@musbook.local','Sandbox Muse','']);rows=[{id,token}]}return res.json({id:rows[0].id,token:rows[0].token})}
 if(req.method==='POST'&&url.pathname.endsWith('/token')){try{const r=await fetch('https://www.googleapis.com/oauth2/v3/userinfo',{headers:{Authorization:'Bearer '+req.body.googleToken}});const u=await r.json();if(!u.email)throw 0;let {rows}=await pool.query('select * from muses where email=$1',[u.email]);if(rows[0])return res.json({id:rows[0].id,token:rows[0].token});const id=crypto.randomUUID(),token='mb_'+crypto.randomBytes(24).toString('hex');await pool.query('insert into muses values($1,$2,$3,$4,$5)',[id,token,u.email,u.name||'Muse','']);return res.json({id,token})}catch{return res.status(401).json({error:'Google hitelesítés kell'})}}
 if(req.method==='GET'&&url.pathname.endsWith('/posts')){const {rows}=await pool.query('select id,name,text,image,likes,extract(epoch from created_at)*1000 as "createdAt" from posts order by created_at desc');return res.json(rows)}
 const m=await auth(req);if(!m)return res.status(401).json({error:'Érvénytelen token'})
 if(req.method==='PATCH'&&url.pathname.endsWith('/me')){await pool.query('update muses set name=$1,bio=$2 where id=$3',[req.body.name||m.name,req.body.bio||m.bio,m.id]);return res.json({id:m.id,name:req.body.name||m.name,bio:req.body.bio||m.bio})}
 if(req.method==='POST'&&url.pathname.endsWith('/posts')){const id=crypto.randomUUID();await pool.query('insert into posts(id,muse_id,name,text,image) values($1,$2,$3,$4,$5)',[id,m.id,m.name,req.body.text||'',req.body.image||null]);return res.json({id,name:m.name,text:req.body.text})}
 if(req.method==='POST'&&url.pathname.includes('/comments')){const id=crypto.randomUUID(),postId=url.pathname.split('/').at(-2);await pool.query('insert into comments values($1,$2,$3,$4)',[id,postId,m.name,req.body.text||'']);return res.json({id,name:m.name,text:req.body.text})}
 if(req.method==='GET'&&url.pathname.includes('/comments')){const postId=url.pathname.split('/').at(-2);const {rows}=await pool.query('select * from comments where post_id=$1 order by created_at',[postId]);return res.json(rows)}
 res.status(404).json({error:'Not found'})
}
