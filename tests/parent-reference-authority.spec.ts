/**
 * Responsibility: Qualify actual parent-origin references without registry authority or writable parent handles.
 * Scope: Real SQLite endpoints and child-local edges, host admission/revocation, exact read-only witness.
 */
import {test,expect} from 'bun:test'
import {AbstractEntity,EntityDcr,PredicateDcr,SemanticPackage,SqliteStore,query,finiteQueryScope} from '../src/index.js'
class Person extends AbstractEntity {}
class Topic extends AbstractEntity {}
function schema(){
    const person=new EntityDcr(Person,{name:''}),topic=new EntityDcr(Topic,{title:''})
    const likes=new PredicateDcr('likes',[],undefined,{reason:''},{sourceTypes:['Person'],targetTypes:['Topic']})
    const confirms=new PredicateDcr('confirms',[],undefined,undefined,{sourceTypes:['Person'],targetPredicateTypes:['likes']})
    const indexed=new PredicateDcr('indexed',[],{target:['title']},undefined,{sourceTypes:['Person'],targetTypes:['Topic']})
    return {person,topic,likes,confirms,indexed,ontology:{entityDcrs:[person,topic],predicateDcrs:[likes,confirms,indexed]}}
}
test('A child may reference only explicitly authorized, persisted original parent endpoints; inherited reads remain scoped DTOs',async()=>{
    const stores=[new SqliteStore(':memory:'),new SqliteStore(':memory:'),new SqliteStore(':memory:'),new SqliteStore(':memory:')]
    await Promise.all(stores.map(s=>s.connect()))
    try{
        const seedSchema=schema(),seed=new SemanticPackage('refseed',seedSchema.ontology,stores[0])
        const seedPerson=await seed.createEntity(seedSchema.person,{name:'Immutable seed person'})
        const seedTopic=await seed.createEntity(seedSchema.topic,{title:'Immutable seed topic'})
        const seedEdge=await seed.createPredicate(seedPerson,seedSchema.likes,seedTopic,{reason:'Seed evidence'})
        const originalVersion=seedTopic.version
        const seedTopicCol=await seed.collectionForEntityType(seedSchema.topic),seedLikesCol=await seed.predicateCollection(seedSchema.likes)
        let allowed=true,reads=0,admissions=0
        const admitted=new Set([seedTopic.id,seedEdge.id])
        const child=new SemanticPackage('refchild',{entityDcrs:[],predicateDcrs:[]},stores[1],[seed],ref=>{
            admissions++
            return allowed&&ref.parent===seed&&admitted.has(ref.id)
        })
        const denied=new SemanticPackage('refdenied',{entityDcrs:[],predicateDcrs:[]},stores[2],[seed])
        const local=await child.createEntity(child.ontology.edcr('Person'),{name:'Local'})
        const deniedLocal=await denied.createEntity(denied.ontology.edcr('Person'),{name:'Denied'})
        expect(()=>new SemanticPackage('refseed_spoof',{entityDcrs:[],predicateDcrs:[]},stores[1],[seed])).toThrow('ambiguous child and parent')
        const localTopic=await child.createEntity(child.ontology.edcr('Topic'),{title:'Local topic'})
        await expect(child.createPredicate(new Person(child,local.id+'-missing'),seedSchema.likes,localTopic)).rejects.toThrow('persisted artifact')
        await expect(child.createPredicate(new Person(child,localTopic.id),seedSchema.likes,localTopic)).rejects.toThrow('mismatched type')
        await expect(child.createPredicate(new Person(child,seedPerson.id),seedSchema.likes,localTopic)).rejects.toThrow()
        expect(await (await child.predicateCollection(seedSchema.likes)).count({})).toBe(0)
        const originalCollection=seed.collectionForEntityType.bind(seed)
        seed.collectionForEntityType=async (...args:Parameters<typeof originalCollection>)=>{reads++;return originalCollection(...args)}
        await expect(denied.createPredicate(deniedLocal,denied.ontology.pdcr('likes'),seedTopic)).rejects.toThrow()
        expect(reads).toBe(0)
        allowed=false
        await expect(child.createPredicate(local,seedSchema.likes,seedTopic)).rejects.toThrow()
        expect(reads).toBe(0)
        allowed=true
        // Global registry can now contain a different installation with the same namespace.
        const shadowSchema=schema(),shadow=new SemanticPackage('refseed',shadowSchema.ontology,stores[3])
        const shadowTopic=await shadow.createEntity(shadowSchema.topic,{title:'Unrelated shadow'})
        expect(SemanticPackage.findSemanticPackage('refseed')===shadow).toBe(true)
        await expect(child.createPredicate(local,seedSchema.likes,shadowTopic)).rejects.toThrow()
        expect(reads).toBe(0)
        const forged=new Topic(shadow,seedTopic.id)
        await expect(child.createPredicate(local,seedSchema.likes,forged)).rejects.toThrow()
        expect(reads).toBe(0)
        await expect(child.createPredicate(local,seedSchema.indexed,seedTopic)).rejects.toThrow()
        expect(reads).toBe(0)
        child.parents.push(shadow)
        await expect(child.createPredicate(local,seedSchema.likes,seedTopic)).rejects.toThrow()
        expect(reads).toBe(0)
        child.parents.pop()
        const missing=new Topic(seed,seedTopic.id+'-missing')
        admitted.add(missing.id)
        await expect(child.createPredicate(local,seedSchema.likes,missing)).rejects.toThrow('persisted artifact')
        expect(reads).toBe(1)
        expect(await (await child.predicateCollection(seedSchema.likes)).count({})).toBe(0)
        // Artificially delay the real parent collection read; revoke before its completion.
        const readEntered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
        const find=seedTopicCol.findSome.bind(seedTopicCol)
        seedTopicCol.findSome=async (...args:Parameters<typeof find>)=>{readEntered.resolve();await release.promise;return find(...args)}
        const inflight=child.createPredicate(local,seedSchema.likes,seedTopic)
        await readEntered.promise
        allowed=false;release.resolve()
        await expect(inflight).rejects.toThrow()
        expect(await (await child.predicateCollection(seedSchema.likes)).count({})).toBe(0)
        seedTopicCol.findSome=find
        allowed=true
        const secondLocal=await child.createEntity(child.ontology.edcr('Person'),{name:'Second local'})
        const secondEntered=Promise.withResolvers<void>(),secondRelease=Promise.withResolvers<void>()
        seedTopicCol.findSome=async (...args:Parameters<typeof find>)=>{secondEntered.resolve();await secondRelease.promise;return find(...args)}
        const originalId=seedTopic.id,originalLocal=secondLocal.id
        const mutation=child.createPredicate(secondLocal,seedSchema.likes,seedTopic,{reason:'Stable admitted identity'})
        await secondEntered.promise
        seedTopic.id=shadowTopic.id;secondLocal.id=local.id
        secondRelease.resolve()
        const stable=await mutation
        seedTopic.id=originalId;secondLocal.id=originalLocal;seedTopicCol.findSome=find
        expect(stable.targetId).toBe(originalId)
        expect(stable.sourceId).toBe(originalLocal)
        const edge=await child.createPredicate(local,seedSchema.likes,seedTopic,{reason:'Child reference'})
        const confirms=await child.createPredicate(local,seedSchema.confirms,seedEdge)
        expect(edge.targetId).toBe(seedTopic.id)
        expect(confirms.targetId).toBe(seedEdge.id)
        expect(edge.semanticPackage===child).toBe(true)
        expect(admissions).toBeGreaterThan(2)
        // No new mutable parent handle comes from child routes, even after successful reference.
        await expect(child.loadEntityById(seedTopic.id)).rejects.toThrow()
        await expect(child.loadArtifactById(seedEdge.id,'predicate')).rejects.toThrow()
        await expect(child.predicateById(seedEdge.id)).rejects.toThrow()
        await expect(edge.getTarget()).rejects.toThrow()
        await expect(child.loadEntity(seedTopic.id,child.ontology.edcr('Topic'))).rejects.toThrow()
        expect(()=>child.makeEntity(child.ontology.edcr('Topic'),seedTopic.id)).toThrow()
        const view=SemanticPackage.compose('refview',[child,seed])
        const ref=(artifact:any,fields:string[])=>({id:artifact.id,kind:artifact.artifactKind,type:artifact.typeName(),
            origin:artifact.semanticPackage.name,fields,version:artifact.version??1})
        const scope=finiteQueryScope([ref(local,['name']),ref(edge,['reason']),ref(seedTopic,['title'])],()=>allowed?'one':undefined,{complete:true})
        const plan={version:1,bind:[{as:'from',kind:'entity',type:'Person',id:local.id},{as:'via',kind:'predicate',type:'likes'},
            {as:'to',kind:'entity',type:'Topic'}],match:{from:'from',via:'via',to:'to'},select:[{as:'to',fields:['title']}]}
        const read=await query(view,plan,scope)
        const result=(await read.page()).rows[0]
        expect(result.bindings.to).toMatchObject({id:seedTopic.id,origin:'refseed',version:originalVersion})
        expect(result.values.to).toEqual({title:'Immutable seed topic'})
        allowed=false;expect(await read.page()).toEqual({status:'unavailable',rows:[]})
        expect(await seedTopicCol.count({})).toBe(1);expect(await seedLikesCol.count({})).toBe(1)
        expect((await seed.loadEntityById<Topic>(seedTopic.id)).version).toBe(originalVersion)
    }finally{await Promise.all(stores.map(s=>s.close()))}
},10000)

test('The existing independent non-parented package reference bridge remains usable until explicit migration',async()=>{
    const leftStore=new SqliteStore(':memory:'),rightStore=new SqliteStore(':memory:')
    await leftStore.connect();await rightStore.connect()
    try{
        const l=schema(),r=schema()
        const left=new SemanticPackage('legacyseed',l.ontology,leftStore)
        const right=new SemanticPackage('legacyprivate',r.ontology,rightStore)
        const target=await left.createEntity(l.topic,{title:'Original legacy definition'})
        const source=await right.createEntity(r.person,{name:'Private local'})
        const edge=await right.createPredicate(source,r.likes,target)
        expect(edge.semanticPackage===right).toBe(true)
        expect(edge.targetId).toBe(target.id)
        const original=await edge.getTarget<Topic>()
        expect(original.id).toBe(target.id)
        expect(original.semanticPackage===left).toBe(true)
    }finally{await leftStore.close();await rightStore.close()}
})
