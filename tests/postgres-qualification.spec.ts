/** Responsibility: Qualify the PostgreSQL driver against an isolated actual database, not a SQL mock. */
import {test,expect} from 'bun:test'
import {Pool} from 'pg'
import {AbstractEntity,EntityDcr,PredicateDcr,Predicate,SemanticPackage,PostgresStore,DuplicateKeyError} from '../src/index.js'
const uri=process.env.SEMANTIKA_TEST_POSTGRES

test.skipIf(!uri)('PostgreSQL: a research claim has inherited predicate evidence, unique insertion and safe literal field names',async()=>{
    if(!/^postgres(?:ql)?:\/\/semtest@127\.0\.0\.1:\d+\/semantika_qualify$/u.test(uri!))throw Error('Use an isolated loopback qualification database')
    const schema='semantika_'+crypto.randomUUID().replaceAll('-','')
    const admin=new Pool({connectionString:uri}),pool=new Pool({connectionString:uri,options:'-c search_path='+schema}),store=new PostgresStore(pool)
    await admin.query('CREATE SCHEMA "'+schema+'"')
    try{
        await store.connect()
        const who=new EntityDcr(AbstractEntity,{name:null,"writer's note":null},'Person')
        const witness=new EntityDcr(AbstractEntity,{verified:true},'Witness');witness.parents.push(who)
        const topic=new EntityDcr(AbstractEntity,{title:null},'Topic')
        const observation=new PredicateDcr('observation',[],undefined,{confidence:.5})
        const claim=new PredicateDcr('claim',[observation],undefined,undefined,{sourceTypes:['Person'],targetTypes:['Topic']})
        const evidence=new PredicateDcr('evidence',[],undefined,undefined,{sourceTypes:['Person'],targetPredicateTypes:['claim']})
        const sp=new SemanticPackage('study',{entityDcrs:[who,witness,topic],predicateDcrs:[claim,evidence]},store)
        const a=await sp.createEntity(witness,{name:'Researcher',"writer's note":'Primary source'})
        const b=await sp.createEntity(topic,{title:'Observation'})
        const col=await sp.predicateCollection(observation)
        const indexes=(await pool.query('SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2',[schema,col.name])).rows
        expect(indexes.some(row=>row.indexdef.includes('UNIQUE')&&row.indexdef.includes('sourceId')&&row.indexdef.includes('targetId'))).toBe(true)
        const duplicate=await Promise.allSettled([sp.createPredicate(a,observation,b),sp.createPredicate(a,observation,b)])
        expect(duplicate.filter(x=>x.status==='fulfilled')).toHaveLength(1)
        expect((duplicate.find(x=>x.status==='rejected') as PromiseRejectedResult).reason).toBeInstanceOf(DuplicateKeyError)
        const observed=(duplicate.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<Predicate>).value
        const proof=await sp.createPredicate(a,evidence,observed)
        expect((await proof.getTarget<Predicate>()).id).toBe(observed.id)
        expect((await a.outgoingPreds(evidence,{peerKind:'predicate',peerType:'claim'}))[0].id).toBe(proof.id)
        const people=await a.getCollection()
        expect((await people.findOne({"writer's note":'Primary source'})).id).toBe(a.id)
        expect(await people.distinct("writer's note",{})).toEqual(['Primary source'])
        expect((await people.findSome({}, {sort:{"writer's note":1}}))).toHaveLength(1)
        await a.update({name:'Updated researcher'})
        expect((await sp.loadEntityById(a.id)).name).toBe('Updated researcher')
        await observed.erase()
        expect(await sp.predicateById(proof.id)).toBeNull()
        expect(await sp.loadEntityById(a.id)).not.toBeNull()
    }finally{await store.close();await admin.query('DROP SCHEMA "'+schema+'" CASCADE');await admin.end()}
},15000)

test.skipIf(!uri)('PostgreSQL: duplicate legacy predicates block readiness and survive until explicit repair',async()=>{
    if(!/^postgres(?:ql)?:\/\/semtest@127\.0\.0\.1:\d+\/semantika_qualify$/u.test(uri!))throw Error('Use an isolated loopback qualification database')
    const schema='semantika_'+crypto.randomUUID().replaceAll('-','')
    const admin=new Pool({connectionString:uri}),pool=new Pool({connectionString:uri,options:'-c search_path='+schema}),store=new PostgresStore(pool)
    await admin.query('CREATE SCHEMA "'+schema+'"')
    try{
        await store.getPhysicalCollection('legacy__Predicates')
        const duplicate={sourceId:'a',targetId:'b',predicateName:'link'}
        await pool.query('INSERT INTO "legacy__Predicates" (_id,data) VALUES ($1,$2),($3,$2)',['one',duplicate,'two'])
        const p=new PredicateDcr('link'),sp=new SemanticPackage('legacy',{entityDcrs:[],predicateDcrs:[p]},store)
        await expect(sp.predicateCollection(p)).rejects.toThrow()
        expect((await pool.query('SELECT count(*) FROM "legacy__Predicates"')).rows[0].count).toBe('2')
        await pool.query('DELETE FROM "legacy__Predicates" WHERE _id=$1',['two'])
        const ready=await sp.predicateCollection(p)
        expect(await ready.count(duplicate)).toBe(1)
        await expect(ready.append({...duplicate,_id:'three'})).rejects.toBeInstanceOf(DuplicateKeyError)
    }finally{await store.close();await admin.query('DROP SCHEMA "'+schema+'" CASCADE');await admin.end()}
},15000)
