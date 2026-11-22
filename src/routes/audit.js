export default async function auditRoutes(app) {
  app.get('/api/v1/audit', { config: { access: 'audit.read' } }, async (request) => {
    const rows = app.db.prepare('SELECT * FROM audit_log WHERE household_id = ? ORDER BY id DESC LIMIT 100').all(request.member.household_id);
    return {
      entries: rows.map((r) => ({
        id: r.id,
        at: r.at,
        actor: { type: r.actor_type, name: r.actor_name },
        action: r.action,
        target: r.target_type ? { type: r.target_type, name: r.target_name } : null,
        detail: r.detail ? JSON.parse(r.detail) : null,
      })),
    };
  });
}
