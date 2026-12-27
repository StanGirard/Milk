import { createClient, type MilkClient } from "./client.js";
import { connectParent } from "./transport.js";

declare global {
  interface Window {
    milk: MilkClient;
  }
}

export const milk = createClient(connectParent(window));
window.milk = milk;
export default milk;
