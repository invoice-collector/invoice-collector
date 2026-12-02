import { CollectorType, CollectorState, CollectorAuthenticationMethod } from './abstractCollector';
import { WebConfig, WebInvoice } from './webCollector';
import { AbstractDriver } from '../driver/abstractDriver';
import { AbstractElement } from '../driver/abstractElement';
import { WebSocketServer } from '../websocket/webSocketServer';
import { LinearWebCollector } from './linearWebCollector';
import { PlannedCollectorError } from '../error';
import { Params } from '../model/secret';

export type SketchConfig = WebConfig & {
}

export abstract class SketchCollector extends LinearWebCollector {

    /**
     * Constructs a new instance of the SketchCollector class.
     * @param config The configuration object for the SketchCollector instance.
     */
    constructor(config: SketchConfig) {
        super({
            ...config,
            type: CollectorType.SKETCH,
            state: CollectorState.PLANNED,
            authenticationMethod: CollectorAuthenticationMethod.ALL,
        });
    }

    /**
     * @inheritdoc
     */
    async login(driver: AbstractDriver, params: Params, webSocketServer: WebSocketServer | undefined): Promise<string | void> {
        return;
    }

    /**
     * @inheritdoc
     */
    async navigate(driver: AbstractDriver): Promise<void> {
        throw new PlannedCollectorError(this);
    }

    /**
     * @inheritdoc
     */
    async isEmpty(driver: AbstractDriver): Promise<boolean> {
        return true;
    }

    /**
     * @inheritdoc
     */
    async getInvoices(driver: AbstractDriver): Promise<AbstractElement[]> {
        return [];
    }

    /**
     * @inheritdoc
     */
    async data(driver: AbstractDriver, element: AbstractElement): Promise<WebInvoice | null> {
        throw new Error('Method not implemented.');
    }

    /**
     * @inheritdoc
     */
    async download(driver: AbstractDriver, invoice: WebInvoice): Promise<string[]> {
        throw new Error('Method not implemented.');
    }
}
