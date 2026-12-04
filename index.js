// dsh-queue-send-now — host half
//
// Official queue rows can steer (插话) only while the agent is running.
// A queued message left behind after Stop, or one the user wants out ahead
// of the current reply, has no "send now".
//
// POST /api/dsh-queue-send-now { sessionId, itemId }
// pulls that pending item to the front of next-turn and wakes the driver.
// A running turn is cancelled with the rest of the inbox kept, so this
// message becomes the next turn instead of waiting out the current one.

const PATH = '/api/dsh-queue-send-now';
const MAX_BODY_BYTES = 16 * 1024;

export const name = 'queue-send-now';
export const inject = ['webServer', 'agents'];

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        reject(new Error(`invalid JSON body: ${message}`));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function writeJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

/**
 * @param {string} code
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return /** @type {Error & { code: string }} */ (error);
}

/**
 * @param {{ nextTurn?: readonly { id?: string }[], nextStep?: readonly { id?: string }[], remove?: Function }} inbox
 * @param {readonly { id?: string }[]} nextTurn
 * @param {readonly { id?: string }[]} nextStep
 */
function resetInbox(inbox, nextTurn, nextStep) {
  for (const message of [...inbox.nextTurn, ...inbox.nextStep]) {
    inbox.remove(message.id);
  }
  for (const message of nextTurn) inbox.append('next-turn', message);
  for (const message of nextStep) inbox.append('next-step', message);
}

/**
 * Move one pending inbox item to the front of next-turn and wake the agent.
 * A running turn is interrupted first. Other queued turns stay behind it.
 *
 * @param {{
 *   phase?: { kind?: string, abort?: { signal?: { aborted?: boolean } } },
 *   status?: string,
 *   followup?: Function,
 *   cancel?: Function,
 *   inbox?: {
 *     nextTurn: readonly { id?: string }[],
 *     nextStep: readonly { id?: string }[],
 *     remove: Function,
 *     append: Function,
 *   },
 * }} agent
 * @param {string} itemId
 * @returns {{ interrupted: boolean }}
 */
export function sendQueuedNow(agent, itemId) {
  const inbox = agent?.inbox;
  const phase = agent?.phase?.kind;
  if (
    typeof agent?.followup !== 'function'
    || typeof agent?.cancel !== 'function'
    || typeof inbox?.remove !== 'function'
    || typeof inbox?.append !== 'function'
    || !Array.isArray(inbox?.nextTurn)
    || !Array.isArray(inbox?.nextStep)
  ) {
    throw fail('unsupported', 'agent inbox does not support immediate send');
  }
  if (phase === 'maintenance') {
    throw fail('busy', 'agent is in maintenance; immediate send waits until that finishes');
  }
  if (phase !== 'idle' && phase !== 'running') {
    throw fail('busy', `agent is ${phase ?? 'unavailable'}; immediate send needs an idle or running agent`);
  }

  const nextTurn = [...inbox.nextTurn];
  const nextStep = [...inbox.nextStep];
  const message = nextTurn.find((item) => item?.id === itemId)
    ?? nextStep.find((item) => item?.id === itemId);
  if (message === undefined) {
    throw fail('not-found', 'queued item is no longer pending');
  }

  const rest = nextTurn.filter((item) => item?.id !== itemId);
  let sent = false;
  try {
    for (const item of rest) {
      if (inbox.remove(item.id) !== true) throw fail('changed', 'queue changed while preparing immediate send');
    }
    if (inbox.remove(message.id) !== true) throw fail('changed', 'queue changed while preparing immediate send');
    if (phase === 'running') {
      agent.cancel({ kind: 'user' }, { keepInbox: true });
      if (agent.phase?.kind === 'running' && agent.phase?.abort?.signal?.aborted !== true) {
        throw fail('busy', 'could not interrupt the running turn');
      }
    }
    agent.followup(message);
    sent = true;
    for (const item of rest) inbox.append('next-turn', item);
  } catch (error) {
    if (!sent) {
      try {
        resetInbox(inbox, nextTurn, nextStep);
      } catch {
        /* the original failure is the one the caller sees */
      }
    }
    throw error;
  }
  return { interrupted: phase === 'running' };
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const webServer = ctx.get('webServer');
  const agents = ctx.get('agents');
  if (webServer === undefined || agents === undefined || typeof webServer.register !== 'function') {
    console.warn('[dsh-queue-send-now] webServer/agents unavailable — host half disabled');
    return;
  }

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: PATH,
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'method not allowed (use POST)' });
          return;
        }
        const body = await readJsonBody(req);
        const sessionId = body?.sessionId;
        const itemId = body?.itemId;
        if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) {
          writeJson(res, 400, { ok: false, error: 'sessionId must be a non-empty string' });
          return;
        }
        if (typeof itemId !== 'string' || itemId.length === 0 || itemId.length > 200) {
          writeJson(res, 400, { ok: false, error: 'itemId must be a non-empty string' });
          return;
        }
        const agent = typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
        if (agent === undefined) {
          writeJson(res, 404, { ok: false, error: 'session is not live; open it and try again' });
          return;
        }
        const result = sendQueuedNow(agent, itemId);
        writeJson(res, 200, { ok: true, ...result });
      } catch (error) {
        const code = error?.code;
        const message = error instanceof Error ? error.message : String(error);
        const status = code === 'not-found' ? 404
          : code === 'busy' ? 409
            : code === 'unsupported' || code === 'changed' ? 409
              : message === 'request body too large' || message.startsWith('invalid JSON') ? 400
                : 500;
        if (status === 500) console.warn(`[dsh-queue-send-now] ${message}`);
        writeJson(res, status, { ok: false, error: message });
      }
    },
  }));
}
