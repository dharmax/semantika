
import type {ArtifactKind} from "./semantic-artifact.js";
import type {TagQueryExpression} from "./tag-query.js";

export interface IReadOptions {
    from: number
    count: number
    /**means, it returns just the peer entity without a predicate. Useful.*/
    entityOnly?: boolean
    /** if you want to use a query from the query dictionary you defined*/
    queryName?: string
    /** parameters for the query you use*/
    queryParams?: Object
    /** filtering by function*/
    filterFunction?: FilterFunction
    sort?: SortSpec
    projection?: string[]
    /** if true return the entities as DTOs, otherwise as entity objects */
    requestNumber?: number // created automatically
    tagQuery?: TagQueryExpression
    expandTaxonomy?: boolean
}


export type SortSpec = { [fieldName: string]: 1 | -1 }

export interface IReadResult {
    error?: string
    items: any[]
    total?: number
    totalFiltered: number
    /**the read options to which this result was provided*/
    opts?: IReadOptions
}
export type FilterFunction = (items: any[]) => Promise<any[]>

/**
 * note that it is possible to specify peerType with empty array as the projection. It can be useful to filter the predicates by the peer type that way!
 */
export interface IFindPredicatesOptions {
    exactTypes?: boolean
    /** if specified, only peers with that id will be returned      */
    peerId?: string,
    /** filter by peer type*/
    peerType?: string | string[],
    /** Distinguish entity from predicate endpoints, including colliding descriptor names. Legacy type filters select entities. */
    peerKind?:ArtifactKind,
    /** if specified, read the peer fields specified here and put them under the "peer" member*/
    projection?: string[],
    /** if true return the entities as DTOs, otherwise as entity objects */
    asDto?: boolean
    tagQuery?: TagQueryExpression
    expandTaxonomy?: boolean
}

