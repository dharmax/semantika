/**
 * Responsibility: Capture an explicitly admitted real-package topology and clone only compatible semantic schema.
 * Scope: Ephemeral read composition; no registry lookup, physical collections, record copies or permissions.
 */
import type {SemanticPackage} from './semantic-package.js'
import {EntityDcr,PredicateDcr} from './descriptors.js'
import type {IRawOntology} from './raw-ontology.js'
import type {AbstractStorage} from './storage/index.js'
import {ID_SEPARATOR} from './utils/constants.js'

const fail=(message:string):never=>{throw new RangeError('Invalid semantic package composition: '+message)}
const plain=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(x))
/** Opaque validator/function objects only agree by identity; no introspection or execution. */
function equal(a:unknown,b:unknown,depth=0):boolean{
    if(depth>32)return false
    if(Object.is(a,b))return true
    if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((x,i)=>equal(x,b[i],depth+1))
    if(!plain(a)||!plain(b))return false
    const ak=Object.keys(a).sort(),bk=Object.keys(b).sort()
    return ak.length===bk.length&&ak.every((k,i)=>k===bk[i]&&equal(a[k],b[k],depth+1))
}
function copyDeclaration<T>(value:T,depth=0):T{
    if(depth>32)return fail('cyclic or excessively deep declaration')
    if(Array.isArray(value))return value.map(item=>copyDeclaration(item,depth+1)) as T
    if(plain(value))return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,copyDeclaration(v,depth+1)])) as T
    return value // opaque validators/functions shared by identity, never inspected or run by composition
}
function sameParents(a:{parents:{name:string}[]},b:{parents:{name:string}[]}){
    return equal(a.parents.map(p=>p.name).sort(),b.parents.map(p=>p.name).sort())
}
function cloneOntology(packages:readonly SemanticPackage[],writableName?:string):IRawOntology{
    const entities=new Map<string,EntityDcr>(),predicates=new Map<string,PredicateDcr>()
    for(const p of packages){
        for(const d of p.ontology.allEntityDcrs){
            const prior=entities.get(d.name)
            if(prior&&(!sameParents(prior,d)||!equal(prior.template,d.template)||!equal(prior.meaning,d.meaning)||
                writableName!==undefined&&(prior.clazz!==d.clazz||prior.initializer!==d.initializer)))
                fail('incompatible entity descriptor '+d.name)
            if(!prior)entities.set(d.name,d)
        }
        for(const d of p.ontology.allPredicateDcrs){
            const prior=predicates.get(d.name)
            if(prior&&(!sameParents(prior,d)||!equal(prior.payload,d.payload)||!equal(prior.rules,d.rules)||!equal(prior.meaning,d.meaning)||
                writableName!==undefined&&!equal(prior.keys,d.keys)))
                fail('incompatible predicate descriptor '+d.name)
            if(!prior)predicates.set(d.name,d)
        }
    }
    const ec=new Map([...entities].map(([name,d])=>{
        const clone=new EntityDcr(d.clazz,copyDeclaration(d.template),name,d.meaning)
        if(writableName!==undefined){clone.initializer=d.initializer;clone.collectionName=d.collectionName}
        return [name,clone] as const
    }))
    const pc=new Map([...predicates].map(([name,d])=>{
        const clone=new PredicateDcr(name,[],writableName===undefined?undefined:copyDeclaration(d.keys),copyDeclaration(d.payload),
            copyDeclaration(d.rules),d.meaning)
        // A custom inherited collection name is not allowed to target the origin's collection.
        if(writableName!==undefined&&d.collectionName)clone.collectionName=writableName+ID_SEPARATOR+d.collectionName
        return [name,clone] as const
    }))
    for(const [name,d] of entities)ec.get(name)!.parents.push(...d.parents.map(p=>ec.get(p.name)??fail('missing entity parent')))
    for(const [name,d] of predicates)pc.get(name)!.parents.push(...d.parents.map(p=>pc.get(p.name)??fail('missing predicate parent')))
    return {entityDcrs:[...ec.values()],predicateDcrs:[...pc.values()]}
}
/** Actual parent instances must all be explicitly admitted; ancestry by itself never grants access. */
export class PackageComposition {
    readonly ontology:IRawOntology
    readonly origins:ReadonlyMap<string,SemanticPackage>
    private readonly snapshots=new Map<SemanticPackage,readonly SemanticPackage[]>()
    constructor(name:string,admitted:readonly SemanticPackage[]){
        if(!admitted.length||new Set(admitted).size!==admitted.length)fail('empty or repeated direct admissions')
        const byName=new Map<string,SemanticPackage>()
        for(const p of admitted){
            if(!p||p.readOnly||p.name===name||byName.has(p.name))fail('invalid or duplicate real package identity')
            byName.set(p.name,p)
        }
        const names=[...byName.keys()].sort()
        if(names.some((a,i)=>names.slice(i+1).some(b=>b.startsWith(a+ID_SEPARATOR)||a.startsWith(b+ID_SEPARATOR))))
            fail('ambiguous encoded package ID prefixes')
        const all=new Set(admitted),visiting=new Set<SemanticPackage>(),visited=new Set<SemanticPackage>()
        const visit=(p:SemanticPackage)=>{
            if(visiting.has(p))fail('parent cycle')
            if(visited.has(p))return
            if(!all.has(p))fail('parent must be explicitly admitted')
            if(new Set(p.parents).size!==p.parents.length)fail('repeated parent reference')
            visiting.add(p);this.snapshots.set(p,[...p.parents])
            p.parents.forEach(visit)
            visiting.delete(p);visited.add(p)
        }
        admitted.forEach(visit)
        this.origins=new Map(names.map(n=>[n,byName.get(n)!]))
        this.ontology=cloneOntology([...this.origins.values()])
    }
    current(){return [...this.snapshots].every(([p,parents])=>p.parents.length===parents.length&&parents.every((parent,i)=>p.parents[i]===parent))}
    async ready(){
        if(!this.current())fail('parent topology changed')
        await Promise.all([...this.origins.values()].map(p=>p.ready()))
        if(!this.current())fail('parent topology changed')
    }
    admitsId(id:string){return [...this.origins.keys()].some(name=>id.startsWith(name+ID_SEPARATOR))}
    owner(origin:string|undefined,id:string){
        const p=origin?this.origins.get(origin):undefined
        return p&&id.startsWith(p.name+ID_SEPARATOR)?p:undefined
    }
    tagName(name:string){
        const names=new Set([...this.origins.values()].flatMap(p=>{const t=p.tags.get(name);return t?[t.name]:[]}))
        if(names.size>1)fail('ambiguous tag alias')
        return [...names][0]
    }
    tagsByOrigin(){return Object.fromEntries([...this.origins].map(([name,p])=>[name,p.tags.toJSON()]))}
}

/** Build a writable child's local declarations plus cloned inherited types, never the parents' live records. */
export function inheritWritableOntology(name:string,local:IRawOntology,parents:readonly SemanticPackage[],storage:AbstractStorage){
    if(new Set(parents).size!==parents.length)fail('repeated direct admissions')
    const closure=new Set<SemanticPackage>()
    function gather(p:SemanticPackage){
        if(closure.has(p))return
        closure.add(p);p.parents.forEach(gather)
    }
    parents.forEach(gather)
    const topology=new PackageComposition(name,[...closure])
    const origins=[...topology.origins.values()]
    if(origins.some(p=>p.name.startsWith(name+ID_SEPARATOR)||name.startsWith(p.name+ID_SEPARATOR)))
        fail('ambiguous child and parent encoded ID prefixes')
    const inherited=cloneOntology(origins,name)
    const entities=new Map(inherited.entityDcrs.map(d=>[d.name,d]))
    const predicates=new Map(inherited.predicateDcrs.map(d=>[d.name,d]))
    const originalEntities=new Set(origins.flatMap(p=>p.ontology.allEntityDcrs))
    const originalPredicates=new Set(origins.flatMap(p=>p.ontology.allPredicateDcrs))
    const localEntities=new Map<string,EntityDcr>(),localPredicates=new Map<string,PredicateDcr>()
    // A local declaration may mention an actual admitted parent descriptor, never
    // an unrelated instance that happens to share its registered textual name.
    for(const d of local.entityDcrs){
        if(originalEntities.has(d))continue
        if(d.semanticPackage||localEntities.has(d.name))fail('unowned or repeated local entity descriptor '+d.name)
        localEntities.set(d.name,d)
    }
    const knownPredicates=new Set<PredicateDcr>()
    const collect=(d:PredicateDcr)=>{
        if(originalPredicates.has(d)||knownPredicates.has(d))return
        knownPredicates.add(d)
        if(d.semanticPackage||localPredicates.has(d.name))fail('unowned or repeated local predicate descriptor '+d.name)
        localPredicates.set(d.name,d)
        d.parents.forEach(collect);d.children.forEach(collect)
    }
    local.predicateDcrs.forEach(collect)
    for(const [key,d] of localEntities){
        const prior=entities.get(key)
        if(prior&&(!sameParents(prior,d)||!equal(prior.template,d.template)||!equal(prior.meaning,d.meaning)||
            prior.clazz!==d.clazz||prior.initializer!==d.initializer))fail('incompatible local entity descriptor '+key)
        entities.set(key,d)
    }
    // A child's new subtype may extend an inherited predicate; it may not
    // retroactively add a new parent to an inherited type through children.
    for(const d of localPredicates.values())for(const child of d.children){
        const prior=predicates.get(child.name)
        if(prior&&!prior.parents.some(p=>p.name===d.name))fail('cannot redefine inherited predicate ancestry '+child.name)
    }
    for(const [key,d] of localPredicates){
        const prior=predicates.get(key)
        if(prior&&(!sameParents(prior,d)||!equal(prior.payload,d.payload)||!equal(prior.rules,d.rules)||
            !equal(prior.meaning,d.meaning)||!equal(prior.keys,d.keys)))fail('incompatible local predicate descriptor '+key)
        predicates.set(key,d)
    }
    // Legacy predicate collection names can be absolute. Check all final type
    // and taxonomy collection names, including prefixed inherited and default names,
    // before binding any descriptors to a child sharing an admitted parent's store.
    function collections(pkg:string,es:Iterable<EntityDcr>,ps:Iterable<PredicateDcr>){
        return [pkg+ID_SEPARATOR+'_TagRecords',
            ...[...es].map(d=>pkg+ID_SEPARATOR+(d.collectionName||d.name)),
            ...[...ps].map(d=>d.collectionName||pkg+ID_SEPARATOR+'_Predicates')]
    }
    const parentCollections=new Set(origins.filter(p=>p.storage===storage).flatMap(p=>
        collections(p.name,p.ontology.allEntityDcrs,p.ontology.allPredicateDcrs)))
    for(const collection of collections(name,entities.values(),predicates.values()))
        if(parentCollections.has(collection))fail('child collection overlaps parent '+collection)
    const allowedEntity=new Set([...originalEntities,...inherited.entityDcrs,...localEntities.values()])
    const allowedPredicate=new Set([...originalPredicates,...inherited.predicateDcrs,...localPredicates.values()])
    const entityParent=(d:EntityDcr)=>allowedEntity.has(d)&&entities.get(d.name)||fail('unadmitted entity parent '+d.name)
    const predicatePart=(d:PredicateDcr)=>allowedPredicate.has(d)&&predicates.get(d.name)||fail('unadmitted predicate part '+d.name)
    // Stage rewiring before changing any local declarations; inherited references
    // are mapped to the child's clone, and no origin object enters these arrays.
    const entityEdges=[...entities.values()].map(d=>({d,parents:d.parents.map(entityParent)}))
    const predicateEdges=[...predicates.values()].map(d=>({d,parents:d.parents.map(predicatePart),children:d.children.map(predicatePart)}))
    for(const {d,parents} of entityEdges)d.parents.splice(0,d.parents.length,...parents)
    for(const {d,parents,children} of predicateEdges){
        d.parents.splice(0,d.parents.length,...parents)
        d.children.splice(0,d.children.length,...children)
    }
    return {topology,ontology:{entityDcrs:[...entities.values()],predicateDcrs:[...predicates.values()]},
        entities:new Map([...originalEntities].map(d=>[d,entities.get(d.name)!])),
        predicates:new Map([...originalPredicates].map(d=>[d,predicates.get(d.name)!]))}
}

// Internal actual-instance context only; no global package registry and no public writable handle.
const composed=new WeakMap<SemanticPackage,PackageComposition>()
export function attachComposition(sp:SemanticPackage,composition:PackageComposition){composed.set(sp,composition)}
export function compositionOf(sp:SemanticPackage){return composed.get(sp)}
