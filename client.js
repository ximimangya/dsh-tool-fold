// dsh-tool-fold — settings page (client half).
//
// Renders the live tool list as checkboxes: checked = folded (not sent to the
// model), unchecked = always visible. The list comes from the host half at
// /api/dsh-tool-fold/state; saving writes the `folded` list through
// /api/dsh-tool-fold/save.

window.__ModuleLoader__.load({
  id: 'dsh-tool-fold',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;

    const NS_PREFIX = '/api/dsh-tool-fold';

    async function postState() {
      const response = await fetch(`${NS_PREFIX}/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      return response.json();
    }

    async function postSave(folded, idleRetract) {
      const response = await fetch(`${NS_PREFIX}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folded, idleRetract }),
      });
      return response.json();
    }

    const styles = {
      wrap: { padding: '4px 0 8px', display: 'flex', flexDirection: 'column', gap: '8px' },
      hint: { opacity: 0.7, fontSize: '0.85em', lineHeight: 1.4, margin: '0 0 4px' },
      toolbar: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', margin: '2px 0' },
      input: { padding: '6px 10px', borderRadius: '6px', border: '1px solid rgba(127,127,127,0.3)', background: 'rgba(127,127,127,0.08)', color: 'inherit', fontSize: '0.85em', outline: 'none' },
      searchInput: { flex: '1 1 160px', minWidth: '130px' },
      addInput: { flex: '1 1 160px', minWidth: '130px' },
      smBtn: { padding: '5px 10px', borderRadius: '6px', border: '1px solid rgba(127,127,127,0.3)', background: 'transparent', cursor: 'pointer', fontSize: '0.8em', color: 'inherit' },
      list: { maxHeight: '380px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px', paddingRight: '4px' },
      row: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '3px 0' },
      box: { marginTop: '2px', width: '16px', height: '16px', flex: '0 0 auto' },
      name: { fontFamily: 'monospace', fontSize: '0.9em', whiteSpace: 'nowrap' },
      desc: { opacity: 0.6, fontSize: '0.8em', lineHeight: 1.3 },
      bar: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' },
      button: { padding: '6px 16px', borderRadius: '8px', border: '1px solid rgba(127,127,127,0.4)', background: 'transparent', cursor: 'pointer', fontSize: '0.9em', fontWeight: 500 },
      ok: { color: '#2e7d32', fontSize: '0.85em' },
      error: { color: '#c62828', fontSize: '0.85em' },
      loading: { opacity: 0.6, fontSize: '0.9em' },
    };

    function ToolFoldCard() {
      const [state, setState] = React.useState({
        loading: true,
        tools: [],
        folded: new Set(),
        idle: { enabled: true, rounds: 3 },
        error: '',
      });
      const [search, setSearch] = React.useState('');
      const [customName, setCustomName] = React.useState('');
      const [saving, setSaving] = React.useState(false);
      const [saved, setSaved] = React.useState('');

      React.useEffect(() => {
        let alive = true;
        postState()
          .then((result) => {
            if (!alive) return;
            if (!result || result.ok !== true) {
              setState({ loading: false, tools: [], folded: new Set(), error: '读取失败' });
              return;
            }
            setState({
              loading: false,
              tools: Array.isArray(result.tools) ? result.tools : [],
              folded: new Set(Array.isArray(result.folded) ? result.folded : []),
              idle:
                result.idleRetract && typeof result.idleRetract === 'object'
                  ? {
                      enabled: result.idleRetract.enabled !== false,
                      rounds: Number.isInteger(result.idleRetract.rounds) ? result.idleRetract.rounds : 3,
                    }
                  : { enabled: true, rounds: 3 },
              error: '',
            });
          })
          .catch((error) => {
            if (alive) setState({ loading: false, tools: [], folded: new Set(), error: String(error) });
          });
        return () => {
          alive = false;
        };
      }, []);

      const toggle = (name) => {
        setSaved('');
        setState((current) => {
          const folded = new Set(current.folded);
          if (folded.has(name)) folded.delete(name);
          else folded.add(name);
          return { ...current, folded };
        });
      };

      const setIdle = (patch) => {
        setSaved('');
        setState((current) => ({ ...current, idle: { ...current.idle, ...patch } }));
      };

      const handleAddCustom = (e) => {
        e?.preventDefault();
        const name = customName.trim();
        if (!name) return;
        setSaved('');
        setState((current) => {
          const folded = new Set(current.folded);
          folded.add(name);
          const hasTool = current.tools.some((t) => t.name === name);
          const tools = hasTool ? current.tools : [...current.tools, { name, description: '手动添加' }].sort((a, b) => a.name.localeCompare(b.name));
          return { ...current, folded, tools };
        });
        setCustomName('');
      };

      const selectAll = (shouldFold) => {
        setSaved('');
        setState((current) => {
          const folded = new Set(current.folded);
          for (const t of current.tools) {
            if (shouldFold) folded.add(t.name);
            else folded.delete(t.name);
          }
          return { ...current, folded };
        });
      };

      const save = async () => {
        setSaving(true);
        setSaved('');
        try {
          const result = await postSave([...state.folded], state.idle);
          setSaved(result && result.ok === true ? '已保存，下一轮对话生效' : '保存失败');
        } catch (error) {
          setSaved(String(error));
        } finally {
          setSaving(false);
        }
      };

      if (state.loading) return h('div', { style: styles.loading }, '正在读取工具列表…');
      if (state.error) return h('div', { style: styles.error }, `读取工具列表失败：${state.error}`);

      const toolNames = new Set(state.tools.map((t) => t.name));
      const fullList = [...state.tools];
      for (const name of state.folded) {
        if (!toolNames.has(name)) {
          fullList.push({ name, description: '已保存的折叠项' });
        }
      }
      fullList.sort((a, b) => a.name.localeCompare(b.name));

      const query = search.trim().toLowerCase();
      const filtered = query
        ? fullList.filter((t) => t.name.toLowerCase().includes(query) || (t.description && t.description.toLowerCase().includes(query)))
        : fullList;

      const rows = filtered.map((tool) =>
        h(
          'label',
          { key: tool.name, style: styles.row },
          h('input', {
            type: 'checkbox',
            style: styles.box,
            checked: state.folded.has(tool.name),
            onChange: () => toggle(tool.name),
          }),
          h(
            'span',
            null,
            h('span', { style: styles.name }, tool.name),
            tool.description ? h('div', { style: styles.desc }, tool.description) : null,
          ),
        ),
      );

      return h(
        'div',
        { style: styles.wrap },
        h(
          'p',
          { style: styles.hint },
          '勾选 = 折叠（不随请求发送完整定义，AI 需要时用 add_tool 打开）；不勾选 = 始终可见。',
        ),
        h(
          'div',
          { style: styles.toolbar },
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85em', cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: state.idle.enabled,
              onChange: (e) => setIdle({ enabled: e.target.checked }),
            }),
            '用 add_tool 打开的工具闲置',
            h('input', {
              type: 'number',
              min: 1,
              max: 50,
              value: state.idle.rounds,
              style: { ...styles.input, width: '64px' },
              onChange: (e) => setIdle({ rounds: Math.max(1, Math.min(50, Number(e.target.value) || 3)) }),
            }),
            '轮未调用后自动收回',
          ),
        ),
        h(
          'div',
          { style: styles.toolbar },
          h('input', {
            type: 'text',
            style: { ...styles.input, ...styles.searchInput },
            placeholder: '🔍 搜索工具名或描述...',
            value: search,
            onChange: (e) => setSearch(e.target.value),
          }),
          h('button', { type: 'button', style: styles.smBtn, onClick: () => selectAll(true) }, '全部折叠'),
          h('button', { type: 'button', style: styles.smBtn, onClick: () => selectAll(false) }, '全部展开'),
        ),
        h(
          'form',
          { style: styles.toolbar, onSubmit: handleAddCustom },
          h('input', {
            type: 'text',
            style: { ...styles.input, ...styles.addInput },
            placeholder: '手动添加工具名 (如 skill, mcp__...)',
            value: customName,
            onChange: (e) => setCustomName(e.target.value),
          }),
          h('button', { type: 'submit', style: styles.smBtn, disabled: !customName.trim() }, '添加并折叠'),
        ),
        h('div', { style: styles.list }, rows.length > 0 ? rows : h('div', { style: { opacity: 0.5, fontSize: '0.85em', padding: '8px 0' } }, '无匹配工具')),
        h(
          'div',
          { style: styles.bar },
          h('button', { type: 'button', style: styles.button, disabled: saving, onClick: save }, saving ? '保存中…' : '保存'),
          saved ? h('span', { style: saved.includes('失败') ? styles.error : styles.ok }, saved) : null,
        ),
      );
    }

    const inject = ['slots'];

    function apply(ctx) {
      try {
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-tool-fold' },
            () => h('div', { className: 'dsh-tool-fold-card' }, h(ToolFoldCard)),
          ),
        );
        ctx.slots.inject('plugins.row.config', () =>
          ctx.slots.register(
            { name: 'plugins.row.config', key: 'dsh-tool-fold#tool-fold' },
            () => h('div', { className: 'dsh-tool-fold-card' }, h(ToolFoldCard)),
          ),
        );
      } catch {
        // Hosts without the config seats simply hide this card.
      }
    }

    const module = { exports: {} };
    module.exports.apply = apply;
    module.exports.inject = inject;
    return module.exports;
  },
});
