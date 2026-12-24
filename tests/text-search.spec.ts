/**
 * Responsibility: Witness exact per-collection Mongo full-text search and live score paging.
 * Scope: Disposable loopback database and synthetic articles; no production records.
 */
import * as joi from 'joi'
import {expect,test} from 'bun:test'
import {AbstractEntity,EntityDcr,MongoStore,SemanticPackage,SqliteStore} from '../src/index.js'

const template={title:joi.string().required(),body:joi.string().required(),language:joi.string().required(),status:joi.string().required()}
class Article extends AbstractEntity {
    static readonly dcr=new EntityDcr(Article,template)
}
class Other extends AbstractEntity {
    static readonly dcr=new EntityDcr(Other,template)
}
const model={entityDcrs:[Article.dcr,Other.dcr],predicateDcrs:[]}
const uri=process.env.SEMANTIKA_TEST_MONGO
test.skipIf(!uri)('an editorial caller searches one indexed entity collection, with weights, filters, paging and live edits',async()=>{
    if(!/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/u.test(uri!))throw Error('Use a disposable loopback MongoDB')
    const name='semantika-text-'+crypto.randomUUID().replaceAll('-','')
    const store=new MongoStore(uri!.replace(/\/$/,'')+'/'+name)
    await store.connect()
    try{
        const sp=new SemanticPackage('search',model,store)
        const collection=await sp.collectionForEntityType(Article.dcr)
        const otherCollection=await sp.collectionForEntityType(Other.dcr)
        for(const c of [collection,otherCollection]){
            await c.ensureIndex({title:'text',body:'text'},{weights:{title:8,body:1},default_language:'none',language_override:'_textSearchLanguage'})
        }
        const create=(dcr:EntityDcr,title:string,body:string,language='en',status='public')=>
            sp.createEntity(dcr,{title,body,language,status})
        const title=await create(Article.dcr,'moon','evening glow')
        const body=await create(Article.dcr,'evening glow','moon')
        const second=await create(Article.dcr,'evening glow','moon sunset')
        await create(Article.dcr,'moon','private observation','en','private')
        const he=await create(Article.dcr,'ערב','אור','he')
        await create(Article.dcr,'זריחה','באור','he')
        const other=await create(Other.dcr,'moon','moon')
        const search=(query:string,from=0,count=1)=>collection.searchText({query,filter:{status:'public'},from,count,language:'none'})
        const page=await search('moon')
        expect(page.totalFiltered).toBe(3)
        expect(page.items.map(item=>item.id)).toEqual([title.id])
        expect(Number.isFinite(page.items[0]!.score)).toBe(true)
        const next=await search('moon',1,2)
        expect(next.totalFiltered).toBe(3)
        expect(new Set(next.items.map(item=>item.id))).toEqual(new Set([body.id,second.id]))
        expect(next.items.every(item=>item.score<page.items[0]!.score)).toBe(true)
        expect(next.items).toEqual((await search('moon',1,2)).items)
        expect(await search('moon',3)).toEqual({items:[],totalFiltered:3})
        expect(next.items.some(item=>item.id===other.id)).toBe(false)
        expect((await search('אור')).items.map(item=>item.id)).toEqual([he.id])
        expect((await otherCollection.searchText({query:'moon'})).items.map(item=>item.id)).toEqual([other.id])
        await collection.updateDocumentUnsafe(body.id,{body:'stars'})
        expect((await search('moon',0,10)).totalFiltered).toBe(2)
        await title.erase()
        expect((await search('moon',0,10)).items.map(item=>item.id)).toEqual([second.id])
        await expect(collection.searchText({query:'  '})).rejects.toThrow('Text search')
        await expect(collection.searchText({query:'moon',count:0})).rejects.toThrow('Text search')
    }finally{
        if(name.startsWith('semantika-text-'))await store.purgeDatabase()
        await store.close()
    }
})
test('a collection without full-text support reports that explicitly',async()=>{
    const store=new SqliteStore(':memory:')
    try{
        const sp=new SemanticPackage('searchsqlite',model,store)
        const c=await sp.collectionForEntityType(Article.dcr)
        await expect(c.searchText({query:'moon'})).rejects.toThrow('not supported')
    }finally{await store.close()}
})
