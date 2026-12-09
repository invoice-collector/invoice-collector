
import { SketchCollector } from '../../sketchCollector';
import { CollectorCaptcha, CollectorState, CollectorType, CollectorAuthenticationMethod } from '../../abstractCollector';

export class PartenaireedenredCollector extends SketchCollector {

    static CONFIG = {
        id: 'partenaireedenred',
        name: 'PartenaireEdenred',
        description: 'i18n.collectors.partenaireedenred.description',
        version: '0',
        website: 'https://partenaire.edenred.fr/s/connexion',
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
        loginUrl: 'https://partenaire.edenred.fr/s/connexion',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.PLANNED,
    };

    /**
     * Constructs a new instance of the PartenaireedenredCollector class.
     */
    constructor() {
        super(PartenaireedenredCollector.CONFIG);
    }
}
