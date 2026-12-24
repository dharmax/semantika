/** Responsibility: Compose semantic package, ontology and concrete entity/predicate collections. Scope: Public semantic graph operations and collection readiness. */
import {RawOntology} from "./raw-ontology.js";
import {AbstractEntity} from "./abstract-entity.js";
import {validateArtifactTags} from "./semantic-artifact.js";
import {LoggedException} from "./utils/logged-exception.js";
import {IFindPredicatesOptions, IReadOptions, IReadResult} from "./types.js";
import {Predicate} from "./predicate.js";
import {AbstractStorage, DuplicateKeyError, ICollection, IPhysicalCollection} from "./storage/index.js";
import {ID_SEPARATOR} from "./utils/constants.js";
import {Ontology} from "./ontology.js";
import {processTemplate} from "./utils/template-processor.js";
import {ProjectionItem} from "./projection.js";
import {EntityDcr, PredicateDcr} from "./descriptors.js";
import {Mutex} from "./utils/mutex.js";
import {ArtifactCollection} from "./artifact-collection.js";
import {EntityCollection} from "./entities-collection.js";
import {IPredicateRecord, PredicateCollection} from "./predicates-collection.js";
import {Tag, TagTaxonomy} from "./tag.js";
import {evaluateTagQuery, TagQueryExpression} from "./tag-query.js";

/**
 * A Semantic package represents and contains semantic artifacts and provides the API to manage them and query them.
 * Semantic packages can extend other semantic packages and thus logically be a super-set of their contents. Often
 * one semantic package is enough for an application, but not always.
 */
export class SemanticPackage {
    readonly ontology: Ontology;
    readonly tags: TagTaxonomy;
    private collectionManager: CollectionManager;
    static semanticPackages: { [name: string]: SemanticPackage } = {};

    /**
     * @param name name of semantic package
     * @param ontology the ontology associated with the SP
     * @param storage the storage for the semantic artifacts
     * @param parents optional parent semantic packages, that this one will extend
     */
    constructor(
        readonly name: string,
        ontology: RawOntology,
        readonly storage: AbstractStorage,
        readonly parents: SemanticPackage[] = []
    ) {
        this.ontology = new Ontology(this, ontology);
        this.tags = new TagTaxonomy(this);
        this.collectionManager = new CollectionManager(this, storage);
        SemanticPackage.semanticPackages[name] = this;
    }

    async ready(): Promise<this> {
        await this.tags.ready();
        return this;
    }

    static findSemanticPackage(name: string): SemanticPackage {
        return SemanticPackage.semanticPackages[name];
    }

    /**
     * Internal
     * Create an entity instance from a record and possibly from id only. If it is not an entity, it just returns the record unchanged.
     */
    makeEntity<T extends AbstractEntity>(eDcr?: EntityDcr, id?: string, record?: any): T {
        id = id || (record?._id || record?.id);
        if (!id) return null;
        const idSegments = id.split(ID_SEPARATOR);
        if (!eDcr) {
            if (!id) throw new Error("Need at least a fully qualified ID");
            eDcr = this.ontology.edcr(idSegments[idSegments.length - 2]);
        }
        if (!eDcr) return record;
        const rType = idSegments[idSegments.length - 2];
        if (rType && rType !== eDcr.name)
            throw `Requested entity type ${eDcr.name} does not match entity's record of type ${rType}.`;
        // @ts-ignore
        let e = new eDcr.clazz(this, id);
        Object.defineProperty(e,"dcr",{value:eDcr,configurable:true});
        if (record) {
            Object.assign(e, { id, _version: record._version || 1 }, record);
            if (record._tags && Array.isArray(record._tags)) {
                e._tags = [...record._tags];
            }
        } else {
            Object.assign(e, { id, _version: 1 });
        }
        return e;
    }

    /**
     * internal
     */
    async loadEntityById<T>(id: string, ...projection: string[]): Promise<T> {
        await this.ready();
        const idSegments = id.split(ID_SEPARATOR);
        const entityTypeName = idSegments[idSegments.length - 2];
        const spName = idSegments[0];
        if (spName !== this.name) {
            const foreignSp = SemanticPackage.findSemanticPackage(spName);
            if (foreignSp) {
                return foreignSp.loadEntityById(id, ...projection);
            }
        }

        const eDcr = this.ontology.edcr(entityTypeName);
        if (!eDcr) throw new Error(`No such entity type ${entityTypeName}`);
        // @ts-ignore
        return this.loadEntity(id, eDcr, ...projection);
    }

    async predicateById(pid: string): Promise<Predicate | null> {
        await this.ready();
        for (const [col] of await this.predicateGroups()) {
            const record = await col.findById<IPredicateRecord>(pid);
            if (record) return new Predicate(this, record);
        }
        for (let parent of this.parents) {
            let p = await parent.predicateById(pid);
            if (p) return p;
        }
        return null;
    }

    async predicateCollection(pDcr: PredicateDcr): Promise<PredicateCollection> {
        await this.ready();
        return this.collectionManager.predicateCollection(pDcr);
    }

    basicCollection(name: string, initFunc?: (col: ICollection) => void): Promise<ICollection> {
        return this.collectionManager.basicCollection(name, initFunc);
    }

    async createPredicate(
        source: AbstractEntity,
        pDcr: PredicateDcr,
        target: AbstractEntity,
        payload?: Object,
        selfKeys: Record<string, any> = {},
        tags?: (string | Tag)[]
    ): Promise<Predicate> {
        await this.ready();
        this.ontology.validateEndpoints(pDcr,source.typeName(),target.typeName());
        const template=this.ontology.predicates.template(pDcr);
        if (template) payload=processTemplate(template,payload ?? {},false,false,pDcr.name);
        const pCol: PredicateCollection = await this.predicateCollection(pDcr);
        const pred: IPredicateRecord = {
            predicateName: pDcr.name,
            sourceId: source.id,
            sourceType: source.typeName(),
            targetId: target.id,
            targetType: target.typeName(),
            payload: payload,
            timestamp: Date.now()
        };
        if (tags && tags.length > 0) {
            const rawNames = tags.map(t => {
                if (typeof t !== "string") return t.name;
                const tagObj = this.tags?.get(t);
                return tagObj ? tagObj.name : t;
            });
            validateArtifactTags(this.tags, rawNames, rawNames);
            pred._tags = rawNames;
        }
        pDcr.keys && (await addKeys());

        try {
            const pid = <string>await pCol.append(pred);
            pred["id"] = pred._id = pid;
            return new Predicate(this, pred);
        } catch (e) {
            if (e instanceof DuplicateKeyError) throw new DuplicateKeyError(e.col, pDcr.name);
            throw e;
        }

        async function addKeys() {
            await addKeyForEntity("target", target);
            await addKeyForEntity("source", source);

            const recordKeys = Object.keys(pred);
            Object.keys(selfKeys).forEach(k => {
                if (recordKeys.includes(k)) throw new LoggedException(`Bad predicate self-key: ${k}`);
                pred[k] = selfKeys[k];
            });

            async function addKeyForEntity(sideName: string, e: AbstractEntity) {
                const fieldNames = pDcr.keys[sideName];
                if (!fieldNames || !fieldNames.length) return;
                const fields = await e.getFields(...fieldNames);
                Object.entries(fields).forEach(([f, v]) => {
                    pred[`_${sideName}_${f}`] = v;
                });
            }
        }
    }

    async deletePredicate(predicate: Predicate) {
        await this.ready();
        const pCol = await this.collectionManager.predicateCollection(predicate);
        return pCol.deleteById(predicate.id);
    }

    async deleteAllEntityPredicates(entityId: string) {
        await this.ready();
        const counts=[];
        for (const [col] of await this.predicateGroups())
            counts.push(await col.deleteByQuery({$or: [{ sourceId: entityId }, { targetId: entityId }]}));
        return counts.length===1 ? counts[0] : counts;
    }

    async findPredicates(
        incoming: boolean,
        predicate?: string | PredicateDcr,
        entityId?: string,
        opts: IFindPredicatesOptions = {}
    ): Promise<Predicate[]> {
        await this.ready();
        return <Promise<Predicate[]>>this.loadPredicates(incoming, predicate, entityId, opts, null);
    }

    async pagePredicates(
        incoming: boolean,
        predicate: string | PredicateDcr,
        entityId: string,
        opts: IFindPredicatesOptions = {},
        pagination: IReadOptions
    ): Promise<IReadResult> {
        await this.ready();
        return <Promise<IReadResult>>this.loadPredicates(incoming, predicate, entityId, opts, pagination);
    }

    private async predicateGroups(type?: PredicateDcr, exact=false) {
        const types=type ? this.ontology.predicates.family(type,exact) : this.ontology.allPredicateDcrs;
        const byCollection=new Map<string,PredicateDcr[]>();
        for (const d of types) {
            const key=d.collectionName || this.name+ID_SEPARATOR+"_Predicates";
            if (!byCollection.has(key)) byCollection.set(key,[]);
            byCollection.get(key)!.push(d);
        }
        const groups=new Map<PredicateCollection,string[]>();
        for (const group of byCollection.values())
            groups.set(await this.predicateCollection(group[0]),group.map(d=>d.name));
        return groups;
    }

    private async loadPredicates(
        incoming: boolean,
        pred?: string | PredicateDcr,
        entityId?: string,
        opts: IFindPredicatesOptions = {},
        pagination?: IReadOptions
    ): Promise<Predicate[] | IReadResult | AbstractEntity[]> {
        const self = this;
        const predicateDcr = typeof pred === "string" ? this.ontology.pdcr(pred) : pred;
        const groups=await this.predicateGroups(predicateDcr,opts.exactTypes);
        const query:any={};
        const whichPeer = incoming ? "source" : "target";
        const whichSelf = !incoming ? "source" : "target";
        const selfId = whichSelf + "Id";
        if (entityId) query[selfId] = entityId;
        if (opts.peerType && opts.peerType !== "*")
            query[whichPeer + "Type"] = {$in: [opts.peerType].flat().flatMap(name =>
                this.ontology.entities.family(this.ontology.edcr(name),opts.exactTypes).map(d=>d.name))};
        if (opts.peerId) query[whichPeer + "Id"] = opts.peerId;

        const fieldProjection = ((pagination && pagination.projection) || []).concat(opts.projection || []);
        pagination && delete pagination.projection;

        if (opts.tagQuery && pagination) {
            const originalFilter = pagination.filterFunction;
            const expand = opts.expandTaxonomy ?? true;
            pagination.filterFunction = async (items: any[]) => {
                if (originalFilter) items = await originalFilter(items);
                return items.filter(p => {
                    const itemTags = new Set<string>(p._tags || []);
                    return evaluateTagQuery(itemTags, opts.tagQuery!, expand ? self.tags : undefined);
                });
            };
        }

        if (pagination) {
            if (!groups.size) return {items:[],total:0,totalFiltered:0};
            if (groups.size>1) throw Error('Paging needs predicates from a single physical collection');
            const [[pCol,names]]=groups;
            let rr: IReadResult = await pCol.load(pagination, {...query,predicateName:{$in:names}});
            rr.items = await enrich(<IPredicateRecord[]>rr.items);
            return rr;
        } else {
            const predicates: IPredicateRecord[] = [];
            for (const [col,names] of groups)
                predicates.push(...await col.findSome<IPredicateRecord>({...query,predicateName:{$in:names}}));
            return <Predicate[]>await enrich(predicates);
        }

        async function enrich(predicates: IPredicateRecord[]) {
            if (opts.tagQuery) {
                const expand = opts.expandTaxonomy ?? true;
                predicates = predicates.filter(p => {
                    const itemTags = new Set<string>(p._tags || []);
                    return evaluateTagQuery(itemTags, opts.tagQuery!, expand ? self.tags : undefined);
                });
            }
            if (opts.projection || opts.peerType) {
                for (let p of predicates) {
                    p.peerIsSource = incoming;
                    p.peerEntity = await self.loadEntityById(p[whichPeer + "Id"], ...fieldProjection);
                }
            }
            return predicates.map(p => (pagination?.entityOnly ? p.peerEntity : new Predicate(self, p)));
        }
    }

    async predicatesBetween(
        source: AbstractEntity | string,
        target: AbstractEntity | string,
        bidirectional: boolean,
        predicateName?: string, exactTypes=false
    ): Promise<Predicate[]> {
        await this.ready();
        if (!source || !target) return [];
        const sourceId = source["id"] || source;
        const targetId = target["id"] || target;
        const query: any = {};
        if (bidirectional) {
            query.$or = [{ sourceId, targetId }, { targetId: sourceId, sourceId: targetId }];
        } else {
            query.sourceId = sourceId;
            query.targetId = targetId;
        }
        const result:Predicate[]=[];
        for (const [col,names] of await this.predicateGroups(predicateName ? this.ontology.pdcr(predicateName) : undefined,exactTypes)) {
            const records=await col.findSome<IPredicateRecord>({...query,predicateName:{$in:names}});
            result.push(...records.map(rec=>new Predicate(this,rec)));
        }
        return result;
    }

    async collectionForEntityType(
        eDcr: EntityDcr,
        initFunc?: (col: EntityCollection) => void
    ): Promise<EntityCollection> {
        await this.ready();
        initFunc = initFunc || eDcr.initializer;
        return this.collectionManager.entityCollection(initFunc, eDcr);
    }

    async createEntity<T extends AbstractEntity>(
        eDcr: EntityDcr,
        fields: Object,
        superSetAllowed = false,
        cutExtraFields = true,
        tags?: (string | Tag)[]
    ): Promise<T> {
        await this.ready();
        const rawTags = tags || (fields as any)?._tags;
        fields = processTemplate(this.ontology.entities.template(eDcr), fields, superSetAllowed, cutExtraFields, eDcr.name);
        const record = { ...fields } as any;
        if (rawTags && Array.isArray(rawTags)) {
            const rawNames = rawTags.map(t => {
                if (typeof t !== "string") return t.name;
                const tagObj = this.tags?.get(t);
                return tagObj ? tagObj.name : t;
            });
            validateArtifactTags(this.tags, rawNames, rawNames);
            record._tags = rawNames;
        }
        const col = await this.collectionForEntityType(eDcr);
        let id = await col.append(record);
        return <T>this.makeEntity(eDcr, id, record);
    }

    async loadEntity<T extends AbstractEntity>(
        entityId: any,
        eDcr?: EntityDcr,
        ...projection: ProjectionItem[]
    ): Promise<T> {
        await this.ready();
        if (!entityId) throw new LoggedException("No entity id!");
        let e = <T>this.makeEntity(eDcr, entityId);
        return e.populate(...projection);
    }

    /**
     * Traverses the graph from a starting entity up to maxDepth hops.
     * Ideal for AI context extraction and visual graph renderers.
     * @param startId starting entity or entity ID
     * @param options maxDepth, predicateTypes, direction, limit
     */
    async traverse(
        startId: string | AbstractEntity,
        options: {
            maxDepth?: number;
            predicateTypes?: string[];
            exactTypes?: boolean;
            direction?: "outgoing" | "incoming" | "both";
            limit?: number;
        } = {}
    ): Promise<{ entities: AbstractEntity[]; predicates: Predicate[] }> {
        await this.ready();
        const rootId = typeof startId === "string" ? startId : startId.id;
        const maxDepth = options.maxDepth ?? 1;
        const direction = options.direction ?? "both";
        const limit = options.limit ?? 100;

        const allowed=options.predicateTypes && new Set(options.predicateTypes.flatMap(name=>
            this.ontology.predicates.family(this.ontology.pdcr(name),options.exactTypes).map(d=>d.name)));
        const visitedEntityIds = new Set<string>([rootId]);
        const visitedPredIds = new Set<string>();
        const entities: AbstractEntity[] = [];
        const predicates: Predicate[] = [];

        try {
            const rootEntity = await this.loadEntityById<AbstractEntity>(rootId);
            if (rootEntity) entities.push(rootEntity);
        } catch {}

        let currentQueue = [rootId];
        let currentDepth = 0;

        while (currentQueue.length > 0 && currentDepth < maxDepth && entities.length < limit) {
            const nextQueue: string[] = [];
            for (const currentId of currentQueue) {
                const hops: Predicate[] = [];
                if (direction === "outgoing" || direction === "both") {
                    const out = await this.findPredicates(false, undefined, currentId);
                    hops.push(...out);
                }
                if (direction === "incoming" || direction === "both") {
                    const inc = await this.findPredicates(true, undefined, currentId);
                    hops.push(...inc);
                }

                for (const pred of hops) {
                    if (allowed && !allowed.has(pred.predicateName)) {
                        continue;
                    }
                    if (!visitedPredIds.has(pred.id)) {
                        visitedPredIds.add(pred.id);
                        predicates.push(pred);
                    }

                    const peerId = pred.sourceId === currentId ? pred.targetId : pred.sourceId;
                    if (!visitedEntityIds.has(peerId) && entities.length < limit) {
                        visitedEntityIds.add(peerId);
                        nextQueue.push(peerId);
                        try {
                            const peerEntity = await this.loadEntityById<AbstractEntity>(peerId);
                            if (peerEntity) entities.push(peerEntity);
                        } catch {}
                    }
                }
            }
            currentQueue = nextQueue;
            currentDepth++;
        }

        return { entities, predicates };
    }

    async findEntitiesByTag<T extends AbstractEntity = AbstractEntity>(
        tag: Tag | string,
        options: { includeDescendants?: boolean; exactTypes?: boolean; entityType?: string } = {}
    ): Promise<T[]> {
        await this.ready();
        const tagObj = typeof tag === "string" ? this.tags.get(tag) : tag;
        const canonicalName = tagObj ? tagObj.name : (typeof tag === "string" ? tag : tag.name);
        const targetTags = new Set<string>([canonicalName]);
        if (typeof tag === "string") targetTags.add(tag);
        if (options.includeDescendants && tagObj) {
            for (const d of tagObj.descendants) targetTags.add(d.name);
        }

        const eDcrs = options.entityType
            ? this.ontology.entities.family(this.ontology.edcr(options.entityType),options.exactTypes)
            : this.ontology.allEntityDcrs;

        const query = { _tags: { $in: Array.from(targetTags) } };
        const results: T[] = [];
        for (const eDcr of eDcrs) {
            const col = await this.collectionForEntityType(eDcr);
            const found = await col.findSome<any>(query);
            for (const item of found) {
                results.push(this.makeEntity<T>(eDcr, item._id || item.id, item));
            }
        }
        return results;
    }

    async findPredicatesByTag(
        tag: Tag | string,
        options: { includeDescendants?: boolean; exactTypes?: boolean; predicateName?: string } = {}
    ): Promise<Predicate[]> {
        await this.ready();
        const tagObj = typeof tag === "string" ? this.tags.get(tag) : tag;
        const canonicalName = tagObj ? tagObj.name : (typeof tag === "string" ? tag : tag.name);
        const targetTags = new Set<string>([canonicalName]);
        if (typeof tag === "string") targetTags.add(tag);
        if (options.includeDescendants && tagObj) {
            for (const d of tagObj.descendants) targetTags.add(d.name);
        }

        const type=options.predicateName ? this.ontology.pdcr(options.predicateName) : undefined;
        const results: Predicate[] = [];
        for (const [col,names] of await this.predicateGroups(type,options.exactTypes)) {
            const found=await col.findSome<IPredicateRecord>({
                _tags:{$in:Array.from(targetTags)},predicateName:{$in:names}
            });
            for (const item of found) results.push(new Predicate(this,item));
        }
        return results;
    }
}

class CollectionManager {
    collectionMutex = new Mutex();
    collections: { [name: string]: ArtifactCollection } = {};

    constructor(private semanticPackage: SemanticPackage, private storage: AbstractStorage) {}

    entityCollection(
        initFunc: (col: EntityCollection) => void,
        eDcr: EntityDcr
    ): EntityCollection | Promise<EntityCollection> {
        const collectionName = this.semanticPackage.name + ID_SEPARATOR + (eDcr.collectionName || eDcr.name);
        return this.collectionForName(collectionName, false, c =>
            this.storage.makeEntityCollection(c, eDcr, initFunc, this.semanticPackage)
        );
    }

    basicCollection(name: string, initFunc: (col: ICollection) => void): Promise<ICollection> {
        const collectionName = this.semanticPackage.name + ID_SEPARATOR + name;
        return this.collectionForName(collectionName, false, c => this.storage.makeBasicCollection(c, initFunc));
    }

    async predicateCollection(p?: Predicate | string | PredicateDcr): Promise<PredicateCollection> {
        const pDcr = typeof p === "string" ? undefined : p instanceof PredicateDcr ? p : p?.dcr;
        const collectionName = typeof p === "string" ? p
            : pDcr?.collectionName || this.semanticPackage.name + ID_SEPARATOR + "_Predicates";
        return this.collectionForName(collectionName, true, async c => {
            const col = this.storage.makePredicateCollection(this.semanticPackage, c);
            await col.indexesReady();
            if (typeof p === "string") await predicateInitFunction(col);
            await this.semanticPackage.ontology.initializePredicateIndexes(col);
            return col;
        });
    }

    async collectionForName<T extends ArtifactCollection>(
        name: string,
        forPredicate: boolean,
        wrapper: (pc: IPhysicalCollection) => ArtifactCollection | Promise<ArtifactCollection>
    ): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.collectionMutex.lock(() => {
                let col = this.collections[name];
                if (col) {
                    this.collectionMutex.release();
                    resolve(col as T);
                } else {
                    this.storage
                        .getPhysicalCollection(name, forPredicate)
                        .then(async physicalCollection => {
                            const newCollection = await wrapper(physicalCollection);
                            this.collections[name] = newCollection;
                            this.collectionMutex.release();
                            resolve(newCollection as T);
                        })
                        .catch(e => {
                            this.collectionMutex.release();
                            reject(e);
                        });
                }
            });
        });
    }
}

const predicateInitFunction = async (col: any) => {
    await col.ensureIndex(
        {
            predicateName: 1,
            sourceId: 1,
            targetType: 1
        },
        {}
    );
    await col.ensureIndex(
        {
            predicateName: 1,
            targetId: 1,
            sourceType: 1
        },
        {}
    );
    await col.ensureIndex(
        {
            sourceId: 1,
            keys: 1
        },
        {}
    );
    await col.ensureIndex(
        {
            targetId: 1,
            keys: 1
        },
        {}
    );
    await col.ensureIndex(
        {
            sourceId: 1,
            targetId: 1,
            predicateName: 1
        },
        {}
    );
};
