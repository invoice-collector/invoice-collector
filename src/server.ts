import http from 'http';
import { DatabaseFactory } from './database/databaseFactory';
import { Secret } from './model/secret';
import { SecretManagerFactory } from './secret_manager/secretManagerFactory';
import { MissingField, MissingParams, StatusError } from './error';
import { CollectorLoader } from './collectors/collectorLoader';
import { User, UserStats } from './model/user';
import { Customer, CustomerAuthenticationMethod, CustomerStats } from './model/customer';
import { CustomerType } from './model/customerType';
import { Credential } from './model/credential';
import { CollectTask } from './tasks/collect/collectTask';
import { AbstractCollector, CollectorState, CollectorType, Config } from './collectors/abstractCollector';
import { AnalyticsFactory } from './analytics/analyticsFactory';
import * as utils from './utils';
import { CollectPool } from './tasks/collect/collectPool';
import { Collect } from './tasks/collect/collect';
import { I18n } from './i18n';
import { Plan } from './model/plan';
import { State } from './model/state';
import { WebSocketServer } from './websocket/webSocketServer';
import { IntegrationLoader } from './integration/integrationLoader';
import { Callback } from './model/callback';
import { IntegrationConfig } from './integration/abstractIntegration';
import { TokenManager } from './tokenManager';
import { BillTask } from './tasks/bill/billTask';
import { ExtensionTransport } from './driver/extension/extensionTransport';
import { WebCollector } from './collectors/webCollector';
import { AbstractProxy } from './proxy/abstractProxy';
import { FeedbackType, NewCollectorSchema } from './analytics/abstractAnalytics';

export class Server {

    static MAX_CREDENTIAL_PARAMS_BYTES = 50 * 1024; // 50KB

    tokenManager: TokenManager;
    collectTask: CollectTask;
    billTask: BillTask;
    httpServer: http.Server | null = null;
    terminating: boolean = false;

    /**
     * Constructs a new Server instance.
     */
    constructor() {
        this.tokenManager = new TokenManager();
        this.collectTask = new CollectTask();
        this.billTask = new BillTask();
	}

    /**
     * Starts the server by loading collectors, connecting to the database and secret manager, and starting background tasks.
     */
    async start(){
        // Load all collectors
        await CollectorLoader.load();

        // Connect to database
        await DatabaseFactory.getDatabase().connect();

        // Load secret manager and connect to it
        await SecretManagerFactory.load();
        await SecretManagerFactory.getSecretManager().connect();

        // Check if analytics server is reachable
        AnalyticsFactory.getInstance().ping()
            .then(() => {
                console.log('Pong! Analytics server successfully reached');
            })
            .catch(() => {
                console.error('Could not reach analytics server. You are still able to use the product but some features may not work as expected.');
            });

        // Start collect task
        this.collectTask.start();
        // Start bill task
        this.billTask.start();
    }

    /**
     * Stop the server and all background tasks.
     * Return immediately if the server is already terminating.
     */
    async stop(): Promise<void> {
        // Exit if already terminating to prevent multiple stop attempts
        if (this.terminating) {
            return;
        }
        this.terminating = true;
        console.log('Stopping server...');

        try {
            // Stop http server
            if (this.httpServer) {
                this.httpServer.close();
            }

            // Stop bill task
            await this.billTask.stop();

            // Stop collect task
            await this.collectTask.stop();

            // Wait for all collects to finish before proceeding
            await CollectPool.getInstance().waitForAllCollectsToFinish();

            // Close connection with the secret manager
            await SecretManagerFactory.getSecretManager().disconnect();

            // Close connection with the database
            await DatabaseFactory.getDatabase().disconnect();
        } catch (error) {
            console.error('Error while stopping server:');
            console.error(error);
        }

        // Exit the process after stopping all tasks and the HTTP server
        console.log('Server stopped');
        process.exit();
    }

    // ---------- GENERAL ENDPOINTS ----------

    /**
     * Ping the service dependencies to check their health status.
     * @param bearer The bearer token used for authentication.
     * @returns An object indicating the health status of the analytics server, database, and secret manager.
     */
    public async get_ping(
        bearer: string | undefined,
    ): Promise<{
        analytics: boolean,
        database: boolean,
        secretManager: boolean
    }> {
        // Get user from bearer or token
        await this.tokenManager.getCustomerFromBearer(bearer);

        // Ping analytics server, database and secret manager in parallel
        const [analytics, database, secretManager] = await Promise.all([
            AnalyticsFactory.getInstance().ping()
                .then(() => true)
                .catch((error) => {
                    console.error(error);
                    return false;
                }),
            DatabaseFactory.getDatabase().ping()
                .then(() => true)
                .catch((error) => {
                    console.error(error);
                    return false;
                }),
            SecretManagerFactory.getSecretManager().ping()
                .then(() => true)
                .catch((error) => {
                    console.error(error);
                    return false;
                }),
        ]);
        return { analytics, database, secretManager };
    }

    // TOKEN AUTHENTICATION
    /**
     * Returns a UI page for the user to add credentials.
     * @param token The token used for authentication.
     * @param types Comma-separated list of collector types to retrieve. Empty means all types.
     * @param states Comma-separated list of collector states to retrieve. Empty means all states.
     * @returns An object containing the collectors, locale, and theme for the UI page.
     */
    public async get_ui(
        token: any,
        types: any,
        states: any,
    ): Promise<{
        collectors: Config[],
        locale: string,
        theme: string,
    }> {
        // Get user from token
        const user = await this.tokenManager.getUserFromUiToken(token);

        // Get customer from user
        const customer = await user.getCustomer();

        // Get collectors
        const collectors = await this.get_collectors(
            undefined,
            token,
            user.locale,
            types,
            states,
        );

        // Return collectors, locale and theme
        return {
            collectors,
            locale: user.locale,
            theme: customer.theme,
        };
    }

    // TOKEN AUTHENTICATION
    /**
     * Submits feedback from the user to the analytics server.
     * Authentication can be done using either the bearer token or the token parameter.
     * @param bearer The bearer token used for authentication.
     * @param token The token used for authentication.
     * @param type The type of feedback (e.g., sketch, custom, new_collector).
     * @param body The feedback body provided by the user.
     */
    public async post_feedback(
        bearer: string | undefined,
        token: any,
        type: string | string[],
        body: string | undefined,
    ): Promise<void> {
        // Check if type field is missing
        if(!type) {
            throw new MissingField('type');
        }

        // Check if message field is missing
        if(!body) {
            throw new MissingField('body');
        }

        // Check type type
        if(typeof type !== "string") {
            throw new StatusError("Feedback type must be a string.", 400);
        }

        // If type is new collector
        if(type === FeedbackType.SKETCH || type === FeedbackType.CUSTOM) {
            //Nothing to check
        }
        // If type is custom
        else if(type === FeedbackType.NEW_COLLECTOR) {
            const result = NewCollectorSchema.safeParse(body);
            if (!result.success) {
                throw new StatusError(`Invalid body format: ${result.error.message}`, 400);
            }
        }
        // If type is not recognized
        else {
            throw new StatusError(`Feedback type "${type}" is not valid. Possible values are: ${Object.values(FeedbackType).join(', ')}`, 400);
        }

        // Get customer from bearer or token
        const customer = await this.tokenManager.getCustomerFromBearerOrToken(bearer, token);

        // Send feedback to analytics server
        await AnalyticsFactory.getInstance().feedback(
            type,
            JSON.stringify(body),
            customer.email,
            '',
        );
    }

    // ---------- LOGIN/SIGNUP/RESET ENDPOINTS ----------

    // NO AUTHENTICATION
    /**
     * Login a customer or user and return a session bearer token.
     * @param email The email of the customer or user attempting to log in.
     * @param password The password of the customer or user attempting to log in.
     * @returns An object containing the session bearer token and the type of user ('customer' or 'user').
     */
    public async post_login(
        email: string | undefined,
        password: string | undefined,
    ): Promise<{
        bearer: string,
        type: string
    }> {
        // Check if email field is missing
        if(!email) {
            throw new MissingField('email');
        }

        // Check if password field is missing
        if(!password) {
            throw new MissingField('password');
        }

        // Get customer from email (password verified against its salted hash in the database layer)
        const customer = await Customer.fromEmailAndPassword(email, password);

        // If customer exists
        if(customer) {
            // Generate session bearer token
            const customerUiBearer = this.tokenManager.createCustomerUiBearer(customer.id);

            // Return bearer token
            return {
                bearer: customerUiBearer,
                type: 'customer',
            };
        }
        else {
            // Get user from remote_id and password
            const user = await User.fromRemoteIdAndPassword(email, password);
            
            // Check if user exists
            if(!user) {
                throw new StatusError('Your email or password is incorrect.', 401);
            }

            // Generate session bearer token
            const userUiBearer = this.tokenManager.createUserUiBearer(user.id);

            // Return bearer token
            return {
                bearer: userUiBearer,
                type: 'user',
            };
        }
    }

    // NO AUTHENTICATION
    /**
     * Sign up a new customer or user.
     * @param email The email of the customer or user signing up.
     * @param name The name of the customer or user signing up.
     * @param cid The company ID associated with the customer or user.
     * @param locale The locale of the customer or user.
     * @param inviteId The invite ID used for user signups.
     * @param type The type of the customer signing up.
     */
    public async post_signup(
        email: string | undefined,
        name: string | undefined,
        cid: string | undefined,
        locale: string | undefined,
        inviteId: string | undefined,
        type: unknown,
    ): Promise<void> {
        // Check if email field is missing
        if(!email) {
            throw new MissingField('email');
        }

        // Check if name field is missing
        if(!name) {
            throw new MissingField('name');
        }

        // Check if cid field is missing
        if(!cid) {
            throw new MissingField('cid');
        }

        // Check if email is valid
        if(!utils.checkEmailIsValid(email)) {
            throw new StatusError(`Email "${email}" is not valid.`, 400);
        }

        // Check if email contains alias
        if(email.includes('+')) {
            throw new StatusError(`Email "${email}" is not valid. Aliases are not allowed.`, 400);
        }

        // Check if customer already exists
        let customer = await Customer.fromEmail(email);

        // Check if user already exists
        let user = await User.fromRemoteId(email);

        // If customer or user exists, raise error
        if(customer || user) {
            throw new StatusError(`An account with email "${email}" already exists. Please log in instead.`, 400);
        }

        // If inviteId is provided, it is a user signup
        if (inviteId) {
            // Get customer id from invite id
            customer = await Customer.fromInviteId(inviteId);

            // If no customer found for invite id, raise error
            if (!customer) {
                throw new StatusError(`No customer found for invite ID "${inviteId}".`, 400);
            }

            // Create new user for existing customer
            user = new User(
                customer.id,
                email,
                User.DEFAULT_PASSWORD,
                User.DEFAULT_BEARER,
                name,
                cid,
                null,
                locale || I18n.DEFAULT_LOCALE,
                Date.now(),
            );

            // Commit changes in database
            await user.commit();

            // Send welcome email
            await AnalyticsFactory.getInstance().sendWelcomeEmail(email, user.locale);

            // Handle password reset for user
            await this.handleUserResetPassword(user);
        }
        else {
            // Check if customerType field is missing
            if(type === undefined || type === null || type === '') {
                throw new MissingField('type');
            }

            // Check if customerType is valid
            if(typeof type !== 'string' || !Object.values(CustomerType).includes(type as CustomerType)) {
                throw new StatusError(`Customer type "${type}" is not supported. Available types are: ${Object.values(CustomerType).join(', ')}.`, 400);
            }

            // Create new customer
            customer = new Customer(
                email,
                Customer.DEFAULT_PASSWORD,
                name,
                cid,
                Customer.DEFAULT_REMOTE_ID,
                Customer.DEFAULT_BEARER,
                utils.convertNameToInviteId(name),
                Date.now(),
                type as CustomerType
            );

            // Commit changes in database
            await customer.commit();

            // Send welcome email
            await AnalyticsFactory.getInstance().sendWelcomeEmail(email, locale || I18n.DEFAULT_LOCALE);

            // Handle password reset for customer
            await this.handleCustomerResetPassword(customer);
        }
    }

    // NO AUTHENTICATION
    /**
     * Initiates the password reset process for a customer or user based on the provided email.
     * @param email The email of the customer or user requesting a password reset.
     */
    public async post_forgot(
        email: string | undefined,
    ): Promise<void> {
        // Check if email field is missing
        if(!email) {
            throw new MissingField('email');
        }

        // Check if email is a string to prevent NoSQL operator injection
        if(typeof email !== 'string') {
            throw new StatusError('The field "email" must be a string.', 400);
        }

        // Get customer from email
        const customer = await Customer.fromEmail(email);

        // If customer exists
        if(customer) {
            // Handle password reset for customer
            await this.handleCustomerResetPassword(customer);
        }
        else {
            // Check if a user exists instead
            const user = await User.fromRemoteId(email);

            // If user exists
            if(user) {
                // Handle password reset for user
                await this.handleUserResetPassword(user);
            }
        }
    }

    // RESET TOKEN AUTHENTICATION
    /**
     * Resets the password for a customer or user using the provided reset token and new password.
     * @param resetToken The reset token received by the customer or user.
     * @param password The new password to set for the customer or user.
     */
    public async post_reset(
        resetToken: any,
        password: string,
    ): Promise<void> {

        // Check if reset token exists and is a string
        if (!resetToken ||typeof resetToken !== 'string') {
            throw new MissingField('token');
        }

        // Check if password exists and is a string
        if (!password || typeof password !== 'string') {
            throw new MissingField('password');
        }

        // Get customer id from reset token
        const customerId = this.tokenManager.getCustomerIdFromResetToken(resetToken);

        // If reset token belongs to a customer
        if(customerId !== undefined) {
            // Get customer from id
            const customer = await Customer.fromId(customerId);

            // Check if customer exists
            if(!customer) {
                throw new StatusError(`Customer with id "${customerId}" not found.`, 400);
            }

            // Set new password
            customer.password = utils.hashPassword(password);

            // Commit changes in database
            await customer.commit();

            // Delete customer reset token
            this.tokenManager.deleteCustomerResetToken(resetToken);

            // Revoke existing sessions so a leaked/compromised bearer can't survive a password reset
            this.tokenManager.deleteCustomerUiBearersForCustomer(customerId);
        }
        // If reset token belongs to a user
        else {
            // Get user id from reset token
            const userId = this.tokenManager.getUserIdFromResetToken(resetToken);

            // If reset token belongs to a user
            if(userId !== undefined) {
                // Get user from id
                const user = await User.fromId(userId);

                // Check if user exists
                if(!user) {
                    throw new StatusError(`User with id "${userId}" not found.`, 400);
                }

                // Set new password
                user.password = utils.hashPassword(password);

                // Commit changes in database
                await user.commit();

                // Delete user reset token
                this.tokenManager.deleteUserResetToken(resetToken);

                // Revoke existing sessions so a leaked/compromised bearer can't survive a password reset
                this.tokenManager.deleteUserUiBearersForUser(userId);
            }
            else {
                throw new StatusError('Invalid reset token. Your reset link probably expired.', 401);
            }
        }
    }

    // ---------- CUSTOMER ENDPOINTS ----------

    // BEARER AUTHENTICATION
    /**
     * Gets the plans available to the authenticated customer.
     * @param bearer The bearer token of the customer.
     * @returns The matching plans.
     */
    public async get_plans(bearer: string | undefined): Promise<Plan[]> {
        // Get customer from bearer token
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);
        
        // Returns the available plans
        return await customer.availablePlans();
    }

    // BEARER AUTHENTICATION
    /**
     * Get the details of the customer based on the provided bearer token.
     * @param bearer The bearer token of the customer.
     * @returns The details of the customer.
     */
    public async get_customer(bearer: string | undefined): Promise<{
        id: string,
        email: string,
        name: string,
        remoteId: string,
        cid: string,
        inviteId: string,
        createdAt: number,
        theme: string,
        subscribedCollectors: string[],
        isSubscribedToAll: boolean,
        authenticationMethod: CustomerAuthenticationMethod,
        displaySketchCollectors: boolean,
        maxDelayBetweenCollect: number,
        plan: Plan
    }> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Return customer
        return {
            id: customer.id,
            email: customer.email,
            name: customer.name,
            remoteId: customer.remoteId,
            cid: customer.cid,
            inviteId: customer.inviteId,
            createdAt: customer.createdAt,
            theme: customer.theme,
            subscribedCollectors: customer.subscribedCollectors,
            isSubscribedToAll: customer.isSubscribedToAll,
            authenticationMethod: customer.authenticationMethod,
            displaySketchCollectors: customer.displaySketchCollectors,
            maxDelayBetweenCollect: customer.maxDelayBetweenCollect,
            plan: customer.plan,
        };
    }

    // BEARER AUTHENTICATION
    /**
     * Update the details of the customer.
     * @param bearer The bearer token of the customer.
     * @param name The new name of the customer. Won't update if undefined.
     * @param remoteId The new remote ID of the customer. Won't update if undefined.
     * @param cid The new CID of the customer. Won't update if undefined.
     * @param theme The new theme of the customer. Won't update if undefined.
     * @param subscribedCollectors The new list of subscribed collectors for the customer. Won't update if undefined.
     * @param isSubscribedToAll Whether the customer is subscribed to all collectors. Won't update if undefined.
     * @param authenticationMethod The new authentication method of the customer. Won't update if undefined.
     * @param displaySketchCollectors Whether to display sketch collectors for the customer. Won't update if undefined.
     * @returns The updated details of the customer.
     */
    public async put_customer(
        bearer: string | undefined,
        name: string | undefined,
        remoteId: string | undefined,
        cid: string | undefined,
        theme: string | undefined,
        subscribedCollectors: string[] | undefined,
        isSubscribedToAll: boolean | undefined,
        authenticationMethod: string | undefined,
        displaySketchCollectors: boolean | undefined,
    ): Promise<{
        id: string,
        email: string,
        name: string,
        remoteId: string,
        cid: string,
        inviteId: string,
        createdAt: number,
        theme: string,
        subscribedCollectors: string[],
        isSubscribedToAll: boolean,
        authenticationMethod: CustomerAuthenticationMethod,
        displaySketchCollectors: boolean,
        maxDelayBetweenCollect: number,
        plan: Plan
    }> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Check if name field is present
        if(name) {
            customer.name = name;
        }

        // Check if remoteId field is present
        if(remoteId) {
            customer.remoteId = remoteId;
        }

        // Check if cid field is present
        if(cid) {
            customer.cid = cid;
        }

        // Check if theme field is present
        if(theme) {
            customer.setTheme(theme);
        }

        if (subscribedCollectors) {
            await customer.setSubscribedCollectors(subscribedCollectors);
        }

        if (typeof isSubscribedToAll === 'boolean') {
            customer.isSubscribedToAll = isSubscribedToAll;
        }

        if (authenticationMethod) {
            customer.setAuthenticationMethod(authenticationMethod);
        }

        if (typeof displaySketchCollectors === 'boolean') {
            customer.displaySketchCollectors = displaySketchCollectors;
        }

        // Commit changes in database
        await customer.commit();

        // Return customer
        return {
            id: customer.id,
            email: customer.email,
            name: customer.name,
            remoteId: customer.remoteId,
            cid: customer.cid,
            inviteId: customer.inviteId,
            createdAt: customer.createdAt,
            theme: customer.theme,
            subscribedCollectors: customer.subscribedCollectors,
            isSubscribedToAll: customer.isSubscribedToAll,
            authenticationMethod: customer.authenticationMethod,
            displaySketchCollectors: customer.displaySketchCollectors,
            maxDelayBetweenCollect: customer.maxDelayBetweenCollect,
            plan: customer.plan,
        };
    }

    // BEARER AUTHENTICATION
    /**
     * Generates a new API bearer token for the customer associated with the provided bearer.
     * @param bearer The current bearer token of the customer.
     * @returns The newly generated API bearer token for the customer.
     */
    public async post_customer_bearer(bearer: string | undefined): Promise<{
        bearer: string
    }> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Generate api bearer
        const newBearer = utils.generate_bearer(utils.BearerType.CUSTOMER_API);

        // Update customer bearer
        customer.bearer = utils.hash_string(newBearer);;

        // Commit changes in database
        await customer.commit();

        // Return new bearer token
        return { bearer: newBearer };
    }

    // BEARER AUTHENTICATION
    /**
     * Get the statistics for the customer.
     * @param bearer The current bearer token of the customer.
     * @returns The statistics of the customer.
     */
    public async getCustomerStats(bearer: string | undefined): Promise<CustomerStats>{
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Get customer stats
        return await customer.getStats();
    }


    // ---------- USER ENDPOINTS ----------

    // BEARER AUTHENTICATION
    /**
     * Get the list of users associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @returns The list of users associated with the customer.
     */
    public async get_users(bearer: string | undefined): Promise<{
        id: string,
        customer_id: string,
        remote_id: string,
        name: string,
        cid: string,
        locale: string,
        createdAt: number,
        customer: {
            name: string,
            cid: string
        },
        stats: UserStats
    }[]> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Get users from customer
        const users = await customer.getUsers();

        // Return users
        return await Promise.all(users.map(async (user) => {
            // Get user stats
            const stats = await user.getStats();

            // Return user with credentials count
            return {
                id: user.id,
                customer_id: user.customer_id,
                remote_id: user.remote_id,
                name: user.name,
                cid: user.cid,
                locale: user.locale,
                createdAt: user.createdAt,
                customer: {
                    name: customer.name,
                    cid: customer.cid,
                },
                stats,
            };
        }));
    }

    // BEARER AUTHENTICATION
    /**
     * Creates a new user associated with the customer.
     * Do not create it if a user with the same remote ID already exists.
     * @param bearer The current bearer token of the customer.
     * @param remote_id The remote ID of the new user.
     * @param name The optional name of the new user.
     * @param cid The optional company ID of the new user.
     * @param locale The locale of the new user.
     * @param ip The IP address of the new user.
     * @returns The newly created user along with its statistics.
     */
    public async post_user(
        bearer: string | undefined,
        remote_id: string | undefined,
        name: string | undefined,
        cid: string | undefined,
        locale: string | undefined,
        ip: string | undefined,
    ): Promise<{
        id: string,
        customer_id: string,
        remote_id: string,
        name: string,
        cid: string,
        locale: string,
        createdAt: number,
        token: string,
        customer: {
            name: string,
            cid: string
        },
        stats: UserStats
    }> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Check if remote_id field is missing
        if(!remote_id) {
            throw new MissingField('remote_id');
        }

        // Check if locale field is missing
        if(!locale) {
            throw new MissingField('locale');
        }

        // Check if remote_id contains space
        if(remote_id.includes(' ')) {
            throw new StatusError(`Remote ID "${remote_id}" cannot contain spaces.`, 400);
        }

        // Check if locale is supported
        if(locale && !I18n.LOCALES.includes(locale)) {
            throw new StatusError(`Locale "${locale}" not supported. Available locales are: ${I18n.LOCALES.join(', ')}.`, 400);
        }

        // Check if customer with this remote_id/email already exists
        const existingCustomer = await Customer.fromEmail(remote_id);
        if (existingCustomer) {
            throw new StatusError('A customer with this email already exists.', 400);
        }

        // Check the user quota atomically to close a TOCTOU race that
        // would otherwise let concurrent requests bypass the plan's user limit
        const user = await utils.withLock(`user-quota-${customer.id}`, async () => {
            // Get user from remote_id
            let user = await customer.getUserFromRemoteId(remote_id);

            // If user does not exist, create it
            if(!user) {
                // Check if customer can add more users
                const canAddUser = await customer.canAddUser();

                // If customer cannot add more users, throw an error
                if (!canAddUser) {
                    throw new StatusError(`User limit reached. Max users: ${customer.plan.maxUsers}`, 403);
                }

                // Get user location
                const location = await AbstractProxy.locate(ip);
                // Create user
                user = new User(
                    customer.id,
                    remote_id,
                    User.DEFAULT_PASSWORD,
                    User.DEFAULT_BEARER,
                    name || User.DEFAULT_NAME,
                    cid || User.DEFAULT_CID,
                    location,
                    locale,
                    Date.now(),
                );
            }
            else {
                // Update user locale
                user.locale = locale;

                // If user location is unknown
                if (user.location === null) {
                    // Update user with location
                    user.location = await AbstractProxy.locate(ip);
                    if (user.location !== null) {
                        await user.commit();
                    }
                }
            }

            // Commit changes in database
            await user.commit();

            return user;
        });

        // Generate UI token
        const uiToken = this.tokenManager.createUserUiToken(user.id);

        // Get user stats
        const stats = await user.getStats();

        return {
            id: user.id,
            customer_id: user.customer_id,
            remote_id: user.remote_id,
            name: user.name,
            cid: user.cid,
            locale: user.locale,
            createdAt: user.createdAt,
            token: uiToken,
            customer: {
                name: customer.name,
                cid: customer.cid,
            },
            stats,
        };
    }

    // BEARER AUTHENTICATION
    /**
     * Gets the details of a specific user associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user to retrieve.
     * @returns The details of the specified user along with its statistics.
     */
    public async get_user(bearer: string | undefined, user_id: string): Promise<{
        id: string,
        customer_id: string,
        remote_id: string,
        name: string,
        cid: string,
        locale: string,
        createdAt: number,
        token: string,
        customer: {
            name: string,
            cid: string
        },
        stats: UserStats
    }> {
        // Get user from bearer
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, null);

        // Get customer from user
        const customer = await user.getCustomer();

        // Generate UI token
        const uiToken = this.tokenManager.createUserUiToken(user.id);

        // Get user stats
        const stats = await user.getStats();

        // Return user
        return {
            id: user.id,
            customer_id: user.customer_id,
            remote_id: user.remote_id,
            name: user.name,
            cid: user.cid,
            locale: user.locale,
            createdAt: user.createdAt,
            token: uiToken,
            customer: {
                name: customer.name,
                cid: customer.cid,
            },
            stats,
        };
    }

    // BEARER AUTHENTICATION
    /**
     * Updates the details of a specific user associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user to update.
     * @param remote_id The new remote ID of the user.
     * @param name The new name of the user.
     * @param cid The new Company ID of the user.
     * @param locale The new locale of the user.
     * @param ip The new IP address of the user.
     * @returns The updated details of the specified user along with its statistics.
     */
    public async put_user(
        bearer: string | undefined,
        user_id: string,
        remote_id: string | undefined,
        name: string | undefined,
        cid: string | undefined,
        locale: string | undefined,
        ip: string | undefined,
    ): Promise<{
        id: string,
        customer_id: string,
        remote_id: string,
        name: string,
        cid: string,
        locale: string,
        createdAt: number,
        customer: {
            name: string,
            cid: string
        },
        stats: UserStats
    }> {
        // Get user from bearer
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, null);

        // Get customer from user
        const customer = await user.getCustomer();

        // Check if remote_id field is present
        if(remote_id) {
            // Check if remote_id contains space
            if(remote_id.includes(' ')) {
                throw new StatusError(`Remote ID "${remote_id}" cannot contain spaces.`, 400);
            }
            // Check if a customer with this remote_id/email already exists
            const existingCustomer = await Customer.fromEmail(remote_id);
            if (existingCustomer) {
                throw new StatusError('A customer with this email already exists.', 400);
            }
            // Check if remote_id is already used by another user of the same customer
            const userFromRemoteId = await customer.getUserFromRemoteId(remote_id);
            if (userFromRemoteId && userFromRemoteId.id !== user.id) {
                throw new StatusError(`Remote ID "${remote_id}" is already used by another user.`, 400);
            }
            user.remote_id = remote_id;
        }

        // Check if name field is present
        if(name) {
            user.name = name;
        }

        // Check if cid field is present
        if(cid) {
            user.cid = cid;
        }

        // Check if locale field is present
        if(locale) {
            // Check if locale is supported
            if(locale && !I18n.LOCALES.includes(locale)) {
                throw new StatusError(`Locale "${locale}" not supported. Available locales are: ${I18n.LOCALES.join(', ')}.`, 400);
            }
            user.locale = locale;
        }

        // Check if ip field is present
        if(ip) {
            user.location = await AbstractProxy.locate(ip);
        }

        // Commit changes in database
        await user.commit();

        // Get user stats
        const stats = await user.getStats();

        // Return user
        return {
            id: user.id,
            customer_id: user.customer_id,
            remote_id: user.remote_id,
            name: user.name,
            cid: user.cid,
            locale: user.locale,
            createdAt: user.createdAt,
            customer: {
                name: customer.name,
                cid: customer.cid,
            },
            stats,
        };
    }

    /**
     * Generates a new API bearer token for the specified user.
     * @param bearer The current customer or user bearer token.
     * @param user_id The target user ID, or 'me' for the authenticated user.
     * @returns The newly generated API bearer token for the user.
     */
    public async post_user_bearer(bearer: string | undefined, user_id: string): Promise<{
        bearer: string
    }> {
        // Get user from bearer
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, null);

        // Compute hashed bearer
        const newBearer = utils.generate_bearer(utils.BearerType.USER_API);

        // Update customer bearer
        user.bearer = utils.hash_string(newBearer);

        // Commit changes in database
        await user.commit();

        // Return new bearer token
        return { bearer: newBearer };
    }

    // BEARER AUTHENTICATION
    /**
     * Deletes a specific user associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user to delete.
     */
    public async delete_user(bearer: string | undefined, user_id: string): Promise<void> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Check if user_id field is missing
        if(!user_id) {
            throw new MissingField('user_id');
        }

        // Get user from user_id
        const user = await customer.getUser(user_id);

        // Check if user exists
        if (!user) {
            throw new StatusError(`User with id "${user_id}" not found.`, 400);
        }

        // Delete user and all its credentials
        await user.delete();

        // Delete user from ui token mapping
        this.tokenManager.deleteUserUiTokensForUser(user.id);
    }

    // ---------- CREDENTIAL ENDPOINTS ----------

    // TOKEN AUTHENTICATION
    /**
     * Retrieves the credentials of a specific user associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user whose credentials are to be retrieved.
     * @param token The token used for authentication.
     * @returns The list of credentials associated with the specified user.
     */
    public async get_credentials(
        bearer: string | undefined,
        user_id: string,
        token: any,
    ): Promise<{
        id: string,
        user_id: string,
        note: string,
        remote: boolean,
        create_timestamp: number,
        download_from_timestamp: number,
        last_collect_timestamp: number,
        next_collect_timestamp: number,
        invoices: any[],
        state: State,
        collector: Config,
        wsPath: string | null
    }[]> {
        // Get user from bearer or token
         const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, token);

        // Get credentials from user
        const credentials = await user.getCredentials();

        // Build response 
        return await Promise.all(credentials.map(async credential => {
            // Get collector from id
            const collector = await CollectorLoader.get(credential.collector_id);

            // Get customer from user
            const customer = await user.getCustomer();

            // Update collector params based on customer settings
            AbstractCollector.updateCollectorParams(customer.authenticationMethod, collector.config);

            // Get current collect
            const collect = CollectPool.getInstance().get(credential.id);
            
            // If collect in progress
            if (collect && collect.state) {
                // Replace state with collect state
                credential.state = collect.state;
            }

            // Get ws path
            const wsPath = collect?.webSocketServer?.path || null;

            return {
                id: credential.id,
                user_id: credential.user_id,
                note: credential.note,
                remote: credential.remote,
                create_timestamp: credential.create_timestamp,
                download_from_timestamp: credential.download_from_timestamp,
                last_collect_timestamp: credential.last_collect_timestamp,
                next_collect_timestamp: credential.next_collect_timestamp,
                invoices: credential.invoices,
                state: I18n.translateState(credential.state, user.locale),
                collector: I18n.translateCollector(collector.config, user.locale),
                wsPath,
            };
        }));
    }

    // TOKEN AUTHENTICATION
    /**
     * Creates a new credential for the specified user associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user for whom the credential is to be created.
     * @param token The token used for authentication.
     * @param collector_id The ID of the collector for which the credential is being created.
     * @param params The parameters required for creating the credential.
     * @param download_from_timestamp The timestamp from which to start downloading invoices.
     * @param remote Whether the credential is remote. Defaults to false.
     * @param ip The optional IP address used to locate a user.
     * @returns The details of the newly created credential.
     */
    public async post_credential(
        bearer: string | undefined,
        user_id: string,
        token: any,
        collector_id: string | undefined,
        params: any | undefined,
        download_from_timestamp: number | undefined,
        remote: boolean | undefined,
        ip: string | undefined,
    ): Promise<{
        id: string,
        user_id: string,
        note: string,
        remote: boolean,
        create_timestamp: number,
        download_from_timestamp: number,
        last_collect_timestamp: number,
        next_collect_timestamp: number,
        invoices: any[],
        state: State,
        collector: Config,
        wsPath: string,
        driverWs: string | null
    }> {
        // Get user from bearer or token
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, token);

        // Check if id field is missing
        if(!collector_id) {
            throw new MissingField('collector');
        }
 
        // Check if params field is missing
        if(!params) {
            throw new MissingField('params');
        }

        // Check if params is a plain object and not oversized (the global 100kb body limit already
        // bounds this loosely; this gives a tighter, explicit cap on what gets stored as a secret)
        if(typeof params !== 'object' || Array.isArray(params)) {
            throw new StatusError('The field "params" must be an object.', 400);
        }
        if(JSON.stringify(params).length > Server.MAX_CREDENTIAL_PARAMS_BYTES) {
            throw new StatusError(`The field "params" is too large. Max ${Server.MAX_CREDENTIAL_PARAMS_BYTES} bytes.`, 400);
        }

        // Check if download_from_timestamp is valid
        if(download_from_timestamp !== undefined && (typeof download_from_timestamp !== 'number' || download_from_timestamp < 0)) {
            throw new StatusError('The field "download_from_timestamp" must be a positive number.', 400);
        }
        // Get collector from id
        const collector = await CollectorLoader.get(collector_id);

        // Get customer from user
        const customer = await user.getCustomer();

        // Update collector params based on customer settings
        AbstractCollector.updateCollectorParams(customer.authenticationMethod, collector.config);

        // Check if customer has subscribed to the collector
        if (!customer.isSubscribedToAll && !customer.subscribedCollectors.includes(collector.config.id)) {
            throw new StatusError(`Customer has not subscribed to collector "${collector.config.id}". Available collectors are: ${customer.subscribedCollectors.join(', ')}.`, 400);
        }

        // Get credential note
        const note = params.note;
        delete params.note;

        // Check if all mandatory params are present
        const missing_params = Object.keys(collector.config.params)
            .filter((param) => collector.config.params[param].mandatory && (!params.hasOwnProperty(param) || !params[param]));
        if(missing_params.length > 0) {
            throw new MissingParams(missing_params);
        }

        // Check if collector is sketch
        if(collector.config.type === CollectorType.SKETCH) {
            await AnalyticsFactory.getInstance().feedback(
                'sketch',
                `User ${user.id} from customer ${customer.id} (${customer.name}) needs collector ${collector.config.id} to be implemented.`,
                customer.email,
                user.id,
            );
        }

        // Check quota and create the credential atomically to close a TOCTOU race that would
        // otherwise let concurrent requests bypass the plan's credential limit
        const credential = await utils.withLock(`credential-quota-${customer.id}`, async () => {
            // Check if customer can add more credentials
            const canAddCredential = await customer.canAddCredential();

            // If customer cannot add more credentials, throw an error
            if (!canAddCredential) {
                throw new StatusError(`Credential limit reached. Max credentials: ${customer.plan.maxCredentials}`, 403);
            }

            // Update user location if not already set and IP is available
            if (user.location === null && ip) {
                user.location = await AbstractProxy.locate(ip);
                if (user.location !== null) {
                    await user.commit();
                }
            }

            // Create secret
            const secret = new Secret(`${user.id}_${collector.config.id}`, {
                params,
                cookies: null,
                localStorage: null,
            });

            // Create secret in Secret Manager
            await secret.commit();

            // Create credential
            const now = Date.now();
            const credential = new Credential(
                user.id,
                collector.config.id,
                note,
                secret.id,
                now,
                download_from_timestamp ?? now,
                remote,
            );

            // Compute next collect
            credential.computeNextCollect(customer.maxDelayBetweenCollect);

            // Create credential in database
            await credential.commit();

            return credential;
        });

        // Generate oauth2 state from credential
        const oauth2State = this.tokenManager.createCredentialOauth2State(credential.id);

        const extensionTransport = credential.remote ? this.createExtensionTransport(collector) : undefined;
        // Start web socket server and get token
        const webSocketServer = new WebSocketServer(this.httpServer!, user.locale, collector, oauth2State);
        const wsPath = webSocketServer.start();

        // Start collect
        const collect = new Collect(credential.id, webSocketServer, extensionTransport);

        // Register collect in progress
        CollectPool.getInstance().registerCollect(credential.id, collect);

        // Start the collect and do not wait for promise to resolve
        collect.start().catch((err) => {
            console.error(`Collect for credential ${credential.id} has failed`);
            console.error(err);
        })
        .finally(async () => {
            // Unregister collect in progress
            CollectPool.getInstance().unregisterCollect(credential.id);
            // Close web socket server
            await webSocketServer.close();
            extensionTransport?.dispose();
        });

        // Return credential
        return {
            id: credential.id,
            user_id: credential.user_id,
            note: credential.note,
            remote: credential.remote,
            create_timestamp: credential.create_timestamp,
            download_from_timestamp: credential.download_from_timestamp,
            last_collect_timestamp: credential.last_collect_timestamp,
            next_collect_timestamp: credential.next_collect_timestamp,
            invoices: credential.invoices,
            state: credential.state,
            collector: collector.config,
            wsPath,
            driverWs: extensionTransport?.path ?? null,
        };
    }

    // TOKEN AUTHENTICATION
    /**
     * Get a specific credential for the user associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user whose credential is to be retrieved.
     * @param token The token used for authentication.
     * @param id The ID of the credential to retrieve.
     * @returns The details of the specified credential.
     */
    public async get_credential(
        bearer: string | undefined,
        user_id: string,
        token: any,
        id: string,
    ): Promise<{
        id: string,
        user_id: string,
        note: string,
        remote: boolean,
        create_timestamp: number,
        download_from_timestamp: number,
        last_collect_timestamp: number,
        next_collect_timestamp: number,
        invoices: any[],
        state: State,
        collector: Config,
        wsPath: string | null
    }> {
        // Get user from bearer or token
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, token);

        // Get credential from id
        const credential = await user.getCredential(id);

        // Check if credential exists
        if (!credential) {
            throw new StatusError(`Credential with id "${id}" not found.`, 400);
        }

        // Check if credential belongs to user
        if (credential.user_id !== user.id) {
            throw new StatusError(`Credential with id "${id}" does not belong to user.`, 403);
        }

        // Get collector from id
        const collector = await CollectorLoader.get(credential.collector_id);

        // Get customer from user
        const customer = await user.getCustomer();

        // Update collector params based on customer settings
        AbstractCollector.updateCollectorParams(customer.authenticationMethod, collector.config);

        // Get current collect
        const collect = CollectPool.getInstance().get(credential.id);

        // If collect in progress
        if (collect && collect.state) {
            // Replace state with collect state
            credential.state = collect.state;
        }

        // Get ws path
        const wsPath = collect?.webSocketServer?.path || null;

        // Return credential
        return {
            id: credential.id,
            user_id: credential.user_id,
            note: credential.note,
            remote: credential.remote,
            create_timestamp: credential.create_timestamp,
            download_from_timestamp: credential.download_from_timestamp,
            last_collect_timestamp: credential.last_collect_timestamp,
            next_collect_timestamp: credential.next_collect_timestamp,
            invoices: credential.invoices,
            state: I18n.translateState(credential.state, user.locale),
            collector: I18n.translateCollector(collector.config, user.locale),
            wsPath,
        };
    }

    // TOKEN AUTHENTICATION
    /**
     * Delete a specific credential for the user associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user whose credential is to be deleted.
     * @param token The token used for authentication.
     * @param id The ID of the credential to delete.
     */
    public async delete_credential(
        bearer: string | undefined,
        user_id: string,
        token: any,
        id: string,
    ): Promise<void> {
        // Get user from bearer or token
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, token);

        // Get credential from id
        const credential = await user.getCredential(id);

        // Check if credential exists
        if (!credential) {
            throw new StatusError(`Credential with id "${id}" not found.`, 400);
        }

        // Check if credential belongs to user
        if (credential.user_id !== user.id) {
            throw new StatusError(`Credential with id "${id}" does not belong to user.`, 403);
        }

        // If a collect is in progress, mark it as deleted so it does not re-commit the deleted credential/secret
        const collect = CollectPool.getInstance().get(credential.id);
        if (collect) {
            collect.deleted = true;
        }

        // Delete credential
        await credential.delete();
    }

    // TOKEN AUTHENTICATION
    /**
     * Submit a 2FA code for a specific credential of the user associated with the customer.
     * @deprecated This method is deprecated and will be removed when customers migrates to websockets.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user for whom the 2FA is being posted.
     * @param token The token used for authentication.
     * @param credential_id The ID of the credential for which the 2FA code is being posted.
     * @param code The 2FA code to be submitted.
     */
    public async post_credential_2fa(
        bearer: string | undefined,
        user_id: string,
        token: any,
        credential_id: string,
        code: string | undefined,
    ): Promise<void> {
        // Get user from bearer or token
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, token);

         // Check code id field is missing
         if(!code) {
            throw new MissingField('code');
        }

        // Get credential from id
        const credential = await user.getCredential(credential_id);

        // Check if credential exists
        if (!credential) {
            throw new StatusError(`Credential with id "${credential_id}" not found.`, 400);
        }

        // Check if credential belongs to user
        if (credential.user_id !== user.id) {
            throw new StatusError(`Credential with id "${credential_id}" does not belong to user.`, 403);
        }

        // Get collect from id
        const collect = await CollectPool.getInstance().get(credential.id);

        // Check if collect exists
        if (!collect) {
            throw new StatusError(`No collect in progress for credential "${credential.id}".`, 400);
        }
        
        // Resolve collect promise and pass the code to the collector
        collect.webSocketServer?.twofa_promise.setCode(code);

        // Set progress step to 2FA proceeding
        collect.state?.update(State._4_2FA_PROCEEDING);
        collect.webSocketServer?.sendState(State._4_2FA_PROCEEDING);
    }

    // TOKEN AUTHENTICATION
    /**
     * Submit an OAuth2 authorization code for a specific credential and retrieve the user's locale and theme settings.
     * This is the endpoint to which Oauth2 app must redirect to.
     * @param oauth2State The OAuth2 state associated with the credential.
     * @param code The OAuth2 authorization code to be submitted.
     * @returns An object containing the locale and theme settings for the user.
     */
    public async get_credential_oauth2(
        oauth2State: any,
        code: any,
    ): Promise<{
        locale: string,
        theme: string
    }> {
        // Get credential from oauth2 state
        const credential = await this.tokenManager.getCredentialFromOauth2State(oauth2State);

        // Get user from credential
        const user = await credential.getUser();

        // Get customer from user
        const customer = await user.getCustomer();

        // Get collect from id
        const collect = await CollectPool.getInstance().get(credential.id);

        // Check if collect exists
        if (!collect) {
            throw new StatusError(`No collect in progress for credential "${credential.id}".`, 400);
        }

        // Resolve collect promise and pass the code to the collector
        collect.webSocketServer?.emit('oauth2_code', {
            code,
        });

        return {
            locale: user.locale,
            theme: customer.theme,
        };
    }

    // BEARER AUTHENTICATION
    /**
     * Initiate the collection process for a specific credential of the user associated with the customer.
     * Authenticate with the provided bearer or token.
     * @param bearer The current bearer token of the customer.
     * @param user_id The ID of the user for whom the collection is being initiated.
     * @param token The token used for authentication.
     * @param credential_id The ID of the credential for which the collection is being initiated.
     * @returns An object containing the WebSocket path for the collection process.
     */
    public async post_credential_collect(
        bearer: string | undefined,
        user_id: string,
        token: any,
        credential_id: string,
    ): Promise<{
        wsPath: string | null,
        driverWs: string | null
    }> {
        // Get user from bearer or token
        const user = await this.tokenManager.getUserFromBearerOrToken(bearer, user_id, token);

        // Get credential from id
        const credential = await user.getCredential(credential_id);

        // Check if credential exists
        if (!credential) {
            throw new StatusError(`Credential with id "${credential_id}" not found.`, 400);
        }

        // Check if credential belongs to user
        if (credential.user_id !== user.id) {
            throw new StatusError(`Credential with id "${credential_id}" does not belong to user.`, 403);
        }

        // Get collector from id
        const collector = await CollectorLoader.get(credential.collector_id);

        // Get customer from user
        const customer = await user.getCustomer();

        // Update collector params based on customer settings
        AbstractCollector.updateCollectorParams(customer.authenticationMethod, collector.config);

        // Generate oauth2 state from credential
        const oauth2State = this.tokenManager.createCredentialOauth2State(credential.id);

        // Start web socket server and get token
        const webSocketServer = new WebSocketServer(this.httpServer!, user.locale, collector, oauth2State);
        const extensionTransport = credential.remote ? this.createExtensionTransport(collector) : undefined;
        let wsPath: string | null = null;
        let driverWs: string | null = null;

        // Create a new collect
        const collect = new Collect(credential.id, webSocketServer, extensionTransport);

        // Register collect in progress before starting it.
        const registrationResult = CollectPool.getInstance().registerCollect(credential.id, collect);

        // If the new collect was successfully registered
        if (registrationResult.registered) {
            wsPath = webSocketServer.start();
            // Start the collect and do not wait for promise to resolve
            collect.start().catch((err) => {
                console.error(`Collect for credential ${credential.id} has failed`);
                console.error(err);
            })
            .finally(async () => {
                // Unregister collect in progress
                CollectPool.getInstance().unregisterCollect(credential.id);
                // Close web socket server
                await webSocketServer.close();
                extensionTransport?.dispose();
            });
        }
        else {
            // If collect in progress, return existing wsPath
            await webSocketServer.close();
            wsPath = registrationResult.collect.webSocketServer?.path || null;
            extensionTransport?.dispose();
            driverWs = registrationResult.collect.extensionTransport?.path ?? null;
        }

        return {
            wsPath: wsPath,
            driverWs: driverWs,
        };
    }

    /**
     * Create an extension transport for the given collector if it is a web collector.
     * @param collector The collector for which to create the extension transport.
     * @returns The created extension transport if the collector is a web collector, otherwise undefined.
     */
    private createExtensionTransport(collector: AbstractCollector<Config>): ExtensionTransport | undefined {
        if (!(collector instanceof WebCollector)) {
            return undefined;
        }
        if (!this.httpServer) {
            throw new Error('HTTP server must be initialized before starting a manual collection.');
        }
        return new ExtensionTransport(this.httpServer);
    }

    // ---------- COLLECTOR ENDPOINTS ----------

    // BEARER AUTHENTICATION
    /**
     * Retrieve the list of collectors available to the customer based on their subscription and locale.
     * If bearer or token is provided, only the customer's subscribed collectors will be returned.
     * Otherwise, all collectors will be returned.
     * @param bearer The current bearer token of the customer.
     * @param token The token used for authentication.
     * @param locale The locale for which the collectors should be retrieved.
     * @param types Comma-separated list of collector types to retrieve. Empty means all types.
     * @param states Comma-separated list of collector states to retrieve. Empty means all states.
     * @returns A list of collector configurations available to the customer.
     */
    public async get_collectors(
        bearer: string | undefined,
        token: any,
        locale: any,
        types: any,
        states: any,
    ): Promise<Config[]> {
        // Check if token is missing or incorrect
        let subscribedCollectors: string[] = Customer.DEFAULT_SUBSCRIBED_COLLECTORS;
        let isSubscribedToAll: boolean = Customer.DEFAULT_IS_SUBSCRIBED_TO_ALL;
        let authenticationMethod: CustomerAuthenticationMethod = CustomerAuthenticationMethod.SECRETS_PREFERRED;
        let displaySketchCollectors: boolean = Customer.DEFAULT_DISPLAY_SKETCH_COLLECTORS;
        if(token || bearer) {
            // Get customer from bearer or token
            const customer = await this.tokenManager.getCustomerFromBearerOrToken(bearer, token);
            subscribedCollectors = customer.subscribedCollectors;
            isSubscribedToAll = customer.isSubscribedToAll;
            authenticationMethod = customer.authenticationMethod;
            displaySketchCollectors = customer.displaySketchCollectors;
        }

        // Check if locale field is missing
        if(!locale || typeof locale !== 'string') {
            // Set default locale
            locale = I18n.DEFAULT_LOCALE;
        }

        // Check if type is valid if provided
        if(types) {
            if(typeof types !== 'string') {
                throw new StatusError(`Type must be a string.`, 400);
            }
            types = types.split(',');
            const validTypes = Object.values(CollectorType)
            for(const t of types) {
                if(!validTypes.includes(t as CollectorType)) {
                    throw new StatusError(`Invalid type "${t}". Available types are: ${validTypes.join(', ')}.`, 400);
                }
            }
        }

        // Check if state is valid if provided
        if(states) {
            if(typeof states !== 'string') {
                throw new StatusError(`State must be a string.`, 400);
            }
            states = states.split(',');
            const validStates = Object.values(CollectorState);
            for(const s of states) {
                if(!validStates.includes(s as CollectorState)) {
                    throw new StatusError(`Invalid state "${s}". Available states are: ${validStates.join(', ')}.`, 400);
                }
            }
        }

        // Check if locale is supported
        if(locale && !I18n.LOCALES.includes(locale)) {
            throw new StatusError(`Locale "${locale}" not supported. Available locales are: ${I18n.LOCALES.join(', ')}.`, 400);
        }

        return (await CollectorLoader.getAll())
            .map((config: Config): Config => ({ ...config }))
            // Filter type based on the query param
            .filter((config: Config) => !types || types.length === 0 || types.includes(config.type))
            // Filter state based on the query param
            .filter((config: Config) => !states || states.length === 0 || states.includes(config.state))
            .filter((config: Config) => isSubscribedToAll || subscribedCollectors.includes(config.id))
            .filter((config: Config) => config.type !== CollectorType.SKETCH || displaySketchCollectors)
            // Hide collectors that are incompatible with the customer authentication method preference
            .filter((config: Config) => AbstractCollector.resolveAuthenticationMethod(authenticationMethod, config) !== null)
            .map((config: Config): Config => {
                // Update collector params based on customer settings
                AbstractCollector.updateCollectorParams(authenticationMethod, config);
                // Translate collector name and description
                return I18n.translateCollector(config, locale);
            });
    }

    // ---------- CALLBACKS ENDPOINTS ----------

    // BEARER AUTHENTICATION
    /**
     * Gets the list of callbacks associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @returns A list of callback configurations associated with the customer.
     */
    public async get_callbacks(
        bearer: string | undefined,
    ): Promise<{
        id: string,
        customer_user_id: string,
        integration: IntegrationConfig,
        createdAt: number,
        automaticExport: boolean
    }[]> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Get callbacks from customer
        const callbacks = await customer.getCallbacks();

        // Return callbacks
        return callbacks.map(callback => {
            // Get integration from id
            const integration = IntegrationLoader.get(callback.integration_id);

            return {
                id: callback.id,
                customer_user_id: callback.customer_user_id,
                integration: I18n.translateIntegration(integration, 'en'),  // TODO: use customer.locale
                createdAt: callback.createdAt,
                automaticExport: callback.automaticExport,
            };
        });
    }

    // BEARER AUTHENTICATION
    /**
     * Creates a callback for the customer with the specified integration and parameters.
     * @param bearer The current bearer token of the customer.
     * @param integration_id The ID of the integration for which the callback is being created or updated.
     * @param params The parameters required for the callback.
     * @returns The created callback configuration.
     */
    public async post_callback(
        bearer: string | undefined,
        integration_id: string | undefined,
        params: any | undefined,
    ): Promise<{
        id: string,
        customer_user_id: string,
        integration: IntegrationConfig,
        createdAt: number,
        automaticExport: boolean | undefined
    }> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);
 
        // Check if integration_id field is missing
        if(!integration_id) {
            throw new MissingField('integration_id');
        }
 
        // Check if params field is missing
        if(!params) {
            throw new MissingField('params');
        }

        // Get integration configs
        const integrationConfigs = IntegrationLoader.getAll();

         // Check if integration exists
        const integrationConfig = integrationConfigs.find(config => config.id === integration_id);
        if (!integrationConfig) {
            throw new StatusError(`Integration with id "${integration_id}" not found.`, 400);
        }

        // Check if all mandatory params are present
        const missing_params = Object.keys(integrationConfig.params)
            .filter((param) => integrationConfig.params[param].mandatory && (!params.hasOwnProperty(param) || !params[param]));
        if(missing_params.length > 0) {
            throw new MissingParams(missing_params);
        }

        // Reject URL params pointing to internal/private/cloud-metadata addresses (SSRF)
        for (const [param, paramConfig] of Object.entries(integrationConfig.params)) {
            if (paramConfig.type === 'url' && params[param]) {
                try {
                    await utils.assertPublicHttpsUrl(params[param]);
                } catch (e) {
                    const message = e instanceof Error ? e.message : String(e);
                    throw new StatusError(`Invalid "${param}": ${message}`, 400);
                }
            }
        }

        // Get callbacks from customer
        const callbacksWithAutomaticExport = (await customer.getCallbacks()).filter(callback => callback.automaticExport);

        // Create secret
        const secret = new Secret(`${customer.id}_${integration_id}`, {
            params,
            cookies: null,
            localStorage: null,
        });

        // Create secret in Secret Manager
        await secret.commit();

        // Create new callback
        const callback = new Callback(
            customer.id,
            integration_id,
            secret.id,
            Date.now(),
            Callback.DEFAULT_AUTOMATIC_EXPORT,
        );

        // Commit integration to database
        await callback.commit();

        // Get other callbacks with automaticExport true
        for (const callbackWithAutomaticExport of callbacksWithAutomaticExport) {
            // Disable automatic export for other callback
            callbackWithAutomaticExport.automaticExport = false;
            // Commit changes in database
            await callbackWithAutomaticExport.commit();
        }

        return {
            id: callback.id,
            customer_user_id: callback.customer_user_id,
            integration: I18n.translateIntegration(integrationConfig, 'en'), // TODO: use customer.locale
            createdAt: callback.createdAt,
            automaticExport: callback.automaticExport,
        };
    }

    // BEARER AUTHENTICATION
    /**
     * Update the automatic export setting for a specific callback associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param callback_id The ID of the callback to update.
     * @param automaticExport The new value for the automatic export setting.
     * @returns The updated callback configuration.
     */
    public async put_callback(
        bearer: string | undefined,
        callback_id: string,
        automaticExport: boolean | undefined,
    ): Promise<{
        id: string,
        customer_user_id: string,
        integration: IntegrationConfig,
        createdAt: number,
        automaticExport: boolean | undefined
    }> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Get callbacks from customer
        const callbacks = await customer.getCallbacks();

        // Check if callback exists
        const callbackToUpdate = callbacks.find(callback => callback.id === callback_id);
        if (!callbackToUpdate) {
            throw new StatusError(`Callback with id "${callback_id}" not found.`, 400);
        }

        // Update automaticExport if provided
        if (automaticExport !== undefined) {
            callbackToUpdate.automaticExport = automaticExport;
        }

        // Commit changes in database
        await callbackToUpdate.commit();

        // Remove automaticExport for other callbacks if automaticExport is true for the new callback
        if (automaticExport === true) {
            // Get other callbacks with automaticExport true
            const otherCallbacks = callbacks.filter(callback => callback.id !== callbackToUpdate.id && callback.automaticExport);
            for (const otherCallback of otherCallbacks) {
                if (otherCallback.automaticExport) {
                    // Disable automatic export for other callback
                    otherCallback.automaticExport = false;
                    // Commit changes in database
                    await otherCallback.commit();
                }          
            }
        }

        // Get integration from id
        const integration = IntegrationLoader.get(callbackToUpdate.integration_id);

        return {
            id: callbackToUpdate.id,
            customer_user_id: callbackToUpdate.customer_user_id,
            integration: I18n.translateIntegration(integration, 'en'), // TODO: use customer.locale
            createdAt: callbackToUpdate.createdAt,
            automaticExport: callbackToUpdate.automaticExport,
        };
    }

    // BEARER AUTHENTICATION
    /**
     * Deletes a specific callback associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param callback_id The ID of the callback to delete.
     */
    public async delete_callback(
        bearer: string | undefined,
        callback_id: string,
    ): Promise<void> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Get callbacks from customer
        const callbacks = await customer.getCallbacks();

        // Check if callback exists
        const callbackToDelete = callbacks.find(callback => callback.id === callback_id);
        if (!callbackToDelete) {
            throw new StatusError(`Callback with id "${callback_id}" not found.`, 400);
        }

        // Delete callback
        await callbackToDelete.delete();
    }

    // BEARER AUTHENTICATION
    /**
     * Sends a test payload to a specific callback associated with the customer.
     * @param bearer The current bearer token of the customer.
     * @param callbackId The ID of the callback to send the test payload to.
     * @param type The type of test payload to send (e.g., "invoice" or "notification_disconnected").
     */
    public async get_callback_test(
        bearer: string | undefined,
        callbackId: string,
        type: string,
    ): Promise<void> {
        // Get customer from bearer
        const customer = await this.tokenManager.getCustomerFromBearer(bearer);

        // Check if type field is missing
        if(!type) {
            throw new MissingField('type');
        }

        // Get customer callbacks
        const callbacks = await customer.getCallbacks();

        // Find callback with id
        const callback = callbacks.find(cb => cb.id === callbackId);

        // If no callback found, throw error
        if (!callback) {
            throw new StatusError(`Callback with id "${callbackId}" not found.`, 404);
        }

        // If type is "invoice", send a fake invoice
        if(type === 'invoice') {
            // Get fake invoice datas
            const {collector, remote_id, invoice} = utils.createFakeInvoice();

            // Send fake invoice to callback
            await callback.sendInvoice(collector, remote_id, invoice);
        }
        else if(type === 'notification_disconnected') {
            // Get fake notification disconnected
            const {collector, credential_id, user_id, remote_id } = utils.createFakeNotificationDisconnected();
            // Send notification disconnected
            await callback.sendNotificationDisconnected(collector, credential_id, user_id, remote_id);
        }
        else {
            throw new StatusError(`Type "${type}" not supported.`, 400);
        }
    }

    // ---------- INTEGRATIONS ENDPOINTS ----------

    // NO AUTHENTICATION
    /**
     * Get the list of available integrations.
     * @param locale The locale to use for translating integration information.
     * @returns A list of available integrations, translated to the specified locale.
     */
    public async get_integrations(locale: any): Promise<IntegrationConfig[]> {
        // Check if locale field is missing
        if(!locale || typeof locale !== 'string') {
            // Set default locale
            locale = I18n.DEFAULT_LOCALE;
        }

        // Check if locale is supported
        if(locale && !I18n.LOCALES.includes(locale)) {
            throw new StatusError(`Locale "${locale}" not supported. Available locales are: ${I18n.LOCALES.join(', ')}.`, 400);
        }

        // Get integration configs
        return IntegrationLoader.getAll()
            .map((config) => I18n.translateIntegration(config, locale));
    }

    // ---------- PRIVATE METHODS ----------

    /**
     * Resets the password for a user and returns the reset token.
     * @param user The user for whom to reset the password.
     * @returns The reset token for the user's password.
     */
    private async handleUserResetPassword(user: User): Promise<string> {
        // Generate reset token
        const resetToken = this.tokenManager.createUserResetToken(user.id);

        // Send reset password email
        await AnalyticsFactory.getInstance().sendResetPasswordEmail(user.remote_id, resetToken);

        // Return token
        return resetToken;
    }

    /**
     * Resets the password for a customer and returns the reset token.
     * @param customer The customer for whom to reset the password.
     * @returns The reset token for the customer's password.
     */
    private async handleCustomerResetPassword(customer: Customer): Promise<string> {
        // Generate reset token
        const resetToken = this.tokenManager.createCustomerResetToken(customer.id);

        // Send reset password email
        await AnalyticsFactory.getInstance().sendResetPasswordEmail(customer.email, resetToken);

        // Return token
        return resetToken;
    }
}
