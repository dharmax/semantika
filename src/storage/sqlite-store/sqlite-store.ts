/**
 * Responsibility: Own SQLite connection, physical collections and atomic batch writes.
 * Scope: Native storage lifecycle and related transaction boundaries; no application schema semantics.
 */
import {createRequire} from "node:module";
import {AbstractStorage, ICollection, IPhysicalCollection, StorageSession} from "../storage.js";
import {EntityDcr} from "../../descriptors.js";
import {SqliteBasicCollection} from "./sqlite-basic-collection.js";
import {SemanticPackage} from "../../semantic-package.js";
import {EntityCollection} from "../../entities-collection.js";
import {PredicateCollection} from "../../predicates-collection.js";

type SqliteBatchChange = {
    collectionName: string;
    id: string;
    expectedVersion: number | null;
    record?: Record<string, unknown> | null;
};

const require = createRequire(import.meta.url);
type WriteScope = {nextSavepoint:number; lost:boolean};
// Only the exact database connection participates. Other SQLite handles and
// externally opened transactions never implicitly gain a managed write scope.
const writeScopes = new WeakMap<object, WriteScope>();


export class SqliteStore extends AbstractStorage {
    public db: any;
    private dbPath: string;

    constructor(target?: string | any) {
        super();
        if (typeof target === "string" || !target) {
            this.dbPath = target || ":memory:";
            this.initDatabase(this.dbPath);
        } else {
            this.db = target;
            this.dbPath = ":instance:";
        }
    }

    private initDatabase(dbPath: string) {
        // 1. Try bun:sqlite
        try {
            const { Database } = require("bun:sqlite");
            if (Database) {
                this.db = new Database(dbPath);
                this.db.exec("PRAGMA journal_mode = WAL;");
                this.db.exec("PRAGMA synchronous = NORMAL;");
                this.db.exec("PRAGMA busy_timeout = 5000;");
                return;
            }
        } catch {}

        // 2. Try node:sqlite (Node.js 22+)
        try {
            const { DatabaseSync } = require("node:sqlite");
            if (DatabaseSync) {
                this.db = new DatabaseSync(dbPath);
                this.db.exec("PRAGMA journal_mode = WAL;");
                this.db.exec("PRAGMA synchronous = NORMAL;");
                this.db.exec("PRAGMA busy_timeout = 5000;");
                return;
            }
        } catch {}

        // 3. Try better-sqlite3
        try {
            const Database = require("better-sqlite3");
            if (Database) {
                this.db = new Database(dbPath);
                this.db.pragma("journal_mode = WAL");
                return;
            }
        } catch {}

        throw new Error("No SQLite driver found. Please run on Bun or Node.js with node:sqlite or better-sqlite3 installed.");
    }

    async connect(): Promise<boolean> {
        if (!this.db) {
            this.initDatabase(this.dbPath);
        }
        return true;
    }


    /** Atomically persist prevalidated records. Collections must already be initialized.
     * expectedVersion=null asserts absence; a positive version asserts the current record.
     * Omitting record asserts the revision (or absence) without modifying that row.
     * Assertions and writes share one immediate transaction, including across processes.
     * This method never awaits or changes caller-owned entities. Returned records are fresh DTOs.
     */
    applyBatch(changes: ReadonlyArray<SqliteBatchChange>): Array<Record<string, unknown>> {
        return this.runBatch(changes);
    }

    /** Include related, synchronous application writes on this connection in the
     * same commit. The host callback must not perform transaction control, I/O
     * or asynchronous work. It runs only after the entire batch is valid and
     * its writes have succeeded, and no result is returned before commit.
     */
    applyBatchWith(
        changes: ReadonlyArray<SqliteBatchChange>,
        writeRelated: () => undefined
    ): Array<Record<string, unknown>> {
        if (typeof writeRelated !== "function" || Object.prototype.toString.call(writeRelated) === "[object AsyncFunction]")
            throw new TypeError("Related SQLite writes require a synchronous callback.");
        return this.runBatch(changes, writeRelated);
    }

    /** Synchronously read exact-match DTOs from an initialized SQLite collection.
     * Use the public name from its EntityCollection, not a caller-supplied name.
     */
    readCollection<T extends Record<string, unknown>>(
        collectionName: string,
        criteria: Readonly<Record<string, string | number | boolean>> = {}
    ): T[] {
        const entries = Object.entries(criteria);
        if (!/^[a-zA-Z0-9_-]+$/.test(collectionName) ||
            entries.some(([field, value]) =>
                !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(field) ||
                !["string", "number", "boolean"].includes(typeof value) ||
                (typeof value === "number" && !Number.isFinite(value))))
            throw new TypeError("Invalid SQLite collection or exact-match criteria.");
        // Pass only validated own criteria to the native query builder.
        const ownCriteria = Object.assign(Object.create(null), Object.fromEntries(entries));
        return new SqliteBasicCollection(this.db, collectionName).findSomeSync<T>(ownCriteria);
    }

    /**
     * Compose synchronous native batches and related application writes in one
     * explicitly store-owned immediate SQLite transaction. Other SqliteStore
     * wrappers of the same connection can join; a different connection cannot.
     * The callback must not control transactions or perform asynchronous work.
     * A nested call uses a savepoint. SQLite whole-transaction rollback poisons
     * the scope: callers must propagate the failure, not perform direct SQL.
     */
    withWriteTransaction<T>(write: () => T): T {
        if (typeof write !== "function" || Object.prototype.toString.call(write) === "[object AsyncFunction]")
            throw new TypeError("SQLite write scope requires a synchronous callback.");
        const current = this.managedScope();
        const run = () => {
            const result = write();
            if (result && typeof (result as {then?:unknown}).then === "function")
                throw new TypeError("SQLite write scope requires a synchronous callback.");
            return result;
        };
        if (current) return this.inSavepoint(current, run);
        const scope: WriteScope = {nextSavepoint:0,lost:false};
        return this.independentWrite(() => {
            writeScopes.set(this.db,scope);
            try {
                const result = run();
                this.assertScope(scope);
                return result;
            } finally {
                writeScopes.delete(this.db);
            }
        });
    }

    private activeTransaction(): boolean | undefined {
        return this.db.inTransaction ?? this.db.isTransaction;
    }

    private assertScope(scope: WriteScope) {
        if (scope.lost || this.activeTransaction() !== true) {
            scope.lost = true;
            throw new Error("SQLite managed write transaction lost.");
        }
    }

    private managedScope(): WriteScope | undefined {
        const scope = writeScopes.get(this.db);
        if (scope) this.assertScope(scope);
        return scope;
    }

    private inSavepoint<T>(scope: WriteScope, write: () => T): T {
        this.assertScope(scope);
        const name = "semantika_write_" + ++scope.nextSavepoint;
        this.db.exec("SAVEPOINT " + name);
        try {
            const result = write();
            this.assertScope(scope);
            this.db.exec("RELEASE SAVEPOINT " + name);
            return result;
        } catch (error) {
            if (this.activeTransaction() !== true) scope.lost = true;
            else {
                try {
                    this.db.exec("ROLLBACK TO SAVEPOINT " + name);
                    this.db.exec("RELEASE SAVEPOINT " + name);
                } catch (rollbackError) {
                    scope.lost = true;
                    throw new AggregateError([error, rollbackError], "SQLite savepoint and rollback failed.");
                }
            }
            throw error;
        }
    }

    private independentWrite<T>(write: () => T): T {
        if (this.activeTransaction() !== false)
            throw new Error("Batch requires an independent native SQLite transaction.");
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = write();
            this.db.exec("COMMIT");
            return result;
        } catch (error) {
            // SQLite can itself roll back, for example RAISE(ROLLBACK).
            if (this.activeTransaction()) {
                try {
                    this.db.exec("ROLLBACK");
                } catch (rollbackError) {
                    throw new AggregateError([error, rollbackError], "SQLite batch and rollback failed.");
                }
            }
            throw error;
        }
    }

    private runBatch(changes: ReadonlyArray<SqliteBatchChange>, writeRelated?: () => undefined): Array<Record<string, unknown>> {
        const scope = this.managedScope();
        if (!scope && this.activeTransaction() !== false)
            throw new Error("Batch requires an independent native SQLite transaction.");
        const keys = new Set<string>();
        const prepared = changes.map(change => {
            if (!/^[a-zA-Z0-9_-]+$/.test(change.collectionName) || !change.id)
                throw new Error("Invalid batch collection or identity.");
            if (change.expectedVersion !== null && (!Number.isSafeInteger(change.expectedVersion) || change.expectedVersion < 1))
                throw new Error("Batch requires an exact positive version or explicit absence.");
            if (change.record === null && change.expectedVersion === null)
                throw new Error("Deletion requires an existing revision.");
            const key = JSON.stringify([change.collectionName, change.id]);
            if (keys.has(key)) throw new Error("Duplicate batch identity.");
            keys.add(key);
            const data = {...change.record};
            for (const field of ["id", "_id", "_version", "_created", "_lastUpdate"]) delete data[field];
            return {...change, data: JSON.stringify(data)};
        });
        const persist = () => {
            const result: Array<Record<string, unknown>> = [];
            for (const change of prepared) {
                const table = '"' + change.collectionName + '"';
                const select = this.db.prepare(`SELECT _version, _created FROM ${table} WHERE _id = ?`);
                let old: {_version: number; _created: string} | null | undefined;
                try {
                    old = select.get(change.id);
                } finally {
                    select.finalize?.();
                }
                if ((old?._version ?? null) !== change.expectedVersion)
                    throw new Error("Stale batch revision for " + change.id);
                const now = new Date().toISOString();
                if (change.record === undefined) continue;
                if (change.record === null) {
                    const statement = this.db.prepare(`DELETE FROM ${table} WHERE _id = ?`);
                    try {
                        statement.run(change.id);
                    } finally {
                        statement.finalize?.();
                    }
                } else {
                    const version = (old?._version ?? 0) + 1;
                    const created = old?._created ?? now;
                    const statement = old
                        ? this.db.prepare(`UPDATE ${table} SET data = ?, _version = ?, _lastUpdate = ? WHERE _id = ?`)
                        : this.db.prepare(`INSERT INTO ${table} (_id, _version, _created, _lastUpdate, data) VALUES (?, ?, ?, ?, ?)`);
                    try {
                        if (old) statement.run(change.data, version, now, change.id);
                        else statement.run(change.id, version, created, now, change.data);
                    } finally {
                        statement.finalize?.();
                    }
                    result.push({...JSON.parse(change.data), _id: change.id, _version: version, _created: created, _lastUpdate: now});
                }
            }
            if (writeRelated && writeRelated() !== undefined)
                throw new TypeError("Related SQLite writes must return undefined.");
            return result;
        };
        return scope ? this.inSavepoint(scope,persist) : this.independentWrite(persist);
    }

    async startSession(): Promise<StorageSession> {
        return {
            endSession: async () => {},
            withTransaction: async (fn: any) => fn()
        } as any;
    }

    async purgeDatabase(): Promise<any> {
        const names = (sql: string): Array<{name: string}> => {
            const stmt = this.db.prepare(sql);
            try { return stmt.all(); } finally { stmt.finalize?.(); }
        };
        const drop = ({name}: {name: string}) => this.db.exec(`DROP TABLE IF EXISTS "${name.replaceAll('"', '""')}"`);
        // SQLite owns virtual-table shadow storage. After VACUUM their order in sqlite_master need not follow
        // the virtual table; never attempt to drop an FTS shadow directly. First let each virtual table remove it.
        this.db.exec("SAVEPOINT semantika_purge");
        try {
            for (const table of names("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%'")) drop(table);
            for (const table of names("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")) drop(table);
            this.db.exec("RELEASE semantika_purge");
            return true;
        } catch (error) {
            this.db.exec("ROLLBACK TO semantika_purge"); this.db.exec("RELEASE semantika_purge");
            throw error;
        }
    }

    async close(): Promise<void> {
        if (this.db && typeof this.db.close === "function") {
            this.db.close();
        }
    }

    async getPhysicalCollection(name: string, _forPredicates?: boolean): Promise<IPhysicalCollection> {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS "${name}" (
                _id TEXT PRIMARY KEY,
                _version INTEGER NOT NULL DEFAULT 1,
                _created TEXT NOT NULL,
                _lastUpdate TEXT NOT NULL,
                data TEXT NOT NULL
            )
        `);
        return name;
    }

    makeEntityCollection(physicalCollection: IPhysicalCollection, eDcr: EntityDcr, initFunc: (col: EntityCollection) => void, semanticPackage?: SemanticPackage): EntityCollection {
        const c = new EntityCollection(eDcr, this.makeBasicCollection(physicalCollection), semanticPackage);
        initFunc && initFunc(c);
        return c;
    }

    makePredicateCollection(semanticPackage: SemanticPackage, physicalCollection: IPhysicalCollection): PredicateCollection {
        return new PredicateCollection(semanticPackage, this.makeBasicCollection(physicalCollection));
    }

    makeBasicCollection(physicalCollection: IPhysicalCollection, initFunc?: (col: SqliteBasicCollection) => void): ICollection {
        const c = new SqliteBasicCollection(this.db, physicalCollection as string);
        initFunc && initFunc(c);
        return c;
    }
}
