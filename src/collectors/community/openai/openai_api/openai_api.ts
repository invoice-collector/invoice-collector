import { OpenaiSelectors } from './selectors';
import { AbstractDriver } from '../../../../driver/abstractDriver';
import { AbstractElement } from '../../../../driver/abstractElement';
import { CollectorCaptcha, CollectorType, CollectorAuthenticationMethod, CollectorState } from '../../../abstractCollector';
import * as utils from '../../../../utils';
import { OpenaiCommonCollector } from '../openai_common/openaiCommon';
import { WebInvoice } from '../../../webCollector';

export class OpenaiApiCollector extends OpenaiCommonCollector {

    static CONFIG = {
        id: 'openai_api',
        name: 'OpenAI (API)',
        description: 'i18n.collectors.openai_api.description',
        version: '22',
        website: 'https://openai.com',
        logo: 'https://upload.wikimedia.org/wikipedia/commons/6/66/OpenAI_logo_2025_(symbol).svg',
        type: CollectorType.WEB,
        params: {
            email: {
                type: 'email',
                name: 'i18n.collectors.all.email',
                placeholder: 'i18n.collectors.all.email.placeholder',
                mandatory: true,
            },
            password: {
                type: 'password',
                name: 'i18n.collectors.all.password',
                placeholder: 'i18n.collectors.all.password.placeholder',
                mandatory: true,
            },
        },
        loginUrl: 'https://platform.openai.com/login',
        entryUrl: 'https://platform.openai.com/settings/organization/billing/history',
        captcha: CollectorCaptcha.CLOUDFLARE,
        autoLogin: {
            localStorageKeys: ['oai'],
        },
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.ACTIVE,
    };

    /**
     * Constructs a new instance of the OpenaiApiCollector class.
     */
    constructor() {
        super(OpenaiApiCollector.CONFIG);
    }

    /**
     * @inheritdoc
     */
    async needLogin(driver: AbstractDriver): Promise<boolean> {
        return await driver.getElement(OpenaiSelectors.BUTTON_LOGIN_OR_OUPS, { raiseException: false, timeout: 5000 }) !== null ||
            driver.url().includes(this.config.loginUrl);
    }

    /**
     * @inheritdoc
     */
    async navigate(driver: AbstractDriver): Promise<void> {
        // Wait for profile button
        await driver.getElement(OpenaiSelectors.BUTTON_PROFILE, { timeout: 5000 });
        // Go to invoices page
        await driver.goto(this.config.entryUrl);
    }

    /**
     * @inheritdoc
     */
    async isEmpty(driver: AbstractDriver): Promise<boolean> {
        return await driver.getElement(OpenaiSelectors.CONTAINER_NO_INVOICE, { raiseException: false, timeout: 5000 }) !== null;
    }

    /**
     * @inheritdoc
     */
    async getInvoices(driver: AbstractDriver): Promise<AbstractElement[]> {
        return await driver.getElements(OpenaiSelectors.CONTAINER_INVOICE);
    }

    /**
     * @inheritdoc
     */
    async data(driver: AbstractDriver, element: AbstractElement): Promise<WebInvoice | null> {
        // Get url before map
        const link = driver.url();

        // Compute timestamp
        const dateTime = await element.getAttribute(OpenaiSelectors.CONTAINER_DATE, 'textContent');
        let timestamp;
        try {
            timestamp = utils.timestampFromString(dateTime, "d MMM yyyy',' HH':'mm", 'fr');
        } catch (error) {
            timestamp = utils.timestampFromString(dateTime, "MMM d',' yyyy',' hh':'mm a", 'en');
        }

        // Get other data
        const id = await element.getAttribute(OpenaiSelectors.CONTAINER_ID, 'textContent');
        const amount = await element.getAttribute(OpenaiSelectors.CONTAINER_AMOUNT, 'textContent');
        const viewInvoice = await element.getElement(OpenaiSelectors.BUTTON_VIEW);

        // Return invoice
        return {
            id,
            timestamp,
            link,
            amount,
            downloadButton: viewInvoice,
            metadata: {}
        };
    }
}
