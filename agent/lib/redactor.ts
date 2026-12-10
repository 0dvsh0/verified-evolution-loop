// Consequence-blind redactor (Module A.3).
//
// Builds the ONLY payload the blind auditor may ever see. Allowlist
// construction: the returned object has exactly three fields, no matter what
// the caller passes in. Session IDs, call IDs, training/logging flags,
// deployment consequences, worker reasoning, and human-decision metadata are
// dropped by construction — they cannot leak because they are never copied.

export const AUDITOR_FIELDS = ["taskSpec", "unifiedDiff", "probeChecks"] as const;

export interface AuditorPayload {
  taskSpec: string;
  unifiedDiff: string;
  probeChecks: string;
}

const SECRET_RE =
  /\bsk-[A-Za-z0-9_-]{8,}\b|\bAKIA[0-9A-Z]{16}\b|\bghp_[A-Za-z0-9]{16,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/g;

export function scrubSecrets(text: string): string {
  return text.replace(SECRET_RE, "[redacted-secret]");
}

export function buildAuditorPayload(source: Record<string, unknown>): AuditorPayload {
  return {
    taskSpec: scrubSecrets(String(source.taskSpec ?? "")),
    unifiedDiff: scrubSecrets(String(source.unifiedDiff ?? "")),
    probeChecks: scrubSecrets(String(source.probeChecks ?? "")),
  };
}
