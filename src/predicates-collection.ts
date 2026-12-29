/** Responsibility: Own predicate collection identity and readiness of its default indexes. Scope: Backend-independent predicate storage facade. */
import type {ArtifactKind,SemanticArtifact} from "./semantic-artifact.js";
import {ArtifactCollection} from "./artifact-collection.js";
import {SemanticPackage} from "./semantic-package.js";
import {IPhysicalCollection} from "./storage/index.js";
import {ID_SEPARATOR} from "./utils/constants.js";

export class PredicateCollection extends ArtifactCollection {
    private readonly initialIndexes: Promise<void>;

    constructor(readonly semanticPackage: SemanticPackage, collection: IPhysicalCollection) {
        super(collection)
        this.initialIndexes = this.initializeDefaultIndexes()
    }

    private async initializeDefaultIndexes(): Promise<void> {
        await this.ensureIndex({sourceId: 1, predicateName: 1, targetId: 1},{unique: true})
        await this.ensureIndex({targetId: 1, predicateName: 1, sourceId: 1})
    }

    async indexesReady(): Promise<void> { await this.initialIndexes }

    createId(): string {
        return `${this.semanticPackage.name}${ID_SEPARATOR}${this.physicalCollection.createId()}`
    }
}

export interface IPredicateRecord {
    predicateName: string
    sourceId: string
    sourceType: string
    sourceKind?:ArtifactKind
    targetId: string
    targetType: string
    targetKind?:ArtifactKind
    payload: any
    _id?: string
    _created?:Date|number|string
    _tags?: string[]
    peerEntity?: SemanticArtifact
    peerIsSource?: boolean

    [peerKey: string]: any
}