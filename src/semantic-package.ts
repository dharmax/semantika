import {legacyNull} from "./utils/legacy-null.js";
/** Responsibility: Compose semantic package, ontology and concrete entity/predicate collections. Scope: Public semantic graph operations and collection readiness. */
import {RawOntology} from "./raw-ontology.js";
import {AbstractEntity} from "./abstract-entity.js";
import {validateArtifactTags,SemanticArtifact,type ArtifactKind} from "./semantic-artifact.js";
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
import {PackageComposition,attachComposition,compositionOf,inheritWritableOntology} from "./package-composition.js";
import {ParentReferenceGate,endpointIdentity,type ParentReference,type ParentReferenceAuthority} from "./parent-reference.js";

/**
 * A Semantic package represents and contains semantic artifacts and provides the API to manage them and query them.
 * Semantic packages can extend other semantic packages and thus logically be a super-set of their contents. Often
 * one semantic package is enough for an application, but not always.
 */
export class SemanticPackage {
    readonly ontology: Ontology;
    private readonly localTags?:TagTaxonomy;
    private readonly localStorage?:AbstractStorage;
    private readonly localCollections?:CollectionManager;
    readonly parents:SemanticPackage[];
    private readonly inheritedSchema?:ReturnType<typeof inheritWritableOntology>
    private readonly parentReferences?:ParentReferenceGate
    private localEntityDescriptor(d:EntityDcr){
        if(!this.inheritedSchema)return d
        const own=this.ontology.edcr(d.name)
        if(d===own||this.inheritedSchema.entities.get(d)===own)return own
        throw new RangeError('Unadmitted entity descriptor '+d.name)
    }
    private localPredicateDescriptor(d:PredicateDcr){
        const own=this.ontology.pdcr(d.name)
        if(!this.inheritedSchema||d===own||this.inheritedSchema.predicates.get(d)===own)return own
        throw new RangeError('Unadmitted predicate descriptor '+d.name)
    }
    get readOnly(){return !!compositionOf(this)}
    private requireLocal(){if(this.readOnly)throw Error("Read-only composed package has no local storage or writable artifacts; use a scoped query.")}
    get tags():TagTaxonomy{this.requireLocal();return this.localTags!}
    get storage():AbstractStorage{this.requireLocal();return this.localStorage!}
    private get collectionManager():CollectionManager{this.requireLocal();return this.localCollections!}
    static semanticPackages: { [name: string]: SemanticPackage } = {};

    /**
     * @param name name of semantic package
     * @param ontology the ontology associated with the SP
     * @param storage the storage for the semantic artifacts
     * @param parents optional parent semantic packages, that this one will extend
     * @param authorizeParentReference optional exact-reference authority; parented children deny foreign references without it
     */
    constructor(
        readonly name: string,
        ontology: RawOntology | undefined,
        storage: AbstractStorage | undefined,
        parents: SemanticPackage[] = [],
        authorizeParentReference?:ParentReferenceAuthority
    ) {
        if(ontology===undefined&&storage===undefined){
            const context=new PackageComposition(name,parents)
            this.parents=Object.freeze([...parents]) as unknown as SemanticPackage[]
            this.ontology=new Ontology(this,context.ontology)
            attachComposition(this,context)
            return // no own collection, tag registry, storage or global registration
        }
        if(!ontology||!storage)throw Error("A writable semantic package requires its ontology and storage.")
        this.parents=parents
        this.localStorage=storage
        this.inheritedSchema=parents.length?inheritWritableOntology(name,ontology,parents,storage):undefined
        this.ontology = new Ontology(this, this.inheritedSchema?.ontology??ontology);
        if(this.inheritedSchema)this.parentReferences=new ParentReferenceGate(this,this.inheritedSchema.topology,authorizeParentReference)
        this.localTags = new TagTaxonomy(this);
        this.localCollections = new CollectionManager(this, storage);
        SemanticPackage.semanticPackages[name] = this;
    }

    /** All real parent instances, including inherited ancestors, must be explicitly admitted. */
    static compose(name:string,admittedParents:readonly SemanticPackage[]):SemanticPackage{
        return new SemanticPackage(name,undefined,undefined,[...admittedParents])
    }

    async ready(): Promise<this> {
        const composed=compositionOf(this)
        if(composed)await composed.ready()
        else await this.tags.ready()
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
        this.requireLocal()
        id = id || (record?._id || record?.id);
        if (!id) return legacyNull<T>();
        this.parentReferences?.requireLocalId(id)
        const idSegments = id.split(ID_SEPARATOR);
        if (!eDcr) {
            if (!id) throw new Error("Need at least a fully qualified ID");
            eDcr = this.ontology.edcr(idSegments[idSegments.length - 2]);
        }
        if (!eDcr) return record;
        eDcr=this.localEntityDescriptor(eDcr)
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
        return e as T;
    }

    /**
     * internal
     */
    async loadEntityById<T>(id: string, ...projection: string[]): Promise<T> {
        this.requireLocal();await this.ready();
        const idSegments = id.split(ID_SEPARATOR);
        const entityTypeName = idSegments[idSegments.length - 2];
        const spName = idSegments[0];
        if(this.parentReferences)this.parentReferences.requireLocalId(id)
        else if (spName !== this.name) {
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

    /** Load a graph endpoint by its explicit persisted kind; legacy records are entities. */
    async loadArtifactById(id:string,kind:ArtifactKind,...projection:string[]):Promise<SemanticArtifact>{
        this.requireLocal();this.parentReferences?.requireLocalId(id)
        if(kind==="entity")return this.loadEntityById<AbstractEntity>(id,...projection)
        const packageName=id.split(ID_SEPARATOR)[0]
        const owner=this.parentReferences||packageName===this.name?this:SemanticPackage.findSemanticPackage(packageName)??this
        const artifact=await owner.predicateById(id)
        if(!artifact)throw new RangeError("Unknown predicate "+id)
        return artifact
    }

    async predicateById(pid: string): Promise<Predicate | null> {
        this.requireLocal();this.parentReferences?.requireLocalId(pid);await this.ready();
        for (const [col] of await this.predicateGroups()) {
            const record = await col.findById<IPredicateRecord>(pid);
            if (record) return new Predicate(this, record);
        }
        for (let parent of this.parentReferences?[]:this.parents) {
            let p = await parent.predicateById(pid);
            if (p) return p;
        }
        return null;
    }

    async predicateCollection(pDcr: PredicateDcr): Promise<PredicateCollection> {
        this.requireLocal();await this.ready();
        return this.collectionManager.predicateCollection(this.inheritedSchema?this.localPredicateDescriptor(pDcr):pDcr);
    }

    basicCollection(name: string, initFunc?: (col: ICollection) => void): Promise<ICollection> {
        return this.collectionManager.basicCollection(name, initFunc);
    }

    async createPredicate(
        source: SemanticArtifact,
        pDcr: PredicateDcr,
        target: SemanticArtifact,
        payload?: Object,
        selfKeys: Record<string, any> = {},
        tags?: (string | Tag)[]
    ): Promise<Predicate> {
        this.requireLocal()
        const from=endpointIdentity(source),to=endpointIdentity(target)
        await this.ready()
        pDcr=this.localPredicateDescriptor(pDcr)
        this.ontology.validateEndpoints(pDcr,from.type,to.type,from.kind,to.kind);
        // Parent and child relations use the same exact captured identity, never the
        // caller's later-mutated live endpoint object. Parent-scoped children validate
        // both kinds of endpoint in their actual owning collection.
        const parentRefs:ParentReference[]=[]
        for(const [side,ref] of [['source',from],['target',to]] as const){
            if(this.parentReferences){
                if(ref.parent!==this){
                    this.parentReferences.reference(ref,pDcr.keys?.[side])
                    await this.parentReferences.verify(ref)
                    parentRefs.push(ref)
                }else await this.parentReferences.verifyLocal(ref)
            }else if(ref.kind==="predicate"){
                const current=await ref.parent.predicateById(ref.id)
                if(!current||current.typeName()!==ref.type)throw new RangeError("Unknown predicate endpoint "+ref.id)
            }
        }
        const template=this.ontology.predicates.template(pDcr);
        if (template) payload=processTemplate(template,payload ?? {},false,false,pDcr.name);
        const pCol: PredicateCollection = await this.predicateCollection(pDcr);
        const pred: IPredicateRecord = {
            predicateName: pDcr.name,
            sourceId: from.id,
            sourceType: from.type,
            ...(from.kind==="predicate"?{sourceKind:"predicate" as const}:{}),
            targetId: to.id,
            targetType: to.type,
            ...(to.kind==="predicate"?{targetKind:"predicate" as const}:{}),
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
        const strictLocal=this.parentReferences!==undefined
        pDcr.keys && (await addKeys());

        // Authority is checked synchronously immediately before local mutation dispatch.
        for(const ref of parentRefs)this.parentReferences!.check(ref)
        try {
            const pid = <string>await pCol.append(pred);
            pred["id"] = pred._id = pid;
            return new Predicate(this, pred);
        } catch (e) {
            if (e instanceof DuplicateKeyError) throw new DuplicateKeyError(e.col, pDcr.name);
            throw e;
        }

        async function addKeys() {
            await addKeyForEntity("target", target,to);
            await addKeyForEntity("source", source,from);

            const recordKeys = Object.keys(pred);
            Object.keys(selfKeys).forEach(k => {
                if (recordKeys.includes(k) || k === "sourceKind" || k === "targetKind") throw new LoggedException(`Bad predicate self-key: ${k}`);
                pred[k] = selfKeys[k];
            });

            async function addKeyForEntity(sideName: "source"|"target", e: SemanticArtifact,ref:ParentReference) {
                const fieldNames = pDcr.keys?.[sideName];
                if (!fieldNames || !fieldNames.length) return;
                const artifact=strictLocal?await ref.parent.loadArtifactById(ref.id,ref.kind,...fieldNames):e
                const fields = await artifact.getFields(...fieldNames);
                Object.entries(fields).forEach(([f, v]) => {
                    pred[`_${sideName}_${f}`] = v;
                });
            }
        }
    }

    async deletePredicate(predicate: Predicate) {
        this.requireLocal();await this.ready();
        if(this.inheritedSchema&&predicate.semanticPackage!==this)throw new RangeError("Cannot delete a parent-owned predicate through the child")
        this.parentReferences?.requireLocalId(predicate.id)
        await this.deleteAllEntityPredicates(predicate.id)
        const pCol = await this.collectionManager.predicateCollection(predicate);
        return pCol.deleteById(predicate.id);
    }

    /** Erasing an artifact also removes predicates incident on its incident predicates.
     * Discover before deleting and visit by stable ID; old entity-only graphs work unchanged.
     * The owning semantic package is the deletion scope, as with original entity relationships.
     */
    async deleteAllEntityPredicates(entityId: string) {
        this.requireLocal();await this.ready();
        const groups=[...await this.predicateGroups()]
        const counts=new Map(groups.map(([col])=>[col,0]))
        const visited=new Set([entityId]),queue=[entityId]
        const incident:Array<{col:PredicateCollection,id:string}>=[]
        for(let i=0;i<queue.length;i++){
            const id=queue[i]
            for(const [col,names] of groups){
                const rows=await col.findSome<IPredicateRecord>({$or:[{sourceId:id},{targetId:id}],predicateName:{$in:names}})
                for(const row of rows){
                    const next=row._id??row.id
                    if(!next||visited.has(next))continue
                    visited.add(next);queue.push(next);incident.push({col,id:next})
                }
            }
        }
        for(const {col,id} of incident.reverse()){
            if(await col.deleteById(id))counts.set(col,counts.get(col)!+1)
        }
        const result=[...counts.values()]
        return result.length===1?result[0]:result
    }

    async findPredicates(
        incoming: boolean,
        predicate?: string | PredicateDcr,
        entityId?: string,
        opts: IFindPredicatesOptions = {}
    ): Promise<Predicate[]> {
        this.requireLocal();await this.ready();
        return <Promise<Predicate[]>>this.loadPredicates(incoming, predicate, entityId, opts, undefined);
    }

    async pagePredicates(
        incoming: boolean,
        predicate: string | PredicateDcr,
        entityId: string,
        opts: IFindPredicatesOptions = {},
        pagination: IReadOptions
    ): Promise<IReadResult> {
        this.requireLocal();await this.ready();
        return <Promise<IReadResult>>this.loadPredicates(incoming, predicate, entityId, opts, pagination);
    }

    private async predicateGroups(type?: PredicateDcr, exact=false) {
        const types=type ? this.ontology.predicates.family(this.inheritedSchema?this.localPredicateDescriptor(type):type,exact) : this.ontology.allPredicateDcrs;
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
    ): Promise<Predicate[] | IReadResult | SemanticArtifact[]> {
        const self = this;
        const predicateDcr = typeof pred === "string" ? this.ontology.pdcr(pred) : pred;
        const groups=await this.predicateGroups(predicateDcr,opts.exactTypes);
        const query:any={};
        const whichPeer = incoming ? "source" : "target";
        const whichSelf = !incoming ? "source" : "target";
        const selfId = whichSelf + "Id";
        if (entityId) query[selfId] = entityId;
        const peerKind=opts.peerKind??(opts.peerType&&opts.peerType!=="*"?"entity":undefined)
        if(peerKind==="predicate")query[whichPeer+"Kind"]="predicate"
        else if(peerKind==="entity")query.$or=[{[whichPeer+"Kind"]:"entity"},{[whichPeer+"Kind"]:null}]
        if (opts.peerType && opts.peerType !== "*")
            query[whichPeer + "Type"] = {$in: [opts.peerType].flat().flatMap(name =>
                peerKind==="predicate"?this.ontology.predicates.family(this.ontology.pdcr(name),opts.exactTypes).map(d=>d.name):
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
            if (opts.projection || opts.peerType || opts.peerKind || pagination?.entityOnly || fieldProjection.length) {
                for (let p of predicates) {
                    p.peerIsSource = incoming;
                    p.peerEntity = await self.loadArtifactById(p[whichPeer + "Id"],p[whichPeer+"Kind"]??"entity",...fieldProjection);
                }
            }
            return predicates.map(p => (pagination?.entityOnly ? p.peerEntity : new Predicate(self, p)));
        }
    }

    async predicatesBetween(
        source: SemanticArtifact | string,
        target: SemanticArtifact | string,
        bidirectional: boolean,
        predicateName?: string, exactTypes=false
    ): Promise<Predicate[]> {
        this.requireLocal();await this.ready();
        if (!source || !target) return [];
        const sourceId = typeof source==="string"?source:source.id;
        const targetId = typeof target==="string"?target:target.id;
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
        this.requireLocal();await this.ready();
        eDcr=this.localEntityDescriptor(eDcr)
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
        this.requireLocal();await this.ready();
        eDcr=this.localEntityDescriptor(eDcr)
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
        this.requireLocal();await this.ready();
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
        startId: string | SemanticArtifact,
        options: {
            maxDepth?: number;
            predicateTypes?: string[];
            exactTypes?: boolean;
            direction?: "outgoing" | "incoming" | "both";
            limit?: number;
        } = {}
    ): Promise<{ entities: AbstractEntity[]; predicates: Predicate[] }> {
        this.requireLocal();await this.ready();
        const rootId = typeof startId === "string" ? startId : startId.id;
        const maxDepth = options.maxDepth ?? 1;
        const direction = options.direction ?? "both";
        const limit = options.limit ?? 100;

        const allowed=options.predicateTypes && new Set(options.predicateTypes.flatMap(name=>
            this.ontology.predicates.family(this.ontology.pdcr(name),options.exactTypes).map(d=>d.name)));
        const visitedArtifactIds = new Set<string>()
        const visitedPredIds = new Set<string>()
        const entities:AbstractEntity[]=[]
        const predicates:Predicate[]=[]
        const addPredicate=(predicate:Predicate)=>{
            if(!visitedPredIds.has(predicate.id)){visitedPredIds.add(predicate.id);predicates.push(predicate)}
        }
        type Hop={id:string;kind:ArtifactKind}
        let root:SemanticArtifact|undefined
        if(typeof startId!=="string")root=startId
        else root=await this.predicateById(rootId)??await this.loadEntityById<AbstractEntity>(rootId)
        let queue:SemanticArtifact[]=root?[root]:[]
        let depth=0
        while(queue.length&&depth<=maxDepth){
            const next:SemanticArtifact[]=[]
            for(const artifact of queue){
                if(visitedArtifactIds.has(artifact.id)||visitedArtifactIds.size>=limit)continue
                visitedArtifactIds.add(artifact.id)
                if(artifact.artifactKind==="entity")entities.push(artifact as AbstractEntity)
                else addPredicate(artifact as Predicate)
                if(depth===maxDepth)continue
                const peers:Hop[]=[]
                if(artifact.artifactKind==="predicate"){
                    const predicate=artifact as Predicate
                    if(direction!=="outgoing")peers.push({id:predicate.sourceId,kind:predicate.sourceKind??"entity"})
                    if(direction!=="incoming")peers.push({id:predicate.targetId,kind:predicate.targetKind??"entity"})
                }
                const hops:Predicate[]=[]
                if(direction!=="incoming")hops.push(...await this.findPredicates(false,undefined,artifact.id))
                if(direction!=="outgoing")hops.push(...await this.findPredicates(true,undefined,artifact.id))
                for(const predicate of hops){
                    if(allowed&&!allowed.has(predicate.predicateName))continue
                    addPredicate(predicate)
                    const outgoing=predicate.sourceId===artifact.id
                    peers.push(outgoing?{id:predicate.targetId,kind:predicate.targetKind??"entity"}:
                        {id:predicate.sourceId,kind:predicate.sourceKind??"entity"})
                }
                for(const peer of new Map(peers.map(peer=>[peer.id,peer])).values()){
                    if(visitedArtifactIds.has(peer.id)||visitedArtifactIds.size+next.length>=limit)continue
                    const item=await this.loadArtifactById(peer.id,peer.kind)
                    if(item)next.push(item)
                }
            }
            queue=next;depth++
        }
        return { entities, predicates };
    }

    async findEntitiesByTag<T extends AbstractEntity = AbstractEntity>(
        tag: Tag | string,
        options: { includeDescendants?: boolean; exactTypes?: boolean; entityType?: string } = {}
    ): Promise<T[]> {
        this.requireLocal();await this.ready();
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
        this.requireLocal();await this.ready();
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

    basicCollection(name: string, initFunc?: (col: ICollection) => void): Promise<ICollection> {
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
