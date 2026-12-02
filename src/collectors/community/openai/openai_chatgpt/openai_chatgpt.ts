import { AbstractDriver } from '../../../../driver/abstractDriver';
import { AbstractElement } from '../../../../driver/abstractElement';
import { CollectorCaptcha, CollectorType, CollectorAuthenticationMethod, CollectorState } from '../../../abstractCollector';
import { OpenaiCommonCollector } from '../openai_common/openaiCommon';
import { OpenaiSelectors } from './selectors';
import * as utils from '../../../../utils';
import { WebInvoice } from '../../../webCollector';

export class OpenaiChatgptCollector extends OpenaiCommonCollector {

    static CONFIG = {
        id: 'openai_chatgpt',
        name: 'OpenAI (ChatGPT Plus)',
        description: 'i18n.collectors.openai_chatgpt.description',
        version: '14',
        website: 'https://chatgpt.com',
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
        loginUrl: 'https://chatgpt.com/auth/login',
        entryUrl: 'https://chatgpt.com/settings/account',
        captcha: CollectorCaptcha.CLOUDFLARE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.ACTIVE,
    };

    /**
     * Constructs a new instance of the OpenaiChatgptCollector class.
     */
    constructor() {
        super(OpenaiChatgptCollector.CONFIG);
    }

    /**
     * @inheritdoc
     */
    async needLogin(driver: AbstractDriver ): Promise<boolean> {
        await utils.delay(2000);
        return driver.url().includes('auth.openai.com');
    }

    /**
     * @inheritdoc
     */
    async navigate(driver: AbstractDriver): Promise<void> {
        // Wait for billing button
        await driver.getElement(OpenaiSelectors.BUTTON_ACCOUNT, { timeout: 5000 });
        // Click manage payments button
        await driver.leftClick(OpenaiSelectors.BUTTON_MANAGE_PAYMENTS);
        // Wait for invoices search button
        await driver.getElement(OpenaiSelectors.BUTTON_SEARCH_INVOICES);
    }

    /**
     * @inheritdoc
     */
    async forEachPage(driver: AbstractDriver, next: () => Promise<void>): Promise<void> {
        // Show more invoices while possible
        await driver.leftClick(OpenaiSelectors.BUTTON_MORE_INVOICES, { raiseException: false, timeout: 1000, navigation: false });
        await driver.leftClick(OpenaiSelectors.BUTTON_MORE_INVOICES, { raiseException: false, timeout: 1000, navigation: false });
        await driver.leftClick(OpenaiSelectors.BUTTON_MORE_INVOICES, { raiseException: false, timeout: 1000, navigation: false });
        // Collect invoices
        await next();
    }

    /**
     * @inheritdoc
     */
    async isEmpty(driver: AbstractDriver): Promise<boolean>{
        return await driver.getElement(OpenaiSelectors.CONTAINER_NO_ORDERS, { raiseException: false, timeout: 100 }) !== null;
    }

    /**
     * @inheritdoc
     */
    async getInvoices(driver: AbstractDriver): Promise<AbstractElement[]> {
        return await driver.getElements(OpenaiSelectors.CONTAINER_INVOICES);
    }

    /**
     * @inheritdoc
     */
    async data(driver: AbstractDriver, element: AbstractElement): Promise<WebInvoice | null> {
        // Get url before map
        const link = driver.url();

        // Compute timestamp
        const dateTime = await element.getAttribute(OpenaiSelectors.CONTAINER_DATE, 'textContent');
        let timestamp: number;
        try {
            timestamp = utils.timestampFromString(dateTime, 'd MMM yyyy', 'fr');
        } catch (error) {
            timestamp = utils.timestampFromString(dateTime, "MMM d',' yyyy", 'en');
        }

        // Get amount
        const amount = await element.getAttribute(OpenaiSelectors.CONTAINER_AMOUNT, 'textContent');

        // Return invoice
        return {
            id: utils.hash_string(`${timestamp}${amount}`),
            timestamp,
            link,
            amount,
            downloadButton: element,
            metadata: {}
        };
    }
}
