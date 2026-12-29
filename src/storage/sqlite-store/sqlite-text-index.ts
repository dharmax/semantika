/**
 * Responsibility: Explicit per-collection SQLite FTS5 index and ranked literal-text retrieval.
 * Scope: Native SQLite schema, transactional index maintenance and bounded/parameterized text/filter query; no scan fallback.
 */
import {createHash} from "node:crypto";
import type {TextSearchOptions, TextSearchResult} from "../storage.js";

export interface SqliteIndexOptions {
    unique?: boolean;
    weights?: Record<string, number>;
    default_language?: string;
    language_override?: string;
}
type IndexSpec = {fields: string[]; weights: number[]};
type Scalar = string | number | boolean | null;
type Binding = string | number | null;
const registry = "__semantika_fts_registry";
const prefix = "__semantika_fts_";
const fieldPattern = /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/;
const core = new Set(["_id", "_version", "_created", "_lastUpdate"]);
const ident = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const tableKey = (table: string) => prefix + createHash("sha256").update(table).digest("hex");
const assertTable = (table: string) => {
    if (!table || table.includes("\0") || table.length > 255 || table.toLowerCase().startsWith(prefix))
        throw new TypeError("Invalid SQLite full-text collection name.");
};
const simpleObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const validField = (field: string) => field.length <= 120 && fieldPattern.test(field);
const weight = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1_000_000;
function indexSpec(keys: Object, options: SqliteIndexOptions): IndexSpec {
    if (!simpleObject(keys) || !simpleObject(options)) throw new TypeError("Invalid SQLite text index.");
    const fields = Object.keys(keys).sort();
    if (!fields.length || fields.length > 16 || fields.some(f => !validField(f) || core.has(f) || keys[f] !== "text") ||
        options.unique || (options.default_language !== undefined && options.default_language !== "none") ||
        (options.language_override !== undefined && (typeof options.language_override !== "string" || !validField(options.language_override))) ||
        Object.keys(options).some(k => !["unique", "weights", "default_language", "language_override"].includes(k)) ||
        (options.weights !== undefined && (!simpleObject(options.weights) || Object.entries(options.weights).some(([f, v]) => !fields.includes(f) || !weight(v)))))
        throw new TypeError("SQLite text index requires 1–16 text fields, positive weights, and language 'none' (no stemming).");
    const weights = simpleObject(options.weights) ? options.weights : {} as Record<string, unknown>;
    return {fields, weights: fields.map(f => {const v=weights[f]; return weight(v)?v:1;})};
}
function get(db: any, sql: string, ...params: Binding[]) {
    const stmt = db.prepare(sql);
    try { return stmt.get(...params); } finally { stmt.finalize?.(); }
}
function all(db: any, sql: string, ...params: Binding[]) {
    const stmt = db.prepare(sql);
    try { return stmt.all(...params); } finally { stmt.finalize?.(); }
}
function run(db: any, sql: string, ...params: Binding[]) {
    const stmt = db.prepare(sql);
    try { return stmt.run(...params); } finally { stmt.finalize?.(); }
}
function existingSpec(db: any, table: string): IndexSpec | undefined {
    if (!get(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", registry)) return undefined;
    const row = get(db, `SELECT spec FROM ${ident(registry)} WHERE collection=?`, table);
    if (!row) return undefined;
    const spec = JSON.parse(row.spec) as IndexSpec;
    if (!Array.isArray(spec.fields) || !Array.isArray(spec.weights) || spec.fields.length !== spec.weights.length ||
        !spec.fields.length || spec.fields.length > 16 || new Set(spec.fields).size !== spec.fields.length ||
        spec.fields.some(f => typeof f !== "string" || !validField(f) || core.has(f)) || !spec.weights.every(weight))
        throw new Error("Invalid stored SQLite text index configuration.");
    const id = tableKey(table);
    const objects = all(db, "SELECT name,type FROM sqlite_master WHERE name IN (?,?,?,?,?)", id, id+"_ids", id+"_insert", id+"_update", id+"_delete");
    if (objects.length !== 5 || ![id,id+"_ids"].every(n => objects.some((o: any) => o.name === n && o.type === "table")) ||
        ![id+"_insert", id+"_update", id+"_delete"].every(n => objects.some((o: any) => o.name === n && o.type === "trigger")))
        throw new Error("SQLite text index is incomplete; repair the schema before searching.");
    return spec;
}
/** Build once with a write transaction and exact backfill; triggers keep all write paths in the same native commit. */
export function ensureSqliteTextIndex(db: any, table: string, keys: Object, options: SqliteIndexOptions) {
    assertTable(table);
    const spec = indexSpec(keys, options), config = JSON.stringify(spec);
    const id = tableKey(table), index = ident(id), mapping = ident(id+"_ids"), source = ident(table);
    const columns = spec.fields.map((_, i) => "c"+i);
    // Field names are validated identifiers; only scalar string values are indexed, never arbitrary JSON serialization.
    const values = (row: string) => spec.fields.map(f => `CASE WHEN json_type(${row}.data,'$.${f}')='text' THEN json_extract(${row}.data,'$.${f}') ELSE '' END`).join(",");
    db.exec("SAVEPOINT semantika_fts_setup");
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS ${ident(registry)}(collection TEXT PRIMARY KEY,spec TEXT NOT NULL)`);
        const existing = existingSpec(db, table);
        if (existing) {
            if (JSON.stringify(existing) !== config) throw new Error("A different SQLite text index already exists for this collection.");
        } else {
            // Source rowids can change during VACUUM; an integer primary key mapping preserves exact identity.
            // A missing FTS5 module is a hard error, and the surrounding savepoint rolls back the mapping/index together.
            db.exec(`CREATE TABLE ${mapping}(docid INTEGER PRIMARY KEY,entityId TEXT NOT NULL UNIQUE)`);
            db.exec(`CREATE VIRTUAL TABLE ${index} USING fts5(${columns.join(",")}, tokenize='unicode61')`);
            db.exec(`INSERT INTO ${mapping}(entityId) SELECT _id FROM ${source}`);
            db.exec(`INSERT INTO ${index}(rowid,${columns.join(",")}) SELECT ids.docid,${values("document")} FROM ${source} AS document JOIN ${mapping} AS ids ON ids.entityId=document._id`);
            db.exec(`CREATE TRIGGER ${ident(id+"_insert")} AFTER INSERT ON ${source} BEGIN
                INSERT INTO ${mapping}(entityId) VALUES(new._id);
                INSERT INTO ${index}(rowid,${columns.join(",")}) SELECT docid,${values("new")} FROM ${mapping} WHERE entityId=new._id;
                END`);
            db.exec(`CREATE TRIGGER ${ident(id+"_update")} AFTER UPDATE OF data,_id ON ${source} BEGIN
                DELETE FROM ${index} WHERE rowid=(SELECT docid FROM ${mapping} WHERE entityId=old._id);
                UPDATE ${mapping} SET entityId=new._id WHERE entityId=old._id;
                INSERT INTO ${index}(rowid,${columns.join(",")}) SELECT docid,${values("new")} FROM ${mapping} WHERE entityId=new._id;
                END`);
            db.exec(`CREATE TRIGGER ${ident(id+"_delete")} AFTER DELETE ON ${source} BEGIN
                DELETE FROM ${index} WHERE rowid=(SELECT docid FROM ${mapping} WHERE entityId=old._id);
                DELETE FROM ${mapping} WHERE entityId=old._id;
                END`);
            run(db, `INSERT INTO ${ident(registry)}(collection,spec) VALUES(?,?)`, table, config);
        }
        db.exec("RELEASE semantika_fts_setup");
    } catch (error) {
        db.exec("ROLLBACK TO semantika_fts_setup"); db.exec("RELEASE semantika_fts_setup");
        throw error;
    }
}
function matchQuery(query: string): string | undefined {
    // Plain search uses literal OR words, as Mongo text search does for ordinary terms. Double quotes delimit literal phrases.
    // No FTS operator, prefix, column selector or raw grammar enters MATCH.
    const segments = query.split('"');
    if (segments.length % 2 === 0) throw new RangeError("Text search has an unclosed phrase.");
    const terms: string[] = [];
    let tokens = 0;
    for (let i=0; i<segments.length; i++) {
        const words = segments[i]!.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
        tokens += words.length;
        if (tokens > 64) throw new RangeError("Text search supports at most 64 word tokens.");
        if (i%2) { if (words.length) terms.push('"'+words.join(" ")+'"'); }
        else for (const word of words) terms.push('"'+word+'"');
    }
    return terms.length ? [...new Set(terms)].join(" OR ") : undefined;
}
const scalar = (v: unknown): v is Scalar => v === null || typeof v === "string" || typeof v === "boolean" || typeof v === "number" && Number.isFinite(v);
const bind = (v: Scalar): Binding => typeof v === "boolean" ? Number(v) : v;
/** Same supported exact criteria as ordinary SQLite collection queries, but reject unexpected syntax and bind JSON paths. */
function filterClause(filter: unknown, params: Binding[], depth = 0, budget={remaining:100}): string {
    if (--budget.remaining<0 || !simpleObject(filter) || depth > 4) throw new RangeError("Unsupported SQLite text search filter.");
    const clauses: string[] = [];
    for (const [key,value] of Object.entries(filter)) {
        if (--budget.remaining<0) throw new RangeError("SQLite text search filter is too large.");
        if (key === "$or") {
            if (!Array.isArray(value) || !value.length || value.length > 32) throw new RangeError("Unsupported SQLite text search filter.");
            const parts = value.map(v => filterClause(v,params,depth+1,budget));
            clauses.push("("+parts.join(" OR ")+")");
            continue;
        }
        if (!validField(key)) throw new RangeError("Unsupported SQLite text search filter field.");
        const tags = key==="_tags" || key==="tags";
        const expr = () => core.has(key) ? "document."+ident(key) : (params.push("$."+key), "json_extract(document.data,?)");
        if (scalar(value)) {
            if (tags && typeof value === "string") { params.push(value); clauses.push("EXISTS (SELECT 1 FROM json_each(document.data,'$._tags') WHERE value=?)"); }
            else if (value===null) clauses.push(expr()+" IS NULL");
            else {const column=expr(); params.push(bind(value)); clauses.push(column+" = ?");}
        } else {
            if (!simpleObject(value) || Object.keys(value).length!==1) throw new RangeError("Unsupported SQLite text search filter operator.");
            const op=Object.keys(value)[0]!, values=value[op];
            if ((op!=="$in" && !(tags&&op==="$all")) || !Array.isArray(values) || values.length>100 || !values.every(v=>scalar(v)&&v!==null))
                throw new RangeError("Unsupported SQLite text search filter operator.");
            if (!values.length) clauses.push(op==="$all"?"1=1":"1=0");
            else if (tags&&op==="$all") for (const v of values) {params.push(bind(v));clauses.push("EXISTS (SELECT 1 FROM json_each(document.data,'$._tags') WHERE value=?)");}
            else {
                const placeholders=values.map(()=>"?").join(",");
                if(tags){params.push(...values.map(bind));clauses.push("EXISTS (SELECT 1 FROM json_each(document.data,'$._tags') WHERE value IN ("+placeholders+"))");}
                else {const column=expr();params.push(...values.map(bind));clauses.push(column+" IN ("+placeholders+")");}
            }
        }
        if (params.length > 400 || clauses.length > 100) throw new RangeError("SQLite text search filter is too large.");
    }
    return "("+ (clauses.length ? clauses.join(" AND ") : "1=1") +")";
}
export function searchSqliteText(db: any, table: string, options: TextSearchOptions): TextSearchResult {
    assertTable(table);
    const {query,filter,from=0,count=50,language,maxTimeMS}=options;
    if (typeof query!=="string" || !query.trim() || query.length>4096 || !Number.isSafeInteger(from) || from<0 ||
        !Number.isSafeInteger(count) || count<1 || count>1000 || language!==undefined&&language!=="none")
        throw new RangeError("Text search requires a nonempty query, language 'none' and bounded page.");
    if (maxTimeMS!==undefined) throw new RangeError("SQLite synchronous text search does not support maxTimeMS.");
    const spec=existingSpec(db,table);
    if(!spec) throw new Error("Text search not supported on this SQLite collection without an explicit text index.");
    const match=matchQuery(query), params: Binding[]=[];
    const where=filter===undefined?"": " AND "+filterClause(filter,params);
    if(!match) return {items:[],totalFiltered:0};
    const index=ident(tableKey(table)), mapping=ident(tableKey(table)+"_ids"), source=ident(table);
    const hits=`FROM ${index} JOIN ${mapping} AS ids ON ids.docid=${index}.rowid JOIN ${source} AS document ON document._id=ids.entityId WHERE ${index} MATCH ?${where}`;
    // Both queries use the same SQLite read snapshot. LEFT JOIN retains the exact total even for an empty/out-of-range page.
    const rows=all(db,`WITH page AS (SELECT document._id AS id,-bm25(${index},${spec.weights.join(",")}) AS score ${hits}
        ORDER BY score DESC,id ASC LIMIT ? OFFSET ?), total AS (SELECT COUNT(*) AS n ${hits})
        SELECT total.n,page.id,page.score FROM total LEFT JOIN page ON 1=1 ORDER BY page.score DESC,page.id ASC`,
        match,...params,count,from,match,...params) as Array<{id:string|null;score:number|null;n:number}>;
    return {items:rows.filter(row=>row.id!==null).map(row=>({id:String(row.id),score:Number(row.score)})),totalFiltered:Number(rows[0]?.n??0)};
}
