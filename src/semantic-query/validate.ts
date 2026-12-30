/**
 * Responsibility: Validate a plain-data plan against the current registered semantic ontology.
 * Scope: The bounded direct/one-relation slice; no raw queries, validator introspection or side effects.
 */
import type {SemanticPackage} from '../semantic-package.js'
import type {ArtifactKind} from '../semantic-artifact.js'
import type {QueryBinding,QueryComparison,QueryTags,SemanticQueryPlan} from './types.js'
import {ID_SEPARATOR} from '../utils/constants.js'
import {compositionOf} from '../package-composition.js'
const invalid=(message:string):never=>{throw new RangeError('Invalid semantic query: '+message)}
const forbidden=new Set(['__proto__','prototype','constructor'])
function object(value:unknown,keys:readonly string[]):Record<string,unknown>{
    if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return invalid('expected a plain object')
    const descriptors=Object.getOwnPropertyDescriptors(value)
    for(const key of Reflect.ownKeys(descriptors)){
        if(typeof key!=='string'||!keys.includes(key)||!('value'in descriptors[key])||!descriptors[key].enumerable)return invalid('unexpected property')
    }
    return value as Record<string,unknown>
}
function list(value:unknown,max:number,min=0):unknown[]{
    if(!Array.isArray(value)||value.length<min||value.length>max)return invalid('invalid array size')
    const entries=Object.getOwnPropertyDescriptors(value)
    if(Reflect.ownKeys(entries).length!==value.length+1)return invalid('non-JSON array')
    for(let i=0;i<value.length;i++)if(!entries[String(i)]||!('value'in entries[String(i)]))return invalid('non-JSON array')
    return value
}
function string(value:unknown,max=120):string{
    if(typeof value!=='string'||!value||value.length>max||/[\p{Cc}\p{Cf}]/u.test(value)||forbidden.has(value))return invalid('invalid name or ID')
    return value
}
const variable=(value:unknown)=>{const name=string(value,32);return /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name)?name:invalid('invalid binding name')}
const field=(value:unknown)=>{const name=string(value);return name.startsWith('_')||name.includes('.')||name.startsWith('$')?invalid('internal or nested field'):name}
export function samePackage(sp:SemanticPackage,id:string){return compositionOf(sp)?.admitsId(id)??id.split(ID_SEPARATOR)[0]===sp.name}
export function allowedTypes(sp:SemanticPackage,b:QueryBinding):string[]{
    return (b.kind==='entity'?sp.ontology.entities.family(sp.ontology.edcr(b.type),b.exact):
        sp.ontology.predicates.family(sp.ontology.pdcr(b.type),b.exact)).map(d=>d.name)
}
function template(sp:SemanticPackage,kind:ArtifactKind,type:string){
    return kind==='entity'?sp.ontology.entities.template(sp.ontology.edcr(type)):
        sp.ontology.predicates.template(sp.ontology.pdcr(type))
}
function declaredField(sp:SemanticPackage,b:QueryBinding,value:unknown){
    const key=field(value),fields=template(sp,b.kind,b.type)
    if(!fields||!Object.prototype.hasOwnProperty.call(fields,key))return invalid('undeclared field '+key)
    return key
}
function comparison(sp:SemanticPackage,b:QueryBinding,value:unknown):QueryComparison{
    const c=object(value,['field','op','value']),key=declaredField(sp,b,c.field)
    const op=c.op
    if(op!=='eq'&&op!=='lt'&&op!=='lte'&&op!=='gt'&&op!=='gte')return invalid('unsupported comparison')
    const scalar=c.value
    if(scalar!==null&&typeof scalar!=='boolean'&&typeof scalar!=='string'&&!(typeof scalar==='number'&&Number.isFinite(scalar)))return invalid('comparison must use a JSON scalar')
    if(typeof scalar==='string'&&scalar.length>2000)return invalid('comparison value too long')
    if(op!=='eq'&&typeof scalar!=='string'&&typeof scalar!=='number')return invalid('ordering requires a string or number')
    return {field:key,op,value:scalar}
}
function tagQuery(sp:SemanticPackage,value:unknown,depth=0,budget={left:32}):QueryTags{
    if(depth>4||--budget.left<0)return invalid('tag expression too complex')
    function tag(value:unknown){const name=string(value);const composed=compositionOf(sp),actual=composed?composed.tagName(name):sp.tags.get(name)?.name;return actual??invalid('unknown tag')}
    if(typeof value==='string')return tag(value)
    const o=object(value,['has','not','and','or','xor'])
    const keys=Object.keys(o)
    if(keys.length!==1)return invalid('invalid tag expression')
    const k=keys[0]
    if(k==='has')return {has:tag(o.has)}
    if(k==='not')return {not:tagQuery(sp,o.not,depth+1,budget)}
    const children=list(o[k],8,1).map(x=>tagQuery(sp,x,depth+1,budget))
    return k==='and'?{and:children}:k==='or'?{or:children}:{xor:children}
}
export function validateSemanticQuery(sp:SemanticPackage,input:unknown):SemanticQueryPlan{
    const raw=object(input,['version','bind','match','select'])
    if(raw.version!==1)return invalid('unsupported version')
    const seen=new Set<string>()
    const bind=list(raw.bind,3,1).map(value=>{
        const v=object(value,['as','kind','type','exact','id','where','tags']),as=variable(v.as)
        if(seen.has(as))return invalid('duplicate binding')
        seen.add(as)
        if(v.kind!=='entity'&&v.kind!=='predicate')return invalid('unknown artifact kind')
        const type=string(v.type)
        if(!(v.kind==='entity'?sp.ontology.edcrNames():sp.ontology.pdcrNames()).includes(type))return invalid('unknown descriptor')
        if(v.exact!==undefined&&typeof v.exact!=='boolean')return invalid('exact must be boolean')
        const id=v.id===undefined?undefined:string(v.id,256)
        if(id&&!samePackage(sp,id))return invalid('foreign package anchor')
        const b:QueryBinding={as,kind:v.kind,type,...v.exact!==undefined?{exact:v.exact}:{},...id?{id}:{}}
        if(v.where!==undefined)b.where=list(v.where,8).map(c=>comparison(sp,b,c))
        if(v.tags!==undefined)b.tags=tagQuery(sp,v.tags)
        return b
    })
    const byName=new Map(bind.map(b=>[b.as,b]))
    let match:SemanticQueryPlan['match']
    if(raw.match!==undefined){
        const r=object(raw.match,['from','via','to'])
        const from=variable(r.from),via=variable(r.via),to=variable(r.to)
        if(new Set([from,via,to]).size!==3||bind.length!==3||!byName.has(from)||!byName.has(to)||!byName.has(via))return invalid('one relation requires three distinct bindings')
        const edge=byName.get(via)!,source=byName.get(from)!,target=byName.get(to)!
        if(edge.kind!=='predicate'||!bind.some(b=>b.id))return invalid('relation needs a predicate binding and an explicit anchor')
        // Validate actual allowed type families, not just spelling: wrong-direction patterns
        // with no possible declared endpoints fail before reading any records.
        const sources=allowedTypes(sp,source),targets=allowedTypes(sp,target),edges=allowedTypes(sp,edge)
        let possible=false,attempts=0
        outer: for(const e of edges)for(const a of sources)for(const b of targets){
            if(++attempts>4096)return invalid('endpoint type family too broad')
            try{sp.ontology.validateEndpoints(sp.ontology.pdcr(e),a,b,source.kind,target.kind);possible=true;break outer}catch{}
        }
        if(!possible)return invalid('no declared endpoint direction/type combination')
        match={from,via,to}
    }else if(bind.length!==1)return invalid('direct query needs one binding')
    const selected=new Set<string>()
    const select=list(raw.select,3,1).map(value=>{
        const v=object(value,['as','fields']),as=variable(v.as),binding=byName.get(as)
        if(!binding||selected.has(as))return invalid('invalid projection binding')
        selected.add(as)
        const fields=list(v.fields,16).map(value=>declaredField(sp,binding,value))
        if(new Set(fields).size!==fields.length)return invalid('duplicate projected field')
        return {as,fields}
    })
    return {version:1,bind,select,...match?{match}:{}}
}
