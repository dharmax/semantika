/** Responsibility: Declare entity and predicate types, including optional authored schema meaning. */
import {declaredMeaning,type EntityMeaning,type PredicateMeaning} from "./descriptor-meaning.js";
import {SemanticPackage} from "./semantic-package.js";
import {AbstractEntity} from "./abstract-entity.js";
import {EntityTemplate} from "./utils/template-processor.js";
import {EntityCollection} from "./entities-collection.js";

/**
 * This is the abstract parent of all descriptors. Descriptors are the ontology of your model and as ontologies go, they
 * can be hierarchical which means, a descriptor inherits the *semantic meaning* of its parent - a useful fact that
 * reflects on the queries you can make. As with their counterparts, (entities and predicates) they belong to semantic-packages
 * where the rules of inheritance also apply.
 */
export abstract class SemanticPartDescriptor {
    protected semanticPackageName!: string;
    private owningPackage?:SemanticPackage;
    _parents: SemanticPartDescriptor[] = [];

    // an optionally alternative collection name. By default, the name is automatically determined according to the type
    collectionName!: string;

    get semanticPackage() {
        return this.owningPackage??SemanticPackage.findSemanticPackage(this.semanticPackageName);
    }

    set semanticPackage(sp: SemanticPackage) {
        this.semanticPackageName = sp.name;
        this.owningPackage=sp;
    }

    abstract toJSON(): any;
}

/**
 * Holds meta-data for an entity-type and semantically defines it. Usually, an entity type is represented by its own JS
 * class but theoretically one JS class may represent more than one entity type, but they must have separate descriptors.
 */
export class EntityDcr extends SemanticPartDescriptor {
    /**
     * optional special initializer for the associated collection. You can add special indexes there, for example
     */
    initializer!: (col: EntityCollection) => void;

    readonly meaning?:EntityMeaning;

    /**
     * @param clazz the JS class that represents the entity type
     * @param template the template definition of the entities' fields
     * @param _name (optional) alternative name for the dcr (it's the class name by default)
     * @param meaning optional descriptive ontology metadata
     */
    constructor(readonly clazz: typeof AbstractEntity, readonly template: EntityTemplate, private _name?: string, meaning?:EntityMeaning) {
        super();
        this.meaning=declaredMeaning(meaning,"entity");
    }

    get name(): string {
        return this._name || this.clazz.name;
    }

    get parents() {
        return this._parents as EntityDcr[];
    }

    toJSON() {
        return {
            name: this.name,
            collectionName: this.collectionName || this.name,
            fields: this.template ? Object.keys(this.template) : [],
            parents: this.parents ? this.parents.map(p => p.name) : [],
            ...(this.meaning?{meaning:this.meaning}:{})
        };
    }
}

/**
 * Predicate descriptor denotes the type of the descriptor and it's supposed to have a semantically meaningful name to
 * the relevant business logic.
 */
export interface PredicateRules {
    sourceTypes?:string[]; targetTypes?:string[];
    sourcePredicateTypes?:string[]; targetPredicateTypes?:string[];
    [rule:string]:unknown;
}

export class PredicateDcr extends SemanticPartDescriptor {
    readonly meaning?:PredicateMeaning;
    get parents() {
        // @ts-ignore
        return this._parents as PredicateDcr[];
    }

    /**
     * @param name the meaningful name of these predicates
     * @param children sub-predicates
     * @param keys optional extra keys (indexed)
     * @param payload template for user payload
     * @param rules rules for what may be connected by the predicate
     * @param meaning optional descriptive ontology metadata; does not change rules
     */
    constructor(
        readonly name: string,
        public children: PredicateDcr[] = [],
        readonly keys?: { source?: string[]; target?: string[]; self?: string[] },
        readonly payload?: EntityTemplate,
        public rules?: PredicateRules,
        meaning?:PredicateMeaning
    ) {
        super();
        this.meaning=declaredMeaning(meaning,"predicate");
    }

    toJSON() {
        return {
            name: this.name,
            collectionName: this.collectionName,
            children: this.children ? this.children.map(c => c.name) : [],
            parents: this.parents ? this.parents.map(p => p.name) : [],
            keys: this.keys,
            ...(this.rules?{rules:this.rules}:{}),
            payloadFields: this.payload ? Object.keys(this.payload) : [],
            ...(this.meaning?{meaning:this.meaning}:{})
        };
    }
}