import { otel } from "eve/instrumentation/otel";

// Process-wide trace policy: metadata for every trace; inputs/outputs only
// for public audiences or local development. Private/unknown production
// conversations stay metadata-only (no prompt/tool content in traces).
export default otel({
  resource: { "deployment.environment": process.env.VERCEL_ENV ?? "development" },
  tracePolicy: ({ audience, environment }) => ({
    emit: true,
    recordInputs: audience === "public" || environment === "development",
    recordOutputs: audience === "public" || environment === "development",
  }),
});
