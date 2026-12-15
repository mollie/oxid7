/**
 * Mollie express component (Apple Pay, Google Pay and PayPal buttons) on the basket, mini basket, login and product
 * details page
 *
 * Flow: createSession (shop) -> Mollie.Checkout(clientAccessToken) -> express component mounted into each container
 * -> submit event -> validateSubmit (shop) -> payment in the wallet -> Mollie redirects to the shop
 * While the express checkout is running, the normal action buttons of the page are disabled (lock/unlock)
 */
(function () {
    if (window.mollieExpressInit) { // file can be loaded again when a widget is reloaded
        window.mollieExpressInit();
        return;
    }

    var MOLLIE_JS_URL = 'https://js.mollie.com/v2/mollie.js';
    var WALLETS = ['applepay', 'googlepay', 'paypal'];
    var STACKED_BUTTONS_MAX_WIDTH = 361; // Mollie shows the buttons side by side when they can be wider
    var BUTTON_SPACE = 4; // space Mollie leaves around the buttons in its iframe
    var MAX_BUTTON_SCALE = 1.1; // the buttons (48px) get higher when they are scaled up
    var SUBMIT_BLOCKS_REFRESH_MS = 5 * 60 * 1000;
    var DETAILS_CHANGE_DELAY_MS = 600;

    var DISABLED_ATTRIBUTE = 'data-mollie-express-disabled';
    var LOCK_CHECK_INTERVAL_MS = 500;
    var LOCK_MIN_MS = 1500; // time for the wallet to open its dialog or popup after the click

    var mollieJsPromise = null;
    var groupCounter = 0;

    /**
     * Mollie shows the wallet dialog (i.e. the QR code of Apple Pay) by switching the iframe of the buttons to
     * position: fixed. The buttons may be scaled up with a transform (see fitButtons), but a transformed element is the
     * frame of fixed elements in it, so the dialog would only cover a scaled area next to the buttons.
     * The container gets a class while the iframe is fixed, the scaling is removed for this time.
     *
     * @param {HTMLElement} container
     * @param {HTMLElement} target element the component is mounted into
     * @param {Function} onOpen called when the wallet dialog was opened
     * @param {Function} onClose called when the wallet dialog was closed
     */
    function watchFullScreen(container, target, onOpen, onClose) {
        var iframe = target.querySelector('iframe');
        if (iframe === null || typeof MutationObserver === 'undefined') {
            return;
        }

        var isFullScreen = false;
        var update = function () {
            var wasFullScreen = isFullScreen;
            isFullScreen = window.getComputedStyle(iframe).position === 'fixed';
            container.classList.toggle('mollie-express-fullscreen', isFullScreen);
            if (wasFullScreen === false && isFullScreen === true) {
                onOpen();
            }
            if (wasFullScreen === true && isFullScreen === false) {
                onClose();
            }
        };
        new MutationObserver(update).observe(iframe, {attributes: true, attributeFilter: ['class', 'style']});
        update();
    }

    /**
     * Shows the buttons with the width of the container, like the buttons of the theme
     * Mollie shows the buttons below each other only up to a width of 361px. In a slightly wider container (i.e. the
     * basket summary and the product details of the Apex theme on the desktop) the iframe keeps this width and is
     * scaled up. In a wider container (i.e. on a phone) the buttons are shown side by side instead, scaling them up
     * would make them too high. The scaling does not change the layout, so the space below is added as margin.
     *
     * @param {HTMLElement} container
     * @param {HTMLElement} target element the component is mounted into
     */
    function fitButtons(container, target) {
        var iframe = target.querySelector('iframe');
        if (iframe === null) {
            return;
        }

        var width = container.clientWidth;
        if (width === 0) {
            return; // hidden, i.e. the closed mini basket
        }
        var scale = 1;
        if (width > STACKED_BUTTONS_MAX_WIDTH && width <= STACKED_BUTTONS_MAX_WIDTH * MAX_BUTTON_SCALE) {
            scale = width / STACKED_BUTTONS_MAX_WIDTH;
            width = STACKED_BUTTONS_MAX_WIDTH;
        }
        target.style.width = (width + 2 * BUTTON_SPACE) + 'px';
        target.style.marginLeft = (-BUTTON_SPACE * scale) + 'px';
        target.style.marginTop = (-BUTTON_SPACE * scale) + 'px';
        target.style.transform = scale === 1 ? '' : 'scale(' + scale + ')';
        target.style.marginBottom = (iframe.offsetHeight * (scale - 1) - BUTTON_SPACE * scale) + 'px';
    }

    /**
     * Adapts the buttons to the container when the width of the page or the height of the iframe changes
     *
     * @param {HTMLElement} container
     * @param {HTMLElement} target element the component is mounted into
     */
    function watchSize(container, target) {
        fitButtons(container, target);

        var iframe = target.querySelector('iframe');
        if (iframe === null || typeof ResizeObserver === 'undefined') {
            return;
        }
        var observer = new ResizeObserver(function () {
            fitButtons(container, target);
        });
        observer.observe(container);
        observer.observe(iframe);
    }

    /**
     * Loads mollie.js v2 once
     *
     * @return {Promise}
     */
    function loadMollieJs() {
        if (typeof window.Mollie !== 'undefined') {
            return Promise.resolve();
        }
        if (mollieJsPromise === null) {
            mollieJsPromise = new Promise(function (resolve, reject) {
                var script = document.createElement('script');
                script.src = MOLLIE_JS_URL;
                script.onload = resolve;
                script.onerror = function () {
                    mollieJsPromise = null;
                    reject(new Error('mollie.js could not be loaded'));
                };
                document.head.appendChild(script);
            });
        }
        return mollieJsPromise;
    }

    /**
     * Sends a POST request to the express controller of the shop
     *
     * @param {string} shopUrl
     * @param {URLSearchParams} params
     * @return {Promise<Object>}
     */
    function sendRequest(shopUrl, params) {
        return fetch(shopUrl + 'index.php', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {'Content-Type': 'application/x-www-form-urlencoded'},
            body: params.toString()
        }).then(function (response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            return response.json();
        });
    }

    /**
     * All containers of one page type (i.e. basket top and bottom) share one session and one checkout
     *
     * @param {string} page basket|minibasket|login|details
     * @param {HTMLElement[]} containers
     * @constructor
     */
    /**
     * Links (i.e. in the mini basket) can not be disabled, they get the class "disabled" of Bootstrap instead
     * (no pointer events) and are removed from the tab order.
     *
     * @param {HTMLElement} button
     */
    function disableButton(button) {
        if (button.tagName === 'A') {
            if (button.classList.contains('disabled')) {
                return;
            }
            button.classList.add('disabled');
            button.setAttribute('aria-disabled', 'true');
            button.setAttribute('tabindex', '-1');
        } else {
            if (button.disabled) {
                return;
            }
            button.disabled = true;
        }
        button.setAttribute(DISABLED_ATTRIBUTE, '1');
    }

    /**
     * Enables a button again that was disabled by disableButton.
     *
     * @param {HTMLElement} button
     */
    function enableButton(button) {
        if (!button.hasAttribute(DISABLED_ATTRIBUTE)) {
            return;
        }
        if (button.tagName === 'A') {
            button.classList.remove('disabled');
            button.removeAttribute('aria-disabled');
            button.removeAttribute('tabindex');
        } else {
            button.disabled = false;
        }
        button.removeAttribute(DISABLED_ATTRIBUTE);
    }

    function ExpressGroup(page, containers) {
        this.page = page;
        this.containers = containers;
        this.shopUrl = containers[0].getAttribute('data-shop-url');
        this.stoken = containers[0].getAttribute('data-stoken') || ''; // createSession returns a new one if the session was started with it
        this.form = page === 'details' ? containers[0].closest('form') : null;
        this.checkout = null;
        this.components = [];
        this.expressSessionId = null;
        this.productParams = '';
        this.submittedAt = 0;
        this.refreshTimer = null;
        this.changeTimer = null;
        this.startCounter = 0; // only the response of the last start is mounted
        this.submitHandler = this.onSubmit.bind(this);
        this.isDialogOpen = false;
        this.lockedAt = 0;
        this.lockInterval = null;
    }

    /**
     * Disables the normal action buttons of the page ("Add to cart" / "Continue to the next step") while an express
     * checkout is running, so the basket can not be changed or the normal checkout started at the same time.
     * Only buttons that were enabled are disabled, so they are enabled again with unlock.
     * While locked, it is checked regularly if the express checkout is still running (see unlockIfIdle).
     */
    ExpressGroup.prototype.lock = function () {
        var self = this;
        this.lockedAt = Date.now();
        if (this.lockInterval === null) {
            this.lockInterval = setInterval(function () {
                self.unlockIfIdle();
            }, LOCK_CHECK_INTERVAL_MS);
        }

        this.getNormalButtons().forEach(disableButton);
    };

    ExpressGroup.prototype.unlock = function () {
        clearInterval(this.lockInterval);
        this.lockInterval = null;
        this.getNormalButtons().forEach(enableButton);
    };

    /**
     * Normal action buttons of the page, disabled while an express checkout is running:
     * - details page: "Add to cart" (#toBasket)
     * - basket: the button to the next checkout step, found by the form with cl=user (APEX has no class on it)
     * - login page: the buttons of the options "Purchase without registration" and "Open account" (forms with cl=user)
     *   and "Login" (also in the header)
     * - mini basket: the links "Checkout" and "Display basket" in the sidebar
     *
     * @return {HTMLElement[]}
     */
    ExpressGroup.prototype.getNormalButtons = function () {
        if (this.page === 'details') {
            return Array.prototype.slice.call(document.querySelectorAll('#toBasket'));
        }
        if (this.page === 'minibasket') {
            return Array.prototype.slice.call(this.containers[0].closest('.modal-body').querySelectorAll('a.btn'));
        }

        var buttons = [];
        var inputs = document.querySelectorAll('form input[name="cl"][value="user"]');
        Array.prototype.forEach.call(inputs, function (input) {
            var formButtons = input.form.querySelectorAll('button[type="submit"]');
            Array.prototype.forEach.call(formButtons, function (button) {
                buttons.push(button);
            });
        });
        if (this.page === 'login') {
            var loginButtons = document.querySelectorAll('form[name="login"] [type="submit"]');
            Array.prototype.forEach.call(loginButtons, function (button) {
                buttons.push(button);
            });
        }
        return buttons;
    };

    /**
     * @return {boolean} true while the customer is redirected to the shop after a confirmed payment
     */
    ExpressGroup.prototype.isPaymentStarted = function () {
        return this.submittedAt !== 0 && Date.now() - this.submittedAt < SUBMIT_BLOCKS_REFRESH_MS;
    };

    /**
     * The buttons are unlocked when the express checkout is not running anymore, without a click of the customer
     * (the focus stays in the iframe of the buttons after the wallet was closed):
     * - the wallet dialog in the page (i.e. QR code of Apple Pay) is closed
     * - no wallet popup (i.e. PayPal) has the focus anymore, the browser window of the shop is active again
     * - no payment was confirmed, the customer is redirected to the shop then (unlocked after SUBMIT_BLOCKS_REFRESH_MS
     *   if the redirect does not happen)
     */
    ExpressGroup.prototype.unlockIfIdle = function () {
        if (this.isDialogOpen === true || this.isPaymentStarted() === true) {
            return;
        }
        if (Date.now() - this.lockedAt < LOCK_MIN_MS || document.hasFocus() === false) {
            return;
        }
        this.unlock();
    };

    /**
     * @return {boolean} true if the focus is in the iframe of one of the express components (a wallet button was clicked)
     */
    ExpressGroup.prototype.hasFocus = function () {
        var element = document.activeElement;
        return element !== null && element.tagName === 'IFRAME' && this.containers.some(function (container) {
            return container.contains(element);
        });
    };

    /**
     * Clicks into the cross-origin iframe of the express buttons can not be observed, but the focus moves into it
     */
    ExpressGroup.prototype.watchFocus = function () {
        var self = this;
        window.addEventListener('blur', function () {
            setTimeout(function () { // activeElement is the iframe only after the blur event
                if (self.checkout !== null && self.hasFocus()) {
                    self.lock();
                }
            }, 0);
        });
        window.addEventListener('pageshow', function (event) {
            if (event.persisted !== true || self.submittedAt === 0) {
                return;
            }
            // back from the wallet or the shop with the back button: the page comes from the browser cache,
            // the express session was used already
            self.submittedAt = 0;
            self.isDialogOpen = false;
            self.unlock();
            self.refresh();
        });
    };

    /**
     * Returns the product parameters of the details form (article, amount, selection lists, persistent params)
     *
     * @return {string}
     */
    ExpressGroup.prototype.getProductParams = function () {
        var params = new URLSearchParams();
        if (this.form === null) {
            return params.toString();
        }

        var formData = new FormData(this.form);
        formData.forEach(function (value, name) {
            if (name === 'aid' || name === 'am' || name.indexOf('sel[') === 0 || name.indexOf('persparam[') === 0) {
                params.append(name, value);
            }
        });
        return params.toString();
    };

    /**
     * @param {string} fnc
     * @return {URLSearchParams}
     */
    ExpressGroup.prototype.getRequestParams = function (fnc) {
        var params = new URLSearchParams(fnc === 'createSession' ? this.productParams : '');
        params.set('cl', 'mollieExpress');
        params.set('fnc', fnc);
        params.set('page', this.page);
        params.set('stoken', this.stoken);
        return params;
    };

    /**
     * Sends createSession. On a first visit the shop session is started with this request, the shop returns its token
     * then and the request is sent again with it.
     *
     * @return {Promise<Object>}
     */
    ExpressGroup.prototype.requestSession = function () {
        var self = this;
        return sendRequest(this.shopUrl, this.getRequestParams('createSession'))
            .then(function (response) {
                if (response && response.retry === true && response.stoken && response.stoken !== self.stoken) {
                    self.stoken = response.stoken;
                    return sendRequest(self.shopUrl, self.getRequestParams('createSession'));
                }
                return response;
            });
    };

    /**
     * @return {boolean}
     */
    ExpressGroup.prototype.isInDocument = function () {
        return this.containers.some(function (container) {
            return document.body.contains(container);
        });
    };

    ExpressGroup.prototype.start = function () {
        var self = this;
        var startNumber = ++this.startCounter;
        this.productParams = this.getProductParams();

        return Promise.all([this.requestSession(), loadMollieJs()])
            .then(function (results) {
                if (startNumber !== self.startCounter) {
                    return; // the selection was changed in the meantime, the session of the new start is mounted
                }
                var response = results[0];
                if (!response || response.success !== true) {
                    self.hide();
                    return;
                }
                self.mount(response);
            })
            .catch(function (error) {
                if (startNumber !== self.startCounter) {
                    return;
                }
                console.warn('Mollie express buttons could not be initialized:', error);
                self.hide();
            });
    };

    /**
     * Mini basket: the session is created when the mini basket is opened the first time, not on every page view.
     * The container itself is hidden until the buttons are mounted, so its parent element is observed.
     */
    ExpressGroup.prototype.startWhenVisible = function () {
        var self = this;
        if (typeof IntersectionObserver === 'undefined') {
            this.start();
            return;
        }

        var observer = new IntersectionObserver(function (entries) {
            var isVisible = entries.some(function (entry) {
                return entry.isIntersecting;
            });
            if (isVisible) {
                observer.disconnect();
                self.start();
            }
        });
        observer.observe(this.containers[0].parentElement);
    };

    /**
     * @param {Object} response of createSession
     */
    ExpressGroup.prototype.mount = function (response) {
        var self = this;
        var buttons = {};
        WALLETS.forEach(function (wallet) {
            buttons[wallet] = {visibility: response.wallets.indexOf(wallet) !== -1 ? 'automatic' : 'hidden'};
        });

        this.expressSessionId = response.id;
        this.stoken = response.stoken;
        this.checkout = window.Mollie.Checkout(response.clientAccessToken, {locale: response.locale});
        this.checkout.on('submit', this.submitHandler);

        this.containers.forEach(function (container) {
            var target = container.querySelector('.mollie-express-buttons');
            target.innerHTML = '';
            try {
                var component = self.checkout.create('express-component', {buttons: buttons});
                self.components.push(component);
                Promise.resolve(component.mount('#' + target.id))
                    .then(function () {
                        container.style.display = '';
                        watchSize(container, target);
                        watchFullScreen(container, target, function () {
                            self.isDialogOpen = true;
                            self.lock();
                        }, function () {
                            self.isDialogOpen = false;
                            self.onDialogClosed();
                        });
                    })
                    .catch(function (error) {
                        console.warn('Mollie express component could not be mounted:', error);
                        container.style.display = 'none';
                    });
            } catch (error) {
                console.warn('Mollie express component could not be created:', error);
                container.style.display = 'none';
            }
        });

        this.scheduleRefresh(response.refreshIn * 1000); // a new session is created before the old one expires
    };

    ExpressGroup.prototype.unmount = function () {
        this.components.forEach(function (component) {
            if (typeof component.unmount === 'function') {
                try {
                    component.unmount();
                } catch (error) {
                    console.warn(error);
                }
            }
        });
        this.components = [];

        if (this.checkout !== null && typeof this.checkout.off === 'function') {
            this.checkout.off('submit', this.submitHandler);
        }
        this.checkout = null;
        this.expressSessionId = null;

        this.containers.forEach(function (container) {
            container.querySelector('.mollie-express-buttons').innerHTML = '';
        });
    };

    ExpressGroup.prototype.hide = function () {
        this.containers.forEach(function (container) {
            container.style.display = 'none';
        });
    };

    ExpressGroup.prototype.refresh = function () {
        clearTimeout(this.refreshTimer);
        this.unmount();
        this.start();
    };

    /**
     * @param {number} delay
     */
    ExpressGroup.prototype.scheduleRefresh = function (delay) {
        var self = this;
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(function () {
            if (!self.isInDocument()) {
                self.unmount();
                return;
            }
            if (self.isPaymentStarted() === true) { // wallet sheet may still be open
                self.scheduleRefresh(SUBMIT_BLOCKS_REFRESH_MS);
                return;
            }
            self.refresh();
        }, delay);
    };

    /**
     * Details page: a new session is needed when amount, selection lists or persistent params change
     */
    ExpressGroup.prototype.watchProductForm = function () {
        var self = this;
        if (this.form === null) {
            return;
        }

        var onChange = function () {
            clearTimeout(self.changeTimer);
            self.changeTimer = setTimeout(function () {
                if (self.getProductParams() !== self.productParams && self.isInDocument()) {
                    self.hideError();
                    self.refresh();
                }
            }, DETAILS_CHANGE_DELAY_MS);
        };
        this.form.addEventListener('change', onChange);
        this.form.addEventListener('input', onChange);
        this.form.addEventListener('click', onChange); // amount buttons of some themes change the value without an event
    };

    /**
     * @param {string} message
     */
    ExpressGroup.prototype.showError = function (message) {
        this.containers.forEach(function (container) {
            var error = container.querySelector('.mollie-express-error');
            error.textContent = message || container.getAttribute('data-error-message');
            error.style.display = '';
        });
    };

    ExpressGroup.prototype.hideError = function () {
        this.containers.forEach(function (container) {
            container.querySelector('.mollie-express-error').style.display = 'none';
        });
    };

    /**
     * Submit event of the express component: the shop checks the basket before the wallet payment starts
     *
     * @param {Object} event
     */
    ExpressGroup.prototype.onSubmit = function (event) {
        var self = this;
        event.defer();
        this.lock();
        this.hideError();

        if (this.form !== null && this.getProductParams() !== this.productParams) { // changed without a change event
            event.reject();
            this.showError(this.containers[0].getAttribute('data-selection-changed-message'));
            this.unlock();
            this.refresh();
            return;
        }

        var params = this.getRequestParams('validateSubmit');
        params.set('id', this.expressSessionId);

        sendRequest(this.shopUrl, params)
            .then(function (response) {
                if (response && response.success === true) {
                    self.submittedAt = Date.now();
                    event.resolve();
                    return;
                }
                event.reject();
                self.showError(response ? response.message : '');
            })
            .catch(function (error) {
                console.warn(error);
                event.reject();
                self.showError('');
            });
    };

    /**
     * The wallet dialog was closed: the articles are checked again and a message is shown if one can not be bought.
     * The wallet only shows that the address can not be delivered then, because Mollie calls the shipping callback
     * before the submit event.
     */
    ExpressGroup.prototype.onDialogClosed = function () {
        var self = this;
        if (this.isPaymentStarted() === true) {
            return; // the payment was started, the customer is redirected to the shop
        }

        var params = this.getRequestParams('validateSubmit');
        params.set('id', this.expressSessionId);

        sendRequest(this.shopUrl, params)
            .then(function (response) {
                if (response && response.success === true) {
                    self.hideError();
                } else if (response && response.message) {
                    self.showError(response.message);
                }
            })
            .catch(function (error) {
                console.warn(error);
            });
    };

    /**
     * Initializes all express containers of the page that are not initialized yet
     */
    window.mollieExpressInit = function () {
        var containersByPage = {};
        var containers = document.querySelectorAll('[data-mollie-express]:not([data-mollie-initialized])');
        Array.prototype.forEach.call(containers, function (container) {
            container.setAttribute('data-mollie-initialized', '1');
            var page = container.getAttribute('data-mollie-express');
            if (!containersByPage[page]) {
                containersByPage[page] = [];
            }
            containersByPage[page].push(container);
        });

        Object.keys(containersByPage).forEach(function (page) {
            containersByPage[page].forEach(function (container) {
                var target = container.querySelector('.mollie-express-buttons');
                groupCounter++;
                target.id = target.id + '_' + groupCounter; // ids have to be unique after a widget reload
            });
            var group = new ExpressGroup(page, containersByPage[page]);
            group.watchProductForm();
            group.watchFocus();
            if (containersByPage[page][0].hasAttribute('data-start-when-visible')) {
                group.startWhenVisible();
            } else {
                group.start();
            }
        });
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', window.mollieExpressInit);
    } else {
        window.mollieExpressInit();
    }
})();
