import axios, { AxiosInstance } from 'axios';
import { Invoice, CompleteInvoice, CollectorType, CollectorState, Config, DownloadedInvoice } from './abstractCollector';
import { V2Collector } from './v2Collector';
import { CollectorError, LoggableError, UnfinishedCollectorError } from '../error';
import { Params, Secret } from '../model/secret';
import { State } from '../model/state';
import * as utils from '../utils';
import { WebSocketServer } from '../websocket/webSocketServer';
import { ModelInvoice } from '../model/credential';


export type ApiConfig = Config & {
    state?: CollectorState,
    baseUrl: string
}
export type ApiInvoice = Invoice;
export type DownloadedApiInvoice = DownloadedInvoice;
export type CompleteApiInvoice = CompleteInvoice & ApiInvoice;

export abstract class ApiCollector extends V2Collector<ApiConfig> {

    instance: AxiosInstance | null;

    /**
     * Constructs a new instance of the API collector.
     * @param config The configuration of the API collector.
     */
    constructor(config: ApiConfig) {
        super({
            ...config,
            type: CollectorType.API,
            state: config.state || CollectorState.ACTIVE,
        });
        this.instance = null;
    }

    /**
     * @inheritdoc
     */
    async _collect(
        state: State,
        webSocketServer: WebSocketServer | undefined,
        secret: Secret,
        download_from_timestamp: number,
        previousInvoices: ModelInvoice[],
    ): Promise<CompleteApiInvoice[]> {
        console.log('API Collector, do not use proxy');

        // Initialise axios instance
        this.instance = axios.create({
            baseURL: this.config.baseUrl,
            timeout: 10000,
        });

        try {
            // Set progress step to logging in
            state.update(State._2_LOGGING_IN);
            webSocketServer?.sendState(State._2_LOGGING_IN);

            // Collect invoices
            const invoices = await this.collect(this.instance, webSocketServer, await secret.getParams());
            
            // If invoices is undefined, collector is unfinished
            if (invoices === undefined) {
                throw new UnfinishedCollectorError(this);
            }

            const uniqueInvoices = invoices.filter((invoice, index, all) =>
                index === all.findIndex((other) => other.id === invoice.id),
            );
            const previousInvoiceIds = new Set(previousInvoices.map((invoice) => invoice.id));
            const newInvoices = uniqueInvoices.filter((invoice) => !previousInvoiceIds.has(invoice.id));
            const invoicesToDownload = uniqueInvoices.filter((invoice) => invoice.timestamp >= download_from_timestamp).length;
            const completeInvoices: CompleteApiInvoice[] = [];

            if (newInvoices.length > 0) {
                console.log(`Found ${uniqueInvoices.length} invoices, ${newInvoices.length} are new, ${invoicesToDownload} are to download`);
                console.log(`Downloading invoices since ${new Date(download_from_timestamp).toISOString()}`);
                state.update(State._6_DOWNLOADING);
                webSocketServer?.sendState(State._6_DOWNLOADING);

                for (const invoice of newInvoices) {
                    if (download_from_timestamp <= invoice.timestamp) {
                        const completeInvoice = await this._download(invoice);
                        console.log(`Invoice ${invoice.id} successfully downloaded`);
                        completeInvoices.push(completeInvoice);
                    }
                    else {
                        completeInvoices.push({
                            ...invoice,
                            data: null,
                            mimetype: null,
                            hash: null,
                            collected_timestamp: null,
                            requested: false,
                            metadata: {},
                        });
                    }
                }
                completeInvoices.sort((a, b) => a.timestamp - b.timestamp);
            }
            else {
                console.log(`Found ${uniqueInvoices.length} invoices but none are new`);
            }
            return completeInvoices;
        } catch (error) {
            // Get url
            const url = this.instance?.defaults.baseURL || '';
            
            if (error instanceof LoggableError) {
                error.url = url;
            }
            if (error instanceof CollectorError) {
                throw error;
            }

            // For unexpected error happening during the collection, log the error
            const loggableError = new LoggableError(
                'An error occured while collecting invoice from API',
                this,
                { cause: error },
            );
            loggableError.url = url;
            throw loggableError;
        }
    }

    /**
     * @inheritdoc */
    async _download(invoice: ApiInvoice): Promise<CompleteInvoice> {
        if (!this.instance) {
            throw new Error('Instance is not initialized.');
        }

        try {
            const downloadedInvoice = await this.download(this.instance, invoice);

            // If data field is missing, collector is unfinished
            if (!downloadedInvoice) {
                throw new UnfinishedCollectorError(this);
            }

            // If documents field is empty
            if (downloadedInvoice.documents.length === 0) {
                throw new LoggableError('No documents downloaded', this);
            }

            let data;
            // If one document downloaded
            if (downloadedInvoice.documents.length === 1) {
                data = downloadedInvoice.documents[0];
            }
            else {
                data = await utils.mergePdfDocuments(downloadedInvoice.documents);
            }

            return {
                ...downloadedInvoice,
                data,
                mimetype: utils.mimetypeFromBase64(data),
                hash: utils.hash_string(data, 'md5'),
                collected_timestamp: Date.now(),
                requested: false,
                metadata: downloadedInvoice.metadata || {},
            };
        } catch (error) {
            // Get url
            const url = this.instance?.defaults.baseURL || '';
            
            if (error instanceof LoggableError) {
                error.url = url;
            }
            if (error instanceof CollectorError) {
                throw error;
            }

            // For unexpected error happening during the download, log the error
            const loggableError = new LoggableError(
                'An error occured while downloading invoice from API',
                this,
                { cause: error },
            );
            loggableError.url = url;
            throw loggableError;
        }
    }

    //NOT IMPLEMENTED

    /**
     * Collects invoices from the API collector.
     * @param instance The Axios instance for making API requests.
     * @param webSocketServer The WebSocket server instance for real-time communication, or undefined if not available.
     * @param params The parameters required for the collection process.
     */
    abstract collect(instance: AxiosInstance, webSocketServer: WebSocketServer | undefined, params: Params): Promise<ApiInvoice[] | void>;
    
    /**
     * Downloads a specific invoice from the API collector.
     * @param instance The Axios instance for making API requests.
     * @param invoice The invoice to be downloaded.
     */
    abstract download(instance: AxiosInstance, invoice: ApiInvoice): Promise<DownloadedApiInvoice>;
}
