import { eveChannel } from "eve/channels/eve";
import { localDev, none, vercelOidc } from "eve/channels/auth";

// Public-demo browser access for the Control Room UI: anonymous callers may
// use the session routes (mutations are still gated by guarded_mutate +
// ctx.ask, and the sandbox is deny-all in production). vercelOidc/localDev
// keep CLI/eval/team access. Do not reuse none() for private deployments.
export default eveChannel({
  auth: [vercelOidc(), localDev(), none()],
});
