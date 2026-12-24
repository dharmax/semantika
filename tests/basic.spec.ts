/** Responsibility: Exercise real Mongo semantic entities and predicates. Scope: Explicit disposable loopback test database, no simulated passes. */
import * as joi from 'joi';
import {AbstractEntity, DuplicateKeyError, EntityDcr, PredicateDcr, SemanticPackage, MongoStore} from '../src/index.js';
import {EntityTemplate} from "../src/utils/template-processor.js";
import {describe, it, beforeAll, afterAll, expect} from 'bun:test';

class Person extends AbstractEntity {
    static template: EntityTemplate = {
        name: joi.string().required()
    };
    static readonly dcr = new EntityDcr(Person, Person.template);
}

class WorkPlace extends AbstractEntity {
    static template: EntityTemplate = {
        name: joi.string().required()
    };
    static readonly dcr = new EntityDcr(WorkPlace, WorkPlace.template);
}

const worksFor = new PredicateDcr('worksFor', [], {target:['name']}, {
    position: joi.string(),
    start: joi.date(),
    end: joi.date(),
});

const uri=process.env.SEMANTIKA_TEST_MONGO;
describe.skipIf(!uri)("Testing Semantika Mongo Store (Integration)", function () {
    let sp: SemanticPackage;
    let storage: MongoStore;
    let connected = false;
    const name='semantika-basic-'+crypto.randomUUID().replaceAll('-','');

    beforeAll(async () => {
        if(!/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/u.test(uri!))throw Error('Use a disposable loopback MongoDB');
        storage = new MongoStore(uri!.replace(/\/$/,'')+'/'+name);
        await storage.connect();
        connected=true;
        sp = new SemanticPackage('main', {
            entityDcrs: [Person.dcr, WorkPlace.dcr],
            predicateDcrs: [worksFor]
        }, storage);
    });

    afterAll(async () => {
        if (storage && connected) {
            try { if(name.startsWith('semantika-basic-'))await storage.purgeDatabase(); }
            finally { await storage.close(); }
        }
    });

    it("should be able to create a Semantic Package and a collection when Mongo is running", async () => {
        const george = await sp.createEntity<Person>(Person.dcr, {name: 'George'});
        const hooli = await sp.createEntity<WorkPlace>(WorkPlace.dcr, {name: 'Hooli'});

        const job = await sp.createPredicate(george, worksFor, hooli, {position: 'CTO'});
        const foundPredicates = await hooli.incomingPreds(worksFor, {projection: ['name']});

        expect(foundPredicates.some(p => p.predicateName === 'worksFor')).toBe(true);

        let threw = false;
        try {
            await sp.createPredicate(george, worksFor, hooli, {position: 'Babysitter'});
        } catch (e: any) {
            threw = true;
            expect(e instanceof DuplicateKeyError || e.name === 'DuplicateKeyError' || e.message.includes('duplicate key')).toBe(true);
        }
        expect(threw).toBe(true);
    });

    it('should delete properly in Mongo', async () => {
        const moshe = await sp.createEntity<Person>(Person.dcr, {name: 'Moshe'});
        await moshe.erase();
        expect(await sp.loadEntity(moshe.id)).toBeNull();

        const david = await sp.createEntity<Person>(Person.dcr, {name: 'David'});
        const col = await sp.collectionForEntityType(david.descriptor);
        await col.deleteByQuery({name: 'David'});
        expect(await sp.loadEntity(david.id)).toBeNull();
    });

    it("should use basic collection in Mongo", async () => {
        const col = await sp.basicCollection('basic');
        await col.append({x: 10, y: 'bla'});

        const doc: any = await col.findOne({x: 10});
        expect(doc.y).toBe('bla');
    });
});