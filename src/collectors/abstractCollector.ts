import axios, { AxiosInstance } from 'axios';
import { Location } from '../proxy/abstractProxy';
import { Params, Secret } from '../model/secret';
import { State } from '../model/state';
import { WebSocketServer } from '../websocket/webSocketServer';
import { Credential, ModelInvoice } from '../model/credential';
import { CustomerAuthenticationMethod } from '../model/customer';
import * as utils from '../utils';
import type { AbstractDriver } from '../driver/abstractDriver';
import { AbstractElement } from '../driver/abstractElement';
import { AuthenticationError } from '../error';

export enum CollectorState {
    PLANNED = 'planned',
    DEVELOPMENT = 'development',
    ACTIVE = 'active'
}

export enum CollectorType {
    WEB = 'web',
    API = 'api',
    EMAIL = 'email',
    DUO_WEB_EMAIL = 'duoWebEmail',
    PROVIDER = 'provider',
    SKETCH = 'sketch'
}

export enum CollectorCaptcha {
    NONE = 'none',
    DATADOME = 'datadome',
    CLOUDFLARE = 'cloudflare',
    RECAPTCHA = 'recaptcha',
    FRIENDLY_CAPTCHA = 'friendly_captcha',
    HCAPTCHA = 'hcaptcha',
    OTHER = 'other'
}

// Authentication methods supported by a collector
export enum CollectorAuthenticationMethod {
    SECRETS_ONLY = 'secretsOnly',
    INTERACTIVE_ONLY = 'interactiveOnly',
    ALL = 'all'
}

// Resolved authentication method for a given collect
export enum ResolvedAuthenticationMethod {
    DIRECT = 'direct',
    INTERACTIVE = 'interactive'
}

export type Config = {
    id: string,
    name: string,
    description: string,
    instructions?: string,
    version: string,
    website: string,
    logo: string,
    type: CollectorType,
    params: {
        [key: string]: {
            type: string,
            name: string,
            placeholder: string,
            mandatory: boolean,
            default?: any,
            alwaysAsk?: boolean,
            enum?: Record<string, string>
        }
    },
    state: CollectorState
}

export type OAuth2Config = {
    instance: AxiosInstance,
    baseUrl: string,
    tokenUrl: string,
    oauth2Url: string,
    clientId: string,
    clientSecret: string,
    includeAudience: boolean,
    requireRefreshTokenOnAuthorization: boolean,
    requireRefreshTokenOnRefresh: boolean,
    omitClientSecretOnRefresh: boolean,
};

export type Invoice = {
    id: string,
    timestamp: number,
    amount?: string,
    link: string,
    downloadButton: AbstractElement,
    metadata?: Record<string, any>
}

export type DownloadedInvoice = Invoice & {
    documents: string[],
    metadata?: Record<string, any>,
}

export type CompleteInvoice = Omit<Invoice, 'downloadButton'> & {
    data: string | null,
    mimetype: string | null,
    hash: string | null,
    collected_timestamp: number | null,
    downloadButton: AbstractElement | null,
    requested: boolean,
    description?: string,
    metadata: Record<string, any>,
}

export abstract class AbstractCollector<C extends Config> {

    /**
     * Resolve the authentication method to use for a collect, based on the customer preference
     * and the collector authentication method.
     * @param customerAuthenticationMethod The authentication method preferred by the customer.
     * @param config The configuration of the collector.
     * @returns null if the customer preference and the collector are strictly incompatible.
     */
    static resolveAuthenticationMethod(
        customerAuthenticationMethod: CustomerAuthenticationMethod,
        config: Config,
    ): ResolvedAuthenticationMethod | null {
        // Get collector authentication method (collectors without the field only support direct login)
        const collectorAuthenticationMethod = ('authenticationMethod' in config
            ? (config as any).authenticationMethod
            : CollectorAuthenticationMethod.SECRETS_ONLY) as CollectorAuthenticationMethod;

        // Compute methods supported by the collector
        const collectorSupportsDirect = collectorAuthenticationMethod === CollectorAuthenticationMethod.SECRETS_ONLY
            || collectorAuthenticationMethod === CollectorAuthenticationMethod.ALL;
        const collectorSupportsInteractive = collectorAuthenticationMethod === CollectorAuthenticationMethod.INTERACTIVE_ONLY
            || collectorAuthenticationMethod === CollectorAuthenticationMethod.ALL;

        // Compute methods accepted by the customer
        const customerAcceptsDirect = customerAuthenticationMethod !== CustomerAuthenticationMethod.INTERACTIVE_ONLY;
        const customerAcceptsInteractive = customerAuthenticationMethod !== CustomerAuthenticationMethod.SECRETS_ONLY;

        // Compute which methods are possible for both the collector and the customer
        const canDirect = collectorSupportsDirect && customerAcceptsDirect;
        const canInteractive = collectorSupportsInteractive && customerAcceptsInteractive;

        // Strictly incompatible: no method available
        if (!canDirect && !canInteractive) {
            return null;
        }
        // Only one method available
        if (canDirect && !canInteractive) {
            return ResolvedAuthenticationMethod.DIRECT;
        }
        if (!canDirect && canInteractive) {
            return ResolvedAuthenticationMethod.INTERACTIVE;
        }
        // Both methods available: resolve using the customer preference
        switch (customerAuthenticationMethod) {
            case CustomerAuthenticationMethod.SECRETS_PREFERRED:
                return ResolvedAuthenticationMethod.DIRECT;
            case CustomerAuthenticationMethod.INTERACTIVE_PREFERRED:
                return ResolvedAuthenticationMethod.INTERACTIVE;
            case CustomerAuthenticationMethod.LET_USER_DECIDE:
            default:
                // No strong preference: default to interactive login
                return ResolvedAuthenticationMethod.INTERACTIVE;
        }
    }

    /**
     * Updates the collector parameters based on the resolved authentication method.
     * @param customerAuthenticationMethod The authentication method preferred by the customer.
     * @param config The configuration of the collector.
     * @returns A boolean indicating whether interactive login should be used.
     */
    static updateCollectorParams(customerAuthenticationMethod: CustomerAuthenticationMethod, config: Config): boolean {
        // Resolve the authentication method to use for this collector
        const resolvedAuthenticationMethod = AbstractCollector.resolveAuthenticationMethod(customerAuthenticationMethod, config);
        // Use interactive login when the resolved method is interactive
        const useInteractiveLogin = resolvedAuthenticationMethod === ResolvedAuthenticationMethod.INTERACTIVE;
        // If interactive login is used, params are not needed anymore, except those always displayed
        if (useInteractiveLogin) {
            config.params = Object.fromEntries(
                Object.entries(config.params).filter(([, param]) => param.alwaysAsk === true)
            );
        }
        return useInteractiveLogin;
    }

    config: C;

    /**
     * Constructs a new instance of the collector with the specified configuration.
     * @param config The configuration of the collector.
     */
    constructor(config: C) {
        this.config = config;
    }

    /**
     * Authenticates with OAuth2 or refreshes an existing token.
     * @param params The parameters containing the OAuth2 tokens.
     * @param webSocketServer The server used for interactive authorization.
     * @param config The provider's OAuth2 configuration.
     */
    protected async handleOauth2(params: Params, webSocketServer: WebSocketServer | undefined, config: OAuth2Config): Promise<void> {
        if (params.refresh_token.value) {
            await this.refreshAccessToken(params, config);
        }
        else if (!params.access_token.value) {
            if (!webSocketServer) {
                throw new AuthenticationError(`i18n.collectors.${this.config.id}.authentication_error`, this);
            }
            const url = config.oauth2Url.replace('{state}', encodeURIComponent(webSocketServer.oauth2State));
            const code = await webSocketServer.sendOauth2(url, false);
            await this.getAccessToken(params, code, config);
        }

        // Set progress step to collecting
        webSocketServer?.sendState(State._5_COLLECTING);
    }

    /**
     * Resolves the API base URL from an authorization code or refresh token.
     * @param code The authorization code or refresh token.
     * @param baseUrl The configured default base URL.
     * @returns The API base URL.
     */
    protected baseUrlFromCode(code: string, baseUrl: string): string {
        return baseUrl;
    }

    /**
     * Exchanges an OAuth2 authorization code for tokens.
     * @param params The parameters in which to store tokens.
     * @param code The authorization code.
     * @param config The provider's OAuth2 configuration.
     */
    private async getAccessToken(params: Params, code: string, config: OAuth2Config): Promise<void> {
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code,
            redirect_uri: utils.REDIRECT_URI,
        });
        const baseUrl = this.baseUrlFromCode(code, config.baseUrl);
        config.instance.defaults.baseURL = baseUrl;
        if (config.includeAudience) {
            body.set('audience', baseUrl);
        }
        const tokens = await this.requestOauth2Token(config, body);
        if (!tokens?.access_token || (config.requireRefreshTokenOnAuthorization && !tokens.refresh_token)) {
            throw new AuthenticationError(`i18n.collectors.${this.config.id}.authentication_error`, this);
        }
        params.access_token.value = tokens.access_token;
        if (tokens.refresh_token) {
            params.refresh_token.value = tokens.refresh_token;
        }
    }

    /**
     * Refreshes an OAuth2 access token.
     * @param params The parameters containing the refresh token.
     * @param config The provider's OAuth2 configuration.
     */
    private async refreshAccessToken(params: Params, config: OAuth2Config): Promise<void> {
        const body = new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: config.clientId,
            refresh_token: params.refresh_token.value,
        });
        if (!config.omitClientSecretOnRefresh) {
            body.set('client_secret', config.clientSecret);
        }
        config.instance.defaults.baseURL = this.baseUrlFromCode(params.refresh_token.value, config.baseUrl);
        const tokens = await this.requestOauth2Token(config, body);
        if (!tokens?.access_token || (config.requireRefreshTokenOnRefresh && !tokens.refresh_token)) {
            throw new AuthenticationError(`i18n.collectors.${this.config.id}.authentication_error`, this);
        }
        params.access_token.value = tokens.access_token;
        if (tokens.refresh_token) {
            params.refresh_token.value = tokens.refresh_token;
        }
    }

    /**
     * Requests OAuth2 tokens from the provider.
     * @param config The provider's OAuth2 configuration.
     * @param body The token request parameters.
     * @returns The provider's token response.
     */
    private async requestOauth2Token(config: OAuth2Config, body: URLSearchParams): Promise<{ access_token?: string, refresh_token?: string }> {
        const response = await config.instance.post(config.tokenUrl, body.toString(), {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            validateStatus: () => true,
        });
        if (response.status === 401 || response.status === 403) {
            throw new AuthenticationError(`i18n.collectors.${this.config.id}.authentication_error`, this);
        }
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`Request to ${config.tokenUrl} failed with status code ${response.status}`, { cause: JSON.stringify(response.data) });
        }
        return response.data;
    }

    /**
     * Downloads the direct link of the specified invoice as a base64-encoded string.
     * @param invoice The invoice object containing the direct link to download.
     * @returns The base64-encoded content of the invoice's direct link.
     */
    async download_direct_link(invoice: Invoice): Promise<string> {
        if (!invoice.link) {
            throw new Error('Field `link` is missing in the invoice object.');
        }

        // Guard against SSRF: reject links resolving to internal/private/non-HTTPS targets
        await utils.assertPublicHttpsUrl(invoice.link);

        const response = await axios.get(invoice.link, {
            responseType: 'arraybuffer',
        });
        return response.data.toString('base64');
    }

    //NOT IMPLEMENTED

    /**
     * Collects new invoices based on the provided parameters.
     * @param state The current state of the collector.
     * @param webSocketServer The WebSocket server instance for real-time communication, or undefined if not available.
     * @param secret The secret used for authentication or encryption.
     * @param download_from_timestamp The timestamp from which to start downloading new invoices.
     * @param previousInvoices The list of previously collected invoices.
     * @param locale The locale to use for translating messages or content.
     * @param location The location context for the invoice collection.
     * @param customerAuthenticationMethod The authentication method preferred by the customer.
     * @param providers The list of credential providers available for the collection.
    * @param driver The browser driver created for this collection, if the collector uses a browser.
     */
    abstract collect_new_invoices(
        state: State,
        webSocketServer: WebSocketServer | undefined,
        secret: Secret,
        download_from_timestamp: number,
        previousInvoices: ModelInvoice[],
        locale: string,
        location: Location | null,
        customerAuthenticationMethod: CustomerAuthenticationMethod,
        providers: Credential[],
        driver: AbstractDriver | undefined
    ): Promise<CompleteInvoice[]>;
}