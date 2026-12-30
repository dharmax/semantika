# Semantika maintenance

## Architecture
- Descriptors and ontology: typed entity/predicate declarations, inheritance, endpoint and field constraints.
- SemanticPackage: graph coordination, artifact identity, traversal and relation lifecycle.
- SemanticArtifact, AbstractEntity, Predicate: graph-facing objects and operations.
- Artifact/Entity/Predicate collections: persistence, queries and projections over adapters.
- Storage: SQLite, MongoDB and PostgreSQL implementations; optional external database drivers.
- Tag taxonomy and query: durable tags, aliases, DAG, boolean search and pluggable vector indexing.

The existing [tag design](tags/DESIGN.md) and [storage transaction plan](../plans/storage-sessions-transactions.md) retain detailed decisions. The tags registry, taxonomy search, embedding lifecycle, exclusivity and synonyms have implementation and actor tests. Old generated health tables and empty ticket files did not reflect the product.

## Next work
- [Semantic query facility and optional AI interpreter](semantic-query.md) — agreed small declarative query module over existing abstract APIs; no separate repository.
- Strict null and property-initialization checks now pass. Keep legacy nullable runtime results in existing public signatures; accurately nullable signatures require a later explicit compatibility decision.
- Qualified PostgreSQL 17.12 (real server, pg 8), Mongo drivers 6, 7, 8, Joi 17/18 and Zod 3/4 on real storage. Inherited mixed endpoint and same-name namespaces now have integration coverage. Expand cross-package and unsupported backend query/transaction scenarios; qualification is not full backend feature parity.
- Complete transaction semantics for graph-wide mutations; do not imply cross-package atomicity.
- Maintain the smallest possible driver-neutral core and run user-story acceptance tests against actual storage.
