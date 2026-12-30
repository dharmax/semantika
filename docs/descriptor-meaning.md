# Optional meaning for ontology descriptors

Semantika schema authors can optionally enrich the existing entity and predicate descriptors with domain vocabulary. This adds static, public-schema documentation for consumers that need to understand domain terms, for example a semantic search planner or multilingual editor. It is not a prompt language, stored-record metadata, validation rule, inference engine or access policy.

The existing constructor arguments are unchanged. The additional final `meaning` argument, and public `EntityMeaning`, `PredicateMeaning`, `FieldMeaning`, `DescriptorMeaning`, `LocalizedMeaning` and `PredicateDirectionMeaning` types, are opt-in.

```ts
const person = new EntityDcr(Person, {name: null}, undefined, {
    locales: {
        en: {label: 'Person', aliases: ['individual'], description: 'A human individual'},
        he: {label: 'אדם'}
    },
    scope: 'People, not organizations',
    examples: ['A teacher'],
    antiExamples: ['A school'],
    fields: {name: {locales: {en: {label: 'Full name'}}}}
})

const worksFor = new PredicateDcr('works-for', [], undefined, {since: null},
    {sourceTypes: ['Person'], targetTypes: ['Organization']}, {
        locales: {en: {label: 'Works for'}},
        payload: {since: {unit: 'milliseconds', timeMeaning: 'When employment began'}},
        direction: {
            forward: {en: 'works for'},
            inverse: {en: 'employs'},
            symmetric: false,
            transitive: false
        }
    })
```

- All common meaning fields are optional. Locale keys are canonicalized following BCP 47 via `Intl.getCanonicalLocales`; canonical duplicate keys are rejected. Alias/example arrays are ordered sequences, not inferred synonyms or new ontology types.
- Field and payload metadata are keyed by **declared** field names, including inherited declared fields. Unknown names fail ontology registration; a meaning cannot create a field or alter its validator, default, representation or unit conversion.
- A predicate's direction names describe the existing source-to-target and inverse readings. Symmetry and transitivity are explicitly authored descriptive booleans only; neither changes graph traversal, rule checks, directions, permissions or stored edges.
- Descriptor `toJSON()` and `ontology.toJSON()` retain only authored meaning; `ontology.exportSchema()` exposes effective meaning and existing inherited fields/ancestors. As before, await the package's readiness for its existing taxonomy part. Export does not fetch artifact records or invoke model/embedding providers. A descriptor with no authored or inherited meaning omits the property altogether; existing schema shapes are unchanged. Existing package boundaries are unchanged: a parent's descriptor is not exported as a child's local descriptor merely because the semantic package has a parent.
- Each scalar or ordered array is resolved at its exact path (a locale attribute, a field's attribute, a directional label or flag). A more-specific ancestor declaration overrides a less-specific one. Incomparable parents must agree at that path or the child must explicitly override it. Nonconflicting slots are retained independently. Alias/example arrays replace, not concatenate; an explicit empty array clears that inherited list. Empty objects and omitted values do not clear inherited meaning. Parent iteration order is not a tie breaker. Conflicts fail registration.
- Declarations are defensively copied and frozen. Only the closed vocabulary is accepted; unknown keys, non-JSON scalar types and invalid locales are rejected rather than silently exported. Keep examples fictional/generic and never put private data, secrets, runtime policy or model instructions into schema metadata.

See the native [descriptor meaning actor](../tests/descriptor-meaning.spec.ts) for schema compatibility, inherited multilingual field/payload descriptions, ambiguity and override, namespace isolation, source-free export and unchanged graph behavior.
