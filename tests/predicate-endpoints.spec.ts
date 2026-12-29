/** Responsibility: Prove first-class relations can be evidence, subjects and targets of other relations.
 * Scope: Real SQLite persistence, typed endpoint rules, lookup/enrichment, traversal and withdrawal.
 */
import {test,expect} from 'bun:test'
import {AbstractEntity,EntityDcr,Predicate,PredicateDcr,SemanticPackage,SqliteStore,MongoStore} from '../src/index.js'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

class Person extends AbstractEntity {}
class Topic extends AbstractEntity {}

async function exercise(storageFactory:()=>SqliteStore|MongoStore, cleanup:()=>void|Promise<void>){
    const person=new EntityDcr(Person,{name:null})
    const topic=new EntityDcr(Topic,{name:null})
    const asserts=new PredicateDcr('asserts',[],undefined,undefined,{sourceTypes:['Person'],targetTypes:['Topic']})
    const supports=new PredicateDcr('supports',[],{target:['payload']},undefined,{sourceTypes:['Person'],targetPredicateTypes:['asserts']})
    const derived=new PredicateDcr('derived',[],undefined,undefined,{sourcePredicateTypes:['supports'],targetPredicateTypes:['asserts']})
    const concerns=new PredicateDcr('concerns',[],undefined,undefined,{sourcePredicateTypes:['asserts'],targetTypes:['Topic']})
    let storage=storageFactory()
    await storage.connect()
    try{
        let sp=new SemanticPackage('evidence',{entityDcrs:[person,topic],predicateDcrs:[asserts,supports,derived,concerns]},storage)
        const a=await sp.createEntity(person,{name:'Tamar'})
        const b=await sp.createEntity(topic,{name:'School pickup'})
        const assertion=await sp.createPredicate(a,asserts,b,{time:'16:30'})
        const evidence=await sp.createPredicate(a,supports,assertion)
        const provenance=await sp.createPredicate(evidence,derived,assertion)
        const reference=await sp.createPredicate(assertion,concerns,b)
        expect((await reference.getTarget()).id).toBe(b.id)
        expect((await reference.getSource<Predicate>()).id).toBe(assertion.id)
        expect(evidence.targetKind).toBe('predicate')
        expect(evidence.targetType).toBe('asserts')
        expect(evidence['_target_payload']).toEqual({time:'16:30'})
        expect((await evidence.getTarget<Predicate>()).id).toBe(assertion.id)
        expect((await provenance.getSource<Predicate>()).id).toBe(evidence.id)
        expect(evidence.typeName()).toBe('supports')
        expect((await assertion.incomingPreds(supports,{peerType:'Person',projection:['name']}))[0].peer.id).toBe(a.id)
        expect((await a.outgoingPreds(supports,{peerKind:'predicate',peerType:'asserts',projection:['payload']}))[0].peer.id).toBe(assertion.id)
        expect((await sp.predicatesBetween(evidence,assertion,false)).map(p=>p.id)).toEqual([provenance.id])
        expect((await sp.traverse(assertion,{maxDepth:2})).predicates.map(p=>p.id)).toContain(provenance.id)
        await expect(sp.createPredicate(a,supports,b)).rejects.toThrow()
        await expect(sp.createPredicate(assertion,asserts,b)).rejects.toThrow()
        await storage.close()
        storage=storageFactory()
        await storage.connect()
        sp=new SemanticPackage('evidence',{entityDcrs:[person,topic],predicateDcrs:[asserts,supports,derived,concerns]},storage)
        const persisted=await sp.predicateById(evidence.id)
        expect((await persisted!.getTarget<Predicate>()).id).toBe(assertion.id)
        expect((await sp.predicateById(provenance.id))?.sourceKind).toBe('predicate')
        await (await sp.predicateById(assertion.id))!.erase()
        expect(await sp.predicateById(assertion.id)).toBeNull()
        expect(await sp.predicateById(evidence.id)).toBeNull()
        expect(await sp.predicateById(provenance.id)).toBeNull()
        expect(await sp.predicateById(reference.id)).toBeNull()
        expect((await sp.loadEntityById(a.id)).id).toBe(a.id)
        const renewed=await sp.createPredicate(a,asserts,b,{time:'17:00'})
        const proof=await sp.createPredicate(a,supports,renewed)
        await (await sp.loadEntityById<Topic>(b.id)).erase()
        expect(await sp.predicateById(renewed.id)).toBeNull()
        expect(await sp.predicateById(proof.id)).toBeNull()
    }finally{if(storage instanceof MongoStore)await storage.purgeDatabase();await storage.close();await cleanup()}
}

test('SQLite: a source-backed assertion can itself be qualified, connected and removed',async()=>{
    const folder=mkdtempSync(join(tmpdir(),'semantika-predicate-'))
    await exercise(()=>new SqliteStore(join(folder,'graph.sqlite')),()=>rmSync(folder,{recursive:true,force:true}))
})
const uri=process.env.SEMANTIKA_TEST_MONGO
test.skipIf(!uri)('Mongo: a source-backed assertion can itself be qualified, connected and removed',async()=>{
    if(!/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/u.test(uri!))throw Error('Use disposable loopback MongoDB')
    const database=uri!.replace(/\/$/,'')+'/semantika-endpoints-'+crypto.randomUUID()
    await exercise(()=>new MongoStore(database),()=>{})
},15000)
