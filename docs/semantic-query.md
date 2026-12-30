# Semantic Query — small deterministic facility, optional AI translation

## Decision (30 December 2026)

No new repository or database. The deterministic query layer belongs in Semantika, as a small public module/export, using its existing semantic package, ontology, predicates (including predicate endpoints), tags, collections and storage interfaces. An optional model-agnostic query interpreter can be a thin helper/port in the same package; it is not a mandatory runtime or a separate framework. Host applications provide their ontology, permitted context, current authority, model and presentation. Semantika does not acquire domain-specific concepts or infer facts from prompts.

## 1. Reuse before adding

Current upstream 1.0.1 master `855b3be` has native SQLite FTS5 and Mongo text search through optional `ICollection.searchText`, `IVectorStore` / `IEmbeddingProvider`, boolean taxonomy queries, descriptor inheritance and typed entity/predicate endpoints, `SemanticPackage.findPredicates`, `predicatesBetween`, `traverse`, tag and artifact reads. These are source-verified facilities, not a new runtime qualification. Do not duplicate them, add a search store, or import concrete Mongo/SQLite drivers into the query layer. Existing `traverse` limits visited artifacts but can still materialize many predicates; use paged/bounded reads for a query executor and add a missing driver-neutral primitive only when an actor demonstrates need. Unsupported backend capability is explicit, not a hidden scan.

## 2. Declarative semantic query (no AI)

A versioned plain-data query, not a new string language and not raw driver filters. A small typed union:
- bindings for entity or predicate variables: registered descriptor type/family, exact stable ID anchor (when supplied), declared field comparisons and existing tag expressions;
- relationships constrain bindings by registered predicate type/family, direction, explicit endpoint variables (including predicates), and optional declared payload field comparisons;
- projection: named bindings and permitted fields; distinct, bounded pagination/sort, later count/group/aggregation with exact coverage;
- output: canonical artifact IDs/versions, matched predicate IDs/direction and stored evidence references; status for complete, limited, unavailable or ambiguous. A result is a matched graph witness, not an invented fact.

For the first useful slice, one anchored, one-hop or direct record pattern with conjunction of filters is enough. Support general composition via named bindings; add bounded multi-hop joins, disjunction, temporal filters and aggregation incrementally from real user stories. Do not implement all SPARQL or a second graph DB. Absence from an incomplete graph is unknown, not negative proof; use explicit negative facts for negative propositions and mark counts incomplete if bounded. A date constraint only applies to a known field with the declared time meaning.

Use a strict deterministic validator against the registered ontology and field/payload templates: reject unknown names, invalid endpoint types/direction, operator/type mismatches, unbound variables, malformed values and unreasonable complexity. Do not introspect arbitrary validator internals or execute user/model functions. Validate effective types/inheritance and field projections. Caller provides already-authorized scope or trusted bounded authorization predicate, query max depth/rows/work/time, cancellation and revision checks; no model supplied database, permission or budget. Scope applies before returning IDs, paths, counts or metadata. Never expose intermediate forbidden edges/endpoints or hidden-match counts. No graph mutation. Compile valid plan using existing abstract Semantika reads; test real stores and explicit unsupported operations. Always return exact witness or explicit missing/truncated state, not unbounded neighbor expansion.

### Implemented deterministic P0 contract

`query(sp, plan, scope)` opens an asynchronous read-only `SemanticQueryView`. Public JSON version 1 uses one direct binding, or three distinct named bindings for one directed predicate and its two endpoints (at least one exact ID anchor). Endpoints may themselves be predicates. Type and field/payload names must be registered, inheritance enabled unless `exact:true`, tags use a bounded existing Boolean expression with registered aliases/subsumption. Comparisons are strict JSON scalar equality or ordered number/string. The validator checks declared names and operator/operand shapes; actual stored values must have compatible primitive type; opaque Joi/Zod validators are not introspected. Missing field is not a negative fact. No generalized multi-hop, aggregation, cross-binding OR or inferred relationship in P0.

```ts
const view = await query(sp, {
  version: 1,
  bind: [
    {as: "person", kind: "entity", type: "Person", id: subjectId},
    {as: "edge", kind: "predicate", type: relationName},
    {as: "topic", kind: "entity", type: "Topic", tags: {has: "Learning"}}
  ],
  match: {from: "person", via: "edge", to: "topic"},
  select: [{as: "topic", fields: ["title"]}]
}, scope)
const first = await view.page({limit: 20})
const next = first.next ? await view.page({cursor: first.next, limit: 20}) : undefined
view.dispose()
```

The host supplies a **current authorized scope**: revision callback, exact authorized-reference resolution, and bounded stable ordered candidate pages for registered kinds/type families/anchor. Requests carry optional exact endpoint-anchor hints for efficient future native filtered reads, not model-supplied queries. The domain can be an entire authorized small package projection, independent of lexical results. `finiteQueryScope(refs, revision, {complete, maxWork?})` is the first convenience adapter for an already-authorized finite view, capped at 10,000 references. Each ref includes exact ID, kind, type, permitted declared fields and optional version; authorize `_tags` explicitly for tag evaluation. Whole-large-graph ID enumeration is not a permanent prerequisite: trusted bounded native candidate sources can implement the same public scope contract. Missing filtered traversal/reference paging belongs upstream in existing abstract APIs, not a parallel index. Normal single-package query still rejects foreign anchors. The same bounded executor now supports explicit [parent-only composition](semantic-package-composition.md) via `SemanticPackage.compose`: scope refs carry exact `origin` package for composed reads, output identity includes origin only there. The original package supplies the actual collection, descriptor/predicate rules, version and taxonomy; composition clones schema only, owns no store or live writable artifacts. All structural ancestor instances must be explicitly admitted and host authority/revision covers origin grants, exact record state and topology. No global registry authority or automatic private/shared package disclosure. The host checks live admission before schema/query use. Writable child's inherited ontology and Dossier/shared-list migration remain separately planned.

Executor performs internally generated exact-ID bounded `findSome` via abstract entity/predicate collection facades, projects selected declared fields, checks actual registered persisted endpoint rules/kinds/types for both directly selected and traversed predicates (including legacy persisted records), verifies authorized relation and both endpoints before matching, and never exposes mutable live artifacts/raw storage cursors. Predicate payload projection reads its payload inside trusted process and exposes only permitted selected fields. No new stored index or provider runtime; scope must reflect actual host authority, not proposed model permissions.

### Query view and pagination

`page({cursor?,limit?,signal?})` returns `{status,rows,next?}` with versioned binding identities, selected value DTOs and predicate witness with exact source/target identities. Stable binary candidate ID order. Advertise `more` only after finding another actual authorized match; one lookahead candidate identity and bounded continuation are internal to the view; it is re-authorized and re-read on the next page, with opaque random cursor and no hidden count. `complete` means exhausted authorized domain, not comprehensive knowledge of reality. `limited` signals source partial coverage/work bound. Missing or inaccessible anchor yields the same empty result. Missing record for an already admitted scoped ref is stale. Host revision change yields `stale`; revoked scope, cancellation, disposed/foreign cursor or backend failure yield `unavailable` without partial rows. Different canonical matches remain distinct. Host must advance revision whenever material data, scope, ontology or tag state changes; no wider snapshot guarantee beyond that contract and optional exact ref version check. Candidate visit work bound (default 500, max 10,000, at most three exact record reads per relation candidate, plus one lookahead re-read per page), page size max 100. No exact counts or aggregate in P0.

**Qualification:** pre-implementation actor red (query export absent) and green real SQLite school/inventory actors: inherited type/predicate/tag alias, directed relation and predicate endpoint, hidden endpoint, field permission, no model, missing/authorized ref absent from storage, unknown/wrong direction/foreign ID/raw filter, same-name distinct IDs, stable two-page/replay/no DTO mutation, partial scope/budget, real update/stale and held cancellation and continuation reauthorization even if host revision signal lags. Strict build passed; related exact aa5 runtime suites: 22 pass, 2 optional Mongo skip, 239 assertions. No backend parity or unrestricted NL/model claim. `bun test tests/semantic-query.spec.ts`.

## 3. Optional semantic descriptor metadata

Add a small backwards-compatible optional metadata field to EntityDcr / PredicateDcr, serialized in the public schema projection only when present. Prefer general semantic metadata (human and AI friendly), independent of any prompt:
- localized preferred labels, aliases, brief definitions and scope notes;
- named field/payload descriptions, declared value-kind hints, units and temporal meaning; no guessing from an opaque validator;
- relation forward/reverse wording; examples and counterexamples. Formal endpoint and inheritance rules remain actual validators. Do not silently implement transitivity or symmetry based on a description, and do not introduce such inference without declared semantics and tests.
- deterministic inheritance: merge parent defaults, child explicit override; ambiguous parent conflict is rejected or explicitly unresolved, with stable ordering and independent schema revision.

Existing constructors/schema export unchanged when metadata omitted. No sensitive material, dynamic permissions, prompts, code or provider secrets. Metadata is descriptive data for planner/UI, never grants access or changes validation. Expose a compact versioned schema catalogue through public APIs, including actual allowed fields/predicate endpoints, inherited descriptors/tags, and optional descriptions. No data dump.

## 4. Thin optional natural-language interpreter

One injected async model/structured-output port, e.g. `interpret({text, schema, context, examples, budget}) → plan | clarification | unavailable`. The host owns model/provider choice and permissible context (including user-relative anchors, local language, clock and aliases); no AI dependency or API key in Semantika. Semantika may offer a convenience helper that constructs a bounded schema/example request, accepts the callback's JSON, validates the plan with the same deterministic validator, and optionally gives a short typed validation error back for one bounded repair. Clarify semantic ambiguity rather than guessing. Return the resulting plan/bindings/witnesses; host can render or synthesize an answer with its own evidence check. Distinguish quote, reported fact, tentative, conflicting and missing data. No AI in the deterministic execution or mandatory second call. No separate repository for this small facility; extract only if real downstream reuse/complexity justifies it later.

## 5. Practical implementation and acceptance

1. Small pure query types + validator and bounded deterministic execution (direct and anchored relation; tag/field filters, exact witness). Actual Bun actors against SQLite and qualified Mongo/other supported backends: multiple unrelated ontologies, same-named types and entities in different packages, inherited relation/tag, invalid field/link, wrong direction, predicate endpoints, invisible intermediate, limits and cancellation. Compare exact canonical IDs, predicate path and projection; no mock-only proof. Keep existing API and tests.
2. Optional descriptor metadata and schema projection (parallel-compatible with bare descriptors). Tests for omitted metadata old shape, multilingual aliases, field/parent override/collisions and no unintended inference; deterministic export/revision. Use public API, minimal code.
3. Injected optional interpreter with structured-output fixture + actual Semantika executor; diverse unknown schemas and languages. Test malformed/unsupported model plan, wrong predicate, missing evidence, ambiguous name, no model, retry and cancellation. Real model quality evaluated separately, use existing provider adapters. Benchmark bare schema vs enriched vs enriched plus retrieved curated examples on answer IDs, evidence/path/time, false matches/abstention, latency/tokens. No hardcoded test answers.
4. Connect Milkshake's existing Omni entry and own Dossier authority to this query interface. Preserve instant lexical results. Actual persona capture→graph→NL query→correct result/navigation, varied preferences, obligations and dates, people, book/list state, contradictions, withdrawal, no evidence. The classmates question is one regression scenario only. Add more query operators from failures, not feature-specific grammar. Verify authorized separate shared stores/capabilities as separate adapters; no forced connector access.

## 6. Relevant work (adopt patterns, not unnecessary dependencies)

- [SKOS](https://www.w3.org/TR/skos-reference/) establishes multilingual preferred/alternate labels, definitions, scope and examples. Preserve distinction from formal semantics.
- [SPARQL-LLM](https://arxiv.org/html/2512.14277v1) ([MIT source](https://github.com/sib-swiss/sparql-llm)): schema/example retrieval and validation/repair. Authors' task-specific ablation shows examples, class metadata on unfamiliar graphs, and validation useful. Its Python/SPARQL runtime would duplicate Semantika capabilities; adopt techniques and benchmark, not whole dependency.
- [OntoSCPrompt](https://arxiv.org/abs/2502.03992): separate query structure from ontology-specific grounding. [Constrained Graph Queries](https://arxiv.org/abs/2512.00948): bounded graph structures and optional visual refinement; syntax validity is not semantic truth.
- [NLKGQ preprint](https://arxiv.org/abs/2609.14652): controlled machine-readable semantics and sensitivity to benchmark snapshots/wording. [Neo4j Text2Cypher guide](https://neo4j.com/blog/genai/text2cypher-guide/): select relevant schema when large, validate deterministically. All results are research context, not measured Semantika/MS performance.

The architecture is deliberately small: schema and structured query → deterministic validator/executor → exact witnesses, with optional one model translation. Complexity is primarily correctness of the data, proof paths, identity, time, scope and ambiguous language, not framework size.

**Direct-predicate migration guard (additional candidate):** The actual SQLite actor against a335 reproduced a legacy reversed-endpoint predicate wrongly returned by a direct query. The rule check now runs in every predicate load; exact corrected 7081 native/build passed (4 pass, 2 optional Mongo skip, 81 assertions). Integrated with current master d37418 descriptor metadata and [package composition design](semantic-package-composition.md), strict build and eight actual native suites passed (27 pass, 2 optional Mongo skip, 274 assertions). The legacy reversed direct predicate is excluded; no backend parity claim.

**P1 native composed read scope:** build and 9 actual native suites (29 pass / 331 assertions; 2 optional Mongo skips). Real seed/private A+B/shared package, exact origin endpoint witness, no own store or write, actual scoped revocation and stale version/topology, alias collision red→green. See [composition contract](semantic-package-composition.md). The query plan remains the same narrow direct/one-relation shape.
