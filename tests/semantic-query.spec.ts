/**
 * Responsibility: Exercise scoped declarative graph queries through real Semantika SQLite records.
 * Scope: Direct/anchored one-hop matching, inheritance, predicates as artifacts, authority and view pagination.
 */
import {test,expect} from 'bun:test'
import {AbstractEntity,EntityDcr,PredicateDcr,SemanticPackage,SqliteStore,query,finiteQueryScope} from '../src/index.js'

class Person extends AbstractEntity {}
class Student extends Person {}
class Topic extends AbstractEntity {}
class Book extends AbstractEntity {}
class Store extends AbstractEntity {}
class Product extends AbstractEntity {}
const ref=(artifact:any,fields:string[]=[])=>({id:artifact.id,kind:artifact.artifactKind,type:artifact.typeName(),fields})
const binding=(as:string,kind:'entity'|'predicate',type:string,id?:string)=>({as,kind,type,...id?{id}:{}})
const plan=(bind:any[],select:any[],match?:{from:string;via:string;to:string})=>({version:1,bind,select,...match?{match} :{}})

test('An authorized school graph returns exact people, inherited tags and edge witnesses in stable pages',async()=>{
    const store=new SqliteStore(':memory:');await store.connect()
    try{
        const person=new EntityDcr(Person,{name:'',age:0}),student=new EntityDcr(Student,{course:''})
        student.parents.push(person)
        const topic=new EntityDcr(Topic,{title:''})
        const participates=new PredicateDcr('participates',[],undefined,{year:0},{sourceTypes:['Person'],targetTypes:['Topic']})
        const enrolled=new PredicateDcr('enrolled',[],undefined,{campus:''})
        participates.children.push(enrolled)
        const evidence=new PredicateDcr('evidence',[],undefined,{quote:''},{sourceTypes:['Person'],targetPredicateTypes:['participates']})
        const sp=new SemanticPackage('queryschool',{entityDcrs:[person,student,topic],predicateDcrs:[participates,evidence]},store)
        await sp.ready();await sp.tags.define('Learning');await sp.tags.define('History',{parent:'Learning',synonym:'hist'})
        const alice=await sp.createEntity(student,{name:'Alice',age:20,course:'History'})
        const bob=await sp.createEntity(person,{name:'Bob',age:21})
        const carol=await sp.createEntity(person,{name:'Carol',age:22})
        const hidden=await sp.createEntity(person,{name:'Hidden',age:25})
        const classA=await sp.createEntity(topic,{title:'History'})
        const other=await sp.createEntity(topic,{title:'Piano'})
        await alice.tag('History');await bob.tag('History')
        const a=await sp.createPredicate(alice,enrolled,classA,{year:2024,campus:'North'})
        const b=await sp.createPredicate(bob,participates,classA,{year:2024})
        const c=await sp.createPredicate(carol,participates,other,{year:2024})
        const omitted=await sp.createPredicate(hidden,participates,classA,{year:2024})
        const proof=await sp.createPredicate(alice,evidence,a,{quote:'Alice enrolled'})
        // A legacy persisted relation predating current descriptor validation can have reversed endpoints.
        // The current query must validate it even when the predicate itself is the selected artifact.
        const legacyId=await (await sp.predicateCollection(participates)).append({predicateName:'participates',
            sourceId:classA.id,sourceType:'Topic',targetId:alice.id,targetType:'Student',payload:{year:2024}} as any)
        let revision='v1',live=true
        const visible=[ref(alice,['name','age','course','_tags']),ref(bob,['name','age','_tags']),ref(carol,['name','age']),
            ref(classA,['title']),ref(other,['title']),ref(a,['year','campus']),ref(b,['year']),ref(c,['year']),
            ref(omitted,['year']),ref(proof,['quote']),{id:legacyId,kind:'predicate' as const,type:'participates',fields:['year']}]
        const scope=finiteQueryScope(visible,()=>live?revision:undefined,{complete:true,maxWork:60})
        const p=plan([binding('person','entity','Person'),{...binding('edge','predicate','participates'),where:[{field:'year',op:'eq',value:2024}]},
            binding('class','entity','Topic',classA.id)],[{as:'person',fields:['name']},{as:'edge',fields:['year']}],{from:'person',via:'edge',to:'class'})
        const view=await query(sp,p,scope)
        const first=await view.page({limit:1})
        expect(first.status).toBe('more');expect(first.rows).toHaveLength(1);expect(first.next).toBeDefined()
        const second=await view.page({cursor:first.next!,limit:1})
        const rows=[...first.rows,...second.rows]
        expect(rows.map(r=>r.bindings.person.id).sort()).toEqual([alice.id,bob.id].sort())
        expect(rows.map(r=>r.witness?.id).sort()).toEqual([a.id,b.id].sort())
        expect(rows.every(r=>r.witness?.target.id===classA.id&&r.witness.source.id===r.bindings.person.id)).toBe(true)
        expect(rows.every(r=>r.bindings.person.version>0&&r.bindings.edge.version>0)).toBe(true)
        expect(JSON.stringify(rows)).not.toContain(hidden.id)
        expect(JSON.stringify(rows)).not.toContain(omitted.id)
        expect(second.status).toBe('complete')
        expect((await view.page({cursor:first.next!,limit:1})).rows).toEqual(second.rows)
        const originalSecond=structuredClone(second.rows)
        // Mutating returned DTOs cannot change the stored continuation witness.
        second.rows[0].bindings.person.id='forged'
        expect((await view.page({cursor:first.next!,limit:1})).rows).toEqual(originalSecond)
        // Even if a host's revision signal lags, continuation rechecks the admitted identity.
        let denied:string|undefined
        const rechecking=await query(sp,p,{...scope,resolve:ref=>denied===ref.id?undefined:scope.resolve(ref)})
        const opened=await rechecking.page({limit:1})
        denied=originalSecond[0].bindings.person.id
        expect(await rechecking.page({cursor:opened.next!,limit:1})).toEqual({status:'stale',rows:[]})
        const tagged=await query(sp,plan([{...binding('p','entity','Person'),tags:{has:'Learning'}}],[{as:'p',fields:['name']}]),scope)
        expect((await tagged.page()).rows.map(r=>r.bindings.p.id).sort()).toEqual([alice.id,bob.id].sort())
        const predicateEndpoint=await query(sp,plan([binding('who','entity','Person',alice.id),binding('why','predicate','evidence'),binding('claim','predicate','participates')],
            [{as:'claim',fields:['year']},{as:'why',fields:['quote']}],{from:'who',via:'why',to:'claim'}),scope)
        const supported=(await predicateEndpoint.page()).rows[0]
        expect(supported.bindings.claim).toMatchObject({kind:'predicate',id:a.id,type:'enrolled'})
        expect(supported.witness).toMatchObject({id:proof.id,target:{kind:'predicate',id:a.id}})
        const invalid=plan([binding('a','entity','Topic',classA.id),binding('r','predicate','participates'),binding('b','entity','Person')],
            [{as:'b',fields:['name']}],{from:'a',via:'r',to:'b'})
        await expect(query(sp,invalid,scope)).rejects.toThrow()
        await expect(query(sp,plan([binding('a','entity','Person')],[{as:'a',fields:['secret']}]),scope)).rejects.toThrow()
        await expect(query(sp,{...p,sql:'DROP TABLE records'},scope)).rejects.toThrow()
        const absent=await query(sp,plan([binding('p','entity','Person',hidden.id)],[{as:'p',fields:['name']}]),scope)
        expect(await absent.page()).toEqual({status:'complete',rows:[]})
        const unknown=await query(sp,plan([binding('p','entity','Person','queryschool_Person_missing')],[{as:'p',fields:['name']}]),scope)
        expect(await unknown.page()).toEqual({status:'complete',rows:[]})
        const legacy=await query(sp,plan([binding('r','predicate','participates',legacyId)],[{as:'r',fields:['year']}]),scope)
        expect(await legacy.page()).toEqual({status:'complete',rows:[]})
        const hiddenPredicate=await query(sp,plan([binding('r','predicate','participates',omitted.id)],[{as:'r',fields:['year']}]),scope)
        expect(await hiddenPredicate.page()).toEqual({status:'complete',rows:[]})
        const authorizedButMissing=await query(sp,plan([binding('p','entity','Person','queryschool_Person_missing')],[{as:'p',fields:['name']}]),
            finiteQueryScope([{id:'queryschool_Person_missing',kind:'entity',type:'Person',fields:['name']}],()=>revision,{complete:true}))
        expect(await authorizedButMissing.page()).toEqual({status:'stale',rows:[]})
        await expect(query(sp,plan([{...binding('p','entity','Person'),tags:{has:'Unknown'}}],[{as:'p',fields:['name']}]),scope)).rejects.toThrow()
        const exact=await query(sp,plan([{...binding('p','entity','Person'),exact:true,tags:{has:'Learning'}}],[{as:'p',fields:['name']}]),scope)
        expect((await exact.page()).rows.map(r=>r.bindings.p.id)).toEqual([bob.id])
        const partial=await query(sp,p,finiteQueryScope(visible,()=>revision,{complete:false,maxWork:1}))
        expect((await partial.page()).status).toBe('limited')
        await bob.update({age:23});revision='v2'
        expect(await view.page({cursor:first.next})).toEqual({status:'stale',rows:[]})
        const current=await query(sp,p,scope);live=false
        expect(await current.page()).toEqual({status:'unavailable',rows:[]})
    }finally{await store.close()}
})

test('A distinct inventory ontology uses the same plan and supports field projections without model or hidden data',async()=>{
    const db=new SqliteStore(':memory:');await db.connect()
    try{
        const stock=new EntityDcr(Store,{name:''}),product=new EntityDcr(Product,{name:'',cost:0})
        const sells=new PredicateDcr('sells',[],undefined,{quantity:0},{sourceTypes:['Store'],targetTypes:['Product']})
        const sp=new SemanticPackage('queryinventory',{entityDcrs:[stock,product],predicateDcrs:[sells]},db)
        const shop=await sp.createEntity(stock,{name:'Corner'})
        const one=await sp.createEntity(product,{name:'Tea',cost:5}),two=await sp.createEntity(product,{name:'Tea',cost:15})
        const a=await sp.createPredicate(shop,sells,one,{quantity:3}),b=await sp.createPredicate(shop,sells,two,{quantity:2})
        const scope=finiteQueryScope([ref(shop,['name']),ref(one,['name','cost']),ref(two,['name']),ref(a,['quantity']),ref(b,['quantity'])],()=> 'stable',{complete:true})
        const p=plan([binding('s','entity','Store',shop.id),binding('e','predicate','sells'),{...binding('p','entity','Product'),where:[{field:'cost',op:'lt',value:10}]}],
            [{as:'p',fields:['name','cost']}],{from:'s',via:'e',to:'p'})
        const found=await query(sp,p,scope)
        const result=await found.page()
        expect(result.rows.map(r=>r.bindings.p.id)).toEqual([one.id])
        expect(result.rows[0].values.p).toEqual({name:'Tea',cost:5})
        expect(JSON.stringify(result)).not.toContain(two.id)
        const same=await query(sp,plan([{...binding('p','entity','Product'),where:[{field:'name',op:'eq',value:'Tea'}]}],[{as:'p',fields:['name']}]),scope)
        expect((await same.page()).rows.map(r=>r.bindings.p.id).sort()).toEqual([one.id,two.id].sort())
        const foreignProduct=new EntityDcr(Product,{name:'',cost:0})
        const foreign=new SemanticPackage('otherinventory',{entityDcrs:[foreignProduct],predicateDcrs:[]},db)
        const other=await foreign.createEntity(foreignProduct,{name:'Tea',cost:1})
        await expect(query(sp,plan([binding('p','entity','Product',other.id)],[{as:'p',fields:['name']}]),scope)).rejects.toThrow()
        const abort=new AbortController();abort.abort()
        expect(await found.page({signal:abort.signal})).toEqual({status:'unavailable',rows:[]})
        await expect(query(sp,plan([{...binding('p','entity','Product'),where:[{field:'cost',op:'lt',value:true}]}],[{as:'p',fields:['name']}]),scope)).rejects.toThrow()
        await expect(query(sp,plan([binding('p','entity','Product')],[{as:'p',fields:['name']}],{from:'p',via:'unknown',to:'p'}),scope)).rejects.toThrow()
        let revision='one'
        const finite=finiteQueryScope([ref(one,['name','cost']),ref(two,['name'])],()=>revision,{complete:true})
        const entered=Promise.withResolvers<void>(),released=Promise.withResolvers<void>()
        const held={...finite,async candidates(request:Parameters<typeof finite.candidates>[0]){
            entered.resolve();await released.promise;return finite.candidates(request)
        }}
        const deferred=await query(sp,plan([binding('p','entity','Product')],[{as:'p',fields:['name']}]),held)
        const pending=deferred.page();await entered.promise
        await one.update({cost:6});revision='two';released.resolve()
        expect(await pending).toEqual({status:'stale',rows:[]})
        const nextEntered=Promise.withResolvers<void>(),nextRelease=Promise.withResolvers<void>()
        const cancellable=await query(sp,plan([binding('p','entity','Product')],[{as:'p',fields:['name']}]),
            {...finite,async candidates(request:Parameters<typeof finite.candidates>[0]){
                nextEntered.resolve();await nextRelease.promise;return finite.candidates(request)
            }})
        const controller=new AbortController(),running=cancellable.page({signal:controller.signal})
        await nextEntered.promise;controller.abort();nextRelease.resolve()
        expect(await running).toEqual({status:'unavailable',rows:[]})
    }finally{await db.close()}
})
