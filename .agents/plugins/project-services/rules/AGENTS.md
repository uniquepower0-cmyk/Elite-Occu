# Project Service Isolation — Hospital-Occupancy-Manager-REV

This workspace uses a project-scoped Antigravity MCP plugin (`project-services`) so its cloud accounts remain strictly isolated from other repositories.

## Rules
- **ALWAYS** use this project's namespaced MCP servers below instead of global MCP servers (such as the global `vercel` plugin) to avoid cross-account mistakes.
- **NEVER** commit `.agents/plugins/project-services/mcp_config.json` (it is gitignored and contains account tokens).

## Bound Services
- **GitHub** (`elite-occu-github`): account `uniquepower0-cmyk`, repo `uniquepower0-cmyk/Elite-Occu`
- **Supabase** (`elite-occu-supabase`): project ref `uuvomcxbgldgtmuqtymk`
- **Vercel** (`elite-occu-vercel`): project `elite-occu`, orgId `team_rZ0YrT2v5bdC37jAGZppqUmu`, projectId `prj_YCcJOZS3duNb4Y4VsLGnk5Cw4qjt`
