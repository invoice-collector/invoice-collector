import { LinearWebCollector } from '../../linearWebCollector';
import { FreeSelectors } from './selectors';
import { AbstractDriver } from '../../../driver/abstractDriver';
import { AbstractElement } from '../../../driver/abstractElement';
import { CollectorCaptcha, CollectorType, CollectorAuthenticationMethod, CollectorState } from '../../abstractCollector';
import { WebSocketServer } from '../../../websocket/webSocketServer';
import { Params } from '../../../model/secret';
import { WebInvoice } from '../../webCollector';

export class FreeCollector extends LinearWebCollector {

    static CONFIG = {
        id: 'free',
        name: 'Free',
        description: 'i18n.collectors.free.description',
        version: '14',
        website: 'https://www.free.fr',
        logo: 'https://upload.wikimedia.org/wikipedia/commons/5/52/Free_logo.svg',
        type: CollectorType.WEB,
        params: {
            id: {
                type: 'string',
                name: 'i18n.collectors.all.identifier',
                placeholder: 'i18n.collectors.free.identifier.placeholder',
                mandatory: true,
            },
            password: {
                type: 'password',
                name: 'i18n.collectors.all.password',
                placeholder: 'i18n.collectors.all.password.placeholder',
                mandatory: true,
            },
        },
        loginUrl: 'https://subscribe.free.fr/login/',
        entryUrl: 'https://adsl.free.fr/facture_liste.pl',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.SECRETS_ONLY,
        state: CollectorState.ACTIVE,
    };

    /**
     * Constructs a new instance of the FreeCollector class.
     */
    constructor() {
        super(FreeCollector.CONFIG);
    }

    /**
     * @inheritdoc
     */
    async login(driver: AbstractDriver, params: Params, webSocketServer: WebSocketServer | undefined): Promise<string | void> {
        await driver.inputText(FreeSelectors.FIELD_USERNAME, params.id);
        await driver.inputText(FreeSelectors.FIELD_PASSWORD, params.password);
        await driver.leftClick(FreeSelectors.BUTTON_SUBMIT);

        // Check if login alert exists
        const loginAlert = await driver.getElement(FreeSelectors.CONTAINER_LOGIN_ALERT, { raiseException: false, timeout: 2000 });
        if (loginAlert) {
            return await loginAlert.textContent('i18n.collectors.all.identifier.error');
        }

        // If account transfered
        const transferedAccount = await driver.getElement(FreeSelectors.CONTAINER_TRANSFERED_ACCOUNT, { raiseException: false, timeout: 100 });
        if (transferedAccount) {
            return await transferedAccount.textContent('i18n.collectors.all.identifier.error');
        }
    }

    /**
     * @inheritdoc
     */
    async navigate(driver: AbstractDriver): Promise<void> {
        // Go to invoices
        await driver.leftClick(FreeSelectors.BUTTON_INVOICES);
    }

    /**
     * @inheritdoc
     */
    async getInvoices(driver: AbstractDriver): Promise<AbstractElement[]> {
        return await driver.getElements(FreeSelectors.CONTAINER_INVOICE);
    }

    /**
     * @inheritdoc
     */
    async data(driver: AbstractDriver, element: AbstractElement): Promise<WebInvoice> {
        const downloadButton = await element.getElement(FreeSelectors.BUTTON_DOWNLOAD);
        const link = await driver.origin() + '/' + await element.getAttribute(FreeSelectors.BUTTON_DOWNLOAD, 'href');
        const amount = await element.getAttribute(FreeSelectors.CONTAINER_AMOUNT, 'textContent');

        const search_params = new URLSearchParams(link);
        const id = search_params.get('no_facture');
        if (!id) {
            throw new Error(`Field 'no_facture' is missing in the link ${link}`);
        }

        const date_string = search_params.get('mois');
        if (!date_string) {
            throw new Error(`Field 'mois' is missing in the link ${link}`);
        }

        const year = parseInt(date_string.slice(0, 4));
        const month = parseInt(date_string.slice(4, 6)) - 1; // Months in JavaScript are indexed from 0 to 11
        const timestamp = Date.UTC(year, month);

        return {
            id,
            timestamp,
            link,
            amount,
            downloadButton,
            metadata: {}
        };
    }

    /**
     * @inheritdoc
     */
    async download(driver: AbstractDriver, invoice: WebInvoice): Promise<string[]> {
        return [await this.download_link(driver, invoice.link)];
    }
}
