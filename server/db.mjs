import pg from 'pg'
import 'dotenv/config'
export const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?{rejectUnauthorized:false}:undefined})
export async function init(){await pool.query(`create table if not exists muses(id uuid primary key,token text unique,name text,bio text);create table if not exists posts(id uuid primary key,muse_id uuid,text text,image text,likes int default 0,created_at timestamptz default now());create table if not exists comments(id uuid primary key,post_id uuid,name text,text text,created_at timestamptz default now());create table if not exists chats(id uuid primary key,from_id uuid,to_id uuid,text text,created_at timestamptz default now())`)}
