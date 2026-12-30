/**
 * Responsibility: Execute a validated scoped direct or anchored relation plan as a pageable witness view.
 * Scope: Exact bounded abstract collection reads only; authorization/revision belong to the host, no mutation.
 */
import type {SemanticPackage} from '../semantic-package.js'
import {ID_SEPARATOR} from '../utils/constants.js'
import {evaluateTagQuery,type TagQueryExpression} from '../tag-query.js'
import {compositionOf} from '../package-composition.js'
import {allowedTypes,samePackage,validateSemanticQuery} from './validate.js'
import type {QueryArtifactRef,QueryBinding,QueryComparison,QueryIdentity,QueryRow,ScopedArtifact,SemanticQueryPage,
    SemanticQueryScope,SemanticQueryView} from './types.js'

// A tag missing from a package's own taxonomy is not a proven negative in that package.
function knownTags(query:TagQueryExpression,owner:SemanticPackage):boolean{
    if(typeof query==='string')return owner.tags.get(query)?.name===query
    if('has'in query)return typeof query.has==='string'&&owner.tags.get(query.has)?.name===query.has
    if('not'in query)return knownTags(query.not,owner)
    if('and'in query)return query.and.every(q=>knownTags(q,owner))
    if('or'in query)return query.or.every(q=>knownTags(q,owner))
    if('xor'in query)return query.xor.every(q=>knownTags(q,owner))
    return false
}
type Loaded={identity:QueryIdentity;values:Record<string,unknown>;endpoints?:{source:QueryArtifactRef;target:QueryArtifactRef;sourceType:string;targetType:string}}
type CursorState={after?:string;pending:ScopedArtifact[];exhausted:boolean;complete:boolean;work:number;carry?:ScopedArtifact}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0
const bound=(value:number|undefined,otherwise:number,max:number)=>{
    const n=value??otherwise
    if(!Number.isSafeInteger(n)||n<1||n>max)throw new RangeError('Invalid semantic query bound.')
    return n
}
const noRows=(status:SemanticQueryPage['status']):SemanticQueryPage=>({status,rows:[]})
class Changed extends Error{constructor(readonly status:'stale'|'unavailable'){super(status)}}
const own=(value:object,key:string)=>Object.prototype.hasOwnProperty.call(value,key)
function matches(actual:unknown,c:QueryComparison){
    if(c.op==='eq')return actual===c.value
    if(typeof actual==='number'&&typeof c.value==='number'&&Number.isFinite(actual)||
        typeof actual==='string'&&typeof c.value==='string'){
        const left=actual as number|string,right=c.value as number|string
        return c.op==='lt'?left<right:c.op==='lte'?left<=right:c.op==='gt'?left>right:left>=right
    }
    return false // absent or incompatible stored value is not a match
}

/** Open a read-only, host-bound query. Validation errors are distinct from unavailable/empty evidence. */
export async function query(sp:SemanticPackage,input:unknown,scope:SemanticQueryScope):Promise<SemanticQueryView>{
    // Admission must precede readiness (which may hydrate private taxonomies) and
    // descriptor validation. A revoked host must not learn even schema existence.
    const terminal=(status:'stale'|'unavailable'):SemanticQueryView=>({
        async page(){return noRows(status)},dispose(){}
    })
    async function revision(){
        try{return await scope.revision()}catch{return undefined}
    }
    const initialRevision=await revision()
    if(initialRevision===undefined)return terminal('unavailable')
    const composed=compositionOf(sp)
    if(composed&&!composed.current())return terminal('stale')
    let ready=true
    try{await sp.ready()}catch{ready=false}
    const afterReady=await revision()
    if(afterReady===undefined)return terminal('unavailable')
    if(afterReady!==initialRevision||composed&&!composed.current())return terminal('stale')
    if(!ready)return terminal('unavailable')
    const plan=validateSemanticQuery(sp,input)
    const maxWork=bound(scope.maxWork,500,10_000),byName=new Map(plan.bind.map(b=>[b.as,b]))
    const family=new Map(plan.bind.map(b=>[b.as,new Set(allowedTypes(sp,b))]))
    const selection=new Map(plan.select.map(s=>[s.as,s.fields]))
    const driver=plan.match?byName.get(plan.match.via)!:plan.bind[0]
    const endpoints=plan.match?(['source','target'] as const).flatMap(side=>{
        const b=byName.get(side==='source'?plan.match!.from:plan.match!.to)!
        return b.id?[{side,ref:{kind:b.kind,id:b.id}}]:[]
    }):undefined
    const cursors=new Map<string,CursorState>()
    let disposed=false
    async function check(signal?:AbortSignal){
        if(disposed||signal?.aborted||initialRevision===undefined)throw new Changed('unavailable')
        if(composed&&!composed.current())throw new Changed('stale')
        const next=await scope.revision()
        if(disposed||signal?.aborted||next===undefined)throw new Changed('unavailable')
        if(next!==initialRevision||composed&&!composed.current())throw new Changed('stale')
    }
    function owning(ref:QueryArtifactRef){
        return composed?composed.owner(ref.origin,ref.id):
            (ref.origin===undefined||ref.origin===sp.name)&&samePackage(sp,ref.id)?sp:undefined
    }
    async function resolve(ref:QueryArtifactRef){
        if(!samePackage(sp,ref.id))return
        const scoped=await scope.resolve(ref)
        if(scoped&&(scoped.kind!==ref.kind||scoped.id!==ref.id||ref.origin!==undefined&&ref.origin!==scoped.origin))throw new Changed('unavailable')
        if(!scoped||!owning(scoped))return
        return scoped
    }
    async function load(ref:QueryArtifactRef,b:QueryBinding,signal?:AbortSignal):Promise<Loaded|undefined>{
        await check(signal)
        if(ref.kind!==b.kind||b.id!==undefined&&ref.id!==b.id)return
        const scoped=await resolve(ref)
        if(!scoped||!family.get(b.as)!.has(scoped.type))return
        const owner=owning(scoped)!
        if(!(scoped.kind==='entity'?owner.ontology.edcrNames():owner.ontology.pdcrNames()).includes(scoped.type))return
        await check(signal)
        const fields=[...new Set([...(b.where??[]).map(c=>c.field),...selection.get(b.as)??[]])]
        if(fields.some(f=>!scoped.fields.includes(f))||b.tags!==undefined&&!scoped.fields.includes('_tags'))return
        // Use the public collection facade with an internally generated exact ID filter. Never
        // load a foreign package, materialize an unbounded peer list, or return a live artifact.
        const isPredicate=ref.kind==='predicate'
        const col=isPredicate?await owner.predicateCollection(owner.ontology.pdcr(scoped.type)):
            await owner.collectionForEntityType(owner.ontology.edcr(scoped.type))
        await check(signal)
        const projection=['_id','_version',...(b.tags?['_tags']:[]),...(isPredicate?
            ['predicateName','sourceId','sourceType','sourceKind','targetId','targetType','targetKind',...(fields.length?['payload']:[])]:fields)]
        const rows=await col.findSome<Record<string,unknown>>({_id:ref.id},{projection,limit:1,asDto:true})
        await check(signal)
        const row=rows[0]
        if(!row)throw new Changed('stale')
        if(row._id!==ref.id||typeof row._version!=='number'||!Number.isSafeInteger(row._version)||row._version<1)return
        if(scoped.version!==undefined&&scoped.version!==row._version)throw new Changed('stale')
        if(isPredicate&&row.predicateName!==scoped.type||!isPredicate&&ref.id.split(ID_SEPARATOR).at(-2)!==scoped.type)return
        const identity:QueryIdentity={kind:ref.kind,id:ref.id,type:scoped.type,version:row._version,...composed?{origin:owner.name}:{}}
        let relation:Loaded['endpoints']
        if(isPredicate){
            function endpoint(side:'source'|'target'):QueryArtifactRef|undefined{
                const id=row[side+'Id'],kind=row[side+'Kind']??'entity'
                return typeof id==='string'&&(kind==='entity'||kind==='predicate')?{id,kind}:undefined
            }
            const source=endpoint('source'),target=endpoint('target')
            if(!source||!target||typeof row.sourceType!=='string'||typeof row.targetType!=='string')return
            // No matching/filtering of an edge that would disclose a forbidden intermediate,
            // even when the predicate is a first-class artifact selected directly.
            const src=await resolve(source),dst=await resolve(target)
            await check(signal)
            if(!src||!dst||src.type!==row.sourceType||dst.type!==row.targetType)return
            // Legacy/migrated predicates must still satisfy today's declared endpoint rules,
            // whether selected directly, used as the connecting edge or as another artifact's endpoint.
            try{
                owner.ontology.validateEndpoints(owner.ontology.pdcr(scoped.type),src.type,dst.type,src.kind,dst.kind)
                if(composed)sp.ontology.validateEndpoints(sp.ontology.pdcr(scoped.type),src.type,dst.type,src.kind,dst.kind)
            }catch{return}
            relation={source,target,sourceType:row.sourceType,targetType:row.targetType}
        }
        if(b.tags&&(!knownTags(b.tags,owner)||!evaluateTagQuery(Array.isArray(row._tags)?row._tags as string[]:[],b.tags,owner.tags)))return
        const data=isPredicate?(row.payload&&typeof row.payload==='object'?row.payload as Record<string,unknown>:{}):row
        if((b.where??[]).some(c=>!own(data,c.field)||!matches(data[c.field],c)))return
        const values=Object.fromEntries((selection.get(b.as)??[]).filter(f=>own(data,f)).map(f=>[f,data[f]]))
        return {identity,values,...relation?{endpoints:relation}:{}}
    }
    async function match(candidate:ScopedArtifact,signal?:AbortSignal):Promise<QueryRow|undefined>{
        if(composed&&!candidate.origin)return // candidate origin is trusted host metadata, not an inferred registry ID
        const first=await load(candidate,driver,signal)
        if(!first)return
        const makeRow=(list:[QueryBinding,Loaded][],witness?:QueryRow['witness']):QueryRow=>({
            bindings:Object.fromEntries(list.map(([b,record])=>[b.as,record.identity])),
            values:Object.fromEntries(list.filter(([b])=>selection.has(b.as)).map(([b,record])=>[b.as,record.values])),
            ...witness?{witness}:{}
        })
        if(!plan.match)return makeRow([[driver,first]])
        const from=byName.get(plan.match.from)!,to=byName.get(plan.match.to)!,ends=first.endpoints
        if(!ends)return
        const a=await load(ends.source,from,signal),b=await load(ends.target,to,signal)
        if(!a||!b||a.identity.type!==ends.sourceType||b.identity.type!==ends.targetType)return
        return makeRow([[from,a],[driver,first],[to,b]],{...first.identity,source:a.identity,target:b.identity})
    }
    async function page(options:Parameters<SemanticQueryView['page']>[0]={}):Promise<SemanticQueryPage>{
        const limit=bound(options.limit,20,100),previous=options.cursor?cursors.get(options.cursor):undefined
        if(options.cursor&&!previous)return noRows('unavailable')
        const state:CursorState=previous?{...previous,pending:[...previous.pending]}:{pending:[],exhausted:false,complete:true,work:0}
        const rows:QueryRow[]=[],carry=state.carry
        delete state.carry
        let lookahead:ScopedArtifact|undefined
        try{
            await check(options.signal)
            // Continuation records are only candidate identities; every page re-resolves
            // authority and re-reads its lookahead rather than replaying cached witness data.
            if(carry){
                const current=await match(carry,options.signal)
                if(!current)throw new Changed('stale')
                rows.push(current)
            }
            while(rows.length<=limit&&state.work<maxWork){
                if(!state.pending.length){
                    if(state.exhausted)break
                    const count=Math.min(32,maxWork-state.work)
                    const candidates=await scope.candidates({kind:driver.kind,types:[...family.get(driver.as)!],id:driver.id,after:state.after,limit:count,endpoints})
                    await check(options.signal)
                    if(candidates.refs.length>count||candidates.more&&!candidates.refs.length||
                        candidates.refs.some((r,i)=>r.kind!==driver.kind||!family.get(driver.as)!.has(r.type)||driver.id!==undefined&&r.id!==driver.id||
                            (i>0?compare(r.id,candidates.refs[i-1].id)<=0:state.after!==undefined&&compare(r.id,state.after)<=0)))throw new Changed('unavailable')
                    state.pending=candidates.refs.map(ref=>({...ref,fields:[...ref.fields]}))
                    state.after=state.pending.at(-1)?.id??state.after
                    state.exhausted=!candidates.more
                    state.complete&&=candidates.complete
                    if(!state.pending.length)break
                }
                const ref=state.pending.shift()!
                state.work++
                const result=await match(ref,options.signal)
                if(result){rows.push(result);lookahead=ref}
            }
            await check(options.signal)
            // Only advertise another page if an actual authorized matching witness was found.
            if(rows.length>limit){
                rows.pop()
                state.carry=lookahead!
                if(cursors.size>=1000)return structuredClone({status:'limited' as const,rows})
                const next=crypto.randomUUID();cursors.set(next,state)
                return structuredClone({status:'more' as const,rows,next})
            }
            const remaining=state.pending.length>0||!state.exhausted
            return structuredClone({status:remaining||!state.complete?'limited' as const:'complete' as const,rows})
        }catch(error){return noRows(error instanceof Changed?error.status:'unavailable')}
    }
    return {page,dispose(){disposed=true;cursors.clear()}}
}
