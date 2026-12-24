/**
 * Responsibility: Witness a real Mongo predicate collection becoming ready before competing writes.
 * Scope: Disposable loopback test database; no configured data is dropped.
 */
import {expect,test} from 'bun:test'
import * as joi from 'joi'
import {AbstractEntity,EntityDcr,PredicateDcr,SemanticPackage,MongoStore,DuplicateKeyError} from '../src/index.js'

class Member extends AbstractEntity {
    static readonly dcr=new EntityDcr(Member,{name:joi.string().required()})
}
const links=new PredicateDcr('links',[],{source:['name'],target:['name']})
const uri=process.env.SEMANTIKA_TEST_MONGO
test.skipIf(!uri)('first predicate collection access has the unique and descriptor indexes before concurrent insertions',async()=>{
    if(!/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/u.test(uri!))throw Error('Use a disposable loopback MongoDB')
    const name='semantika-index-'+crypto.randomUUID().replaceAll('-','')
    const store=new MongoStore(uri!.replace(/\/$/,'')+'/'+name)
    await store.connect()
    try{
        const sp=new SemanticPackage('actors',{entityDcrs:[Member.dcr],predicateDcrs:[links]},store)
        const col=await sp.predicateCollection(links)
        const indexes=await store.dbClient.db().collection(col.name).indexes()
        expect(indexes.some(row=>row.unique===true&&Object.keys(row.key).join(',')==='sourceId,predicateName,targetId')).toBe(true)
        expect(indexes.some(row=>Object.keys(row.key).join(',')==='sourceId,name,targetId')).toBe(true)
        const left=await sp.createEntity(Member.dcr,{name:'Left'}),right=await sp.createEntity(Member.dcr,{name:'Right'})
        const pair=await Promise.allSettled([sp.createPredicate(left,links,right),sp.createPredicate(left,links,right)])
        expect(pair.filter(item=>item.status==='fulfilled')).toHaveLength(1)
        const failure=pair.find(item=>item.status==='rejected') as PromiseRejectedResult
        expect(failure.reason instanceof DuplicateKeyError).toBe(true)
        expect(await col.count({sourceId:left.id,targetId:right.id,predicateName:links.name})).toBe(1)
    }finally{
        if(name.startsWith('semantika-index-'))await store.purgeDatabase()
        await store.close()
    }
})


test.skipIf(!uri)('a legacy duplicate causes an explicit initialization failure; no data is removed and retry works after repair',async()=>{
    if(!/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/u.test(uri!))throw Error('Use a disposable loopback MongoDB')
    const name='semantika-index-'+crypto.randomUUID().replaceAll('-','')
    const store=new MongoStore(uri!.replace(/\/$/,'')+'/'+name)
    await store.connect()
    try{
        const physical=store.dbClient.db().collection('repair__Predicates')
        const record={sourceId:'left',targetId:'right',predicateName:'links'}
        await physical.insertMany([{_id:'legacy-a',...record},{_id:'legacy-b',...record}])
        const sp=new SemanticPackage('repair',{entityDcrs:[Member.dcr],predicateDcrs:[links]},store)
        await expect(sp.predicateCollection(links)).rejects.toThrow('duplicate key')
        expect(await physical.countDocuments(record)).toBe(2)
        // An explicitly repaired fixture may retry; the failed wrapper must not remain cached or hold the mutex.
        await physical.deleteOne({_id:'legacy-b'})
        const col=await sp.predicateCollection(links)
        expect(await col.count(record)).toBe(1)
        expect((await physical.indexes()).some(row=>row.unique===true&&Object.keys(row.key).join(',')==='sourceId,predicateName,targetId')).toBe(true)
    }finally{
        if(name.startsWith('semantika-index-'))await store.purgeDatabase()
        await store.close()
    }
})
