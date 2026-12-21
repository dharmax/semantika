/**
 * Responsibility: Verify entity reads remain attached to the storage package that produced them.
 * Scope: Two SQLite databases with the same namespace, including live updates after both open.
 */
import {expect,test} from 'bun:test'
import {AbstractEntity,EntityDcr,RawOntology,SemanticPackage,SqliteStore} from '../src/index.js'

test('two installations with the same namespace can read and update independently',async()=>{
    const leftStore=new SqliteStore(':memory:'),rightStore=new SqliteStore(':memory:')
    await leftStore.connect();await rightStore.connect()
    try {
        const leftType=new EntityDcr(AbstractEntity,{name:''},'Note')
        const rightType=new EntityDcr(AbstractEntity,{name:''},'Note')
        const left=await new SemanticPackage('local',new RawOntology([leftType],[]),leftStore).ready()
        const leftNote=await left.createEntity(leftType,{name:'First installation'})
        const right=await new SemanticPackage('local',new RawOntology([rightType],[]),rightStore).ready()
        const rightNote=await right.createEntity(rightType,{name:'Second installation'})
        const collection=await left.collectionForEntityType(leftType)
        const loaded=await collection.findById<AbstractEntity>(leftNote.id)
        expect(loaded.semanticPackage===left).toBe(true)
        expect((await collection.findSome<AbstractEntity>({})).map(note=>note.semanticPackage===left)).toEqual([true])
        await loaded.update({name:'Corrected first note'})
        expect(await (await left.loadEntityById<AbstractEntity>(leftNote.id)).getField('name')).toBe('Corrected first note')
        expect(await (await right.loadEntityById<AbstractEntity>(rightNote.id)).getField('name')).toBe('Second installation')
    } finally {await leftStore.close();await rightStore.close()}
})
