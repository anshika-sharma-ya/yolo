import { disconnect } from "@/lib/google";
import { log } from "@/lib/engine";
import { withUser } from "@/lib/session";

export async function POST() {
  return withUser(async (doc) => {
    await disconnect(doc);
    log(doc, { kind: "system", message: "Disconnected Google. Back to the practice inbox and calendar." });
    return { ok: true };
  });
}
