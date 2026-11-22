/** Appends one row to the audit log. `actor` is a member row, a device row, or omitted for the system. */
export function recordAudit(app, householdId, { member, device, action, target, detail }) {
  const actor = member?.agent && !member.agent.asSelf
    ? ['ai', member.agent.tokenId, member.agent.label]
    : member?.screen
    ? ['device', member.id.slice(7), member.name]
    : member
    ? ['member', member.id, member.name]
    : device ? ['device', device.id, device.name] : ['system', null, null];
  app.db.prepare(`INSERT INTO audit_log
    (household_id, at, actor_type, actor_id, actor_name, action, target_type, target_id, target_name, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    householdId, app.nowIso(), ...actor, action,
    target?.type ?? null, target?.id ?? null, target?.name ?? null,
    detail ? JSON.stringify(detail) : null,
  );
}
