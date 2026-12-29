import {processTemplate} from './utils/template-processor.js'
import {AbstractEntity} from "./abstract-entity.js";
import {LoggedException} from "./utils/logged-exception.js";
import {SemanticPackage} from "./semantic-package.js";
import {IPredicateRecord, PredicateCollection} from "./predicates-collection.js";
import {SemanticArtifact,type ArtifactKind} from "./semantic-artifact.js";

/**
 * Represents a semantic relation between two semantic artifacts (entities or predicates). This class is not to be extended. The predicate's
 * descriptor gives the predicate its semantic meaning. A predicate may have a payload of user-data. The term "peer" reference
 * to a connected artifact. It is possible to define (using the descriptor) peer (target or source) fields that would be copied
 * automatically to the predicate record, in order to support functionality like index supported filtering, etc.
 */
export class Predicate extends SemanticArtifact implements IPredicateRecord {

    private _version!: number
    predicateName!: string
    sourceId!: string
    sourceType!: string
    sourceKind?:ArtifactKind
    targetId!: string
    targetType!: string
    targetKind?:ArtifactKind
    payload: any

    // those are fields that are reflections of peers (see descriptors)
    [peerKey: string]: any

    private sourceEntity?: SemanticArtifact
    private targetEntity?: SemanticArtifact

    constructor(semanticPackage: SemanticPackage, record: IPredicateRecord) {
        super(semanticPackage, record._id || record.id)
        delete record['id']
        Object.assign(this, record)
        if (record._tags && Array.isArray(record._tags)) {
            this._tags = [...record._tags];
        }
        this.sourceEntity = record.peerIsSource ? record.peerEntity : undefined
        this.targetEntity = !record.peerIsSource ? record.peerEntity : undefined
    }

    get dcr() {
        return this.semanticPackage.ontology.pdcr(this.predicateName)
    }

    get artifactKind(){return "predicate" as const}

    typeName(){return this.predicateName}

    /** Legacy peer typing; use peerArtifact or typed getters for heterogeneous relations. */
    get peer(): AbstractEntity { return this["peerEntity"] }

    get peerArtifact():SemanticArtifact|undefined{return this["peerEntity"]}

    async getSource<T extends SemanticArtifact=AbstractEntity>(...projection:string[]):Promise<T>{
        if(!this.sourceEntity||projection.length)
            this.sourceEntity=await this.semanticPackage.loadArtifactById(this.sourceId,this.sourceKind??"entity",...projection)
        return this.sourceEntity as T
    }

    async getTarget<T extends SemanticArtifact=AbstractEntity>(...projection:string[]):Promise<T>{
        if(!this.targetEntity||projection.length)
            this.targetEntity=await this.semanticPackage.loadArtifactById(this.targetId,this.targetKind??"entity",...projection)
        return this.targetEntity as T
    }

    async getFields(...fields:string[]):Promise<Record<string,any>>{
        const record=await(await this.getCollection()).findById<Record<string,any>>(this.id,fields.length?fields:undefined)
        if(!record)throw new RangeError("Predicate no longer exists: "+this.id)
        return fields.length?Object.fromEntries(fields.map(field=>[field,record[field]])):record
    }

    async getCollection(): Promise<PredicateCollection> {
        return this.semanticPackage.predicateCollection(this.dcr);
    }

    async change(fields:Record<string,any>) {
        let pCol: PredicateCollection = await this.getCollection()
        if (['sourceId','targetId','sourceType','targetType','sourceKind','targetKind','predicateName'].some(k=>k in fields))
            throw Error('Predicate endpoints and type are immutable')
        if ('payload' in fields) {
            const template=this.semanticPackage.ontology.predicates.template(this.dcr)
            if (template) fields={...fields,payload:processTemplate(template,fields.payload ?? {},false,false,this.predicateName)}
        }
        return pCol.updateDocument(this._id, fields, this._version)
    }

    erase(): any {
        return this.semanticPackage.deletePredicate(this)
    }
}


export async function idAndType2entity<T extends AbstractEntity>(this:{getOntology:()=>any},id: string, type: string): Promise<T> {
    const eDcr = this.getOntology().edcr(type)
    if (!eDcr)
        throw new LoggedException(`Entity type ${type} isn't part of the system's ontology`)

    const entityClass = eDcr.clazz
    return entityClass['createFromDB'](entityClass, id)

}
