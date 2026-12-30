/** Responsibility: Exercise optional schema meaning through real descriptors and public ontology export. Scope: Synthetic package metadata, no schema inference. */
import {test,expect} from 'bun:test'
import {AbstractEntity,EntityDcr,PredicateDcr,SemanticPackage,RawOntology,SqliteStore,type EntityMeaning} from '../src/index.js'

const entity=(name:string,template:Record<string,unknown>={},meaning?:EntityMeaning)=>new EntityDcr(AbstractEntity,template,name,meaning)
const packageOf=(name:string,db:SqliteStore,entities:EntityDcr[],predicates:PredicateDcr[]=[],parents:SemanticPackage[]=[])=>new SemanticPackage(name,new RawOntology(entities,predicates),db,parents)
const json=<T>(value:T):T=>JSON.parse(JSON.stringify(value))

test('an existing schema author gets the identical JSON shape when meaning is omitted',async()=>{
    const db=new SqliteStore(':memory:');await db.connect()
    try{
        const person=entity('Person',{name:''}),p=new PredicateDcr('knows',[],undefined,{since:0})
        const sp=await packageOf('meaning-legacy',db,[person],[p]).ready()
        expect(person.toJSON()).toEqual({name:'Person',collectionName:'Person',fields:['name'],parents:[]})
        expect(p.toJSON()).toEqual({name:'knows',collectionName:undefined,children:[],parents:[],keys:undefined,payloadFields:['since']})
        expect(json(sp.ontology.exportSchema())).toEqual({semanticPackage:'meaning-legacy',entities:{Person:{name:'Person',collectionName:'Person',fields:['name'],parents:[],ancestors:[]}},
            predicates:{knows:{name:'knows',children:[],parents:[],payloadFields:['since'],ancestors:[]}},tags:{}})
        expect(entity('Empty',{},{}).toJSON()).not.toHaveProperty('meaning')
    } finally {await db.close()}
})

test('a researcher exports inherited multilingual ontology meaning without reading stored records or changing graph inference',async()=>{
    const db=new SqliteStore(':memory:');await db.connect()
    try{
        const raw={locales:{en:{label:'Person',aliases:['individual']},he:{label:'אדם',description:'אדם ממשי'}},scope:'Actual individuals, not organizations',
            examples:['A researcher'],antiExamples:['A laboratory'],fields:{name:{locales:{en:{label:'Full name'}}},since:{unit:'milliseconds',timeMeaning:'Source observation time'}}}
        const person=entity('Person',{name:'',since:0},raw)
        const researcher=entity('Researcher',{area:''},{locales:{en:{label:'Researcher'}},fields:{name:{locales:{he:{label:'שם מלא'}}},area:{scope:'Area of research'}}})
        researcher.parents.push(person)
        const report=entity('Report',{title:''})
        const specific=new PredicateDcr('authored-report',[],undefined,{when:0},undefined,{direction:{forward:{en:'authored'},symmetric:false},
            payload:{when:{timeMeaning:'When written'},weight:{unit:'percent'}}})
        const relation=new PredicateDcr('related',[specific],undefined,{weight:100},{sourceTypes:['Person'],targetTypes:['Report']},{
            locales:{en:{label:'Related'}},payload:{weight:{scope:'Weight of evidence',unit:'ratio'}},
            direction:{forward:{he:'קשור אל'},inverse:{en:'related from',he:'קשור מאת'},symmetric:true,transitive:true}})
        const sp=await packageOf('meaning-study',db,[person,researcher,report],[relation]).ready()
        raw.locales.en.label='Changed outside declaration'
        raw.locales.en.aliases.push('mutable')
        const subject=await sp.createEntity(researcher,{name:'private fixture record',area:'botany'})
        const work=await sp.createEntity(report,{title:'private fixture work'})
        await sp.createPredicate(subject,specific,work,{when:123,weight:2})
        await expect(sp.createPredicate(work,relation,subject,{weight:1})).rejects.toThrow()
        expect(await sp.predicatesBetween(work,subject,false,'related')).toHaveLength(0)
        // Prove the export only uses schema and already-ready taxonomy, not even a physical collection lookup.
        const read=db.getPhysicalCollection;db.getPhysicalCollection=async()=>{throw Error('unexpected data read')}
        let schema
        try{schema=sp.ontology.exportSchema()}finally{db.getPhysicalCollection=read}
        expect(schema.entities.Researcher.fields).toEqual(['name','since','area'])
        expect(json(schema.entities.Researcher.meaning)).toEqual({
            locales:{en:{label:'Researcher',aliases:['individual']},he:{label:'אדם',description:'אדם ממשי'}},
            scope:'Actual individuals, not organizations',examples:['A researcher'],antiExamples:['A laboratory'],
            fields:{name:{locales:{en:{label:'Full name'},he:{label:'שם מלא'}}},since:{unit:'milliseconds',timeMeaning:'Source observation time'},area:{scope:'Area of research'}}})
        expect(json(schema.predicates['authored-report'].meaning)).toEqual({
            locales:{en:{label:'Related'}},payload:{weight:{scope:'Weight of evidence',unit:'percent'},when:{timeMeaning:'When written'}},
            direction:{forward:{en:'authored',he:'קשור אל'},inverse:{en:'related from',he:'קשור מאת'},symmetric:false,transitive:true}})
        expect(schema.predicates['authored-report'].payloadFields).toEqual(['weight','when'])
        expect(json(researcher.toJSON().meaning)).toEqual({locales:{en:{label:'Researcher'}},fields:{name:{locales:{he:{label:'שם מלא'}}},area:{scope:'Area of research'}}})
        expect(JSON.stringify(schema)).not.toContain('private fixture')
        expect(JSON.stringify(schema)).not.toContain('Changed outside declaration')
        expect(schema.entities.Report).not.toHaveProperty('meaning')
    } finally {await db.close()}
})

test('a schema author resolves ambiguous parent meanings explicitly and retains nonconflicting inherited details regardless of parent order',async()=>{
    const db=new SqliteStore(':memory:');await db.connect()
    try{
        const a=entity('A',{name:''},{locales:{en:{label:'A',aliases:['shared']}}})
        const b=entity('B',{},{locales:{en:{label:'B',aliases:['shared']},he:{label:'ב'}}});b.parents.push(a)
        const c=entity('C',{},{locales:{en:{label:'C'}}});c.parents.push(a)
        const child=entity('Child',{},{locales:{en:{label:'Child',aliases:[]}}})
        child.parents.push(b,c)
        const reversed=entity('Reversed',{},{locales:{en:{label:'Child',aliases:[]}}});reversed.parents.push(c,b)
        const parentP=new PredicateDcr('parent-P',[],undefined,{measure:0},undefined,{payload:{measure:{unit:'m'}}})
        const leftP=new PredicateDcr('left-P',[],undefined,undefined,undefined,{payload:{measure:{unit:'cm'}}})
        const rightP=new PredicateDcr('right-P',[],undefined,undefined,undefined,{payload:{measure:{unit:'mm'}}})
        const finalP=new PredicateDcr('final-P',[],undefined,undefined,undefined,{payload:{measure:{unit:'km'}}})
        parentP.children.push(leftP,rightP);leftP.children.push(finalP);rightP.children.push(finalP)
        const sp=await packageOf('meaning-override',db,[child,c,a,b,reversed],[parentP]).ready()
        expect(json(sp.ontology.exportSchema().entities.Child.meaning)).toEqual({locales:{en:{label:'Child',aliases:[]},he:{label:'ב'}}})
        expect(JSON.stringify(sp.ontology.exportSchema().entities.Reversed.meaning)).toBe(JSON.stringify(sp.ontology.exportSchema().entities.Child.meaning))
        expect(json(sp.ontology.exportSchema().predicates['final-P'].meaning)).toEqual({payload:{measure:{unit:'km'}}})
        const invalid=entity('Ambiguous');invalid.parents.push(c,b)
        expect(()=>packageOf('meaning-conflict',db,[invalid,a,b,c])).toThrow(/Conflicting inherited meaning Ambiguous.locales.en.label/)
        const p=new PredicateDcr('ambiguous-P');leftP.children.push(p);rightP.children.push(p)
        expect(()=>packageOf('meaning-p-conflict',db,[],[parentP])).toThrow(/Conflicting inherited meaning ambiguous-P.payload.measure.unit/)
        const redundant=entity('Dominant');redundant.parents.push(a,b)
        const canonical=await packageOf('meaning-dominant',db,[redundant,b,a]).ready()
        expect(canonical.ontology.exportSchema().entities.Dominant.meaning?.locales?.en?.label).toBe('B')
    } finally {await db.close()}
})

test('invalid or unrelated metadata fails closed; package and artifact namespaces remain distinct',async()=>{
    const db=new SqliteStore(':memory:');await db.connect()
    try{
        expect(()=>entity('Bad',{}, {fields:{unknown:{unit:'m'}}})).not.toThrow()
        expect(()=>packageOf('meaning-unknown',db,[entity('Bad',{}, {fields:{unknown:{unit:'m'}}})])).toThrow(/Unknown meaning field Bad.unknown/)
        const predicate=new PredicateDcr('Bad',[],undefined,undefined,undefined,{payload:{bad:{scope:'No declared payload'}}})
        expect(()=>packageOf('meaning-unknown-p',db,[],[predicate])).toThrow(/Unknown meaning field Bad.bad/)
        expect(()=>entity('Policy',{}, {prompt:'Not metadata'} as EntityMeaning)).toThrow(/Unknown meaning property/)
        expect(()=>entity('Locale',{}, {locales:{'en-us':{label:'one'},'en-US':{label:'two'}}})).toThrow(/Duplicate/)
        expect(()=>entity('Wrong',{}, {scope:123} as unknown as EntityMeaning)).toThrow(/Invalid meaning value/)
        const original=entity('Same',{constructor:null},{locales:{en:{label:'Original entity'}},fields:{constructor:{scope:'Declared field'}}})
        const sp=await packageOf('meaning-package-one',db,[original],[new PredicateDcr('Same',[],undefined,{},undefined,{scope:'Original relation'})]).ready()
        const other=entity('Same',{name:''},{locales:{he:{label:'אחר'}}})
        const derived=await packageOf('meaning-package-two',db,[other],[]).ready()
        const inherited=await packageOf('meaning-package-child',db,[],[],[sp]).ready()
        expect(()=>packageOf('meaning-conflicting-child',db,[entity('Same',{name:''},{locales:{he:{label:'אחר'}}})],[],[sp])).toThrow(/incompatible local entity descriptor/)
        expect(inherited.ontology.exportSchema().entities.Same.meaning?.fields?.constructor?.scope).toBe('Declared field')
        expect(inherited.ontology.exportSchema().predicates.Same.meaning?.scope).toBe('Original relation')
        expect(sp.ontology.exportSchema().entities.Same.meaning?.fields?.constructor?.scope).toBe('Declared field')
        expect(sp.ontology.exportSchema().predicates.Same.meaning?.scope).toBe('Original relation')
        expect(json(derived.ontology.exportSchema().entities.Same.meaning)).toEqual({locales:{he:{label:'אחר'}}})
        expect(derived.ontology.exportSchema().predicates).toEqual({})
    } finally {await db.close()}
})

test('descriptive symmetry and transitivity flags never manufacture edges',async()=>{
    const db=new SqliteStore(':memory:');await db.connect()
    try{
        const node=entity('Node')
        const link=new PredicateDcr('connection',[],undefined,undefined,undefined,{
            direction:{symmetric:true,transitive:true}})
        const sp=await packageOf('meaning-no-inference',db,[node],[link]).ready()
        const a=await sp.createEntity(node,{}),b=await sp.createEntity(node,{}),c=await sp.createEntity(node,{})
        await sp.createPredicate(a,link,b);await sp.createPredicate(b,link,c)
        expect(sp.ontology.exportSchema().predicates.connection.meaning?.direction).toEqual({symmetric:true,transitive:true})
        expect(await sp.predicatesBetween(b,a,false,'connection')).toHaveLength(0)
        expect(await sp.predicatesBetween(a,c,false,'connection')).toHaveLength(0)
        expect(await sp.predicatesBetween(a,b,false,'connection')).toHaveLength(1)
    } finally {await db.close()}
})
