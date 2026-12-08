import { CDPSession, ElementHandle, Frame, KeyInput, Page } from 'rebrowser-puppeteer-core';
import { ElementNotFoundError, LoggableError } from '../../error';
import { Proxy } from '../../proxy/abstractProxy';
import * as utils from '../../utils';
import { WebCollector } from '../../collectors/webCollector';
import { BrowserFactory } from '../browser/browserFactory';
import { AbstractDriver, Screenshot, ScrollPageDirection } from '../abstractDriver';
import { PuppeteerElement } from './puppeteerElement';
import { AbstractBrowser } from '../browser/abstractBrowser';
import { Selector } from '../abstractElement';
import { Param } from '../../model/secret';
import { buildPageWithCursor, PageWithCursor } from './pageController';

export class PuppeteerDriver extends AbstractDriver<PuppeteerElement> {

    browser: AbstractBrowser | null;
    page: PageWithCursor | null;
    screencastCdp: CDPSession | null;

    /**
     * Constructor for PuppeteerDriver.
     * @param collector The web collector instance associated with this driver.
     */
    constructor(collector: WebCollector) {
        super(collector);
        this.browser = null;
        this.page = null;
        this.screencastCdp = null;
    }

    /**
     * @inheritdoc
     */
    async open(locale: string, proxy: Proxy | null = null) {
        // Open browser and page
        const { browser, page } = await BrowserFactory.connect(this.collector.config.remoteBrowser || false, locale, proxy);
        this.browser = browser;
        this.page = page;
        this.proxy = proxy;

        // Disable cache to always get fresh DOM content
        await page.setCacheEnabled(false);

        // If must block images
        if (this.collector.config.loadImages === false) {
            await this.page.setRequestInterception(true);
            this.page.on('request', (request) => {
                if (!request.isInterceptResolutionHandled()) {
                    if (request.resourceType() === 'image' && this.collector.config.loadImages === false && !request.url().includes('cloudflare.com')) {
                        request.abort('aborted', 0);
                    } else {
                        request.continue(request.continueRequestOverrides(), 0);
                    }
                }
            });
        }

        // Clear download folder
        await this.browser?.getDownloadedFiles(true);

        // Listen for new page and update page
        this.browser.puppeteerBrowser.on('targetcreated', async (target) => {
            const newPage = await target.page();
            if (newPage && this.page !== newPage) {
                // If a screencast is running, stop it on the current page
                const isScreencasting = this.screencastCdp !== null;
                if (isScreencasting) {
                    await this.stopScreenCast();
                }
                this.page = buildPageWithCursor(newPage);
                await this.page.bringToFront();
                // Disable cache on new page
                await this.page.setCacheEnabled(false);
                // Resume the screencast on the new page
                if (isScreencasting) {
                    await this.startScreenCast();
                }
            }
        });

        // Listen for closed page and update page
        this.browser.puppeteerBrowser.on('targetdestroyed', async (target) => {
            const closedPage = await target.page();
            if (closedPage && this.page === closedPage) {
                // If a screencast is running, stop it on the closed page
                const isScreencasting = this.screencastCdp !== null;
                if (isScreencasting) {
                    await this.stopScreenCast();
                }
                // Get all open pages that are not closed
                const pages = (await this.pages())
                    .filter(page => !page.isClosed());
                // If there are any open pages, switch to the last one, else set page to null
                if(pages.length > 0) {
                    this.page = buildPageWithCursor(pages[pages.length - 1]);
                }
                else {
                    this.page = null;
                }
                // Resume the screencast on the previous page
                if (isScreencasting && this.page) {
                    await this.startScreenCast();
                }
            }
        });
    }

    /**
     * @inheritdoc
     */
    async resize(width: number, height: number, deviceScaleFactor: number = 1): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.page.setViewport({ width, height, deviceScaleFactor });
        // Send screenshot after resizing the viewport
        const screenshot = await this.screenshot();
        this.emit('screenshot', screenshot.data, screenshot.width, screenshot.height);
    }

    // SCREENCAST

    /**
     * @inheritdoc
     */
    async startScreenCast(): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        // Stop any existing screencast before starting a new one
        await this.stopScreenCast();

        // Create CDP session on the current page
        try {
            const page = this.page;
            const cdp = await page.createCDPSession();
            await cdp.send('Page.enable');
            let capturePending = false;
            let previousFrameData: string | undefined;
            let previousViewportKey: string | undefined;

            // Listen for screencast frames and emit them as 'screenshot' events
            cdp.on('Page.screencastFrame', async ({ data, sessionId }) => {
                const viewport = page.viewport();
                const viewportKey = `${viewport?.width}:${viewport?.height}:${viewport?.deviceScaleFactor || 1}`;
                // If screenshot capture is pending or the frame is identical to the previous one, acknowledge and skip it
                if (capturePending || (data === previousFrameData && viewportKey === previousViewportKey)) {
                    await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
                    return;
                }
                capturePending = true;
                previousFrameData = data;
                previousViewportKey = viewportKey;
                try {
                    // Screencast deviceScaleFactor is always 1, so we need to take a screenshot if the deviceScaleFactor is not 1
                    if ((viewport?.deviceScaleFactor || 1) !== 1) {
                        data = await page.screenshot({ encoding: 'base64', type: 'png' });
                    }
                    this.emit('screenshot', data,
                        viewport?.width || AbstractDriver.VIEWPORT_WIDTH,
                        viewport?.height || AbstractDriver.VIEWPORT_HEIGHT);
                } catch (err) {
                    // Ignore screenshot errors
                } finally {
                    capturePending = false;
                    await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
                }
            });

            // Start screencast
            await cdp.send('Page.startScreencast', {
                format: 'png',          // png = smaller than jpeg for web screenshots
                quality: 100,           // 0–100
                everyNthFrame: 1,       // increase to reduce FPS
            });

            this.screencastCdp = cdp;
        } catch (err) {
            console.error('Remote target is gone, unable to start screencast');
            await this.stopScreenCast();
            // Notify listeners (e.g. the interactive session) that the screencast could not be started
            this.emit('screencast_error', err);
        }
    }

    /**
     * @inheritdoc
     */
    async stopScreenCast(): Promise<void> {
        if (this.screencastCdp) {
            await this.screencastCdp.send('Page.stopScreencast').catch(() => {});
            await this.screencastCdp.detach().catch(() => {});
            this.screencastCdp = null;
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
        await this.browser?.close();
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
    private async pages(): Promise<Page[]> {
        if (this.browser === null) {
            throw new Error('Browser is not initialized.');
        }
        return await this.browser.puppeteerBrowser.pages();
    }

    /**
     * @inheritdoc
     */
    async numberOfPages(): Promise<number> {
        return (await this.pages()).length;
    }

    /**
     * @inheritdoc
     */
    async closePage(): Promise<void> {
        // Close curretn page
        await this.page?.close();
    }

    /**
     * @inheritdoc
     */
    async closeExtraPages(): Promise<void> {
        // Get all pages
        const pages = await this.pages();
        // Remove the first page
        pages.shift();
        // Close all other pages
        pages.forEach(async page => {
            await page.close();
        });
    }

    /**
     * @inheritdoc
     */
    async goBack(): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        try {
            // Navigate to previous page
            await this.page.goBack({ waitUntil: 'networkidle0', timeout: AbstractDriver.DEFAULT_NAVIGATION_TIMEOUT });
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
                // Navigate to the page and wait for navigation
                await this.page.goto(url, {waitUntil: 'networkidle0', timeout});
            } else {
                // Navigate to the page without waiting for navigation
                await this.page.goto(url, {waitUntil: 'domcontentloaded', timeout});
            }
        } catch (error) {
            console.warn(`Failed to navigate to ${url}, navigation timeout`);
        }

        // Wait for a rendering opportunity after navigation.
        const rendered = await this.page.waitForFunction(() => new Promise<boolean>(resolve => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
        }), { timeout });
        await rendered.dispose();

        // Raise error if URL does not start with http
        if (!this.url().startsWith('http')) {
            throw new Error(`Invalid URL: ${url}`);
        }
    }

    /**
     * @inheritdoc
     */
    async newPage(url: string): Promise<void> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        // Create new page
        await this.page.browser().newPage();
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
            await this.page.waitForNavigation({waitUntil: 'networkidle0', timeout});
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
    } = {}): Promise<PuppeteerElement | null> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        // Wait for first element matching selector in any frame, null if all timed out
        const element = await Promise.any(
            this.page.frames().map(frame =>
                frame.waitForSelector(selector.selector, { timeout }),
            ),
        ).catch(() => null);

        if (element === null && raiseException) {
            const error = new ElementNotFoundError(this.collector, selector, {
                cause: `No element matching selector "${selector.selector}"`,
            });
            error.url = this.url();
            error.source_code = await this.sourceCode(true, true);
            error.screenshot = await this.screenshot();
            throw error;
        }

        return element ? new PuppeteerElement(element, this) : null;
    }

    /**
     * @inheritdoc
     */
    async getElementCoordinates(x: number, y: number): Promise<PuppeteerElement | null> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }

        let context: Page | Frame = this.page;

        // Descend into nested iframes until the deepest element at (x, y) is found
        let result: PuppeteerElement | null = null;
        let done = false;
        while (!done) {
            const elementHandle = await context.evaluateHandle((x, y) => {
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
            }, x, y);

            if (!elementHandle) {
                done = true;
                continue;
            }

            // Check if the element is an iframe
            const isIframe = await context.evaluate((el) => {
                return el !== null && el.tagName === 'IFRAME';
            }, elementHandle);

            let descendedIntoFrame = false;
            if (isIframe) {
                const frameElement = await (elementHandle as ElementHandle);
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
                result = new PuppeteerElement(elementHandle as ElementHandle, this);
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
    } = {}): Promise<PuppeteerElement[]> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.getElement(selector, { raiseException, timeout });
        return (await this.page.$$(selector.selector)).map(element => new PuppeteerElement(element, this));
    }

    /**
     * @inheritdoc
     */
    async getAttribute(selector: Selector, attributeName, {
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
        return await element.element.evaluate((el, attr) => el.getAttribute(attr) ?? el[attr], attributeName);
    }

    /**
     * @inheritdoc
     */
    async getAttributes(selector: Selector, attributeName, {
        raiseException = true,
        timeout = AbstractDriver.DEFAULT_TIMEOUT,
    } = {}): Promise<string[]> {
        if (this.page === null) {
            throw new Error('Page is not initialized.');
        }
        await this.getElement(selector, { raiseException, timeout });
        return await this.page.$$eval(selector.selector, (elements, attr) => {
            return elements.map(element => element.getAttribute(attr) ?? element[attr]);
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
    } = {}): Promise<PuppeteerElement | null> {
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
    } = {}): Promise<PuppeteerElement | null> {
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
    } = {}): Promise<PuppeteerElement | null> {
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
        if (x < 1 && y < 1) {
            const viewport = this.page?.viewport();
            x = Math.floor(x * (viewport?.width || AbstractDriver.VIEWPORT_WIDTH));
            y = Math.floor(y * (viewport?.height || AbstractDriver.VIEWPORT_HEIGHT));
        }
        if(mouseHover) {
            await this.page?.mouse.move(x, y);
            await utils.delay(delay);
        }
        await this.page?.mouse.click(x, y);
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
        await this.page?.keyboard.press(key as KeyInput);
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
                    let current: globalThis.Element | null = target;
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
            await this.page.mouse.wheel({ deltaY });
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
        await this.page?.keyboard.type(text, { delay: typeDelay });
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
        const files = await this.browser?.getDownloadedFiles(clean);
        return files || [];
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

        let frames;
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
        const data = await this.page.screenshot({encoding: 'base64'});
        const viewport = this.page?.viewport();
        return {
            data,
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
        await this.browser?.getDownloadedFiles(true);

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
            const files = await this.browser?.getDownloadedFiles(clean);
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
        // If namesToGet is undefined, return empty object
        if (namesToGet === undefined) {
            return [];
        }

        // If browser is undefined
        if (!this.browser) {
            return [];
        }

        return (await this.browser.puppeteerBrowser.cookies())
            .filter(cookie => namesToGet.length === 0 || namesToGet.some(name => cookie.name.includes(name)));
    }

    /**
     * @inheritdoc
     */
    async setCookies(cookies: any): Promise<void> {
        if (cookies) {
            await this.browser?.puppeteerBrowser.setCookie(...cookies);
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

        return await this.page?.evaluate((keysToGet: string[]) => {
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
        if (data) {
            await this.page?.evaluateOnNewDocument((data) => {
                for (const [key, value] of Object.entries(data)) {
                    window.localStorage.setItem(key, String(value));
                }
            }, data);
        }
    }
}
