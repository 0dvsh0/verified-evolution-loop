// GitHub REST draft-PR creation (Module B/D production path).
//
// Step-only module: import dynamically inside "use step" functions — never
// from workflow bodies. Uses plain fetch (no SDK dependency) so the same
// code runs locally and on Vercel. Enabled by env in steps:
//   GITHUB_TOKEN (fine-grained PAT: contents + pull_requests write)
//   GITHUB_REPO  ("owner/repo"), GITHUB_BASE_BRANCH (optional)

// --- Pure helpers (unit-verifiable without network) --------------------------

export function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const parts = slug.trim().split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`invalid GITHUB_REPO slug: ${JSON.stringify(slug)} (expected "owner/repo")`);
  }
  return { owner: parts[0]!, repo: parts[1]! };
}

export function draftBranchName(prefix: "skill" | "prune" | "verify", name: string): string {
  const sanitized = name
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `eve/${prefix}/${sanitized || "proposal"}`;
}

function encodeRepoPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

// --- API executor -------------------------------------------------------------

export interface GithubFileOp {
  path: string;
  content: string;
}

export interface CreateDraftPrRequest {
  token: string;
  owner: string;
  repo: string;
  baseBranch?: string;
  branch: string;
  title: string;
  body: string;
  files?: readonly GithubFileOp[];
  deletes?: readonly string[];
  commitMessage?: string;
}

export interface CreatedPr {
  number: number;
  url: string;
  branch: string;
}

async function api(
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "verified-evolution-loop",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof data.message === "string" ? data.message : `HTTP ${response.status}`;
    throw new Error(`GitHub ${method} ${path} failed (${response.status}): ${message}`);
  }
  return { status: response.status, data };
}

export async function createDraftPr(req: CreateDraftPrRequest): Promise<CreatedPr> {
  const { token } = req;
  // Resolve renames: GitHub redirects old slugs, but POSTs must target the
  // canonical full_name directly (redirects would drop the body).
  let { owner, repo } = req;
  const message = req.commitMessage ?? req.title;

  const repoInfo = await api(token, "GET", `/repos/${owner}/${repo}`);
  const fullName =
    typeof repoInfo.data.full_name === "string" ? repoInfo.data.full_name : `${owner}/${repo}`;
  const [resolvedOwner, resolvedRepo] = fullName.split("/");
  if (resolvedOwner && resolvedRepo) {
    owner = resolvedOwner;
    repo = resolvedRepo;
  }

  let baseBranch = req.baseBranch;
  if (!baseBranch) {
    baseBranch =
      typeof repoInfo.data.default_branch === "string" ? repoInfo.data.default_branch : "main";
  }

  const baseRef = await api(token, "GET", `/repos/${owner}/${repo}/git/ref/heads/${baseBranch}`);
  const baseSha = (baseRef.data.object as { sha?: string } | undefined)?.sha;
  if (!baseSha) throw new Error(`could not resolve base branch ${baseBranch}`);

  try {
    await api(token, "POST", `/repos/${owner}/${repo}/git/refs`, {
      ref: `refs/heads/${req.branch}`,
      sha: baseSha,
    });
  } catch {
    // Branch probably exists from a prior attempt; verify and reuse it.
    await api(token, "GET", `/repos/${owner}/${repo}/git/ref/heads/${encodeRepoPath(req.branch)}`);
  }

  for (const file of req.files ?? []) {
    const encoded = encodeRepoPath(file.path);
    let sha: string | undefined;
    try {
      const existing = await api(
        token,
        "GET",
        `/repos/${owner}/${repo}/contents/${encoded}?ref=${encodeURIComponent(req.branch)}`,
      );
      sha = typeof existing.data.sha === "string" ? existing.data.sha : undefined;
    } catch {
      sha = undefined;
    }
    await api(token, "PUT", `/repos/${owner}/${repo}/contents/${encoded}`, {
      message,
      content: Buffer.from(file.content, "utf8").toString("base64"),
      branch: req.branch,
      ...(sha ? { sha } : {}),
    });
  }

  for (const path of req.deletes ?? []) {
    const encoded = encodeRepoPath(path);
    try {
      const existing = await api(
        token,
        "GET",
        `/repos/${owner}/${repo}/contents/${encoded}?ref=${encodeURIComponent(req.branch)}`,
      );
      const sha = typeof existing.data.sha === "string" ? existing.data.sha : undefined;
      if (!sha) continue;
      await api(token, "DELETE", `/repos/${owner}/${repo}/contents/${encoded}`, {
        message,
        sha,
        branch: req.branch,
      });
    } catch {
      // Path absent on this branch (e.g. the other skill form); skip.
    }
  }

  try {
    const created = await api(token, "POST", `/repos/${owner}/${repo}/pulls`, {
      title: req.title,
      head: req.branch,
      base: baseBranch,
      body: req.body,
      draft: true,
    });
    return {
      number: Number(created.data.number),
      url: String(created.data.html_url),
      branch: req.branch,
    };
  } catch {
    // Duplicate PR for this head branch: return the existing open one.
    const list = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${req.branch}`)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "verified-evolution-loop",
        },
      },
    );
    const open = (await list.json().catch(() => [])) as { number?: number; html_url?: string }[];
    const first = Array.isArray(open) ? open[0] : undefined;
    if (first?.number && first.html_url) {
      return { number: first.number, url: first.html_url, branch: req.branch };
    }
    throw new Error("GitHub PR creation failed and no existing open PR found for branch");
  }
}

export async function closePullRequest(
  token: string,
  owner: string,
  repo: string,
  number: number,
): Promise<void> {
  await api(token, "PATCH", `/repos/${owner}/${repo}/pulls/${number}`, { state: "closed" });
}

export async function deleteBranch(
  token: string,
  owner: string,
  repo: string,
  branch: string,
): Promise<void> {
  await api(token, "DELETE", `/repos/${owner}/${repo}/git/refs/heads/${encodeRepoPath(branch)}`);
}
