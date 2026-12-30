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

An illustrative shape (names provisional; actual registered descriptor names come from supplied schema, not this example):
```ts
const plan = {
  version: 1,
  bind: [
    { as: "a", type: "Person", id: subjectId },
    { as: "b", type: "Person" }
  ],
  match: [{ from: "a", predicate: relationName, to: "b" }],
  select: ["b"],
  limit: 30
}
```
No per-question verb table. Library is useful to programmatic callers even if no LLM is available.

### Query view and pagination

Both `query(plan, scope)` and the optional `searchNaturalLanguage(text, semanticPackage, asker, context)` convenience call should yield a storage-independent `SemanticQueryView` after validation (or typed clarification/unavailable/error). The model proposes only the plan; it does not receive/return a storage cursor. The view exposes async `page({cursor?, limit?})`, optionally an async iterator over pages/records, and an explicit refresh/dispose when relevant. The page includes canonical bindings/artifacts and exact supporting predicate/evidence references, opaque next cursor if more results, and coverage; count is optional, exact only if actually measured over the complete authorized matching result. Deterministic ordering with a stable identity tie-break; no materializing the whole result or exposing a raw driver cursor. Prefer a lightweight immutable view definition, not a mandatory server-side session, with host-bound scope/query/revision and authorization rechecks on every page. If consistent snapshot semantics are supported, retain them; otherwise detect relevant revision change and return stale/refresh-required rather than combining incompatible pages. The view must not leak hidden-hit counts or unauthorized cursor IDs. Existing abstract `IFindOptions.from/limit` and native text pagination can implement the first bounded slice; add keyset/snapshot primitives later only if needed. Test actual page1/page2 no duplicate/omission on stable graph, stale change and revoked scope, empty/limited coverage, cancellation, and underlying store parity. The UI is free to render a live or pageable view over this result without depending on a storage backend.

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
