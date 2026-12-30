/**
 * Responsibility: Provide a first small candidate scope over a host's already-authorized finite projection.
 * Scope: No graph reads, no persistent index, no claim that the supplied domain is a whole graph.
 */
import type {CandidateRequest,ScopedArtifact,SemanticQueryScope} from './types.js'
const key=(ref:Pick<ScopedArtifact,'kind'|'id'>)=>ref.kind+'|'+ref.id
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0

/** For bounded authorized views; larger hosts may supply a native-filtered SemanticQueryScope. */
export function finiteQueryScope(refs:readonly ScopedArtifact[],revision:SemanticQueryScope['revision'],
    options:{complete:boolean;maxWork?:number}):SemanticQueryScope{
    if(refs.length>10_000)throw new RangeError('Finite query scope is too large; supply a bounded candidate source.')
    const byId=new Map<string,ScopedArtifact>()
    for(const ref of refs){
        if(byId.has(key(ref)))throw new RangeError('Duplicate scoped artifact.')
        byId.set(key(ref),Object.freeze({...ref,fields:Object.freeze([...new Set(ref.fields)])}))
    }
    const ordered=[...byId.values()].sort((a,b)=>compare(a.id,b.id))
    return {revision,maxWork:options.maxWork,
        resolve:ref=>{const found=byId.get(key(ref));return found&&(ref.origin===undefined||ref.origin===found.origin)?found:undefined},
        candidates(request:CandidateRequest){
            const types=new Set(request.types),result:ScopedArtifact[]=[]
            for(const ref of ordered){
                if(ref.kind!==request.kind||!types.has(ref.type)||request.id!==undefined&&ref.id!==request.id||
                    request.after!==undefined&&compare(ref.id,request.after)<=0)continue
                result.push(ref)
                if(result.length>request.limit)break
            }
            return {refs:result.slice(0,request.limit),more:result.length>request.limit,complete:options.complete}
        }
    }
}
