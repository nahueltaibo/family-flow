import fs from 'node:fs';
import { resolveAgent } from '../agent.js';
import { actionsFor } from './agent.js';

const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `Family Flow is this family's app for routines, tasks, rewards and the calendar. It has no lists.
Call whoami first: it says who you act for, today's date and the family's time zone.
Use list_family to turn names into member ids. Ask before deleting anything, and tell the person what you changed.
You can't tick tasks, approve, or change rewards, people or devices; a person does those.`;

/** All of an action's inputs as one JSON Schema object: path params, query and body together. */
export function inputSchema(action) {
  const properties = {};
  const required = [];
  for (const p of action.params) {
    properties[p] = { type: 'string', description: `The ${p}.` };
    required.push(p);
  }
  for (const part of [action.query, action.body]) {
    if (!part?.properties) continue;
    Object.assign(properties, part.properties);
    required.push(...(part.required ?? []));
  }
  return { type: 'object', properties, required: [...new Set(required)], additionalProperties: false };
}

/** Runs an action by calling the API as the same caller, so every check applies unchanged. */
export async function callAction(app, authorization, action, args = {}) {
  let path = action.path;
  for (const p of action.params) {
    if (typeof args[p] !== 'string') throw new Error(`${p} is required`);
    path = path.replace(`:${p}`, encodeURIComponent(args[p]));
  }
  const query = new URLSearchParams();
  for (const key of Object.keys(action.query?.properties ?? {})) {
    if (args[key] !== undefined && args[key] !== null) query.set(key, String(args[key]));
  }
  let payload;
  if (action.body?.properties) {
    payload = Object.fromEntries(Object.keys(action.body.properties).filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
  }
  const res = await app.inject({
    method: action.method,
    url: query.size ? `${path}?${query}` : path,
    headers: { authorization },
    payload,
  });
  return { status: res.statusCode, text: res.body || (res.statusCode === 204 ? '{"ok":true}' : '{}') };
}

async function handle(app, request, message) {
  const { id, method, params = {} } = message;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, text) => ({ jsonrpc: '2.0', id, error: { code, message: text } });
  // A notification has no id and gets no answer.
  if (id === undefined || id === null) return null;

  switch (method) {
    case 'initialize': {
      const wanted = params.protocolVersion;
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'family-flow', title: 'Family Flow', version },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({
        tools: actionsFor(app, request.member).map((a) => ({
          name: a.name,
          description: a.description,
          inputSchema: inputSchema(a),
          annotations: { readOnlyHint: a.method === 'GET', destructiveHint: a.method === 'DELETE' },
        })),
      });
    case 'tools/call': {
      const action = actionsFor(app, request.member).find((a) => a.name === params.name);
      if (!action) return fail(-32602, `Unknown tool: ${params.name}`);
      try {
        const res = await callAction(app, request.headers.authorization, action, params.arguments);
        return ok({ content: [{ type: 'text', text: res.text }], isError: res.status >= 400 });
      } catch (err) {
        return ok({ content: [{ type: 'text', text: err.message }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

/**
 * MCP over Streamable HTTP, stateless: each POST carries JSON-RPC and gets JSON
 * back. Claude connects with an agent token in the Authorization header.
 */
export default async function mcpRoutes(app) {
  app.post('/mcp', async (request, reply) => {
    // A browser page on another site must not be able to drive this with a stolen token.
    const origin = request.headers.origin;
    if (origin && new URL(origin).host !== request.headers.host) return reply.code(403).send({ error: 'Cross-site requests aren’t allowed.' });
    const member = resolveAgent(app, request);
    if (!member) return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'Connect with a Family Flow token.' });
    request.member = member;

    const batch = Array.isArray(request.body);
    const messages = batch ? request.body : [request.body];
    if (!messages.every((m) => m && m.jsonrpc === '2.0' && typeof m.method === 'string')) {
      return reply.code(400).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    }
    const answers = (await Promise.all(messages.map((m) => handle(app, request, m)))).filter(Boolean);
    if (!answers.length) return reply.code(202).send();
    return reply.header('content-type', 'application/json').send(batch ? answers : answers[0]);
  });

  // Stateless: no server-sent stream and no sessions to end.
  app.get('/mcp', async (request, reply) => reply.code(405).header('allow', 'POST').send({ error: 'Use POST.' }));
  app.delete('/mcp', async (request, reply) => reply.code(405).header('allow', 'POST').send({ error: 'Use POST.' }));
}
