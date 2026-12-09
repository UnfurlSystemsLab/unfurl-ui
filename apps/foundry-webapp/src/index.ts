/**
 * The Foundry Configurator and Console webapp (LLD-foundry-configurator-and-console): the single-spa lifecycle for hosted
 * mode, the standalone bootstrap, the manifest, and the screens for tests and composition.
 */
export { bootstrap, mount, unmount, type FoundryMountProps } from "./lifecycle.js";
export { resolveStandaloneConfig, standaloneClient, startStandalone, stopStandalone, type FoundryStandaloneConfig, type StandaloneResolution } from "./standalone.js";
export { foundryWebappManifest } from "./manifest.js";
export { FoundryApp, FoundryBoundary, FoundryRoutes } from "./FoundryApp.js";
export type { FoundrySession } from "./FoundryContext.js";
