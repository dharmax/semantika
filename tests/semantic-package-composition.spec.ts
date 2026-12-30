/**
 * Responsibility: Prove a parent-only composed semantic package reads original scoped artifacts across actual stores.
 * Scope: Real SQLite child/seed/shared packages, compatible schema union, ownership, topology and stale authority.
 */
import {test,expect} from 'bun:test'
import {SemanticPackage,AbstractEntity,EntityDcr,PredicateDcr,SqliteStore,query,finiteQueryScope} from '../src/index.js'
class Person extends AbstractEntity {}
class Child extends Person {}
class Topic extends AbstractEntity {}
class Secret extends AbstractEntity {}
class Resource extends AbstractEntity {}
const ref=(artifact:any,fields:string[]=[])=>({id:artifact.id,kind:artifact.artifactKind,type:artifact.typeName(),origin:artifact.semanticPackage.name,fields,version:artifact.version??1})
function makeSchema(withChild=false){
    const person=new EntityDcr(Person,{name:''}),topic=new EntityDcr(Topic,{title:''})
    const likes=new PredicateDcr('likes',[],undefined,{reason:''},{sourceTypes:['Person'],targetTypes:['Topic']})
    const verifies=new PredicateDcr('verifies',[],undefined,undefined,{sourceTypes:['Person'],targetPredicateTypes:['likes']})
    if(!withChild)return {person,topic,likes,verifies,ontology:{entityDcrs:[person,topic],predicateDcrs:[likes,verifies]}}
    const child=new EntityDcr(Child,{nickname:''});child.parents.push(person)
    const secret=new EntityDcr(Secret,{text:''})
    return {person,topic,likes,verifies,child,secret,ontology:{entityDcrs:[person,topic,child,secret],predicateDcrs:[likes,verifies]}}
}
const direct=(type:string,fields:string[],id?:string,exact=false)=>({version:1,bind:[{as:'r',kind:'entity',type,exact,...id?{id}:{}}],select:[{as:'r',fields}]})
test('Two private children read the original common seed through distinct explicitly authorized composed views',async()=>{
    const seedStore=new SqliteStore(':memory:'),aStore=new SqliteStore(':memory:'),bStore=new SqliteStore(':memory:'),sharedStore=new SqliteStore(':memory:')
    await Promise.all([seedStore,aStore,bStore,sharedStore].map(s=>s.connect()))
    try{
        const sd=makeSchema(),ad=makeSchema(true),bd=makeSchema(true)
        // Entity and predicate text names occupy distinct registries.
        const likesEntity=new EntityDcr(Resource,{title:''},'likes')
        sd.ontology.entityDcrs.push(likesEntity)
        const seed=new SemanticPackage('seedpkg',sd.ontology,seedStore)
        const a=new SemanticPackage('privatea',ad.ontology,aStore,[seed],ref=>ref.parent===seed)
        const b=new SemanticPackage('privateb',bd.ontology,bStore,[seed],ref=>ref.parent===seed)
        const sharedDcr=new EntityDcr(Resource,{title:''})
        const shared=new SemanticPackage('sharedpkg',{entityDcrs:[sharedDcr],predicateDcrs:[]},sharedStore)
        const parent=await seed.createEntity(sd.person,{name:'Seed teacher'}),topic=await seed.createEntity(sd.topic,{title:'Shared school'})
        const seedLikes=await seed.createPredicate(parent,sd.likes,topic,{reason:'Seed fact'})
        await seed.tags.define('Learning');await seed.tags.define('History',{parent:'Learning',synonym:'hist'})
        await topic.tag('History');await parent.tag('History')
        const namedLike=await seed.createEntity(likesEntity,{title:'Entity likes'})
        const childA=await a.createEntity(ad.child!,{name:'Private A',nickname:'A'})
        const childB=await b.createEntity(bd.child!,{name:'Private B',nickname:'B'})
        await a.tags.define('Other',{synonym:'History'});await childA.tag('Other')
        const localRelation=await a.createPredicate(childA,ad.likes,topic,{reason:'A relation'})
        const proof=await a.createPredicate(childA,ad.verifies,seedLikes)
        const bRelation=await b.createPredicate(childB,bd.likes,topic,{reason:'B relation'})
        const resource=await shared.createEntity(sharedDcr,{title:'Shared reference'})
        const seedVersion=topic.version,seedCollection=await seed.collectionForEntityType(sd.topic),seedCount=await seedCollection.count({})
        const av=SemanticPackage.compose('viewa',[a,seed,shared]),bv=SemanticPackage.compose('viewb',[b,seed])
        await av.ready();await bv.ready()
        expect(av).toBeInstanceOf(SemanticPackage)
        expect(av.readOnly).toBe(true)
        expect(SemanticPackage.findSemanticPackage('viewa')).toBeUndefined()
        expect(av.ontology.edcr('Person')).not.toBe(sd.person)
        expect(sd.person.semanticPackage).toBe(seed)
        expect(ad.person.semanticPackage).toBe(a)
        expect(av.ontology.edcr('Person').semanticPackage).toBe(av)
        expect(av.ontology.edcrNames().sort()).toEqual(['Child','Person','Resource','Secret','Topic','likes'])
        expect(Object.keys((av.ontology.exportSchema() as any).tagsByOrigin).sort()).toEqual(['privatea','seedpkg','sharedpkg'])
        const seedRefs=[ref(parent,['name','_tags']),ref(topic,['title','_tags']),ref(seedLikes,['reason']),ref(namedLike,['title'])]
        let revision='one',live=true
        const ascope=finiteQueryScope([...seedRefs,ref(childA,['name','nickname','_tags']),ref(localRelation,['reason']),ref(proof),ref(resource,['title'])],
            ()=>live?revision:undefined,{complete:true})
        const bscope=finiteQueryScope([...seedRefs,ref(childB,['name','nickname']),ref(bRelation,['reason'])],()=> 'b',{complete:true})
        const aPeople=await query(av,direct('Person',['name']),ascope),bPeople=await query(bv,direct('Person',['name']),bscope)
        const aResults=(await aPeople.page()).rows,bResults=(await bPeople.page()).rows
        expect(aResults.map(r=>[r.bindings.r.origin,r.bindings.r.id]).sort()).toEqual([['privatea',childA.id],['seedpkg',parent.id]].sort())
        expect(bResults.map(r=>[r.bindings.r.origin,r.bindings.r.id]).sort()).toEqual([['privateb',childB.id],['seedpkg',parent.id]].sort())
        expect(JSON.stringify(aResults)).not.toContain(childB.id)
        const exact=await query(av,direct('Person',['name'],undefined,true),ascope)
        expect((await exact.page()).rows.map(r=>r.bindings.r.id)).toEqual([parent.id])
        const tagged=await query(av,{...direct('Topic',['title']),bind:[{as:'r',kind:'entity',type:'Topic',tags:{has:'Learning'}}]},ascope)
        expect((await tagged.page()).rows.map(r=>r.bindings.r.id)).toEqual([topic.id])
        const alias=await query(av,{...direct('Person',['name']),bind:[{as:'r',kind:'entity',type:'Person',tags:'hist'}]},ascope)
        expect((await alias.page()).rows.map(r=>r.bindings.r.id)).toEqual([parent.id])
        // Canonical History in seed conflicts with an alias History to Other in child A.
        await expect(query(av,{...direct('Person',['name']),bind:[{as:'r',kind:'entity',type:'Person',tags:'History'}]},ascope)).rejects.toThrow('ambiguous tag alias')
        const entityNamedLikes=await query(av,direct('likes',['title']),ascope)
        expect((await entityNamedLikes.page()).rows[0].bindings.r).toMatchObject({kind:'entity',id:namedLike.id,origin:'seedpkg'})
        expect(av.ontology.edcr('likes')).not.toBe(av.ontology.pdcr('likes'))
        const p={version:1,bind:[{as:'from',kind:'entity',type:'Person',id:childA.id},{as:'via',kind:'predicate',type:'likes'},{as:'to',kind:'entity',type:'Topic'}],
            match:{from:'from',via:'via',to:'to'},select:[{as:'to',fields:['title']},{as:'via',fields:['reason']}]}
        const cross=await query(av,p,ascope),row=(await cross.page()).rows[0]
        expect(row.bindings.to).toMatchObject({origin:'seedpkg',id:topic.id,version:seedVersion})
        expect(row.witness).toMatchObject({origin:'privatea',id:localRelation.id,source:{origin:'privatea',id:childA.id},target:{origin:'seedpkg',id:topic.id}})
        expect(row.values.via).toEqual({reason:'A relation'})
        const why=await query(av,{...p,bind:[{as:'from',kind:'entity',type:'Person',id:childA.id},{as:'via',kind:'predicate',type:'verifies'},{as:'to',kind:'predicate',type:'likes'}],
            select:[{as:'to',fields:['reason']}]},ascope)
        expect((await why.page()).rows[0].bindings.to).toMatchObject({origin:'seedpkg',kind:'predicate',id:seedLikes.id})
        let siblingReads=0
        const siblingCollection=b.collectionForEntityType.bind(b)
        b.collectionForEntityType=async (...args:Parameters<typeof siblingCollection>)=>{siblingReads++;return siblingCollection(...args)}
        await expect(query(av,direct('Person',['name'],childB.id),ascope)).rejects.toThrow()
        const siblingCandidate=await query(av,direct('Person',['name']),finiteQueryScope([ref(childB,['name'])],()=>revision,{complete:true}))
        expect(await siblingCandidate.page()).toEqual({status:'complete',rows:[]})
        expect(siblingReads).toBe(0)
        b.collectionForEntityType=siblingCollection
        const hidden=await query(av,p,finiteQueryScope([ref(childA,['name']),ref(localRelation,['reason'])],()=>revision,{complete:true}))
        expect(await hidden.page()).toEqual({status:'complete',rows:[]})
        const wrongOrigin=await query(av,direct('Topic',['title']),finiteQueryScope([{...ref(topic,['title']),origin:'privatea'}],()=>revision,{complete:true}))
        expect((await wrongOrigin.page()).rows).toEqual([])
        expect(()=>av.storage).toThrow()
        expect(()=>av.tags).toThrow()
        await expect(av.createEntity(av.ontology.edcr('Person'),{name:'wrong'})).rejects.toThrow()
        await expect(av.createPredicate(childA,av.ontology.pdcr('likes'),topic)).rejects.toThrow()
        await expect(av.deletePredicate(localRelation)).rejects.toThrow()
        await expect(av.loadEntityById(parent.id)).rejects.toThrow()
        await expect(av.predicateById(seedLikes.id)).rejects.toThrow()
        await expect(av.loadArtifactById(seedLikes.id,'predicate')).rejects.toThrow()
        await expect(av.collectionForEntityType(av.ontology.edcr('Person'))).rejects.toThrow()
        expect(()=>av.basicCollection('anything')).toThrow()
        await expect(av.ontology.initializePredicateIndexes(await seed.predicateCollection(sd.likes))).rejects.toThrow()
        expect(await seed.collectionForEntityType(sd.topic)).toBe(seedCollection)
        expect(await seedCollection.count({})).toBe(seedCount)
        expect((await seed.loadEntityById<Topic>(topic.id)).version).toBe(seedVersion)
        expect((await a.predicateById(localRelation.id))?.targetId).toBe(topic.id)
        const page=await aPeople.page({limit:1})
        expect(page.status).toBe('more')
        revision='two'
        expect(await aPeople.page({cursor:page.next})).toEqual({status:'stale',rows:[]})
        const current=await query(av,direct('Resource',['title']),ascope)
        await resource.update({title:'Updated by owning shared package'})
        // The captured version is fenced even if the host revision has not caught up yet.
        expect(await current.page()).toEqual({status:'stale',rows:[]})
        const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
        const held={...ascope,async candidates(request:Parameters<typeof ascope.candidates>[0]){
            entered.resolve();await release.promise;return ascope.candidates(request)
        }}
        const readPending=await query(av,direct('Resource',['title']),held),flight=readPending.page()
        await entered.promise;live=false;release.resolve()
        expect(await flight).toEqual({status:'unavailable',rows:[]})
        live=true
        const topologyView=await query(av,direct('Person',['name']),ascope)
        a.parents.push(shared)
        expect(await topologyView.page()).toEqual({status:'stale',rows:[]})
        a.parents.pop()
        expect(()=>SemanticPackage.compose('missing',[a])).toThrow('parent must be explicitly admitted')
        expect(()=>SemanticPackage.compose('duplicate',[a,a,seed])).toThrow('repeated direct')
        a.parents.push(b);b.parents.push(a)
        expect(()=>SemanticPackage.compose('cycle',[a,b,seed])).toThrow('parent cycle')
        a.parents.pop();b.parents.pop()
        const diamond=SemanticPackage.compose('diamond',[a,b,seed])
        expect(diamond.ontology.edcrNames().filter(n=>n==='Person')).toHaveLength(1)
        expect(sd.topic.semanticPackage).toBe(seed)
    }finally{await Promise.all([seedStore,aStore,bStore,sharedStore].map(s=>s.close()))}
})
test('Incompatible duplicate schemas and ambiguous package namespaces are rejected without rebinding original descriptors',async()=>{
    const store=new SqliteStore(':memory:');await store.connect()
    try{
        const p1=new EntityDcr(Person,{name:''}),p2=new EntityDcr(Person,{other:0})
        const a=new SemanticPackage('origin',{entityDcrs:[p1],predicateDcrs:[]},store)
        const b=new SemanticPackage('other',{entityDcrs:[p2],predicateDcrs:[]},store)
        expect(()=>SemanticPackage.compose('conflict',[a,b])).toThrow('incompatible entity descriptor')
        expect(p1.semanticPackage).toBe(a);expect(p2.semanticPackage).toBe(b)
        const duplicate=new SemanticPackage('origin',{entityDcrs:[new EntityDcr(Person,{name:''})],predicateDcrs:[]},store)
        expect(()=>SemanticPackage.compose('same-name',[a,duplicate])).toThrow('duplicate real package identity')
        const prefix=new SemanticPackage('origin_child',{entityDcrs:[new EntityDcr(Person,{name:''})],predicateDcrs:[]},store)
        expect(()=>SemanticPackage.compose('prefix',[a,prefix])).toThrow('ambiguous encoded package ID prefixes')
        const x1=new EntityDcr(Person,{name:''}),x2=new EntityDcr(Person,{name:''}),t1=new EntityDcr(Topic,{title:''}),t2=new EntityDcr(Topic,{title:''})
        const r1=new PredicateDcr('mentions',[],undefined,{weight:0},{sourceTypes:['Person'],targetTypes:['Topic']})
        const r2=new PredicateDcr('mentions',[],undefined,{weight:0},{sourceTypes:['Topic'],targetTypes:['Person']})
        const q1=new SemanticPackage('ruleone',{entityDcrs:[x1,t1],predicateDcrs:[r1]},store)
        const q2=new SemanticPackage('ruletwo',{entityDcrs:[x2,t2],predicateDcrs:[r2]},store)
        expect(()=>SemanticPackage.compose('badrel',[q1,q2])).toThrow('incompatible predicate descriptor')
    }finally{await store.close()}
})

test('Opening a scoped query checks admission before readiness and validation, then fences held readiness',async()=>{
    const store=new SqliteStore(':memory:');await store.connect()
    try{
        const schema=makeSchema()
        const parent=new SemanticPackage('admittedseed',schema.ontology,store)
        const view=SemanticPackage.compose('admissionview',[parent])
        let readyCalls=0,physicalReads=0,revision:string|undefined
        const originalReady=parent.ready.bind(parent),physical=store.getPhysicalCollection.bind(store)
        const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
        parent.ready=async()=>{readyCalls++;throw new Error('revoked readiness access')}
        store.getPhysicalCollection=(...args:Parameters<typeof physical>)=>{physicalReads++;return physical(...args)}
        const scope=finiteQueryScope([],()=>revision,{complete:true})
        const badTagPlan={...direct('UnknownDescriptor',['unknown']),bind:[{as:'r',kind:'entity',type:'UnknownDescriptor',tags:'unknown-tag'}]}
        const revoked=await query(view,badTagPlan,scope)
        expect(await revoked.page()).toEqual({status:'unavailable',rows:[]})
        expect(readyCalls).toBe(0);expect(physicalReads).toBe(0)
        const failing=await query(view,badTagPlan,{...scope,revision:()=>{throw new Error('authority unavailable')}})
        expect(await failing.page()).toEqual({status:'unavailable',rows:[]})
        expect(readyCalls).toBe(0);expect(physicalReads).toBe(0)

        // A real parent may legitimately finish an already started hydration while
        // permission is withdrawn. No schema validation or later reads may follow.
        parent.ready=async()=>{readyCalls++;entered.resolve();await release.promise;return originalReady()}
        revision='before'
        const opening=query(view,badTagPlan,scope)
        await entered.promise
        revision=undefined
        release.resolve()
        const held=await opening
        expect(await held.page()).toEqual({status:'unavailable',rows:[]})
        expect(readyCalls).toBe(1)

        const enteredAgain=Promise.withResolvers<void>(),releaseAgain=Promise.withResolvers<void>()
        parent.ready=async()=>{readyCalls++;enteredAgain.resolve();await releaseAgain.promise;return originalReady()}
        revision='second'
        const changed=query(view,badTagPlan,scope)
        await enteredAgain.promise
        revision='third'
        releaseAgain.resolve()
        expect(await (await changed).page()).toEqual({status:'stale',rows:[]})
        expect(readyCalls).toBe(2)
        const beforeInvalid=physicalReads
        await expect(query(view,badTagPlan,scope)).rejects.toThrow()
        expect(physicalReads).toBe(beforeInvalid)
    }finally{await store.close()}
})
