
import { SketchCollector } from '../../sketchCollector';
import { CollectorCaptcha, CollectorState, CollectorType, CollectorAuthenticationMethod } from '../../abstractCollector';

export class EdenredBeCollector extends SketchCollector {

    static CONFIG = {
        id: 'edenred_be',
        name: 'Edenred.be',
        description: 'i18n.collectors.edenred_be.description',
        version: '0',
        website: 'https://www.myedenred.be/',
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
        loginUrl: 'https://www.myedenred.be/',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.PLANNED,
    };

    /**
     * Constructs a new instance of the EdenredBeCollector class.
     */
    constructor() {
        super(EdenredBeCollector.CONFIG);
    }
}
