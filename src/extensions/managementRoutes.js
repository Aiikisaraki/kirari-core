'use strict';

const { getExtensionHost } = require('./host');

module.exports = function registerExtensionManagement(app, requireAdmin) {
  const route = action => async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const host = getExtensionHost();
    if (!host) return res.status(503).json({ message: '扩展宿主尚未就绪' });
    try {
      res.json(await action(host, req.body || {}));
    } catch (error) {
      res.status(400).json({ message: error.code ? '读写扩展配置失败，请检查文件权限' : error.message });
    }
  };
  app.get('/api/extensions/inventory', route(host => host.inventory()));
  app.post('/api/extensions/resources', (req, res) => {
    res.set('Cache-Control', 'no-store');
    return route(async (host, input) => {
      const mcp = require('../mcp/mcpManager');
      const result = require('./resourceLibrary').manageResources(
        host.rootDir, require('./host').discover(host.rootDir), input);
      if (JSON.stringify(mcp.readEffectiveMcpServers()) !== mcp.appliedMcpSignature()) {
        // 另一端改过导入库（含 list 刷新）或本地启用状态变化时重连工具；不阻塞设置页响应。
        void mcp.refreshTools().catch(() => {
          console.warn('[extensions] 资源变更后刷新工具失败');
        });
      }
      return result;
    })(req, res);
  });
  app.post('/api/extensions/control', route(async (host, { id, action }) => {
    await host.controlPack(id, action);
    return { ok: true };
  }));
  for (const method of ['get', 'post']) {
    app[method]('/api/extensions/providers', route((host, { key, id }) => {
      if (method === 'post') host.chooseProvider(key, id);
      return { rows: host.providerChoices(), issues: host.startupIssues };
    }));
    app[method]('/api/extensions/permissions', route((host, { id, permission, allow }) => {
      if (method === 'post') host.setPermission(id, permission, allow);
      return host.permissionChoices();
    }));
  }
  app.get('/api/extensions/settings', route(host => host.settingsChoices()));
  app.post('/api/extensions/settings', route((host, { packId, id, values }) => {
    host.setSettings(packId, id, values);
    return host.settingsChoices();
  }));
};
