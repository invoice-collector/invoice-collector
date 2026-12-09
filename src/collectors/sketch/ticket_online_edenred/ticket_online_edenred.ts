
import { SketchCollector } from '../../sketchCollector';
import { CollectorCaptcha, CollectorState, CollectorType, CollectorAuthenticationMethod } from '../../abstractCollector';

export class TicketOnlineEdenredCollector extends SketchCollector {

    static CONFIG = {
        id: 'ticket_online_edenred',
        name: 'Ticket Online Edenred',
        description: 'i18n.collectors.ticket_online_edenred.description',
        version: '0',
        website: 'https://ticketonline.edenred.de/AcceptorManagement/Manage/TrackReimbursement.aspx',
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
        loginUrl: 'https://ticketonline.edenred.de/AcceptorManagement/Manage/TrackReimbursement.aspx',
        captcha: CollectorCaptcha.NONE,
        authenticationMethod: CollectorAuthenticationMethod.ALL,
        state: CollectorState.PLANNED,
    };

    /**
     * Constructs a new instance of the TicketOnlineEdenredCollector class.
     */
    constructor() {
        super(TicketOnlineEdenredCollector.CONFIG);
    }
}
