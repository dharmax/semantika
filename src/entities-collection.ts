import {legacyNull} from "./utils/legacy-null.js";
import type {SemanticPackage} from "./semantic-package.js";
import {ArtifactCollection} from "./artifact-collection.js";
import {EntityDcr} from "./descriptors.js";
import {Cursor,IFindOptions, IPhysicalCollection, StreamFormats} from "./storage/index.js";
import {ID_SEPARATOR} from "./utils/constants.js";
import {AbstractEntity} from "./abstract-entity.js";
import {IReadOptions, IReadResult} from "./types.js";

export class EntityCollection extends ArtifactCollection {

    constructor(private entityDcr: EntityDcr, collection: IPhysicalCollection, private readonly packageInstance?: SemanticPackage) {
        super(collection)
    }

    createId() {
        return `${this.semanticPackage.name}${ID_SEPARATOR}${this.entityDcr.name}${ID_SEPARATOR}${this.physicalCollection.createId()}`
    }

    get semanticPackage() {
        return this.packageInstance ?? this.entityDcr.semanticPackage
    }


    async findSomeStream<T>(query:unknown, options: IFindOptions, format = StreamFormats.strings): Promise<Cursor<T>> {
        if (format !== StreamFormats.entities)
            return this.physicalCollection.findSomeStream(query, options, format)
        // @ts-ignore
        const cursor = await this.physicalCollection.find(query,options)

        const transform=(rec:Record<string,any>)=>options.asDto?rec:this.semanticPackage.makeEntity(this.entityDcr,rec._id,rec)
        return typeof cursor.map==="function"?cursor.map(transform).stream():cursor.stream({transform})

    }

    async findSome<T>(query:unknown, options: IFindOptions = {}): Promise<T[]> {

        // @ts-ignore
        const arrayP = await super.findSome<Record<string,any>>(query,options)

        let result = options.asDto ? arrayP : arrayP.map(rec => this.semanticPackage.makeEntity(this.entityDcr, rec['_id'], rec))

        if (options.filterFunction)
            result = await options.filterFunction(result)

        return result as unknown as T[]
    }

    async findById<T extends AbstractEntity | Object>(_id: string, projection?: string[]): Promise<T> {
        const record = await this.physicalCollection.findById(_id, projection)
        if (!record)
            return legacyNull<T>()
        // @ts-ignore
        return <T>this.semanticPackage.makeEntity(this.entityDcr, record._id, record)
    }

    async load<T extends AbstractEntity>(opt: IReadOptions, query?: Object): Promise<IReadResult> {
        const result = await super.load(opt, query);
        result.items = result.items.map(record => <T>this.semanticPackage.makeEntity(this.entityDcr, record._id, record))
        return result
    }

    async findOne<T extends AbstractEntity>(query:unknown, projection?: string[]): Promise<T> {
        const record = await super.findOne(query, projection);
        if (!record)
            return legacyNull<T>()

        let result:T = this.semanticPackage.makeEntity(this.entityDcr, record['_id'], record)

        return result as T
    }

    async* findGenerator(query:unknown, options: IFindOptions = {}): AsyncGenerator<AbstractEntity | Object> {
        const cursor = await this.physicalCollection.find(query, options)
        while (await cursor.hasNext()) {
            const record = await cursor.next()
            const entity = this.semanticPackage.makeEntity(undefined, undefined, record)
            yield entity
        }
    }


}