import { LinearWebCollector } from '../../linearWebCollector';
import { CarrefourSelectors } from './selectors';
import { AbstractDriver } from '../../../driver/abstractDriver';
import { AbstractElement } from '../../../driver/abstractElement';
import { CollectorCaptcha, CollectorType, CollectorAuthenticationMethod, CollectorState } from '../../abstractCollector';
import { TwofaPromise } from '../../../tasks/collect/twofaPromise';
import { WebSocketServer } from '../../../websocket/webSocketServer';
import { Params } from '../../../model/secret';
import { WebInvoice } from '../../webCollector';

export class CarrefourCollector extends LinearWebCollector {

    static CONFIG = {
        id: 'carrefour',
        name: 'Carrefour',
        description: 'i18n.collectors.carrefour.description',
        version: '17',
        website: 'https://www.carrefour.fr',
        logo: 'https://upload.wikimedia.org/wikipedia/fr/3/3b/Logo_Carrefour.svg',
        type: CollectorType.WEB,
        params: {
            id: {
                type: 'string',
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
        loginUrl: 'https://www.carrefour.fr/mon-compte/mes-achats/en-ligne',
        entryUrl: 'https://www.carrefour.fr/mon-compte/mes-achats/en-ligne',
        captcha: CollectorCaptcha.CLOUDFLARE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.ACTIVE,
    };

    /**
     * Constructs a new instance of the CarrefourCollector class.
     */
    constructor() {
        super(CarrefourCollector.CONFIG);
    }

    /**
     * @inheritdoc
     */
    async needLogin(driver: AbstractDriver): Promise<boolean> {
        // Wait for captcha to be successful
        await driver.waitForCloudflareTurnstile();
        return await super.needLogin(driver);
    }

    /**
     * @inheritdoc
     */
    async login(driver: AbstractDriver, params: Params, webSocketServer: WebSocketServer | undefined): Promise<string | void> {
        // Wait for captcha to be successful
        await driver.waitForCloudflareTurnstile();

        // Input email and password
        await driver.inputText(CarrefourSelectors.FIELD_EMAIL, params.id, { delay: 500 });
        await driver.inputText(CarrefourSelectors.FIELD_PASSWORD, params.password);

        // Click on submit button
        await driver.leftClick(CarrefourSelectors.BUTTON_SUBMIT);

        // Check if login alert exists
        const login_alert = await driver.getElement(CarrefourSelectors.CONTAINER_LOGIN_ALERT, { raiseException: false, timeout: 2000 });
        if (login_alert) {
            return await login_alert.textContent('i18n.collectors.all.password.error');
        }
    }

    /**
     * @inheritdoc
     */
    async needTwofa(driver: AbstractDriver): Promise<string | void> {
        // Check if 2FA is required
        const two_factor_auth = await driver.getElement(CarrefourSelectors.CONTAINER_2FA_INSTRUCTIONS, { raiseException: false, timeout: 2000 });
        if (two_factor_auth) {
            return await two_factor_auth.textContent('i18n.collectors.all.2fa.instruction');
        }
    }

    /**
     * @inheritdoc
     */
    async twofa(driver: AbstractDriver, params: Params, twofa_promise: TwofaPromise, webSocketServer: WebSocketServer, twofaInstructions: string): Promise<string | void> {
        // Check if too much attempts
        const twofa_too_much = await driver.getElement(CarrefourSelectors.CONTAINER_2FA_ALERT, { raiseException: false, timeout: 1000 });
        if (twofa_too_much) {
            return await twofa_too_much.textContent('i18n.collectors.all.2fa.error');
        }

        // Wait for 2fa code from UI
        const twofa_code = await Promise.race([twofa_promise.code(), webSocketServer.getTwofa(twofaInstructions, false, false)]);

        // Check if 2fa code is 6 digits
        if (twofa_code.length !== 6) {
            return 'i18n.collectors.all.2fa.error';
        }

        // Input 2fa code slowly to avoid focus out
        await driver.inputText(CarrefourSelectors.FIELD_2FA_CODE_0, twofa_code[0], { delay: 200 });
        await driver.inputText(CarrefourSelectors.FIELD_2FA_CODE_1, twofa_code[1], { delay: 200 });
        await driver.inputText(CarrefourSelectors.FIELD_2FA_CODE_2, twofa_code[2], { delay: 200 });
        await driver.inputText(CarrefourSelectors.FIELD_2FA_CODE_3, twofa_code[3], { delay: 200 });
        await driver.inputText(CarrefourSelectors.FIELD_2FA_CODE_4, twofa_code[4], { delay: 200 });
        await driver.inputText(CarrefourSelectors.FIELD_2FA_CODE_5, twofa_code[5], { delay: 200 });

        // Check if 2fa code is incorrect
        const twofa_alert = await driver.getElement(CarrefourSelectors.CONTAINER_2FA_ALERT, { raiseException: false, timeout: 1000 });
        if (twofa_alert) {
            return await twofa_alert.textContent('i18n.collectors.all.2fa.error');
        }
    }

    /**
     * @inheritdoc
     */
    async navigate(driver: AbstractDriver): Promise<void> {
        // Refuse cookies
        await driver.leftClick(CarrefourSelectors.BUTTON_REFUSE_COOKIES, { raiseException: false, timeout: 10000});
    }

    /**
     * @inheritdoc
     */
    async forEachPage(driver: AbstractDriver, next: () => void): Promise<void> {
        // Get years elements
        const numberOfYears = (await driver.getElements(CarrefourSelectors.OPTION_YEARS)).length;
        // For each year
        for (let year=1; year <= numberOfYears; year++) {
            // Click on period selector
            await driver.leftClick(CarrefourSelectors.OPTION_SELECTOR, { navigation: false });
            // Click on year
            await driver.leftClick(CarrefourSelectors.OPTION_YEAR(year), { timeout: 4000 });
            // Collect invoices
            await next();
        }
    }

    /**
     * @inheritdoc
     */
    async isEmpty(driver: AbstractDriver): Promise<boolean>{
        return await driver.getElement(CarrefourSelectors.CONTAINER_NO_ORDERS, { raiseException: false, timeout: 100 }) !== null;
    }

    /**
     * @inheritdoc
     */
    async getInvoices(driver: AbstractDriver): Promise<AbstractElement[]> {
        return await driver.getElements(CarrefourSelectors.CONTAINER_ORDER);
    }

    /**
     * @inheritdoc
     */
    async data(driver: AbstractDriver, element: AbstractElement): Promise<WebInvoice | null> {
        const downloadButton = await element.getElement(CarrefourSelectors.CONTAINER_LINK);
        const order_link = await element.getAttribute(CarrefourSelectors.CONTAINER_LINK, 'href');
        const date = await element.getAttribute(CarrefourSelectors.CONTAINER_ORDER_DATE, 'textContent');
        const amount = await element.getAttribute(CarrefourSelectors.CONTAINER_ORDER_AMOUNT, 'textContent');

        const id = order_link.split('/').pop();
        if (!id) {
            throw new Error(`Cannot extract id from ${order_link}`);
        }
        const date_part = date.split('/');
        let year = parseInt(date_part[2]);
        year = year < 100 ? year + 2000 : year; // Convert to 4 digits
        const month = parseInt(date_part[1]) - 1;
        const day = parseInt(date_part[0]);
        const timestamp = Date.UTC(year, month, day);
        const link = `https://www.carrefour.fr/mon-compte/mes-achats/facture/${id}?invoiceType=Invoice`;

        return {
            id,
            link,
            timestamp,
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
