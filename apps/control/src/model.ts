export interface Actor {
  id: string;
  name: string;
  email: string;
}

export interface Me {
  user: Actor | null;
  isAdmin: boolean;
}

export interface WorkspaceMember extends Actor {
  isAdmin: boolean;
  disabled: boolean;
}

export interface InventoryItem {
  slug: string;
  name: string;
  description: string;
  ownerName: string;
  revisionId: string;
  version: number;
  updatedAt: string;
}

export interface AppSummary extends InventoryItem {
  favorite: boolean;
  role: "owner" | "editor" | "viewer";
}

export interface CliToken {
  id: string;
  name: string;
  createdAt: string;
  expiresAt: string;
}
