/**
 * Responsibility: Qualify inherited type declarations and actual child-local writes.
 * Scope: Separate real SQLite packages, parent-only descriptors, unchanged original parent data/schema.
 */
import {test,expect} from 'bun:test'
import {z} from 'zod'
import {AbstractEntity,EntityDcr,PredicateDcr,SemanticPackage,SqliteStore} from '../src/index.js'
class Person extends AbstractEntity {}
class Member extends Person {}
class Topic extends AbstractEntity {}
test('A writable child inherits a parent-only semantic family without rebinding parent declarations or storing in the seed',async()=>{
    const stores=[new SqliteStore(':memory:'),new SqliteStore(':memory:'),new SqliteStore(':memory:')]
    await Promise.all(stores.map(s=>s.connect()))
    try{
        const age=z.number().int().positive()
        const person=new EntityDcr(Person,{name:'',age},undefined,{locales:{en:{label:'Person'}}})
        const topic=new EntityDcr(Topic,{title:''})
        person.collectionName='People'
        const likes=new PredicateDcr('likes',[],undefined,{reason:'Interest'},{sourceTypes:['Person'],targetTypes:['Topic']})
        likes.collectionName='Likes'
        const seed=new SemanticPackage('p2seed',{entityDcrs:[person,topic],predicateDcrs:[likes]},stores[0])
        const seedPerson=await seed.createEntity(person,{name:'Seed',age:44}),seedTopic=await seed.createEntity(topic,{title:'Seed topic'})
        const seedEdge=await seed.createPredicate(seedPerson,likes,seedTopic)
        const seedVersion=seedPerson.version
        const before=JSON.stringify(seed.ontology.exportSchema())
        const member=new EntityDcr(Member,{nickname:''});member.parents.push(person)
        const special=new PredicateDcr('loves',[],undefined,{since:2026});special.parents.push(likes)
        const a=new SemanticPackage('p2childa',{entityDcrs:[member],predicateDcrs:[special]},stores[1],[seed])
        const b=new SemanticPackage('p2childb',{entityDcrs:[],predicateDcrs:[]},stores[2],[seed])
        await a.ready();await b.ready()
        expect(a.ontology.edcr('Person')).not.toBe(person)
        expect(a.ontology.edcr('Person').semanticPackage).toBe(a)
        expect(person.semanticPackage).toBe(seed)
        expect(member.semanticPackage).toBe(a)
        expect(member.parents[0]).toBe(a.ontology.edcr('Person'))
        expect(a.ontology.pdcr('likes')).not.toBe(likes)
        expect(special.parents[0]).toBe(a.ontology.pdcr('likes'))
        expect(likes.children).toEqual([])
        expect(a.ontology.exportSchema().entities.Member).toMatchObject({fields:['name','age','nickname'],ancestors:['Person'],meaning:{locales:{en:{label:'Person'}}}})
        const alice=await a.createEntity(member,{name:'Alice',age:30})
        const aTopic=await a.createEntity(a.ontology.edcr('Topic'),{title:'Local topic'})
        const edge=await a.createPredicate(alice,special,aTopic)
        expect(alice.semanticPackage).toBe(a);expect(alice.nickname).toBe('')
        expect(edge.semanticPackage).toBe(a);expect(edge.payload).toEqual({reason:'Interest',since:2026})
        await expect(a.createEntity(member,{name:'Invalid',age:-1})).rejects.toThrow()
        await expect(a.createPredicate(aTopic,special,alice)).rejects.toThrow()
        const bob=await b.createEntity(person,{name:'Bob',age:21})
        const bTopic=await b.createEntity(b.ontology.edcr('Topic'),{title:'B topic'})
        await b.createPredicate(bob,likes,bTopic)
        expect(await b.collectionForEntityType(person)===await b.collectionForEntityType(b.ontology.edcr('Person'))).toBe(true)
        expect(await b.predicateCollection(likes)===await b.predicateCollection(b.ontology.pdcr('likes'))).toBe(true)
        expect((await b.predicateCollection(likes)).name).not.toBe((await seed.predicateCollection(likes)).name)
        await expect(b.createEntity(new EntityDcr(Person,{name:'',age}),{name:'Unadmitted',age:21})).rejects.toThrow()
        await expect(b.predicateCollection(new PredicateDcr('likes'))).rejects.toThrow()
        await expect(b.deletePredicate(seedEdge)).rejects.toThrow()
        expect(bob.semanticPackage===b).toBe(true)
        expect(bob.descriptor===b.ontology.edcr('Person')).toBe(true)
        await expect(b.createEntity(person,{name:'Invalid inherited',age:-1})).rejects.toThrow()
        expect(await (await a.collectionForEntityType(a.ontology.edcr('Person'))).count({})).toBe(0)
        expect(await (await b.collectionForEntityType(b.ontology.edcr('Person'))).count({})).toBe(1)
        expect(await (await seed.collectionForEntityType(person)).count({})).toBe(1)
        expect(await (await seed.predicateCollection(likes)).count({})).toBe(1)
        expect((await seed.predicateById(seedEdge.id))?.id).toBe(seedEdge.id)
        expect((await seed.loadEntityById<Person>(seedPerson.id)).version).toBe(seedVersion)
        expect(JSON.stringify(seed.ontology.exportSchema())).toBe(before)
        expect(()=>new SemanticPackage('p2bad',{entityDcrs:[new EntityDcr(Person,{name:0})],predicateDcrs:[]},stores[1],[seed])).toThrow()
        expect(person.semanticPackage).toBe(seed)
        expect(()=>new SemanticPackage('p2retroactive',{entityDcrs:[],predicateDcrs:[new PredicateDcr('newParent',[likes])]},stores[1],[seed])).toThrow('inherited predicate ancestry')
        expect(likes.parents).toEqual([])
        const unsafe=new PredicateDcr('unsafe');unsafe.collectionName='Likes'
        expect(()=>new SemanticPackage('unsafechild',{entityDcrs:[],predicateDcrs:[unsafe]},stores[0],[seed])).toThrow('collection overlaps parent')
        // Explicit reuse of the original declaration is schema reuse only.
        const c=new SemanticPackage('samephysical',{entityDcrs:[person],predicateDcrs:[likes]},stores[0],[seed])
        const cc=await c.createEntity(person,{name:'Child in same physical store',age:39})
        const ct=await c.createEntity(topic,{title:'Child topic'})
        await c.createPredicate(cc,likes,ct)
        expect(cc.semanticPackage===c).toBe(true)
        expect((await c.predicateCollection(likes)).name).not.toBe((await seed.predicateCollection(likes)).name)
        expect(await (await seed.collectionForEntityType(person)).count({})).toBe(1)
        expect(await (await seed.predicateCollection(likes)).count({})).toBe(1)
        expect(JSON.stringify(seed.ontology.exportSchema())).toBe(before)
    }finally{await Promise.all(stores.map(s=>s.close()))}
})
test('A child cannot claim any final descriptor or taxonomy collection already owned by an admitted same-store parent',async()=>{
    const store=new SqliteStore(':memory:');await store.connect()
    try{
        const person=new EntityDcr(Person,{name:''}),topic=new EntityDcr(Topic,{title:''})
        const source=new PredicateDcr('source');source.collectionName='Likes'
        const cloneTrap=new PredicateDcr('cloneTrap');cloneTrap.collectionName='copy_Likes'
        const defaultTrap=new PredicateDcr('defaultTrap');defaultTrap.collectionName='local__Predicates'
        const entityTrap=new PredicateDcr('entityTrap');entityTrap.collectionName='entity_Person'
        const tagTrap=new PredicateDcr('tagTrap');tagTrap.collectionName='tag__TagRecords'
        const predicates=[source,cloneTrap,defaultTrap,entityTrap,tagTrap]
        const parent=new SemanticPackage('collisionparent',{entityDcrs:[person,topic],predicateDcrs:predicates},store)
        const a=await parent.createEntity(person,{name:'Original'}),b=await parent.createEntity(topic,{title:'Original'})
        const edges=await Promise.all(predicates.map(p=>parent.createPredicate(a,p,b)))
        const version=a.version
        const before=JSON.stringify(parent.ontology.exportSchema())
        const child=(name:string,predicateDcrs:PredicateDcr[]=[])=>()=>new SemanticPackage(name,{entityDcrs:[],predicateDcrs},store,[parent])
        expect(child('copy')).toThrow('collection overlaps parent copy_Likes')
        expect(child('local',[new PredicateDcr('newDefault')])).toThrow('collection overlaps parent local__Predicates')
        expect(child('entity')).toThrow('collection overlaps parent entity_Person')
        expect(child('tag')).toThrow('collection overlaps parent tag__TagRecords')
        for(let i=0;i<predicates.length;i++){
            const col=await parent.predicateCollection(predicates[i])
            expect(await col.count({})).toBe(1)
            expect((await col.findById<any>(edges[i].id))._version).toBe(1)
        }
        expect((await parent.loadEntityById<Person>(a.id)).version).toBe(version)
        expect(JSON.stringify(parent.ontology.exportSchema())).toBe(before)
    }finally{await store.close()}
})
