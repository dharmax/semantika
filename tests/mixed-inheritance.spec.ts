/** Responsibility: Qualify nullable legacy reads and inherited mixed predicate endpoints on real storage. */
import {test,expect} from 'bun:test'
import {AbstractEntity,EntityDcr,PredicateDcr,Predicate,SemanticPackage,SqliteStore,MongoStore} from '../src/index.js'

async function exercise(store:SqliteStore|MongoStore){
    await store.connect()
    try{
        const person=new EntityDcr(AbstractEntity,{name:null},'Person')
        const witness=new EntityDcr(AbstractEntity,{reliability:1},'Witness');witness.parents.push(person)
        const topic=new EntityDcr(AbstractEntity,{name:null},'Topic')
        // The same name across namespaces must not confuse entity and predicate peers.
        const evidenceEntity=new EntityDcr(AbstractEntity,{label:null},'claim');evidenceEntity.parents.push(topic)
        const narrower=new PredicateDcr('reported-claim',[],undefined,{channel:'interview'})
        const claim=new PredicateDcr('claim',[narrower],undefined,{confidence:0.5},{sourceTypes:['Person'],targetTypes:['Topic']})
        const specific=new PredicateDcr('corroborates')
        const qualification=new PredicateDcr('qualifies',[specific],undefined,undefined,{sourceTypes:['Person'],targetTypes:['Topic'],targetPredicateTypes:['claim']})
        const sp=new SemanticPackage('core-qualify',{entityDcrs:[person,witness,topic,evidenceEntity],predicateDcrs:[claim,qualification]},store)
        const analyst=await sp.createEntity(witness,{name:'Witness'})
        const fact=await sp.createEntity(evidenceEntity,{name:'Train delay',label:'Transport'})
        const original=await sp.createPredicate(analyst,narrower,fact)
        expect(original.payload).toEqual({confidence:.5,channel:'interview'})
        const q1=await sp.createPredicate(analyst,specific,original),q2=await sp.createPredicate(analyst,specific,fact)
        expect((await analyst.outgoingPreds(qualification,{peerType:'claim',peerKind:'predicate'})).map(p=>p.id)).toEqual([q1.id])
        expect((await analyst.outgoingPreds(qualification,{peerType:'claim'})).map(p=>p.id)).toEqual([q2.id])
        expect((await analyst.outgoingPreds(qualification,{peerType:'claim',peerKind:'predicate',exactTypes:true}))).toEqual([])
        expect((await original.incomingPreds(qualification,{peerType:'Person'})).map(p=>p.id)).toEqual([q1.id])
        expect((await q1.getTarget<Predicate>()).id).toBe(original.id)
        expect((await q2.getTarget()).id).toBe(fact.id)
        await expect(sp.createPredicate(fact,specific,original)).rejects.toThrow()
        await expect(sp.createPredicate(analyst,specific,q1)).rejects.toThrow()
        const col=await analyst.getCollection(),projection=['name']
        const rows=await col.findSome<AbstractEntity>({}, {projection})
        expect(rows[0].id).toBe(analyst.id);expect(rows[0].name).toBe('Witness');expect(projection).toEqual(['name'])
        // Preserve historical non-null signatures but explicit null on missing runtime records.
        const missing=analyst.id+'-missing'
        expect(await col.findById(missing)).toBeNull()
        expect(await col.findOne({name:'Absent'})).toBeNull()
        expect(await sp.loadEntityById(missing)).toBeNull()
        expect(sp.makeEntity()).toBeNull()
        await original.erase()
        expect(await sp.predicateById(q1.id)).toBeNull()
        expect(await sp.predicateById(q2.id)).not.toBeNull()
        await analyst.erase()
        expect(await analyst.populate()).toBeNull()
    }finally{if(store instanceof MongoStore)await store.purgeDatabase();await store.close()}
}
test('SQLite: inherited mixed endpoints resolve namespaces and retain legacy nulls',async()=>exercise(new SqliteStore(':memory:')))
const uri=process.env.SEMANTIKA_TEST_MONGO
test.skipIf(!uri)('Mongo: inherited mixed endpoints and immutable reusable projections',async()=>{
    if(!/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/u.test(uri!))throw Error('Use disposable loopback MongoDB')
    await exercise(new MongoStore(uri!.replace(/\/$/,'')+'/semantika-mixed-'+crypto.randomUUID()))
},15000)
