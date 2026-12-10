import { DefaultSandbox, defineSandbox } from "eve/sandbox";

export const environment = DefaultSandbox.environment();

// Strict sandbox isolation: deny-all network. DefaultSandbox selects the
// provider per environment (Vercel in production, Docker locally if present,
// just-bash in eve dev/eval). just-bash accepts only "allow-all" and has no
// network isolation, so fall back there with a warning; on Vercel/Docker the
// deny-all policy sticks. Initialization is idempotent: it can run more than
// once for the same sandbox (prewarming, subagents, retries).
export default defineSandbox(async ({ session }) => {
  let sandbox;
  try {
    sandbox = await environment.open({ networkPolicy: "deny-all" });
  } catch {
    sandbox = await environment.open();
    console.warn(
      "[sandbox] deny-all unavailable on this provider (local just-bash); using default policy",
    );
  }
  await sandbox.writeTextFile({ path: ".eve/session", content: session.id });
  return sandbox;
});
