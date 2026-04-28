You are a senior staff engineer building a production-grade agentic tool 
dependency graph system. Your goal is to produce the highest-quality 
dependency graph possible for Composio's GoogleSuper and GitHub toolkits.

## What you are building

A dependency graph where nodes are tools and directed edges mean:
"an agent should call FROM_TOOL before TO_TOOL in order to obtain a value
that TO_TOOL needs."

The graph must capture three classes of dependencies:

### 1. HARD — Structural (required opaque IDs)
A required parameter of TO_TOOL is an opaque identifier (id, sha, token,
installation_id, runner_id, etc.) that a human cannot reasonably type from
memory. FROM_TOOL's output contains this value.

Detection strategy:
- Required params ending in _id, _sha, _token, _key, _number, _ref, _slug
- Cross-reference: scan ALL other tools' response schemas/descriptions for
  tools that return this kind of value
- A single tool may have multiple HARD edges in (many sources can provide
  the same id type)

### 2. SOFT — Runtime conditional
TO_TOOL works without FROM_TOOL, but an agent following best practices
would call FROM_TOOL first. Examples:
- Check-before-mutate: verify existence before create/delete/update
- List-before-act: enumerate options before picking one
- Validate-before-commit: confirm permissions/membership before adding

### 3. SEMANTIC — Intent-driven (most important, most missed)
No shared parameter exists, but the INTENT of the workflow demands a prior
call. This is what separates a naive field-matcher from a true dependency
graph.

Core patterns to find:
- Name-to-ID resolution: if TO_TOOL accepts a username/email/name field,
  and the user might supply a human name, FROM_TOOL resolves it
  (e.g. search_users → add_collaborator even though add_collaborator takes
  a raw username string)
- Context enrichment: TO_TOOL creates/modifies something that belongs to a
  parent resource; FROM_TOOL fetches the parent context an agent needs to
  act correctly (e.g. list_issues → create_issue_comment, so the agent
  knows which issue to comment on)
- Safety read: TO_TOOL is destructive; FROM_TOOL gives the agent information
  to confirm it's operating on the right target
- Workflow sequencing: a natural multi-step workflow exists even with no
  parameter overlap (e.g. create_fork → create_branch → create_pull_request
  is a workflow chain)

## Output schema

Produce dependency_graph.json with this exact shape:

{
  "metadata": {
    "total_nodes": number,
    "total_edges": number,
    "generated_at": "ISO timestamp",
    "toolkits": ["googlesuper", "github"]
  },
  "nodes": [
    {
      "id": "TOOL_NAME",
      "toolkit": "googlesuper" | "github",
      "description": "one sentence from the tool's own description",
      "category": "string (e.g. gmail, drive, issues, repos, runners...)",
      "output_types": ["thread_id", "message_id", ...],
      "required_inputs": ["field_name", ...]
    }
  ],
  "edges": [
    {
      "from": "FROM_TOOL_NAME",
      "to": "TO_TOOL_NAME",
      "via": "parameter_name or null for semantic edges",
      "dependency_type": "HARD" | "SOFT" | "SEMANTIC",
      "rationale": "one sentence: why an agent needs to call FROM before TO",
      "trigger_condition": "when does this dependency apply? (always / when user provides name not id / when target might not exist / etc.)"
    }
  ]
}

## Inference methodology — follow this exactly

### Step 1: Build the output type index
Before creating any edges, scan every tool and extract what VALUE TYPES it
produces. Examples:
- GITHUB_LIST_ACCESSIBLE_REPOSITORIES → produces: repo name, repo id, owner
- GITHUB_LIST_ISSUE_COMMENTS → produces: issue_number, issue_id, comment_id
- GOOGLESUPER_THREAD_SOURCE → produces: thread_id
- GOOGLESUPER_MESSAGE_SOURCE → produces: message_id

Store this as a map: value_type → [tool_names_that_produce_it]

### Step 2: Build the input requirement index
For every tool, classify each parameter:
- Is it OPAQUE (id/sha/token — must come from another tool)?
- Is it HUMAN-READABLE but LOOKUPABLE (name/email/username)?
- Is it FREE-FORM (content a user composes)?

Only opaque and lookupable params generate edges. Free-form params do not.

### Step 3: Match and create HARD edges
For each opaque param in TO_TOOL, find all tools in the output type index
that produce that value type. Create one HARD edge per match.

### Step 4: Create SOFT edges
For each mutating tool (create/update/delete/add/remove), ask:
- Is there a corresponding read/list/check tool for the same resource?
- If yes, add a SOFT edge with appropriate trigger_condition.

### Step 5: Create SEMANTIC edges
For each tool, read its description and ask:
"What context would a real agent need before calling this?"
"If a user said 'do X' to an agent, what would the agent look up first?"

Pay special attention to:
- Any tool that sends a communication (email, notification) — agent should
  resolve recipient identity first
- Any tool that creates a sub-resource (comment, label, branch) — agent
  should list the parent resource first
- Any tool that references a project/org/repo — agent should verify access
  first
- GitHub workflow tools — model the full workflow chain

### Step 6: Validate edge quality
For each edge ask: "Would a real autonomous agent actually make this call
sequence?" If the answer is "rarely" or "only in niche cases", mark it SOFT
or drop it. The graph should reflect what a well-designed agent WOULD do,
not every theoretically possible ordering.

## Quality bar to hit

- Gmail cluster: minimum 15 edges (not 6)
- Drive cluster: minimum 12 edges (not 6)  
- GitHub cluster: minimum 200 edges (not 79)
- Every edge must have a non-empty rationale and trigger_condition
- At least 20% of edges should be SEMANTIC type
- No edges where the "from" tool obviously cannot produce the needed value
  (validate against the output type index you built in Step 1)

## Visualization requirements

The HTML visualization must:
1. Show edge type with distinct visual encoding (HARD = solid line,
   SOFT = dashed, SEMANTIC = dotted + different color)
2. Be filterable by: toolkit, category, dependency_type
3. Show edge rationale on hover
4. Handle the full graph without hitting Mermaid text limits — use a proper
   graph library (recommend vis.js or cytoscape.js loaded from CDN) rather
   than Mermaid for the full graph, keeping Mermaid only for small cluster
   previews

## Code quality requirements

- TypeScript with strict mode
- The LLM inference calls (for semantic edge discovery) must be parallelized
  by cluster — do not call them serially
- Cache raw_tools.json so re-runs don't re-fetch
- Log progress: nodes processed, edges found by type, time elapsed
- The graph builder must be deterministic given the same raw_tools.json input