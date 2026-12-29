import {legacyNull} from "./utils/legacy-null.js";
import {SemanticPackage} from "./semantic-package.js";
import {processTemplate} from "./utils/template-processor.js";
import {ProjectionItem, ProjectionPredicateItem} from "./projection.js";
import {StandardFields} from "./storage/index.js";
import {EntityDcr} from "./descriptors.js";
import {logger} from "./utils/logger.js";
import {LoggedException} from './utils/logged-exception.js';
import {Predicate} from "./predicate.js";
import {SemanticArtifact} from "./semantic-artifact.js";

export abstract class AbstractEntity extends SemanticArtifact {
    // User fields are defined by the runtime ontology, not a fixed class interface.
    [field:string]:any
    declare readonly dcr?:EntityDcr

    get artifactKind(){return "entity" as const}

    private _version!: number
    private _parent: AbstractEntity | string | undefined;

    constructor( semanticPackage: SemanticPackage, id:string) {
        super( semanticPackage, id )
    }


    /**
     * compare entities
     * @param entity
     */
    // noinspection JSUnusedGlobalSymbols
    equals(entity: AbstractEntity): boolean {
        return this === entity || this.id === entity.id || this.id.toString() == entity.id.toString()
    }

    /**
     * @return entity's type name
     */
    typeName() {
        return this["dcr"]?.name ?? this.constructor.name
    }

    /**
     * @return entity's descriptor
     */
    get descriptor(): EntityDcr {
        return this['dcr'] || this.semanticPackage.ontology.edcr(this.typeName())
    }

    /**
     * version (for the optimistic locking mechanism). Used internally.
     */
    get version() {
        return this._version
    }

    /**
     * @return the associated collection for those entity types
     *
     */
    async getAssociatedCollection() {
        return this.semanticPackage.collectionForEntityType(this.descriptor)
    }

    async getCollection() {
        return this.getAssociatedCollection()
    }

    /**
     * Updates the specific fields-values of this entity in the memory and the database. Uses optimistic locking.
     * @param fieldsToUpdate the object with the field to change and their new values
     * @param superSetAllowed set to true if you allow inclusion of fields that aren't in the Entity's template
     * @param cutExtraFields in case superSetAllowed is false, it tells the method whether to fail in case of extra fields or to just warn.
     * @param rawOperations a "backdoor" for special, db-dependant update operations
     * @return the updated entity (this) or null on failure
     */
    async update<T extends AbstractEntity>(fieldsToUpdate: Object, superSetAllowed = false, cutExtraFields = false, rawOperations = {}): Promise<T> {
        const col = await this.getAssociatedCollection()
        const fields = processTemplate(this.semanticPackage.ontology.entities.template(this.descriptor), fieldsToUpdate, superSetAllowed, cutExtraFields, this.typeName(), true)
        const res = await col.updateDocument(this.id, fields, this._version, rawOperations)
        if (res) {
            Object.assign(this, fields, {_version: this._version + 1})
            // @ts-ignore
            return this
        }
        return legacyNull<T>()
    }

    /**
     * populate and returns the specific field's value
     * @param field field name
     */
    async getField<T>(field: string): Promise<T> {
        await this.getFields(field)
        return this[field]
    }

    /**
     * populate with the specified fields and return their values
     * @param fields the list of fields or non, for the automatic usage of the fields mentioned in the entity's template.
     * @return a map of the values requested
     */
    async getFields(...fields: string[]): Promise<{ [name: string]: any }> {
        const missingFields = fields.filter(f => !this[f])
        const gt = this.semanticPackage.ontology.entities.template(this.descriptor)
        if (gt) {
            const templateFieldNames = new Set(Object.keys(gt))
            for (let f of fields) {
                if (!templateFieldNames.has(f) && !StandardFields.includes(f))
                    logger.warn(`Field ${f} doesn't appear in the template of ${this.typeName()} entity`)
            }
        }
        await this.populate(...missingFields)
        return fields.reduce<Record<string,any>>((a, f) => {
            a[f] = this[f]
            return a
        }, {})
    }

    /**
     * Re-read this entity from the database
     */
    async refresh<T extends AbstractEntity>() {
        const e = await this.semanticPackage.loadEntity(this.id, this.descriptor, ...Object.keys(this))
        Object.assign(this, e)
        return this
    }

    /**
     * populate all the fields defined in the template
     */
    populateAll<T extends AbstractEntity>(): Promise<T> {
        return this.populate(...Object.keys(this.semanticPackage.ontology.entities.template(this.descriptor) ?? {}))
    }

    /**
     * This method is sometimes so it would return data that the application logic considers as a "full object", which
     * may mean, it also gathers data from related entities and predicates, etc, etc.
     * @return a DTO with all the entities data, including the basic meta data, by default.
     * @param options optional options :)
     */
    async fullDto<T>(options?: unknown): Promise<T> {
        const data = await this.getFields(...Object.keys(this.semanticPackage.ontology.entities.template(this.descriptor) ?? {}), '_created', '_lastUpdate')
        data.id = this.id
        data._entityType = this.typeName()
        return data as T;
    }

    /**
     * populate the field listed as well as fields projected from predicates (fields that are not in the entity's template,
     * but are in connected predicates, which the projection refer to them).
     * @param projection field names
     */
    async populate<E extends AbstractEntity>(...projection: ProjectionItem[]): Promise<E> {
        const col = await this.getAssociatedCollection()
        const predicateProjections = projection && projection.filter(p => typeof p === 'object') as ProjectionPredicateItem[]
        let fieldsProjection = projection && projection.filter(p => typeof p === 'string') as string[]

        const fields = await col.findById(this.id, fieldsProjection && fieldsProjection.length && fieldsProjection || undefined)
        if (!fields)
            return legacyNull<E>()
        Object.assign(this, fields)
        if ((fields as any)._tags && Array.isArray((fields as any)._tags)) {
            this._tags = [...(fields as any)._tags];
        }
        await this.populateRelated(predicateProjections)

        // @ts-ignore
        return this
    }

    private async populateRelated(predicateSpecs: ProjectionPredicateItem[]): Promise<AbstractEntity> {
        for (let ps of predicateSpecs) {
            this[ps.pName] = ps.in ?
                await this.incomingPreds(ps.pName, {projection: ps.projection as string[]})
                : await this.outgoingPreds(ps.pName, {projection: ps.projection as string[]})
        }
        return this
    }

    /**
     * Truly deletes an entity along with the predicates connected to it. Use with caution.
     * @returns {Promise<{entityId: any}>}
     */
    async erase() {
        let col = await this.getAssociatedCollection()
        let deleteEntity = col.deleteById(this.id)
        await Promise.all([
            this.semanticPackage.deleteAllEntityPredicates(this.id),
            deleteEntity
        ])
        return {
            entityId: this.id,
        }
    }

    /**
     * @return the parent entity if there is one
     */
    async getParent<T extends AbstractEntity>(): Promise<T> {
        if (typeof this._parent == 'string') {
            this._parent = await this.semanticPackage.loadEntity(this._parent)
        }
        return this._parent as T
    }

    /**
     * This is a sophisticated value inheritance support. If the value is an object, it allow inner-field-level value inheritance
     * @param fieldName
     * @param accumulate - should it accumulate inner-fields for object value ?
     * @param childVal - inner use only
     */

    async getFieldRecursive(fieldName:string,accumulate=false,childVal:Record<string,unknown>={}):Promise<any> {
        let val = await this.getField(fieldName)
        const parent = await this.getParent();
        if (accumulate) {
            const combined:Record<string,unknown>=Object.assign({},val??{},childVal)
            return parent ? await parent.getFieldRecursive(fieldName, accumulate, combined) : combined

        } else {
            if (val!==null&&val!==undefined)
                return val

            return parent ? await parent.getFieldRecursive(fieldName, accumulate) : undefined
        }

    }

    protected async getAllAncestors<T extends AbstractEntity>(): Promise<T[]> {

        const parent = await this.getParent()
        if (!parent)
            return []
        // @ts-ignore
        return [parent, ...(await parent.getAllAncestors())] as T[]
    }

    /**
     * Set a parent entity to this entity
     * @param parent
     */
    async setParent<T extends AbstractEntity>(parent: T) {

        // prevent circularity
        const parentAncestors = await parent.getAllAncestors()
        parentAncestors.forEach(entity => {
            if (entity.id === this.id)
                throw new LoggedException('Circular retailer parenthood attempted')
        })

        return await this.update({_parent: parent.id})
    }

    /**
     * Normally used for database front end etc.
     * @param _iDepth
     * @param _oDepth
     */
    async drill(_iDepth:number, _oDepth:number) {

        await this.fullDto()
        return populateConnections(this, _iDepth, _oDepth)

        async function populateConnections(entity: AbstractEntity, iDepth:number, oDepth:number):Promise<AbstractEntity> {
            if (iDepth) {
                const predicates: Predicate[] = await entity.incomingPreds(undefined, {peerType: '*'})
                for (const p of predicates)
                    p['peerEntity'] = await populateConnections(p.peer, iDepth - 1, 0)

                entity['_incoming'] = predicates
            }
            if (oDepth) {
                const predicates: Predicate[] = await entity.outgoingPreds(undefined, {peerType: '*'})
                for (const p of predicates)
                    p['peerEntity'] = await populateConnections(p.peer, 0, oDepth - 1)

                entity['_outgoing'] = predicates
            }

            return entity
        }
    }

}


