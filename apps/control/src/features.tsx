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
}

import "./panels/panels.css";
export { Player } from "./panels/Player.js";
export { Studio } from "./panels/Studio.js";
export { Connections } from "./panels/Connections.js";
