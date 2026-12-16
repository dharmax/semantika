import {test,expect} from 'bun:test'
import * as joi from 'joi'
import {AbstractEntity,EntityDcr,PredicateDcr,SemanticPackage,SqliteStore,RawOntology} from '../src/index.js'

test('a researcher retrieves the same observation through both parents without duplicate links',async()=>{
    const db=new SqliteStore(':memory:')
    await db.connect()
    try {
        const entity=(name:string,template={})=>new EntityDcr(AbstractEntity,template,name)
        const record=entity('Record',{source:joi.string().required()})
        const timed=entity('Timed',{at:123}), report=entity('Report',{state:'draft'})
        timed.parents.push(record)
        report.parents.push(record)
        const measurement=entity('Measurement',{unit:'min'})
        measurement.parents.push(timed,report)
        const person=entity('Person')
        const specific=new PredicateDcr('measured-by',[],undefined,{method:'manual'},{sourceTypes:['Measurement']})
        const a=new PredicateDcr('attributed-to',[specific],undefined,{origin:'self'},{targetTypes:['Person']})
        const b=new PredicateDcr('observed-by',[specific],undefined,{at:123},{sourceTypes:['Timed']})
        const root=new PredicateDcr('linked-to',[a,b],undefined,{strength:joi.number().min(0).max(1).required()})
        const sp=await new SemanticPackage('study',new RawOntology([person,record,timed,report,measurement],[root]),db).ready()
        await sp.tags.defineTaxonomy({evidence:{sample:{}}})
        const who=await sp.createEntity(person,{})
        await expect(sp.createEntity(measurement,{})).rejects.toThrow(/source/)
        const item=await sp.createEntity(measurement,{source:'log'},false,true,['sample'])
        expect(item.typeName()).toBe('Measurement')
        expect(await item.fullDto()).toMatchObject({source:'log',at:123,state:'draft',unit:'min'})
        await expect(sp.createPredicate(item,specific,item,{strength:1})).rejects.toThrow(/targetTypes/)
        await expect(sp.createPredicate(who,specific,who,{strength:1})).rejects.toThrow(/sourceTypes/)
        await expect(sp.createPredicate(item,specific,who,{strength:2})).rejects.toThrow(/strength/)
        const link=await sp.createPredicate(item,specific,who,{strength:1},{},['sample'])
        expect(link.payload).toEqual({origin:'self',method:'manual',at:123,strength:1})
        await expect(link.change({payload:{strength:2}})).rejects.toThrow(/strength/)
        expect((await sp.predicateById(link.id))?.predicateName).toBe(specific.name)
        for(const type of [record,timed,report]){
            const opts={entityType:type.name,includeDescendants:true}
            expect(await sp.findEntitiesByTag('evidence',opts)).toHaveLength(1)
            expect(await sp.findEntitiesByTag('evidence',{...opts,exactTypes:true})).toHaveLength(0)
            const peers=await who.incomingPreds(root,{peerType:type.name})
            expect(peers[0].peer.id).toBe(item.id)
        }
        for(const type of [root,a,b]){
            expect(await sp.findPredicatesByTag('sample',{predicateName:type.name})).toHaveLength(1)
            expect(await sp.predicatesBetween(item,who,false,type.name)).toHaveLength(1)
            const opts={predicateTypes:[type.name]}
            expect((await sp.traverse(item,opts)).predicates).toHaveLength(1)
            expect((await sp.traverse(item,{...opts,exactTypes:true})).predicates).toHaveLength(0)
        }
        expect(await sp.findPredicatesByTag('sample')).toHaveLength(1)
        expect(await sp.findPredicatesByTag('sample',{predicateName:root.name,exactTypes:true})).toHaveLength(0)
    } finally {await db.close()}
})

test('a schema author sees ambiguous defaults and cycles before storing data',()=>{
    const db=new SqliteStore(':memory:')
    const a=new EntityDcr(AbstractEntity,{code:1},'A')
    const b=new EntityDcr(AbstractEntity,{code:2},'B')
    b.parents.push(a)
    expect(()=>new SemanticPackage('fields',new RawOntology([a,b],[]),db)).toThrow(/B.code/)
    a.parents.push(b)
    expect(()=>new SemanticPackage('loop',new RawOntology([a,b],[]),db)).toThrow(/cycle/)
    const p=new PredicateDcr('p'),q=new PredicateDcr('q',[p])
    p.children.push(q)
    expect(()=>new SemanticPackage('relations',new RawOntology([],[q]),db)).toThrow(/cycle/)
})
