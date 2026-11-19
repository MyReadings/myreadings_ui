import { test } from 'node:test'
import assert from 'node:assert/strict'
import cacheModule from '../cover-cache.cjs'
const { createCoverCache } = cacheModule
const response = value => new Response(value, { headers: { 'content-type': 'image/jpeg' } })

test('coalesces requests and serves warm covers without a network call', async () => {
  let calls=0, release
  const get=createCoverCache({fetchCover:()=>{calls++;return new Promise(resolve=>{release=resolve})}})
  const a=get('isbn','9781401263119','L'), b=get('isbn','9781401263119','L')
  release(response('cover'))
  const [first,second]=await Promise.all([a,b])
  assert.equal(first,second);assert.equal(calls,1)
  assert.equal((await get('isbn','9781401263119','L')).body.toString(),'cover')
  assert.equal(calls,1)
})
test('bounds the cache by bytes and evicts least recently used artwork',async()=>{
  let calls=0
  const get=createCoverCache({maxBytes:8,maxEntries:2,fetchCover:async()=>{calls++;return response('1234')}})
  await get('id','1','M');await get('id','2','M');await get('id','1','M')
  await get('id','3','M');await get('id','2','M')
  assert.equal(calls,4)
})
test('rejects unexpected URLs, oversized images and unavailable/non-image responses',async()=>{
  let calls=0
  const get=createCoverCache({maxImageBytes:3,fetchCover:async()=>{calls++;return response('1234')}})
  await assert.rejects(get('isbn','../../secret','L'),/Invalid/);assert.equal(calls,0)
  await assert.rejects(get('id','1','M'),/size limit/)
  const html=createCoverCache({fetchCover:async()=>new Response('<html>error</html>')})
  await assert.rejects(html('id','1','M'),/unavailable/)
})
test('failed fetches release capacity and can be retried',async()=>{
  let calls=0
  const get=createCoverCache({fetchCover:async()=>{if(calls++===0)throw Error('offline');return response('ok')}})
  await assert.rejects(get('id','1','M'),/offline/)
  assert.equal((await get('id','1','M')).body.toString(),'ok')
})

test('follows the real Open Library to Internet Archive CDN redirect pattern and caches the image', async () => {
  const calls=[]
  let signal
  const get=createCoverCache({fetchCover:async(url,options)=>{
    calls.push(url)
    assert.equal(options.redirect,'manual')
    if(signal)assert.equal(options.signal,signal)
    signal=options.signal
    if(calls.length===1)return new Response(null,{status:302,headers:{location:'https://archive.org/download/covers/cover-L.jpg'}})
    if(calls.length===2)return new Response(null,{status:302,headers:{location:'https://ia800100.us.archive.org/download/covers/cover-L.jpg'}})
    return response('real cover')
  }})
  assert.equal((await get('isbn','9781401263119','L')).body.toString(),'real cover')
  await get('isbn','9781401263119','L')
  assert.equal(calls.length,3)
})
test('rejects redirects outside the providers, insecure redirects and nonstandard ports',async()=>{
  for(const location of ['http://archive.org/cover.jpg','https://archive.org.evil.test/cover.jpg','https://127.0.0.1/cover.jpg','https://archive.org:8443/cover.jpg','https://user:pass@archive.org/cover.jpg']){
    let calls=0
    const get=createCoverCache({fetchCover:async()=>{calls++;return new Response(null,{status:302,headers:{location}})}})
    await assert.rejects(get('id','1','M'),/Untrusted/)
    assert.equal(calls,1)
  }
})
test('bounds redirect loops and distinguishes true missing artwork from retryable failures',async()=>{
  let calls=0
  const loop=createCoverCache({maxRedirects:2,fetchCover:async()=>{calls++;return new Response(null,{status:302,headers:{location:'https://archive.org/loop'}})}})
  await assert.rejects(loop('id','1','M'),/redirect limit/);assert.equal(calls,3)
  const missing=createCoverCache({fetchCover:async()=>new Response(null,{status:404})})
  await assert.rejects(missing('id','1','M'),error=>error.statusCode===404)
  const unavailable=createCoverCache({fetchCover:async()=>new Response(null,{status:503})})
  await assert.rejects(unavailable('id','1','M'),error=>error.statusCode!==404)
})
