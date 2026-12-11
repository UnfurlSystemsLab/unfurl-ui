/**
 * The webapp's routes (LLD 3 and 9.1), relative to its base path: one place builds each link so references and run ids are
 * always URL-encoded the same way.
 */

/** The Configurator's first screen. */
export const CONFIGURATOR_PATH = "/configurator";

/** An agent version's phase graph (`ref` is an exact id@version). */
export function agentPath(ref: string): string {
  return `/configurator/agents/${encodeURIComponent(ref)}`;
}

/** One phase's loop of an agent version. */
export function phasePath(ref: string, phaseId: string): string {
  return `${agentPath(ref)}/phases/${encodeURIComponent(phaseId)}`;
}

/** A composition version's canvas. */
export function compositionPath(ref: string): string {
  return `/configurator/compositions/${encodeURIComponent(ref)}`;
}

/** A run in the Console. */
export function runPath(kind: "agent" | "composition", runId: string): string {
  return `/console/runs/${kind === "agent" ? "agents" : "compositions"}/${encodeURIComponent(runId)}`;
}

/** The editor of a new agent (LLD 10.1). */
export const NEW_AGENT_PATH = "/configurator/agents/new";

/** The editor of a draft derived from an agent version (LLD 10.1). */
export function editAgentPath(ref: string): string {
  return `${agentPath(ref)}/edit`;
}

/** The editor of a new composition of a pattern (LLD 11.1). */
export function newCompositionPath(pattern: string): string {
  return `/configurator/compositions/new?pattern=${encodeURIComponent(pattern)}`;
}

/** The Console's waits screen (LLD 13.4). */
export const WAITS_PATH = "/console/waits";

/** The editor of a draft derived from a composition version (LLD 11.1). */
export function editCompositionPath(ref: string): string {
  return `${compositionPath(ref)}/edit`;
}
