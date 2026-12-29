import path from 'path';
import fs from 'fs';
import { LaunchedChrome } from 'chrome-launcher';
import { AbstractBrowser } from './abstractBrowser';

export class LocalBrowser extends AbstractBrowser {

    static LOCAL_IP: string = '127.0.0.1';

    /**
     * Gets the download path for the local browser instance.
     * @returns The resolved download path as a string.
     */
    private static getDownloadPath(): string {
        AbstractBrowser.instanceCounter += 1;
        return path.resolve(__dirname, '../../../../media/download', String(AbstractBrowser.instanceCounter));
    }

    chrome: LaunchedChrome|undefined;

    /**
     * Constructs a new instance of the LocalBrowser class.
     */
    constructor() {
        super(LocalBrowser.LOCAL_IP, LocalBrowser.getDownloadPath());
    }

    /**
     * @inheritdoc
     */
    async launch(options: any): Promise<string> {
        // Create download folder if not exists
        fs.mkdirSync(this.downloadPath, { recursive: true });

        const dynamicImport = new Function('specifier', 'return import(specifier)');
        const { launch } = await dynamicImport('chrome-launcher');
        this.chrome = await launch({ ...options, handleSIGINT: false }) as LaunchedChrome;
        this.port = this.chrome.port;
        console.log(`Local Chrome available at ${this.url}`);
        return this.downloadPath;
    }

    /**
     * @inheritdoc
     */
    async close() {
        this.puppeteerBrowser.close();
        if (this.chrome) {
            await this.chrome.kill();
            this.chrome = undefined;
            this.port = undefined;
            console.log('Local Chrome closed');
        }
        else {
            console.log('Local Chrome is not running');
        }
    }

    /**
     * @inheritdoc
     */
    async getDownloadedFiles(clean: boolean): Promise<string[]> {
        // Get the files in the download folder
        const files = fs.readdirSync(this.downloadPath)
            .filter(file => !file.endsWith('.crdownload'))
            .map(file => {
                return {
                    name: file,
                    base64: fs.readFileSync(path.join(this.downloadPath, file), {encoding: 'base64'}),
                };
            })
            .filter(file => file.base64.length > 0);

        // Clean the files from the download folder
        if (clean) {
            for (const file of files) {
                fs.unlinkSync(path.join(this.downloadPath, file.name));
            }
        }

        // Return the files as base64
        return files.map(file => file.base64);
    }
}