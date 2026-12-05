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

    async function postSave(folded) {
      const response = await fetch(`${NS_PREFIX}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folded }),
      });
      return response.json();
    }

    const styles = {
      wrap: { padding: '4px 0 8px', display: 'flex', flexDirection: 'column', gap: '6px' },
      hint: { opacity: 0.7, fontSize: '0.85em', lineHeight: 1.4, margin: '0 0 6px' },
      row: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '4px 0' },
      box: { marginTop: '2px', width: '16px', height: '16px', flex: '0 0 auto' },
      name: { fontFamily: 'monospace', fontSize: '0.9em', whiteSpace: 'nowrap' },
      desc: { opacity: 0.6, fontSize: '0.8em', lineHeight: 1.3 },
      bar: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' },
      button: { padding: '6px 14px', borderRadius: '8px', border: '1px solid rgba(127,127,127,0.4)', background: 'transparent', cursor: 'pointer', fontSize: '0.9em' },
      ok: { color: '#2e7d32', fontSize: '0.85em' },
      error: { color: '#c62828', fontSize: '0.85em' },
      loading: { opacity: 0.6, fontSize: '0.9em' },
    };

    function ToolFoldCard() {
      const [state, setState] = React.useState({ loading: true, tools: [], folded: new Set(), error: '' });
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

      const save = async () => {
        setSaving(true);
        setSaved('');
        try {
          const result = await postSave([...state.folded]);
          setSaved(result && result.ok === true ? '已保存，下一轮对话生效' : '保存失败');
        } catch (error) {
          setSaved(String(error));
        } finally {
          setSaving(false);
        }
      };

      if (state.loading) return h('div', { style: styles.loading }, '正在读取工具列表…');
      if (state.error) return h('div', { style: styles.error }, `读取工具列表失败：${state.error}`);

      const rows = state.tools.map((tool) =>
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
        rows,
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
