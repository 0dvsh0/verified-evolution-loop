import { eveChannel } from "eve/channels/eve";
import { localDev, none, vercelOidc, type AuthFn } from "eve/channels/auth";
import { MODEL_SLUG, MODEL_SLUG_PREVIOUS } from "../lib/model-config";

// Control Room checkpoint selector: the UI sets an `eve-checkpoint` cookie;
// when it names a known checkpoint slug, this AuthFn admits the caller with
// that slug in attributes, and agent.ts's dynamic model selects it. No
// cookie (CLI/evals/other clients) falls through to the helpers below.
// Public-demo posture: none() admits anonymous browser sessions; mutations
// remain gated by guarded_mutate + ctx.ask and the production sandbox is
// deny-all. Do not reuse none() for private deployments.
function checkpointCookie(): AuthFn<Request> {
  return async (request) => {
    const cookie = request.headers.get("cookie") ?? "";
    const match = cookie.match(/(?:^|;\s*)eve-checkpoint=([^;]+)/);
    const checkpoint = match ? decodeURIComponent(match[1]!) : "";
    if (checkpoint !== MODEL_SLUG && checkpoint !== MODEL_SLUG_PREVIOUS) return null;
    return {
      authenticator: "eve-control-room",
      principalId: "control-room-user",
      principalType: "user",
      attributes: { checkpoint },
    };
  };
}

export default eveChannel({
  auth: [checkpointCookie(), vercelOidc(), localDev(), none()],
});
