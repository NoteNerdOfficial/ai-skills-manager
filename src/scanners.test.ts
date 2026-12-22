import { realpathSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { delimiter, join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DISABLED_DIRNAME, DISABLED_SUFFIX, installModFolder, promoteDevMod, setPluginDirListed, setPluginEnabled, toggleItemEnabled } from "./itemToggle";
import { isModGlobal, setModGlobal } from "./projectLink";
import { addRepoLinkTargets, makeEntryId, scanAllPlugins, scanMods, scanAllTools, scanBrokenSymlinks, scanProject, scanTool, stableEntryPath } from "./scanners";
import { PluginSource, ProjectWorkspace, ToolConfig, DEFAULT_TOOLS } from "./types";

function makeTool(pluginsRegistry: string, pluginsSettingsPath: string): ToolConfig {
  return {
    id: "claude-code",
    name: "Claude Code",
    icon: "asterisk",
    paths: { skill: "skills" },
    pluginsRegistry,
    pluginsSettingsPath,
  };
}

describe("scanAllPlugins", () => {
  let root: string;
  let registryPath: string;
  let settingsPath: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-plugin-scan-"));
    registryPath = join(root, "installed_plugins.json");
    settingsPath = join(root, "settings.json");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function installPlugin(key: string, repository?: string) {
    const installPath = join(root, "cache", key);
    mkdirSync(join(installPath, "skills", "my-skill"), { recursive: true });
    writeFileSync(join(installPath, "skills", "my-skill", "SKILL.md"), "---\nname: my-skill\n---\n");
    mkdirSync(join(installPath, ".claude-plugin"), { recursive: true });
    writeFileSync(join(installPath, ".claude-plugin", "plugin.json"), JSON.stringify({ name: key.split("@")[0], repository }));
    writeFileSync(
      registryPath,
      JSON.stringify({ plugins: { [key]: [{ installPath }] } })
    );
    return installPath;
  }

  it("reads a plugin's own github repository URL from its manifest", () => {
    installPlugin("foo@bar", "https://github.com/someone/foo");
    const { plugins } = scanAllPlugins([makeTool(registryPath, settingsPath)]);
    expect(plugins).toHaveLength(1);
    expect(plugins[0].repoUrl).toBe("https://github.com/someone/foo");
  });

  it("leaves repoUrl unset for a non-github or missing repository field", () => {
    installPlugin("foo@bar", "https://gitlab.com/someone/foo");
    const { plugins } = scanAllPlugins([makeTool(registryPath, settingsPath)]);
    expect(plugins[0].repoUrl).toBeUndefined();
  });

  it("defaults a plugin absent from enabledPlugins to enabled", () => {
    installPlugin("foo@bar");
    writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: {} }));
    const { plugins } = scanAllPlugins([makeTool(registryPath, settingsPath)]);
    expect(plugins[0].enabled).toBe(true);
  });

  it("reads an explicit false from enabledPlugins", () => {
    installPlugin("foo@bar");
    writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: { "foo@bar": false } }));
    const { plugins } = scanAllPlugins([makeTool(registryPath, settingsPath)]);
    expect(plugins[0].enabled).toBe(false);
  });

  it("forces every item's enabled to false when its plugin is disabled, regardless of its own folder", () => {
    installPlugin("foo@bar");
    writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: { "foo@bar": false } }));
    const { items } = scanAllPlugins([makeTool(registryPath, settingsPath)]);
    expect(items).toHaveLength(1);
    expect(items[0].enabled).toBe(false);
  });

  it("discovers Codex plugins from versioned cache folders and scans their commands folder", () => {
    const cache = join(root, "codex-cache", "openai-curated", "demo", "1.2.3");
    mkdirSync(join(cache, ".codex-plugin"), { recursive: true });
    writeFileSync(join(cache, ".codex-plugin", "plugin.json"), JSON.stringify({ name: "Demo", repository: "https://github.com/acme/demo" }));
    mkdirSync(join(cache, "commands"), { recursive: true });
    writeFileSync(join(cache, "commands", "ship.md"), "---\nname: ship\ndescription: Ship it\n---\n");

    const tool: ToolConfig = {
      id: "codex",
      name: "Codex",
      icon: "code-2",
      paths: { skill: "~/.codex/skills", command: "~/.codex/prompts", agent: "~/.codex/agents" },
      pluginsPaths: [join(root, "codex-cache")],
      pluginPaths: { command: "commands" },
    };
    const result = scanAllPlugins([tool]);
    expect(result.plugins).toEqual([
      expect.objectContaining({ id: "codex:openai-curated:demo", name: "Demo", enabled: true, repoUrl: "https://github.com/acme/demo" }),
    ]);
    expect(result.items).toEqual([
      expect.objectContaining({ name: "ship", type: "command", pluginId: "codex:openai-curated:demo", description: "Ship it" }),
    ]);
  });
});

describe("broken symlink scanning", () => {
  it("reports a dangling link without treating it as a normal item", () => {
    const root = mkdtempSync(join(tmpdir(), "skillmanager-broken-link-"));
    try {
      const skills = join(root, "skills");
      mkdirSync(skills);
      symlinkSync(join(root, "missing-skill"), join(skills, "missing-skill"), "dir");
      const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { skill: skills } };

      expect(scanAllTools([tool])).toEqual([]);
      expect(scanBrokenSymlinks([tool], [])).toEqual([
        expect.objectContaining({ path: join(skills, "missing-skill"), target: join(root, "missing-skill"), tool: "test", type: "skill" }),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ignores dangling links inside a .trash folder", () => {
    const root = mkdtempSync(join(tmpdir(), "skillmanager-trash-link-"));
    try {
      const skills = join(root, "skills");
      mkdirSync(join(skills, ".trash", "1791247866746-1961-PSyo88"), { recursive: true });
      symlinkSync(join(root, "missing-skill"), join(skills, ".trash", "1791247866746-1961-PSyo88", "missing-skill"), "dir");
      const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { skill: skills } };

      expect(scanBrokenSymlinks([tool], [])).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps two discovered paths to one real file as separate entries", () => {
    const root = mkdtempSync(join(tmpdir(), "skillmanager-shared-link-"));
    try {
      const target = join(root, "shared.md");
      const first = join(root, "one");
      const second = join(root, "two");
      writeFileSync(target, "---\nname: shared\n---\ncontent");
      mkdirSync(first);
      mkdirSync(second);
      symlinkSync(target, join(first, "shared.md"));
      symlinkSync(target, join(second, "shared.md"));
      const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { agent: first, command: second } };
      const items = scanAllTools([tool]);
      expect(items).toHaveLength(2);
      expect(new Set(items.map((item) => item.entryId)).size).toBe(2);
      expect(new Set(items.map((item) => item.realPath)).size).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("ruleAdditionalPaths / ruleAdditionalProjectPaths", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-rule-extra-paths-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("scans a tool's extra global rules directory recursively, ignoring a non-.md sibling", () => {
    const rulesDir = join(root, "rules");
    mkdirSync(join(rulesDir, "sub"), { recursive: true });
    writeFileSync(join(rulesDir, "a.md"), "---\nname: a\n---\n");
    writeFileSync(join(rulesDir, "sub", "b.md"), "---\nname: b\n---\n");
    writeFileSync(join(rulesDir, "c.md.bak-2026"), "stale backup, not a rule");

    const tool: ToolConfig = {
      id: "test",
      name: "Test",
      icon: "box",
      paths: {},
      ruleAdditionalPaths: [{ path: rulesDir, singleFile: false }],
    };

    const items = scanTool(tool);
    expect(items).toHaveLength(2);
    expect(new Set(items.map((item) => item.name))).toEqual(new Set(["a", "b"]));
    expect(items.every((item) => item.type === "rule")).toBe(true);
  });

  it("scans a tool's extra project-scoped rules directory the same way", () => {
    const projectRoot = join(root, "myproject");
    const rulesDir = join(projectRoot, ".claude", "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "a.md"), "content");

    const tool: ToolConfig = {
      id: "claude-code",
      name: "Claude Code",
      icon: "asterisk",
      paths: {},
      ruleAdditionalProjectPaths: [{ path: ".claude/rules", singleFile: false }],
    };
    const project: ProjectWorkspace = { id: "p1", name: "myproject", path: projectRoot };

    const items = scanProject([tool], project);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual(expect.objectContaining({ name: "a", type: "rule", projectId: "p1" }));
  });

  it("Claude Code's DEFAULT_TOOLS entry scans ~/.claude/rules and <project>/.claude/rules by default", async () => {
    // Regression guard for the actual fix: without a ruleAdditionalPaths default on the built-in
    // Claude Code tool entry, a rules/ folder next to CLAUDE.md was never scanned at all.
    const { DEFAULT_TOOLS } = await import("./types");
    const claudeCode = DEFAULT_TOOLS.find((tool) => tool.id === "claude-code");
    expect(claudeCode?.ruleAdditionalPaths).toEqual([{ path: "~/.claude/rules", singleFile: false }]);
    expect(claudeCode?.ruleAdditionalProjectPaths).toEqual([{ path: ".claude/rules", singleFile: false }]);
  });

  it("Codex's DEFAULT_TOOLS entry scans AGENTS.md as a single global and project rule", async () => {
    const { DEFAULT_TOOLS } = await import("./types");
    const codex = DEFAULT_TOOLS.find((tool) => tool.id === "codex");
    expect(codex?.paths.rule).toBe("~/.codex/AGENTS.md");
    expect(codex?.projectPaths?.rule).toBe("AGENTS.md");
    expect(codex?.singleFileRule).toBe(true);
    expect(codex?.memoryPath).toBeUndefined();
    expect(codex?.projectMemoryPath).toBeUndefined();
  });
});

describe("index/readme-like flat files are excluded from skill/agent/command, kept for rule", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-index-exclusion-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("a skills folder with an index/readme sibling only lists the real skill", () => {
    const skillsDir = join(root, "skills");
    mkdirSync(join(skillsDir, "demo-skill"), { recursive: true });
    writeFileSync(join(skillsDir, "demo-skill", "SKILL.md"), "---\nname: demo-skill\n---\n");
    writeFileSync(join(skillsDir, "skills_index.md"), "auto-generated index, not a skill");
    writeFileSync(join(skillsDir, "README.md"), "documents this folder, not a skill");
    writeFileSync(join(skillsDir, "notes-index.md"), "another index-style file");

    const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { skill: skillsDir } };
    const items = scanTool(tool);

    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("demo-skill");
  });

  it("a skills folder skips removed skills parked in a .trash folder", () => {
    const skillsDir = join(root, "skills");
    mkdirSync(join(skillsDir, "demo-skill"), { recursive: true });
    writeFileSync(join(skillsDir, "demo-skill", "SKILL.md"), "---\nname: demo-skill\n---\n");
    for (const trash of [".trash", ".Trash"]) {
      mkdirSync(join(skillsDir, trash, "1791247866746-1961-PSyo88", "old-skill"), { recursive: true });
      writeFileSync(join(skillsDir, trash, "1791247866746-1961-PSyo88", "old-skill", "SKILL.md"), "---\nname: old-skill\n---\n");
    }

    const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { skill: skillsDir } };
    expect(scanTool(tool).map((item) => item.name)).toEqual(["demo-skill"]);
  });

  it("a commands folder keeps a real command and drops README.md", () => {
    const commandsDir = join(root, "commands");
    mkdirSync(commandsDir, { recursive: true });
    writeFileSync(join(commandsDir, "deploy.md"), "---\nname: deploy\n---\n");
    writeFileSync(join(commandsDir, "README.md"), "documents this folder, not a command");

    const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { command: commandsDir } };
    const items = scanTool(tool);

    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("deploy");
  });

  it("a rules folder keeps README.md, since a tool's rules loader reads every .md in it", () => {
    const rulesDir = join(root, "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "README.md"), "---\nname: README\n---\nactually a rule file here");

    const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { rule: rulesDir } };
    const items = scanTool(tool);

    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("README");
  });
});

describe("disabled flat files", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-disabled-suffix-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("lists a suffixed disabled command under its own name and keeps its enabled entryId", () => {
    const commandsDir = join(root, "commands");
    mkdirSync(commandsDir, { recursive: true });
    writeFileSync(join(commandsDir, "deploy.md"), "---\nname: deploy\n---\n");
    const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { command: commandsDir } };
    const [enabled] = scanTool(tool);

    toggleItemEnabled({ ...enabled, tags: [], favorite: false, collections: [] });
    const [disabled] = scanTool(tool);

    expect(disabled.sourcePath).toBe(join(commandsDir, DISABLED_DIRNAME, `deploy.md${DISABLED_SUFFIX}`));
    expect(disabled.name).toBe("deploy");
    expect(disabled.enabled).toBe(false);
    expect(disabled.entryId).toBe(enabled.entryId);
  });
});

describe("Codex cached plugins and config.toml", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-codex-plugins-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function cachePlugin(marketplace: string, name: string) {
    mkdirSync(join(root, "cache", marketplace, name, "abc123", ".codex-plugin"), { recursive: true });
  }

  function codexTool(pluginsConfigToml?: string): ToolConfig {
    return {
      id: "codex",
      name: "Codex",
      icon: "code-2",
      paths: { skill: join(root, "skills") },
      pluginsPaths: [join(root, "cache")],
      pluginsConfigToml,
    };
  }

  it("enables only plugins config.toml lists, and honors enabled = false", () => {
    cachePlugin("openai-curated", "figma");
    cachePlugin("openai-curated", "linear");
    cachePlugin("openai-curated-remote", "figma");
    const configPath = join(root, "config.toml");
    writeFileSync(
      configPath,
      [
        'model = "gpt-5"',
        '[plugins."figma@openai-curated"]',
        "enabled = true",
        "",
        '[plugins."linear@openai-curated"]',
        "enabled = false # turned off",
        "[mcp_servers.other]",
        "enabled = true",
      ].join("\n")
    );

    const { plugins } = scanAllPlugins([codexTool(configPath)]);
    const enabledById = Object.fromEntries(plugins.map((p) => [p.id, p.enabled]));

    expect(enabledById).toEqual({
      "codex:openai-curated:figma": true,
      "codex:openai-curated:linear": false,
      "codex:openai-curated-remote:figma": false,
    });
  });

  it("treats every cached plugin as enabled when config.toml is missing", () => {
    cachePlugin("openai-curated", "figma");

    const { plugins } = scanAllPlugins([codexTool(join(root, "missing.toml"))]);

    expect(plugins.map((p) => p.enabled)).toEqual([true]);
  });
});

describe("install-side entryId", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-install-id-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("matches the scanner's entryId for a folder skill and a flat command, so install metadata lands on the real note", () => {
    // InstallFromGitHubModal computes this ID itself to record sourceRepo right after install.
    const skillsDir = join(root, "skills");
    const commandsDir = join(root, "commands");
    mkdirSync(join(skillsDir, "pdf-editing"), { recursive: true });
    mkdirSync(commandsDir, { recursive: true });
    const manifest = join(skillsDir, "pdf-editing", "SKILL.md");
    const command = join(commandsDir, "deploy.md");
    writeFileSync(manifest, "---\nname: PDF Editing\n---\n");
    writeFileSync(command, "---\nname: Deploy\n---\n");
    const tool: ToolConfig = { id: "test", name: "Test", icon: "box", paths: { skill: skillsDir, command: commandsDir } };

    const ids = new Set(scanTool(tool).map((item) => item.entryId));

    expect(ids.has(makeEntryId("test", "skill", null, null, "pdf-editing", stableEntryPath(manifest)))).toBe(true);
    expect(ids.has(makeEntryId("test", "command", null, null, "deploy", stableEntryPath(command)))).toBe(true);
  });
});

describe("Rovo skill scanning", () => {
  let root: string;
  const tools = DEFAULT_TOOLS.filter((tool) => ["rovo-cli", "rovo-dev-cli", "global"].includes(tool.id));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-rovo-"));
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    expect(homedir()).toBe(root);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function writeSkill(base: string, folder: string, name: string) {
    const dir = join(base, folder, "skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Example skill\n---\n`);
  }

  it("keeps the two personal skill folders distinct and lists shared skills once", () => {
    expect(scanAllTools(tools)).toEqual([]);
    writeSkill(root, ".rovo", "review");
    writeSkill(root, ".rovodev", "deploy");
    writeSkill(root, ".agents", "shared");
    writeFileSync(join(root, ".rovo", "skills", "README.md"), "# Notes");

    expect(scanAllTools(tools).map((item) => [item.tool, item.name]).sort()).toEqual([
      ["global", "shared"],
      ["rovo-cli", "review"],
      ["rovo-dev-cli", "deploy"],
    ]);
  });

  it("only scans the documented Rovo Dev CLI project folder", () => {
    const project = { id: "demo", name: "Demo", path: join(root, "project") };
    writeSkill(project.path, ".rovodev", "review");
    writeSkill(project.path, ".rovo", "unconfirmed");

    expect(scanProject(tools, project)).toEqual([
      expect.objectContaining({ tool: "rovo-dev-cli", type: "skill", name: "review", projectId: project.id }),
    ]);
  });
});

describe("Antigravity scanning", () => {
  let root: string;
  let project: ProjectWorkspace;
  let antigravityTool: ToolConfig;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-antigravity-"));
    project = { id: "proj-ag", name: "Antigravity Project", path: join(root, "project") };
    mkdirSync(project.path, { recursive: true });
    antigravityTool = DEFAULT_TOOLS.find((t) => t.id === "antigravity")!;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("scans project skills from .agents/skills", () => {
    const skillDir = join(project.path, ".agents", "skills", "deploy-helper");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: deploy-helper\ndescription: Deployment helper\n---\n");

    const items = scanProject([antigravityTool], project);
    const skill = items.find((i) => i.name === "deploy-helper" && i.type === "skill");
    expect(skill).toBeDefined();
    expect(skill?.tool).toBe("antigravity");
    expect(skill?.projectId).toBe(project.id);
  });

  it("scans project agents from .agents/agents", () => {
    const agentsDir = join(project.path, ".agents", "agents");
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(join(agentsDir, "reviewer.md"), "---\nname: Code Reviewer\ndescription: Reviews code\n---\n");

    const items = scanProject([antigravityTool], project);
    const agent = items.find((i) => i.name === "Code Reviewer" && i.type === "agent");
    expect(agent).toBeDefined();
    expect(agent?.tool).toBe("antigravity");
  });

  it("scans project workflows from .agents/workflows as commands", () => {
    const workflowsDir = join(project.path, ".agents", "workflows");
    mkdirSync(workflowsDir, { recursive: true });
    writeFileSync(join(workflowsDir, "audit.md"), "---\nname: Audit\ndescription: Runs audit\n---\n");

    const items = scanProject([antigravityTool], project);
    const cmd = items.find((i) => i.name === "Audit" && i.type === "command");
    expect(cmd).toBeDefined();
    expect(cmd?.tool).toBe("antigravity");
  });

  it("scans project rules from .agents/rules as well as GEMINI.md and AGENTS.md root files", () => {
    const rulesDir = join(project.path, ".agents", "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "style.md"), "---\nname: Style Guide\n---\nRules here");
    writeFileSync(join(project.path, "GEMINI.md"), "# Project Gemini Rules");
    writeFileSync(join(project.path, "AGENTS.md"), "# Project Agent Rules");

    const items = scanProject([antigravityTool], project);
    const ruleNames = items.filter((i) => i.type === "rule").map((i) => i.name);
    expect(ruleNames).toContain("Style Guide");
    expect(ruleNames).toContain("GEMINI");
    expect(ruleNames).toContain("AGENTS");
  });
});


describe("source repo workspaces", () => {
  it("lists a repo's own skill folders (nested too) and its mods, but not its loose docs", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "skillmanager-repo-scan-")));
    try {
      const repo = join(root, "skills-repo");
      mkdirSync(join(repo, "alpha"), { recursive: true });
      writeFileSync(join(repo, "alpha", "SKILL.md"), "---\nname: alpha\ndescription: A\n---\n");
      mkdirSync(join(repo, "group", "beta"), { recursive: true });
      writeFileSync(join(repo, "group", "beta", "SKILL.md"), "---\nname: beta\ndescription: B\n---\n");
      writeFileSync(join(repo, "CONTRIBUTING.md"), "# docs");
      const mod = join(repo, "pane");
      mkdirSync(join(mod, ".claude-plugin"), { recursive: true });
      mkdirSync(join(mod, "hooks"), { recursive: true });
      writeFileSync(join(mod, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "pane" }));
      writeFileSync(join(mod, "hooks", "hooks.json"), JSON.stringify({ modules: ["./register.tsx"] }));
      const tool: ToolConfig = { id: "claude-code", name: "Claude Code", icon: "asterisk", paths: { skill: join(root, "global") }, devModsPath: join(root, "dev"), pluginsSettingsPath: join(root, "missing.json") };
      const project = { id: "r", name: "skills-repo", path: repo, sourceRepoToolId: "claude-code" };

      expect(scanProject([tool], project).map((i) => i.name).sort()).toEqual(["alpha", "beta"]);
      expect(scanProject([tool], { ...project, sourceRepoToolId: undefined })).toEqual([]);
      expect(scanMods([tool], [], [project]).filter((m) => m.origin === "repo")).toMatchObject([{ name: "pane", projectId: "r", enabled: false }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("source repo agents, commands and link targets", () => {
  it("lists agents and commands from a repo's plugin-style folders, and a linked file kept elsewhere in it", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "skillmanager-repo-types-")));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, "agents"), { recursive: true });
      writeFileSync(join(repo, "agents", "reviewer.md"), "---\nname: reviewer\ndescription: R\n---\n");
      mkdirSync(join(repo, "commands"), { recursive: true });
      writeFileSync(join(repo, "commands", "ship.md"), "---\ndescription: S\n---\n");
      writeFileSync(join(repo, "loose-agent.md"), "---\nname: loose\ndescription: L\n---\n");
      writeFileSync(join(repo, "README.md"), "# docs");
      const globalAgents = join(root, "home", "agents");
      mkdirSync(globalAgents, { recursive: true });
      symlinkSync(join(repo, "loose-agent.md"), join(globalAgents, "loose-agent.md"));
      const tool: ToolConfig = { id: "claude-code", name: "Claude Code", icon: "asterisk", paths: { agent: globalAgents, command: join(root, "home", "commands") } };
      const project = { id: "r", name: "repo", path: repo, sourceRepoToolId: "claude-code" };

      const repoItems = scanProject([tool], project);
      expect(repoItems.map((i) => [i.type, i.name]).sort()).toEqual([["agent", "reviewer"], ["command", "ship"]]);

      const globalItems = scanTool(tool);
      const added = addRepoLinkTargets([...globalItems, ...repoItems], [project]);
      expect(added).toMatchObject([{ type: "agent", name: "loose", projectId: "r", sourcePath: join(repo, "loose-agent.md") }]);
      expect(addRepoLinkTargets([...globalItems, ...repoItems, ...added], [project])).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("scanMods", () => {
  let root: string;
  // A Claude Code shell exports CLAUDE_CODE_PLUGIN_DIRS from its settings, which scanMods falls
  // back to; without clearing it, tests run there pick up the real mods.
  let savedEnv: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "skillmanager-mod-scan-"));
    savedEnv = process.env.CLAUDE_CODE_PLUGIN_DIRS;
    delete process.env.CLAUDE_CODE_PLUGIN_DIRS;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    if (savedEnv === undefined) delete process.env.CLAUDE_CODE_PLUGIN_DIRS;
    else process.env.CLAUDE_CODE_PLUGIN_DIRS = savedEnv;
  });

  function writePlugin(path: string, name: string, hooks?: object) {
    mkdirSync(join(path, ".claude-plugin"), { recursive: true });
    writeFileSync(join(path, ".claude-plugin", "plugin.json"), JSON.stringify({ name, version: "0.1.0", description: `${name} desc` }));
    if (hooks) {
      mkdirSync(join(path, "hooks"), { recursive: true });
      writeFileSync(join(path, "hooks", "hooks.json"), JSON.stringify(hooks));
    }
  }

  it("lists an installed plugin with a hooks module as a mod, and skips plain plugins", () => {
    writePlugin(join(root, "tally"), "tally", { modules: ["./register.tsx"] });
    writePlugin(join(root, "plain"), "plain", { hooks: {} });
    const plugins: PluginSource[] = [
      { id: "tally@m", name: "tally", group: "m", path: join(root, "tally"), toolId: "claude-code", enabled: false },
      { id: "plain@m", name: "plain", group: "m", path: join(root, "plain"), toolId: "claude-code", enabled: true },
    ];
    const mods = scanMods([], plugins);
    expect(mods).toHaveLength(1);
    expect(mods[0]).toMatchObject({ id: "tally@m", origin: "installed", pluginId: "tally@m", enabled: false, description: "tally desc" });
  });

  it("finds dev mods one session folder deep under devModsPath", () => {
    const devRoot = join(root, "dev-mods");
    writePlugin(join(devRoot, "session-1", "band"), "band", { modules: ["./register.tsx"] });
    writePlugin(join(devRoot, "session-1", "notmod"), "notmod");
    const tool: ToolConfig = { id: "claude-code", name: "Claude Code", icon: "asterisk", paths: {}, devModsPath: devRoot };
    const mods = scanMods([tool], []);
    expect(mods).toHaveLength(1);
    expect(mods[0]).toMatchObject({ name: "band", origin: "dev", version: "0.1.0", enabled: true });
  });

  describe("plugin-dir toggle and promote", () => {
    let savedHome: string | undefined;
    let settingsPath: string;
    let tool: ToolConfig;
    beforeEach(() => {
      savedHome = process.env.HOME;
      process.env.HOME = join(root, "home");
      settingsPath = join(root, "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ permissions: { allow: ["Bash"] } }));
      tool = { id: "claude-code", name: "Claude Code", icon: "asterisk", paths: {}, devModsPath: join(root, "dev-mods"), pluginsSettingsPath: settingsPath };
    });
    afterEach(() => {
      process.env.HOME = savedHome;
    });
    const readSettings = () => JSON.parse(readFileSync(settingsPath, "utf-8")) as { env?: Record<string, string>; permissions?: unknown };

    it("turns a plugin-dir mod off and on, listing it as off from the record", () => {
      const a = join(root, "mods", "a");
      const b = join(root, "mods", "b");
      writePlugin(a, "a", { modules: ["./register.tsx"] });
      writePlugin(b, "b", { modules: ["./register.tsx"] });
      writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: [a, b].join(delimiter), OTHER: "1" } }));

      setPluginDirListed(tool, a, false);
      expect(readSettings().env).toEqual({ CLAUDE_CODE_PLUGIN_DIRS: b, OTHER: "1" });
      expect(scanMods([tool], [], [], { "claude-code": [a] })).toMatchObject([
        { name: "b", enabled: true },
        { name: "a", origin: "plugin-dir", enabled: false, id: a },
      ]);

      setPluginDirListed(tool, b, false);
      expect(readSettings().env).toEqual({ OTHER: "1" });
      setPluginDirListed(tool, a, true);
      expect(readSettings().env?.CLAUDE_CODE_PLUGIN_DIRS).toBe(a);
      expect(scanMods([tool], [], [], { "claude-code": [a] })).toMatchObject([{ name: "a", enabled: true }]);
    });

    it("reads a mod's on/off from its enabledPlugins key, and switches it without unlisting", () => {
      const a = join(root, "mods", "a");
      const b = join(root, "skills", "b");
      writePlugin(a, "a", { modules: ["./register.tsx"] });
      writePlugin(b, "b", { modules: ["./register.tsx"] });
      writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: a }, enabledPlugins: { "a@inline": false } }));
      const withSkills: ToolConfig = { ...tool, paths: { skill: join(root, "skills") } };
      expect(scanMods([withSkills], [])).toMatchObject([
        { name: "a", origin: "plugin-dir", enabledKey: "a@inline", enabled: false },
        { name: "b", origin: "skill", enabledKey: "b@skills-dir", enabled: true },
      ]);

      setPluginEnabled(withSkills, "b@skills-dir", false);
      setPluginEnabled(withSkills, "a@inline", true);
      expect(readSettings().env).toEqual({ CLAUDE_CODE_PLUGIN_DIRS: a });
      expect(scanMods([withSkills], [])).toMatchObject([
        { name: "a", enabled: true },
        { name: "b", enabled: false },
      ]);
    });

    it("makes a mod Global through ~/mods: listed as is from inside it, through a new link from elsewhere", () => {
      const home = join(root, "home");
      const repo = realpathSync(root);
      // ~/mods is a link to a repo, like ~/mods -> ~/Documents/Repos/mods.
      const inside = join(repo, "Repos", "mods", "inside");
      const elsewhere = join(repo, "Repos", "other", "pane");
      writePlugin(inside, "inside", { modules: ["./register.tsx"] });
      writePlugin(elsewhere, "pane", { modules: ["./register.tsx"] });
      mkdirSync(home, { recursive: true });
      symlinkSync(join(repo, "Repos", "mods"), join(home, "mods"));
      const asMod = (path: string, name: string) => ({ id: path, name, path, realPath: path, toolId: "claude-code", origin: "repo" as const, enabled: false });

      setModGlobal(asMod(inside, "inside"), tool, true);
      expect(readSettings().env?.CLAUDE_CODE_PLUGIN_DIRS).toBe("~/mods/inside");
      setModGlobal(asMod(elsewhere, "pane"), tool, true);
      const link = join(home, "mods", "pane");
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(readSettings().env?.CLAUDE_CODE_PLUGIN_DIRS).toBe(["~/mods/inside", "~/mods/pane"].join(delimiter));
      expect(isModGlobal(asMod(elsewhere, "pane"), tool)).toBe(true);
      expect(scanMods([tool], []).map((m) => [m.name, m.origin])).toEqual([["inside", "plugin-dir"], ["pane", "plugin-dir"]]);

      setModGlobal(asMod(elsewhere, "pane"), tool, false);
      setModGlobal(asMod(inside, "inside"), tool, false);
      expect(readSettings().env).toEqual({});
      expect(existsSync(link)).toBe(false);
      expect(existsSync(elsewhere)).toBe(true);
      expect(existsSync(inside)).toBe(true);
    });

    it("refuses to remove a folder listed only in the shell environment", () => {
      process.env.CLAUDE_CODE_PLUGIN_DIRS = join(root, "x");
      expect(() => setPluginDirListed(tool, join(root, "x"), false)).toThrow(/shell environment/);
    });

    it("promotes a dev mod into ~/mods and lists it in the env var", () => {
      const dev = join(root, "dev-mods", "session-1", "band");
      writePlugin(dev, "band", { modules: ["./register.tsx"] });
      const target = join(root, "home", "mods", "band");
      expect(promoteDevMod(tool, dev)).toBe(target);
      expect(existsSync(dev)).toBe(false);
      expect(readSettings()).toMatchObject({ permissions: { allow: ["Bash"] }, env: { CLAUDE_CODE_PLUGIN_DIRS: "~/mods/band" } });
      expect(scanMods([tool], [])).toMatchObject([{ name: "band", origin: "plugin-dir", path: target, enabled: true }]);
      writePlugin(dev, "band", { modules: ["./register.tsx"] });
      expect(() => promoteDevMod(tool, dev)).toThrow(/already exists/);
    });

    it("installs a mod folder from a clone into ~/mods without its .git, and refuses odd names", () => {
      const clone = join(root, "clone");
      writePlugin(clone, "band", { modules: ["./register.tsx"] });
      mkdirSync(join(clone, ".git"), { recursive: true });
      const target = join(root, "home", "mods", "band");
      expect(installModFolder(tool, clone, "band")).toBe(target);
      expect(existsSync(join(target, ".claude-plugin", "plugin.json"))).toBe(true);
      expect(existsSync(join(target, ".git"))).toBe(false);
      expect(existsSync(clone)).toBe(true);
      expect(readSettings().env?.CLAUDE_CODE_PLUGIN_DIRS).toBe("~/mods/band");
      expect(() => installModFolder(tool, clone, "band")).toThrow(/already exists/);
      expect(() => installModFolder(tool, clone, "../evil")).toThrow(/folder name/);
    });

    it("removes the installed copy when the settings file can't be updated", () => {
      const clone = join(root, "clone");
      writePlugin(clone, "band", { modules: ["./register.tsx"] });
      expect(() => installModFolder({ ...tool, pluginsSettingsPath: join(root, "missing.json") }, clone, "band")).toThrow();
      expect(existsSync(join(root, "home", "mods", "band"))).toBe(false);
    });

    it("moves the mod back when the settings file can't be updated", () => {
      const dev = join(root, "dev-mods", "session-1", "band");
      writePlugin(dev, "band", { modules: ["./register.tsx"] });
      expect(() => promoteDevMod({ ...tool, pluginsSettingsPath: join(root, "missing.json") }, dev)).toThrow();
      expect(existsSync(dev)).toBe(true);
    });
  });

  it("reads CLAUDE_CODE_PLUGIN_DIRS from the settings env block", () => {
    writePlugin(join(root, "elsewhere", "pane"), "pane", { modules: ["./register.tsx"] });
    const settingsPath = join(root, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: join(root, "elsewhere", "pane") } }));
    const tool: ToolConfig = { id: "claude-code", name: "Claude Code", icon: "asterisk", paths: {}, devModsPath: join(root, "none"), pluginsSettingsPath: settingsPath };
    expect(scanMods([tool], [])).toMatchObject([{ name: "pane", origin: "plugin-dir" }]);
  });

  it("finds a plugin in a skills folder, global and per project, and lists a folder reached twice once", () => {
    const skills = join(root, "skills");
    writePlugin(join(skills, "skill-mod"), "skill-mod", { modules: ["./register.tsx"] });
    mkdirSync(join(skills, "plain-skill"), { recursive: true });
    const project = join(root, "proj");
    writePlugin(join(project, ".claude", "skills", "proj-mod"), "proj-mod", { modules: ["./register.tsx"] });
    const devRoot = join(root, "dev-mods");
    mkdirSync(join(devRoot, "s1"), { recursive: true });
    symlinkSync(join(skills, "skill-mod"), join(devRoot, "s1", "skill-mod"));
    const tool: ToolConfig = { id: "claude-code", name: "Claude Code", icon: "asterisk", paths: { skill: skills }, projectPaths: { skill: ".claude/skills" }, devModsPath: devRoot, pluginsSettingsPath: join(root, "missing.json") };
    const mods = scanMods([tool], [], [{ id: "p", name: "proj", path: project }]);
    expect(mods.map((m) => [m.name, m.origin]).sort()).toEqual([["proj-mod", "skill"], ["skill-mod", "dev"]]);
    expect(mods.find((m) => m.name === "proj-mod")?.projectId).toBe("p");
    expect(mods.find((m) => m.name === "skill-mod")).toMatchObject({ realPath: realpathSync(join(skills, "skill-mod")) });
  });
});
