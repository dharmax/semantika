/**
 * Responsibility: Capture an explicitly admitted real-package topology and clone only compatible semantic schema.
 * Scope: Ephemeral read composition; no registry lookup, physical collections, record copies or permissions.
 */
import type {SemanticPackage} from './semantic-package.js'
import {EntityDcr,PredicateDcr} from './descriptors.js'
import type {IRawOntology} from './raw-ontology.js'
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
function cloneOntology(packages:readonly SemanticPackage[]):IRawOntology{
    const entities=new Map<string,EntityDcr>(),predicates=new Map<string,PredicateDcr>()
    for(const p of packages){
        for(const d of p.ontology.allEntityDcrs){
            const prior=entities.get(d.name)
            if(prior&&(!sameParents(prior,d)||!equal(prior.template,d.template)||!equal(prior.meaning,d.meaning)))
                fail('incompatible entity descriptor '+d.name)
            if(!prior)entities.set(d.name,d)
        }
        for(const d of p.ontology.allPredicateDcrs){
            const prior=predicates.get(d.name)
            if(prior&&(!sameParents(prior,d)||!equal(prior.payload,d.payload)||!equal(prior.rules,d.rules)||!equal(prior.meaning,d.meaning)))
                fail('incompatible predicate descriptor '+d.name)
            if(!prior)predicates.set(d.name,d)
        }
    }
    const ec=new Map([...entities].map(([name,d])=>[name,new EntityDcr(d.clazz,copyDeclaration(d.template),name,d.meaning)]))
    const pc=new Map([...predicates].map(([name,d])=>[name,new PredicateDcr(name,[],undefined,copyDeclaration(d.payload),
        copyDeclaration(d.rules),d.meaning)]))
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
// Internal actual-instance context only; no global package registry and no public writable handle.
const composed=new WeakMap<SemanticPackage,PackageComposition>()
export function attachComposition(sp:SemanticPackage,composition:PackageComposition){composed.set(sp,composition)}
export function compositionOf(sp:SemanticPackage){return composed.get(sp)}
