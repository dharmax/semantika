/** Responsibility: Register ontology descriptors, inheritance and descriptor-owned index definitions. Scope: Schema validation and indexes, not application records. */
import {Hierarchy} from './inheritance.js'
import {compositionOf} from './package-composition.js'
import {MeaningHierarchy} from './meaning-inheritance.js'
import {SemanticPackage} from "./semantic-package.js";
import {IRawOntology} from "./raw-ontology.js";
import {LoggedException} from "./utils/logged-exception.js";
import type {PredicateCollection} from "./predicates-collection.js";
import {ID_SEPARATOR} from "./utils/constants.js";
import type {ArtifactKind} from "./semantic-artifact.js";
import {EntityDcr, PredicateDcr} from "./descriptors.js";

export class Ontology {
    readonly entities: Hierarchy<EntityDcr>
    readonly predicates: Hierarchy<PredicateDcr>
    private readonly entityMeanings: MeaningHierarchy<EntityDcr>
    private readonly predicateMeanings: MeaningHierarchy<PredicateDcr>
    private predicateDcrs: { [name: string]: PredicateDcr } = Object.create(null);
    private entityDcrs: { [name: string]: EntityDcr } = Object.create(null);

    constructor(readonly semanticPackage: SemanticPackage, readonly definitions: IRawOntology) {
        for (const entity of definitions.entityDcrs) {
            if (this.entityDcrs[entity.name]) throw Error('Duplicate entity descriptor '+entity.name)
            this.entityDcrs[entity.name]=entity
            entity.semanticPackage=semanticPackage
        }
        const register=(p:PredicateDcr)=>{
            if (this.predicateDcrs[p.name]===p) return
            if (this.predicateDcrs[p.name]) throw Error('Duplicate predicate descriptor '+p.name)
            this.predicateDcrs[p.name]=p
            p.semanticPackage=semanticPackage
            for (const parent of p.parents) {
                if (!parent.children.includes(p)) parent.children.push(p)
                register(parent)
            }
            for (const child of p.children) {
                if (!child.parents.includes(p)) child.parents.push(p)
                register(child)
            }
        }
        definitions.predicateDcrs.forEach(register)
        this.entities=new Hierarchy(this.allEntityDcrs,d=>d.template)
        this.predicates=new Hierarchy(this.allPredicateDcrs,d=>d.payload)
        this.entityMeanings=new MeaningHierarchy(this.allEntityDcrs,this.entities,"fields")
        this.predicateMeanings=new MeaningHierarchy(this.allPredicateDcrs,this.predicates,"payload")
        for(const p of this.allPredicateDcrs){
            for(const [kind,group] of [["entity",p.rules?.sourceTypes],["entity",p.rules?.targetTypes],
                ["predicate",p.rules?.sourcePredicateTypes],["predicate",p.rules?.targetPredicateTypes]] as const){
                if(group===undefined)continue
                if(!Array.isArray(group)||!group.length)throw Error("Invalid endpoint types for "+p.name)
                for(const name of group)kind==="entity"?this.edcr(name):this.pdcr(name)
            }
        }
    }

    validateEndpoints(p:PredicateDcr,source:string,target:string,sourceKind:ArtifactKind="entity",targetKind:ArtifactKind="entity"){
        for(const part of this.predicates.lineage(p)){
            for(const [side,name,kind] of [["source",source,sourceKind],["target",target,targetKind]] as const){
                const entities=side==="source"?part.rules?.sourceTypes:part.rules?.targetTypes
                const predicates=side==="source"?part.rules?.sourcePredicateTypes:part.rules?.targetPredicateTypes
                if(!entities&&!predicates)continue
                const allowed=kind==="entity"?entities:predicates
                const lineage=kind==="entity"?this.entities.lineage(this.edcr(name)):this.predicates.lineage(this.pdcr(name))
                if(!allowed||!lineage.some(d=>allowed.includes(d.name)))
                    throw Error(p.name+" violates "+part.name+" "+side+"Types for "+kind+" "+name)
            }
        }
    }

    pdcr(name: string): PredicateDcr {
        const res = this.predicateDcrs[name];
        if (!res)
            throw new LoggedException('No such predicate descriptor ' + name);
        return res;
    }

    edcr(name: string): EntityDcr {
        const res = this.entityDcrs[name];
        if (!res)
            throw new LoggedException('No such entity descriptor ' + name);
        return res;
    }

    pdcrNames(): string[] {
        return Object.keys(this.predicateDcrs);
    }

    edcrNames(): string[] {
        return Object.keys(this.entityDcrs);
    }

    get allEntityDcrs(): EntityDcr[] {
        return Object.values(this.entityDcrs);
    }

    get allPredicateDcrs(): PredicateDcr[] {
        return Object.values(this.predicateDcrs);
    }

    toJSON() {
        return {
            packageName: this.semanticPackage.name,
            entities: Object.values(this.entityDcrs).map(e => e.toJSON()),
            predicates: Object.values(this.predicateDcrs).map(p => p.toJSON())
        };
    }

    exportSchema() {
        const composed=compositionOf(this.semanticPackage)
        if(composed&&!composed.current())throw Error('Composed schema topology changed')
        return {
            semanticPackage: this.semanticPackage.name,
            entities: Object.fromEntries(Object.entries(this.entityDcrs).map(([name, dcr]) => [name, {
                ...dcr.toJSON(), ...(this.entityMeanings.get(dcr)?{meaning:this.entityMeanings.get(dcr)}:{}), fields:Object.keys(this.entities.template(dcr) ?? {}),
                ancestors:this.entities.lineage(dcr).filter(t=>t!==dcr).map(t=>t.name)
            }])),
            predicates: Object.fromEntries(Object.entries(this.predicateDcrs).map(([name, dcr]) => [name, {
                ...dcr.toJSON(), ...(this.predicateMeanings.get(dcr)?{meaning:this.predicateMeanings.get(dcr)}:{}), payloadFields:Object.keys(this.predicates.template(dcr) ?? {}),
                ancestors:this.predicates.lineage(dcr).filter(t=>t!==dcr).map(t=>t.name)
            }])),
            tags: composed?{}:this.semanticPackage.tags?.toJSON() ?? {},
            ...(composed?{origins:[...composed.origins.keys()],tagsByOrigin:composed.tagsByOrigin()}: {})
        };
    }

    /** Initialize descriptor indexes with the collection that owns their lifetime. */
    async initializePredicateIndexes(collection: PredicateCollection): Promise<void> {
        if(this.semanticPackage.readOnly)throw Error("Read-only composed package cannot initialize physical indexes.")
        for (const dcr of Object.values(this.predicateDcrs)) {
            const name = dcr.collectionName || this.semanticPackage.name + ID_SEPARATOR + "_Predicates";
            if (name !== collection.name || !dcr.keys) continue;
            for (const entry of Object.values(dcr.keys)) {
                for (const key of Object.values(entry)) {
                    await collection.ensureIndex({sourceId: 1, [key]: 1, targetId: 1});
                    await collection.ensureIndex({targetId: 1, [key]: 1, sourceId: 1});
                }
            }
        }
    }
}
