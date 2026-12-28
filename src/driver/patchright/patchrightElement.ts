import { ElementHandle } from 'patchright';
import { ElementNotFoundError } from '../../error';
import * as utils from '../../utils';
import { AbstractElement, Selector } from '../abstractElement';
import { PatchrightDriver } from './patchrightDriver';
import { Param } from '../../model/secret';

export class PatchrightElement extends AbstractElement<PatchrightDriver> {

    element: ElementHandle;

    /**
     * Constructs a new instance of the PatchrightElement class.
     * @param element The ElementHandle associated with this element.
     * @param driver The PatchrightDriver instance associated with this element.
     */
    constructor(element: ElementHandle, driver: PatchrightDriver) {
        super(driver);
        this.element = element;
    }

    /**
     * @inheritdoc
     */
    async getElement(selector: Selector, options?: { raiseException?: true }): Promise<PatchrightElement>;
    async getElement(selector: Selector, options: { raiseException: false }): Promise<PatchrightElement | null>;
    async getElement(selector: Selector, {
        raiseException = true,
    } = {}): Promise<PatchrightElement | null> {
        const elementHandle = await this.element.$(selector.selector);
        // If element not found and must raise exception
        if (!elementHandle && raiseException) {
            const error = new ElementNotFoundError(this.driver.collector, selector, {
                cause: `No element matching selector "${selector.selector}"`,
            });
            error.url = this.driver.url();
            error.source_code = await this.driver.sourceCode(true, true);
            error.screenshot = await this.driver.screenshot();
            throw error;
        }
        return elementHandle ? new PatchrightElement(elementHandle, this.driver) : null;
    }

    /**
     * @inheritdoc
     */
    async textContent(_default: string): Promise<string> {
        return await this.element.evaluate(el => (el as Element).textContent) || _default;
    }

    /**
     * @inheritdoc
     */
    async leftClick(options: {
        timeout?: number,
        delay?: number,
        navigation?: boolean,
        mouseHover?: boolean | string,
        download?: boolean,
    } = {}): Promise<void> {
        const {
            timeout = PatchrightDriver.DEFAULT_TIMEOUT,
            delay = PatchrightDriver.DEFAULT_DELAY,
            navigation = true,
            mouseHover = false,
            download = false,
        } = options;

        await this.element.scrollIntoViewIfNeeded();
        if (mouseHover) {
            if (typeof mouseHover === 'string') {
                const hoverElement = await this.getElement({
                    selector: mouseHover,
                    info: 'mouse hover element',
                });
                await hoverElement.element.hover();
            }
            else {
                await this.element.hover();
            }
            await utils.delay(delay);
        }
        await this.element.click();
        if(download) {
            await this.driver.waitForFileToDownload({ raiseException: false, clean: false });
        }
        else {
            await utils.delay(delay);
            if(navigation === true) {
                await this.driver.waitForNavigation({timeout});
            }
        }
    }

    /**
     * @inheritdoc
     */
    async middleClick(options: {
        useFallbackMethod?: boolean,
        timeout?: number,
        delay?: number,
        mouseHover?: boolean | string,
    } = {}): Promise<boolean> {
        let {
            useFallbackMethod = false,
            timeout = PatchrightDriver.DEFAULT_TIMEOUT,
            delay = PatchrightDriver.DEFAULT_TIMEOUT,
            mouseHover = false,
        } = options;

        // If does not open in a new page by default
        if(!useFallbackMethod) {
            // Get number of opened pages before middle click
            const numberOfPagesBefore = await this.driver.numberOfPages();
            // Get number of downloaded files before middle click
            const numberOfFilesBefore = (await this.driver.getDownloadedFiles(false)).length;
            // Scroll the element into view before performing the middle click
            await this.element.scrollIntoViewIfNeeded();
            if (mouseHover) {
                if (typeof mouseHover === 'string') {
                    const hoverElement = await this.getElement({
                        selector: mouseHover,
                        info: 'mouse hover element',
                    });
                    await hoverElement.element.hover();
                }
                else {
                    await this.element.hover();
                }
                await utils.delay(delay);
            }
            // Perform middle click
            await this.element.click({ button: 'middle' });
            // Wait for the new tab to open or file to download
            await utils.delay(delay);
            // Get number of opened pages after middle click
            const numberOfPagesAfter = await this.driver.numberOfPages();
            // Get number of downloaded files after middle click
            const numberOfFilesAfter = (await this.driver.getDownloadedFiles(false)).length;
            // If no new page opened and no new file downloaded, set useFallbackMethod to true
            useFallbackMethod = numberOfPagesAfter === numberOfPagesBefore && numberOfFilesAfter === numberOfFilesBefore;
        }

        // If the middle click did not open a new page, use the fallback method
        if(useFallbackMethod) {
            // Get current URL before opening a new page
            const currentUrl = this.driver.url();
            // Open a new page with the current URL
            await this.driver.newPage(currentUrl);
            // Get new element
            const newElement = await this.driver.getElement({
                selector: await this.cssSelector(),
                info: 'new element after opening new page',
            }, {
                raiseException: true,
                timeout: timeout
            }) as PatchrightElement;
            // Scroll the element into view before performing the left click
            await newElement.element.scrollIntoViewIfNeeded();
            // Hover the mouse over the element if required
            if (mouseHover) {
                if (typeof mouseHover === 'string') {
                    const hoverElement = await newElement.getElement({
                        selector: mouseHover,
                        info: 'mouse hover element',
                    });
                    await hoverElement.element.hover();
                }
                else {
                    await newElement.element.hover();
                }
                await utils.delay(delay);
            }
            // Perform the left click on the element
            await newElement.leftClick({
                timeout: timeout,
            });
            // Wait for any potential navigation or actions to complete
            await utils.delay(delay);
        }
        return useFallbackMethod;
    }

    /**
     * @inheritdoc
     */
    async inputText(text: string | Param, options: {
        tries?: number,
        timeout?: number,
        delay?: number,
        typeDelay?: number,
        navigation?: boolean,
        mouseHover?: boolean,
    } = {}): Promise<void> {
        let {
            tries = 5,
            timeout = PatchrightDriver.DEFAULT_TIMEOUT,
            delay = PatchrightDriver.DEFAULT_DELAY,
            navigation = false,
            mouseHover = false,
            typeDelay = PatchrightDriver.DEFAULT_TYPE_DELAY,
        } = options;
        const rawText = typeof text === 'string' ? text : text.value;

        if (mouseHover) {
            await this.element.hover();
            await utils.delay(delay);
        }
        await this.element.scrollIntoViewIfNeeded();

        // Get the page from the element's frame to access the keyboard
        const frame = await this.element.ownerFrame();
        if (!frame) {
            throw new Error('Could not get owner frame for element');
        }
        const page = frame.page();

        if (tries > 1) {
            let currentValue = null;
            while (currentValue !== rawText && tries > 0) {
                await this.element.click({ clickCount: 3 });     // Select all text
                await page.keyboard.type(rawText, { delay: typeDelay }); // Replace
                await utils.delay(PatchrightDriver.DEFAULT_DELAY_BETWEEN_RETRIES);
                currentValue = await this.element.evaluate((el: any) => el.value);
                tries--;
            }
        }
        else {
            await this.element.click({ clickCount: 3 });         // Select all text
            await page.keyboard.type(rawText, { delay: typeDelay }); // Replace
        }
        await utils.delay(delay);
        if(navigation === true) {
            await this.driver.waitForNavigation({timeout});
        }
    }

    /**
     * @inheritdoc
     */
    async dropdownSelect(value: string, options: {
        delay?: number,
        mouseHover?: boolean,
    } = {}): Promise<void> {
        const {
            delay = PatchrightDriver.DEFAULT_DELAY,
            mouseHover = false,
        } = options;

        await this.element.scrollIntoViewIfNeeded();
        if (mouseHover) {
            await this.element.hover();
            await utils.delay(delay);
        }
        await this.element.selectOption(value);
        await utils.delay(delay);
    }

    /**
     * @inheritdoc
     */
    async getAttribute(selector: Selector | null, attribute: string): Promise<string> {
        // If selector is null, get the current element itself
        if (!selector) {
            return await this.element.evaluate((element, attr) =>
                (element as Element).getAttribute(attr) ?? (element as any)[attr],
            attribute);
        }
        else {
            const descendant = await this.element.$(selector.selector);
            if (!descendant) {
                return '';
            }
            return await descendant.evaluate((element, attr) =>
                (element as Element).getAttribute(attr) ?? (element as any)[attr],
            attribute);
        }
    }

    /**
     * @inheritdoc
     */
    async innerHTML(): Promise<string> {
        return this.element.evaluate(el => (el as Element).innerHTML);
    }

    /**
     * @inheritdoc
     */
    async cssSelector(): Promise<string> {
        return await this.element.evaluate(element => {
            const el = element as unknown as Element;
            /**
             * Gets the CSS selector of the given element.
             * @param element The element to get the CSS selector for.
             * @returns The CSS selector of the given element.
             */
            function getCssSelector(element: Element): string {
                if (element === document.body) {
                    return 'body';
                }
                let selector = element.tagName.toLowerCase();
                const nameAttr = element.getAttribute('name');
                if (nameAttr) {
                    selector += `[name="${CSS.escape(nameAttr)}"]`;
                }
                const typeAttr = element.getAttribute('type');
                if (typeAttr) {
                    selector += `[type="${CSS.escape(typeAttr)}"]`;
                }
                let sibling: Element | null = element;
                let nth = 1;
                while ((sibling = sibling.previousElementSibling)) {
                    if (sibling.tagName === element.tagName) {nth++;}
                }
                selector += `:nth-of-type(${nth})`;

                // If parent is null and root node is not document, it means we are in a shadow DOM and we need to get the selector of the parent element in the main DOM
                if (element.parentElement === null && element.getRootNode() !== document) {
                    console.log('We are in a shadow DOM');
                    return `${getCssSelector((element.getRootNode() as ShadowRoot).host as Element)} >>>> ${selector}`;
                }
                return `${getCssSelector(element.parentElement!)} > ${selector}`;
            }
            return getCssSelector(el);
        });
    }

    /**
     * @inheritdoc
     */
    async tagName(): Promise<string> {
        return await this.element.evaluate(el => (el as Element).tagName.toLowerCase());
    }

    /**
     * @inheritdoc
     */
    async isClickable(): Promise<boolean> {
        const [isVisible, isDisabled] = await Promise.all([
            this.element.isVisible(),
            this.element.evaluate((element) => (element as Element).getAttribute('disabled') !== null),
        ]);
        return isVisible && !isDisabled;
    }
}
