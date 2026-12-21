/**
 * Responsibility: Verify that a native reminder change and its related receipt commit together.
 * Scope: Synthetic SQLite driver regression; no timer delivery or app UI.
 */
import {expect,test} from 'bun:test'
import {Database} from 'bun:sqlite'
import {AbstractEntity,EntityDcr,SemanticPackage,SqliteStore} from '../src'

test('a user’s rescheduled reminder and its receipt roll back together on storage failure',async()=>{
    const db=new Database(':memory:')
    const storage=new SqliteStore(db)
    const descriptor=new EntityDcr(AbstractEntity,{title:'',nextAt:0,status:'open'},'Reminder')
    const sp=new SemanticPackage('reminder-test',{entityDcrs:[descriptor],predicateDcrs:[]},storage)
    try{
        const reminders=await sp.collectionForEntityType(descriptor)
        await storage.getPhysicalCollection(reminders.name)
        db.exec("CREATE TABLE outgoing (receipt TEXT NOT NULL); INSERT INTO outgoing VALUES ('legacy')")
        const id=reminders.createId()
        storage.applyBatch([{collectionName:reminders.name,id,expectedVersion:null,record:{
            title:'Resume draft',nextAt:60_000,status:'open'}}])
        const revised={collectionName:reminders.name,id,expectedVersion:1,record:{
            title:'Resume draft',nextAt:120_000,status:'open'}}
        expect(typeof storage.applyBatchWith).toBe('function')
        expect(typeof storage.readCollection).toBe('function')
        let reached=false
        let failure:string|undefined
        try{storage.applyBatchWith([revised],()=>{
            reached=true
            db.run("UPDATE outgoing SET receipt='new'")
            throw Error('Simulated receipt failure')
        })}catch(error){failure=(error as Error).message}
        expect(reached).toBe(true)
        expect(failure).toBe('Simulated receipt failure')
        expect(db.query('SELECT receipt FROM outgoing').get()).toEqual({receipt:'legacy'})
        expect(storage.readCollection(reminders.name,{status:'open',nextAt:60_000})).toEqual([expect.objectContaining({_id:id,_version:1})])
        expect(storage.readCollection(reminders.name,{nextAt:120_000})).toEqual([])
        expect(storage.applyBatchWith([revised],()=>{
            db.run("UPDATE outgoing SET receipt='snoozed'")
            return undefined
        })).toEqual([expect.objectContaining({_id:id,_version:2})])
        expect(db.query('SELECT receipt FROM outgoing').get()).toEqual({receipt:'snoozed'})
        expect(await reminders.findById(id)).toMatchObject({nextAt:120_000,_version:2})
        const current={...revised,expectedVersion:2,record:{...revised.record,nextAt:180_000}}
        let wrongCallback=false
        expect(()=>storage.applyBatchWith([current],(async()=>{
            wrongCallback=true
        }) as unknown as ()=>undefined)).toThrow('synchronous callback')
        expect(wrongCallback).toBe(false)
        let promiseCallback=false
        expect(()=>storage.applyBatchWith([current],(()=>{
            promiseCallback=true
            db.run("UPDATE outgoing SET receipt='must roll back'")
            return Promise.resolve()
        }) as unknown as ()=>undefined)).toThrow('return undefined')
        expect(promiseCallback).toBe(true)
        expect(db.query('SELECT receipt FROM outgoing').get()).toEqual({receipt:'snoozed'})
        expect(storage.readCollection(reminders.name,{nextAt:120_000})).toEqual([expect.objectContaining({_id:id,_version:2})])
        const criteria=Object.assign(Object.create({$or:[{status:'not open'}]}),{status:'open'})
        expect(storage.readCollection(reminders.name,criteria)).toHaveLength(1)
        expect(()=>storage.readCollection(reminders.name,{$or:'open'})).toThrow('exact-match criteria')
        expect(()=>storage.readCollection('uninitialized')).toThrow('no such table')
        expect(db.query("SELECT name FROM sqlite_master WHERE name='uninitialized'").get()).toBeNull()
        let attempted=false
        expect(()=>storage.applyBatchWith([revised],()=>{attempted=true;return undefined})).toThrow('Stale batch revision')
        expect(attempted).toBe(false)
    }finally{db.close()}
})
