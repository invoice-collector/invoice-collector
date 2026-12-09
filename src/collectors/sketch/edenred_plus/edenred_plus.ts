
import { SketchCollector } from '../../sketchCollector';
import { CollectorCaptcha, CollectorState, CollectorType, CollectorAuthenticationMethod } from '../../abstractCollector';

export class EdenredPlusCollector extends SketchCollector {

    static CONFIG = {
        id: 'edenred_plus',
        name: 'Edenred Plus',
        description: 'i18n.collectors.edenred_plus.description',
        version: '0',
        website: 'https://client.edenredplus.com/fr/fr/invoices',
        logo: 'https://upload.wikimedia.org/wikipedia/commons/5/5b/Edenred.svg',
        type: CollectorType.SKETCH,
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
        loginUrl: 'https://client.edenredplus.com/fr/fr/invoices',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.PLANNED,
    };

    /**
     * Constructs a new instance of the EdenredPlusCollector class.
     */
    constructor() {
        super(EdenredPlusCollector.CONFIG);
    }
}
