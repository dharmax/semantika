/**
 * Responsibility: Define the bounded declarative query, authorized candidate source and witness view contracts.
 * Scope: Storage-independent read-only data; model output contains no scope, provider or executable database filters.
 */
import type {ArtifactKind} from '../semantic-artifact.js'
export type QueryScalar=string|number|boolean|null
export type QueryComparison={field:string;op:'eq'|'lt'|'lte'|'gt'|'gte';value:QueryScalar}
export type QueryTags=string|{has:string}|{not:QueryTags}|{and:QueryTags[]}|{or:QueryTags[]}|{xor:QueryTags[]}
export interface QueryBinding{as:string;kind:ArtifactKind;type:string;exact?:boolean;id?:string;where?:QueryComparison[];tags?:QueryTags}
export interface SemanticQueryPlan{
    version:1
    bind:QueryBinding[]
    match?:{from:string;via:string;to:string}
    select:{as:string;fields:string[]}[]
}
/** origin is required on trusted scoped refs in a composed package; omitted in normal single-package results. */
export interface QueryArtifactRef{kind:ArtifactKind;id:string;origin?:string}
export interface ScopedArtifact extends QueryArtifactRef{type:string;fields:readonly string[];version?:number}
export interface CandidateRequest{kind:ArtifactKind;types:readonly string[];id?:string;after?:string;limit:number;endpoints?:readonly {side:'source'|'target';ref:QueryArtifactRef}[]}
export interface CandidatePage{
    /** Strict ascending binary ID order; only currently authorized refs, no hidden-match counts. */
    refs:readonly ScopedArtifact[]
    more:boolean
    /** Completeness of this authorized candidate domain, independent of whether it has matches. */
    complete:boolean
}
export interface SemanticQueryScope{
    /** Trusted host revision for relevant artifact, ontology/tag and authority state.
     * undefined means unavailable. Every mutation affecting this scope must change it. */
    revision():string|undefined|Promise<string|undefined>
    /** Bounded authorized source; may be backed by filtered native collection reads. */
    candidates(request:CandidateRequest):CandidatePage|Promise<CandidatePage>
    resolve(ref:QueryArtifactRef):ScopedArtifact|undefined|Promise<ScopedArtifact|undefined>
    maxWork?:number
}
export interface QueryIdentity extends QueryArtifactRef{type:string;version:number}
export interface QueryRow{
    bindings:Record<string,QueryIdentity>
    values:Record<string,Record<string,unknown>>
    witness?:QueryIdentity&{source:QueryIdentity;target:QueryIdentity}
}
export interface SemanticQueryPage{
    status:'complete'|'more'|'limited'|'stale'|'unavailable'
    rows:QueryRow[]
    next?:string
}
export interface SemanticQueryView {
    page(options?:{cursor?:string;limit?:number;signal?:AbortSignal}):Promise<SemanticQueryPage>
    dispose():void
}
