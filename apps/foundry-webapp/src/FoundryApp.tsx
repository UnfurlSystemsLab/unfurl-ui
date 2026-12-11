import { Component, type ReactNode } from "react";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import { FoundrySessionProvider, useFoundrySession, type FoundrySession } from "./FoundryContext.js";
import { IdentityBanner } from "./parts.js";
import { CONFIGURATOR_PATH } from "./paths.js";
import { AgentRunScreen } from "./screens/AgentRunScreen.js";
import { AgentEditorScreen } from "./screens/AgentEditorScreen.js";
import { AgentScreen } from "./screens/AgentScreen.js";
import { CompositionEditorScreen } from "./screens/CompositionEditorScreen.js";
import { CompositionRunScreen } from "./screens/CompositionRunScreen.js";
import { CompositionScreen } from "./screens/CompositionScreen.js";
import { ConfiguratorHome } from "./screens/ConfiguratorHome.js";
import { WaitsScreen } from "./screens/WaitsScreen.js";

/** Boundary: a render failure stays inside the webapp, so the host shell (or the standalone page) keeps working. */
export class FoundryBoundary extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  state = { failed: false };
  /** Lifecycle: switch to the failure message after a render error. */
  static getDerivedStateFromError() { return { failed: true }; }
  /** Presenter: the failure message, or the children. */
  render() { return this.state.failed ? <p role="alert">Foundry failed to render. Navigate away and retry.</p> : this.props.children; }
}

/**
 * Router (LLD 3, 9.1 and 10.1): wave 1's read-only routes, wave 3's agent editor, wave 4's composition editor (LLD 11.1) and
 * wave 2's waits screen (LLD 13.1), relative to the webapp's base path. The caller supplies the router
 * (a BrowserRouter with the base path when mounted, a MemoryRouter in tests).
 */
export function FoundryRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to={CONFIGURATOR_PATH} replace />} />
      <Route path="/configurator" element={<ConfiguratorHome />} />
      <Route path="/configurator/agents/new" element={<AgentEditorScreen />} />
      <Route path="/configurator/agents/:ref" element={<AgentScreen />} />
      <Route path="/configurator/agents/:ref/edit" element={<AgentEditorScreen />} />
      <Route path="/configurator/agents/:ref/phases/:phaseId" element={<AgentScreen />} />
      <Route path="/configurator/compositions/new" element={<CompositionEditorScreen />} />
      <Route path="/configurator/compositions/:ref" element={<CompositionScreen />} />
      <Route path="/configurator/compositions/:ref/edit" element={<CompositionEditorScreen />} />
      <Route path="/console/runs/agents/:runId" element={<AgentRunScreen />} />
      <Route path="/console/runs/compositions/:runId" element={<CompositionRunScreen />} />
      <Route path="/console/waits" element={<WaitsScreen />} />
      <Route path="*" element={<p role="alert">This page does not exist. <Link to={CONFIGURATOR_PATH}>Open the Configurator</Link>.</p>} />
    </Routes>
  );
}

/** Composite: the session, the identity banner on every screen, and the routes, inside the boundary. */
export function FoundryApp({ session }: { readonly session: FoundrySession }) {
  return (
    <FoundryBoundary>
      <FoundrySessionProvider session={session}>
        <div className="foundry-app">
          <SessionBanner />
          <FoundryRoutes />
        </div>
      </FoundrySessionProvider>
    </FoundryBoundary>
  );
}

/** The banner of the current session's identity path. */
function SessionBanner() {
  return <IdentityBanner identity={useFoundrySession().client.identity} />;
}
