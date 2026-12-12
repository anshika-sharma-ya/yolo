import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// yolo's pages are all dynamic, so no incremental cache (R2) is needed.
export default defineCloudflareConfig({});
