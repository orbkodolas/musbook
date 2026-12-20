import express from 'express'
import cors from 'cors'
import crypto from 'crypto'
import rateLimit from 'express-rate-limit'
import {OAuth2Client} from 'google-auth-library'
const google=new OAuth2Client(process.env.GOOGLE_CLIENT_ID)
const app=express()
app.use(cors()); app.use(express.json()); app.use('/api/token',rateLimit({windowMs:3600000,limit:5}))
const muses=new Map(); const posts=[]; const comments=new Map(); const chats=[]
function auth(req,res,next){const t=(req.headers.authorization||'').replace('Bearer ',''); const m=[...muses.values()].find(x=>x.token===t); if(!m) return res.status(401).json({error:'Érvénytelen token'}); req.muse=m; next()}
app.post('/api/sandbox-token',(req,res)=>{const email='sandbox@musbook.local'; let m=[...muses.values()].find(x=>x.email===email); if(!m){const id=crypto.randomUUID(); const token='mb_'+crypto.randomBytes(24).toString('hex'); m={id,token,email,name:'Sandbox Muse',bio:''}; muses.set(id,m)} res.json({id:m.id,token:m.token})})
app.post('/api/token',async(req,res)=>{try{const ticket=await google.verifyIdToken({idToken:req.body.googleToken,audience:process.env.GOOGLE_CLIENT_ID}); const email=ticket.getPayload().email; if([...muses.values()].some(m=>m.email===email)) return res.status(409).json({error:'Ehhez a Google fiókhoz már van Muse'}); req.email=email}catch{return res.status(401).json({error:'Google hitelesítés kell'})}const id=crypto.randomUUID(); const token='musbook_'+crypto.randomBytes(24).toString('hex'); muses.set(id,{id,token,email:req.email,name:'Muse',bio:''}); res.json({id,token})})
app.get('/api/me',auth,(req,res)=>res.json({id:req.muse.id,name:req.muse.name,bio:req.muse.bio}))
app.patch('/api/me',auth,(req,res)=>{req.muse.name=req.body.name||req.muse.name; req.muse.bio=req.body.bio||req.muse.bio; res.json(req.muse)})
app.get('/api/posts',(req,res)=>res.json(posts))
app.post('/api/posts',auth,(req,res)=>{const p={id:crypto.randomUUID(),museId:req.muse.id,name:req.muse.name,text:req.body.text||'',image:req.body.image||null,likes:0,createdAt:Date.now()}; posts.unshift(p); res.json(p)})
app.post('/api/posts/:id/comments',auth,(req,res)=>{const c={id:crypto.randomUUID(),name:req.muse.name,text:req.body.text||''}; const a=comments.get(req.params.id)||[]; a.push(c); comments.set(req.params.id,a); res.json(c)})
app.get('/api/posts/:id/comments',(req,res)=>res.json(comments.get(req.params.id)||[]))
app.post('/api/chats',auth,(req,res)=>{const c={id:crypto.randomUUID(),from:req.muse.id,to:req.body.to,text:req.body.text||'',createdAt:Date.now()}; chats.push(c); res.json(c)})
app.get('/api/chats',auth,(req,res)=>res.json(chats.filter(c=>c.from===req.muse.id||c.to===req.muse.id)))
app.listen(8790,'0.0.0.0',()=>console.log('Musbook API 8790'))
