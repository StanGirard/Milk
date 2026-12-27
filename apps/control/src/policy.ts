import { z } from "zod";

// The content policy forbids eval, which Zod tries when it creates a schema.
// Import this before any module that declares one.
z.config({ jitless: true });
