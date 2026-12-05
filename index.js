// dsh-tool-fold — fold heavy or rarely used tools out of every model request.
//
// A DSH session normally sends every registered tool's full JSON schema on
// every turn. On builds with many tools that is 60–90 definitions and
// 15–25k input tokens per request — slow, and expensive through a relay that
// has no prompt cache. Folded tools keep only a name and a one-line
// description in the system prompt; `add_tool` activates one, and its full
// schema joins the next request. Activation lasts for the life of the
// conversation.
//
// Zero dependencies on purpose: the DSH runtime may load a plugin by absolute
// path, where no @deepseek-ai package resolves. The tool definition below is
// hand-written JSON Schema instead of `defineTool()`.
//
// Mechanics: each agent gets a scoped context (`agent.ctx`). We register
// `add_tool` there, then call `tools.restrict({ deny })` on that scope so the
// folded tools are invisible to the agent — and therefore absent from the
// request's tool list — until activated. Disposing the restriction brings a
// tool back. A `tools/change` listener keeps both the restriction and the
// catalog in sync when tools appear at runtime (plugin installs, MCP servers).
//
// Out of the box everything outside the core working set is folded. A
// deployment can change that with `config.folded` (extra names) and
// `config.unfold` (keep a default-folded tool visible).
//
// Everything here is wrapped: a listener failure would abort agent creation
// (and therefore sending), so errors are logged and the agent still starts.

export const name = 'tool-fold';
export const inject = ['tools', 'systemPrompt', 'agents'];

// Always visible: the core working set. `add_tool` itself must stay so the
// model can unfold anything else.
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
]);

// Folded by default: heavy, low-frequency, or niche standard tools.
const DEFAULT_FOLDED = [
  'cache_search',
  'create_goal',
  'domain_search',
  'free_search_test',
  'generate_image',
  'get_goal',
  'interrupt_agent',
  'job_kill',
  'job_list',
  'job_output',
  'list_agents',
  'list_mcp_resource_templates',
  'list_mcp_resources',
  'list_subagent_models',
  'multi_search',
  'platform_search',
  'plugin_manager',
  'present',
  'read_image',
  'read_mcp_resource',
  'research',
  'schedule_create',
  'schedule_edit',
  'schedule_list',
  'schedule_view',
  'send_message',
  'skill',
  'subagent',
  'subagent_fork',
  'update_goal',
  'video_search',
  'weather',
  'workflow',
  'working_directory',
];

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

export function apply(ctx, config = {}) {
  const extraFolded = Array.isArray(config.folded) ? config.folded : [];
  const unfolded = new Set(Array.isArray(config.unfold) ? config.unfold : []);
  const FOLDED = new Set(
    [...DEFAULT_FOLDED, ...extraFolded].filter(
      (toolName) => typeof toolName === 'string' && !unfolded.has(toolName) && !ALWAYS_VISIBLE.has(toolName),
    ),
  );

  // agent id -> {
  //   agent, activated: Set<string>,
  //   dispose?: () => void,        // restriction disposer
  //   sectionDispose?: () => void, // catalog section disposer
  //   lastDeny?: string, lastCatalog?: string,
  //   timer?: ReturnType<typeof setTimeout>, rebuilding: boolean,
  // }
  const state = new Map();

  registerBridge(ctx, FOLDED);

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
      if (FOLDED.has(toolName)) names.push(toolName);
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
              if (!known.has(toolName) || !FOLDED.has(toolName)) return { ok: false, tool: toolName };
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

// ---- optional settings form + settings-page bridge ---------------------
// `schemastery` resolves only when the plugin is installed as a package; a
// path-loaded copy works with the built-in default fold list.
let z;
try {
  z = (await import('@deepseek-ai/schemastery')).default;
} catch {
  z = undefined;
}
export let Config;
if (z !== undefined) {
  Config = z.object({
    folded: z.array(z.string()).default([]).description('折叠的工具名；留空表示用内置默认名单。'),
  });
}

const BRIDGE_PREFIX = '/api/dsh-tool-fold';

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw.length === 0 ? {} : JSON.parse(raw));
      } catch {
        resolve(undefined);
      }
    });
    req.on('error', () => resolve(undefined));
  });
}

function localRequest(req) {
  const address = req.socket?.remoteAddress ?? '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function registerBridge(ctx, defaultFolded) {
  try {
    ctx.inject(['webServer', 'settings'], (sctx) => {
      sctx.effect(() => {
        const webServer = sctx.get('webServer');
        const settings = sctx.get('settings');
        if (!webServer || !settings) return;
        const namespace = 'tool-fold';
        const writeJson = (res, code, body) => {
          res.writeHead(code, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        const readFolded = () => {
          try {
            const descriptor = settings.describe({ redactSecrets: true }).find((entry) => String(entry.ns) === namespace);
            const value = descriptor?.value?.folded;
            // An explicit non-empty list is the user's choice; an empty/absent
            // one means "still on the built-in default", which is what the
            // page should show checked.
            if (Array.isArray(value) && value.length > 0) return value;
          } catch {
            // fall through to the default set
          }
          return [...defaultFolded];
        };
        const listTools = () => {
          const view = ctx.tools.view();
          const tools = [];
          for (const toolName of view.knownNames) {
            const def = view.visible.get(toolName);
            if (!def) continue;
            tools.push({ name: toolName, description: (def.description ?? '').slice(0, 120) });
          }
          tools.sort((left, right) => left.name.localeCompare(right.name));
          return tools;
        };
        const guard = (req, res) => {
          if (!localRequest(req)) {
            writeJson(res, 403, { ok: false });
            return false;
          }
          if (req.method !== 'POST') {
            writeJson(res, 405, { ok: false });
            return false;
          }
          return true;
        };
        const disposers = [
          {
            kind: 'exact',
            path: `${BRIDGE_PREFIX}/state`,
            handler: async (req, res) => {
              if (!guard(req, res)) return;
              writeJson(res, 200, { ok: true, tools: listTools(), folded: readFolded() });
            },
          },
          {
            kind: 'exact',
            path: `${BRIDGE_PREFIX}/save`,
            handler: async (req, res) => {
              if (!guard(req, res)) return;
              const body = await readJsonBody(req);
              if (body === undefined || !Array.isArray(body.folded)) {
                writeJson(res, 400, { ok: false, message: 'folded must be an array' });
                return;
              }
              try {
                await settings.mutate(namespace, [
                  { op: 'set', path: ['folded'], value: body.folded.map(String) },
                ]);
                writeJson(res, 200, { ok: true });
              } catch (error) {
                writeJson(res, 500, { ok: false, message: String(error?.message ?? error) });
              }
            },
          },
        ].map((route) => webServer.register(route));
        return () => {
          for (const dispose of disposers) dispose();
        };
      }, 'tool-fold: settings bridge');
    });
  } catch (error) {
    // Older hosts without webServer/settings: no settings bridge, fold list
    // still comes from the plugin config.
  }
}

