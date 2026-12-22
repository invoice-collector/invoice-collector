import axios from 'axios';
import { CompleteInvoice, Config } from '../collectors/abstractCollector';
import { AbstractIntegration, IntegrationConfig } from './abstractIntegration';
import { Secret } from '../model/secret';

const PENNYLANE_BASE_URL = 'https://app.pennylane.com/api/external/v2';

/**
 * Pennylane integration class to upload supplier invoices to Pennylane.
 * @see https://pennylane.readme.io/docs/supplier-invoicing for more information about Pennylane
 */
export class PennylaneIntegration extends AbstractIntegration {

    static CONFIG: IntegrationConfig = {
        id: 'pennylane',
        name: 'Pennylane',
        description: 'i18n.integrations.pennylane.description',
        state: 'active',
        params: {
            api_key: {
                type: 'password',
                name: 'API Key',
                placeholder: 'Your Pennylane API key (Bearer token)',
                mandatory: true,
            },
            supplier_id: {
                type: 'text',
                name: 'Supplier ID',
                placeholder: 'Pennylane numeric ID of the supplier to link invoices to',
                mandatory: true,
            },
        },
    };

    /**
     * Constructs an instance of the Pennylane integration.
     * @param secret The secrets for the integration.
     */
    constructor(secret: Secret) {
        super(PennylaneIntegration.CONFIG, secret);
    }

    /**
     * Uploads a PDF file to Pennylane and returns the file attachment ID.
     * @param apiKey The Pennylane Bearer token.
     * @param data The base64-encoded PDF content.
     * @param filename The sanitised filename for the attachment.
     * @returns The numeric file attachment ID returned by Pennylane.
     */
    private async uploadFileAttachment(apiKey: string, data: string, filename: string): Promise<number> {
        const buffer = Buffer.from(data, 'base64');
        const form = new FormData();
        form.append('file', new Blob([buffer], { type: 'application/pdf' }), filename);

        const response = await axios.post(`${PENNYLANE_BASE_URL}/file_attachments`, form, {
            headers: {
                Authorization: `Bearer ${apiKey}`,
            },
        });

        if (!response.data?.id) {
            throw new Error(`Pennylane file_attachments response did not contain an id`);
        }

        return response.data.id as number;
    }

    /**
     * @inheritdoc
     */
    async sendInvoice(collector: Config, remote_id: string, invoice: CompleteInvoice): Promise<void> {
        const secretParams = await this.secret.getParams();
        await this.checkMandatoryParams(secretParams);

        const apiKey = secretParams.api_key.value;
        const supplierId = parseInt(secretParams.supplier_id.value, 10);
        if (isNaN(supplierId)) {
            throw new Error(`Pennylane: supplier_id must be a numeric ID, got: "${secretParams.supplier_id.value}"`);
        }

        // Format invoice date as YYYY-MM-DD (required by Pennylane)
        const date = new Date(invoice.timestamp).toISOString().substring(0, 10);

        // Use invoice.amount when available; fall back to '0.00' so the
        // request body is always valid.  Tax is unknown, so currency_tax is
        // set to '0.00' and currency_amount_before_tax equals the gross amount.
        const currencyAmount = invoice.amount ?? '0.00';

        const body: Record<string, any> = {
            supplier_id: supplierId,
            date,
            deadline: date,
            currency_amount: currencyAmount,
            currency_amount_before_tax: currencyAmount,
            currency_tax: '0.00',
            label: invoice.description ?? invoice.id,
            invoice_lines: [
                {
                    currency_amount: currencyAmount,
                    currency_tax: '0.00',
                },
            ],
        };

        // Upload the PDF attachment when the invoice content is available
        if (invoice.data && invoice.mimetype === 'application/pdf') {
            const filename = `${collector.id}-${invoice.id}.pdf`.replace(/[^a-zA-Z0-9._-]/g, '_');
            try {
                body.file_attachment_id = await this.uploadFileAttachment(apiKey, invoice.data, filename);
            } catch (error) {
                throw new Error(
                    `Pennylane: failed to upload PDF attachment for invoice ${invoice.id}: ${error instanceof Error ? error.message : error}`,
                    { cause: error },
                );
            }
        }

        try {
            await axios.post(`${PENNYLANE_BASE_URL}/supplier_invoices/import`, body, {
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                },
            });
        } catch (error) {
            const detail = axios.isAxiosError(error)
                ? `HTTP ${error.response?.status}: ${JSON.stringify(error.response?.data)}`
                : String(error);
            throw new Error(
                `Pennylane: failed to create supplier invoice for ${collector.name} invoice ${invoice.id}: ${detail}`,
                { cause: error },
            );
        }

        console.log(`Pennylane: invoice ${invoice.id} from ${collector.name} (account ${remote_id}) successfully sent`);
    }

    /**
     * @inheritdoc
     */
    async sendNotificationDisconnected(collector: Config, credential_id: string, user_id: string, remote_id: string): Promise<void> {
        // Pennylane does not expose a webhook or notification endpoint for credential
        // disconnections.  Log a warning so the event is visible in application logs.
        console.warn(
            `Pennylane: credential ${credential_id} for account ${remote_id} (user ${user_id}, collector ${collector.name}) has been disconnected. No action taken in Pennylane.`,
        );
    }
}
