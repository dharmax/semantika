/** Responsibility: Witness Zod template validation and legacy Joi compatibility across persisted writes.
 * Scope: Concrete SQLite entity and predicate creation/update; no schema-specific runtime dependency.
 */
import {test,expect} from 'bun:test'
import {z} from 'zod'
import Joi from 'joi'
import {AbstractEntity,EntityDcr,PredicateDcr,SemanticPackage,SqliteStore} from '../src/index.js'

class Member extends AbstractEntity {}
test('Zod fields transform, default, reject invalid input, and preserve Joi on existing schemas',async()=>{
    const store=new SqliteStore()
    try{
        const member=new EntityDcr(Member,{name:z.string().trim().min(1),score:z.coerce.number().min(0).default(0),legacy:Joi.string().default('kept')})
        const relation=new PredicateDcr('knows',[],undefined,{weight:z.coerce.number().min(0).max(1).default(.5)})
        const sp=new SemanticPackage('validation',{entityDcrs:[member],predicateDcrs:[relation]},store)
        await expect(sp.createEntity(member,{})).rejects.toThrow()
        const a=await sp.createEntity(member,{name:' Avi ',score:'5'})
        const b=await sp.createEntity(member,{name:'Michal'})
        expect(await a.getFields('name','score','legacy')).toEqual({name:'Avi',score:5,legacy:'kept'})
        expect(await b.getFields('name','score','legacy')).toEqual({name:'Michal',score:0,legacy:'kept'})
        const p=await sp.createPredicate(a,relation,b,{weight:'0.8'})
        expect(p.payload).toEqual({weight:.8})
        await expect(sp.createPredicate(b,relation,a,{weight:2})).rejects.toThrow()
        await expect(p.change({payload:{weight:2}})).rejects.toThrow()
        expect((await sp.predicateById(p.id))?.payload).toEqual({weight:.8})
        await p.change({payload:{weight:'0.9'}})
        expect((await sp.predicateById(p.id))?.payload).toEqual({weight:.9})
    }finally{await store.close()}
})
