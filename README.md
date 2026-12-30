# 🌐 Semantika (`@dharmax/semantika`)
### *The Friendly, Multi-Model Semantic Graph Layer for Modern Apps & AI Agents*

[![npm version](https://img.shields.io/npm/v/@dharmax/semantika)](https://www.npmjs.com/package/@dharmax/semantika)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-blue.svg)](https://www.typescriptlang.org/)
[![Zero Bloat](https://img.shields.io/badge/Architecture-Zero%20Bloat%20%2F%20KISS-brightgreen.svg)]()
[![Runtime](https://img.shields.io/badge/Runtime-Node.js%20%7C%20Bun-orange.svg)]()
[![Storage](https://img.shields.io/badge/Storage-SQLite%20%7C%20Postgres%20%7C%20MongoDB-green.svg)]()

**Semantika** is a lightweight, zero-bloat semantic graph abstraction layer in TypeScript. It bridges the gap between relational/document databases (SQLite, PostgreSQL JSONB, MongoDB) and knowledge graphs—giving you **typed graph nodes (`AbstractEntity`)**, **first-class semantic edges (`Predicate`)**, **hierarchical ontology inheritance**, **peer-key query optimization**, and **schema validation** without the operational complexity or cost of dedicated graph databases (Neo4j, ArangoDB).

**1.0.1** — First-class relations between entities and predicates (including inherited mixed endpoint rules), strict TypeScript compilation, non-mutating reusable Mongo projections, and awaited PostgreSQL predicate indexes with safe literal field and table expressions. Existing null-on-missing runtime behavior remains compatible: `findOne`, `loadEntity`, `populate`, and optimistic-update failure paths may return `null` where the original generic declarations intentionally remain unchanged. Check those results before dereferencing, including from strict TypeScript consumers.

Qualification uses real SQLite, MongoDB 7 with drivers 6/7/8 (and Joi 17/18, Zod 3/4), and PostgreSQL 17.12/pg 8; the numerical validation, endpoint identity/cascade, and actual PostgreSQL duplicate-index recovery tests are not a claim of feature parity. PostgreSQL full-text search and graph-wide transactional semantics remain explicitly limited.


## 📦 Installation & Driver Matrix

SQLite requires no external database driver on Bun or Node 22+ with node:sqlite. Install MongoDB or PostgreSQL drivers only for the backend you use. npm install is also supported; Bun is the development and test runtime.

```bash
# Core (Includes embedded SQLite with zero external database dependencies)
bun add @dharmax/semantika

# Optional: Add PostgreSQL driver if using PostgresStore
bun add pg

# Optional: Add MongoDB driver if using MongoStore
bun add mongodb

# Recommended schema validation
bun add zod

# Existing Joi schemas remain supported
bun add joi
```

---

## ⚡ 60-Second Quickstart (Zero-Config SQLite)

Run immediately with zero database installation or Docker configuration:

```ts
import { 
    SemanticPackage, 
    SqliteStore, 
    AbstractEntity, 
    EntityDcr, 
    PredicateDcr 
} from '@dharmax/semantika';
import {z} from 'zod';

// 1. Define Entity Schemas
class Developer extends AbstractEntity {
    static template = {
        name: z.string().min(1),
        skill: z.string().default('Fullstack')
    };
    static readonly dcr = new EntityDcr(Developer, Developer.template);
}

class Project extends AbstractEntity {
    static template = {
        title: z.string().min(1)
    };
    static readonly dcr = new EntityDcr(Project, Project.template);
}

// 2. Define Predicates (Edges with mirrored target fields)
const maintains = new PredicateDcr('maintains', [], { target: ['title'] }, { role: z.string().optional() });

// 3. Initialize Package with In-Memory or File-Backed SQLite
const storage = new SqliteStore(':memory:'); // or new SqliteStore('./graph.db')
await storage.connect();

const sp = new SemanticPackage('main', {
    entityDcrs: [Developer.dcr, Project.dcr],
    predicateDcrs: [maintains]
}, storage);
await sp.ready();

// 4. Create Entities & Edges
const dev = await sp.createEntity<Developer>(Developer.dcr, { name: 'Alice', skill: 'AI & Systems' });
const proj = await sp.createEntity<Project>(Project.dcr, { title: 'AI Workflow' });

// Connect Alice -> maintains -> AI Workflow
const edge = await sp.createPredicate(dev, maintains, proj, { role: 'Lead Architect' });

// 5. Query Graph Connections (with automatic peer population)
const projects = await dev.outgoingPreds(maintains, { projection: ['title'] });
console.log(projects.map(p => ({ project: p.peer['title'], role: p.payload.role })));
// Output: [ { project: 'AI Workflow', role: 'Lead Architect' } ]
```

---

## 🧩 Core Concepts & Highlights

### 1. Zero-Join Mirrored Peer Keys (`pDcr.keys`)
In traditional multi-model systems, querying graph edges filtered by target node properties requires expensive multi-table joins. Semantika allows predicates to declare mirrored keys:
```ts
const worksFor = new PredicateDcr('worksFor', [], { target: ['companyName', 'industry'] });
```
When `sp.createPredicate(person, worksFor, company)` runs, Semantika copies `_target_companyName` and `_target_industry` directly onto the edge document and automatically indexes them. Edge lookups filter instantly without querying the node collections.

### 2. Semantic Predicate Inheritance
Predicates form ontology trees. Searching for an abstract relation automatically returns specialized sub-relations:
```ts
const contributesTo = new PredicateDcr('contributesTo');
const maintains = new PredicateDcr('maintains', []);
const fixesBugs = new PredicateDcr('fixesBugs', []);

// Define hierarchy
contributesTo.children = [maintains, fixesBugs];

// Querying 'contributesTo' automatically matches 'maintains' and 'fixesBugs'
const allContributions = await dev.outgoingPreds(contributesTo);
```

### 3. Native Optimistic Concurrency Control
Entities and collections enforce atomic optimistic locking via built-in `_version` tracking:
```ts
await entity.update({ status: 'in-review' }); // Atomically increments _version and updates _lastUpdate
```

### 4. Multi-Hop Graph Traversal (`sp.traverse`)
Extract entire subgraphs up to $N$-degrees away in a single declarative call:
```ts
const subgraph = await sp.traverse(rootEntityId, {
    maxDepth: 3,
    direction: 'both',
    predicateTypes: ['dependsOn', 'governs', 'implements']
});
// Returns { entities: [...], predicates: [...] }
```

### 5. Flexible Schema Validation (Joi, Zod, or Zero-Dep Functions)
Semantika supports Joi schemas, Zod schemas, or zero-dependency validator functions:
```ts
// Using zero-dependency custom validator
class Task extends AbstractEntity {
    static template = {
        summary: { validate: (v: any) => typeof v === 'string' ? { value: v } : { error: 'Must be string' } },
        priority: 'medium' // Plain default value
    };
    static readonly dcr = new EntityDcr(Task, Task.template);
}
```

---

## Indexed full-text search (MongoDB and SQLite)

Search actual text in a particular entity collection, independently of the tag taxonomy. Initialize the index explicitly once. Await setup before accepting searches; index conflicts are reported by MongoDB rather than silently dropping an index. On MongoDB, first predicate-collection access also awaits its default uniqueness and descriptor indexes before returning; existing duplicates cause an explicit initialization failure, not auto-repair.

```ts
const articles = await sp.collectionForEntityType(Article.dcr);
await articles.ensureIndex(
    { title: 'text', body: 'text' },
    { weights: { title: 8, body: 1 }, default_language: 'none', language_override: '_textSearchLanguage' }
);
const { items, totalFiltered } = await articles.searchText({
    query: 'moon',
    filter: { status: 'public' },
    from: 0, count: 20, language: 'none'
});
```

Each item is `{id, score}` with the backend’s native relevance score; order is decreasing score and then ID. The total and page use one filtered native query snapshot. Scores are backend- and index-specific, not directly comparable across collections or engines. Native BM25/textScore uses physical-index corpus statistics even when result IDs and totals are filtered; use independently scoped physical indexes for strong tenant isolation and avoid exposing raw scores as private corpus statistics. Hydrate the IDs as needed with existing entity APIs. Pass trusted application filters (authorization/visibility) before ranking and counting; never take raw filters directly from untrusted search input. Use one text index per physical collection and choose fields/weights appropriate to that entity type. The example uses `none` for multilingual exact word tokens, avoiding Mongo's default language override on records whose `language` field contains an unsupported language such as Hebrew. This is not stemming for Hebrew, arbitrary substring, typo matching, joined text, vector search or a taxonomy lookup. If omitted, query language uses the index's own language. SQLite uses FTS5 with the Unicode61 tokenizer and positive weighted BM25 (higher is more relevant). Explicit text index creation transactionally backfills existing scalar string fields; native triggers maintain it across ordinary and batch writes, deletion, restart and VACUUM. It supports 1–16 explicitly named text fields, optional positive weights and unstemmed language `none` only (the Mongo language override is accepted but has no effect in SQLite). Unquoted words use literal OR matching; double quotes delimit literal phrases. Punctuation is tokenized, not interpreted as FTS operators, prefix wildcards, negative search or column selectors. Filters support exact scalar/null values, bounded `$in` and `$or`, and existing tag `$all`; unknown filter syntax is rejected. The synchronous SQLite API cannot enforce query timeouts and explicitly rejects supplied `maxTimeMS`. Unconfigured SQLite collections and unsupported backends (including PostgreSQL) fail explicitly; no hidden collection scan fallback. Conflicting text index configuration is rejected rather than silently rebuilt. Run the native SQLite actor with `bun test tests/sqlite-text-search.spec.ts`. Run native Mongo actor tests against a disposable local server by setting `SEMANTIKA_TEST_MONGO=mongodb://127.0.0.1:27017` before `bun test`; with no URI supplied, Mongo tests are visibly skipped, not treated as successes.

## 🏷️ Durable Tags and Semantic Search

Tags are canonical names stored on artifacts. Their aliases, taxonomy and constraints live in a durable package registry. New artifact assignments must resolve to a registered tag; define tags first rather than creating semantic identities implicitly. After constructing a package, call `await sp.ready()` before synchronous taxonomy reads. Async package operations wait for readiness automatically.

```ts
const sp = new SemanticPackage('main', {
    entityDcrs: [Document.dcr], predicateDcrs: []
}, storage);
await sp.ready();

await sp.tags.define('Status', { abstract: true, exclusive: true });
await sp.tags.define('Draft', { parent: 'Status' });
await sp.tags.define('Published', {
    parent: 'Status',
    synonyms: { en: ['released'] },
    displayName: { fr: 'Publié' }
});

const doc = await sp.createEntity<Document>(Document.dcr, { title: 'Whitepaper' });
await doc.tag('Draft');
doc.hasTag('Status'); // true through taxonomy subsumption
await doc.tag('Published', { replace: true }); // one persisted update: Draft -> Published
```

`replace` only resolves conflicts among existing descendants of an exclusive ancestor. Abstract tags, antonyms, and two conflicting new tags still throw. Without `replace`, an exclusive-group conflict throws. `sp.tags.remove(name)` refuses to delete a tag still assigned to an artifact or referenced by the taxonomy.

Tag changes are awaitable. Use `sp.tags.update(name, changes)`, `tag.addParent(name)`, `tag.addSynonym(value)`, and `tag.setDisplayName(value, lang)`; synchronous mutation setters and `sp.tags.tag(name, options)` are gone. Exact alias lookup uses trimmed, Unicode-normalized, case-folded names. Aliases cannot collide across canonical tags. Declarative trees can be loaded durably with `await sp.tags.defineTaxonomy(tree)`.

Boolean tag queries still work:

```ts
const matches = doc.matchesTagQuery({
    and: ['Status', { not: 'Archived' }]
});
```

Semantic search is optional. The tag registry indexes known tags when configured and refreshes the derived vector index after tag changes. Search for arbitrary text does not create a tag.

```ts
import { InMemoryVectorStore } from '@dharmax/semantika';

await sp.tags.configureSearch({
    vectorStore: new InMemoryVectorStore(),
    embeddingProvider: { embed: async (text) => yourEmbedder(text) }
});
const hits = await sp.tags.search('gpu server', { limit: 10, minScore: 0.6 });
// [{ tag: Tag, match: 'exact' | 'semantic', score?: number }]
```

---

## 🤖 AI & Agentic Integration (LLM Context & Studio Tooling)

### 1. Machine-Readable Ontology Introspection
AI agents and visual editors can inspect the active ontology schema dynamically:
```ts
// Export complete ontology schema
const schema = sp.ontology.exportSchema();
console.log(JSON.stringify(schema, null, 2));
```

Include `sp.ontology.toJSON()` in prompts to describe available types and relations. Validate generated writes against the ontology; a prompt is not a validation guarantee.

### 2. Graph-RAG Subgraph Context Injection
```ts
// Extract localized knowledge graph around an entity
const subgraph = await sp.traverse('main_Ticket_xyz', { maxDepth: 2 });

const promptContext = `
Context Graph:
Entities: ${subgraph.entities.map(e => `${e.typeName()} (${e.id}): ${JSON.stringify(e)}`).join('\n')}
Relations: ${subgraph.predicates.map(p => `${p.sourceId} --[${p.predicateName}]--> ${p.targetId}`).join('\n')}
`;
```

---

## 💾 Storage Backends & Subpath Imports

Import specific stores cleanly via subpaths:

```ts
// Dedicated subpath imports
import { SqliteStore } from '@dharmax/semantika/sqlite';
import { PostgresStore } from '@dharmax/semantika/postgres';
import { MongoStore } from '@dharmax/semantika/mongo';
```

| Backend | Driver | Configuration Example | Ideal For |
| :--- | :--- | :--- | :--- |
| **`SqliteStore`** | `bun:sqlite` / `node:sqlite` / `better-sqlite3` | `new SqliteStore('./data.db')` or `new SqliteStore(':memory:')` | Embedded apps, CLI tools (`aiwf`), tests, desktop apps |
| **`PostgresStore`** | `pg` (JSONB with GIN indexing) | `new PostgresStore({ connectionString: 'postgres://...' })` | Enterprise relational setups, cloud backends |
| **`MongoStore`** | `mongodb` (Native BSON) | `new MongoStore('mongodb://localhost/db')` | Distributed microservices, high-throughput document graphs |

---

## 📜 API Cheat Sheet

### Entity DSL (`AbstractEntity`)
- `entity.outgoingPreds(pDcr, opts)` / `entity.incomingPreds(pDcr, opts)`
- `entity.outgoingPredsPaging(pDcr, opts, pagination)` / `entity.incomingPredsPaging(...)`
- `entity.p.o(...)` / `entity.p.i(...)` (Shorthand graph navigation)
- `entity.getFieldRecursive(fieldName, accumulate)` (Deep hierarchical property inheritance)
- `entity.drill(inDepth, outDepth)` (Recursive connection graph population)
### Tag & Artifact Tagging DSL
- `await sp.ready()` before synchronous taxonomy reads
- `await sp.tags.define(name, options)` / `await sp.tags.update(name, changes)` / `await sp.tags.remove(name)`
- `await sp.tags.defineTaxonomy(tree)` for a durable declarative tree
- `sp.tags.get(nameOrAlias)` / `sp.tags.all()` for read-only registry access
- `await artifact.tag(...tags, { replace: true })` / `await artifact.untag(...tags)`
- `artifact.hasTag(tag, { exact? })` / `artifact.matchesTagQuery(query)`
- `tag.parents` / `tag.children` / `tag.ancestors` / `tag.descendants`
- `await tag.addParent(parent)` / `await tag.addSynonym(synonym)` / `await tag.setDisplayName(name, lang)`
- `await sp.tags.configureSearch({ vectorStore, embeddingProvider })` / `await sp.tags.search(query, options)`

### Package DSL (`SemanticPackage`)
- `sp.createEntity(eDcr, fields, superSetAllowed?, cutExtraFields?, tags?)`
- `sp.createPredicate(source, pDcr, target, payload?, selfKeys?, tags?)`
- `sp.loadEntity(id, eDcr?, ...projection)`
- `sp.loadEntityById(id, ...projection)`
- `sp.findEntitiesByTag(tag, opts)` / `sp.findPredicatesByTag(tag, opts)`
- `sp.predicatesBetween(source, target, bidirectional?, predicateName?)`
- `sp.traverse(startId, { maxDepth, predicateTypes, direction, limit })`

---

## ⚖️ License
MIT © Dharmax

## Descriptor inheritance

Declare entity parents through `child.parents.push(parent)`. For a predicate, include the same child descriptor in each parent's children. Finish defining the graph before constructing the package. Multiple inheritance contributes a common ancestor once. The constructor rejects cycles, unregistered entity parents and conflicting field definitions. Reuse the same validator instance for the same constraint.

- `ontology.entities` and `ontology.predicates` expose `family` (self and descendants), `lineage` (ancestors and self) and `template` (effective fields). Schema export includes ancestors.
- Type filters include descendants in tag searches, peer loading, traversal and predicate discovery. Use `exactTypes: true` for concrete matches. The final argument to `predicatesBetween` is the exact flag. Tag descent is independent and controlled by `includeDescendants`. Paging requires one physical predicate collection.
- Declare predicate endpoint constraints in the fifth constructor argument, e.g. `{sourceTypes:['Observation'],targetTypes:['Person','Device']}`. Each list accepts any of its types or descendants. All inherited lists must hold. Payload templates now validate writes, including missing required fields. Supply the complete replacement payload on change.
- Before upgrading, check for payloads with undeclared fields and types whose explicit names differ from their class names. The default physical collection now follows the descriptor name. For an existing nonshared table set the original collectionName explicitly before opening the package. Distinct entity types require distinct storage collections.

Run `bun test tests/inheritance.spec.ts` for a SQLite example with two diamond hierarchies.

## First-class predicate endpoints

A claim, relationship or observation can itself be the subject or object of another relationship. Predicates are artifacts, not merely links between entities. For example, a source supports an assertion, and a later assertion contradicts that assertion.

```ts
const supports = new PredicateDcr('supports', [], undefined, undefined, {
    sourceTypes: ['Developer'],
    targetPredicateTypes: ['maintains']
});
// Include supports in predicateDcrs when constructing the package.
const evidence = await sp.createPredicate(dev, supports, edge, {});
const assertion = await evidence.getTarget<Predicate>();
const supporters = await assertion.incomingPreds(supports);
const assertions = await dev.outgoingPreds(supports, {
    peerKind: 'predicate', peerType: 'maintains', projection: ['payload']
});
console.log(assertions[0]?.peerArtifact?.id);
```

Import `Predicate` alongside the classes above. Both endpoints may be predicates; use `sourcePredicateTypes` and `targetPredicateTypes` to constrain them. Entity constraints (`sourceTypes` / `targetTypes`) and predicate constraints on the same side act as alternatives by artifact kind; inherited restrictions still all apply. No endpoint restriction permits either kind. `sourceKind` and `targetKind` distinguish predicate endpoints from entities, including types with identical names. Old records without these fields remain entity endpoints; no data migration is required. Without an explicit `peerKind`, legacy `peerType` filters use entity types. Use `peerArtifact` or parameterized endpoint getters for mixed graphs; `peer` retains its legacy entity type.

Traversal accepts an entity or predicate as its starting artifact and returns the existing entities/predicates result shape. Erasing an artifact cascades through relationships referencing that artifact, including relationships referencing its incident predicates. This operates within the owning package; it is not a cross-package transactional graph deletion.

## Declarative semantic query (read-only)

`query(sp, plan, scope)` uses registered descriptors, typed entity/predicate bindings, declared field/payload comparisons, existing tag Boolean queries and one direct or anchored directed relation. It returns an opaque pageable view of exact IDs/versions, projected values and predicate witnesses; no AI or raw generated database queries required.

```ts
import {query, finiteQueryScope} from '@dharmax/semantika'
// refs is your host's already-authorized semantic projection (kind/id/type, allowed fields).
const scope = finiteQueryScope(refs, currentRevision, {complete: true})
const view = await query(sp, {
  version: 1,
  bind: [{as: 'article', kind: 'entity', type: 'Article', tags: {has: 'Research'}}],
  select: [{as: 'article', fields: ['title']}]
}, scope)
const page = await view.page({limit: 20})
view.dispose()
```

Host owns authorization and current revision (advance on relevant material/permission/ontology change; undefined when unavailable). Finite scope is a bounded first adapter, not mandatory whole-graph enumeration; a trusted bounded native-filtered source can implement `SemanticQueryScope`. No hidden counts, foreign package references, writes, arbitrary multihop or aggregate. Statuses distinguish complete authorized-domain coverage, limited, more, stale and unavailable. See [semantic query contract](docs/semantic-query.md) and `tests/semantic-query.spec.ts`.

## Development

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
bun test
# Run Mongo-backed stories with a disposable local Mongo server:
SEMANTIKA_TEST_MONGO=mongodb://127.0.0.1:27017 bun test
```

Zod 3/4 and existing Joi 17/18 fields are accepted through synchronous structural validation. Defaults and transforms run on creation; updates validate supplied fields. Async schema refinements are not supported. See [architecture and remaining work](docs/ROADMAP.md) for maintenance boundaries.
