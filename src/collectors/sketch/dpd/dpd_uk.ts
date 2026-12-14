
import { SketchCollector } from '../../sketchCollector';
import { CollectorCaptcha, CollectorState, CollectorType, CollectorAuthenticationMethod } from '../../abstractCollector';

export class DpdUkCollector extends SketchCollector {

    static CONFIG = {
        id: 'dpd_uk',
        name: 'DPD (.co.uk)',
        description: 'i18n.collectors.dpd_uk.description',
        version: '0',
        website: 'https://dpd.co.uk',
        logo: 'https://portal-ui-images.s3.eu-central-1.amazonaws.com/logo/120x120/117395.jpg',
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
        loginUrl: 'https://my.dpd.co.uk/logon',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.PLANNED,
    };

    /**
     * Constructs a new instance of the DpdUkCollector class.
     */
    constructor() {
        super(DpdUkCollector.CONFIG);
    }
}
