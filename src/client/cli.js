import { stdin, argv, env } from 'node:process';

const routes = { deploy: 'deployments', inspect: 'resolve', run: 'runs' };
const actions = {
  unauthenticated: 'Set AGENT_TOKEN to a valid credential.',
  forbidden: 'Use an account with the required scope.',
  unavailable: 'Ask the publisher for a current link.',
  conflict: 'Use the original payload or a new request_id for a new operation.',
  invalid_input: 'Correct the indicated field and retry.',
  invalid_output: 'Check the agent output schema with its publisher.'
};

function fail(code, message, details = {}) {
  throw { code, message, ...details };
}

async function main() {
  const command = argv[2];
  if (!Object.hasOwn(routes, command) || argv.length !== 3)
    fail('usage', 'Run node src/client/cli.js deploy|inspect|run with a JSON object on stdin.');
  let text = '';
  for await (const chunk of stdin.setEncoding('utf8')) text += chunk;
  let body;
  try { body = JSON.parse(text); }
  catch { fail('invalid_input', 'Provide valid JSON on stdin.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    fail('invalid_input', 'Provide one JSON object on stdin.');
  if (command === 'run' && !Number.isInteger(body.version))
    fail('invalid_input', 'Pass the version returned by inspect.', {path:'/version'});
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/.test(env.AGENT_ORIGIN))
    fail('configuration', 'Set AGENT_ORIGIN to the local HTTP server origin including port.');

  const headers = { 'content-type': 'application/json' };
  if (command !== 'inspect') {
    if (!env.AGENT_TOKEN) fail('unauthenticated', actions.unauthenticated);
    headers.authorization = 'Bearer ' + env.AGENT_TOKEN;
  }
  const url = new URL('/v1/' + routes[command], env.AGENT_ORIGIN);
  const response = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  const data = await response.json();
  if (!response.ok) {
    const {code, message, path} = data;
    fail(code, message, {path, action: actions[code] ?? 'Check platform status before retrying.'});
  }
  console.log(JSON.stringify(data));
}

main().catch(error => {
  const output = error?.constructor === Object && error.code
    ? error
    : { code: 'transport_error', message: 'Check the local server and retry with the same request_id.' };
  console.error(JSON.stringify(output));
  process.exitCode = 1;
});
