import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const fixture = JSON.parse(readFileSync(new URL('../../swarm/handoff.json', import.meta.url)));
const credential = 'synthetic-client-credential';

async function cli(origin, command, body, token = credential) {
  const child = spawn(process.execPath, ['src/client/cli.js', command], {
    env: {AGENT_TOKEN:token, AGENT_ORIGIN:origin}
  });
  let out = '', err = '';
  child.stdout.on('data', chunk => out += chunk);
  child.stderr.on('data', chunk => err += chunk);
  child.stdin.end(typeof body === 'string' ? body : JSON.stringify(body));
  const [code] = await once(child, 'close');
  assert.ok(!(out+err).includes(credential));
  assert.equal(code === 0 ? err : out, '');
  return {code, result:JSON.parse(out || err)};
}

test('CLI transfers the URL between identities and preserves pinned input on retry', async t => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    calls.push([req.url, req.headers.authorization, JSON.parse(raw)]);
    const data = {'/v1/deployments':fixture.deployed, '/v1/resolve':fixture.inspected, '/v1/runs':fixture.result};
    res.writeHead(req.url === '/v1/deployments' ? 201 : 200);
    res.end(JSON.stringify(data[req.url]));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const {result:{url}} = await cli(origin, 'deploy', fixture.deploy);
  assert.equal(url, fixture.deployed.url);
  const {result:agent} = await cli(origin, 'inspect', {url});
  assert.deepEqual(agent.input_schema, fixture.deploy.input_schema);
  assert.equal(agent.instructions, undefined);
  const input = {...fixture.run, url, version:agent.version};
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await cli(origin, 'run', input, 'sam'), {code:0, result:fixture.result});
  assert.deepEqual(calls, [
    ['/v1/deployments','Bearer '+credential,fixture.deploy],
    ['/v1/resolve',undefined,{url}],
    ['/v1/runs','Bearer sam',fixture.run],
    ['/v1/runs','Bearer sam',fixture.run]
  ]);
});

test('CLI rejects malformed JSON, missing version, external origins and missing credentials', async () => {
  const local = 'http://127.0.0.1:1234';
  for (const [args, expected] of [
    [[local,'run','{'+credential], 'invalid_input'],
    [[local,'run',{}], 'invalid_input'],
    [['https://agents.example','deploy',fixture.deploy], 'configuration'],
    [[local,'run',fixture.run,''], 'unauthenticated']
  ]) {
    const {code,result} = await cli(...args);
    assert.equal(code,1);
    assert.equal(result.code,expected);
  }
});

const html = readFileSync(new URL('../../src/client/preview.html', import.meta.url),'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
for (const ok of [true,false]) test('preview only resolves a link, available='+ok,async () => {
  const calls = [];
  const nodes = Object.fromEntries([...html.matchAll(/id="(\w+)"/g)].map(m => [m[1],{}]));
  const description = '<img src=x onerror=alert(1)>';
  const location = new URL('http://127.0.0.1:3123/s/link?ignored');
  let copied;
  await runInNewContext(script,{
    location, document:{getElementById:key => nodes[key]},
    navigator:{clipboard:{writeText: text => copied = text}},
    fetch:async (path, options) => {
      calls.push([path,options.credentials,JSON.parse(options.body)]);
      return {ok,json:async () => ({...fixture.inspected,description})};
    }
  });
  const url = location.origin + location.pathname;
  assert.deepEqual(calls,[['/v1/resolve','omit',{url}]]);
  if (!ok) return assert.match(nodes.notice.textContent,/unavailable/);
  assert.equal(nodes.description.textContent,description);
  assert.equal(nodes.description.innerHTML,undefined);
  assert.deepEqual(JSON.parse(nodes.sample_result.textContent),fixture.inspected.sample_result);
  await nodes.copy.onclick();
  assert.equal(copied,url);
  assert.equal(calls.length,1);
});
