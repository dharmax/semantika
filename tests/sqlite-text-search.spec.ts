/**
 * Responsibility: Witness actual per-entity SQLite FTS5 search, relevance, filters and durable synchronization.
 * Scope: Synthetic literary records in isolated Bun SQLite, plus native transaction rollback and restart.
 */
import * as joi from "joi";
import {expect,test} from "bun:test";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {AbstractEntity,EntityDcr,SemanticPackage,SqliteStore} from "../src/index.js";

const template={title:joi.string().required(),body:joi.string().required(),language:joi.string().required(),status:joi.string().required()};
class Article extends AbstractEntity { static readonly dcr=new EntityDcr(Article,template); }
class Other extends AbstractEntity { static readonly dcr=new EntityDcr(Other,template); }
const model={entityDcrs:[Article.dcr,Other.dcr],predicateDcrs:[]};
const opts={weights:{title:8,body:1},default_language:"none",language_override:"_textSearchLanguage"};

test("an editorial caller searches one exact entity type files, titles and phrases with Hebrew and stable filtered paging",async()=>{
    const dir=mkdtempSync(join(tmpdir(),"semantika-fts-")),path=join(dir,"disposable.db");
    let store=new SqliteStore(path);
    try {
        let sp=new SemanticPackage("sqlite_search",model,store);
        let c=await sp.collectionForEntityType(Article.dcr);
        const other=await sp.collectionForEntityType(Other.dcr);
        const create=(dcr:EntityDcr,title:string,body:string,language="en",status="public")=>sp.createEntity(dcr,{title,body,language,status});
        // Existing rows must get indexed once when the application explicitly configures full text.
        const title=await create(Article.dcr,"moon","evening glow");
        const inBody=await create(Article.dcr,"evening glow","moon");
        const sunset=await create(Article.dcr,"evening light","moon sunset");
        await create(Article.dcr,"moon","private report","en","private");
        const hebrew=await create(Article.dcr,"ערב","אור ירח","he");
        await create(Article.dcr,"זריחה","באור","he");
        const foreign=await create(Other.dcr,"moon","moon");
        await expect(c.searchText({query:"moon"})).rejects.toThrow("explicit text index");
        await c.ensureIndex({title:"text",body:"text"},opts);
        await other.ensureIndex({title:"text",body:"text"},opts);
        const search=(query:string,from=0,count=1)=>c.searchText({query,filter:{status:"public"},from,count,language:"none"});
        const page=await search("moon");
        expect(page.totalFiltered).toBe(3);
        expect(page.items.map(x=>x.id)).toEqual([title.id]);
        expect(Number.isFinite(page.items[0]!.score)).toBe(true);
        expect(page.items[0]!.score).toBeGreaterThan(0);
        const next=await search("moon",1,2);
        expect(next.totalFiltered).toBe(3);
        expect(new Set(next.items.map(x=>x.id))).toEqual(new Set([inBody.id,sunset.id]));
        expect(next.items.every(x=>x.score<page.items[0]!.score)).toBe(true);
        expect(next).toEqual(await search("moon",1,2));
        expect(await search("moon",3)).toEqual({items:[],totalFiltered:3});
        expect((await search('"moon sunset"')).items.map(x=>x.id)).toEqual([sunset.id]);
        expect((await search('"sunset moon"')).totalFiltered).toBe(0);
        expect((await search("moon sunset")).totalFiltered).toBe(3);
        expect((await search("אור")).items.map(x=>x.id)).toEqual([hebrew.id]);
        expect((await search('"אור ירח"')).items.map(x=>x.id)).toEqual([hebrew.id]);
        expect((await search("אור*")).items.map(x=>x.id)).toEqual([hebrew.id]); // no raw wildcard
        expect((await other.searchText({query:"moon"})).items.map(x=>x.id)).toEqual([foreign.id]);
        expect((await c.searchText({query:"moon",filter:{$or:[{status:"public",language:{$in:["en"]}},{status:"private"}]}})).totalFiltered).toBe(4);
        await expect(c.searchText({query:"moon",filter:{"status') OR 1=1 --":"public"}})).rejects.toThrow("filter");
        await expect(c.searchText({query:"moon",filter:{status:{$ne:"private"}}})).rejects.toThrow("filter");
        await expect(c.searchText({query:'"moon'})).rejects.toThrow("phrase");
        await expect(c.searchText({query:"moon",count:0})).rejects.toThrow("Text search");
        await expect(c.searchText({query:"moon",language:"english"})).rejects.toThrow("language");
        expect(await search(".*")).toEqual({items:[],totalFiltered:0});
        expect((await search("moon")).totalFiltered).toBe(3);
        await c.updateDocumentUnsafe(inBody.id,{body:"stars"});
        expect((await search("moon")).totalFiltered).toBe(2);
        const newly=await create(Article.dcr,"night","moon");
        expect((await search("moon")).totalFiltered).toBe(3);
        await title.erase();
        expect((await search("moon",0,10)).items.map(x=>x.id).sort()).toEqual([sunset.id,newly.id].sort());
        store.db.exec("VACUUM");
        expect((await search("moon",0,10)).items.map(x=>x.id).sort()).toEqual([sunset.id,newly.id].sort());
        await c.ensureIndex({body:"text",title:"text"},opts);
        expect(()=>c.ensureIndex({title:"text"},{})).toThrow("different");
        await store.close();store=new SqliteStore(path);
        sp=new SemanticPackage("sqlite_search",model,store);c=await sp.collectionForEntityType(Article.dcr);
        expect((await search("moon",0,10)).items.map(x=>x.id).sort()).toEqual([sunset.id,newly.id].sort());
        await c.updateDocumentUnsafe(newly.id,{body:"clouds"});
        expect((await search("moon")).items.map(x=>x.id)).toEqual([sunset.id]);
        await store.purgeDatabase();
        expect(store.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()).toEqual([]);
    } finally {await store.close();rmSync(dir,{recursive:true,force:true});}
});

test("a native batch atomically updates or rolls back the text index, and only explicitly indexed string fields enter search",async()=>{
    const store=new SqliteStore(":memory:");
    try {
        await store.getPhysicalCollection("notes");
        const c=store.makeBasicCollection("notes");
        await c.append({_id:"A",title:"moon",other:"hiddenmarker",status:"public",_tags:["night","nature"]});
        await c.append({_id:"B",title:"moon",status:"private",_tags:["night"]});
        await c.append({_id:"C",title:{secret:"hiddenmarker"},other:"hiddenmarker"});
        await c.ensureIndex({title:"text"});
        const search=(query:string)=>c.searchText!({query});
        expect(await search("hiddenmarker")).toEqual({items:[],totalFiltered:0});
        expect((await c.searchText!({query:"moon",filter:{tags:{$all:["night","nature"]}}})).items.map(x=>x.id)).toEqual(["A"]);
        expect((await c.searchText!({query:"moon",filter:{status:{$in:["public"]}}})).items.map(x=>x.id)).toEqual(["A"]);
        expect(()=>store.applyBatch([
            {collectionName:"notes",id:"A",expectedVersion:1,record:{title:"sun"}},
            {collectionName:"notes",id:"B",expectedVersion:99,record:{title:"stars"}}
        ])).toThrow("Stale batch revision");
        expect((await search("moon")).totalFiltered).toBe(2);
        expect((await search("sun")).totalFiltered).toBe(0);
        store.applyBatch([
            {collectionName:"notes",id:"A",expectedVersion:1,record:{title:"sun"}},
            {collectionName:"notes",id:"B",expectedVersion:1,record:null},
            {collectionName:"notes",id:"D",expectedVersion:null,record:{title:"moon"}}
        ]);
        expect((await search("moon")).items.map(x=>x.id)).toEqual(["D"]);
        expect((await search("sun")).items.map(x=>x.id)).toEqual(["A"]);
        await c.deleteByQuery({title:"sun"});
        expect((await search("sun")).totalFiltered).toBe(0);
        await c.updateDocument("D",{title:"אור"},1);
        expect((await search("moon")).totalFiltered).toBe(0);
        expect((await search("אור")).items.map(x=>x.id)).toEqual(["D"]);
        expect(()=>c.ensureIndex({"title') --":"text"})).toThrow("text index");
        expect(()=>c.ensureIndex({title:"text",status:1})).toThrow("text index");
        expect(()=>c.ensureIndex({title:"text"},{weights:{title:0}})).toThrow("text index");
        expect(()=>c.ensureIndex({title:"text"},{default_language:"english"})).toThrow("text index");
        await expect(c.searchText!({query:"אור",maxTimeMS:10})).rejects.toThrow("maxTimeMS");
        expect((await search("אור")).totalFiltered).toBe(1);
    } finally {await store.close();}
});
