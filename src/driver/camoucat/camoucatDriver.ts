import { Browser, BrowserContext, Page, ElementHandle, Frame, Download } from 'playwright-core';
import { ElementNotFoundError, LoggableError } from '../../error';
import { Proxy } from '../../proxy/abstractProxy';
import * as utils from '../../utils';
import { WebCollector } from '../../collectors/webCollector';
import { AbstractDriver, Screenshot, ScrollPageDirection } from '../abstractDriver';
import { CamoucatElement } from './camoucatElement';
import { Selector } from '../abstractElement';
import { Param } from '../../model/secret';
import path from 'path';
import fs from 'fs';

// Camoucat is ESM-only; the project uses CommonJS module resolution which
// cannot follow its `exports` field for types. Use require() with an inline
// type signature matching the public API (see camoucore/camoucat sync_api.d.ts).
interface CamoucatLaunchOptions {
    persistent_context?: boolean;
    user_data_dir?: string;
    headless?: boolean;
    locale?: string | string[];
    proxy?: {
        server: string;
        username?: string;
        password?: string;
        bypass?: string;
    };
    block_images?: boolean;
    geoip?: string | boolean;
    humanize?: boolean | Record<string, any>;
    disable_coop?: boolean;
    [key: string]: any;
}

const { Camoucat } = require('camoucat') as {
    Camoucat: (options?: CamoucatLaunchOptions) => Promise<BrowserContext | Browser>;
};

let Xvfb;
try {
    Xvfb = require('xvfb');
} catch (err) {
    console.error('xvfb is not installed. If you are running on a Linux platform, please install it with the following command `sudo apt-get install xvfb`');
    console.error(err);
}

// Singleton Xvfb session - only one is needed per process
let xvfbsession: any = null;

/**
 * Starts the singleton Xvfb session if running on Linux and not already started.
 * Uses Xvfb.start() (async) wrapped in a Promise.
 */
async function ensureXvfbSession(): Promise<void> {
    if (process.platform !== 'linux') {
        return;
    }
    if (xvfbsession) {
        return;
    }
    if (!Xvfb) {
        console.error('xvfb is not available. Falling back to headless mode may be required.');
        return;
    }
    try {
        xvfbsession = new Xvfb({
            silent: true,
            xvfb_args: ['-screen', '0', '1920x1080x24', '-ac'],
        });
        await new Promise<void>((resolve, reject) => {
            xvfbsession.start((err: any) => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
        console.log('Xvfb session started');
    } catch (err) {
        console.error('Failed to start Xvfb session:', err);
        xvfbsession = null;
        throw err;
    }
}

export class CamoucatDriver extends AbstractDriver<CamoucatElement> {

    browser: Browser | null;
    context: BrowserContext | null;
    page: Page | null;
    downloadPath: string;
    private static instanceCounter = 0;
    private downloadListeners: Map<Page, (download: Download) => void> = new Map();
    private screencastInterval: ReturnType<typeof setInterval> | null = null;
    private screencastCapturePending = false;

    /**
     * Constructor for CamoucatDriver.
     * @param collector The web collector instance associated with this driver.
     */
    constructor(collector: WebCollector) {
        super(collector);
        this.browser = null;
        this.context = null;
        this.page = null;
        CamoucatDriver.instanceCounter += 1;
        this.downloadPath = path.resolve(__dirname, '../../../media/download', String(CamoucatDriver.instanceCounter));
    }

    /**
     * @inheritdoc
     */
    async open(locale: string, proxy: Proxy | null = null) {
        // Start Xvfb session on Linux (singleton - only started once per process)
        await ensureXvfbSession();

        // Create download folder if not exists
        fs.mkdirSync(this.downloadPath, { recursive: true });

        // Build proxy config if provided
        const proxyConfig = proxy && proxy.host && proxy.port ? {
            server: `${proxy.host}:${proxy.port}`,
            ...(proxy.username && proxy.password ? {
                username: proxy.username,
                password: proxy.password,
            } : {}),
        } : undefined;

        // Launch Camoucat with persistent context
        // Camoucat returns a BrowserContext when persistent_context is true
        this.context = await Camoucat({
            persistent_context: true,
            user_data_dir: '',
            headless: false,
            locale,
            proxy: proxyConfig,
            block_images: this.collector.config.loadImages === false,
            geoip: proxyConfig ? true : false,
            humanize: true,
            disable_coop: true,
        }) as BrowserContext;

        // Get the browser from the context
        this.browser = this.context.browser();

        // Get or create the first page
        const pages = this.context.pages();
        if (pages.length > 0) {
            this.page = pages[0];
        } else {
            this.page = await this.context.newPage();
        }

        this.proxy = proxy;

        // Setup download listener on the page
        this.setupDownloadListener(this.page);

        // Clear download folder
        await this.getDownloadedFiles(true);

        // Listen for new pages and update current page
        this.context.on('page', async (newPage) => {
            if (this.page !== newPage) {
                this.page = newPage;
                this.setupDownloadListener(newPage);
                await this.page.bringToFront();
            }
        });

        // Listen for closed pages and update current page
        this.context.on('page', (newPage) => {
            newPage.on('close', async () => {
                if (this.page === newPage) {
                    const pages = this.context?.pages().filter(p => !p.isClosed()) || [];
                    if (pages.length > 0) {
                        this.page = pages[pages.length - 1];
                    } else {
                        this.page = null;
                    }
                }
            });
        });
    }

    /**
     * Sets up a download listener on a page to track downloaded files.
     * @param page The page to listen for downloads on.
     */
    private setupDownloadListener(page: Page): void {
        const listener = async (download: Download) => {
            try {
                const filePath = await download.path();
                if (filePath) {
                    const fileName = download.suggestedFilename();
                    const destPath = path.join(this.downloadPath, fileName);
                    await download.saveAs(destPath);
                }
            } catch (err) {
                // Ignore download errors
            }
        };
        this.downloadListeners.set(page, listener);
        page.on('download', listener);
    }

    /**
     * @inheritdoc
     */
    async resize(width: number, height: number, deviceScaleFactor: number = 1): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.page.setViewportSize({ width, height });
        // Send screenshot after resizing the viewport
        const screenshot = await this.screenshot();
        this.emit('screenshot', screenshot.data, screenshot.width, screenshot.height);
    }

    // SCREENCAST

    /**
     * @inheritdoc
     * Firefox does not support CDP screencast, so we use a polling-based
     * approach with periodic screenshots.
     */
    async startScreenCast(): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        // Stop any existing screencast before starting a new one
        await this.stopScreenCast();

        const page = this.page;
        let previousFrameData: string | undefined;

        this.screencastInterval = setInterval(async () => {
            if (this.screencastCapturePending || !this.page || this.page.isClosed()) {
                return;
            }
            this.screencastCapturePending = true;
            try {
                const data = await page.screenshot({ type: 'png' });
                const base64 = data.toString('base64');
                // Skip if the frame is identical to the previous one
                if (base64 === previousFrameData) {
                    return;
                }
                previousFrameData = base64;
                const viewport = page.viewportSize();
                this.emit('screenshot', base64,
                    viewport?.width || AbstractDriver.VIEWPORT_WIDTH,
                    viewport?.height || AbstractDriver.VIEWPORT_HEIGHT);
            } catch (err) {
                // Ignore screenshot errors
            } finally {
                this.screencastCapturePending = false;
            }
        }, 200); // ~5 FPS
    }

    /**
     * @inheritdoc
     */
    async stopScreenCast(): Promise<void> {
        if (this.screencastInterval) {
            clearInterval(this.screencastInterval);
            this.screencastInterval = null;
        }
    }

    /**
     * @inheritdoc
     */
    async update(locale: string, proxy: Proxy | null = null): Promise<void> {
        const currentUrl = this.url();

        // Raise error if the current URL is not set or does not start with 'http'
        if (!currentUrl || !currentUrl.startsWith('http')) {
            throw new Error('Cannot update driver: current URL is not valid. `go_to` must be called before updating the driver.');
        }

        const cookies = await this.getCookies([]);
        const localStorage = await this.getLocalStorage([]);
        // Close old browser
        await this.close();
        // Open new browser
        await this.open(locale, proxy);
        await this.setCookies(cookies);
        await this.setLocalStorage(localStorage);
        await this.goto(currentUrl);
    }

    /**
     * @inheritdoc
     */
    async close() {
        await this.stopScreenCast();
        // Remove download listeners
        if (this.context) {
            for (const [page, listener] of this.downloadListeners) {
                page.off('download', listener);
            }
            this.downloadListeners.clear();
        }
        await this.context?.close();
        this.context = null;
        this.browser = null;
        this.page = null;
    }

    // URL

    /**
     * @inheritdoc
     */
    url(): string {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        return this.page.url();
    }

    /**
     * @inheritdoc
     */
    origin(): string {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        return new URL(this.page.url()).origin;
    }

    /**
     * Returns all open pages in the browser.
     * @returns An array of open pages.
     */
    private pages(): Page[] {
        if (this.context === null) {
            throw new Error('Browser context is not initialized.');
        }
        return this.context.pages();
    }

    /**
     * @inheritdoc
     */
    async numberOfPages(): Promise<number> {
        return this.pages().length;
    }

    /**
     * @inheritdoc
     */
    async closePage(): Promise<void> {
        await this.page?.close();
    }

    /**
     * @inheritdoc
     */
    async closeExtraPages(): Promise<void> {
        const pages = this.pages();
        // Remove the first page
        pages.shift();
        // Close all other pages
        for (const page of pages) {
            await page.close();
        }
    }

    /**
     * @inheritdoc
     */
    async goBack(): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        try {
            await this.page.goBack({ waitUntil: 'networkidle', timeout: AbstractDriver.DEFAULT_NAVIGATION_TIMEOUT });
        } catch (error) {
            console.warn('Failed to navigate to previous page, navigation timeout');
        }
    }

    // GOTO

    /**
     * @inheritdoc
     */
    async goto(url: string | undefined, {
        timeout = AbstractDriver.DEFAULT_NAVIGATION_TIMEOUT,
        navigation = true,
    } = {}): Promise<void> {
        if(url === undefined) {
            throw new Error('URL is undefined.');
        }
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }

        try {
            if(navigation) {
                await this.page.goto(url, { waitUntil: 'networkidle', timeout });
            } else {
                await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout });
            }
        } catch (error) {
            console.warn(`Failed to navigate to ${url}, navigation timeout`);
        }

        // Wait for a rendering opportunity after navigation.
        const rendered = await this.page.waitForFunction(() => new Promise<boolean>(resolve => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
        }), { timeout }).catch(() => null);
        if (rendered) {
            await rendered.dispose();
        }

        // Raise error if URL does not start with http
        if (!this.url().startsWith('http')) {
            throw new Error(`Invalid URL: ${url}`);
        }
    }

    /**
     * @inheritdoc
     */
    async newPage(url: string): Promise<void> {
        if (this.context === null) {
            throw new Error('Browser context is not initialized.');
        }
        // Create new page
        const newPage = await this.context.newPage();
        this.page = newPage;
        this.setupDownloadListener(newPage);
        // Navigate to URL
        await this.goto(url);
    }

    // WAIT

    /**
     * Wait for a specific condition to be met within the given timeout.
     * @param check_condition The condition function to check.
     * @param error_message The error message to use if the condition is not met.
     * @param raiseException Whether to raise an exception if the condition is not met.
     * @param timeout The maximum time to wait for the condition.
     * @param polling The interval at which to check the condition.
     * @returns The result of the condition function if met, otherwise null.
     */
    private async waitFor(
        check_condition: Function,
        error_message: string,
        raiseException: boolean = true,
        timeout: number = AbstractDriver.DEFAULT_TIMEOUT,
        polling: number = AbstractDriver.DEFAULT_POLLING,
    ): Promise<any> {
        const startDate = Date.now();
        while ((Date.now() - startDate) < timeout) {
            const result = await check_condition(this);
            if (result !== null) {
                return result;
            }
            await utils.delay(polling);
        }

        if (raiseException) {
            const error = new LoggableError(error_message, this.collector);
            error.url = this.url();
            error.source_code = await this.sourceCode(true, true);
            error.screenshot = await this.screenshot();
            throw error;
        }
        return null;
    }

    /**
     * @inheritdoc
     */
    async waitForNavigation({
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
    } = {}): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        try {
            await this.page.waitForLoadState('networkidle', { timeout });
        }
        catch {}
    }

    // ACTIONS

    /**
     * @inheritdoc
     */
    async getElement(selector: Selector, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
    } = {}): Promise<CamoucatElement | null> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        // Wait for first element matching selector in any frame, null if all timed out
        const element = await Promise.any(
            this.page.frames().map(frame =>
                frame.waitForSelector(selector.selector, { timeout }).catch(() => null),
            ),
        ).catch(() => null);

        // Filter out null results from Promise.any
        const validElement = element && element !== null ? element : null;

        if (validElement === null && raiseException) {
            const error = new ElementNotFoundError(this.collector, selector, {
                cause: `No element matching selector "${selector.selector}"`,
            });
            error.url = this.url();
            error.source_code = await this.sourceCode(true, true);
            error.screenshot = await this.screenshot();
            throw error;
        }

        return validElement ? new CamoucatElement(validElement as ElementHandle, this) : null;
    }

    /**
     * @inheritdoc
     */
    async getElementCoordinates(x: number, y: number): Promise<CamoucatElement | null> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }

        let context: Page | Frame = this.page;

        // Descend into nested iframes until the deepest element at (x, y) is found
        let result: CamoucatElement | null = null;
        let done = false;
        while (!done) {
            const handle = await context.evaluateHandle(({ x, y }) => {
                /**
                 * Finds the deepest element at the specified coordinates within the current root, including shadow DOM.
                 * @param x The x-coordinate relative to the current root.
                 * @param y The y-coordinate relative to the current root.
                 * @param currentRoot The current root element or document to search within.
                 * @returns The deepest element at the specified coordinates, or null if none is found.
                 */
                function elementFromPointDeep(x: number, y: number, currentRoot: DocumentOrShadowRoot): globalThis.Element | null {
                    const el = currentRoot.elementFromPoint(x, y);
                    if (!el) {
                        return null;
                    }
                    if (el.shadowRoot) {
                        return elementFromPointDeep(x, y, el.shadowRoot);
                    }
                    return el;
                }
                return elementFromPointDeep(x, y, document);
            }, { x, y });

            const elementHandle = handle as unknown as ElementHandle;

            if (!elementHandle) {
                done = true;
                continue;
            }

            // Check if the element is an iframe
            const isIframe = await context.evaluate((el) => {
                return el !== null && (el as Element).tagName === 'IFRAME';
            }, elementHandle);

            let descendedIntoFrame = false;
            if (isIframe) {
                const frameElement = elementHandle as ElementHandle;
                const frame = await frameElement.contentFrame();
                if (frame) {
                    // Get iframe bounding box
                    const frameBoundingBox = await frameElement.boundingBox();

                    // If bounding box x and y are not defined
                    if (!frameBoundingBox?.x || !frameBoundingBox?.y) {
                        throw new Error('Iframe bounding box x or y is not defined');
                    }

                    // Loop again inside the iframe with coordinates relative to it
                    x = x - frameBoundingBox.x;
                    y = y - frameBoundingBox.y;
                    context = frame;
                    descendedIntoFrame = true;
                }
            }

            // If not an iframe, the element is the final result
            if (!descendedIntoFrame) {
                result = new CamoucatElement(elementHandle as ElementHandle, this);
                done = true;
            }
        }

        return result;
    }

    /**
     * @inheritdoc
     */
    async getElements(selector: Selector, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
    } = {}): Promise<CamoucatElement[]> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.getElement(selector, { raiseException, timeout });
        const elements = await this.page.$$(selector.selector);
        return elements.map(element => new CamoucatElement(element, this));
    }

    /**
     * @inheritdoc
     */
    async getAttribute(selector: Selector, attributeName: string, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
    } = {}): Promise<string> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        const element = await this.getElement(selector, { raiseException, timeout });
        if (element === null) {
            if (raiseException) {
                const error = new ElementNotFoundError(this.collector, selector);
                error.url = this.url();
                error.source_code = await this.sourceCode(true, true);
                error.screenshot = await this.screenshot();
                throw error;
            }
            return '';
        }
        return await element.element.evaluate((el, attr) => (el as Element).getAttribute(attr) ?? (el as any)[attr], attributeName);
    }

    /**
     * @inheritdoc
     */
    async getAttributes(selector: Selector, attributeName: string, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
    } = {}): Promise<string[]> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.getElement(selector, { raiseException, timeout });
        return await this.page.$$eval(selector.selector, (elements, attr) => {
            return elements.map(element => (element as Element).getAttribute(attr) ?? (element as any)[attr]);
        }, attributeName);
    }

    /**
     * @inheritdoc
     */
    async leftClick(selector: Selector, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
        delay = AbstractDriver.DEFAULT_DELAY,
        navigation = true,
        mouseHover = false,
        download = false,
    } = {}): Promise<CamoucatElement | null> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        const element = await this.getElement(selector, { raiseException, timeout });
        if(element !== null) {
            await element.leftClick({ timeout, delay, navigation, mouseHover, download });
            return element;
        }
        return null;
    }

    /**
     * @inheritdoc
     */
    async inputText(
        selector: Selector,
        text: string | Param, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
        delay = AbstractDriver.DEFAULT_DELAY,
        typeDelay = AbstractDriver.DEFAULT_TYPE_DELAY,
        tries = 5,
        navigation = false,
        mouseHover = false,
    } = {}): Promise<CamoucatElement | null> {
        const element = await this.getElement(selector, { raiseException, timeout });
        if(element !== null) {
            await element.inputText(text, { tries, timeout, delay, typeDelay, navigation, mouseHover });
            return element;
        }
        return null;
    }

    /**
     * @inheritdoc
     */
    async dropdownSelect(selector: Selector, value: string, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
        delay = AbstractDriver.DEFAULT_DELAY,
        mouseHover = false,
    } = {}): Promise<CamoucatElement | null> {
        const element = await this.getElement(selector, { raiseException, timeout });
        if (element) {
            await element.dropdownSelect(value, { delay, mouseHover });
            return element;
        }
        return null;
    }

    /**
     * @inheritdoc
     */
    async click(x: number, y: number, {
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
        delay = AbstractDriver.DEFAULT_DELAY,
        navigation = true,
        mouseHover = false,
        download = false,
    } = {}): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        if (x < 1 && y < 1) {
            const viewport = this.page.viewportSize();
            x = Math.floor(x * (viewport?.width || AbstractDriver.VIEWPORT_WIDTH));
            y = Math.floor(y * (viewport?.height || AbstractDriver.VIEWPORT_HEIGHT));
        }
        if(mouseHover) {
            await this.page.mouse.move(x, y);
            await utils.delay(delay);
        }
        await this.page.mouse.click(x, y);
        if(download) {
            await this.waitForFileToDownload({ raiseException: false, clean: false });
        } else {
            await utils.delay(delay);
            if(navigation === true) {
                await this.waitForNavigation({timeout: timeout});
            }
        }
    }

    /**
     * @inheritdoc
     */
    async press(key: string, {
        delay = AbstractDriver.DEFAULT_DELAY,
    } = {}): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.page.keyboard.press(key);
        await utils.delay(delay);
    }

    /**
     * @inheritdoc
     */
    async scrollPage(direction: ScrollPageDirection, x: number, y: number): Promise<void> {
        if (direction !== ScrollPageDirection.UP && direction !== ScrollPageDirection.DOWN) {
            throw new Error('scrollPage requires direction up or down');
        }
        if (!this.page) {
            throw new Error('Page is not initialized.');
        }
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
            throw new Error('scrollPage requires finite, non-negative x and y coordinates');
        }
        const viewport = await this.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
        if (x >= viewport.width || y >= viewport.height) {
            throw new Error('scrollPage coordinates must be within the current viewport');
        }
        const deltaY = viewport.height * 0.8 * (direction === ScrollPageDirection.UP ? -1 : 1);
        await this.page.mouse.move(x, y);
        const element = await this.getElementCoordinates(x, y);
        let scrolledPanel = false;
        if (element) {
            try {
                scrolledPanel = await element.element.evaluate((target, deltaY) => {
                    let current: globalThis.Element | null = target as unknown as globalThis.Element;
                    while (current) {
                        if (current === current.ownerDocument.scrollingElement) {
                            return false;
                        }
                        const overflowY = getComputedStyle(current).overflowY;
                        if (/^(auto|scroll|overlay)$/.test(overflowY) && current.scrollHeight > current.clientHeight) {
                            const previousScrollTop = current.scrollTop;
                            current.scrollBy({ top: deltaY, behavior: 'instant' });
                            // Leave scroll chaining at panel boundaries to the browser.
                            return current.scrollTop !== previousScrollTop;
                        }
                        const root = current.getRootNode();
                        current = current.assignedSlot || current.parentElement ||
                            (root instanceof ShadowRoot ? root.host : null);
                    }
                    return false;
                }, deltaY);
            } finally {
                await element.element.dispose();
            }
        }
        if (!scrolledPanel) {
            await this.page.mouse.wheel(0, deltaY);
        }
        await utils.delay(AbstractDriver.DEFAULT_DELAY);
    }

    /**
     * @inheritdoc
     */
    async type(text: string, {
        delay = AbstractDriver.DEFAULT_DELAY,
        typeDelay = AbstractDriver.DEFAULT_TYPE_DELAY,
    } = {}): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.page.keyboard.type(text, { delay: typeDelay });
        await utils.delay(delay);
    }

    // PDF

    /**
     * @inheritdoc
     */
    async pdf(): Promise<string> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        const bytes = await this.page.pdf({
            scale: 1,
            format: 'A4',
            printBackground: true,
        });
        return Buffer.from(bytes).toString('base64');
    }

    /**
     * @inheritdoc
     */
    async getDownloadedFiles(clean: boolean = true): Promise<string[]> {
        // Get the files in the download folder
        if (!fs.existsSync(this.downloadPath)) {
            return [];
        }
        const files = fs.readdirSync(this.downloadPath)
            .filter(file => !file.endsWith('.crdownload'))
            .map(file => {
                return {
                    name: file,
                    base64: fs.readFileSync(path.join(this.downloadPath, file), { encoding: 'base64' }),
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

    // SOURCE CODE

    /**
     * @inheritdoc
     */
    async sourceCode(base64: boolean, includeIframes: boolean): Promise<string> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }

        // If current url does not start with http, return empty string
        if (!this.url().startsWith('http')) {
            return '';
        }

        let frames: Frame[];
        // If not including iframes
        if (!includeIframes) {
            // Use only the main frame
            frames = [this.page.mainFrame()];
        }
        else {
            // Use all frames
            frames = this.page.frames();
        }

        // Get source code of all frames, removing scripts, svgs, styles, heads and iframes
        const framesSourceCode = await Promise.all(
            frames.map(async frame => {
                try {
                    await frame.evaluate(() => {
                        /**
                         * Traverse the DOM tree to find and process shadow roots.
                         * @param node The DOM node to traverse for shadow roots.
                         */
                        function traverseForShadowRoots(node: Node): void {
                            if (node.nodeType === Node.ELEMENT_NODE) {
                                const element = node as globalThis.Element;
                                if (element.shadowRoot) {
                                    traverseForShadowRoots(element.shadowRoot);
                                    element.innerHTML = `<shadow-root>${element.shadowRoot.innerHTML}</shadow-root>`;
                                    return;
                                }
                            }
                            for (const child of Array.from(node.childNodes)) {
                                traverseForShadowRoots(child);
                            }
                        }

                        traverseForShadowRoots(document.body);
                    });

                    const sourceCode = await frame.content();
                    const cleanedCode = sourceCode
                        .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, '')
                        .replace(/<svg\b[^>]*>([\s\S]*?)<\/svg>/gi, '')
                        .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, '')
                        .replace(/<head\b[^>]*>([\s\S]*?)<\/head>/gi, '')
                        .replace(/<iframe\b[^>]*>([\s\S]*?)<\/iframe>/gi, '');
                    return cleanedCode;
                } catch (error) {
                    return `<!-- Unable to retrieve frame content. Error: ${error} -->`;
                }
            }),
        );

        const fullSourceCode = framesSourceCode.join('\n<!-- ========== FRAME SEPARATOR ========== -->\n');
        return base64 ? Buffer.from(fullSourceCode).toString('base64') : fullSourceCode;
    }

    // SCREENSHOT

    /**
     * @inheritdoc
     */
    async screenshot(): Promise<Screenshot> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        const data = await this.page.screenshot({ type: 'png' });
        const viewport = this.page.viewportSize();
        return {
            data: data.toString('base64'),
            width: viewport?.width || AbstractDriver.VIEWPORT_WIDTH,
            height: viewport?.height || AbstractDriver.VIEWPORT_HEIGHT,
        };
    }

    /**
     * @inheritdoc
     */
    async downloadFile(url: string): Promise<string> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }

        // Guard against SSRF: reject links resolving to internal/private/non-HTTPS targets
        await utils.assertPublicHttpsUrl(url);

        // Get downloaded files and remove all files in the download folder
        await this.getDownloadedFiles(true);

        // Navigate to the page
        await this.page.evaluate((url) => {
            location.href = url;
        }, url);

        // Wait for file to download
        return await this.waitForFileToDownload({ raiseException: true, clean: true });
    }

    /**
     * @inheritdoc
     */
    async waitForFileToDownload({
        raiseException,
        clean,
    }: {
        raiseException: boolean;
        clean: boolean;
    }): Promise<string> {
        // Wait for file to download
        return await this.waitFor(async (driver) => {
            const files = await this.getDownloadedFiles(clean);
            return files && files.length > 0 ? files[0] : null;
        }, `No file downloaded after ${AbstractDriver.DEFAULT_TIMEOUT}ms`,
        raiseException,
        AbstractDriver.DEFAULT_DOWNLOAD_TIMEOUT);
    }

    // CAPTCHAS

    /**
     * @inheritdoc
     */
    async waitForCloudflareTurnstile(): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        // Wait for Cloudflare turnstile value to be present
        await this.getElement({
            selector: "input[name='cf-turnstile-response'][value]",
            info: 'Cloudflare turnstile response input with value',
        }, {
            raiseException: false,
        });
    }

    /**
     * @inheritdoc
     */
    async waitForDatadomeCaptcha(): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.waitFor(async (driver) => {
            const iframe = await driver.page.$("iframe[title='DataDome Device Check']").catch(() => null);
            return iframe ? null : 'Navigation succeeded';
        },
        'Datadome captcha did not succeed', true, 15000);
    }

    // COOKIES

    /**
     * @inheritdoc
     */
    async getCookies(namesToGet: string[] | undefined): Promise<any> {
        // If namesToGet is undefined, return empty array
        if (namesToGet === undefined) {
            return [];
        }

        // If context is undefined
        if (!this.context) {
            return [];
        }

        return (await this.context.cookies())
            .filter(cookie => namesToGet.length === 0 || namesToGet.some(name => cookie.name.includes(name)));
    }

    /**
     * @inheritdoc
     */
    async setCookies(cookies: any): Promise<void> {
        if (cookies && this.context) {
            // Convert cookies to Playwright format
            const playwrightCookies = cookies.map((cookie: any) => ({
                name: cookie.name,
                value: cookie.value,
                domain: cookie.domain,
                path: cookie.path,
                expires: cookie.expires,
                httpOnly: cookie.httpOnly,
                secure: cookie.secure,
                sameSite: cookie.sameSite,
            }));
            await this.context.addCookies(playwrightCookies);
        }
    }

    // LOCAL STORAGE

    /**
     * @inheritdoc
     */
    async getLocalStorage(keysToGet: string[] | undefined): Promise<any> {
        // If keysToGet is undefined, return empty object
        if (keysToGet === undefined) {
            return {};
        }

        if (this.page === null) {
            return {};
        }

        return await this.page.evaluate((keysToGet: string[]) => {
            const localStorage: { [key: string]: string } = {};
            for (const [key, value] of Object.entries(window.localStorage)) {
                // If keysToGet is empty, return all localStorage
                if (keysToGet.length === 0) {
                    localStorage[key] = value;
                }
                // If only specific keys are needed
                else {
                    for (const keyToGet of keysToGet) {
                        // Get only specific key
                        if (key.includes(keyToGet)) {
                            localStorage[key] = value;
                        }
                    }
                }
            }
            return localStorage;
        }, keysToGet);
    }

    /**
     * @inheritdoc
     */
    async setLocalStorage(data: any): Promise<void> {
        if (data && this.context) {
            await this.context.addInitScript((data) => {
                for (const [key, value] of Object.entries(data)) {
                    window.localStorage.setItem(key, String(value));
                }
            }, data);
        }
    }
}
