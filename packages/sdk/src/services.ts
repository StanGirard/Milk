import { toolInput } from "./values.js";
import { invalidResponse, isJson, isRecord, MilkError, type Json, type JsonObject, type Transport } from "./transport.js";

export type ServiceStatus = {
  environment: "development" | "preview" | "production";
  email: "off" | "simulated" | "members" | "any";
  storage: "off" | "personal" | "team";
};

const maxBytes = 5 * 1024 * 1024;
const images = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];
const types = [...images, "application/pdf", "text/plain", "text/csv", "application/json", "application/octet-stream"];

function metadata(response: unknown) {
  if (!isRecord(response)) throw invalidResponse();
  const { id, name, size, type, createdAt } = response;
  if (typeof id !== "string" || !id || typeof name !== "string" || !name ||
      typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > maxBytes ||
      typeof type !== "string" || !types.includes(type) ||
      typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) throw invalidResponse();
  return { id, name, size, type, createdAt };
}

export function services(transport: Transport) {
  async function get(id: string) {
    const response = await transport.request("storage.get", { id });
    const file = metadata(response);
    if (file.id !== id || !isRecord(response) || typeof response.base64 !== "string" ||
        response.base64.length !== 4 * Math.ceil(file.size / 3) ||
        !/^[a-zA-Z0-9+/]+={0,2}$/.test(response.base64)) throw invalidResponse();
    return { ...file, base64: response.base64 };
  }

  return {
    env: {
      async get(name: string): Promise<string | null> {
        if (typeof name !== "string" || !/^[A-Z][A-Z0-9_]{0,62}$/.test(name)) {
          throw new MilkError("VARIABLE_NAME", "Use an uppercase public variable name, e.g. SITE_TITLE.");
        }
        const value = await transport.request("env.get", { name });
        if (value !== null && typeof value !== "string") throw invalidResponse();
        return value;
      },
    },
    api: {
      async call(name: string, input: JsonObject = {}, options?: { method: "GET" | "POST" | "MCP" | "SLACK" }): Promise<Json> {
        if (typeof name !== "string" || !/^[a-z][a-z0-9_]{0,62}$/.test(name) ||
            ["then", "prototype", "constructor"].includes(name)) {
          throw new MilkError("API_NAME", "Use an action name from milk integrations.");
        }
        if (options !== undefined && (!options || !["GET", "POST", "SLACK", "MCP"].includes(options.method))) {
          throw new MilkError("API_METHOD", "Choose GET, POST, MCP or SLACK as the expected method.");
        }
        const data = await transport.request("api.call", {
          name, input: toolInput(input), ...(options && { method: options.method }),
        });
        if (!isJson(data)) throw invalidResponse();
        return data;
      },
    },
    apps: {
      async call(name: string, input: JsonObject = {}, options?: { idempotencyKey: string }) {
        if (typeof name !== "string" || !/^[a-z][a-z0-9_]{0,62}$/.test(name) ||
            ["then", "prototype", "constructor"].includes(name)) {
          throw new MilkError("APP_INPUT", "Pass a local alias declared in services.imports.");
        }
        if (options !== undefined && (!isRecord(options) || Object.keys(options).length !== 1 ||
            typeof options.idempotencyKey !== "string" || !/^[\w./:-]{1,128}$/.test(options.idempotencyKey))) {
          throw new MilkError("APP_INPUT", "Commands require a stable idempotencyKey for each submission.");
        }
        const data = await transport.request("apps.call", {
          name, input: toolInput(input), ...(options && { idempotencyKey: options.idempotencyKey }),
        });
        if (!isRecord(data) || typeof data.simulated !== "boolean" || Object.keys(data).length !== 2) throw invalidResponse();
        const { simulated, value, id } = data;
        if (typeof value === "number" && Number.isFinite(value)) return { value, simulated };
        if (typeof id === "string" && id.length > 0 && id.length <= 128 && !id.includes("\0")) return { id, simulated };
        throw invalidResponse();
      },
    },
    services: {
      async status(): Promise<ServiceStatus> {
        const response = await transport.request("services.status", {});
        if (!isRecord(response)) throw invalidResponse();
        const { environment, email, storage } = response;
        if ((environment !== "preview" && environment !== "production" && environment !== "development") ||
            (email !== "off" && email !== "simulated" && email !== "members" && email !== "any") ||
            (storage !== "off" && storage !== "personal" && storage !== "team") ||
            (email !== "off" && (environment !== "production") !== (email === "simulated"))) throw invalidResponse();
        return { environment, email, storage };
      },
    },
    email: {
      async send(message: { to: string; subject: string; text: string; idempotencyKey?: string }) {
        const receipt = await transport.request("email.send", message);
        if (!isRecord(receipt) || typeof receipt.id !== "string" || !receipt.id ||
            typeof receipt.simulated !== "boolean") throw invalidResponse();
        return { id: receipt.id, simulated: receipt.simulated };
      },
    },
    storage: {
      async upload(blob: Blob, name?: string) {
        if (!(blob instanceof Blob) || !blob.size) throw new MilkError("INVALID_FILE", "Select a non-empty File or Blob.");
        if (blob.size > maxBytes) throw new MilkError("FILE_TOO_LARGE", "Milk accepts files up to 5 MiB.");
        const type = blob.type.split(";")[0] || "application/octet-stream";
        if (!types.includes(type)) throw new MilkError("INVALID_FILE", "Unsupported file type.");
        const filename = name ?? ("name" in blob && typeof blob.name === "string" ? blob.name : "file");
        // Encode in multiples of three to avoid padding between chunks.
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 24576) {
          chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
        }
        return metadata(await transport.request("storage.upload", { name: filename, type, base64: chunks.join("") }));
      },
      async list(options: { before?: string; limit?: number; imagesOnly?: boolean } = {}) {
        const response = await transport.request("storage.list", options);
        if (!Array.isArray(response) || response.length > 100) throw invalidResponse();
        return response.map(metadata);
      },
      async download(id: string) {
        const file = await get(id);
        const bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0));
        if (bytes.length !== file.size) throw invalidResponse();
        return new Blob([bytes], { type: file.type });
      },
      async image(id: string) {
        const { type, base64 } = await get(id);
        if (!images.includes(type)) throw new MilkError("NOT_IMAGE", "Expected an image.");
        return "data:" + type + ";base64," + base64;
      },
      async remove(id: string) {
        const result = await transport.request("storage.remove", { id });
        if (!isRecord(result) || result.ok !== true) throw invalidResponse();
      },
    },
  };
}
