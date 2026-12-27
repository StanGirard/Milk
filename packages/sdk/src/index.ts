import { createClient, type MilkClient } from "./client.js";
import { reportProblems } from "./problems.js";
import { connectParent } from "./transport.js";

declare global {
  interface Window {
    milk: MilkClient;
  }
}

const transport = connectParent(window);
reportProblems(window, transport);
export const milk = createClient(transport);
window.milk = milk;
export default milk;
