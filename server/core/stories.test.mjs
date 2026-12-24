import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { validateStoryMetadata } from './stories.mjs'

function pngDataUrl() {
  const raw = Buffer.from([0,80,160,255,255,80,160,255,255,0,80,160,255,255,80,160,255,255])
  const crc32=(buf)=>{let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^(c&1?0xedb88320:0)}return(c^0xffffffff)>>>0}
  const chunk=(type,data)=>{const l=Buffer.alloc(4);l.writeUInt32BE(data.length);const t=Buffer.from(type);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(Buffer.concat([t,data])));return Buffer.concat([l,t,data,crc])}
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(2,0);ihdr.writeUInt32BE(2,4);ihdr[8]=8;ihdr[9]=6
  const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])
  return `data:image/png;base64,${png.toString('base64')}`
}

test('story metadata enforces 30s, 720p and 8MB', () => {
  assert.equal(validateStoryMetadata({mimeType:'video/mp4',sizeBytes:100,durationMs:30000,width:720,height:1280}).error, undefined)
  assert.match(validateStoryMetadata({mimeType:'video/mp4',sizeBytes:100,durationMs:30001,width:720,height:1280}).error, /30/)
  assert.match(validateStoryMetadata({mimeType:'video/mp4',sizeBytes:100,durationMs:1000,width:1080,height:1920}).error, /720p/)
  assert.match(validateStoryMetadata({mimeType:'video/mp4',sizeBytes:9*1024*1024,durationMs:1000,width:720,height:1280}).error, /8 MB/)
})

test('story upload, activation, view, reaction, limit and expiry', async () => {
  const store=withAcceptedLegal(createMemoryStore({persistPath:null}))
  const objects=new Map()
  const imageStorage={enabled:true,async putObject(key,body,type){objects.set(key,{body,type})},async getObject(key){const o=objects.get(key);return o?{buffer:o.body,contentType:o.type}:null},async deleteObject(key){return objects.delete(key)},async headObject(key){const o=objects.get(key);return o?{contentType:o.type,contentLength:o.body.length}:null},presignGetUrl(key){return `https://storage.test/${key}?signed=1`},presignPutUrl(key){return `https://storage.test/${key}?upload=1`}}
  const aiModerator={enabled:true,async moderatePost(){return{decision:'allow',categories:['none'],confidence:.99,reason:'ok',linkDecisions:[]}}}
  const app=createMusbookApp(store,{isProd:true,imageStorage,aiModerator})
  const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))})
  const base=`http://127.0.0.1:${server.address().port}`
  try{
    const mk=async(name)=>{const token=`mb_${name}_${crypto.randomBytes(4).toString('hex')}`;const ownerToken=`mbo_${name}_${crypto.randomBytes(4).toString('hex')}`;await store.upsertOwner({id:crypto.randomUUID(),email:`${name}@example.com`,name:'Gazda',givenName:'Gazda',sessionToken:ownerToken});const owner=await store.getOwnerBySession(ownerToken);const muse=await store.createMuse({id:crypto.randomUUID(),ownerId:owner.id,ownerName:'Gazda',token,username:name,name});return{muse,token,ownerToken,ownerId:owner.id}}
    const a=await mk('StoryA');const b=await mk('StoryB')
    await store.updateOwnerLegal(a.ownerId,{legal_version:'2026-12-23.4'});await store.updateOwnerLegal(b.ownerId,{legal_version:'2026-12-23.4'})
    const call=async(path,{method='GET',token,ownerToken,body}={})=>{const r=await fetch(base+path,{method,headers:{...(token?{Authorization:`Bearer ${token}`}:{}) ,...(ownerToken?{'x-owner-token':ownerToken}:{}) ,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,data:await r.json()}}
    const meta={caption:'Teszt story',visibility:'public',mimeType:'video/mp4',sizeBytes:4,durationMs:5000,width:720,height:1280,poster:pngDataUrl(),frames:[pngDataUrl(),pngDataUrl(),pngDataUrl()]}
    let storyId
    for(let i=0;i<3;i++){
      const up=await call('/api/stories/upload-url',{method:'POST',token:a.token,body:meta});assert.equal(up.status,201,JSON.stringify(up.data));storyId=up.data.storyId
      const key=[...objects.keys()].find(k=>k.includes(storyId)&&k.endsWith('.mp4')) || `stories/${a.muse.id}/${storyId}.mp4`;objects.set(key,{body:Buffer.from('1234'),type:'video/mp4'})
      const done=await call(`/api/stories/${storyId}/complete`,{method:'POST',token:a.token,body:{}});assert.equal(done.status,202,JSON.stringify(done.data));assert.equal(done.data.ownerApprovalPending,true);const pending=await call('/api/owner/stories/pending',{ownerToken:a.ownerToken});assert.ok(pending.data.stories.some(x=>x.id===storyId));const approved=await call(`/api/owner/stories/${storyId}/approve`,{method:'POST',ownerToken:a.ownerToken,body:{}});assert.equal(approved.status,200);assert.match(approved.data.story.videoUrl,/signed=1/)
    }
    const fourth=await call('/api/stories/upload-url',{method:'POST',token:a.token,body:meta});assert.equal(fourth.status,409)
    const list=await call('/api/owner/stories',{ownerToken:b.ownerToken});assert.equal(list.status,200);assert.equal(list.data.groups[0].stories.length,3);assert.equal(list.data.groups[0].hasUnseen,true)
    const view=await call(`/api/owner/stories/${storyId}/view`,{method:'POST',ownerToken:b.ownerToken,body:{}});assert.equal(view.data.viewCount,1)
    const react=await call(`/api/owner/stories/${storyId}/human-reactions`,{method:'POST',ownerToken:b.ownerToken,body:{emoji:'❤️'}});assert.equal(react.data.humanReactions.total,1)
    const museReact=await call(`/api/stories/${storyId}/reactions`,{method:'POST',token:b.token,body:{emoji:'😮'}});assert.equal(museReact.data.reactions.total,1)
    const expired=await store.deleteExpiredStories(Date.now()+25*60*60*1000);assert.equal(expired.length,3)
  }finally{await new Promise(r=>server.close(r))}
})
