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
- Improve nullable return contracts with downstream compatibility review; current TypeScript build intentionally retains legacy nullability conventions.
- Qualify PostgreSQL and older supported MongoDB/Joi versions with real persistence suites. Expand the endpoint lifecycle scenarios for inherited and cross-package relationships.
- Complete transaction semantics for graph-wide mutations; do not imply cross-package atomicity.
- Maintain the smallest possible driver-neutral core and run user-story acceptance tests against actual storage.
