# build a tool dependency graph (60-120 mins)

we care about the quality and structure of the dependency relationships you discover

some actions need precursor actions before being able to execute them

a concrete example

1. the tool `GMAIL_REPLY_TO_THREAD` which needs a `thread_id`
2. which can be got by `GMAIL_LIST_THREADS` as an example, there could be other ways to get a `thread_id` too

a second more dense exmaple
the send email tool needs an email, if you give a name it should fetch the name from contacts and then you can send the email



when we agentically execute actions inside composio, we need to know either what info to get from the user or what other action we should take before we execute the action.

you are supposed to build a dependency graph for this

to keep this limited in scope, we expect you to only do it for [Google Super](https://docs.composio.dev/toolkits/googlesuper) and [Github](https://docs.composio.dev/toolkits/github)

the final submission should be a visualized dependency graph where i can see connection (this is not super important just should exist for me to see if graph with edges and nodes)

## get started

1. go to https://platform.composio.dev and get an api key
2. run `COMPOSIO_API_KEY=PUT_YOUR_KEY_HERE sh scaffold.sh` will give you an **openrouter-key**
3. check `src/index.ts` to see how to fetch full google raw tools (fastest way to run is https://bun.sh/)

## build dependency graph

1. install deps: `npm install`
2. ensure `.env` is present (created by `scaffold.sh`)
3. run graph builder: `npx tsx src/index.ts`
4. generated outputs:
   - `raw_tools.json` (cached raw composio payload; re-runs skip the API fetch)
   - `dependency_graph.json` (full graph in task.md output schema — nodes with `category`/`output_types`, edges with `dependency_type`/`rationale`/`trigger_condition`)
   - `dependency_graph.html` (interactive vis.js visualization — filterable by toolkit, category, and edge type; hover any edge to read its rationale)

### graph stats (latest run)
- ~1 003 tool nodes (GoogleSuper + GitHub + 3 virtual sources)
- **HARD** edges — required opaque IDs (sha, id, number) that must come from another tool
- **SOFT** edges — best-practice reads: list-before-act, check-before-mutate
- **SEMANTIC** edges — workflow intent chains (fork → branch → PR, message_source → delete_message, etc.)
- Gmail cluster: ≥ 22 edges | Drive cluster: ≥ 31 edges | GitHub cluster: ≥ 12 700 edges

you can implement this with whatever language you want, feel free to use language models and coding tools

## submit

once you are done use `sh upload.sh <your_email> [--skip-session]`

## agent session tracing (required by default)

- `upload.sh` collects recent local agent sessions into `agent-sessions/` before creating your submission zip.
- It includes recent activity from this task folder for Codex, Claude Code, OpenCode, and Cursor (90-minute window).
- If no recent sessions are found, interactive runs prompt you before continuing.
- Use `--skip-session` only if you explicitly want to upload without session tracing.

examples:

- `sh upload.sh your_email@example.com`
- `sh upload.sh your_email@example.com --skip-session`

NOTE:  Feel free to use LLM, you will be judged by the quality of output, eval...
