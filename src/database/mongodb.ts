import { MongoClient, Db, ObjectId } from 'mongodb';
import { AbstractDatabase, AllCustomerData } from './abstractDatabase';
import { Customer, CustomerStats } from '../model/customer';
import { User } from '../model/user';
import { Credential } from '../model/credential';
import * as utils from '../utils';
import { buildCustomerStatsPipeline, getAllCustomerData } from './mongodbConstants';
import { State } from '../model/state';
import { CollectorMemory } from '../model/collectorMemory';
import { ActionV2Factory } from '../model/actionV2Factory';
import { Callback } from '../model/callback';
import { StatusError } from '../error';
import { Plan } from '../model/plan';
import { CustomerType } from '../model/customerType';
import { Bill } from '../model/bill';

/**
 * Asserts that the provided matcher object contains only safe primitive values.
 * Rejects matcher values that are not primitives (e.g. `{ $ne: null }`), since a legitimate query
 * never needs an operator here. This is what prevents NoSQL injection through user-supplied fields.
 * @param matcher The matcher object to be validated.
 */
function assertSafeMatcher(matcher: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(matcher)) {
        if (value instanceof ObjectId) {
            continue;
        }
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
            throw new StatusError(`Invalid value for field "${key}".`, 400);
        }
    }
}

export class MongoDB extends AbstractDatabase {

    static COUNTER_COLLECTION = 'counters';
    static PLAN_COLLECTION = 'plans';
    static CUSTOMER_COLLECTION = 'customers';
    static USER_COLLECTION = 'users';
    static CREDENTIAL_COLLECTION = 'credentials';
    static COLLECTOR_MEMORY_COLLECTION = 'collector_memories';
    static CALLBACK_COLLECTION = 'callbacks';

    client: MongoClient;
    dbName: string;
    db: Db|null;

    /**
     * Creates a new instance of the MongoDB class.
     * @param uri The MongoDB connection URI.
     */
    constructor(uri) {
        super();
        this.client = new MongoClient(uri);
        this.dbName = utils.getEnvVar('DATABASE_MONGODB_NAME');
        this.db = null;
    }

    /**
     * @inheritdoc
     */
    async connect(throwOnError: boolean = false): Promise<void> {
        try {
            await this.client.connect();
            console.log('Connected successfully to MongoDB');
            this.db = this.client.db(this.dbName);

            // Create collection if not existing
            await this.db.createCollection(MongoDB.COUNTER_COLLECTION);
            await this.db.createCollection(MongoDB.PLAN_COLLECTION);
            await this.db.createCollection(MongoDB.CUSTOMER_COLLECTION);
            await this.db.createCollection(MongoDB.USER_COLLECTION);
            await this.db.createCollection(MongoDB.CREDENTIAL_COLLECTION);
            await this.db.createCollection(MongoDB.COLLECTOR_MEMORY_COLLECTION);
            await this.db.createCollection(MongoDB.CALLBACK_COLLECTION);

            // Create default customer if no customer found
            const nbCustomers = await this.countCustomers();
            if (nbCustomers === 0) {
                console.log('No customer found in database, creating default customer.');
                const bearer = (await Customer.createDefault()).bearer;
                console.log(`Default customer created. Bearer is "${bearer}". Keep it safe, it will not be displayed again.`);
            }
        } catch (err) {
            if (throwOnError) {
                throw new Error('Connection to MongoDB failed', { cause: err });
            }
            console.error('Connection to MongoDB failed:', err);
        }
    }

    /**
     * Ensures that the database connection is established.
     * @returns The connected database instance.
     */
    private async ensureConnected(): Promise<Db> {
        if (!this.db) {
            await this.connect(true);
        }
        return this.db!;
    }

    /**
     * @inheritdoc
     */
    async disconnect(): Promise<void> {
        try {
            await this.client.close();
            console.log('Disconnected successfully from MongoDB');
        } catch (err) {
            console.error('Disconnection from MongoDB failed', err);
        }
    }

    /**
     * @inheritdoc
     */
    async ping(): Promise<void> {
        const db = await this.ensureConnected();
        try {
            await db.admin().ping();
        } catch (err) {
            throw new Error('Could not reach MongoDB server', { cause: err });
        }
    }

    // COUNTER

    /**
     * @inheritdoc
     */
    async getCounter(counterName: string): Promise<number> {
        const db = await this.ensureConnected();
        const result = await db.collection(MongoDB.COUNTER_COLLECTION).findOneAndUpdate(
            { counterName: counterName },
            { 
                $inc: { value: 1 },
            },
            {
                upsert: true,               // Insert if not found
                returnDocument: 'after',    // Return the updated document
            },
        );
        if (!result) {
            throw new Error('Failed to get counter value');
        }
        return result.value;
    }

    // PLAN

    /**
     * @inheritdoc
     */
    async getPlans(customerType: CustomerType): Promise<Plan[]> {
        const matcher = { customerType };
        assertSafeMatcher(matcher);
        const db = await this.ensureConnected();
        const documents = await db.collection(MongoDB.PLAN_COLLECTION).find(matcher).toArray();
        return documents.map(document => Plan.fromObject(document));
    }

    // CUSTOMER

    /**
     * @inheritdoc
     */
    async countCustomers(): Promise<number> {
        const db = await this.ensureConnected();
        return await db.collection(MongoDB.CUSTOMER_COLLECTION).countDocuments();
    }
    
    /**
     * @inheritdoc
     */
    async getAllCustomers(): Promise<Customer[]> {
        const db = await this.ensureConnected();
        const documents = await db.collection(MongoDB.CUSTOMER_COLLECTION).find({}).toArray();
        return documents.map(document => {
            const customer = new Customer(
                document.email,
                document.password,
                document.name,
                document.cid,
                document.remoteId,
                document.bearer,
                document.inviteId,
                document.createdAt,
                document.type,
                document.theme,
                document.subscribedCollectors,
                document.isSubscribedToAll,
                document.authenticationMethod,
                document.displaySketchCollectors,
                document.maxDelayBetweenCollect,
                Plan.fromObject(document.plan),
                Bill.fromObjects(document.bills),
            );
            customer.id = document._id.toString();
            return customer;
        });
    }

    /**
     * @inheritdoc
     */
    async createCustomer(customer: Customer): Promise<Customer> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.CUSTOMER_COLLECTION).insertOne({
            email: customer.email,
            password: customer.password,
            name: customer.name,
            cid: customer.cid,
            remoteId: customer.remoteId,
            bearer: customer.bearer,
            inviteId: customer.inviteId,
            createdAt: customer.createdAt,
            type: customer.type,
            theme: customer.theme,
            subscribedCollectors: customer.subscribedCollectors,
            isSubscribedToAll: customer.isSubscribedToAll,
            authenticationMethod: customer.authenticationMethod,
            displaySketchCollectors: customer.displaySketchCollectors,
            maxDelayBetweenCollect: customer.maxDelayBetweenCollect,
            plan: customer.plan,
            bills: customer.bills,
        });
        customer.id = document.insertedId.toString();
        return customer;
    }

    /**
     * Gets a customer from a matcher object.
     * @param matcher The matcher object to find the customer.
     * @returns The customer if found, otherwise null.
     */
    private async getCustomerFromMatcher(matcher: Record<string, unknown>): Promise<Customer|null> {
        assertSafeMatcher(matcher);
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.CUSTOMER_COLLECTION).findOne(matcher);
        if (!document) {
            return null;
        }
        const customer = new Customer(
            document.email,
            document.password,
            document.name,
            document.cid,
            document.remoteId,
            document.bearer,
            document.inviteId,
            document.createdAt,
            document.type,
            document.theme,
            document.subscribedCollectors,
            document.isSubscribedToAll,
            document.authenticationMethod,
            document.displaySketchCollectors,
            document.maxDelayBetweenCollect,
            Plan.fromObject(document.plan),
            Bill.fromObjects(document.bills),
        );
        customer.id = document._id.toString();
        return customer;
    }

    /**
     * @inheritdoc
     */
    async getCustomerFromBearer(bearer: string): Promise<Customer|null> {
        return await this.getCustomerFromMatcher({ bearer: bearer });
    }

    /**
     * @inheritdoc
     */
    async getCustomerFromEmail(email: string): Promise<Customer|null> {
        return await this.getCustomerFromMatcher({ email: email });
    }

    /**
     * @inheritdoc
     */
    async getCustomerFromEmailAndPassword(email: string, password: string): Promise<Customer|null> {
        // Fetch by email only, then verify the password against its per-customer salted hash
        const customer = await this.getCustomerFromMatcher({ email: email });
        if (!customer || !utils.verifyPassword(password, customer.password)) {
            return null;
        }
        return customer;
    }
    /**
     * @inheritdoc
     */
    async getCustomerFromInviteId(inviteId: string): Promise<Customer|null> {
        return await this.getCustomerFromMatcher({ inviteId: inviteId });
    }

    /**
     * @inheritdoc
     */
    async getCustomer(customer_id: string): Promise<Customer|null> {
        return await this.getCustomerFromMatcher({ _id: new ObjectId(customer_id) });
    }

    /**
     * @inheritdoc
     */
    async updateCustomer(customer: Customer): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.CUSTOMER_COLLECTION).updateOne(
            { _id: new ObjectId(customer.id) },
            { $set: {
                email: customer.email,
                password: customer.password,
                name: customer.name,
                cid: customer.cid,
                remoteId: customer.remoteId,
                bearer: customer.bearer,
                type: customer.type,
                theme: customer.theme,
                subscribedCollectors: customer.subscribedCollectors,
                isSubscribedToAll: customer.isSubscribedToAll,
                authenticationMethod: customer.authenticationMethod,
                displaySketchCollectors: customer.displaySketchCollectors,
                maxDelayBetweenCollect: customer.maxDelayBetweenCollect,
                plan: customer.plan,
                bills: customer.bills,
            }},
        );
    }

    /**
     * @inheritdoc
     */
    async getCustomerStats(customer_id: string): Promise<CustomerStats> {
        const db = await this.ensureConnected();
        const pipeline = buildCustomerStatsPipeline({ _id: new ObjectId(customer_id) });
        const documents = await db.collection(MongoDB.CUSTOMER_COLLECTION).aggregate(pipeline).toArray();
        if (documents.length === 0) {
            throw new Error('No documents found for customer stats'); 
        }
        if (documents.length > 1) {
            throw new Error('Multiple documents found for customer stats'); 
        }

        const document = documents[0];

        // Calculate totals
        const totalUsers = document.usersByMonth.reduce((sum, item) => sum + item.users, 0);
        const totalCredentials = document.credentialsByMonth.reduce((sum, item) => sum + item.credentials, 0);
        const totalCredentialsAuthenticationError = document.credentialsByMonth.reduce((sum, item) => sum + item.credentialsAuthenticationError, 0);
        const totalCredentialsDisconnectedError = document.credentialsByMonth.reduce((sum, item) => sum + item.credentialsDisconnectedError, 0);
        const totalInvoices = document.invoicesByMonth.reduce((sum, item) => sum + item.invoices, 0);

        // Build byMonth object
        const byMonth: { [key: string]: {
            users: number;
            credentials: number;
            credentialsAuthenticationError: number;
            credentialsDisconnectedError: number;
            invoices: number
        } } = {};
        
        // Add users
        document.usersByMonth.forEach(item => {
            if (item.month) {
                if (!byMonth[item.month]) {
                    byMonth[item.month] = { users: 0, credentials: 0, credentialsAuthenticationError: 0, credentialsDisconnectedError: 0, invoices: 0 };
                }
                byMonth[item.month].users = item.users;
            }
        });

        // Add credentials
        document.credentialsByMonth.forEach(item => {
            if (item.month) {
                if (!byMonth[item.month]) {
                    byMonth[item.month] = { users: 0, credentials: 0, credentialsAuthenticationError: 0, credentialsDisconnectedError: 0, invoices: 0 };
                }
                byMonth[item.month].credentials = item.credentials;
            }
        });

        // Add credentials authentication errors
        document.credentialsByMonth.forEach(item => {
            if (item.month) {
                if (!byMonth[item.month]) {
                    byMonth[item.month] = { users: 0, credentials: 0, credentialsAuthenticationError: 0, credentialsDisconnectedError: 0, invoices: 0 };
                }
                byMonth[item.month].credentialsAuthenticationError = item.credentialsAuthenticationError;
            }
        });

        // Add credentials disconnected errors
        document.credentialsByMonth.forEach(item => {
            if (item.month) {
                if (!byMonth[item.month]) {
                    byMonth[item.month] = { users: 0, credentials: 0, credentialsAuthenticationError: 0, credentialsDisconnectedError: 0, invoices: 0 };
                }
                byMonth[item.month].credentialsDisconnectedError = item.credentialsDisconnectedError;
            }
        });

        // Add invoices
        document.invoicesByMonth.forEach(item => {
            if (item.month) {
                if (!byMonth[item.month]) {
                    byMonth[item.month] = { users: 0, credentials: 0, credentialsAuthenticationError: 0, credentialsDisconnectedError: 0, invoices: 0 };
                }
                byMonth[item.month].invoices = item.invoices;
            }
        });

        // Sort byMonth by month descending
        const sortedByMonth: { [key: string]: { users: number; credentials: number; credentialsAuthenticationError: number; credentialsDisconnectedError: number; invoices: number } } = {};
        Object.keys(byMonth).sort((a, b) => (a < b ? 1 : -1)).forEach(key => {
            sortedByMonth[key] = byMonth[key];
        });

        // Build byMonth object
        const collectors: { [key: string]: number } = {};

        // Add collectors
        document.collectorStats.forEach(item => {
            collectors[item.collector_id] = item.credentials;
        });

        const stats: CustomerStats = {
            users: totalUsers,
            credentials: totalCredentials,
            credentialsAuthenticationError: totalCredentialsAuthenticationError,
            credentialsDisconnectedError: totalCredentialsDisconnectedError,
            invoices: totalInvoices,
            byMonth: sortedByMonth,
            collectors: collectors,
        };

        return stats;
    }

    /**
     * @inheritdoc
     */
    async getAllCustomerData(customer_id: string): Promise<AllCustomerData> {
        const db = await this.ensureConnected();
        const pipeline = getAllCustomerData({ _id: new ObjectId(customer_id) });
        const documents = await db.collection(MongoDB.CUSTOMER_COLLECTION).aggregate(pipeline).toArray();
        if (documents.length === 0) {
            throw new Error('No documents found for all customer data');
        }
        if (documents.length > 1) {
            throw new Error('Multiple documents found for all customer data');
        }

        const document = documents[0];
        for (const user of document.users) {
            user.id = user._id.toString();
            for (const credential of user.credentials) {
                credential.id = credential._id.toString();
            }
        }
        return document as AllCustomerData;
    }

    // USER

    /**
     * @inheritdoc
     */
    async getUsers(customer_id: string): Promise<User[]> {
        const db = await this.ensureConnected();
        const documents = await db.collection(MongoDB.USER_COLLECTION).find({
            customer_id: new ObjectId(customer_id),
        }).toArray();
        return documents.map(document => {
            const user = new User(
                document.customer_id.toString(),
                document.remote_id,
                document.password,
                document.bearer,
                document.name,
                document.cid,
                document.location,
                document.locale,
                document.createdAt,
            );
            user.id = document._id.toString();
            return user;
        });
    }

    /**
     * Gets a user from a matcher object.
     * @param matcher The matcher object to find the user.
     * @returns The user if found, otherwise null.
     */
    private async getUserFromMatcher(matcher: Record<string, unknown>): Promise<User|null> {
        assertSafeMatcher(matcher);
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.USER_COLLECTION).findOne(matcher);
        if (!document) {
            return null;
        }
        const user = new User(
            document.customer_id.toString(),
            document.remote_id,
            document.password,
            document.bearer,
            document.name,
            document.cid,
            document.location,
            document.locale,
            document.createdAt,
        );
        user.id = document._id.toString();
        return user;
    }

    /**
     * @inheritdoc
     */
    async getUser(user_id: string): Promise<User|null> {
        return await this.getUserFromMatcher({ _id: new ObjectId(user_id) });
    }

    /**
     * @inheritdoc
     */
    async getUserFromBearer(bearer: string): Promise<User|null> {
        return await this.getUserFromMatcher({ bearer: bearer });
    }

    /**
     * @inheritdoc
     */
    async getUserFromRemoteId(remoteId: string): Promise<User|null> {
        return await this.getUserFromMatcher({ remote_id: remoteId });
    }

    /**
     * @inheritdoc
     */
    async getUserFromRemoteIdAndPassword(remoteId: string, password: string): Promise<User|null> {
        // Fetch by remote_id only, then verify the password against its per-user salted hash
        const user = await this.getUserFromMatcher({ remote_id: remoteId });
        if (!user || !utils.verifyPassword(password, user.password)) {
            return null;
        }
        return user;
    }

    /**
     * @inheritdoc
     */
    async getUserFromCustomerIdAndRemoteId(customer_id: string, remote_id: string): Promise<User|null> {
        return await this.getUserFromMatcher({
            customer_id: new ObjectId(customer_id),
            remote_id,
        });
    }

    /**
     * @inheritdoc
     */
    async getUserBellongingToCustomer(user_id: string, customer_id: string): Promise<User|null> {
        return await this.getUserFromMatcher({
            _id: new ObjectId(user_id),
            customer_id: new ObjectId(customer_id),
        });
    }

    /**
     * @inheritdoc
     */
    async createUser(user: User): Promise<User> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.USER_COLLECTION).insertOne({
            customer_id: new ObjectId(user.customer_id),
            remote_id: user.remote_id,
            password: user.password,
            bearer: user.bearer,
            name: user.name,
            cid: user.cid,
            location: user.location,
            locale: user.locale,
            createdAt: user.createdAt,
        });
        user.id = document.insertedId.toString();
        return user;
    }

    /**
     * @inheritdoc
     */
    async updateUser(user: User): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.USER_COLLECTION).updateOne(
            { _id: new ObjectId(user.id) },
            { $set: {
                customer_id: new ObjectId(user.customer_id),
                remote_id: user.remote_id,
                password: user.password,
                bearer: user.bearer,
                name: user.name,
                cid: user.cid,
                location: user.location,
                locale: user.locale,
            }},
        );
    }

    /**
     * @inheritdoc
     */
    async deleteUser(user_id: string): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.USER_COLLECTION).deleteOne({
            _id: new ObjectId(user_id),
        });
    }

    // CREDENTIAL

    /**
     * @inheritdoc
     */
    async getCredentialsIdToCollect(): Promise<string[]> {
        const db = await this.ensureConnected();
        const query = {
            $and: [
                { 
                    $or: [
                        { remote: { $exists: false } },
                        { remote: false },
                    ]
                },
                {
                    $or: [
                        { last_collect_timestamp: NaN },
                        {
                            $and: [
                                { $expr: { $lt: [ '$last_collect_timestamp', '$next_collect_timestamp' ] } },
                                { $expr: { $lt: [ '$next_collect_timestamp', Date.now() ] } },
                                { 'state.index': { $gte: 0 } },
                            ],
                        },
                    ],
                },
            ],
        };
        const documents = await db.collection(MongoDB.CREDENTIAL_COLLECTION).aggregate([
            { $match: query },
            { $project: { _id: 1 } },
        ]).toArray();
        return documents.map(document => document._id.toString());
    }

    /**
     * @inheritdoc
     */
    async getCredentials(user_id: string): Promise<Credential[]> {
        const db = await this.ensureConnected();
        const documents = await db.collection(MongoDB.CREDENTIAL_COLLECTION).find({
            user_id: new ObjectId(user_id),
        }).toArray();
        return documents.map(document => {
            const credential = new Credential(
                document.user_id.toString(),
                document.collector_id,
                document.note,
                document.secret_id,
                document.create_timestamp,
                document.download_from_timestamp,
                document.remote,
                document.last_collect_timestamp,
                document.next_collect_timestamp,
                document.firstAuthenticationDate ? new Date(document.firstAuthenticationDate) : null,
                document.invoices,
                State.fromObject(document.state),
            );
            credential.id = document._id.toString();
            return credential;
        });
    }

    /**
     * @inheritdoc
     */
    async getCredential(credential_id: string): Promise<Credential|null> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.CREDENTIAL_COLLECTION).findOne({
            _id: new ObjectId(credential_id),
        });
        if (!document) {
            return null;
        }
        const credential = new Credential(
            document.user_id.toString(),
            document.collector_id,
            document.note,
            document.secret_id,
            document.create_timestamp,
            document.download_from_timestamp,
            document.remote,
            document.last_collect_timestamp,
            document.next_collect_timestamp,
            document.firstAuthenticationDate ? new Date(document.firstAuthenticationDate) : null,
            document.invoices,
            State.fromObject(document.state),
        );
        credential.id = document._id.toString();
        return credential;
    }

    /**
     * @inheritdoc
     */
    async createCredential(credential: Credential): Promise<Credential> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.CREDENTIAL_COLLECTION).insertOne({
            user_id: new ObjectId(credential.user_id),
            collector_id: credential.collector_id,
            note: credential.note,
            secret_id: credential.secret_id,
            create_timestamp: credential.create_timestamp,
            download_from_timestamp: credential.download_from_timestamp,
            remote: credential.remote,
            last_collect_timestamp: credential.last_collect_timestamp,
            next_collect_timestamp: credential.next_collect_timestamp,
            firstAuthenticationDate: credential.firstAuthenticationDate,
            invoices: credential.invoices,
            state: credential.state,
        });
        credential.id = document.insertedId.toString();
        return credential;
    }

    /**
     * @inheritdoc
     */
    async updateCredential(credential: Credential): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.CREDENTIAL_COLLECTION).updateOne(
            { _id: new ObjectId(credential.id) },
            { $set: {
                user_id: new ObjectId(credential.user_id),
                collector_id: credential.collector_id,
                note: credential.note,
                secret_id: credential.secret_id,
                last_collect_timestamp: credential.last_collect_timestamp,
                next_collect_timestamp: credential.next_collect_timestamp,
                firstAuthenticationDate: credential.firstAuthenticationDate,
                invoices: credential.invoices,
                state: credential.state,
            }},
        );
    }

    /**
     * @inheritdoc
     */
    async deleteCredential(user_id: string, credential_id: string): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.CREDENTIAL_COLLECTION).deleteOne({
            _id: new ObjectId(credential_id),
            user_id: new ObjectId(user_id),
        });
    }

    /**
     * @inheritdoc
     */
    async deleteCredentials(user_id: string): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.CREDENTIAL_COLLECTION).deleteMany({
            user_id: new ObjectId(user_id),
        });
    }

    // COLLECTOR MEMORY

    /**
     * @inheritdoc
     */
    async getCollectorMemories(): Promise<CollectorMemory[]> {
        if (!this.db) {
            throw new Error('Database is not connected');
        }
        const documents = await this.db.collection(MongoDB.COLLECTOR_MEMORY_COLLECTION).find({}).toArray();
        return documents.map(document => {
            const collectorMemory = new CollectorMemory(
                document.collector_id,
                ActionV2Factory.fromObjects(document.actionsV2),
                document.customerAreaUrl,
                document.entryUrl,
                document.tips,
            );
            collectorMemory.id = document._id.toString();
            return collectorMemory;
        });
    }

    /**
     * @inheritdoc
     */
    async getCollectorMemory(collector_id: string): Promise<CollectorMemory | null> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.COLLECTOR_MEMORY_COLLECTION).findOne({ collector_id: collector_id });
        if (!document) {
            return null;
        }
        const collectorMemory = new CollectorMemory(
            document.collector_id,
            ActionV2Factory.fromObjects(document.actionsV2),
            document.customerAreaUrl,
            document.entryUrl,
            document.tips,
        );
        collectorMemory.id = document._id.toString();
        return collectorMemory;
    }

    /**
     * @inheritdoc
     */
    async createCollectorMemory(collectorMemory: CollectorMemory): Promise<CollectorMemory> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.COLLECTOR_MEMORY_COLLECTION).insertOne({
            collector_id: collectorMemory.collector_id,
            actionsV2: collectorMemory.actionsV2,
            customerAreaUrl: collectorMemory.customerAreaUrl,
            entryUrl: collectorMemory.entryUrl,
            tips: collectorMemory.tips,
        });
        collectorMemory.id = document.insertedId.toString();
        return collectorMemory;
    }

    /**
     * @inheritdoc
     */
    async updateCollectorMemory(collectorMemory: CollectorMemory): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.COLLECTOR_MEMORY_COLLECTION).updateOne(
            { _id: new ObjectId(collectorMemory.id) },
            { $set: {
                collector_id: collectorMemory.collector_id,
                actionsV2: collectorMemory.actionsV2,
                customerAreaUrl: collectorMemory.customerAreaUrl,
                entryUrl: collectorMemory.entryUrl,
                tips: collectorMemory.tips,
            }},
        );
    }

    // CALLBACK

    /**
     * @inheritdoc
     */
    async getCallbacks(customer_user_id: string): Promise<Callback[]> {
        const db = await this.ensureConnected();
        const documents = await db.collection(MongoDB.CALLBACK_COLLECTION).find({
            customer_user_id: new ObjectId(customer_user_id),
        }).toArray();
        return documents.map(document => {
            const callback = new Callback(
                document.customer_user_id,
                document.integration_id,
                document.secret_id,
                document.createdAt,
                document.automaticExport,
            );
            callback.id = document._id.toString();
            return callback;
        });
    }

    /**
     * @inheritdoc
     */
    async getCallback(callback_id: string): Promise<Callback | null> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.CALLBACK_COLLECTION).findOne({
            _id: new ObjectId(callback_id),
        });
        if (!document) {
            return null;
        }
        const callback = new Callback(
            document.customer_user_id,
            document.integration_id,
            document.secret_id,
            document.createdAt,
            document.automaticExport,
        );
        callback.id = document._id.toString();
        return callback;
    }

    /**
     * @inheritdoc
     */
    async createCallback(callback: Callback): Promise<Callback> {
        const db = await this.ensureConnected();
        const document = await db.collection(MongoDB.CALLBACK_COLLECTION).insertOne({
            customer_user_id: new ObjectId(callback.customer_user_id),
            integration_id: callback.integration_id,
            secret_id: callback.secret_id,
            createdAt: callback.createdAt,
            automaticExport: callback.automaticExport,
        });
        callback.id = document.insertedId.toString();
        return callback;
    }

    /**
     * @inheritdoc
     */
    async updateCallback(callback: Callback): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.CALLBACK_COLLECTION).updateOne(
            { _id: new ObjectId(callback.id) },
            { $set: {
                automaticExport: callback.automaticExport,
            }},
        );
    }

    /**
     * @inheritdoc
     */
    async deleteCallback(callback_id: string): Promise<void> {
        const db = await this.ensureConnected();
        await db.collection(MongoDB.CALLBACK_COLLECTION).deleteOne({
            _id: new ObjectId(callback_id),
        });
    }
}
