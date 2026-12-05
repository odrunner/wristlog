// Rewrites email-golden.json from what the builders produce now. Only after a deliberate
// change to an email, and read the diff before committing:
//   deno run --allow-read --allow-write supabase/functions/_shared/email-golden-write.ts
import { goldenFile } from "./email-golden-cases.ts";

const path = new URL("./email-golden.json", import.meta.url);
await Deno.writeTextFile(path, JSON.stringify(await goldenFile(), null, 1) + "\n");
console.log(`wrote ${path.pathname}`);
