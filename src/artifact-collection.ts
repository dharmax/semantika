/** Responsibility: Delegate artifact collection operations through a selected physical backend. Scope: Collection API, not application-level ranking. */
import {Cursor,ICollection, IFindOptions, IPhysicalCollection, TextSearchOptions, TextSearchResult} from "./storage/index.js";
import {IReadOptions, IReadResult} from "./types.js";
import {SemanticPackage} from "./semantic-package.js";
import {AbstractEntity} from "./abstract-entity.js";

export abstract class ArtifactCollection implements ICollection {
    protected constructor(protected physicalCollection: IPhysicalCollection) {
    }

    get name(): string { return this.physicalCollection.name; }

    append(doc: Object & { _id?:string }) {
        doc._id = this.createId()
        return this.physicalCollection.append(doc)
    }

    count(query:unknown, opts?:unknown): Promise<number> {
        return this.physicalCollection.count(query, opts)
    }

    abstract createId(): string

    deleteById(_id: string): Promise<boolean> {
        return this.physicalCollection.deleteById(_id)
    }

    deleteByQuery(query: any): Promise<any> {
        return this.physicalCollection.deleteByQuery(query)
    }

    distinct(field: string, query:unknown, options: IFindOptions): Promise<any> {
        return this.physicalCollection.distinct(field, query, options)
    }

    ensureIndex(keys: Object, options?:unknown): any {
        return this.physicalCollection.ensureIndex(keys, options)
    }

    /** Search this exact collection, returning score-ranked IDs and the filtered count. */
    async searchText(options: TextSearchOptions): Promise<TextSearchResult> {
        if (typeof this.physicalCollection.searchText !== 'function')
            throw new Error('Indexed text search is not supported by this storage backend.')
        return this.physicalCollection.searchText(options)
    }

    find(query:unknown, options: IFindOptions): Promise<Cursor> {
        return this.physicalCollection.find(query, options)
    }

    findById<T extends Object>(_id: string, projection?: string[]): Promise<T> {
        // @ts-ignore
        return this.physicalCollection.findById(...arguments)
    }

    findGenerator(query:unknown, options: IFindOptions): AsyncGenerator<Object> {
        // @ts-ignore
        return this.physicalCollection.findGenerator(...arguments)
    }

    findOne<T extends AbstractEntity>(query:unknown, projection?: string[]): Promise<T> {
        // @ts-ignore
        return this.physicalCollection.findOne(...arguments)
    }

    findOneAndModify(criteria: any, change: Object): Promise<any> {
        // @ts-ignore
        return this.physicalCollection.findOneAndModify(...arguments)
    }

    findSome<T>(query:unknown, options?: IFindOptions): Promise<T[]> {
        // @ts-ignore
        return this.physicalCollection.findSome(...arguments)
    }

    findSomeStream<T>(query:unknown, options: IFindOptions, format?:import("./storage/index.js").StreamFormats): Promise<Cursor<T>> {
        // @ts-ignore
        return this.physicalCollection.findSomeStream(...arguments)
    }

    load<T>(opt: IReadOptions, query?: Object): Promise<IReadResult> {
        // @ts-ignore
        const customQuery = this.semanticPackage.storage.createCustomQuery(opt.queryName, opt.queryParams)
        if (query) {
            if (customQuery)
                query = Object.assign(customQuery, query)
        } else
            query = customQuery ?? undefined

        return this.physicalCollection.load(opt, query)
    }

    updateDocument(_id: string, fields: Object, version?: number, rawOperations?: Object): Promise<any> {
        // @ts-ignore
        return this.physicalCollection.updateDocument(...arguments)
    }

    updateDocumentUnsafe(_id: string, fields: Object): Promise<boolean> {
        // @ts-ignore
        return this.physicalCollection.updateDocumentUnsafe(...arguments)
    }

    watch(callback: (change:unknown) => Promise<boolean>, ...args:unknown[]): void {
        // @ts-ignore
        return this.physicalCollection.watch(...arguments)
    }

    abstract get semanticPackage(): SemanticPackage
}