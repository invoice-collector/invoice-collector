
import { SketchCollector } from '../../sketchCollector';
import { CollectorCaptcha, CollectorState, CollectorType, CollectorAuthenticationMethod } from '../../abstractCollector';

export class DpdDeCollector extends SketchCollector {

    static CONFIG = {
        id: 'dpd_de',
        name: 'DPD (.de)',
        description: 'i18n.collectors.dpd.description',
        version: '0',
        website: 'https://dpd.de',
        logo: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/DPD_logo_(2015).svg',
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
        loginUrl: 'https://business.dpd.de/login.aspx',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.PLANNED,
    };

    /**
     * Constructs a new instance of the DpdDeCollector class.
     */
    constructor() {
        super(DpdDeCollector.CONFIG);
    }
}
