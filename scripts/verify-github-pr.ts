// Live GitHub REST verification for agent/lib/github-pr.ts.
// Requires env: GITHUB_TOKEN (contents + pull_requests write), GITHUB_REPO=owner/repo.
// Creates a probe branch + file, opens a draft PR, then closes the PR and
// deletes the branch (cleanup). Without env it prints SKIP and exits 0.
// Run: node scripts/verify-github-pr.ts

import {
  closePullRequest,
  createDraftPr,
  deleteBranch,
  draftBranchName,
  parseRepoSlug,
} from "../agent/lib/github-pr.ts";

const token = process.env.GITHUB_TOKEN ?? "";
const slug = process.env.GITHUB_REPO ?? "";

if (!token || !slug) {
  console.log("SKIP verify-github-pr: set GITHUB_TOKEN and GITHUB_REPO=owner/repo to run live");
  process.exit(0);
}

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) console.log(`PASS ${label}`);
  else {
    failures++;
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

check("slug parses", (() => {
  try {
    const { owner, repo } = parseRepoSlug(slug);
    return owner.length > 0 && repo.length > 0;
  } catch {
    return false;
  }
})());
check("branch name sanitized", draftBranchName("verify", "Probe Thing!") === "eve/verify/probe-thing");

const { owner, repo } = parseRepoSlug(slug);
const branch = draftBranchName("verify", `probe-${Date.now().toString(36)}`);
let prNumber: number | null = null;
try {
  const pr = await createDraftPr({
    token,
    owner,
    repo,
    branch,
    title: "[verify] eve github-pr probe (auto-closed)",
    body: "Automated probe from scripts/verify-github-pr.ts. Safe to close.",
    files: [
      {
        path: ".eve-verify/probe.txt",
        content: "verified-evolution-loop github-pr probe\n",
      },
    ],
  });
  prNumber = pr.number;
  check("draft PR created", pr.number > 0 && pr.url.includes("/pull/"), pr.url);
  console.log(`  PR: ${pr.url}`);
} catch (error) {
  check("draft PR created", false, error instanceof Error ? error.message : String(error));
} finally {
  if (prNumber) {
    try {
      await closePullRequest(token, owner, repo, prNumber);
      console.log("  closed probe PR");
    } catch (error) {
      console.log(`  WARN could not close probe PR: ${String(error)}`);
    }
  }
  try {
    await deleteBranch(token, owner, repo, branch);
    console.log("  deleted probe branch");
  } catch {
    // branch may already be gone
  }
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
