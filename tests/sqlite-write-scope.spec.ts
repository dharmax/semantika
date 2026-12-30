/** Responsibility: Witness composed native graph and related source-pointer writes under one SQLite writer lock. Scope: Real disposable SQLite connections, no hosted application or other backend claim. */
import {expect,test} from 'bun:test'
import {Database} from 'bun:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SqliteStore} from '../src'

test('explicit graph write scope composes batches on one connection, rolls back savepoints and the whole source pointer',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'semantika-write-scope-')),path=join(dir,'scope.sqlite'),db=new Database(path),other=new Database(path)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=0;')
    other.exec('PRAGMA busy_timeout=0;')
    const store=new SqliteStore(db),anotherWrapper=new SqliteStore(db),competing=new SqliteStore(other)
    try{
        await store.getPhysicalCollection('source')
        db.exec("CREATE TABLE pointer (id TEXT PRIMARY KEY, val TEXT); INSERT INTO pointer VALUES ('calendar','old');")
        const initial={collectionName:'source',id:'first',expectedVersion:null,record:{text:'old'}}
        store.applyBatch([initial])
        const revision={...initial,expectedVersion:1,record:{text:'new'}}
        expect(()=>db.transaction(()=>store.applyBatch([revision])).immediate()).toThrow('independent native SQLite transaction')
        expect(()=>db.transaction(()=>store.withWriteTransaction(()=>undefined)).immediate()).toThrow('independent native SQLite transaction')
        expect(()=>store.withWriteTransaction(()=>{
            store.applyBatchWith([revision],()=>{db.run("UPDATE pointer SET val='new'");return undefined})
            expect(anotherWrapper.readCollection('source',{text:'new'})).toHaveLength(1)
            // Another wrapper on the exact same connection joins the explicit transaction.
            // A stale native revision fails its own savepoint; the caller may safely continue.
            expect(()=>anotherWrapper.applyBatchWith([{...revision,expectedVersion:1}],()=>{
                db.run("UPDATE pointer SET val='stale'");return undefined
            })).toThrow('Stale batch revision')
            expect(db.query('SELECT val FROM pointer').get()).toEqual({val:'new'})
            const inserted={collectionName:'source',id:'derived',expectedVersion:null,record:{text:'derived'}}
            // Related application failure after a successful native write rolls back only this batch.
            expect(()=>anotherWrapper.applyBatchWith([inserted],()=>{
                db.run("UPDATE pointer SET val='failed'");throw Error('related insert failure')
            })).toThrow('related insert failure')
            expect(store.readCollection('source',{text:'derived'})).toEqual([])
            expect(db.query('SELECT val FROM pointer').get()).toEqual({val:'new'})
            // The raw driver savepoint composes inside the exact store-owned write scope too.
            expect(()=>db.transaction(()=>{db.run("UPDATE pointer SET val='inner'");throw Error('inner abort')}).immediate()).toThrow('inner abort')
            expect(db.query('SELECT val FROM pointer').get()).toEqual({val:'new'})
            expect(()=>competing.applyBatch([{...revision,expectedVersion:1,record:{text:'competing'}}])).toThrow('database is locked')
            expect(competing.readCollection('source',{text:'old'})).toHaveLength(1)
            anotherWrapper.withWriteTransaction(()=>{anotherWrapper.applyBatch([inserted]);db.run("UPDATE pointer SET val='derived'")})
            throw Error('outer failure after native rows and pointer')
        })).toThrow('outer failure')
        expect(store.readCollection('source')).toEqual([expect.objectContaining({_id:'first',_version:1,text:'old'})])
        expect(db.query('SELECT val FROM pointer').get()).toEqual({val:'old'})
        const returned=store.withWriteTransaction(()=>{
            store.applyBatch([revision])
            anotherWrapper.applyBatchWith([{collectionName:'source',id:'derived',expectedVersion:null,record:{text:'derived'}}],()=>{
                db.run("UPDATE pointer SET val='derived'");return undefined
            })
            return 'committed'
        })
        expect(returned).toBe('committed')
        expect(competing.readCollection('source',{text:'new'})).toEqual([expect.objectContaining({_id:'first',_version:2})])
        expect(competing.readCollection('source',{text:'derived'})).toHaveLength(1)
        expect(other.query('SELECT val FROM pointer').get()).toEqual({val:'derived'})
        expect(()=>store.withWriteTransaction(async()=>{db.run("UPDATE pointer SET val='async'")})).toThrow('synchronous callback')
        expect(()=>store.withWriteTransaction(()=>{db.run("UPDATE pointer SET val='thenable'");return Promise.resolve()})).toThrow('synchronous callback')
        expect(db.query('SELECT val FROM pointer').get()).toEqual({val:'derived'})
        // A trigger that destroys the whole transaction poisons the scope: nested batch cannot
        // accidentally open a fresh independent transaction even when a host catches the error.
        db.exec("CREATE TRIGGER abort_all BEFORE INSERT ON source WHEN NEW._id='rollback' BEGIN SELECT RAISE(ROLLBACK,'whole rollback'); END")
        expect(()=>store.withWriteTransaction(()=>{
            db.run("UPDATE pointer SET val='must disappear'")
            expect(()=>anotherWrapper.applyBatch([{collectionName:'source',id:'rollback',expectedVersion:null,record:{text:'rollback'}}])).toThrow('whole rollback')
            expect(()=>anotherWrapper.applyBatch([{collectionName:'source',id:'after-loss',expectedVersion:null,record:{text:'after'}}])).toThrow('write transaction lost')
        })).toThrow('write transaction lost')
        expect(store.readCollection('source',{text:'after'})).toEqual([])
        expect(db.query('SELECT val FROM pointer').get()).toEqual({val:'derived'})
    }finally{other.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
