
import { SketchCollector } from '../../sketchCollector';
import { CollectorCaptcha, CollectorState, CollectorType, CollectorAuthenticationMethod } from '../../abstractCollector';

export class EdenredDeCollector extends SketchCollector {

    static CONFIG = {
        id: 'edenred_de',
        name: 'Edenred.de',
        description: 'i18n.collectors.edenred_de.description',
        version: '0',
        website: 'https://firmenkunden.mein-edenred.de',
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
        loginUrl: 'https://firmenkunden.mein-edenred.de',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.PLANNED,
    };

    /**
     * Constructs a new instance of the EdenredDeCollector class.
     */
    constructor() {
        super(EdenredDeCollector.CONFIG);
    }
}
