import { startStandalone } from "./standalone.js";

/**
 * The standalone page's entry (HLD-D 9.2): starts the webapp from `window.unfurlFoundry`, which the deployment serving the
 * webapp beside Foundry supplies at the page's base path. Without it, or with a refused configuration, the page says why
 * and starts nothing. The router's base is the one the page was built for, the same base `index.html` loads the
 * configuration from (LLD 9.4).
 */
const element = document.getElementById("foundry-root");
if (!element) throw new Error("The standalone page has no #foundry-root element");
startStandalone(element, (window as Window & { unfurlFoundry?: unknown }).unfurlFoundry, import.meta.env.BASE_URL);
