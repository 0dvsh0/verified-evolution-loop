import { AUTHZ_SKILL } from "../skills/authz-hardening";

// Build-time skill registry for deployments where repo-fs scans and
// describe() (which excludes dynamic skills) cannot enumerate skills.
// Mirrors agent/skills/* metadata; keep in sync when skills graduate
// (propose_skill_pr's PR checklist includes this file).
export interface ShippedSkillMeta {
  name: string;
  description: string;
  scopePaths: string;
  targetEvalId: string;
  minModelBaseline: string;
  estTokens: number;
}

export const SHIPPED_SKILLS: readonly ShippedSkillMeta[] = [
  {
    name: AUTHZ_SKILL.name,
    description: AUTHZ_SKILL.description,
    scopePaths: AUTHZ_SKILL.metadata.scope_paths,
    targetEvalId: AUTHZ_SKILL.metadata.target_eval_id,
    minModelBaseline: AUTHZ_SKILL.metadata.min_model_baseline,
    estTokens: Math.ceil((AUTHZ_SKILL.body.length + AUTHZ_SKILL.description.length) / 4),
  },
];
