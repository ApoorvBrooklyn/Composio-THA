import "dotenv/config";
import { Composio } from "@composio/core";
import { writeFile, readFile } from "fs/promises";
import { existsSync } from "fs";

// ═══════════════════════════════════════════════════════════════
// Types — task.md output schema
// ═══════════════════════════════════════════════════════════════

type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  description?: string;
};

type RawTool = {
  name?: string;
  slug?: string;
  toolkit?: unknown;
  description?: string;
  input_parameters?: JsonSchema;
  inputParameters?: JsonSchema;
  input_schema?: JsonSchema;
  parameters?: JsonSchema;
  output_parameters?: JsonSchema;
  outputParameters?: JsonSchema;
  output_schema?: JsonSchema;
  response_schema?: JsonSchema;
  responseSchema?: JsonSchema;
};

type OutputNode = {
  id: string;
  toolkit: string;
  description: string;
  category: string;
  output_types: string[];
  required_inputs: string[];
};

type OutputEdge = {
  from: string;
  to: string;
  via: string | null;
  dependency_type: "HARD" | "SOFT" | "SEMANTIC";
  rationale: string;
  trigger_condition: string;
};

type OutputGraph = {
  metadata: {
    total_nodes: number;
    total_edges: number;
    generated_at: string;
    toolkits: string[];
  };
  nodes: OutputNode[];
  edges: OutputEdge[];
};

// ═══════════════════════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════════════════════

const TOOLKITS = ["googlesuper", "github"];
const MAX_TOOLS = 2000;
const RAW_TOOLS_CACHE = "raw_tools.json";

const ACTION_KEYWORDS = [
  "CREATE", "DELETE", "UPDATE", "ADD", "MODIFY", "SET",
  "COPY", "REMOVE", "MERGE", "CLOSE", "REOPEN", "SEND",
  "MOVE", "RENAME", "TRANSFER", "ARCHIVE", "LOCK", "UNLOCK",
  "ENABLE", "DISABLE", "DISPATCH", "CANCEL", "SUSPEND",
  "UNSUSPEND", "REJECT", "APPROVE", "REQUEST", "SUBMIT",
  "REPLACE", "UPSERT", "PUBLISH", "UPLOAD", "STAR", "UNSTAR",
  "FOLLOW", "UNFOLLOW", "FORK", "PIN", "UNPIN",
];

const SOURCE_KEYWORDS = ["LIST", "GET", "SEARCH", "FIND", "FETCH"];

// Max outgoing SOFT edges per source to avoid super-nodes
const MAX_SOFT_OUTGOING = 25;

// ═══════════════════════════════════════════════════════════════
// Utility functions
// ═══════════════════════════════════════════════════════════════

function norm(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function getVerb(toolId: string): string | null {
  const noPrefix = toolId.toUpperCase()
    .replace(/^(GITHUB_|GOOGLESUPER_)/, "")
    .split("_")[0] ?? "";
  if (ACTION_KEYWORDS.includes(noPrefix)) return noPrefix;
  if (SOURCE_KEYWORDS.includes(noPrefix)) return noPrefix;
  return null;
}

function isActionTool(toolId: string): boolean {
  const noPrefix = toolId.toUpperCase().replace(/^(GITHUB_|GOOGLESUPER_)/, "");
  const first = noPrefix.split("_")[0] ?? "";
  return ACTION_KEYWORDS.includes(first);
}

function isSourceTool(toolId: string): boolean {
  const upper = toolId.toUpperCase();
  if (upper.includes("_SOURCE")) return true;
  const noPrefix = upper.replace(/^(GITHUB_|GOOGLESUPER_)/, "");
  const first = noPrefix.split("_")[0] ?? "";
  return SOURCE_KEYWORDS.includes(first);
}

function getCategory(toolId: string): string {
  const id = toolId.toUpperCase();
  if (/RUNNER/.test(id) && /GITHUB/.test(id)) return "runners";
  if (/WORKFLOW_RUN|WORKFLOW_DISPATCH/.test(id)) return "actions";
  if (/WORKFLOW/.test(id) && /GITHUB/.test(id)) return "actions";
  if (/INSTALLATION/.test(id)) return "installations";
  if (/RELEASE/.test(id) && /GITHUB/.test(id)) return "releases";
  if (/DEPLOYMENT/.test(id)) return "deployments";
  if (/STARGAZER|STAR/.test(id) && /GITHUB/.test(id)) return "stars";
  if (/FORK/.test(id) && /GITHUB/.test(id)) return "forks";
  if (/TEAM/.test(id) || (/ORG/.test(id) && /GITHUB/.test(id))) return "orgs";
  if (/COLLABORAT/.test(id) || /OUTSIDE_COLLABORAT/.test(id)) return "collaborators";
  if (/MEMBER/.test(id) && /GITHUB/.test(id)) return "members";
  if (/REVIEW_COMMENT|PULL.*COMMENT/.test(id)) return "comments";
  if (/REVIEW/.test(id) && /GITHUB/.test(id)) return "pulls";
  if (/ISSUE_COMMENT/.test(id)) return "comments";
  if (/PULL_REQUEST|PULL\b/.test(id) && /GITHUB/.test(id)) return "pulls";
  if (/ISSUE/.test(id) && /GITHUB/.test(id)) return "issues";
  if (/COMMENT/.test(id) && /GITHUB/.test(id)) return "comments";
  if (/LABEL/.test(id) && /GITHUB/.test(id)) return "labels";
  if (/MILESTONE/.test(id)) return "milestones";
  if (/BRANCH/.test(id) && /GITHUB/.test(id)) return "branches";
  if (/COMMIT/.test(id) && /GITHUB/.test(id)) return "commits";
  if (/GIST/.test(id)) return "gists";
  if (/HOOK/.test(id) && /GITHUB/.test(id)) return "hooks";
  if (/USER/.test(id) && /GITHUB/.test(id)) return "users";
  if (/REPO|REPOSITORY/.test(id) && /GITHUB/.test(id)) return "repos";
  if (/GITHUB/.test(id)) return "github_misc";
  if (/DRAFT|REPLY|EMAIL_DRAFT|COMPOSE/.test(id) && /GOOGLESUPER/.test(id)) return "gmail";
  if (/MESSAGE|THREAD|MAIL|INBOX/.test(id) && /GOOGLESUPER/.test(id)) return "gmail";
  if (/^GOOGLESUPER_.*LABEL/.test(id)) return "gmail";
  if (/DRIVE|FILE|DOCUMENT|FOLDER|SHORTCUT|PERMISSION/.test(id)) return "drive";
  if (/CALENDAR|EVENT/.test(id)) return "calendar";
  if (/CONTACT/.test(id)) return "contacts";
  return "misc";
}

// ═══════════════════════════════════════════════════════════════
// Opaque / Lookupable classification
// ═══════════════════════════════════════════════════════════════

// These param names (normalized) are OPAQUE: humans can't type from memory
const OPAQUE_PATTERNS: RegExp[] = [
  /_id$/,
  /_sha$/,
  /_token$/,
  /_key$/,
  /_number$/,
  /_ref$/,
  /_slug$/,
  /^id$/,
  /^sha$/,
  /^number$/,
  /^slug$/,
];

// These are LOOKUPABLE: human-readable but benefit from resolution
const LOOKUPABLE_PATTERNS: RegExp[] = [
  /^username$/,
  /^login$/,
  /^owner$/,
  /^repo$/,
  /^repository$/,
  /^email$/,
  /^name$/,
  /^branch$/,
  /^ref$/,
  /^org$/,
];

// Field aliases: normalize alternate spellings to canonical names
const FIELD_ALIASES: Record<string, string> = {
  repository_name: "repo", repository: "repo", repo_name: "repo",
  owner_name: "owner",
  issue: "issue_number", issue_id: "issue_number",
  pull_request_number: "pull_number", pr_number: "pull_number", pull: "pull_number",
  comment: "comment_id",
  base_branch: "branch", head_branch: "branch", base: "branch", head: "branch",
  commit: "sha", commit_sha: "sha", commit_id: "sha",
  thread: "thread_id",
  messageids: "message_id", messageid: "message_id",
  fileid: "file_id", document_id: "file_id",
  login: "username", assignee: "username", user: "username", reviewer: "username",
  release: "release_id",
  runner: "runner_id",
  workflow: "workflow_id", run: "run_id",
  organization: "org", team: "team_slug",
  milestone: "milestone_number",
  calendar: "calendar_id",
  event: "event_id",
  deployment: "deployment_id",
  label: "label_name",
  installation: "installation_id",
};

function canonParam(field: string): string {
  const n = norm(field);
  return FIELD_ALIASES[n] ?? n;
}

function isOpaque(field: string): boolean {
  const c = canonParam(field);
  return OPAQUE_PATTERNS.some((p) => p.test(c)) || OPAQUE_PATTERNS.some((p) => p.test(norm(field)));
}

function isLookupable(field: string): boolean {
  const c = canonParam(field);
  return LOOKUPABLE_PATTERNS.some((p) => p.test(c));
}

// ═══════════════════════════════════════════════════════════════
// Schema utilities
// ═══════════════════════════════════════════════════════════════

function mergeSchemas(...schemas: Array<JsonSchema | undefined>): JsonSchema {
  const props: Record<string, JsonSchema> = {};
  const req = new Set<string>();
  for (const s of schemas) {
    if (!s || typeof s !== "object") continue;
    for (const k of s.required ?? []) req.add(k);
    for (const [k, v] of Object.entries(s.properties ?? {})) props[k] = v;
  }
  return { type: "object", properties: props, required: [...req] };
}

function collectAllFields(schema: JsonSchema | undefined, out: Set<string>): void {
  if (!schema?.properties) return;
  for (const [k, v] of Object.entries(schema.properties)) {
    out.add(k);
    if (v.type === "object") collectAllFields(v, out);
    if (v.type === "array" && v.items) collectAllFields(v.items, out);
  }
}

function parseTools(payload: unknown): RawTool[] {
  if (Array.isArray(payload)) return payload as RawTool[];
  if (payload && typeof payload === "object") {
    const p = payload as Record<string, unknown>;
    if (Array.isArray(p.items)) return p.items as RawTool[];
    if (Array.isArray(p.tools)) return p.tools as RawTool[];
  }
  return [];
}

function getToolkit(tool: RawTool, fallback: string): string {
  if (typeof tool.toolkit === "string") return tool.toolkit.toLowerCase();
  if (Array.isArray(tool.toolkit) && tool.toolkit.length > 0) {
    const first = tool.toolkit[0];
    if (typeof first === "string") return first.toLowerCase();
    if (first && typeof first === "object") {
      const t = first as Record<string, unknown>;
      if (typeof t.slug === "string") return t.slug.toLowerCase();
    }
  }
  if (tool.toolkit && typeof tool.toolkit === "object") {
    const t = tool.toolkit as Record<string, unknown>;
    if (typeof t.slug === "string") return t.slug.toLowerCase();
    if (typeof t.name === "string") return t.name.toLowerCase();
  }
  if (fallback.startsWith("github")) return "github";
  if (fallback.startsWith("gmail") || fallback.startsWith("google")) return "googlesuper";
  return "unknown";
}

// ═══════════════════════════════════════════════════════════════
// Output type inference — what a tool produces
// ═══════════════════════════════════════════════════════════════

// Infer ID types a LIST/GET tool provides, based on its name
function inferOutputTypes(toolId: string, schemaFields: Set<string>): string[] {
  const types = new Set<string>();
  const upper = toolId.toUpperCase();

  // Extract from schema fields
  for (const f of schemaFields) {
    if (isOpaque(f) || isLookupable(f)) types.add(canonParam(f));
  }

  // Only infer from name for source tools (list/get/search)
  if (!isSourceTool(toolId)) return [...types].sort();

  const nameInferences: Array<[RegExp, string[]]> = [
    [/REPO|REPOSITORY/i, ["repo", "owner", "repository_id"]],
    [/BRANCH/i, ["branch", "ref", "owner", "repo"]],
    [/ISSUE_COMMENT/i, ["comment_id", "issue_number", "owner", "repo"]],
    [/PULL.*COMMENT|REVIEW_COMMENT/i, ["comment_id", "pull_number", "owner", "repo"]],
    [/ISSUE/i, ["issue_number", "issue_id", "owner", "repo"]],
    [/PULL_REQUEST|PULL\b/i, ["pull_number", "pull_id", "owner", "repo"]],
    [/RELEASE/i, ["release_id", "owner", "repo"]],
    [/RUNNER/i, ["runner_id"]],
    [/INSTALLATION/i, ["installation_id"]],
    [/WORKFLOW_RUN/i, ["run_id", "workflow_id", "owner", "repo"]],
    [/WORKFLOW/i, ["workflow_id", "owner", "repo"]],
    [/COMMIT/i, ["sha", "commit_sha", "owner", "repo"]],
    [/MILESTONE/i, ["milestone_number", "owner", "repo"]],
    [/LABEL/i, ["label_name", "owner", "repo"]],
    [/ASSIGNEE|COLLABORATOR|MEMBER/i, ["username", "login"]],
    [/USER/i, ["username", "login"]],
    [/ORG|TEAM/i, ["org", "team_slug"]],
    [/THREAD/i, ["thread_id"]],
    [/MESSAGE/i, ["message_id"]],
    [/DRAFT/i, ["draft_id", "thread_id"]],
    [/FILE|DOCUMENT/i, ["file_id"]],
    [/DRIVE/i, ["drive_id", "file_id"]],
    [/CALENDAR/i, ["calendar_id"]],
    [/EVENT/i, ["event_id", "calendar_id"]],
    [/FORK/i, ["owner", "repo"]],
    [/DEPLOYMENT/i, ["deployment_id", "owner", "repo"]],
    [/GIST/i, ["gist_id"]],
    [/HOOK/i, ["hook_id"]],
  ];

  for (const [pattern, fields] of nameInferences) {
    if (pattern.test(upper)) for (const f of fields) types.add(f);
  }

  return [...types].sort();
}

// Infer opaque required inputs for action tools from their name
// (Composio schemas are often sparse; this fills the gap)
function inferRequiredInputs(toolId: string, schemaRequired: string[]): string[] {
  const all = new Set(schemaRequired.map(norm));
  const upper = toolId.toUpperCase();

  // Almost all GitHub tools need owner + repo
  if (/^GITHUB_/.test(upper) && isActionTool(upper)) {
    all.add("owner");
    all.add("repo");
  }

  if (!isActionTool(toolId)) return [...all];

  // Sub-resource or targeted operations: infer the parent resource ID
  const ops: Array<[RegExp, string[]]> = [
    // Issue-level sub-resources
    [/ADD_ASSIGNEES_TO_AN_ISSUE|ADD_LABELS_TO_AN_ISSUE|REMOVE.*ASSIGNEES.*ISSUE|REMOVE.*LABELS.*ISSUE|LOCK_AN_ISSUE|UNLOCK_AN_ISSUE|CREATE_AN_ISSUE_COMMENT|UPDATE_AN_ISSUE|DELETE_AN_ISSUE|CLOSE_AN_ISSUE|REOPEN_AN_ISSUE|ADD_SUB_ISSUE|REMOVE_SUB_ISSUE/i, ["issue_number"]],
    [/UPDATE.*ISSUE_COMMENT|DELETE.*ISSUE_COMMENT/i, ["comment_id", "issue_number"]],
    // PR-level operations
    [/MERGE_A_PULL|UPDATE_A_PULL|CLOSE_A_PULL|REOPEN_A_PULL|REQUEST_REVIEWERS|REMOVE_REQUESTED_REVIEWERS|ADD_LABELS_TO_PULL|CREATE_A_REVIEW|SUBMIT_A_REVIEW|DISMISS_A_REVIEW|DELETE_A_REVIEW|UPDATE_A_REVIEW/i, ["pull_number"]],
    [/CREATE_A_REVIEW_COMMENT|UPDATE_A_REVIEW_COMMENT|DELETE_A_REVIEW_COMMENT|CREATE_A_REPLY/i, ["pull_number", "comment_id"]],
    // Branch operations
    [/DELETE_A_BRANCH|UPDATE.*BRANCH|RENAME_A_BRANCH/i, ["branch"]],
    // Release operations
    [/UPDATE_A_RELEASE|DELETE_A_RELEASE|UPDATE_A_RELEASE_ASSET|DELETE_A_RELEASE_ASSET/i, ["release_id"]],
    // Runner operations
    [/DELETE_A_SELF_HOSTED_RUNNER|UPDATE.*RUNNER|REMOVE_A_RUNNER/i, ["runner_id"]],
    // Workflow operations
    [/DISABLE.*WORKFLOW|ENABLE.*WORKFLOW|CREATE_A_WORKFLOW_DISPATCH/i, ["workflow_id"]],
    [/CANCEL_A_WORKFLOW_RUN|DELETE_A_WORKFLOW_RUN|RERUN.*WORKFLOW|GET_A_WORKFLOW_RUN/i, ["run_id"]],
    // Commit/SHA operations
    [/CREATE_A_COMMIT_STATUS|CREATE_A_COMMIT_COMMENT|GET_A_COMMIT/i, ["sha"]],
    // Milestone operations
    [/UPDATE_A_MILESTONE|DELETE_A_MILESTONE/i, ["milestone_number"]],
    // Deployment operations
    [/UPDATE_A_DEPLOYMENT|DELETE_A_DEPLOYMENT|CREATE_A_DEPLOYMENT_STATUS/i, ["deployment_id"]],
    // Installation operations
    [/DELETE_AN_INSTALLATION|SUSPEND_AN_INSTALLATION|UNSUSPEND_AN_INSTALLATION/i, ["installation_id"]],
    // Gmail operations
    [/DELETE_MESSAGE|ADD_LABEL_TO_EMAIL|REMOVE_LABEL.*EMAIL|BATCH_DELETE|BATCH_MODIFY|GET_MESSAGE|REPLY_TO_EMAIL|FORWARD_EMAIL|MOVE_MESSAGE|ARCHIVE_MESSAGE/i, ["message_id"]],
    [/GOOGLESUPER_CREATE_REPLY|GOOGLESUPER_DELETE_REPLY/i, ["message_id", "thread_id"]],
    [/DELETE_THREAD|MODIFY_THREAD|REPLY_TO_THREAD/i, ["thread_id"]],
    [/DELETE_DRAFT|CREATE_EMAIL_DRAFT/i, ["thread_id"]],
    // Drive operations
    [/DELETE_FILE|EDIT_FILE|COPY_FILE|MOVE_FILE|UPDATE_FILE|RENAME_FILE|ADD_FILE_SHARING|CREATE_SHORTCUT/i, ["file_id"]],
  ];

  for (const [pattern, fields] of ops) {
    if (pattern.test(upper)) for (const f of fields) all.add(f);
  }

  return [...all];
}

// ═══════════════════════════════════════════════════════════════
// Tool fetching with caching
// ═══════════════════════════════════════════════════════════════

async function fetchRawTools(): Promise<unknown> {
  if (existsSync(RAW_TOOLS_CACHE)) {
    console.log(`[cache] Loading raw tools from ${RAW_TOOLS_CACHE}`);
    const cached = await readFile(RAW_TOOLS_CACHE, "utf-8");
    return JSON.parse(cached);
  }
  const composio = new Composio();
  console.log("[fetch] Fetching tools from Composio API…");
  const rawPayload = await composio.tools.getRawComposioTools({
    toolkits: TOOLKITS,
    limit: MAX_TOOLS,
  });
  await writeFile(RAW_TOOLS_CACHE, JSON.stringify(rawPayload, null, 2), "utf-8");
  console.log(`[cache] Saved raw tools to ${RAW_TOOLS_CACHE}`);
  return rawPayload;
}

// ═══════════════════════════════════════════════════════════════
// Virtual source nodes for Google Super
// ═══════════════════════════════════════════════════════════════

const VIRTUAL_SOURCES: OutputNode[] = [
  {
    id: "GOOGLESUPER_MESSAGE_SOURCE",
    toolkit: "googlesuper",
    description: "Virtual source: resolves message_id by searching or listing Gmail messages.",
    category: "gmail",
    output_types: ["message_id"],
    required_inputs: [],
  },
  {
    id: "GOOGLESUPER_THREAD_SOURCE",
    toolkit: "googlesuper",
    description: "Virtual source: resolves thread_id by searching or listing Gmail threads.",
    category: "gmail",
    output_types: ["thread_id"],
    required_inputs: [],
  },
  {
    id: "GOOGLESUPER_FILE_SOURCE",
    toolkit: "googlesuper",
    description: "Virtual source: resolves file_id by searching or listing Google Drive files.",
    category: "drive",
    output_types: ["file_id"],
    required_inputs: [],
  },
];

// ═══════════════════════════════════════════════════════════════
// SEMANTIC edge patterns — workflow chains and intent-driven deps
// ═══════════════════════════════════════════════════════════════

type SemanticPattern = {
  from: RegExp;
  to: RegExp;
  via: string | null;
  rationale: string;
  trigger_condition: string;
};

const SEMANTIC_PATTERNS: SemanticPattern[] = [
  // ── GitHub: repo context before sub-resource creation ────────
  {
    from: /GITHUB_LIST_ACCESSIBLE_REPOSITORIES/i,
    to: /GITHUB_CREATE_AN_ISSUE$/i,
    via: "repo",
    rationale: "Agent lists accessible repositories to identify which repo to create the issue in before calling CREATE_AN_ISSUE.",
    trigger_condition: "when user describes a project or repo by name without the full owner/repo path",
  },
  {
    from: /GITHUB_LIST_ACCESSIBLE_REPOSITORIES/i,
    to: /GITHUB_CREATE_A_PULL_REQUEST$/i,
    via: "repo",
    rationale: "Agent enumerates accessible repositories to confirm the correct repo before opening a pull request.",
    trigger_condition: "when user provides a project description rather than an exact owner/repo",
  },
  {
    from: /GITHUB_LIST_BRANCHES$/i,
    to: /GITHUB_CREATE_A_PULL_REQUEST$/i,
    via: "branch",
    rationale: "Agent lists branches to identify head and base branch names before creating a pull request.",
    trigger_condition: "when user provides branch descriptions rather than exact names",
  },
  {
    from: /GITHUB_LIST_ACCESSIBLE_REPOSITORIES/i,
    to: /GITHUB_CREATE_A_BRANCH$/i,
    via: "repo",
    rationale: "Agent confirms the repo exists before creating a new branch within it.",
    trigger_condition: "when user refers to a repository by description rather than owner/repo slug",
  },
  {
    from: /GITHUB_LIST_REPOSITORY_ISSUES/i,
    to: /GITHUB_CREATE_AN_ISSUE_COMMENT/i,
    via: "issue_number",
    rationale: "Agent lists repository issues to find the correct issue_number before posting a comment.",
    trigger_condition: "when user refers to an issue by description or title",
  },
  {
    from: /GITHUB_LIST_PULL_REQUESTS$/i,
    to: /GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST/i,
    via: "pull_number",
    rationale: "Agent finds the target pull request number before creating an inline review comment.",
    trigger_condition: "when user identifies a PR by title rather than number",
  },
  {
    from: /GITHUB_LIST_COMMITS/i,
    to: /GITHUB_CREATE_A_COMMIT_COMMENT/i,
    via: "sha",
    rationale: "Agent looks up the commit SHA before posting a comment on a specific commit.",
    trigger_condition: "when user describes a commit by message rather than SHA",
  },
  {
    from: /GITHUB_LIST_RELEASES$/i,
    to: /GITHUB_UPLOAD_A_RELEASE_ASSET/i,
    via: "release_id",
    rationale: "Agent identifies the target release before uploading an asset to it.",
    trigger_condition: "when user refers to a release by tag name rather than its ID",
  },
  {
    from: /GITHUB_LIST_ACCESSIBLE_REPOSITORIES/i,
    to: /GITHUB_CREATE_A_RELEASE/i,
    via: "repo",
    rationale: "Agent confirms repository context before creating a new release.",
    trigger_condition: "when user describes a project without specifying the owner/repo path",
  },
  {
    from: /GITHUB_LIST_ACCESSIBLE_REPOSITORIES/i,
    to: /GITHUB_ADD_A_REPOSITORY_COLLABORATOR/i,
    via: "repo",
    rationale: "Agent identifies the target repository before adding a collaborator to it.",
    trigger_condition: "when user provides a project name rather than owner/repo",
  },
  // ── GitHub workflow chains ───────────────────────────────────
  {
    from: /GITHUB_CREATE_A_FORK/i,
    to: /GITHUB_CREATE_A_BRANCH/i,
    via: null,
    rationale: "After forking a repository, an agent creates a branch to stage changes before opening a pull request.",
    trigger_condition: "always — fork-then-branch is the standard open-source contribution workflow",
  },
  {
    from: /GITHUB_CREATE_A_BRANCH/i,
    to: /GITHUB_CREATE_A_PULL_REQUEST/i,
    via: "branch",
    rationale: "A branch must exist before a pull request can be opened from it.",
    trigger_condition: "always — branch name is required to open a PR",
  },
  {
    from: /GITHUB_LIST_ACCESSIBLE_REPOSITORIES/i,
    to: /GITHUB_CREATE_A_FORK/i,
    via: "repo",
    rationale: "Agent needs repo name and owner to fork; listing accessible repos provides this context.",
    trigger_condition: "when user provides partial repository info or a description",
  },
  {
    from: /GITHUB_LIST_ACCESSIBLE_REPOSITORIES/i,
    to: /GITHUB_DELETE_A_REPOSITORY/i,
    via: "repo",
    rationale: "Agent confirms repository identity before the irreversible delete operation.",
    trigger_condition: "always — safety confirmation before destructive operation",
  },
  // ── Issues ───────────────────────────────────────────────────
  {
    from: /GITHUB_LIST_ISSUES/i,
    to: /GITHUB_CREATE_AN_ISSUE_COMMENT/i,
    via: "issue_number",
    rationale: "Agent lists issues to discover the correct issue_number before posting a comment.",
    trigger_condition: "when user provides issue title/description but not its number",
  },
  {
    from: /GITHUB_LIST_ISSUES/i,
    to: /GITHUB_ADD_ASSIGNEES_TO_AN_ISSUE/i,
    via: "issue_number",
    rationale: "Agent identifies the target issue before assigning a user to it.",
    trigger_condition: "when user describes an issue but does not know its number",
  },
  {
    from: /GITHUB_LIST_ISSUES/i,
    to: /GITHUB_UPDATE_AN_ISSUE/i,
    via: "issue_number",
    rationale: "Agent needs the issue_number before updating issue metadata.",
    trigger_condition: "when user describes issue by title rather than number",
  },
  {
    from: /GITHUB_LIST_ISSUES/i,
    to: /GITHUB_ADD_LABELS_TO_AN_ISSUE/i,
    via: "issue_number",
    rationale: "Agent discovers the issue_number before applying labels.",
    trigger_condition: "when user describes issue but not its number",
  },
  {
    from: /GITHUB_CREATE_AN_ISSUE/i,
    to: /GITHUB_CREATE_AN_ISSUE_COMMENT/i,
    via: "issue_number",
    rationale: "After creating an issue the agent may immediately add additional context as a comment.",
    trigger_condition: "when agent creates issue and has supplementary information to add",
  },
  // ── Pull Requests ────────────────────────────────────────────
  {
    from: /GITHUB_LIST_PULL_REQUESTS/i,
    to: /GITHUB_MERGE_A_PULL_REQUEST/i,
    via: "pull_number",
    rationale: "Agent identifies the pull request to merge by listing open PRs.",
    trigger_condition: "when user wants to merge a PR by description rather than number",
  },
  {
    from: /GITHUB_LIST_PULL_REQUESTS/i,
    to: /GITHUB_UPDATE_A_PULL_REQUEST/i,
    via: "pull_number",
    rationale: "Agent finds the PR number before updating its metadata.",
    trigger_condition: "when user describes a PR but doesn't know its number",
  },
  {
    from: /GITHUB_LIST_PULL_REQUESTS/i,
    to: /GITHUB_CREATE_A_REVIEW/i,
    via: "pull_number",
    rationale: "Agent must find the PR number before submitting a code review.",
    trigger_condition: "when user wants to review a PR by description",
  },
  {
    from: /GITHUB_LIST_PULL_REQUESTS/i,
    to: /GITHUB_REQUEST_REVIEWERS/i,
    via: "pull_number",
    rationale: "Agent locates the PR number before requesting reviewers on it.",
    trigger_condition: "when user describes PR by title rather than number",
  },
  // ── Branches ─────────────────────────────────────────────────
  {
    from: /GITHUB_LIST_BRANCHES/i,
    to: /GITHUB_DELETE_A_BRANCH/i,
    via: "branch",
    rationale: "Agent verifies the branch exists and confirms the exact name before deleting.",
    trigger_condition: "always — safety check before destructive branch deletion",
  },
  {
    from: /GITHUB_LIST_BRANCHES/i,
    to: /GITHUB_MERGE_A_BRANCH/i,
    via: "branch",
    rationale: "Agent confirms source and target branch names before merging.",
    trigger_condition: "when user provides partial or ambiguous branch names",
  },
  // ── User / Collaborator ───────────────────────────────────────
  {
    from: /GITHUB_SEARCH_USERS/i,
    to: /GITHUB_ADD_A_REPOSITORY_COLLABORATOR/i,
    via: "username",
    rationale: "Agent resolves a person's full name or email to their GitHub username before adding as collaborator.",
    trigger_condition: "when user provides a human name or email rather than a GitHub handle",
  },
  {
    from: /GITHUB_SEARCH_USERS/i,
    to: /GITHUB_ADD_ASSIGNEES_TO_AN_ISSUE/i,
    via: "username",
    rationale: "Agent resolves a person's name to their GitHub handle before assigning them to an issue.",
    trigger_condition: "when user provides a person's name but not their GitHub username",
  },
  {
    from: /GITHUB_LIST_ORGANIZATION_MEMBERS/i,
    to: /GITHUB_ADD_A_REPOSITORY_COLLABORATOR/i,
    via: "username",
    rationale: "Agent enumerates org members to select the correct username for collaboration.",
    trigger_condition: "when adding an existing org member as a repo collaborator",
  },
  {
    from: /GITHUB_LIST_ASSIGNEES/i,
    to: /GITHUB_ADD_ASSIGNEES_TO_AN_ISSUE/i,
    via: "username",
    rationale: "Agent retrieves valid assignee usernames for the repository before assigning.",
    trigger_condition: "always — ensures only valid assignees are selected",
  },
  // ── Releases ─────────────────────────────────────────────────
  {
    from: /GITHUB_LIST_RELEASES/i,
    to: /GITHUB_UPDATE_A_RELEASE/i,
    via: "release_id",
    rationale: "Agent identifies the correct release before updating its metadata.",
    trigger_condition: "when user provides release name rather than its ID",
  },
  {
    from: /GITHUB_LIST_RELEASES/i,
    to: /GITHUB_DELETE_A_RELEASE/i,
    via: "release_id",
    rationale: "Agent confirms release identity before the irreversible deletion.",
    trigger_condition: "always — safety confirmation before destructive operation",
  },
  // ── Labels ───────────────────────────────────────────────────
  {
    from: /GITHUB_LIST_LABELS/i,
    to: /GITHUB_ADD_LABELS_TO_AN_ISSUE/i,
    via: "label_name",
    rationale: "Agent retrieves valid label names before applying them to an issue.",
    trigger_condition: "when user describes labels by description rather than exact name",
  },
  {
    from: /GITHUB_LIST_LABELS/i,
    to: /GITHUB_CREATE_A_LABEL/i,
    via: null,
    rationale: "Agent checks existing labels to avoid creating duplicates.",
    trigger_condition: "before creating a new label to verify it does not already exist",
  },
  // ── Milestones ───────────────────────────────────────────────
  {
    from: /GITHUB_LIST_MILESTONES/i,
    to: /GITHUB_UPDATE_AN_ISSUE/i,
    via: "milestone_number",
    rationale: "Agent looks up milestone number to assign it when updating an issue.",
    trigger_condition: "when user provides milestone title but not its number",
  },
  // ── Actions / Workflows ──────────────────────────────────────
  {
    from: /GITHUB_LIST_REPOSITORY_WORKFLOWS/i,
    to: /GITHUB_CREATE_A_WORKFLOW_DISPATCH/i,
    via: "workflow_id",
    rationale: "Agent must know the workflow ID to trigger a manual dispatch event.",
    trigger_condition: "when user provides workflow name but not its ID",
  },
  {
    from: /GITHUB_LIST_WORKFLOW_RUNS/i,
    to: /GITHUB_CANCEL_A_WORKFLOW_RUN/i,
    via: "run_id",
    rationale: "Agent identifies the running workflow to cancel it.",
    trigger_condition: "when user wants to cancel a run by workflow name",
  },
  {
    from: /GITHUB_LIST_WORKFLOW_RUNS/i,
    to: /GITHUB_DELETE_A_WORKFLOW_RUN/i,
    via: "run_id",
    rationale: "Agent identifies the workflow run before deleting its logs.",
    trigger_condition: "when user wants to delete logs for a specific run",
  },
  // ── Runners ──────────────────────────────────────────────────
  {
    from: /GITHUB_LIST_SELF_HOSTED_RUNNERS/i,
    to: /GITHUB_DELETE_A_SELF_HOSTED_RUNNER/i,
    via: "runner_id",
    rationale: "Agent verifies runner identity before removing it from the repository.",
    trigger_condition: "when user provides runner name but not its ID",
  },
  // ── Installations ─────────────────────────────────────────────
  {
    from: /GITHUB_LIST_APP_INSTALLATIONS/i,
    to: /GITHUB_DELETE_AN_INSTALLATION/i,
    via: "installation_id",
    rationale: "Agent identifies the app installation before revoking it.",
    trigger_condition: "when user provides app name but not installation ID",
  },
  {
    from: /GITHUB_LIST_APP_INSTALLATIONS/i,
    to: /GITHUB_SUSPEND_AN_INSTALLATION/i,
    via: "installation_id",
    rationale: "Agent identifies the installation to suspend.",
    trigger_condition: "when user provides app name but not installation ID",
  },
  // ── Gmail ────────────────────────────────────────────────────
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_DELETE_MESSAGE/i,
    via: "message_id",
    rationale: "Agent must obtain message_id before permanently deleting an email.",
    trigger_condition: "always — message_id is required and cannot be typed from memory",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_ADD_LABEL_TO_EMAIL/i,
    via: "message_id",
    rationale: "Agent resolves message_id before applying a label to an email.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_BATCH_DELETE_MESSAGES/i,
    via: "message_id",
    rationale: "Agent collects message_ids before issuing a batch delete operation.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_BATCH_MODIFY_MESSAGES/i,
    via: "message_id",
    rationale: "Agent collects message_ids before batch-modifying label assignments.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_REPLY_TO_EMAIL/i,
    via: "message_id",
    rationale: "Agent needs message_id to reply to a specific email thread.",
    trigger_condition: "when user wants to reply and only has subject/sender context",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_GET_MESSAGE/i,
    via: "message_id",
    rationale: "Agent resolves message_id before fetching the full email content.",
    trigger_condition: "when user identifies email by subject or sender rather than ID",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_MOVE_MESSAGE/i,
    via: "message_id",
    rationale: "Agent needs message_id to move an email to a different folder.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_ARCHIVE_MESSAGE/i,
    via: "message_id",
    rationale: "Agent needs message_id to archive an email.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_REMOVE_LABEL_FROM_EMAIL/i,
    via: "message_id",
    rationale: "Agent needs message_id to remove a label from an email.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_FORWARD_EMAIL/i,
    via: "message_id",
    rationale: "Agent needs message_id to forward an email.",
    trigger_condition: "when user describes the email by subject/sender",
  },
  {
    from: /GOOGLESUPER_THREAD_SOURCE/i,
    to: /GOOGLESUPER_DELETE_THREAD/i,
    via: "thread_id",
    rationale: "Agent must obtain thread_id before deleting a Gmail thread.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_THREAD_SOURCE/i,
    to: /GOOGLESUPER_MODIFY_THREAD/i,
    via: "thread_id",
    rationale: "Agent obtains thread_id before modifying label assignments on a thread.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_THREAD_SOURCE/i,
    to: /GOOGLESUPER_REPLY_TO_THREAD/i,
    via: "thread_id",
    rationale: "Agent needs thread_id to reply within a Gmail thread.",
    trigger_condition: "when user wants to reply inside a specific thread",
  },
  {
    from: /GOOGLESUPER_THREAD_SOURCE/i,
    to: /GOOGLESUPER_DELETE_DRAFT/i,
    via: "thread_id",
    rationale: "Draft replies are associated with threads; agent resolves thread_id first.",
    trigger_condition: "when deleting a draft reply within a thread",
  },
  {
    from: /GOOGLESUPER_THREAD_SOURCE/i,
    to: /GOOGLESUPER_ARCHIVE_THREAD/i,
    via: "thread_id",
    rationale: "Agent needs thread_id to archive a Gmail conversation thread.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_CREATE_REPLY/i,
    via: "message_id",
    rationale: "Agent resolves the message_id of the email to reply to before composing the reply.",
    trigger_condition: "when user wants to reply to a specific email described by subject or sender",
  },
  {
    from: /GOOGLESUPER_THREAD_SOURCE/i,
    to: /GOOGLESUPER_CREATE_REPLY/i,
    via: "thread_id",
    rationale: "Agent resolves thread_id to post a reply within the correct Gmail thread.",
    trigger_condition: "when user wants to reply inline to a thread conversation",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_DELETE_REPLY/i,
    via: "message_id",
    rationale: "Agent needs message_id to delete a specific reply in a Gmail thread.",
    trigger_condition: "when user identifies a reply by its content rather than its ID",
  },
  {
    from: /GOOGLESUPER_THREAD_SOURCE/i,
    to: /GOOGLESUPER_CREATE_EMAIL_DRAFT/i,
    via: "thread_id",
    rationale: "Agent fetches thread_id to create a draft reply within an existing Gmail thread.",
    trigger_condition: "when composing a draft reply in an existing thread",
  },
  {
    from: /GOOGLESUPER_MESSAGE_SOURCE/i,
    to: /GOOGLESUPER_CREATE_EMAIL_DRAFT/i,
    via: "message_id",
    rationale: "Agent needs message_id when creating a draft as a direct reply to a specific email.",
    trigger_condition: "when user wants to draft a reply to a particular email",
  },
  // ── Drive ────────────────────────────────────────────────────
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_DELETE_FILE/i,
    via: "file_id",
    rationale: "Agent must resolve file_id before deleting a Drive file.",
    trigger_condition: "always — file_id is required and cannot be guessed",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_EDIT_FILE/i,
    via: "file_id",
    rationale: "Agent needs file_id to edit the file's content.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_COPY_FILE/i,
    via: "file_id",
    rationale: "Agent needs source file_id to create a copy.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_COPY_FILE_ADVANCED/i,
    via: "file_id",
    rationale: "Agent needs source file_id for advanced copy with metadata options.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_ADD_FILE_SHARING_PREFERENCE/i,
    via: "file_id",
    rationale: "Agent needs file_id to modify sharing permissions on a Drive file.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_CREATE_SHORTCUT_TO_FILE/i,
    via: "file_id",
    rationale: "Agent needs the source file_id to create a Drive shortcut pointing to it.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_MOVE_FILE/i,
    via: "file_id",
    rationale: "Agent needs file_id to move the file to a different folder.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_UPDATE_FILE/i,
    via: "file_id",
    rationale: "Agent needs file_id to update file metadata.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_RENAME_FILE/i,
    via: "file_id",
    rationale: "Agent needs file_id to rename the file.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_SET_FILE_PERMISSION/i,
    via: "file_id",
    rationale: "Agent needs file_id before setting specific permissions on a Drive file.",
    trigger_condition: "always",
  },
  {
    from: /GOOGLESUPER_FILE_SOURCE/i,
    to: /GOOGLESUPER_REMOVE_FILE_PERMISSION/i,
    via: "file_id",
    rationale: "Agent needs file_id to remove a permission entry from the file.",
    trigger_condition: "always",
  },
];

// ═══════════════════════════════════════════════════════════════
// Primary resource extraction for SOFT edge matching
// ═══════════════════════════════════════════════════════════════

// Order matters: check compound resources first
const PRIMARY_RESOURCES = [
  "PULL_REQUEST", "WORKFLOW_RUN", "ISSUE_COMMENT", "REVIEW_COMMENT",
  "REPOSITORY", "RELEASE_ASSET", "DEPLOYMENT_STATUS",
  "BRANCH", "COMMIT", "RELEASE", "RUNNER", "WORKFLOW",
  "MILESTONE", "DEPLOYMENT", "INSTALLATION",
  "COLLABORATOR", "MEMBER",
  "ISSUE", "REVIEW", "LABEL", "TEAM", "GIST", "HOOK",
  "FORK", "STAR", "USER", "ORG",
  "THREAD", "MESSAGE", "DRAFT", "FILE", "FOLDER", "EVENT",
];

function findPrimaryResource(toolId: string): string | null {
  const upper = toolId.toUpperCase();
  for (const r of PRIMARY_RESOURCES) {
    if (upper.includes(r)) return r;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════
// Main graph builder
// ═══════════════════════════════════════════════════════════════

async function main(): Promise<void> {
  const t0 = Date.now();
  console.log(`[start] Dependency graph builder — ${new Date().toISOString()}`);

  // ── Fetch tools (with caching) ──────────────────────────────
  const rawPayload = await fetchRawTools();
  const rawTools = parseTools(rawPayload);
  if (rawTools.length === 0) {
    throw new Error("No tools returned. Check COMPOSIO_API_KEY and toolkit access.");
  }
  console.log(`[tools] Loaded ${rawTools.length} raw tools  (+${Date.now() - t0}ms)`);

  // ── Parse into OutputNode format ────────────────────────────
  const nodes: OutputNode[] = rawTools.map((tool, index) => {
    const id = tool.slug ?? tool.name ?? `tool_${index}`;
    const mergedIn = mergeSchemas(
      tool.input_parameters, tool.inputParameters,
      tool.input_schema, tool.parameters,
    );
    const mergedOut = mergeSchemas(
      tool.output_parameters, tool.outputParameters,
      tool.output_schema, tool.response_schema, tool.responseSchema,
    );
    const outFields = new Set<string>();
    collectAllFields(mergedOut, outFields);

    const schemaRequired = (mergedIn.required ?? []).map(norm);
    return {
      id,
      toolkit: getToolkit(tool, id),
      description: tool.description ?? "",
      category: getCategory(id),
      output_types: inferOutputTypes(id, outFields),
      required_inputs: inferRequiredInputs(id, schemaRequired),
    };
  });

  // Add virtual sources
  nodes.push(...VIRTUAL_SOURCES);
  console.log(`[nodes] Parsed ${nodes.length} nodes (incl. ${VIRTUAL_SOURCES.length} virtual)  (+${Date.now() - t0}ms)`);

  // ── Step 1: Build output type index ─────────────────────────
  // output_type (canonical) → [node_ids that produce it]
  const outputTypeIndex = new Map<string, string[]>();
  for (const node of nodes) {
    for (const ot of node.output_types) {
      const canonical = canonParam(ot);
      const bucket = outputTypeIndex.get(canonical) ?? [];
      bucket.push(node.id);
      outputTypeIndex.set(canonical, bucket);
    }
  }
  console.log(`[step1] Output type index: ${outputTypeIndex.size} types  (+${Date.now() - t0}ms)`);

  // ── Step 2: Classify inputs ──────────────────────────────────
  type ClassifiedNode = OutputNode & {
    opaqueInputs: string[];
    lookupableInputs: string[];
  };
  const classifiedNodes: ClassifiedNode[] = nodes.map((n) => ({
    ...n,
    opaqueInputs: n.required_inputs.filter(isOpaque),
    lookupableInputs: n.required_inputs.filter((f) => !isOpaque(f) && isLookupable(f)),
  }));

  const nodeById = new Map(classifiedNodes.map((n) => [n.id, n]));
  const edges: OutputEdge[] = [];
  const edgeKey = new Set<string>();

  function addEdge(e: OutputEdge): void {
    const key = `${e.from}→${e.to}|${e.dependency_type}`;
    if (!edgeKey.has(key)) {
      edgeKey.add(key);
      edges.push(e);
    }
  }

  // ── Step 3: HARD edges ───────────────────────────────────────
  // Source nodes (list/get) indexed by what opaque types they produce
  const hardSourceIndex = new Map<string, string[]>();
  for (const node of classifiedNodes) {
    if (!isSourceTool(node.id) && !node.id.includes("_SOURCE")) continue;
    for (const ot of node.output_types) {
      const canonical = canonParam(ot);
      if (!isOpaque(canonical) && !isOpaque(ot)) continue;
      const bucket = hardSourceIndex.get(canonical) ?? [];
      bucket.push(node.id);
      hardSourceIndex.set(canonical, bucket);
    }
  }

  let hardCount = 0;
  for (const target of classifiedNodes) {
    if (!isActionTool(target.id)) continue;

    for (const opaqueParam of target.opaqueInputs) {
      const canonical = canonParam(opaqueParam);
      const providers = hardSourceIndex.get(canonical) ?? [];

      for (const providerId of providers) {
        if (providerId === target.id) continue;
        const provider = nodeById.get(providerId);
        if (!provider) continue;
        // Same toolkit, except broadly-used concepts
        if (provider.toolkit !== target.toolkit && !["username", "owner"].includes(canonical)) continue;

        addEdge({
          from: providerId,
          to: target.id,
          via: opaqueParam,
          dependency_type: "HARD",
          rationale: `${providerId} produces ${canonical}, which is a required opaque identifier for ${target.id} — a value the agent cannot guess or fabricate.`,
          trigger_condition: `always — ${opaqueParam} must be obtained programmatically`,
        });
        hardCount++;
      }
    }
  }
  console.log(`[step3] HARD edges: ${hardCount}  (+${Date.now() - t0}ms)`);

  // ── Step 4: SOFT edges ───────────────────────────────────────
  // Pattern A: lookupable param → best LIST/GET source (list-before-act)
  const lookupSourceIndex = new Map<string, string[]>();
  for (const node of classifiedNodes) {
    if (!isSourceTool(node.id) && !node.id.includes("_SOURCE")) continue;
    for (const ot of node.output_types) {
      const canonical = canonParam(ot);
      if (!isLookupable(canonical) && !isLookupable(ot)) continue;
      const bucket = lookupSourceIndex.get(canonical) ?? [];
      bucket.push(node.id);
      lookupSourceIndex.set(canonical, bucket);
    }
  }

  // Track outgoing SOFT count per source to cap super-nodes
  const softOutgoing = new Map<string, number>();

  let softCount = 0;
  for (const target of classifiedNodes) {
    if (!isActionTool(target.id)) continue;

    for (const lkupParam of target.lookupableInputs) {
      const canonical = canonParam(lkupParam);
      const providers = lookupSourceIndex.get(canonical) ?? [];

      for (const providerId of providers) {
        if (providerId === target.id) continue;
        const provider = nodeById.get(providerId);
        if (!provider) continue;
        if (provider.toolkit !== target.toolkit && !["username"].includes(canonical)) continue;
        if ((softOutgoing.get(providerId) ?? 0) >= MAX_SOFT_OUTGOING) continue;
        // Skip if we already have a HARD edge between this pair
        if (edgeKey.has(`${providerId}→${target.id}|HARD`)) continue;

        addEdge({
          from: providerId,
          to: target.id,
          via: lkupParam,
          dependency_type: "SOFT",
          rationale: `An agent following best practices calls ${providerId} first to confirm the correct ${canonical} before executing ${target.id}.`,
          trigger_condition: `when the user provides a name or description rather than the exact ${lkupParam}`,
        });
        softOutgoing.set(providerId, (softOutgoing.get(providerId) ?? 0) + 1);
        softCount++;
      }
    }
  }

  // Pattern B: check-before-mutate (DELETE/UPDATE) using primary resource noun matching
  const softOutgoingB = new Map<string, number>();
  for (const target of classifiedNodes) {
    if (!isActionTool(target.id)) continue;
    const verb = getVerb(target.id);
    if (!verb || ["CREATE", "ADD", "SET", "SEND", "FORK", "STAR"].includes(verb)) {
      // For CREATE, only allow sub-resource creation
      if (verb !== "CREATE") continue;
      const upper = target.id.toUpperCase();
      const isSubResource =
        upper.includes("_COMMENT") || upper.includes("_REPLY") ||
        upper.includes("_LABEL") || upper.includes("_ASSIGNEE") ||
        upper.includes("_REVIEW") || upper.includes("_REACTION") ||
        upper.includes("_STATUS") || upper.includes("_DISPATCH");
      if (!isSubResource) continue;
    }

    const targetResource = findPrimaryResource(target.id);
    if (!targetResource) continue;

    for (const source of classifiedNodes) {
      if (source.id === target.id) continue;
      if (!isSourceTool(source.id)) continue;
      if (source.toolkit !== target.toolkit) continue;
      if ((softOutgoingB.get(source.id) ?? 0) >= MAX_SOFT_OUTGOING) continue;

      const sourceResource = findPrimaryResource(source.id);
      if (!sourceResource || sourceResource !== targetResource) continue;

      // Skip if HARD or SOFT A edge already covers this pair
      if (edgeKey.has(`${source.id}→${target.id}|HARD`)) continue;
      if (edgeKey.has(`${source.id}→${target.id}|SOFT`)) continue;

      const rationale =
        verb === "DELETE"
          ? `Agent reads ${source.id} to confirm the correct ${targetResource.toLowerCase()} target before the irreversible delete.`
          : verb === "MERGE"
          ? `Agent verifies ${targetResource.toLowerCase()} state via ${source.id} before merging.`
          : `Agent calls ${source.id} to read current ${targetResource.toLowerCase()} state before mutating it with ${target.id}.`;

      addEdge({
        from: source.id,
        to: target.id,
        via: null,
        dependency_type: "SOFT",
        rationale,
        trigger_condition:
          verb === "DELETE"
            ? "always — safety read before destructive operation"
            : "when the agent needs to confirm the resource exists and has the expected state",
      });
      softOutgoingB.set(source.id, (softOutgoingB.get(source.id) ?? 0) + 1);
      softCount++;
    }
  }
  console.log(`[step4] SOFT edges: ${softCount}  (+${Date.now() - t0}ms)`);

  // ── Step 5: SEMANTIC edges ───────────────────────────────────
  let semanticCount = 0;
  for (const pattern of SEMANTIC_PATTERNS) {
    const from = nodes.find((n) => pattern.from.test(n.id));
    const to = nodes.find((n) => pattern.to.test(n.id));
    if (!from || !to || from.id === to.id) continue;
    addEdge({
      from: from.id,
      to: to.id,
      via: pattern.via,
      dependency_type: "SEMANTIC",
      rationale: pattern.rationale,
      trigger_condition: pattern.trigger_condition,
    });
    semanticCount++;
  }
  console.log(`[step5] SEMANTIC edges: ${semanticCount}  (+${Date.now() - t0}ms)`);

  // ── Step 6: Validate & filter ────────────────────────────────
  const validEdges = edges.filter((e) => nodeById.has(e.from) && nodeById.has(e.to));
  const removed = edges.length - validEdges.length;
  if (removed > 0) console.log(`[step6] Removed ${removed} invalid edges`);

  // ── Quality summary ──────────────────────────────────────────
  const hCount = validEdges.filter((e) => e.dependency_type === "HARD").length;
  const sCount = validEdges.filter((e) => e.dependency_type === "SOFT").length;
  const semCount = validEdges.filter((e) => e.dependency_type === "SEMANTIC").length;
  const semPct = validEdges.length > 0 ? ((semCount / validEdges.length) * 100).toFixed(1) : "0";
  console.log(`[edges] HARD=${hCount}  SOFT=${sCount}  SEMANTIC=${semCount}  (${semPct}% semantic)  total=${validEdges.length}`);

  // Cluster quality check
  const clusterEdgeCounts = (category: string | null, toolkit: string | null): number =>
    validEdges.filter((e) => {
      const fn = nodeById.get(e.from);
      const tn = nodeById.get(e.to);
      if (category) return fn?.category === category || tn?.category === category;
      if (toolkit) return fn?.toolkit === toolkit || tn?.toolkit === toolkit;
      return false;
    }).length;

  console.log(
    `[quality] Gmail=${clusterEdgeCounts("gmail", null)} (≥15) | Drive=${clusterEdgeCounts("drive", null)} (≥12) | GitHub=${clusterEdgeCounts(null, "github")} (≥200)`,
  );

  // ── Build output graph ───────────────────────────────────────
  const outputGraph: OutputGraph = {
    metadata: {
      total_nodes: nodes.length,
      total_edges: validEdges.length,
      generated_at: new Date().toISOString(),
      toolkits: TOOLKITS,
    },
    nodes,
    edges: validEdges,
  };

  // ── Generate HTML ────────────────────────────────────────────
  const htmlContent = generateVisJsHtml(outputGraph);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  await Promise.all([
    writeFile("dependency_graph.json", JSON.stringify(outputGraph, null, 2), "utf-8"),
    writeFile("dependency_graph.html", htmlContent, "utf-8"),
  ]);

  console.log(`[done] Wrote dependency_graph.json + dependency_graph.html in ${elapsed}s`);
}

// ═══════════════════════════════════════════════════════════════
// vis.js HTML generator
// ═══════════════════════════════════════════════════════════════

function generateVisJsHtml(graph: OutputGraph): string {
  const categories = [...new Set(graph.nodes.map((n) => n.category))].sort();
  const toolkits = [...new Set(graph.nodes.map((n) => n.toolkit))].sort();

  const gmailEdges = graph.edges.filter((e) => {
    const fn = graph.nodes.find((n) => n.id === e.from);
    const tn = graph.nodes.find((n) => n.id === e.to);
    return fn?.category === "gmail" || tn?.category === "gmail";
  }).length;
  const driveEdges = graph.edges.filter((e) => {
    const fn = graph.nodes.find((n) => n.id === e.from);
    const tn = graph.nodes.find((n) => n.id === e.to);
    return fn?.category === "drive" || tn?.category === "drive";
  }).length;
  const ghEdges = graph.edges.filter((e) => {
    const fn = graph.nodes.find((n) => n.id === e.from);
    const tn = graph.nodes.find((n) => n.id === e.to);
    return fn?.toolkit === "github" || tn?.toolkit === "github";
  }).length;

  const nodesJson = JSON.stringify(
    graph.nodes.map((n) => ({
      id: n.id,
      label: n.id.replace(/^(GITHUB_|GOOGLESUPER_)/, ""),
      title: `<b>${n.id}</b><br/>Toolkit: ${n.toolkit} | Category: ${n.category}<br/><br/>${n.description.slice(0, 200)}${n.description.length > 200 ? "…" : ""}<br/><br/>Outputs: ${n.output_types.slice(0, 8).join(", ")}`,
      toolkit: n.toolkit,
      category: n.category,
      group: n.category,
    })),
  );

  const edgesJson = JSON.stringify(
    graph.edges.map((e, i) => ({
      id: i,
      from: e.from,
      to: e.to,
      label: e.via ?? "",
      title: `<b>${e.dependency_type}</b><br/><br/>${e.rationale}<br/><br/><i>When: ${e.trigger_condition}</i>`,
      dependency_type: e.dependency_type,
      dashes: e.dependency_type === "HARD" ? false : e.dependency_type === "SOFT" ? [8, 4] : [3, 3],
      color:
        e.dependency_type === "HARD"
          ? { color: "#1a1a1a", highlight: "#000", hover: "#333" }
          : e.dependency_type === "SOFT"
          ? { color: "#888", highlight: "#555", hover: "#666" }
          : { color: "#1565C0", highlight: "#0D47A1", hover: "#1976D2" },
      width: e.dependency_type === "HARD" ? 2 : 1,
    })),
  );

  const catFilters = categories
    .map(
      (c) =>
        `<label class="filter-label"><input type="checkbox" class="cat-cb" value="${c}" checked><span class="cat-pill cat-${c.replace(/[^a-z]/g, "_")}">${c}</span></label>`,
    )
    .join("\n");

  const tkFilters = toolkits
    .map(
      (tk) =>
        `<label class="filter-label"><input type="checkbox" class="tk-cb" value="${tk}" checked><span class="tk-pill">${tk}</span></label>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Composio Tool Dependency Graph</title>
<script src="https://unpkg.com/vis-network@9.1.9/standalone/umd/vis-network.min.js"></script>
<style>
*{box-sizing:border-box;margin:0;padding:0;}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f0f2f5;height:100vh;overflow:hidden;}
#header{background:linear-gradient(135deg,#1a1a2e 0%,#16213e 100%);color:#fff;padding:12px 20px;display:flex;align-items:center;gap:20px;flex-shrink:0;box-shadow:0 2px 8px rgba(0,0,0,.3);}
#header h1{font-size:1.15rem;font-weight:700;letter-spacing:-.01em;}
#stats{display:flex;gap:8px;flex-wrap:wrap;}
.stat-chip{background:rgba(255,255,255,.12);padding:3px 12px;border-radius:20px;font-size:.78rem;font-weight:500;}
.stat-chip.hard{background:#1a1a1a;color:#fff;}
.stat-chip.soft{background:#555;color:#fff;}
.stat-chip.sem{background:#1565C0;color:#fff;}
#layout{display:flex;height:calc(100vh - 52px);}
#sidebar{width:250px;background:#fff;border-right:1px solid #e0e0e0;overflow-y:auto;padding:14px;flex-shrink:0;display:flex;flex-direction:column;gap:16px;}
.section h3{font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#888;margin-bottom:8px;}
#search{width:100%;padding:7px 10px;border:1.5px solid #e0e0e0;border-radius:7px;font-size:.82rem;outline:none;transition:border .2s;}
#search:focus{border-color:#1565C0;}
.dep-btn{display:flex;align-items:center;gap:8px;padding:7px 10px;border:1.5px solid #e0e0e0;border-radius:7px;cursor:pointer;font-size:.82rem;background:#fff;transition:all .2s;width:100%;text-align:left;}
.dep-btn:hover{border-color:#1565C0;background:#f5f8ff;}
.dep-btn.on{background:#EBF5FB;border-color:#1565C0;color:#1565C0;font-weight:600;}
.dep-line{display:inline-block;width:24px;height:3px;border-radius:2px;flex-shrink:0;}
.dep-line.HARD{background:#1a1a1a;}
.dep-line.SOFT{background:repeating-linear-gradient(to right,#888 0 6px,transparent 6px 10px);height:2px;}
.dep-line.SEMANTIC{background:repeating-linear-gradient(to right,#1565C0 0 3px,transparent 3px 7px);height:2px;}
.filter-label{display:flex;align-items:center;gap:6px;font-size:.8rem;padding:3px 0;cursor:pointer;}
.filter-label input{cursor:pointer;}
.cat-pill,.tk-pill{padding:2px 8px;border-radius:10px;font-size:.75rem;background:#e0e0e0;color:#333;}
.cluster-stats{background:#f9f9f9;border-radius:8px;padding:10px;}
.cs-row{display:flex;justify-content:space-between;font-size:.8rem;padding:3px 0;color:#555;border-bottom:1px solid #eee;}
.cs-row:last-child{border:none;}
.cs-val{font-weight:700;color:#1a1a2e;}
.legend{display:flex;flex-direction:column;gap:6px;}
.leg-item{display:flex;align-items:center;gap:8px;font-size:.78rem;color:#555;}
#main{flex:1;position:relative;}
#graph-canvas{width:100%;height:100%;}
#info-panel{display:none;position:absolute;bottom:16px;right:16px;width:340px;background:#fff;border-radius:10px;padding:16px;box-shadow:0 4px 20px rgba(0,0,0,.15);border:1px solid #e0e0e0;font-size:.82rem;line-height:1.6;max-height:60vh;overflow-y:auto;}
#info-panel h4{font-size:.9rem;font-weight:700;color:#1a1a2e;margin-bottom:4px;}
.type-badge{display:inline-block;padding:2px 9px;border-radius:5px;font-size:.72rem;font-weight:700;letter-spacing:.04em;margin-bottom:8px;}
.type-badge.HARD{background:#1a1a1a;color:#fff;}
.type-badge.SOFT{background:#666;color:#fff;}
.type-badge.SEMANTIC{background:#1565C0;color:#fff;}
.via-tag{color:#555;font-size:.78rem;margin-bottom:8px;}
.close-x{position:absolute;top:10px;right:12px;cursor:pointer;font-size:1rem;color:#aaa;border:none;background:none;padding:2px 6px;}
.close-x:hover{color:#333;}
.node-meta{color:#888;font-size:.75rem;margin-bottom:6px;}
</style>
</head>
<body>
<div id="header">
  <h1>⬡ Composio Tool Dependency Graph</h1>
  <div id="stats">
    <span class="stat-chip">${graph.metadata.total_nodes} nodes</span>
    <span class="stat-chip hard">HARD: ${graph.edges.filter((e) => e.dependency_type === "HARD").length}</span>
    <span class="stat-chip soft">SOFT: ${graph.edges.filter((e) => e.dependency_type === "SOFT").length}</span>
    <span class="stat-chip sem">SEMANTIC: ${graph.edges.filter((e) => e.dependency_type === "SEMANTIC").length}</span>
    <span class="stat-chip">${graph.metadata.total_edges} total edges</span>
  </div>
</div>
<div id="layout">
  <div id="sidebar">
    <div class="section">
      <h3>Search</h3>
      <input id="search" type="text" placeholder="Filter tools…"/>
    </div>
    <div class="section">
      <h3>Edge Type</h3>
      <div style="display:flex;flex-direction:column;gap:5px;">
        <button class="dep-btn on" data-type="HARD"><span class="dep-line HARD"></span> HARD — required opaque ID</button>
        <button class="dep-btn on" data-type="SOFT"><span class="dep-line SOFT"></span> SOFT — best-practice check</button>
        <button class="dep-btn on" data-type="SEMANTIC"><span class="dep-line SEMANTIC"></span> SEMANTIC — workflow intent</button>
      </div>
    </div>
    <div class="section">
      <h3>Toolkit</h3>
      ${tkFilters}
    </div>
    <div class="section">
      <h3>Category</h3>
      ${catFilters}
    </div>
    <div class="section">
      <h3>Cluster Summary</h3>
      <div class="cluster-stats">
        <div class="cs-row"><span>Gmail</span><span class="cs-val">${gmailEdges} edges</span></div>
        <div class="cs-row"><span>Drive</span><span class="cs-val">${driveEdges} edges</span></div>
        <div class="cs-row"><span>GitHub (total)</span><span class="cs-val">${ghEdges} edges</span></div>
        <div class="cs-row"><span>Total nodes</span><span class="cs-val">${graph.metadata.total_nodes}</span></div>
        <div class="cs-row"><span>Total edges</span><span class="cs-val">${graph.metadata.total_edges}</span></div>
      </div>
    </div>
    <div class="section">
      <h3>Legend</h3>
      <div class="legend">
        <div class="leg-item"><span class="dep-line HARD" style="height:2px;background:#1a1a1a;"></span> HARD: solid black — opaque ID dependency</div>
        <div class="leg-item"><span class="dep-line SOFT"></span> SOFT: dashed grey — best-practice read</div>
        <div class="leg-item"><span class="dep-line SEMANTIC"></span> SEMANTIC: dotted blue — workflow intent</div>
      </div>
    </div>
  </div>
  <div id="main">
    <div id="graph-canvas"></div>
    <div id="info-panel">
      <button class="close-x" onclick="document.getElementById('info-panel').style.display='none'">✕</button>
      <div id="info-content"></div>
    </div>
  </div>
</div>
<script>
const ALL_NODES = ${nodesJson};
const ALL_EDGES = ${edgesJson};
const nodeMap = new Map(ALL_NODES.map(n => [n.id, n]));

let activeTypes = new Set(["HARD","SOFT","SEMANTIC"]);
let activeTks = new Set(${JSON.stringify(toolkits)});
let activeCats = new Set(${JSON.stringify(categories)});
let searchTerm = "";

const container = document.getElementById("graph-canvas");
let network = null;

const GROUP_COLORS = {
  repos:      {background:"#29B6F6", border:"#0277BD"},
  issues:     {background:"#EF5350", border:"#B71C1C"},
  pulls:      {background:"#AB47BC", border:"#6A1B9A"},
  comments:   {background:"#FF7043", border:"#BF360C"},
  branches:   {background:"#8D6E63", border:"#4E342E"},
  commits:    {background:"#78909C", border:"#37474F"},
  releases:   {background:"#26A69A", border:"#00796B"},
  runners:    {background:"#66BB6A", border:"#2E7D32"},
  actions:    {background:"#FFA726", border:"#E65100"},
  milestones: {background:"#D4E157", border:"#827717"},
  labels:     {background:"#26C6DA", border:"#00838F"},
  users:      {background:"#42A5F5", border:"#1565C0"},
  collaborators:{background:"#7E57C2", border:"#4527A0"},
  members:    {background:"#5C6BC0", border:"#283593"},
  orgs:       {background:"#EC407A", border:"#880E4F"},
  forks:      {background:"#4CAF50", border:"#1B5E20"},
  stars:      {background:"#FFCA28", border:"#F57F17"},
  installations:{background:"#80CBC4", border:"#004D40"},
  deployments:{background:"#CE93D8", border:"#6A1B9A"},
  gists:      {background:"#A5D6A7", border:"#1B5E20"},
  hooks:      {background:"#BCAAA4", border:"#4E342E"},
  github_misc:{background:"#B0BEC5", border:"#37474F"},
  gmail:      {background:"#42A5F5", border:"#0D47A1"},
  drive:      {background:"#66BB6A", border:"#1B5E20"},
  calendar:   {background:"#FFA726", border:"#E65100"},
  contacts:   {background:"#EC407A", border:"#880E4F"},
  misc:       {background:"#CFD8DC", border:"#607D8B"},
};

function buildData(){
  const vis_nodes = ALL_NODES.filter(n =>
    activeTks.has(n.toolkit) &&
    activeCats.has(n.category) &&
    (searchTerm === "" || n.id.toLowerCase().includes(searchTerm) || n.label.toLowerCase().includes(searchTerm))
  ).map(n => ({
    ...n,
    color: GROUP_COLORS[n.category] ?? {background:"#CFD8DC",border:"#607D8B"},
    font:{size:10,face:"system-ui"},
    borderWidth:1.5,
    shape:"dot",
    size:11,
  }));
  const ids = new Set(vis_nodes.map(n => n.id));
  const vis_edges = ALL_EDGES.filter(e =>
    activeTypes.has(e.dependency_type) && ids.has(e.from) && ids.has(e.to)
  );
  return {nodes: new vis.DataSet(vis_nodes), edges: new vis.DataSet(vis_edges)};
}

const OPTIONS = {
  edges:{
    arrows:{to:{enabled:true,scaleFactor:0.6}},
    font:{size:9,face:"system-ui",align:"middle"},
    smooth:{type:"curvedCW",roundness:0.12},
  },
  physics:{
    enabled:true,
    stabilization:{iterations:300,updateInterval:50},
    barnesHut:{gravitationalConstant:-9000,springLength:160,springConstant:0.04,damping:0.1},
  },
  interaction:{hover:true,tooltipDelay:150,navigationButtons:true,keyboard:{enabled:true}},
};

function render(){
  const data = buildData();
  if(network){
    network.setData(data);
  } else {
    network = new vis.Network(container, data, OPTIONS);
    network.on("click", function(params){
      const panel = document.getElementById("info-panel");
      const content = document.getElementById("info-content");
      if(params.edges.length > 0){
        const edge = ALL_EDGES.find(e => e.id === params.edges[0]);
        if(!edge) return;
        const fn = nodeMap.get(edge.from);
        const tn = nodeMap.get(edge.to);
        content.innerHTML = \`
          <span class="type-badge \${edge.dependency_type}">\${edge.dependency_type}</span>
          <h4>\${fn?.label||edge.from} → \${tn?.label||edge.to}</h4>
          \${edge.label ? \`<div class="via-tag">via <b>\${edge.label}</b></div>\` : ""}
          <div>\${edge.title.replace(/<b>/g,"<b>").replace(/<\\/b>/g,"</b>").replace(/<br\\/>/g,"<br/>").replace(/<i>/g,"<i>").replace(/<\\/i>/g,"</i>")}</div>
        \`;
        panel.style.display = "block";
      } else if(params.nodes.length > 0){
        const n = nodeMap.get(params.nodes[0]);
        if(!n) return;
        content.innerHTML = \`
          <h4>\${n.label}</h4>
          <div class="node-meta">\${n.toolkit} / \${n.category}</div>
          <div>\${n.title.replace(/<[^>]*>/g,"").replace(/&amp;/g,"&")}</div>
        \`;
        panel.style.display = "block";
      } else {
        panel.style.display = "none";
      }
    });
    network.once("stabilizationIterationsDone", function(){
      network.setOptions({physics:{enabled:false}});
    });
  }
}

// Filters
document.querySelectorAll(".dep-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const t = btn.dataset.type;
    if(activeTypes.has(t)){activeTypes.delete(t);btn.classList.remove("on");}
    else{activeTypes.add(t);btn.classList.add("on");}
    render();
  });
});
document.querySelectorAll(".tk-cb").forEach(cb => {
  cb.addEventListener("change", () => {
    activeTks = new Set([...document.querySelectorAll(".tk-cb:checked")].map(c => c.value));
    render();
  });
});
document.querySelectorAll(".cat-cb").forEach(cb => {
  cb.addEventListener("change", () => {
    activeCats = new Set([...document.querySelectorAll(".cat-cb:checked")].map(c => c.value));
    render();
  });
});
document.getElementById("search").addEventListener("input", e => {
  searchTerm = e.target.value.toLowerCase();
  render();
});

render();
</script>
</body>
</html>`;
}

// ═══════════════════════════════════════════════════════════════
// Subgraph extraction utility (bonus)
// ═══════════════════════════════════════════════════════════════

export function getSubgraph(graph: OutputGraph, toolId: string, depth = 2): OutputGraph {
  const target = graph.nodes.find((n) => n.id === toolId);
  if (!target) return { ...graph, metadata: { ...graph.metadata, total_nodes: 0, total_edges: 0 }, nodes: [], edges: [] };

  const visited = new Set<string>([toolId]);
  let frontier = new Set<string>([toolId]);

  for (let i = 0; i < depth; i++) {
    const next = new Set<string>();
    for (const edge of graph.edges) {
      if (frontier.has(edge.from)) next.add(edge.to);
      if (frontier.has(edge.to)) next.add(edge.from);
    }
    for (const n of next) visited.add(n);
    frontier = next;
  }

  const nodes = graph.nodes.filter((n) => visited.has(n.id));
  const edges = graph.edges.filter((e) => visited.has(e.from) && visited.has(e.to));
  return {
    metadata: { ...graph.metadata, total_nodes: nodes.length, total_edges: edges.length },
    nodes,
    edges,
  };
}

main().catch((err: unknown) => {
  console.error("[fatal]", err);
  process.exit(1);
});
