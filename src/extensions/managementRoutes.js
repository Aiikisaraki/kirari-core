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
};
