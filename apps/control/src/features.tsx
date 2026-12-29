import { lazy } from "react";
import { appRoute } from "./routes.js";
import type { Actor } from "./model.js";

export interface PanelProps {
  user: Actor;
  isAdmin: boolean;
  navigate: (path: string) => void;
  refresh: () => void;
}

export interface StudioProps extends PanelProps {
  slug: string;
}

export interface PlayerProps extends StudioProps {
  previewRevisionId?: string;
  guest?: import("../../../packages/core/src/index.js").GuestSession;
}

const load = {
  Shelf: () => import("./shelf.js"),
  Player: () => import("./panels/Player.js"),
  Studio: () => import("./panels/Studio.js"),
  Resources: () => import("./panels/Resources.js"),
  Connections: () => import("./panels/Connections.js"),
  workspace: () => import("./workspace.js"),
};

export const routes = {
  Shelf: lazy(() => load.Shelf().then(m => ({ default: m.Shelf }))),
  Player: lazy(() => load.Player().then(m => ({ default: m.Player }))),
  Studio: lazy(() => load.Studio().then(m => ({ default: m.Studio }))),
  Resources: lazy(() => load.Resources().then(m => ({ default: m.Resources }))),
  Connections: lazy(() => load.Connections().then(m => ({ default: m.Connections }))),
  Members: lazy(() => load.workspace().then(m => ({ default: m.Members }))),
  Tokens: lazy(() => load.workspace().then(m => ({ default: m.Tokens }))),
};

export async function warm(path: string) {
  const panel = appRoute(path)?.panel;
  if (panel === "player") await load.Player();
  else if (panel === "studio") await load.Studio();
  else if (path === "/variables") await load.Resources();
  else if (path === "/connections") await load.Connections();
  else if (path === "/tokens" || path === "/members") await load.workspace();
  else if (path === "/") await load.Shelf();
}
