Start with the [server rules](../AGENTS.md). Use **eBuilder Server Planner** for a read-only plan.

In coding mode, open the [server feature skill](../.agents/skills/ebuilder-server-feature/SKILL.md) for language behavior or the [two-repo sync skill](../.agents/skills/ebuilder-yaml-sync/SKILL.md) for upstream work. If skills are not auto-discovered, read the linked file directly. A sync preview does not authorize writes.

For both sets of slash commands in Copilot CLI, start the session with `COPILOT_SKILLS_DIRS` pointing to the verified extension's `.agents/skills` directory. Check discovery with `copilot skill list`.
