// dsh-tool-fold — fold heavy or rarely used tools out of every model request.
//
// A DSH session normally sends every registered tool's full JSON schema on
// every turn. On a phone-sized deployment that is often 60–90 tools and
// 15–25k input tokens, which is slow and expensive — especially through a
// relay whose models have no prompt cache. Folded tools keep only a name and
// a one-line description in the system prompt; `add_tool` activates one, and
// its full schema joins the next request. Activation lasts for the life of
// the conversation.
//
// Out of the box it keeps only the core working set visible and folds the
// rest; the plugin's settings page exposes one switch per tool group, so a
// user can decide what stays folded.
//
// Mechanics: each agent gets a scoped context (`agent.ctx`). We register
// `add_tool` there, then call `tools.restrict({ deny })` on that scope so the
// folded tools are invisible to the agent — and therefore absent from the
// request's tool list — until activated. Disposing the restriction brings a
// tool back. A `tools/change` listener keeps both the restriction and the
// catalog in sync when tools appear at runtime (plugin installs, MCP servers).
//
// `@deepseek-ai/schemastery` is imported lazily: when the runtime loads this
// file by absolute path the package does not resolve, so Config is omitted
// (the plugin still works with the built-in defaults). Installed as a package
// (profile node_modules) it resolves and the settings form appears.
//
// Everything here is wrapped: a listener failure would abort agent creation
// (and therefore sending), so errors are logged and the agent still starts.

export const name = 'tool-fold';
export const inject = ['tools', 'systemPrompt', 'agents'];

// Always visible: the core working set. `add_tool` itself must stay so the
// model can unfold anything else. Phone screen driving is core on the phone
// app, where it is the main way the assistant acts on the device.
const ALWAYS_VISIBLE = new Set([
  'add_tool',
  'advanced_search',
  'ask_user_question',
  'bash',
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'web_fetch',
  'web_search',
  'todo_write',
  'mcp__phone__screen',
  'mcp__phone__scroll',
  'mcp__phone__tap',
  'mcp__phone__tap_xy',
  'mcp__phone__type',
  'mcp__phone__key',
]);

// Tool groups: the settings page gives each group one switch. The default is
// "folded" everywhere except companion tools, which a companion conversation
// needs on every turn.
const GROUPS = {
  heavy: {
    label: '重型通用工具',
    default: true,
    tools: [
      'subagent',
      'subagent_fork',
      'interrupt_agent',
      'list_agents',
      'send_message',
      'workflow',
      'job_kill',
      'job_list',
      'job_output',
      'present',
      'skill',
      'plugin_manager',
      'working_directory',
    ],
  },
  search: {
    label: '扩展搜索',
    default: true,
    tools: [
      'cache_search',
      'domain_search',
      'free_search_test',
      'multi_search',
      'platform_search',
      'video_search',
      'research',
      'weather',
    ],
  },
  schedule: {
    label: '定时任务',
    default: true,
    tools: ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'],
  },
  goals: {
    label: '目标',
    default: true,
    tools: ['create_goal', 'get_goal', 'update_goal'],
  },
  media: {
    label: '图像与视频',
    default: true,
    tools: ['generate_image', 'read_image'],
  },
  mcp: {
    label: 'MCP 资源',
    default: true,
    tools: ['read_mcp_resource', 'list_mcp_resources', 'list_mcp_resource_templates', 'list_subagent_models'],
  },
  phone: {
    label: '手机桥低频工具',
    default: true,
    tools: [
      'mcp__phone__android_shell',
      'mcp__phone__apps',
      'mcp__phone__calendar_list',
      'mcp__phone__clipboard',
      'mcp__phone__collect',
      'mcp__phone__diagnostics',
      'mcp__phone__handoff',
      'mcp__phone__intent',
      'mcp__phone__notify',
      'mcp__phone__open',
      'mcp__phone__run',
    ],
  },
  companion: {
    label: '伙伴小屋工具',
    default: false,
    tools: [],
  },
};

const SECTION_NAME = 'tool-fold:catalog';
const SECTION_ORDER = 700;
const REBUILD_DELAY_MS = 120;

const ADD_TOOL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: {
      type: 'string',
      description: 'A tool name from the folded tool catalog, e.g. read_image or weather.',
    },
  },
  required: ['name'],
};

const ADD_TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'Whether the tool was activated.' },
    tool: { type: 'string', description: 'The tool name.' },
    description: { type: 'string', description: 'The tool one-line description.' },
  },
  required: ['ok', 'tool'],
};

// Optional settings form. `schemastery` resolves only when the plugin is
// installed as a package; a path-loaded copy works with the defaults.
let z;
try {
  z = (await import('@deepseek-ai/schemastery')).default;
} catch {
  z = undefined;
}

let Config;
if (z !== undefined) {
  const fields = {};
  for (const [key, group] of Object.entries(GROUPS)) {
    fields[`fold_${key}`] = z
      .boolean()
      .default(group.default)
      .description(
        group.tools.length > 0
          ? `折叠${group.label}（${group.tools.length} 个），关掉改为默认展开`
          : `折叠${group.label}（当前设备上的全部 companion_*），默认展开`,
      );
  }
  fields.fold_unknown = z
    .boolean()
    .default(true)
    .description('折叠不在上面名单里的新工具（含以后装的插件、MCP）。默认开启：开箱即用只留核心工具。');
  Config = z.object(fields);
}
export { Config };

export function apply(ctx, config = {}) {
  function groupFolded(key) {
    const group = GROUPS[key];
    if (group === undefined) return false;
    const value = config[`fold_${key}`];
    return typeof value === 'boolean' ? value : group.default;
  }

  const foldedGroups = new Set();
  for (const key of Object.keys(GROUPS)) if (groupFolded(key)) foldedGroups.add(key);

  const GROUP_OF = new Map();
  for (const [key, group] of Object.entries(GROUPS)) {
    for (const toolName of group.tools) if (!GROUP_OF.has(toolName)) GROUP_OF.set(toolName, key);
  }

  const foldCompanion = groupFolded('companion');
  const foldUnknown = config.fold_unknown !== false;

  function isFolded(toolName) {
    if (ALWAYS_VISIBLE.has(toolName)) return false;
    if (toolName.startsWith('companion_')) return foldCompanion;
    const groupKey = GROUP_OF.get(toolName);
    if (groupKey !== undefined) return foldedGroups.has(groupKey);
    return foldUnknown;
  }

  // agent id -> {
  //   agent, activated: Set<string>,
  //   dispose?: () => void,        // restriction disposer
  //   sectionDispose?: () => void, // catalog section disposer
  //   lastDeny?: string, lastCatalog?: string,
  //   timer?: ReturnType<typeof setTimeout>, rebuilding: boolean,
  // }
  const state = new Map();

  function warn(message, error) {
    try {
      ctx.logger?.warn?.(`[tool-fold] ${message}${error === undefined ? '' : `: ${String(error?.stack ?? error)}`}`);
    } catch {
      // Logging must never take the agent down.
    }
  }

  // The agent view hides folded tools once restricted, so fall back to the
  // global view to keep their one-line descriptions for the catalog.
  function describe(agent, toolName) {
    const def = agent.ctx.tools.view(agent).visible.get(toolName) ?? ctx.tools.view().visible.get(toolName);
    const text = def?.description ?? '';
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  }

  function foldedNamesFor(agent, activated) {
    const known = agent.ctx.tools.view(agent).knownNames;
    const names = [];
    for (const toolName of known) {
      if (activated.has(toolName)) continue;
      if (isFolded(toolName)) names.push(toolName);
    }
    names.sort();
    return names;
  }

  function refreshCatalog(agent) {
    const entry = state.get(agent.id);
    if (!entry) return;
    let text = '';
    try {
      const names = foldedNamesFor(agent, entry.activated);
      text = names.map((toolName) => `- ${toolName}: ${describe(agent, toolName)}`).join('\n');
    } catch (error) {
      warn('catalog build failed', error);
      return;
    }
    const full =
      '## Folded tools\n' +
      'These tools are installed, but their full definitions are not sent to save context, ' +
      'so they cannot be called directly. Call add_tool with one of the names below to activate it; ' +
      'the tool becomes callable from the next step.\n\n' +
      text;
    if (full === entry.lastCatalog) return;
    entry.lastCatalog = full;
    try {
      entry.sectionDispose?.();
      entry.sectionDispose = undefined;
      if (text.length === 0) return;
      entry.sectionDispose = agent.ctx.systemPrompt.section({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        text: full,
      });
    } catch (error) {
      warn('catalog section failed', error);
    }
  }

  function applyFold(agent) {
    const entry = state.get(agent.id);
    if (!entry) return;
    try {
      const deny = foldedNamesFor(agent, entry.activated);
      const key = deny.join(',');
      if (key === entry.lastDeny) return;
      entry.dispose?.();
      entry.dispose = undefined;
      entry.lastDeny = key;
      if (deny.length === 0) return;
      entry.dispose = agent.ctx.tools.restrict({ deny });
    } catch (error) {
      warn('restrict failed', error);
    }
  }

  function rebuild(agent) {
    const entry = state.get(agent.id);
    if (!entry || entry.rebuilding) return;
    entry.rebuilding = true;
    try {
      refreshCatalog(agent);
      applyFold(agent);
    } finally {
      entry.rebuilding = false;
    }
  }

  function scheduleRebuild(agent) {
    const entry = state.get(agent.id);
    if (!entry) return;
    if (entry.rebuilding) return;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      rebuild(entry.agent);
    }, REBUILD_DELAY_MS);
  }

  ctx.on('agent/created', ({ agent }) => {
    try {
      if (state.has(agent.id)) return;
      const entry = {
        agent,
        activated: new Set(),
        dispose: undefined,
        sectionDispose: undefined,
        timer: undefined,
        rebuilding: false,
      };
      state.set(agent.id, entry);

      try {
        agent.ctx.tools.register({
          name: 'add_tool',
          description:
            'Activate one folded tool by name. Folded tools are listed in the tool-fold catalog with only a ' +
            'name and a one-line description; their full definitions are not sent until you activate them. ' +
            'After activation the tool becomes callable from the next step and stays available for this conversation.',
          parameters: ADD_TOOL_SCHEMA,
          output: {
            schema: ADD_TOOL_OUTPUT_SCHEMA,
            render: (_args, value) => [
              {
                type: 'text',
                text: value.ok
                  ? `Activated "${value.tool}". It is callable from the next step.`
                  : `Unknown folded tool "${value.tool}". Only names listed in the tool-fold catalog can be activated.`,
              },
            ],
          },
          execute(args, exec) {
            try {
              const target = exec.agent;
              const current = target === undefined ? undefined : state.get(target.id);
              const toolName = String(args?.name ?? '').trim();
              if (target === undefined || current === undefined) return { ok: false, tool: toolName };
              const known = target.ctx.tools.view(target).knownNames;
              if (!known.has(toolName) || !isFolded(toolName)) return { ok: false, tool: toolName };
              current.activated.add(toolName);
              rebuild(target);
              return { ok: true, tool: toolName, description: describe(target, toolName) };
            } catch (error) {
              warn('add_tool failed', error);
              return { ok: false, tool: String(args?.name ?? '') };
            }
          },
        });
      } catch (error) {
        warn('add_tool registration failed', error);
      }

      rebuild(agent);
    } catch (error) {
      warn('agent/created failed', error);
    }
  });

  ctx.on('tools/change', () => {
    for (const entry of state.values()) scheduleRebuild(entry.agent);
  });

  ctx.on('agent/disposed', ({ agent }) => {
    try {
      const entry = state.get(agent.id);
      if (entry?.timer !== undefined) clearTimeout(entry.timer);
      entry?.dispose?.();
      try {
        entry?.sectionDispose?.();
      } catch {
        // ignore
      }
      state.delete(agent.id);
    } catch (error) {
      warn('dispose failed', error);
    }
  });
}
